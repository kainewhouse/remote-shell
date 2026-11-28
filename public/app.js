(() => {
  const $ = s => document.querySelector(s);
  const LS = window.localStorage;
  const body = document.body;

  // ---------- terminal ----------
  const term = new Terminal({
    fontFamily: 'ui-monospace, Menlo, "SF Mono", monospace',
    fontSize: Number(LS.getItem('fontSize')) || 13,
    cursorBlink: true,
    scrollback: 5000,
    macOptionIsMeta: true,
    theme: {
      background: '#151526', foreground: '#2bd07a', cursor: '#2bd07a', cursorAccent: '#151526',
      selectionBackground: '#2c4a44',
      black: '#222434', red: '#f2555a', green: '#2bd07a', yellow: '#f0c75e', blue: '#5c9cf5', magenta: '#c08cf2', cyan: '#4fd1d9', white: '#d4d6e2',
      brightBlack: '#84869a', brightRed: '#ff7a7e', brightGreen: '#5ee69a', brightYellow: '#ffd97d', brightBlue: '#82b5ff', brightMagenta: '#d6aaff', brightCyan: '#7ae4ea', brightWhite: '#ffffff',
    },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open($('#term'));

  const ta = term.textarea;
  if (ta) for (const [k, v] of Object.entries({ autocorrect: 'off', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' })) ta.setAttribute(k, v);

  // ---------- connection ----------
  let ws = null, sessionId = LS.getItem('session') || null, sessionN = null, retry = 0, retryTimer = null, wantOpen = true;
  let host = '';
  const pill = $('#pill');
  const setStatus = s => { pill.classList.toggle('bad', s === 'bad'); pill.classList.toggle('off', s === 'none'); };

  function connect(id) {
    clearTimeout(retryTimer);
    if (ws) { ws.onclose = null; ws.close(); }
    wantOpen = true;
    const q = new URLSearchParams({ cols: term.cols, rows: term.rows });
    if (id) q.set('session', id);
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const sock = new WebSocket(`${proto}://${location.host}/ws?${q}`);
    ws = sock;
    sock.onopen = () => { retry = 0; setStatus('ok'); };
    sock.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.t === 'o') term.write(m.d);
      else if (m.t === 's') {
        term.reset();
        line.reset();
        sessionId = m.id; sessionN = m.n;
        LS.setItem('session', m.id);
        renderPill(); refreshTitle();
      } else if (m.t === 'x') {
        term.write(`\r\n\x1b[2m[process exited${m.code ? ' with code ' + m.code : ''}]\x1b[0m\r\n`);
        sessionId = null; sessionN = null; LS.removeItem('session'); wantOpen = false;
        afterExit();
      }
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      setStatus('bad');
      if (!wantOpen) return;
      const delay = Math.min(10000, 500 * 2 ** retry++);
      retryTimer = setTimeout(() => connect(sessionId), delay);
    };
  }

  async function afterExit() {
    const list = await fetchSessions();
    if (list.length) {
      term.write('\x1b[2m[switching to another session…]\x1b[0m\r\n');
      setTimeout(() => connect(list[list.length - 1].id), 600);
    } else {
      term.write('\x1b[2m[tap + for a new session]\x1b[0m\r\n');
      setStatus('none'); renderPill();
    }
  }

  const rawSend = d => ws && ws.readyState === 1 && ws.send(JSON.stringify({ t: 'i', d }));
  const send = d => { line.feed(d); rawSend(d); };
  term.onResize(({ cols, rows }) => ws && ws.readyState === 1 && ws.send(JSON.stringify({ t: 'r', c: cols, r: rows })));

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && wantOpen && (!ws || ws.readyState > 1)) { retry = 0; connect(sessionId); }
  });
  window.addEventListener('online', () => { if (wantOpen && (!ws || ws.readyState > 1)) connect(sessionId); });

  // ---------- history capture ----------
  // Tracks what you type at the prompt. A line is saved on Enter only if it was typed
  // plainly (no arrow-key recall / tab completion) and is visibly echoed on screen,
  // so passwords (not echoed) and full-screen apps (vim, htop) are never recorded.
  const line = {
    buf: '', dirty: false,
    reset() { this.buf = ''; this.dirty = false; },
    feed(d) {
      if (term.buffer.active.type === 'alternate') { this.reset(); return; }
      d = d.replace(/\x1b\[20[01]~/g, '');           // bracketed paste markers
      for (let i = 0; i < d.length; i++) {
        const ch = d[i], c = ch.charCodeAt(0);
        if (ch === '\r' || ch === '\n') { this.commit(); continue; }
        if (c === 0x7f || c === 0x08) { this.buf = this.buf.slice(0, -1); continue; }
        if (c === 0x03 || c === 0x15 || c === 0x04) { this.reset(); continue; }   // ^C ^U ^D
        if (c < 0x20 || c === 0x1b) { this.dirty = true; if (c === 0x1b) i = d.length; continue; }
        this.buf += ch;
      }
    },
    commit() {
      const cmd = this.buf.trim(), clean = cmd && !this.dirty;
      const b = term.buffer.active, row = b.baseY + b.cursorY;
      this.reset();
      if (!clean) return;
      if (echoed(cmd, row)) return saveHistory(cmd);
      setTimeout(() => { if (echoed(cmd, row)) saveHistory(cmd); }, 400);  // echo may still be in flight
    },
  };
  function echoed(cmd, y) {
    const b = term.buffer.active;
    let text = '';
    for (let i = 0; i < 6 && y >= 0; i++, y--) {        // current line plus wrapped lines above it
      const l = b.getLine(y);
      if (!l) break;
      text = l.translateToString(true) + text;
      if (!l.isWrapped) break;
    }
    text = text.trimEnd();
    if (!text.endsWith(cmd)) return false;
    // must follow a shell prompt on the same line, so stray echoed text (e.g. a password
    // typed before its prompt appeared) is not mistaken for a command
    const before = text.slice(0, -cmd.length).trimEnd();
    return /[%$#>❯➜»λ\]]$/.test(before);
  }
  async function saveHistory(cmd) {
    try { await fetch('/api/history', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cmd }) }); } catch { }
    if (activeTab === 'history' && !panel.hidden) loadHistory();
  }

  // ---------- modifiers ----------
  const mods = { ctrl: 0, alt: 0 }; // 0 off, 1 one-shot, 2 locked
  function paintMods() {
    for (const k in mods) {
      const b = document.querySelector(`[data-mod="${k}"]`);
      b.classList.toggle('on', mods[k] === 1);
      b.classList.toggle('lock', mods[k] === 2);
    }
  }
  function consumeMods() {
    const m = { ctrl: !!mods.ctrl, alt: !!mods.alt };
    for (const k in mods) if (mods[k] === 1) mods[k] = 0;
    paintMods();
    return m;
  }
  function ctrlChar(ch) {
    const c = ch.toUpperCase().charCodeAt(0);
    if (c >= 64 && c <= 95) return String.fromCharCode(c - 64);
    if (ch === ' ') return '\x00';
    if (ch === '?') return '\x7f';
    return ch;
  }
  function withMods(d) {
    if (!mods.ctrl && !mods.alt) return d;
    const m = consumeMods();
    if (m.ctrl && d.length === 1) d = ctrlChar(d);
    if (m.alt) d = '\x1b' + d;
    return d;
  }
  term.onData(d => send(withMods(d)));

  // ---------- key definitions ----------
  const CSI = '\x1b[';
  const app = () => term.modes.applicationCursorKeysMode;
  const ARROW = { up: 'A', down: 'B', right: 'C', left: 'D', home: 'H', end: 'F' };
  const TILDE = { pgUp: 5, pgDn: 6, del: 3, ins: 2, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 };
  const SS3 = { F1: 'P', F2: 'Q', F3: 'R', F4: 'S' };
  const FIXED = { esc: '\x1b', ctrlc: '\x03', ctrld: '\x04', 'Alt-r': '\x1br', '^X^X': '\x18\x18' };

  function keySeq(k) {
    const mod = (() => { const m = consumeMods(); return 1 + (m.alt ? 2 : 0) + (m.ctrl ? 4 : 0); })();
    if (ARROW[k]) return mod > 1 ? `${CSI}1;${mod}${ARROW[k]}` : (app() ? '\x1bO' : CSI) + ARROW[k];
    if (TILDE[k]) return mod > 1 ? `${CSI}${TILDE[k]};${mod}~` : `${CSI}${TILDE[k]}~`;
    if (SS3[k]) return mod > 1 ? `${CSI}1;${mod}${SS3[k]}` : '\x1bO' + SS3[k];
    if (k === 'tab') return mod & 2 ? '\x1b\t' : '\t';
    if (/^\^.$/.test(k)) return ctrlChar(k[1]);
    return FIXED[k] || '';
  }

  async function paste() {
    try { const t = await navigator.clipboard.readText(); if (t) term.paste(t); }
    catch { const t = prompt('Paste text:'); if (t) term.paste(t); }
  }

  let lastTap = { k: null, t: 0 };
  function press(b) {
    if (b.dataset.mod) {
      const k = b.dataset.mod, now = Date.now();
      const dbl = lastTap.k === k && now - lastTap.t < 350;
      lastTap = { k, t: now };
      mods[k] = dbl ? 2 : (mods[k] ? 0 : 1);
      paintMods();
      return;
    }
    if (b.dataset.s) return send(withMods(b.dataset.s));
    const k = b.dataset.k;
    if (k === 'paste') return paste();
    const seq = keySeq(k);
    if (seq) send(seq);
  }
  // pointerdown + preventDefault keeps the iOS keyboard from closing
  for (const el of [$('#keys'), $('#keygrid'), $('#hostbar'), $('.tabs')]) {
    el.addEventListener('pointerdown', e => { if (e.target.closest('button')) e.preventDefault(); });
  }
  $('#keys').addEventListener('click', e => { const b = e.target.closest('button'); if (b) press(b); });

  // extra-keys grid: two blocks of four per row
  const GRID = [
    ['^C', '^\\', '^S', '^Z'], ['/', '|', '~', '-'],
    ['home', 'pgUp', 'pgDn', 'end'], ['=', ':', ';', '!'],
    ['*', '$', '%', '^'], ['<', '>', '(', ')'],
    ['{', '}', '[', ']'], ['paste', 'del', 'ins', '@'],
    ['F1', 'F2', 'F3', 'F4'], ['F5', 'F6', 'F7', 'F8'],
    ['F9', 'F10', 'F11', 'F12'], ['^_', '^L', 'Alt-r', '^X^X'],
    ['^R', '^G', '^N', '^P'], ['◀', '▲', '▼', '▶'],
  ];
  const ARROW_LABEL = { '◀': 'left', '▲': 'up', '▼': 'down', '▶': 'right' };
  const isKey = l => l === 'paste' || ARROW_LABEL[l] || ARROW[l] || TILDE[l] || SS3[l] || FIXED[l] || /^\^.$/.test(l);
  const grid = $('#keygrid');
  for (let r = 0; r < GRID.length; r += 2) {
    for (const [i, half] of [GRID[r], GRID[r + 1]].entries()) {
      if (i === 1) grid.append(Object.assign(document.createElement('span'), { className: 'gap' }));
      for (const label of half) {
        const b = document.createElement('button');
        b.textContent = label;
        if (ARROW_LABEL[label]) b.dataset.k = ARROW_LABEL[label];
        else if (isKey(label)) b.dataset.k = label;
        else b.dataset.s = label;
        grid.append(b);
      }
    }
  }
  grid.addEventListener('click', e => { const b = e.target.closest('button'); if (b) press(b); });

  // ---------- panel (replaces the keyboard) ----------
  const panel = $('#panel');
  let activeTab = 'keys';
  function openPanel(tab) {
    if (tab) selectTab(tab);
    panel.hidden = false;
    body.classList.add('panel-open');
    $('#panel-ic').style.display = 'none'; $('#abc').hidden = false;
    if (document.activeElement === ta) ta.blur();
    layout();
  }
  function closePanel(focusKbd) {
    panel.hidden = true;
    body.classList.remove('panel-open');
    $('#panel-ic').style.display = ''; $('#abc').hidden = true;
    if (focusKbd) term.focus();
    layout();
  }
  $('#panel-btn').onclick = () => panel.hidden ? openPanel() : closePanel(true);
  $('#kbd-btn').onclick = () => closePanel(true);
  ta && ta.addEventListener('focus', () => { if (!panel.hidden) closePanel(false); });

  function selectTab(tab) {
    activeTab = tab;
    for (const t of document.querySelectorAll('.tab[data-tab]')) t.classList.toggle('on', t.dataset.tab === tab);
    for (const p of document.querySelectorAll('.page')) p.hidden = p.dataset.page !== tab;
    if (tab === 'history') loadHistory();
  }
  for (const t of document.querySelectorAll('.tab[data-tab]')) t.onclick = () => selectTab(t.dataset.tab);

  // ---------- history panel ----------
  let hist = [];
  async function loadHistory() {
    try { const r = await fetch('/api/history', { cache: 'no-store' }); hist = r.ok ? await r.json() : []; } catch { hist = []; }
    renderHistory();
  }
  function renderHistory() {
    const q = $('#hist-q').value.trim().toLowerCase();
    const items = q ? hist.filter(h => h.cmd.toLowerCase().includes(q)) : hist;
    const ul = $('#hist-list');
    ul.innerHTML = '';
    $('#hist-empty').hidden = hist.length > 0;
    $('.hist-head').style.display = hist.length ? '' : 'none';
    for (const h of items) {
      const li = document.createElement('li');
      const c = document.createElement('span');
      c.className = 'cmd'; c.textContent = h.cmd; c.title = 'Insert at prompt';
      c.onclick = () => { send(h.cmd); };
      const run = document.createElement('button');
      run.className = 'run'; run.setAttribute('aria-label', 'Run');
      run.innerHTML = '<svg class="ic"><use href="#i-play"/></svg>';
      run.onclick = () => { send('\x15' + h.cmd + '\r'); };   // ^U clears whatever is at the prompt first
      li.append(c, run);
      ul.append(li);
    }
  }
  $('#hist-q').addEventListener('input', renderHistory);
  $('#hist-clear').onclick = async () => {
    if (!confirm('Clear all command history?')) return;
    await fetch('/api/history', { method: 'DELETE' });
    loadHistory();
  };

  // ---------- layout (follow the iOS keyboard) ----------
  const appEl = $('#app');
  let fitTimer = null;
  // iOS 26 blurs any page content that is scrolled under the status bar. The page itself
  // must never scroll (iOS tries to when the keyboard opens), so pin it back to 0,0.
  function pinScroll() {
    const y = window.scrollY || document.documentElement.scrollTop || document.body.scrollTop;
    if (y) { window.scrollTo(0, 0); document.body.scrollTop = 0; }
  }
  window.addEventListener('scroll', () => { pinScroll(); layout(); }, { passive: true });
  function layout() {
    pinScroll();
    const vv = window.visualViewport;
    if (vv) {
      appEl.style.height = vv.height + 'px';
      appEl.style.transform = `translateY(${vv.offsetTop}px)`;
      body.classList.toggle('kbd-open', window.innerHeight - vv.height > 120);
    }
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => { try { fit.fit(); } catch { } }, 30);
  }
  window.addEventListener('resize', layout);
  window.visualViewport && window.visualViewport.addEventListener('resize', layout);
  window.visualViewport && window.visualViewport.addEventListener('scroll', layout);

  function setFont(delta) {
    const size = Math.max(8, Math.min(28, term.options.fontSize + delta));
    term.options.fontSize = size;
    LS.setItem('fontSize', size);
    layout();
  }
  $('#font-up').onclick = () => setFont(1);
  $('#font-down').onclick = () => setFont(-1);

  // ---------- sessions ----------
  async function fetchSessions() {
    try { const r = await fetch('/api/sessions', { cache: 'no-store' }); return r.ok ? r.json() : []; }
    catch { return []; }
  }
  let sessionTitle = '', sessionCount = 0;
  function renderPill() {
    $('#pill-name').textContent = host || 'Shell';
    $('#pill-n').textContent = sessionId ? (sessionCount > 1 ? `#${sessionN} · ${sessionTitle}` : sessionTitle) : 'no session';
    $('#pill-close').style.visibility = sessionId ? '' : 'hidden';
  }
  async function refreshTitle() {
    const list = await fetchSessions();
    sessionCount = list.length;
    const cur = list.find(s => s.id === sessionId);
    sessionTitle = cur ? cur.title : '';
    renderPill();
  }
  setInterval(() => document.visibilityState === 'visible' && sessionId && refreshTitle(), 4000);
  fetch('/api/info').then(r => r.json()).then(i => { host = i.host; renderPill(); }).catch(() => { });

  const sheet = $('#sheet');
  async function openSheet() {
    const list = await fetchSessions();
    const ul = $('#session-list');
    ul.innerHTML = '';
    if (!list.length) ul.innerHTML = '<li class="meta">No running sessions</li>';
    for (const s of list) {
      const li = document.createElement('li');
      if (s.id === sessionId) li.className = 'cur';
      const name = document.createElement('span');
      name.className = 'name'; name.textContent = `#${s.n}  ${s.title}`;
      const meta = document.createElement('span');
      meta.className = 'meta'; meta.textContent = s.id === sessionId ? 'this device' : s.clients ? `${s.clients} attached` : 'detached';
      const kill = document.createElement('button');
      kill.className = 'sq'; kill.setAttribute('aria-label', 'Close session');
      kill.innerHTML = '<svg class="ic"><use href="#i-x"/></svg>';
      name.onclick = () => { closeSheet(); if (s.id !== sessionId) connect(s.id); };
      kill.onclick = async () => { if (await killSession(s)) setTimeout(openSheet, 300); };
      li.append(name, meta, kill);
      ul.append(li);
    }
    sheet.hidden = false;
  }
  async function killSession(s) {
    if (!confirm(`Close session #${s.n} (${s.title})?`)) return false;
    await fetch(`/api/sessions/${s.id}`, { method: 'DELETE' });
    return true;
  }
  function closeSheet() { sheet.hidden = true; }
  pill.onclick = e => {
    if (e.target.closest('#pill-close')) {
      if (sessionId) killSession({ id: sessionId, n: sessionN, title: sessionTitle });
      return;
    }
    openSheet();
  };
  $('#sheet-close').onclick = closeSheet;
  sheet.addEventListener('click', e => { if (e.target === sheet) closeSheet(); });
  const newSession = () => { closeSheet(); sessionId = null; connect(null); if (panel.hidden) term.focus(); };
  $('#new-btn').onclick = newSession;
  $('#sheet-new').onclick = newSession;

  // ---------- go ----------
  renderPill();
  layout();
  setTimeout(() => { fit.fit(); connect(sessionId); }, 50);
})();
