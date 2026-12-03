const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const test = require('node:test');
const { chromium } = require('playwright');

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/manifest.json', ['manifest.json', 'application/json']],
  ['/sw.js', ['sw.js', 'application/javascript']],
  ...['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']
    .map((name) => ['/icons/' + name, ['icons/' + name, 'image/png']]),
]);

const legacyShell = '<title>Legacy shell</title>';
const legacyWorker = `
  self.addEventListener('install', (event) => {
    event.waitUntil(caches.open('llm-ui-v1').then((cache) => cache.add('/')));
    self.skipWaiting();
  });
  self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
  self.addEventListener('fetch', (event) => {
    if (event.request.mode === 'navigate') {
      event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
    }
  });
`;
const simulateCacheFailure = `
  self.addEventListener('message', (event) => {
    if (event.data === 'fail-test-cache-async' || event.data === 'fail-test-cache-sync') {
      caches.open = () => {
        const failure = new Error('Cache Storage is unavailable');
        if (event.data === 'fail-test-cache-sync') throw failure;
        return Promise.reject(failure);
      };
      event.ports[0].postMessage('ready');
    }
  });
`;

test('migrates a stored API key and uses a new key only in the current tab', { timeout: 15000 }, async (t) => {
  let servingLegacy = true;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const location = url.pathname;
    if (request.url === '/seed') {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Test setup</title>');
      return;
    }
    if (location === '/sibling/') {
      response.writeHead(200, { 'Content-Type': 'text/plain' }).end('live sibling page');
      return;
    }
    if (servingLegacy && location === '/sw.js') {
      response.writeHead(200, { 'Content-Type': 'application/javascript' }).end(legacyWorker);
      return;
    }
    if (servingLegacy && location === '/') {
      response.writeHead(200, {
        'Content-Type': 'text/html',
        'Cache-Control': 'max-age=600',
      }).end(legacyShell);
      return;
    }
    if (location === '/' && url.searchParams.has('cache-test')) {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Query-specific shell</title>');
      return;
    }
    const asset = assets.get(location);
    if (!asset) {
      response.writeHead(404).end();
      return;
    }
    const [path, type] = asset;
    try {
      const content = await readFile(join(__dirname, '..', path));
      response.writeHead(200, { 'Content-Type': type }).end(
        location === '/sw.js' ? simulateCacheFailure + content.toString() : content
      );
    } catch {
      response.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;

  const browser = await chromium.launch({
    channel: 'chrome',
    chromiumSandbox: true,
  });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  const authorizations = [];

  const settingsKey = 'llm-ui.settings.v1';
  const preferences = {
    providerId: 'grok',
    model: 'grok-3',
    disabledModels: ['grok-2-1212'],
  };
  const loadSettings = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), settingsKey);

  await page.goto(origin + '/seed');
  await page.evaluate(async ([key, preferences]) => {
    localStorage.setItem(key, JSON.stringify({ ...preferences, apiKey: 'synthetic-old-key' }));
    localStorage.setItem('sibling-settings', 'keep');
    const siblingCache = await caches.open('unrelated-site-cache');
    await siblingCache.put('/sibling/', new Response('sibling page'));
    await navigator.serviceWorker.register('/sw.js');
  }, [settingsKey, preferences]);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  assert.equal(await page.evaluate(async () => (await caches.match('/')).text()), legacyShell);
  servingLegacy = false;
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const legacyWorker = registration.active;
    await registration.update();
    const nextWorker = registration.installing || registration.waiting || registration.active;
    if (!nextWorker || nextWorker === legacyWorker) throw new Error('No updated service worker');
    await new Promise((resolve, reject) => {
      function checkState() {
        if (nextWorker.state === 'activated') resolve();
        if (nextWorker.state === 'redundant') reject(new Error('Service worker update failed'));
      }
      nextWorker.addEventListener('statechange', checkState);
      checkState();
    });
  });
  assert.equal(await page.evaluate(() => caches.has('llm-ui-v1')), false);
  const cachedShell = await page.evaluate(async () => (await caches.match('/')).text());
  assert.match(cachedShell, /Apply API key/);

  await context.route('https://api.x.ai/**', async (route) => {
    authorizations.push(route.request().headers().authorization);
    await route.fulfill({
      json: { data: [{ id: 'grok-3' }, { id: 'grok-2-1212' }] },
      headers: { 'Access-Control-Allow-Origin': '*' },
    });
  });
  await context.route('https://fonts.*/**', (route) => route.abort());

  await page.goto(origin);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  assert.equal(await page.getByLabel('API Key', { exact: true }).inputValue(), '');
  assert.deepEqual(await loadSettings(), preferences);
  assert.deepEqual(authorizations, []);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  assert.deepEqual((await page.evaluate(() => caches.keys())).sort(), [
    'llm-ui-v2',
    'unrelated-site-cache',
  ]);
  assert.equal(await page.evaluate(async () => (await caches.match('/sibling/')).text()), 'sibling page');
  assert.equal(await page.evaluate(async () => (await fetch('/sibling/')).text()), 'live sibling page');
  assert.equal(await page.evaluate(async () => {
    const shellCache = await caches.open('llm-ui-v2');
    return Boolean(await shellCache.match('/sibling/'));
  }), false);

  await page.goto(origin + '/?cache-test=1');
  assert.equal(await page.title(), 'Query-specific shell');
  assert.match(await page.evaluate(async () => (await caches.match('/')).text()), /Apply API key/);
  await page.goto(origin);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('API Key', { exact: true }).fill('synthetic-tab-key');
  await page.getByRole('button', { name: 'Apply API key' }).click();
  await page.locator('#settingsPanel').waitFor({ state: 'hidden' });
  assert.deepEqual(authorizations, ['Bearer synthetic-tab-key']);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.locator('#modelToggleList').getByText('grok-2-1212', { exact: true }).click();
  const updatedPreferences = { ...preferences, disabledModels: [] };
  assert.deepEqual(await loadSettings(), updatedPreferences);
  assert.deepEqual(await page.evaluate(() => Object.fromEntries(Object.entries(localStorage))), {
    [settingsKey]: JSON.stringify(updatedPreferences),
    'sibling-settings': 'keep',
  });
  assert.deepEqual(await page.evaluate(() => Object.entries(sessionStorage)), []);

  await context.setOffline(true);
  await page.goto(origin + '/?offline=1');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  assert.equal(await page.getByLabel('API Key', { exact: true }).inputValue(), '');
  assert.deepEqual(authorizations, ['Bearer synthetic-tab-key']);
  assert.deepEqual(await loadSettings(), updatedPreferences);

  await context.setOffline(false);
  for (const mode of ['fail-test-cache-async', 'fail-test-cache-sync']) {
    await page.evaluate((message) => new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => resolve(event.data);
      navigator.serviceWorker.controller.postMessage(message, [channel.port2]);
    }), mode);
    const online = await page.goto(origin);
    assert.equal(online.status(), 200);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    assert.equal(await page.getByLabel('API Key', { exact: true }).inputValue(), '');
  }
});
