#!/bin/bash
LABEL=com.remote-shell
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --https="${HTTPS_PORT:-8443}" off || true
echo "remote-shell removed."
