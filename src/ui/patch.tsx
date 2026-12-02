import { useState } from "react";
import type { Edit } from "../store";
import type { AppView } from "../watcher";
import { call, confirmAction, inApp, savePatch, useAction, withToken } from "./api";
import { Icon, Menu, MenuItem, Problem } from "./parts";

type Patch = AppView["patches"][number];

export function PatchRow({ app, patch }: { app: AppView; patch: Patch }) {
  // The switch's new value while Tailor applies or reverts the patch.
  const [want, setWant] = useState<boolean>();
  const [open, setOpen] = useState(false);
  const { run } = useAction();
  const fixing = useAction();
  const deleting = useAction();
  const enabled = want ?? patch.enabled;
  const future = app.update?.patches.find((u) => u.id === patch.id);
  const conflict = patch.state === "conflict";
  const status = want !== undefined ? (["gray", want ? "Applying…" : "Turning off…"] as const) : conflict ? (["red", "Conflict"] as const) : undefined;

  async function remove() {
    if (await confirmAction(`Delete “${patch.title}”?`, `Tailor takes it out of ${app.bundle?.name ?? app.id} and moves it to the Trash.`, "Delete")) {
      await deleting.run(() => call(`/api/apps/${app.id}/patches/${patch.id}`, undefined, "DELETE"));
    }
  }

  async function share() {
    const path = await savePatch(`${patch.title.replace(/[/:]/g, "-")}.tailorpatch`);
    if (path) await run(() => call(`/api/apps/${app.id}/patches/${patch.id}/export`, { path }));
  }

  async function toggle() {
    if (want !== undefined) return;
    setWant(!enabled);
    await run(() => call(`/api/apps/${app.id}/patches/${patch.id}`, { enabled: !enabled }));
    setWant(undefined);
  }

  const replaced = Object.entries(patch.files ?? {});
  const files = [...new Set([...patch.edits.map((e) => e.file), ...replaced.map(([target]) => target)].map(basename))];

  return (
    <li className={enabled ? "patch" : "patch off"} aria-busy={deleting.busy}>
      <label className="switch">
        <input type="checkbox" role="switch" aria-label={patch.title} aria-busy={want !== undefined} checked={enabled} onChange={toggle} />
        <span />
      </label>
      <div className="patch-body">
        <div className="patch-head">
          <h3>{patch.title}</h3>
          {status && (
            <span className={`status ${status[0]}`}>
              <span className="dot" />
              {status[1]}
            </span>
          )}
        </div>
        {patch.description && <p className="desc">{patch.description}</p>}
        {conflict && patch.problems.map((p) => <Problem key={p} tone="red" text={p} />)}
        {future?.state === "conflict" && future.problems.map((p) => <Problem key={p} tone="amber" text={`Won’t carry over: ${lower(p)}`} />)}
        <div className="patch-actions">
          <button className="disclose" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name="chevron" />
            {files.length === 1 ? files[0] : `${files.length} files`}
          </button>
          {conflict && fixing.agent && (
            <button className="button small" onClick={() => fixing.run(() => call(`/api/apps/${app.id}/patches/${patch.id}/fix`, {}))} disabled={fixing.busy}>
              {fixing.busy ? "Opening…" : `Fix with ${fixing.agent}`}
            </button>
          )}
        </div>
        {open && (
          <div className="edits">
            {patch.edits.map((e, i) => (
              <EditView key={i} edit={e} />
            ))}
            {replaced.map(([target, file]) => (
              <ReplacementView key={target} app={app} patch={patch} target={target} file={file} />
            ))}
          </div>
        )}
      </div>
      <Menu label={`${patch.title} options`} className="more" trigger={<Icon name="more" />}>
        {inApp && (
          <>
            <MenuItem onSelect={share}>Export…</MenuItem>
            <hr />
          </>
        )}
        <MenuItem danger onSelect={remove}>
          Delete Patch…
        </MenuItem>
      </Menu>
    </li>
  );
}

function Path({ path }: { path: string }) {
  const cut = path.lastIndexOf("/") + 1;
  return (
    <figcaption>
      <span className="dir">{path.slice(0, cut)}</span>
      {path.slice(cut)}
    </figcaption>
  );
}

function ReplacementView({ app, patch, target, file }: { app: AppView; patch: Patch; target: string; file: string }) {
  const image = (side: "old" | "new") => (
    <img src={withToken(`/api/apps/${app.id}/patches/${patch.id}/image?target=${encodeURIComponent(target)}&side=${side}`)} width={64} height={64} alt="" />
  );
  return (
    <figure className="edit">
      <Path path={target} />
      {/\.(icns|png|jpe?g|gif|webp|tiff?|bmp|ico)$/i.test(target) ? (
        <div className="swap">
          {image("old")}
          <Icon name="arrow" />
          {image("new")}
        </div>
      ) : (
        <p className="swap">Replaced with {basename(file)}</p>
      )}
    </figure>
  );
}

function EditView({ edit }: { edit: Edit }) {
  const { before, removed, added, after } = diff(edit.find, edit.replace);
  // A pure insertion or deletion is clear from the row alone, so only what a swap changed is highlighted.
  const swap = removed && added;
  const line = (kind: "del" | "ins", text: string) => (
    <div className={`line ${kind}`}>
      <span className="sign">{kind === "del" ? "−" : "+"}</span>
      <span>
        <span className="ctx">{clip(before, "start")}</span>
        {swap ? <mark>{text}</mark> : text}
        <span className="ctx">{clip(after, "end")}</span>
      </span>
    </div>
  );
  return (
    <figure className="edit">
      <Path path={edit.file} />
      <pre>
        {removed && line("del", removed)}
        {added && line("ins", added)}
      </pre>
    </figure>
  );
}

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const lower = (s: string) => s[0].toLowerCase() + s.slice(1);

// Splits an edit into the text it keeps and the text it swaps.
function diff(a: string, b: string) {
  if (a && b.endsWith(a)) return { before: "", removed: "", added: b.slice(0, -a.length), after: a };
  if (a && b.startsWith(a)) return { before: a, removed: "", added: b.slice(a.length), after: "" };
  if (b && a.endsWith(b)) return { before: "", removed: a.slice(0, -b.length), added: "", after: b };
  if (b && a.startsWith(b)) return { before: b, removed: a.slice(b.length), added: "", after: "" };
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  // Highlight whole words rather than the letters that happen to differ.
  const word = (c?: string) => !!c && /\w/.test(c);
  while (start > 0 && word(a[start - 1]) && (word(a[start]) || word(b[start]))) start--;
  while (end > 0 && word(a.at(-end)) && (word(a.at(-1 - end)) || word(b.at(-1 - end)))) end--;
  return { before: a.slice(0, start), removed: a.slice(start, a.length - end), added: b.slice(start, b.length - end), after: a.slice(a.length - end) };
}

function clip(text: string, side: "start" | "end", max = 60) {
  if (text.length <= max) return text;
  return side === "start" ? `…${text.slice(-max)}` : `${text.slice(0, max)}…`;
}
