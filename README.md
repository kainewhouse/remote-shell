# Remote Shell

A private web terminal for your iPhone, served from your Mac over [Tailscale](https://tailscale.com). It's a home-screen web app, so there is no SSH client or App Store app to install.

<p>
  <img src="docs/screenshots/terminal.jpg" width="240" alt="Terminal session on a phone">
  <img src="docs/screenshots/keys.jpg" width="240" alt="Extra keys panel">
  <img src="docs/screenshots/history.jpg" width="240" alt="Command history with run buttons">
</p>

## Features

- **A real shell.** Runs your login shell in a PTY, so colors, vim, htop and tmux all work.
- **Sessions that survive.** They keep running when your phone sleeps or drops signal. Reopen the app and it reattaches, replaying recent output. Tap the session name to switch between sessions. Detached sessions end after 24 hours.
- **A key row built for shells.** Esc, Tab, Ctrl, Alt, arrows, paste and common symbols. Tap Ctrl or Alt once for the next key, or twice to lock it. Hold ⌫ to repeat. The grid button opens function keys and more.
- **Line editing in a native text box.** Tap **Edit** for iOS cursor placement, selection, paste and dictation, then **Done** to return the text to the prompt or **Run** to run it.
- **Touch gestures.** Drag to scroll, pinch to resize text, touch and hold for Paste, Select and Edit line.
- **Wide mode.** Keeps 80, 100 or 120 columns and pans sideways, so long lines stay unwrapped.
- **Command history.** Shared across your devices, searchable, and one tap to run again. It is stored on the Mac in `~/.remote-shell/history.json`.

## Requirements

- A Mac with Node.js, Python 3 and the Tailscale app in `/Applications`
- Tailscale on the phone, signed in to the same tailnet
- HTTPS certificates enabled for the tailnet (admin console → DNS → HTTPS Certificates)

The server is plain Node, but the install scripts are macOS only.

## Install

```bash
git clone https://github.com/kainewhouse/remote-shell.git
cd remote-shell
./scripts/install.sh
```

This installs a login agent and publishes it with `tailscale serve`. Open the printed `https://<mac>.<tailnet>.ts.net:8443/` address in Safari on your iPhone, then choose Share → **Add to Home Screen**.

| Variable        | Default              | Purpose                                      |
| --------------- | -------------------- | -------------------------------------------- |
| `ALLOWED_USERS` | your Tailscale login | Comma-separated logins that may connect      |
| `PORT`          | `7681`               | Local port                                   |
| `HTTPS_PORT`    | `8443`               | Tailnet HTTPS port                           |

Logs are in `~/Library/Logs/remote-shell.log`. The Mac must be awake to connect. Remove the service with `./scripts/uninstall.sh`.

## Security

**Anyone who can sign in gets a full shell as your user.** Keep the list of allowed logins short.

- The server listens only on `127.0.0.1`. `tailscale serve` provides HTTPS on your tailnet. Nothing is exposed to the public internet unless you turn on `tailscale funnel`, which you should not do.
- `tailscale serve` adds a `Tailscale-User-Login` header, and any login that isn't allowed gets a 403.
- WebSocket connections and requests that change anything must come from the same origin.
- Other processes on the Mac can reach the local port and could forge that header, so this assumes you trust what runs on the machine.

## Optional: signed Mac app

macOS grants access to protected folders per app. In the basic install that app is the shared `node` executable. If you have a code signing certificate and the Xcode command line tools, you can give Remote Shell its own identity instead:

```bash
security find-identity -v -p codesigning
CODESIGN_IDENTITY="your signing identity" ./scripts/install.sh
```

This creates `~/Applications/Remote Shell.app`, which bundles the server and web files and runs them with your installed Node. Installing restarts the service and ends open sessions.

- Use the same signing identity for updates, and rerun the installer after changing the server or web files.
- Set `BUNDLE_ID` on the first install to choose your own bundle ID. Updates keep the installed one.
- Review access in **System Settings → Privacy & Security**. Full Disk Access applies to every remote session, so grant it only if you need it, and to this app rather than to `node`.
- The uninstall script leaves the app in place. Delete it and its Privacy & Security entries yourself.

## Development

```bash
npm install
DEV_NO_AUTH=1 PORT=7699 npm start
```

Then open http://localhost:7699. `DEV_NO_AUTH` turns off sign-in, so never use it behind `tailscale serve`.

`npm test` runs the touch and keyboard tests in WebKit and Chromium against a simulated shell. It needs Python Playwright:

```bash
pip install playwright
playwright install webkit chromium
```

`node scripts/make-icons.js` regenerates the web icons.
