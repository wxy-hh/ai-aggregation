/**
 * 自然语言生成 Webhook 工具草稿 API（ADR-0015 / T5 升级）
 *
 * 接口契约：
 * - POST /api/agent-tools/draft
 *   入参：{ prompt: string }（1-500 字符）
 *   出参：{ draft: AgentToolDraft }
 */

import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@repo/db';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { FEATURE_RATE_LIMITS, enforceFeatureRateLimit } from '@/lib/rate-limit/feature-rate-limit';
import { validateWebhookUrl } from '@/lib/webhook/validation';
import { CALL_NAME_REGEX } from '@/schemas/agent-tool-constants';
import { isPlaceholderWebhookUrl } from '@/lib/agent/tool-prefill';
import { createProvider } from '@repo/providers';
import { generateText } from 'ai';

/** 单工具草稿参数上限（与全局 agent-tool.schema 保持一致） */
const MAX_DRAFT_PARAMS = 20;

/** 兜底降级提示文案 */
const DRAFT_FALLBACK_NOTICE =
  'AI 生成暂不可用，已使用本地规则草稿兜底，请仔细核对接口地址与参数';

/** 入参校验 Schema */
const draftRequestSchema = z.object({
  prompt: z
    .string({ required_error: '请输入工具功能描述' })
    .trim()
    .min(1, '请输入工具功能描述')
    .max(500, '工具功能描述不能超过 500 个字符'),
});

/** 模型返回的宽松草稿 JSON 校验 Schema */
const llmDraftSchema = z.object({
  name: z.string().optional(),
  callName: z.string().optional(),
  description: z.string().optional(),
  method: z.string().optional(),
  url: z.string().optional(),
  params: z.array(z.record(z.unknown())).optional(),
  headersGuide: z.string().optional(),
});

export interface AgentToolDraft {
  name: string;
  callName: string;
  description: string;
  method: 'GET' | 'POST';
  url: string;
  params: Array<{
    name: string;
    type: 'string' | 'number' | 'boolean';
    required: boolean;
    description: string;
  }>;
  headersGuide?: string;
  securityWarning?: string;
  /** 是否命中示例占位地址 */
  isPlaceholderUrl: boolean;
  /** 是否触发了本地规则兜底 */
  fallbackUsed: boolean;
  /** 触发兜底时的中文提示 */
  fallbackNotice?: string;
}

const SYSTEM_PROMPT = `
你是一个专业的 API 工具设计专家。用户会提供一段关于工具功能的自然语言描述，请将其转化为符合 OpenAPI/Webhook 规范的标准结构化工具草稿 JSON。

必须严格返回纯 JSON，不包含 Markdown 标记（不要包裹 \`\`\`json 标记）：
{
  "name": "简明中文工具名称（如：查询手机号码归属地）",
  "callName": "合法的英文标识符，以小写字母开头，只含小写字母、数字和下划线，长度3-25字符（如：query_phone_location）",
  "description": "详细说明工具用途与适用场景，以便大模型决策时调用（中文，50-200字）",
  "method": "POST或GET",
  "url": "合法的公开 HTTPS 接口地址，若用户未指定，请给出标准的示例占位 URL（如：https://api.example.com/phone/query）",
  "params": [
    {
      "name": "参数英文名（字母下划线）",
      "type": "string" | "number" | "boolean",
      "required": true,
      "description": "参数中文含义"
    }
  ],
  "headersGuide": "建议的鉴权配置指导，例如：需要在请求头中填入目标平台的 API_KEY"
}
`.trim();

