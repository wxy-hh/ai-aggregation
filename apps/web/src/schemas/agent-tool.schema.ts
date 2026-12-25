/**
 * Agent 自定义 Webhook 工具校验 Schema（spec §4.1 / §4.3）
 *
 * 规范：
 * - 全部错误提示使用清晰中文。
 * - callName 须匹配 ^[a-z][a-z0-9_-]{1,30}$（长度 2 到 31 字符）。
 * - url 必须 https 且过字面量黑名单 guard。
 * - params 参数声明数组格式规范。
 */

import { z } from 'zod';
import { validateWebhookUrl } from '@/lib/webhook/validation';
import { validateBodyTemplate } from '@/lib/webhook/body-template';
import type { WebhookSigningMode } from '@/lib/webhook/webhook-provider-guard';
import { CALL_NAME_REGEX } from './agent-tool-constants';

export type { WebhookSigningMode };

/** Webhook 平台加签模式枚举（T1 / ADR-0100） */
const WebhookSigningModeEnum = z.enum(['none', 'feishu_hmac', 'dingtalk_hmac'], {
  errorMap: () => ({ message: '加签模式仅支持 none、feishu_hmac 或 dingtalk_hmac' }),
});

/** Webhook 参数类型枚举 */
export const WebhookParamTypeEnum = z.enum(['string', 'number', 'boolean'], {
  errorMap: () => ({ message: '参数类型仅支持 string、number 或 boolean' }),
});

export type WebhookParamType = z.infer<typeof WebhookParamTypeEnum>;

/** 单个 Webhook 参数定义 Schema */
export const webhookParamItemSchema = z.object({
  name: z
    .string({ required_error: '参数名不能为空' })
    .trim()
    .min(1, '参数名不能为空')
    .max(64, '参数名长度不能超过 64 个字符')
    .regex(/^[a-zA-Z0-9_-]+$/, '参数名仅支持英文字母、数字、下划线及连字符'),
  type: WebhookParamTypeEnum,
  required: z.boolean({ invalid_type_error: '必填标识必须为布尔值' }).default(false),
  description: z.string().max(500, '参数描述不能超过 500 个字符').optional().default(''),
});

export type WebhookParamItem = z.infer<typeof webhookParamItemSchema>;

/** 调用名正则：以小写字母开头，仅包含小写字母、数字、下划线或连字符，总长度 2 到 31 字符（单一真源在 ./agent-tool-constants，客户端安全） */
export { CALL_NAME_REGEX };

/** Webhook URL 字段校验规则 */
export const webhookUrlSchema = z
  .string({ required_error: '请输入 Webhook 网址' })
  .trim()
  .min(1, '请输入 Webhook 网址')
  .max(2048, '网址长度不能超过 2048 个字符')
  .superRefine((val, ctx) => {
    const result = validateWebhookUrl(val);
    if (!result.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: result.reason,
      });
    }
  });

/** 创建 Webhook 工具基础字段定义（未添加 refine，支持 .partial() 派生校验） */
export const baseCreateAgentToolSchema = z.object({
  name: z
    .string({ required_error: '请输入工具名称' })
    .trim()
    .min(1, '请输入工具名称')
    .max(50, '工具名称不能超过 50 个字符'),
  callName: z
    .string({ required_error: '请输入调用名' })
    .trim()
    .regex(
      CALL_NAME_REGEX,
      '调用名必须以小写字母开头，仅包含小写字母、数字、下划线或连字符，长度在 2 到 31 个字符之间'
    ),
  description: z
    .string({ required_error: '请输入工具描述' })
    .trim()
    .min(1, '请输入工具描述')
    .max(1000, '工具描述不能超过 1000 个字符'),
  url: webhookUrlSchema,
  method: z.enum(['GET', 'POST'], {
    errorMap: () => ({ message: '请求方法仅支持 GET 或 POST' }),
  }).default('POST'),
  authHeaderName: z
    .string()
    .trim()
    .max(100, '鉴权头名称不能超过 100 个字符')
    .optional()
    .nullable(),
  authHeaderValue: z
    .string()
    .max(2000, '鉴权头取值不能超过 2000 个字符')
    .optional()
    .nullable(),
  params: z.array(webhookParamItemSchema).max(20, '最多配置 20 个参数').default([]),
  enabled: z.boolean().default(true),
  /** 调用前需要用户确认（ADR-0041）；缺省时按 method 推导：POST 为 true，GET 为 false */
  requiresApproval: z.boolean({ invalid_type_error: '确认开关必须为布尔值' }).optional(),
  /** 可选 JSON 对象请求体模板（T1 / ADR-0100）：空白串归一化为 null */
  bodyTemplate: z
    .string()
    .optional()
    .nullable()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const trimmed = val.trim();
      return trimmed === '' ? null : trimmed;
    }),
  /** 平台加签模式（T1 / ADR-0100） */
  signingMode: WebhookSigningModeEnum.optional().nullable().default('none'),
  /** 平台加签密钥明文入参（服务端 AES-256-GCM 加密，永不回显） */
  signingSecret: z
    .string()
    .max(512, '加签密钥长度不能超过 512 个字符')
    .optional()
    .nullable(),
  /** 自定义安全关键词（出站前本地校验阻断，不静默篡改正文） */
  requiredKeyword: z
    .string()
    .max(64, '自定义关键词长度不能超过 64 个字符')
    .optional()
    .nullable()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const trimmed = val.trim();
      return trimmed === '' ? null : trimmed;
    }),
});

