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
});
