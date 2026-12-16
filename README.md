# remote-shell

A private terminal for your phone, served from this laptop over Tailscale. Replaces Terminus/SSH apps.

- Runs your login shell (`zsh -l`) in a real PTY; colors, vim, htop, tmux all work.
- Sessions keep running when your phone sleeps or drops signal; reopen the app and it reattaches with recent output replayed. Multiple sessions via the `#1 zsh ▾` menu; detached sessions are killed after 24h.
- Tap **Tab** for completion or **Paste** to insert clipboard text while typing. Hold **⌫** on the key bar to repeat Backspace for up to eight seconds. Swipe across the row for arrows, symbols, ^C, ^D and clr. Tap Ctrl/Alt once for the next key or twice to lock.
- Touch: pinch to resize text (lines reflow to the new width); drag up/down to scroll.
- Tap **Edit** beside the session name for a text box with native cursor placement, selection handles, Select All, cut/paste and dictation. **Done** returns the edited command to the prompt. **Run** also presses Enter. When the shell prompt cannot be recognized, the editor opens in **Insert text** mode. Use the live terminal for Tab completion and interactive programs.
- Touch and hold the terminal for **Paste · Select · Edit line**. **Select** lets you select and copy terminal output. The `clr` key clears the whole command line.
- Wide mode (`↔` in the extra-keys panel: fit / 80 / 100 / 120 columns): keeps long lines like `ls -l` unwrapped;
  swipe sideways to pan. While you type, the view follows the cursor. A−/A+ also change font size.

## Security
The server only listens on `127.0.0.1`. `tailscale serve` gives it an HTTPS address on your tailnet and passes the
`Tailscale-User-Login` header; requests from any login other than yours (auto-detected, or `ALLOWED_USERS=a@b.com,...`)
get 403. WebSocket and delete requests must also come from the same origin. Nothing is exposed to the public internet
(that would be `tailscale funnel`, which this does not use).

## Install
Needs HTTPS certificates enabled for your tailnet (admin console → DNS → HTTPS Certificates).

```bash
./scripts/install.sh
```

Then on your iPhone open the printed `https://<laptop>.<tailnet>.ts.net:8443/` in Safari → Share → **Add to Home Screen**.

Logs: `~/Library/Logs/remote-shell.log`. Remove with `./scripts/uninstall.sh`.

## macOS file access

The login shell runs as your account. macOS tracks access to protected folders separately for the app that started it. In the basic installation this is the shared Node executable. To give Remote Shell its own identity, use a signing certificate from your keychain. Run these commands from the project directory after saving work and closing existing sessions. Installation restarts the service.

```bash
security find-identity -v -p codesigning
CODESIGN_IDENTITY="your signing identity or certificate hash" ./scripts/install.sh
```

The signed installation creates `~/Applications/Remote Shell.app`. Use the same signing identity on updates. The app bundles the server, web files and runtime dependencies. It starts the installed Node executable and keeps a separate signed parent process alive. Rebuild with the signed installer after changing the server or web files. The app does not accept arbitrary command arguments or inherit the development authentication override.

Review **System Settings → Privacy & Security → Files & Folders** for folder access. **Full Disk Access** gives every remote session broad access to protected data. Grant it only to the dedicated Remote Shell app if needed. Never grant it to a shared Node installation for this purpose. The service trusts identity headers from the local Tailscale proxy. Other processes on this Mac can also reach the loopback port, so this setup assumes a trusted local environment. Keep the device and login allowlists narrow.

After removing the service, also remove the dedicated app from Privacy & Security and delete `~/Applications/Remote Shell.app` if you no longer use it.

## Notes
- Uses HTTPS port 8443 so it does not clash with other `tailscale serve` apps on 443 (set `HTTPS_PORT` to change).
- The laptop must be awake. If the lid is closed on battery it will sleep; plug in, or `caffeinate -s` / Amphetamine.
- Dev: `DEV_NO_AUTH=1 PORT=7699 npm start` then open http://localhost:7699 (localhost only).
- Run `python3 tests/keyboard.py` with Python Playwright and its WebKit and Chromium browsers installed. The tests use local assets, a simulated shell connection and a mock clipboard.
