// Video-level quality: Shorts detection, clickbait scoring and engagement.
// Deterministic rules calibrated on public feed data from December 2026, after
// YouTube began counting a view the moment playback starts. Like-to-view
// ratios are much lower than older rules of thumb assume: well-regarded
// long-form channels sit around 1–2%, content farms around 0.4–0.5%.

import { normalize, phraseRegex, firstMatch, allMatches, emojiCount, capsStats, hashtags, clamp } from './text.js';

/**
 * Minimum scores per quality setting.
 *   followed   – video quality needed from a channel the person follows
 *   unknown    – video quality needed from any other channel
 *   reputation – channel reputation needed before an unknown channel is suggested
 */
export const QUALITY_LEVELS = {
  off: { followed: -Infinity, unknown: -Infinity, reputation: -Infinity },
  lenient: { followed: 15, unknown: 35, reputation: 35 },
  balanced: { followed: 30, unknown: 50, reputation: 50 },
  strict: { followed: 45, unknown: 60, reputation: 60 },
};

const SHORTS_TAG = /(?:^|\s)#shorts?\b/i;

/**
 * Is this a Short? YouTube treats vertical or square videos of up to three
 * minutes as Shorts. The aspect ratio comes from the player dimensions when
 * the API provides them; without it only videos of a minute or less count.
 */
export function shortInfo(video) {
  const d = video.durationSec;
  if (SHORTS_TAG.test(video.title || '') || SHORTS_TAG.test(video.desc || '')) return { short: true, why: 'Tagged #shorts' };
  if (d == null || d <= 0) return { short: false, why: null };
  if (video.aspect != null) {
    if (d <= 182 && video.aspect <= 1.01) return { short: true, why: 'Vertical video under three minutes' };
    return { short: false, why: null };
  }
  if (d <= 61) return { short: true, why: 'A minute or less' };
  return { short: false, why: null };
}

const BAIT = [
  [0.3, ['you wont believe', 'you will not believe', 'gone wrong', 'gone sexual', 'will shock you', 'shocked everyone', 'left everyone speechless', 'what happens next', 'what happened next', 'doctors hate', 'this one trick', 'one weird trick', 'not clickbait', 'no clickbait', 'before its deleted', 'before it gets deleted', 'they dont want you to know', 'what they dont tell you', 'instant regret', 'instantly regrets?', 'instant karma']],
  [0.2, ['must watch', 'must see', 'wait for it', 'wait till the end', 'watch till the end', 'watch until the end', 'try not to laugh', 'try not to cry', 'oddly satisfying', 'caught on camera', 'caught on cctv', 'free robux', 'get rich', 'make money online', 'passive income', 'number \\d+ will', 'humiliates?', 'humiliated', 'gets destroyed', 'destroys', 'emotional']],
  [0.3, [
    '(?:just |finally )?(?:found|discovered|captured|detected|uncovered|spotted|filmed|heard|sees?|saw) (?:something |a |an |the )?(?:terrifying|scary|creepy|shocking|horrifying|disturbing|mysterious|strange|weird|bizarre|impossible|unbelievable|unexplainable|unexplained)',
    '(?:scientists|experts|nasa|researchers|archaeologists|doctors) (?:just )?(?:fear|warn|are (?:worried|terrified|scared|baffled|stunned|speechless)|cant explain|cannot explain|baffled|stunned|panic|in shock)',
  ]],
  [0.1, ['rarest \\w+ (?:on earth|in the world|ever)', '(?:on earth|in the world|in history) (?:found|discovered|revealed)', 'could (?:change|end|destroy|save) (?:everything|the world|humanity|america|life)']],
  [0.1, ['top \\d+', 'life hacks?', 'hacks', 'giveaway', 'prank', 'pranks', 'exposed', 'shocking', 'insane', 'unbelievable', 'terrifying']],
].map(([weight, phrases]) => [weight, phraseRegex(phrases)]);

/**
 * How baity a title is, from 0 (plain) to 1. One emphasised word is normal on
 * YouTube and costs nothing; shouting the whole title or stacking emoji does.
 */
export function clickbait(title) {
  const raw = String(title || '');
  const signals = [];
  let score = 0;
  const add = (weight, label) => {
    score += weight;
    signals.push({ weight, label });
  };

  const caps = capsStats(raw);
  if (caps.letters >= 12) {
    if (caps.ratio > 0.7) add(0.5, 'Title is all capitals');
    else if (caps.ratio > 0.4) add(0.3, 'Title is mostly capitals');
    else if (caps.capsWords >= 3) add(0.15, 'Several shouted words');
  }

  const emoji = emojiCount(raw);
  if (emoji >= 4) add(0.35, `${emoji} emoji in the title`);
  else if (emoji >= 2) add(0.2, `${emoji} emoji in the title`);
  else if (emoji === 1) add(0.05, 'Emoji in the title');

  if (/[!?]{2,}/.test(raw)) add(0.15, 'Stacked punctuation');
  else if ((raw.match(/!/g) || []).length >= 3) add(0.15, 'Several exclamation marks');

  if (hashtags(raw).length >= 3) add(0.15, 'Hashtags stuffed into the title');

  const norm = normalize(raw);
  let baitWeight = 0;
  const phrases = [];
  for (const [weight, regex] of BAIT) {
    const found = allMatches(regex, norm);
    if (found.length) {
      baitWeight += weight * Math.min(2, found.length);
      phrases.push(...found);
    }
  }
  if (baitWeight) add(Math.min(0.5, baitWeight), `Bait wording: “${phrases.slice(0, 2).join('”, “')}”`);

  return { score: clamp(score, 0, 1), signals };
}

/**
 * Quality of one video on a 0–100 scale. 60 is an ordinary video with nothing
 * for or against it.
 */
export function videoQuality(video) {
  const signals = [];
  let score = 60;
  const add = (points, label) => {
    score += points;
    signals.push({ points, label });
  };

  const { views, likes } = video;
  if (views != null && views >= 1000 && likes != null) {
    const r = likes / views;
    const pct = `${(r * 100).toFixed(r < 0.01 ? 2 : 1)}%`;
    if (r >= 0.04) add(15, `Unusually well liked (${pct} of views)`);
    else if (r >= 0.02) add(10, `Well liked (${pct} of views)`);
    else if (r >= 0.01) add(5, `Liked by ${pct} of views`);
    else if (r >= 0.005) add(0, `Liked by ${pct} of views`);
    else if (r >= 0.0025) add(-8, `Few likes for its views (${pct})`);
    else if (r >= 0.0008 || views < 50000) add(-15, `Very few likes for its views (${pct})`);
    else add(-25, `Almost no likes for its views (${pct}), typical of paid promotion`);
  }

  if (video.comments == null && views != null && views >= 1000) add(-5, 'Comments are turned off');

  const bait = clickbait(video.title);
  if (bait.score > 0.05) add(-Math.round(30 * bait.score), bait.signals.map((s) => s.label).slice(0, 2).join('; '));

  const d = video.dstat;
  if (d) {
    if (d.len < 20) add(-5, 'No description');
    if (d.tags >= 15) add(-6, 'Description stuffed with hashtags');
  }

  signals.sort((a, b) => a.points - b.points);
  return { score: clamp(Math.round(score), 0, 100), signals, clickbait: bait.score };
}
