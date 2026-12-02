import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { applicationDirs } from "./mac";
import { extract, openSource } from "./sources";
import { appDir, home, loadSettings, run } from "./store";
import type { AppView } from "./watcher";

// The person's own coding agent, opened in their own terminal in Tailor's folder, where
// AGENTS.md tells it how patches work and `apps/<app>/code` holds the app's code to read.

// Each agent's command, which the prompt follows.
const AGENTS = {
  claude: { label: "Claude Code", command: "claude" },
  codex: { label: "Codex", command: "codex" },
  agy: { label: "Antigravity", command: "agy -i" },
};
const TERMINALS = {
  terminal: { label: "Terminal", app: "/System/Applications/Utilities/Terminal.app" },
  ghostty: { label: "Ghostty", app: "Ghostty.app" },
  iterm: { label: "iTerm", app: "iTerm.app" },
  cmux: { label: "cmux", app: "cmux.app" },
};
type AgentId = keyof typeof AGENTS;
type TerminalId = keyof typeof TERMINALS;
type Choice<Id> = { id: Id; label: string };
// A terminal's `path` is where it's installed, for asking macOS whether Tailor may use it.
export type AgentChoices = { agents: Choice<AgentId>[]; terminals: (Choice<TerminalId> & { path: string })[]; agent?: AgentId; terminal: TerminalId };

export async function agentChoices(): Promise<AgentChoices> {
  const PATH = await (loginPath ??= readLoginPath());
  const agents = (Object.keys(AGENTS) as AgentId[]).filter((id) => Bun.which(id, { PATH })).map((id) => ({ id, label: AGENTS[id].label }));
  const terminals = (Object.keys(TERMINALS) as TerminalId[]).flatMap((id) => {
    const path = [TERMINALS[id].app, ...applicationDirs.map((dir) => join(dir, TERMINALS[id].app))].find(existsSync);
    return path ? [{ id, label: TERMINALS[id].label, path }] : [];
  });
  const settings = await loadSettings();
  return {
    agents,
    terminals,
    agent: agents.find((a) => a.id === settings.agent)?.id ?? agents[0]?.id,
    terminal: terminals.find((t) => t.id === settings.terminal)?.id ?? "terminal",
  };
}

// Apps opened from Finder get a bare PATH, and agents are usually on the one the person's shell sets up.
// Starting their shell can take a while, so it's done once. The answer comes back in a file: something
// the shell starts in the background could hold its output open, and a pipe would never end.
let loginPath: Promise<string> | undefined;

async function readLoginPath() {
  const file = join(tmpdir(), `tailor-path-${process.pid}`);
  const env = { ...process.env, TAILOR_PATH_FILE: file };
  await Bun.spawn([process.env.SHELL || "/bin/zsh", "-lic", 'printf %s "$PATH" > "$TAILOR_PATH_FILE"'], { env, stdio: ["ignore", "ignore", "ignore"], timeout: 5000 }).exited;
  const path = await Bun.file(file).text().catch(() => "");
  await rm(file, { force: true });
  return path.trim() || process.env.PATH || "";
}

export async function askAgent(app: AppView, prompt: string) {
  const choices = await agentChoices();
  if (!choices.agent) throw new Error("Install Claude Code, Codex or Antigravity to ask an agent");
  const code = join(appDir(app.id), "code");
  await rm(code, { recursive: true, force: true });
  await extract(openSource(app.path), code);
  openInTerminal(choices.terminal, `${AGENTS[choices.agent].command} ${quote(prompt)}`);
  return { message: `Opened ${AGENTS[choices.agent].label} in ${TERMINALS[choices.terminal].label}` };
}

export const changePrompt = (app: AppView, request: string) => `Write a Tailor patch for ${app.bundle?.name} (apps/${app.id}): ${request}`;

export const sessionPrompt = (app: AppView) => `I'd like to work on Tailor patches for ${app.bundle?.name} (apps/${app.id}). Ask me what I want to change.`;

export const fixPrompt = (app: AppView, patch: AppView["patches"][number]) =>
  `The Tailor patch “${patch.title}” (apps/${app.id}/patches/${patch.id}.json) no longer applies to ${app.bundle?.name} ${app.bundle?.version}: ${patch.problems.join(". ")}. Update it so it applies again and still does what it says.`;

// Tailor's folder is where the agent works, so it's trusted once rather than once per app.
// Written each time Tailor starts, so they're this version's, even for an agent opened by hand.
export async function writeInstructions() {
  await Bun.write(join(home, "AGENTS.md"), instructions(cliCommand()));
  await Bun.write(join(home, "CLAUDE.md"), "@AGENTS.md\n");
}

// How the agent runs this Tailor: the app's own binary, or the source in development.
function cliCommand() {
  const cli = basename(process.execPath) === "bun" ? `${quote(process.execPath)} ${quote(join(import.meta.dir, "cli.ts"))}` : quote(process.execPath);
  return process.env.TAILOR_HOME ? `TAILOR_HOME=${quote(home)} ${cli}` : cli;
}