/** 鉴权头成对逻辑校验守卫 */
function refineAuthPairing(
  val: { authHeaderValue?: string | null; authHeaderName?: string | null },
  ctx: z.RefinementCtx
) {
  if (
    val.authHeaderValue &&
    val.authHeaderValue.trim() !== '' &&
    (!val.authHeaderName || val.authHeaderName.trim() === '')
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['authHeaderName'],
      message: '设置鉴权头取值时必须同时提供鉴权头名称',
    });
  }
}

/** 协议字段校验守卫（请求体模板、GET 方法限制与加签密钥配对） */
function refineWebhookProtocol(
  val: {
    method?: 'GET' | 'POST';
    bodyTemplate?: string | null;
    signingMode?: WebhookSigningMode | null;
    signingSecret?: string | null;
  },
  ctx: z.RefinementCtx,
  options: { requireSecretOnCreate: boolean }
) {
  if (val.bodyTemplate) {
    if (val.method === 'GET') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['bodyTemplate'],
        message: 'GET 请求不支持配置请求体模板',
      });
    } else {
      const check = validateBodyTemplate(val.bodyTemplate);
      if (!check.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['bodyTemplate'],
          message: check.reason,
        });
      }
    }
  }

  const effectiveSigningMode = val.signingMode || 'none';
  if (effectiveSigningMode !== 'none') {
    if (val.method === 'GET') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['signingMode'],
        message: 'GET 请求不支持配置平台加签',
      });
    } else if (
      options.requireSecretOnCreate &&
      (!val.signingSecret || val.signingSecret.trim() === '')
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['signingSecret'],
        message: '启用平台加签时必须填写加签密钥',
      });
    }
  }
}

/** 创建 Webhook 工具请求 Schema（附带 .partial() 能力以供模板及局部场景校验） */
export const createAgentToolSchema = Object.assign(
  baseCreateAgentToolSchema
    .superRefine((val, ctx) => {
      refineAuthPairing(val, ctx);
      refineWebhookProtocol(val, ctx, { requireSecretOnCreate: true });
    })
    .transform((val) => ({
      ...val,
      signingMode: (val.signingMode || 'none') as WebhookSigningMode,
      requiresApproval: val.requiresApproval ?? val.method === 'POST',
    })),
  {
    partial: () =>
      baseCreateAgentToolSchema.partial().superRefine((val, ctx) => {
        refineAuthPairing(val, ctx);
        refineWebhookProtocol(val, ctx, { requireSecretOnCreate: false });
      }),
  }
);

export type CreateAgentToolInput = z.infer<typeof createAgentToolSchema>;

/** 创建请求的入参形状（requiresApproval 可省略，缺省按 method 推导）；供前端表单初值使用 */
export type CreateAgentToolFormInput = z.input<typeof createAgentToolSchema>;

