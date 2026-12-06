// AI-content detection from metadata, with no model involved: every verdict is
// a sum of named rules that the app can show to the person looking at it.
//
// YouTube does not return its own "altered or synthetic content" label for
// other people's videos (the API only echoes it back to the uploader), so
// this works from what uploaders, channels and viewers say in text.
//
// Scores are points out of 100. Thresholds live in AI_LEVELS below.

import { normalize, phraseRegex, firstMatch, allMatches, hashtags, isScriptLike } from './text.js';

/**
 * Minimum score at which a video is hidden, per filter setting.
 *   relaxed  – the uploader plainly says it is AI
 *   balanced – that, or it is named or tagged as an AI format
 *   strict   – any reasonable suspicion
 */
export const AI_LEVELS = { off: Infinity, relaxed: 70, balanced: 60, strict: 35 };

// ---------------------------------------------------------------------------
// Vocabulary (all patterns are written against normalize()d text)
// ---------------------------------------------------------------------------

/** Generative tools. Only used next to a verb ("made with …"), so short names are safe here. */
const TOOL = [
  'sora(?: ?[2-9])?(?: ai)?', 'veo ?[2-9]?(?: \\d)?', 'midjourney', 'stable diffusion', 'sdxl', 'dall e ?[2-4]?', 'dalle ?[2-4]?',
  'runway(?: ?ml| gen ?[2-9]| aleph)?', 'gen ?[34] (?:alpha|turbo)', 'kling(?: ai| ?[1-9](?: \\d)?)?', 'pika(?: labs| ai| ?[12](?: \\d)?)?',
  'luma(?: ai| labs| dream machine)?', 'dream machine', 'hailuo(?: ai)?', 'minimax', 'seedance', 'seedream', 'higgsfield', 'hedra',
  'heygen', 'synthesia', 'invideo(?: ai)?', 'pictory', 'fliki', 'suno(?: ai)?', 'udio', 'elevenlabs', 'eleven labs', 'murf(?: ai)?',
  'notebooklm', 'notebook lm', 'nano banana', 'grok imagine', 'imagen ?[2-9]?', 'firefly', 'flux(?: ?1| kontext| pro| dev)?',
  'leonardo(?: ai)?', 'ideogram', 'comfyui', 'wan ?2(?: \\d)?', 'ltx video', 'hunyuan(?: video)?', 'vidu', 'dreamina', 'kaiber',
  'domo ?ai', 'viggle', 'krea(?: ai)?', 'chatgpt', 'gpt ?[3-9]\\w{0,2}', 'gemini', 'claude', 'grok', 'meta ai',
].join('|');

/** Tools whose bare name is unmistakable, safe to match without a verb. */
const UNAMBIGUOUS_TOOL = phraseRegex([
  'sora ?[2-9]', 'sora ai', 'openai sora', 'veo ?[2-9]', 'google veo', 'midjourney', 'stable diffusion', 'dall e ?[2-4]?', 'dalle ?[2-4]?',
  'runway gen ?[2-9]', 'runwayml', 'kling ai', 'kling ?[1-9]', 'pika labs', 'luma dream machine', 'hailuo', 'seedance', 'higgsfield',
  'heygen', 'synthesia', 'invideo ai', 'suno ai', 'suno', 'udio', 'elevenlabs', 'eleven labs', 'notebooklm', 'nano banana',
  'grok imagine', 'comfyui', 'wan ?2 \\d', 'hunyuan video', 'viggle', 'kaiber', 'domo ?ai',
]);

const AI_WORD = '(?:generative |gen )?(?:ai|artificial intelligence)(?: tools?| models?| software| technology| generators?)?';
const MAKER = '(?:made|created|generated|produced|animated|rendered|composed|written|scripted|narrated|voiced|sung|illustrated|drawn|visualized|visualised|crafted|remade|reimagined|brought to life)';
const DEGREE = '(?: (?:entirely|fully|completely|purely|wholly|100|mostly|partly|partially|solely|all))?';
const MEANS = '(?:with|by|using|via|in|on|through)';
const FILLER = '(?: (?:the|a|an|my|our|googles?|openais?|help of|power of|new|latest)){0,3}';

