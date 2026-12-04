import { existsSync } from "node:fs";
import { appendFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isRunning, restartApp, runningPid, trash } from "./mac";
import { replacements, sync, type PatchStatus } from "./patches";
import { openSource, validatesAsarIntegrity, WriteRefused } from "./sources";
import { appDir, appIds, home, loadApp, loadState, readBundle, readJson, readPlist, saveState, writeJson, type App, type Bundle, type Patch } from "./store";

export type AppView = {
  id: string;
  path: string;
  restartAfterUpdate?: boolean;
  bundle?: Bundle;
  error?: string;
  // macOS keeps Tailor out until it's allowed under App Management.
  refused?: boolean;
  waiting?: boolean;
  // When the app's icon last changed, which a patch can swap.
  iconChanged?: number;
  // Patches changed while the app was running, so it loads them once it restarts.
  restart?: boolean;
  patches: (Patch & PatchStatus)[];
  update?: { version: string; patches: PatchStatus[] };
};
export type LogEntry = { time: string; app: string; message: string };
type Notice = { name: string; message: string };
type Events = { notify(notice: Notice): void; changed?(): void };

// Keeps every registered app in line with its patches and reports what it can't fix.
export class Watcher {
  views = new Map<string, AppView>();
  log: LogEntry[] = [];
  private fingerprints = new Map<string, string>();
  private watched = new Map<string, string[]>();
  // What Tailor last reported in each slot, kept across launches so a login doesn't repeat it.
  private notified = new Map<string, string>();
  private notifiedFile = join(home, "notified.json");
  private logFile = join(home, "log.jsonl");
  // The process that was running when Tailor last changed an app's code.
  private changedUnder = new Map<string, number>();
  private queue = Promise.resolve();

  constructor(private events: Events) {}

  async start() {
    if (existsSync(this.logFile)) {
      const lines = (await Bun.file(this.logFile).text()).trim().split("\n").filter(Boolean);
      this.log = lines.slice(-100).reverse().map((l) => JSON.parse(l));
    }
    this.notified = new Map(Object.entries(await readJson(this.notifiedFile, {})));
    await this.tick();
    setInterval(() => this.tick(), 3000);
  }

  tick() {
    return this.serial(async () => {
      const ids = await appIds();
      for (const id of this.views.keys()) if (!ids.includes(id)) this.forget(id);
      for (const id of ids) {
        try {
          const app = await loadApp(id);
          const fingerprint = await this.fingerprint(app);
          if (fingerprint !== this.fingerprints.get(id)) await this.refresh(app, fingerprint);
        } catch (e) {
          this.unreadable(id, (e as Error).message);
        }
      }
    });
  }

  // An app whose files Tailor can't read, like a patch an agent left half written, waits
  // until they're fixed, without holding up the others.
  private unreadable(id: string, error: string) {
    const last = this.views.get(id);
    if (last?.error === error) return;
    this.views.set(id, { id, path: last?.path ?? "", restartAfterUpdate: last?.restartAfterUpdate, bundle: last?.bundle, patches: [], error });
    this.fingerprints.delete(id);
    this.events.changed?.();
  }

  // After a change the person made here, which they don't need a notification about.
  refreshNow(id: string) {
    return this.serial(async () => {
      const app = await loadApp(id);
      await this.refresh(app, await this.fingerprint(app), true);
    });
  }

  // macOS doesn't say when it lets Tailor in, so the apps it kept out are tried again
  // when the person comes back to Tailor, likely from System Settings.
  retryRefused() {
    for (const [id, view] of this.views) if (view.refused) this.fingerprints.delete(id);
    return this.tick();
  }

  // Stops patching an app: reverts its patches and moves its folder to the Trash.
  remove(id: string) {
    return this.serial(async () => {
      const app = await loadApp(id);
      const { applied = [] } = await loadState(id);
      // An app that's gone has nothing to revert.
      if (existsSync(app.path)) await sync(openSource(app.path), [...applied, ...app.patches].map((p) => ({ ...p, enabled: false })));
      trash(appDir(id));
      this.forget(id);
    });
  }

  clearLog() {
    this.log = [];
    return Bun.write(this.logFile, "");
  }

  private forget(id: string) {
    this.views.delete(id);
    this.fingerprints.delete(id);
    this.events.changed?.();
  }

  // One change to the apps at a time. The caller hears how it went, and the queue goes on either way.
  private serial(fn: () => Promise<void>) {
    const done = this.queue.then(fn);
    this.queue = done.catch((e) => console.error(e));
    return done;
  }

