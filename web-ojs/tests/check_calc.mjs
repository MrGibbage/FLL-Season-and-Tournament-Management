// Compare web OJS calculations with Excel's saved values, then run browser-TOAST's
// validation on the synthesized books. Usage: node check_calc.mjs fixture.json
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const calc = require(path.join(here, '../web/calc.js'));
const fixture = JSON.parse(readFileSync(process.argv[2], 'utf8'));

const context = { window: {}, performance, structuredClone, console };
vm.createContext(context);
vm.runInContext(readFileSync(path.join(here, '../../browser-toast/core.js'), 'utf8'), context);
const Toast = context.window.Toast;

const mismatches = [];
const close = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
const computed = calc.computeAll(fixture.state);
for (const { division, rows } of computed) {
  for (const r of rows) {
    const expected = fixture.excel[division][r.team.number];
    for (const [key, want] of Object.entries(expected)) {
      if (!close(r[key], want)) mismatches.push({ division, team: r.team.number, key, web: r[key], excel: want });
    }
  }
}
const validation = Toast.validate(calc.toastBooks(fixture.state, computed), structuredClone(fixture.state.tournament.config));
console.log(JSON.stringify({
  teams: computed.reduce((n, d) => n + d.rows.length, 0),
  mismatches,
  calculationChecks: validation.calculationChecks,
  calculationIssues: validation.calculationIssues,
  errors: validation.errors,
}));
