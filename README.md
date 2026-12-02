<img src="assets/icon.png" width="80" alt="Tailor icon">

# Tailor

A patcher for Electron apps on macOS.

<img width="780" alt="Tailor’s window with two patches applied to Shigoto no Mori, one showing the text it changes" src="docs/window.png" />

Describe a change to an app ("Hide the Sign in button"), your coding agent writes it as a patch, and Tailor applies it. Patches stay applied when the app updates itself, and Tailor tells you when an update breaks one, ideally before it installs.

Patching an app breaks its code signature, which macOS checks only the first time the app opens. So open an app once before adding it, and after an update Tailor waits for that first launch before patching again. Turning a patch off, or removing the app from Tailor, puts its files back. Reinstalling the app always does.

## Install

Tailor needs macOS 14 or later on Apple silicon. Download `Tailor.zip` from the [latest release](https://github.com/sylophi/Tailor/releases/latest), open it and move Tailor to your Applications folder. It keeps itself up to date from there.

To uninstall, remove your apps from Tailor first, which puts their files back. Then quit Tailor, move it to the Trash and delete `~/.tailor`.

## Using Tailor

Tailor lives in the menu bar, and its window lists your apps and their patches. It works with Claude Code, Codex or Antigravity, in Terminal, Ghostty, iTerm or cmux. Pick yours from the menu at the top of the window.

- **Add an app** from the Electron apps in your Applications folders, or any other one.
- **Describe a change** to an app and ask your agent for it, or **Fix with** your agent when an update breaks a patch.
- **Restart** an app to load its changes.
- **Export** a patch to share it, and **Import** one someone shared with you.

Tailor notifies you when a patch conflicts with an app, or with an update waiting to install. The menu bar icon gets a dot while an app needs restarting or a patch conflicts.

The window's **Permissions** section shows what macOS needs to allow: **App Management** to change other apps, **Notifications** for conflicts, and **Automation** to open your agent in your terminal.

## Documentation

| Page | What's in it |
| --- | --- |
| [Patches](docs/patches.md) | How your agent writes patches, the patch format, and sharing them. |
| [How Tailor works](docs/how-it-works.md) | What Tailor watches for, how it handles updates, and the apps it can't patch. |
| [CLI](docs/cli.md) | The command line tool and what Tailor keeps in `~/.tailor`. |
| [Development](docs/development.md) | Building Tailor yourself, and releases. |

## License

[MIT](LICENSE)
