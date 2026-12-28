/**
 * 运行事件流的泵与订阅 — ADR-0061 / 工单 01 / ADR-0074
 *
 * 执行流不再等于 HTTP 响应：
 * - pumpRunStream 与响应无关地读取编排器输出，逐帧追加到运行事件日志；
 * - createRunSubscriptionStream 把事件日志包装成 SSE 响应流，首帧为 run_attached；
 * - 订阅者取消只影响本次响应，不中止运行。
 *
 * ADR-0074：传输层不再从 SSE 字节反解终态。运行终态由完成事实裁决后经
 * 显式的终态信号交给泵；事件日志里的唯一终止帧只负责重放与关闭订阅。
 */

import {
  sanitizeCitationAnchor,
  sanitizeCitationRecord,
  stripToolCallCitationSnapshots,
  type CitationAnchor,
} from '@repo/shared';
import { encodeSseEvent } from '../sse';
import type { LiveRunHandle, RunRegistry } from './run-registry';

/** 重放引用安全过滤选项（工单 12 / ADR-0106） */
export interface ReplaySanitizeOptions {
  /** 可选来源存活性与权限核验函数；返回 false 时移除对应引用载荷 */
  isSourceActive?: (anchor: CitationAnchor) => boolean;
}

/** 重放单帧安全过滤结果 */
export type ReplayFrameSanitizeResult =
  | { ok: true; frame: Uint8Array }
  | { ok: false; reason: string };

const sseDecoder = new TextDecoder();
const sseEncoder = new TextEncoder();

/** 判断未知值是否为普通对象 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 递归校验并清理事件载荷中的引用与快照字段 */
function sanitizeReplayPayload(
  payload: Record<string, unknown>,
  options?: ReplaySanitizeOptions
): { ok: true; value: Record<string, unknown> } | { ok: false; reason: string } {
  // 针对 retrieval_result 事件做专属重放安全校验（工单 17 / ADR-0106）
  if (payload.type === 'retrieval_result') {
    const nextPayload: Record<string, unknown> = { ...payload };
    if (payload.citations !== undefined) {
      if (!isPlainRecord(payload.citations)) {
        return { ok: false, reason: 'UNSAFE_CITATIONS_SHAPE' };
      }
      const sanitizedRecord = sanitizeCitationRecord(payload.citations);
      const filtered: Record<number, CitationAnchor> = {};
      let keptCount = 0;
      if (sanitizedRecord) {
        for (const [key, anchor] of Object.entries(sanitizedRecord)) {
          const idx = Number(key);
          if (!Number.isInteger(idx) || idx < 0) continue;
          if (options?.isSourceActive && !options.isSourceActive(anchor)) {
            continue;
          }
          filtered[idx] = anchor;
          keptCount += 1;
        }
      }
      if (keptCount > 0) {
        nextPayload.citations = filtered;
      } else {
        delete nextPayload.citations;
      }
    }
    if (Array.isArray(payload.perKnowledgeBase)) {
      nextPayload.perKnowledgeBase = payload.perKnowledgeBase.map((item) => {
        if (!isPlainRecord(item)) return item;
        const cleaned = { ...item };
        delete cleaned.snippet;
        delete cleaned.content;
        delete cleaned.rawText;
        delete cleaned.excerpt;
        return cleaned;
      });
    }
    return { ok: true, value: nextPayload };
  }

  // 检查顶层 citations 字段是否损坏（非对象即无法安全剥离）
  if (payload.citations !== undefined) {
    if (!isPlainRecord(payload.citations)) {
      return { ok: false, reason: 'UNSAFE_CITATIONS_SHAPE' };
    }
    const sanitizedRecord = sanitizeCitationRecord(payload.citations);
    const filtered: Record<number, CitationAnchor> = {};
    let keptCount = 0;
    if (sanitizedRecord) {
      for (const [key, anchor] of Object.entries(sanitizedRecord)) {
        const idx = Number(key);
        if (!Number.isInteger(idx) || idx < 0) continue;
        if (options?.isSourceActive && !options.isSourceActive(anchor)) {
          continue;
        }
        filtered[idx] = anchor;
        keptCount += 1;
      }
    }
    const nextPayload: Record<string, unknown> = { ...payload };
    if (keptCount > 0) {
      nextPayload.citations = filtered;
    } else {
      delete nextPayload.citations;
    }
    return { ok: true, value: nextPayload };
  }

  // 检查嵌套 chunks / resultSummary / citationAnchor 携带引用快照的场景
  if (
    payload.chunks !== undefined ||
    payload.citationAnchor !== undefined ||
    isPlainRecord(payload.resultSummary)
  ) {
    const cleaned = stripToolCallCitationSnapshots([payload])[0] as Record<string, unknown>;
    if (cleaned.citationAnchor !== undefined) {
      if (!isPlainRecord(cleaned.citationAnchor)) {
        return { ok: false, reason: 'UNSAFE_CITATION_ANCHOR_SHAPE' };
      }
      const anchor = sanitizeCitationAnchor(cleaned.citationAnchor);
      if (options?.isSourceActive && !options.isSourceActive(anchor)) {
        delete cleaned.citationAnchor;
      } else {
        cleaned.citationAnchor = anchor;
      }
    }
    return { ok: true, value: cleaned };
  }

  return { ok: true, value: payload };
}

