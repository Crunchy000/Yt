import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectAI, videoEvidence, channelEvidence, aiVerdict, AI_LEVELS } from '../../src/core/ai-detect.js';
import { describeText } from '../../src/core/text.js';

const v = (title, desc = '', tags = [], extra = {}) => ({ title, desc, tags, dstat: describeText(desc), ...extra });
const codes = (verdict) => verdict.signals.map((s) => s.code);

// --- Things that say they are AI -------------------------------------------

const AI_MADE = [
  // Real titles and descriptions sampled from YouTube search results, December 2026.
  ['generated with a named tool in the title', v('AI Anime Fight Scene | Generated with Sora 2', 'This anime fight scene was generated using Sora 2 — one of the longest AI‑generated clips so far (15 seconds!).')],
  ['tutorial that is itself an AI film', v('Forget SORA 2 | Create Long AI FILM Using SINGLE Text Prompt | Longest AI Video Generator')],
  ['tool credit buried in the description', v('The Last Lighthouse', 'This is a complete remake of my 2025 short film, originally created with Veo 2. The new version was generated on Runway via their MCP tool, cut in Adobe Premiere Pro.')],
  // Constructed, modelled on common patterns.
  ['bracketed (AI Cover)', v('Bohemian Rhapsody (AI Cover) - Frank Sinatra')],
  ['hashtags only', v('Relaxing Lofi Beats to Study', 'Enjoy the vibes.\n\n#aimusic #suno #lofi')],
  ['synthetic voice credited', v("Grandma's Revenge on the Rude Bank Manager", 'Disclaimer: This story is entirely fictional and created for entertainment purposes only. Voiceover generated with ElevenLabs.')],
  ['a list of generative tools', v('What If Dinosaurs Never Went Extinct?', 'Images: Midjourney\nVideo: Kling AI\nVoice: ElevenLabs\nMusic: Suno')],
  ['emoji short with #aicat', v('Cute cat cooks dinner 😹 #ai #aicat #shorts')],
  ['plain disclosure sentence', v('Epic Roman Empire Documentary', 'This video contains AI generated imagery and an AI voice.')],
  ['"this video is AI"', v('The Forgotten Kingdom', 'Note: this video is AI. Thanks for watching!')],
  ['styled unicode letters', v('𝗔𝗜 𝗚𝗲𝗻𝗲𝗿𝗮𝘁𝗲𝗱 𝗦𝗵𝗼𝗿𝘁 𝗙𝗶𝗹𝗺 – The Clockmaker')],
  ['dotted A.I.', v('A.I. Generated Music Video: Neon Rain')],
  ['made entirely with AI', v('A Day in Ancient Egypt', 'Made entirely with AI tools.')],
  ['AI as the author', v('AI Reimagines Star Wars as a Wes Anderson Film')],
  ['tags carry the format', v('Midnight Drive', '', ['ai music', 'synthwave', 'ai generated'])],
  ['uses AI voice', v('Top 10 Mysteries of the Deep Ocean', 'This channel uses AI voiceover to bring you the stories.')],
];

for (const [name, video] of AI_MADE) {
  test(`flags: ${name}`, () => {
    const verdict = detectAI(video, null, { level: 'balanced' });
    assert.ok(verdict.flagged, `expected "${video.title}" to be flagged, got score ${verdict.score} from ${codes(verdict).join(', ') || 'no signals'}`);
    assert.ok(verdict.signals[0].label, 'top signal should carry a human-readable label');
  });
}

test('YouTube label, if the API ever returns it, is decisive at every level', () => {
  const video = v('Abandoned Soviet Bunker Found Footage', '', [], { synthetic: true });
  for (const level of ['relaxed', 'balanced', 'strict']) assert.ok(detectAI(video, null, { level }).flagged, level);
  assert.equal(detectAI(video, null, { level: 'off' }).flagged, false);
});

// --- Human-made videos that mention AI -------------------------------------

const HUMAN_MADE = [
  // Real titles from the public feeds of well-known channels, December 2026.
  'Can We Trust an AI Proof of the Riemann Hypothesis? - Computerphile',
  "Why one AI investor fears human extinction 'within years' | BBC News",
  '17 million lines of AI slop just cracked a 167-year-old math problem...',
  'This AI Company Is Ripping Us Off',
  'Adam Savage Tried Using AI in His Art. Here Are His Thoughts',
  'Is Anthropic creating AI slaves?',
  'We\'ve been asking: “What if AI solved the Riemann Hypothesis?”',
  'Did AI just crack the 49 year old math that secures the internet?',
  'Why did the chief of MI6 warn us of the dangers of AI?',
  '5 developer tips for working with Gemini 4',
  // Constructed commentary and near-misses.
  "AI Art Is Theft. Here's Why.",
  'VFX Artists React to AI Videos',
  'The Problem With AI Music',
  'Why AI Covers Are Taking Over',
  "NVIDIA's New AI: Impossible Ray Tracing!",
  'I Asked ChatGPT to Plan My Trip to Japan',
  'The History of AI Dungeon',
];

