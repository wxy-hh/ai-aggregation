// ============================================
// Destiny 多模型调用抽象层（服务端）
// --------------------------------------------
// 统一封装两套协议：
//   - doubao  ：火山方舟 Responses API（POST {baseUrl}/responses）
//   - deepseek：DeepSeek 官方 Chat Completions（POST {baseUrl}/chat/completions）
// 提供非流式 callModel、流式 streamModel、配置解析 resolveModelConfig、
// 错误映射 mapModelError、用量归一 normalizeModelUsage。
// ARK 推理强度按调用方显式声明（ModelReasoningEffort，缺省 'low' 与历史一致）。
//
// 安全约定：密钥仅来自 process.env；错误信息不回显任何 key；非 2xx 不向上游回显 errText。
// ============================================

// ─── 类型 ───

import type { ChatStreamErrorEvent, ChatStreamTextDeltaEvent } from './chat-stream-contract';
import { normalizeUsage } from './usage-normalize';

export type DestinyProvider = 'doubao' | 'deepseek';

export type ModelProtocol = 'ark-responses' | 'deepseek-chat';

export type ModelMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

export type ModelConfig = {
  provider: DestinyProvider;
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol: ModelProtocol;
};

export type ModelUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

// text-delta / error 与聊天契约（见 chat-stream-contract.ts）同形同义，直接复用，
// 保证事件名与字段单一来源；done 额外携带 usage（BFF 内部结算用，不外发到前端）。
export type ModelStreamEvent =
  | ChatStreamTextDeltaEvent
  | { type: 'done'; usage: ModelUsage | null; rawUsage?: unknown }
  | ChatStreamErrorEvent;

export type JsonSchemaRef = {
  name: string;
  schema: Record<string, unknown>;
};

/**
 * ARK（火山方舟 Responses）推理强度，决定为「思考」留多少输出预算：
 * - 'low'（默认）：保留既有口径，适合需要权衡与推理的任务（八字 / 奇门 / 紫微等）；
 * - 'minimal'：不产出推理摘要（实测 reasoning_tokens=0），把输出预算全部留给正文，
 *   适合「把既定事实翻译成文案」这类不需要深推理的任务（星座解读 / 星语问答）。
 * 仅 doubao 分支生效：DeepSeek 协议没有对应参数，该字段被忽略（思考模式由模型侧决定）。
 */
export type ModelReasoningEffort = 'minimal' | 'low';

export type CallModelOptions = {
  config: ModelConfig;
  messages: ModelMessage[];
  maxTokens: number;
  temperature?: number;
  timeoutMs: number;
  json?: { schema?: JsonSchemaRef };
  /** ARK 推理强度（缺省 'low'，与改造前完全一致；DeepSeek 分支忽略） */
  reasoningEffort?: ModelReasoningEffort;
};

export type CallModelResult = {
  text: string;
  usage: ModelUsage | null;
  /** 供应商原始 usage（与 streamModel done 事件的 rawUsage 对称），供结算层提取 cached/reasoning 明细 */
  rawUsage?: unknown;
  raw: unknown;
  /** 结束原因：doubao 取 incomplete_details.reason；deepseek 取 choices[0].finish_reason。调用方可据此做截断重试。 */
  finishReason?: string;
};

export type StreamModelOptions = {
  config: ModelConfig;
  messages: ModelMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs: number;
  json?: { schema?: JsonSchemaRef };
  /** ARK 推理强度（缺省 'low'，与改造前完全一致；DeepSeek 分支忽略） */
  reasoningEffort?: ModelReasoningEffort;
};

// ─── 默认配置 ───

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';
const DEEPSEEK_DEFAULT_MODEL = 'deepseek-v4-flash';
const ARK_DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
const ARK_DEFAULT_MODEL = 'doubao-seed-2-1-pro-260628';

// ─── 错误类型 ───

