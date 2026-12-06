// YouTube Data API v3 client: API key for public data, optional OAuth token
// for your own subscriptions and likes. Tracks quota use per bucket.

import { parseDuration, toCount, toTime, pacificDay } from '../core/time.js';
import { describeText, clipDescription } from '../core/text.js';

const BASE = 'https://youtube.googleapis.com/youtube/v3';
export const DAILY_QUOTA = { main: 10000, search: 100 };

export class ApiError extends Error {
  constructor(status, reason, message) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

export function friendlyError(err) {
  if (!(err instanceof ApiError)) return err?.message || String(err);
  switch (err.reason) {
    case 'API_KEY_INVALID':
    case 'keyInvalid':
      return 'The API key was rejected. Check it in Settings.';
    case 'quotaExceeded':
    case 'RATE_LIMIT_EXCEEDED':
      return 'Today’s YouTube API quota is used up. It resets at midnight Pacific time.';
    case 'accessNotConfigured':
    case 'SERVICE_DISABLED':
      return 'YouTube Data API v3 is not enabled for this API key’s Google Cloud project.';
    case 'API_KEY_HTTP_REFERRER_BLOCKED':
      return 'The API key does not allow requests from this website. Add this address to the key’s website restrictions.';
    case 'authError':
    case 'unauthorized':
      return 'Google sign-in expired. Sign in again.';
    default:
      return err.message;
  }
}

export class YouTube {
  /**
   * @param {object} opts
   * @param {() => string} opts.key           API key
   * @param {() => string|null} [opts.token]  OAuth access token
   * @param {(bucket: string, cost: number) => void} [opts.onQuota]
   * @param {typeof fetch} [opts.fetch]
   */
  constructor({ key, token = () => null, onQuota = () => {}, fetch: f }) {
    this.key = key;
    this.token = token;
    this.onQuota = onQuota;
    this.fetch = f || ((...a) => globalThis.fetch(...a));
  }

  async get(path, params, { bucket = 'main', auth = false } = {}) {
    const url = new URL(`${BASE}/${path}`);
    for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, v);
    const headers = {};
    const token = auth ? this.token() : null;
    if (auth && !token) throw new ApiError(401, 'authError', 'Sign in with Google first.');
    if (token) headers.Authorization = `Bearer ${token}`;
    else url.searchParams.set('key', this.key());
    this.onQuota(bucket, 1);
    const res = await this.fetch(url.toString(), { headers });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = body.error || {};
      const reason = e.details?.find((d) => d.reason)?.reason || e.errors?.[0]?.reason || 'error';
      throw new ApiError(res.status, reason, e.message || `YouTube API error ${res.status}`);
    }
    return body;
  }

  /** Channels by id, 50 per call. */
  async channels(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 50) {
      const r = await this.get('channels', { part: 'snippet,statistics,contentDetails,brandingSettings,topicDetails', id: ids.slice(i, i + 50).join(','), maxResults: 50 });
      out.push(...(r.items || []).map(normChannel));
    }
    return out;
  }

  async channelByHandle(handle) {
    const r = await this.get('channels', { part: 'snippet,statistics,contentDetails,brandingSettings,topicDetails', forHandle: handle });
    return r.items?.[0] ? normChannel(r.items[0]) : null;
  }

  /** Latest uploads of a channel: [{ videoId, publishedAt }]. */
  async uploads(uploadsPlaylistId, max = 50) {
    try {
      const r = await this.get('playlistItems', { part: 'contentDetails', playlistId: uploadsPlaylistId, maxResults: Math.min(50, max) });
      return (r.items || []).map((it) => ({ videoId: it.contentDetails.videoId, publishedAt: toTime(it.contentDetails.videoPublishedAt) }));
    } catch (err) {
      if (err.status === 404) return [];
      throw err;
    }
  }

  /** Full video details, 50 per call. */
  async videos(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 50) {
      const r = await this.get('videos', { part: 'snippet,contentDetails,statistics,status,topicDetails,player,liveStreamingDetails,paidProductPlacementDetails', id: ids.slice(i, i + 50).join(','), maxWidth: 400 });
      out.push(...(r.items || []).map(normVideo));
    }
    return out;
  }

  /** Channels featured on a channel's page. */
  async featuredChannels(channelId) {
    const r = await this.get('channelSections', { part: 'snippet,contentDetails', channelId });
    const ids = new Set();
    for (const s of r.items || []) for (const id of s.contentDetails?.channels || []) ids.add(id);
    ids.delete(channelId);
    return [...ids];
  }

  /** Top comments of a video: [{ text, likes }], or null when comments are off. */
  async topComments(videoId, max = 50) {
    try {
      const r = await this.get('commentThreads', { part: 'snippet', videoId, order: 'relevance', maxResults: max, textFormat: 'plainText' });
      return (r.items || []).map((t) => {
        const c = t.snippet.topLevelComment.snippet;
        return { text: c.textOriginal || c.textDisplay || '', likes: c.likeCount || 0 };
      });
    } catch (err) {
      if (err.status === 403 || err.status === 404) return null;
      throw err;
    }
  }

  /** Video search. Uses its own 100-a-day quota bucket. */
  async search(q, { publishedAfter, duration = 'medium', lang = 'en', max = 50 } = {}) {
    const r = await this.get('search', { part: 'snippet', q, type: 'video', order: 'relevance', maxResults: max, publishedAfter, videoDuration: duration, relevanceLanguage: lang, safeSearch: 'moderate' }, { bucket: 'search' });
    return (r.items || []).map((it) => ({ videoId: it.id.videoId, channelId: it.snippet.channelId }));
  }

  /** Your own subscriptions (needs sign-in). */
  async mySubscriptions() {
    const out = [];
    let pageToken;
    do {
      const r = await this.get('subscriptions', { part: 'snippet', mine: 'true', maxResults: 50, pageToken, order: 'alphabetical' }, { auth: true });
      for (const it of r.items || []) out.push({ channelId: it.snippet.resourceId.channelId, title: it.snippet.title, source: 'google' });
      pageToken = r.nextPageToken;
    } while (pageToken);
    return out;
  }

  /** Videos you liked (needs sign-in), up to 500. */
  async myLikes(limit = 500) {
    const out = [];
    let pageToken;
    do {
      const r = await this.get('videos', { part: 'snippet,contentDetails,statistics,status,topicDetails', myRating: 'like', maxResults: 50, pageToken }, { auth: true });
      out.push(...(r.items || []).map(normVideo));
      pageToken = r.nextPageToken;
    } while (pageToken && out.length < limit);
    return out;
  }
}