for (const title of HUMAN_MADE) {
  test(`keeps but marks as about AI: ${title}`, () => {
    const verdict = detectAI(v(title), null, { level: 'balanced' });
    assert.equal(verdict.flagged, false, `"${title}" flagged with ${verdict.score} from ${codes(verdict).join(', ')}`);
    assert.equal(verdict.aboutAI, true, `"${title}" should count as being about AI`);
  });
}

const UNRELATED = [
  "Sora's Story - Kingdom Hearts 3 Full Walkthrough",
  'Runway Fashion Week Paris 2026 Highlights',
  'How I Made a Flux Capacitor Replica',
  'Made in Abyss Season 3 Trailer',
  'Kai Cenat reacts to the craziest clips',
  'Thai Street Food Tour: Bangkok',
  'SAIL GP highlights: Sydney',
  'Ai Weiwei: Never Sorry (documentary)',
  'Ai confini della realtà',
  'Scientists Said This Wave Was Impossible',
  'Dot matrix printers could print in full color. Sort of.',
  'Painting a Gemini constellation mural',
  'Claude Monet: the water lilies',
];

for (const title of UNRELATED) {
  test(`ignores: ${title}`, () => {
    const verdict = detectAI(v(title), null, { level: 'strict' });
    assert.equal(verdict.flagged, false, `"${title}" flagged with ${codes(verdict).join(', ')}`);
    assert.equal(verdict.aboutAI, false, `"${title}" is not about AI`);
  });
}

// --- Denials and thumbnails ------------------------------------------------

test('"no AI was used" is a human claim, not a confession', () => {
  for (const video of [
    v('I animated this by hand', 'No AI was used in the making of this video.'),
    v('This is NOT AI generated. Real footage of ball lightning'),
    v('Oil painting timelapse', 'Painted without any generative AI. #noai'),
    v('My short film', 'This film does not use AI generated imagery.'),
  ]) {
    const verdict = detectAI(video, null, { level: 'strict' });
    assert.equal(verdict.flagged, false, `${video.title}: ${codes(verdict).join(', ')}`);
    assert.equal(verdict.humanClaim, true, video.title);
  }
});

test('rejecting AI in passing does not count against a video', () => {
  const verdict = detectAI(v('Hand-built cabin in the woods', 'Tired of AI generated slop? Subscribe for real builds.'), null, { level: 'strict' });
  assert.equal(verdict.flagged, false, codes(verdict).join(', '));
});

test('"not just AI generated" is still AI generated', () => {
  assert.ok(detectAI(v('Not just AI generated: an AI film with a soul'), null, { level: 'balanced' }).flagged);
});

test('an AI thumbnail alone does not hide a video', () => {
  const verdict = detectAI(v('Restoring a 1967 Mustang', 'Thumbnail made with Midjourney. Everything else is real.'), null, { level: 'strict' });
  assert.equal(verdict.flagged, false, codes(verdict).join(', '));
  assert.ok(codes(verdict).includes('ai-thumbnail'));
});

// --- Levels ----------------------------------------------------------------

test('levels are ordered and "off" never flags', () => {
  assert.ok(AI_LEVELS.strict < AI_LEVELS.balanced && AI_LEVELS.balanced <= AI_LEVELS.relaxed);
  assert.equal(detectAI(v('AI Generated Short Film'), null, { level: 'off' }).flagged, false);
});

test('weaker hints only hide under the strict filter', () => {
  for (const video of [
    v("Star Wars as a 1950's Super Panavision 70 film"),
    v('I Asked AI to Draw Every Country as a Villain'),
    v('Sora 2 first impressions'),
  ]) {
    assert.equal(detectAI(video, null, { level: 'balanced' }).flagged, false, `${video.title} at balanced`);
    assert.equal(detectAI(video, null, { level: 'strict' }).flagged, true, `${video.title} at strict`);
  }
});

test('relaxed hides plain statements but not tags or formats alone', () => {
  assert.ok(detectAI(v('AI Generated Short Film'), null, { level: 'relaxed' }).flagged);
  assert.ok(detectAI(v('Ocean', 'Made with AI.'), null, { level: 'relaxed' }).flagged);
  assert.equal(detectAI(v('Ocean ambience', '#aimusic'), null, { level: 'relaxed' }).flagged, false);
});

test('an exempted channel is never flagged', () => {
  assert.equal(detectAI(v('AI Generated Short Film'), null, { level: 'strict', allowed: true }).flagged, false);
});

