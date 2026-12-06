import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortInfo, clickbait, videoQuality, QUALITY_LEVELS } from '../../src/core/quality.js';
import { describeText } from '../../src/core/text.js';

test('Shorts: hashtag, vertical under three minutes, or a minute or less when the shape is unknown', () => {
  assert.equal(shortInfo({ title: 'Ohio is a piano #shorts', durationSec: 40 }).short, true);
  assert.equal(shortInfo({ title: 'Cat', desc: 'lol #Shorts', durationSec: 300 }).short, true);
  assert.equal(shortInfo({ title: 'Clip', durationSec: 150, aspect: 0.5625 }).short, true);
  assert.equal(shortInfo({ title: 'Clip', durationSec: 150, aspect: 1.78 }).short, false);
  assert.equal(shortInfo({ title: 'Clip', durationSec: 45, aspect: 1.78 }).short, false, 'a short landscape clip is not a Short');
  assert.equal(shortInfo({ title: 'Clip', durationSec: 59 }).short, true);
  assert.equal(shortInfo({ title: 'Clip', durationSec: 150 }).short, false);
  assert.equal(shortInfo({ title: 'Live now', durationSec: null }).short, false);
  assert.equal(shortInfo({ title: 'My #shortstory collection', durationSec: 900 }).short, false);
});

test('ordinary titles score as plain, including one emphasised word or an acronym', () => {
  for (const title of [
    'Why Runways Have to Be Repainted',
    'INSIDE a Nuclear Reactor Core - Smarter Every Day 317',
    "NASA's Next Monster Telescope",
    'The Plane That\'s 38% Nose',
    'Macbook PROLED Review: It\'s Not About That',
    'Primitive Technology: Iron Prill Welding Experiment',
    'How the Channel Tunnel Works',
    'BBC News at Ten | UK and world headlines',
    '東京の夜景を歩く',
  ]) {
    assert.ok(clickbait(title).score <= 0.1, `${title}: ${JSON.stringify(clickbait(title))}`);
  }
});

test('content-farm titles score as bait', () => {
  // Real titles sampled from public feeds, December 2026.
  for (const title of [
    '😌 PARENTING HACKS & GADGETS FOR AN EASIER DAY 👨‍👩‍👧',
    '🎀 CUTE SQUISHY SCHOOL CRAFTS & DIY 💖',
    'December is Here!❄️🎄DIY Unimaginable ideas and crafts for your home!😱✨',
    'They Found Something Terrifying at the Bottom of Lake Tahoe',
    'Voyager Found Something Scary at the Edge of the Solar System',
  ]) {
    assert.ok(clickbait(title).score >= 0.3, `${title}: ${clickbait(title).score}`);
  }
  assert.ok(clickbait("YOU WON'T BELIEVE WHAT HAPPENED NEXT!!! 😱😱😱").score >= 0.9);
});

test('bait signals explain themselves', () => {
  const { signals } = clickbait('YOU WONT BELIEVE THIS 😱😱');
  const labels = signals.map((s) => s.label).join(' | ');
  assert.match(labels, /capitals/);
  assert.match(labels, /emoji/);
  assert.match(labels, /Bait wording/);
});

const video = (over) => ({ title: 'How the Channel Tunnel Works', views: 100000, likes: 1500, comments: 300, dstat: describeText('A long and useful description with links. https://example.com'), ...over });

test('like ratio moves quality both ways, calibrated to 2026 view counting', () => {
  const base = videoQuality(video({})).score;
  assert.ok(videoQuality(video({ likes: 4500 })).score > base, '4.5% beats 1.5%');
  assert.ok(videoQuality(video({ likes: 400 })).score < base, '0.4% trails 1.5%');
  assert.ok(videoQuality(video({ views: 3593883, likes: 837 })).score <= 40, 'paid promotion signature');
  assert.equal(videoQuality(video({ views: 500, likes: 1 })).score, videoQuality(video({ views: 500, likes: 100 })).score, 'too few views to judge');
});

test('quality is bounded and explained', () => {
  const worst = videoQuality(video({ title: '😱😱 YOU WONT BELIEVE THIS 😱😱 GONE WRONG!!!', views: 2_000_000, likes: 100, comments: null, dstat: describeText('') }));
  assert.ok(worst.score >= 0 && worst.score <= 20, `got ${worst.score}`);
  assert.ok(worst.signals.length >= 3);
  assert.ok(worst.signals[0].points <= worst.signals.at(-1).points, 'worst factor first');
  const best = videoQuality(video({ likes: 9000 }));
  assert.ok(best.score <= 100 && best.score >= 70);
});

test('levels: unknown channels face a higher bar than followed ones', () => {
  for (const level of ['lenient', 'balanced', 'strict']) {
    assert.ok(QUALITY_LEVELS[level].unknown > QUALITY_LEVELS[level].followed, level);
  }
  assert.ok(QUALITY_LEVELS.lenient.unknown < QUALITY_LEVELS.balanced.unknown && QUALITY_LEVELS.balanced.unknown < QUALITY_LEVELS.strict.unknown);
});