  // `fingerprint` is the app as it was before looking, so a change made meanwhile, like an
  // update installing, brings Tailor back.
  private async refresh(app: App, fingerprint: string, quiet = false) {
    const view: AppView = { id: app.id, path: app.path, restartAfterUpdate: app.restartAfterUpdate, patches: [] };
    try {
      const bundle = (view.bundle = readBundle(app.path));
      const pid = runningPid(app.path);
      const state = await loadState(app.id);
      const updated = state.version !== undefined && state.version !== release(bundle);
      this.once(`${app.id}:updated`, release(bundle), updated, () => this.record(app.id, `${bundle.name} updated to ${bundle.version}`));
      // A freshly updated bundle must launch once before it's patched: Gatekeeper rejects a modified bundle on its first launch.
      view.waiting = updated && pid === undefined;
      if (!view.waiting && state.version !== release(bundle)) await saveState(app.id, { ...state, version: release(bundle) });

      // What Tailor applied for a patch that has since changed, been turned off or gone comes out first.
      const stale = (state.applied ?? []).filter((old) => !app.patches.some((p) => p.enabled && p.id === old.id && Bun.deepEquals([p.edits, p.files], [old.edits, old.files])));
      const patches = [...stale.map((p) => ({ ...p, enabled: false })), ...app.patches];
      const source = openSource(app.path);
      let result;
      try {
        result = await sync(source, patches, { dryRun: view.waiting });
      } catch (e) {
        if (!(e instanceof WriteRefused)) throw e;
        view.refused = true;
        result = await sync(source, patches, { dryRun: true });
      }
      const statuses = result.statuses.slice(stale.length);
      // What didn't come out, like a file a patch in conflict still claims, comes out later.
      const left = stale.filter((p, i) => result.statuses[i].state !== "off");
      const applied = app.patches.filter((p, i) => p.enabled && statuses[i].state === "applied");
      if (!view.waiting && !view.refused) await saveState(app.id, { version: release(bundle), applied: [...left, ...applied] });
      const replaced = app.patches.flatMap((p) => replacements(app.path, p).flatMap((r) => [r.path, r.file]));
      this.watched.set(app.id, [...source.watchPaths(result.seen), ...replaced]);
      view.patches = app.patches.map((p, i) => ({ ...p, ...statuses[i] }));
      if (bundle.icon) view.iconChanged = (await stat(bundle.icon).catch(() => undefined))?.mtimeMs;
      const titles = (ids: string[]) => list.format([...new Set(ids)].map((id) => `“${[...app.patches, ...stale].find((p) => p.id === id)!.title}”`));
      // A changed patch comes out and goes back in, which is just applying it.
      const reverted = result.reverted.filter((id) => !result.applied.includes(id));

      if ((result.applied.length || reverted.length) && pid !== undefined) this.changedUnder.set(app.id, pid);
      view.restart = pid !== undefined && this.changedUnder.get(app.id) === pid;
      if (!view.restart) this.changedUnder.delete(app.id);

      const notice = (detail: string) => (quiet ? undefined : { name: bundle.name, detail });
      if (result.applied.length) this.record(app.id, `Applied ${titles(result.applied)}`);
      // The launch that ended the wait after an update runs without the patches, so it restarts into them.
      if (app.restartAfterUpdate && updated && view.restart) {
        view.restart = false;
        restartApp(app.path).then(
          () => this.record(app.id, `Restarted ${bundle.name} to load its changes`),
          (e) => this.record(app.id, `Couldn’t restart ${bundle.name}: ${(e as Error).message}`),
        );
      }
      if (reverted.length) this.record(app.id, `Turned off ${titles(reverted)}`);
      const conflicts = view.patches.filter((p) => p.state === "conflict").map((p) => p.id);
      this.once(`${app.id}:installed`, `${bundle.version}:${conflicts}`, conflicts.length > 0, () =>
        this.record(app.id, `${titles(conflicts)} ${conflicts.length > 1 ? "conflict" : "conflicts"} with ${bundle.version}`, notice(`Open Tailor to fix ${conflicts.length > 1 ? "them" : "it"}.`)),
      );

      const updatePath = stagedUpdate(app.path, bundle.bundleId);
      const update = updatePath && readBundle(updatePath);
      if (update && release(update) !== release(bundle)) {
        const enabled = app.patches.filter((p) => p.enabled);
        const checks = await validatesAsarIntegrity(updatePath);
        const patches = checks ? enabled.map((p) => ({ id: p.id, state: "conflict" as const, problems: [`${update.version} checks its own code`] })) : (await sync(openSource(updatePath), enabled, { dryRun: true })).statuses;
        view.update = { version: update.version, patches };
        const broken = view.update.patches.filter((p) => p.state === "conflict").map((p) => p.id);
        this.once(`${app.id}:update`, `${update.version}:${broken}`, broken.length > 0, () =>
          this.record(app.id, `${titles(broken)} won’t carry over to ${update.version}`, notice(`It installs when you quit ${bundle.name}.`)),
        );
      }
    } catch (e) {
      view.error = (e as Error).message;
    }
    this.views.set(app.id, view);
    this.fingerprints.set(app.id, fingerprint);
    this.events.changed?.();
  }

