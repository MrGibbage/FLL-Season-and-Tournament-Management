/* Web OJS browser app. Calculations: calc.js. Validation and ceremony: browser-TOAST engine (window.Toast). */
'use strict';
(() => {
  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const main = $('#main');
  const C = window.OjsCalc;
  const POLL_MS = 3000;

  function secretInput(id, label, attrs = '') {
    return `<div class="secret-field"><input id="${id}" type="password" ${attrs}><button type="button" class="secret-toggle" data-secret-toggle data-secret-label="${esc(label)}" aria-label="Show ${esc(label)}" aria-controls="${id}" aria-pressed="false" title="Show ${esc(label)}"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="eye-slash" d="m3 3 18 18"/></svg></button></div>`;
  }
  document.addEventListener('click', ev => {
    const button = ev.target.closest('[data-secret-toggle]');
    if (!button) return;
    const input = button.closest('.secret-field').querySelector('input');
    const reveal = input.type === 'password';
    const start = input.selectionStart, end = input.selectionEnd;
    input.type = reveal ? 'text' : 'password';
    input.setSelectionRange(start, end);
    button.setAttribute('aria-pressed', String(reveal));
    const label = `${reveal ? 'Hide' : 'Show'} ${button.dataset.secretLabel}`;
    button.setAttribute('aria-label', label);
    button.title = label;
  });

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
    if ((m = /^(IP|RD)X(\d)$/.exec(field))) return `${m[1]} exceeded: ${C[m[1]][+m[2]]}`;
    return {
      AWARD: 'Award', ADV: 'Advance?', NOTE: 'Notes', IPC: 'IP comments', RDC: 'RD comments', TEAM_NAME: 'Team name', TEAM_ADDED: 'Team added', TEAM_DELETED: 'Team deleted', AWARD_SETUP: 'Award allocations changed', DUAL_EMCEE: 'Two emcees', IMPORT: 'Import', CEREMONY_FINALIZED: 'Ceremony finalized for emcee', CEREMONY_WITHDRAWN: 'Ceremony withdrawn',
      PRACTICE_RANDOM: 'Random practice scores', CLEARED: 'Cleared all entries', SCHEDULE: 'Judging room and time',
      CVG: 'Core Values: great job', CVT: 'Core Values: think about', IPG: 'IP: great job', IPT: 'IP: think about', RDG: 'RD: great job', RDT: 'RD: think about',
      CANDB: 'Breakthrough candidate', CANDR: 'Rising All-Star candidate', CANDM: 'Motivate candidate',
    }[field] || field;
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
    if (/^CAND/.test(field)) return text === 'Yes' ? { ok: true, value: text } : { ok: false, msg: 'Tick the box or leave it blank.' };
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
    if (parts[0] === 'admin') { live?.stop(); live = null; return session?.role === 'admin' ? adminPage(parts[1]) : adminLoginPage(); }
    if (parts[0] === 't' && parts[1]) {
      const slug = decodeURIComponent(parts[1]);
      if (!session || (session.role !== 'admin' && session.slug !== slug)) { live?.stop(); live = null; return loginPage(slug); }
      if (session.role === 'emcee') {
        if (!live?.isEmcee || live.slug !== slug) {
          live?.stop();
          live = new Emcee(slug);
          live.start();
        }
        return;
      }
      if (!live || live.isEmcee || live.slug !== slug) {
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
      ${secretInput('pin', 'PIN', 'autocomplete="off" required')}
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
      <label for="pw">Password</label>${secretInput('pw', 'password', 'autocomplete="current-password" required')}
      <p class="error" id="err"></p><button>Sign in</button>
    </form>`;
    $('#pw').focus();
    $('#login').onsubmit = async ev => {
      ev.preventDefault();
      try { await api('POST', '/api/admin/login', { password: $('#pw').value }); route(); } catch (e) { $('#err').textContent = e.message; }
    };
  }

  // ------------------------------------------------------------ administration
  async function adminPage(section = 'tournaments') {
    section = section === 'import' ? 'import' : 'tournaments';
    header('Administration');
    main.onchange = main.oninput = main.onpaste = main.onsubmit = null;
    const list = section === 'tournaments' ? await api('GET', '/api/admin/tournaments') : [];
    main.innerHTML = `
      <nav class="tabs admin-tabs" id="admin-navigation" aria-label="Administration pages"><button type="button" class="nav-toggle secondary" data-admin-nav-toggle aria-controls="admin-links" aria-expanded="false"><span aria-hidden="true">&#9776;</span><span>${section === 'import' ? 'Import tournament' : 'Tournaments'}</span></button><div class="nav-links" id="admin-links"><a href="#/admin" ${section === 'tournaments' ? 'class="on" aria-current="page"' : ''}>Tournaments</a><a href="#/admin/import" ${section === 'import' ? 'class="on" aria-current="page"' : ''}>Import tournament</a></div></nav>
      ${section === 'tournaments' ? `
      <div class="card"><h2>Tournaments</h2>
        ${list.length ? `<table class="plain admin-tournaments"><thead><tr><th>Tournament</th><th>Teams</th><th>Status</th><th>Actions</th></tr></thead><tbody>
        ${list.map(t => `<tr><td><a href="#/t/${esc(t.slug)}">${esc(t.name)}</a><div class="muted">${esc(t.slug)}</div></td><td data-label="Teams">${t.teams}</td><td data-label="Status">${t.archived ? 'Archived' : 'Open'}</td>
          <td><details class="admin-action-menu"><summary aria-label="Actions for ${esc(t.name)}"><span aria-hidden="true">&#9776;</span> Actions</summary><div class="admin-action-items"><a href="#/t/${esc(t.slug)}/maestro">Maestro setup</a><a href="#/t/${esc(t.slug)}/teams">Manage teams</a><button class="secondary" data-act="pins" data-slug="${esc(t.slug)}">Change PINs</button>
          <button class="secondary" data-act="archive" data-slug="${esc(t.slug)}" data-archived="${t.archived}">${t.archived ? 'Reopen' : 'Archive'}</button>
          <button class="danger" data-act="delete" data-slug="${esc(t.slug)}">Delete tournament</button></div></details></td></tr>`).join('')}</tbody></table>` : '<p class="muted">None yet. Choose Import tournament from the menu to add one.</p>'}
      </div>` : `
      <form class="card" id="import"><h2>Import a tournament</h2>
        <p class="muted">Choose the MAESTRO-generated OJS workbook, or both division workbooks together. Teams, awards and settings come from the files.</p>
        <input type="file" id="files" multiple required>
        <div class="row" style="align-items:flex-start">
          <div style="flex:1;min-width:12rem"><label for="ja">Judge Advisor PIN</label>${secretInput('ja', 'Judge Advisor PIN', 'minlength="6" required autocomplete="off"')}<div class="muted">Full access, including awards.</div></div>
          <div style="flex:1;min-width:12rem"><label for="judge">Judge PIN</label>${secretInput('judge', 'judge PIN', 'minlength="6" required autocomplete="off"')}<div class="muted">Rubric scores and comments only.</div></div>
          <div style="flex:1;min-width:12rem"><label for="emcee">Emcee PIN (optional)</label>${secretInput('emcee', 'emcee PIN', 'minlength="6" autocomplete="off"')}<div class="muted">Finalized closing ceremony only.</div></div>
        </div>
        <label><input type="checkbox" id="scores"> Also import scores already entered in the workbook</label>
        <p class="error" id="err"></p>
        <button>Import</button>
      </form>`}`;
    const closeNavigation = () => {
      $('#admin-navigation')?.classList.remove('menu-open');
      $('[data-admin-nav-toggle]')?.setAttribute('aria-expanded', 'false');
    };
    main.onkeydown = ev => {
      if (ev.key !== 'Escape') return;
      const navigation = $('#admin-navigation');
      if (navigation?.classList.contains('menu-open')) { closeNavigation(); $('[data-admin-nav-toggle]').focus(); ev.preventDefault(); }
      main.querySelectorAll('.admin-action-menu[open]').forEach(menu => { menu.open = false; menu.querySelector('summary').focus(); ev.preventDefault(); });
    };
    main.onclick = async ev => {
      const toggle = ev.target.closest('[data-admin-nav-toggle]');
      if (toggle) {
        const expanded = toggle.getAttribute('aria-expanded') !== 'true';
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.closest('nav').classList.toggle('menu-open', expanded);
        return;
      }
      if (!ev.target.closest('#admin-navigation') || ev.target.closest('#admin-links a')) closeNavigation();
      main.querySelectorAll('.admin-action-menu[open]').forEach(menu => { if (!menu.contains(ev.target)) menu.open = false; });
      const b = ev.target.closest('button[data-act]');
      if (!b) return;
      b.closest('details').open = false;
      const slug = b.dataset.slug;
      try {
        if (b.dataset.act === 'pins') {
          changePins(slug);
          return;
        } else if (b.dataset.act === 'archive') {
          await api('PUT', `/api/admin/tournaments/${slug}/archive`, { archived: b.dataset.archived !== '1' });
        } else if (b.dataset.act === 'delete') {
          if (prompt(`This permanently deletes every score for this tournament. Type ${slug} to confirm.`) !== slug) return;
          await api('DELETE', `/api/admin/tournaments/${slug}`);
        }
        adminPage(section);
      } catch (e) { toast(e.message, true); }
    };
    if ($('#import')) $('#import').onsubmit = async ev => {
      ev.preventDefault();
      $('#err').textContent = '';
      try {
        const payload = await importPayload([...$('#files').files], $('#scores').checked);
        payload.ja_pin = $('#ja').value; payload.judge_pin = $('#judge').value; payload.emcee_pin = $('#emcee').value || null;
        const r = await api('POST', '/api/admin/tournaments', payload);
        toast(`Imported ${payload.teams.length} teams.`);
        location.hash = '#/t/' + r.slug;
      } catch (e) { $('#err').textContent = e.message; }
    };
  }

  function changePins(slug) {
    if ($('#pin-dialog')) return;
    const previousFocus = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.id = 'pin-dialog';
    dialog.setAttribute('aria-labelledby', 'pin-dialog-title');
    dialog.innerHTML = `<form><h2 id="pin-dialog-title">Change tournament PINs</h2><p>Use at least 6 characters. Leave a field blank to keep its current PIN.</p>
      <label for="new-ja-pin">Judge Advisor PIN</label>${secretInput('new-ja-pin', 'Judge Advisor PIN', 'minlength="6" autocomplete="new-password"')}
      <label for="new-judge-pin">Judge PIN</label>${secretInput('new-judge-pin', 'judge PIN', 'minlength="6" autocomplete="new-password"')}
      <label for="new-emcee-pin">Emcee PIN</label>${secretInput('new-emcee-pin', 'emcee PIN', 'minlength="6" autocomplete="new-password"')}
      <p class="muted">The emcee PIN opens only the finalized closing ceremony. Changing PINs signs everyone out of this tournament.</p>
      <p class="error" role="alert" data-pin-error></p><div class="row"><button type="submit">Save PINs</button><button type="button" class="secondary" data-pin-cancel>Cancel</button></div></form>`;
    document.body.append(dialog);
    dialog.addEventListener('close', () => { dialog.remove(); previousFocus?.focus(); }, { once: true });
    dialog.querySelector('[data-pin-cancel]').onclick = () => dialog.close();
    dialog.querySelector('form').onsubmit = async ev => {
      ev.preventDefault();
      const body = { ja_pin: $('#new-ja-pin').value || null, judge_pin: $('#new-judge-pin').value || null, emcee_pin: $('#new-emcee-pin').value || null };
      if (!Object.values(body).some(Boolean)) { dialog.close(); return; }
      const submit = dialog.querySelector('[type=submit]');
      submit.disabled = true;
      dialog.querySelector('[data-pin-error]').textContent = '';
      try {
        await api('PUT', `/api/admin/tournaments/${slug}/pins`, body);
        dialog.close();
        toast('PINs changed. Everyone signed in to this tournament was signed out.');
      } catch (e) { dialog.querySelector('[data-pin-error]').textContent = e.message; submit.disabled = false; }
    };
    dialog.showModal();
    $('#new-ja-pin').focus();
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
  // The emcee never loads tournament inputs, rankings, comments, or editing controls.
  class Emcee {
    constructor(slug) {
      this.slug = slug;
      this.isEmcee = true;
      this.pending = new Map();
    }
    start() {
      header('Closing ceremony');
      $('#sync').hidden = true;
      main.onchange = main.onkeydown = main.onpaste = main.oninput = null;
      main.innerHTML = '<div class="card"><p>Checking the closing ceremony...</p></div>';
      main.onclick = ev => {
        if (ev.target.closest('[data-emcee-open]')) this.open();
        if (ev.target.closest('[data-emcee-retry]')) this.tick();
      };
      this.tick();
      this.timer = setInterval(() => this.tick(), POLL_MS);
    }
    stop() { this.stopped = true; clearInterval(this.timer); this.reader?.close(); }
    setStatus() { $('#sync').hidden = true; }
    render(message = '') {
      if (this.stopped) return;
      this.message = message;
      main.innerHTML = `<div class="card"><h1>Closing ceremony</h1>${message ? `<p class="error" role="alert">${esc(message)}</p>` : '<p>The finalized closing ceremony is ready.</p>'}${this.script ? '<button data-emcee-open>Read closing ceremony</button>' : '<p class="muted">This page checks automatically. Keep it open.</p>'}<button class="secondary" data-emcee-retry>Check again</button></div>`;
    }
    open() {
      if (!this.script || this.stopped || this.reader?.isOpen()) return;
      this.reader = OjsReader.open(this.script.html, this.slug);
    }
    async tick() {
      if (this.checking || this.stopped) return;
      this.checking = true;
      try {
        const status = await api('GET', `/api/t/${this.slug}/ceremony/status`);
        if (this.stopped) return;
        header(status.name);
        $('#sync').hidden = true;
        if (!status.ready) {
          this.script = null;
          this.reader?.close();
          this.render("The Judge Advisor hasn't finished the closing ceremony yet.");
        } else if (this.script?.finalized_at !== status.finalized_at) {
          // Close an older release before fetching its replacement. Keep reading position on this device.
          if (this.reader?.isOpen()) { this.reader.close(); this.script = null; this.render('The Judge Advisor updated the ceremony. Loading the finalized script...'); return; }
          const script = await api('GET', `/api/t/${this.slug}/ceremony`);
          if (this.stopped) return;
          this.script = script;
          this.render();
          this.open();
        } else if (this.message) this.render();
      } catch (e) {
        if (this.stopped) return;
        if (e.status === 401 || e.status === 403) {
          this.stop(); saved.forget(); live = null; session = null;
          toast(e.message, true); loginPage(this.slug);
        } else if (e.status === 409) {
          this.script = null; this.reader?.close(); this.render(e.message);
        } else {
          // A script already opened remains readable through a venue network outage.
          this.render('Cannot check the ceremony. Reconnect to check whether the Judge Advisor has finalized it.');
        }
      } finally { this.checking = false; }
    }
  }

  const TABS = [
    ['results', 'Results & Rankings', 'ja'], ['robot', 'Robot Game', 'ja'], ['ip', 'Innovation Project', 'ja'], ['rd', 'Robot Design', 'ja'],
    ['cv', 'Core Values', 'ja'], ['rooms', 'Judging Rooms', 'ja'], ['teams', 'Teams', 'ja'], ['maestro', 'Maestro setup', 'ja'], ['pods', 'Pods', 'ja'], ['ceremony', 'Ceremony', 'ja'], ['activity', 'Activity', 'ja'],
    ['practice', 'Testing & Training', 'ja'], ['room', 'Judging', 'judge'],
  ];
  const RUBRIC = window.OjsRubric;

  class Live {
    constructor(slug) {
      this.slug = slug;
      this.pending = new Map();
      this.seq = 0;
      this.sort = { key: 'champRank', dir: 1 };
      this.scheduleSort = { key: 'slot', dir: 1 };
      this.status = 'saved';
      this.storeKey = 'ojs-pending:' + slug;
      for (const p of JSON.parse(localStorage.getItem(this.storeKey) || '[]')) this.pending.set(p.team + '|' + p.field, { ...p, seq: ++this.seq });
    }
    get isJa() { return ['admin', 'ja'].includes(session.role); }
    /** Judges get only their room. The Judge Advisor also opens a room's view from Judging Rooms (no tab of its own). */
    navTabs() { return TABS.filter(t => (this.isJa ? t[2] === 'ja' : t[2] === 'judge')); }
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
      const versions = new Map(this.state.teams.map(t => [t.number, t.entry_version || 1]));
      const stale = [...this.pending].filter(([, p]) => p.gen !== gen || versions.get(p.team) !== (p.entry_version || 1));
      if (!stale.length) return;
      stale.forEach(([k]) => this.pending.delete(k));
      this.persist();
      toast(`${stale.length} unsaved change${stale.length === 1 ? '' : 's'} discarded because the tournament was cleared, or the team was removed, reassigned, or re-added. Other pending edits are kept.`, true);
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

    edit(team, field, value, quiet = false) { this.editMany([{ team, field, value }], quiet); }
    /** Queue several edits at once (pastes): one render and one save. quiet: no redraw now (flush redraws after saving). */
    editMany(changes, quiet = false) {
      for (const { team, field, value } of changes) {
        const key = team + '|' + field;
        if (value === (this.state.cells[key] ?? null)) this.pending.delete(key);
        else this.pending.set(key, { team, field, value, entry_version: this.state.teams.find(t => t.number === team)?.entry_version || 1, base_rev: this.state.revs[key] ?? 0, gen: this.state.tournament.generation, seq: ++this.seq });
      }
      this.persist();
      if (!quiet) this.render();
      this.flush();
    }

    async tick() {
      await this.flush();
      if (this.flushing) return;
      try {
        const ch = await api('GET', `/api/t/${this.slug}/changes?since=${this.state.rev}`);
        const ceremonyChanged = ch.ceremony_finalized !== undefined && ch.ceremony_finalized !== this.state.tournament.ceremony_finalized;
        if (ch.ceremony_finalized !== undefined) this.state.tournament.ceremony_finalized = ch.ceremony_finalized;
        if (ch.meta_rev !== this.state.meta_rev) {
          await this.reloadState();
          if (ceremonyChanged && this.tab === 'ceremony') this.render(true);
          return;
        }
        if (ch.cells.length) {
          for (const c of ch.cells) this.applyServer(c);
          this.state.rev = ch.rev;
          this.saveState();
          this.render();
        } else this.state.rev = ch.rev;
        if (ceremonyChanged && this.tab === 'ceremony') this.render(true);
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
          if (![400, 403, 422].includes(e.status)) throw e;
          // One bad value rejects the whole batch; send the rest one at a time. 403: e.g. the team was moved out of this judge's room.
          for (const p of batch) {
            try { this.settle([p], await api('PUT', `/api/t/${this.slug}/cells`, { generation, changes: [wire(p)] })); }
            catch (e2) {
              if (![400, 403, 422].includes(e2.status)) throw e2;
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
      this.menuOpen = false;
      const allowed = this.navTabs();
      this.tab = allowed.some(t => t[0] === tab) || (this.isJa && tab === 'room') ? tab : allowed[0][0];
      header(this.state.tournament.name);
      this.setStatus(this.status !== 'offline' && this.pending.size ? 'busy' : this.status);
      main.onchange = ev => this.onChange(ev);
      main.onkeydown = ev => this.onKey(ev);
      main.onpaste = ev => this.onPaste(ev);
      main.oninput = ev => this.onInput(ev);
      main.onsubmit = ev => { if (ev.target.id === 'award-setup') { ev.preventDefault(); this.saveAwardSetup(ev.target); } };
      main.onclick = ev => this.onClick(ev);
      this.render(true);
      if (this.tab === 'activity') this.loadActivity();
    }
    render(full = false) {
      if (!this.tab || !main.isConnected) return;
      // These tabs show a snapshot; background syncs must not wipe a preview or typed confirmation.
      if (!full && ['ceremony', 'activity', 'practice', 'maestro'].includes(this.tab)) return;
      // Keep the focused input and its unsaved text across re-renders.
      const a = document.activeElement;
      const focus = a?.dataset?.key || (a?.id && main.contains(a)) ? { selector: a.dataset.key ? `[data-key="${a.dataset.key}"]` : '#' + a.id, value: a.value, typing: a.value !== a.defaultValue, start: a.selectionStart, end: a.selectionEnd } : null;
      const scroll = $('.grid-wrap')?.scrollTop;
      const allowed = this.navTabs();
      const divs = this.divisionList.length > 1 && !['room', 'rooms', 'maestro'].includes(this.tab) ? `<div class="divs">${this.divisionList.map(d => `<button class="${d === this.division ? '' : 'secondary'}" data-division="${d}">Division ${d.slice(1)}</button>`).join('')}</div>` : '';
      const practice = this.state.tournament.practice ? `<div class="notice warn"><b>Practice data.</b> Random scores were added for testing and training. ${this.isJa ? 'Clear everything on the <a href="#/t/' + encodeURIComponent(this.slug) + '/practice">Testing &amp; Training</a> tab' : 'Ask the Judge Advisor to clear them'} before tournament day.</div>` : '';
      const body = practice + this['tab_' + this.tab]();
      const currentLabel = allowed.find(([id]) => id === this.tab || (id === 'rooms' && this.tab === 'room'))?.[1] || 'Navigation';
      main.innerHTML = `<nav class="tabs${this.menuOpen ? ' menu-open' : ''}" aria-label="Tournament pages"><button type="button" class="nav-toggle secondary" data-nav-toggle aria-expanded="${!!this.menuOpen}" aria-controls="tournament-links"><span aria-hidden="true">&#9776;</span><span>${esc(currentLabel)}</span></button><div class="nav-links" id="tournament-links">${allowed.map(([id, label]) => `<a href="#/t/${encodeURIComponent(this.slug)}/${id}" ${id === this.tab || (id === 'rooms' && this.tab === 'room') ? 'class="on" aria-current="page"' : ''}>${label}</a>`).join('')}</div>${divs}</nav>${body}`;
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
      if (el.dataset.schedTeam) { this.saveSlot(Number(el.dataset.schedTeam)); return; }
      if (el.id === 'sched-replace') { this.sched.replace = el.checked; return; }
      if (!el.dataset.key) return;
      const [team, field] = el.dataset.key.split('|');
      const division = this.state.teams.find(t => t.number === Number(team))?.division || '';
      const raw = el.type === 'checkbox' ? (el.checked ? 'Yes' : '') : el.value;
      const r = checkInput(field, raw, this.state.tournament.config, division);
      if (!r.ok) { el.classList.add('invalid'); el.title = r.msg; toast(`Team ${team}, ${fieldLabel(field)}: ${r.msg}`, true); return; }
      el.classList.remove('invalid'); el.title = '';
      this.edit(Number(team), field, r.value, el.tagName === 'TEXTAREA');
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
      if (ev.key === 'Escape' && this.menuOpen) {
        this.menuOpen = false;
        $('.tabs')?.classList.remove('menu-open');
        const toggle = $('[data-nav-toggle]');
        toggle?.setAttribute('aria-expanded', 'false');
        toggle?.focus();
        ev.preventDefault();
        return;
      }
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
      if (ev.target.closest('#award-setup')) {
        $('#setup-status').textContent = 'Unsaved award changes.';
        return;
      }
      if (ev.target.id === 'sched-text') { this.schedText(ev.target.value); this.render(); return; }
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
      return `<details class="card" id="sheet-panel" ${sh.open ? 'open' : ''}><summary><b>Paste from Google Sheets</b></summary><p class="muted">Copy the referees' rows, including the team number column, and paste them here. Row order doesn't matter, and both divisions can go in at once.</p>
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
      const scheduleHeading = ev.target.closest('[data-schedule-sort]');
      if (scheduleHeading) {
        const key = scheduleHeading.dataset.scheduleSort;
        this.scheduleSort = { key, dir: this.scheduleSort.key === key ? -this.scheduleSort.dir : 1 };
        this.render(true);
        main.querySelector(`[data-schedule-sort="${key}"]`)?.focus();
        return;
      }
      const removeTeam = ev.target.closest('[data-delete-team]');
      if (removeTeam) { this.openDeleteTeam(Number(removeTeam.dataset.deleteTeam)); return; }
      if (ev.target.closest('[data-add-team]')) { this.openAddTeam(); return; }
      if (ev.target.closest('[data-reload-setup]')) {
        this.reloadState().then(() => this.render(true)).catch(e => toast(e.message, true));
        return;
      }
      const publish = ev.target.closest('[data-finalize-ceremony]');
      if (publish) { this.finalizeCeremony(publish); return; }
      const withdraw = ev.target.closest('[data-withdraw-ceremony]');
      if (withdraw) {
        withdraw.disabled = true;
        api('DELETE', `/api/t/${this.slug}/ceremony`).then(() => {
          this.state.tournament.ceremony_finalized = false;
          this.render(true); toast('Ceremony withdrawn from emcee access.');
        }).catch(e => { toast(e.message, true); withdraw.disabled = false; });
        return;
      }
      const menu = ev.target.closest('[data-nav-toggle]');
      if (menu) {
        this.menuOpen = !this.menuOpen;
        menu.setAttribute('aria-expanded', String(this.menuOpen));
        menu.closest('.tabs').classList.toggle('menu-open', this.menuOpen);
        return;
      }
      if (ev.target.closest('.nav-links a')) {
        this.menuOpen = false;
        $('.tabs')?.classList.remove('menu-open');
        $('[data-nav-toggle]')?.setAttribute('aria-expanded', 'false');
      }
      const d = ev.target.closest('[data-division]');
      if (d) { this.division = d.dataset.division; this.render(true); return; }
      if (ev.target.closest('[data-refresh]')) { this.render(true); return; }
      const sheetButton = ev.target.closest('button[data-sheet]');
      if (sheetButton) { if (sheetButton.dataset.sheet === 'apply') this.sheetApply(); else { this.sheetText(''); this.render(); } return; }
      const score = ev.target.closest('button[data-score]');
      if (score) {
        const [team, field] = score.dataset.score.split('|'), level = Number(score.dataset.level);
        this.edit(Number(team), field, this.value(score.dataset.score) === level ? null : level); // tapping the lit level again clears it
        return;
      }
      const jump = ev.target.closest('[data-jump]');
      if (jump) { document.getElementById(jump.dataset.jump)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      const pickTeam = ev.target.closest('[data-room-team]');
      if (pickTeam) { this.roomTeam = Number(pickTeam.dataset.roomTeam); this.render(); $('#team-sheet')?.scrollIntoView({ block: 'nearest' }); return; }
      if (ev.target.closest('[data-change-room]')) {
        if (this.pending.size) { toast('Wait until your changes are saved before changing rooms.', true); return; }
        this.pickingRoom = true; this.roomList = undefined; this.render(true); return;
      }
      if (ev.target.closest('[data-cancel-pick]')) { this.pickingRoom = false; this.render(true); return; }
      const pickRoom = ev.target.closest('[data-pick-room]');
      if (pickRoom) { this.pickRoom(pickRoom.dataset.pickRoom || null); return; }
      const openRoom = ev.target.closest('[data-open-room]');
      if (openRoom) { this.jaRoom = openRoom.dataset.openRoom; this.roomTeam = null; location.hash = `#/t/${encodeURIComponent(this.slug)}/room`; return; }
      const sched = ev.target.closest('button[data-sched]');
      if (sched) { if (sched.dataset.sched === 'apply') this.schedApply(sched); else { this.schedText(''); this.render(); } return; }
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
    // -------------------------------------------------------- judging rooms
    /** A room's teams in schedule order (room null: every team, for a tournament with no rooms set up). */
    roomTeams(room) {
      return this.state.teams.filter(t => room == null || t.room === room)
        .sort((a, b) => SheetPaste.timeKey(a.slot) - SheetPaste.timeKey(b.slot) || a.number - b.number);
    }
    progress(number) {
      const v = f => this.value(number + '|' + f);
      let scored = 0, exceedsMissing = 0;
      for (const area of ['IP', 'RD']) for (let i = 0; i < 10; i++) {
        const s = v(area + i);
        if (s !== null && s !== undefined) scored++;
        if (s === 4 && !v(area + 'X' + i)) exceedsMissing++;
      }
      const feedback = RUBRIC.FEEDBACK.flatMap(([k]) => [k + 'G', k + 'T']).filter(f => v(f)).length;
      return { scored, exceedsMissing, feedback, done: scored === 20 && !exceedsMissing };
    }
    tab_room() {
      if (!this.isJa) {
        const roomGone = session.room != null && !this.state.teams.length; // the Judge Advisor renamed or emptied it
        const noRoomsSetUp = Array.isArray(this.roomList) && !this.roomList.length;
        if (this.pickingRoom || roomGone || (session.room == null && !noRoomsSetUp)) return this.roomPicker(roomGone);
      }
      const room = this.isJa ? this.jaRoom ?? null : session.room ?? null;
      const teams = this.roomTeams(room);
      if (!teams.length) return `<div class="card">No teams are in ${esc(room ?? 'this tournament')}. <a href="#/t/${encodeURIComponent(this.slug)}/rooms">Back to Judging Rooms</a></div>`;
      if (!teams.some(t => t.number === this.roomTeam)) this.roomTeam = (teams.find(t => !this.progress(t.number).done) || teams[0]).number;
      const head = `<div class="room-head"><div><h1>${esc(room ?? 'All teams')}</h1>
          <span class="muted">${teams.length} team${teams.length === 1 ? '' : 's'}${room == null ? ' · no judging rooms are set up' : ''}</span></div>
        ${this.isJa ? `<a href="#/t/${encodeURIComponent(this.slug)}/rooms">Back to Judging Rooms</a>` : room != null ? '<button class="secondary" data-change-room>Change room</button>' : ''}</div>`;
      const chips = `<div class="room-teams">${teams.map(t => {
        const p = this.progress(t.number);
        return `<button type="button" class="team-chip${t.number === this.roomTeam ? ' on' : ''}${p.done ? ' done' : ''}" data-room-team="${t.number}">
          <span class="slot">${esc(t.slot || '—')}</span><span><b>${t.number}</b> ${esc(t.name)}</span>
          <span class="prog">${p.done ? '✓ scored' : p.scored + ' of 20'}${p.exceedsMissing ? ` · ${p.exceedsMissing} comment${p.exceedsMissing === 1 ? '' : 's'} needed` : ''}</span></button>`;
      }).join('')}</div>`;
      return head + chips + this.teamSheet(teams.find(t => t.number === this.roomTeam));
    }
    roomPicker(roomGone) {
      if (this.roomList === undefined) this.loadRooms();
      if (this.roomList === undefined || this.roomList === 'loading') return '<div class="card narrow"><p class="muted">Loading judging rooms…</p></div>';
      if (this.roomList === 'error') return `<div class="card narrow"><h1>Pick your judging room</h1><p>Picking a room needs a connection. Once you have picked it, this device keeps working offline.</p><button data-change-room>Try again</button></div>`;
      const cancel = this.pickingRoom && session.room != null && !roomGone ? '<button class="secondary" data-cancel-pick>Cancel</button>' : '';
      return `<div class="card narrow wide-ish"><h1>Pick your judging room</h1>
        ${roomGone ? `<div class="notice warn">The Judge Advisor changed the judging rooms, and ${esc(session.room)} has no teams now. Pick your room again.</div>` : ''}
        <div class="room-list">${this.roomList.map(r => {
          const list = [...r.teams].sort((a, b) => SheetPaste.timeKey(a.slot) - SheetPaste.timeKey(b.slot) || a.number - b.number);
          return `<button type="button" class="room-pick" data-pick-room="${esc(r.room)}"><b>${esc(r.room)}</b>
          <span class="muted">${list.length} team${list.length === 1 ? '' : 's'}${list[0]?.slot ? ' · from ' + esc(list[0].slot) : ''}</span>
          <span class="muted small">${list.map(t => t.number).join(', ')}</span></button>`;
        }).join('')}</div>
        ${this.roomList.length ? '' : '<p>No judging rooms are set up yet. <button data-pick-room="">Score all teams</button></p>'}
        ${cancel}</div>`;
    }
    async loadRooms() {
      this.roomList = 'loading';
      try { this.roomList = await api('GET', `/api/t/${this.slug}/rooms`); } catch (e) { if (e.status === 401) return this.handleError(e); this.roomList = 'error'; }
      this.render(true);
    }
    async pickRoom(room) {
      try {
        session = await api('PUT', `/api/t/${this.slug}/myroom`, { room });
        saved.set(SESSION_KEY, session);
        header(this.state.tournament.name);
        this.pickingRoom = false; this.roomTeam = null;
        await this.reloadState();
        this.render(true);
        window.scrollTo(0, 0);
      } catch (e) { toast(offlineError(e) ? 'Picking a room needs a connection.' : e.message, true); }
    }
    teamSheet(team) {
      const n = team.number, p = this.progress(n);
      const groupState = (area, g) => {
        const vals = [0, 1].map(k => this.value(`${n}|${area}${g * 2 + k}`));
        const needs = [0, 1].some(k => vals[k] === 4 && !this.value(`${n}|${area}X${g * 2 + k}`));
        return vals.every(v => v !== null && v !== undefined) && !needs ? 'done' : vals.some(v => v !== null && v !== undefined) ? 'part' : '';
      };
      const fbDone = k => this.value(`${n}|${k}G`) || this.value(`${n}|${k}T`);
      const jump = `<nav class="jump" aria-label="Jump to a rubric section"><span class="jump-team" title="${esc(team.name)}">${n}</span>
        ${['IP', 'RD'].map(area => `<span class="jump-area ${area}">${area}</span>${RUBRIC[area].groups.map(([g], gi) => `<button type="button" class="jump-btn ${groupState(area, gi)}" data-jump="${area}-${gi}">${g}</button>`).join('')}`).join('')}
        <button type="button" class="jump-btn ${RUBRIC.FEEDBACK.some(([k]) => fbDone(k)) ? 'done' : ''}" data-jump="feedback">Feedback</button>
        <button type="button" class="jump-btn" data-jump="candidates">Awards</button></nav>`;
      return `<div id="team-sheet"><h2 class="team-title">${n} ${esc(team.name)}${team.slot ? ` <span class="muted">${esc(team.slot)}</span>` : ''}</h2>
        ${jump}${this.rubricArea(n, 'IP')}${this.rubricArea(n, 'RD')}${this.feedbackArea(n)}${this.candidateArea(n)}
        <p class="muted">${p.scored} of 20 rubric scores entered. Every tap saves at once, on every device in this room; tap a lit score again to clear it.</p></div>`;
    }
    rubricArea(n, area) {
      const R = RUBRIC[area], vals = C[area].map((_, i) => this.value(`${n}|${area}${i}`));
      const total = vals.reduce((s, v) => s + (Number(v) || 0), 0), scored = vals.filter(v => v !== null && v !== undefined).length;
      const criterion = i => {
        const key = `${n}|${area}${i}`, v = vals[i], cv = C[area][i].includes('(CV)');
        const xKey = `${n}|${area}X${i}`, x = this.value(xKey) ?? '';
        const levels = [1, 2, 3, 4].map(l => `<button type="button" class="level${v === l ? ' on' : ''}${v === l && this.pending.has(key) ? ' pending' : ''}" data-score="${key}" data-level="${l}" aria-pressed="${v === l}">
          <span class="lnum">${l} <span class="lname">${RUBRIC.LEVELS[l - 1]}</span></span><span class="ltext">${l < 4 ? esc(R.criteria[i][l - 1]) : 'How has the team exceeded? Add a comment.'}</span></button>`).join('');
        return `<div class="crit${v === null || v === undefined ? ' blank' : ''}">
          <div class="crit-name">${esc(short(C[area][i]).split(' - ')[1])}${cv ? ' <span class="cv" title="Also counts toward Core Values">Core Values</span>' : ''}${v === 0 ? ' <span class="muted">(0 entered by the Judge Advisor)</span>' : ''}</div>
          <div class="levels">${levels}</div>
          ${v === 4 ? `<label class="exceeds">How has the team exceeded? <span class="${x ? 'muted' : 'req'}">(required)</span>
            <textarea data-key="${xKey}" data-field="${area}X${i}" rows="2" maxlength="1000" class="${x ? '' : 'missing'}${this.pending.has(xKey) ? ' pending' : ''}">${esc(x)}</textarea></label>` : ''}</div>`;
      };
      return `<section class="rubric-area ${area}"><h3>${R.title} <span class="muted">${total} points · ${scored} of 10 scored</span></h3><p class="muted">${R.intro}</p>
        ${R.groups.map(([g, text], gi) => `<div class="rgroup" id="${area}-${gi}"><div class="rgroup-head"><b>${g.toUpperCase()}</b> – ${esc(text)}</div>${criterion(gi * 2)}${criterion(gi * 2 + 1)}</div>`).join('')}</section>`;
    }
    feedbackArea(n) {
      const box = (f, label) => `<label>${label}<textarea data-key="${n}|${f}" data-field="${f}" rows="3" maxlength="4000" class="${this.pending.has(n + '|' + f) ? 'pending' : ''}">${esc(this.value(n + '|' + f) ?? '')}</textarea></label>`;
      return `<section class="rubric-area FB" id="feedback"><h3>Judging Session Feedback</h3><p class="muted">Written feedback for the team, returned with the rubrics.</p>
        ${RUBRIC.FEEDBACK.map(([k, title, q]) => `<div class="fb fb-${k}"><div class="rgroup-head"><b>${title}</b> – ${esc(q)}</div>
          <div class="fb-cols">${box(k + 'G', 'Great job…')}${box(k + 'T', 'Think about…')}</div></div>`).join('')}</section>`;
    }
    candidateArea(n) {
      return `<section class="rubric-area FB" id="candidates"><h3>Award candidates</h3><p class="muted">Tick if the team is a candidate. Check with the Judge Advisor which of these optional awards this event uses.</p>
        ${RUBRIC.CANDIDATES.map(([f, name, desc]) => `<label class="cand"><input type="checkbox" data-key="${n}|${f}" data-field="${f}" ${this.value(n + '|' + f) ? 'checked' : ''}>
          <span><b>${name}</b> <span class="muted">${esc(desc)}</span></span></label>`).join('')}</section>`;
    }
    scheduleTeams() {
      const { key, dir } = this.scheduleSort;
      return [...this.state.teams].sort((a, b) => {
        let comparison;
        if (key === 'slot') {
          const x = SheetPaste.timeKey(a.slot), y = SheetPaste.timeKey(b.slot);
          // Unscheduled teams stay at the bottom in either direction.
          if (x === Infinity || y === Infinity) return (x === y ? a.number - b.number : x === Infinity ? 1 : -1);
          comparison = x - y;
        } else if (key === 'number') comparison = a.number - b.number;
        else comparison = String(a[key] ?? '').localeCompare(String(b[key] ?? ''), undefined, { numeric: true, sensitivity: 'base' });
        return comparison * dir || a.number - b.number;
      });
    }
    tab_rooms() {
      const teams = this.scheduleTeams();
      const heading = (key, label, cls = '') => {
        const active = this.scheduleSort.key === key, ascending = this.scheduleSort.dir > 0;
        return `<th scope="col" class="${cls}" aria-sort="${active ? (ascending ? 'ascending' : 'descending') : 'none'}"><button type="button" class="schedule-sort" data-schedule-sort="${key}">${label}${active ? `<svg class="sort-indicator" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path fill="currentColor" d="${ascending ? 'M5 1 9 9H1Z' : 'M1 1H9L5 9Z'}"/></svg>` : ''}</button></th>`;
      };
      const rooms = new Map();
      for (const t of this.roomTeams(null)) if (t.room) (rooms.get(t.room) || rooms.set(t.room, []).get(t.room)).push(t);
      const summary = rooms.size ? `<table class="plain"><tr><th>Room</th><th>Teams</th><th>Times</th><th>Rubric scores</th><th>Exceeds comments needed</th><th>Feedback written</th><th></th></tr>
        ${[...rooms].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })).map(([room, list]) => {
          const ps = list.map(t => this.progress(t.number)), sum = k => ps.reduce((s, p) => s + p[k], 0);
          return `<tr><td><b>${esc(room)}</b></td><td>${list.length}</td><td>${esc([list[0].slot, list[list.length - 1].slot].filter(Boolean).join(' – '))}</td>
            <td>${sum('scored')} of ${list.length * 20}${ps.every(p => p.done) ? ' ✓' : ''}</td><td>${sum('exceedsMissing') || ''}</td><td>${ps.filter(p => p.feedback).length} of ${list.length} teams</td>
            <td><button class="secondary" data-open-room="${esc(room)}">Open</button></td></tr>`;
        }).join('')}</table>` : '<p class="muted">No judging rooms yet. Paste the judging schedule below, or type a room and time for each team.</p>';
      const unassigned = teams.filter(t => !t.room).length;
      const multi = this.divisionList.length > 1;
      this.sched ??= { text: '', replace: true };
      const sp = this.sched.result;
      const preview = sp ? `<div class="notice ${sp.entries.length && !sp.problems.length ? 'good' : 'warn'}">
          ${sp.entries.length ? `<b>${sp.entries.length} team${sp.entries.length === 1 ? '' : 's'}</b> in <b>${new Set(sp.entries.map(e => e.room)).size} room${new Set(sp.entries.map(e => e.room)).size === 1 ? '' : 's'}</b>: ${[...new Set(sp.entries.map(e => e.room))].map(esc).join(', ')}.` : sp.unknownTeams.length ? `<b>None of the team numbers in this paste are in ${esc(this.state.tournament.name)}</b> (for example ${sp.unknownTeams.slice(0, 3).join(', ')}). Is this the right tournament's schedule?` : 'No teams found. The paste needs a Team # column, a room column and a time column, like the sample above.'}
          ${sp.problems.length ? `<ul>${sp.problems.slice(0, 8).map(m => `<li>${esc(m)}</li>`).join('')}${sp.problems.length > 8 ? `<li>…and ${sp.problems.length - 8} more</li>` : ''}</ul>` : ''}</div>
        ${sp.entries.length ? `<label><input type="checkbox" id="sched-replace" ${this.sched.replace ? 'checked' : ''}> Take teams that aren't in this paste out of their rooms</label>
          <div class="row"><button data-sched="apply">Apply schedule</button><button class="secondary" data-sched="clear">Clear</button></div>` : ''}` : '';
      return `<div class="card"><h2>Judging rooms</h2>${summary}${rooms.size && unassigned ? `<p class="notice warn">${unassigned} team${unassigned === 1 ? ' is' : 's are'} not in a room yet.</p>` : ''}
          <p class="muted">Judges sign in with the judge PIN and pick their room. They see only that room's teams, without rankings. <b>Open</b> shows a room exactly as its judges see it.</p></div>
        <details class="card" id="sched-panel" ${this.sched.open || !rooms.size ? 'open' : ''}><summary><b>Paste the judging schedule</b></summary>
          <p>Select the schedule in your spreadsheet (Excel or Google Sheets), copy it, and paste it below. One row per team works best, for example:</p>
          ${this.scheduleSample()}
          <p class="muted">Columns can be in any order, a header row is fine, and other columns (team name, division) are ignored. Times can be written 9:00, 9:00 AM or 0900. A grid also works: room names across the top, times down the left side, team numbers in the cells.</p>
          <textarea id="sched-text" rows="6" placeholder="Paste the schedule here">${esc(this.sched.text)}</textarea>${preview}</details>
        <div class="grid-wrap"><table class="grid"><thead><tr>${heading('number', 'Team #')}${heading('name', 'Team Name', 'name')}${multi ? heading('division', 'Division') : ''}${heading('room', 'Judging room', 'name')}${heading('slot', 'Time')}</tr></thead><tbody>
        ${teams.map(t => `<tr><td class="num">${t.number}</td><td class="name">${esc(t.name)}</td>${multi ? `<td>${esc(t.division.replace('D', 'Division '))}</td>` : ''}
          <td class="name"><input class="cell text room-in" id="room-${t.number}" data-sched-team="${t.number}" value="${esc(t.room)}" list="room-names" maxlength="40" autocomplete="off" aria-label="Team ${t.number} judging room"></td>
          <td><input class="cell wide" id="slot-${t.number}" data-sched-team="${t.number}" value="${esc(t.slot)}" maxlength="20" autocomplete="off" inputmode="text" aria-label="Team ${t.number} judging time"></td></tr>`).join('')}
        </tbody></table></div><datalist id="room-names">${[...rooms.keys()].map(r => `<option value="${esc(r)}">`).join('')}</datalist>
        <p class="muted">Changes save when you leave the box. Judges in a room see changes within a few seconds.</p>`;
    }
    /** A small example schedule using this tournament's own teams. */
    scheduleSample() {
      const teams = [...this.state.teams].sort((a, b) => a.number - b.number).slice(0, 4);
      const rows = teams.map((t, i) => `<tr><td>${t.number}</td><td>${esc(t.name)}</td><td>Room ${(i % 2) + 1}</td><td>${9 + Math.floor(i / 2)}:00</td></tr>`).join('');
      return `<table class="plain sample"><tr><th>Team #</th><th>Team Name</th><th>Judging Room</th><th>Time</th></tr>${rows}<tr><td colspan="4" class="muted">…one row for every team</td></tr></table>`;
    }
    schedText(text) {
      this.sched.text = text;
      this.sched.open = true;
      this.sched.result = text.trim() ? SheetPaste.parseSchedule(text, this.state.teams.map(t => t.number)) : null;
    }
    async schedApply(button) {
      button.disabled = true;
      try {
        await api('PUT', `/api/t/${this.slug}/schedule`, { entries: this.sched.result.entries, replace: this.sched.replace });
        toast(`Schedule applied: ${this.sched.result.entries.length} teams.`);
        this.sched = { text: '', replace: true };
        await this.reloadState();
        this.render(true);
      } catch (e) { toast(offlineError(e) ? 'Setting the schedule needs a connection.' : e.message, true); button.disabled = false; }
    }
    async saveSlot(number) {
      const team = this.state.teams.find(t => t.number === number);
      const room = $('#room-' + number).value.trim(), slot = $('#slot-' + number).value.trim();
      if (room === team.room && slot === team.slot) return;
      try {
        await api('PUT', `/api/t/${this.slug}/schedule`, { entries: [{ team: number, room, slot }] });
        team.room = room; team.slot = slot;
        this.render(true);
      } catch (e) { toast(offlineError(e) ? 'Setting the schedule needs a connection.' : e.message, true); }
    }
    openAddTeam() {
      if (session.role !== 'admin' || $('#add-team-dialog')) return;
      const previousFocus = document.activeElement;
      const dialog = document.createElement('dialog');
      dialog.id = 'add-team-dialog';
      dialog.className = 'management-dialog';
      dialog.setAttribute('aria-labelledby', 'add-team-title');
      const divisions = [...new Set([...this.divisionList, ...(this.state.tournament.config.INFO.ojs_files || []).map(f => f.division || '')])].sort();
      dialog.innerHTML = `<form><h2 id="add-team-title">Add team</h2><p>New teams start with blank scores.</p>
        <label for="add-number">Team number</label><input id="add-number" type="number" min="1" step="1" required inputmode="numeric">
        <label for="add-name">Team name</label><input id="add-name" type="text" maxlength="120" required>
        <label for="add-division">Division</label><select id="add-division">${divisions.map(d => `<option value="${esc(d)}" ${d === this.division ? 'selected' : ''}>${d ? 'Division ' + esc(d.slice(1)) : 'Tournament'}</option>`).join('')}</select>
        <details><summary>Coach and judging assignment (optional)</summary>
          <label for="add-coach">Coach</label><input id="add-coach" type="text" maxlength="120">
          <label for="add-room">Judging room</label><input id="add-room" type="text" maxlength="40">
          <label for="add-slot">Judging time</label><input id="add-slot" type="text" maxlength="20" placeholder="9:30 AM">
          <label for="add-pod">Pod</label><input id="add-pod" type="number" min="1" step="1" inputmode="numeric">
        </details><p class="error" role="alert" data-add-error></p><div class="row"><button type="submit">Add team</button><button type="button" class="secondary" data-add-cancel>Cancel</button></div></form>`;
      document.body.append(dialog);
      const cleanup = () => { if (dialog.isConnected) { dialog.remove(); previousFocus?.focus(); } };
      dialog.addEventListener('close', cleanup, { once: true });
      dialog.querySelector('[data-add-cancel]').onclick = () => { dialog.close(); cleanup(); };
      dialog.querySelector('form').onsubmit = async ev => {
        ev.preventDefault();
        const submit = dialog.querySelector('[type=submit]');
        submit.disabled = true;
        const body = { number: Number($('#add-number').value), name: $('#add-name').value.trim(), division: $('#add-division').value, coach: $('#add-coach').value.trim(), room: $('#add-room').value.trim(), slot: $('#add-slot').value.trim(), pod: $('#add-pod').value ? Number($('#add-pod').value) : null };
        try {
          await api('POST', `/api/t/${this.slug}/teams`, body);
          dialog.close();
          cleanup();
          this.division = body.division;
          await this.reloadState();
          this.render(true);
          toast(`Added team ${body.number}. Connected devices will update automatically.`);
        } catch (e) { dialog.querySelector('[data-add-error]').textContent = offlineError(e) ? 'Adding a team needs a connection. Reconnect and try again.' : e.message; submit.disabled = false; }
      };
      dialog.showModal();
      $('#add-number').focus();
    }
    tab_maestro() {
      const cfg = this.state.tournament.config;
      const cards = cfg.AWARDS.filter(a => a.ID !== 'ADV').map(a => {
        const scopes = cfg.INFO.using_divisions && a.DivAwd ? [['D1_count', 'Division 1'], ['D2_count', 'Division 2']] : [['TournCount', 'Tournament-wide']];
        return `<details class="card award-editor" data-award-id="${esc(a.ID)}"><summary><b>${esc(a.Name || a.ID)}</b><span class="muted">${scopes.map(([k, label]) => `${label}: ${a[k] || 0}`).join(' / ')}</span></summary>
          <div class="allocation-counts">${scopes.map(([k, label]) => `<label>${label}<input type="number" min="0" max="400" step="1" required inputmode="numeric" data-award-count="${k}" value="${a[k] || 0}"></label>`).join('')}</div>
          ${a.ID === 'P_AWD_RG' ? '<p class="muted">Recipients are calculated from robot game rankings.</p>' : `<details><summary>Place labels</summary><p class="muted">One label per line, first place first. Add a label for each additional place. Assigned labels cannot be removed or renamed.</p><textarea rows="4" data-award-labels aria-label="${esc(a.Name || a.ID)} place labels">${esc((a.Labels || []).join('\n'))}</textarea></details>`}</details>`;
      }).join('');
      return `<div class="card"><h1>Maestro setup</h1><p>Manage ${esc(this.state.tournament.name)} directly. Changes reach connected OJS devices automatically and require finalizing the ceremony again.</p><a href="#/t/${encodeURIComponent(this.slug)}/teams">Manage teams${session.role === 'admin' ? ' and add a team' : ''}</a></div>
        <form id="award-setup" data-meta-rev="${this.state.meta_rev}"><h2>Award allocations</h2><p class="muted">Open an award to change its counts. Existing scores and award recipients are kept. Saving needs a connection.</p><div class="row setup-actions"><button type="submit">Save award allocations</button><button type="button" class="secondary" data-reload-setup>Discard edits and reload</button><span id="setup-status" role="status"></span></div>${cards}</form>`;
    }
    async saveAwardSetup(form) {
      const button = form.querySelector('[type=submit]');
      button.disabled = true;
      const body = {
        source_meta_rev: Number(form.dataset.metaRev),
        awards: [...form.querySelectorAll('[data-award-id]')].map(card => {
          const labels = card.querySelector('[data-award-labels]');
          return { id: card.dataset.awardId, counts: Object.fromEntries([...card.querySelectorAll('[data-award-count]')].map(input => [input.dataset.awardCount, Number(input.value)])), ...(labels ? { labels: labels.value.trim() ? labels.value.trim().split(/\r?\n/) : [] } : {}) };
        }),
      };
      try {
        await api('PUT', `/api/t/${this.slug}/awards`, body);
        await this.reloadState();
        this.render(true);
        toast('Award allocations saved. Connected devices will update automatically.');
      } catch (e) {
        form.querySelector('#setup-status').textContent = offlineError(e) ? 'Saving award allocations needs a connection. Your edits are still here; reconnect and try again.' : e.message;
        button.disabled = false;
      }
    }
    teamHasData(number) {
      return Object.entries(this.merged().cells).some(([key, value]) => key.startsWith(number + '|') && value !== null && value !== undefined && value !== '');
    }
    openDeleteTeam(number) {
      if (session.role !== 'admin' || $('#delete-team-dialog')) return;
      const team = this.state.teams.find(t => t.number === number);
      if (!team) return;
      if (this.teamHasData(number) || [...this.pending.values()].some(p => p.team === number)) {
        toast('Only teams with no entered data or pending edits can be deleted.', true); return;
      }
      const previousFocus = document.activeElement;
      const dialog = document.createElement('dialog');
      dialog.id = 'delete-team-dialog';
      dialog.className = 'management-dialog';
      dialog.setAttribute('aria-labelledby', 'delete-team-title');
      dialog.innerHTML = `<form><h2 id="delete-team-title">Delete team ${number}?</h2><p><b>${esc(team.name)}</b> will be removed from ${esc(this.state.tournament.name)}, including its roster and judging assignment. Other teams and their data are kept.</p><p>Only a team with no entered data can be deleted. The ceremony will need finalizing again.</p><label for="delete-team-confirm">Type ${number} to confirm</label><input id="delete-team-confirm" type="text" inputmode="numeric" required autocomplete="off" pattern="${number}"><p class="error" role="alert" data-delete-error></p><div class="row"><button type="submit" class="danger">Delete team</button><button type="button" class="secondary" data-delete-cancel>Cancel</button></div></form>`;
      document.body.append(dialog);
      const cleanup = () => { if (dialog.isConnected) { dialog.remove(); previousFocus?.focus(); } };
      dialog.addEventListener('close', cleanup, { once: true });
      dialog.querySelector('[data-delete-cancel]').onclick = () => { dialog.close(); cleanup(); };
      dialog.querySelector('form').onsubmit = async ev => {
        ev.preventDefault();
        if ($('#delete-team-confirm').value !== String(number)) return;
        const button = dialog.querySelector('[type=submit]');
        button.disabled = true;
        let deleted = false;
        try {
          await api('DELETE', `/api/t/${this.slug}/teams/${number}`, { confirm_number: number, entry_version: team.entry_version || 1 });
          deleted = true;
          dialog.close(); cleanup();
          await this.reloadState();
          this.render(true);
          toast(`Deleted team ${number}. Other teams and their data are unchanged.`);
        } catch (e) {
          if (deleted) toast('The team was deleted. Reload the tournament to refresh the roster.', true);
          else if (dialog.isConnected) { dialog.querySelector('[data-delete-error]').textContent = offlineError(e) ? 'Deleting a team needs a connection. Reconnect and try again.' : e.message; button.disabled = false; }
          else toast(e.message, true);
        }
      };
      dialog.showModal();
      $('#delete-team-confirm').focus();
    }
    tab_teams() {
      const admin = session.role === 'admin';
      return `<div class="card row">${admin ? '<button data-add-team>Add team</button>' : ''}<a href="#/t/${encodeURIComponent(this.slug)}/maestro">Edit award allocations</a></div><div class="card"><label><input type="checkbox" id="dual" ${this.state.tournament.dual_emcee ? 'checked' : ''}> Two emcees</label><p class="muted">Alternates shading in the closing ceremony script so two emcees can read it.</p></div>
        <div class="notice good"><b>To rename a team</b>, edit its name below and press Enter (or tap elsewhere). Esc undoes an edit you haven't saved. The new name is used everywhere, including the closing ceremony, and is recorded on the Activity tab.${this.divisionList.length > 1 ? ' Use the division buttons to see the other division\'s teams.' : ''}</div>
        <div class="grid-wrap"><table class="grid"><thead><tr><th>Team #</th><th class="name">Team Name (editable)</th><th class="name">Coach</th><th>Pod</th>${admin ? '<th class="team-actions">Delete</th>' : ''}</tr></thead><tbody>
        ${this.teamRows().map(r => `<tr><td class="num">${r.team.number}</td><td class="name"><input class="cell text" id="rename-${r.team.number}" data-rename="${r.team.number}" value="${esc(r.team.name)}" maxlength="120" autocomplete="off" aria-label="Team ${r.team.number} name"></td><td class="name">${esc(r.team.coach)}</td><td>${r.team.pod ?? ''}</td>${admin ? `<td class="team-actions"><button type="button" class="danger" data-delete-team="${r.team.number}" ${this.teamHasData(r.team.number) ? 'disabled title="This team has entered data and cannot be deleted."' : ''} aria-label="Delete team ${r.team.number}">Delete</button></td>` : ''}</tr>`).join('')}
        </tbody></table></div>${admin ? '<p class="muted">Added teams start with blank scores. Existing scores and assignments are preserved.</p>' : ''}`;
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
    async finalizeCeremony(button) {
      const confirmedMissing = $('#yes')?.value.trim() === 'YES';
      const reviewedMissing = JSON.stringify(this.ceremony?.validation.missing);
      button.disabled = true;
      try {
        await this.flush();
        if (this.pending.size) throw new Error('Wait until all changes have been saved before finalizing.');
        await this.reloadState();
        if (this.pending.size || this.tab !== 'ceremony') throw new Error('Return to Ceremony and check again before finalizing.');
        const result = Toast.processBooks(C.toastBooks(this.state, C.computeAll(this.state)));
        const v = result.validation;
        if (v.errors.length || !result.outputs) throw new Error('The ceremony is not ready. Check and resolve the ceremony report first.');
        if (v.missing.length && (!confirmedMissing || JSON.stringify(v.missing) !== reviewedMissing)) throw new Error('Check the missing awards and type YES to confirm them before finalizing.');
        await api('PUT', `/api/t/${this.slug}/ceremony`, {
          html: result.outputs.script, name: result.names.script,
          source_rev: this.state.rev, source_meta_rev: this.state.meta_rev,
          generation: this.state.tournament.generation,
        });
        this.state.tournament.ceremony_finalized = true;
        this.saveState();
        this.render(true);
        toast('Closing ceremony finalized. The emcee can read it now.');
      } catch (e) { this.render(true); toast(e.message, true); }
    }
    tab_ceremony() {
      let result;
      try { result = Toast.processBooks(C.toastBooks(this.merged(), this.compute())); } catch (e) { result = { validation: { errors: [e.message], warnings: [], missing: [] } }; }
      const v = result.validation;
      this.ceremony = result;
      const ready = !v.errors.length && result.outputs;
      return `<div class="row" style="margin-bottom:1rem"><button class="secondary" data-refresh>Check again</button><span class="muted">Checks use the scores as they are right now.</span></div>
        <div class="notice ${this.state.tournament.ceremony_finalized ? 'good' : 'warn'}">${this.state.tournament.ceremony_finalized ? '<b>Finalized for the emcee.</b> <button class="secondary" data-withdraw-ceremony>Withdraw from emcee</button>' : '<b>The emcee is waiting.</b> Finalize the checked ceremony below to make it available through the emcee PIN.'}<p>Changes to scores, awards, team names, or settings require finalizing again.</p></div>
        ${this.ceremonyReport(v)}
        ${ready ? `<div class="card">${v.missing.length ? `<label for="yes">Type YES to confirm the awards listed above are intentionally not given</label><input type="text" id="yes" autocomplete="off" style="max-width:10rem">` : '<div class="notice good">Everything checks out.</div>'}
          <p class="muted">Tablet reader: pinch or use A- / A+ to resize text. Lock controls before handing the tablet to the emcee. Each tablet keeps its own reading position.</p><div class="row" style="margin-top:1rem"><button data-out="script" class="secondary">Open script viewer</button><button data-out="script" data-download>Download ceremony</button>
          <button data-out="summary" class="secondary">Preview summary</button><button data-out="summary" data-download>Download summary</button><button data-finalize-ceremony>Finalize for emcee</button></div></div>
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
    } else if (b.dataset.out === 'script') {
      OjsReader.open(html, live.slug);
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
