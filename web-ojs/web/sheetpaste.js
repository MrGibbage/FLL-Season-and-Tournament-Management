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

  const TIME = /^\d{1,2}[:.]\d{2}(\s*[ap]\.?m\.?)?$/i;
  /** A judging schedule pasted from a spreadsheet. Two layouts are understood:
      one row per team (room, time and team # columns in any order, header row optional), or
      a grid with room names across the top, times down the side and team numbers in the cells.
      Returns { layout, entries: [{ team, room, slot }], problems: [message] }. */
  function parseSchedule(text, teamNumbers) {
    const known = new Set(teamNumbers);
    const rows = parseTsv(text).map(r => r.map(c => String(c ?? '').trim())).filter(r => r.some(Boolean));
    const lead = c => { const m = /^#?\s*(\d{1,6})\b/.exec(c); return m ? Number(m[1]) : null; };
    const numeric = c => /^#?\s*\d+$/.test(c);
    const width = Math.max(0, ...rows.map(r => r.length));
    const cols = [...Array(width).keys()];
    const col = j => rows.map(r => r[j] ?? '');
    const share = (j, test) => { const f = col(j).filter(Boolean); return f.length ? f.filter(test).length / f.length : 0; };
    const entries = [], problems = [], seen = new Set();
    const add = (team, room, slot, where) => {
      if (!known.has(team)) { problems.push(`${where}: team ${team} is not in this tournament`); return; }
      if (seen.has(team)) { problems.push(`${where}: team ${team} is listed more than once`); return; }
      if (!room) { problems.push(`${where}: team ${team} has no room`); return; }
      seen.add(team);
      entries.push({ team, room, slot });
    };
    // Team numbers in more than one column means a grid; in exactly one, that column is Team #.
    const teamCols = cols.filter(j => share(j, c => known.has(lead(c))) >= 0.5);
    const teamCol = teamCols.length === 1 ? teamCols[0] : undefined;
    if (teamCol !== undefined) {
      const others = cols.filter(j => j !== teamCol);
      const timeCol = others.find(j => share(j, c => TIME.test(c)) >= 0.5);
      // Of the remaining text columns, rooms repeat down theirs; team names do not.
      const distinct = j => new Set(col(j).filter(Boolean)).size;
      const roomCol = others.filter(j => j !== timeCol && share(j, c => !numeric(c)) >= 0.5).sort((a, b) => distinct(a) - distinct(b))[0];
      rows.forEach((r, i) => {
        const cell = r[teamCol] ?? '';
        if (!numeric(cell)) return; // a header row
        add(lead(cell), roomCol === undefined ? '' : r[roomCol] ?? '', timeCol === undefined ? '' : r[timeCol] ?? '', `Row ${i + 1}`);
      });
      return { layout: 'rows', entries, problems };
    }
    const header = rows[0] || [];
    rows.slice(1).forEach((r, i) => {
      const t = r.findIndex(c => TIME.test(c));
      r.forEach((c, j) => {
        if (j === t || !c) return;
        const team = lead(c);
        if (team !== null) add(team, header[j] || '', t >= 0 ? r[t] : '', `Row ${i + 2}`);
      });
    });
    return { layout: 'grid', entries, problems };
  }

  /** Minutes after midnight for sorting schedule times. 24-hour times are taken as written;
      without am/pm, 1:00-6:59 are afternoon (judging runs through the day, not the night). */
  function timeKey(slot) {
    const m = /(\d{1,2})[:.](\d{2})\s*([ap])?/i.exec(String(slot ?? ''));
    if (!m) return Infinity;
    let h = Number(m[1]);
    if (m[3]) h = (h % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0);
    else if (h >= 1 && h < 7) h += 12;
    return h * 60 + Number(m[2]);
  }

  const api = { parseTsv, whole, ROLES, guessRoles, plan, parseSchedule, timeKey };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SheetPaste = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
