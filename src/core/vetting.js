// Channel vetting: what can be learned about a channel nobody vouched for,
// from official API data only. Handle patterns, upload cadence, what viewers
// say in the top comments, and a reputation score that adds it all up.
//
// YouTube publishes no reputation or standing for third-party channels, so
// this is the app's own estimate. Every factor is named and shown to the user.

import { normalize, phraseRegex, firstMatch, clamp } from './text.js';
import { DAY, median, spanInWords } from './time.js';
import { shortInfo } from './quality.js';

// ---------------------------------------------------------------------------
// Handles
// ---------------------------------------------------------------------------

const AUTO_USER = /^user-[a-z0-9]{6,}$/;
// YouTube's suggested handles end in a short random tail mixing letters and digits: "-q6g", "-j8n", "-ix3fm".
const AUTO_SUFFIX = /-(?=[a-z0-9]{3,5}$)(?=[a-z]*\d)(?=\d*[a-z])[a-z0-9]{3,5}$/;
const TRAILING_DIGITS = /\d{4,}$/;

/**
 * Handles that YouTube assigned rather than the owner chose: "@user-ab1cd2ef",
 * or a name with a random tail such as "@100k-views-q6g". A long run of
 * trailing digits is the suggestion YouTube makes when a name is taken.
 */
export function handleInfo(handle) {
  const h = String(handle || '').normalize('NFKC').toLowerCase().replace(/^@/, '');
  if (!h) return { missing: true, auto: false, digits: false };
  return { missing: false, auto: AUTO_USER.test(h) || AUTO_SUFFIX.test(h), digits: TRAILING_DIGITS.test(h) };
}

const FARM_NAME = phraseRegex([
  '(?:daily|facts|stories|motivation|insights?|vibes|zone|hub|central|universe|mindset|wisdom|tales|chronicles|unveiled|uncovered|untold|secrets?|explained|decoded|mysteries|discoveries|wonders) ?(?:tv|hq|official|channel|daily|world|hub|zone|central)?$',
]);

/** Names in the style of faceless content farms: "Cosmic Insights", "Untold Chronicles", "History Hub". A hint, never a verdict. */
export function looksLikeFarmName(title) {
  const name = normalize(title);
  if (!name || name.split(' ').length > 4) return false;
  return !!firstMatch(FARM_NAME, name);
}

// ---------------------------------------------------------------------------
// Upload cadence
// ---------------------------------------------------------------------------

/**
 * How much long-form video a channel publishes.
 * @param {object[]} videos   known videos of the channel (publishedAt, durationSec, aspect, title, desc)
 * @param {object} opts
 * @param {number} opts.now
 * @param {boolean} [opts.saturated]   the upload list was full, so it may not reach back the whole window
 * @param {number} [opts.channelCreatedAt]
 * @param {number} [opts.windowDays]
 */
export function uploadCadence(videos, { now, saturated = false, channelCreatedAt = null, windowDays = 30 }) {
  const since = now - windowDays * DAY;
  const recent = (videos || []).filter((v) => v.publishedAt && v.publishedAt >= since && v.publishedAt <= now);
  const longForm = recent.filter((v) => !shortInfo(v).short && v.live !== 'upcoming');
  let spanDays = windowDays;
  if (saturated && recent.length) {
    const oldest = Math.min(...recent.map((v) => v.publishedAt));
    spanDays = Math.max(1, (now - oldest) / DAY);
  } else if (channelCreatedAt) {
    spanDays = clamp((now - channelCreatedAt) / DAY, 1, windowDays);
  }
  const seconds = longForm.reduce((sum, v) => sum + (v.durationSec || 0), 0);
  return {
    perDay: +(longForm.length / spanDays).toFixed(2),
    hoursPerDay: +(seconds / 3600 / spanDays).toFixed(2),
    shortsShare: recent.length ? +((recent.length - longForm.length) / recent.length).toFixed(2) : 0,
    sample: recent.length,
    spanDays: +spanDays.toFixed(1),
  };
}

