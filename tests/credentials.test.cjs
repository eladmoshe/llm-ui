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

test('migrates a stored API key and uses a new key only in the current tab', async (t) => {
  const server = createServer(async (request, response) => {
    if (request.url === '/seed') {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Test setup</title>');
      return;
    }
    const asset = assets.get(new URL(request.url, 'http://127.0.0.1').pathname);
    if (!asset) {
      response.writeHead(404).end();
      return;
    }
    const [path, type] = asset;
    try {
      const content = await readFile(join(__dirname, '..', path));
      response.writeHead(200, { 'Content-Type': type }).end(content);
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
  const page = await browser.newPage();
  const authorizations = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      await route.continue();
      return;
    }
    if (url.origin === 'https://api.x.ai') {
      authorizations.push(route.request().headers().authorization);
      await route.fulfill({
        json: { data: [{ id: 'grok-3' }, { id: 'grok-2-1212' }] },
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
      return;
    }
    await route.abort();
  });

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
    await caches.open('llm-ui-v1');
    await caches.open('unrelated-site-cache');
  }, [settingsKey, preferences]);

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

  await page.getByLabel('API Key', { exact: true }).fill('synthetic-tab-key');
  await page.getByRole('button', { name: 'Apply API key' }).click();
  await page.locator('#settingsPanel').waitFor({ state: 'hidden' });
  assert.deepEqual(authorizations, ['Bearer synthetic-tab-key']);
  assert.deepEqual(await loadSettings(), preferences);
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);

  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  assert.equal(await page.getByLabel('API Key', { exact: true }).inputValue(), '');
  assert.deepEqual(authorizations, ['Bearer synthetic-tab-key']);
  assert.deepEqual(await loadSettings(), preferences);
});
