import { describe, expect, it, vi } from 'vitest';
import { publishFeishuBindingEvent, readFeishuBindingHealth } from './binding-sync';

describe('binding-sync 心跳读取与事件发布', () => {
  it('校验心跳字段类型：非法类型返回 null，合法心跳准确还原 reason 与状态', async () => {
    const emptyHealth = await readFeishuBindingHealth('b1', {
      publish: vi.fn(),
      get: vi.fn(async () => null),
    });
    expect(emptyHealth).toBeNull();

    const badOnline = await readFeishuBindingHealth('b1', {
      publish: vi.fn(),
      get: vi.fn(async () => JSON.stringify({ online: 'yes', updatedAt: 1000 })),
    });
    expect(badOnline).toBeNull();

    const badUpdatedAt = await readFeishuBindingHealth('b1', {
      publish: vi.fn(),
      get: vi.fn(async () => JSON.stringify({ online: true, updatedAt: '1000' })),
    });
    expect(badUpdatedAt).toBeNull();

    const okNoReason = await readFeishuBindingHealth('b1', {
      publish: vi.fn(),
      get: vi.fn(async () => JSON.stringify({ online: true, updatedAt: 12345 })),
    });
    expect(okNoReason).toEqual({ online: true, reason: null, updatedAt: 12345 });

    const okEmptyReason = await readFeishuBindingHealth('b1', {
      publish: vi.fn(),
      get: vi.fn(async () => JSON.stringify({ online: true, reason: '', updatedAt: 12345 })),
    });
    expect(okEmptyReason).toEqual({ online: true, reason: '', updatedAt: 12345 });

    const okWithReason = await readFeishuBindingHealth('b1', {
      publish: vi.fn(),
      get: vi.fn(async () => JSON.stringify({ online: false, reason: '网络超时', updatedAt: 12346 })),
    });
    expect(okWithReason).toEqual({ online: false, reason: '网络超时', updatedAt: 12346 });
  });

  it('publishFeishuBindingEvent 异常时容错不抛出', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await publishFeishuBindingEvent(
        { action: 'upsert', bindingId: 'b1', userId: 'u1', at: 1 },
        { publish: vi.fn(async () => { throw new Error('redis down'); }), get: vi.fn() }
      );
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