// ---------------------------------------------------------------------------
// Viewer callouts in comments
// ---------------------------------------------------------------------------

const SUBJECT = '(?:this|it|that|video|videos|channel|voice|narrator|narration|script|story|thumbnail|everything|all of this|all of it|the whole thing)';
const HEDGE = '(?:just |clearly |obviously |definitely |literally |100 |so |pure |all |totally |completely |entirely |straight up |such |an? |another |more |actual ){0,3}';

/** Comments accusing the video or channel of being AI-made. */
const SAYS_AI = phraseRegex([
  'ai slop', 'slop', 'clanker(?:s| slop)?', 'dead internet',
  'ai (?:generated|made|voice|voices|voiceover|narration|narrator|narrated|garbage|trash|crap|junk|bs|nonsense|script|scripts|written|images|image|art|thumbnail|thumbnails|video|videos|content|channel|channels|bot|spam|music|song|vocals|animation|footage|pictures|visuals|drivel|sludge|bullshit)',
  `${SUBJECT} (?:is|are|was|sounds|sounded|looks|looked|feels|smells|seems|reeks of) (?:like )?${HEDGE}(?:ai|chatgpt|chat gpt|bot|robot|generated|computer generated)`,
  `(?:clearly|obviously|definitely|pure|another|more|typical|lazy|low effort|soulless|blatant) ai`,
  '(?:written|made|generated|narrated|voiced|created|read|produced) (?:by|with|using) (?:an? )?(?:ai|chatgpt|chat gpt|bot|robot|computer)',
  'chatgpt (?:script|wrote|written|slop)', 'robot(?:ic)? voice', 'text to speech', 'tts', 'bot channel', 'content farm',
  'not a real (?:person|human|voice)', 'stop using ai', 'why (?:use|using|is this|are you using) ai', 'is this ai', 'reported for ai',
]);

/** Comments saying the video misleads: bait, fabrication, theft. Shaped as accusations so that news about a scam does not count. */
const SAYS_MISLEADING = phraseRegex([
  'click ?bait(?:ed|y|ing)?', 'misleading (?:title|thumbnail|video)', '(?:title|thumbnail) is (?:a lie|a scam|wrong|fake|misleading|clickbait|bait)',
  `${SUBJECT} is ${HEDGE}(?:fake|a lie|lies|a scam|misleading|misinformation|wrong|inaccurate|stolen|a repost|a reupload|made up|fabricated|bs|bullshit|nonsense|garbage|trash)`,
  'waste of (?:my )?time', 'wasted my time', 'saved (?:me|you|everyone) (?:\\d+|some|a few) (?:minutes|mins|hours)', 'never (?:shows|showed|answers|answered|explains|explained|happened)',
  'stolen (?:content|video|videos|footage|script)', 'stole (?:this|the|it|your)', 're ?upload(?:ed)?', 'plagiari[sz](?:ed|m|ing)', 'fake (?:video|story|news|footage)',
  'spreading (?:misinformation|lies|false)', 'false information', 'dont recommend (?:this )?channel', 'do not recommend (?:this )?channel',
  'reported (?:this|the|for)', 'unsubscribed', 'made up story', 'this never happened', 'none of this (?:is true|happened)',
]);

/** "Not AI", "a real human": praise for being human-made. Blanked before the accusations are read. */
const SAYS_HUMAN = phraseRegex([
  '(?:no|not|non|without|zero|free of|isnt|wasnt|arent|is not|was not|never) (?:any |an? |using |used )?(?:ai|chatgpt|clickbait|click bait|slop)(?: (?:slop|generated|voice|art|here|garbage|content))*',
  '(?:doesnt|dont|didnt|does not|do not|did not|never|wont|refuses? to) (?:use|uses|used|need|rely on) (?:any )?ai',
  'real (?:person|human|voice|people)', 'actual human', 'human made', 'hand drawn', 'unlike (?:the |all the |all those |those )?ai(?: (?:slop|channels|garbage|content))?',
]);

