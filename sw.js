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
const SHELL_URLS = new Set(SHELL_ASSETS.map((path) => new URL(path, self.registration.scope).href));

/* ── Install: pre-cache app shell ──────────────────────────── */
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(Array.from(SHELL_URLS, (url) => new Request(url, { cache: 'reload' })))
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
  const shellUrl = new URL(request.url);
  if (request.mode === 'navigate') shellUrl.search = '';

  // Leave API calls and all resources outside the app shell to the browser.
  if (request.method !== 'GET' || !SHELL_URLS.has(shellUrl.href)) {
    return;
  }

  // App shell: network-first, fallback only to this version's cache.
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok && response.type === 'basic' && !response.redirected && request.url === shellUrl.href) {
        try {
          const copy = response.clone();
          event.waitUntil(
            caches.open(CACHE_NAME).then((cache) => cache.put(shellUrl.href, copy)).catch(() => {})
          );
        } catch {
          // Cache Storage is optional for online loads.
        }
      }
      return response;
    } catch {
      try {
        const cache = await caches.open(CACHE_NAME);
        return (await cache.match(shellUrl.href)) || Response.error();
      } catch {
        return Response.error();
      }
    }
  })());
});