/**
 * 重放路径逐帧引用安全门禁（工单 12 / ADR-0106）
 * 1. 心跳注释行原样放行；
 * 2. 损坏 JSON 或无法安全剥离的引用载荷返回 ok=false，禁止原样重放；
 * 3. 可安全剥离的引用原文副本字段即时剥离，已删除/失权来源的旧引用载荷不重发。
 */
export function sanitizeReplayFrame(
  frame: Uint8Array,
  options?: ReplaySanitizeOptions
): ReplayFrameSanitizeResult {
  const rawText = sseDecoder.decode(frame);
  const blocks = rawText.split('\n\n');
  const outputBlocks: string[] = [];
  let changed = false;

  for (const block of blocks) {
    if (!block) continue;
    const lines = block.split('\n');
    const dataLines = lines.filter((line) => line.trimStart().startsWith('data:'));
    if (dataLines.length === 0) {
      // SSE 心跳或注释帧原样保留
      outputBlocks.push(block);
      continue;
    }

    const jsonText = dataLines.map((line) => line.trimStart().slice(5).trimStart()).join('\n');
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      return { ok: false, reason: 'CORRUPT_REPLAY_FRAME' };
    }

    if (!isPlainRecord(parsed)) {
      return { ok: false, reason: 'UNSAFE_REPLAY_PAYLOAD' };
    }

    const sanitized = sanitizeReplayPayload(parsed, options);
    if (!sanitized.ok) {
      return sanitized;
    }

    if (sanitized.value !== parsed) {
      changed = true;
      outputBlocks.push(`data: ${JSON.stringify(sanitized.value)}`);
    } else {
      outputBlocks.push(block);
    }
  }

  if (!changed) {
    return { ok: true, frame };
  }
  return {
    ok: true,
    frame: sseEncoder.encode(`${outputBlocks.join('\n\n')}\n\n`),
  };
}

/** 预检一组历史重放帧是否全部可安全恢复（返回全部清理后帧或失败原因） */
export function sanitizeReplayFrames(
  frames: Uint8Array[],
  options?: ReplaySanitizeOptions
): { ok: true; frames: Uint8Array[] } | { ok: false; reason: string } {
  const sanitizedFrames: Uint8Array[] = [];
  for (const frame of frames) {
    const res = sanitizeReplayFrame(frame, options);
    if (!res.ok) {
      return res;
    }
    sanitizedFrames.push(res.frame);
  }
  return { ok: true, frames: sanitizedFrames };
}

/**
 * 把公共终止事件的传输 outcome 映射为 LiveRun 终态。
 *
 * ADR-0074：`stopped` 只属传输终态，不进入计费三态；这里显式收敛为
 * LiveRun 的 `aborted`，让「传输终态 → 运行终态」成为可单点断言的纯映射。
 */
export function mapTerminalOutcomeToLiveRunStatus(
  outcome: 'success' | 'partial' | 'failed' | 'stopped'
): RunTerminalStatus {
  if (outcome === 'failed') return 'failed';
  if (outcome === 'stopped') return 'aborted';
  return 'completed';
}

/** 传输层运行终态：与 LiveRun 的终态集合一致 */
export type RunTerminalStatus = 'completed' | 'aborted' | 'failed';

