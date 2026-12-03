/**
 * Service Worker for LLM UI PWA
 * Caches the app shell for offline use.
 * API calls are always forwarded to the network (never cached).
 */

const CACHE_NAME = 'llm-ui-v2';

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

/* ── Install: pre-cache app shell ──────────────────────────── */
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(SHELL_ASSETS.map((path) => new Request(path, { cache: 'reload' })))
    )
  );
  // Activate immediately instead of waiting for old tabs to close
  self.skipWaiting();
});

/* ── Activate: clean old caches ────────────────────────────── */
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys
        .filter((key) => /^llm-ui-v\d+$/.test(key) && key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    )).then(() => self.clients.claim())
  );
});

/* ── Fetch: network-first with cache fallback ──────────────── */
self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Never cache API calls or external requests
  if (
    request.method !== 'GET' ||
    request.url.includes('/v1/') ||
    request.url.includes('/api/') ||
    !request.url.startsWith(self.registration.scope)
  ) {
    return; // let the browser handle it normally
  }

  // App shell: network-first, fallback only to this version's cache.
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          void cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      } catch {
        return cache.match(request);
      }
    })
  );
});
