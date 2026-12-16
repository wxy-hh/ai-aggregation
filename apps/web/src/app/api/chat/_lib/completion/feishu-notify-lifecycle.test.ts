import { describe, expect, it, vi } from 'vitest';
import type { QuotaSession } from '@repo/db';
import { ChatCompletionLifecycle } from './lifecycle';

function makeLifecycleSetup(notifyFeishuOnComplete?: boolean) {
  const pushFn = vi.fn(async () => ({ ok: true }));
  const reservedSession = {
    finalize: vi.fn(async () => ({ settled: true, settledUnits: 100 })),
    release: vi.fn(async () => {}),
    outputLimit: 4096,
  } as unknown as QuotaSession;

  const lifecycle = new ChatCompletionLifecycle({
    prisma: {
      user: { findUnique: vi.fn(async () => ({ memorySearchEnabled: false })) },
      agentRun: { create: vi.fn(async () => ({ id: 'ar-1' })) },
    },
    detectSensitiveTopic: () => null,
    flushObservability: async () => {},
    pushFeishuOnCompleteFn: pushFn,
    feishuNotifyTimeoutMs: 200,
  });

  const context = {
    userId: 'u1',
    requestId: 'req-1',
    errorId: 'err-1',
    conversationId: 'conv-1',
    effectiveProvider: 'deepseek',
    modelName: 'deepseek-flash',
    messages: [{ role: 'user', content: '生成海报文案' }],
    reservedSession,
    ...(notifyFeishuOnComplete !== undefined ? { notifyFeishuOnComplete } : {}),
  };

  return { lifecycle, context, pushFn };
}

describe('ChatCompletionLifecycle 显式完成后飞书通知隔离', () => {
  it('未开启 notifyFeishuOnComplete 时绝不触发飞书推送', async () => {
    const { lifecycle, context, pushFn } = makeLifecycleSetup(false);
    const summary = await lifecycle.complete(context, {
      outcome: 'success',
      usage: null,
      outputText: '普通对话结果',
    });

    expect(pushFn).not.toHaveBeenCalled();
    expect(summary.sideEffects.feishuNotified).toBeUndefined();
  });

  it('开启 notifyFeishuOnComplete=true 且有效产出时在独立隔离副作用中推送飞书', async () => {
    const { lifecycle, context, pushFn } = makeLifecycleSetup(true);
    const summary = await lifecycle.complete(context, {
      outcome: 'success',
      usage: null,
      outputText: '后台长任务成品交付正文',
    });

    expect(pushFn).toHaveBeenCalledWith({
      userId: 'u1',
      conversationId: 'conv-1',
      userPrompt: '生成海报文案',
      content: '后台长任务成品交付正文',
    });
    expect(summary.sideEffects.feishuNotified).toBe(true);
  });

  it('飞书推送抛出异常时仅容错降级，绝不阻断主完成终态', async () => {
    const { lifecycle, context, pushFn } = makeLifecycleSetup(true);
    pushFn.mockRejectedValueOnce(new Error('飞书网关短暂不可用'));

    const summary = await lifecycle.complete(context, {
      outcome: 'success',
      usage: null,
      outputText: '成果正文',
    });

    expect(summary.settled).toBe(true);
    expect(summary.sideEffects.feishuNotified).toBe(false);
    expect(lifecycle.terminalEvent()?.outcome).toBe('success');
  });

  it('outputText 为空白、outcome 为 failed 或无 user 消息时不误推送且能超时熔断', async () => {
    const blankSetup = makeLifecycleSetup(true);
    const blankRes = await blankSetup.lifecycle.complete(blankSetup.context, {
      outcome: 'success',
      usage: null,
      outputText: '   \n  ',
    });
    expect(blankSetup.pushFn).not.toHaveBeenCalled();
    expect(blankRes.sideEffects.feishuNotified).toBeUndefined();

    const failedSetup = makeLifecycleSetup(true);
    await failedSetup.lifecycle.complete(failedSetup.context, {
      outcome: 'failed',
      usage: null,
      outputText: '错误说明',
    });
    expect(failedSetup.pushFn).not.toHaveBeenCalled();

    const systemOnlySetup = makeLifecycleSetup(true);
    systemOnlySetup.context.messages = [{ role: 'system', content: '系统背景' }];
    await systemOnlySetup.lifecycle.complete(systemOnlySetup.context, {
      outcome: 'success',
      usage: null,
      outputText: '系统触发回答',
    });
    expect(systemOnlySetup.pushFn).toHaveBeenCalledWith({
      userId: 'u1',
      conversationId: 'conv-1',
      userPrompt: undefined,
      content: '系统触发回答',
    });

    // 超时熔断验证（feishuNotifyTimeoutMs=0 时立即超时熔断且不被 0||5000 覆盖）
    const slowSession = {
      finalize: vi.fn(async () => ({ settled: true, settledUnits: 100 })),
      release: vi.fn(async () => {}),
      outputLimit: 4096,
    } as unknown as QuotaSession;
    const zeroTimeoutLifecycle = new ChatCompletionLifecycle({
      prisma: {
        user: { findUnique: vi.fn(async () => ({ memorySearchEnabled: false })) },
        agentRun: { create: vi.fn(async () => ({ id: 'ar-2' })) },
      },
      detectSensitiveTopic: () => null,
      flushObservability: async () => {},
      pushFeishuOnCompleteFn: () => new Promise(() => {}),
      feishuNotifyTimeoutMs: 0,
    });
    const t0 = Date.now();
    const timeoutRes = await zeroTimeoutLifecycle.complete(
      {
        userId: 'u1',
        requestId: 'req-zero-timeout',
        errorId: 'err-2',
        conversationId: 'conv-1',
        effectiveProvider: 'deepseek',
        modelName: 'deepseek-flash',
        messages: [{ role: 'user', content: '测试零超时' }],
        reservedSession: slowSession,
        notifyFeishuOnComplete: true,
      },
      {
        outcome: 'success',
        usage: null,
        outputText: '超时场景正文',
      }
    );
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(timeoutRes.sideEffects.feishuNotified).toBe(false);

    // 未显式注入 pushFeishuOnCompleteFn 时走默认 feishu-push 模块降级路径（未绑飞书安全返回 false）
    const feishuPushMod = await import('@/app/api/channels/_lib/feishu-push');
    const pushSpy = vi
      .spyOn(feishuPushMod, 'pushWebMessageToFeishu')
      .mockResolvedValueOnce({ ok: false, code: 'FEISHU_NOT_BOUND', error: '未绑定' });
    try {
      const defaultLifecycle = new ChatCompletionLifecycle({
        prisma: {
          user: { findUnique: vi.fn(async () => ({ memorySearchEnabled: false })) },
          agentRun: { create: vi.fn(async () => ({ id: 'ar-3' })) },
        },
        detectSensitiveTopic: () => null,
        flushObservability: async () => {},
      });
      const defRes = await defaultLifecycle.complete(
        {
          userId: 'u1',
          requestId: 'req-default-push',
          errorId: 'err-3',
          conversationId: 'conv-1',
          effectiveProvider: 'deepseek',
          modelName: 'deepseek-flash',
          messages: [{ role: 'user', content: '默认推送' }],
          reservedSession: slowSession,
          notifyFeishuOnComplete: true,
        },
        {
          outcome: 'success',
          usage: null,
          outputText: '默认推送正文',
        }
      );
      expect(pushSpy).toHaveBeenCalledTimes(1);
      expect(defRes.sideEffects.feishuNotified).toBe(false);
    } finally {
      pushSpy.mockRestore();
    }
  });
});
