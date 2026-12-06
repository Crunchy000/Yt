import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchSegments } from '../../src/app/player.js';

test('sponsor segments: hash-prefix lookup, only this video, only skips, sorted', async () => {
  let requested = '';
  const fake = async (url) => {
    requested = url;
    return { ok: true, json: async () => [
      { videoID: 'other000000', segments: [{ segment: [1, 50], actionType: 'skip', category: 'sponsor' }] },
      { videoID: 'Pm09l-_p1eM', segments: [
        { segment: [300, 320], actionType: 'skip', category: 'selfpromo' },
        { segment: [189.1, 212.7], actionType: 'skip', category: 'sponsor' },
        { segment: [10, 10.4], actionType: 'skip', category: 'sponsor' },
        { segment: [400, 420], actionType: 'mute', category: 'sponsor' },
      ] },
    ] };
  };
  const segs = await fetchSegments('Pm09l-_p1eM', fake);
  assert.match(requested, /^https:\/\/sponsor\.ajay\.app\/api\/skipSegments\/[0-9a-f]{4}\?categories=/);
  assert.ok(!requested.includes('Pm09l-_p1eM'), 'the video id itself is never sent');
  assert.deepEqual(segs.map((s) => [s.start, s.category]), [[189.1, 'sponsor'], [300, 'selfpromo']]);
  assert.deepEqual(await fetchSegments('x', async () => ({ ok: false })), []);
  assert.deepEqual(await fetchSegments('x', async () => { throw new Error('offline'); }), []);
});
