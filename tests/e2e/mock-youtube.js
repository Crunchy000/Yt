// A fake YouTube Data API with a handful of channels, enough to drive the app end to end.

const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const cid = (s) => `UC${s.padEnd(22, 'x')}`.slice(0, 24);

export const IDS = {
  tony: cid('tonyoldtony'),
  tech: cid('techconnections'),
  shop: cid('lathenotes'), // featured by tony, legit
  farm: cid('cosmicinsights'), // featured by tony, AI farm
  found: cid('foundbysearch'), // turns up in search
};

export function buildWorld(now = Date.now()) {
  const channels = {
    [IDS.tony]: { title: 'This Old Tony', handle: '@ThisOldTony', created: now - 10 * 365 * DAY, subs: 1500000, desc: 'Machining and making.' },
    [IDS.tech]: { title: 'Technology Connections', handle: '@TechnologyConnections', created: now - 11 * 365 * DAY, subs: 2600000, desc: 'Stuff around you.' },
    [IDS.shop]: { title: 'Lathe Notes', handle: '@lathenotes', created: now - 6 * 365 * DAY, subs: 85000, desc: 'Small shop machining projects.' },
    [IDS.farm]: { title: 'Cosmic Insights', handle: '@cosmicinsights-q6g', created: now - 40 * DAY, subs: 2100, desc: '' },
    [IDS.found]: { title: 'Garage Machinist', handle: '@garagemachinist', created: now - 4 * 365 * DAY, subs: 40000, desc: 'Lathe and mill work in a one-car garage.' },
  };
  const videos = {};
  const add = (channelId, id, title, opts = {}) => {
    videos[id] = {
      id, channelId, title,
      publishedAt: now - (opts.ago ?? 1) * DAY,
      duration: opts.duration ?? 'PT14M20S',
      views: opts.views ?? 200000, likes: opts.likes ?? 6000, comments: opts.comments ?? 300,
      desc: opts.desc ?? 'Links and tools: https://example.com/tools',
      tags: opts.tags ?? [], aspect: opts.aspect ?? [400, 225],
    };
  };
  add(IDS.tony, 'tonyvid0001', 'Rebuilding a Lathe Chuck', { ago: 1 });
  add(IDS.tony, 'tonyvid0002', 'Lathe Tooling Tricks', { ago: 6 });
  add(IDS.tony, 'tonyshort01', 'Chip breaker in action #shorts', { ago: 2, duration: 'PT35S', aspect: [225, 400] });
  add(IDS.tech, 'techvid0001', 'Why dishwashers need hot water', { ago: 2 });
  add(IDS.tech, 'techaivid01', 'The Fridge of the Future (AI Generated Short Film)', { ago: 3, desc: 'Made with Sora 2 and Suno. #aifilm' });
  add(IDS.shop, 'shopvid0001', 'Single point threading on a small lathe', { ago: 4, views: 30000, likes: 1100 });
  add(IDS.shop, 'shopvid0002', 'Making a lathe tool post from scrap', { ago: 12, views: 25000, likes: 900 });
  for (let i = 0; i < 12; i++) {
    add(IDS.farm, `farmvid00${String(i).padStart(2, '0')}`, `Lathe secrets the experts never told you ${i}`, { ago: i * 0.4, views: 9000, likes: 30, duration: 'PT31M10S', desc: 'Once upon a time in a small workshop. '.repeat(120) });
  }
  add(IDS.found, 'foundvid001', 'Lathe chuck repair in a one-car garage', { ago: 5, views: 60000, likes: 2400 });
  return { channels, videos, now };
}