/** "made with AI", "generated on Runway", "written by ChatGPT", "created entirely using Veo 3". */
const MADE_WITH = phraseRegex([`${MAKER}${DEGREE} ${MEANS}${FILLER} (?:${TOOL}|${AI_WORD})`]);

/** The same statement about only the thumbnail is a much smaller matter. */
const THUMBNAIL_ONLY = phraseRegex([`thumbnails?(?: (?:is|was|are|were|art|image))?(?: ${MAKER})?${DEGREE} ${MEANS}${FILLER} (?:${TOOL}|${AI_WORD})`]);

/** AI used to touch up human footage rather than to make the video. */
const AI_ASSISTED = phraseRegex([
  `(?:edited|enhanced|upscaled|restored|colou?rized|remastered|cleaned up|translated|dubbed|subtitled|captioned|transcribed)${DEGREE} ${MEANS}${FILLER} ${AI_WORD}`,
  'ai (?:assisted|enhanced|upscaled|upscale|restored|colou?rized|remastered|dubbed|dub|translated)',
  'with (?:the )?(?:help|assistance|aid) (?:of|from) ai', 'with ai assistance', 'aided by ai', 'powered by ai',
  '(?:uses?|using|used) ai (?:tools?|technology|software)',
]);

const AI_GENERATED = phraseRegex(['ai generated', 'ai created', 'ai made', 'ai produced', 'ai written', 'ai narrated', 'ai voiced', 'ai rendered', 'ai animated']);

/** Things that are AI output by name: "AI cover", "AI short film", "AI ASMR". */
const AI_FORMAT = phraseRegex([
  'ai (?:animation|animations|anime|cartoon|cartoons|film|films|short film|movie|movies|trailer|trailers|concept trailer|music video|music|song|songs|cover|covers|art|artwork|video|videos|clip|clips|asmr|documentary|story|stories|storytelling|tale|tales|visuals|remake|parody|meme|memes|vlog|vlogs|influencer|avatar|presenter|commercial|advert|shorts|short|cat|cats|baby|babies|dog|dogs|animals|fashion|lookbook|girl|girls|images|pictures|photos|slideshow|edit|edits|mashup|sketch|comedy|horror|sitcom|series|band|singer|rapper|album|playlist|lofi|mix|remix|voice|voiceover|voice over|voices|narration|narrator|vocals|deepfake|deep fake|compilation|brainrot)',
]);

/** "AI reimagines Star Wars as…", "AI draws every country": AI output presented as the point of the video. */
const AI_AS_AUTHOR = phraseRegex([
  'ai (?:reimagines|reimagined|imagines|imagined|draws|drew|animates|recreates|recreated|remakes|sings|sang|covers|visualizes|visualises|shows what)',
  'reimagined (?:by|with|using) ai', 'imagined (?:by|with|using) ai', 'according to ai', 'if ai (?:made|directed|wrote|created|drew|designed)',
]);
/** Verbs that also turn up in news about AI ("AI creates new antibiotic"), so they count for less. */
const AI_AS_AUTHOR_LOOSE = phraseRegex(['ai (?:generates|creates|shows how|turns|turned|transforms|brings)']);

/** A person asking a model to make something: human-fronted, AI content inside. */
const ASKED_AI = phraseRegex([
  '(?:asked|told|used|let|got|forced|made|had) (?:an? |the )?(?:ai|chatgpt|sora(?: 2)?|veo ?[2-9]?|midjourney|gemini|grok|claude) (?:to )?(?:make|draw|create|generate|write|show|imagine|design|build|animate|sing|recreate|remake|finish|continue|turn|rank|roast|redesign)',
]);

const MEDIA_NOUN = '(?:video|videos|channel|content|story|stories|film|song|songs|track|tracks|episode|series|animation|music|visuals|images|imagery|footage|narration|voiceover|voice over|voice|voices|script|artwork|art)';
const AI_PARTICIPLE = '(?: (?:generated|made|created|assisted|narrated|voiced|animated|produced|written|enhanced))?';

