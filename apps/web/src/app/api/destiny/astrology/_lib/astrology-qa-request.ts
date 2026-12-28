/**
 * astrology-qa-request.ts —— 星语问答请求体口径（ADR-0095 第 16 条）
 *
 * 请求体与首屏完全同源的原始生辰字段（不含前端上传的 facts/report/modules），外加：
 * - question：1–200 字用户问题；
 * - history：最近 10 轮对话（最多 20 条 { role: 'user' | 'assistant', content ≤2000 字 }），缺省为空数组。
 * 服务端按同一函数重算 facts → analysis → local-report，对话只存页面本地 state、不写命理档案。
 */

import { z } from 'zod';
import {
  AstrologyBirthFieldsSchema,
  refineAstrologyBirthFields,
} from './astrology-report-request';

const AstrologyQaHistoryItemSchema = z
  .object({
    role: z.enum(['user', 'assistant']),
    content: z.string().trim().min(1).max(2000),
  })
  .strict();

export const AstrologyQaRequestSchema = AstrologyBirthFieldsSchema.extend({
  question: z.string().trim().min(1, '问题不能为空').max(200, '问题过长，请精简后再问'),
  history: z.array(AstrologyQaHistoryItemSchema).max(20).optional().default([]),
})
  .strict()
  .superRefine(refineAstrologyBirthFields);

export type AstrologyQaRequestBody = z.infer<typeof AstrologyQaRequestSchema>;
