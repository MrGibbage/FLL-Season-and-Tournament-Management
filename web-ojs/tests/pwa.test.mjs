// Build first. Usage: node pwa.test.mjs <Chrome executable> [--generate-icons]
// Icon generation rasterizes the existing SVG; it does not invent a second logo.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
const generate = process.argv.includes('--generate-icons');
const dist = new URL('../dist/', import.meta.url);
const profile = mkdtempSync(join(tmpdir(), 'ojs-pwa-'));
const server = createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname.startsWith('/api/')) {
    res.setHeader('Content-Type', 'application/json');
    res.writeHead(pathname === '/api/me' ? 401 : 200);
    res.end(pathname === '/api/me' ? '{"detail":"Sign in"}' : '[]'); return;
  }
  if (generate) { res.end('<!doctype html><title>Icon generator</title>'); return; }
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (file.includes('..') || !existsSync(new URL(file, dist))) { res.writeHead(404); res.end(); return; }
  const ext = file.split('.').at(-1);
  res.setHeader('Content-Type', ({ html: 'text/html', js: 'application/javascript', css: 'text/css', webmanifest: 'application/manifest+json', png: 'image/png', svg: 'image/svg+xml' })[ext] || 'application/octet-stream');
  res.end(readFileSync(new URL(file, dist)));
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
const timeout = setTimeout(() => { console.error('PWA test timed out'); child.kill(); process.exit(1); }, 30000);
try {
  const { targetId } = await rpc('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await rpc('Target.attachToTarget', { targetId, flatten: true });
  const run = async expression => {
    const r = await rpc('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async expression => {
    for (let i = 0; i < 150; i++) {
      if (await run(expression)) return;
      await new Promise(r => setTimeout(r, 50));
    }
    throw Error('Timed out: ' + expression);
  };
  await rpc('Page.enable', {}, sessionId);
  await rpc('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` }, sessionId);
  await waitFor('document.readyState === "complete"');
  if (generate) {
    const svg = readFileSync(new URL('../../browser-toast/brand.svg', import.meta.url), 'utf8');
    const icons = new URL('../web/icons/', import.meta.url);
    mkdirSync(icons, { recursive: true });
    for (const [name, size, maskable] of [['icon-192.png', 192, false], ['icon-512.png', 512, false], ['maskable-512.png', 512, true]]) {
      const data = await run(`(async()=>{
        const image = new Image(); image.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}'; await image.decode();
        const c = document.createElement('canvas'); c.width = c.height = ${size};
        const ctx = c.getContext('2d');
        if (${maskable}) { ctx.fillStyle = '#123241'; ctx.fillRect(0,0,c.width,c.height); }
        const padding = ${maskable ? .1 : 0} * c.width;
        ctx.drawImage(image,padding,padding,c.width-2*padding,c.height-2*padding);
        return c.toDataURL('image/png').split(',')[1];
      })()`);
      writeFileSync(new URL(name, icons), Buffer.from(data, 'base64'));
    }
    console.log('Generated 192px, 512px, and maskable icons from brand.svg.');
  } else {
    await waitFor('!!navigator.serviceWorker.controller && !!document.querySelector("#login")');
    const result = await rpc('Page.getAppManifest', {}, sessionId);
    assert.deepEqual(result.errors, []);
    const manifest = JSON.parse(result.data);
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.name, 'Web OJS');
    assert.equal(manifest.id, './');
    assert.equal(manifest.scope, './');
    assert.deepEqual((await rpc('Page.getInstallabilityErrors', {}, sessionId)).installabilityErrors, []);
    for (const icon of manifest.icons) {
      const dimensions = await run(`(async()=>{const i=new Image();i.src=${JSON.stringify(icon.src)};await i.decode();return i.naturalWidth+'x'+i.naturalHeight})()`);
      assert.equal(dimensions, icon.sizes);
    }
    await rpc('Network.enable', {}, sessionId);
    await rpc('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }, sessionId);
    await rpc('Page.reload', {}, sessionId);
    await waitFor('document.readyState === "complete" && !!document.querySelector("#login")');
    assert.equal(await run('fetch("manifest.webmanifest").then(r=>r.ok)'), true);
    assert.equal(await run('fetch("icons/maskable-512.png").then(r=>r.ok)'), true);
    console.log('Passed: Chrome manifest validation and installability, PNG sizes, offline app launch and cached install assets.');
  }
} finally {
  clearTimeout(timeout); child.kill(); server.close();
  await new Promise(r => child.once('exit', r));
  assert.ok(profile.startsWith(join(tmpdir(), 'ojs-pwa-')));
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
