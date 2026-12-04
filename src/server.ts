import { agentChoices, askAgent, changePrompt, fixPrompt, sessionPrompt } from "./agents";
import { existsSync } from "node:fs";
import { rmdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { appIcon, discoverApps, imagePng, restartApp, trash } from "./mac";
import { original } from "./patches";
import { exportPatch, importPatch, readShared } from "./share";
import { addApp, loadApp, loadSettings, patchesDir, run, saveSettings, setEnabled, setRestartAfterUpdate } from "./store";
import ui from "./ui/index.html";
import type { AppView, Watcher } from "./watcher";

export type State = ReturnType<typeof state>;
const state = (watcher: Watcher) => ({ apps: [...watcher.views.values()], log: watcher.log });

type Req = Request & { params: Record<string, string> };

export function serve(watcher: Watcher, port: number) {
  // The API can open an agent with a prompt, so only the page Tailor opened may call it:
  // it carries a token in its URL, and other pages can't send the header without asking first.
  const token = crypto.randomUUID();
  const api = (handler: (req: Req) => Promise<unknown>) => async (req: Req) => {
    if (req.headers.get("x-tailor-token") !== token) return new Response("Forbidden", { status: 403 });
    try {
      return Response.json((await handler(req)) ?? state(watcher));
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: 400 });
    }
  };
  const view = (id: string) => {
    const found = watcher.views.get(id);
    if (!found) throw new Error(`No app called ${id}`);
    return found;
  };
  const patchOf = (app: AppView, id: string) => {
    const found = app.patches.find((p) => p.id === id);
    if (!found) throw new Error(`No patch called ${id}`);
    return found;
  };

  const server = Bun.serve({
    port,
    hostname: "127.0.0.1",
    development: false,
    routes: {
      "/": ui,
      "/api/state": { GET: api(async () => undefined) },
      "/api/retry": { POST: api(() => watcher.retryRefused()) },
      "/api/agents": {
        GET: api(() => agentChoices()),
        POST: api(async (req) => {
          await saveSettings({ ...(await loadSettings()), ...((await req.json()) as object) });
          return agentChoices();
        }),
      },
      "/api/log": { DELETE: api(async () => void (await watcher.clearLog())) },
      "/api/discover": { GET: api(() => discoverApps()) },
      "/api/apps": {
        POST: api(async (req) => {
          const { path } = (await req.json()) as { path: string };
          await watcher.refreshNow((await addApp(path)).id);
        }),
      },
      "/api/apps/:app": {
        POST: api(async (req) => {
          const { restartAfterUpdate } = (await req.json()) as { restartAfterUpdate: boolean };
          await setRestartAfterUpdate(req.params.app, restartAfterUpdate);
          await watcher.refreshNow(req.params.app);
        }),
        DELETE: api((req) => watcher.remove(req.params.app)),
      },
      "/api/apps/:app/restart": { POST: api(async (req) => void (await restartApp(view(req.params.app).path))) },
      "/api/apps/:app/reveal": { POST: api(async (req) => void run(["open", patchesDir(req.params.app)])) },
      "/api/apps/:app/ask": {
        POST: api(async (req) => {
          const { request } = (await req.json()) as { request: string };
          const app = view(req.params.app);
          return askAgent(app, request.trim() ? changePrompt(app, request.trim()) : sessionPrompt(app));
        }),
      },
      "/api/apps/:app/patches/:patch": {
        POST: api(async (req) => {
          const { enabled } = (await req.json()) as { enabled: boolean };
          await setEnabled(req.params.app, req.params.patch, enabled);
          await watcher.refreshNow(req.params.app);
        }),
        // Moves the patch to the Trash, with the files it swaps in unless another patch uses them.
        // Tailor then takes out what it applied.
        DELETE: api(async (req) => {
          const dir = patchesDir(req.params.app);
          const { patches } = await loadApp(req.params.app);
          const patch = patches.find((p) => p.id === req.params.patch);
          if (!patch) throw new Error(`No patch called ${req.params.patch}`);
          const shared = new Set(patches.filter((p) => p !== patch).flatMap((p) => Object.values(p.files ?? {})));
          const own = Object.values(patch.files ?? {}).filter((f) => f.startsWith(`${dir}/`) && !shared.has(f) && existsSync(f));
          for (const file of [join(dir, `${patch.id}.json`), ...new Set(own)]) trash(file);
          // Where an imported patch keeps its files, empty now unless another patch uses them.
          await rmdir(join(dir, patch.id)).catch(() => {});
          await watcher.refreshNow(req.params.app);
        }),
      },
      "/api/apps/:app/patches/:patch/export": {
        POST: api(async (req) => {
          const { path } = (await req.json()) as { path: string };
          const app = view(req.params.app);
          await exportPatch(app, patchOf(app, req.params.patch), path);
          return { message: `Exported to ${basename(path)}` };
        }),
      },
      // A shared patch, read first for the person to confirm, then imported.
      "/api/import": {
        POST: api(async (req) => {
          const { path, app, confirmed } = (await req.json()) as { path: string; app?: string; confirmed?: boolean };
          const found = await readShared(path, [...watcher.views.values()], app);
          if (!confirmed) return { app: found.app.id, name: found.app.bundle?.name, title: found.shared.title, description: found.shared.description, exists: found.exists };
          await importPatch(found);
          await watcher.refreshNow(found.app.id);
        }),
      },
      "/api/apps/:app/patches/:patch/fix": {
        POST: api(async (req) => {
          const app = view(req.params.app);
          return askAgent(app, fixPrompt(app, patchOf(app, req.params.patch)));
        }),
      },
      // An image a patch swaps in, or the app's own it replaces. Images can't send headers, so the token is in the URL.
      "/api/apps/:app/patches/:patch/image": async (req: Req) => {
        const params = new URL(req.url).searchParams;
        if (params.get("token") !== token) return new Response("Forbidden", { status: 403 });
        const app = watcher.views.get(req.params.app);
        const target = params.get("target") ?? "";
        const file = app?.patches.find((p) => p.id === req.params.patch)?.files?.[target];
        if (!app || !file) return new Response(null, { status: 404 });
        const own = join(app.path, target);
        const png = await imagePng(params.get("side") === "new" ? file : existsSync(original(own)) ? original(own) : own).catch(() => undefined);
        // Fetched again whenever it's shown, since an agent may still be working on the file.
        return png ? new Response(Bun.file(png), { headers: { "cache-control": "no-store" } }) : new Response(null, { status: 404 });
      },
      // Images can't send the token, and an icon only says an app is installed.
      "/api/icon": async (req) => {
        const png = await appIcon(new URL(req.url).searchParams.get("path") ?? "").catch(() => undefined);
        return png ? new Response(Bun.file(png)) : new Response(null, { status: 404 });
      },
    },
  });
  return { server, url: `${server.url}?token=${token}` };
}
