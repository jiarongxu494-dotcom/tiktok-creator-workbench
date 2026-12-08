import type { PublicVideo } from './creator.types';

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
const numeric = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

export function samplePublicVideos(posts: PublicVideo[]) {
  const seen = new Set<string>();
  const selected = posts.filter((post) => {
    if (post.pinned === true || seen.has(post.id)) return false;
    seen.add(post.id);return true;
  }).slice(0, 30);
  const measured = selected.filter((post) => numeric(post.views) !== null);
  return { selected, available: selected.length, count: selected.length, measuredCount: measured.length,
    targetCount: 30, minimumCount: 20,
    mean: selected.length && measured.length === selected.length ?
      Math.round(measured.reduce((sum, post) => sum + (post.views || 0), 0) / measured.length) : null,
    complete: selected.length >= 20 && measured.length === selected.length };
}

// Read only publicly supplied hydration from the same creator's normal profile.
// A challenge/login page yields no extra posts; no signed/private endpoint is used.
export function parsePublicProfileVideos(html: string, handle: string): PublicVideo[] {
  const documents: Record<string, unknown> = {};
  for (const name of ['__UNIVERSAL_DATA_FOR_REHYDRATION__', 'SIGI_STATE']) {
    const match = html.match(new RegExp('<script[^>]*id="' + name + '"[^>]*>([\\s\\S]*?)<\\/script>', 'u'));
    if (match) { try { documents[name] = JSON.parse(match[1]); } catch { /* Incomplete public data. */ } }
  }
  const scope = object(object(documents.__UNIVERSAL_DATA_FOR_REHYDRATION__).__DEFAULT_SCOPE__);
  const sigi = object(documents.SIGI_STATE);
  const info = object(object(object(scope['webapp.user-detail']).userInfo).user);
  const users = Object.values(object(object(sigi.UserModule).users)).map(object);
  const user = String(info.uniqueId || '').toLowerCase() === handle ? info :
    users.find((entry) => String(entry.uniqueId || '').toLowerCase() === handle);
  if (!user || user.privateAccount === true) return [];
  const page = object(scope['webapp.user-post']);
  const raw: unknown[] = [...(Array.isArray(page.itemList) ? page.itemList : []), ...Object.values(object(sigi.ItemModule))];
  const posts: PublicVideo[] = [];
  for (const entry of raw) {
    const item = object(entry), author = object(item.author), id = String(item.id || '');
    const identity = String(author.uniqueId || item.author || '').toLowerCase();
    if (!/^\d{10,30}$/u.test(id) || item.privateItem === true || item.imagePost ||
      ![handle, String(user.id || '')].filter(Boolean).includes(identity)) continue;
    const video = object(item.video), cover = object(video.cover);
    const list = cover.urlList;
    posts.push({ id, url: `https://www.tiktok.com/@${handle}/video/${id}`, kind: 'video',
      caption: String(item.desc || '').slice(0, 1600), views: numeric(object(item.stats).playCount),
      pinned: item.isPinnedItem === true || item.isPinned === true,
      createdAt: numeric(Number(item.createTime)) || null, thumbnail: '', preview: '',
      coverStatus: typeof video.cover === 'string' ? video.cover : Array.isArray(list) ? String(list[0] || '') : '' });
  }
  if (posts.length && posts.every((post) => post.createdAt !== null)) posts.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return samplePublicVideos(posts).selected;
}