/**
 * 把编排器输出泵入运行事件日志。
 *
 * 该函数返回后泵仍在后台执行；调用方不得依赖响应生命周期。
 *
 * @param getTerminal 读取完成事实裁决的终态（ADR-0074）：由编排器在发出唯一
 *   终止帧后写入，传输层不再自行从字节猜测；未给出时按 failed 收尾。
 */
export function pumpRunStream(
  source: ReadableStream<Uint8Array>,
  run: LiveRunHandle,
  getTerminal?: () => RunTerminalStatus | undefined
): void {
  const reader = source.getReader();

  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        run.append(value);
      }
    } catch {
      // 源流异常时补一条唯一终态错误帧，保证订阅者能收尾
      run.append(
        encodeSseEvent({
          type: 'stream_end',
          outcome: 'failed',
          error: '智能体运行中断，请稍后重试',
        })
      );
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // 忽略释放锁异常
      }
      // 终态由完成事实裁决给出；编排异常路径未给出时按 failed 收尾
      run.finalize(getTerminal?.() ?? 'failed');
    }
  })();
}

export interface RunSubscriptionStreamOptions {
  registry: RunRegistry;
  runId: string;
  userId: string;
  /** true = 重连挂载；false = 初始请求 */
  resumed: boolean;
  /** 运行不存在时的错误文案 */
  unavailableError?: string;
  /** 可选来源存活性与权限核验函数（重放路径用于剔除已删/失权来源引用） */
  isSourceActive?: ReplaySanitizeOptions['isSourceActive'];
}

/**
 * 把运行事件日志包装为 SSE 流：
 * 首帧 run_attached（不写入日志），随后重放历史帧并转为实时推送。
 * 历史帧之后若已是终态则直接关闭。
 */
export function createRunSubscriptionStream(
  options: RunSubscriptionStreamOptions
): ReadableStream<Uint8Array> {
  const { registry, runId, userId, resumed } = options;
  let unsubscribe: (() => void) | null = null;
  let closed = false;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        if (closed) return;
        closed = true;
        unsubscribe?.();
        unsubscribe = null;
        try {
          controller.close();
        } catch {
          // 下游可能已关闭
        }
      };

      const enqueue = (frame: Uint8Array): boolean => {
        if (closed) return false;
        try {
          controller.enqueue(frame);
          return true;
        } catch {
          close();
          return false;
        }
      };

      const subscription = registry.subscribe(
        runId,
        userId,
        (frame) => {
          if (resumed) {
            const safe = sanitizeReplayFrame(frame, { isSourceActive: options.isSourceActive });
            if (!safe.ok) {
              close();
              return;
            }
            enqueue(safe.frame);
            return;
          }
          enqueue(frame);
        },
        // 终态由运行注册表显式广播（ADR-0074）：订阅据此关闭响应，
        // 传输层不解析 SSE 字节推导终态。
        () => close()
      );

      if (!subscription) {
        enqueue(encodeSseEvent({ type: 'run_attached', runId, resumed }));
        enqueue(
          encodeSseEvent({
            type: 'stream_end',
            outcome: 'failed',
            error: options.unavailableError ?? '任务已不可用，可重新执行',
          })
        );
        close();
        return;
      }

      unsubscribe = subscription.unsubscribe;

      // 重放路径逐帧安全过滤：损坏或无法安全剥离时禁止原样重放（工单 12 / ADR-0106）
      let framesToReplay = subscription.frames;
      if (resumed) {
        const checked = sanitizeReplayFrames(subscription.frames, {
          isSourceActive: options.isSourceActive,
        });
        if (!checked.ok) {
          enqueue(encodeSseEvent({ type: 'run_attached', runId, resumed }));
          enqueue(
            encodeSseEvent({
              type: 'stream_end',
              outcome: 'failed',
              error: '原任务不可恢复，已保留已接收内容，请重新生成',
            })
          );
          close();
          return;
        }
        framesToReplay = checked.frames;
      }

      enqueue(encodeSseEvent({ type: 'run_attached', runId, resumed }));

      // 重放历史帧：终态帧已在日志中，按序重放即可；
      // 运行已终态时 subscribe 会立即回调 onTerminal，这里只补一次关闭兜底。
      for (const frame of framesToReplay) {
        if (!enqueue(frame)) return;
      }

      if (subscription.status !== 'running') {
        close();
      }
    },
    cancel() {
      closed = true;
      unsubscribe?.();
      unsubscribe = null;
    },
  });
}