/** 更新 Webhook 工具请求 Schema */
export const updateAgentToolSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, '请输入工具名称')
    .max(50, '工具名称不能超过 50 个字符')
    .optional(),
  callName: z
    .string()
    .trim()
    .regex(
      CALL_NAME_REGEX,
      '调用名必须以小写字母开头，仅包含小写字母、数字、下划线或连字符，长度在 2 到 31 个字符之间'
    )
    .optional(),
  description: z
    .string()
    .trim()
    .min(1, '请输入工具描述')
    .max(1000, '工具描述不能超过 1000 个字符')
    .optional(),
  url: webhookUrlSchema.optional(),
  method: z.enum(['GET', 'POST'], {
    errorMap: () => ({ message: '请求方法仅支持 GET 或 POST' }),
  }).optional(),
  authHeaderName: z
    .string()
    .trim()
    .max(100, '鉴权头名称不能超过 100 个字符')
    .optional()
    .nullable(),
  /**
   * authHeaderValue 更新语义：
   * - undefined（缺省）：保持不变
   * - ""（显式空串）或 null：清除鉴权头密文
   * - 非空字符串：加密后更新密文
   */
  authHeaderValue: z
    .string()
    .max(2000, '鉴权头取值不能超过 2000 个字符')
    .optional()
    .nullable(),
  params: z.array(webhookParamItemSchema).max(20, '最多配置 20 个参数').optional(),
  enabled: z.boolean().optional(),
  /** 调用前需要用户确认；缺省保持不变 */
  requiresApproval: z.boolean({ invalid_type_error: '确认开关必须为布尔值' }).optional(),
  /** 可选 JSON 对象请求体模板；空白串或 null 清除 */
  bodyTemplate: z
    .string()
    .optional()
    .nullable()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const trimmed = val.trim();
      return trimmed === '' ? null : trimmed;
    }),
  /** 加签模式；切回 none 时服务端连带清除密钥密文 */
  signingMode: WebhookSigningModeEnum.optional().nullable(),
  /**
   * signingSecret 更新语义：
   * - undefined（缺省）：保持不变
   * - ""（显式空串）或 null：清除密钥密文
   * - 非空字符串：加密后覆盖更新
   */
  signingSecret: z
    .string()
    .max(512, '加签密钥长度不能超过 512 个字符')
    .optional()
    .nullable(),
  /** 自定义安全关键词；空白串或 null 清除 */
  requiredKeyword: z
    .string()
    .max(64, '自定义关键词长度不能超过 64 个字符')
    .optional()
    .nullable()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const trimmed = val.trim();
      return trimmed === '' ? null : trimmed;
    }),
});

export type UpdateAgentToolInput = z.infer<typeof updateAgentToolSchema>;

/** 脱敏后的 Webhook 工具（API 响应契约，服务端序列化与前端 fetch 共用；永不含密文） */
export interface SanitizedAgentTool {
  id: string;
  userId: string;
  name: string;
  callName: string;
  description: string;
  url: string;
  method: 'GET' | 'POST';
  authHeaderName: string | null;
  hasAuthHeaderValue: boolean;
  params: WebhookParamItem[];
  enabled: boolean;
  /** 调用前是否需要用户确认（ADR-0041） */
  requiresApproval: boolean;
  /** 可选 JSON 对象请求体模板（T1 / ADR-0100） */
  bodyTemplate?: string | null;
  /** 平台加签模式（T1 / ADR-0100） */
  signingMode?: WebhookSigningMode;
  /** 是否已配置平台加签密钥（永不返回密文） */
  hasSigningSecret?: boolean;
  /** 可选自定义安全关键词（T1 / ADR-0100） */
  requiredKeyword?: string | null;
  createdAt: string | Date;
  updatedAt: string | Date;
}

/** Webhook 探测结果三态等级（T2 / ADR-0100 决策 2） */
export type WebhookProbeLevel = 'ok' | 'warning' | 'error';

/** 带参试运行 sampleArgs 序列化后的 UTF-8 字节上限（64 KB） */
const MAX_DRY_RUN_SAMPLE_ARGS_BYTES = 64 * 1024;

/** 复用浏览器安全的 UTF-8 字节计数，避免在客户端打包时引入 Node Buffer */
const utf8Encoder = new TextEncoder();

