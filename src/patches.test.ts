import { afterAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sync } from "./patches";
import { openSource } from "./sources";
import type { Edit, Patch } from "./store";

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true })));

function fakeApp() {
  const root = mkdtempSync(join(tmpdir(), "tailor-test-"));
  roots.push(root);
  return root;
}

// An app that keeps its code in a plain folder, like GitHub Desktop.
function dirApp(files: Record<string, string>) {
  const root = fakeApp();
  const code = join(root, "Contents/Resources/app");
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(code, name, ".."), { recursive: true });
    writeFileSync(join(code, name), content);
  }
  return { source: openSource(root), read: (name = "a.js") => readFileSync(join(code, name), "utf8") };
}

// An app that packs its code into app.asar, with Electron's asar integrity fuse set to `fuse`.
function asarApp(files: Record<string, string>, fuse = "0") {
  const root = fakeApp();
  const resources = join(root, "Contents/Resources");
  const framework = join(root, "Contents/Frameworks/Electron Framework.framework");
  mkdirSync(resources, { recursive: true });
  mkdirSync(framework, { recursive: true });
  writeFileSync(join(framework, "Electron Framework"), `junkdL7pKGdnNz796PbbjQWNKmHXBZaB9tsX\x01\x09${"1001" + fuse + "0001"}junk`);

  const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
  const header = { files: { dir: { files: {} as Record<string, unknown> } } };
  let data = "";
  for (const [name, content] of Object.entries(files)) {
    const integrity = { algorithm: "SHA256", hash: sha256(content), blockSize: 4194304, blocks: [sha256(content)] };
    header.files.dir.files[name] = { size: Buffer.byteLength(content), offset: String(Buffer.byteLength(data)), integrity };
    data += content;
  }
  const json = Buffer.from(JSON.stringify(header));
  const padded = Math.ceil(json.length / 4) * 4;
  const prefix = Buffer.alloc(16 + padded);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(8 + padded, 4);
  prefix.writeUInt32LE(4 + padded, 8);
  prefix.writeUInt32LE(json.length, 12);
  json.copy(prefix, 16);
  writeFileSync(join(resources, "app.asar"), Buffer.concat([prefix, Buffer.from(data)]));

  const read = async (name: string) => new TextDecoder().decode(await openSource(root).bytes(`dir/${name}`));
  return { source: openSource(root), read, root };
}

const patch = (edits: Omit<Edit, "file">[], { file = "a.js", enabled = true } = {}): Patch => ({
  id: "p",
  title: "P",
  enabled,
  edits: edits.map((e) => ({ file, ...e })),
});

const states = async (source: ReturnType<typeof openSource>, p: Patch) => (await sync(source, [p], { dryRun: true })).statuses.map((s) => s.state);

test("applies, stays applied, and reverts", async () => {
  const { source, read } = dirApp({ "a.js": `a("hello");b($1)` });
  const p = patch([{ find: `"hello"`, replace: `"$& bye"` }]);
  expect(await states(source, p)).toEqual(["pending"]);
  expect((await sync(source, [p])).applied).toEqual(["p"]);
  expect(read()).toBe(`a("$& bye");b($1)`);
  expect((await sync(source, [p])).applied).toEqual([]);
  expect((await sync(source, [{ ...p, enabled: false }])).reverted).toEqual(["p"]);
  expect(read()).toBe(`a("hello");b($1)`);
  expect(await states(source, { ...p, enabled: false })).toEqual(["off"]);
});

test("edits that add or remove text", async () => {
  const { source, read } = dirApp({ "a.js": `x();y();z();` });
  const add = patch([{ find: `y();`, replace: `y();added();` }]);
  const remove = patch([{ find: `x();y();`, replace: `x();` }]);
  expect(await states(source, add)).toEqual(["pending"]);
  expect(await states(source, remove)).toEqual(["pending"]);
  await sync(source, [add]);
  expect(read()).toBe(`x();y();added();z();`);
  expect(await states(source, add)).toEqual(["applied"]);
  const twice = patch([{ find: `z();`, replace: `z();z();` }]);
  await sync(source, [twice]);
  expect(read()).toBe(`x();y();added();z();z();`);
  expect(await states(source, twice)).toEqual(["applied"]);
  await sync(source, [{ ...twice, enabled: false }]);
  await sync(source, [{ ...add, enabled: false }, remove]);
  expect(read()).toBe(`x();z();`);
  expect(await states(source, remove)).toEqual(["applied"]);
});

