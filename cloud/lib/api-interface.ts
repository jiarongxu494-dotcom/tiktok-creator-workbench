import { z } from 'zod';

export const REVIEW_DECISIONS = ['优先建联', '可尝试', '不建议', '待核实'] as const;
export const apiConfigSchema = z.object({
  baseUrl: z.string().url().max(1000),
  model: z.string().trim().min(1).max(200),
  protocol: z.enum(['chat', 'responses']),
  apiKey: z.string().trim().min(1).max(4096).regex(/^[^\r\n]+$/u),
});
export const collectRequestSchema = z.object({
  handle: z.string().trim().regex(/^@?[a-zA-Z0-9_.]{1,64}$/u),
});
export const targetSchema = z.object({
  store: z.string().max(240),
  product: z.string().min(1).max(240),
  requirements: z.string().min(1).max(4000),
  globalContext: z.string().max(4000).optional(),
  productProfiles: z.array(z.object({
    product: z.string().min(1).max(240), context: z.string().min(1).max(4000),
  })).min(1).max(12),
});
export const publicVideoSchema = z.object({
  id: z.string().regex(/^\d{10,30}$/u),
  url: z.string().max(200),
  caption: z.string().max(1600),
  views: z.number().nonnegative().nullable(),
});
export const judgmentSchema = z.object({
  decision: z.enum(REVIEW_DECISIONS),
  reason: z.string().trim().min(1).max(1400),
  gender: z.string().trim().min(1).max(120),
  contentDirection: z.string().trim().min(1).max(1400),
  automotiveRelevance: z.string().trim().min(1).max(1400),
  realCarEvidence: z.string().trim().min(1).max(1400),
  language: z.string().trim().min(1).max(1400),
  region: z.string().trim().min(1).max(1400),
  confidence: z.string().trim().min(1).max(1400),
  tags: z.array(z.string().max(60)).max(8),
  productJudgments: z.array(z.object({
    product: z.string().max(240), decision: z.enum(REVIEW_DECISIONS),
    reason: z.string().trim().min(1).max(1400),
    tags: z.array(z.string().max(60)).max(8),
  })).max(12),
});
export const judgeRequestSchema = z.object({
  config: apiConfigSchema,
  target: targetSchema,
  imported: z.record(z.string().max(100), z.union([
    z.string().max(2000), z.number().finite(), z.boolean(), z.null(),
  ])).optional(),
  evidence: z.object({
    status: z.literal('ok'),
    handle: collectRequestSchema.shape.handle,
    url: z.string().max(200),
    bio: z.string().max(2000),
    followers: z.number().nonnegative().nullable(),
    posts: z.array(publicVideoSchema).min(1).max(24),
    limitations: z.array(z.string().max(1000)).max(12),
    images: z.array(z.object({
      label: z.string().max(100),
      dataUrl: z.string().max(400000).regex(/^data:image\/(jpeg|png|webp);base64,[a-zA-Z0-9+/=]+$/u),
    })).max(4),
  }),
});
export type ApiConfig = z.infer<typeof apiConfigSchema>;
export type JudgeRequest = z.infer<typeof judgeRequestSchema>;
export type CreatorJudgment = z.infer<typeof judgmentSchema>;
export interface CloudResult<T> { ok: true; result: T }

// 固定取值（状态、类型等）在这里定义一次，前后端都从这里导入，不另写取值数组或守卫：
// export const RECORD_TYPES = ['meeting', 'memo'] as const;
// export type RecordType = (typeof RECORD_TYPES)[number];
// export const isRecordType = (v: string): v is RecordType =>
//   (RECORD_TYPES as readonly string[]).includes(v);
// export const RECORD_TYPE_LABELS: Record<RecordType, string> = { meeting: '会议', memo: '备忘' };