/** Creator-written disclosures: statements about how this video was made. */
const DISCLOSURE = phraseRegex([
  'altered or synthetic', 'synthetic (?:content|media|voice|voices|narration|audio|visuals)', 'digitally (?:generated|altered|created)',
  `(?:voice|voices|voiceover|voice over|narration|narrator|vocals) (?:is |are |was |were |has been |have been )?(?:generated|cloned|synthesized|synthesised|synthetic|computer generated)`,
  `(?:this|the|our|my|these|all|some|every) ${MEDIA_NOUN}(?: (?:in this video|on this channel|here|shown))? (?:is|are|was|were|has been|have been|may be)(?: (?:entirely|fully|completely|partly|partially|mostly|all|100))? ai${AI_PARTICIPLE}`,
  `(?:uses?|using|used|contains?|containing|includes?|including|features?|featuring) ai (?:generated |created |made )?(?:voice|voices|voiceover|voice over|narration|imagery|images|visuals|art|artwork|footage|video|content|elements|animation|animations|music|vocals|material)`,
  'voice clon(?:e|ed|ing)', 'cloned voice',
]);

const GENERATION_METHOD = phraseRegex(['text to (?:video|image|speech|music|song)', 'image to video', 'prompt(?:s|ed)? (?:used|by|engineering)', 'my prompts?', 'full prompt']);
const SYNTH_VOICE = phraseRegex(['text to speech', 'tts(?: voice| narration)?', 'robot voice', 'computer voice']);

const FICTION_LONG = phraseRegex([
  '(?:this|these|the|all|our) (?:story|stories|video|videos|content|narrative|narratives|tale|tales|events|characters|names)(?: [a-z]+){0,6} (?:is|are) (?:entirely |completely |purely |wholly |a work of |works of )?(?:fictional|fiction|fictitious|dramatized|dramatised|fictionalized|fictionalised|imagined|made up)',
  'any resemblance to (?:real|actual) (?:persons|people|events|individuals)',
]);
const FICTION_SHORT = phraseRegex(['for entertainment purposes only']);

const GENRE = phraseRegex([
  'concept trailer', 'trailer concept', 'super panavision ?70', '1950s super panavision', 'italian brainrot',
  'as an? (?:19)?(?:50|60|70|80|90)s (?:dark fantasy|sitcom|anime|film|movie|sci fi|horror|panavision|cartoon)',
]);

/** Hashtags that state it outright. */
const EXPLICIT_TAGS = new Set(['aigenerated', 'aigeneratedvideo', 'aigeneratedart', 'aigeneratedmusic', 'aicreated', 'aimade', 'madewithai', 'madebyai']);
const STRONG_TAGS = new Set([
  'aiart', 'aiartwork', 'aivideo', 'aivideos', 'aianimation', 'aianimated', 'aianime', 'aifilm', 'aifilms', 'aishortfilm', 'aimovie', 'aicinema',
  'aitrailer', 'aimusic', 'aimusicvideo', 'aisong', 'aisongs', 'aicover', 'aicovers', 'aistory', 'aistories', 'aishorts', 'aiasmr', 'aicat', 'aicats',
  'aibaby', 'aidog', 'aianimals', 'aiinfluencer', 'aivoice', 'aivoiceover', 'aifunny', 'aimemes', 'aicomedy', 'aihorror', 'aiedit', 'aiedits',
  'aigirl', 'aigirls', 'ailookbook', 'aifashion', 'aivlog', 'aimeme', 'aibrainrot', 'aicartoon', 'aidocumentary', 'aiimages', 'aiphotos', 'sora2',
  'soraai', 'veo3', 'veo2', 'veo4', 'googleveo', 'midjourney', 'midjourneyart', 'midjourneyai', 'stablediffusion', 'runwayml', 'runwaygen3',
  'klingai', 'pikalabs', 'sunoai', 'suno', 'udio', 'lumaai', 'hailuoai', 'aiartcommunity', 'generativeart', 'texttovideo', 'aifilmmaking',
  'aishort', 'italianbrainrot',
]);
const WEAK_TAGS = new Set(['ai', 'artificialintelligence', 'sora', 'veo', 'chatgpt', 'openai', 'runway', 'kling', 'generativeai', 'genai', 'aitools', 'aislop', 'elevenlabs', 'heygen']);
const HUMAN_TAGS = new Set(['noai', 'notai', 'humanmade', 'noaiart', 'handdrawn', 'madebyhumans', 'nonai', 'aifree', 'humanartist', 'realnotai']);

