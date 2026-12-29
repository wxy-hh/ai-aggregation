import { z } from 'zod';
import { RAG_FAQ_CONFIG } from '../rag-config';

/**
 * 确认入库核验状态枚举（工单 23 / 25 / ADR-0107）
 */
export const DEPOSIT_VERIFICATION_STATUSES = [
  'pending_verification',
  'verified',
  'verification_failed',
] as const;

export type DepositVerificationStatus = (typeof DEPOSIT_VERIFICATION_STATUSES)[number];

/**
 * 确认入库保存模式枚举（工单 23 / ADR-0107）
 */
export const DEPOSIT_SAVE_MODES = ['default', 'save_as_new'] as const;

export type DepositSaveMode = (typeof DEPOSIT_SAVE_MODES)[number];

/**
 * 确认入库来源交付状态枚举（工单 23 / 24 / ADR-0107）
 */
export const DEPOSIT_SOURCE_DELIVERY_STATES = [
  'complete',
  'incomplete',
  'stop_requested',
  'stopped',
] as const;

export type DepositSourceDeliveryState = (typeof DEPOSIT_SOURCE_DELIVERY_STATES)[number];

/**
 * 确认入库来源归属快照 Schema（工单 23 / ADR-0106 / ADR-0107）
 */
export const depositProvenanceSchema = z.object({
  sourceKnowledgeBaseId: z.string().min(1, '来源知识库 ID 不能为空').optional(),
  sourceDocumentId: z.string().min(1, '来源文档 ID 不能为空').optional(),
  sourceDocumentVersion: z
    .number()
    .int('来源文档版本必须为整数')
    .min(1, '来源文档版本必须大于或等于 1')
    .optional(),
  sourceContentHash: z.string().min(1, '来源内容指纹不能为空').optional(),
  sourceMetadataSnapshot: z.record(z.unknown()).optional(),
});

export type DepositProvenanceInput = z.infer<typeof depositProvenanceSchema>;

/**
 * FAQ 确认入库及手动创建统一请求 Schema（工单 23 / ADR-0027 / ADR-0107）
 * 注意：中断回答缺少 completenessConfirmed=true 的语义校验由服务层与路由返回
 * HTTP 400 及明确错误码 COMPLETENESS_CONFIRMATION_REQUIRED。
 */
export const depositFaqSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, '标准问题不能为空')
    .max(
      RAG_FAQ_CONFIG.maxQuestionLength,
      `标准问题不能超过 ${RAG_FAQ_CONFIG.maxQuestionLength} 个字符`
    ),
  answer: z
    .string()
    .trim()
    .min(1, '标准答案不能为空')
    .max(
      RAG_FAQ_CONFIG.maxAnswerLength,
      `标准答案不能超过 ${RAG_FAQ_CONFIG.maxAnswerLength} 个字符`
    ),
  similarQuestions: z
    .array(z.string().trim().min(1).max(RAG_FAQ_CONFIG.maxQuestionLength))
    .max(
      RAG_FAQ_CONFIG.maxSimilarQuestionsPerFaq,
      `相似问最多添加 ${RAG_FAQ_CONFIG.maxSimilarQuestionsPerFaq} 条`
    )
    .optional(),
  enabled: z.boolean().optional().default(true),
  operationKey: z
    .string()
    .trim()
    .min(1, '操作幂等标识不能为空')
    .max(128, '操作幂等标识不能超过 128 字符')
    .optional(),
  saveMode: z.enum(DEPOSIT_SAVE_MODES).optional(),
  sourceSessionId: z
    .string()
    .trim()
    .min(1, '来源会话 ID 不能为空')
    .max(128, '来源会话 ID 不能超过 128 字符')
    .optional(),
  sourceMessageId: z
    .string()
    .trim()
    .min(1, '来源消息 ID 不能为空')
    .max(128, '来源消息 ID 不能超过 128 字符')
    .optional(),
  sourceDeliveryState: z.enum(DEPOSIT_SOURCE_DELIVERY_STATES).optional(),
  completenessConfirmed: z.boolean().optional(),
  provenance: depositProvenanceSchema.optional(),
});

export type DepositFaqInput = z.infer<typeof depositFaqSchema>;

/**
 * 产物沉淀至知识库请求 Schema (ADR-0034 / ADR-0107)
 */
export const depositArtifactSchema = z.object({
  artifactId: z.string().min(1, '产物 ID 不能为空'),
  artifactVersion: z.number().int('产物版本必须为整数').min(1, '产物版本必须大于或等于 1').optional(),
  requestId: z
    .string()
    .trim()
    .min(1, '请求幂等标识不能为空')
    .max(128, '请求幂等标识不能超过 128 字符')
    .optional(),
  operationKey: z
    .string()
    .trim()
    .min(1, '操作幂等标识不能为空')
    .max(128, '操作幂等标识不能超过 128 字符')
    .optional(),
  saveMode: z.enum(DEPOSIT_SAVE_MODES).optional(),
  title: z.string().min(1, '标题不能为空').max(100, '标题不能超过 100 字符'),
  content: z.string().min(1, '内容不能为空').max(30000, '产物内容不能超过 30,000 字符'),
  type: z.enum(['markdown', 'table', 'code']),
  tags: z
    .array(z.string().regex(/^[a-zA-Z0-9_一-龥-]{1,20}$/, '标签格式不合法'))
    .max(10, '最多添加 10 个标签')
    .optional()
    .default([]),
  sourceSessionId: z.string().optional(),
  sourceMessageId: z
    .string()
    .trim()
    .min(1, '来源消息 ID 不能为空')
    .max(128, '来源消息 ID 不能超过 128 字符')
    .optional(),
  sourceDeliveryState: z.enum(DEPOSIT_SOURCE_DELIVERY_STATES).optional(),
  completenessConfirmed: z.boolean().optional(),
  provenance: depositProvenanceSchema.optional(),
});

export type DepositArtifactInput = z.infer<typeof depositArtifactSchema>;

/**
 * 消息智能提炼 FAQ 请求 Schema (ADR-0034)
 */
export const distillFaqRequestSchema = z.object({
  userQuery: z.string().min(1, '用户提问内容不能为空').max(2000, '用户提问不能超过 2000 字符'),
  aiResponse: z.string().min(1, 'AI 回答内容不能为空').max(10000, 'AI 回答不能超过 10000 字符'),
});

export type DistillFaqRequestInput = z.infer<typeof distillFaqRequestSchema>;

/**
 * 消息智能提炼 FAQ 响应 Schema (ADR-0034)
 */
export const distillFaqResponseSchema = z.object({
  question: z.string().min(1).max(200),
  answer: z.string().min(1).max(3000),
  similarQuestions: z.array(z.string()).max(5).default([]),
  isFallback: z.boolean().default(false),
});

export type DistillFaqResponseData = z.infer<typeof distillFaqResponseSchema>;
