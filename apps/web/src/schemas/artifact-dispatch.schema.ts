/**
 * Artifact 一键直发无状态请求契约（T4 / ADR-0100 决策 5）
 *
 * 纪律：
 * - 服务端不新建 Artifact 持久化表（沿用 ADR-0034 / ADR-0046 / ADR-0078）；
 * - 本期仅支持非图片文本产物（markdown / table / code），显式拒绝 image；
 * - 使用同构 TextEncoder 校验 UTF-8 字节上限（512 KB），前后端可安全复用。
 */

import { z } from 'zod';

/** Artifact 原始正文 UTF-8 字节上限（512 KB） */
export const MAX_ARTIFACT_DISPATCH_CONTENT_BYTES = 512 * 1024;

/** 标题最大字符数 */
const MAX_ARTIFACT_DISPATCH_TITLE_CHARS = 160;

/** 测量字符串 UTF-8 字节数（浏览器与 Node 同构） */
function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** 支持直发的产物类型（排除 image） */
const dispatchableArtifactTypeSchema = z.enum(['markdown', 'table', 'code']);

/** 支持的目标类型（本期注册 webhook，预留 connector 给 T6/T7） */
const artifactDispatchTargetKindSchema = z.enum(['webhook', 'connector']);

/** 无状态 Artifact 直发请求体 */
export const artifactDispatchSchema = z.object({
  artifactId: z.string().trim().min(1, '产物标识不能为空').max(128, '产物标识过长'),
  title: z
    .string()
    .trim()
    .min(1, '产物标题不能为空')
    .max(MAX_ARTIFACT_DISPATCH_TITLE_CHARS, `产物标题不能超过 ${MAX_ARTIFACT_DISPATCH_TITLE_CHARS} 个字符`),
  content: z
    .string()
    .refine((value) => value.trim().length > 0, '产物内容不能为空')
    .refine(
      (value) => utf8Bytes(value) <= MAX_ARTIFACT_DISPATCH_CONTENT_BYTES,
      '产物内容超过 512 KB 上限'
    ),
  type: dispatchableArtifactTypeSchema,
  targetKind: artifactDispatchTargetKindSchema,
  targetId: z.string().trim().min(1, '目标工具标识不能为空').max(128, '目标工具标识过长'),
  overrides: z
    .object({
      title: z
        .string()
        .trim()
        .min(1, '发送标题不能为空')
        .max(MAX_ARTIFACT_DISPATCH_TITLE_CHARS, `发送标题不能超过 ${MAX_ARTIFACT_DISPATCH_TITLE_CHARS} 个字符`)
        .optional(),
      body: z
        .string()
        .refine((value) => value.trim().length > 0, '发送正文不能为空')
        .refine(
          (value) => utf8Bytes(value) <= MAX_ARTIFACT_DISPATCH_CONTENT_BYTES,
          '发送正文超过 512 KB 上限'
        )
        .optional(),
    })
    .optional(),
});

export type DispatchableArtifactType = z.infer<typeof dispatchableArtifactTypeSchema>;
export type ArtifactDispatchTargetKind = z.infer<typeof artifactDispatchTargetKindSchema>;
export type ArtifactDispatchInput = z.infer<typeof artifactDispatchSchema>;
