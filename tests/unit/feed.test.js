import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProfile, relevance, inverseFrequency, topInterests, videoTerms, topicName } from '../../src/core/profile.js';
import { classify, DEFAULT_SETTINGS, summarizeHidden } from '../../src/core/filter.js';
import { buildView, diversify } from '../../src/core/rank.js';
import { videoEvidence } from '../../src/core/ai-detect.js';
import { describeText } from '../../src/core/text.js';
import { DAY } from '../../src/core/time.js';

const NOW = Date.parse('2026-12-06T12:00:00Z');

const history = [
  ...Array.from({ length: 8 }, (_, i) => ({ videoId: `l${i}`, channelId: 'UCtony', channelTitle: 'This Old Tony', title: `Lathe tooling tricks part ${i}`, at: NOW - i * 3 * DAY })),
  ...Array.from({ length: 4 }, (_, i) => ({ videoId: `s${i}`, channelId: 'UCsed', channelTitle: 'Smarter Every Day', title: `Rocket engine slow motion - Smarter Every Day ${300 + i}`, at: NOW - i * 10 * DAY })),
  { videoId: 'old', channelId: 'UCcook', channelTitle: 'Cooking Old', title: 'Sourdough bread starter guide', at: NOW - 900 * DAY },
];

const profile = buildProfile({ subs: [{ channelId: 'UCtony' }, { channelId: 'UCsed' }], history, now: NOW });

test('profile: frequent recent interests lead, old ones fade, channel names are not interests', () => {
  const top = topInterests(profile, 5).map((t) => t.term);
  assert.ok(top.some((t) => t.includes('lathe')), top.join(', '));
  assert.ok(!profile.terms.has('smarter'), 'a channel’s own name is not an interest');
  assert.ok((profile.terms.get('sourdough') || 0) < (profile.terms.get('lathe') || 0) / 5);
  assert.ok(profile.affinity.get('UCtony') > profile.affinity.get('UCsed'));
  assert.equal(profile.affinity.get('UCtony'), 1);
  assert.equal(profile.watched.get('UCtony').count, 8);
});

test('profile: relevance ranks on-topic videos above off-topic ones and explains the match', () => {
  const pool = [
    { title: 'Lathe tooling for beginners', channelTitle: 'Shop Notes' },
    { title: 'Five minute makeup routine', channelTitle: 'Glam' },
    { title: 'Building a rocket engine test stand', channelTitle: 'Garage Rockets' },
  ];
  const { idf } = inverseFrequency(pool);
  const [lathe, makeup, rocket] = pool.map((v) => relevance(v, profile, idf));
  assert.ok(lathe.score > rocket.score && rocket.score > makeup.score, `${lathe.score} ${rocket.score} ${makeup.score}`);
  assert.equal(makeup.score, 0);
  assert.ok(lathe.terms.includes('lathe tooling'), lathe.terms.join(', '));
});

test('profile: "not interested" pushes a topic down; no history falls back to followed uploads', () => {
  const withDislike = buildProfile({ history, disliked: [{ title: 'Lathe tooling drama', channelTitle: 'X' }], now: NOW });
  assert.ok(withDislike.negative.get('drama') < 0);

  const videos = new Map([['v1', { id: 'v1', channelId: 'UCa', channelTitle: 'Bike Shop', title: 'Wheel truing basics', publishedAt: NOW - DAY }]]);
  const cold = buildProfile({ subs: [{ channelId: 'UCa' }], videos, now: NOW });
  assert.ok(cold.terms.has('wheel truing'));
});

test('topic names from Wikipedia URLs', () => {
  assert.equal(topicName('https://en.wikipedia.org/wiki/Video_game_culture'), 'Video game culture');
  assert.equal(topicName('https://en.wikipedia.org/wiki/Pop_music_(genre)'), 'Pop music');
  assert.equal(topicName('nonsense'), null);
  assert.deepEqual(videoTerms({ title: 'Tom Scott visits a dam', channelTitle: 'Tom Scott' }), ['visits', 'dam']);
  assert.deepEqual(videoTerms({ title: 'Tom Scott: hydro dam tour', channelTitle: 'Tom Scott' }), ['hydro', 'dam', 'tour', 'hydro dam', 'dam tour']);
});

// --- Filter -----------------------------------------------------------------

