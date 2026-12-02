#!/bin/sh
# Builds build/Tailor.app: the Swift shell, with the compiled CLI (and its UI) beside it.
# With --release, as the release workflow builds it, also has Apple notarize it, into build/Tailor.zip,
# and writes the build/appcast.xml that Sparkle updates installed copies from.
set -eu
cd "$(dirname "$0")/.."

# VERSION, like 0.2.0, is the version it says it is. A release takes it from its tag. A build
# with a VERSION updates itself from FEED, by default the appcast of the latest GitHub release.
version=${VERSION:-0.0.0}
feed=${FEED:-https://github.com/sylophi/Tailor/releases/latest/download/appcast.xml}
# Signed ad hoc, which runs on this Mac, unless APPLE_SIGNING_IDENTITY or a signing.env names a
# Developer ID. macOS asks for Tailor's permissions again after every ad hoc build. signing.env
# (not committed) sets:
#   identity   a Developer ID Application identity, which keeps permissions across builds
#   keychain   optional: a keychain of its own to sign from, so signing doesn't stop for an
#              access prompt. Its password is read from the login keychain, under `password`.
#   password   the name it's kept under there
identity=${APPLE_SIGNING_IDENTITY:--}
keychain=
[ -f signing.env ] && . ./signing.env

app=build/Tailor.app
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Helpers" "$app/Contents/Resources" "$app/Contents/Frameworks"

# Sparkle, which updates Tailor, as its release ships it, checked against the release's digest.
sparkle=build/Sparkle-2.10.1
if [ ! -d $sparkle ]; then
  curl -fsSL -o build/Sparkle.tar.xz https://github.com/sparkle-project/Sparkle/releases/download/2.10.1/Sparkle-2.10.1.tar.xz
  echo "1a856d2a9edb8e628de88121d7be04cf0e2167f8641650b78fca00b14244cf27  build/Sparkle.tar.xz" | shasum -a 256 -c -
  mkdir $sparkle && tar -xf build/Sparkle.tar.xz -C $sparkle && rm build/Sparkle.tar.xz
fi

bun build src/cli.ts --compile --production --outfile "$app/Contents/Helpers/tailor"
# The target matches LSMinimumSystemVersion in mac/Info.plist.
swift="swiftc -O -swift-version 5 -target arm64-apple-macos14"
$swift -F $sparkle -Xlinker -rpath -Xlinker @executable_path/../Frameworks \
  mac/Tailor.swift mac/Mark.swift mac/Permissions.swift -o "$app/Contents/MacOS/Tailor"
# Its XPC services are only for sandboxed apps, which Tailor isn't.
framework="$app/Contents/Frameworks/Sparkle.framework"
ditto $sparkle/Sparkle.framework "$framework"
rm -rf "$framework/XPCServices" "$framework/Versions/B/XPCServices"
cp assets/icon.icns "$app/Contents/Resources/Tailor.icns"
cp mac/Info.plist "$app/Contents/"
plutil -replace CFBundleShortVersionString -string "$version" "$app/Contents/Info.plist"
plutil -replace CFBundleVersion -string "$version" "$app/Contents/Info.plist"
[ -z "${VERSION:-}" ] || plutil -replace SUFeedURL -string "$feed" "$app/Contents/Info.plist"

if [ "$identity" = - ]; then
  sign() { codesign --force --sign - --options runtime "$@"; }
else
  [ -z "$keychain" ] || security unlock-keychain -p "$(security find-generic-password -a "$USER" -s "$password" -w)" "$keychain"
  sign() { codesign --force --sign "$identity" ${keychain:+--keychain "$keychain"} --options runtime --timestamp "$@"; }
fi
# Inside out, as Sparkle's docs sign it.
sign "$framework/Versions/B/Autoupdate"
sign "$framework/Versions/B/Updater.app"
sign "$framework"
sign --entitlements mac/Helper.entitlements "$app/Contents/Helpers/tailor"
sign --entitlements mac/Tailor.entitlements "$app"
codesign --verify --deep --strict "$app"
echo "Built $app"

[ "${1:-}" = --release ] || exit 0
# Notarized by Apple with the ticket stapled on, so it opens on any Mac without a Gatekeeper
# prompt. The notary service takes a zip too, before the ticket goes on. Signs in to it with
# APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID.
rm -f build/Tailor.zip && ditto -c -k --keepParent "$app" build/Tailor.zip
xcrun notarytool submit build/Tailor.zip --apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait
xcrun stapler staple "$app"
rm build/Tailor.zip && ditto -c -k --keepParent "$app" build/Tailor.zip
# The appcast names this release's Tailor.zip, signed with the EdDSA key whose public half is
# SUPublicEDKey in mac/Info.plist. Reads the private key from SPARKLE_PRIVATE_KEY.
rm -rf build/release && mkdir build/release && cp build/Tailor.zip build/release/
printf %s "$SPARKLE_PRIVATE_KEY" | $sparkle/bin/generate_appcast --ed-key-file - \
  --download-url-prefix "https://github.com/sylophi/Tailor/releases/download/v$version/" -o build/appcast.xml build/release
rm -rf build/release
echo "Notarized $app into build/Tailor.zip, with build/appcast.xml"