const instructions = (cli: string) => `# Tailor

Tailor keeps changes to Electron apps applied across updates. Each change is a
patch: find/replace edits to the app's code, or files swapped whole, which
Tailor puts back whenever an update undoes them. You were opened from Tailor to write or fix a patch.

## Where things are

- \`apps/<app>/app.json\`: where the app is installed.
- \`apps/<app>/patches/<name>.json\`: one patch per file. Tailor applies a new
  or changed patch within a few seconds.
- \`apps/<app>/code/\`: a copy of the app's code at its installed version, with
  its current patches applied. Read and search it to find what to change.
  Changing the copy, or the app itself, does nothing.

## A patch

\`\`\`json
{
  "title": "Purple accent",
  "description": "Turns buttons and focus rings purple.",
  "edits": [
    {
      "file": "dist/index.html",
      "find": "</head>",
      "replace": "<style>:root { --primary: #7c3aed }</style></head>"
    }
  ]
}
\`\`\`

- \`file\` is relative to \`code/\`. It can be a glob, since bundlers put content
  hashes in file names that change every release: \`assets/index-*.js\`.
- \`find\` must appear exactly once in the files \`file\` matches, and
  \`replace\` must not appear there yet, other than inside \`find\`.
- Neither can be empty: to remove text, keep a little of what's around it in
  both.
- Anchor on what survives a rebuild: strings, CSS selectors, property names.
  Minified names like \`Ae.createElement\` change between releases.
- To add CSS, insert it before \`</head>\` or before a stylesheet's
  \`/*# sourceMappingURL=… */\` comment.
- The person sees the title and description in Tailor: keep the title short
  and the description to one sentence about what changes for them.
- To change or fix a patch, edit its file rather than adding another. Tailor
  takes the old version out first, so \`find\` is still the text without it.

## Replacing a file

Find/replace only works on text. For an image, like the app's icon, a patch can
swap the whole file instead, from a file you put next to it in \`patches/\`:

\`\`\`json
{
  "title": "Purple icon",
  "description": "Gives the app a purple icon.",
  "files": { "Contents/Resources/icon.icns": "purple-icon.icns" }
}
\`\`\`

- The path is from the \`.app\` (see \`app.json\`), so it reaches the whole
  bundle, not just \`code/\`. A patch can have both \`edits\` and \`files\`.
- Only swap files like images, which nothing else depends on. Never
  \`Info.plist\`, since an old copy would undo part of the next update, or
  executables and frameworks, which macOS won't run once they're changed.
- The icon is the \`CFBundleIconFile\` in \`Info.plist\`. Make one from a PNG
  with \`sips\` and \`iconutil\`, at every size an \`.iconset\` takes. An app
  that also has \`CFBundleIconName\` and \`Assets.car\` shows the icon in
  \`Assets.car\` on macOS 26, so that needs replacing too: compile one with
  \`xcrun actool\`, keeping anything else \`assetutil --info\` lists in it.

## Checking your work

\`${cli} status\` lists every patch as applied, pending, conflict or off, with the
reason for a conflict. Once yours is applied, tell the person to restart the
app to see it: Tailor offers to restart it for them.
`;

function openInTerminal(terminal: TerminalId, command: string) {
  try {
    run(["osascript", "-e", TERMINAL_SCRIPTS[terminal], `cd ${quote(home)} && ${command}`]);
  } catch (e) {
    const { label } = TERMINALS[terminal];
    const said = (e as Error).message;
    throw new Error(
      said.includes("-1743") ? `macOS stopped Tailor from opening ${label}. Allow it in System Settings › Privacy & Security › Automation, then try again.` : `Couldn’t open ${label}: ${said}`,
    );
  }
}

// Runs a command line (the script's one argument) in a new window, or in the first one
// a terminal opens as it launches.
const terminalScript = (app: string, intoNewWindow: string, intoLaunchWindow: string) => `on run argv
	set cmd to item 1 of argv
	set wasRunning to application "${app}" is running
	tell application "${app}"
		if not wasRunning then
			repeat 100 times
				if (count of windows) > 0 then exit repeat
				delay 0.05
			end repeat
		end if
		if not wasRunning and (count of windows) > 0 then
			${intoLaunchWindow}
		else
			${intoNewWindow}
		end if
		activate
	end tell
end run`;

const TERMINAL_SCRIPTS: Record<TerminalId, string> = {
  terminal: terminalScript("Terminal", "do script cmd", "do script cmd in window 1"),
  iterm: terminalScript(
    "iTerm",
    "tell current session of (create window with default profile) to write text cmd",
    "tell current session of current window to write text cmd",
  ),
  ghostty: terminalScript(
    "Ghostty",
    `set cfg to new surface configuration
			set initial input of cfg to cmd & linefeed
			new window with configuration cfg`,
    `set t to focused terminal of selected tab of front window
			input text cmd to t
			send key "enter" to t`,
  ),
  cmux: `on run argv
	set cmd to item 1 of argv
	tell application "cmux"
		set w to new tab
		select tab w
		input text (cmd & linefeed) to focused terminal of w
		activate
	end tell
end run`,
};

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