test("conflicts when find is missing or ambiguous, and applies nothing", async () => {
  const { source, read } = dirApp({ "a.js": `f();f();g();` });
  const p = patch([{ find: `g();`, replace: `h();` }, { find: `f();`, replace: `k();` }]);
  const result = await sync(source, [p]);
  expect(result.statuses[0].state).toBe("conflict");
  expect(result.statuses[0].problems).toEqual([`Text to replace appears 2 times in a.js`]);
  expect(read()).toBe(`f();f();g();`);
  expect((await sync(source, [patch([{ find: `nope`, replace: `x` }])])).statuses[0].problems).toEqual([`Text to replace not found in a.js`]);
});

test("globs find the one file that matches", async () => {
  const { source, read } = dirApp({ "assets/hero-Ab12.js": `t("Hi")`, "assets/chat-Cd34.js": `t("Yo")`, ".vite/x-Ef56.js": `v()` });
  const p = patch([{ find: `"Hi"`, replace: `"Hello"` }], { file: "assets/hero-*.js" });
  await sync(source, [p]);
  expect(read("assets/hero-Ab12.js")).toBe(`t("Hello")`);
  // Including in folders that start with a dot.
  expect(await states(source, patch([{ find: `v()`, replace: `w()` }], { file: ".vite/x-*.js" }))).toEqual(["pending"]);
  expect(await states(source, patch([{ find: `t(`, replace: `u(` }], { file: "assets/*.js" }))).toEqual(["conflict"]);
  // `replace` in another matching file isn't this patch applied.
  expect(await states(source, patch([{ find: `"Hello"`, replace: `"Yo"` }], { file: "assets/*.js" }))).toEqual(["conflict"]);
});

test("won't add text that's already there, which turning it off could swap back in the wrong place", async () => {
  const { source, read } = dirApp({ "a.js": `a("Log in");b("Sign in");` });
  const result = await sync(source, [patch([{ find: `"Sign in"`, replace: `"Log in"` }])]);
  expect(result.statuses[0].problems).toEqual([`The new text is already in a.js`]);
  expect(read()).toBe(`a("Log in");b("Sign in");`);
});

test("needs text in find and replace", async () => {
  const { source, read } = dirApp({ "a.js": `keep();drop();` });
  for (const e of [{ find: ``, replace: `x` }, { find: `drop();`, replace: `` }]) {
    expect((await sync(source, [patch([e])])).statuses[0].problems).toEqual([`Every edit needs a file, find and replace`]);
  }
  expect(read()).toBe(`keep();drop();`);
});

test("turning off a partly applied patch takes out the part that's in", async () => {
  const { source, read } = dirApp({ "a.js": `newA();oldB();` });
  const p = patch([{ find: `oldA()`, replace: `newA()` }, { find: `oldB()`, replace: `newB()` }], { enabled: false });
  expect((await sync(source, [p])).statuses[0].state).toBe("off");
  expect(read()).toBe(`oldA();oldB();`);
});

test("applies nothing when edits overlap", async () => {
  const { source, read } = dirApp({ "a.js": `x();y();` });
  const result = await sync(source, [patch([{ find: `x()`, replace: `z()` }, { find: `x();y()`, replace: `w()` }])]);
  expect(result.statuses[0]).toMatchObject({ state: "conflict", problems: [`Its edits overlap`] });
  expect(result.applied).toEqual([]);
  expect(read()).toBe(`x();y();`);
});

