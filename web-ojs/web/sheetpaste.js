/* Pasting from Google Sheets / Excel. Both put a copied range on the clipboard as
   tab-separated text (cells with tabs, newlines or quotes are wrapped in quotes).
   Browser: window.SheetPaste. Node tests: module.exports. */
'use strict';
(function (root) {
  /** Parse clipboard text into rows of cell strings. */
  function parseTsv(text) {
    text = String(text ?? '').replace(/\r\n?/g, '\n');
    const rows = [];
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
      } else if (ch === '"' && cell === '') quoted = true;
      else if (ch === '\t') { row.push(cell); cell = ''; }
      else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  /** A whole number, tolerating "245.0" and surrounding spaces; NaN otherwise. */
  const whole = s => { const t = String(s ?? '').trim().replace(/\.0+$/, ''); return /^\d+$/.test(t) ? Number(t) : NaN; };

  const ROLES = { '': 'Ignore', team: 'Team #', RG1: 'Round 1', RG2: 'Round 2', RG3: 'Round 3', GP1: 'GP 1', GP2: 'GP 2', GP3: 'GP 3' };

  /** Guess which pasted column is which, from a header row if there is one, else from the values. */
  function guessRoles(rows, teamNumbers) {
    const teams = new Set(teamNumbers), width = Math.max(0, ...rows.map(r => r.length));
    const first = rows[0] || [];
    const header = first.some(c => String(c).trim() && Number.isNaN(whole(c))) && !first.some(c => teams.has(whole(c)));
    const body = header ? rows.slice(1) : rows, roles = Array(width).fill('');
    if (header) first.forEach((raw, c) => {
      const h = String(raw);
      let m;
      if (/gracious|\bgp\b/i.test(h) && (m = /([123])/.exec(h))) roles[c] = 'GP' + m[1];
      else if ((m = /(?:round|match|run|game|score|rg|r)\s*#?\s*([123])\b/i.exec(h)) || (m = /^\s*([123])\s*$/.exec(h))) roles[c] = 'RG' + m[1];
      else if ((/team/i.test(h) && !/name/i.test(h)) || /^\s*(#|no\.?|num(ber)?)\s*$/i.test(h)) roles[c] = 'team';
    });
    const seen = new Set();
    roles.forEach((r, c) => { if (r && seen.has(r)) roles[c] = ''; else if (r) seen.add(r); });
    if (!roles.includes('team')) {
      let best = -1, most = 0;
      for (let c = 0; c < width; c++) {
        const n = body.filter(r => teams.has(whole(r[c]))).length;
        if (n > most && !roles[c]) { best = c; most = n; }
      }
      if (best >= 0) roles[best] = 'team';
    }
    if (!roles.some(r => r.startsWith('RG'))) {
      // No headers to go on: the first three all-number columns after the team number are rounds 1-3.
      let round = 1;
      for (let c = roles.indexOf('team') + 1; c > 0 && c < width && round <= 3; c++) {
        if (roles[c]) continue;
        const values = body.map(r => String(r[c] ?? '').trim()).filter(Boolean);
        if (values.length && values.every(v => !Number.isNaN(whole(v)))) roles[c] = 'RG' + round++;
      }
    }
    return { header, roles };
  }

  /** Work out what applying the paste would change.
      teams: Map(number -> {name, division}); current(team, field) -> stored value or null;
      check(field, raw, team) -> {ok, value, msg}. */
  function plan(rows, header, roles, teams, current, check) {
    const out = { rows: [], changes: [], counts: { new: 0, change: 0, same: 0, invalid: 0, unknown: 0, duplicate: 0 } };
    const tc = roles.indexOf('team');
    if (tc < 0) return { ...out, error: 'Choose which column holds the team number.' };
    const seen = new Set();
    for (const r of header ? rows.slice(1) : rows) {
      if (r.every(c => !String(c).trim())) continue;
      const number = whole(r[tc]), team = teams.get(number);
      if (!team) { out.counts.unknown++; out.rows.push({ raw: String(r[tc] ?? '').trim(), unknown: true }); continue; }
      if (seen.has(number)) { out.counts.duplicate++; out.rows.push({ team: number, name: team.name, division: team.division, duplicate: true, cells: {} }); continue; }
      seen.add(number);
      const cells = {};
      roles.forEach((role, c) => {
        if (!role || role === 'team') return;
        const raw = String(r[c] ?? '').trim();
        if (!raw) { cells[role] = { status: 'blank' }; return; } // a blank in the sheet never clears a score
        const res = check(role, raw, number);
        if (!res.ok) { cells[role] = { status: 'invalid', raw, msg: res.msg }; out.counts.invalid++; return; }
        const old = current(number, role) ?? null;
        const status = old === null ? 'new' : old === res.value ? 'same' : 'change';
        out.counts[status]++;
        cells[role] = { status, value: res.value, old };
        if (status !== 'same') out.changes.push({ team: number, field: role, value: res.value, status });
      });
      out.rows.push({ team: number, name: team.name, division: team.division, cells });
    }
    return out;
  }

  const api = { parseTsv, whole, ROLES, guessRoles, plan };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SheetPaste = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
