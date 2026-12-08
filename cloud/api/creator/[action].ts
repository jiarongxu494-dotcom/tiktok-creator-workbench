import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { apiConfigSchema, collectRequestSchema, judgeRequestSchema } from '../../lib/api-interface';
import { collectCreator, objectValue } from '../../lib/creator-embed';
import { callCreatorModel, judgeCreator } from '../../lib/creator-ai';

interface ApiRequest extends IncomingMessage { body?: unknown }

export default async function handler(request: ApiRequest, response: ServerResponse): Promise<void> {
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  const action: string = new URL(request.url || '/', 'https://workbench.invalid').pathname.split('/').pop() || '';
  const send = (status: number, body: unknown): void => {
    response.statusCode = status;
    response.end(JSON.stringify(body));
  };
  if (action === 'health' && request.method === 'GET') {
    send(200, { ok: true, result: { version: 'creator-vercel-4', region: process.env.VERCEL_REGION || '', revision: process.env.VERCEL_GIT_COMMIT_SHA || '', features: ['product-requirements-library', 'common-ai-premises', 'rejected-audit-filter', 'sample-30-videos'], sampleTarget: 30, sampleMinimum: 20 } });
    return;
  }
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    send(405, { ok: false, error: { message: '仅支持 POST 请求' } });
    return;
  }
  const key: unknown = objectValue(objectValue(request.body).config).apiKey;
  try {
    if (Buffer.byteLength(JSON.stringify(request.body || {})) > 3000000) throw new Error('请求内容超过上限');
    let result: unknown;
    if (action === 'collect') {
      const input = collectRequestSchema.parse(request.body);
      result = await collectCreator(input.handle.replace(/^@/u, '').toLowerCase());
    } else if (action === 'test') {
      const input = z.object({ config: apiConfigSchema }).parse(request.body);
      const value = z.object({ connected: z.literal(true) }).parse(await callCreatorModel(input.config, {}, [], true));
      result = { ...value, message: 'API 连接成功' };
    } else if (action === 'judge') {
      result = await judgeCreator(judgeRequestSchema.parse(request.body));
    } else {
      send(404, { ok: false, error: { message: '接口不存在' } });
      return;
    }
    send(200, { ok: true, result });
  } catch (error: unknown) {
    const raw: string = error instanceof z.ZodError ? '请求或模型结论格式不正确，请核对配置和内容' :
      error instanceof Error ? error.message : '请求未完成，请稍后重试';
    const message: string = (typeof key === 'string' && key ? raw.replaceAll(key, '[已隐藏]') : raw).slice(0, 300);
    send(400, { ok: false, error: { message } });
  }
}
