/* Web OJS browser app. Calculations: calc.js. Validation and ceremony: browser-TOAST engine (window.Toast). */
'use strict';
(() => {
  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const main = $('#main');
  const C = window.OjsCalc;
  const POLL_MS = 3000;

  // ------------------------------------------------------------ helpers
  async function api(method, url, body) {
    // A timeout makes a stalled venue network count as offline instead of hanging. Saves are safe to resend:
    // the server ignores a value it already has.
    const opts = { method, headers: {}, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout?.(20000) };
    if (method !== 'GET') opts.headers['x-ojs'] = '1';
    if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const r = await fetch(url, opts);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const detail = typeof data.detail === 'string' ? data.detail : Array.isArray(data.detail) ? 'The server rejected a value.' : `Request failed (${r.status}).`;
      const e = new Error(detail); e.status = r.status; throw e;
    }
    return data;
  }
  function toast(message, bad = false) {
    const el = document.createElement('div');
    el.className = 'toast' + (bad ? ' bad' : '');
    el.textContent = message;
    $('#toasts').append(el);
    setTimeout(() => el.remove(), bad ? 9000 : 4000);
  }
  const fmt = (v, digits = 0) => (typeof v === 'number' && Number.isFinite(v) ? (digits ? v.toFixed(digits) : String(Math.round(v * 1e6) / 1e6)) : '');
  const short = h => h.replace(' (CV)', '');
  function fieldLabel(field) {
    let m;
    if ((m = /^RG(\d)$/.exec(field))) return 'Robot Game ' + m[1];
    if ((m = /^GP(\d)$/.exec(field))) return 'GP ' + m[1];
    if ((m = /^IP(\d)$/.exec(field))) return 'IP: ' + C.IP[+m[1]];
    if ((m = /^RD(\d)$/.exec(field))) return 'RD: ' + C.RD[+m[1]];
    return { AWARD: 'Award', ADV: 'Advance?', NOTE: 'Notes', IPC: 'IP comments', RDC: 'RD comments', TEAM_NAME: 'Team name', DUAL_EMCEE: 'Two emcees', IMPORT: 'Import', PRACTICE_RANDOM: 'Random practice scores', CLEARED: 'Cleared all entries' }[field] || field;
  }
  /** Client-side copy of the server's rules, so mistakes show at once. */
  function checkInput(field, raw, config, division) {
    const text = String(raw ?? '').trim();
    if (text === '') return { ok: true, value: null };
    const whole = SheetPaste.whole(text); // tolerates "245.0" from spreadsheets
    if (/^(IP|RD)\d$/.test(field)) return whole <= 4 ? { ok: true, value: whole } : { ok: false, msg: 'Rubric scores are whole numbers from 0 to 4.' };
    if (/^GP\d$/.test(field)) return [0, 2, 3, 4].includes(whole) ? { ok: true, value: whole } : { ok: false, msg: 'GP scores are 0, 2, 3 or 4.' };
    if (/^RG\d$/.test(field)) {
      const top = config.INFO.robot_game_max_score ?? 530;
      return whole <= top ? { ok: true, value: whole } : { ok: false, msg: `Robot game scores are whole numbers from 0 to ${top}.` };
    }
    if (field === 'AWARD') return C.awardLabels(config, division).includes(text) ? { ok: true, value: text } : { ok: false, msg: 'That award is not allocated here.' };
    if (field === 'ADV') return C.ADVANCE.includes(text) ? { ok: true, value: text } : { ok: false, msg: 'Advance must be Yes, No or Alt.' };
    return { ok: true, value: text };
  }

  // ------------------------------------------------------------ copies kept on this device
  // The sign-in and the last tournament data are kept so a reload, or a tab the phone discarded, opens offline.
  // Signing out deletes them. Edits not yet sent are kept separately (ojs-pending:<slug>) and survive sign-out.
  const SESSION_KEY = 'ojs-session', stateKey = slug => 'ojs-state:' + slug;
  const saved = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } }, // full storage: not fatal
    forget() { Object.keys(localStorage).filter(k => k === SESSION_KEY || k.startsWith('ojs-state:')).forEach(k => localStorage.removeItem(k)); },
  };
  const offlineError = e => !e.status; // no HTTP status: the request never reached the server
  let swReady = false; // the site itself is saved on this device

  // ------------------------------------------------------------ header + routing
  let session = null;
  let live = null;
  function header(where = '') {
    $('#where').textContent = where;
    $('#who').textContent = session ? session.label : '';
    $('#signout').hidden = !session;
    if (!live) $('#sync').hidden = true;
  }
  $('#signout').onclick = async () => {
    if (live?.pending.size && !confirm(`${live.pending.size} change(s) have not reached the server yet. They stay on this device and will be sent when you sign in again. Sign out anyway?`)) return;
    await api('POST', '/api/logout').catch(() => {});
    saved.forget();
    live?.stop(); live = null; session = null;
    location.hash = '#/';
    route();
  };
  window.addEventListener('hashchange', route);

  async function route() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    try { session = await api('GET', '/api/me'); saved.set(SESSION_KEY, session); }
    catch (e) {
      // Offline: carry on as whoever signed in on this device. The server still checks every save once back online.
      session = offlineError(e) ? saved.get(SESSION_KEY) : null;
      if (!session) localStorage.removeItem(SESSION_KEY);
    }
    if (parts[0] === 'admin') { live?.stop(); live = null; return session?.role === 'admin' ? adminPage() : adminLoginPage(); }
    if (parts[0] === 't' && parts[1]) {
      const slug = decodeURIComponent(parts[1]);
      if (!session || (session.role !== 'admin' && session.slug !== slug)) { live?.stop(); live = null; return loginPage(slug); }
      if (!live || live.slug !== slug) {
        live?.stop();
        live = new Live(slug);
        try { await live.load(); } catch (e) { live.stop(); live = null; main.innerHTML = `<div class="card error">${esc(e.message)}</div>`; return; }
      }
      return live.show(parts[2]);
    }
    live?.stop(); live = null;
    if (session?.slug) { location.hash = '#/t/' + encodeURIComponent(session.slug); return; }
    if (session?.role === 'admin') { location.hash = '#/admin'; return; }
    loginPage();
  }

  // ------------------------------------------------------------ sign-in pages
  async function loginPage(preselect = '') {
    header();
    main.onchange = main.onclick = main.onkeydown = null;
    let list = [];
    try { list = await api('GET', '/api/tournaments'); }
    catch (e) { toast(offlineError(e) ? 'No connection. Signing in needs one; after that, this device keeps working offline.' : e.message, true); }
    main.innerHTML = `<form class="card narrow" id="login">
      <h1>Sign in</h1>
      <p class="muted">For the judging team and tournament leadership.</p>
      <label for="slug">Tournament</label>
      <select id="slug" required>${list.length ? '' : '<option value="">No tournaments yet</option>'}${list.map(t => `<option value="${esc(t.slug)}" ${t.slug === preselect ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
      <label for="pin">PIN</label>
      <input id="pin" type="password" autocomplete="off" required>
      <p class="error" id="err"></p>
      <div class="row"><button>Sign in</button><a href="#/admin" class="muted" style="margin-left:auto">Administrator</a></div>
    </form>`;
    $('#pin').focus();
    $('#login').onsubmit = async ev => {
      ev.preventDefault();
      try {
        const r = await api('POST', '/api/login', { slug: $('#slug').value, pin: $('#pin').value });
        location.hash = '#/t/' + encodeURIComponent(r.slug);
        route();
      } catch (e) { $('#err').textContent = e.message; }
    };
  }

  function adminLoginPage() {
    header('Administration');
    main.onchange = main.onclick = main.onkeydown = null;
    main.innerHTML = `<form class="card narrow" id="login">
      <h1>Administrator</h1>
      <label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required>
      <p class="error" id="err"></p><button>Sign in</button>
    </form>`;
    $('#pw').focus();
    $('#login').onsubmit = async ev => {
      ev.preventDefault();
      try { await api('POST', '/api/admin/login', { password: $('#pw').value }); route(); } catch (e) { $('#err').textContent = e.message; }
    };
  }

  // ------------------------------------------------------------ administration
  async function adminPage() {
    header('Administration');
    main.onchange = main.onkeydown = null;
    const list = await api('GET', '/api/admin/tournaments');
    main.innerHTML = `
      <div class="card"><h2>Tournaments</h2>
        ${list.length ? `<table class="plain"><tr><th>Tournament</th><th>Teams</th><th>Status</th><th></th></tr>
        ${list.map(t => `<tr><td><a href="#/t/${esc(t.slug)}">${esc(t.name)}</a><div class="muted">${esc(t.slug)}</div></td><td>${t.teams}</td><td>${t.archived ? 'Archived' : 'Open'}</td>
          <td class="row"><button class="secondary" data-act="pins" data-slug="${esc(t.slug)}">Change PINs</button>
          <button class="secondary" data-act="archive" data-slug="${esc(t.slug)}" data-archived="${t.archived}">${t.archived ? 'Reopen' : 'Archive'}</button>
          <button class="danger" data-act="delete" data-slug="${esc(t.slug)}">Delete</button></td></tr>`).join('')}</table>` : '<p class="muted">None yet. Import one below.</p>'}
      </div>
      <form class="card" id="import"><h2>Import a tournament</h2>
        <p class="muted">Choose the MAESTRO-generated OJS workbook, or both division workbooks together. Teams, awards and settings come from the files.</p>
        <input type="file" id="files" multiple required>
        <div class="row" style="align-items:flex-start">
          <div style="flex:1"><label for="ja">Judge Advisor PIN</label><input type="text" id="ja" minlength="6" required autocomplete="off"><div class="muted">Full access, including awards.</div></div>
          <div style="flex:1"><label for="judge">Judge PIN</label><input type="text" id="judge" minlength="6" required autocomplete="off"><div class="muted">Rubric scores and comments only.</div></div>
        </div>
        <label><input type="checkbox" id="scores"> Also import scores already entered in the workbook</label>
        <p class="error" id="err"></p>
        <button>Import</button>
      </form>`;
    main.onclick = async ev => {
      const b = ev.target.closest('button[data-act]');
      if (!b) return;
      const slug = b.dataset.slug;
      try {
        if (b.dataset.act === 'pins') {
          const ja = prompt('New Judge Advisor PIN (6+ characters). Leave blank to keep it.') || null;
          const judge = prompt('New judge PIN (6+ characters). Leave blank to keep it.') || null;
          if (!ja && !judge) return;
          await api('PUT', `/api/admin/tournaments/${slug}/pins`, { ja_pin: ja, judge_pin: judge });
          toast('PINs changed. Everyone signed in to this tournament was signed out.');
        } else if (b.dataset.act === 'archive') {
          await api('PUT', `/api/admin/tournaments/${slug}/archive`, { archived: b.dataset.archived !== '1' });
        } else if (b.dataset.act === 'delete') {
          if (prompt(`This permanently deletes every score for this tournament. Type ${slug} to confirm.`) !== slug) return;
          await api('DELETE', `/api/admin/tournaments/${slug}`);
        }
        adminPage();
      } catch (e) { toast(e.message, true); }
    };
    $('#import').onsubmit = async ev => {
      ev.preventDefault();
      $('#err').textContent = '';
      try {
        const payload = await importPayload([...$('#files').files], $('#scores').checked);
        payload.ja_pin = $('#ja').value; payload.judge_pin = $('#judge').value;
        const r = await api('POST', '/api/admin/tournaments', payload);
        toast(`Imported ${payload.teams.length} teams.`);
        location.hash = '#/t/' + r.slug;
      } catch (e) { $('#err').textContent = e.message; }
    };
  }

  /** Read OJS workbooks with browser-TOAST's reader and build the import request. */
  async function importPayload(files, withScores) {
    // No accept= filter on the input: phones and cloud pickers often don't know the .xlsm
    // file type and grey those files out. Check the name here instead.
    if (!files.length) throw Error('Choose the OJS workbook file(s).');
    const wrong = files.filter(f => !/\.xls[mx]$/i.test(f.name));
    if (wrong.length) throw Error(`${wrong.map(f => f.name).join(', ')}: choose the .xlsm OJS workbook(s) MAESTRO generated.`);
    const books = [];
    for (const f of files) books.push(Toast.readWorkbook(new Uint8Array(await f.arrayBuffer()), f.name));
    const { config, warnings } = Toast.configuration(books, null);
    warnings.forEach(w => toast(w));
    const teams = [], cells = [];
    let dual = false;
    const rows = (book, name) => {
      const t = book.tables[name];
      if (!t) throw Error(`${book.name}: missing table ${name}`);
      return t.rows.map(r => Object.fromEntries(t.headers.map((h, i) => [h, r[i]]))).filter(r => r['Team #'] !== null && r['Team #'] !== undefined);
    };
    for (const book of books) {
      const division = book.embedded.division || '';
      const f2 = book.sheets['Team and Program Information']?.cells.F2;
      dual ||= f2 === true || (typeof f2 === 'string' && ['TRUE', 'YES', '1'].includes(f2.toUpperCase()));
      for (const r of rows(book, 'OfficialTeamList')) {
        teams.push({ number: Number(r['Team #']), name: String(r['Team Name'] ?? ''), coach: String(r['Coach Name'] ?? ''), pod: Number.isFinite(Number(r['Pod Number'])) && r['Pod Number'] !== null ? Number(r['Pod Number']) : null, division });
      }
      if (!withScores) continue;
      const put = (team, field, value) => { if (value !== null && value !== undefined && value !== '') cells.push({ team: Number(team), field, value: typeof value === 'number' ? value : String(value) }); };
      for (const r of rows(book, 'RobotGameScores')) C.ROUNDS.forEach(i => put(r['Team #'], 'RG' + i, r[`Robot Game ${i} Score`]));
      for (const r of rows(book, 'InnovationProjectResults')) C.IP.forEach((h, i) => put(r['Team #'], 'IP' + i, r[h]));
      for (const r of rows(book, 'RobotDesignResults')) C.RD.forEach((h, i) => put(r['Team #'], 'RD' + i, r[h]));
      for (const r of rows(book, 'CoreValuesResults')) C.ROUNDS.forEach(i => put(r['Team #'], 'GP' + i, r[`Gracious Professionalism ${i}`]));
      for (const r of rows(book, 'TournamentData')) { put(r['Team #'], 'AWARD', r.Award); put(r['Team #'], 'ADV', r['Advance?']); put(r['Team #'], 'NOTE', r.Comments); }
    }
    return { config, teams, cells, dual_emcee: dual };
  }

  // ------------------------------------------------------------ live tournament
  const TABS = [
    ['results', 'Results & Rankings', 'ja'], ['robot', 'Robot Game', 'ja'], ['ip', 'Innovation Project', 'all'], ['rd', 'Robot Design', 'all'],
    ['cv', 'Core Values', 'ja'], ['teams', 'Teams', 'ja'], ['pods', 'Pods', 'ja'], ['ceremony', 'Ceremony', 'ja'], ['activity', 'Activity', 'ja'], ['practice', 'Testing & Training', 'ja'],
  ];

  class Live {
    constructor(slug) {
      this.slug = slug;
      this.pending = new Map();
      this.seq = 0;
      this.sort = { key: 'champRank', dir: 1 };
      this.status = 'saved';
      this.storeKey = 'ojs-pending:' + slug;
      for (const p of JSON.parse(localStorage.getItem(this.storeKey) || '[]')) this.pending.set(p.team + '|' + p.field, { ...p, seq: ++this.seq });
    }
    get isJa() { return session.role !== 'judge'; }
    async load() {
      try {
        this.state = await api('GET', `/api/t/${this.slug}/state`);
        this.saveState();
      } catch (e) {
        const copy = offlineError(e) && saved.get(stateKey(this.slug));
        if (!copy) throw offlineError(e) ? new Error('No connection, and this device has no saved copy of this tournament yet. Open it once with a connection first.') : e;
        this.state = copy.state;
        this.status = 'offline';
        toast(`No connection. Showing this tournament as of ${new Date(copy.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Keep entering scores; they're sent when you reconnect.`);
      }
      // Entries saved by an older version carry no generation: they belong to the current one.
      for (const p of this.pending.values()) p.gen ??= this.state.tournament.generation;
      this.dropStale();
      this.divisionList = C.computeAll(this.state).map(d => d.division);
      this.division ??= this.divisionList[0];
      this.timer = setInterval(() => this.tick(), POLL_MS);
      this.onOnline = () => this.tick();
      window.addEventListener('online', this.onOnline);
      if (this.pending.size) this.tick();
    }
    /** Discard edits queued before the tournament was cleared (e.g. offline during training). */
    dropStale() {
      const gen = this.state.tournament.generation;
      const stale = [...this.pending].filter(([, p]) => p.gen !== gen);
      if (!stale.length) return;
      stale.forEach(([k]) => this.pending.delete(k));
      this.persist();
      toast(`${stale.length} change${stale.length === 1 ? '' : 's'} made on this device before the tournament was cleared ${stale.length === 1 ? 'was' : 'were'} discarded.`, true);
    }
    async reloadState() {
      this.state = await api('GET', `/api/t/${this.slug}/state`);
      this.saveState();
      this.dropStale();
      this.render();
    }
    stop() { clearInterval(this.timer); window.removeEventListener('online', this.onOnline); }
    /** The server's data as last seen (not this device's unsent edits, which persist() keeps). */
    saveState() { this.stateSaved = saved.set(stateKey(this.slug), { at: Date.now(), state: this.state }); }
    persist() { localStorage.setItem(this.storeKey, JSON.stringify([...this.pending.values()].map(({ seq, ...p }) => p))); }
    value(key) { return this.pending.has(key) ? this.pending.get(key).value : this.state.cells[key] ?? null; }
    merged() {
      const cells = { ...this.state.cells };
      for (const [k, p] of this.pending) { if (p.value === null) delete cells[k]; else cells[k] = p.value; }
      return { ...this.state, cells };
    }
    compute() { return C.computeAll(this.merged()); }
    rows() { return (this.compute().find(d => d.division === this.division) || { rows: [] }).rows; }

    edit(team, field, value) { this.editMany([{ team, field, value }]); }
    /** Queue several edits at once (pastes): one render and one save. */
    editMany(changes) {
      for (const { team, field, value } of changes) {
        const key = team + '|' + field;
        if (value === (this.state.cells[key] ?? null)) this.pending.delete(key);
        else this.pending.set(key, { team, field, value, base_rev: this.state.revs[key] ?? 0, gen: this.state.tournament.generation, seq: ++this.seq });
      }
      this.persist();
      this.render();
      this.flush();
    }

    async tick() {
      await this.flush();
      if (this.flushing) return;
      try {
        const ch = await api('GET', `/api/t/${this.slug}/changes?since=${this.state.rev}`);
        if (ch.meta_rev !== this.state.meta_rev) { await this.reloadState(); return; }
        if (ch.cells.length) {
          for (const c of ch.cells) this.applyServer(c);
          this.state.rev = ch.rev;
          this.saveState();
          this.render();
        } else this.state.rev = ch.rev;
        if (!this.pending.size) this.setStatus('saved');
      } catch (e) { this.handleError(e); }
    }
    applyServer(c) {
      const key = c.team + '|' + c.field;
      if (c.value === null) delete this.state.cells[key]; else this.state.cells[key] = c.value;
      this.state.revs[key] = c.rev;
    }
    async flush() {
      if (this.flushing || !this.pending.size) return;
      this.flushing = true;
      const batch = [...this.pending.values()].slice(0, 400); // the server takes 500 at most; the rest go next tick
      const generation = this.state.tournament.generation, wire = ({ seq, gen, ...c }) => c;
      this.setStatus('busy');
      try {
        try {
          this.settle(batch, await api('PUT', `/api/t/${this.slug}/cells`, { generation, changes: batch.map(wire) }));
        } catch (e) {
          if (e.status === 409) { await this.reloadState(); return; } // cleared meanwhile: reload drops the stale edits
          if (e.status !== 400 && e.status !== 422) throw e;
          // One bad value rejects the whole batch; send the rest one at a time.
          for (const p of batch) {
            try { this.settle([p], await api('PUT', `/api/t/${this.slug}/cells`, { generation, changes: [wire(p)] })); }
            catch (e2) {
              if (e2.status !== 400 && e2.status !== 422) throw e2;
              toast(`Team ${p.team}, ${fieldLabel(p.field)}: ${e2.message} The value was not saved.`, true);
              this.pending.delete(p.team + '|' + p.field);
            }
          }
        }
        this.persist();
        this.saveState();
        this.setStatus(this.pending.size ? 'busy' : 'saved');
      } catch (e) { this.handleError(e); } finally { this.flushing = false; }
      this.render();
    }
    settle(batch, result) {
      const sent = new Map(batch.map(p => [p.team + '|' + p.field, p.seq]));
      for (const a of result.applied) this.applyServer(a);
      for (const c of result.conflicts) {
        this.applyServer(c);
        toast(`Team ${c.team}, ${fieldLabel(c.field)} was changed by someone else to ${c.value ?? 'blank'}. Your entry was not saved; check it and re-enter if needed.`, true);
      }
      // Drop sent entries unless they were edited again while the request was in flight.
      for (const [key, seq] of sent) if (this.pending.get(key)?.seq === seq) this.pending.delete(key);
    }
    handleError(e) {
      if (e.status === 401) { saved.forget(); this.stop(); toast('Your session ended. Sign in again; unsaved changes are kept on this device.', true); live = null; loginPage(this.slug); return; }
      this.setStatus('offline');
    }
    setStatus(status) {
      this.status = status;
      const el = $('#sync'); el.hidden = false;
      const n = this.pending.size;
      el.className = 'sync' + (status === 'busy' ? ' busy' : status === 'offline' ? ' offline' : '');
      el.textContent = status === 'offline' ? `Offline: ${n} change${n === 1 ? '' : 's'} waiting` : status === 'busy' ? `Saving ${n}…` : 'All changes saved';
      // Only claim offline readiness when both the site and this tournament's data are on the device.
      const ready = swReady && this.stateSaved !== false && !!saved.get(stateKey(this.slug));
      if (status === 'saved' && ready) el.textContent += ' · ready offline';
      el.title = ready ? 'This device has the site and this tournament saved. You can keep entering scores without a connection; keep this page open if you can.' : '';
    }

    // -------------------------------------------------------- rendering
    show(tab) {
      const allowed = TABS.filter(t => t[2] === 'all' || this.isJa);
      this.tab = allowed.some(t => t[0] === tab) ? tab : allowed[0][0];
      header(this.state.tournament.name);
      this.setStatus(this.status !== 'offline' && this.pending.size ? 'busy' : this.status);
      main.onchange = ev => this.onChange(ev);
      main.onkeydown = ev => this.onKey(ev);
      main.onpaste = ev => this.onPaste(ev);
      main.oninput = ev => this.onInput(ev);
      main.onclick = ev => this.onClick(ev);
      this.render(true);
      if (this.tab === 'activity') this.loadActivity();
    }
    render(full = false) {
      if (!this.tab || !main.isConnected) return;
      // These tabs show a snapshot; background syncs must not wipe a preview or typed confirmation.
      if (!full && ['ceremony', 'activity', 'practice'].includes(this.tab)) return;
      // Keep the focused input and its unsaved text across re-renders.
      const a = document.activeElement;
      const focus = a?.dataset?.key || (a?.id && main.contains(a)) ? { selector: a.dataset.key ? `[data-key="${a.dataset.key}"]` : '#' + a.id, value: a.value, typing: a.value !== a.defaultValue, start: a.selectionStart, end: a.selectionEnd } : null;
      const scroll = $('.grid-wrap')?.scrollTop;
      const allowed = TABS.filter(t => t[2] === 'all' || this.isJa);
      const divs = this.divisionList.length > 1 ? `<div class="divs">${this.divisionList.map(d => `<button class="${d === this.division ? '' : 'secondary'}" data-division="${d}">Division ${d.slice(1)}</button>`).join('')}</div>` : '';
      const practice = this.state.tournament.practice ? `<div class="notice warn"><b>Practice data.</b> Random scores were added for testing and training. ${this.isJa ? 'Clear everything on the <a href="#/t/' + encodeURIComponent(this.slug) + '/practice">Testing &amp; Training</a> tab' : 'Ask the Judge Advisor to clear them'} before tournament day.</div>` : '';
      const body = practice + this['tab_' + this.tab]();
      main.innerHTML = `<nav class="tabs">${allowed.map(([id, label]) => `<a href="#/t/${encodeURIComponent(this.slug)}/${id}" class="${id === this.tab ? 'on' : ''}">${label}</a>`).join('')}${divs}</nav>${body}`;
      $('#sheet-panel')?.addEventListener('toggle', e => { this.sheet.open = e.target.open; });
      if (scroll !== undefined && !full) $('.grid-wrap') && ($('.grid-wrap').scrollTop = scroll);
      if (focus) {
        const el = main.querySelector(focus.selector);
        // Restore only text typed but not yet committed; otherwise show the new value (e.g. after a paste).
        if (el) { if ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && focus.typing) el.value = focus.value; el.focus(); try { el.setSelectionRange(focus.start, focus.end); } catch { /* selects */ } }
      }
    }
    input(team, field, cls = '') {
      const key = team.number + '|' + field, v = this.value(key);
      const pending = this.pending.has(key) ? ' pending' : '';
      return `<input class="cell ${cls}${pending}" data-key="${key}" data-field="${field}" value="${esc(v ?? '')}" inputmode="${cls.includes('text') ? 'text' : 'numeric'}" autocomplete="off" aria-label="Team ${team.number} ${esc(fieldLabel(field))}">`;
    }
    /** The Results notes column: an icon that opens the notes dialog, filled when the team has notes. */
    noteButton(team) {
      const key = team.number + '|NOTE', v = this.value(key) ?? '';
      const label = `${v ? 'View or edit' : 'Add'} notes for team ${team.number}`;
      const icon = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 4h16v12H8l-4 4z" fill="' + (v ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
      return `<button type="button" class="note-btn${v ? ' has' : ''}${this.pending.has(key) ? ' pending' : ''}" data-note="${team.number}" title="${esc(v || label)}" aria-label="${esc(label)}">${icon}</button>`;
    }
    /** A modal with a multiline box for one team's notes. It lives outside main, so background syncs don't redraw it. */
    openNote(number) {
      const team = this.state.teams.find(t => t.number === number), key = number + '|NOTE';
      let d = $('#note-dialog');
      if (!d) { d = document.createElement('dialog'); d.id = 'note-dialog'; document.body.append(d); }
      d.innerHTML = `<form method="dialog"><h2>Notes: ${number} ${esc(team?.name ?? '')}</h2>
        <textarea rows="8" maxlength="2000" aria-label="Notes for team ${number}">${esc(this.value(key) ?? '')}</textarea>
        <div class="note-actions"><span class="muted">Ctrl+Enter saves · Esc cancels</span><button value="cancel" class="secondary">Cancel</button><button value="save">Save</button></div></form>`;
      const text = d.querySelector('textarea');
      text.onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); d.close('save'); } };
      d.onclose = () => { if (d.returnValue === 'save') this.edit(number, 'NOTE', text.value.trim() || null); };
      d.returnValue = '';
      d.showModal();
      text.focus();
    }
    select(team, field, options) {
      const key = team.number + '|' + field, v = this.value(key) ?? '';
      const opts = ['', ...options];
      if (v && !opts.includes(v)) opts.push(v);
      return `<select data-key="${key}" data-field="${field}" class="${this.pending.has(key) ? 'pending' : ''}">${opts.map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    }
    onChange(ev) {
      const el = ev.target;
      if (el.id === 'dual') {
        api('PUT', `/api/t/${this.slug}/settings`, { dual_emcee: el.checked }).then(() => { this.state.tournament.dual_emcee = el.checked; toast('Saved.'); }).catch(e => toast(e.message, true));
        return;
      }
      if (el.dataset.map !== undefined) {
        this.sheet.roles[Number(el.dataset.map)] = el.value;
        this.saveSheetMap();
        this.render();
        return;
      }
      if (el.id === 'sheet-overwrite') { this.sheet.overwrite = el.checked; this.render(); return; }
      if (el.id === 'sheet-text') return; // handled on input
      if (el.dataset.rename) { this.saveRename(el); return; }
      if (!el.dataset.key) return;
      const [team, field] = el.dataset.key.split('|');
      const division = this.state.teams.find(t => t.number === Number(team))?.division || '';
      const r = checkInput(field, el.value, this.state.tournament.config, division);
      if (!r.ok) { el.classList.add('invalid'); el.title = r.msg; toast(`Team ${team}, ${fieldLabel(field)}: ${r.msg}`, true); return; }
      el.classList.remove('invalid'); el.title = '';
      this.edit(Number(team), field, r.value);
    }
    saveRename(el) {
      const number = Number(el.dataset.rename), name = el.value.trim(), team = this.state.teams.find(t => t.number === number);
      if (name === team.name || el.dataset.saving === name) return; // unchanged, or Enter and blur both asking
      if (!name) { el.value = team.name; toast('A team name cannot be blank.', true); return; }
      el.dataset.saving = name;
      api('PUT', `/api/t/${this.slug}/teams/${number}`, { name })
        .then(() => { toast(`Team ${number} is now "${name}" (was "${team.name}").`); team.name = name; this.render(true); })
        .catch(e => { delete el.dataset.saving; toast(e.message, true); });
    }
    onKey(ev) {
      if (ev.target.dataset?.rename && (ev.key === 'Enter' || ev.key === 'Escape')) {
        ev.preventDefault();
        if (ev.key === 'Escape') ev.target.value = ev.target.defaultValue;
        else this.saveRename(ev.target);
        ev.target.blur();
        return;
      }
      // Enter moves across the row, then on to the next team; Shift+Enter moves back.
      if (ev.key !== 'Enter' || !ev.target.dataset?.field || ev.target.tagName !== 'INPUT') return;
      ev.preventDefault();
      const cells = [...main.querySelectorAll('table.grid input.cell[data-key]')];
      const next = cells[cells.indexOf(ev.target) + (ev.shiftKey ? -1 : 1)];
      ev.target.dispatchEvent(new Event('change', { bubbles: true }));
      const target = next && main.querySelector(`[data-key="${next.dataset.key}"]`);
      if (target) { target.focus(); target.select(); }
    }
    /** Pasting several cells into the grid fills across and down from the focused cell, like Excel. */
    onPaste(ev) {
      const el = ev.target;
      if (!el.matches?.('table.grid input.cell[data-key]')) return;
      const text = ev.clipboardData?.getData('text/plain') ?? '';
      if (!/[\t\n]/.test(text.replace(/\r?\n$/, ''))) return; // a single value: let the browser paste it
      ev.preventDefault();
      const grid = [...main.querySelectorAll('table.grid tbody tr')].map(tr => [...tr.querySelectorAll('input.cell[data-key]')]);
      const r0 = grid.findIndex(row => row.includes(el)), c0 = grid[r0].indexOf(el);
      const changes = [], problems = [];
      let outside = 0;
      SheetPaste.parseTsv(text).forEach((row, i) => row.forEach((raw, j) => {
        const target = grid[r0 + i]?.[c0 + j];
        if (!target) { if (String(raw).trim()) outside++; return; }
        if (!String(raw).trim()) return; // blanks in the copied range leave scores alone
        const [team, field] = target.dataset.key.split('|');
        const division = this.state.teams.find(t => t.number === Number(team))?.division || '';
        const res = checkInput(field, raw, this.state.tournament.config, division);
        if (res.ok) changes.push({ team: Number(team), field, value: res.value });
        else problems.push(`Team ${team}, ${fieldLabel(field)}: "${String(raw).trim()}"`);
      }));
      if (changes.length) this.editMany(changes);
      toast(`Pasted ${changes.length} value${changes.length === 1 ? '' : 's'}.` + (outside ? ` ${outside} didn't fit in the table.` : ''));
      if (problems.length) toast(`${problems.length} not pasted (not valid here): ${problems.slice(0, 4).join('; ')}${problems.length > 4 ? '…' : ''}`, true);
    }
    onInput(ev) {
      if (ev.target.id !== 'sheet-text') return;
      this.sheetText(ev.target.value);
      this.sheet.open = true;
      this.render();
    }
    // -------------------------------------------------------- Google Sheets panel (Robot Game tab)
    get sheetMapName() { return 'ojs-sheetmap:' + this.slug; }
    sheetText(text) {
      const rows = SheetPaste.parseTsv(text).filter(r => r.some(c => String(c).trim()));
      const width = Math.max(0, ...rows.map(r => r.length));
      const saved = JSON.parse(localStorage.getItem(this.sheetMapName) || 'null');
      const guess = SheetPaste.guessRoles(rows, this.state.teams.map(t => t.number));
      // The referees' sheet keeps its layout all day: reuse the columns chosen last time when it still fits.
      const keep = saved && saved.width === width && saved.header === guess.header;
      this.sheet = { ...this.sheet, text, rows, width, header: guess.header, roles: keep ? saved.roles : guess.roles };
    }
    saveSheetMap() {
      localStorage.setItem(this.sheetMapName, JSON.stringify({ width: this.sheet.width, header: this.sheet.header, roles: this.sheet.roles }));
    }
    sheetPlan() {
      const sh = this.sheet;
      if (!sh?.rows?.length) return null;
      const teams = new Map(this.state.teams.map(t => [t.number, t]));
      const check = (field, raw, team) => checkInput(field, raw, this.state.tournament.config, teams.get(team)?.division || '');
      return SheetPaste.plan(sh.rows, sh.header, sh.roles, teams, (team, field) => this.value(team + '|' + field), check);
    }
    sheetPanel() {
      const sh = this.sheet ||= { text: '', rows: [], roles: [], open: false, overwrite: true };
      const plan = this.sheetPlan(), multi = this.divisionList.length > 1;
      let body = '';
      if (plan) {
        const mapping = `<div class="grid-wrap" style="max-height:none;margin:.75rem 0"><table class="grid"><thead><tr>${Array.from({ length: sh.width }, (_, c) => `<th>${sh.header ? esc(sh.rows[0][c] ?? '') : 'Column ' + (c + 1)}</th>`).join('')}</tr></thead><tbody>
          <tr>${Array.from({ length: sh.width }, (_, c) => `<td><select data-map="${c}">${Object.entries(SheetPaste.ROLES).map(([v, l]) => `<option value="${v}" ${sh.roles[c] === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>`).join('')}</tr>
          ${sh.rows.slice(sh.header ? 1 : 0, (sh.header ? 1 : 0) + 2).map(r => `<tr>${Array.from({ length: sh.width }, (_, c) => `<td class="muted">${esc(r[c] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
        const k = plan.counts, apply = plan.changes.filter(c => sh.overwrite || c.status === 'new');
        const fields = sh.roles.filter(r => r && r !== 'team');
        const cls = { new: 'pasted-new', change: 'pasted-change', invalid: 'pasted-bad', same: 'muted', blank: '' };
        const cellHtml = c => !c || c.status === 'blank' ? '' : c.status === 'invalid' ? `<span title="${esc(c.msg)}">${esc(c.raw)} ✗</span>` : c.status === 'change' ? `${c.value} <span class="muted">(was ${c.old})</span>` : String(c.value);
        const span = fields.length + (multi ? 2 : 1);
        const table = plan.error ? `<p class="error">${esc(plan.error)}</p>` : `<div class="grid-wrap" style="max-height:320px"><table class="grid"><thead><tr><th>Team #</th><th class="name">Team Name</th>${multi ? '<th>Div</th>' : ''}${fields.map(f => `<th>${SheetPaste.ROLES[f]}</th>`).join('')}</tr></thead><tbody>
          ${plan.rows.map(r => r.unknown ? `<tr><td class="pasted-bad">${esc(r.raw)}</td><td class="name pasted-bad" colspan="${span}">Not a team in this tournament: skipped</td></tr>`
            : r.duplicate ? `<tr><td>${r.team}</td><td class="name pasted-bad" colspan="${span}">Appears more than once: only the first row is used</td></tr>`
            : `<tr><td class="num">${r.team}</td><td class="name">${esc(r.name)}</td>${multi ? `<td>${r.division.slice(1)}</td>` : ''}${fields.map(f => `<td class="num ${cls[r.cells[f]?.status] || ''}">${cellHtml(r.cells[f])}</td>`).join('')}</tr>`).join('')}
          </tbody></table></div>`;
        const matched = plan.rows.filter(r => !r.unknown && !r.duplicate).length;
        const summary = plan.error ? '' : `<div class="notice ${k.invalid || k.unknown || k.duplicate ? 'warn' : 'good'}">${matched} team${matched === 1 ? '' : 's'} matched · <b>${k.new}</b> new · <b>${k.change}</b> ${k.change === 1 ? 'changes an existing score' : 'change existing scores'} · ${k.same} unchanged${k.invalid ? ` · <b>${k.invalid}</b> invalid` : ''}${k.unknown ? ` · <b>${k.unknown}</b> unknown team number${k.unknown === 1 ? '' : 's'}` : ''}${k.duplicate ? ` · ${k.duplicate} duplicate row${k.duplicate === 1 ? '' : 's'}` : ''}</div>`;
        body = `<p class="muted">Check what each column is, then the preview. Green is new, amber changes a score already entered, red can't be used.</p>${mapping}${summary}${table}
          <div class="row" style="margin-top:.75rem"><label style="margin:0;font-weight:normal"><input type="checkbox" id="sheet-overwrite" ${sh.overwrite ? 'checked' : ''}> Replace scores that differ</label>
          <button data-sheet="apply" ${apply.length ? '' : 'disabled'}>Apply ${apply.length} score${apply.length === 1 ? '' : 's'}</button><button class="secondary" data-sheet="clear">Clear</button></div>`;
      }
      return `<details class="card" id="sheet-panel" ${sh.open ? 'open' : ''}><summary><b>Paste from Google Sheets</b> <span class="muted">Copy the referees' rows, including the team number column, and paste them here. Row order doesn't matter, and both divisions can go in at once.</span></summary>
        <textarea id="sheet-text" rows="${sh.text ? 3 : 5}" placeholder="Paste here (Ctrl+V, or long-press then Paste)" style="margin-top:.75rem">${esc(sh.text)}</textarea>${body}</details>`;
    }
    sheetApply() {
      const plan = this.sheetPlan();
      if (!plan || plan.error) return;
      const apply = plan.changes.filter(c => this.sheet.overwrite || c.status === 'new');
      this.saveSheetMap();
      this.sheet.text = ''; this.sheet.rows = [];
      this.editMany(apply.map(({ team, field, value }) => ({ team, field, value })));
      toast(`Applied ${apply.length} score${apply.length === 1 ? '' : 's'} from the sheet.`);
    }
    onClick(ev) {
      const d = ev.target.closest('[data-division]');
      if (d) { this.division = d.dataset.division; this.render(true); return; }
      if (ev.target.closest('[data-refresh]')) { this.render(true); return; }
      const sheetButton = ev.target.closest('button[data-sheet]');
      if (sheetButton) { if (sheetButton.dataset.sheet === 'apply') this.sheetApply(); else { this.sheetText(''); this.render(); } return; }
      const note = ev.target.closest('button[data-note]');
      if (note) { this.openNote(Number(note.dataset.note)); return; }
      const practice = ev.target.closest('button[data-practice]');
      if (practice) { this.practice(practice.dataset.practice, practice); return; }
      const th = ev.target.closest('th[data-sort]');
      if (th) { const k = th.dataset.sort; this.sort = { key: k, dir: this.sort.key === k ? -this.sort.dir : 1 }; this.render(); }
    }

    // -------------------------------------------------------- tabs
    tab_results() {
      const cfg = this.state.tournament.config, rows = [...this.rows()];
      const adv = C.advancingCount(cfg, this.division) ?? 0, labels = C.awardLabels(cfg, this.division);
      const { key, dir } = this.sort;
      rows.sort((a, b) => (key === 'name' ? a.team.name.localeCompare(b.team.name) : key === 'number' ? a.team.number - b.team.number : a[key] - b[key]) * dir || a.team.number - b.team.number);
      const yes = rows.filter(r => r.advance === 'Yes').length, alt = rows.filter(r => r.advance === 'Alt').length;
      const counts = {};
      rows.forEach(r => { if (r.award) counts[r.award] = (counts[r.award] || 0) + 1; });
      const dups = Object.keys(counts).filter(l => counts[l] > 1 && !/^Judges/.test(l));
      const incomplete = rows.filter(r => r.missing.ip + r.missing.rd + r.missing.gp + r.missing.rg > 0).length;
      const pods = rows.some(r => r.team.pod);
      const th = (k, label, cls = '') => `<th class="sortable ${cls}" data-sort="${k}">${label}${this.sort.key === k ? (dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
      const notice = `<div class="notice ${yes === adv && alt === 1 ? 'good' : 'warn'}">Advancing: <b>${yes} of ${adv}</b> selected · Alternate: <b>${alt === 1 ? 'selected' : alt ? alt + ' selected (only one allowed)' : 'not selected'}</b>
        ${incomplete ? ` · <b>${incomplete}</b> team${incomplete === 1 ? ' has' : 's have'} missing scores` : ''}
        ${dups.length ? `<ul class="error">${dups.map(d => `<li>${esc(d)} is assigned to more than one team</li>`).join('')}</ul>` : ''}</div>`;
      return notice + `<div class="grid-wrap"><table class="grid"><thead><tr>
        ${th('number', 'Team #')}${th('name', 'Team Name', 'name')}${pods ? '<th>Pod</th>' : ''}
        ${th('rgMax', 'Robot Game Best')}${th('rgRank', 'Robot Game Rank')}${th('cvRank', 'Core Values Rank')}${th('ipRank', 'Innovation Project Rank')}${th('rdRank', 'Robot Design Rank')}
        ${th('champScore', "Champion's Score")}${th('champRank', "Champion's Rank")}<th>Award</th><th>Advance?</th>
        ${th('cvScore', 'CV Score')}${th('ipScore', 'IP Score')}${th('rdScore', 'RD Score')}<th>Notes</th></tr></thead><tbody>
        ${rows.map(r => `<tr class="${r.award ? 'awarded' : ''}">
          <td class="num">${r.team.number}</td><td class="name">${esc(r.team.name)}</td>${pods ? `<td>${r.team.pod ?? ''}</td>` : ''}
          <td class="num">${r.rgBest}</td><td class="num ${r.rgRank === 1 ? 'best' : ''}">${r.rgRank}</td><td class="num">${r.cvRank}</td><td class="num">${r.ipRank}</td><td class="num">${r.rdRank}</td>
          <td class="num">${r.champScore}</td><td class="num strong ${r.champRank <= adv ? 'best' : ''}">${r.champRank}</td>
          <td class="${dups.includes(r.award) ? 'dup' : ''}">${this.select(r.team, 'AWARD', labels)}</td>
          <td class="${r.advance === 'Yes' ? 'yes' : r.advance === 'Alt' ? 'alt' : ''}">${this.select(r.team, 'ADV', C.ADVANCE)}</td>
          <td class="num">${r.cvScore}</td><td class="num">${r.ipScore}</td><td class="num">${r.rdScore}</td>
          <td>${this.noteButton(r.team)}</td></tr>`).join('')}
        </tbody></table></div><p class="muted">Highlighted ranks: Champion's places within the advancing count, and Robot Game rank 1.</p>`;
    }
    teamRows() { return [...this.rows()].sort((a, b) => a.team.number - b.team.number); }
    tab_robot() {
      return this.sheetPanel() + `<div class="grid-wrap"><table class="grid"><thead><tr><th>Team #</th><th class="name">Team Name</th>${C.ROUNDS.map(i => `<th>Round ${i}</th>`).join('')}<th>Best</th><th>Rank</th></tr></thead><tbody>
        ${this.teamRows().map(r => `<tr><td class="num">${r.team.number}</td><td class="name">${esc(r.team.name)}</td>${C.ROUNDS.map(i => `<td>${this.input(r.team, 'RG' + i, 'wide')}</td>`).join('')}
          <td class="num strong">${r.rgBest}</td><td class="num ${r.rgRank === 1 ? 'best' : ''}">${r.rgRank}</td></tr>`).join('')}
        </tbody></table></div><p class="muted">Ties on the best score are broken by the second-best, then the third-best score. You can also paste a block of cells straight into the table: it fills across and down from the cell you paste into.</p>`;
    }
    rubric(area, criteria, scoreKey, rankKey, missingKey) {
      const groups = ['Identify', 'Design', 'Create', 'Iterate', 'Communicate'];
      return `<div class="grid-wrap"><table class="grid"><thead>
        <tr><th rowspan="2">Team #</th><th rowspan="2" class="name">Team Name</th>${groups.map(g => `<th colspan="2" class="group">${g}</th>`).join('')}<th rowspan="2">Score</th><th rowspan="2">Rank</th><th rowspan="2" class="name">Comments</th></tr>
        <tr>${criteria.map(h => `<th title="${esc(h)}">${esc(short(h).split(' - ')[1])}${h.includes('(CV)') ? ' <span class="muted">(CV)</span>' : ''}</th>`).join('')}</tr></thead><tbody>
        ${this.teamRows().map(r => `<tr><td class="num">${r.team.number}</td><td class="name">${esc(r.team.name)}</td>${criteria.map((_, i) => `<td>${this.input(r.team, area + i)}</td>`).join('')}
          <td class="num strong ${r.missing[missingKey] ? 'missing' : ''}" title="${r.missing[missingKey] ? r.missing[missingKey] + ' blank' : ''}">${r[scoreKey]}</td><td class="num">${r[rankKey]}</td>
          <td class="name">${this.input(r.team, area + 'C', 'text')}</td></tr>`).join('')}
        </tbody></table></div><p class="muted">Scores are 0–4. Criteria marked (CV) also count toward Core Values. Press Enter to move across. You can paste a block of cells copied from a spreadsheet.</p>`;
    }
    tab_ip() { return this.rubric('IP', C.IP, 'ipScore', 'ipRank', 'ip'); }
    tab_rd() { return this.rubric('RD', C.RD, 'rdScore', 'rdRank', 'rd'); }
    tab_cv() {
      const cvSum = (vals, list) => list.reduce((s, h, i) => s + (h.includes('(CV)') ? Number(vals[i] ?? 0) : 0), 0);
      return `<div class="grid-wrap"><table class="grid"><thead><tr><th>Team #</th><th class="name">Team Name</th><th>CV from IP</th><th>CV from RD</th>${C.ROUNDS.map(i => `<th>GP ${i}</th>`).join('')}<th>GP Total</th><th>CV Score</th><th>Rank</th></tr></thead><tbody>
        ${this.teamRows().map(r => `<tr><td class="num">${r.team.number}</td><td class="name">${esc(r.team.name)}</td><td class="num">${cvSum(r.ip, C.IP)}</td><td class="num">${cvSum(r.rd, C.RD)}</td>
          ${C.ROUNDS.map(i => `<td>${this.input(r.team, 'GP' + i)}</td>`).join('')}<td class="num">${r.gpTotal}</td><td class="num strong">${r.cvScore}</td><td class="num">${r.cvRank}</td></tr>`).join('')}
        </tbody></table></div><p class="muted">Core Values combines the (CV) criteria from Innovation Project and Robot Design with the Gracious Professionalism scores from the robot game (0, 2, 3 or 4 per round).</p>`;
    }
    tab_teams() {
      return `<div class="card"><label><input type="checkbox" id="dual" ${this.state.tournament.dual_emcee ? 'checked' : ''}> Two emcees</label><p class="muted">Alternates shading in the closing ceremony script so two emcees can read it.</p></div>
        <div class="notice good"><b>To rename a team</b>, edit its name below and press Enter (or tap elsewhere). Esc undoes an edit you haven't saved. The new name is used everywhere, including the closing ceremony, and is recorded on the Activity tab.${this.divisionList.length > 1 ? ' Use the division buttons to see the other division\'s teams.' : ''}</div>
        <div class="grid-wrap"><table class="grid"><thead><tr><th>Team #</th><th class="name">Team Name (editable)</th><th class="name">Coach</th><th>Pod</th></tr></thead><tbody>
        ${this.teamRows().map(r => `<tr><td class="num">${r.team.number}</td><td class="name"><input class="cell text" id="rename-${r.team.number}" data-rename="${r.team.number}" value="${esc(r.team.name)}" maxlength="120" autocomplete="off" aria-label="Team ${r.team.number} name"></td><td class="name">${esc(r.team.coach)}</td><td>${r.team.pod ?? ''}</td></tr>`).join('')}
        </tbody></table></div><p class="muted">This replaces the OJS Change Team Name macro. Changing team numbers, or adding or removing teams, still needs state leadership.</p>`;
    }
    tab_pods() {
      const pods = C.podAnalysis(this.rows());
      return `<div class="grid-wrap"><table class="grid"><thead><tr><th>Pod</th><th>Teams</th><th>Avg Champion's Score</th><th>Avg IP Score</th><th>Avg RD Score</th><th>Avg CV Score</th></tr></thead><tbody>
        ${pods.map(p => `<tr><td>${p.pod}</td><td>${p.teams}</td><td>${fmt(p.champ, 1)}</td><td>${fmt(p.ip, 1)}</td><td>${fmt(p.rd, 1)}</td><td>${fmt(p.cv, 1)}</td></tr>`).join('')}
        </tbody></table></div><p class="muted">A pod that scores far above or below the others may point to a judging calibration issue.</p>`;
    }
    /** Summarize browser-TOAST's findings: one grid for missing scores, one block per
        division for awards and advancement, then anything else in plain language. */
    ceremonyReport(v) {
      const cfg = this.state.tournament.config, slug = encodeURIComponent(this.slug);
      const divName = d => (d ? 'Division ' + d.slice(1) : 'Tournament');
      const files = (cfg.INFO.ojs_files || []).map(f => [f.filename, f.division || '']);
      const named = m => files.reduce((s, [f, d]) => s.split(f).join(divName(d)), m); // workbook names mean nothing here
      const computed = this.compute(), divisions = computed.map(d => d.division);
      const names = Object.fromEntries(this.state.teams.map(t => [t.number, t.name]));
      const issues = v.inputIssues || [], issueMessages = new Set(issues.map(i => i.message));
      let html = '';

      // 1. Missing or invalid scores
      if (issues.length) {
        const perTeam = C.ROUNDS.length * 2 + C.IP.length + C.RD.length;
        const nothing = issues.length === this.state.teams.length * perTeam && issues.every(i => i.value === null || i.value === undefined || i.value === '');
        const areas = [['Robot Game Scores', 'Robot Game', 'robot'], ['Innovation Project Input', 'Innovation Project', 'ip'], ['Robot Design Input', 'Robot Design', 'rd'], ['Core Values Input', 'Gracious Professionalism', 'cv']];
        const cell = (sheet, tab, d) => {
          const found = issues.filter(i => i.sheet === sheet && (i.division || '') === d);
          if (!found.length) return '<td class="num">✓ Complete</td>';
          const byTeam = new Map();
          found.forEach(i => byTeam.set(i.team, (byTeam.get(i.team) || 0) + 1));
          const total = computed.find(c => c.division === d).rows.length;
          const list = [...byTeam].sort((a, b) => a[0] - b[0]).map(([t, n]) => `<li>${t} ${esc(names[t] || '')}: ${n} missing</li>`).join('');
          return `<td style="text-align:left"><details><summary>${byTeam.size === total ? 'All' : byTeam.size + ' of'} ${total} teams</summary><ul>${list}</ul></details>
            <a href="#/t/${slug}/${tab}" data-division="${d}">Enter scores</a></td>`;
        };
        html += `<div class="notice bad"><b>${nothing ? 'No scores have been entered yet.' : 'Some scores are still missing.'}</b>
          ${nothing ? '<div>The ceremony can be generated once every team has robot game, rubric and GP scores, and awards and advancement are chosen.</div>' : ''}
          <table class="plain" style="margin-top:.6rem"><tr><th>Scores</th>${divisions.map(d => `<th>${divName(d)}</th>`).join('')}</tr>
          ${areas.map(([sheet, label, tab]) => `<tr><td>${label}</td>${divisions.map(d => cell(sheet, tab, d)).join('')}</tr>`).join('')}</table></div>`;
      }

      // 2. Awards and advancement, per division
      const missing = { tournament: [] };
      for (const raw of v.missing || []) {
        const m = raw.trim(), d = /^(D[12]) (.+)$/.exec(m);
        if (d) (missing[d[1]] ||= []).push(d[2]); else missing.tournament.push(m);
      }
      // Without divisions, TOAST lists unchosen awards with no prefix: put them on the tournament's line.
      if (divisions.length === 1 && divisions[0] === '') {
        missing[''] = missing.tournament.filter(m => !/^Judges Awards:/.test(m));
        missing.tournament = missing.tournament.filter(m => /^Judges Awards:/.test(m));
      }
      let selectionsDone = !missing.tournament.length;
      const lines = computed.map(({ division, rows }) => {
        const need = C.advancingCount(cfg, division) ?? 0, yes = rows.filter(r => r.advance === 'Yes').length, alt = rows.filter(r => r.advance === 'Alt').length;
        const awards = missing[division] || [];
        const ok = yes === need && alt <= 1 && !awards.length;
        selectionsDone &&= ok;
        const parts = [`Advancing ${yes} of ${need} selected`, alt === 1 ? 'alternate selected' : alt ? `${alt} alternates (only one is allowed)` : 'no alternate yet'];
        if (awards.length) parts.push('not yet chosen: ' + awards.map(esc).join(', '));
        return `<li><a href="#/t/${slug}/results" data-division="${division}"><b>${divName(division)}</b></a>: ${parts.join(' · ')}</li>`;
      });
      const tournamentWide = missing.tournament.map(m => `<li>${esc(m)}</li>`);
      html += `<div class="notice ${selectionsDone ? 'good' : 'warn'}"><b>Awards and advancement</b><ul>${lines.join('')}${tournamentWide.join('')}</ul></div>`;

      // 3. Everything else, deduplicated and in plain language
      const handled = m => issueMessages.has(m) || /: (advancement allocation mismatch|more than one alternate|no alternate selected)$/.test(m);
      const rewrite = m => named(m)
        .replace(/: Robot Game award ranks tied or missing$/, ': robot game scores are tied for an award place. Resolve the tie on the Robot Game tab.')
        .replace(/saved totals or rankings are out of date.*/s, 'internal check failed: the web OJS and TOAST calculations disagree. Please report this.');
      const others = [...new Set(v.errors.filter(m => !handled(m)).map(rewrite))];
      const warnings = [...new Set(v.warnings.filter(m => !handled(m)).map(named))];
      if (others.length) html += `<div class="notice bad"><b>Also fix</b><ul>${others.map(m => `<li>${esc(m)}</li>`).join('')}</ul></div>`;
      if (warnings.length) html += `<div class="notice warn"><b>Warnings</b><ul>${warnings.map(m => `<li>${esc(m)}</li>`).join('')}</ul></div>`;
      return html;
    }
    tab_ceremony() {
      let result;
      try { result = Toast.processBooks(C.toastBooks(this.merged(), this.compute())); } catch (e) { result = { validation: { errors: [e.message], warnings: [], missing: [] } }; }
      const v = result.validation;
      this.ceremony = result;
      const ready = !v.errors.length && result.outputs;
      return `<div class="row" style="margin-bottom:1rem"><button class="secondary" data-refresh>Check again</button><span class="muted">Checks use the scores as they are right now.</span></div>
        ${this.ceremonyReport(v)}
        ${ready ? `<div class="card">${v.missing.length ? `<label for="yes">Type YES to confirm the awards listed above are intentionally not given</label><input type="text" id="yes" autocomplete="off" style="max-width:10rem">` : '<div class="notice good">Everything checks out.</div>'}
          <div class="row" style="margin-top:1rem"><button data-out="script" class="secondary">Preview ceremony</button><button data-out="script" data-download>Download ceremony</button>
          <button data-out="summary" class="secondary">Preview summary</button><button data-out="summary" data-download>Download summary</button></div></div>
          <iframe class="preview" id="preview" title="Preview" hidden></iframe>` : ''}`;
    }
    async loadActivity() {
      try {
        const rows = await api('GET', `/api/t/${this.slug}/audit`);
        const names = Object.fromEntries(this.state.teams.map(t => [t.number, t.name]));
        const show = v => { if (v === null || v === undefined) return '<span class="muted">blank</span>'; const x = JSON.parse(v); return x === null ? '<span class="muted">blank</span>' : esc(typeof x === 'object' ? JSON.stringify(x) : x); };
        if (this.tab !== 'activity') return;
        $('#activity').innerHTML = rows.length ? `<table class="plain"><tr><th>When</th><th>Who</th><th>Team</th><th>What</th><th>From</th><th>To</th></tr>
          ${rows.map(a => `<tr><td>${new Date(a.ts * 1000).toLocaleString()}</td><td>${esc(a.actor)}</td><td>${a.team ? a.team + ' ' + esc(names[a.team] || '') : ''}</td><td>${esc(fieldLabel(a.field))}</td><td>${show(a.old)}</td><td>${show(a.new)}</td></tr>`).join('')}</table>` : '<p class="muted">No activity yet.</p>';
      } catch (e) { toast(e.message, true); }
    }
    tab_practice() {
      const entered = Object.keys(this.merged().cells).length;
      return `<div class="card"><h2>Fill with random scores</h2>
          <p>Fills every blank robot game, rubric and GP score with realistic random values, so the judging team can practise choosing awards and advancement and generating the ceremony. Award and advancement choices are left blank.</p>
          <label><input type="checkbox" id="practice-overwrite"> Also replace scores that are already entered</label>
          <div class="row" style="margin-top:.75rem"><button data-practice="random">Fill with random scores</button></div></div>
        <div class="card"><h2>Clear everything</h2>
          <p>Removes <b>every</b> score, rubric comment, award, advancement choice and note in all divisions, plus the activity log, so the tournament starts empty. Teams, team names, PINs and settings are kept. Changes still waiting on an offline device are discarded when it reconnects.</p>
          <p class="muted">Currently ${entered} entr${entered === 1 ? 'y' : 'ies'}.</p>
          <label for="practice-confirm">Type CLEAR to confirm</label><input type="text" id="practice-confirm" autocomplete="off" style="max-width:10rem">
          <div class="row" style="margin-top:.75rem"><button class="danger" data-practice="clear">Clear everything</button></div></div>`;
    }
    async practice(action, button) {
      try {
        if (action === 'random') {
          const overwrite = $('#practice-overwrite').checked;
          if (overwrite && !confirm('Replace every score already entered with random practice scores?')) return;
          button.disabled = true;
          await this.flush();
          const r = await api('POST', `/api/t/${this.slug}/practice/random`, { overwrite });
          toast(`Added ${r.written} practice scores.`);
        } else {
          if ($('#practice-confirm').value.trim() !== 'CLEAR') { toast('Type CLEAR to confirm.', true); return; }
          button.disabled = true;
          const r = await api('POST', `/api/t/${this.slug}/practice/clear`, { confirm: 'CLEAR' });
          toast(`Cleared ${r.cleared} entries. The tournament is ready for tournament day.`);
        }
        await this.reloadState();
        this.render(true);
      } catch (e) { toast(e.message, true); button.disabled = false; }
    }
    tab_activity() { return `<div class="card" id="activity"><p class="muted">Loading…</p></div>`; }
  }

  // Ceremony buttons (delegated separately so they survive re-renders).
  document.addEventListener('click', ev => {
    const b = ev.target.closest('button[data-out]');
    if (!b || !live?.ceremony?.outputs) return;
    const yes = $('#yes');
    if (yes && yes.value.trim() !== 'YES') { toast('Type YES to confirm the missing awards first.', true); return; }
    const html = live.ceremony.outputs[b.dataset.out];
    if (b.hasAttribute('data-download')) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      a.download = live.ceremony.names[b.dataset.out];
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } else {
      const frame = $('#preview');
      frame.hidden = false;
      frame.srcdoc = html;
      frame.scrollIntoView({ behavior: 'smooth' });
    }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {}); // no worker: everything still works online
    navigator.serviceWorker.ready.then(() => { swReady = true; live?.setStatus(live.status); });
  }
  route();
})();
