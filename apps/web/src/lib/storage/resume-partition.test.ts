import 'fake-indexeddb/auto';

/**
 * resume-partition.test.ts —— 简历草稿 resume-editor:v1 按账号分区隔离（工单 06）
 *
 * 覆盖：
 * 1. 归属未绑定时 store 不自动水合、不读也不写裸 resume-editor:v1；自动保存不落盘；
 * 2. 认领账号 A 水合后恢复预置在 resume-editor:v1 的「张三」；
 * 3. 非认领账号 B 水合后看不到「张三」，B 编辑并自动保存只写自己的分区键；
 * 4. 换回 A 后重新水合仍恢复「张三」，A 的数据从未被 B 污染。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, cleanup, act } from '@testing-library/react';

const BASE_KEY = 'resume-editor:v1';
let seq = 0;
const nextUserId = (prefix: string) => `${prefix}-${Date.now()}-${++seq}`;

function buildPersistedResume(name: string, phone: string, email = '') {
  return JSON.stringify({
    state: {
      doc: {
        schemaVersion: 'v1',
        templateId: 'classic',
        personalInfo: {
          name,
          title: '',
          email,
          phone,
          location: '',
          education: '',
          major: '',
          politicalStatus: '',
          currentStatus: '',
          summary: '',
        },
        workExperiences: [],
        educations: [],
        projects: [],
        skills: [],
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      lastSavedAt: '2026-01-01T00:00:00.000Z',
    },
    version: 0,
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function importFreshResumeWorld() {
  vi.resetModules();
  const { unbindLocalDataOwner } = await import('./local-data-owner');
  unbindLocalDataOwner();
  const ownerModule = await import('./local-data-owner');
  const { useResumeEditorStore } = await import('@/stores/resume-editor-store');
  const { hydrateScopedStoresForUser } = await import('./hydrate-scoped-stores');
  const { useAutoSave } = await import('@/hooks/use-auto-save');
  return {
    useResumeEditorStore,
    hydrateScopedStoresForUser,
    useAutoSave,
    ownerModule,
  };
}

describe('简历草稿按账号分区隔离', () => {
  beforeEach(() => {
    localStorage.clear();
    cleanup();
  });

  afterEach(() => {
    cleanup();
  });

  it('归属未绑定时模块加载不读裸键、写入不落盘；A 认领读张三，B 独立分区且自动保存只写 B 键，换回 A 仍为张三', async () => {
    const aKey = BASE_KEY;
    const aPayload = buildPersistedResume('张三', '13800000000');
    localStorage.setItem(aKey, aPayload);

    // 1) 归属未绑定：import store 后不能自动水合读取「张三」，也不能写盘覆盖
    const worldA = await importFreshResumeWorld();
    expect(worldA.useResumeEditorStore.persist.hasHydrated()).toBe(false);
    expect(worldA.useResumeEditorStore.getState().doc.personalInfo.name).toBe('');

    // 未绑定时渲染 useAutoSave 并手动触发保存：不得写裸键，不得抛未捕获异常
    const autoSaveUnbound = renderHook(() => worldA.useAutoSave({ debounceMs: 20 }));
    await act(async () => {
      autoSaveUnbound.result.current.triggerSave();
      await sleep(350);
    });
    expect(localStorage.getItem(aKey)).toBe(aPayload);
    expect(localStorage.getItem('resume-editor:v1--u:null')).toBeNull();
    autoSaveUnbound.unmount();

    worldA.useResumeEditorStore.getState().updateField('personalInfo.name', '未归属临时名');
    await sleep(20);
    expect(localStorage.getItem(aKey)).toBe(aPayload);

    // 2) 绑定 A（第一个绑定者成为认领账号）：水合后恢复张三
    const userA = nextUserId('resume-a');
    const hydratedA = await worldA.hydrateScopedStoresForUser(userA);
    expect(hydratedA).toBe(true);
    expect(worldA.ownerModule.isClaimedLocalDataOwner(userA)).toBe(true);
    expect(worldA.useResumeEditorStore.getState().doc.personalInfo.name).toBe('张三');
    expect(worldA.useResumeEditorStore.getState().doc.personalInfo.phone).toBe('13800000000');
    expect(localStorage.getItem(aKey)).toBe(aPayload);

    // 3) 模拟换到非认领账号 B 的新页面（模块重置 + localStorage 认领标记仍为 A）
    localStorage.setItem('ai-local-data-owner-v1', userA);
    const worldB = await importFreshResumeWorld();
    localStorage.setItem('ai-local-data-owner-v1', userA);
    expect(worldB.useResumeEditorStore.getState().doc.personalInfo.name).toBe('');

    const userB = nextUserId('resume-b');
    const bKey = `resume-editor:v1--u:${userB}`;
    const hydratedB = await worldB.hydrateScopedStoresForUser(userB);
    expect(hydratedB).toBe(true);
    expect(worldB.ownerModule.isClaimedLocalDataOwner(userB)).toBe(false);
    expect(worldB.useResumeEditorStore.getState().doc.personalInfo.name).toBe('');

    // B 编辑姓名、电话并触发自动保存
    const autoSaveB = renderHook(() => worldB.useAutoSave({ debounceMs: 30 }));
    act(() => {
      worldB.useResumeEditorStore.getState().updateField('personalInfo.name', '李四');
      worldB.useResumeEditorStore.getState().updateField('personalInfo.phone', '13911112222');
    });
    await act(async () => {
      await sleep(600);
    });

    // B 的分区键包含李四，A 的裸 resume-editor:v1 原封不动仍是张三
    const rawB = localStorage.getItem(bKey);
    expect(rawB).toBeTruthy();
    expect(rawB!).toContain('李四');
    expect(rawB!).toContain('13911112222');
    expect(localStorage.getItem(aKey)).toBe(aPayload);
    expect(worldB.useResumeEditorStore.getState().saveStatus).not.toBe('error');
    autoSaveB.unmount();

    // 4) 再切回归属 A 的新页面：重新水合后仍是张三而非李四
    localStorage.setItem('ai-local-data-owner-v1', userA);
    const worldA2 = await importFreshResumeWorld();
    localStorage.setItem('ai-local-data-owner-v1', userA);
    expect(worldA2.hydrateScopedStoresForUser).toBeDefined();
    const hydratedA2 = await worldA2.hydrateScopedStoresForUser(userA);
    expect(hydratedA2).toBe(true);
    expect(worldA2.useResumeEditorStore.getState().doc.personalInfo.name).toBe('张三');
    expect(worldA2.useResumeEditorStore.getState().doc.personalInfo.phone).toBe('13800000000');
    expect(localStorage.getItem(aKey)).toBe(aPayload);
  }, 20000);
});
