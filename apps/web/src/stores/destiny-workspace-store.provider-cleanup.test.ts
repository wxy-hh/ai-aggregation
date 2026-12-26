import { describe, expect, it, vi } from 'vitest';

describe('模型选择持久化清理（ADR-0090）', () => {
  it('模块加载时移除浏览器残留的 destiny-provider 键', async () => {
    window.localStorage.setItem('destiny-provider', JSON.stringify({ state: { provider: 'doubao' }, version: 0 }));
    expect(window.localStorage.getItem('destiny-provider')).not.toBeNull();

    vi.resetModules();
    const mod = await import('./destiny-workspace-store');
    expect(window.localStorage.getItem('destiny-provider')).toBeNull();
    expect('provider' in mod.useDestinyWorkspaceStore.getState()).toBe(false);
  });
});
