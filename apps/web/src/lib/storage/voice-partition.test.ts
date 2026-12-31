import 'fake-indexeddb/auto';

/**
 * voice-partition.test.ts —— 语音记录 AudioHistoryDB 按账号分区隔离（工单 06）
 *
 * 覆盖：
 * 1. 第一个认领账号初始化后读写落在基础库 AudioHistoryDB；
 * 2. 换到非认领账号（模拟新页面模块重置）后读写落在分区库，读不到也写不进基础库；
 * 3. 归属未绑定时调用 initializeService 等待归属绑定，超时绝不打开基础库 AudioHistoryDB。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import {
  LOCAL_DATA_OWNER_CLAIM_KEY,
  getBoundLocalDataOwner,
  unbindLocalDataOwner,
} from './local-data-owner';
import type { IndexedDBStorage } from './indexeddb-storage';

const BASE_DB_NAME = 'AudioHistoryDB';
let seq = 0;
const nextUserId = (prefix: string) => `${prefix}-${Date.now()}-${++seq}`;

/** 用原生 IndexedDB 查询指定库 audioHistory 表里的记录文件名列表（独立事实源，不经被测适配器） */
async function readRawFileNames(dbName: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('audioHistory')) {
        db.close();
        resolve([]);
        return;
      }
      const tx = db.transaction('audioHistory', 'readonly');
      const getAll = tx.objectStore('audioHistory').getAll();
      getAll.onsuccess = () => {
        const names = (getAll.result as Array<{ fileName: string }>).map((i) => i.fileName);
        db.close();
        resolve(names.sort());
      };
      getAll.onerror = () => {
        db.close();
        reject(getAll.error);
      };
    };
  });
}

async function listDatabaseNames(): Promise<string[]> {
  if (typeof indexedDB.databases !== 'function') return [];
  const dbs = await indexedDB.databases();
  return dbs.map((d) => d.name ?? '');
}

async function importFreshAudioStore() {
  vi.resetModules();
  const ownerModule = await import('./local-data-owner');
  // 清理上一轮绑定（若存在），再加载全新 store 实例模拟新页面生命周期
  unbindLocalDataOwner();
  ownerModule.unbindLocalDataOwner();
  const { useAudioHistoryStore } = await import('@/stores/audio-history-store');
  return { useAudioHistoryStore, ownerModule };
}

