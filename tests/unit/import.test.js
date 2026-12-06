import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { parseSubscriptionsCSV, parseHistoryJSON, parseHistoryHTML, importFiles } from '../../src/import/takeout.js';

const CSV = 'Channel Id,Channel Url,Channel Title\nUCaaaaaaaaaaaaaaaaaaaaaa,http://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa,"Tony, Old"\nUCbbbbbbbbbbbbbbbbbbbbbb,http://www.youtube.com/channel/UCbbbbbbbbbbbbbbbbbbbbbb,Veritasium\n';
const JSON_HISTORY = JSON.stringify([
  { header: 'YouTube', title: 'Watched Lathe tricks', titleUrl: 'https://www.youtube.com/watch?v=AAAAAAAAAAA', subtitles: [{ name: 'Tony', url: 'https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa' }], time: '2026-11-30T12:00:00.000Z' },
  { header: 'YouTube', title: 'Watched Lathe tricks', titleUrl: 'https://www.youtube.com/watch?v=AAAAAAAAAAA', subtitles: [{ name: 'Tony', url: 'https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa' }], time: '2026-11-01T12:00:00.000Z' },
  { header: 'YouTube', title: 'Watched Some ad', titleUrl: 'https://www.youtube.com/watch?v=BBBBBBBBBBB', details: [{ name: 'From Google Ads' }], time: '2026-11-30T12:00:00.000Z' },
  { header: 'YouTube Music', title: 'Watched Song', titleUrl: 'https://www.youtube.com/watch?v=CCCCCCCCCCC', time: '2026-11-30T12:00:00.000Z' },
  { header: 'YouTube', title: 'Watched a video that has been removed', time: '2026-11-30T12:00:00.000Z' },
  { header: 'YouTube', title: 'Watched Rocket engines', titleUrl: 'https://www.youtube.com/watch?v=DDDDDDDDDDD', subtitles: [{ name: 'SED', url: 'https://www.youtube.com/channel/UCbbbbbbbbbbbbbbbbbbbbbb' }], time: '2026-10-30T12:00:00.000Z' },
]);
const HTML = `<html><body><div class="outer-cell mdl-cell mdl-cell--12-col mdl-shadow--2dp"><div class="mdl-grid"><div class="header-cell mdl-cell mdl-cell--12-col"><p class="mdl-typography--title">YouTube<br></p></div><div class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1">Watched&nbsp;<a href="https://www.youtube.com/watch?v=EEEEEEEEEEE">Bread &amp; butter</a><br><a href="https://www.youtube.com/channel/UCbbbbbbbbbbbbbbbbbbbbbb">Baker</a><br>Nov 30, 2026, 9:15:02 PM GMT<br></div><div class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1 mdl-typography--text-right"></div></div></div>
<div class="outer-cell mdl-cell mdl-cell--12-col mdl-shadow--2dp"><div class="mdl-grid"><div class="header-cell mdl-cell mdl-cell--12-col"><p class="mdl-typography--title">YouTube<br></p></div><div class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1">Watched&nbsp;<a href="https://www.youtube.com/watch?v=FFFFFFFFFFF">Knife sharpening</a><br><a href="https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa">Tony</a><br>Nov 29, 2026, 8:00:00 PM GMT<br></div></div></div>
<div class="outer-cell mdl-cell mdl-cell--12-col mdl-shadow--2dp"><div class="mdl-grid"><div class="header-cell mdl-cell mdl-cell--12-col"><p class="mdl-typography--title">YouTube<br></p></div><div class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1">Watched&nbsp;<a href="https://www.youtube.com/watch?v=GGGGGGGGGGG">Chisels</a><br><a href="https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa">Tony</a><br>Nov 28, 2026, 8:00:00 PM GMT<br></div></div></div></body></html>`;

test('subscriptions.csv with quoted titles', () => {
  const s = parseSubscriptionsCSV(CSV);
  assert.deepEqual(s.map((x) => [x.channelId, x.title]), [['UCaaaaaaaaaaaaaaaaaaaaaa', 'Tony, Old'], ['UCbbbbbbbbbbbbbbbbbbbbbb', 'Veritasium']]);
});

test('watch history JSON skips ads, music and removed videos and strips "Watched"', () => {
  const h = parseHistoryJSON(JSON_HISTORY);
  assert.deepEqual(h.map((x) => x.title), ['Lathe tricks', 'Lathe tricks', 'Rocket engines']);
  assert.equal(h[0].channelId, 'UCaaaaaaaaaaaaaaaaaaaaaa');
});

test('watch history HTML', () => {
  const h = parseHistoryHTML(HTML);
  assert.equal(h.length, 3);
  assert.equal(h[0].title, 'Bread & butter');
  assert.equal(h[0].channelTitle, 'Baker');
  assert.equal(h[0].at, Date.parse('2026-11-30T21:15:02Z'));
});

// Minimal zip writer for the test (CRC left at zero; the reader does not check it).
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

test('a whole Takeout zip imports in one go', async () => {
  const buf = zip([
    ['Takeout/YouTube and YouTube Music/subscriptions/subscriptions.csv', CSV],
    ['Takeout/YouTube and YouTube Music/history/watch-history.json', JSON_HISTORY],
    ['Takeout/Chrome/History.json', '[]'],
  ]);
  const file = new File([buf], 'takeout-20261206.zip');
  const r = await importFiles([file]);
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  assert.equal(r.subscriptions.length, 2);
  assert.equal(r.history.length, 2);
  assert.equal(r.history.find((x) => x.videoId === 'AAAAAAAAAAA').count, 2);
});
