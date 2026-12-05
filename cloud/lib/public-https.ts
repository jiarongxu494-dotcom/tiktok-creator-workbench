import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const parts: number[] = address.split('.').map(Number);
    const [a, b]: number[] = parts;
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && [0, 168].includes(b)) || (a === 198 && [18, 19].includes(b))
    );
  }
  return isIP(address) === 6 && /^2[0-9a-f]{3}:/iu.test(address) &&
    !address.toLowerCase().startsWith('2001:db8:');
}

export async function publicHttps(
  rawUrl: string,
  options: { body?: string; method?: 'GET' | 'POST' | 'PUT'; headers?: Record<string, string>; maxBytes?: number; timeout?: number } = {},
): Promise<{ status: number; body: Buffer; contentType: string }> {
  const url: URL = new URL(rawUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
    url.searchParams.has('api_key') || (url.port && url.port !== '443')) {
    throw new Error('仅支持不含账号密码的标准 HTTPS 地址');
  }
  const addresses: Awaited<ReturnType<typeof lookup>>[] = await lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some((item) => !isPublicAddress(item.address))) {
    throw new Error('不支持访问本机、内网或保留网络地址');
  }
  const address = addresses.find((item) => item.family === 4) || addresses[0];
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: url.hostname, family: address.family, servername: url.hostname,
      lookup: (_hostname, lookupOptions, callback) => {
        // Keep the destination hostname visible to the cloud egress transport,
        // while pinning the already validated address against DNS rebinding.
        if (lookupOptions.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      },
      port: 443, path: url.pathname + url.search,
      method: options.method || (options.body === undefined ? 'GET' : 'POST'),
      headers: { Host: url.host, ...options.headers },
    }, (response) => {
      let size: number = 0;
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > (options.maxBytes || 2500000)) {
          req.destroy(new Error('返回内容超过读取上限'));
        } else chunks.push(chunk);
      });
      response.on('end', () => resolve({
        status: response.statusCode || 502,
        body: Buffer.concat(chunks), contentType: String(response.headers['content-type'] || ''),
      }));
      response.on('error', reject);
    });
    const timer = setTimeout(() => req.destroy(new Error('请求超时，请稍后重试')), options.timeout || 25000);
    req.on('error', reject);
    req.on('close', () => clearTimeout(timer));
    req.end(options.body);
  });
}
