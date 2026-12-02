# CLI

The app runs the same CLI that you can run from a terminal:

```sh
bun src/cli.ts add "/Applications/GitHub Desktop.app"   # start keeping patches for an app
bun src/cli.ts status                                   # every app and the state of its patches
bun src/cli.ts check github-desktop ~/Downloads/GitHub\ Desktop.app   # would they apply to this build?
bun src/cli.ts extract github-desktop /tmp/github-desktop   # copy an app's code out, to read and search it
bun src/cli.ts serve                                    # what the app does, with the UI at the URL it prints
```

## Data

Data lives in `~/.tailor` (override with `TAILOR_HOME`):

```
apps/<app>/app.json          { "path": "/Applications/GitHub Desktop.app" }
apps/<app>/patches/*.json    one file per patch
apps/<app>/state.json        last version Tailor saw launch, and the patches it applied
apps/<app>/code/             the copy an agent searches
AGENTS.md, CLAUDE.md         how patches work, for your agent
cache/                       app icons for the window
log.jsonl                    activity
notified.json                what Tailor has already told you about
settings.json                your agent and terminal
```