/**
 * Read one video's top comments for accusations.
 * @param {{text: string, likes: number}[]} comments
 * @param {object} [opts]
 * @param {boolean} [opts.videoAboutAI]  comments on a video about AI mention AI for a different reason
 */
export function scanComments(comments, opts = {}) {
  const out = {
    total: 0, weight: 0,
    ai: { count: 0, weight: 0, maxLikes: 0, example: null },
    misleading: { count: 0, weight: 0, maxLikes: 0, example: null },
    human: 0,
    skippedAI: !!opts.videoAboutAI,
  };
  let bestAI = -1;
  let bestMis = -1;
  for (const c of comments || []) {
    const raw = String(c.text || '').trim();
    if (!raw) continue;
    const likes = Math.max(0, c.likes || 0);
    // A liked comment speaks for many viewers; weight grows with the order of magnitude.
    const w = 1 + Math.log10(1 + likes);
    out.total += 1;
    out.weight += w;
    let text = normalize(raw);
    const blanked = text.replace(SAYS_HUMAN, (m) => ' '.repeat(m.length));
    if (blanked !== text) out.human += 1;
    text = blanked;
    if (!opts.videoAboutAI && firstMatch(SAYS_AI, text)) {
      out.ai.count += 1;
      out.ai.weight += w;
      out.ai.maxLikes = Math.max(out.ai.maxLikes, likes);
      if (w > bestAI) {
        bestAI = w;
        out.ai.example = quote(raw, likes);
      }
    }
    if (firstMatch(SAYS_MISLEADING, text)) {
      out.misleading.count += 1;
      out.misleading.weight += w;
      out.misleading.maxLikes = Math.max(out.misleading.maxLikes, likes);
      if (w > bestMis) {
        bestMis = w;
        out.misleading.example = quote(raw, likes);
      }
    }
  }
  return out;
}

function quote(text, likes) {
  const flat = text.replace(/\s+/g, ' ');
  const clipped = flat.length > 90 ? `${flat.slice(0, 88)}…` : flat;
  return likes >= 2 ? `“${clipped}” (${likes} likes)` : `“${clipped}”`;
}

/**
 * 0 = nothing worth reporting, 1 = some viewers say it, 2 = viewers broadly agree.
 * Share is by like-weight, so one heavily liked callout outweighs a dozen ignored ones.
 */
function strength(part, totalWeight, videosWithHit) {
  if (!part.count) return 0;
  const share = totalWeight ? part.weight / totalWeight : 0;
  if ((part.count >= 3 && share >= 0.04) || (part.count >= 2 && part.maxLikes >= 50) || (videosWithHit >= 2 && share >= 0.03)) return 2;
  if (part.count >= 2 || part.maxLikes >= 10) return 1;
  return 0;
}

/**
 * Combine the scans of a few videos into one channel-level reading.
 * @param {object[]} scans    results of scanComments(), or { disabled: true } where comments were off
 */
