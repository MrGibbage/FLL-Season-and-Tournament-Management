// End-to-end check of the web OJS in headless Chrome/Edge over the DevTools pipe.
// Usage: node e2e.mjs <browser exe> <profile dir> <base url> <out dir> <admin password> <xlsm>...
// Imports the workbooks through the admin page, edits a score as the JA, checks the
// ceremony tab, and signs in as a judge. Writes results.json and screenshots to <out dir>.
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import http from 'node:http';
import { StringDecoder } from 'node:string_decoder';

/** A pass-through proxy the test can take down, so "offline" means the server really can't be reached. */
async function proxy(target) {
  const t = new URL(target), sockets = new Set();
  let server;
  const handler = (req, res) => {
    const up = http.request({ host: t.hostname, port: t.port, path: req.url, method: req.method, headers: { ...req.headers, host: t.host } }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => res.destroy());
    req.pipe(up);
  };
  const listen = port => new Promise(resolve => {
    server = http.createServer(handler);
    server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    server.listen(port, '127.0.0.1', () => resolve(server.address().port));
  });
  const port = await listen(0);
  return {
    url: `http://127.0.0.1:${port}`,
    down: () => new Promise(resolve => { server.close(() => resolve()); sockets.forEach(s => s.destroy()); }),
    up: () => listen(port),
    close() { server.close(); sockets.forEach(s => s.destroy()); },
  };
}
let net;

