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

import { encodeSseEvent } from '../sse';
import type { LiveRunHandle, RunRegistry } from './run-registry';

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
      enqueue(encodeSseEvent({ type: 'run_attached', runId, resumed }));

      // 重放历史帧：终态帧已在日志中，按序重放即可；
      // 运行已终态时 subscribe 会立即回调 onTerminal，这里只补一次关闭兜底。
      for (const frame of subscription.frames) {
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