export function mergeScans(scans) {
  const read = (scans || []).filter((s) => s && !s.disabled);
  const disabled = (scans || []).filter((s) => s && s.disabled).length;
  const sum = { count: 0, weight: 0, maxLikes: 0, example: null };
  const ai = { ...sum };
  const mis = { ...sum };
  let total = 0;
  let weight = 0;
  let human = 0;
  let aiVideos = 0;
  let misVideos = 0;
  let bestAI = -1;
  let bestMis = -1;
  for (const s of read) {
    total += s.total;
    weight += s.weight;
    human += s.human;
    if (s.ai.count) aiVideos += 1;
    if (s.misleading.count) misVideos += 1;
    for (const [from, to] of [[s.ai, ai], [s.misleading, mis]]) {
      to.count += from.count;
      to.weight += from.weight;
      to.maxLikes = Math.max(to.maxLikes, from.maxLikes);
    }
    if (s.ai.example && s.ai.weight > bestAI) {
      bestAI = s.ai.weight;
      ai.example = s.ai.example;
    }
    if (s.misleading.example && s.misleading.weight > bestMis) {
      bestMis = s.misleading.weight;
      mis.example = s.misleading.example;
    }
  }
  return {
    sampled: read.length,
    disabled,
    total,
    human,
    aiCount: ai.count,
    aiStrength: strength(ai, weight, aiVideos),
    aiExample: ai.example,
    misleadingCount: mis.count,
    misleadingStrength: strength(mis, weight, misVideos),
    misleadingExample: mis.example,
  };
}

// ---------------------------------------------------------------------------
// Reputation
// ---------------------------------------------------------------------------

/** Reputation tiers, for display. */
export function reputationTier(score) {
  if (score >= 70) return 'trusted';
  if (score >= 50) return 'fair';
  if (score >= 35) return 'doubtful';
  return 'poor';
}

/**
 * Reputation of a channel on a 0–100 scale; 50 is a channel about which
 * nothing is known either way.
 *
 * @param {object} channel   normalized channel
 * @param {object} ctx
 * @param {number} ctx.now
 * @param {object[]} [ctx.videos]    recent videos of the channel (views, likes, durationSec, …)
 * @param {object} [ctx.cadence]     from uploadCadence()
 * @param {object} [ctx.comments]    from mergeScans()
 * @param {object} [ctx.trust]       { featuredBy: string[], mentionedBy: string[], watched: number }
 * @param {object} [ctx.ai]          from channelEvidence()
 */