const mk = (id, over = {}) => {
  const v = { id, channelId: 'UCtony', channelTitle: 'This Old Tony', title: 'Lathe chuck rebuild', desc: 'Rebuilding a three-jaw chuck from scratch.', durationSec: 900, views: 50000, likes: 1500, comments: 100, publishedAt: NOW - DAY, ...over };
  v.dstat = describeText(v.desc);
  v.ai = videoEvidence(v);
  return v;
};
const ctx = (over = {}) => ({
  settings: { ...DEFAULT_SETTINGS },
  followed: new Set(['UCtony']),
  blocked: new Set(),
  allowed: new Set(),
  dismissed: new Set(),
  watched: new Set(),
  vetted: false,
  ...over,
});
const codes = (r) => r.reasons.map((x) => x.code);

test('filter: an ordinary followed video is shown', () => {
  const r = classify(mk('a'), ctx());
  assert.equal(r.visible, true, JSON.stringify(r.reasons));
  assert.equal(r.followed, true);
});

test('filter: Shorts, upcoming, muted words and AI are hidden with reasons', () => {
  assert.deepEqual(codes(classify(mk('a', { durationSec: 40 }), ctx())), ['shorts']);
  assert.deepEqual(codes(classify(mk('a', { live: 'upcoming', durationSec: null }), ctx())), ['upcoming']);
  const muted = classify(mk('a', { title: 'Election night special' }), ctx({ settings: { ...DEFAULT_SETTINGS, mutedWords: ['election'] } }));
  assert.deepEqual(codes(muted), ['muted']);
  const ai = classify(mk('a', { title: 'Lathe history (AI Generated)' }), ctx());
  assert.ok(codes(ai).includes('ai'));
  assert.match(ai.reasons.find((x) => x.code === 'ai').detail, /AI/);
});

test('filter: videos about AI are kept unless the person hides the topic', () => {
  const v = mk('a', { title: 'The problem with AI art' });
  assert.equal(classify(v, ctx()).visible, true);
  assert.deepEqual(codes(classify(v, ctx({ settings: { ...DEFAULT_SETTINGS, hideAITopic: true } }))), ['ai-topic']);
});

test('filter: new channels wait for vetting, then need a passing reputation', () => {
  const stranger = mk('b', { channelId: 'UCnew', channelTitle: 'New Shop' });
  assert.deepEqual(codes(classify(stranger, ctx())), ['pending']);
  const poor = { score: 20, tier: 'poor', factors: [{ points: -30, label: 'Channel is only 3 weeks old' }] };
  const r = classify(stranger, ctx({ vetted: true, reputation: poor }));
  assert.deepEqual(codes(r), ['reputation']);
  assert.match(r.reasons[0].detail, /3 weeks/);
  assert.equal(classify(stranger, ctx({ vetted: true, reputation: { score: 72, tier: 'trusted', factors: [] } })).visible, true);
});

test('filter: an allowed channel skips AI, quality and vetting; a block always wins', () => {
  const v = mk('c', { channelId: 'UCnew', title: 'Made with AI: lathe dreams', likes: 10 });
  assert.equal(classify(v, ctx({ allowed: new Set(['UCnew']) })).visible, true);
  const blocked = classify(mk('d'), ctx({ blocked: new Set(['UCtony']), revealed: true }));
  assert.equal(blocked.visible, false);
});

test('filter: "show anyway" lifts content filters for one video', () => {
  const v = mk('e', { title: 'AI Generated Lathe Short Film' });
  assert.equal(classify(v, ctx()).visible, false);
  assert.equal(classify(v, ctx({ revealed: true })).visible, true);
});

test('filter: followed channels get a lower quality bar than strangers', () => {
  const meh = mk('f', { title: '😱 Lathe fail, gone wrong', likes: 150 });
  const followed = classify(meh, ctx());
  const stranger = classify({ ...meh, channelId: 'UCnew' }, ctx({ vetted: true, reputation: { score: 80, factors: [] } }));
  assert.ok(followed.quality.score >= 30 && followed.quality.score < 50, `score ${followed.quality.score}`);
  assert.equal(followed.visible, true);
  assert.ok(codes(stranger).includes('quality'));
});

