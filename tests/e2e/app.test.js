// End-to-end: the real app in Chromium, with YouTube's API replaced by a mock.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { deflateRawSync } from 'node:zlib';
import { mkdirSync } from 'node:fs';
import { buildWorld, handle, IDS } from './mock-youtube.js';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  ({ chromium } = createRequire('/opt/node-tools/node_modules/')('playwright'));
}

const PORT = 8137;
const SHOTS = new URL('./__screenshots__/', import.meta.url).pathname;
let server;
let browser;

before(async () => {
  server = spawn(process.execPath, ['tools/serve.mjs', String(PORT)], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 400));
  browser = await chromium.launch();
  mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await browser?.close();
  server?.kill();
});

function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.from(text);
    const data = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x800, 8); cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(offset, 42);
    parts.push(local, nameBuf, data);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

async function newPage(viewport) {
  const world = buildWorld();
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const calls = [];
  await page.route('https://youtube.googleapis.com/**', (route) => {
    calls.push(route.request().url());
    const [status, body] = handle(world, route.request().url());
    route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
  await page.route('https://i.ytimg.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#8aa"/></svg>' }));
  await page.route('https://example.com/**', (route) => route.fulfill({ status: 404, body: '' }));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { page, calls, errors, context };
}

const CSV = `Channel Id,Channel Url,Channel Title\n${IDS.tony},http://www.youtube.com/channel/${IDS.tony},This Old Tony\n${IDS.tech},http://www.youtube.com/channel/${IDS.tech},Technology Connections\n`;
const HISTORY = JSON.stringify(Array.from({ length: 6 }, (_, i) => ({
  header: 'YouTube', title: `Watched Lathe tooling trick number ${i}`, titleUrl: `https://www.youtube.com/watch?v=oldwatch00${i}`,
  subtitles: [{ name: 'This Old Tony', url: `https://www.youtube.com/channel/${IDS.tony}` }], time: new Date(Date.now() - i * 86400000).toISOString(),
})));

test('setup, import, sync and filtering work end to end', async () => {
  const { page, calls, errors, context } = await newPage({ width: 1280, height: 900 });
  await page.goto(`http://localhost:${PORT}/`);
  await page.getByRole('heading', { name: 'Set up Sift' }).waitFor();

  await page.fill('#api-key', 'bad-key');
  await page.click('[data-action="save-key"]');
  await page.locator('#key-result .err').waitFor();
  assert.match(await page.textContent('#key-result'), /rejected/);

  await page.fill('#api-key', 'test-key');
  await page.click('[data-action="save-key"]');
  await page.locator('#key-result .ok').waitFor();

  await page.waitForSelector('#import-files');
  await page.setInputFiles('#import-files', {
    name: 'takeout-20261206.zip',
    mimeType: 'application/zip',
    buffer: zip([
      ['Takeout/YouTube and YouTube Music/subscriptions/subscriptions.csv', CSV],
      ['Takeout/YouTube and YouTube Music/history/watch-history.json', HISTORY],
    ]),
  });
  await page.locator('#import-result .ok').waitFor();
  assert.match(await page.textContent('#import-result'), /2 subscriptions .*6 watched videos/);

  await page.click('[data-action="first-sync"]');
  await page.locator('#status:has-text("Up to date")').waitFor({ timeout: 15000 });

  const forYou = await page.locator('.card .title').allTextContents();
  assert.ok(forYou.includes('Rebuilding a Lathe Chuck'), forYou.join(' | '));
  assert.ok(!forYou.some((t) => /AI Generated/.test(t)), 'AI video must be filtered');
  assert.ok(!forYou.some((t) => /#shorts/.test(t)), 'Shorts must be filtered');
  assert.ok(!forYou.some((t) => /experts never told you/.test(t)), 'farm channel must not appear');
  await page.screenshot({ path: `${SHOTS}foryou-desktop.png` });

  await page.goto(`http://localhost:${PORT}/#discover`);
  const discover = await page.locator('.card').allTextContents();
  assert.ok(discover.some((t) => /Single point threading/.test(t) && /Featured by This Old Tony/.test(t)), discover.join('\n'));
  assert.ok(discover.some((t) => /one-car garage/.test(t)), 'search find should be vetted and shown');
  assert.ok(!discover.some((t) => /Cosmic Insights/.test(t)), 'farm must fail vetting');

  await page.goto(`http://localhost:${PORT}/#filtered`);
  const filtered = await page.locator('main').textContent();
  assert.match(filtered, /AI-generated/);
  assert.match(filtered, /Channel did not pass vetting|AI-generated/);
  assert.match(filtered, /Fridge of the Future/);
  assert.match(filtered, /experts never told you/);

  // Why is the farm hidden?
  const farmCard = page.locator('.card', { hasText: 'experts never told you 0' }).first();
  await farmCard.locator('[data-action="menu"]').click();
  await farmCard.locator('[data-action="details"]').click();
  const details = await page.locator('#details-body').textContent();
  assert.match(details, /Viewers call it AI/);
  assert.match(details, /only .* old|Channel is/);
  await page.screenshot({ path: `${SHOTS}details.png` });
  await page.click('#details [data-close]');

  // Show anyway brings one hidden video back.
  const aiCard = page.locator('.card', { hasText: 'Fridge of the Future' });
  await aiCard.locator('[data-action="menu"]').click();
  await aiCard.locator('[data-action="reveal"]').click();
  await page.goto(`http://localhost:${PORT}/#subscriptions`);
  assert.ok((await page.locator('.card .title').allTextContents()).some((t) => /Fridge of the Future/.test(t)));

  // Comments were read for vetting, and searches went to the search bucket.
  assert.ok(calls.some((c) => c.includes('/commentThreads')));
  assert.ok(calls.some((c) => c.includes('/search')));

  // Data survives a reload.
  await page.reload();
  await page.locator('.card').first().waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('phone layout renders the feed', async () => {
  const { page, errors, context } = await newPage({ width: 390, height: 844 });
  await page.goto(`http://localhost:${PORT}/`);
  await page.fill('#api-key', 'test-key');
  await page.click('[data-action="save-key"]');
  await page.locator('#key-result .ok').waitFor();
  await page.waitForSelector('#paste-channels');
  await page.fill('#paste-channels', 'https://www.youtube.com/@ThisOldTony\n@TechnologyConnections');
  await page.click('[data-action="add-pasted"]');
  await page.locator('#paste-result .ok').waitFor();
  assert.match(await page.textContent('#paste-result'), /Added 2/);
  await page.locator('[data-action="first-sync"]').click();
  await page.locator('#status:has-text("Up to date")').waitFor({ timeout: 15000 });
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(width <= 390, `page scrolls sideways: ${width}`);
  await page.screenshot({ path: `${SHOTS}foryou-phone.png` });
  await page.goto(`http://localhost:${PORT}/#settings`);
  await page.screenshot({ path: `${SHOTS}settings-phone.png`, fullPage: true });
  assert.deepEqual(errors, []);
  await context.close();
});