export class ModelConfigError extends Error {
  readonly status = 500;
  constructor(message: string) {
    super(message);
    this.name = 'ModelConfigError';
  }
}

export class ModelUpstreamError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ModelUpstreamError';
    this.status = status;
  }
}

// ─── 配置解析 ───

/**
 * 根据 provider 解析上游配置。
 * - deepseek：baseUrl=https://api.deepseek.com/v1，model=DEEPSEEK_DESTINY_MODEL（默认 deepseek-v4-flash），apiKey=DEEPSEEK_MODEL（承载官方 apikey）。
 * - doubao  ：baseUrl=ARK_BASE_URL(默认火山方舟)，model=ARK_DESTINY_MODEL(默认 doubao-seed-2-1-pro-260628)，apiKey=ARK_API_KEY。
 * 缺 key 抛 ModelConfigError（message 不含 key 值）。
 */
export function resolveModelConfig(
  provider: DestinyProvider,
  env: NodeJS.ProcessEnv = process.env
): ModelConfig {
  if (provider === 'deepseek') {
    const apiKey = env.DEEPSEEK_MODEL;
    if (!apiKey) {
      throw new ModelConfigError('DeepSeek 模型未配置（缺少 DEEPSEEK_MODEL）');
    }
    return {
      provider,
      baseUrl: DEEPSEEK_BASE_URL,
      apiKey,
      model: env.DEEPSEEK_DESTINY_MODEL || DEEPSEEK_DEFAULT_MODEL,
      protocol: 'deepseek-chat',
    };
  }

  const apiKey = env.ARK_API_KEY;
  if (!apiKey) {
    throw new ModelConfigError('doubao 模型未配置（缺少 ARK_API_KEY）');
  }
  return {
    provider: 'doubao',
    baseUrl: env.ARK_BASE_URL || ARK_DEFAULT_BASE_URL,
    apiKey,
    model: env.ARK_DESTINY_MODEL || ARK_DEFAULT_MODEL,
    protocol: 'ark-responses',
  };
}

// ─── 错误映射 ───

/** 吸收四个 route 的 mapArkError 文案，统一中文提示。 */
export function mapModelError(status: number): string {
  if (status === 401) return '模型鉴权失败，请联系管理员检查密钥';
  if (status === 402) return '模型账户余额不足';
  if (status === 429) return '请求过于频繁，请稍后重试';
  if (status >= 500) return '模型服务暂时不可用，请稍后重试';
  return '模型调用失败，请稍后重试';
}

// ─── 用量归一 ───

/**
 * Destiny 域简版用量归一：底层统一走全仓唯一实现 normalizeUsage
 * （见 usage-normalize.ts，评审 C3），此处仅映射为 destiny 内部简版字段。
 * 如需 cachedTokens/reasoningTokens 等全字段口径，直接用 normalizeUsage。
 */
export function normalizeModelUsage(raw: unknown): ModelUsage | null {
  const normalized = normalizeUsage(raw);
  if (
    normalized.inputTokens === null &&
    normalized.outputTokens === null &&
    normalized.totalTokens === null
  ) {
    return null;
  }
  return {
    promptTokens: normalized.inputTokens ?? 0,
    completionTokens: normalized.outputTokens ?? 0,
    totalTokens: normalized.totalTokens ?? 0,
  };
}

// ─── 内部：ARK Responses 解析 ───

