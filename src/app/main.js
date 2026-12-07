// Sift: the app shell. Plain DOM, no framework.

import { openStore } from './store.js';
import { startPlayer, stopPlayer } from './player.js';
import { sync, prepareVideo, evidenceFor } from './sync.js';
import { YouTube, quotaTracker, friendlyError, DAILY_QUOTA } from '../api/youtube.js';
import { importFiles, parsePastedChannels } from '../import/takeout.js';
import { DEFAULT_SETTINGS, classify, summarizeHidden, REASONS } from '../core/filter.js';
import { buildProfile, inverseFrequency, topInterests } from '../core/profile.js';
import { buildView, scoreItem } from '../core/rank.js';
import { channelReputation } from '../core/vetting.js';
import { formatDuration, formatCount, timeAgo, DAY, HOUR } from '../core/time.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const PAGE = 48;

const store = await openStore();
const quota = quotaTracker(() => store.get('quota'), (q) => store.set('quota', q));
let token = sessionStorage.getItem('sift-token') || null;
const api = new YouTube({ key: () => store.get('apiKey', ''), token: () => token, onQuota: (b, c) => quota.add(b, c) });

let profileCache = null;
const app = {
  store,
  api,
  quota,
  settings: () => ({ ...DEFAULT_SETTINGS, ...store.get('settings', {}) }),
  profile(force = false) {
    if (!profileCache || force) {
      const dismissedIds = new Set(actions().dismissed);
      profileCache = buildProfile({
        subs: store.get('subs', []),
        history: store.get('history', []),
        liked: store.get('liked', []),
        disliked: [...store.videos.values()].filter((v) => dismissedIds.has(v.id)),
        videos: store.videos,
        channels: store.channels,
        now: Date.now(),
      });
    }
    return profileCache;
  },
};

function actions() {
  return { blocked: [], allowed: [], markedAI: [], dismissed: [], revealed: [], ...store.get('actions', {}) };
}
async function updateActions(fn) {
  const a = actions();
  fn(a);
  await store.set('actions', a);
  feedsCache = null;
}

// ---------------------------------------------------------------------------
// Feeds
// ---------------------------------------------------------------------------

let feedsCache = null;

function computeFeeds() {
  const now = Date.now();
  const settings = app.settings();
  const subs = store.get('subs', []);
  const followed = new Set(subs.map((s) => s.channelId));
  const a = actions();
  const sets = { blocked: new Set(a.blocked), allowed: new Set(a.allowed), dismissed: new Set(a.dismissed), revealed: new Set(a.revealed), markedAI: new Set(a.markedAI) };
  const watched = new Set(store.get('history', []).map((h) => h.videoId));
  const trust = store.get('trust', {});
  const profile = app.profile();
  const evCache = new Map();
  const repCache = new Map();
  const items = [];

  for (const v0 of store.videos.values()) {
    if ((v0.publishedAt || 0) < now - 120 * DAY) continue;
    const v = v0.ai ? v0 : prepareVideo(v0);
    const ch = store.channels.get(v.channelId);
    const isFollowed = followed.has(v.channelId);
    if (!evCache.has(v.channelId)) evCache.set(v.channelId, evidenceFor(store, ch, { followed: isFollowed, markedAI: sets.markedAI.has(v.channelId) }));
    const ev = evCache.get(v.channelId);
    let rep = null;
    if (!isFollowed && ch?.vet) {
      if (!repCache.has(ch.id)) {
        const t = { ...(trust[ch.id] || {}), watched: profile.watched.get(ch.id)?.count || 0 };
        repCache.set(ch.id, channelReputation(ch, { now, videos: ch.vet.sample, cadence: ch.vet.cadence, comments: ch.vet.comments, trust: t, ai: ev }));
      }
      rep = repCache.get(ch.id);
    }
    const verdict = classify(v, {
      settings,
      followed,
      blocked: sets.blocked,
      allowed: sets.allowed,
      dismissed: sets.dismissed,
      watched,
      channelEv: ev,
      reputation: rep,
      vetted: !!ch?.vet,
      revealed: sets.revealed.has(v.id),
    });
    items.push({ video: v, verdict, channel: ch, trust: trust[v.channelId] });
  }

  const visible = items.filter((i) => i.verdict.visible);
  const { idf } = inverseFrequency(visible.map((i) => i.video));
  const ctx = { profile, idf, now, settings };
  return {
    foryou: buildView('foryou', visible, ctx),
    subscriptions: buildView('subscriptions', visible.concat(items.filter((i) => !i.verdict.visible && i.verdict.watched && i.verdict.reasons.length === 0)), ctx),
    discover: buildView('discover', visible, ctx),
    hidden: summarizeHidden(items),
    items,
    ctx,
  };
}

