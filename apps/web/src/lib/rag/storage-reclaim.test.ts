/**
 * 对象存储安全回收辅助模块单元测试 (storage-reclaim.test.ts)
 */
import { describe, expect, it, vi } from 'vitest';
import {
  reclaimDocumentStorageAssets,
  drainPendingReclaimTasksSafe,
} from './storage-reclaim';

describe('storage-reclaim 对象存储安全回收', () => {
  it('reclaimDocumentStorageAssets 汇总源资产、衍生正文与配图并降级记录单键失败', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const storageDelete = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('磁盘繁忙'))
      .mockResolvedValueOnce(undefined);

    const res = await reclaimDocumentStorageAssets(
      [
        {
          userId: 'user_1',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_1/v1/report.docx',
          metadata: {
            storedAssetKeys: ['docs/user_1/doc_1/v1/assets/img.png'],
          },
        },
      ],
      {
        logTag: 'test-reclaim',
        getStorage: () => ({ delete: storageDelete }),
      }
    );

    expect(res.keysCount).toBe(3);
    expect(res.reclaimedObjects).toBe(2);
    expect(res.residualObjects).toBe(1);
    consoleError.mockRestore();
  });

  it('drainPendingReclaimTasksSafe 委托 drainStorageReclaimTasks 并返回回收/跳过/残留统计', async () => {
    const drainFn = vi.fn(async () => ({
      scanned: 3,
      reclaimed: 2,
      skippedReferenced: 1,
      failed: 0,
      exhausted: 0,
    }));
    const storageDelete = vi.fn(async () => {});

    const res = await drainPendingReclaimTasksSafe({
      userId: 'user_1',
      taskIds: ['t1', 't2', 't3'],
      logTag: 'test-drain',
      getStorage: () => ({ delete: storageDelete }),
      drainFn,
    });

    expect(drainFn).toHaveBeenCalledTimes(1);
    expect(res).toEqual({
      scanned: 3,
      reclaimedObjects: 2,
      skippedReferenced: 1,
      residualObjects: 0,
      exhausted: 0,
    });
  });

  it('drainPendingReclaimTasksSafe 在存储初始化失败时降级返回残留数而不抛异常', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const drainFn = vi.fn();

    const res = await drainPendingReclaimTasksSafe({
      userId: 'user_1',
      taskIds: ['t1', 't2'],
      logTag: 'test-drain-init-fail',
      getStorage: () => {
        throw new Error('缺少对象存储配置');
      },
      drainFn,
    });

    expect(drainFn).not.toHaveBeenCalled();
    expect(res).toEqual({
      scanned: 2,
      reclaimedObjects: 0,
      skippedReferenced: 0,
      residualObjects: 2,
      exhausted: 0,
    });
    consoleError.mockRestore();
  });

  it('drainPendingReclaimTasksSafe 在缺失 logTag、存储对象无效及部分回收失败时行为准确', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const drainFn = vi.fn(async () => ({
      scanned: 1,
      reclaimed: 0,
      skippedReferenced: 0,
      failed: 0,
      exhausted: 0,
    }));

    // failed === 0 时不应打印失败错误日志
    await drainPendingReclaimTasksSafe({
      taskIds: ['t1'],
      getStorage: () => ({ delete: vi.fn(async () => {}) }),
      drainFn,
    });
    expect(consoleError).not.toHaveBeenCalled();

    // 不传 logTag 且初始化失败时应使用默认标签 storage-reclaim
    await drainPendingReclaimTasksSafe({
      taskIds: ['t1'],
      getStorage: () => {
        throw new Error('初始化失败');
      },
      drainFn,
    });
    expect(String(consoleError.mock.calls[0]?.[0])).toContain('[storage-reclaim]');

    // storage 为空或缺少 delete 方法时直接降级返回
    const nullRes = await drainPendingReclaimTasksSafe({
      taskIds: ['t1', 't2'],
      getStorage: () => null as unknown as { delete: (key: string) => Promise<void> },
      drainFn,
    });
    expect(nullRes.residualObjects).toBe(2);
    const noDeleteRes = await drainPendingReclaimTasksSafe({
      taskIds: ['t1'],
      getStorage: () => ({}) as unknown as { delete: (key: string) => Promise<void> },
      drainFn,
    });
    expect(noDeleteRes.residualObjects).toBe(1);

    // failed > 0 时必须记录错误日志
    consoleError.mockClear();
    await drainPendingReclaimTasksSafe({
      taskIds: ['t1'],
      logTag: 'partial-fail',
      getStorage: () => ({ delete: vi.fn(async () => {}) }),
      drainFn: async () => ({
        scanned: 1,
        reclaimed: 0,
        skippedReferenced: 0,
        failed: 1,
        exhausted: 0,
      }),
    });
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(String(consoleError.mock.calls[0]?.[0])).toContain('[partial-fail]');
    consoleError.mockRestore();
  });
});
