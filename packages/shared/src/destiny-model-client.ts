// ============================================
// Destiny 模型调用抽象层（服务端，ADR-0090）
// --------------------------------------------
// 唯一模型：DeepSeek Flash，走官方 Responses API（POST {baseUrl}/responses）。
// 提供非流式 callModel、流式 streamModel、配置解析 resolveModelConfig、
// 错误映射 mapModelError、用量归一 normalizeModelUsage。
//
// 实测口径（工单 01）：
// - 非流式 output 含 type='reasoning' 与 type='message'，正文只取 message 项的 output_text；
// - 流式正文事件为 response.output_text.delta，思考增量为其他事件名，自然被忽略；
// - 思考 token 计入 max_output_tokens；effort='none' 关闭思考，'minimal' 不传；
// - 为保持输出确定性不发送 temperature。
//
// 安全约定：密钥仅来自 process.env；错误信息不回显任何 key；非 2xx 不向上游回显 errText。
// ============================================

import type { ChatStreamErrorEvent, ChatStreamTextDeltaEvent } from './chat-stream-contract';
import { normalizeUsage } from './usage-normalize';

export type ModelConfig = {
  /** 固定 'deepseek'，仅用于用量与配额落账 */
  provider: 'deepseek';
  baseUrl: string;
  apiKey: string;
  model: string;
};

export type ModelUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export type ModelStreamEvent =
  | ChatStreamTextDeltaEvent
  | { type: 'done'; usage: ModelUsage | null; rawUsage?: unknown }
  | ChatStreamErrorEvent;

export type JsonSchemaRef = {
  name: string;
  schema: Record<string, unknown>;
};

/** DeepSeek 推理强度：'none' 关闭思考，'low' 低强度思考 */
export type ModelReasoningEffort = 'none' | 'low';

export type CallModelOptions = {
  config: ModelConfig;
  messages: ModelMessage[];
  maxTokens: number;
  temperature?: number;
  timeoutMs: number;
  json?: { schema?: JsonSchemaRef };
  reasoningEffort?: ModelReasoningEffort;
};

export type ModelMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

export type CallModelResult = {
  text: string;
  usage: ModelUsage | null;
  /** 供应商原始 usage，供结算层提取 cached/reasoning 明细 */
  rawUsage?: unknown;
  raw: unknown;
  /** Responses 终态状态（completed / incomplete 等） */
  finishReason?: string;
};

export type StreamModelOptions = {
  config: ModelConfig;
  messages: ModelMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs: number;
  json?: { schema?: JsonSchemaRef };
  reasoningEffort?: ModelReasoningEffort;
};

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_DEFAULT_MODEL = 'deepseek-flash';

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

/**
 * 解析 DeepSeek 配置：密钥取自 DEEPSEEK_MODEL，模型名缺省 deepseek-flash、可由 DEEPSEEK_DESTINY_MODEL 覆盖。
 */
export function resolveModelConfig(
  env: NodeJS.ProcessEnv = process.env
): ModelConfig {
  const apiKey = env.DEEPSEEK_MODEL;
  if (!apiKey) {
    throw new ModelConfigError('DeepSeek 模型未配置（缺少 DEEPSEEK_MODEL）');
  }
  return {
    provider: 'deepseek',
    baseUrl: env.DEEPSEEK_BASE_URL || DEEPSEEK_BASE_URL,
    apiKey,
    model: env.DEEPSEEK_DESTINY_MODEL || DEEPSEEK_DEFAULT_MODEL,
  };
}

export function mapModelError(status: number): string {
  if (status === 401) return '模型鉴权失败，请联系管理员检查密钥';
  if (status === 402) return '模型账户余额不足';
  if (status === 429) return '请求过于频繁，请稍后重试';
  if (status >= 500) return '模型服务暂时不可用，请稍后重试';
  return '模型调用失败，请稍后重试';
}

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

function extractResponseText(result: Record<string, unknown>): string {
  if (typeof result.output_text === 'string' && result.output_text.trim()) {
    return result.output_text.trim();
  }
  const out: string[] = [];
  const output = Array.isArray(result.output) ? result.output : [];
  for (const item of output) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (record.type !== 'message') continue;
    for (const part of Array.isArray(record.content) ? record.content : []) {
      if (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string') {
        out.push((part as Record<string, unknown>).text as string);
      }
    }
  }
  return out.join('').trim();
}

