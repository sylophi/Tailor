import { existsSync } from "node:fs";
import { copyFile, rename, utimes } from "node:fs/promises";
import { basename, join } from "node:path";
import { writing, type Source } from "./sources";
import type { Edit, Patch } from "./store";

// A patch that's turned off is "off" once its changes are gone, whatever else is in the file.
type PatchState = "applied" | "pending" | "conflict" | "off";
export type PatchStatus = { id: string; state: PatchState; problems: string[] };
type SyncResult = { statuses: PatchStatus[]; applied: string[]; reverted: string[]; seen: string[] };
type PartState = { state: PatchState; problem?: string };

// Lazily loaded file contents of one app, edited in memory until saved.
class Files {
  private contents = new Map<string, string | undefined>();
  private dirty = new Set<string>();
  private all?: Promise<string[]>;
  constructor(readonly source: Source) {}

  // `file` can be a glob, since bundlers put content hashes in file names.
  async resolve(pattern: string) {
    if (!/[*?{[]/.test(pattern)) return [pattern];
    const glob = new Bun.Glob(pattern);
    return (await (this.all ??= this.source.list())).filter((f) => glob.match(f));
  }

  async get(file: string) {
    if (!this.contents.has(file)) {
      const bytes = await this.source.bytes(file);
      this.contents.set(file, bytes && new TextDecoder().decode(bytes));
    }
    return this.contents.get(file);
  }

  set(file: string, content: string) {
    this.contents.set(file, content);
    this.dirty.add(file);
  }

  async save() {
    if (this.dirty.size) await this.source.write(new Map([...this.dirty].map((f) => [f, this.contents.get(f)!])));
  }

  get seen() {
    return [...this.contents.keys()];
  }

  // Undoes every change made after it.
  checkpoint() {
    const contents = new Map(this.contents);
    const dirty = new Set(this.dirty);
    return () => {
      this.contents = contents;
      this.dirty = dirty;
    };
  }
}

function count(haystack: string, needle: string) {
  let n = 0;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) n++;
  return n;
}

function swap(content: string, from: string, to: string) {
  const i = content.indexOf(from);
  return content.slice(0, i) + to + content.slice(i + from.length);
}

async function editState(files: Files, edit: Edit): Promise<PartState & { file?: string }> {
  // Turning a patch off swaps `replace` back for `find`, so neither can be empty.
  if (!edit.file || !edit.find || !edit.replace) return { state: "conflict", problem: "Every edit needs a file, find and replace" };
  const candidates: { file: string; content: string }[] = [];
  for (const file of await files.resolve(edit.file)) {
    const content = await files.get(file);
    if (content !== undefined) candidates.push({ file, content });
  }
  if (!candidates.length) return { state: "conflict", problem: `No file matches ${edit.file}` };
  // Each place `text` appears, as the file it's in.
  const where = (text: string) => candidates.flatMap(({ file, content }) => Array<string>(count(content, text)).fill(file));
  const finds = where(edit.find);
  const replaces = where(edit.replace);
  // Applied, `replace` is there once, and `find` only where `replace` keeps it, as in an edit that adds text.
  if (replaces.length === 1 && finds.length === count(edit.replace, edit.find)) return { state: "applied", file: replaces[0] };
  // `replace` can't be anywhere else yet, or turning the patch off could swap back the wrong one.
  if (finds.length === 1 && replaces.length === count(edit.find, edit.replace)) return { state: "pending", file: finds[0] };
  const name = basename(edit.file);
  return { state: "conflict", problem: finds.length === 1 ? `The new text is already in ${name}` : `Text to replace ${finds.length ? `appears ${finds.length} times` : "not found"} in ${name}` };
}

// A file swapped whole, for what find/replace can't change, like an app's icon. The app's own
// file waits beside it to be put back, and an update, which replaces the whole app, takes both.
type Replacement = { target: string; path: string; file: string };
export const replacements = (app: string, patch: Patch): Replacement[] => Object.entries(patch.files ?? {}).map(([target, file]) => ({ target, path: join(app, target), file }));
export const original = (path: string) => `${path}.tailor-original`;

async function replacementState({ target, path, file }: Replacement): Promise<PartState> {
  if (!existsSync(file)) return { state: "conflict", problem: `${basename(file)} is missing` };
  if (!existsSync(path)) return { state: "conflict", problem: `No file at ${target}` };
  const swapped = existsSync(original(path)) && Buffer.from(await Bun.file(path).bytes()).equals(await Bun.file(file).bytes());
  return { state: swapped ? "applied" : "pending" };
}

async function status(files: Files, patch: Patch): Promise<PatchStatus> {
  const states: PartState[] = [];
  for (const e of patch.edits) states.push(await editState(files, e));
  for (const r of replacements(files.source.app, patch)) states.push(await replacementState(r));
  const problems = states.flatMap((s) => (s.problem ? [s.problem] : []));
  const state = problems.length ? "conflict" : states.every((s) => s.state === "applied") ? "applied" : "pending";
  return { id: patch.id, state, problems };
}

// Brings an app's code in line with the patches: applies enabled ones, reverts disabled ones.
// Conflicting patches are left alone. With dryRun, only reports what would happen.
export async function sync(source: Source, patches: Patch[], { dryRun = false } = {}): Promise<SyncResult> {
  const files = new Files(source);
  const result: SyncResult = { statuses: [], applied: [], reverted: [], seen: [] };
  let replaced = false;
  // Files an enabled patch swaps, which a turned-off one leaves in.
  const claimed = new Set(patches.filter((p) => p.enabled).flatMap((p) => replacements(source.app, p).map((r) => r.path)));
  for (const patch of patches) {
    let s = await status(files, patch);
    if (!dryRun && patch.enabled && s.state === "pending") {
      const undo = files.checkpoint();
      for (const e of patch.edits) {
        const { state, file } = await editState(files, e);
        if (state === "pending") files.set(file!, swap((await files.get(file!))!, e.find, e.replace));
      }
      const edits = [];
      for (const e of patch.edits) edits.push(await editState(files, e));
      if (edits.every((e) => e.state === "applied")) {
        for (const r of replacements(source.app, patch)) {
          if ((await replacementState(r)).state !== "pending") continue;
          await writing(async () => {
            // A newer version of the patch's file goes over the older one, and the app's own stays put.
            if (!existsSync(original(r.path))) await copyFile(r.path, original(r.path));
            await copyFile(r.file, r.path);
          });
          replaced = true;
        }
        result.applied.push(patch.id);
        s = { ...s, state: "applied" };
      } else {
        // Edits that change each other's text would leave it half applied.
        undo();
        s = { ...s, state: "conflict", problems: ["Its edits overlap"] };
      }
    } else if (!dryRun && !patch.enabled) {
      let reverted = false;
      for (const e of patch.edits) {
        const { state, file } = await editState(files, e);
        if (state === "applied") {
          files.set(file!, swap((await files.get(file!))!, e.replace, e.find));
          reverted = true;
        }
      }
      for (const r of replacements(source.app, patch)) {
        if (!existsSync(original(r.path)) || claimed.has(r.path)) continue;
        await writing(() => rename(original(r.path), r.path));
        replaced = reverted = true;
      }
      if (reverted) result.reverted.push(patch.id);
      s = await status(files, patch);
    }
    if (!patch.enabled && s.state !== "applied") s = { id: patch.id, state: "off", problems: [] };
    result.statuses.push(s);
  }
  await files.save();
  // Finder and the Dock look again at an app that changed, so they show a new icon.
  if (replaced) await writing(() => utimes(source.app, new Date(), new Date()));
  return { ...result, seen: files.seen };
}
