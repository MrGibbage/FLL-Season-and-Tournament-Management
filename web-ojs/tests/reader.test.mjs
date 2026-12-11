// Standalone reader regression test. Usage: node reader.test.mjs <Chrome/Edge executable>
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
const profile = mkdtempSync(join(tmpdir(), 'ojs-reader-'));
let adminMode = false;
let emceeMode = false, emceeReady = false, emceeExpired = false;
const emceeRequests = [];
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path.startsWith('/api/')) {
    res.setHeader('Content-Type', 'application/json');
    if (emceeMode) {
      emceeRequests.push(path);
      if (emceeExpired && path !== '/api/tournaments') { res.writeHead(401); res.end('{"detail":"Your session has expired. Sign in again."}'); return; }
      if (path === '/api/me') { res.end('{"role":"emcee","slug":"test","label":"Emcee"}'); return; }
      if (path === '/api/tournaments') { res.end('[{"slug":"test","name":"Reader test"}]'); return; }
      if (path.endsWith('/ceremony/status')) { res.end(JSON.stringify({ name: 'Reader test', ready: emceeReady, finalized_at: emceeReady ? 123 : null })); return; }
      if (path.endsWith('/ceremony')) { res.end(JSON.stringify({ name: 'Reader test', html: '<h1>Finalized ceremony</h1><p>Emcee read this.</p>', finalized_at: 123 })); return; }
      res.writeHead(403); res.end('{"detail":"Emcee has no score access"}'); return;
    }
    const state = { tournament: { name: 'Reader test', generation: 1, config: { INFO: { using_divisions: true, advancing_count_d1: 1, advancing_count_d2: 1 }, AWARDS: [] } }, teams: [{ number: 101, name: 'Alpha', division: 'D1' }, { number: 202, name: 'Bravo', division: 'D2' }], cells: {}, revs: {}, rev: 0, meta_rev: 0 };
    res.end(JSON.stringify(path === '/api/me' ? { role: adminMode ? 'admin' : 'ja', slug: 'test', label: 'Judge Advisor' } : path.endsWith('/state') ? state : { cells: [], rev: 0, meta_rev: 0 }));
    return;
  }
  if (['/app.js', '/calc.js', '/sheetpaste.js', '/reader.js'].includes(path)) {
    res.setHeader('Content-Type', 'application/javascript');
    res.end(readFileSync(new URL('../web' + path, import.meta.url))); return;
  }
  if (path === '/sw.js') { res.writeHead(404); res.end(); return; }
  res.setHeader('Content-Type', 'text/html');
  if (path === '/navigation') {
    res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + readFileSync(new URL('../web/style.css', import.meta.url), 'utf8') + '</style><header class="top"><a class="brand"><span>Web OJS</span></a><span id="where"></span><span id="sync"></span><span id="who"></span><button id="signout">Sign out</button></header><main id="main"></main><div id="toasts"></div><script src="calc.js"></script><script src="sheetpaste.js"></script><script src="reader.js"></script><script src="app.js"></script>');
    return;
  }
  res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + readFileSync(new URL('../web/style.css', import.meta.url), 'utf8') + '</style><button id="outside">Outside</button><script>' + readFileSync(new URL('../web/reader.js', import.meta.url), 'utf8') + '</script>');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const child = spawn(process.argv[2], ['--headless', '--disable-gpu', '--no-first-run', '--remote-debugging-pipe', '--user-data-dir=' + profile], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
let id = 0, buffer = '';
const pending = new Map();
child.stdio[4].on('data', chunk => {
  buffer += chunk; let end;
  while ((end = buffer.indexOf('\0')) >= 0) {
    const m = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
    if (pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(m.error) : p.resolve(m.result); }
  }
});
const rpc = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const n = ++id; pending.set(n, { resolve, reject });
  child.stdio[3].write(JSON.stringify({ id: n, method, params, sessionId }) + '\0');
});
const timeout = setTimeout(() => { console.error('Reader test timed out'); child.kill(); process.exit(1); }, 25000);
try {
  const { targetId } = await rpc('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await rpc('Target.attachToTarget', { targetId, flatten: true });
  const run = async expression => {
    const r = await rpc('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw Error(r.exceptionDetails.text + ': ' + r.exceptionDetails.exception?.description);
    return r.result.value;
  };
  await rpc('Page.enable', {}, sessionId);
  await rpc('Page.navigate', { url: `http://127.0.0.1:${server.address().port}` }, sessionId);
  for (let i = 0; i < 100 && !await run('!!window.OjsReader'); i++) await new Promise(r => setTimeout(r, 30));
  await rpc('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  const ceremony = '<style>.highlight0 {background-color: yellow;}</style><h1>Test ceremony</h1><h2>Awards</h2>' + '<p><span class="highlight0">A very long team name '.repeat(1) + 'X'.repeat(150) + '</span></p>' + '<p>Read this ceremony paragraph.</p>'.repeat(80);
  await run(`OjsReader.open(${JSON.stringify(ceremony)}, 'test')`);
  assert.equal(await run('document.querySelector("#outside").inert'), true);
  assert.equal(await run('document.querySelectorAll(".reader-text h2").length'), 1);
  assert.equal(await run('document.querySelector("[data-dual]").getAttribute("aria-pressed")'), 'true');
  assert.deepEqual(await run('[...document.querySelectorAll(".reader-text p")].slice(0,4).map(e=>e.classList.contains("reader-turn-alt"))'), [false, true, false, true]);
  await run('document.querySelector("[data-dual]").click()');
  assert.equal(await run('getComputedStyle(document.querySelector(".reader-turn-alt")).backgroundColor'), 'rgba(0, 0, 0, 0)');
  await run('for(let i=0;i<30;i++)document.querySelector("[data-larger]").click()');
  assert.equal(await run('document.querySelector(".reader-text").style.fontSize'), '64px');
  assert.equal(await run('(()=>{const e=document.querySelector(".reader-scroll");return e.scrollWidth<=e.clientWidth})()'), true);
  await run('document.querySelector("[data-lock]").click(); document.querySelector(".reader-unlock").click()');
  assert.equal(await run('document.querySelector(".script-reader").classList.contains("reader-locked")'), true);
  await run('document.querySelector(".reader-unlock").click(); history.back()');
  for (let i = 0; i < 100 && !await run('document.querySelector("dialog").open'); i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(await run('document.querySelector("dialog").open'), true);
  await run('document.querySelector("[data-stay]").click(); document.querySelector(".reader-scroll").scrollTop=800');
  await new Promise(r => setTimeout(r, 100));
  await run('document.querySelector("[data-leave]").click()');
  await new Promise(r => setTimeout(r, 100));
  assert.equal(await run('!!document.querySelector(".script-reader")'), false);
  assert.equal(await run('document.querySelector("#outside").inert'), false);
  await run(`OjsReader.open(${JSON.stringify(ceremony)}, 'test')`);
  await new Promise(r => setTimeout(r, 100));
  assert.equal(await run('document.querySelector(".reader-text").style.fontSize'), '64px');
  assert.ok(await run('document.querySelector(".reader-scroll").scrollTop') > 500);
  assert.equal(await run('document.querySelector("[data-dual]").getAttribute("aria-pressed")'), 'false');
  await run('document.querySelector("[data-dual]").click()');
  assert.equal(await run('getComputedStyle(document.querySelector(".reader-turn-alt")).backgroundColor'), 'rgb(255, 241, 168)');
  await run('document.querySelector("[data-leave]").click()');
  await new Promise(r => setTimeout(r, 100));
  await rpc('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/navigation#/t/test/results` }, sessionId);
  for (let i = 0; i < 100 && !await run('!!document.querySelector("[data-nav-toggle]")'); i++) await new Promise(r => setTimeout(r, 30));
  assert.equal(await run('getComputedStyle(document.querySelector(".nav-links")).display'), 'none');
  assert.ok(await run('document.querySelector("[data-nav-toggle]").textContent.includes("Results & Rankings")'));
  assert.equal(await run('document.querySelectorAll(".divs button").length'), 2);
  assert.ok(await run('document.querySelector(".grid-wrap").getBoundingClientRect().top') < 280);
  await run('document.querySelector("[data-nav-toggle]").click()');
  assert.equal(await run('document.querySelector("[data-nav-toggle]").getAttribute("aria-expanded")'), 'true');
  await run('document.querySelector(".nav-links a[href$=robot]").click()');
  for (let i = 0; i < 100 && !await run('!!document.querySelector("#sheet-panel")'); i++) await new Promise(r => setTimeout(r, 30));
  assert.equal(await run('getComputedStyle(document.querySelector(".nav-links")).display'), 'none');
  assert.ok(await run('document.querySelector("#sheet-panel").getBoundingClientRect().height') < 65);
  assert.ok(await run('document.querySelector(".grid-wrap").getBoundingClientRect().top') < 220);
  await run('document.querySelector("#sheet-panel summary").click()');
  assert.equal(await run('document.querySelector("#sheet-panel").open'), true);
  await run('document.querySelector(".divs button:last-child").click()');
  assert.equal(await run('document.querySelector(".grid tbody tr td").textContent'), '202');
  await run('document.querySelector("[data-nav-toggle]").click(); document.querySelector("[data-nav-toggle]").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  assert.equal(await run('document.querySelector("[data-nav-toggle]").getAttribute("aria-expanded")'), 'false');
  await rpc('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  assert.equal(await run('getComputedStyle(document.querySelector(".nav-links")).display'), 'flex');
  assert.equal(await run('getComputedStyle(document.querySelector("[data-nav-toggle]")).display'), 'none');
  const waitFor = async expression => {
    for (let i=0;i<150;i++) {
      if (await run(expression)) return;
      await new Promise(r=>setTimeout(r,50));
    }
    throw Error('Timed out: '+expression);
  };
  await run("location.hash='#/t/test/teams'");
  await waitFor('!!document.querySelector("[data-rename]")');
  assert.equal(await run('!!document.querySelector("[data-add-team], [data-delete-team], .team-actions")'), false);
  adminMode = true;
  await rpc('Page.reload', {}, sessionId);
  await waitFor('!!document.querySelector("[data-add-team]")');
  assert.equal(await run('document.querySelectorAll("[data-delete-team]").length'), 1);
  adminMode = false;
  emceeMode = true;
  await rpc('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/navigation#/t/test/results` }, sessionId);

  await waitFor('document.querySelector("main").textContent.includes("hasn")');
  assert.equal(await run('!!document.querySelector(".tabs")'), false);
  assert.equal(await run('!!document.querySelector(".grid-wrap")'), false);
  emceeReady = true;
  await waitFor('!!document.querySelector(".reader-text")');
  assert.ok(await run('document.querySelector(".reader-text").textContent.includes("Emcee read this")'));
  await run('document.querySelector("[data-leave]").click()');
  await new Promise(r=>setTimeout(r,100));
  await run('document.querySelector("[data-emcee-open]").click()');
  assert.equal(await run('!!document.querySelector(".script-reader")'), true);
  emceeReady = false;
  await waitFor('!document.querySelector(".script-reader")');
  assert.ok(await run('document.querySelector("main").textContent.includes("hasn")'));
  emceeExpired = true;
  await waitFor('!!document.querySelector("#login")');
  assert.ok(!emceeRequests.some(p=>/state|changes|rooms|audit/.test(p)), 'Emcee requested scoring data');
  console.log('Passed: emcee waiting, automatic reader, reopen, withdrawal, session expiry, no score requests.');
  console.log('Passed: reader reflow, two-emcee shading and saved preference, lock and exit, saved position; mobile menu, division switching, compact paste panel, desktop navigation.');
} finally {
  clearTimeout(timeout); child.kill(); server.close();
  await new Promise(r => child.once('exit', r));
  assert.ok(profile.startsWith(join(tmpdir(), 'ojs-reader-')));
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
