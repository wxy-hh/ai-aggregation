import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { usePageEffectiveTheme } from './use-page-effective-theme';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useZiweiThemeStore } from '@/stores/ziwei-theme-store';
import { useSettingsStore } from '@/stores/settings-store';


describe('usePageEffectiveTheme 外层框架跟随页面有效主题（D5）', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/destiny?tab=ziwei');
    useDestinyWorkspaceStore.setState({ activeModule: 'ziwei' });
    useDestinyWorkspaceStore.setState((s) => ({ ziwei: { ...s.ziwei, step: 'result' } }));
    useZiweiThemeStore.setState({ pref: null });
    useSettingsStore.setState({ resolvedTheme: 'light' });
  });

  afterEach(() => {
    useDestinyWorkspaceStore.setState({ activeModule: null });
    useZiweiThemeStore.setState({ pref: null });
  });

  it('非命理页路由返回 null（即使紫微 store 处于结果步）', () => {
    window.history.replaceState({}, '', '/history');
    expect(renderHook(() => usePageEffectiveTheme()).result.current).toBe(null);
  });

  it('紫微处于结果步但当前激活学科是八字时返回 null（外层恢复全局）', () => {
    useDestinyWorkspaceStore.setState({ activeModule: 'bazi' });
    expect(renderHook(() => usePageEffectiveTheme()).result.current).toBe(null);
  });

  it('紫微仍在表单步时返回 null', () => {
    useDestinyWorkspaceStore.setState((s) => ({ ziwei: { ...s.ziwei, step: 'form' } }));
    expect(renderHook(() => usePageEffectiveTheme()).result.current).toBe(null);
  });

  it('结果步手动选夜幕后，全局亮色下也返回 night；手动选白昼后，全局暗色下返回 day', () => {
    useZiweiThemeStore.setState({ pref: 'night' });
    expect(renderHook(() => usePageEffectiveTheme()).result.current).toBe('night');

    useSettingsStore.setState({ resolvedTheme: 'dark' });
    useZiweiThemeStore.setState({ pref: 'day' });
    expect(renderHook(() => usePageEffectiveTheme()).result.current).toBe('day');
  });

  it('未手动指定（pref=null）时跟随全局解析主题；store 未同步模块时用 URL ?tab= 兜底', () => {
    useZiweiThemeStore.setState({ pref: null });
    useSettingsStore.setState({ resolvedTheme: 'dark' });
    expect(renderHook(() => usePageEffectiveTheme()).result.current).toBe('night');

    useDestinyWorkspaceStore.setState({ activeModule: null });
    expect(renderHook(() => usePageEffectiveTheme()).result.current).toBe('night');
    window.history.replaceState({}, '', '/destiny?tab=bazi');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(renderHook(() => usePageEffectiveTheme()).result.current).toBe(null);
  });
});