/**
 * Webhook 工具带参试运行请求 Schema（T2 / ADR-0100 决策 2）
 *
 * 纪律：
 * - 未传 toolId 且启用平台加签时必须填写加签密钥；
 * - 传入 toolId 时允许 signingSecret 缺省，交由路由层按同 Origin 守卫决定是否复用库中密文。
 */
export const dryRunAgentToolSchema = z
  .object({
    toolId: z
      .string()
      .optional()
      .nullable()
      .transform((val) => {
        if (val === undefined) return undefined;
        if (val === null) return null;
        const trimmed = val.trim();
        return trimmed === '' ? null : trimmed;
      }),
    url: webhookUrlSchema,
    method: z
      .enum(['GET', 'POST'], {
        errorMap: () => ({ message: '请求方法仅支持 GET 或 POST' }),
      })
      .default('POST'),
    authHeaderName: z
      .string()
      .trim()
      .max(100, '鉴权头名称不能超过 100 个字符')
      .optional()
      .nullable(),
    authHeaderValue: z
      .string()
      .max(2000, '鉴权头取值不能超过 2000 个字符')
      .optional()
      .nullable(),
    bodyTemplate: z
      .string()
      .optional()
      .nullable()
      .transform((val) => {
        if (val === undefined) return undefined;
        if (val === null) return null;
        const trimmed = val.trim();
        return trimmed === '' ? null : trimmed;
      }),
    signingMode: WebhookSigningModeEnum.optional().nullable().default('none'),
    signingSecret: z
      .string()
      .max(512, '加签密钥长度不能超过 512 个字符')
      .optional()
      .nullable(),
    requiredKeyword: z
      .string()
      .max(64, '自定义关键词长度不能超过 64 个字符')
      .optional()
      .nullable()
      .transform((val) => {
        if (val === undefined) return undefined;
        if (val === null) return null;
        const trimmed = val.trim();
        return trimmed === '' ? null : trimmed;
      }),
    sampleArgs: z
      .record(z.string(), z.unknown(), {
        invalid_type_error: '试运行参数必须为 JSON 对象',
      })
      .default({}),
  })
  .superRefine((val, ctx) => {
    refineAuthPairing(val, ctx);
    refineWebhookProtocol(val, ctx, { requireSecretOnCreate: !val.toolId });

    let serialized = '';
    try {
      serialized = JSON.stringify(val.sampleArgs);
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sampleArgs'],
        message: '试运行参数无法序列化为合法 JSON',
      });
      return;
    }

    if (utf8Encoder.encode(serialized).length > MAX_DRY_RUN_SAMPLE_ARGS_BYTES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sampleArgs'],
        message: '试运行参数总体积不能超过 64 KB',
      });
    }
  })
  .transform((val) => ({
    ...val,
    signingMode: (val.signingMode || 'none') as WebhookSigningMode,
  }));

export type DryRunAgentToolInput = z.infer<typeof dryRunAgentToolSchema>;

/**
 * Webhook 工具调用指标（API 响应契约，服务端聚合与前端消费共用）
 *
 * 口径（ADR-0100 决策 2 局部取代 ADR-0080 §2）：
 * - totalCalls 含全部记录（含 pending_approval 与 skipped）；
 * - settledCalls 仅含实际已结算结果（success / failed / blocked），作为 successRate 与 avgDurationMs 分母；
 * - lastErrorSummary 保留最近一条真实失败/拦截记录（failed / blocked）的中文摘要，不因已恢复抹零；
 * - 是否处于当前故障态须由 hasActiveToolFailure 按 lastFailureAt > lastSuccessAt 判定。
 */
export interface AgentToolStats {
  totalCalls: number;
  successRate: number | null;
  avgDurationMs: number | null;
  lastCalledAt: string | null;
  lastErrorSummary: string | null;
  /** 已结算调次（success + failed + blocked，不含 pending_approval 与 skipped） */
  settledCalls?: number;
  /** 待用户确认的中间态数量（未出站） */
  pendingCount?: number;
  /** 因单轮调用上限跳过的数量（未出站） */
  skippedCount?: number;
  /** 最近一次 success 的 ISO 时间戳 */
  lastSuccessAt?: string | null;
  /** 最近一次 failed 或 blocked 的 ISO 时间戳 */
  lastFailureAt?: string | null;
}