// --- Script-length descriptions --------------------------------------------

test('a pasted full script is a signal, a link-heavy description is not', () => {
  const sentence = 'The old lighthouse keeper had not spoken to another soul in eleven years, and he preferred it that way. ';
  const script = sentence.repeat(30);
  const scripted = videoEvidence(v('The Keeper', script));
  assert.ok(scripted.signals.some((s) => s.code === 'script-description'));

  const busy = `${sentence.repeat(6)}\n0:00 Intro\n2:10 Tools\n5:40 Assembly\n9:15 Finish\nhttps://example.com/a\nhttps://example.com/b\nhttps://example.com/c\n${sentence.repeat(18)}`;
  const normal = videoEvidence(v('Workbench build', busy));
  assert.equal(normal.signals.some((s) => s.code === 'script-description'), false);
});

// --- Channel evidence ------------------------------------------------------

const clean = v('The Battle of Hastings Explained');

test('a channel that names itself as AI hides all its videos', () => {
  const verdict = detectAI(clean, { title: 'AI Stories Daily' }, { level: 'balanced', trusted: true });
  assert.ok(verdict.flagged);
  assert.ok(codes(verdict).includes('channel-name'));
});

test('channels about AI are not treated as AI-made', () => {
  for (const title of ['AI Explained', 'Two Minute Papers', 'The AI Daily Brief', 'Google AI Studio']) {
    const verdict = detectAI(clean, { title }, { level: 'balanced' });
    assert.equal(verdict.flagged, false, title);
  }
  assert.equal(detectAI(clean, { title: 'AI Explained' }, { level: 'balanced' }).aboutAI, true);
});

test('a channel description that says it uses AI counts; a denial does not', () => {
  assert.ok(detectAI(clean, { title: 'Deep History', desc: 'All videos are created with AI.' }, { level: 'balanced' }).flagged);
  assert.equal(detectAI(clean, { title: 'Deep History', desc: 'No AI is used on this channel. Everything is hand drawn.' }, { level: 'strict' }).flagged, false);
});

test('a community blocklist entry hides the channel, even a followed one', () => {
  const verdict = detectAI(clean, { title: 'History Hub' }, { level: 'balanced', trusted: true, context: { blocklist: 'Example list' } });
  assert.ok(verdict.flagged);
  assert.equal(detectAI(clean, { title: 'History Hub' }, { level: 'relaxed', context: { blocklist: 'Example list' } }).flagged, true);
});

test('a channel whose uploads are mostly marked AI taints its unmarked ones', () => {
  const marked = { ai: { score: 75 } };
  const plain = { ai: { score: 0 } };
  const ev = channelEvidence({ title: 'Dream Reels' }, { videos: [marked, marked, plain, plain, plain] });
  assert.ok(ev.hard.some((s) => s.code === 'channel-pattern'));
  const few = channelEvidence({ title: 'Dream Reels' }, { videos: [marked, plain, plain, plain, plain, plain] });
  assert.equal(few.hard.some((s) => s.code === 'channel-pattern'), false);
});

test('viewer callouts and habits are soft: they spare followed channels unless strict', () => {
  const context = { vetting: { comments: { aiStrength: 2, aiExample: 'ai slop channel, reported' } } };
  const channel = { title: 'Cosmic Insights', handle: '@cosmicinsights-q6g' };
  const ev = channelEvidence(channel, context);
  const videoEv = videoEvidence(clean);
  assert.equal(aiVerdict(videoEv, ev, { level: 'balanced', trusted: false }).flagged, true);
  assert.equal(aiVerdict(videoEv, ev, { level: 'balanced', trusted: true }).flagged, false);
  assert.equal(aiVerdict(videoEv, ev, { level: 'strict', trusted: true }).flagged, true);
});

test('an AI-pointing handle is only a hint', () => {
  const channel = { title: 'Studio', handle: '@sora2aistudio' };
  assert.equal(detectAI(clean, channel, { level: 'balanced' }).flagged, false);
  assert.equal(detectAI(clean, channel, { level: 'strict' }).flagged, true);
  assert.equal(channelEvidence({ title: 'Kai', handle: '@kai' }).soft.length, 0);
  assert.equal(channelEvidence({ title: 'Samurai', handle: '@samurai' }).soft.length, 0);
});

test('signals are sorted strongest first and carry evidence', () => {
  const verdict = detectAI(v('AI Cover of Yesterday', 'Made with Suno. #aicover'), null, { level: 'balanced' });
  const points = verdict.signals.map((s) => s.points);
  assert.deepEqual(points, [...points].sort((a, b) => b - a));
  assert.ok(verdict.signals.some((s) => s.evidence));
  assert.ok(verdict.score <= 100);
});