describe('语音记录 AudioHistoryDB 按账号分区', () => {
  beforeEach(() => {
    localStorage.clear();
    unbindLocalDataOwner();
    // 打桩 Audio 元数据回调立即触发，避免 getAudioDuration 等待 5 秒超时
    vi.spyOn(HTMLMediaElement.prototype, 'src', 'set').mockImplementation(function (
      this: HTMLMediaElement
    ) {
      queueMicrotask(() => this.onloadedmetadata?.(new Event('loadedmetadata')));
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'duration', {
      configurable: true,
      get: () => 1,
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    unbindLocalDataOwner();
  });

  it('归属未知时 initializeService 不读基础库；认领账号初始化写入 AudioHistoryDB，非认领账号写入分区库', async () => {
    // 先在基础库预置 A 的历史录音（模拟存量数据）
    const seedDb = new Dexie(BASE_DB_NAME);
    seedDb.version(2).stores({
      audioHistory: '++id, fileName, uploadTime, processingStatus, tags, title, createdAt',
    });
    await seedDb.table('audioHistory').add({
      fileName: 'seed-a.wav',
      fileSize: 10,
      fileMimeType: 'audio/wav',
      uploadTime: new Date(),
      processingStatus: 'completed',
      tags: [],
      title: 'A 的存量录音',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    seedDb.close();

    // 归属 A：先延迟绑定模拟 OrchestratorEffect 晚于子组件 effect，initializeService 应等待归属
    const userA = nextUserId('voice-a');
    const pageA = await importFreshAudioStore();
    const initA = pageA.useAudioHistoryStore.getState().initializeService();
    await new Promise((r) => setTimeout(r, 20));
    expect(pageA.useAudioHistoryStore.getState().isInitialized).toBe(false);

    pageA.ownerModule.bindLocalDataOwner(userA);
    await initA;

    expect(pageA.useAudioHistoryStore.getState().isInitialized).toBe(true);
    expect(pageA.useAudioHistoryStore.getState().error).toBeNull();
    const serviceA = pageA.useAudioHistoryStore.getState().service!;
    const storageA = serviceA.getStorageAdapter() as IndexedDBStorage;
    expect(storageA.getDbName()).toBe(BASE_DB_NAME);
    await pageA.useAudioHistoryStore.getState().loadItems();
    expect(
      pageA.useAudioHistoryStore.getState().items.map((i) => i.fileName)
    ).toEqual(['seed-a.wav']);

    // A 写入一条新记录，落进基础库
    await storageA.create({
      fileName: 'a-new.wav',
      fileSize: 100,
      fileMimeType: 'audio/wav',
      uploadTime: new Date(),
      processingStatus: 'completed',
      tags: [],
      title: 'A 新录的音频',
      duration: 1,
    });
    expect(await readRawFileNames(BASE_DB_NAME)).toEqual(['a-new.wav', 'seed-a.wav']);

    // 归属 B（非认领账号）的新页面：不能看到 A 的任何记录，写入只进分区库
    localStorage.setItem(LOCAL_DATA_OWNER_CLAIM_KEY, userA);
    const userB = nextUserId('voice-b');
    const pageB = await importFreshAudioStore();
    localStorage.setItem(LOCAL_DATA_OWNER_CLAIM_KEY, userA);
    expect(pageB.ownerModule.bindLocalDataOwner(userB)).toBe('bound');
    await pageB.useAudioHistoryStore.getState().initializeService();

    expect(pageB.useAudioHistoryStore.getState().isInitialized).toBe(true);
    const serviceB = pageB.useAudioHistoryStore.getState().service!;
    const storageB = serviceB.getStorageAdapter() as IndexedDBStorage;
    const bDbName = pageB.ownerModule.resolvePartitionName(BASE_DB_NAME, userB);
    expect(bDbName).toBe(`AudioHistoryDB--u:${userB}`);
    expect(storageB.getDbName()).toBe(bDbName);
    await pageB.useAudioHistoryStore.getState().loadItems();
    expect(pageB.useAudioHistoryStore.getState().items).toEqual([]);

    await storageB.create({
      fileName: 'b-only.wav',
      fileSize: 200,
      fileMimeType: 'audio/wav',
      uploadTime: new Date(),
      processingStatus: 'completed',
      tags: [],
      title: 'B 自己的录音',
      duration: 2,
    });

    expect(await readRawFileNames(bDbName)).toEqual(['b-only.wav']);
    expect(await readRawFileNames(BASE_DB_NAME)).toEqual(['a-new.wav', 'seed-a.wav']);

    // 换回归属 A 的新页面：仍能看到 A 的两条记录，看不到 B 的
    localStorage.setItem(LOCAL_DATA_OWNER_CLAIM_KEY, userA);
    const pageA2 = await importFreshAudioStore();
    localStorage.setItem(LOCAL_DATA_OWNER_CLAIM_KEY, userA);
    pageA2.ownerModule.bindLocalDataOwner(userA);
    await pageA2.useAudioHistoryStore.getState().initializeService();
    await pageA2.useAudioHistoryStore.getState().loadItems();
    const aItems = pageA2.useAudioHistoryStore.getState().items;
    expect(aItems.map((i) => i.fileName).sort()).toEqual(['a-new.wav', 'seed-a.wav']);
  });

  it('归属始终未绑定时 initializeService 超时安全失败，不创建任何 IndexedDB 库、不读基础库', async () => {
    const dbNamesBefore = await listDatabaseNames();
    const page = await importFreshAudioStore();
    unbindLocalDataOwner();
    expect(getBoundLocalDataOwner()).toBeNull();

    vi.useFakeTimers();
    const initPromise = page.useAudioHistoryStore.getState().initializeService();
    await vi.advanceTimersByTimeAsync(5100);
    await initPromise;
    vi.useRealTimers();

    expect(page.useAudioHistoryStore.getState().isInitialized).toBe(false);
    expect(page.useAudioHistoryStore.getState().service).toBeNull();
    expect(page.useAudioHistoryStore.getState().error).toBeTruthy();
    expect(getBoundLocalDataOwner()).toBeNull();
    expect((await listDatabaseNames()).sort()).toEqual(dbNamesBefore.sort());
  });
});
