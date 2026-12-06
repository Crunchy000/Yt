// Orders the videos that passed the filters. A transparent weighted score:
// how much you watch the channel, how fresh the video is, how well it matches
// what you watch, its quality, and for new channels their reputation. Then a
// diversity pass so one channel cannot fill the page.

import { relevance } from './profile.js';
import { DAY } from './time.js';

const DISCOVERY_SHARE = { off: 0, some: 0.2, more: 0.35 };

function freshness(publishedAt, now, halfLifeDays) {
  if (!publishedAt) return 0.2;
  const age = Math.max(0, (now - publishedAt) / DAY);
  return Math.pow(0.5, age / halfLifeDays);
}

function lengthFit(seconds, typical) {
  if (!seconds || !typical) return 0.5;
  return Math.max(0, 1 - Math.abs(Math.log(seconds / typical)) / 3);
}

/**
 * Score one candidate and say why it is here.
 * @param {object} item   { video, verdict, channel, trust }
 */
export function scoreItem(item, { profile, idf, now }) {
  const { video, verdict, channel, trust } = item;
  const rel = relevance(video, profile, idf, channel?.title || video.channelTitle);
  const quality = (verdict.quality?.score ?? 60) / 100;
  const name = channel?.title || video.channelTitle || 'this channel';
  const why = [];

  if (verdict.followed) {
    const affinity = profile.affinity.get(video.channelId) || 0;
    const fresh = freshness(video.publishedAt, now, 5);
    const score = 0.4 * affinity + 0.3 * fresh + 0.15 * rel.score + 0.1 * quality + 0.05 * lengthFit(video.durationSec, profile.typicalDuration);
    const watchedCount = profile.watched.get(video.channelId)?.count || 0;
    if (watchedCount >= 5) why.push(`You've watched ${watchedCount} videos from ${name}`);
    else why.push(`From ${name}, which you follow`);
    if (rel.terms.length && rel.score > 0.3) why.push(`About ${rel.terms.join(', ')}`);
    return { score, relevance: rel, why, discovery: false };
  }

  const rep = (verdict.reputation?.score ?? 50) / 100;
  const fresh = freshness(video.publishedAt, now, 14);
  let score = 0.45 * rel.score + 0.2 * rep + 0.15 * quality + 0.15 * fresh + 0.05 * lengthFit(video.durationSec, profile.typicalDuration);
  if (trust?.featuredBy?.length) {
    why.push(`Featured by ${trust.featuredBy[0]}, which you follow`);
    score += 0.1;
  } else if (trust?.mentionedBy?.length) {
    why.push(`Mentioned by ${trust.mentionedBy[0]}, which you follow`);
    score += 0.06;
  }
  if (rel.terms.length) why.push(`Matches your interest in ${rel.terms.join(', ')}`);
  else if (rel.topic) why.push(`In ${rel.topic}, which you watch`);
  if (verdict.reputation?.tier === 'trusted') why.push(`${name} passed vetting with a good record`);
  return { score: score * 0.9, relevance: rel, why, discovery: true };
}

/**
 * Greedy diversity: each further video from a channel already on the page
 * counts for less, so the top of the feed is spread across channels.
 */
export function diversify(scored, { perChannelDecay = 0.55, limit = Infinity } = {}) {
  const pool = [...scored];
  const seen = new Map();
  const out = [];
  while (pool.length && out.length < limit) {
    let bestIndex = 0;
    let best = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const it = pool[i];
      const n = seen.get(it.video.channelId) || 0;
      const adjusted = it.rank.score * Math.pow(perChannelDecay, n);
      if (adjusted > best) {
        best = adjusted;
        bestIndex = i;
      }
    }
    const [picked] = pool.splice(bestIndex, 1);
    seen.set(picked.video.channelId, (seen.get(picked.video.channelId) || 0) + 1);
    out.push(picked);
  }
  return out;
}

/**
 * Build a view. Items must already be classified and visible.
 * @param {'foryou'|'subscriptions'|'discover'} view
 */
export function buildView(view, items, { profile, idf, now, settings }) {
  if (view === 'subscriptions') {
    return items
      .filter((it) => it.verdict.followed)
      .sort((a, b) => (b.video.publishedAt || 0) - (a.video.publishedAt || 0));
  }

  const scored = items.map((it) => ({ ...it, rank: scoreItem(it, { profile, idf, now }) }));

  if (view === 'discover') {
    return diversify(
      scored.filter((it) => it.rank.discovery && !it.verdict.watched && it.video.publishedAt >= now - 90 * DAY),
      { perChannelDecay: 0.3 },
    );
  }

  // For You: recent videos from followed channels, with new channels mixed in.
  const followed = diversify(scored.filter((it) => !it.rank.discovery && !it.verdict.watched && (it.video.publishedAt || 0) >= now - 45 * DAY));
  const share = DISCOVERY_SHARE[settings.discovery] ?? DISCOVERY_SHARE.some;
  if (!share) return followed;
  const discovery = diversify(
    scored.filter((it) => it.rank.discovery && !it.verdict.watched && it.video.publishedAt >= now - 60 * DAY && it.rank.relevance.score >= 0.15),
    { perChannelDecay: 0.3 },
  );
  const every = Math.max(2, Math.round(1 / share));
  const out = [];
  let f = 0;
  let d = 0;
  while (f < followed.length || d < discovery.length) {
    const slot = out.length + 1;
    const wantDiscovery = slot % every === 0 && slot > 2;
    if ((wantDiscovery && d < discovery.length) || f >= followed.length) out.push(discovery[d++]);
    else out.push(followed[f++]);
  }
  return out;
}
