import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { openSource, validatesAsarIntegrity } from "./sources";
import { home, readBundle, run } from "./store";

export const applicationDirs = ["/Applications", join(homedir(), "Applications")];
const cacheDir = join(home, "cache");

export type FoundApp = { path: string; name: string; version: string; refused?: boolean };

// The Electron apps in the Applications folders, for picking one to patch.
export async function discoverApps(): Promise<FoundApp[]> {
  const found: FoundApp[] = [];
  for (const dir of applicationDirs) {
    if (!existsSync(dir)) continue;
    for (const entry of await readdir(dir)) {
      const path = join(dir, entry);
      if (!entry.endsWith(".app") || !existsSync(join(path, "Contents/Frameworks/Electron Framework.framework"))) continue;
      try {
        openSource(path);
        const { name, version } = readBundle(path);
        found.push({ path, name, version, ...((await validatesAsarIntegrity(path)) && { refused: true }) });
      } catch {
        // Not an app Tailor can read, so not one to offer.
      }
    }
  }
  // Apps Tailor can't patch go last.
  return found.sort((a, b) => Number(!!a.refused) - Number(!!b.refused) || a.name.localeCompare(b.name));
}

// The process of the app at `path`, when it's running. Copies of an app share a bundle id, so go by path.
export function runningPid(path: string) {
  const asn = run(["lsappinfo", "find", `bundlepath=${path}`]).trim();
  if (!asn) return;
  const pid = /pid\s*=\s*(\d+)/.exec(run(["lsappinfo", "info", "-only", "pid", asn]))?.[1];
  return pid ? Number(pid) : undefined;
}

export function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Quits the app the way its own Quit does (Electron quits cleanly on SIGTERM), then opens it again.
export async function restartApp(path: string) {
  const pid = runningPid(path);
  if (pid) {
    process.kill(pid, "SIGTERM");
    for (let i = 0; i < 150 && isRunning(pid); i++) await Bun.sleep(100);
  }
  run(["open", path]);
}

// Moves a file or folder to the Trash, where Finder can put it back.
export function trash(path: string) {
  run(["osascript", "-l", "JavaScript", "-e", "function run(argv) { ObjC.import('Foundation'); return $.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(argv[0]), null, null) }", path]);
}

// An app's icon as a PNG.
export async function appIcon(path: string) {
  const { icon } = readBundle(path);
  if (icon) return imagePng(icon);
}

// An image as a PNG for the page, converted once for each version of the file.
export async function imagePng(path: string) {
  const info = await stat(path).catch(() => undefined);
  if (!info) return;
  const png = join(cacheDir, `${createHash("sha1").update(`${path}:${info.ino}:${info.mtimeMs}`).digest("hex").slice(0, 16)}.png`);
  if (!existsSync(png)) {
    await mkdir(cacheDir, { recursive: true });
    // Off the event loop, since the Add App sheet asks for many at once.
    if ((await Bun.spawn(["sips", "-s", "format", "png", "-Z", "128", path, "--out", png], { stdout: "ignore", stderr: "ignore" }).exited) !== 0) return;
  }
  return png;
}
