#!/usr/bin/env node
// remote-shell: a private web terminal for your tailnet.
// Listens on 127.0.0.1 only; expose it with `tailscale serve`, which adds HTTPS
// and the Tailscale-User-Login header this server uses for auth.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const pty = require('node-pty');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 7681);
const HOST = '127.0.0.1';
const SHELL = process.env.SHELL || '/bin/zsh';
const SCROLLBACK_BYTES = 256 * 1024;          // replayed to a reconnecting client
const IDLE_KILL_MS = 24 * 60 * 60 * 1000;     // kill sessions nobody has attached to for 24h
const DEV_NO_AUTH = process.env.DEV_NO_AUTH === '1';
const TAILSCALE = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

// ---------- auth ----------
function detectOwner() {
  for (const bin of [TAILSCALE, 'tailscale']) {
    try {
      const st = JSON.parse(execFileSync(bin, ['status', '--json'], { encoding: 'utf8', timeout: 5000 }));
      return st.User[String(st.Self.UserID)].LoginName;
    } catch { /* try next */ }
  }
  return null;
}
const ALLOWED = (process.env.ALLOWED_USERS || detectOwner() || '')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

if (!DEV_NO_AUTH && ALLOWED.length === 0) {
  console.error('Could not determine allowed Tailscale user. Set ALLOWED_USERS=you@example.com');
  process.exit(1);
}

function authorized(req) {
  // Without auth, still insist on a localhost Host header so a web page cannot reach
  // the dev server by pointing its own domain at 127.0.0.1 (DNS rebinding).
  if (DEV_NO_AUTH) return /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '');
  const login = String(req.headers['tailscale-user-login'] || '').toLowerCase();
  return ALLOWED.includes(login);
}

// ---------- sessions ----------
const sessions = new Map(); // id -> session
let counter = 0;

function createSession(cols, rows) {
  const id = crypto.randomBytes(6).toString('hex');
  const p = pty.spawn(SHELL, ['-l'], {
    name: 'xterm-256color',
    cols: cols || 80,
    rows: rows || 24,
    cwd: os.homedir(),
    env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: process.env.LANG || 'en_US.UTF-8', REMOTE_SHELL: '1' },
  });
  const s = { id, n: ++counter, pty: p, buf: '', clients: new Set(), created: Date.now(), lastSeen: Date.now(), exited: false };
  p.onData(d => {
    s.buf += d;
    if (s.buf.length > SCROLLBACK_BYTES) s.buf = s.buf.slice(-SCROLLBACK_BYTES);
    broadcast(s, { t: 'o', d });
  });
  p.onExit(({ exitCode }) => {
    s.exited = true;
    broadcast(s, { t: 'x', code: exitCode });
    for (const ws of s.clients) ws.close(1000, 'exited');
    sessions.delete(id);
  });
  sessions.set(id, s);
  return s;
}

function broadcast(s, msg) {
  const str = JSON.stringify(msg);
  for (const ws of s.clients) if (ws.readyState === 1) ws.send(str);
}

function describe(s) {
  let title = '';
  try { title = s.pty.process; } catch { }
  return { id: s.id, n: s.n, title, clients: s.clients.size, created: s.created };
}

setInterval(() => {
  const now = Date.now();
  for (const s of sessions.values()) {
    if (s.clients.size) s.lastSeen = now;
    else if (now - s.lastSeen > IDLE_KILL_MS) s.pty.kill();
  }
}, 60 * 1000).unref();

// ---------- command history (shared by all your devices) ----------
const DATA_DIR = path.join(os.homedir(), '.remote-shell');
const HIST_FILE = path.join(DATA_DIR, 'history.json');
const HIST_MAX = 500;
let history = [];
try { history = JSON.parse(fs.readFileSync(HIST_FILE, 'utf8')); } catch { }
function saveHistory() {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(HIST_FILE, JSON.stringify(history), { mode: 0o600 });
}
function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { reject(e); } });
  });
}
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };

