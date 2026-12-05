/* Web OJS service worker: keeps a copy of the site on the device so the page opens without a connection.
   The build fills in VERSION and SHELL. Tournament data never passes through here: app.js keeps its own copy,
   and /api/* always goes to the network. */
'use strict';
const VERSION = '__VERSION__';
const SHELL = __SHELL__;
const CACHE = 'ojs-shell-' + VERSION;

self.addEventListener('install', ev => {
  ev.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', ev => {
  ev.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('ojs-shell-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', ev => {
  const req = ev.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') {
    // Network first, so a deploy reaches everyone who is online; the saved page when there is no connection.
    ev.respondWith(fetch(req).catch(() => caches.match('./', { cacheName: CACHE })));
    return;
  }
  ev.respondWith(caches.match(req, { cacheName: CACHE }).then(hit => hit || fetch(req)));
});