function videoResource(v) {
  return {
    kind: 'youtube#video', id: v.id,
    snippet: { publishedAt: iso(v.publishedAt), channelId: v.channelId, title: v.title, description: v.desc, channelTitle: '', tags: v.tags, categoryId: '28', liveBroadcastContent: 'none', defaultAudioLanguage: 'en', thumbnails: { medium: { url: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg` } } },
    contentDetails: { duration: v.duration },
    statistics: { viewCount: String(v.views), likeCount: String(v.likes), commentCount: String(v.comments) },
    status: { embeddable: true, madeForKids: false },
    player: { embedHtml: '', embedWidth: String(v.aspect[0]), embedHeight: String(v.aspect[1]) },
    topicDetails: { topicCategories: ['https://en.wikipedia.org/wiki/Technology'] },
  };
}

function channelResource(world, id) {
  const c = world.channels[id];
  const count = Object.values(world.videos).filter((v) => v.channelId === id).length;
  return {
    kind: 'youtube#channel', id,
    snippet: { title: c.title, description: c.desc, customUrl: c.handle.toLowerCase(), publishedAt: iso(c.created), thumbnails: { default: { url: 'https://example.com/c.png' } } },
    statistics: { subscriberCount: String(c.subs), videoCount: String(id === IDS.farm ? 140 : count * 40), viewCount: '1000000', hiddenSubscriberCount: false },
    contentDetails: { relatedPlaylists: { uploads: `UU${id.slice(2)}` } },
    brandingSettings: { channel: { keywords: '' } },
    topicDetails: { topicCategories: [] },
  };
}

/** Answer one API request: returns [status, body]. */
export function handle(world, url) {
  const u = new URL(url);
  const p = u.searchParams;
  const path = u.pathname.replace('/youtube/v3/', '');
  if (!p.get('key') && !p.get('mine')) return [403, { error: { code: 403, message: 'Permission denied' } }];
  if (p.get('key') === 'bad-key') return [400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }];
  const s = world.channels;
  switch (path) {
    case 'channels': {
      if (p.get('forHandle')) {
        const id = Object.keys(s).find((k) => s[k].handle.toLowerCase() === p.get('forHandle').toLowerCase());
        return [200, { items: id ? [channelResource(world, id)] : [] }];
      }
      const ids = p.get('id').split(',');
      const items = ids.filter((id) => s[id]).map((id) => channelResource(world, id));
      if (ids.includes('UC_x5XG1OV2P6uZZ5FSM9Ttw')) items.push({ id: 'UC_x5XG1OV2P6uZZ5FSM9Ttw', snippet: { title: 'Google for Developers' }, statistics: {}, contentDetails: { relatedPlaylists: {} } });
      return [200, { items }];
    }
    case 'playlistItems': {
      const id = `UC${p.get('playlistId').slice(2)}`;
      const items = Object.values(world.videos).filter((v) => v.channelId === id).sort((a, b) => b.publishedAt - a.publishedAt).map((v) => ({ contentDetails: { videoId: v.id, videoPublishedAt: iso(v.publishedAt) } }));
      return [200, { items }];
    }
    case 'videos': {
      const items = p.get('id').split(',').map((id) => world.videos[id]).filter(Boolean).map((v) => {
        const r = videoResource(v);
        r.snippet.channelTitle = s[v.channelId].title;
        return r;
      });
      return [200, { items }];
    }
    case 'channelSections': {
      const items = p.get('channelId') === IDS.tony ? [{ snippet: { type: 'multipleChannels' }, contentDetails: { channels: [IDS.shop, IDS.farm] } }] : [];
      return [200, { items }];
    }
    case 'commentThreads': {
      const v = world.videos[p.get('videoId')];
      const texts = v?.channelId === IDS.farm
        ? [['This is AI slop, the narration is clearly AI', 210], ['robot voice, reported', 40], ['ai generated garbage', 33], ['Wow amazing story', 2]]
        : [['Great explanation, thanks', 120], ['Love the shop tour', 15]];
      return [200, { items: texts.map(([text, likes]) => ({ snippet: { topLevelComment: { snippet: { textOriginal: text, likeCount: likes } } } })) }];
    }
    case 'search':
      return [200, { items: [{ id: { videoId: 'foundvid001' }, snippet: { channelId: IDS.found } }, { id: { videoId: 'farmvid0000' }, snippet: { channelId: IDS.farm } }] }];
    default:
      return [404, { error: { code: 404, message: `No mock for ${path}` } }];
  }
}