function extractArkText(result: unknown): string {
  if (!result || typeof result !== 'object') {
    throw new ModelUpstreamError('模型响应为空', 502);
  }
  const payload = result as Record<string, unknown>;
  const topLevelText = payload.output_text;
  if (typeof topLevelText === 'string' && topLevelText.trim()) {
    return topLevelText.trim();
  }
  const output = payload.output;
  if (!Array.isArray(output)) {
    throw new ModelUpstreamError('模型响应格式不合法', 502);
  }
  for (const item of output) {
    if (!item || typeof item !== 'object') continue;
    const typed = item as Record<string, unknown>;
    if (typed.type !== 'message') continue;
    if (typeof typed.content === 'string' && typed.content.trim()) {
      return typed.content.trim();
    }
    if (!Array.isArray(typed.content)) continue;
    for (const content of typed.content) {
      if (!content || typeof content !== 'object') continue;
      const part = content as Record<string, unknown>;
      const partType = part.type;
      const text = part.text;
      if ((partType === 'output_text' || partType === 'text') && typeof text === 'string') {
        const trimmed = text.trim();
        if (trimmed) return trimmed;
      }
      if (partType === 'output_json' && part.json && typeof part.json === 'object') {
        return JSON.stringify(part.json);
      }
    }
  }
  throw new ModelUpstreamError('模型未返回有效文本', 502);
}

function extractArkUsage(result: unknown): unknown {
  if (!result || typeof result !== 'object') return null;
  const payload = result as Record<string, unknown>;
  return (
    payload.usage ??
    (payload.response && typeof payload.response === 'object'
      ? (payload.response as Record<string, unknown>).usage
      : null) ??
    null
  );
}

// ─── 内部：DeepSeek JSON 结构样例注入（plan-review HIGH-1） ───

/**
 * DeepSeek 官方 json_object 为弱约束：要求 prompt 含「json」字样并给出目标结构样例。
 * 当带 json.schema 时，把 schema 序列化为结构样例追加到 system prompt 末尾（doubao 不变）。
 * 不 mutate 入参 messages。
 */
function injectJsonSchemaSample(messages: ModelMessage[], schema: JsonSchemaRef): ModelMessage[] {
  const sampleText =
    '\n\n你必须严格只输出符合下述 JSON 结构的对象，不要包含任何额外文字、不要使用 markdown 代码块：\n' +
    JSON.stringify(schema.schema, null, 2);
  const cloned = messages.map((m) => ({ ...m }));
  const systemIndex = cloned.findIndex((m) => m.role === 'system');
  if (systemIndex >= 0) {
    cloned[systemIndex] = { ...cloned[systemIndex], content: cloned[systemIndex].content + sampleText };
  } else {
    cloned.unshift({ role: 'system', content: sampleText.trimStart() });
  }
  return cloned;
}

// ─── 非流式 callModel ───

