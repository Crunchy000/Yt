// Durations, ages and number formatting. Pure functions.

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/**
 * Seconds from a YouTube duration. Accepts ISO 8601 ("PT1H2M3S", "P1DT2H",
 * "P0D") as returned by videos.list, and the "3.5s" form used by
 * videos.batchGetStats. Returns null when the value is missing or unreadable,
 * which is how an upcoming or active live broadcast appears.
 */
export function parseDuration(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value) : null;
  const s = String(value).trim();
  const plain = /^(\d+(?:\.\d+)?)s$/i.exec(s);
  if (plain) return Math.round(parseFloat(plain[1]));
  const iso = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(s);
  if (!iso || s === 'P' || s === 'PT') return null;
  const [, w, d, h, m, sec] = iso;
  return Math.round(
    (parseInt(w || '0', 10) * 7 + parseInt(d || '0', 10)) * 86400 +
      parseInt(h || '0', 10) * 3600 +
      parseInt(m || '0', 10) * 60 +
      parseFloat(sec || '0'),
  );
}

/** "1:02:03", "12:34", "0:07". */
export function formatDuration(seconds) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '';
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** "just now", "5 minutes ago", "3 days ago", "2 years ago". */
export function timeAgo(timestamp, now = Date.now()) {
  if (!timestamp) return '';
  const diff = Math.max(0, now - timestamp);
  const units = [
    [365 * DAY, 'year'],
    [30 * DAY, 'month'],
    [7 * DAY, 'week'],
    [DAY, 'day'],
    [HOUR, 'hour'],
    [MINUTE, 'minute'],
  ];
  for (const [size, name] of units) {
    const n = Math.floor(diff / size);
    if (n >= 1) return `${n} ${name}${n === 1 ? '' : 's'} ago`;
  }
  return 'just now';
}

/** A span of time in words: "5 weeks", "3 months", "7 years". */
export function spanInWords(ms) {
  const days = ms / DAY;
  if (days < 1) return 'less than a day';
  if (days < 14) return `${Math.round(days)} day${Math.round(days) === 1 ? '' : 's'}`;
  if (days < 60) return `${Math.round(days / 7)} weeks`;
  if (days < 730) return `${Math.round(days / 30.4)} months`;
  return `${Math.round(days / 365.25)} years`;
}

/** 1234 → "1.2K", 5600000 → "5.6M". Null and NaN give an empty string. */
export function formatCount(n) {
  if (n == null || !Number.isFinite(n)) return '';
  const abs = Math.abs(n);
  const fmt = (v, suffix) => `${v >= 100 || Number.isInteger(+v.toFixed(1)) ? Math.round(v) : v.toFixed(1)}${suffix}`;
  if (abs >= 1e9) return fmt(n / 1e9, 'B');
  if (abs >= 1e6) return fmt(n / 1e6, 'M');
  if (abs >= 1e3) return fmt(n / 1e3, 'K');
  return String(Math.round(n));
}

/** Parse a count that the API sends as a string. Missing → null, never NaN. */
export function toCount(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Milliseconds since the epoch from an RFC 3339 string, or null. */
export function toTime(value) {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/**
 * The calendar day in US Pacific time, which is when YouTube API quotas reset.
 * Returned as "YYYY-MM-DD".
 */
export function pacificDay(now = Date.now()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
  } catch {
    return new Date(now - 8 * HOUR).toISOString().slice(0, 10);
  }
}

export function median(values) {
  const v = values.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}
