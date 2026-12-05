/* Web OJS calculations. Mirrors the OJS workbook formulas; see docs/ojs-map.md.
   Loaded in the browser (window.OjsCalc) and in Node tests (module.exports). */
'use strict';
(function (root) {
  const IP = ['Identify - Define', 'Identify - Research (CV)', 'Design - Plan', 'Design - Teamwork (CV)', 'Create - Innovation (CV)', 'Create - Model', 'Iterate - Sharing', 'Iterate - Improvement', 'Communicate - Impact (CV)', 'Communicate - Fun (CV)'];
  const RD = ['Identify - Strategy', 'Identify - Research (CV)', 'Design - Ideas (CV)', 'Design - Building/Coding', 'Create - Attachments', 'Create - Code/ Sensors', 'Iterate - Testing', 'Iterate - Improvements (CV)', 'Communicate - Impact (CV)', 'Communicate - Fun (CV)'];
  const ROUNDS = [1, 2, 3];
  const ADVANCE = ['Yes', 'No', 'Alt'];

  // Excel treats a blank input as 0 in these formulas.
  const num = v => (v === null || v === undefined || v === '' ? 0 : Number(v));
  const sum = xs => xs.reduce((s, x) => s + num(x), 0);
  // RANK.EQ: ties share the best rank. Descending unless ascending is set.
  const ranks = (values, ascending = false) => values.map(v => 1 + values.filter(x => (ascending ? x < v : x > v)).length);
  const blank = v => v === null || v === undefined || v === '';

  // Best score, with second and third best as tiebreakers (OJS column I).
  function robotMax(scores) {
    const s = scores.map(num).sort((a, b) => b - a);
    return s[0] + 0.0001 * s[1] + 0.0000001 * s[2];
  }
  function geomean(values) {
    if (values.some(v => !(v > 0))) return 0; // GEOMEAN errors on 0; the OJS shows 0.
    return Math.exp(values.reduce((s, v) => s + Math.log(v), 0) / values.length);
  }

  /** Compute one division. get(teamNumber, field) returns the stored input or null. */
  function computeDivision(teams, get) {
    const rows = teams.map(t => {
      const ip = IP.map((_, i) => get(t.number, 'IP' + i));
      const rd = RD.map((_, i) => get(t.number, 'RD' + i));
      const gp = ROUNDS.map(r => get(t.number, 'GP' + r));
      const rg = ROUNDS.map(r => get(t.number, 'RG' + r));
      const cvParts = [...IP.flatMap((h, i) => (h.includes('(CV)') ? [ip[i]] : [])), ...RD.flatMap((h, i) => (h.includes('(CV)') ? [rd[i]] : []))];
      const gpTotal = sum(gp);
      return {
        team: t, ip, rd, gp, rg,
        ipScore: sum(ip), rdScore: sum(rd), gpTotal, cvScore: sum(cvParts) + gpTotal,
        rgMax: robotMax(rg), rgBest: Math.max(...rg.map(num)),
        missing: {
          ip: ip.filter(blank).length, rd: rd.filter(blank).length,
          gp: gp.filter(blank).length, rg: rg.filter(blank).length,
        },
        award: get(t.number, 'AWARD') || '', advance: get(t.number, 'ADV') || '', note: get(t.number, 'NOTE') || '',
      };
    });
    const set = (key, values) => rows.forEach((r, i) => { r[key] = values[i]; });
    set('rgRank', ranks(rows.map(r => r.rgMax)));
    set('ipRank', ranks(rows.map(r => r.ipScore)));
    set('rdRank', ranks(rows.map(r => r.rdScore)));
    set('cvRank', ranks(rows.map(r => r.cvScore)));
    set('champScore', rows.map(r => r.rgRank + r.cvRank + r.ipRank + r.rdRank));
    set('champRank', ranks(rows.map(r => r.champScore), true));
    // Info-only overall score. The workbook's own ranking column is broken (docs/ojs-map.md).
    set('geoScore', rows.map(r => geomean([r.rgMax, r.cvScore, r.ipScore, r.rdScore])));
    set('geoRank', ranks(rows.map(r => r.geoScore)));
    return rows;
  }

  /** Divisions present, in order: ['D1','D2'] or ['']. */
  function divisions(teams) {
    return [...new Set(teams.map(t => t.division || ''))].sort();
  }

  /** The award labels the dropdown offers for one division (AwardListDropdowns). */
  function awardLabels(config, division) {
    const info = config.INFO, out = [];
    for (const a of config.AWARDS) {
      if (a.ID === 'P_AWD_RG' || a.ID === 'ADV') continue; // Robot Game goes by rank; advancement is its own column.
      const count = info.using_divisions && a.DivAwd ? a[division + '_count'] || 0 : a.TournCount || 0;
      out.push(...(a.Labels || []).slice(0, count));
    }
    return out;
  }

  function advancingCount(config, division) {
    const info = config.INFO;
    return info.using_divisions ? info['advancing_count_' + division.toLowerCase()] : info.advancing_count;
  }

  /** Average scores per pod (the Pod Analysis sheet). */
  function podAnalysis(rows) {
    const pods = new Map();
    for (const r of rows) {
      const p = r.team.pod ?? 0;
      if (!pods.has(p)) pods.set(p, []);
      pods.get(p).push(r);
    }
    const avg = (rs, k) => rs.reduce((s, r) => s + r[k], 0) / rs.length;
    return [...pods.entries()].sort((a, b) => a[0] - b[0]).map(([pod, rs]) => ({
      pod, teams: rs.length, champ: avg(rs, 'champScore'), ip: avg(rs, 'ipScore'), rd: avg(rs, 'rdScore'), cv: avg(rs, 'cvScore'),
    }));
  }

  /* Build in-memory "workbooks" in the shape browser-TOAST's engine reads, so its
     validation and ceremony rendering run unchanged on web OJS data. */
  function toastBooks(state, computed) {
    const cfg = state.tournament.config;
    const table = (sheet, headers, rows) => ({ sheet, ref: 'A1:' + 'Z' + (rows.length + 1), headers, rows });
    return computed.map(({ division, rows }) => {
      const file = (cfg.INFO.ojs_files.find(f => (f.division || '') === division) || cfg.INFO.ojs_files[0]).filename;
      const rgCols = ROUNDS.map(r => `Robot Game ${r} Score`), gpCols = ROUNDS.map(r => `Gracious Professionalism ${r}`);
      const val = v => (blank(v) ? null : v);
      return {
        name: file,
        embedded: { division, identity: JSON.stringify([String(cfg.INFO.season_year), cfg.INFO.tournament_short_name]), config: cfg },
        sheets: { 'Team and Program Information': { cells: { F2: !!state.tournament.dual_emcee } } },
        tables: {
          OfficialTeamList: table('Team and Program Information', ['Team #', 'Team Name', 'Coach Name', 'Pod Number'], rows.map(r => [r.team.number, r.team.name, r.team.coach, r.team.pod])),
          TournamentData: table('Results and Rankings', ['Team #', 'Team Name', 'Award', 'Advance?', 'Max Robot Game Score', 'Robot Game Rank', 'Core Values Rank', 'Innovation Project Rank', 'Robot Design Rank', "Champion's Score", "Champion's Rank"],
            rows.map(r => [r.team.number, r.team.name, r.award || null, r.advance || null, r.rgMax, r.rgRank, r.cvRank, r.ipRank, r.rdRank, r.champScore, r.champRank])),
          RobotGameScores: table('Robot Game Scores', ['Team #', ...rgCols], rows.map(r => [r.team.number, ...r.rg.map(val)])),
          InnovationProjectResults: table('Innovation Project Input', ['Team #', 'Team Name', ...IP, 'Innovation Project Score', 'Innovation Project Rank'], rows.map(r => [r.team.number, r.team.name, ...r.ip.map(val), r.ipScore, r.ipRank])),
          RobotDesignResults: table('Robot Design Input', ['Team #', 'Team Name', ...RD, 'Robot Design Score', 'Robot Design Rank'], rows.map(r => [r.team.number, r.team.name, ...r.rd.map(val), r.rdScore, r.rdRank])),
          CoreValuesResults: table('Core Values Input', ['Team #', ...gpCols, 'Gracious Professionalism Total', 'Gracious Professionalism Score', 'Core Values Score', 'Core Values Rank'], rows.map(r => [r.team.number, ...r.gp.map(val), r.gpTotal, r.gpTotal, r.cvScore, r.cvRank])),
        },
      };
    });
  }

  /** Compute every division of a tournament state from the server. */
  function computeAll(state) {
    const get = (team, field) => state.cells[team + '|' + field] ?? null;
    const files = state.tournament.config?.INFO?.ojs_files;
    const list = files?.length ? files.map(f => f.division || '').sort() : divisions(state.teams);
    return list.map(division => ({
      division,
      rows: computeDivision(state.teams.filter(t => (t.division || '') === division), get),
    }));
  }

  const api = { IP, RD, ROUNDS, ADVANCE, ranks, robotMax, geomean, computeDivision, computeAll, divisions, awardLabels, advancingCount, podAnalysis, toastBooks };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OjsCalc = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
