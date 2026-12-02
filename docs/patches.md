# Patches

A patch is a JSON file of changes to one app. Your agent usually writes it, but you can write one by hand too.

## How your agent writes them

Tailor works with Claude Code, Codex and Antigravity, in Terminal, Ghostty, iTerm or cmux, whichever you have. Pick them from the menu at the top of the window. Asking opens a new terminal window running the agent in Tailor's folder (`~/.tailor`), with:

- `AGENTS.md` (and a `CLAUDE.md` that includes it): how patches work and how to check them. Tailor writes them each time it starts, so they match the version you run.
- `apps/<app>/code/`: a fresh copy of the app's code to search.
- A prompt naming the app and your request, or the broken patch and why it no longer applies.

The agent writes or edits `apps/<app>/patches/<name>.json`, and Tailor applies it within a few seconds. Since every app shares the one folder, the agent asks you to trust it once.

## The format

Most patches are a list of find/replace edits on the app's code. Paths are relative to its code folder (`<App>.app/Contents/Resources/app/`) or, for apps that pack their code into `app.asar`, to the inside of that archive:

```json
{
  "title": "Calmer empty state",
  "description": "Replaces the \"friendly suggestions\" blurb with a short line.",
  "edits": [
    {
      "file": "renderer.js",
      "find": "\"There are no uncommitted changes in this repository. Here are some friendly suggestions for what to do next.\"",
      "replace": "\"Working tree is clean.\""
    }
  ]
}
```

For what find/replace can't edit, like the app's icon, a patch can swap whole files instead. Each path is from the `.app`, and the new file sits next to the patch:

```json
{
  "title": "Purple icon",
  "description": "Gives the app a purple icon.",
  "files": { "Contents/Resources/icon.icns": "purple-icon.icns" }
}
```

Tailor keeps the app's own file beside it as `<file>.tailor-original`, to put back when the patch is turned off. An update brings a new app with a new file of its own, so Tailor keeps that one and swaps it again. A patch can have both `edits` and `files`.

Add `"enabled": false` to turn one off, or toggle it in the window. [`examples`](../examples) has patches that work on GitHub Desktop 3.6 and Shigoto no Mori 3.22.

A patch is **applied** when every `replace` appears once and every file it swaps is in, **pending** when every `find` appears once and its `replace` doesn't yet, and a **conflict** otherwise. A turned-off patch is **off** once Tailor has taken it out. So:

- `find` must match exactly once in the unpatched file, and `replace` must not appear in it other than inside `find`. That way turning a patch off can't swap back the wrong text.
- Neither can be empty: to remove text, keep a little of what's around it in both.
- To change a patch, edit its file. Tailor takes out what the old version applied before applying the new one, and deleting the file takes it out too.
- `file` can be a glob, because bundlers put content hashes in file names that change every build: `.vite/renderer/main_window/assets/index-*.js`. `find` then has to match exactly once across every file the glob matches.
- Anchor on things that survive a rebuild: strings, CSS selectors, property names. Minified identifiers (`Ae.createElement`) change between releases.
- To add CSS, insert it before the stylesheet's `/*# sourceMappingURL=… */` comment.
- `extract` the code of an `app.asar` app to search it. Bundles often ship `.map` files too, which make it easier to find the code you're after.

## Sharing patches

**Export…** in a patch's menu saves it as one `.tailorpatch` file, with any files it swaps in. Double-click one, or use **Import Patch…** in an app's menu, to add it. Tailor asks first, since a patch can change anything the app does, and replaces a patch with the same name.
