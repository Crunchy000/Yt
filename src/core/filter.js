// Decides, for each video, whether it is shown and why not. Every hidden
// video keeps its reasons so the Filtered view can show them and offer to
// overrule the filter.

import { aiVerdict } from './ai-detect.js';
import { videoQuality, shortInfo, QUALITY_LEVELS } from './quality.js';
import { normalize } from './text.js';

export const DEFAULT_SETTINGS = Object.freeze({
  ai: 'balanced', // off | relaxed | balanced | strict
  hideAITopic: false, // also hide videos about AI, whoever made them
  shorts: 'hide', // hide | show
  quality: 'balanced', // off | lenient | balanced | strict
  hideUpcoming: true,
  kids: 'discover', // off | discover | all: where "made for kids" videos are hidden
  minMinutes: 0,
  maxMinutes: 0,
  mutedWords: [],
  languages: [], // ISO 639-1 codes; empty means any. Only applied to channels you do not follow.
  discovery: 'some', // off | some | more
  vetComments: true,
  playIn: 'sift', // sift | app: where tapping a video plays it on phones
  skipSponsors: true, // skip sponsor segments in the player (SponsorBlock)
  hidePaid: false, // hide videos declared as paid promotion // read top comments when vetting a new channel
  communityLists: [], // [{ name, url, enabled }]
});

export const REASONS = {
  blocked: 'You blocked this channel',
  dismissed: 'You marked it not interested',
  shorts: 'Short',
  upcoming: 'Upcoming premiere or stream',
  muted: 'Contains a muted word',
  duration: 'Outside your length limits',
  ai: 'AI-generated',
  'ai-topic': 'About AI',
  kids: 'Made for kids',
  paid: 'Paid promotion',
  language: 'Not in your languages',
  quality: 'Low quality',
  reputation: 'Channel did not pass vetting',
  pending: 'New channel still being checked',
};

function compileMuted(words) {
  const list = (words || []).map((w) => normalize(w)).filter(Boolean);
  if (!list.length) return null;
  const esc = list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${esc.join('|')})(?![\\p{L}\\p{N}])`, 'u');
}

const mutedCache = new WeakMap();
function mutedRegex(settings) {
  if (!mutedCache.has(settings)) mutedCache.set(settings, compileMuted(settings.mutedWords));
  return mutedCache.get(settings);
}

/**
 * Classify one video.
 *
 * @param {object} video   normalized video, with .ai = videoEvidence() precomputed
 * @param {object} ctx
 * @param {object} ctx.settings
 * @param {Set<string>} ctx.followed     channel ids the person subscribes to
 * @param {Set<string>} ctx.blocked
 * @param {Set<string>} ctx.allowed      channels exempted from AI, quality and vetting filters
 * @param {Set<string>} ctx.dismissed    video ids marked not interested
 * @param {Set<string>} ctx.watched      video ids already watched
 * @param {object} [ctx.channelEv]       channelEvidence() for the video's channel
 * @param {object} [ctx.reputation]      channelReputation() for the video's channel, once vetted
 * @param {boolean} [ctx.vetted]         the channel has been vetted
 * @param {boolean} [ctx.revealed]       the person chose "show anyway" for this video
 */
export function classify(video, ctx) {
  const s = ctx.settings;
  const reasons = [];
  const add = (code, detail) => reasons.push({ code, label: REASONS[code], detail });
  const channelId = video.channelId;
  const followed = ctx.followed.has(channelId);
  const allowed = ctx.allowed.has(channelId);

  if (ctx.blocked.has(channelId)) add('blocked');
  if (ctx.dismissed.has(video.id)) add('dismissed');

  const short = shortInfo(video);
  if (s.shorts === 'hide' && short.short) add('shorts', short.why);
  if (s.hideUpcoming && video.live === 'upcoming') add('upcoming');

  const muted = mutedRegex(s);
  if (muted) {
    const m = muted.exec(normalize(`${video.title} ${(video.tags || []).join(' ')}`));
    if (m) add('muted', `“${m[0]}”`);
  }

  const d = video.durationSec;
  if (d && ((s.minMinutes > 0 && d < s.minMinutes * 60) || (s.maxMinutes > 0 && d > s.maxMinutes * 60))) add('duration');

  const ai = aiVerdict(video.ai, ctx.channelEv, { level: s.ai, trusted: followed, allowed });
  if (ai.flagged) add('ai', ai.signals[0]?.label);
  else if (s.hideAITopic && ai.aboutAI && !allowed) add('ai-topic');

  if (s.hidePaid && video.paid && !allowed) add('paid');
  if (video.kids && (s.kids === 'all' || (s.kids === 'discover' && !followed))) add('kids');

  if (!followed && !allowed && s.languages?.length && video.lang) {
    const lang = video.lang.slice(0, 2).toLowerCase();
    if (!s.languages.includes(lang)) add('language', video.lang);
  }

  const quality = videoQuality(video);
  const levels = QUALITY_LEVELS[s.quality] || QUALITY_LEVELS.balanced;
  if (!allowed && quality.score < (followed ? levels.followed : levels.unknown)) add('quality', quality.signals[0]?.label);

  const rep = ctx.reputation || null;
  if (!followed && !allowed) {
    if (!ctx.vetted) add('pending');
    else if (rep && rep.score < levels.reputation) add('reputation', rep.factors[0]?.label);
  }

  const watched = ctx.watched.has(video.id);
  // "Show anyway" lifts the content filters, never a block or a dismissal.
  const hard = reasons.filter((r) => r.code === 'blocked' || r.code === 'dismissed');
  const visible = ctx.revealed ? hard.length === 0 : reasons.length === 0;
  return { visible, reasons, ai, quality, short: short.short, followed, allowed, watched, reputation: rep };
}

/** Group hidden videos by their main reason, for the Filtered view. Pending ones are counted, not listed. */
export function summarizeHidden(results) {
  const groups = new Map();
  let pending = 0;
  for (const r of results) {
    if (r.verdict.visible) continue;
    const main = r.verdict.reasons[0]?.code;
    if (main === 'pending') {
      pending += 1;
      continue;
    }
    if (main === 'blocked' || main === 'dismissed') continue;
    if (!groups.has(main)) groups.set(main, []);
    groups.get(main).push(r);
  }
  return { groups, pending };
}
