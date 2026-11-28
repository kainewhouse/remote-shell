# remote-shell

A private terminal for your phone, served from this laptop over Tailscale. Replaces Terminus/SSH apps.

- Runs your login shell (`zsh -l`) in a real PTY; colors, vim, htop, tmux all work.
- Sessions keep running when your phone sleeps or drops signal; reopen the app and it reattaches with recent output replayed. Multiple sessions via the `#1 zsh ▾` menu; detached sessions are killed after 24h.
- Key bar: esc, tab, ctrl/alt (tap = next key, double-tap = lock), arrows, `| ~ / -`, ^C, ^D, paste, keyboard toggle. A−/A+ change font size.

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

## Notes
- Uses HTTPS port 8443 so it does not clash with other `tailscale serve` apps on 443 (set `HTTPS_PORT` to change).
- The laptop must be awake. If the lid is closed on battery it will sleep; plug in, or `caffeinate -s` / Amphetamine.
- Dev: `DEV_NO_AUTH=1 PORT=7699 npm start` then open http://localhost:7699 (localhost only).
