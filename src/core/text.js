// Shared text helpers. Pure functions: no DOM, no network, no state.
// Everything the detectors and the recommender know about language lives here.

const APOSTROPHES = /['’‘`´]/g;
const NON_WORD = /[^\p{L}\p{N}#@+]+/gu;
const ABBREVIATED_AI = /(?<![\p{L}\p{N}])a\.\s?i\.?(?![\p{L}\p{N}])/gu;

/**
 * Canonical form used by every phrase match: compatibility characters folded
 * ("𝗔𝗜", "ＡＩ", "A.I." → "ai"), lowercased, apostrophes dropped ("won't" →
 * "wont"), every run of punctuation collapsed to one space. Keeps # @ and +.
 */
export function normalize(input) {
  if (!input) return '';
  return String(input)
    .normalize('NFKC')
    .toLowerCase()
    .replace(ABBREVIATED_AI, 'ai')
    .replace(APOSTROPHES, '')
    .replace(NON_WORD, ' ')
    .trim();
}

/**
 * Compile phrase fragments (regex source, written against normalized text)
 * into one whole-word alternation. Longest alternatives first so that
 * "ai short film" wins over "ai short".
 */
export function phraseRegex(fragments, flags = 'gu') {
  const body = [...fragments]
    .map((f) => f.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .join('|');
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, flags);
}

/** First match of a phrase regex as plain text, or null. Safe with /g regexes. */
export function firstMatch(regex, text) {
  if (!text) return null;
  regex.lastIndex = 0;
  const m = regex.exec(text);
  regex.lastIndex = 0;
  return m ? m[0] : null;
}

/** Every distinct match of a phrase regex. */
export function allMatches(regex, text) {
  if (!text) return [];
  regex.lastIndex = 0;
  const out = new Set();
  for (const m of text.matchAll(regex)) out.add(m[0]);
  regex.lastIndex = 0;
  return [...out];
}

/** Hashtags without the leading #, lowercased and de-duplicated. */
export function hashtags(text) {
  if (!text) return [];
  const found = String(text).normalize('NFKC').toLowerCase().match(/#[\p{L}\p{N}_]+/gu) || [];
  return [...new Set(found.map((h) => h.slice(1)))];
}

/** Count pictographic emoji. ©, ® and ™ are pictographic in Unicode but are not emoji spam. */
export function emojiCount(text) {
  if (!text) return 0;
  const m = String(text).match(/\p{Extended_Pictographic}/gu);
  if (!m) return 0;
  return m.filter((c) => c !== '©' && c !== '®' && c !== '™').length;
}

/**
 * How much of a title is shouted. Counts letters that sit in fully upper-case
 * words of three letters or more, so a lone acronym barely registers while
 * "PARENTING HACKS & GADGETS" scores close to 1.
 */
export function capsStats(text) {
  let letters = 0;
  let shouted = 0;
  let capsWords = 0;
  for (const raw of String(text || '').split(/\s+/)) {
    const word = raw.replace(/[^\p{L}]/gu, '');
    if (!word) continue;
    // Skip scripts without case (CJK, Arabic, …): they are neither upper nor lower.
    if (word.toLowerCase() === word.toUpperCase()) continue;
    letters += word.length;
    if (word.length >= 3 && word === word.toUpperCase()) {
      shouted += word.length;
      capsWords += 1;
    }
  }
  return { ratio: letters ? shouted / letters : 0, capsWords, letters };
}

const STOPWORD_LIST = `
a about above after again against all am an and any are arent as at be because been before being below
between both but by can cannot cant could couldnt did didnt do does doesnt doing dont down during each
few for from further had hadnt has hasnt have havent having he hed hell her here heres hers herself hes
him himself his how hows i id if ill im in into is isnt it its itself ive just lets me more most mustnt
my myself no nor not of off on once only or other ought our ours ourselves out over own same shant she
shed shell shes should shouldnt so some such than that thats the their theirs them themselves then
there theres these they theyd theyll theyre theyve this those through to too under until up very was
wasnt we wed well were werent weve what whats when whens where wheres which while who whom whos why whys
will with wont would wouldnt you youd youll your youre yours yourself yourselves youve
also ever every never still even much many really thing things way make makes made making want wants
need needs know think going go goes gets get got like one two three four five six seven eight nine ten
first second last next back good bad big little long great best worst better finally actually here
now today tonight week year years day days time times new latest vs via per ft feat featuring
video videos official full hd uhd 4k 8k 1080p 60fps part pt ep episode vol subscribe channel youtube
watch watching shorts short live stream livestream premiere
`;

export const STOPWORDS = new Set(STOPWORD_LIST.split(/\s+/).filter(Boolean));

const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
let segmenter = null;

/** Split text into lowercase word tokens, in order, stopwords included. */
export function words(text) {
  const norm = normalize(text).replace(/[#@+]/g, ' ');
  if (!norm) return [];
  if (UNSPACED_SCRIPT.test(norm) && typeof Intl !== 'undefined' && Intl.Segmenter) {
    segmenter ||= new Intl.Segmenter(undefined, { granularity: 'word' });
    const out = [];
    for (const part of segmenter.segment(norm)) if (part.isWordLike) out.push(part.segment);
    return out;
  }
  return norm.split(/\s+/).filter(Boolean);
}

function isContentWord(w) {
  if (w.length < 2 || w.length > 30) return false;
  if (STOPWORDS.has(w)) return false;
  if (/^\d+$/.test(w)) return false; // bare numbers and years carry no topic
  return true;
}

/**
 * The topical vocabulary of a piece of text: distinct content words plus
 * distinct two-word phrases made of adjacent content words.
 */
export function terms(text) {
  const seq = words(text);
  const unigrams = new Set();
  const bigrams = new Set();
  for (let i = 0; i < seq.length; i++) {
    const w = seq[i];
    if (!isContentWord(w)) continue;
    unigrams.add(w);
    const next = seq[i + 1];
    if (next && isContentWord(next) && next !== w) bigrams.add(`${w} ${next}`);
  }
  return { unigrams: [...unigrams], bigrams: [...bigrams] };
}

/**
 * Shape of a description, measured once when a video is fetched so the full
 * text does not have to be stored. A pasted narration script is long, mostly
 * sentences, and has almost no links, chapters or line breaks.
 */
export function describeText(text) {
  const s = String(text || '');
  const len = s.length;
  const links = (s.match(/https?:\/\/\S+/g) || []).length;
  const stamps = (s.match(/(?:^|\s)\d{1,2}:\d{2}(?::\d{2})?(?=\s|$)/g) || []).length;
  const tags = (s.match(/#[\p{L}\p{N}_]+/gu) || []).length;
  const sentences = (s.match(/[.!?。！？](?:\s|$)/g) || []).length;
  const paragraphs = s.split(/\n\s*\n|\n/).map((p) => p.trim()).filter(Boolean);
  const longest = paragraphs.reduce((m, p) => Math.max(m, p.length), 0);
  const proseChars = paragraphs.filter((p) => p.length >= 200 && !/https?:\/\//.test(p)).reduce((n, p) => n + p.length, 0);
  return { len, links, stamps, tags, sentences, paras: paragraphs.length, longest, prose: len ? +(proseChars / len).toFixed(2) : 0 };
}

/**
 * True when a description reads like the video's whole script pasted in:
 * long, sentence-heavy prose with next to no links or chapter markers.
 */
export function isScriptLike(d) {
  if (!d || d.len < 2200) return false;
  if (d.links > 2 || d.stamps > 2) return false;
  return d.prose >= 0.7 && d.sentences >= 14;
}

/**
 * Keep the start and the end of a long description. Disclosures and hashtags
 * sit at one end or the other; the middle is rarely worth the storage.
 */
export function clipDescription(text, head = 1200, tail = 600) {
  const s = String(text || '');
  if (s.length <= head + tail + 20) return s;
  return `${s.slice(0, head)}\n…\n${s.slice(-tail)}`;
}

export function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}
