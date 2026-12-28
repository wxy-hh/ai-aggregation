/**
 * qa-request.ts —— 星座寰宇 · 星语问答调用侧接缝（ADR-0095 D9）
 *
 * 面板/抽屉（astrology-qa.tsx）只通过本模块提问：
 * - 请求体只发生辰原始字段（从 store formData 映射，含 localTimeDisambiguation）+ question + history；
 *   绝不发送 report / facts / modules（事实由服务端重新计算）；
 * - history 由 buildAstrologyQaHistory 清洗：剔除安全拦截气泡与空文本，取末尾 20 条、单条 ≤2000 字；
 * - 正文增量经 onDelta 回调（气泡内逐字浮现），answer 帧给出完整回答（kind / text / citations）；
 * - 令牌单调递增：新提问让位旧请求（旧的增量与结论一律丢弃，旧 Promise 立即以 aborted 收口）；
 * - 中断：流意外关闭（未收到 answer 帧）按失败收口，绝不把半句正文当成答案；
 * - 失败映射：额度不足 'quota'、鉴权 'auth'、请求体不合法 'validation'、服务端失败 'model'、被取代 'aborted'，其余 'unknown'。
 *
 * 服务端口径见 app/api/destiny/astrology/copilot/route.ts（协议见 ./qa-events.ts）。
 */

import { authFetch } from '@/lib/api/client';
import { takeSseFrames } from '@/lib/utils/sse';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import type { AstrologyFormData } from '@/app/destiny/_components/astrology-types';
import type { AstrologyQaAnswer, AstrologyQaEvent } from './qa-events';

/** 问答端点（协议见 ./qa-events.ts） */
export const ASTROLOGY_QA_ENDPOINT = '/api/destiny/astrology/copilot';

/** 失败兜底文案：不给用户看技术细节，也不猜测失败原因 */
export const QA_RETRY_MESSAGE = '这次没能取回回答，可以稍后换一种问法再试一次。';

/** 被新提问取代（调用方按令牌过滤后通常不展示这条） */
const QA_ABORTED_MESSAGE = '已取消本次提问。';

export type AstrologyQaErrorKind =
  | 'quota'
  | 'auth'
  | 'validation'
  | 'model'
  | 'aborted'
  | 'unknown';

/** 问答请求失败（携带失败原因档，调用方据此决定可见文案） */
export class AstrologyQaRequestError extends Error {
  readonly kind: AstrologyQaErrorKind;

  constructor(kind: AstrologyQaErrorKind, message: string) {
    super(message);
    this.name = 'AstrologyQaRequestError';
    this.kind = kind;
  }
}

/** 失败 → 可见中文文案：额度 / 鉴权沿用服务端提示，其余给中性重试话术 */
export function astrologyQaErrorMessage(error: unknown): string {
  if (!(error instanceof AstrologyQaRequestError)) return QA_RETRY_MESSAGE;
  if (error.kind === 'quota' || error.kind === 'auth') return error.message;
  if (error.kind === 'aborted') return QA_ABORTED_MESSAGE;
  return QA_RETRY_MESSAGE;
}

export type AstrologyQaRequestOptions = {
  /** 正文增量回调（流式浮现；过期请求的增量不会送达） */
  onDelta?: (text: string) => void;
};

export interface AstrologyQaHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** 本地气泡 → 发送给服务端的多轮历史（过滤 blocked 与空白气泡，末尾 20 条、单条 ≤2000 字） */
export function buildAstrologyQaHistory(
  messages: Array<{ role: 'user' | 'assistant'; text: string; kind?: 'answer' | 'blocked' }>
): AstrologyQaHistoryMessage[] {
  return messages
    .filter((m) => m.kind !== 'blocked' && typeof m.text === 'string' && m.text.trim().length > 0)
    .map((m) => ({ role: m.role, content: m.text.trim().slice(0, 2000) }))
    .slice(-20);
}

