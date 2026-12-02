import { basename, join, relative } from "node:path";
import { inside, patchesDir, slug, staysInApp, validEdits, writeJson, type Patch } from "./store";
import type { AppView } from "./watcher";

// A patch as one file to pass to someone else: which app it's for, the patch as written,
// and the files it swaps in, so it needs nothing beside it.
type Shared = {
  app: { bundleId: string; name: string };
  id: string;
  title: string;
  description?: string;
  edits: unknown[];
  files?: Record<string, string>;
  // The files `files` names, base64.
  assets?: Record<string, string>;
};

// The app was readable, or there'd be no patch to export.
export async function exportPatch(app: AppView, patch: Patch, path: string) {
  const bundle = app.bundle!;
  const dir = patchesDir(app.id);
  // Named as they are beside the patch, or just by name when they're kept somewhere else.
  const name = (file: string) => (file.startsWith(`${dir}/`) ? relative(dir, file) : basename(file));
  const files = patch.files && Object.fromEntries(Object.entries(patch.files).map(([target, file]) => [target, name(file)]));
  const assets = patch.files && Object.fromEntries(await Promise.all(Object.values(patch.files).map(async (file) => [name(file), Buffer.from(await Bun.file(file).bytes()).toString("base64")])));
  const shared: Shared = { app: { bundleId: bundle.bundleId, name: bundle.name }, id: patch.id, title: patch.title, description: patch.description, edits: patch.edits, files, assets };
  await writeJson(path, shared);
}

// What a shared patch is and where it goes, for the person to confirm. `appId` is the app
// it was imported from, otherwise it goes to the first app added with the same bundle id.
export async function readShared(path: string, views: AppView[], appId?: string) {
  const shared: Shared = await Bun.file(path).json().catch(() => {
    throw new Error(`${basename(path)} isn’t a Tailor patch`);
  });
  // Each file it swaps in is in it, under a name that stays inside the patch's folder.
  const whole = Object.values(shared.files ?? {}).every((file) => inside(file) && typeof shared.assets?.[file] === "string");
  if (!shared.app?.bundleId || !shared.title || !validEdits(shared.edits) || !staysInApp({ edits: shared.edits, files: shared.files }) || !whole) throw new Error(`${basename(path)} isn’t a Tailor patch`);
  const app = appId ? views.find((v) => v.id === appId) : views.find((v) => v.bundle?.bundleId === shared.app.bundleId);
  if (!app) throw new Error(`Add ${shared.app.name} to Tailor first`);
  if (app.bundle?.bundleId !== shared.app.bundleId) throw new Error(`“${shared.title}” is for ${shared.app.name}`);
  const id = slug(String(shared.id ?? shared.title)) || "patch";
  return { shared, app, id, exists: app.patches.some((p) => p.id === id) };
}

// Adds it beside the app's other patches, in place of one with the same id. The files it
// swaps in go in a folder named after it, where they can't take the place of anything else.
export async function importPatch({ shared, app, id }: Awaited<ReturnType<typeof readShared>>) {
  const dir = patchesDir(app.id);
  const assets = join(dir, id);
  const files = shared.files && Object.fromEntries(Object.entries(shared.files).map(([target, file]) => [target, `${id}/${file}`]));
  for (const file of Object.values(shared.files ?? {})) await Bun.write(join(assets, file), Buffer.from(shared.assets![file], "base64"));
  await writeJson(join(dir, `${id}.json`), { title: shared.title, description: shared.description, edits: shared.edits, files });
}
