#!/bin/bash
# Build an independently signed identity for Remote Shell's privacy grants.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${ALLOWED_USERS:?Set ALLOWED_USERS to your Tailscale login}"
: "${CODESIGN_IDENTITY:?Choose your Apple Development identity with security find-identity -v -p codesigning}"
NODE="$(command -v node)"
ARCH="$("$NODE" -p 'process.arch')"
APP="${1:-$PWD/build/Remote Shell.app}"
[ ! -e "$APP" ] || { echo "Output already exists: $APP" >&2; exit 1; }
CONTENTS="$APP/Contents"
RES="$CONTENTS/Resources"
MOD="$RES/node_modules"
PLIST="$CONTENTS/Info.plist"
mkdir -p "$CONTENTS/MacOS" "$MOD/node-pty/prebuilds" "$MOD/@xterm"
cp server.js "$RES/"
cp -R public "$RES/"
cp -R node_modules/ws "$MOD/"
cp -R node_modules/node-pty/{lib,package.json,LICENSE} "$MOD/node-pty/"
cp -R "node_modules/node-pty/prebuilds/darwin-$ARCH" "$MOD/node-pty/prebuilds/"
chmod +x "$MOD/node-pty/prebuilds/darwin-$ARCH/spawn-helper"
for pkg in xterm addon-fit; do
    mkdir -p "$MOD/@xterm/$pkg"
    cp -R "node_modules/@xterm/$pkg/lib" "node_modules/@xterm/$pkg/LICENSE" "$MOD/@xterm/$pkg/"
done
cp -R node_modules/@xterm/xterm/css "$MOD/@xterm/xterm/"
plutil -create xml1 "$PLIST"
field() { plutil -insert "$1" -string "$2" "$PLIST"; }
field CFBundleIdentifier com.thinkoff.remoteshell
field CFBundleName 'Remote Shell'
field CFBundleDisplayName 'Remote Shell'
field CFBundleExecutable RemoteShell
field CFBundlePackageType APPL
field CFBundleShortVersionString '1.0'
field CFBundleVersion '1'
field CFBundleIconFile RemoteShell.icns
field RemoteShellNode "$NODE"
field RemoteShellUsers "$ALLOWED_USERS"
field RemoteShellLoginShell "${SHELL:-/bin/zsh}"
field RemoteShellPort "${PORT:-7681}"
plutil -insert LSUIElement -bool YES "$PLIST"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
node scripts/make-icons.js --iconset "$tmp/RemoteShell.iconset"
iconutil -c icns "$tmp/RemoteShell.iconset" -o "$RES/RemoteShell.icns"
swiftc -O macos/RemoteShell.swift -o "$CONTENTS/MacOS/RemoteShell"
codesign --force --options runtime --timestamp=none --sign "$CODESIGN_IDENTITY" "$APP"
codesign --verify --strict --deep "$APP"
echo "Verified $APP"
