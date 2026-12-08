import type { PublicEvidence, PublicVideo } from './creator.types';
import { publicHttps } from './public-https';
import { parsePublicProfileVideos, samplePublicVideos } from './creator-sample';

export const objectValue = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
const numeric = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

export function parseCreatorEmbed(html: string, handle: string): PublicEvidence {
  const match: RegExpMatchArray | null = html.match(
    /<script[^>]*id="__FRONTITY_CONNECT_STATE__"[^>]*>([\s\S]*?)<\/script>/u,
  );
  if (!match) throw new Error('TikTok 暂未返回公开作品，可能需要登录或暂时限制访问；可稍后重试');
  const root: Record<string, unknown> = objectValue(JSON.parse(match[1]));
  const pages: Record<string, unknown> = objectValue(objectValue(root.source).data);
  const page = Object.values(pages).map(objectValue).find((item) =>
    String(objectValue(item.userInfo).uniqueId || '').toLowerCase() === handle,
  );
  if (!page) throw new Error('公开页面账号与当前达人不一致，未使用其他账号的数据');
  const user: Record<string, unknown> = objectValue(page.userInfo);
  if (user.privateAccount === true) throw new Error('该账号为私密账号，已跳过；可稍后重试');
  const videos: unknown[] = Array.isArray(page.videoList) ? page.videoList : [];
  const seen: Set<string> = new Set();
  const posts: PublicVideo[] = [];
  for (const raw of videos) {
    const video: Record<string, unknown> = objectValue(raw);
    const id: string = String(video.id || '');
    if (!/^\d{10,30}$/u.test(id) || seen.has(id) || video.privateItem === true ||
      String(video.authorUniqueId || '').toLowerCase() !== handle) continue;
    seen.add(id);
    posts.push({
      id, url: `https://www.tiktok.com/@${handle}/video/${id}`, kind: 'video',
      caption: String(video.desc || '').slice(0, 1600), views: numeric(video.playCount),
      pinned: null, createdAt: null,
      thumbnail: '', preview: '', coverStatus: String(video.originCoverUrl || video.coverUrl || ''),
    });
  }
  if (!posts.length) throw new Error('未获得该达人的有效公开作品，已跳过；可稍后重试');
  const sample = samplePublicVideos(posts);
  const bio: string = String(user.signature || '').slice(0, 2000);
  const emails: string[] = [...new Set(bio.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gu) || [])];
  return {
    status: 'ok', handle, url: `https://www.tiktok.com/@${handle}`,
    collectedAt: new Date().toISOString(), followers: numeric(user.followerCount), bio, emails,
    contacts: emails.map((value: string) => ({ type: '邮箱', value })), posts: sample.selected,
    sample,
    images: [], method: 'official-public-creator-embed',
    limitations: [
      `来自 TikTok 官方公开嵌入页的 ${posts.length} 条作品样本；不保证按时间排序或排除置顶。`,
      '仅依据公开简介、标题、播放量及已读取封面初筛，未完整观看视频；未读取受众后台或成交数据。',
    ],
  };
}

function coverAllowed(url: string): boolean {
  try {
    const host: string = new URL(url).hostname;
    return ['tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'ibytedtos.com', 'byteoversea.com']
      .some((suffix: string) => host === suffix || host.endsWith('.' + suffix));
  } catch { return false; }
}

export async function collectCreator(handle: string): Promise<PublicEvidence> {
  let evidence: PublicEvidence | undefined;
  let failure: unknown;
  for (let attempt: number = 0; attempt < 3; attempt++) {
    try {
      const result = await publicHttps(`https://www.tiktok.com/embed/@${handle}?lang=en`, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'en-US,en;q=0.9' }, timeout: 18000,
      });
      if (result.status !== 200) throw new Error(`TikTok 返回 HTTP ${result.status}，可稍后重试`);
      evidence = parseCreatorEmbed(result.body.toString('utf8'), handle);
      break;
    } catch (error: unknown) {
      failure = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1500 + attempt * 1500));
    }
  }
  if (!evidence) {
    const code: string = String(objectValue(failure).code || '');
    if (['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN'].includes(code)) {
      throw new Error('云端暂时无法连接 TikTok 公开主页，已暂停批次；未生成 AI 判断。请稍后重试或联系工作台维护者。');
    }
    throw failure instanceof Error ? failure : new Error('公开主页读取未完成，请重试');
  }
  if (evidence.posts.length < 30) {
    try {
      const profile = await publicHttps(`https://www.tiktok.com/@${handle}?lang=en`, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'en-US,en;q=0.9' }, timeout: 12000, maxBytes: 3000000,
      });
      if (profile.status === 200) {
        const extra = parsePublicProfileVideos(profile.body.toString('utf8'), handle);
        if (extra.length) {
          const sample = samplePublicVideos([...extra, ...evidence.posts]);
          evidence.posts = sample.selected; evidence.sample = sample;
          evidence.method = 'official-public-profile-and-embed';
        }
      }
    } catch { /* Keep verified embed evidence when the normal public grid is unavailable. */ }
  }
  evidence.limitations[0] = `目标取前30条公开视频；本次公开页面实际返回${evidence.sample.count}条。${evidence.sample.complete ? '已达到20条样本。' : '不足20条或播放量不全，均播门槛需核实。'}不保证全部置顶状态可识别。`;
  // Download actual covers now; remote signed URLs expire. Keep browser evidence portable.
  let coverBytes: number = 0;
  for (let offset: number = 0; offset < evidence.posts.length; offset += 4) {
    await Promise.all(evidence.posts.slice(offset, offset + 4).map(async (post: PublicVideo) => {
      const url: string = post.coverStatus;
      post.coverStatus = '封面暂未读取，可补充缩略图重试';
      if (!coverAllowed(url)) return;
      try {
        const image = await publicHttps(url, { maxBytes: 295000, timeout: 8000 });
        const mime: string = image.contentType.split(';')[0];
        if (image.status !== 200 || !['image/jpeg', 'image/png', 'image/webp'].includes(mime)) return;
        if (coverBytes + image.body.byteLength > 1800000) {
          post.coverStatus = '本次封面总量已达传输上限';
          return;
        }
        coverBytes += image.body.byteLength;
        post.thumbnail = `data:${mime};base64,${image.body.toString('base64')}`;
        post.coverStatus = 'available';
      } catch { /* A missing cover must not discard the verified profile and works. */ }
    }));
  }
  evidence.images = evidence.posts.filter((post: PublicVideo) => !!post.thumbnail).slice(0, 4)
    .map((post: PublicVideo) => ({ label: `作品 ${post.id}：${post.caption.slice(0, 60)}`, dataUrl: post.thumbnail }));
  // The sample and preview use the main post's thumbnail in the browser. Avoid repeating base64 payloads.
  evidence.sample.selected = evidence.posts.map((post: PublicVideo) => ({ ...post, thumbnail: '', preview: '' }));
  return evidence;
}
