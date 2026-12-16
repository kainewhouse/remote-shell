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
  const termEl = $('#term');
  term.open(termEl);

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
      if (m.t === 'o') term.write(m.d, notePrompt);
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
  const send = d => { line.feed(d); rawSend(d); followUntil = Date.now() + 1500; };
  // debounced so a pinch gesture does not spam the shell with SIGWINCH
  let resizeTimer = null;
  term.onResize(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => ws && ws.readyState === 1 && ws.send(JSON.stringify({ t: 'r', c: term.cols, r: term.rows })), 150);
  });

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

  // xterm handles Backspace keydown, but some software keyboards send only
  // editing events for repeats. Forward one delete per actual event, never
  // start a timer for a keyboard key whose release we might not receive.
  let backspaceHandled = false;
  term.onKey(({ domEvent }) => {
    if (domEvent.key !== 'Backspace') return;
    backspaceHandled = true;
    setTimeout(() => { backspaceHandled = false; }, 0);
  });
  function keyboardDelete(e) {
    if (e.inputType !== 'deleteContentBackward' || e.isComposing) return;
    if (e.type === 'beforeinput') {
      if (!e.cancelable) return; // handle the corresponding input instead
      e.preventDefault();
    }
    if (!backspaceHandled) send(withMods('\x7f'));
    backspaceHandled = false;
  }
  ta?.addEventListener('beforeinput', keyboardDelete);
  ta?.addEventListener('input', keyboardDelete);

  // ---------- key definitions ----------
  const CSI = '\x1b[';
  const app = () => term.modes.applicationCursorKeysMode;
  const ARROW = { up: 'A', down: 'B', right: 'C', left: 'D', home: 'H', end: 'F' };
  const TILDE = { pgUp: 5, pgDn: 6, del: 3, ins: 2, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 };
  const SS3 = { F1: 'P', F2: 'Q', F3: 'R', F4: 'S' };
  // clrline: ^E (end of line) then ^U (delete to start) clears the whole line in zsh and bash
  const FIXED = { esc: '\x1b', ctrlc: '\x03', ctrld: '\x04', clrline: '\x05\x15', 'Alt-r': '\x1br', '^X^X': '\x18\x18' };

  function keySeq(k) {
    const mod = (() => { const m = consumeMods(); return 1 + (m.alt ? 2 : 0) + (m.ctrl ? 4 : 0); })();
    if (ARROW[k]) return mod > 1 ? `${CSI}1;${mod}${ARROW[k]}` : (app() ? '\x1bO' : CSI) + ARROW[k];
    if (TILDE[k]) return mod > 1 ? `${CSI}${TILDE[k]};${mod}~` : `${CSI}${TILDE[k]}~`;
    if (SS3[k]) return mod > 1 ? `${CSI}1;${mod}${SS3[k]}` : '\x1bO' + SS3[k];
    if (k === 'tab') return mod & 2 ? '\x1b\t' : '\t';
    if (/^\^.$/.test(k)) return ctrlChar(k[1]);
    return FIXED[k] || '';
  }

  // Paste: try the clipboard API first (iOS shows a small "Paste" bubble to allow it).
  // If that is refused or unavailable, open the line editor, a real text field where
  // iOS's normal touch-and-hold Paste menu works.
  const pasteSheet = $('#paste-sheet'), pasteText = $('#paste-text');
  async function paste() {
    try {
      const t = await navigator.clipboard.readText();
      if (t) { term.paste(t); return; }
    } catch { }
    openEditor();
  }

  // Where the shell prompt ends. Updated whenever output arrives while nothing has been
  // typed on the line yet, i.e. right after the shell prints a fresh prompt. A marker
  // keeps the row correct as scrollback grows.
  let promptAt = null;
  const PROMPT_END = /[%$#>❯➜»λ\]] $/;
  function notePrompt() {
    const b = term.buffer.active;
    if (line.buf || line.dirty || b.type === 'alternate' || !b.cursorX) return;
    if (promptAt) promptAt.marker.dispose();
    promptAt = { marker: term.registerMarker(0), col: b.cursorX };
  }
  const rowFull = l => { const c = l && l.getCell(term.cols - 1); return !!(c && c.getChars()); };

  // The command typed at the shell prompt (all the rows it spans, minus the prompt).
  // null if there is no recognisable prompt (e.g. inside vim).
  function currentCommand() {
    const b = term.buffer.active;
    if (b.type === 'alternate') return null;
    const y = b.baseY + b.cursorY;
    let start = null;
    if (promptAt && promptAt.marker.line >= 0 && promptAt.marker.line <= y && y - promptAt.marker.line < 60) {
      const l = b.getLine(promptAt.marker.line);
      if (l && PROMPT_END.test(l.translateToString(false, 0, promptAt.col))) start = { row: promptAt.marker.line, col: promptAt.col };
    }
    if (!start) {           // fallback: a prompt at the start of the cursor's (wrapped) line
      let top = y;
      while (top > 0 && b.getLine(top).isWrapped) top--;
      const m = /[%$#>❯➜»λ\]] /.exec(b.getLine(top).translateToString(true));
      if (!m) return null;
      start = { row: top, col: m.index + 2 };
    }
    let bot = y;            // the command may continue below the cursor
    while (bot - y < 60 && b.getLine(bot + 1) && (b.getLine(bot + 1).isWrapped || rowFull(b.getLine(bot))) && b.getLine(bot + 1).translateToString(true)) bot++;
    let text = '';
    for (let i = start.row; i <= bot; i++) {
      const l = b.getLine(i), from = i === start.row ? start.col : 0;
      if (i === bot) text += l.translateToString(true, from);
      else if (rowFull(l) || b.getLine(i + 1).isWrapped) text += l.translateToString(false, from);
      else text += l.translateToString(true, from) + '\n';
    }
    return text.trimEnd();
  }

  // Line editor. Prefilled with the current command; Done/Run replace the shell's line
  // with whatever is in the box. If no command could be read, the text is just inserted.
  let editOrig = null;
  function openEditor() {
    editOrig = currentCommand();
    $('#paste-title').textContent = editOrig === null ? 'Insert text' : 'Edit line';
    pasteText.value = editOrig || '';
    pasteSheet.hidden = false;
    pasteText.focus();
    pasteText.setSelectionRange(pasteText.value.length, pasteText.value.length);
  }
  function closePasteSheet(refocus) {
    // Move directly between text fields while the tap still has user activation.
    if (refocus && panel.hidden) term.focus();
    else pasteText.blur();
    pasteSheet.hidden = true;
  }
  function submitPaste(enter) {
    const t = pasteText.value;
    closePasteSheet(true);
    if (editOrig !== null && t !== editOrig) send(FIXED.clrline);
    if (t && t !== editOrig) term.paste(t);
    if (enter) send('\r');
  }

  // Select view: the terminal's text in a native text field, so iOS selection handles,
  // Select All, Copy, Look Up and Share all work. Wrapped lines are joined back together.
  const selSheet = $('#select-sheet'), selText = $('#select-text');
  function openSelect() {
    const b = term.buffer.active, lines = [];
    let topLine = 0;
    for (let i = 0; i < b.length; i++) {
      const l = b.getLine(i);
      if (!l) continue;
      if (i === b.viewportY) topLine = l.isWrapped ? lines.length - 1 : lines.length;
      if (l.isWrapped && lines.length) lines[lines.length - 1] += l.translateToString(true);
      else lines.push(l.translateToString(true));
    }
    while (lines.length > topLine + 1 && !lines[lines.length - 1]) lines.pop();
    if (document.activeElement === ta) ta.blur();
    selText.style.fontSize = term.options.fontSize + 'px';
    selText.style.lineHeight = (cell().height || term.options.fontSize * 1.2) + 'px';
    selText.value = lines.join('\n');
    selSheet.hidden = false;
    selText.scrollTop = topLine * (cell().height || 16);
  }
  function closeSelect() { selText.blur(); selSheet.hidden = true; }

  // touch-and-hold menu
  const menu = $('#menu');
  function openMenu(x, y) {
    menu.hidden = false;
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(innerWidth - w - 8, x - w / 2)) + 'px';
    menu.style.top = (y - h - 14 > 50 ? y - h - 14 : y + 24) + 'px';
  }
  const closeMenu = () => { menu.hidden = true; };
  menu.addEventListener('pointerdown', e => e.preventDefault());   // keep the keyboard as it is
  menu.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    closeMenu();
    ({ paste, select: openSelect, edit: openEditor })[b.dataset.act]();
  });
  document.addEventListener('touchstart', e => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); }, { capture: true, passive: true });

  // Only the accessory key has a directly observable finger-down lifetime.
  // A short tap uses the regular click path so a swipe never starts a delete.
  const backspace = $('#backspace');
  let repeatTimer, skipRelease = false;
  function stopRepeat() {
    clearTimeout(repeatTimer);
    backspace.classList.remove('on');
  }
  backspace.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return;
    stopRepeat();
    skipRelease = false;
    backspace.setPointerCapture(e.pointerId);
    const deadline = performance.now() + 8000;
    const connection = ws;
    function tick() {
      if (performance.now() >= deadline || document.hidden || ws !== connection ||
          !backspace.hasPointerCapture(e.pointerId)) return stopRepeat();
      skipRelease = true;
      backspace.classList.add('on');
      send(withMods('\x7f'));
      repeatTimer = setTimeout(tick, 85);
    }
    repeatTimer = setTimeout(tick, 420);
  });
  backspace.addEventListener('pointermove', e => {
    if (document.elementFromPoint(e.clientX, e.clientY) !== backspace) stopRepeat();
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    backspace.addEventListener(event, stopRepeat);
  }
  window.addEventListener('blur', stopRepeat);
  document.addEventListener('visibilitychange', stopRepeat);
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
    if (k === 'backspace') {
      if (!skipRelease) send(withMods('\x7f'));
      skipRelease = false;
      return;
    }
    if (k === 'paste') return paste();
    const seq = keySeq(k);
    if (seq) send(seq);
  }
  // Keep an active software keyboard up through the entire tap. On iOS the
  // synthesized mouse events after touchend can still blur the input. Activate
  // the button here so clipboard reads also start inside the user gesture.
  function keepKeyboard(el, input) {
    let tap = null;
    el.addEventListener('touchstart', e => {
      const button = e.target.closest('button');
      tap = button && e.touches.length === 1 && document.activeElement === input
        ? { button, start: e.touches[0] } : null;
    }, { passive: true });
    el.addEventListener('touchmove', e => {
      if (!tap) return;
      const t = e.touches[0];
      if (e.touches.length !== 1 || Math.hypot(t.clientX - tap.start.clientX, t.clientY - tap.start.clientY) > 10) tap = null;
    }, { passive: true });
    el.addEventListener('touchcancel', () => { tap = null; });
    el.addEventListener('touchend', e => {
      const button = tap?.button;
      tap = null;
      if (!button || e.touches.length || !e.cancelable) return;
      e.preventDefault();
      const t = e.changedTouches[0];
      if (!button.contains(document.elementFromPoint(t.clientX, t.clientY))) return;
      if (document.activeElement !== input) input.focus({ preventScroll: true });
      button.click();
    }, { passive: false });
  }
  keepKeyboard($('#keys'), ta);
  keepKeyboard(menu, ta);
  keepKeyboard(pasteSheet, pasteText);
  for (const el of [$('#keys'), $('#keygrid'), $('#hostbar'), $('.tabs'), pasteSheet]) {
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
    fitTimer = setTimeout(fitTerm, 30);
  }

  // ---------- fit, wide mode, horizontal pan ----------
  // Wide mode keeps at least `minCols` columns even when they don't fit the screen;
  // the terminal is then wider than the phone and you pan left/right with a finger.
  const WIDTHS = [0, 80, 100, 120];
  let minCols = Number(LS.getItem('minCols')) || 0, panX = 0, followUntil = 0;
  const cell = () => term._core._renderService.dimensions.css.cell;
  const pad = () => { const cs = getComputedStyle(termEl); return { l: parseFloat(cs.paddingLeft) || 0, r: parseFloat(cs.paddingRight) || 0, t: parseFloat(cs.paddingTop) || 0, b: parseFloat(cs.paddingBottom) || 0 }; };
  const visibleWidth = () => { const p = pad(); return termEl.clientWidth - p.l - p.r; };
  function fitTerm() {
    const c = cell();
    if (!c || !c.width || !c.height || !termEl.clientWidth) return;
    const p = pad();
    const fitCols = Math.max(10, Math.floor((visibleWidth() - 4) / c.width));
    const rows = Math.max(3, Math.floor((termEl.clientHeight - p.t - p.b) / c.height));
    const cols = Math.max(fitCols, minCols);
    if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
    term.element.style.width = cols > fitCols ? Math.ceil(cols * c.width + 4) + 'px' : '';
    setPan(panX);
  }
  const hbar = $('#hbar');
  function setPan(x) {
    const vis = visibleWidth(), total = term.element.offsetWidth;
    panX = Math.max(0, Math.min(total - vis, x)) || 0;
    term.element.style.transform = panX ? `translateX(${-panX}px)` : '';
    const wide = total > vis + 1;
    hbar.hidden = !wide;
    if (wide) { hbar.style.width = (vis / total * vis) + 'px'; hbar.style.transform = `translateX(${panX / total * vis}px)`; }
  }
  // focusing xterm's hidden textarea can make iOS scroll #term itself; undo that
  termEl.addEventListener('scroll', () => { termEl.scrollLeft = 0; termEl.scrollTop = 0; });
  // shortly after you type, keep the cursor in view (so the prompt pans back to the left)
  term.onCursorMove(() => {
    if (Date.now() > followUntil || !term.element.style.width) return;
    const w = cell().width, x = term.buffer.active.cursorX * w, vis = visibleWidth();
    if (x < panX + w) setPan(x - vis / 2);
    else if (x > panX + vis - 2 * w) setPan(x - vis + 6 * w);
  });
  function setWide(n) {
    minCols = n;
    LS.setItem('minCols', n);
    $('#wide-btn').textContent = n ? `↔ ${n}` : '↔ fit';
    panX = 0;
    fitTerm();
    toast(n ? `Wide: ${n} columns, swipe sideways to pan` : 'Fit to screen');
  }
  $('#wide-btn').onclick = () => setWide(WIDTHS[(WIDTHS.indexOf(minCols) + 1) % WIDTHS.length] || 0);
  $('#wide-btn').textContent = minCols ? `↔ ${minCols}` : '↔ fit';

  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 1200);
  }
  window.addEventListener('resize', layout);
  window.visualViewport && window.visualViewport.addEventListener('resize', layout);
  window.visualViewport && window.visualViewport.addEventListener('scroll', layout);

  function setFontSize(size) {
    size = Math.max(6, Math.min(28, Math.round(size * 2) / 2));
    if (size === term.options.fontSize) return;
    term.options.fontSize = size;
    LS.setItem('fontSize', size);
    layout();
    setTimeout(() => toast(`${size}px · ${term.cols}×${term.rows}`), 40);
  }
  $('#font-up').onclick = () => setFontSize(Math.floor(term.options.fontSize) + 1);
  $('#font-down').onclick = () => setFontSize(Math.ceil(term.options.fontSize) - 1);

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

  // ---------- paste sheet ----------
  $('#edit-btn').onclick = openEditor;
  $('#paste-all').onclick = () => { pasteText.focus(); pasteText.select(); };
  $('#paste-close').onclick = () => closePasteSheet(true);
  $('#paste-send').onclick = () => submitPaste(false);
  $('#paste-run').onclick = () => submitPaste(true);
  $('#paste-clear').onclick = () => { pasteText.value = ''; pasteText.focus(); };
  $('#select-done').onclick = closeSelect;
  pasteSheet.addEventListener('click', e => { if (e.target === pasteSheet) closePasteSheet(true); });

  // ---------- touch: scroll, pan, pinch, long-press ----------
  // All touches on the terminal are handled here instead of by xterm, so the gestures
  // don't fight: one finger scrolls (vertical) or pans (horizontal, wide mode), locked
  // to whichever direction you start in; two fingers pinch the font size; touch and
  // hold opens the Paste / Select / Edit line menu; a tap focuses the terminal (opens the keyboard).
  {
    let mode = null, x0 = 0, y0 = 0, lx = 0, ly = 0, lt = 0, vx = 0, vy = 0, acc = 0;
    let holdTimer = null, held = false, pinchD0 = 0, pinchF0 = 0, raf = 0;
    const dist = ts => Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY);
    const cancelHold = () => { clearTimeout(holdTimer); holdTimer = null; };
    const stopFling = () => { cancelAnimationFrame(raf); raf = 0; };

    function scrollPx(dy) {          // dy > 0: finger moved up, show later output
      const h = cell().height || 16;
      acc += dy;
      const n = Math.trunc(acc / h);
      if (!n) return;
      acc -= n * h;
      if (term.buffer.active.type === 'alternate') {
        // full-screen apps (less, man, htop) have no scrollback: send arrow keys instead
        const seq = (app() ? '\x1bO' : CSI) + (n > 0 ? 'B' : 'A');
        rawSend(seq.repeat(Math.min(Math.abs(n), 5)));
      } else term.scrollLines(n);
    }
    function fling(axis, v) {
      let last = performance.now();
      const step = now => {
        const dt = Math.min(32, now - last); last = now;
        if (axis === 'v') scrollPx(v * dt); else setPan(panX + v * dt);
        v *= Math.pow(0.994, dt);
        raf = Math.abs(v) > 0.03 ? requestAnimationFrame(step) : 0;
      };
      raf = requestAnimationFrame(step);
    }

    termEl.addEventListener('touchstart', e => {
      e.stopPropagation();
      stopFling();
      if (e.touches.length >= 2) {
        cancelHold();
        mode = 'pinch'; pinchD0 = dist(e.touches); pinchF0 = term.options.fontSize;
        return;
      }
      const t = e.touches[0];
      mode = null; held = false; acc = 0; vx = vy = 0;
      x0 = lx = t.clientX; y0 = ly = t.clientY; lt = performance.now();
      cancelHold();
      holdTimer = setTimeout(() => { holdTimer = null; held = true; openMenu(x0, y0); }, 500);
    }, { capture: true, passive: true });

    termEl.addEventListener('touchmove', e => {
      e.stopPropagation();
      if (e.cancelable) e.preventDefault();
      if (mode === 'pinch') {
        if (e.touches.length >= 2 && pinchD0) setFontSize(pinchF0 * dist(e.touches) / pinchD0);
        return;
      }
      const t = e.touches[0];
      if (!mode) {
        const dx = t.clientX - x0, dy = t.clientY - y0;
        if (Math.hypot(dx, dy) < 8) return;
        cancelHold();
        mode = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
      }
      const now = performance.now(), dt = Math.max(1, now - lt);
      const ddx = lx - t.clientX, ddy = ly - t.clientY;
      vx = 0.7 * (ddx / dt) + 0.3 * vx; vy = 0.7 * (ddy / dt) + 0.3 * vy;
      lx = t.clientX; ly = t.clientY; lt = now;
      if (mode === 'v') scrollPx(ddy);
      else setPan(panX + ddx);
    }, { capture: true, passive: false });

    const end = e => {
      e.stopPropagation();
      cancelHold();
      if (mode === 'pinch') { if (!e.touches.length) mode = null; return; }
      if (e.type === 'touchend' && !mode && !held) { term.focus(); return; }   // tap
      const fresh = performance.now() - lt < 80;
      if (fresh && mode === 'v' && Math.abs(vy) > 0.2) fling('v', vy);
      if (fresh && mode === 'h' && Math.abs(vx) > 0.2) fling('h', vx);
      mode = null;
    };
    termEl.addEventListener('touchend', end, { capture: true });
    termEl.addEventListener('touchcancel', end, { capture: true });
    // stop iOS Safari from zooming the whole page on pinch
    document.addEventListener('gesturestart', e => e.preventDefault());
  }

  // ---------- go ----------
  renderPill();
  layout();
  setTimeout(() => { fitTerm(); connect(sessionId); }, 50);
})();
