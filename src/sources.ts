import { existsSync } from "node:fs";
import { rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Where an app keeps its code: a plain folder, or an app.asar archive.
export interface Source {
  // The .app it belongs to.
  readonly app: string;
  list(): Promise<string[]>;
  bytes(file: string): Promise<Uint8Array | undefined>;
  write(changes: Map<string, string>): Promise<void>;
  // Paths whose stat changes when any of `files` change.
  watchPaths(files: string[]): string[];
}

// macOS keeps Tailor out of other apps until it's allowed under Privacy & Security > App Management.
export class WriteRefused extends Error {
  constructor() {
    super("macOS stopped Tailor from changing the app");
  }
}

export async function writing(fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw code === "EPERM" || code === "EACCES" ? new WriteRefused() : e;
  }
}

export function openSource(appPath: string): Source {
  const resources = join(appPath, "Contents/Resources");
  if (existsSync(join(resources, "app"))) return new DirSource(appPath);
  if (existsSync(join(resources, "app.asar"))) return new AsarSource(appPath);
  throw new Error(`${appPath} doesn't look like an Electron app`);
}

export async function extract(source: Source, dir: string) {
  const files = await source.list();
  for (const file of files) await Bun.write(join(dir, file), (await source.bytes(file))!);
  return files.length;
}

class DirSource implements Source {
  private root: string;

  constructor(readonly app: string) {
    this.root = join(app, "Contents/Resources/app");
  }

  list() {
    return Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: this.root, dot: true }));
  }

  async bytes(file: string) {
    const f = Bun.file(join(this.root, file));
    return (await f.exists()) ? f.bytes() : undefined;
  }

  write(changes: Map<string, string>) {
    return writing(async () => {
      for (const [file, content] of changes) await writeFile(join(this.root, file), content);
    });
  }

  watchPaths(files: string[]) {
    return [this.root, ...files.map((f) => join(this.root, f))];
  }
}

type Integrity = { algorithm: string; hash: string; blockSize: number; blocks: string[] };
type Entry = { size: number; offset?: string; unpacked?: boolean; link?: string; integrity?: Integrity };

// An asar archive is a JSON header (wrapped in Chromium "pickles") followed by the packed files.
// Large or native files can live next to it in app.asar.unpacked.
class AsarSource implements Source {
  private archive: string;
  private parsed?: Promise<{ header: unknown; dataStart: number; entries: Map<string, Entry>; read: string }>;

  constructor(readonly app: string) {
    this.archive = join(app, "Contents/Resources/app.asar");
  }

  private load() {
    return (this.parsed ??= (async () => {
      const file = Bun.file(this.archive);
      const read = await this.identity();
      const sizes = new DataView(await file.slice(0, 16).arrayBuffer());
      const header = JSON.parse(await file.slice(16, 16 + sizes.getUint32(12, true)).text());
      const entries = new Map<string, Entry>();
      const walk = (node: { files: Record<string, any> }, prefix: string) => {
        for (const [name, child] of Object.entries(node.files)) child.files ? walk(child, `${prefix}${name}/`) : entries.set(prefix + name, child);
      };
      walk(header, "");
      return { header, dataStart: 8 + sizes.getUint32(4, true), entries, read };
    })());
  }

  private async identity() {
    const { ino, mtimeMs } = await stat(this.archive);
    return `${ino}:${mtimeMs}`;
  }

  async list() {
    const { entries } = await this.load();
    return [...entries].filter(([, e]) => !e.link).map(([file]) => file);
  }

  async bytes(file: string) {
    const { entries, dataStart } = await this.load();
    const entry = entries.get(file);
    if (!entry || entry.link) return undefined;
    if (entry.unpacked) return Bun.file(join(`${this.archive}.unpacked`, file)).bytes();
    const start = dataStart + Number(entry.offset);
    return Bun.file(this.archive).slice(start, start + entry.size).bytes();
  }

