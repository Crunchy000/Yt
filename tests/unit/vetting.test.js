import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleInfo, looksLikeFarmName, uploadCadence, scanComments, mergeScans, channelReputation, reputationTier } from '../../src/core/vetting.js';
import { DAY } from '../../src/core/time.js';

const NOW = Date.parse('2026-12-06T12:00:00Z');

test('auto-generated handles are recognised; chosen ones are not', () => {
  for (const h of ['@user-ab1cd2ef', '@100k-views-q6g', '@254-j8n', '@channelname-ix3fm']) assert.equal(handleInfo(h).auto, true, h);
  for (const h of ['@mkbhd', '@veritasium', '@tech-x1', '@studio-4k', '@abc-123', '@CGPGrey']) assert.equal(handleInfo(h).auto, false, h);
  assert.equal(handleInfo('@john12345').digits, true);
  assert.equal(handleInfo('').missing, true);
});

test('farm-style names are a hint only for short generic names', () => {
  for (const name of ['Cosmic Insights', 'History Hub', 'Untold Chronicles', 'Mysteries Unveiled']) assert.equal(looksLikeFarmName(name), true, name);
  for (const name of ['Veritasium', 'Kurzgesagt – In a Nutshell', 'The Daily Show', 'Tom Scott', 'Daily Dose of Internet']) assert.equal(looksLikeFarmName(name), false, name);
});

test('cadence counts long-form uploads per day and ignores Shorts', () => {
  const uploads = [];
  for (let i = 0; i < 40; i++) uploads.push({ publishedAt: NOW - i * 0.25 * DAY, durationSec: 600, title: `Story ${i}` });
  for (let i = 0; i < 20; i++) uploads.push({ publishedAt: NOW - i * 0.5 * DAY, durationSec: 30, title: `Clip ${i}` });
  const full = uploadCadence(uploads, { now: NOW, saturated: true });
  assert.ok(full.perDay > 3.5 && full.perDay < 4.5, `perDay ${full.perDay}`);
  assert.ok(full.hoursPerDay > 0.5);
  assert.equal(full.shortsShare, 0.33);

  const weekly = Array.from({ length: 5 }, (_, i) => ({ publishedAt: NOW - i * 7 * DAY, durationSec: 1200 }));
  assert.ok(uploadCadence(weekly, { now: NOW }).perDay < 0.2);
});

test('comment scan finds AI callouts and accusations of misleading viewers', () => {
  const scan = scanComments([
    { text: 'This is AI slop, the voice is clearly AI', likes: 240 },
    { text: 'Clickbait title, never shows the thing', likes: 31 },
    { text: 'Great video, thanks!', likes: 12 },
    { text: 'The narration sounds like a robot', likes: 3 },
  ]);
  assert.equal(scan.ai.count, 2);
  assert.equal(scan.misleading.count, 1);
  assert.match(scan.ai.example, /AI slop/);
  assert.match(scan.ai.example, /240 likes/);
});

test('praise for being human-made and talk about AI on AI videos do not count', () => {
  const praise = scanComments([
    { text: 'Finally a channel that is not AI slop', likes: 500 },
    { text: "Love that this channel doesn't use AI", likes: 80 },
    { text: 'Real human voice, subscribed', likes: 40 },
    { text: 'The slope of that graph is wild', likes: 2 },
    { text: 'Sloppy editing at 3:12 though', likes: 1 },
  ]);
  assert.equal(praise.ai.count, 0, JSON.stringify(praise.ai));
  assert.ok(praise.human >= 3);

  const onTopic = scanComments([{ text: 'AI generated content is ruining the internet', likes: 900 }], { videoAboutAI: true });
  assert.equal(onTopic.ai.count, 0);
  assert.equal(onTopic.skippedAI, true);
});

test('news about a scam is not an accusation that the video is a scam', () => {
  const scan = scanComments([
    { text: 'This scam company should be investigated', likes: 50 },
    { text: 'Crypto scams are everywhere now', likes: 20 },
  ]);
  assert.equal(scan.misleading.count, 0);
});

const filler = (n) => Array.from({ length: n }, (_, i) => ({ text: `Nice one ${i}`, likes: 2 }));