const NEGATION_TAIL =
  '(?: (?:any|an|a|the|use|using|used|made with|made by|generated by|generated with|generated using|created with|created by|involve|involved|contain|contains|of|kind of|single|use of|more|all the|all this|this))*(?: (?:generative|gen))? (?:ai|artificial intelligence)(?: (?:generated|made|created|assisted|art|voice|voices|voiceover|tools?|content|slop|involved|used|was used|were used|here|narration|images|imagery|music|written|script|video|videos|garbage|junk))*';

/** "No AI was used", "not AI generated", "without any generative AI": the uploader says it is human-made. */
const DENIED = phraseRegex([
  `(?:no|not|non|zero|without|never|free of|free from|isnt|is not|wasnt|was not|arent|are not|werent|dont use|do not use|doesnt use|does not use|didnt use|did not use|never use|never used|refuse to use|refuses to use)${NEGATION_TAIL}`,
]);
/** "Tired of AI slop?", "unlike AI channels": mentions AI in order to reject it. Not a claim, but not a confession either. */
const AVERSION = phraseRegex([
  `(?:tired of|sick of|fed up with|unlike|instead of|rather than|avoid|avoiding|stop|ban|hate|fight|fighting|against|anti|say no to|goodbye to|drowning in|flooded with)${NEGATION_TAIL}`,
]);
const HUMAN_CLAIM = phraseRegex(['100 human(?: made)?', 'human made', 'made by (?:a |real )?(?:human|humans|human being|real people)', 'hand drawn', 'hand animated', 'real footage', 'real voice']);

/** Titles that talk about AI output rather than being it. */
const DISCUSSION = phraseRegex([
  '(?:problem|trouble|truth|rise|danger|dangers|risk|risks|threat|future|ethics|impact|state|death|end|age|era|cost|hype|bubble|lawsuit|war|backlash|debate|controversy|scam|scams|fraud|flood|plague|invasion|epidemic) (?:with|of|about|over|on|against|behind) (?:[a-z]+ )?ai',
  'ai (?:[a-z]+ )?(?:is|are|was|were|isnt|arent|will|wont|cant|cannot|keeps?|problem|debate|controversy|lawsuit|ban|banned|scam|scams|explained|ruined|ruining|killing|destroying|taking over|stealing|theft|flood|flooding|invasion|epidemic|crisis|detector|detection|versus|vs)',
  '(?:react|reacts|reacting|reaction|respond|responding|review|reviewing|reviewed|debunk|debunking|debunked|exposing|exposed|spot|spotting|detect|detecting|identify|fooled|tricked|hate|hates|against|ban|bans|banning|sue|sues|suing|versus|vs|beat|beats|replace|replaces|replacing|replaced|tried|tries|trying|tested|testing|rant|roast|roasting) (?:[a-z]+ ){0,3}ai',
  '(?:can|could|will|should|is|are|does|did|has|have|why|how did|what is|what are) (?:this |these |an? |the )?ai',
  'ai or (?:real|human|not)', 'real or ai', 'spot the ai', 'guess the ai', 'human vs ai', 'ai vs human', 'artists? vs ai', 'ai vs artists?',
]);

