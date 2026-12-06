// Embedded player that skips sponsor reads, using SponsorBlock's community
// database (sponsor.ajay.app). Lookups use a 4-character hash prefix, so
// SponsorBlock never learns exactly which video you are watching.

const CATEGORIES = ['sponsor', 'selfpromo', 'interaction'];
const LABELS = { sponsor: 'sponsor', selfpromo: 'self-promotion', interaction: 'subscribe reminder' };

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Skip segments for a video: [{ start, end, category }]. Empty on any failure. */
export async function fetchSegments(videoId, fetchFn = fetch) {
  try {
    const prefix = (await sha256Hex(videoId)).slice(0, 4);
    const url = `https://sponsor.ajay.app/api/skipSegments/${prefix}?categories=${encodeURIComponent(JSON.stringify(CATEGORIES))}`;
    const res = await fetchFn(url);
    if (!res.ok) return [];
    const data = await res.json();
    const match = (Array.isArray(data) ? data : []).find((d) => d.videoID === videoId);
    return (match?.segments || [])
      .filter((s) => s.actionType === 'skip' && Array.isArray(s.segment))
      .map((s) => ({ start: s.segment[0], end: s.segment[1], category: s.category }))
      .filter((s) => s.end - s.start >= 1)
      .sort((a, b) => a.start - b.start);
  } catch {
    return [];
  }
}

let apiReady = null;
function loadIframeApi() {
  if (window.YT?.Player) return Promise.resolve();
  apiReady ||= new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = reject;
    document.head.append(s);
  });
  return apiReady;
}

let current = null;

/**
 * Play a video in the given iframe. With skipping on, sponsor segments are jumped over.
 * @param {HTMLIFrameElement} iframe
 * @param {string} videoId
 * @param {{ skip: boolean, onSkip: (msg: string) => void }} opts
 */
export async function startPlayer(iframe, videoId, { skip, onSkip }) {
  stopPlayer();
  const params = new URLSearchParams({ autoplay: '1', rel: '0', modestbranding: '1' });
  if (skip) {
    params.set('enablejsapi', '1');
    params.set('origin', location.origin);
  }
  iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?${params}`;
  if (!skip) return;
  const session = { videoId, timer: null };
  current = session;
  const [segments] = await Promise.all([fetchSegments(videoId), loadIframeApi().catch(() => null)]);
  if (current !== session || !segments.length || !window.YT?.Player) return;
  onSkip(`${segments.length} sponsor segment${segments.length > 1 ? 's' : ''} will be skipped`);
  const player = new window.YT.Player(iframe, {});
  session.timer = setInterval(() => {
    const t = typeof player.getCurrentTime === 'function' ? player.getCurrentTime() : null;
    if (t == null) return;
    const seg = segments.find((s) => t >= s.start && t < s.end - 0.5);
    if (seg) {
      player.seekTo(seg.end, true);
      onSkip(`Skipped ${LABELS[seg.category] || seg.category} (${Math.round(seg.end - seg.start)}s)`);
    }
  }, 400);
}

export function stopPlayer() {
  if (current?.timer) clearInterval(current.timer);
  current = null;
}