// ---------- http ----------
const PUB = path.join(__dirname, 'public');
const NM = path.join(__dirname, 'node_modules');
const STATIC = {
  '/': [PUB, 'index.html'],
  '/app.js': [PUB, 'app.js'],
  '/style.css': [PUB, 'style.css'],
  '/manifest.json': [PUB, 'manifest.json'],
  '/icon-180.png': [PUB, 'icon-180.png'],
  '/icon-512.png': [PUB, 'icon-512.png'],
  '/vendor/xterm.js': [NM, '@xterm/xterm/lib/xterm.js'],
  '/vendor/xterm.css': [NM, '@xterm/xterm/css/xterm.css'],
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/manifest+json', '.png': 'image/png' };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!authorized(req)) {
    res.writeHead(403, { 'content-type': 'text/plain' });
    return res.end('Forbidden: open this through `tailscale serve` as an allowed tailnet user.\n');
  }
  if (url.pathname === '/api/sessions' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify([...sessions.values()].map(describe)));
  }
  if (url.pathname === '/api/info' && req.method === 'GET') {
    return json(res, 200, { host: os.hostname().replace(/\.local$/, '') });
  }
  if (url.pathname === '/api/history') {
    if (req.method === 'GET') return json(res, 200, history);
    if (!sameOrigin(req)) { res.writeHead(403); return res.end(); }
    if (req.method === 'POST') {
      return readBody(req).then(({ cmd }) => {
        cmd = typeof cmd === 'string' ? cmd.trim() : '';
        if (cmd && cmd.length <= 4096) {
          history = history.filter(h => h.cmd !== cmd);
          history.unshift({ cmd, t: Date.now() });
          history.length = Math.min(history.length, HIST_MAX);
          saveHistory();
        }
        res.writeHead(204); res.end();
      }, () => { res.writeHead(400); res.end(); });
    }
    if (req.method === 'DELETE') {
      const one = url.searchParams.get('cmd');
      history = one == null ? [] : history.filter(h => h.cmd !== one);
      saveHistory();
      res.writeHead(204); return res.end();
    }
  }
  const m = url.pathname.match(/^\/api\/sessions\/([0-9a-f]+)$/);
  if (m && req.method === 'DELETE') {
    if (!sameOrigin(req)) { res.writeHead(403); return res.end(); }
    const s = sessions.get(m[1]);
    if (s) s.pty.kill('SIGHUP');
    res.writeHead(204); return res.end();
  }
  const f = STATIC[url.pathname];
  if (f && req.method === 'GET') {
    const file = path.join(...f);
    return fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(data);
    });
  }
  res.writeHead(404); res.end();
});

// Blocks cross-site requests from other pages open on the phone.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

// ---------- websocket ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/ws' || !authorized(req) || !sameOrigin(req)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, ws => attach(ws, url));
});

function attach(ws, url) {
  const cols = clampInt(url.searchParams.get('cols'), 2, 500);
  const rows = clampInt(url.searchParams.get('rows'), 2, 300);
  let s = sessions.get(url.searchParams.get('session') || '');
  const isNew = !s;
  if (!s) s = createSession(cols, rows);
  else if (cols && rows) s.pty.resize(cols, rows);

  s.clients.add(ws);
  ws.send(JSON.stringify({ t: 's', id: s.id, n: s.n, isNew }));
  if (!isNew && s.buf) ws.send(JSON.stringify({ t: 'o', d: s.buf, replay: true }));

  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'i' && typeof m.d === 'string') s.pty.write(m.d);
    else if (m.t === 'r') {
      const c = clampInt(m.c, 2, 500), r = clampInt(m.r, 2, 300);
      if (c && r) s.pty.resize(c, r);
    }
  });
  ws.on('close', () => { s.clients.delete(ws); s.lastSeen = Date.now(); });

  // keep the connection alive through proxies / mobile NAT
  const ping = setInterval(() => ws.readyState === 1 && ws.ping(), 25000);
  ws.on('close', () => clearInterval(ping));
}

function clampInt(v, lo, hi) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : 0;
}

server.listen(PORT, HOST, () => {
  console.log(`remote-shell listening on http://${HOST}:${PORT}`);
  console.log(DEV_NO_AUTH ? 'WARNING: auth disabled (DEV_NO_AUTH=1)' : `allowed users: ${ALLOWED.join(', ')}`);
});