test('merging: broad agreement needs several voices or heavy likes, not two stray jokes', () => {
  const broad = mergeScans([
    scanComments([{ text: 'ai slop', likes: 300 }, { text: 'AI voice again', likes: 60 }, ...filler(20)]),
    scanComments([{ text: 'This is AI generated', likes: 45 }, ...filler(20)]),
    { disabled: true },
  ]);
  assert.equal(broad.aiStrength, 2);
  assert.equal(broad.sampled, 2);
  assert.equal(broad.disabled, 1);
  assert.match(broad.aiExample, /ai slop/);

  const stray = mergeScans([
    scanComments([{ text: 'is this ai lol', likes: 1 }, ...filler(49)]),
    scanComments(filler(50)),
    scanComments([{ text: 'AI slop!!', likes: 0 }, ...filler(49)]),
  ]);
  assert.equal(stray.aiStrength, 1);

  const quiet = mergeScans([scanComments(filler(50)), scanComments(filler(50))]);
  assert.equal(quiet.aiStrength, 0);
  assert.equal(quiet.misleadingStrength, 0);
});

const established = {
  title: 'Technology Connections',
  handle: '@TechnologyConnections',
  desc: 'Videos about the stuff around you.',
  publishedAt: NOW - 11 * 365 * DAY,
  subs: 2_600_000,
  videoCount: 380,
};
const goodVideos = Array.from({ length: 6 }, (_, i) => ({ views: 2_000_000, likes: 45_000, durationSec: 1500, publishedAt: NOW - i * 20 * DAY }));

test('an established channel rates as trusted', () => {
  const rep = channelReputation(established, { now: NOW, videos: goodVideos, cadence: uploadCadence(goodVideos, { now: NOW }) });
  assert.equal(rep.tier, 'trusted', JSON.stringify(rep.factors));
  assert.ok(rep.factors.some((f) => f.code === 'age' && f.points > 0));
});

test('a young auto-handled channel with AI callouts and mass output rates as poor, with reasons', () => {
  const farm = { title: 'Cosmic Insights', handle: '@cosmicinsights-q6g', desc: '', publishedAt: NOW - 50 * DAY, subs: 3400, videoCount: 160 };
  const uploads = Array.from({ length: 50 }, (_, i) => ({ views: 8000, likes: 20, durationSec: 1800, publishedAt: NOW - i * 0.3 * DAY, title: `Episode ${i}` }));
  const comments = mergeScans([
    scanComments([{ text: 'AI slop, reported', likes: 88 }, { text: 'robot voice', likes: 12 }, ...filler(10)]),
    scanComments([{ text: 'this is ai generated', likes: 40 }, ...filler(10)]),
  ]);
  const rep = channelReputation(farm, { now: NOW, videos: uploads, cadence: uploadCadence(uploads, { now: NOW, saturated: true }), comments });
  assert.equal(rep.tier, 'poor');
  assert.equal(rep.score, 0);
  const codes = rep.factors.map((f) => f.code);
  for (const code of ['age', 'handle', 'cadence', 'comments-ai', 'output']) assert.ok(codes.includes(code), `missing ${code}: ${codes.join(', ')}`);
  assert.ok(rep.factors[0].points < 0, 'worst factor first');
});

test('newsrooms are not penalised for publishing many clips a day', () => {
  const news = { title: 'BBC News', handle: '@BBCNews', desc: 'News from the BBC.', publishedAt: NOW - 19 * 365 * DAY, subs: 18_000_000, videoCount: 30_000 };
  const clips = Array.from({ length: 30 }, (_, i) => ({ views: 40_000, likes: 200, durationSec: 240, categoryId: '25', publishedAt: NOW - i * 0.05 * DAY }));
  const rep = channelReputation(news, { now: NOW, videos: clips, cadence: uploadCadence(clips, { now: NOW, saturated: true }) });
  assert.ok(rep.score >= 50, JSON.stringify(rep.factors));
  assert.equal(rep.factors.some((f) => f.code === 'cadence' || f.code === 'output'), false);
});

test('a nod from a followed channel lifts an unknown one', () => {
  const small = { title: 'Lathe Notes', handle: '@lathenotes', desc: 'Machining projects.', publishedAt: NOW - 400 * DAY, subs: 2400, videoCount: 30 };
  const plain = channelReputation(small, { now: NOW });
  const featured = channelReputation(small, { now: NOW, trust: { featuredBy: ['This Old Tony'] } });
  assert.ok(featured.score >= plain.score + 25);
  assert.match(featured.factors.find((f) => f.code === 'featured').label, /This Old Tony/);
});

test('tiers', () => {
  assert.equal(reputationTier(85), 'trusted');
  assert.equal(reputationTier(55), 'fair');
  assert.equal(reputationTier(40), 'doubtful');
  assert.equal(reputationTier(10), 'poor');
});