function feeds() {
  feedsCache ||= computeFeeds();
  return feedsCache;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const main = $('#main');
let view = 'foryou';
let shown = PAGE;

function card(item, { hidden = false } = {}) {
  const { video: v, verdict, rank } = item;
  const name = item.channel?.title || v.channelTitle;
  const badges = [];
  if (!verdict.followed) {
    const tier = verdict.reputation?.tier;
    badges.push(`<span class="badge new">New channel${tier ? ` · ${tier}` : ''}</span>`);
  }
  if (verdict.ai.aboutAI && !verdict.ai.flagged) badges.push('<span class="badge">About AI</span>');
  if (verdict.ai.score >= 25 && !verdict.ai.flagged) badges.push(`<span class="badge warn">Possible AI · ${verdict.ai.score}</span>`);
  if (v.paid) badges.push('<span class="badge warn">Paid promotion</span>');
  if (v.live === 'live') badges.push('<span class="badge bad">Live</span>');
  if (verdict.watched) badges.push('<span class="badge">Watched</span>');
  if (hidden) for (const r of verdict.reasons) badges.push(`<span class="badge bad">${esc(r.label)}</span>`);
  const why = hidden
    ? verdict.reasons.map((r) => esc(r.detail || r.label)).join(' · ')
    : (rank?.why || []).slice(0, 2).map(esc).join(' · ');
  const menu = hidden
    ? `<button data-action="reveal">Show this video anyway</button><button data-action="allow">Always allow ${esc(name)}</button>`
    : `<button data-action="dismiss">Not interested</button><button data-action="block">Block ${esc(name)}</button><button data-action="flag-ai">Flag ${esc(name)} as AI</button>`;
  return `<article class="card${verdict.watched ? ' watched' : ''}" data-id="${esc(v.id)}" data-channel="${esc(v.channelId)}">
    <button class="thumb" data-action="play" aria-label="Play ${esc(v.title)}"><img loading="lazy" src="${esc(v.thumb)}" alt="">${v.durationSec ? `<span class="dur">${formatDuration(v.durationSec)}</span>` : ''}</button>
    <div class="card-body">
      <button class="title" data-action="play">${esc(v.title)}</button>
      <div class="menu more"><button class="icon-button" data-action="menu" aria-label="More actions" aria-haspopup="true">⋮</button><div class="menu-list">${menu}<button data-action="details">Why this?</button></div></div>
      <div class="meta">${esc(name)} · ${v.views != null ? `${formatCount(v.views)} views · ` : ''}${timeAgo(v.publishedAt)}</div>
      ${why ? `<div class="why">${why}</div>` : ''}
      ${badges.length ? `<div class="badges">${badges.join('')}</div>` : ''}
    </div>
  </article>`;
}

function list(items, empty) {
  if (!items.length) return `<p class="empty">${empty}</p>`;
  const more = items.length > shown ? `<div class="load-more"><button class="button" data-action="more">Show more</button></div>` : '';
  return `<div class="grid">${items.slice(0, shown).map((i) => card(i)).join('')}</div>${more}`;
}

function needsSetup() {
  return !store.get('apiKey') || !store.get('subs', []).length;
}
function showSetup() {
  return needsSetup() || !store.get('lastSync');
}

function render() {
  for (const a of document.querySelectorAll('.tabs a')) {
    if (a.dataset.view === view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  if (view === 'settings') return renderSettings();
  if (showSetup()) {
    if (syncing) {
      main.innerHTML = '<h1>Building your feed</h1><p class="lede">Checking your channels and vetting new ones. The first run takes a minute.</p>';
      return;
    }
    return renderSetup();
  }
  const f = feeds();
  const pending = f.hidden.pending;
  if (view === 'foryou') {
    main.innerHTML = `<h1>For you</h1>${list(f.foryou, 'Nothing new yet. Press refresh to check your channels.')}`;
  } else if (view === 'subscriptions') {
    main.innerHTML = `<h1>Subscriptions</h1><p class="lede">Newest first from the ${store.get('subs', []).length} channels you follow, with the filters applied.</p>${list(f.subscriptions, 'No videos yet. Press refresh.')}`;
  } else if (view === 'discover') {
    main.innerHTML = `<h1>Discover</h1><p class="lede">Channels you don't follow, found through the channels you do and through your interests. Each one is vetted first: its age, upload rate, likes and what viewers say in its top comments.${pending ? ` ${pending} videos from new channels are waiting to be checked.` : ''}</p>${list(f.discover, 'No new channels yet. Discovery runs after each refresh.')}`;
  } else if (view === 'filtered') {
    renderFiltered(f);
  }
}

function renderFiltered(f) {
  const order = ['ai', 'reputation', 'quality', 'paid', 'shorts', 'ai-topic', 'muted', 'kids', 'duration', 'language', 'upcoming'];
  const hint = {
    ai: 'Uploader, tags, channel or viewers indicate it is AI-generated.',
    reputation: 'New channels that failed vetting.',
    quality: 'Clickbait titles, very few likes for the views, or no description.',
    shorts: 'Hidden by your Shorts setting.',
  };
  let html = `<h1>Filtered</h1><p class="lede">What was kept out of your feeds and why. Open a video's menu to show it anyway or always allow its channel.</p>`;
  let any = false;
  for (const code of order) {
    const group = f.hidden.groups.get(code);
    if (!group?.length) continue;
    any = true;
    group.sort((a, b) => (b.video.publishedAt || 0) - (a.video.publishedAt || 0));
    html += `<details class="group"${code === 'ai' ? ' open' : ''}><summary><span class="group-head">${esc(REASONS[code])} <span class="badge">${group.length}</span> <span class="hint">${esc(hint[code] || '')}</span></span></summary><div class="grid">${group.slice(0, 60).map((i) => card(i, { hidden: true })).join('')}</div></details>`;
  }
  if (!any) html += '<p class="empty">Nothing has been filtered yet.</p>';
  main.innerHTML = html;
}

function renderSetup() {
  const hasKey = !!store.get('apiKey');
  const subs = store.get('subs', []);
  main.innerHTML = `<h1>Set up Sift</h1>
  <p class="lede">Two steps. Everything stays in this browser; nothing is sent anywhere except to YouTube's API.</p>
  ${apiKeyPanel(hasKey)}
  ${importPanel(subs)}`;
}

function apiKeyPanel(hasKey) {
  return `<section class="panel"><h2>1. YouTube API key ${hasKey ? '<span class="ok">✓</span>' : ''}</h2>
    <ol class="steps">
      <li>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener">Google Cloud console</a> and create a project (free, no billing needed).</li>
      <li>Enable <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank" rel="noopener">YouTube Data API v3</a> for it.</li>
      <li>Under <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">Credentials</a>, create an API key. Restrict it to YouTube Data API v3 and to this website (${esc(location.origin)}/*).</li>
    </ol>
    <div class="field"><label for="api-key">API key</label><input id="api-key" type="password" autocomplete="off" spellcheck="false" value="${esc(store.get('apiKey', ''))}" placeholder="AIza…"></div>
    <div class="row"><button class="button primary" data-action="save-key">Save and test key</button><span id="key-result"></span></div>
  </section>`;
}

function importPanel(subs) {
  const history = store.get('history', []);
  return `<section class="panel"><h2>2. Your subscriptions and history ${subs.length ? '<span class="ok">✓</span>' : ''}</h2>
    <p>${subs.length ? `${subs.length} channels` : 'No channels yet'}${history.length ? ` and ${formatCount(history.length)} watched videos` : ''} imported.</p>
    <h3>Google Takeout (subscriptions and watch history)</h3>
    <p>Go to <a href="https://takeout.google.com/" target="_blank" rel="noopener">takeout.google.com</a>, press <em>Deselect all</em>, tick <em>YouTube and YouTube Music</em>, and under <em>All YouTube data included</em> keep only <em>history</em> and <em>subscriptions</em>. Choose JSON for history if offered. Then pick the downloaded zip here; no need to unzip it.</p>
    <div class="field"><label for="import-files">Takeout zip, or subscriptions.csv / watch-history files</label><input id="import-files" type="file" multiple accept=".zip,.tgz,.gz,.json,.html,.csv"></div>
    <div id="import-result"></div>
    <h3>Or add channels by hand</h3>
    <div class="field"><label for="paste-channels">Channel links or @handles, one per line</label><textarea id="paste-channels" placeholder="https://www.youtube.com/@TechnologyConnections&#10;@veritasium"></textarea></div>
    <div class="row"><button class="button" data-action="add-pasted">Add channels</button><span id="paste-result"></span></div>
    ${store.get('clientId') ? `<h3>Or sign in with Google</h3><p>Imports your subscriptions and liked videos directly.</p><button class="button" data-action="google">Sign in with Google</button><span id="google-result"></span>` : ''}
    ${subs.length && store.get('apiKey') ? `<div class="row" style="margin-top:16px"><button class="button primary" data-action="first-sync">Build my feed</button></div>` : ''}
  </section>`;
}

function renderSettings() {
  const s = app.settings();
  const q = quota.used();
  const opt = (name, value, label) => `<option value="${value}"${String(s[name]) === String(value) ? ' selected' : ''}>${label}</option>`;
  const prof = app.profile();
  const interests = topInterests(prof, 15).map((t) => esc(t.term)).join(', ');
  main.innerHTML = `<h1>Settings</h1>
  <section class="panel"><h2>Filters</h2>
    <div class="field"><label for="set-ai">AI-generated videos</label>
      <select id="set-ai" data-setting="ai">${opt('ai', 'strict', 'Strict: hide on any reasonable suspicion')}${opt('ai', 'balanced', 'Balanced: hide when labelled, tagged or named as AI')}${opt('ai', 'relaxed', 'Relaxed: hide only when the uploader says so')}${opt('ai', 'off', 'Off')}</select>
      <span class="hint">Channels you follow are only judged on what they say; viewer complaints and habits count against new channels.</span></div>
    <label class="check"><input type="checkbox" data-setting="hideAITopic"${s.hideAITopic ? ' checked' : ''}> <span>Also hide videos <em>about</em> AI</span></label>
    <div class="field"><label for="set-quality">Low-quality videos</label>
      <select id="set-quality" data-setting="quality">${opt('quality', 'strict', 'Strict')}${opt('quality', 'balanced', 'Balanced')}${opt('quality', 'lenient', 'Lenient')}${opt('quality', 'off', 'Off')}</select>
      <span class="hint">Judged on clickbait titles, likes relative to views, and missing descriptions. New channels must also pass vetting.</span></div>
    <div class="field"><label for="set-shorts">Shorts</label><select id="set-shorts" data-setting="shorts">${opt('shorts', 'hide', 'Hide')}${opt('shorts', 'show', 'Show')}</select></div>
    <div class="field"><label for="set-discovery">New channels in For you</label><select id="set-discovery" data-setting="discovery">${opt('discovery', 'more', 'More (about 1 in 3)')}${opt('discovery', 'some', 'Some (about 1 in 5)')}${opt('discovery', 'off', 'None')}</select></div>
    <div class="field"><label for="set-playin">When you tap a video on your phone</label><select id="set-playin" data-setting="playIn">${opt('playIn', 'sift', 'Play it here (skips sponsor segments)')}${opt('playIn', 'app', 'Open it in the YouTube app')}</select></div>
    <label class="check"><input type="checkbox" data-setting="skipSponsors"${s.skipSponsors ? ' checked' : ''}> <span>Skip sponsor reads, self-promotion and subscribe reminders while playing (uses <a href="https://sponsor.ajay.app/" target="_blank" rel="noopener">SponsorBlock</a>)</span></label>
    <label class="check"><input type="checkbox" data-setting="hidePaid"${s.hidePaid ? ' checked' : ''}> <span>Hide videos the creator declared as paid promotion</span></label>
    <label class="check"><input type="checkbox" data-setting="vetComments"${s.vetComments ? ' checked' : ''}> <span>Read top comments when vetting new channels (2 quota units per channel)</span></label>
    <div class="field"><label for="set-min">Minimum length (minutes, 0 for none)</label><input id="set-min" type="number" min="0" step="1" data-setting="minMinutes" value="${s.minMinutes}"></div>
    <div class="field"><label for="set-muted">Muted words</label><input id="set-muted" type="text" data-setting="mutedWords" value="${esc(s.mutedWords.join(', '))}" placeholder="reaction, prank"><span class="hint">Comma separated. Videos with these in the title or tags are hidden.</span></div>
  </section>
  ${apiKeyPanel(!!store.get('apiKey'))}
  ${importPanel(store.get('subs', []))}
  <section class="panel"><h2>Google sign-in (optional)</h2>
    <p>Lets Sift read your subscriptions and liked videos straight from YouTube. Needs an OAuth client ID of type <em>Web application</em> from the same Cloud project, with ${esc(location.origin)} as an authorised JavaScript origin, and you added as a test user on the consent screen.</p>
    <div class="field"><label for="client-id">OAuth client ID</label><input id="client-id" type="text" spellcheck="false" value="${esc(store.get('clientId', ''))}" placeholder="1234-abc.apps.googleusercontent.com"></div>
    <button class="button" data-action="save-client">Save</button>
  </section>
  <section class="panel"><h2>Your profile</h2>
    <p>${prof.counts.subs} channels followed, ${formatCount(prof.counts.history)} watched videos, ${prof.counts.liked} likes.</p>
    <p><strong>Top interests:</strong> ${interests || 'none yet'}</p>
    <p><strong>Blocked channels:</strong> ${actions().blocked.length} · <strong>Allowed:</strong> ${actions().allowed.length} · <strong>Flagged as AI:</strong> ${actions().markedAI.length} <button class="button small" data-action="reset-actions">Clear these</button></p>
  </section>
  <section class="panel"><h2>Quota today</h2>
    <p>${formatCount(q.main || 0)} of ${formatCount(DAILY_QUOTA.main)} units · ${q.search || 0} of ${DAILY_QUOTA.search} searches. Resets at midnight Pacific time.</p>
    <p>Last refresh: ${store.get('lastSync') ? timeAgo(store.get('lastSync')) : 'never'}.</p>
    <button class="button" data-action="reset-all">Delete all data in this browser</button>
  </section>`;
}

function detailsHTML(item) {
  const { video: v, verdict } = item;
  const f = feeds();
  const rank = item.rank || scoreItem(item, f.ctx);
  const li = (label, pts) => `<li>${esc(label)}${pts != null ? `<span class="pts">${pts > 0 ? '+' : ''}${pts}</span>` : ''}</li>`;
  let html = `<h2>${esc(v.title)}</h2><p>${esc(item.channel?.title || v.channelTitle)}</p>`;
  if (rank.why.length) html += `<h3>Why it's here</h3><ul>${rank.why.map((w) => li(w)).join('')}</ul>`;
  if (verdict.reasons.length) html += `<h3>Why it's hidden</h3><ul>${verdict.reasons.map((r) => li(`${r.label}${r.detail ? `: ${r.detail}` : ''}`)).join('')}</ul>`;
  html += `<h3>AI check <span class="score">${verdict.ai.score}/100</span></h3>`;
  html += verdict.ai.signals.length ? `<ul>${verdict.ai.signals.map((s) => li(`${s.label}${s.evidence ? ` (${s.evidence})` : ''}`, s.points)).join('')}</ul>` : '<p>No sign of AI generation.</p>';
  html += `<h3>Quality <span class="score">${verdict.quality.score}/100</span></h3>`;
  html += verdict.quality.signals.length ? `<ul>${verdict.quality.signals.map((s) => li(s.label, s.points)).join('')}</ul>` : '<p>Nothing for or against.</p>';
  if (verdict.reputation) {
    html += `<h3>Channel vetting <span class="score">${verdict.reputation.score}/100 · ${verdict.reputation.tier}</span></h3><ul>${verdict.reputation.factors.map((x) => li(x.label, x.points)).join('')}</ul>`;
  } else if (!verdict.followed) {
    html += '<h3>Channel vetting</h3><p>Not checked yet. It runs on the next refresh.</p>';
  }
  return html;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function itemById(id) {
  return feeds().items.find((i) => i.video.id === id);
}

function status(html) {
  $('#status').innerHTML = html;
}

let syncing = false;
async function runSync({ quiet = false } = {}) {
  if (syncing || needsSetup()) return;
  syncing = true;
  $('#refresh').classList.add('spinning');
  if (!store.get('lastSync')) render();
  try {
    const report = await sync(app, (msg) => status(esc(msg)));
    profileCache = null;
    feedsCache = null;
    const errs = [...new Set(report.errors)];
    status(errs.length ? `<span class="error">${esc(errs[0])}</span>` : quiet ? '' : `Up to date. ${report.newVideos} new videos${report.vetted ? `, ${report.vetted} new channels vetted` : ''}.`);
    if (!errs.length && !quiet) setTimeout(() => status(''), 5000);
  } catch (err) {
    status(`<span class="error">${esc(friendlyError(err))}</span>`);
  } finally {
    syncing = false;
    $('#refresh').classList.remove('spinning');
    render();
  }
}

const isAndroid = /Android/i.test(navigator.userAgent);
const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
const onMobile = isAndroid || isIOS;

/** A link that opens the video in the YouTube app on phones, or youtube.com elsewhere. */
function youtubeLink(id) {
  const web = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
  if (isAndroid) return `intent://www.youtube.com/watch?v=${encodeURIComponent(id)}#Intent;scheme=https;package=com.google.android.youtube;S.browser_fallback_url=${encodeURIComponent(web)};end`;
  if (isIOS) return `youtube://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
  return web;
}

function recordWatch(v) {
  const history = store.get('history', []);
  const existing = history.find((h) => h.videoId === v.id);
  if (existing) {
    existing.count += 1;
    existing.at = Date.now();
  } else history.unshift({ videoId: v.id, title: v.title, channelId: v.channelId, channelTitle: v.channelTitle, at: Date.now(), count: 1 });
  store.set('history', history);
  profileCache = null;
  feedsCache = null;
}

function play(item) {
  const v = item.video;
  if (onMobile && app.settings().playIn === 'app') {
    recordWatch(v);
    location.href = youtubeLink(v.id);
    setTimeout(render, 500);
    return;
  }
  $('#player-skip').textContent = '';
  startPlayer($('#player-iframe'), v.id, { skip: app.settings().skipSponsors, onSkip: (msg) => ($('#player-skip').textContent = msg) });
  $('#player-title').textContent = v.title;
  $('#player-channel').textContent = item.channel?.title || v.channelTitle;
  const open = $('#player-open');
  open.href = youtubeLink(v.id);
  open.textContent = onMobile ? 'Open in YouTube app' : 'Open on YouTube';
  if (onMobile) open.removeAttribute('target');
  open.onclick = () => $('#player').close();
  $('#player').showModal();
  recordWatch(v);
}

$('#player').addEventListener('close', () => {
  stopPlayer();
  $('#player-iframe').src = 'about:blank';
  render();
});
for (const d of document.querySelectorAll('dialog')) {
  d.addEventListener('click', (e) => {
    if (e.target === d || e.target.closest('[data-close]')) d.close();
  });
}

async function saveKey() {
  const key = $('#api-key').value.trim();
  const out = $('#key-result');
  await store.set('apiKey', key);
  out.textContent = 'Testing…';
  try {
    const r = await api.channels(['UC_x5XG1OV2P6uZZ5FSM9Ttw']);
    out.innerHTML = r.length ? '<span class="ok">Key works.</span>' : '<span class="err">Unexpected empty answer.</span>';
  } catch (err) {
    out.innerHTML = `<span class="err">${esc(friendlyError(err))}</span>`;
  }
  setTimeout(render, 1200);
}

async function mergeSubs(list) {
  const subs = store.get('subs', []);
  const have = new Set(subs.map((s) => s.channelId));
  let added = 0;
  for (const s of list) {
    if (s.channelId && !have.has(s.channelId)) {
      subs.push({ channelId: s.channelId, title: s.title || '', source: s.source });
      have.add(s.channelId);
      added++;
    }
  }
  await store.set('subs', subs);
  profileCache = null;
  feedsCache = null;
  return added;
}

async function importChosenFiles(files) {
  const out = $('#import-result');
  out.textContent = 'Reading…';
  const r = await importFiles([...files]);
  const added = await mergeSubs(r.subscriptions);
  if (r.history.length) {
    const byId = new Map(store.get('history', []).map((h) => [h.videoId, h]));
    for (const h of r.history) {
      const cur = byId.get(h.videoId);
      if (!cur || (h.at || 0) > (cur.at || 0)) byId.set(h.videoId, { ...h, count: Math.max(h.count, cur?.count || 0) });
    }
    await store.set('history', [...byId.values()].sort((a, b) => (b.at || 0) - (a.at || 0)));
  }
  profileCache = null;
  feedsCache = null;
  const parts = [];
  if (r.subscriptions.length) parts.push(`${r.subscriptions.length} subscriptions (${added} new)`);
  if (r.history.length) parts.push(`${formatCount(r.history.length)} watched videos`);
  out.innerHTML = parts.length ? `<p class="ok">Imported ${parts.join(' and ')}.</p>` : `<p class="err">No subscriptions or watch history found in ${r.files.length ? 'those files' : 'that file'}.${r.errors.length ? ` ${esc(r.errors[0].message)}` : ''}</p>`;
  setTimeout(render, 1500);
}

async function addPasted() {
  const out = $('#paste-result');
  const entries = parsePastedChannels($('#paste-channels').value);
  const resolved = [];
  const failed = [];
  for (const e of entries) {
    if (e.channelId) resolved.push(e);
    else if (e.handle) {
      try {
        const ch = await api.channelByHandle(e.handle);
        if (ch) {
          await store.putChannels([ch]);
          resolved.push({ channelId: ch.id, title: ch.title, source: 'paste' });
        } else failed.push(e.handle);
      } catch (err) {
        out.innerHTML = `<span class="err">${esc(friendlyError(err))}</span>`;
        return;
      }
    } else failed.push(e.username);
  }
  const added = await mergeSubs(resolved);
  out.innerHTML = `<span class="ok">Added ${added} channels.</span>${failed.length ? ` <span class="err">Not found: ${esc(failed.join(', '))}</span>` : ''}`;
  setTimeout(render, 1500);
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load Google sign-in.'));
    document.head.append(s);
  });
}

async function googleSignIn() {
  const out = $('#google-result');
  try {
    if (!window.google?.accounts?.oauth2) await loadScript('https://accounts.google.com/gsi/client');
    token = await new Promise((resolve, reject) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: store.get('clientId'),
        scope: 'https://www.googleapis.com/auth/youtube.readonly',
        callback: (r) => (r.error ? reject(new Error(r.error_description || r.error)) : resolve(r.access_token)),
        error_callback: (e) => reject(new Error(e.message || 'Sign-in was cancelled.')),
      });
      client.requestAccessToken();
    });
    sessionStorage.setItem('sift-token', token);
    out.textContent = ' Importing…';
    const added = await mergeSubs(await api.mySubscriptions());
    const likes = await api.myLikes(300);
    await store.set('liked', likes.map((v) => ({ id: v.id, title: v.title, channelId: v.channelId, channelTitle: v.channelTitle, tags: v.tags, topics: v.topics, categoryId: v.categoryId, at: Date.now() })));
    profileCache = null;
    out.innerHTML = ` <span class="ok">Imported ${added} new subscriptions and ${likes.length} liked videos.</span>`;
    setTimeout(render, 1500);
  } catch (err) {
    out.innerHTML = ` <span class="err">${esc(friendlyError(err))}</span>`;
  }
}

document.addEventListener('click', async (e) => {
  const openMenu = document.querySelector('.menu.open');
  const el = e.target.closest('[data-action]');
  if (openMenu && !e.target.closest('.menu.open [data-action="menu"]')) openMenu.classList.remove('open');
  if (!el) return;
  const action = el.dataset.action;
  const cardEl = el.closest('.card');
  const id = cardEl?.dataset.id;
  const channelId = cardEl?.dataset.channel;
  switch (action) {
    case 'menu':
      el.closest('.menu').classList.toggle('open');
      break;
    case 'play':
      play(itemById(id));
      break;
    case 'details':
      $('#details-body').innerHTML = detailsHTML(itemById(id));
      $('#details').showModal();
      break;
    case 'dismiss':
      await updateActions((a) => a.dismissed.push(id));
      profileCache = null;
      render();
      break;
    case 'block':
      await updateActions((a) => a.blocked.push(channelId));
      render();
      break;
    case 'flag-ai':
      await updateActions((a) => a.markedAI.push(channelId));
      render();
      break;
    case 'reveal':
      await updateActions((a) => a.revealed.push(id));
      render();
      break;
    case 'allow':
      await updateActions((a) => {
        a.allowed.push(channelId);
        a.markedAI = a.markedAI.filter((x) => x !== channelId);
      });
      render();
      break;
    case 'more':
      shown += PAGE;
      render();
      break;
    case 'save-key':
      await saveKey();
      break;
    case 'add-pasted':
      await addPasted();
      break;
    case 'google':
      await googleSignIn();
      break;
    case 'save-client':
      await store.set('clientId', $('#client-id').value.trim());
      render();
      break;
    case 'first-sync':
      location.hash = '#foryou';
      runSync();
      break;
    case 'reset-actions':
      await store.set('actions', {});
      feedsCache = null;
      render();
      break;
    case 'reset-all':
      if (el.dataset.confirm) {
        await store.clear();
        sessionStorage.clear();
        location.reload();
      } else {
        el.dataset.confirm = '1';
        el.textContent = 'Press again to delete everything';
      }
      break;
  }
});

document.addEventListener('change', async (e) => {
  if (e.target.id === 'import-files' && e.target.files.length) return importChosenFiles(e.target.files);
  const key = e.target.dataset.setting;
  if (!key) return;
  const settings = store.get('settings', {});
  if (e.target.type === 'checkbox') settings[key] = e.target.checked;
  else if (key === 'mutedWords') settings[key] = e.target.value.split(',').map((w) => w.trim()).filter(Boolean);
  else if (e.target.type === 'number') settings[key] = Math.max(0, Number(e.target.value) || 0);
  else settings[key] = e.target.value;
  await store.set('settings', settings);
  feedsCache = null;
});

$('#refresh').addEventListener('click', () => runSync());

function route() {
  const name = location.hash.slice(1);
  view = ['foryou', 'subscriptions', 'discover', 'filtered', 'settings'].includes(name) ? name : 'foryou';
  shown = PAGE;
  render();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
route();

if (!store.persistent) status('<span class="error">This browser is not keeping data between visits (private mode?). Imports will be lost when you close it.</span>');
const last = store.get('lastSync', 0);
if (!needsSetup() && Date.now() - last > HOUR) runSync({ quiet: true });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