async function callArk(opts: CallModelOptions): Promise<CallModelResult> {
  const { config, messages, maxTokens, temperature, timeoutMs, json, reasoningEffort } = opts;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${config.baseUrl}/responses`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        input: messages,
        ...(typeof temperature === 'number' ? { temperature } : {}),
        max_output_tokens: maxTokens,
        // 推理强度缺省 'low'：只有显式传入的调用方才改变口径（见 ModelReasoningEffort）
        reasoning: { effort: reasoningEffort ?? 'low' },
        text: json?.schema
          ? { format: { type: 'json_schema', name: json.schema.name, schema: json.schema.schema } }
          : { format: { type: 'json_object' } },
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new ModelUpstreamError(mapModelError(response.status), response.status);
    }
    const raw = await response.json();
    const rawRecord = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
    const incompleteDetails = rawRecord?.incomplete_details;
    const finishReason =
      incompleteDetails && typeof incompleteDetails === 'object' &&
      typeof (incompleteDetails as Record<string, unknown>).reason === 'string'
        ? ((incompleteDetails as Record<string, unknown>).reason as string)
        : undefined;
    const rawUsage = extractArkUsage(raw);
    return {
      text: extractArkText(raw),
      usage: normalizeModelUsage(rawUsage),
      rawUsage,
      raw,
      finishReason,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function callDeepSeek(opts: CallModelOptions): Promise<CallModelResult> {
  const { config, maxTokens, timeoutMs, json } = opts;
  // 思考模式默认开启，不发送 temperature/top_p（文档 §9.2：这些参数不生效）。
  const messages = json?.schema ? injectJsonSchemaSample(opts.messages, json.schema) : opts.messages;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new ModelUpstreamError(mapModelError(response.status), response.status);
    }
    const raw = (await response.json()) as Record<string, unknown>;
    const choices = Array.isArray(raw.choices) ? (raw.choices as Record<string, unknown>[]) : [];
    const message = choices[0]?.message as Record<string, unknown> | undefined;
    const content = typeof message?.content === 'string' ? message.content : '';
    const finishReason =
      typeof choices[0]?.finish_reason === 'string' ? (choices[0].finish_reason as string) : undefined;
    // 空 content / finish_reason==='length' 由调用方走 JSON 兜底，不在此处抛错。
    return {
      text: content,
      usage: normalizeModelUsage(raw.usage),
      rawUsage: raw.usage ?? null,
      raw,
      finishReason,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

// ─── 非流式 callModel（带 429/5xx 退避重试）───

/** 可重试的上游错误：429 限流、5xx 服务故障（含 503 过载）。401/402/其他 4xx 与主动超时中止不重试 */
function isRetryableModelError(error: unknown): boolean {
  return error instanceof ModelUpstreamError && (error.status === 429 || error.status >= 500);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 重试退避间隔（最多重试 2 次，共 3 次尝试）。429/5xx 通常是快速失败，几乎不占用调用方超时预算 */
const RETRY_DELAYS_MS = [800, 2000];

export async function callModel(opts: CallModelOptions): Promise<CallModelResult> {
  const invoke = () =>
    opts.config.protocol === 'deepseek-chat' ? callDeepSeek(opts) : callArk(opts);

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      return await invoke();
    } catch (error) {
      if (attempt === RETRY_DELAYS_MS.length || !isRetryableModelError(error)) {
        throw error;
      }
      console.warn(
        `[destiny-model] callModel 第 ${attempt + 1} 次调用失败（${
          error instanceof Error ? error.message : error
        }），${RETRY_DELAYS_MS[attempt]}ms 后重试`
      );
      await sleep(RETRY_DELAYS_MS[attempt]);
    }
  }
  // 理论不可达（循环内要么返回要么抛出），仅满足 TS 控制流分析
  throw new ModelUpstreamError('模型调用失败，请稍后重试', 502);
}

// ─── 流式 streamModel ───

type SseFrame = { data: string };

/** 把 SSE 缓冲切成帧，每帧取 data: 行内容（忽略 ': keep-alive' 注释）。 */
function parseSseFrames(buffer: string): { frames: SseFrame[]; rest: string } {
  const chunks = buffer.split('\n\n');
  const rest = chunks.pop() ?? '';
  const frames: SseFrame[] = [];
  for (const chunk of chunks) {
    const lines = chunk
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const dataLine = lines.find((line) => line.startsWith('data: '));
    if (dataLine) {
      frames.push({ data: dataLine.slice(6) });
    }
  }
  return { frames, rest };
}

async function* streamArk(opts: StreamModelOptions): AsyncGenerator<ModelStreamEvent> {
  const { config, messages, temperature, maxTokens, timeoutMs, json, reasoningEffort } = opts;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${config.baseUrl}/responses`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        input: messages,
        stream: true,
        ...(typeof temperature === 'number' ? { temperature } : {}),
        ...(typeof maxTokens === 'number' ? { max_output_tokens: maxTokens } : {}),
        // 推理强度缺省 'low'：星座解读/问答这类「翻译事实」任务显式传 'minimal'，避免推理吃光输出预算
        reasoning: { effort: reasoningEffort ?? 'low' },
        ...(json?.schema
          ? { text: { format: { type: 'json_schema', name: json.schema.name, schema: json.schema.schema } } }
          : {}),
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new ModelUpstreamError(mapModelError(response.status), response.status);
    }
    if (!response.body) {
      throw new ModelUpstreamError('模型响应体为空', 502);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let done = false;
    try {
      while (!done) {
        const { done: readerDone, value } = await reader.read();
        if (readerDone) break;
        buffer += decoder.decode(value, { stream: true });
        const { frames, rest } = parseSseFrames(buffer);
        buffer = rest;
        for (const frame of frames) {
          if (!frame.data || frame.data === '[DONE]') {
            done = true;
            break;
          }
          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(frame.data) as Record<string, unknown>;
          } catch {
            continue;
          }
          const type = payload.type;
          if (type === 'response.output_text.delta' && typeof payload.delta === 'string') {
            yield { type: 'text-delta', text: payload.delta };
          } else if (type === 'response.done' || type === 'response.completed' || type === 'response.incomplete') {
            const responseObject =
              payload.response && typeof payload.response === 'object'
                ? (payload.response as Record<string, unknown>)
                : null;
            const rawUsage = responseObject?.usage ?? payload.usage ?? null;
            const usage = normalizeModelUsage(rawUsage);
            yield { type: 'done', usage, rawUsage };
            done = true;
            break;
          } else if (type === 'response.failed' || type === 'error') {
            const errorMessage =
              typeof payload.error === 'string'
                ? payload.error
                : payload.error && typeof payload.error === 'object'
                  ? ((payload.error as Record<string, unknown>).message as string | undefined)
                  : null;
            yield { type: 'error', error: errorMessage || '模型调用失败，请稍后重试' };
            done = true;
            break;
          }
        }
      }
      if (!done) {
        yield { type: 'done', usage: null };
      }
    } finally {
      reader.releaseLock();
    }
  } finally {
    clearTimeout(timeoutId);
  }
}