  private async fingerprint(app: App) {
    const view = this.views.get(app.id);
    const paths = [join(app.path, "Contents/Info.plist"), ...(this.watched.get(app.id) ?? [])];
    if (view?.bundle) paths.push(shipItState(view.bundle.bundleId));
    const stats = await Promise.all(paths.map((p) => stat(p).then((s) => `${s.ino}:${s.size}:${s.mtimeMs}`, () => "-")));
    // A launch ends the wait after an update, and the app quitting ends the wait for a restart.
    const changedUnder = this.changedUnder.get(app.id);
    const running = view?.waiting ? (runningPid(app.path) ?? null) : view?.restart && changedUnder ? isRunning(changedUnder) : null;
    return JSON.stringify([app, stats, running]);
  }

  // Runs `report` when `active` and `key` differs from the last time it ran for this slot.
  private once(slot: string, key: string, active: boolean, report: () => void) {
    if (this.notified.get(slot) === (active ? key : undefined)) return;
    if (active) this.notified.set(slot, key);
    else this.notified.delete(slot);
    writeJson(this.notifiedFile, Object.fromEntries(this.notified)).catch(() => {});
    if (active) report();
  }

  private record(app: string, message: string, notice?: { name: string; detail: string }) {
    const entry: LogEntry = { time: new Date().toISOString(), app, message };
    this.log = [entry, ...this.log].slice(0, 100);
    appendFile(this.logFile, JSON.stringify(entry) + "\n").catch(() => {});
    if (notice) this.events.notify({ name: notice.name, message: `${message}. ${notice.detail}` });
  }
}

const list = new Intl.ListFormat("en", { type: "conjunction" });
// Apps can ship builds under one version.
const release = (bundle: Bundle) => `${bundle.version} (${bundle.build})`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// For the menu bar: the most pressing thing that needs the person, and the apps to restart.
export function summarize(views: AppView[]) {
  const restart = views.filter((v) => v.restart).map((v) => ({ id: v.id, name: v.bundle?.name ?? v.id }));
  const conflicts = views.flatMap((v) => v.patches).filter((p) => p.state === "conflict").length;
  const stuck = views.filter((v) => v.error || v.refused).length;
  const breaking = views.flatMap((v) => v.update?.patches ?? []).filter((p) => p.state === "conflict").length;
  const summary = conflicts
    ? `${plural(conflicts, "patch needs", "patches need")} fixing`
    : stuck
      ? `${plural(stuck, "app needs", "apps need")} attention`
      : breaking
        ? `An update will break ${plural(breaking, "patch", "patches")}`
        : undefined;
  return { summary, restart };
}

// Squirrel.Mac (used by most Electron apps on macOS) stages a downloaded update
// and records where it is until the app quits and ShipIt installs it.
const shipItState = (bundleId: string) => join(homedir(), "Library/Caches", `${bundleId}.ShipIt`, "ShipItState.plist");

function stagedUpdate(appPath: string, bundleId: string) {
  const state = shipItState(bundleId);
  if (!existsSync(state)) return;
  const { targetBundleURL, updateBundleURL } = readPlist(state);
  const update = fileURLToPath(updateBundleURL);
  if (resolve(fileURLToPath(targetBundleURL)) === resolve(appPath) && existsSync(update)) return update;
}

// Outside the app, notifications come from Script Editor.
export function notifyWithOsascript({ name, message }: Notice) {
  Bun.spawn(["osascript", "-e", "on run argv", "-e", 'display notification (item 2 of argv) with title "Tailor" subtitle (item 1 of argv)', "-e", "end run", name, message]);
}
