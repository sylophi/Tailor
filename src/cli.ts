#!/usr/bin/env bun
import { resolve } from "node:path";
import { writeInstructions } from "./agents";
import { sync, type PatchStatus } from "./patches";
import { addApp, appIds, home, loadApp, readBundle, type Patch } from "./store";
import { serve } from "./server";
import { extract, openSource } from "./sources";
import { notifyWithOsascript, summarize, Watcher } from "./watcher";

const usage = `tailor: keep your changes to Electron apps applied across updates

  tailor add <App.app>              start keeping patches for an app
  tailor status                     show every app and the state of its patches
  tailor check <app> <Other.app>    check whether an app's patches apply to another build
  tailor extract <app> <dir>        copy an app's code into a folder, to read and search it
  tailor serve [--port 4646]        keep patches applied, notify about conflicts, serve the UI
  tailor serve --app                the same, for Tailor.app: events go to stdout as JSON lines

Patches live in ${home}/apps/<app>/patches/`;

const [cmd, ...args] = process.argv.slice(2);
const needs = { add: 1, check: 2, extract: 2 }[cmd as string] ?? 0;

// A command that fails says why and nothing else, for the person or agent who ran it.
if (cmd !== "serve") {
  process.on("uncaughtException", (e) => {
    console.error(e.message);
    process.exit(1);
  });
}

function print(name: string, statuses: PatchStatus[], patches: Patch[]) {
  console.log(name);
  if (!statuses.length) console.log("  (no patches)");
  for (const [i, s] of statuses.entries()) {
    const mark = { applied: "✓", pending: "·", conflict: "✗", off: " " }[s.state];
    console.log(`  ${mark} ${s.state.padEnd(8)} ${patches[i].title}`);
    for (const p of s.problems) console.log(`               ${p}`);
  }
}

switch (args.length < needs ? "help" : cmd) {
  case "add": {
    const { id, dir, bundle } = await addApp(resolve(args[0]));
    console.log(`Added ${bundle.name} ${bundle.version} as "${id}". Patches go in ${dir}/patches/`);
    break;
  }
  // Only reports: the app, or `serve`, applies patches, and knows when it's safe to.
  case "status": {
    for (const id of await appIds()) {
      try {
        const app = await loadApp(id);
        const bundle = readBundle(app.path);
        const result = await sync(openSource(app.path), app.patches, { dryRun: true });
        print(`${bundle.name} ${bundle.version}  ${app.path}`, result.statuses, app.patches);
      } catch (e) {
        console.log(`${id}  ${(e as Error).message}`);
      }
    }
    break;
  }
  case "check": {
    const app = await loadApp(args[0]);
    const bundle = readBundle(resolve(args[1]));
    const enabled = app.patches.filter((p) => p.enabled);
    const result = await sync(openSource(resolve(args[1])), enabled, { dryRun: true });
    print(`${bundle.name} ${bundle.version}  ${args[1]}`, result.statuses, enabled);
    process.exitCode = result.statuses.some((s) => s.state === "conflict") ? 1 : 0;
    break;
  }
  case "extract": {
    const app = await loadApp(args[0]);
    const n = await extract(openSource(app.path), resolve(args[1]));
    console.log(`Extracted ${n} files from ${app.path} to ${resolve(args[1])}`);
    break;
  }
  case "serve": {
    const inApp = args.includes("--app");
    const i = args.indexOf("--port");
    const emit = (event: object) => console.log(JSON.stringify(event));
    if (inApp) {
      // The app holds the other end of stdin, so this ends with it, however it ends.
      process.stdin.on("end", () => process.exit());
      process.stdin.resume();
    }
    let last = "";
    const changed = () => {
      const status = summarize([...watcher.views.values()]);
      if (JSON.stringify(status) === last) return;
      last = JSON.stringify(status);
      emit({ type: "status", ...status });
    };
    const watcher: Watcher = new Watcher(inApp ? { notify: (notice) => emit({ type: "notify", ...notice }), changed } : { notify: notifyWithOsascript });
    await writeInstructions();
    await watcher.start();
    const { url } = serve(watcher, i !== -1 ? Number(args[i + 1]) : inApp ? 0 : 4646);
    if (inApp) {
      // With no apps nothing has changed yet, and the menu bar still waits on a first status.
      changed();
      emit({ type: "ready", url });
    }
    else console.log(`Watching ${watcher.views.size} app(s). UI at ${url}`);
    break;
  }
  default:
    console.log(usage);
}
