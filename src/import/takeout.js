// Importers for subscriptions and watch history.
//
// Google Takeout is the only way to get your YouTube watch history: the Data
// API returns an empty list for the history playlist. Takeout's folder and
// column names are translated into the account's language, so files are
// recognised by their content rather than their names.

import { isZip, isGzip, listZip, readZipEntry, readTarGz } from './zip.js';

const CHANNEL_ID = /\bUC[\w-]{22}\b/;
const VIDEO_URL = /(?:youtube\.com\/watch\?(?:[^"'\s<>]*&(?:amp;)?)?v=|youtu\.be\/|youtube\.com\/shorts\/)([\w-]{11})/;

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF. */
export function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  return rows;
}

/** Takeout subscriptions.csv, whatever language its header is in. */
export function parseSubscriptionsCSV(text) {
  const rows = parseCSV(text);
  if (!rows.length) return [];
  const sample = rows.slice(1, 6).length ? rows.slice(1, 6) : rows;
  const width = Math.max(...rows.map((r) => r.length));
  let idCol = -1;
  let urlCol = -1;
  for (let c = 0; c < width; c++) {
    const vals = sample.map((r) => r[c] || '');
    if (idCol < 0 && vals.every((v) => /^UC[\w-]{22}$/.test(v.trim()))) idCol = c;
    else if (urlCol < 0 && vals.every((v) => /^https?:\/\//.test(v.trim()))) urlCol = c;
  }
  if (idCol < 0 && urlCol < 0) return [];
  const titleCol = [...Array(width).keys()].find((c) => c !== idCol && c !== urlCol);
  const hasHeader = !CHANNEL_ID.test(rows[0].join(','));
  const out = [];
  for (const r of hasHeader ? rows.slice(1) : rows) {
    const id = (r[idCol] || '').trim() || ((r[urlCol] || '').match(CHANNEL_ID) || [])[0];
    if (!id) continue;
    out.push({ channelId: id, title: titleCol != null ? (r[titleCol] || '').trim() : '', source: 'takeout' });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Watch history
// ---------------------------------------------------------------------------

/** Takeout prefixes every title with "Watched ". */
function stripCommonAffix(entries) {
  return entries.map((e) => ({ ...e, title: (e.title || '').replace(/^Watched\s+/, '').trim() }));
}

function channelFromUrl(url) {
  return (String(url || '').match(CHANNEL_ID) || [])[0] || null;
}

/** Takeout watch-history.json. */
export function parseHistoryJSON(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(data)) return null;
  const raw = [];
  for (const e of data) {
    if (!e || typeof e !== 'object') continue;
    if (e.header && /music/i.test(e.header)) continue;
    if ((e.details || []).some((d) => /ads/i.test(d?.name || ''))) continue;
    const m = VIDEO_URL.exec(e.titleUrl || '');
    if (!m) continue;
    const sub = (e.subtitles || [])[0] || {};
    const at = Date.parse(e.time);
    raw.push({ videoId: m[1], title: e.title || '', channelId: channelFromUrl(sub.url), channelTitle: sub.name || '', at: Number.isFinite(at) ? at : null });
  }
  return stripCommonAffix(raw);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
const stripTags = (s) => decodeEntities(String(s).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

/** Takeout watch-history.html, the format Takeout picks by default. */
export function parseHistoryHTML(html) {
  const cells = String(html).split(/<div class="outer-cell/).slice(1);
  const raw = [];
  for (const cell of cells) {
    if (/<p class="mdl-typography--title">\s*YouTube Music/i.test(cell)) continue;
    if (/From Google Ads/i.test(cell)) continue;
    const content = (cell.match(/<div class="content-cell[^"]*mdl-typography--body-1">([\s\S]*?)<\/div>/) || [])[1];
    if (!content) continue;
    const video = content.match(/<a href="([^"]*)">([\s\S]*?)<\/a>/);
    if (!video) continue;
    const m = VIDEO_URL.exec(decodeEntities(video[1]));
    if (!m) continue;
    const before = stripTags(content.slice(0, video.index));
    const channel = content.slice(video.index + video[0].length).match(/<a href="([^"]*)">([\s\S]*?)<\/a>/);
    const parts = content.split(/<br\s*\/?>/i).map(stripTags).filter(Boolean);
    const when = (parts[parts.length - 1] || '').replace(/[\u202f\u00a0]/g, ' ');
    let at = Date.parse(when);
    if (!Number.isFinite(at)) at = Date.parse(when.replace(/\s+[A-Z]{2,5}$/, ''));
    raw.push({
      videoId: m[1],
      title: `${before ? `${before} ` : ''}${stripTags(video[2])}`,
      channelId: channel ? channelFromUrl(decodeEntities(channel[1])) : null,
      channelTitle: channel ? stripTags(channel[2]) : '',
      at: Number.isFinite(at) ? at : null,
    });
  }
  return stripCommonAffix(raw);
}

/** One record per video, newest view first, with a view count. */
export function aggregateHistory(entries) {
  const byId = new Map();
  for (const e of entries) {
    const cur = byId.get(e.videoId);
    if (!cur) byId.set(e.videoId, { ...e, count: 1 });
    else {
      cur.count += 1;
      if ((e.at || 0) > (cur.at || 0)) {
        cur.at = e.at;
        if (e.title) cur.title = e.title;
      }
      cur.channelId ||= e.channelId;
      cur.channelTitle ||= e.channelTitle;
    }
  }
  return [...byId.values()].sort((a, b) => (b.at || 0) - (a.at || 0));
}

// ---------------------------------------------------------------------------
// Other apps' exports and pasted lists
// ---------------------------------------------------------------------------

/** NewPipe JSON, FreeTube .db (JSON lines) or a plain JSON list of channels. */
export function parseSubscriptionsJSON(text) {
  const out = [];
  const take = (id, title, source) => {
    const channelId = (String(id || '').match(CHANNEL_ID) || [])[0];
    if (channelId) out.push({ channelId, title: title || '', source });
  };
  const visit = (obj, source) => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj.subscriptions)) {
      for (const s of obj.subscriptions) take(s.url || s.id || s.channelId, s.name || s.title, source);
    }
  };
  try {
    const data = JSON.parse(text);
    if (Array.isArray(data)) for (const s of data) take(s.url || s.id || s.channelId, s.name || s.title, 'json');
    else visit(data, data.app_version ? 'newpipe' : 'json');
  } catch {
    for (const line of String(text).split(/\r?\n/)) {
      if (!line.trim().startsWith('{')) continue;
      try {
        visit(JSON.parse(line), 'freetube');
      } catch {
        /* not a JSON line */
      }
    }
  }
  return out;
}

/** OPML from FreeTube, feed readers or YouTube's old export. */
export function parseOPML(text) {
  const out = [];
  for (const m of String(text).matchAll(/<outline\b[^>]*>/gi)) {
    const tag = m[0];
    const url = (tag.match(/xmlUrl="([^"]*)"/i) || [])[1] || '';
    const id = (decodeEntities(url).match(CHANNEL_ID) || [])[0];
    if (!id) continue;
    const title = decodeEntities((tag.match(/\btitle="([^"]*)"/i) || tag.match(/\btext="([^"]*)"/i) || [])[1] || '');
    out.push({ channelId: id, title, source: 'opml' });
  }
  return out;
}

/**
 * Channels pasted one per line or in any text: channel URLs, @handles and
 * channel ids. Handles need an API lookup to become ids.
 */
export function parsePastedChannels(text) {
  const out = [];
  const seen = new Set();
  const push = (entry) => {
    const key = entry.channelId || entry.handle?.toLowerCase() || entry.username;
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(entry);
    }
  };
  for (const token of String(text).split(/[\s,;]+/)) {
    const t = token.trim().replace(/^<|>$/g, '');
    if (!t) continue;
    const id = (t.match(CHANNEL_ID) || [])[0];
    if (id) {
      push({ channelId: id, source: 'paste' });
      continue;
    }
    const handle = t.match(/(?:youtube\.com\/)?@([\p{L}\p{N}._-]{2,100})/u);
    if (handle) {
      push({ handle: `@${handle[1]}`, source: 'paste' });
      continue;
    }
    const legacy = t.match(/youtube\.com\/(?:user|c)\/([\w.-]+)/);
    if (legacy) push({ username: legacy[1], source: 'paste' });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

const INTERESTING = /\.(csv|json|html?|opml|xml|db|txt)$/i;

/** Decide what a text file is and parse it. */
export function parseText(name, text) {
  const result = { subscriptions: [], history: [], files: [] };
  const lower = name.toLowerCase();
  const head = text.slice(0, 4000);
  if (/^\s*\[/.test(head) && head.includes('titleUrl')) {
    const h = parseHistoryJSON(text);
    if (h?.length) {
      result.history.push(...h);
      result.files.push({ name, kind: 'watch history', count: h.length });
      return result;
    }
  }
  if (head.includes('outer-cell') || (/\.html?$/.test(lower) && VIDEO_URL.test(text.slice(0, 20000)))) {
    const h = parseHistoryHTML(text);
    if (h.length) {
      result.history.push(...h);
      result.files.push({ name, kind: 'watch history', count: h.length });
      return result;
    }
  }
  if (/<opml|<outline/i.test(head)) {
    const s = parseOPML(text);
    result.subscriptions.push(...s);
    result.files.push({ name, kind: 'subscriptions', count: s.length });
    return result;
  }
  if (lower.endsWith('.csv')) {
    const s = parseSubscriptionsCSV(text);
    if (s.length) {
      result.subscriptions.push(...s);
      result.files.push({ name, kind: 'subscriptions', count: s.length });
    }
    return result;
  }
  if (/^\s*[[{]/.test(head)) {
    const s = parseSubscriptionsJSON(text);
    if (s.length) {
      result.subscriptions.push(...s);
      result.files.push({ name, kind: 'subscriptions', count: s.length });
    }
  }
  return result;
}

/** Is this archive entry one worth opening? Skips videos, images and other products. */
function wantedEntry(name) {
  if (!INTERESTING.test(name)) return false;
  const lower = name.toLowerCase();
  if (/archive_browser\.html$/.test(lower)) return false;
  // Takeout puts each product in its own folder; only YouTube's is relevant, in whatever language.
  if (lower.startsWith('takeout/') && !/youtube/.test(lower)) return false;
  return true;
}

/**
 * Import any mix of files: a Takeout .zip or .tgz, or the files inside one.
 * @param {File[]|Blob[]} files   objects with name, size, slice() and text()
 */
export async function importFiles(files) {
  const merged = { subscriptions: [], history: [], files: [], errors: [] };
  const absorb = (r) => {
    merged.subscriptions.push(...r.subscriptions);
    merged.history.push(...r.history);
    merged.files.push(...r.files);
  };
  for (const file of files) {
    try {
      if (await isZip(file)) {
        for (const entry of (await listZip(file)).filter((e) => wantedEntry(e.name) && e.size < 400e6)) {
          absorb(parseText(entry.name, new TextDecoder().decode(await readZipEntry(file, entry))));
        }
      } else if (await isGzip(file)) {
        for (const entry of await readTarGz(file, (n) => wantedEntry(n))) absorb(parseText(entry.name, new TextDecoder().decode(entry.data)));
      } else {
        absorb(parseText(file.name || 'file', await file.text()));
      }
    } catch (err) {
      merged.errors.push({ name: file.name, message: err.message });
    }
  }
  const seen = new Set();
  merged.subscriptions = merged.subscriptions.filter((s) => {
    const key = s.channelId || s.handle;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  merged.history = aggregateHistory(merged.history);
  return merged;
}