  async write(changes: Map<string, string>) {
    // An update can turn the check on for an app that didn't have it.
    if (await validatesAsarIntegrity(this.app)) throw new Error("The app now checks its own code, so Tailor can't patch it");
    try {
      const { header, dataStart, entries, read } = await this.load();
      // An update that installed since moved every file, so Tailor starts over on the new archive.
      if ((await this.identity()) !== read) throw new Error("The app changed while Tailor was patching it");
      const archive = await Bun.file(this.archive).bytes();
      const encoded = new Map([...changes].map(([file, content]) => [file, new TextEncoder().encode(content)]));
      for (const [file, bytes] of encoded) {
        const entry = entries.get(file)!;
        entry.size = bytes.length;
        if (entry.integrity) entry.integrity = integrity(bytes, entry.integrity.blockSize);
        if (entry.unpacked) await writing(() => writeFile(join(`${this.archive}.unpacked`, file), bytes));
      }

      // Repack every packed file in its original order, swapping in the changed ones.
      const packed = [...entries].filter(([, e]) => !e.unpacked && !e.link).sort(([, a], [, b]) => Number(a.offset) - Number(b.offset));
      const chunks: Uint8Array[] = [];
      let offset = 0;
      for (const [file, entry] of packed) {
        const start = dataStart + Number(entry.offset);
        const bytes = encoded.get(file) ?? archive.subarray(start, start + entry.size);
        entry.offset = String(offset);
        offset += bytes.length;
        chunks.push(bytes);
      }

      const json = new TextEncoder().encode(JSON.stringify(header));
      const padded = Math.ceil(json.length / 4) * 4;
      const prefix = new Uint8Array(16 + padded);
      const view = new DataView(prefix.buffer);
      view.setUint32(0, 4, true);
      view.setUint32(4, 8 + padded, true);
      view.setUint32(8, 4 + padded, true);
      view.setUint32(12, json.length, true);
      prefix.set(json, 16);

      // A running app keeps reading the archive it opened and sees the new one on its next launch.
      await writing(async () => {
        const out = Bun.file(`${this.archive}.tailor`).writer();
        for (const chunk of [prefix, ...chunks]) out.write(chunk);
        await out.end();
        await rename(`${this.archive}.tailor`, this.archive);
      });
    } finally {
      this.parsed = undefined;
    }
  }

  watchPaths() {
    return [this.archive];
  }
}

function integrity(bytes: Uint8Array, blockSize: number): Integrity {
  const sha256 = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
  const blocks = [];
  for (let i = 0; i < bytes.length; i += blockSize) blocks.push(sha256(bytes.subarray(i, i + blockSize)));
  return { algorithm: "SHA256", hash: sha256(bytes), blockSize, blocks };
}

// Electron's build-time switches ("fuses") sit after a sentinel in the framework binary,
// one byte each. EnableEmbeddedAsarIntegrityValidation is the fifth. The binary is some 200 MB,
// so it's read a piece at a time, and the answer is kept until the file changes.
const fuses = new Map<string, boolean>();

export async function validatesAsarIntegrity(appPath: string) {
  const path = join(appPath, "Contents/Frameworks/Electron Framework.framework/Electron Framework");
  // Without Electron's framework there are no fuses to check.
  const info = await stat(path).catch(() => undefined);
  if (!info) return false;
  const key = `${path}:${info.ino}:${info.mtimeMs}`;
  if (!fuses.has(key)) {
    fuses.set(key, (await fuseByte(path, 4)) === "1".charCodeAt(0));
  }
  return fuses.get(key)!;
}

// The fuse at `index`, after the sentinel, a version byte and a count byte.
async function fuseByte(path: string, index: number) {
  const sentinel = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
  const at = sentinel.length + 2 + index;
  let rest = Buffer.alloc(0);
  for await (const chunk of Bun.file(path).stream()) {
    const buffer = Buffer.concat([rest, chunk]);
    const i = buffer.indexOf(sentinel);
    if (i !== -1 && i + at < buffer.length) return buffer[i + at];
    // Kept for the next piece: a sentinel it cuts in two, or the fuses after one it found.
    rest = buffer.subarray(i !== -1 ? i : Math.max(0, buffer.length - sentinel.length));
  }
}