/** A video whose subject is AI, whoever made it. Lets people hide the topic altogether. */
const ABOUT_AI = phraseRegex([
  'artificial intelligence', 'chatgpt', 'openai', 'open ai', 'gpt ?\\d\\w*', 'llms?', 'large language models?', 'generative ai', 'gen ai', 'genai',
  'machine learning', 'deep learning', 'neural networks?', 'agi', 'superintelligence', 'midjourney', 'stable diffusion', 'google gemini',
  'gemini (?:ai|pro|ultra|flash|\\d)', 'claude (?:ai|code|opus|sonnet|haiku|\\d)', 'anthropic', 'deepseek', 'sora ?[2-9]', 'sora ai', 'veo ?\\d',
  'llama ?\\d', 'mistral ai', 'hugging ?face', 'prompt engineering', 'ai agents?', 'vibe coding', 'deepfakes?', 'ai slop',
  'ai (?:tools?|models?|chatbots?|bubble|safety|race|boom|hype|startup|company|companies|investor|art|generated)',
]);
const AI_ACRONYM = /(?<![\p{L}\p{N}])A\.?I\.?(?![\p{L}\p{N}])/u;

/** Channel names that say what the channel makes. */
const CHANNEL_NAME = phraseRegex([
  'ai (?:generated|stories|story|tales|films?|cinema|cinematics?|movies?|animations?|animated|anime|art|arts|artworks?|music|songs?|covers?|shorts|videos?|vids|asmr|toons?|dreams?|visions?|creations?|fables|memes|comedy|horror|lofi|beats|radio|vibes|wonders?|fantasy|universe|worlds?|kingdom|magic|imagination|imagined|reimagined|lookbook|fashion|girls?|babies|cats?|animals|trailers?)',
  '(?:sora|veo|midjourney|suno|kling|runway)(?: ?[2-9])? (?:ai|videos?|clips|creations?|films?|studio|shorts|art|music|central|daily|world)',
]);
const CHANNEL_HANDLE = /(?:^|[._-])ai(?:$|[._-])|sora2|veo3|aigenerat|aivideo|aiart|aistor|aifilm|aianim|aimusic|aicover|aishorts|aicinema|aistudio|aitales|aitoon|aiasmr|aidream|aivision|aicreat/;
const TAG_IN_TITLE = /[([]\s*(?:made (?:with|by) |100% )?A\.?I\.?(?:[ -](?:generated|version|cover|edit|animation|art|music|video|film|short|remake|parody|made|voice))?\s*[)\]]/i;

// ---------------------------------------------------------------------------
// Video-level evidence
// ---------------------------------------------------------------------------

function signal(code, points, label, evidence) {
  return { code, points, label, evidence: evidence ? String(evidence).slice(0, 120) : undefined };
}

function sumPoints(signals) {
  let sum = 0;
  for (const s of signals || []) sum += s.points;
  return sum;
}

/**
 * Evidence found in one video's own text.
 * @param {object} video  normalized video (title, desc, tags, dstat, synthetic)
 * @returns {{ signals: object[], aboutAI: boolean, humanClaim: boolean, score: number }}
 */