test('summarizeHidden groups by main reason and counts pending separately', () => {
  const results = [
    { verdict: classify(mk('1', { durationSec: 30 }), ctx()) },
    { verdict: classify(mk('2', { durationSec: 30 }), ctx()) },
    { verdict: classify(mk('3', { channelId: 'UCx' }), ctx()) },
    { verdict: classify(mk('4'), ctx()) },
  ];
  const { groups, pending } = summarizeHidden(results);
  assert.equal(groups.get('shorts').length, 2);
  assert.equal(pending, 1);
  assert.equal(groups.size, 1);
});

// --- Ranking ------------------------------------------------------------------

function item(id, channelId, over = {}, verdictOver = {}) {
  const video = mk(id, { channelId, channelTitle: channelId, ...over });
  const followed = channelId.startsWith('UCf');
  return {
    video,
    channel: { title: channelId },
    verdict: { visible: true, followed, watched: false, quality: { score: 65 }, reputation: followed ? null : { score: 70, tier: 'trusted' }, reasons: [], ...verdictOver },
  };
}

test('diversity: one prolific channel cannot fill the top of the feed', () => {
  const scored = [
    ...Array.from({ length: 6 }, (_, i) => ({ video: { channelId: 'A' }, rank: { score: 0.9 - i * 0.01 }, id: `a${i}` })),
    { video: { channelId: 'B' }, rank: { score: 0.6 }, id: 'b' },
    { video: { channelId: 'C' }, rank: { score: 0.5 }, id: 'c' },
  ];
  const out = diversify(scored).map((x) => x.id);
  assert.equal(out[0], 'a0');
  assert.ok(out.indexOf('b') <= 2 && out.indexOf('c') <= 3, out.join(' '));
});

test('For You mixes vetted discoveries in at the chosen share; Subscriptions stays chronological', () => {
  const prof = buildProfile({
    subs: ['UCf1', 'UCf2', 'UCf3'].map((channelId) => ({ channelId })),
    history: Array.from({ length: 6 }, (_, i) => ({ videoId: `h${i}`, channelId: `UCf${(i % 3) + 1}`, title: 'Lathe chuck rebuild', at: NOW - i * DAY })),
    now: NOW,
  });
  const items = [];
  for (let i = 0; i < 12; i++) items.push(item(`f${i}`, `UCf${(i % 3) + 1}`, { publishedAt: NOW - i * 0.5 * DAY }));
  for (let i = 0; i < 6; i++) items.push(item(`d${i}`, `UCd${i}`, { title: 'Lathe chuck repair for beginners', publishedAt: NOW - i * DAY }));
  const { idf } = inverseFrequency(items.map((x) => x.video));

  const some = buildView('foryou', items, { profile: prof, idf, now: NOW, settings: { ...DEFAULT_SETTINGS, discovery: 'some' } });
  assert.equal(some.length, 18);
  const firstTen = some.slice(0, 10).filter((x) => x.rank.discovery).length;
  assert.ok(firstTen >= 1 && firstTen <= 3, `discoveries in first ten: ${firstTen}`);
  assert.match(some.find((x) => x.rank.discovery).rank.why.join(' '), /Matches your interest in .*lathe/);

  const off = buildView('foryou', items, { profile: prof, idf, now: NOW, settings: { ...DEFAULT_SETTINGS, discovery: 'off' } });
  assert.equal(off.filter((x) => x.rank.discovery).length, 0);

  const subs = buildView('subscriptions', items, { profile: prof, idf, now: NOW, settings: DEFAULT_SETTINGS });
  assert.equal(subs.length, 12);
  assert.ok(subs.every((x, i) => i === 0 || subs[i - 1].video.publishedAt >= x.video.publishedAt));

  const discover = buildView('discover', items, { profile: prof, idf, now: NOW, settings: DEFAULT_SETTINGS });
  assert.equal(discover.length, 6);
  assert.ok(discover.every((x) => x.rank.discovery));
});

test('a featured-by nod is shown as the reason', () => {
  const prof = buildProfile({ subs: [{ channelId: 'UCf1' }], now: NOW });
  const it = { ...item('x', 'UCd9'), trust: { featuredBy: ['This Old Tony'] } };
  const [ranked] = buildView('discover', [it], { profile: prof, idf: null, now: NOW, settings: DEFAULT_SETTINGS });
  assert.match(ranked.rank.why[0], /Featured by This Old Tony/);
});
