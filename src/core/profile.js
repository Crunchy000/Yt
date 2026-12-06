// Interest profile: what the person likes, built only from what they did.
// Subscriptions, watch history (imported or recorded in the app), likes and
// "not interested" clicks. Plain weighted counts with recency decay; no model.

import { terms as extractTerms, normalize } from './text.js';
import { DAY } from './time.js';

export const CATEGORY_NAMES = {
  1: 'Film & Animation', 2: 'Cars & Vehicles', 10: 'Music', 15: 'Pets & Animals', 17: 'Sports', 18: 'Short Movies', 19: 'Travel & Events',
  20: 'Gaming', 21: 'Videoblogging', 22: 'People & Blogs', 23: 'Comedy', 24: 'Entertainment', 25: 'News & Politics', 26: 'Howto & Style',
  27: 'Education', 28: 'Science & Technology', 29: 'Nonprofits & Activism', 30: 'Movies', 35: 'Documentary', 43: 'Shows', 44: 'Trailers',
};

/** "https://en.wikipedia.org/wiki/Video_game_culture" → "Video game culture". */
export function topicName(url) {
  const m = /\/wiki\/([^?#]+)/.exec(String(url || ''));
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]).replace(/_/g, ' ').replace(/\s*\([^)]*\)\s*$/, '');
  } catch {
    return m[1].replace(/_/g, ' ');
  }
}

const HALF_LIFE_DAYS = 120;
const MAX_TERMS = 400;

function decay(at, now) {
  if (!at) return 0.35; // undated evidence counts, but not much
  const ageDays = Math.max(0, (now - at) / DAY);
  return Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
}

/** The words of a channel's own name, which should not count as interests in its video titles. */
function ownName(channelTitle) {
  return new Set(normalize(channelTitle).split(' ').filter((w) => w.length > 1));
}

/** Content words and phrases of a video, without the channel's own name. */
export function videoTerms(video, channelTitle) {
  const own = ownName(channelTitle || video.channelTitle);
  const text = [video.title, (video.tags || []).slice(0, 12).join(' , ')].filter(Boolean).join(' . ');
  const { unigrams, bigrams } = extractTerms(text);
  const keep = (t) => !t.split(' ').some((w) => own.has(w));
  return [...unigrams.filter(keep), ...bigrams.filter(keep)];
}

/**
 * Build the profile.
 *
 * @param {object} input
 * @param {object[]} input.subs        { channelId, title }
 * @param {object[]} input.history     { videoId, channelId, channelTitle, title, at, count }
 * @param {Map<string, object>} input.videos     known videos by id (for tags, topics, categories)
 * @param {Map<string, object>} input.channels   known channels by id
 * @param {object[]} [input.liked]     videos the person liked on YouTube
 * @param {object[]} [input.disliked]  videos marked "not interested" in the app
 * @param {number} input.now
 */