export function videoEvidence(video) {
  const signals = [];
  const rawTitle = String(video.title || '');
  let title = normalize(rawTitle);
  let desc = normalize(video.desc || '');
  let tags = normalize((video.tags || []).join(' , '));
  const tagSet = new Set([...hashtags(rawTitle), ...hashtags(video.desc || ''), ...(video.tags || []).map((t) => normalize(t).replace(/\s+/g, ''))]);

  // Topic is judged before anything is blanked out: "No, AI won't take your job" is still about AI.
  const topical = AI_ACRONYM.test(rawTitle) || !!firstMatch(ABOUT_AI, title) || !!firstMatch(ABOUT_AI, tags);

  // "No AI was used" must not read as "AI was used".
  let humanClaim = false;
  const withoutRejections = (text) =>
    text
      .replace(DENIED, (m) => {
        humanClaim = true;
        return ' '.repeat(m.length);
      })
      .replace(AVERSION, (m) => ' '.repeat(m.length));
  title = withoutRejections(title);
  desc = withoutRejections(desc);
  tags = withoutRejections(tags);
  if (firstMatch(HUMAN_CLAIM, `${title} . ${desc}`)) humanClaim = true;
  for (const t of tagSet) if (HUMAN_TAGS.has(t)) humanClaim = true;

  // A credit for the thumbnail alone says nothing about the video.
  const thumbOnly = firstMatch(THUMBNAIL_ONLY, `${desc} . ${tags}`);
  if (thumbOnly) {
    desc = desc.replace(THUMBNAIL_ONLY, (m) => ' '.repeat(m.length));
    tags = tags.replace(THUMBNAIL_ONLY, (m) => ' '.repeat(m.length));
  }
  const body = `${desc} . ${tags}`;
  const everywhere = `${title} . ${body}`;

  // A title that discusses AI output ("The problem with AI music") counts for half.
  const discussion = !!firstMatch(DISCUSSION, title) || (/\?\s*$/.test(rawTitle) && topical);
  const soften = (points) => (discussion ? Math.round(points / 2) : points);

  if (video.synthetic === true) signals.push(signal('yt-label', 100, 'Labelled by YouTube as altered or synthetic'));

  const madeTitle = firstMatch(MADE_WITH, title);
  const madeBody = firstMatch(MADE_WITH, body);
  if (madeTitle) signals.push(signal('made-with', soften(75), 'Title says it was made with AI', madeTitle));
  else if (madeBody) signals.push(signal('made-with', 70, 'Description says it was made with AI', madeBody));
  else if (thumbOnly) signals.push(signal('ai-thumbnail', 15, 'Thumbnail made with AI', thumbOnly));
  const made = madeTitle || madeBody;

  const genTitle = firstMatch(AI_GENERATED, title);
  const genTags = firstMatch(AI_GENERATED, tags);
  const genDesc = firstMatch(AI_GENERATED, desc);
  if (genTitle) signals.push(signal('ai-generated', soften(75), 'Title says "AI generated"', genTitle));
  else if (genTags) signals.push(signal('ai-generated', 55, 'Tags say "AI generated"', genTags));
  else if (genDesc && !made) signals.push(signal('ai-generated', soften(50), 'Description mentions "AI generated"', genDesc));

  const bracket = rawTitle.match(TAG_IN_TITLE);
  if (bracket) signals.push(signal('title-tag', 70, 'Title is tagged (AI)', bracket[0]));

  const disclosed = firstMatch(DISCLOSURE, `${title} . ${desc}`);
  if (disclosed) signals.push(signal('disclosure', 70, 'Uploader discloses AI or synthetic media', disclosed));

  const formatTitle = firstMatch(AI_FORMAT, title);
  const formatTags = firstMatch(AI_FORMAT, tags);
  const formatDesc = firstMatch(AI_FORMAT, desc);
  if (formatTitle) signals.push(signal('ai-format', soften(60), 'Title names an AI format', formatTitle));
  else if (formatTags) signals.push(signal('ai-format', soften(45), 'Tags name an AI format', formatTags));
  else if (formatDesc && !disclosed) signals.push(signal('ai-format', soften(30), 'Description names an AI format', formatDesc));

  const author = firstMatch(AI_AS_AUTHOR, title);
  const authorLoose = firstMatch(AI_AS_AUTHOR_LOOSE, title);
  // "AI covers" reads as both a format and a verb; count it once.
  if (author && !formatTitle) signals.push(signal('ai-author', soften(60), 'Title presents AI as the maker', author));
  else if (authorLoose && !formatTitle) signals.push(signal('ai-author', soften(40), 'Title presents AI as the maker', authorLoose));
  const asked = firstMatch(ASKED_AI, title);
  if (asked) signals.push(signal('asked-ai', 40, 'Built around asking an AI to make something', asked));

  const explicitTags = [...tagSet].filter((t) => EXPLICIT_TAGS.has(t));
  const strongTags = [...tagSet].filter((t) => STRONG_TAGS.has(t));
  const weakTags = [...tagSet].filter((t) => WEAK_TAGS.has(t));
  const show = (list) => list.slice(0, 4).map((t) => `#${t}`).join(' ');
  if (explicitTags.length) signals.push(signal('hashtags', Math.min(90, 70 + 10 * (explicitTags.length + strongTags.length - 1)), 'Tagged as AI-generated', show([...explicitTags, ...strongTags])));
  else if (strongTags.length) signals.push(signal('hashtags', Math.min(85, 65 + 10 * (strongTags.length - 1)), 'Tagged as AI content', show(strongTags)));
  else if (weakTags.length) signals.push(signal('hashtags-weak', 25, 'Tagged with an AI topic', show(weakTags)));

  const toolTitle = firstMatch(UNAMBIGUOUS_TOOL, title);
  const toolsBody = allMatches(UNAMBIGUOUS_TOOL, body);
  if (toolTitle && !madeTitle) signals.push(signal('tool-title', 40, 'Title names a generative tool', toolTitle));
  if (toolsBody.length && !madeBody) signals.push(signal('tools-credited', Math.min(75, 25 * toolsBody.length), 'Generative tools credited in the description', toolsBody.slice(0, 4).join(', ')));

  const assisted = firstMatch(AI_ASSISTED, everywhere);
  if (assisted && !made && !disclosed) signals.push(signal('ai-assisted', 30, 'AI-assisted production', assisted));

  const method = firstMatch(GENERATION_METHOD, everywhere);
  if (method) signals.push(signal('method', 35, 'Mentions a generation method', method));
  const voice = firstMatch(SYNTH_VOICE, `${title} . ${desc}`);
  if (voice) signals.push(signal('synthetic-voice', 25, 'Mentions a synthetic voice', voice));

  const genre = firstMatch(GENRE, title);
  if (genre) signals.push(signal('genre', 45, 'A format that is almost always AI-made', genre));

  const fictionLong = firstMatch(FICTION_LONG, desc);
  const fictionShort = firstMatch(FICTION_SHORT, desc);
  if (fictionLong) signals.push(signal('fiction-disclaimer', 35, 'Carries a "this story is fictional" disclaimer', fictionLong));
  else if (fictionShort) signals.push(signal('fiction-disclaimer', 15, 'Carries an "entertainment purposes only" disclaimer', fictionShort));

  if (isScriptLike(video.dstat)) {
    signals.push(signal('script-description', 30, 'Description is the whole script pasted in', `${video.dstat.len} characters of prose, ${video.dstat.links} links`));
  }

  if (humanClaim) signals.push(signal('human-claim', -40, 'Uploader says no AI was used'));

  const score = Math.max(0, sumPoints(signals));
  return { signals, aboutAI: topical || signals.some((s) => s.points >= 40), humanClaim, score };
}