/** 最近一次提问的令牌：只有最新请求的响应允许送达调用方 */
let latestToken = 0;
/** 最近一次提问的连接：新提问让位时中止旧流 */
let latestAbort: AbortController | null = null;
/** 最近一次在途请求：被取代时立即收口（避免调用方悬着一个永不落地的 Promise） */
let latestPending: Deferred<AstrologyQaAnswer> | null = null;

/**
 * 发起一次星语提问。
 * @returns token  本次提问令牌——写回界面状态前用 isLatestAstrologyQaRequest 校验
 * @returns result 回答 Promise：answer 帧到达即兑现；失败 / 被取代以 AstrologyQaRequestError 拒绝
 */
export function startAstrologyQaRequest(
  question: string,
  history: AstrologyQaHistoryMessage[],
  options: AstrologyQaRequestOptions = {}
): { token: number; result: Promise<AstrologyQaAnswer> } {
  const token = ++latestToken;

  // 上一次提问让位：连接中止、在途 Promise 立即收口（其响应因令牌过期被整体丢弃）
  latestAbort?.abort();
  latestPending?.reject(new AstrologyQaRequestError('aborted', QA_ABORTED_MESSAGE));
  const controller = new AbortController();
  latestAbort = controller;

  const deferred = createDeferred<AstrologyQaAnswer>();
  latestPending = deferred;

  void consumeQaStream({
    token,
    controller,
    deferred,
    question,
    history,
    onDelta: options.onDelta,
  });

  return { token, result: deferred.promise };
}

/** 该令牌是否仍是最新一次提问（过期响应必须丢弃，不得覆盖新提问的结果） */
export function isLatestAstrologyQaRequest(token: number): boolean {
  return token === latestToken;
}

/**
 * 取消当前在途提问（组件卸载 / 离开结果页时调用）：
 * 连接中止、在途 Promise 以「已取消」收口；令牌一并推进，迟到帧同样按过期响应丢弃。
 */
export function abortAstrologyQaRequest(): void {
  latestToken += 1;
  const pending = latestPending;
  latestPending = null;
  latestAbort?.abort();
  latestAbort = null;
  pending?.reject(new AstrologyQaRequestError('aborted', QA_ABORTED_MESSAGE));
}

/** 提问便捷入口：只要回答（面板调用，界面状态由调用方按令牌守则写回） */
export function requestAstrologyAnswer(
  question: string,
  history: AstrologyQaHistoryMessage[],
  options: AstrologyQaRequestOptions = {}
): Promise<AstrologyQaAnswer> {
  return startAstrologyQaRequest(question, history, options).result;
}

/* ---------- 流消费 ---------- */

type Deferred<T> = {
  promise: Promise<T>;
  settled: boolean;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolveFn!: (value: T) => void;
  let rejectFn!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  // 兜底挂接空 catch：避免调用方未在微任务内挂载 catch 时触发运行时 unhandledRejection 噪声（原 promise 仍保持拒绝态）
  promise.catch(() => {});
  const deferred: Deferred<T> = {
    promise,
    settled: false,
    resolve: (value) => {
      if (deferred.settled) return;
      deferred.settled = true;
      resolveFn(value);
    },
    reject: (error) => {
      if (deferred.settled) return;
      deferred.settled = true;
      rejectFn(error);
    },
  };
  return deferred;
}

function toBirthBody(formData: AstrologyFormData): Record<string, unknown> {
  return {
    name: formData.name,
    birthDate: formData.birthDate,
    topic: formData.topic,
    timePrecision: formData.timePrecision,
    birthTime: formData.birthTime,
    approximateSlot: formData.approximateSlot,
    location: formData.location,
    localTimeDisambiguation: formData.localTimeDisambiguation || 'first',
  };
}

/**
 * 消费一条问答流：正文增量回调调用方，answer / error 帧收口 Promise。
 * 本函数不抛错（全部收敛进 deferred），调用方以 void 方式后台启动。
 */
