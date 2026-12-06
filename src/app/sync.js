// Refresh pipeline: subscriptions first, then discovery and vetting of new
// channels. Spends quota carefully and stops early when the day's budget runs low.

import { videoEvidence, channelEvidence } from '../core/ai-detect.js';
import { uploadCadence, scanComments, mergeScans } from '../core/vetting.js';
import { shortInfo } from '../core/quality.js';
import { buildProfile, topInterests } from '../core/profile.js';
import { DAY, HOUR, median } from '../core/time.js';
import { friendlyError } from '../api/youtube.js';

const RESERVE = 400; // quota units kept back for browsing actions
const VET_EVERY = 30 * DAY;
const FEATURED_EVERY = 14 * DAY;
const SEARCH_EVERY = 3 * DAY;
const KEEP_RECENT = 60 * DAY;

async function pool(items, size, fn) {
  const out = [];
  let i = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

export function prepareVideo(v) {
  return { ...v, ai: videoEvidence(v) };
}

/**
 * Run one sync.
 * @param {object} app  { store, api, quota, settings, profile() }
 * @param {(msg: string) => void} progress
 */
export async function sync(app, progress = () => {}) {
  const { store, api, quota } = app;
  const now = Date.now();
  const report = { newVideos: 0, vetted: 0, discovered: 0, errors: [] };
  const budget = () => quota.left('main') > RESERVE;

  const subs = store.get('subs', []);
  const followed = new Set(subs.map((s) => s.channelId));
  if (!subs.length) return report;

  // 1. Channel details for subscriptions.
  const stale = subs.map((s) => s.channelId).filter((id) => !store.channels.get(id)?.uploads || now - (store.channels.get(id).fetchedAt || 0) > 7 * DAY);
  if (stale.length) {
    progress(`Loading ${stale.length} channels…`);
    await store.putChannels(await api.channels(stale));
  }

  // 2. New uploads from channels that are due a check, most-watched first.
  const profile = app.profile();
  const due = subs
    .map((s) => store.channels.get(s.channelId))
    .filter((c) => c?.uploads && (c.nextCheck || 0) <= now)
    .sort((a, b) => (profile.affinity.get(b.id) || 0) - (profile.affinity.get(a.id) || 0));
  const fresh = [];
  let checked = 0;
  await pool(due, 4, async (c) => {
    if (!budget()) return;
    try {
      const list = await app.api.uploads(c.uploads, 50);
      checked++;
      if (checked % 10 === 0) progress(`Checked ${checked} of ${due.length} channels…`);
      const dates = list.map((x) => x.publishedAt).filter(Boolean).sort((a, b) => b - a);
      const gaps = dates.slice(0, 10).map((d, i, arr) => (i ? arr[i - 1] - d : null)).filter((g) => g != null);
      const gap = median(gaps) ?? 7 * DAY;
      const interval = Math.min(24 * HOUR, Math.max(HOUR, gap / 4));
      c.nextCheck = now + interval;
      c.lastChecked = now;
      for (const it of list) if (it.publishedAt >= now - KEEP_RECENT && !store.videos.has(it.videoId)) fresh.push(it.videoId);
    } catch (err) {
      report.errors.push(friendlyError(err));
    }
  });
  await store.putChannels(due.map((c) => ({ id: c.id, nextCheck: c.nextCheck, lastChecked: c.lastChecked })));
  if (fresh.length) {
    progress(`Fetching ${fresh.length} new videos…`);
    const vids = (await api.videos(fresh)).map(prepareVideo);
    await store.putVideos(vids);
    report.newVideos = vids.length;
  }

  // 3. Discovery.
  if (app.settings().discovery !== 'off' && budget()) {
    try {
      await discover(app, { followed, profile: app.profile(true), now, progress, report, budget });
    } catch (err) {
      report.errors.push(friendlyError(err));
    }
  }

  await prune(store, followed, now);
  await store.set('lastSync', now);
  return report;
}

async function discover(app, { followed, profile, now, progress, report, budget }) {
  const { store, api, quota } = app;
  const trust = store.get('trust', {});
  const candidates = new Map(); // channelId -> { priority, videoIds:Set }
  const blocked = new Set(store.get('actions', {}).blocked || []);
  const want = (id, priority, videoId) => {
    if (!id || followed.has(id) || blocked.has(id)) return;
    const c = candidates.get(id) || { priority: 0, videoIds: new Set() };
    c.priority += priority;
    if (videoId) c.videoIds.add(videoId);
    candidates.set(id, c);
  };
  const nameOf = (id) => store.channels.get(id)?.title || 'a channel you follow';

  // Featured channels of the channels you follow.
  const featuredDue = [...followed].map((id) => store.channels.get(id)).filter((c) => c && now - (c.featuredAt || 0) > FEATURED_EVERY).slice(0, 25);
  if (featuredDue.length) progress('Looking at channels your channels recommend…');
  await pool(featuredDue, 4, async (c) => {
    if (!budget()) return;
    try {
      c.featured = await api.featuredChannels(c.id);
      c.featuredAt = now;
    } catch {
      c.featured = c.featured || [];
      c.featuredAt = now;
    }
  });
  await store.putChannels(featuredDue.map((c) => ({ id: c.id, featured: c.featured, featuredAt: c.featuredAt })));
  for (const id of followed) {
    for (const f of store.channels.get(id)?.featured || []) {
      if (followed.has(f)) continue;
      trust[f] ||= {};
      trust[f].featuredBy = [...new Set([...(trust[f].featuredBy || []), nameOf(id)])];
      want(f, 3);
    }
  }

  // @mentions in recent videos from channels you follow.
  const handles = store.get('handles', {});
  const mentions = new Map();
  for (const v of store.videos.values()) {
    if (!followed.has(v.channelId) || v.publishedAt < now - KEEP_RECENT) continue;
    for (const m of `${v.title} ${v.desc}`.matchAll(/(?<![\w@])@([\w.-]{3,30})/g)) {
      const h = `@${m[1].replace(/[.-]+$/, '')}`.toLowerCase();
      if (!mentions.has(h)) mentions.set(h, new Set());
      mentions.get(h).add(v.channelId);
    }
  }
  const unresolved = [...mentions.keys()].filter((h) => !(h in handles)).slice(0, 10);
  for (const h of unresolved) {
    if (!budget()) break;
    try {
      const ch = await api.channelByHandle(h);
      handles[h] = ch?.id || null;
      if (ch) await store.putChannels([ch]);
    } catch {
      handles[h] = null;
    }
  }
  await store.set('handles', handles);
  for (const [h, by] of mentions) {
    const id = handles[h];
    if (!id || followed.has(id) || by.has(id)) continue;
    trust[id] ||= {};
    trust[id].mentionedBy = [...new Set([...(trust[id].mentionedBy || []), ...[...by].map(nameOf)])];
    want(id, 2);
  }

  // Searches for your strongest interests.
  const log = store.get('searchLog', {});
  const terms = topInterests(profile, 30).map((t) => t.term).filter((t) => now - (log[t] || 0) > SEARCH_EVERY);
  const searches = Math.min(4, Math.max(0, quota.left('search') - 5));
  for (const [i, term] of terms.slice(0, searches).entries()) {
    progress(`Searching for “${term}”…`);
    try {
      const hits = await api.search(term, { publishedAfter: new Date(now - 30 * DAY).toISOString(), duration: i % 2 ? 'long' : 'medium' });
      log[term] = now;
      for (const h of hits) want(h.channelId, 1, h.videoId);
    } catch (err) {
      report.errors.push(friendlyError(err));
      break;
    }
  }
  await store.set('searchLog', log);
  await store.set('trust', trust);

  // Vet the most promising unvetted channels.
  const toVet = [...candidates.entries()]
    .filter(([id]) => now - (store.channels.get(id)?.vet?.at || 0) > VET_EVERY)
    .sort((a, b) => b[1].priority - a[1].priority)
    .slice(0, 15);
  report.discovered = candidates.size;
  if (!toVet.length) return;
  progress(`Vetting ${toVet.length} new channels…`);
  const missing = toVet.map(([id]) => id).filter((id) => !store.channels.get(id)?.uploads);
  if (missing.length) await store.putChannels(await api.channels(missing));
  await pool(toVet, 3, async ([id, cand]) => {
    if (!budget()) return;
    const c = store.channels.get(id);
    if (!c?.uploads) return;
    try {
      await vetChannel(app, c, [...cand.videoIds], now);
      report.vetted++;
    } catch (err) {
      report.errors.push(friendlyError(err));
    }
  });
}

/** Look a channel over: its uploads, how often it posts, and what viewers say in the top comments. */
export async function vetChannel(app, channel, extraVideoIds, now) {
  const { api, store } = app;
  const list = await api.uploads(channel.uploads, 50);
  const ids = [...new Set([...list.map((x) => x.videoId), ...extraVideoIds])].slice(0, 50);
  const videos = (await api.videos(ids)).map(prepareVideo);
  const longForm = videos.filter((v) => !shortInfo(v).short && !v.live).sort((a, b) => b.publishedAt - a.publishedAt);
  const oldest = Math.min(...list.map((x) => x.publishedAt || now));
  const cadence = uploadCadence(videos, { now, saturated: list.length >= 50 && oldest > now - 30 * DAY, channelCreatedAt: channel.publishedAt });

  let comments = null;
  if (app.settings().vetComments) {
    const picks = longForm.slice(0, 10).filter((v) => v.comments !== 0).sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 2);
    const scans = [];
    for (const v of picks) {
      const top = await api.topComments(v.id, 50);
      scans.push(top ? scanComments(top, { videoAboutAI: v.ai.aboutAI }) : { disabled: true });
    }
    comments = mergeScans(scans);
  }

  const sample = videos.map((v) => ({ views: v.views, likes: v.likes, durationSec: v.durationSec, aspect: v.aspect, categoryId: v.categoryId, publishedAt: v.publishedAt, title: v.title, ai: { score: v.ai.score }, dstat: v.dstat }));
  await store.putChannels([{ id: channel.id, vet: { at: now, cadence, comments, sample } }]);
  const keep = new Set(extraVideoIds);
  await store.putVideos(videos.filter((v) => keep.has(v.id) || longForm.slice(0, 12).includes(v)));
}

async function prune(store, followed, now) {
  const history = new Set(store.get('history', []).slice(0, 2000).map((h) => h.videoId));
  const old = [];
  for (const v of store.videos.values()) {
    const limit = followed.has(v.channelId) ? 120 * DAY : 90 * DAY;
    if ((v.publishedAt || 0) < now - limit && !history.has(v.id)) old.push(v.id);
  }
  if (old.length) await store.deleteVideos(old);
}

/** Channel evidence for the AI filter, using what is known about the channel. */
export function evidenceFor(store, channel, { followed, markedAI }) {
  if (!channel) return null;
  const videos = followed ? [...store.videos.values()].filter((v) => v.channelId === channel.id).slice(-30) : channel.vet?.sample || [];
  return channelEvidence(channel, { videos, vetting: channel.vet, markedAI });
}

export { buildProfile };