test("rewrites app.asar, keeping other files and updating integrity", async () => {
  const { source, read, root } = asarApp({ "a.js": `say("hello")`, "b.js": `other()`, "c.js": `last()` });
  const p = patch([{ find: `"hello"`, replace: `"hello, world"` }], { file: "dir/a.js" });
  expect((await sync(source, [p])).applied).toEqual(["p"]);
  expect(await read("a.js")).toBe(`say("hello, world")`);
  expect(await read("b.js")).toBe(`other()`);
  expect(await read("c.js")).toBe(`last()`);
  const raw = readFileSync(join(root, "Contents/Resources/app.asar"));
  const header = JSON.parse(raw.subarray(16, 16 + raw.readUInt32LE(12)).toString());
  expect(header.files.dir.files["a.js"].integrity.hash).toBe(new Bun.CryptoHasher("sha256").update(`say("hello, world")`).digest("hex"));
  await sync(source, [{ ...p, enabled: false }]);
  expect(await read("a.js")).toBe(`say("hello")`);
});

test("won't write an app.asar an update replaced after Tailor read it", async () => {
  const { source, read, root } = asarApp({ "a.js": `say("hello")` });
  expect(await read("a.js")).toBe(`say("hello")`);
  await source.bytes("dir/a.js");
  const archive = join(root, "Contents/Resources/app.asar");
  copyFileSync(archive, `${archive}.new`);
  renameSync(`${archive}.new`, archive);
  await expect(sync(source, [patch([{ find: `"hello"`, replace: `"bye"` }], { file: "dir/a.js" })])).rejects.toThrow("The app changed while Tailor was patching it");
  expect(await read("a.js")).toBe(`say("hello")`);
});

test("leaves app.asar alone when Electron validates its integrity", async () => {
  const { source, read } = asarApp({ "a.js": `say("hello")` }, "1");
  const p = patch([{ find: `"hello"`, replace: `"bye"` }], { file: "dir/a.js" });
  await expect(sync(source, [p])).rejects.toThrow("checks its own code");
  expect(await read("a.js")).toBe(`say("hello")`);
});

test("swaps a whole file in the bundle and puts the app's own back", async () => {
  const { source } = dirApp({ "a.js": `x()` });
  const icon = join(source.app, "Contents/Resources/icon.icns");
  const read = (path = icon) => readFileSync(path, "utf8");
  writeFileSync(icon, "app icon");
  const purple = join(fakeApp(), "purple.icns");
  writeFileSync(purple, "purple icon");
  const p: Patch = { id: "p", title: "P", enabled: true, edits: [], files: { "Contents/Resources/icon.icns": purple } };

  expect(await states(source, p)).toEqual(["pending"]);
  expect((await sync(source, [p])).applied).toEqual(["p"]);
  expect(read()).toBe("purple icon");
  expect(read(`${icon}.tailor-original`)).toBe("app icon");
  expect(await states(source, p)).toEqual(["applied"]);

  // A new version of the patch's file goes in over the old one.
  writeFileSync(purple, "darker purple icon");
  expect(await states(source, p)).toEqual(["pending"]);
  await sync(source, [p]);
  expect(read()).toBe("darker purple icon");

  // A turned-off patch leaves another patch's file alone.
  const other = join(fakeApp(), "other.icns");
  writeFileSync(other, "other icon");
  await sync(source, [{ ...p, id: "q", enabled: false, files: { "Contents/Resources/icon.icns": other } }, p]);
  expect(read()).toBe("darker purple icon");

  expect((await sync(source, [{ ...p, enabled: false }])).reverted).toEqual(["p"]);
  expect(read()).toBe("app icon");
  expect(await states(source, { ...p, enabled: false })).toEqual(["off"]);
  expect(await states(source, { ...p, files: { "Contents/Resources/gone.icns": purple } })).toEqual(["conflict"]);

  // Turned off, it comes out even when its file changed since, or is gone.
  await sync(source, [p]);
  writeFileSync(purple, "purple icon");
  expect((await sync(source, [{ ...p, enabled: false }])).reverted).toEqual(["p"]);
  expect(read()).toBe("app icon");
  await sync(source, [p]);
  rmSync(purple);
  expect((await sync(source, [{ ...p, enabled: false }])).reverted).toEqual(["p"]);
  expect(read()).toBe("app icon");
});