async function* streamDeepSeek(opts: StreamModelOptions): AsyncGenerator<ModelStreamEvent> {
  const { config, maxTokens, timeoutMs, json } = opts;
  // 思考模式默认开启：只取 delta.content，丢弃 reasoning_content；不发送 temperature。
  const messages = json?.schema ? injectJsonSchemaSample(opts.messages, json.schema) : opts.messages;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        stream: true,
        stream_options: { include_usage: true },
        ...(typeof maxTokens === 'number' ? { max_tokens: maxTokens } : {}),
        ...(json?.schema ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new ModelUpstreamError(mapModelError(response.status), response.status);
    }
    if (!response.body) {
      throw new ModelUpstreamError('模型响应体为空', 502);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let done = false;
    try {
      while (!done) {
        const { done: readerDone, value } = await reader.read();
        if (readerDone) break;
        buffer += decoder.decode(value, { stream: true });
        const { frames, rest } = parseSseFrames(buffer);
        buffer = rest;
        for (const frame of frames) {
          if (frame.data === '[DONE]') {
            yield { type: 'done', usage: null };
            done = true;
            break;
          }
          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(frame.data) as Record<string, unknown>;
          } catch {
            continue;
          }
          // include_usage 末帧：choices 为空、带 usage。
          const usage = normalizeModelUsage(payload.usage ?? null);
          const choices = Array.isArray(payload.choices) ? (payload.choices as Record<string, unknown>[]) : [];
          const delta = choices[0]?.delta as Record<string, unknown> | undefined;
          const content = typeof delta?.content === 'string' ? delta.content : '';
          if (content) {
            yield { type: 'text-delta', text: content };
          }
          if (usage && choices.length === 0) {
            yield { type: 'done', usage, rawUsage: payload.usage ?? null };
            done = true;
            break;
          }
        }
      }
      if (!done) {
        yield { type: 'done', usage: null };
      }
    } finally {
      reader.releaseLock();
    }
  } finally {
    clearTimeout(timeoutId);
  }
}

export function streamModel(opts: StreamModelOptions): AsyncGenerator<ModelStreamEvent> {
  return opts.config.protocol === 'deepseek-chat' ? streamDeepSeek(opts) : streamArk(opts);
}
