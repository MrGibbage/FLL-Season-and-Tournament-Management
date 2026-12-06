// node --test web-ojs/tests/sheetpaste.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('../web/sheetpaste.js');

const teams = new Map([[101, { name: 'Alpha', division: 'D1' }], [202, { name: 'Bravo', division: 'D2' }], [303, { name: 'Charlie', division: 'D1' }]]);
const check = (field, raw) => {
  const n = S.whole(raw);
  if (field.startsWith('GP')) return [0, 2, 3, 4].includes(n) ? { ok: true, value: n } : { ok: false, msg: 'GP' };
  return n <= 530 ? { ok: true, value: n } : { ok: false, msg: 'range' };
};

test('parses Google Sheets clipboard text, including quoted cells', () => {
  assert.deepEqual(S.parseTsv('a\tb\r\n1\t2\n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(S.parseTsv('"x\ty"\t"say ""hi"""\n"two\nlines"\t3'), [['x\ty', 'say "hi"'], ['two\nlines', '3']]);
  assert.deepEqual(S.parseTsv('245'), [['245']]);
});

test('reads headers, in any column order, with extra columns', () => {
  const rows = S.parseTsv('Team Name\tTeam #\tMatch 1\tMatch 2\tMatch 3\tGP 1\tTable\nAlpha\t101\t200\t215.0\t\t3\tA');
  const { header, roles } = S.guessRoles(rows, [...teams.keys()]);
  assert.equal(header, true);
  assert.deepEqual(roles, ['', 'team', 'RG1', 'RG2', 'RG3', 'GP1', '']);
});

test('without headers, finds the team column and the next three number columns', () => {
  const rows = S.parseTsv('Alpha\t101\t200\t210\t190\nBravo\t202\t100\t\t120');
  const { header, roles } = S.guessRoles(rows, [...teams.keys()]);
  assert.equal(header, false);
  assert.deepEqual(roles, ['', 'team', 'RG1', 'RG2', 'RG3']);
});

test('plans new, changed, unchanged, invalid and unknown entries; blanks never clear', () => {
  const rows = S.parseTsv('Team\tR1\tR2\tR3\n101\t200\t\t999\n202\t150\t160\t170\n404\t1\t2\t3\n101\t5\t5\t5');
  const current = (team, field) => ({ '202|RG1': 150, '202|RG2': 100, '101|RG2': 77 })[team + '|' + field] ?? null;
  const p = S.plan(rows, true, ['team', 'RG1', 'RG2', 'RG3'], teams, current, check);
  assert.deepEqual(p.counts, { new: 2, change: 1, same: 1, invalid: 1, unknown: 1, duplicate: 1 });
  assert.deepEqual(p.changes, [
    { team: 101, field: 'RG1', value: 200, status: 'new' },
    { team: 202, field: 'RG2', value: 160, status: 'change' },
    { team: 202, field: 'RG3', value: 170, status: 'new' },
  ]);
  assert.equal(p.rows[0].cells.RG2.status, 'blank');
});

test('reports a missing team column', () => {
  assert.match(S.plan([['1', '2']], false, ['RG1', 'RG2'], teams, () => null, check).error, /team number/);
});

test('recognizes OJS-style and short headers', () => {
  const rows = S.parseTsv('Team #\tRobot Game 1 Score\tRobot Game 2 Score\tRobot Game 3 Score\tHighest\n101\t1\t2\t3\t3');
  assert.deepEqual(S.guessRoles(rows, [...teams.keys()]).roles, ['team', 'RG1', 'RG2', 'RG3', '']);
  const short = S.parseTsv('#\t1\t2\t3\n101\t5\t6\t7');
  assert.deepEqual(S.guessRoles(short, [...teams.keys()]).roles, ['team', 'RG1', 'RG2', 'RG3']);
});

test('reads a judging schedule with one row per team, columns in any order', () => {
  const text = 'Time\tTeam #\tTeam Name\tRoom\n9:00\t101\tAlpha\tRoom 3A\n9:30\t303\tCharlie\tRoom 3A\n9:00\t202\tBravo\tRoom 1\n10:00\t999\tNobody\tRoom 1\n9:45\t101\tAlpha\tRoom 1\n';
  const r = S.parseSchedule(text, [...teams.keys()]);
  assert.equal(r.layout, 'rows');
  assert.deepEqual(r.entries, [{ team: 101, room: 'Room 3A', slot: '9:00' }, { team: 303, room: 'Room 3A', slot: '9:30' }, { team: 202, room: 'Room 1', slot: '9:00' }]);
  assert.deepEqual(r.problems, ['Row 5: team 999 is not in this tournament', 'Row 6: team 101 is listed more than once']);
});

test('reads a judging schedule laid out as a grid of rooms and times', () => {
  const text = 'Time\tRoom 1\tRoom 2\n9:00 AM\t101 Alpha\t202\n9:40 AM\t303\t\n';
  const r = S.parseSchedule(text, [...teams.keys()]);
  assert.equal(r.layout, 'grid');
  assert.deepEqual(r.entries, [{ team: 101, room: 'Room 1', slot: '9:00 AM' }, { team: 202, room: 'Room 2', slot: '9:00 AM' }, { team: 303, room: 'Room 1', slot: '9:40 AM' }]);
  assert.deepEqual(r.problems, []);
});

test('sorts schedule times through the afternoon', () => {
  const order = ['1:10', '9:00', '12:40', '10:10 AM', '2:00 PM', '', '15:30', '12:15 PM', '8:45'].sort((a, b) => S.timeKey(a) - S.timeKey(b));
  assert.deepEqual(order, ['8:45', '9:00', '10:10 AM', '12:15 PM', '12:40', '1:10', '2:00 PM', '15:30', '']);
});

// The 2026-12-06 Henrico_Freeman schedule, which read as "no teams" before: 24-hour times, and
// copies that arrived as a drawn table or with the tabs turned into spaces.
const freeman = [[25749, 'Incredi-Kids', 1, 'Room 1', '0900'], [54506, "Le'Glow", 1, 'Room 1', '1000'], [76422, 'Too Hot to Handle', 1, 'Room 2', '1000'],
  [46108, 'Night Owls', 2, 'Room 3', '1000'], [65235, 'Ratcliffe Rams', 1, 'Room 1', '1230'], [76479, 'Robo Titans', 2, 'Room 3', '1430']];
const fNumbers = freeman.map(r => r[0]);
const fHeader = ['Team #', 'Team Name', 'Division', 'Judging Room', 'Time'];
const fWant = freeman.map(([team, , , room, t]) => ({ team, room, slot: `${Number(t.slice(0, 2))}:${t.slice(2)}` }));
const expand = line => line.split('\t').reduce((s, c, i, a) => s + c + (i < a.length - 1 ? ' '.repeat(8 - ((s + c).length % 8)) : ''), '');

test('reads 24-hour times written without a colon', () => {
  const text = [fHeader, ...freeman].map(r => r.join('\t')).join('\n');
  assert.deepEqual(S.parseSchedule(text, fNumbers).entries, fWant);
});

test('reads a schedule whose tabs became spaces, even where a gap is a single space', () => {
  const text = [fHeader, ...freeman].map(r => expand(r.join('\t'))).join('\n');
  assert.ok(text.includes("Le'Glow 1"), 'the test needs the single-space gap');
  const r = S.parseSchedule(text, fNumbers);
  assert.deepEqual(r.entries, fWant);
  assert.deepEqual(r.problems, []);
});

test('reads a drawn table and a Markdown table', () => {
  const w = [8, 22, 10, 14, 6], cell = c => c.map((x, i) => (' ' + x).padEnd(w[i])).join('│');
  const rule = (l, m, r) => l + w.map(n => '─'.repeat(n)).join(m) + r;
  const drawn = [rule('┌', '┬', '┐'), '│' + cell(fHeader) + '│', ...freeman.flatMap(r => [rule('├', '┼', '┤'), '│' + cell(r) + '│']), rule('└', '┴', '┘')].join('\n');
  assert.deepEqual(S.parseSchedule(drawn, fNumbers).entries, fWant);
  const md = ['| ' + fHeader.join(' | ') + ' |', '|---|---|---|---|---|', ...freeman.map(r => '| ' + r.join(' | ') + ' |')].join('\n');
  assert.deepEqual(S.parseSchedule(md, fNumbers).entries, fWant);
});

test('a schedule for a different tournament is reported as such', () => {
  const text = [fHeader, ...freeman].map(r => r.join('\t')).join('\n');
  const r = S.parseSchedule(text, [101, 202, 303]);
  assert.deepEqual(r.entries, []);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.unknownTeams, fNumbers);
});
