import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { AgentChoices } from "../agents";
import type { FoundApp } from "../mac";
import type { State } from "../server";
import type { AppView, LogEntry } from "../watcher";
import { ActionsContext, allowPermission, call, chooseApp, choosePatch, confirmAction, inApp, openedPatches, readPermissions, reopen, useAction, type Permission, type Permissions } from "./api";
import { AppIcon, Callout, Icon, Mark, Menu, MenuItem } from "./parts";
import { PatchRow } from "./patch";

document.documentElement.classList.toggle("in-app", inApp);

type Toast = { message: string; error?: boolean; id: number };

function App() {
  const [state, setState] = useState<State>();
  const [down, setDown] = useState(false);
  const [choices, setChoices] = useState<AgentChoices>();
  const [toast, setToast] = useState<Toast>();
  const [adding, setAdding] = useState(false);
  const [permissions, setPermissions] = useState<Permissions>();
  const terminal = choices?.terminals.find((t) => t.id === choices.terminal);

  useEffect(() => {
    const poll = () => call("/api/state").then((s) => (setState(s), setDown(false)), () => setDown(true));
    poll();
    const timer = setInterval(poll, 2000);
    const agents = () => call<AgentChoices>("/api/agents").then(setChoices, () => {});
    agents();
    // Someone back from installing an agent, or from letting Tailor in under App Management, expects it to notice.
    const focus = () => {
      agents();
      call("/api/retry", {}).then(setState, () => {});
    };
    window.addEventListener("focus", focus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, []);

  // macOS doesn't say when they change, and they change in System Settings, so they're read
  // again whenever the window comes back to the front.
  useEffect(() => {
    if (!inApp || !choices) return;
    const read = () => readPermissions(terminal?.path).then(setPermissions, () => {});
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [choices, terminal?.path]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), toast.error ? 6000 : 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const apps = state?.apps ?? [];

  const actions = {
    setState,
    toast: (message: string, error?: boolean) => setToast({ message, error, id: Date.now() }),
    agent: choices?.agents.find((a) => a.id === choices.agent)?.label,
  };

  return (
    <ActionsContext value={actions}>
      <main>
        <header className="top">
          <Mark />
          <h1>Tailor</h1>
          <div className="top-actions">
            {choices && <AgentMenu choices={choices} onChange={setChoices} />}
            <button className="button" onClick={() => setAdding(true)}>
              <Icon name="plus" />
              Add App
            </button>
          </div>
        </header>

        {down && (
          <Callout tone="red" icon="alert" title="Can’t reach Tailor">
            {inApp ? "Quit Tailor and open it again." : <>Start it again with <code>bun src/cli.ts serve</code>.</>}
          </Callout>
        )}
        {state &&
          (apps.length ? (
            apps.map((app) => <AppCard key={app.id} app={app} appManagement={permissions?.appManagement} />)
          ) : (
            <div className="card empty">
              <strong>No apps yet</strong>
              <button className="button primary" onClick={() => setAdding(true)}>
                Add an App…
              </button>
            </div>
          ))}
        {permissions && (
          <PermissionList
            permissions={permissions}
            terminal={terminal?.label}
            allow={(p) => allowPermission(p, terminal?.path).then(setPermissions, () => {})}
          />
        )}
        {state && <Activity log={state.log} apps={apps} />}
      </main>
      {inApp && <OpenedPatches />}
      {adding && <AddAppSheet added={apps.map((a) => a.path)} onClose={() => setAdding(false)} />}
      {toast && (
        <div key={toast.id} className="toast" role="status">
          {toast.error && <Icon name="alert" />}
          {toast.message}
        </div>
      )}
    </ActionsContext>
  );
}

// Patches shared with the person, opened from Finder.
function OpenedPatches() {
  const importShared = useImport();
  useEffect(() => {
    const take = async () => {
      for (const path of await openedPatches()) await importShared(path);
    };
    take();
    window.addEventListener("tailor-open", take);
    return () => window.removeEventListener("tailor-open", take);
  }, []);
  return null;
}

// Imports a shared patch once the person agrees, into `app`, or else the app it was made for.
function useImport() {
  const { run } = useAction();
  return (path: string, app?: string) =>
    run(async () => {
      type Found = { app: string; name: string; title: string; description?: string; exists: boolean };
      const found = await call<Found>("/api/import", { path, app });
      const title = found.exists ? `Replace “${found.title}” in ${found.name}?` : `Add “${found.title}” to ${found.name}?`;
      const trust = `A patch can change anything ${found.name} does, so only add ones from people you trust.`;
      if (!(await confirmAction(title, found.description ? `${found.description}\n\n${trust}` : trust, found.exists ? "Replace" : "Add", false))) return;
      return call("/api/import", { path, app: found.app, confirmed: true });
    });
}

function AgentMenu({ choices, onChange }: { choices: AgentChoices; onChange(choices: AgentChoices): void }) {
  const { toast } = useAction();
  const agent = choices.agents.find((a) => a.id === choices.agent);
  const terminal = choices.terminals.find((t) => t.id === choices.terminal);
  const choose = (setting: Partial<Pick<AgentChoices, "agent" | "terminal">>) =>
    call<AgentChoices>("/api/agents", setting).then(onChange, (e) => toast(e.message, true));

  return (
    <Menu
      label="Agent"
      className="button quiet"
      trigger={
        <>
          <Icon name="terminal" />
          {agent ? `${agent.label} in ${terminal?.label}` : "No Agent"}
          <Icon name="chevronDown" />
        </>
      }
    >
      {agent ? (
        <>
          <p className="menu-label">Agent</p>
          {choices.agents.map((a) => (
            <MenuItem key={a.id} checked={a.id === choices.agent} onSelect={() => choose({ agent: a.id })}>
              {a.label}
            </MenuItem>
          ))}
          <hr />
          <p className="menu-label">Opens In</p>
          {choices.terminals.map((t) => (
            <MenuItem key={t.id} checked={t.id === choices.terminal} onSelect={() => choose({ terminal: t.id })}>
              {t.label}
            </MenuItem>
          ))}
        </>
      ) : (
        <p className="menu-note">Install Claude Code, Codex or Antigravity to write and fix patches by describing them.</p>
      )}
    </Menu>
  );
}

function AddAppSheet({ added, onClose }: { added: string[]; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [found, setFound] = useState<FoundApp[]>();
  const { busy, run } = useAction();

  useEffect(() => {
    ref.current?.showModal();
    // The sheet itself takes focus, rather than ringing its first button.
    ref.current?.focus();
    call<FoundApp[]>("/api/discover").then(setFound, () => setFound([]));
  }, []);

  async function add(path: string) {
    if (await run(() => call("/api/apps", { path }))) onClose();
  }

  async function other() {
    const path = await chooseApp();
    if (path) await add(path);
  }

  return (
    <dialog ref={ref} className="sheet" tabIndex={-1} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <h2>Add an App</h2>
      <ul className="found" aria-busy={!found}>
        {!found && <li className="found-none">Looking for Electron apps…</li>}
        {found?.length === 0 && <li className="found-none">No Electron apps in Applications</li>}
        {found?.map((app) => {
          const isAdded = added.includes(app.path);
          return (
            <li key={app.path}>
              <button disabled={busy || isAdded || !!app.refused} onClick={() => add(app.path)}>
                <AppIcon path={app.path} name={app.name} size={32} />
                <span className="found-text">
                  <span>{app.name}</span>
                  <span className="found-meta">{app.refused ? "Checks its own code, so Tailor can’t patch it" : app.version}</span>
                </span>
                {isAdded && <span className="found-added">Added</span>}
              </button>
            </li>
          );
        })}
      </ul>
      <footer>
        {inApp && (
          <button className="button" onClick={other} disabled={busy}>
            Choose Another App…
          </button>
        )}
        <button className="button" onClick={onClose}>
          Cancel
        </button>
      </footer>
    </dialog>
  );
}

function AppCard({ app, appManagement }: { app: AppView; appManagement?: Permissions["appManagement"] }) {
  const name = app.bundle?.name ?? app.id;
  const folder = app.path.slice(0, app.path.lastIndexOf("/"));
  const broken = app.update?.patches.filter((u) => u.state === "conflict").length ?? 0;
  const restarting = useAction();
  const removing = useAction();
  const { run } = useAction();
  const importShared = useImport();
  // Opens the app, quitting it first when it's running.
  const restart = () => restarting.run(() => call(`/api/apps/${app.id}/restart`, {}));

  async function importInto() {
    const path = await choosePatch();
    if (path) await importShared(path, app.id);
  }

  async function remove() {
    if (await confirmAction(`Remove ${name} from Tailor?`, "Tailor turns off its patches and moves them to the Trash.", "Remove")) {
      await removing.run(() => call(`/api/apps/${app.id}`, undefined, "DELETE"));
    }
  }

  return (
    <section className="card" aria-busy={removing.busy}>
      <div className="app">
        <AppIcon path={app.path} name={name} size={40} changed={app.iconChanged} />
        <div className="app-text">
          <h2>{name}</h2>
          <div className="meta">
            {app.bundle && <span>{app.bundle.version}</span>}
            {folder !== "/Applications" && (
              <span className="path" title={app.path}>
                {folder}
              </span>
            )}
          </div>
        </div>
        <Menu label={`${name} options`} className="more" trigger={<Icon name="more" />}>
          {inApp && <MenuItem onSelect={importInto}>Import Patch…</MenuItem>}
          <MenuItem onSelect={() => run(() => call(`/api/apps/${app.id}/reveal`, {}))}>Show Patches in Finder</MenuItem>
          <hr />
          <MenuItem checked={!!app.restartAfterUpdate} onSelect={() => run(() => call(`/api/apps/${app.id}`, { restartAfterUpdate: !app.restartAfterUpdate }))}>
            Restart After Updates
          </MenuItem>
          <hr />
          <MenuItem danger onSelect={remove}>
            Remove from Tailor…
          </MenuItem>
        </Menu>
      </div>

      {app.error && (
        <Callout tone="red" icon="alert" title={`Can’t patch ${name}`}>
          {app.error}
        </Callout>
      )}
      {app.refused && appManagement === "allowed" && (
        <Callout
          tone="red"
          icon="lock"
          title={`Reopen Tailor to change ${name}`}
          action={
            <button className="button small" onClick={reopen}>
              Reopen
            </button>
          }
        >
          macOS lets Tailor change apps now, from its next launch.
        </Callout>
      )}
      {app.refused && appManagement !== "allowed" && (
        <Callout
          tone="red"
          icon="lock"
          title={`macOS stopped Tailor from changing ${name}`}
          action={
            <a className="button small" href="x-apple.systempreferences:com.apple.preference.security?Privacy_AppBundles">
              Open System Settings
            </a>
          }
        >
          Turn on Tailor under App Management.
        </Callout>
      )}
      {app.update && (
        <Callout tone={broken ? "amber" : "blue"} icon="download" title={`Version ${app.update.version} installs when you quit ${name}`}>
          {broken ? `${broken} ${broken === 1 ? "patch won’t" : "patches won’t"} carry over.` : "All patches carry over."}
        </Callout>
      )}
      {app.waiting && (
        <Callout
          tone="gray"
          icon="clock"
          title={`Open ${name} once to reapply patches`}
          action={
            <button className="button small" disabled={restarting.busy} onClick={restart}>
              Open
            </button>
          }
        >
          macOS verifies {app.bundle?.version} on first launch.
        </Callout>
      )}
      {app.restart && (
        <Callout
          tone="blue"
          icon="refresh"
          title={`Restart ${name} to load your changes`}
          action={
            <button className="button small" disabled={restarting.busy} onClick={restart}>
              {restarting.busy ? "Restarting…" : "Restart"}
            </button>
          }
        />
      )}

      {app.patches.length > 0 && (
        <ul className="patches">
          {app.patches.map((p) => (
            <PatchRow key={p.id} app={app} patch={p} />
          ))}
        </ul>
      )}
      {!app.error && <Composer app={app} name={name} />}
    </section>
  );
}

// Asks the person's agent for a new patch, in their own words, or opens it to talk one through.
function Composer({ app, name }: { app: AppView; name: string }) {
  const [request, setRequest] = useState("");
  const { busy, run, agent } = useAction();

  if (!agent) return app.patches.length ? null : <p className="none">No patches yet</p>;

  async function ask(e: FormEvent) {
    e.preventDefault();
    if (await run(() => call(`/api/apps/${app.id}/ask`, { request }))) setRequest("");
  }

  return (
    <form className="composer" onSubmit={ask}>
      <input value={request} onChange={(e) => setRequest(e.target.value)} placeholder={`Describe a change to ${name}…`} aria-label={`Describe a change to ${name}`} />
      <button className="button primary small" disabled={busy}>
        {busy ? "Opening…" : request.trim() ? `Ask ${agent}` : `Open ${agent}`}
      </button>
    </form>
  );
}

const PERMISSIONS: { id: Permission; name: string; why: (terminal?: string) => string; ask?: boolean }[] = [
  { id: "appManagement", name: "App Management", why: () => "To change the apps you add" },
  { id: "notifications", name: "Notifications", why: () => "To tell you when a patch stops applying", ask: true },
  { id: "automation", name: "Automation", why: (terminal) => `To open your agent in ${terminal}`, ask: true },
];

function PermissionList({ permissions, terminal, allow }: { permissions: Permissions; terminal?: string; allow(permission: Permission): Promise<void> }) {
  const [asking, setAsking] = useState<Permission>();
  return (
    <section>
      <div className="section-head">
        <h2 className="section">Permissions</h2>
      </div>
      <ul className="card permissions">
        {PERMISSIONS.filter((p) => permissions[p.id]).map((p) => (
          <li key={p.id}>
            <div>
              <strong>{p.name}</strong>
              <span>{p.why(terminal)}</span>
            </div>
            {permissions[p.id] === "allowed" ? (
              <span className="status green">
                <span className="dot" />
                Allowed
              </span>
            ) : (
              <button
                className="button small"
                disabled={asking === p.id}
                onClick={async () => {
                  setAsking(p.id);
                  await allow(p.id);
                  setAsking(undefined);
                }}
              >
                {p.ask && permissions[p.id] === "unknown" ? "Allow…" : "Open System Settings"}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Activity({ log, apps }: { log: LogEntry[]; apps: AppView[] }) {
  const byId = new Map(apps.map((a) => [a.id, a]));
  // A removed app's history goes with it.
  const shown = log.filter((e) => byId.has(e.app));
  const { busy, run } = useAction();
  const days = new Map<string, LogEntry[]>();
  for (const e of shown) {
    const day = new Date(e.time).toDateString();
    days.set(day, [...(days.get(day) ?? []), e]);
  }

  return (
    <section>
      <div className="section-head">
        <h2 className="section">Activity</h2>
        {log.length > 0 && (
          <button className="button quiet small" disabled={busy} onClick={() => run(() => call("/api/log", undefined, "DELETE"))}>
            Clear
          </button>
        )}
      </div>
      <div className="card log">
        {!shown.length && <p className="none">Nothing yet</p>}
        {[...days].map(([day, entries]) => (
          <div key={day} className="day">
            <h3>{dayLabel(new Date(day))}</h3>
            <ul>
              {entries.map((e) => {
                const app = byId.get(e.app)!;
                return (
                  <li key={e.time + e.message}>
                    <AppIcon path={app.path} name={app.bundle?.name ?? app.id} size={18} changed={app.iconChanged} />
                    <span>{e.message}</span>
                    <time dateTime={e.time}>{new Date(e.time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

function dayLabel(day: Date) {
  const days = Math.round((new Date(new Date().toDateString()).getTime() - day.getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
}

createRoot(document.getElementById("root")!).render(<App />);