function extractResponseUsage(raw: Record<string, unknown>): unknown {
  if (raw.usage) return raw.usage;
  const response = raw.response;
  if (response && typeof response === 'object') {
    return (response as Record<string, unknown>).usage ?? null;
  }
  return null;
}

function buildTextFormat(json?: { schema?: JsonSchemaRef }): Record<string, unknown> {
  return json?.schema
    ? { format: { type: 'json_schema', name: json.schema.name, schema: json.schema.schema } }
    : { format: { type: 'json_object' } };
}

async function callResponses(opts: CallModelOptions): Promise<CallModelResult> {
  const { config, messages, maxTokens, timeoutMs, json } = opts;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${config.baseUrl.replace(/\/$/, '')}/responses`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        input: messages,
        max_output_tokens: maxTokens,
        reasoning: { effort: opts.reasoningEffort ?? 'low' },
        text: buildTextFormat(json),
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new ModelUpstreamError(mapModelError(response.status), response.status);
    }
    const raw = (await response.json()) as Record<string, unknown>;
    const text = extractResponseText(raw);
    const rawUsage = extractResponseUsage(raw);
    // DeepSeek 偶发返回空正文或半截 JSON（status=completed 但文本未闭合），作为可重试错误抛出
    if (!text || (json && !isParsableJson(text))) {
      throw new ModelUpstreamError('模型未返回完整结构化内容', 502);
    }
    return {
      text,
      usage: normalizeModelUsage(rawUsage),
      rawUsage,
      raw,
      finishReason: typeof raw.status === 'string' ? raw.status : undefined,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

function isParsableJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function isRetryableModelError(error: unknown): boolean {
  return error instanceof ModelUpstreamError && (error.status === 429 || error.status >= 500);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const RETRY_DELAYS_MS = [800, 2000];

export async function callModel(opts: CallModelOptions): Promise<CallModelResult> {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      return await callResponses(opts);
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
  throw new ModelUpstreamError('模型调用失败，请稍后重试', 502);
}

type SseFrame = { data: string };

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
    if (dataLine) frames.push({ data: dataLine.slice(6) });
  }
  return { frames, rest };
}

async function* streamResponses(opts: StreamModelOptions): AsyncGenerator<ModelStreamEvent> {
  const { config, messages, maxTokens, timeoutMs, json } = opts;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${config.baseUrl.replace(/\/$/, '')}/responses`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        input: messages,
        stream: true,
        ...(typeof maxTokens === 'number' ? { max_output_tokens: maxTokens } : {}),
        reasoning: { effort: opts.reasoningEffort ?? 'low' },
        ...(json?.schema ? { text: buildTextFormat(json) } : {}),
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
          } else if (
            type === 'response.done' ||
            type === 'response.completed' ||
            type === 'response.incomplete'
          ) {
            const rawUsage = extractResponseUsage(payload);
            yield { type: 'done', usage: normalizeModelUsage(rawUsage), rawUsage };
            done = true;
            break;
          } else if (type === 'response.failed' || type === 'error') {
            // 不透传上游 error.message 原文（可能含英文堆栈、模型内部信息或密钥片段）
            console.warn(
              `[destiny-model] 流内上游失败帧: ${
                payload.error && typeof payload.error === 'object'
                  ? String((payload.error as Record<string, unknown>).type ?? 'unknown')
                  : typeof payload.error === 'string'
                    ? payload.error.slice(0, 80)
                    : 'unknown'
              }`
            );
            yield { type: 'error', error: '模型服务暂时不可用，请稍后重试' };
            done = true;
            break;
          }
        }
      }
      if (!done) yield { type: 'done', usage: null };
    } finally {
      reader.releaseLock();
    }
  } finally {
    clearTimeout(timeoutId);
  }
}

export function streamModel(opts: StreamModelOptions): AsyncGenerator<ModelStreamEvent> {
  return streamResponses(opts);
}
