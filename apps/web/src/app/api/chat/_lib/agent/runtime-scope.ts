/**
 * 运行时所有权 scope（ADR-0073 §3）
 *
 * 运行时连接（本次运行内的 MCP 会话）的释放责任在「准入期」与「执行期」之间必须唯一：
 * - 准入期持有 scope，任何提前退出（额度不足、验签拒绝、过载 / 容量守卫、预留失败）
 *   调用 release() 释放；
 * - 交接给执行期（`runAgent` 入口调用 transfer()）后，准入侧的 release() 变为空操作，
 *   连接只由执行期的全部终态 dispose() 释放。
 *
 * 本 module 只依赖类型（`import type` 编译期擦除），不引入数据库或 MCP 客户端等运行时依赖，
 * 因此评测适配器可以安全引用它构造无 dispose 的运行时替身。
 */

import type { ToolRegistry } from '@/lib/agent/registry';
import type { AgentRuntimeContext, AgentRuntimeFinishMetadata } from './runtime-context';

/** 运行时所有权 scope：runner 可见的窄接口 + 显式的所有权交接 seam */
export interface AgentRuntimeScope {
  /** 工具注册表：执行期取工具清单、准入期验签取工具身份 */
  readonly registry: ToolRegistry;
  /** 完成态观测元数据（仅观测，不影响计费口径） */
  finishMetadata(): AgentRuntimeFinishMetadata;
  /** 执行期终态释放运行时连接（可选：无 dispose 的评测替身天然支持） */
  dispose?(): Promise<void>;
  /**
   * 一次性所有权交接：把释放责任从准入期移交给执行期。
   * 重复交接视为契约违例并抛错（所有权必须唯一）。
   */
  transfer(): void;
  /** 幂等释放运行时连接：交接后为空操作（所有权已归执行期） */
  release(): Promise<void>;
}

/**
 * 把运行时上下文包装为带所有权语义的 scope（ADR-0073 §3）。
 *
 * 释放责任随 transfer() 一起移交：交接后 release() 不再释放，
 * 避免准入侧与执行期同时释放同一条连接。
 */
export function createAgentRuntimeScope(runtime: AgentRuntimeContext): AgentRuntimeScope {
  // 'owned'：准入期持有；'transferred'：已交接执行期；'released'：准入期已释放
  let state: 'owned' | 'transferred' | 'released' = 'owned';
  const dispose = runtime.dispose;
  return {
    registry: runtime.registry,
    finishMetadata: () => runtime.finishMetadata(),
    dispose: dispose ? () => dispose() : undefined,
    transfer() {
      if (state === 'transferred') throw new Error('运行时所有权已交接，不能重复交接');
      if (state === 'released') throw new Error('运行时连接已释放，不能再交接');
      state = 'transferred';
    },
    async release() {
      // 交接后所有权已归执行期，准入侧不得再释放（否则与 runner 的终态释放重复）
      if (state !== 'owned') return;
      state = 'released';
      await runtime.dispose?.();
    },
  };
}
