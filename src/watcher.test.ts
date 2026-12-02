import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tailor's data goes in a folder of the test's own, never the person's ~/.tailor.
const root = mkdtempSync(join(tmpdir(), "tailor-watcher-"));
process.env.TAILOR_HOME = join(root, "home");
const { addApp, appDir, home } = await import("./store");
const { Watcher } = await import("./watcher");
const { exportPatch, importPatch, readShared } = await import("./share");
if (home !== process.env.TAILOR_HOME) throw new Error(`store.ts was loaded before TAILOR_HOME was set: ${home}`);
afterAll(() => rmSync(root, { recursive: true }));

// An app that keeps its code in a plain folder, as Finder would see it.
function dirApp(folder: string, name: string, code: string) {
  const path = join(root, folder, `${name}.app`);
  mkdirSync(join(path, "Contents/Resources/app"), { recursive: true });
  const file = join(path, "Contents/Resources/app/a.js");
  // A build as an update would install it, with the app's code as it ships.
  const install = (build: number) => {
    writeFileSync(
      join(path, "Contents/Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleName</key><string>${name}</string><key>CFBundleShortVersionString</key><string>1.0</string><key>CFBundleVersion</key><string>${build}</string><key>CFBundleIdentifier</key><string>test.tailor.${name}</string></dict></plist>`,
    );
    writeFileSync(file, code);
  };
  install(1);
  return { path, install, read: () => readFileSync(file, "utf8") };
}

test("a changed patch replaces what it applied, and a deleted one takes it out", async () => {
  const app = dirApp("one", "Greeter", `title("Hello")`);
  const { id } = await addApp(app.path);
  const file = join(appDir(id), "patches/greeting.json");
  const write = (replace: string) => writeFileSync(file, JSON.stringify({ title: "Greeting", edits: [{ file: "a.js", find: `"Hello"`, replace }] }));
  const watcher = new Watcher({ notify() {} });

  write(`"Hi"`);
  await watcher.tick();
  expect(app.read()).toBe(`title("Hi")`);

  write(`"Hey"`);
  await watcher.tick();
  expect(app.read()).toBe(`title("Hey")`);
  expect(watcher.views.get(id)!.patches[0].state).toBe("applied");
  expect(watcher.log.map((e) => e.message)).toEqual([`Applied “Greeting”`, `Applied “Greeting”`]);

  rmSync(file);
  await watcher.tick();
  expect(app.read()).toBe(`title("Hello")`);
  expect(watcher.log[0].message).toBe(`Turned off “Greeting”`);
});

test("copies of an app with the same name get their own ids", async () => {
  const first = dirApp("a", "Twin", `x()`);
  const second = dirApp("b", "Twin", `x()`);
  expect((await addApp(first.path)).id).toBe("twin");
  expect((await addApp(second.path)).id).toBe("twin-2");
  expect((await addApp(first.path)).id).toBe("twin");
});

test("a file next to the patch replaces one in the bundle, and again after an update", async () => {
  const app = dirApp("icon", "Painter", `x()`);
  const icon = join(app.path, "Contents/Resources/icon.icns");
  writeFileSync(icon, "app icon");
  const { id } = await addApp(app.path);
  writeFileSync(join(appDir(id), "patches/purple.icns"), "purple icon");
  const file = join(appDir(id), "patches/purple.json");
  writeFileSync(file, JSON.stringify({ title: "Purple", files: { "Contents/Resources/icon.icns": "purple.icns" } }));
  const watcher = new Watcher({ notify() {} });

  await watcher.tick();
  expect(readFileSync(icon, "utf8")).toBe("purple icon");

  // An update brings a new bundle, without Tailor's copy of the old icon.
  rmSync(`${icon}.tailor-original`);
  writeFileSync(icon, "new app icon");
  await watcher.tick();
  expect(readFileSync(icon, "utf8")).toBe("purple icon");
  expect(readFileSync(`${icon}.tailor-original`, "utf8")).toBe("new app icon");

  // Changed to name a file that's missing, it keeps the old one on record until that comes out.
  writeFileSync(file, JSON.stringify({ title: "Purple", files: { "Contents/Resources/icon.icns": "gone.icns" } }));
  await watcher.tick();
  expect(watcher.views.get(id)!.patches[0].state).toBe("conflict");

  rmSync(file);
  await watcher.tick();
  expect(readFileSync(icon, "utf8")).toBe("new app icon");
});

test("a new build of the same version waits for its first launch", async () => {
  const app = dirApp("build", "Builder", `title("Hello")`);
  const { id } = await addApp(app.path);
  writeFileSync(join(appDir(id), "patches/hi.json"), JSON.stringify({ title: "Hi", edits: [{ file: "a.js", find: `"Hello"`, replace: `"Hi"` }] }));
  const watcher = new Watcher({ notify() {} });
  await watcher.tick();
  expect(app.read()).toBe(`title("Hi")`);

  app.install(2);
  await watcher.tick();
  expect(watcher.views.get(id)!.waiting).toBe(true);
  expect(app.read()).toBe(`title("Hello")`);
});

test("an edit without its text waits to be fixed", async () => {
  const app = dirApp("half", "Halfway", `x()`);
  const { id } = await addApp(app.path);
  writeFileSync(join(appDir(id), "patches/half.json"), JSON.stringify({ title: "Half", edits: [{ file: "a.js" }] }));
  const watcher = new Watcher({ notify() {} });
  await watcher.tick();
  expect(watcher.views.get(id)!.error).toBe("half.json has an edit without a file, find or replace");
});

test("a patch can't change files outside the app", async () => {
  const app = dirApp("escape", "Escaper", `x()`);
  const { id } = await addApp(app.path);
  for (const patch of [{ edits: [{ file: "../../../outside.js", find: "x", replace: "y" }] }, { edits: [], files: { "/etc/hosts": "hosts" } }]) {
    writeFileSync(join(appDir(id), "patches/escape.json"), JSON.stringify({ title: "Escape", ...patch }));
    const watcher = new Watcher({ notify() {} });
    await watcher.tick();
    expect(watcher.views.get(id)!.error).toBe("escape.json changes a file outside the app");
  }
});

test("a patch exported from one copy of an app imports into another, with the files it swaps in", async () => {
  const from = dirApp("share-a", "Sharer", `title("Hello")`);
  const to = dirApp("share-b", "Sharer", `title("Hello")`);
  const other = dirApp("share-c", "Other", `title("Hello")`);
  const icon = join(to.path, "Contents/Resources/icon.icns");
  const dark = join(to.path, "Contents/Resources/dark.icns");
  for (const app of [from.path, to.path]) for (const name of ["icon", "dark"]) writeFileSync(join(app, `Contents/Resources/${name}.icns`), "app icon");
  const a = await addApp(from.path);
  const b = await addApp(to.path);
  const c = await addApp(other.path);
  // Two files with one name, in different folders.
  for (const tone of ["light", "dark"]) {
    mkdirSync(join(appDir(a.id), `patches/${tone}`));
    writeFileSync(join(appDir(a.id), `patches/${tone}/purple.icns`), `${tone} purple icon`);
  }
  const files = { "Contents/Resources/icon.icns": "light/purple.icns", "Contents/Resources/dark.icns": "dark/purple.icns" };
  writeFileSync(join(appDir(a.id), "patches/hi.json"), JSON.stringify({ title: "Hi", edits: [{ file: "a.js", find: `"Hello"`, replace: `"Hi"` }], files }));
  const watcher = new Watcher({ notify() {} });
  await watcher.tick();
  const views = () => [...watcher.views.values()];

  const shared = join(root, "Hi.tailorpatch");
  const view = watcher.views.get(a.id)!;
  await exportPatch(view, view.patches[0], shared);
  await expect(readShared(shared, views(), c.id)).rejects.toThrow("“Hi” is for Sharer");
  const found = await readShared(shared, views(), b.id);
  expect(found.exists).toBe(false);
  await importPatch(found);
  await watcher.tick();
  expect(to.read()).toBe(`title("Hi")`);
  expect(readFileSync(icon, "utf8")).toBe("light purple icon");
  expect(readFileSync(dark, "utf8")).toBe("dark purple icon");
  expect((await readShared(shared, views(), b.id)).exists).toBe(true);
});