// ---------------------------------------------------------------------------
// Channel-level evidence
// ---------------------------------------------------------------------------

/**
 * Evidence about a channel as a whole. Hard evidence (statements, lists, the
 * channel's own labelled uploads) applies to everyone. Soft evidence (habits
 * and hearsay) is only held against channels the person has not chosen to
 * follow, unless they asked for the strict filter.
 *
 * @param {object} channel   normalized channel
 * @param {object} [context]
 * @param {object[]} [context.videos]     recent videos of this channel: { ai: videoEvidence(), dstat }
 * @param {object} [context.vetting]      comment scan and cadence, if the channel has been vetted
 * @param {string|null} [context.blocklist] name of a community list the channel is on
 * @param {boolean} [context.markedAI]    the person flagged this channel as AI themselves
 */
export function channelEvidence(channel, context = {}) {
  const hard = [];
  const soft = [];
  if (!channel) return { hard, soft, aboutAI: false };

  const rawName = String(channel.title || '');
  const name = normalize(rawName);
  const about = normalize(channel.desc || '');
  const keywords = normalize(channel.keywords || '');
  const handle = String(channel.handle || '').normalize('NFKC').toLowerCase().replace(/^@/, '');

  if (context.markedAI) hard.push(signal('you-flagged', 100, 'You marked this channel as AI'));
  if (context.blocklist) hard.push(signal('blocklist', 80, 'On a community AI blocklist', context.blocklist));

  if (firstMatch(CHANNEL_NAME, name)) hard.push(signal('channel-name', 60, 'Channel name says it makes AI content', rawName));
  else if (handle && CHANNEL_HANDLE.test(handle)) soft.push(signal('channel-handle', 35, 'Channel handle points to AI content', `@${handle}`));

  const aboutClean = about.replace(DENIED, ' ').replace(AVERSION, ' ');
  const said = firstMatch(MADE_WITH, aboutClean) || firstMatch(AI_GENERATED, aboutClean) || firstMatch(DISCLOSURE, aboutClean);
  if (said) hard.push(signal('channel-about', 60, 'Channel description says it uses AI', said));
  const keyworded = firstMatch(AI_FORMAT, keywords) || firstMatch(AI_GENERATED, keywords);
  if (keyworded) soft.push(signal('channel-keywords', 45, 'Channel keywords name AI content', keyworded));

  const videos = context.videos || [];
  if (videos.length >= 3) {
    const marked = videos.filter((v) => (v.ai?.score ?? 0) >= AI_LEVELS.balanced).length;
    if (marked >= 2 && marked / videos.length >= 0.3) {
      hard.push(signal('channel-pattern', 60, `${marked} of its last ${videos.length} uploads are marked as AI`));
    }
    const scripted = videos.filter((v) => isScriptLike(v.dstat)).length;
    if (scripted >= 3 && scripted / videos.length >= 0.5) {
      soft.push(signal('channel-scripts', 35, `${scripted} of its last ${videos.length} descriptions are full scripts`));
    }
  }

  const vet = context.vetting;
  if (vet?.comments) {
    const c = vet.comments;
    if (c.aiStrength >= 2) soft.push(signal('viewers-say-ai', 60, 'Viewers call it AI in the top comments', c.aiExample));
    else if (c.aiStrength >= 1) soft.push(signal('viewers-say-ai', 35, 'A top comment calls it AI', c.aiExample));
  }
  if (vet?.cadence && vet.cadence.perDay >= 3 && vet.cadence.hoursPerDay >= 1) {
    soft.push(signal('mass-produced', 25, `Publishes about ${Math.round(vet.cadence.perDay)} long videos a day`));
  }

  const aboutAI = AI_ACRONYM.test(rawName) || !!firstMatch(ABOUT_AI, name) || hard.length > 0;
  return { hard, soft, aboutAI };
}

