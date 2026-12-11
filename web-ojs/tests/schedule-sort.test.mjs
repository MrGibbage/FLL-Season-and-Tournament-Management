// Run with: node --test web-ojs/tests/schedule-sort.test.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
// Load the actual Live controller without starting browser routing or polling.
const liveSource = source.slice(source.indexOf('  class Live {'), source.indexOf('  // Ceremony buttons'));
const Live = vm.runInNewContext(liveSource + '\nLive', {
  SheetPaste: require('../web/sheetpaste.js'),
  main: { querySelector: () => ({ focus() {} }) },
});
function controller() {
  const live = Object.create(Live.prototype);
  live.scheduleSort = { key: 'slot', dir: 1 };
  live.state = { teams: [
    { number: 20, name: 'Zulu', division: 'D2', room: 'Room 10', slot: '1:00 PM' },
    { number: 3, name: 'Alpha', division: 'D1', room: 'Room 2', slot: '9:00 AM' },
    { number: 11, name: 'Beta', division: 'D1', room: 'Room 1', slot: '10:00' },
    { number: 7, name: 'Delta', division: 'D2', room: '', slot: '' },
  ] };
  live.render = () => {};
  return live;
}
const numbers = live => Array.from(live.scheduleTeams(), t => t.number);
function tap(live, key) {
  live.onClick({ target: { closest: selector => selector === '[data-schedule-sort]' ? { dataset: { scheduleSort: key } } : null } });
}
test('default time order is chronological and leaves original roster untouched', () => {
  const live = controller();
  assert.deepEqual(numbers(live), [3, 11, 20, 7]);
  assert.deepEqual(live.state.teams.map(t => t.number), [20, 3, 11, 7]);
  tap(live, 'slot');
  assert.deepEqual(numbers(live), [20, 11, 3, 7]);
});
test('every schedule heading sorts and toggles independently of rankings', () => {
  for (const [key, expected, descending] of [
    ['number', [3, 7, 11, 20], [20, 11, 7, 3]], ['name', [3, 11, 7, 20], [20, 7, 11, 3]],
    ['division', [3, 11, 7, 20], [7, 20, 3, 11]], ['room', [7, 11, 3, 20], [20, 3, 11, 7]],
  ]) {
    const live = controller();
    live.sort = { key: 'champRank', dir: -1 };
    tap(live, key);
    assert.deepEqual(numbers(live), expected, key);
    tap(live, key);
    assert.equal(live.scheduleSort.dir, -1);
    assert.deepEqual(live.sort, { key: 'champRank', dir: -1 });
    assert.deepEqual(numbers(live), descending, key + ' descending');
  }
});
