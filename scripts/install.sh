#!/bin/bash
# Installs remote-shell as a login agent and publishes it on your tailnet via `tailscale serve`.
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)"
TS=/Applications/Tailscale.app/Contents/MacOS/Tailscale
LABEL=com.remote-shell
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
PORT="${PORT:-7681}"
HTTPS_PORT="${HTTPS_PORT:-8443}"   # leaves 443 free for other `tailscale serve` apps

cd "$DIR" && npm install --silent

ALLOWED="${ALLOWED_USERS:-$("$TS" status --json | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d["User"][str(d["Self"]["UserID"])]["LoginName"])')}"
[ -n "$ALLOWED" ] || { echo "Could not detect your Tailscale login; rerun with ALLOWED_USERS=you@example.com"; exit 1; }

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
APP="$HOME/Applications/Remote Shell.app"
if [[ -n "${CODESIGN_IDENTITY:-}" ]]; then
  mkdir -p "$HOME/Applications"
  staging=$(mktemp -d "$HOME/Applications/.remote-shell.XXXXXX")
  trap 'rm -rf "$staging"' EXIT
  # Updates keep the installed bundle ID, because macOS ties privacy grants to it.
  if [[ -z "${BUNDLE_ID:-}" && -e "$APP" ]]; then
    BUNDLE_ID=$(plutil -extract CFBundleIdentifier raw "$APP/Contents/Info.plist")
  fi
  BUNDLE_ID="${BUNDLE_ID:-}" ALLOWED_USERS="$ALLOWED" PORT="$PORT" SHELL="$SHELL" ./scripts/build-mac-app.sh "$staging/Remote Shell.app"
  if [[ -e "$APP" ]]; then
    # Replace only our own app, signed with the same identity.
    requirement=$(codesign -dr - "$APP" 2>&1 | sed -n 's/^designated => //p')
    [[ -n "$requirement" ]] || { echo "No designated requirement for $APP" >&2; exit 1; }
    codesign --verify --strict -R="$requirement" "$staging/Remote Shell.app"
    mv "$APP" "$staging/previous.app"
  fi
  if ! mv "$staging/Remote Shell.app" "$APP"; then
    if [[ -d "$staging/previous.app" ]]; then mv "$staging/previous.app" "$APP"; fi
    exit 1
  fi
  python3 scripts/write-agent.py "$APP" "$PLIST" "$LABEL"
elif [[ -e "$APP" ]]; then
  echo "Remote Shell.app exists. Set CODESIGN_IDENTITY to its original signing identity to update it." >&2
  exit 1
else
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$DIR/server.js</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>PORT</key><string>$PORT</string>
    <key>ALLOWED_USERS</key><string>$ALLOWED</string>
    <key>SHELL</key><string>$SHELL</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/remote-shell.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/remote-shell.log</string>
</dict></plist>
PL
fi
plutil -lint "$PLIST"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

"$TS" serve --bg --https="$HTTPS_PORT" "http://127.0.0.1:$PORT"
echo
echo "Open on your phone: https://$("$TS" status --json | python3 -c 'import json,sys;print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))'):$HTTPS_PORT/"