// ---------------------------------------------------------------------------
// Verdict
// ---------------------------------------------------------------------------

/**
 * Combine video and channel evidence into one verdict.
 *
 * @param {object} videoEv    from videoEvidence()
 * @param {object} channelEv  from channelEvidence()
 * @param {object} opts
 * @param {'off'|'relaxed'|'balanced'|'strict'} opts.level
 * @param {boolean} opts.trusted   the person follows this channel
 * @param {boolean} [opts.allowed] the person exempted this channel from filtering
 */
export function aiVerdict(videoEv, channelEv, opts) {
  const level = Object.hasOwn(AI_LEVELS, opts.level) ? opts.level : 'balanced';
  const signals = [...(videoEv?.signals || []), ...(channelEv?.hard || [])];
  // Habits and hearsay are not held against a followed channel unless the strict filter is on.
  if (!opts.trusted || level === 'strict') signals.push(...(channelEv?.soft || []));
  const score = Math.max(0, Math.min(100, sumPoints(signals)));
  const aboutAI = !!(videoEv?.aboutAI || channelEv?.aboutAI);
  const flagged = !opts.allowed && score >= AI_LEVELS[level];
  signals.sort((a, b) => b.points - a.points);
  return { score, flagged, aboutAI, signals, humanClaim: !!videoEv?.humanClaim };
}

/** One-call convenience used by tests and the demo. */
export function detectAI(video, channel, opts = {}) {
  const videoEv = videoEvidence(video);
  const channelEv = channelEvidence(channel, opts.context || {});
  return aiVerdict(videoEv, channelEv, { level: opts.level || 'balanced', trusted: !!opts.trusted, allowed: !!opts.allowed });
}