/** 基于规则的离线兜底提取器（当 LLM 不可用时确保服务稳定降级） */
function fallbackRuleExtractor(prompt: string): z.infer<typeof llmDraftSchema> {
  // 优先识别 buildSafeAiCompletionPrompt 生成的脱敏接口摘要，避免截取指令前缀当工具名
  const methodMatch = prompt.match(/^方法：(GET|POST)\b/m);
  const endpointMatch = prompt.match(/^地址：(\S+)/m);
  if (methodMatch && endpointMatch) {
    const method = methodMatch[1] as 'GET' | 'POST';
    const endpoint = endpointMatch[1].trim();
    const paramsMatch = prompt.match(/^参数：(.+)$/m);
    let hostname = '';
    let lastSegment = '';
    try {
      const parsed = new URL(endpoint);
      hostname = parsed.hostname;
      const segments = parsed.pathname.split('/').filter(Boolean);
      lastSegment = segments[segments.length - 1] || '';
    } catch {
      // 地址非标准 URL 时保留空主机名并交由后续 validateWebhookUrl 安全守卫处理
    }

    const derivedName = hostname
      ? (lastSegment ? `${hostname} · ${lastSegment}` : `${hostname} 接口`).slice(0, 30)
      : '';
    const rawCallName = (lastSegment || hostname.split('.')[0] || 'custom_webhook')
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/^[^a-z]+/, '')
      .slice(0, 25);
    const derivedCallName = rawCallName.length >= 3 ? rawCallName : 'custom_webhook';
    const paramHint = paramsMatch?.[1]?.trim() ? `（参数：${paramsMatch[1].trim()}）` : '';
    const derivedDesc = `调用 ${method} ${endpoint} 接口${paramHint}。AI 生成暂不可用，请补充业务用途与调用时机说明。`;

    return {
      name: derivedName,
      callName: derivedCallName,
      description: derivedDesc.slice(0, 500),
      method,
      url: endpoint,
      params: [],
      headersGuide: '请核对并配置目标 API 的请求头鉴权凭据',
    };
  }

  const isWeather = /天气|气温|气候/.test(prompt);
  const isExpress = /快递|物流|单号/.test(prompt);
  const isPhone = /手机|归属地|电话|运营商/.test(prompt);

  if (isWeather) {
    return {
      name: '天气查询工具',
      callName: 'query_weather',
      description: '输入城市名称查询实时天气温度与天气状况',
      method: 'POST',
      url: 'https://api.example.com/weather',
      params: [
        { name: 'city', type: 'string', required: true, description: '城市中文名或拼音' },
      ],
      headersGuide: '请填入开放天气平台的 API 密钥',
    };
  }

  if (isExpress) {
    return {
      name: '快递物流查询',
      callName: 'track_express',
      description: '输入快递单号查询当前最新物流跟踪轨迹',
      method: 'POST',
      url: 'https://api.example.com/express/track',
      params: [
        { name: 'tracking_number', type: 'string', required: true, description: '快递单号' },
      ],
      headersGuide: '请在请求头填入物流查询服务的鉴权 Token',
    };
  }

  if (isPhone) {
    return {
      name: '手机归属地查询',
      callName: 'query_phone',
      description: '输入 11 位手机号码查询所属省份城市及运营商归属',
      method: 'GET',
      url: 'https://api.example.com/phone/lookup',
      params: [
        { name: 'phone', type: 'string', required: true, description: '11位手机号码' },
      ],
      headersGuide: '公开查询接口，或在此填入服务平台 Secret',
    };
  }

  return {
    name: prompt.slice(0, 15) || '自定义查询工具',
    callName: 'custom_query',
    description: `根据用户描述创建的自动化接口：${prompt.slice(0, 80)}`,
    method: 'POST',
    url: 'https://api.example.com/api',
    params: [
      { name: 'keyword', type: 'string', required: true, description: '查询关键字' },
    ],
    headersGuide: '请核对并配置目标 API 的请求头鉴权凭据',
  };
}

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);

    // 用户级限流（fail-closed）
    const limited = await enforceFeatureRateLimit(req, FEATURE_RATE_LIMITS.agentToolsCrud, user.id);
    if (limited) {
      return limited;
    }

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return ApiError.badRequest('请求体格式不正确');
    }

    const reqParsed = draftRequestSchema.safeParse(rawBody);
    if (!reqParsed.success) {
      const firstIssue = reqParsed.error.issues[0]?.message || '请求参数不合法';
      return ApiError.badRequest(firstIssue);
    }

    const { prompt } = reqParsed.data;

    let parsedDraft: z.infer<typeof llmDraftSchema> | null = null;
    let fallbackUsed = false;

    // 尝试调用 LLM 生成结构化草稿，并经 Zod 安全校验
    try {
      const aiProvider = createProvider('doubao');
      const model = aiProvider('doubao-seed-evolving');
      const result = await generateText({
        model,
        system: SYSTEM_PROMPT,
        prompt: `请将以下用户需求转化为结构化工具配置 JSON：\n${prompt}`,
        temperature: 0.1,
      });

      const cleaned = result.text.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
      const rawJson: unknown = JSON.parse(cleaned);
      const checked = llmDraftSchema.safeParse(rawJson);
      if (!checked.success) {
        throw new Error('模型返回草稿结构校验失败');
      }
      parsedDraft = checked.data;
    } catch (llmErr) {
      console.warn('[agent-tools-draft] 模型结构化生成降级为规则推断:', llmErr);
      parsedDraft = fallbackRuleExtractor(prompt);
      fallbackUsed = true;
    }

    // 字段标准化与安全收敛
    const name = (parsedDraft.name?.trim() || '自定义工具').slice(0, 30);
    let callName = (parsedDraft.callName || 'custom_tool')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '_')
      .replace(/^[^a-z]+/, '')
      .slice(0, 30);

    if (!CALL_NAME_REGEX.test(callName)) {
      callName = `tool_${Math.random().toString(36).substring(2, 8)}`;
    }

    // 冲突排查：若当前用户已有同名 callName，自增数字后缀自愈
    const existingTools = await prisma.userWebhookTool.findMany({
      where: { userId: user.id },
      select: { callName: true },
    });
    const existingNames = new Set(existingTools.map((t) => t.callName));
    if (existingNames.has(callName)) {
      let suffix = 2;
      while (existingNames.has(`${callName}_${suffix}`)) {
        suffix++;
      }
      callName = `${callName}_${suffix}`.slice(0, 31);
    }

    const description = (parsedDraft.description?.trim() || `${name}描述`).slice(0, 500);
    const normalizedMethod =
      typeof parsedDraft.method === 'string' &&
      parsedDraft.method.trim().toUpperCase() === 'GET'
        ? 'GET'
        : 'POST';

    // 安全守卫：强制通过 validateWebhookUrl
    let url = parsedDraft.url?.trim() || 'https://api.example.com/api';
    let securityWarning: string | undefined;
    const urlValidation = validateWebhookUrl(url);

    if (!urlValidation.ok) {
      url = 'https://api.example.com/api';
      securityWarning = '检测到不安全的私有地址，已置换为公开占位符，请填入合法的公网 HTTPS 接口';
    }

    // 参数列表规格收敛（统一上限 20，按清洗后名称去重）
    const rawParams = Array.isArray(parsedDraft.params) ? parsedDraft.params : [];
    const params: AgentToolDraft['params'] = [];
    const seenParamNames = new Set<string>();

    for (const p of rawParams) {
      if (params.length >= MAX_DRAFT_PARAMS) break;
      const rawName = typeof p.name === 'string' ? p.name : 'param';
      const paramName =
        rawName
          .trim()
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 64) || 'query';

      if (seenParamNames.has(paramName)) continue;
      seenParamNames.add(paramName);

      const type: 'string' | 'number' | 'boolean' =
        p.type === 'number' || p.type === 'boolean' ? p.type : 'string';
      const required = Boolean(p.required);
      const desc = typeof p.description === 'string' ? p.description.slice(0, 200) : '';
      params.push({
        name: paramName,
        type,
        required,
        description: desc,
      });
    }

    const finalDraft: AgentToolDraft = {
      name,
      callName,
      description,
      method: normalizedMethod,
      url,
      params,
      headersGuide:
        parsedDraft.headersGuide?.trim() ||
        '若该接口需要 Token 或 API Key，请在下方鉴权请求头中配置',
      isPlaceholderUrl: isPlaceholderWebhookUrl(url),
      fallbackUsed,
      ...(fallbackUsed ? { fallbackNotice: DRAFT_FALLBACK_NOTICE } : {}),
      ...(securityWarning ? { securityWarning } : {}),
    };

    return createSuccessResponse({ draft: finalDraft });
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[agent-tools-draft] 生成失败:', error);
    return ApiError.internalError('生成工具草稿失败，请稍后重试');
  }
}
