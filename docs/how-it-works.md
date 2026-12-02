# How Tailor works

## What it watches for

Every few seconds Tailor looks for changes to the patches and to the app's files. When something changed it:

- Applies enabled patches that are missing (a new patch, or an update replaced the files). It reverts disabled ones, and whatever a patch that has since changed or been deleted applied.
- Notifies you when a patch no longer applies.
- Checks an update Squirrel has downloaded but not yet installed (`~/Library/Caches/<bundle id>.ShipIt/ShipItState.plist`) and notifies you if a patch won't apply to it.

After an update, Tailor waits until the new version has been opened once before patching it. Gatekeeper refuses to open a modified bundle the first time it sees it ("is damaged and can't be opened"), but doesn't check it again on later launches. So patches come back from the second launch after an update. For the same reason, open an app at least once before adding it.

## Not supported yet

- Apps built with Electron's `EnableEmbeddedAsarIntegrityValidation` fuse. Electron checks their `app.asar` against a hash in `Info.plist`, so Tailor leaves them alone rather than break them, and lists them as apps it can't patch.
- Apps that load their interface from the web, like Discord, whose code isn't in the app to patch.
- Checking that a patched app still behaves as intended. A patch that applies cleanly can still be wrong after an update.
