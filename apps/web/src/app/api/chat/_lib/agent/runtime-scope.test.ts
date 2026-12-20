/**
 * 运行时所有权 scope 的状态机单元测试（ADR-0073 §3）
 *
 * 覆盖三条所有权不变量：
 * 1. 交接前由准入期持有：release() 释放底层运行时，且重复 release() 幂等；
 * 2. 交接后所有权归执行期：准入侧的 release() 是空操作（不触发任何底层释放）；
 * 3. 交接只能发生一次：重复交接与「已释放后再交接」都视为契约违例并抛错。
 *
 * 这些断言直接作用于 scope 层，不依赖底层 runtime.dispose 的幂等记忆化，
 * 因此「重复释放」是可证伪的（底层 close 计数无法区分重复释放）。
 */

import { describe, expect, it, vi } from 'vitest';
import { createAgentRuntimeScope } from './runtime-scope';
import type { AgentRuntimeContext } from './runtime-context';
import { createToolRegistry } from '@/lib/agent/registry';

/** 构造最小运行时上下文替身：只关心 dispose 是否被调用 */
function makeRuntime(overrides?: { dispose?: boolean }) {
  const dispose = vi.fn().mockResolvedValue(undefined);
  const runtime: AgentRuntimeContext = {
    registry: createToolRegistry([]),
    finishMetadata: () => ({ webhookCalls: 0 }),
    ...(overrides?.dispose === false ? {} : { dispose }),
  };
  return { runtime, dispose };
}

describe('运行时所有权 scope（ADR-0073 §3）', () => {
  it('交接前 release() 释放底层运行时，重复 release() 幂等不重复释放', async () => {
    const { runtime, dispose } = makeRuntime();
    const scope = createAgentRuntimeScope(runtime);

    await scope.release();
    expect(dispose).toHaveBeenCalledTimes(1);

    await scope.release();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('交接后 release() 是空操作：不再触发底层释放', async () => {
    const { runtime, dispose } = makeRuntime();
    const scope = createAgentRuntimeScope(runtime);

    scope.transfer();
    await scope.release();

    expect(dispose).not.toHaveBeenCalled();
  });

  it('重复交接视为契约违例并抛错', () => {
    const { runtime } = makeRuntime();
    const scope = createAgentRuntimeScope(runtime);

    scope.transfer();
    expect(() => scope.transfer()).toThrow(/不能重复交接/);
  });

  it('已释放后再交接视为契约违例并抛错', async () => {
    const { runtime } = makeRuntime();
    const scope = createAgentRuntimeScope(runtime);

    await scope.release();
    expect(() => scope.transfer()).toThrow(/已释放/);
  });

  it('scope 透传工具注册表与完成态观测元数据', () => {
    const { runtime } = makeRuntime();
    const scope = createAgentRuntimeScope(runtime);

    expect(scope.registry).toBe(runtime.registry);
    expect(scope.finishMetadata()).toEqual({ webhookCalls: 0 });
  });

  it('无 dispose 的运行时替身（评测形状）：release() 为空操作且不抛错', async () => {
    const runtime: AgentRuntimeContext = {
      registry: createToolRegistry([]),
      finishMetadata: () => ({ webhookCalls: 0 }),
    };
    const scope = createAgentRuntimeScope(runtime);

    await expect(scope.release()).resolves.toBeUndefined();
    expect(scope.dispose).toBeUndefined();
  });
});
