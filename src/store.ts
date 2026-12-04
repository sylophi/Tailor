import { existsSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, normalize, resolve } from "node:path";
import { openSource, validatesAsarIntegrity } from "./sources";

export const home = process.env.TAILOR_HOME ?? join(homedir(), ".tailor");
const appsDir = join(home, "apps");
const settingsFile = join(home, "settings.json");

export type Edit = { file: string; find: string; replace: string };
// `files` swaps whole files in the bundle (paths from the .app) for files beside the patch.
export type Patch = { id: string; title: string; description?: string; enabled: boolean; edits: Edit[]; files?: Record<string, string> };
// `restartAfterUpdate` restarts the app into its patches once it has launched after an update.
export type App = { id: string; path: string; restartAfterUpdate?: boolean; patches: Patch[] };
export type Bundle = { name: string; version: string; build: string; bundleId: string; icon?: string };

export const appDir = (appId: string) => join(appsDir, appId);
export const patchesDir = (appId: string) => join(appDir(appId), "patches");

export async function appIds() {
  if (!existsSync(appsDir)) return [];
  return (await readdir(appsDir, { withFileTypes: true }))
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

export async function loadApp(id: string): Promise<App> {
  const { path, restartAfterUpdate } = await readJson(join(appDir(id), "app.json"));
  const dir = patchesDir(id);
  const files = existsSync(dir) ? (await readdir(dir)).filter((f) => f.endsWith(".json")).sort() : [];
  const patches = await Promise.all(
    files.map(async (f) => {
      const raw = await readJson(join(dir, f));
      if (!validEdits(raw.edits ?? [])) throw new Error(`${f} has an edit without a file, find or replace`);
      if (!staysInApp({ edits: raw.edits ?? [], files: raw.files })) throw new Error(`${f} changes a file outside the app`);
      const files = raw.files && Object.fromEntries(Object.entries(raw.files as Record<string, string>).map(([target, file]) => [target, resolve(dir, file)]));
      return { ...raw, id: basename(f, ".json"), enabled: raw.enabled ?? true, edits: raw.edits ?? [], files } as Patch;
    }),
  );
  return { id, path, restartAfterUpdate, patches };
}

// A relative path that doesn't climb out of the folder it's relative to.
export const inside = (path: string) => !isAbsolute(path) && normalize(path).split("/")[0] !== "..";
// The files a patch edits and swaps are all in the app.
export const staysInApp = (patch: { edits: Edit[]; files?: Record<string, unknown> }) =>
  [...patch.edits.map((e) => e.file), ...Object.keys(patch.files ?? {})].every(inside);

export const validEdits = (edits: unknown): edits is Edit[] =>
  Array.isArray(edits) && edits.every((e) => typeof e?.file === "string" && typeof e.find === "string" && typeof e.replace === "string");

// What Tailor keeps about an app between launches: the installed version it has seen launch,
// and the patches it applied, as they were then.
type AppState = { version?: string; applied?: Patch[] };

export const loadState = (appId: string): Promise<AppState> => readJson(join(appDir(appId), "state.json"), {});
export const saveState = (appId: string, state: AppState) => writeJson(join(appDir(appId), "state.json"), state);

type Settings = { agent?: string; terminal?: string };

export const loadSettings = (): Promise<Settings> => readJson(settingsFile, {});
export const saveSettings = (settings: Settings) => writeJson(settingsFile, settings);

export async function setEnabled(appId: string, patchId: string, enabled: boolean) {
  const file = join(patchesDir(appId), `${patchId}.json`);
  await writeJson(file, { ...(await readJson(file)), enabled });
}

export async function setRestartAfterUpdate(appId: string, restartAfterUpdate: boolean) {
  const file = join(appDir(appId), "app.json");
  await writeJson(file, { ...(await readJson(file)), restartAfterUpdate });
}

export async function addApp(path: string) {
  const bundle = readBundle(path);
  openSource(path);
  if (await validatesAsarIntegrity(path)) throw new Error(`${bundle.name} checks its own code, so Tailor can’t patch it`);
  const name = slug(bundle.name);
  // Copies of an app share its name, so each one after the first gets a number.
  let id = name;
  for (let n = 2; existsSync(appDir(id)) && (await readJson(join(appDir(id), "app.json"), {})).path !== path; n++) id = `${name}-${n}`;
  await mkdir(patchesDir(id), { recursive: true });
  // Adding an app again keeps its settings.
  const file = join(appDir(id), "app.json");
  await writeJson(file, { ...(await readJson(file, {})), path });
  return { id, dir: appDir(id), bundle };
}

// A name as it can go in a path: "GitHub Desktop" is github-desktop.
export const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function readBundle(path: string): Bundle {
  if (!existsSync(path)) throw new Error(`Nothing found at ${path}`);
  const plist = readPlist(join(path, "Contents/Info.plist"));
  const icon: string | undefined = plist.CFBundleIconFile && join(path, "Contents/Resources", plist.CFBundleIconFile.replace(/(\.icns)?$/, ".icns"));
  return {
    name: plist.CFBundleDisplayName ?? plist.CFBundleName,
    version: plist.CFBundleShortVersionString,
    build: plist.CFBundleVersion,
    bundleId: plist.CFBundleIdentifier,
    icon,
  };
}

export const readPlist = (path: string) => JSON.parse(run(["plutil", "-convert", "json", "-o", "-", path]));

// Reads a JSON file, or gives `fallback` when there's none.
export async function readJson(path: string, fallback?: object) {
  if (fallback && !existsSync(path)) return fallback;
  try {
    return JSON.parse(await Bun.file(path).text());
  } catch (e) {
    throw new Error(`Couldn't read ${path}: ${(e as Error).message}`);
  }
}

export const writeJson = (path: string, data: unknown) => Bun.write(path, JSON.stringify(data, null, 2) + "\n");

export function run(cmd: string[]) {
  const proc = Bun.spawnSync(cmd);
  if (proc.exitCode !== 0) throw new Error(`${cmd[0]} failed: ${proc.stderr.toString().trim()}`);
  return proc.stdout.toString();
}