export function channelReputation(channel, ctx) {
  const factors = [];
  let score = 50;
  const add = (points, label, code) => {
    if (!points) return;
    score += points;
    factors.push({ points, label, code });
  };
  const { now } = ctx;
  // Newsrooms publish many clips a day; output rate says nothing about them.
  const ageDays = channel?.publishedAt ? (now - channel.publishedAt) / DAY : 0;
  const news = (ctx.videos || []).filter((v) => v.categoryId === '25').length;
  const newsroom = ageDays >= 3 * 365 && news >= 3 && news / ctx.videos.length >= 0.5;

  if (channel?.publishedAt) {
    const age = now - channel.publishedAt;
    const days = age / DAY;
    const words = spanInWords(age);
    if (days < 30) add(-30, `Channel is only ${words} old`, 'age');
    else if (days < 90) add(-22, `Channel is only ${words} old`, 'age');
    else if (days < 180) add(-15, `Channel is ${words} old`, 'age');
    else if (days < 365) add(-8, `Channel is ${words} old`, 'age');
    else if (days >= 6 * 365) add(12, `Channel has been around for ${words}`, 'age');
    else if (days >= 3 * 365) add(8, `Channel has been around for ${words}`, 'age');

    if (channel.videoCount != null && days >= 14 && !newsroom) {
      const lifetime = channel.videoCount / days;
      if (lifetime > 3) add(-15, `Averages ${lifetime.toFixed(1)} uploads a day since it started`, 'output');
      else if (lifetime > 1) add(-8, `Averages ${lifetime.toFixed(1)} uploads a day since it started`, 'output');
    }
  }

  if (channel) {
    const subs = channel.subs;
    if (subs == null) add(-4, 'Subscriber count is hidden', 'audience');
    else if (subs >= 1e6) add(10, 'Over a million subscribers', 'audience');
    else if (subs >= 1e5) add(8, 'Over 100,000 subscribers', 'audience');
    else if (subs >= 1e4) add(4, 'Over 10,000 subscribers', 'audience');
    else if (subs < 1000) add(-8, 'Fewer than 1,000 subscribers', 'audience');

    const handle = handleInfo(channel.handle);
    if (handle.auto) add(-8, `Auto-generated handle (${channel.handle})`, 'handle');
    else if (handle.missing) add(-4, 'No handle set', 'handle');
    else if (handle.digits) add(-3, 'Handle ends in a run of digits', 'handle');

    if (!String(channel.desc || '').trim()) add(-5, 'No channel description', 'about');
    if (looksLikeFarmName(channel.title)) add(-4, 'Name in the style of a content farm', 'name');
  }

  const cadence = ctx.cadence;
  if (cadence && cadence.sample >= 3 && !newsroom) {
    const rate = `${cadence.perDay >= 10 ? Math.round(cadence.perDay) : cadence.perDay.toFixed(1)} long videos a day`;
    if (cadence.perDay > 3) add(-20, `Publishes ${rate}`, 'cadence');
    else if (cadence.perDay > 1.5) add(-12, `Publishes ${rate}`, 'cadence');
    else if (cadence.perDay > 0.7) add(-4, `Publishes ${rate}`, 'cadence');
  }

  const ratios = (ctx.videos || [])
    .filter((v) => v.views >= 1000 && v.likes != null && !shortInfo(v).short)
    .map((v) => v.likes / v.views);
  if (ratios.length >= 3) {
    const typical = median(ratios);
    const pct = `${(typical * 100).toFixed(typical < 0.01 ? 2 : 1)}%`;
    if (typical >= 0.02) add(8, `Viewers like its videos (${pct} of views)`, 'engagement');
    else if (typical >= 0.01) add(4, `Viewers like its videos (${pct} of views)`, 'engagement');
    else if (typical < 0.003) add(-8, `Its videos get few likes (${pct} of views)`, 'engagement');
  }

  const comments = ctx.comments;
  if (comments) {
    if (comments.aiStrength >= 2) add(-35, `Viewers call it AI: ${comments.aiExample}`, 'comments-ai');
    else if (comments.aiStrength >= 1) add(-20, `A top comment calls it AI: ${comments.aiExample}`, 'comments-ai');
    if (comments.misleadingStrength >= 2) add(-15, `Viewers call it misleading: ${comments.misleadingExample}`, 'comments-misleading');
    else if (comments.misleadingStrength >= 1) add(-8, `A top comment calls it misleading: ${comments.misleadingExample}`, 'comments-misleading');
    if (comments.disabled && !comments.sampled) add(-6, 'Comments are turned off', 'comments-off');
    if (comments.sampled && comments.total >= 40 && !comments.aiCount && !comments.misleadingCount) add(5, `No complaints in ${comments.total} top comments`, 'comments-clean');
  }

  const trust = ctx.trust || {};
  if (trust.featuredBy?.length) add(Math.min(35, 25 + 5 * (trust.featuredBy.length - 1)), `Featured by ${listNames(trust.featuredBy)}, which you follow`, 'featured');
  if (trust.mentionedBy?.length) add(Math.min(20, 12 + 4 * (trust.mentionedBy.length - 1)), `Mentioned by ${listNames(trust.mentionedBy)}, which you follow`, 'mentioned');
  if (trust.watched >= 3) add(20, `You have watched ${trust.watched} of its videos`, 'watched');
  else if (trust.watched >= 1) add(8, 'You have watched it before', 'watched');

  const ai = ctx.ai;
  if (ai?.hard?.length) add(-40, ai.hard[0].label, 'ai');
  else if (ai?.soft?.some((s) => s.code !== 'viewers-say-ai' && s.code !== 'mass-produced')) add(-12, ai.soft.find((s) => s.code !== 'viewers-say-ai' && s.code !== 'mass-produced').label, 'ai');

  score = clamp(Math.round(score), 0, 100);
  factors.sort((a, b) => a.points - b.points);
  return { score, tier: reputationTier(score), factors };
}

function listNames(names) {
  if (names.length <= 2) return names.join(' and ');
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}