export function buildProfile({ subs = [], history = [], videos = new Map(), channels = new Map(), liked = [], disliked = [], now }) {
  const channelScore = new Map();
  const termWeight = new Map();
  const topicWeight = new Map();
  const categoryWeight = new Map();
  const langWeight = new Map();
  const durations = [];
  const subscribed = new Set(subs.map((s) => s.channelId));
  const watched = new Map();

  const bump = (map, key, w) => {
    if (!key || !Number.isFinite(w) || w === 0) return;
    map.set(key, (map.get(key) || 0) + w);
  };
  const absorbVideo = (video, w, channelTitle) => {
    for (const t of videoTerms(video, channelTitle)) bump(termWeight, t, t.includes(' ') ? w * 1.5 : w);
    for (const url of video.topics || []) bump(topicWeight, topicName(url), w);
    if (video.categoryId) bump(categoryWeight, String(video.categoryId), w);
    if (video.lang) bump(langWeight, video.lang.slice(0, 2).toLowerCase(), w);
  };

  for (const h of history) {
    const w = decay(h.at, now) * (1 + Math.log2(Math.max(1, h.count || 1)));
    const known = videos.get(h.videoId);
    const video = known || { title: h.title };
    const channelId = h.channelId || known?.channelId;
    const channelTitle = h.channelTitle || known?.channelTitle || channels.get(channelId)?.title;
    if (channelId) {
      bump(channelScore, channelId, w);
      const entry = watched.get(channelId) || { count: 0, last: 0 };
      entry.count += 1;
      entry.last = Math.max(entry.last, h.at || 0);
      watched.set(channelId, entry);
    }
    absorbVideo(video, w, channelTitle);
    if (known?.durationSec && known.durationSec > 60) durations.push(known.durationSec);
  }

  for (const v of liked) {
    const w = 1.5 * decay(v.at, now);
    if (v.channelId) bump(channelScore, v.channelId, w);
    absorbVideo(v, w, v.channelTitle);
  }

  // Subscribing says "I like this channel", a little less than watching does.
  const historyWeight = [...channelScore.values()].reduce((a, b) => a + b, 0);
  const subWeight = historyWeight > 0 ? Math.max(0.5, historyWeight / Math.max(20, channelScore.size) / 2) : 1;
  for (const s of subs) {
    bump(channelScore, s.channelId, subWeight);
    const ch = channels.get(s.channelId);
    const name = ch?.title || s.title;
    const own = ownName(name);
    const keywords = extractTerms(`${ch?.keywords || ''}`);
    for (const t of [...keywords.unigrams, ...keywords.bigrams]) if (!t.split(' ').some((w) => own.has(w))) bump(termWeight, t, 0.25 * subWeight);
    for (const url of ch?.topics || []) bump(topicWeight, topicName(url), 0.5 * subWeight);
  }

  // Without a watch history, a followed channel's own uploads are the best evidence of what the person follows it for.
  if (!history.length && !liked.length) {
    for (const v of videos.values()) {
      if (!subscribed.has(v.channelId)) continue;
      absorbVideo(v, 0.15 * decay(v.publishedAt, now), v.channelTitle);
    }
  }

  for (const v of disliked) {
    for (const t of videoTerms(v, v.channelTitle)) bump(termWeight, t, -0.6);
  }

  // Keep the strongest terms, scaled so that the top term is 1.
  const sorted = [...termWeight.entries()].filter(([, w]) => w > 0).sort((a, b) => b[1] - a[1]).slice(0, MAX_TERMS);
  const top = sorted.length ? sorted[0][1] : 1;
  const terms = new Map(sorted.map(([t, w]) => [t, w / top]));
  const negative = new Map([...termWeight.entries()].filter(([, w]) => w < 0));

  const maxChannel = Math.max(1e-9, ...channelScore.values());
  const affinity = new Map([...channelScore.entries()].map(([id, w]) => [id, Math.min(1, Math.sqrt(w / maxChannel))]));

  durations.sort((a, b) => a - b);
  return {
    builtAt: now,
    affinity,
    subscribed,
    watched,
    terms,
    negative,
    topics: normalizeMap(topicWeight),
    categories: normalizeMap(categoryWeight),
    languages: normalizeMap(langWeight),
    typicalDuration: durations.length ? durations[Math.floor(durations.length / 2)] : null,
    counts: { subs: subs.length, history: history.length, liked: liked.length, terms: terms.size },
  };
}

function normalizeMap(map) {
  const max = Math.max(1e-9, ...map.values());
  return new Map([...map.entries()].filter(([, w]) => w > 0).map(([k, w]) => [k, w / max]));
}

/**
 * Document frequency of terms across a pool of videos, so that words every
 * video shares ("review", "build") count for less than distinctive ones.
 */
export function inverseFrequency(pool) {
  const df = new Map();
  let n = 0;
  for (const v of pool) {
    n += 1;
    for (const t of new Set(videoTerms(v, v.channelTitle))) df.set(t, (df.get(t) || 0) + 1);
  }
  return { idf: (t) => Math.log((n + 1) / ((df.get(t) || 0) + 1)) + 1, size: n };
}

/**
 * How well a video matches the profile, 0–1, with the terms that matched.
 */
export function relevance(video, profile, idf, channelTitle) {
  const vt = videoTerms(video, channelTitle || video.channelTitle);
  let sum = 0;
  const matched = [];
  for (const t of vt) {
    const w = profile.terms.get(t);
    if (w) {
      const s = w * (idf ? idf(t) : 1);
      sum += s;
      matched.push([t, s]);
    }
    const neg = profile.negative.get(t);
    if (neg) sum += neg;
  }
  const lengthNorm = Math.sqrt(Math.max(4, vt.length));
  let score = sum / lengthNorm;
  let topicHit = null;
  for (const url of video.topics || []) {
    const name = topicName(url);
    const w = profile.topics.get(name);
    if (w) {
      score += 0.35 * w;
      if (!topicHit || w > topicHit[1]) topicHit = [name, w];
    }
  }
  if (video.categoryId) score += 0.15 * (profile.categories.get(String(video.categoryId)) || 0);
  matched.sort((a, b) => b[1] - a[1]);
  // Prefer phrases over the single words they contain when explaining.
  const shown = [];
  for (const [t] of matched) {
    if (shown.some((s) => s.includes(t) || t.includes(s))) continue;
    shown.push(t);
    if (shown.length === 3) break;
  }
  return { score: 1 - Math.exp(-Math.max(0, score) * 1.6), terms: shown, topic: topicHit?.[0] || null };
}

/** The person's strongest interests, for discovery searches and the profile screen. */
export function topInterests(profile, count = 20) {
  const out = [];
  for (const [t, w] of profile.terms) {
    if (out.some((o) => o.term.includes(t) || t.includes(o.term))) continue;
    out.push({ term: t, weight: w });
    if (out.length >= count) break;
  }
  return out;
}