const [exe, profile, base, out, adminPassword, ...files] = process.argv.slice(2);
const child = spawn(exe, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-pipe', '--user-data-dir=' + profile], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
let id = 0, buffer = '';
const decoder = new StringDecoder('utf8'), waiting = new Map();
child.stdio[4].on('data', chunk => {
  buffer += decoder.write(chunk); let end;
  while ((end = buffer.indexOf('\0')) >= 0) {
    const raw = buffer.slice(0, end); buffer = buffer.slice(end + 1);
    if (!raw) continue;
    const m = JSON.parse(raw);
    if (m.id && waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.reject(Error(JSON.stringify(m.error))) : w.resolve(m.result); }
  }
});
const rpc = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const n = ++id; waiting.set(n, { resolve, reject });
  child.stdio[3].write(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function page(contextId) {
  const { targetId } = await rpc('Target.createTarget', { url: 'about:blank', ...(contextId ? { browserContextId: contextId } : {}) });
  const s = (await rpc('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await rpc('Page.enable', {}, s); await rpc('Runtime.enable', {}, s); await rpc('DOM.enable', {}, s);
  await rpc('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, s);
  const errors = [];
  return {
    errors,
    async eval(expression) {
      const r = await rpc('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, s);
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails));
      return r.result.value;
    },
    async waitFor(expression, what, ms = 20000) {
      const start = Date.now();
      while (Date.now() - start < ms) {
        try { if (await this.eval(expression)) return; } catch { /* navigating */ }
        await sleep(100);
      }
      throw Error('Timed out waiting for ' + what + '; page says: ' + (await this.eval('document.querySelector("main")?.innerText.slice(0, 400)').catch(() => '?')));
    },
    async go(url) { await rpc('Page.navigate', { url }, s); },
    async files(selector, paths) {
      const { root } = await rpc('DOM.getDocument', {}, s);
      const { nodeId } = await rpc('DOM.querySelector', { nodeId: root.nodeId, selector }, s);
      await rpc('DOM.setFileInputFiles', { nodeId, files: paths }, s);
    },
    async size(width, height, mobile = false) { await rpc('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, s); },
    async shot(name) {
      const r = await rpc('Page.captureScreenshot', { format: 'png' }, s);
      await writeFile(`${out}/${name}.png`, Buffer.from(r.data, 'base64'));
    },
  };
}

const result = { steps: [] };
const step = (name, data = {}) => { result.steps.push({ name, ...data }); };
try {
  await rpc('Browser.getVersion');
  const ja = await page();
  await ja.go(base + '/#/admin');
  await ja.waitFor('!!document.querySelector("#pw")', 'admin sign-in');
  await ja.eval(`document.querySelector('#pw').value=${JSON.stringify(adminPassword)};document.querySelector('#login').requestSubmit();true`);
  await ja.waitFor('!!document.querySelector("#import")', 'admin page');
  step('admin signed in');
  await ja.files('#files', files);
  await ja.eval(`document.querySelector('#ja').value='111111';document.querySelector('#judge').value='222222';document.querySelector('#scores').checked=true;document.querySelector('#import').requestSubmit();true`);
  await ja.waitFor('location.hash.startsWith("#/t/") && !!document.querySelector("table.grid")', 'results after import');
  const slug = await ja.eval('decodeURIComponent(location.hash.split("/")[2])');
  step('imported', { slug, notice: await ja.eval('document.querySelector(".notice")?.innerText'), rows: await ja.eval('document.querySelectorAll("table.grid tbody tr").length') });
  await ja.shot('results');
  step('results width', { overflow: await ja.eval(`(()=>{const w=document.querySelector('.grid-wrap');return w.scrollWidth-w.clientWidth;})()`) });

  // Notes: the icon opens a dialog, a multiline note saves and fills the icon, Ctrl+Enter saves, Cancel changes nothing.
  const noteTeam = await ja.eval(`document.querySelector('button[data-note]:not(.has)').dataset.note`);
  const noteSel = `button[data-note="${noteTeam}"]`, serverNote = `fetch('/api/t/${slug}/state').then(r=>r.json()).then(s=>s.cells['${noteTeam}|NOTE'] ?? null)`;
  await ja.eval(`document.querySelector('${noteSel}').click();true`);
  await ja.waitFor(`document.querySelector('#note-dialog')?.open`, 'notes dialog');
  await ja.eval(`document.querySelector('#note-dialog textarea').value='Line one\\nLine two';true`);
  await ja.shot('notes-dialog');
  await ja.eval(`document.querySelector('#note-dialog button[value=save]').click();true`);
  await ja.waitFor(`!document.querySelector('#note-dialog').open && document.querySelector('#sync').textContent.startsWith('All changes saved') && document.querySelector('${noteSel}').classList.contains('has')`, 'note saved');
  const noteSaved = await ja.eval(serverNote);
  await ja.eval(`document.querySelector('${noteSel}').click();true`);
  const reopened = await ja.eval(`document.querySelector('#note-dialog textarea').value`);
  await ja.eval(`(()=>{const t=document.querySelector('#note-dialog textarea');t.value='Discard me';document.querySelector('#note-dialog button[value=cancel]').click();return true;})()`);
  await sleep(300);
  const afterCancel = await ja.eval(serverNote);
  await ja.eval(`document.querySelector('${noteSel}').click();true`);
  await ja.eval(`(()=>{const t=document.querySelector('#note-dialog textarea');t.value='  ';t.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));return true;})()`);
  await ja.waitFor(`!document.querySelector('#note-dialog').open && document.querySelector('#sync').textContent.startsWith('All changes saved') && !document.querySelector('${noteSel}').classList.contains('has')`, 'note cleared');
  step('notes', { team: noteTeam, saved: noteSaved, reopened, afterCancel, afterClear: await ja.eval(serverNote) });

  // Edit a robot game score and confirm it reaches the server.
  await ja.go(`${base}/#/t/${slug}/robot`);
  await ja.waitFor('!!document.querySelector("input[data-field=RG3]")', 'robot game tab');
  const [key, original] = await ja.eval(`(()=>{const el=document.querySelector('input[data-field=RG3]');const o=el.value;el.value='77';el.dispatchEvent(new Event('change',{bubbles:true}));return [el.dataset.key,o];})()`);
  await ja.waitFor(`document.querySelector('#sync').textContent.startsWith('All changes saved')`, 'save');
  const saved = await ja.eval(`fetch('/api/t/${slug}/state').then(r=>r.json()).then(s=>s.cells[${JSON.stringify(key)}])`);
  step('edited robot game', { key, original, saved });
  const bad = await ja.eval(`(()=>{const el=document.querySelector('input[data-field=RG2]');el.value='999';el.dispatchEvent(new Event('change',{bubbles:true}));return el.classList.contains('invalid');})()`);
  step('rejected out-of-range score', { flaggedInvalid: bad });
  await ja.shot('robot');
  for (const tab of ['ip', 'cv', 'teams', 'pods', 'rooms']) {
    await ja.go(`${base}/#/t/${slug}/${tab}`);
    await ja.waitFor('!!document.querySelector("table.grid tbody tr")', tab);
    await ja.shot(tab);
  }

  // Put the score back so the ceremony check sees the imported, validated data.
  await ja.go(`${base}/#/t/${slug}/robot`);
  await ja.waitFor('!!document.querySelector("input[data-field=RG3]")', 'robot game tab');
  await ja.eval(`(()=>{const el=document.querySelector('[data-key="${key}"]');el.value=${JSON.stringify(original)};el.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
  await ja.waitFor(`document.querySelector('#sync').textContent.startsWith('All changes saved')`, 'restore');

  await ja.go(`${base}/#/t/${slug}/ceremony`);
  await ja.waitFor('!!document.querySelector("[data-refresh]")', 'ceremony tab');
  step('ceremony', { text: await ja.eval('document.querySelector("main").innerText.slice(0, 1500)'), ready: await ja.eval('!!document.querySelector("button[data-out]")') });
  if (await ja.eval('!!document.querySelector("button[data-out]")')) {
    await ja.eval(`(()=>{const y=document.querySelector('#yes');if(y)y.value='YES';document.querySelector('button[data-out=script]').click();return true;})()`);
    await sleep(800);
  }
  await ja.shot('ceremony');
  await ja.go(`${base}/#/t/${slug}/activity`);
  await ja.waitFor('!!document.querySelector("#activity table")', 'activity');
  await ja.shot('activity');

  // The Judge Advisor pastes a judging schedule: one row per team, alternating Room A and Room B.
  await ja.go(`${base}/#/t/${slug}/rooms`);
  await ja.waitFor('!!document.querySelector("#sched-text")', 'judging rooms tab');
  const schedule = await ja.eval(`fetch('/api/t/${slug}/state').then(r=>r.json()).then(s=>'Room\\tTime\\tTeam #\\n'+s.teams.map((t,i)=>(i%2?'Room B':'Room A')+'\\t'+(9+Math.floor(i/2))+':00\\t'+t.number).join('\\n'))`);
  await ja.eval(`(()=>{const t=document.querySelector('#sched-text');t.value=${JSON.stringify(schedule)};t.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
  await ja.waitFor('!!document.querySelector("button[data-sched=apply]")', 'schedule preview');
  const schedPreview = await ja.eval(`document.querySelector('#sched-panel .notice').innerText`);
  await ja.shot('rooms-paste');
  await ja.eval(`document.querySelector('button[data-sched=apply]').click();true`);
  await ja.waitFor('!!document.querySelector("button[data-open-room]")', 'rooms summary');
  const roomA = await ja.eval(`fetch('/api/t/${slug}/state').then(r=>r.json()).then(s=>s.teams.filter(t=>t.room==='Room A').map(t=>t.number))`);
  const roomB = await ja.eval(`fetch('/api/t/${slug}/state').then(r=>r.json()).then(s=>s.teams.filter(t=>t.room==='Room B').map(t=>t.number))`);
  step('schedule', { preview: schedPreview, roomA: roomA.length, roomB: roomB.length });
  await ja.shot('rooms');

  // A judge, in a separate cookie jar, picks Room A and sees only its teams, with no rankings or other tabs.
  const { browserContextId } = await rpc('Target.createBrowserContext');
  const judge = await page(browserContextId);
  await judge.go(`${base}/#/t/${slug}`);
  await judge.waitFor('!!document.querySelector("#pin")', 'judge sign-in');
  await judge.eval(`document.querySelector('#pin').value='222222';document.querySelector('#login').requestSubmit();true`);
  await judge.waitFor('!!document.querySelector("button[data-pick-room]")', 'room picker');
  await judge.shot('judge-pick-room');
  await judge.eval(`document.querySelector('button[data-pick-room="Room A"]').click();true`);
  await judge.waitFor('!!document.querySelector(".team-chip")', 'room view');
  const tabs = await judge.eval('[...document.querySelectorAll(".tabs a")].map(a=>a.textContent)');
  const chips = await judge.eval('[...document.querySelectorAll(".team-chip")].map(c=>Number(c.dataset.roomTeam))');
  const who = await judge.eval(`document.querySelector('#who').textContent`);
  const forbidden = await judge.eval(`fetch('/api/t/${slug}/cells',{method:'PUT',headers:{'content-type':'application/json','x-ojs':'1'},body:JSON.stringify({changes:[{team:${roomA[0]},field:'RG1',value:1}]})}).then(r=>r.status)`);
  const otherRoom = await judge.eval(`fetch('/api/t/${slug}/cells',{method:'PUT',headers:{'content-type':'application/json','x-ojs':'1'},body:JSON.stringify({changes:[{team:${roomB[0]},field:'IP0',value:1}]})}).then(r=>r.status)`);
  const seen = await judge.eval(`fetch('/api/t/${slug}/state').then(r=>r.json()).then(s=>s.teams.map(t=>t.number))`);

  // Scoring: tap 4 on a criterion, which asks for an exceeds comment; jump to another section; tap a lit score to clear it.
  // Use a team with no IP or RD scores yet, so every tap below starts from blank.
  const jt = roomA.find(n => n !== roomA[0]) ?? roomA[0];
  await judge.eval(`(async()=>{const k=[...Array(10).keys()].flatMap(i=>[{team:${jt},field:'IP'+i,value:null},{team:${jt},field:'RD'+i,value:null},{team:${jt},field:'IPX'+i,value:null}]);
    await fetch('/api/t/${slug}/cells',{method:'PUT',headers:{'content-type':'application/json','x-ojs':'1'},body:JSON.stringify({changes:k})});return true;})()`);
  await judge.eval(`document.querySelector('[data-room-team="${jt}"]').click();true`);
  await judge.waitFor(`document.querySelector('.team-chip.on')?.dataset.roomTeam==='${jt}' && !document.querySelector('button[data-score^="${jt}|"].on')`, 'blank team selected');
  await judge.eval(`document.querySelector('button[data-score="${jt}|IP1"][data-level="4"]').click();true`);
  await judge.waitFor(`!!document.querySelector('textarea[data-field=IPX1].missing')`, 'exceeds comment requested');
  const chipNeeds = await judge.eval(`document.querySelector('.team-chip.on .prog').textContent`);
  await judge.eval(`(()=>{const t=document.querySelector('textarea[data-field=IPX1]');t.value='Interviewed three experts';t.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
  await judge.waitFor(`document.querySelector('#sync').textContent.startsWith('All changes saved') && !document.querySelector('textarea[data-field=IPX1].missing')`, 'exceeds comment saved');
  await judge.eval(`document.querySelector('[data-jump="RD-3"]').click();true`);
  await sleep(800);
  const jumpTop = await judge.eval(`Math.round(document.getElementById('RD-3').getBoundingClientRect().top)`);
  const jumpState = await judge.eval(`[...document.querySelectorAll('.jump-btn')].map(b=>b.textContent+':'+(b.className.replace('jump-btn','').trim()||'-')).join(' ')`);
  await judge.eval(`document.querySelector('button[data-score="${jt}|RD7"][data-level="2"]').click();true`);
  await judge.waitFor(`document.querySelector('#sync').textContent.startsWith('All changes saved')`, 'RD saved');
  await judge.shot('judge-room');
  await judge.eval(`document.querySelector('[data-jump="IP-0"]').click();true`);
  await sleep(800);
  await judge.shot('judge-room-top');
  // A tablet in portrait, where most rooms will score.
  await judge.size(820, 1180, true);
  await sleep(400);
  await judge.shot('judge-room-tablet');
  const tabletOverflow = await judge.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  await judge.size(1440, 1000);
  await judge.eval(`document.querySelector('button[data-score="${jt}|RD7"][data-level="2"]').click();true`);
  await judge.waitFor(`document.querySelector('#sync').textContent.startsWith('All changes saved') && !document.querySelector('button[data-score="${jt}|RD7"].on')`, 'RD cleared');
  await judge.eval(`(()=>{const t=document.querySelector('textarea[data-field=CVG]');t.value='Great teamwork';t.dispatchEvent(new Event('change',{bubbles:true}));const c=document.querySelector('input[data-field=CANDR]');c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
  await judge.waitFor(`document.querySelector('#sync').textContent.startsWith('All changes saved')`, 'feedback saved');
  const scored = await ja.eval(`fetch('/api/t/${slug}/state').then(r=>r.json()).then(s=>['IP1','IPX1','RD7','CVG','CANDR'].map(f=>s.cells['${jt}|'+f]??null))`);
  const order = await judge.eval('[...document.querySelectorAll(".team-chip .slot")].map(s=>s.textContent)');
  step('judge', { tabs, who, chips, order, roomA, seenTeams: seen, robotWriteStatus: forbidden, otherRoomWriteStatus: otherRoom, chipNeeds, jumpTop, jumpState, scored, tabletOverflow });

  // The Judge Advisor opens Room A from Judging Rooms and sees what its judges see.
  await ja.go(`${base}/#/t/${slug}/rooms`);
  await ja.waitFor('!!document.querySelector("button[data-open-room]")', 'rooms summary again');
  const summary = await ja.eval(`document.querySelector('#main table.plain').innerText`);
  await ja.eval(`document.querySelector('button[data-open-room="Room A"]').click();true`);
  await ja.waitFor('!!document.querySelector(".team-chip")', 'Judge Advisor room view');
  step('judge advisor opens room', { summary, chips: await ja.eval('document.querySelectorAll(".team-chip").length') });
  // Keyboard and pasting on the Robot Game tab.
  await ja.go(`${base}/#/t/${slug}/robot`);
  await ja.waitFor('!!document.querySelector("input[data-field=RG1]")', 'robot tab for paste');
  const across = await ja.eval(`(()=>{const el=document.querySelector('input[data-field=RG1]');el.focus();el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return document.activeElement.dataset.key;})()`);
  const gridPaste = await ja.eval(`(()=>{const el=document.querySelector('input[data-field=RG1]');const dt=new DataTransfer();dt.setData('text/plain','11\\t12\\t13\\n21\\t22\\t23\\n');el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));
    const rows=[...document.querySelectorAll('table.grid:not(#x) tbody tr')].filter(tr=>tr.querySelector('input[data-field=RG1]'));return rows.slice(0,2).map(tr=>[...tr.querySelectorAll('input[data-field^=RG]')].map(i=>i.value));})()`);
  await ja.waitFor(`document.querySelector('#sync').textContent.startsWith('All changes saved')`, 'grid paste saved');
  step('keyboard and grid paste', { enterMovedTo: across, firstTwoRows: gridPaste });
  // Google Sheets panel: shuffled rows from both divisions, an extra column, an unknown team, an invalid score.
  const sheet = 'Team Name\\tTeam #\\tMatch 1\\tMatch 2\\tMatch 3\\tTable\\nBrick Titans\\t61800\\t300\\t310\\t320\\tB\\nBrick Commanders\\t35481\\t200\\t999\\t210\\tA\\nNobody\\t99999\\t1\\t2\\t3\\tC\\nBrick Mavericks\\t2916\\t\\t150.0\\t\\tA';
  await ja.eval(`(()=>{const d=document.querySelector('#sheet-panel');d.open=true;const t=document.querySelector('#sheet-text');t.value='${sheet}';t.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
  await ja.waitFor('!!document.querySelector("button[data-sheet=apply]")', 'sheet preview');
  const preview = await ja.eval(`({summary:document.querySelector('#sheet-panel .notice').innerText,roles:[...document.querySelectorAll('select[data-map]')].map(s=>s.value),apply:document.querySelector('button[data-sheet=apply]').innerText})`);
  await ja.shot('sheet-preview');
  await ja.eval(`document.querySelector('button[data-sheet=apply]').click();true`);
  await ja.waitFor(`document.querySelector('#sync').textContent.startsWith('All changes saved')`, 'sheet apply saved');
  const after = await ja.eval(`fetch('/api/t/${slug}/state').then(r=>r.json()).then(s=>({'61800':[1,2,3].map(i=>s.cells['61800|RG'+i]),'35481':[1,2,3].map(i=>s.cells['35481|RG'+i]),'2916':[1,2,3].map(i=>s.cells['2916|RG'+i])}))`);
  step('sheet paste', { preview, after });

  // Renaming a team: Enter saves, the name reaches the server and the ceremony.
  await ja.go(`${base}/#/t/${slug}/teams`);
  await ja.waitFor('!!document.querySelector("input[data-rename]")', 'teams tab');
  const renamed = await ja.eval(`(()=>{const el=document.querySelector('input[data-rename]');el.focus();el.value='Renamed Robots';el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return Number(el.dataset.rename);})()`);
  await ja.waitFor(`document.querySelector('#rename-${renamed}')?.defaultValue==='Renamed Robots'`, 'rename saved');
  const serverName = await ja.eval(`fetch('/api/t/${slug}/state').then(r=>r.json()).then(s=>s.teams.find(t=>t.number===${renamed}).name)`);
  const escaped = await ja.eval(`(()=>{const el=document.querySelector('#rename-${renamed}');el.focus();el.value='Oops';el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));return el.value;})()`);
  await ja.go(`${base}/#/t/${slug}/ceremony`);
  await ja.waitFor('!!document.querySelector("[data-refresh]")', 'ceremony after rename');
  const inCeremony = await ja.eval(`(()=>{const y=document.querySelector('#yes');if(y)y.value='YES';const b=document.querySelector('button[data-out=script]');if(!b)return 'no ceremony';b.click();return new Promise(r=>setTimeout(()=>r(document.querySelector('#preview').srcdoc.includes('Renamed Robots')),300));})()`);
  step('rename team', { team: renamed, serverName, afterEscape: escaped, inCeremony });
  await ja.go(`${base}/#/t/${slug}/teams`);
  await ja.waitFor('!!document.querySelector("input[data-rename]")', 'teams tab again');
  await ja.shot('teams-rename');

  // Offline: a judge opens the tournament, loses the connection, reloads twice while offline
  // (as a phone discarding the tab would), keeps scoring, then reconnects and the score reaches the server.
  net = await proxy(base);
  const { browserContextId: offlineContext } = await rpc('Target.createBrowserContext');
  const off = await page(offlineContext);
  await off.go(`${net.url}/#/t/${slug}`);
  await off.waitFor('!!document.querySelector("#pin")', 'offline judge sign-in');
  await off.eval(`document.querySelector('#pin').value='222222';document.querySelector('#login').requestSubmit();true`);
  await off.waitFor('!!document.querySelector("button[data-pick-room]")', 'offline judge room picker');
  await off.eval(`document.querySelector('button[data-pick-room="Room B"]').click();true`);
  await off.waitFor(`!!document.querySelector('.team-chip') && document.querySelector('#sync').textContent.includes('ready offline')`, 'ready offline');
  const readyText = await off.eval(`document.querySelector('#sync').textContent`);
  await net.down();
  await off.go(`${net.url}/#/t/${slug}`);
  await off.waitFor('!!document.querySelector("button[data-score]")', 'room view after offline reload');
  const offTeam = await off.eval(`Number(document.querySelector('.team-chip.on').dataset.roomTeam)`);
  const offKey = `${offTeam}|IP1`;
  const offValue = (await off.eval(`document.querySelector('button[data-score="${offKey}"].on')?.dataset.level`)) === '3' ? '2' : '3';
  await off.eval(`document.querySelector('button[data-score="${offKey}"][data-level="${offValue}"]').click();true`);
  await off.waitFor(`document.querySelector('#sync').textContent.startsWith('Offline: 1 change')`, 'offline status');
  const offlineStatus = await off.eval(`document.querySelector('#sync').textContent`);
  await off.go(`${net.url}/#/t/${slug}`);
  await off.waitFor(`document.querySelector('button[data-score="${offKey}"][data-level="${offValue}"]')?.classList.contains('on')`, 'queued score kept after second offline reload');
  await off.shot('offline');
  await net.up();
  await off.waitFor(`document.querySelector('#sync').textContent.startsWith('All changes saved')`, 'queued score sent after reconnecting', 30000);
  const serverValue = await ja.eval(`fetch('/api/t/${slug}/state').then(r=>r.json()).then(s=>s.cells[${JSON.stringify(offKey)}])`);
  step('offline', { readyText, offlineStatus, key: offKey, entered: Number(offValue), serverValue });
  // Signing out removes the saved copy of the tournament from the device.
  await off.eval(`(()=>{window.confirm=()=>true;document.querySelector('#signout').click();return true;})()`);
  await off.waitFor('!!document.querySelector("#pin")', 'signed out');
  step('offline sign-out', { savedKeysLeft: await off.eval(`Object.keys(localStorage).filter(k=>k==='ojs-session'||k.startsWith('ojs-state:'))`) });

  // A tournament with no scores at all: the ceremony report must stay short.
  if (process.env.OJS_EMPTY_FILES) {
    await ja.go(base + '/#/admin');
    await ja.waitFor('!!document.querySelector("#import")', 'admin page again');
    await ja.files('#files', process.env.OJS_EMPTY_FILES.split('|'));
    await ja.eval(`document.querySelector('#ja').value='333333';document.querySelector('#judge').value='444444';document.querySelector('#scores').checked=false;document.querySelector('#import').requestSubmit();true`);
    await ja.waitFor(`location.hash.startsWith("#/t/") && !location.hash.includes(${JSON.stringify(slug)}) && !!document.querySelector("table.grid")`, 'empty import');
    const empty = await ja.eval('decodeURIComponent(location.hash.split("/")[2])');
    await ja.go(`${base}/#/t/${empty}/ceremony`);
    await ja.waitFor('!!document.querySelector("[data-refresh]")', 'empty ceremony');
    step('empty ceremony', { slug: empty, items: await ja.eval('document.querySelectorAll("main li").length'), text: await ja.eval('document.querySelector("main").innerText.slice(0, 1500)') });
    await ja.shot('ceremony-empty');

    // Testing & training: fill random scores, check the ceremony sees complete scores, then clear.
    await ja.go(`${base}/#/t/${empty}/practice`);
    await ja.waitFor('!!document.querySelector("button[data-practice=random]")', 'practice tab');
    await ja.eval('document.querySelector("button[data-practice=random]").click();true');
    await ja.waitFor('document.querySelector("main").innerText.includes("Practice data.")', 'practice banner');
    const filled = await ja.eval(`fetch('/api/t/${empty}/state').then(r=>r.json()).then(s=>({cells:Object.keys(s.cells).length,teams:s.teams.length,practice:s.tournament.practice,generation:s.tournament.generation}))`);
    await ja.shot('practice-filled');
    await ja.go(`${base}/#/t/${empty}/ceremony`);
    await ja.waitFor('!!document.querySelector("[data-refresh]")', 'ceremony after practice');
    step('practice filled', { ...filled, ceremony: await ja.eval('document.querySelector("main").innerText.slice(0, 900)') });
    await ja.shot('ceremony-practice');
    await ja.go(`${base}/#/t/${empty}/practice`);
    await ja.waitFor('!!document.querySelector("#practice-confirm")', 'practice tab again');
    await ja.eval(`document.querySelector('#practice-confirm').value='CLEAR';document.querySelector('button[data-practice=clear]').click();true`);
    await ja.waitFor('!document.querySelector("main").innerText.includes("Practice data.")', 'cleared');
    const cleared = await ja.eval(`fetch('/api/t/${empty}/state').then(r=>r.json()).then(s=>({cells:Object.keys(s.cells).length,practice:s.tournament.practice,generation:s.tournament.generation}))`);
    step('practice cleared', cleared);
    await ja.shot('practice-cleared');
  }
  result.ok = true;
} catch (e) {
  result.ok = false; result.error = e.stack || String(e);
} finally {
  await writeFile(`${out}/results.json`, JSON.stringify(result, null, 2));
  net?.close();
  child.kill();
}