function bestThumb(t = {}) {
  return (t.medium || t.high || t.default || {}).url || null;
}

export function normChannel(c) {
  const s = c.snippet || {};
  const st = c.statistics || {};
  return {
    id: c.id,
    title: s.title || '',
    handle: s.customUrl ? (s.customUrl.startsWith('@') ? s.customUrl : `@${s.customUrl}`) : null,
    desc: clipDescription(s.description || '', 600, 200),
    keywords: c.brandingSettings?.channel?.keywords || '',
    thumb: bestThumb(s.thumbnails),
    publishedAt: toTime(s.publishedAt),
    country: s.country || null,
    subs: st.hiddenSubscriberCount ? null : toCount(st.subscriberCount),
    videoCount: toCount(st.videoCount),
    views: toCount(st.viewCount),
    uploads: c.contentDetails?.relatedPlaylists?.uploads || null,
    topics: c.topicDetails?.topicCategories || [],
    fetchedAt: Date.now(),
  };
}

export function normVideo(v) {
  const s = v.snippet || {};
  const cd = v.contentDetails || {};
  const st = v.statistics || {};
  const desc = s.description || '';
  const w = toCount(v.player?.embedWidth);
  const h = toCount(v.player?.embedHeight);
  return {
    id: v.id,
    channelId: s.channelId,
    channelTitle: s.channelTitle || '',
    title: s.title || '',
    desc: clipDescription(desc),
    dstat: describeText(desc),
    tags: (s.tags || []).slice(0, 30),
    categoryId: s.categoryId || null,
    publishedAt: toTime(v.liveStreamingDetails?.actualStartTime || s.publishedAt),
    durationSec: parseDuration(cd.duration),
    aspect: w && h ? w / h : null,
    views: toCount(st.viewCount),
    likes: toCount(st.likeCount),
    comments: toCount(st.commentCount),
    live: s.liveBroadcastContent && s.liveBroadcastContent !== 'none' ? s.liveBroadcastContent : null,
    kids: v.status?.madeForKids === true,
    embeddable: v.status?.embeddable !== false,
    synthetic: v.status?.containsSyntheticMedia === true,
    paid: v.paidProductPlacementDetails?.hasPaidProductPlacement === true,
    lang: s.defaultAudioLanguage || s.defaultLanguage || null,
    topics: v.topicDetails?.topicCategories || [],
    thumb: bestThumb(s.thumbnails) || `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`,
    fetchedAt: Date.now(),
  };
}

/** Quota counter that resets with YouTube's day (midnight Pacific). */
export function quotaTracker(load, save) {
  let state = load() || {};
  const fresh = () => {
    const day = pacificDay();
    if (state.day !== day) state = { day, main: 0, search: 0 };
    return state;
  };
  return {
    add(bucket, cost) {
      fresh()[bucket] = (state[bucket] || 0) + cost;
      save(state);
    },
    used: () => ({ ...fresh() }),
    left: (bucket) => DAILY_QUOTA[bucket] - (fresh()[bucket] || 0),
  };
}
