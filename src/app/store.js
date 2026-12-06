// Local storage: IndexedDB for channels, videos and history; localStorage for
// small settings. Falls back to memory when IndexedDB is unavailable.

const DB_NAME = 'sift';
const STORES = ['channels', 'videos', 'kv'];

function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no IndexedDB'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      for (const name of STORES) if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const tx = (db, store, mode, fn) =>
  new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const result = fn(t.objectStore(store));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
  });

/** Loads everything into memory at start; writes go through to disk. */
export async function openStore() {
  let db = null;
  try {
    db = await openDB();
  } catch {
    db = null;
  }
  const mem = { channels: new Map(), videos: new Map(), kv: new Map() };
  if (db) {
    for (const name of STORES) {
      const [keys, values] = await Promise.all([tx(db, name, 'readonly', (s) => s.getAllKeys()), tx(db, name, 'readonly', (s) => s.getAll())]);
      keys.forEach((k, i) => mem[name].set(k, values[i]));
    }
  }
  const write = (name, entries) => {
    if (!db || !entries.length) return Promise.resolve();
    return tx(db, name, 'readwrite', (s) => {
      for (const [k, v] of entries) v === undefined ? s.delete(k) : s.put(v, k);
    }).catch((e) => console.warn('save failed', e));
  };
  return {
    persistent: !!db,
    channels: mem.channels,
    videos: mem.videos,
    get: (key, fallback) => (mem.kv.has(key) ? mem.kv.get(key) : fallback),
    async set(key, value) {
      mem.kv.set(key, value);
      await write('kv', [[key, value]]);
    },
    async putChannels(list) {
      for (const c of list) mem.channels.set(c.id, { ...mem.channels.get(c.id), ...c });
      await write('channels', list.map((c) => [c.id, mem.channels.get(c.id)]));
    },
    async putVideos(list) {
      for (const v of list) mem.videos.set(v.id, { ...mem.videos.get(v.id), ...v });
      await write('videos', list.map((v) => [v.id, mem.videos.get(v.id)]));
    },
    async deleteVideos(ids) {
      for (const id of ids) mem.videos.delete(id);
      await write('videos', ids.map((id) => [id, undefined]));
    },
    async clear() {
      for (const name of STORES) mem[name].clear();
      if (db) for (const name of STORES) await tx(db, name, 'readwrite', (s) => s.clear());
    },
  };
}
