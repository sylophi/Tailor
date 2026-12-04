# Development

The app is a Swift shell (`mac/`) around `tailor serve --app`, which does the work and serves the window's page (`src/ui/`, React). The CLI is compiled with Bun into the app at `Contents/Helpers/tailor`.

To build Tailor you need [Bun](https://bun.sh) and the Xcode Command Line Tools (`xcode-select --install`):

```sh
bun install
bun run app        # builds build/Tailor.app
bun test           # the patch engine and watcher
bun run typecheck
bun run icon       # redraws assets/icon.icns and icon.png from scripts/make-icon.swift
```

`bun run app` signs ad hoc unless a `signing.env` next to `package.json` names a Developer ID. An ad hoc build runs on the Mac that built it, but macOS asks for Tailor's permissions again after each build. A Developer ID build keeps them. `scripts/build-app.sh` lists what `signing.env` can set.

## Releases

Publishing a GitHub release with a tag like `v0.2.0` on `main` builds Tailor at that version, signed and notarized, and attaches `Tailor.zip` to it with the `appcast.xml` that installed copies update from, through [Sparkle](https://sparkle-project.org). The workflow needs the repository secrets it names: a Developer ID certificate, an Apple ID to notarize with, and `SPARKLE_PRIVATE_KEY`, the key the appcast is signed with, which `generate_keys --account sylophi -x <file>` (in `build/Sparkle-*/bin`) exports from the keychain. Tailor installs a downloaded update when it quits, or right away with **Restart to Update** in the menu bar menu. With **Automatically Install Updates** turned off there, it asks first. Only a build with a `VERSION` updates itself, from `FEED` if that's set, to try an update.