async function consumeQaStream(context: {
  token: number;
  controller: AbortController;
  deferred: Deferred<AstrologyQaAnswer>;
  question: string;
  history: AstrologyQaHistoryMessage[];
  onDelta?: (text: string) => void;
}): Promise<void> {
  const { token, controller, deferred } = context;

  try {
    const formData = useDestinyWorkspaceStore.getState().astrology.formData;
    const cleanHistory = buildAstrologyQaHistory(
      context.history.map((h) => ({ role: h.role, text: h.content }))
    );
    const response = await authFetch(ASTROLOGY_QA_ENDPOINT, {
      method: 'POST',
      body: JSON.stringify({
        ...toBirthBody(formData),
        question: context.question,
        history: cleanHistory,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      deferred.reject(await requestErrorFromResponse(response));
      return;
    }
    if (!response.body) {
      deferred.reject(new AstrologyQaRequestError('unknown', QA_RETRY_MESSAGE));
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) buffer += decoder.decode(value, { stream: true });

      const { frames, rest } = takeSseFrames(buffer);
      buffer = rest;

      for (const frame of frames) {
        const event = parseQaFrame(frame);
        if (!event) continue;
        // 过期响应：本次提问已被新提问取代，增量与结论一律不送达
        if (!isLatestAstrologyQaRequest(token)) return;

        if (event.type === 'text-delta') {
          context.onDelta?.(event.text);
        } else if (event.type === 'answer') {
          deferred.resolve(event.answer);
          return;
        } else {
          deferred.reject(new AstrologyQaRequestError('model', event.error));
          return;
        }
      }
    }

    // 流结束仍没有结论帧：不把半句正文当答案，按失败收口
    deferred.reject(new AstrologyQaRequestError('unknown', QA_RETRY_MESSAGE));
  } catch (error) {
    // 中止（让位 / 取消）：由发起方收口 Promise，这里不再重复落错
    if (error instanceof DOMException && error.name === 'AbortError') return;
    deferred.reject(new AstrologyQaRequestError('unknown', QA_RETRY_MESSAGE));
  }
}

/* ---------- 响应与帧解析 ---------- */

async function requestErrorFromResponse(response: Response): Promise<AstrologyQaRequestError> {
  let message = QA_RETRY_MESSAGE;
  let code = '';
  try {
    const payload = (await response.json()) as {
      error?: string;
      code?: string;
      details?: Array<{ message?: string }>;
    };
    const detail = payload.details?.[0]?.message;
    if (payload.error) message = detail ? `${payload.error}：${detail}` : payload.error;
    code = payload.code ?? '';
  } catch {
    // 非 JSON 响应体：沿用默认文案
  }

  const kind: AstrologyQaErrorKind =
    response.status === 402 || code === 'QUOTA_INSUFFICIENT'
      ? 'quota'
      : response.status === 401 || response.status === 403
        ? 'auth'
        : response.status === 400
          ? 'validation'
          : response.status >= 500
            ? 'model'
            : 'unknown';
  return new AstrologyQaRequestError(kind, message);
}

/** 单帧 → 问答流事件（只看 data 行；未知 type 或结构不符按未知帧忽略） */
function parseQaFrame(frame: string): AstrologyQaEvent | null {
  const dataLines = frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart());
  if (dataLines.length === 0) return null;
  try {
    const raw = JSON.parse(dataLines.join('\n')) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') return null; // qa-mutate-ignore: JSON.parse 结果非对象真值时读取 .type 得 undefined 最终仍 return null，与提前返回等价
    if (raw.type === 'text-delta' && typeof raw.text === 'string') {
      return { type: 'text-delta', text: raw.text };
    }
    if (raw.type === 'answer' && raw.answer && typeof (raw.answer as AstrologyQaAnswer).text === 'string') {
      return { type: 'answer', answer: raw.answer as AstrologyQaAnswer };
    }
    if (raw.type === 'error' && typeof raw.error === 'string') {
      return { type: 'error', error: raw.error };
    }
    return null;
  } catch {
    return null;
  }
}
