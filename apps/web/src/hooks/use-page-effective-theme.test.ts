import { createElement, useInsertionEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, renderHook } from '@testing-library/react';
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

  it('回归：Next.js 在 useInsertionEffect 内调用 pushState 时，本 hook 不得在插入阶段同步 setState', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      function Consumer() {
        usePageEffectiveTheme();
        return null;
      }
      // 复刻 Next.js HistoryUpdater：在 useInsertionEffect 中调用 window.history.pushState
      function HistoryUpdaterLike({ href }: { href: string }) {
        useInsertionEffect(() => {
          window.history.pushState({ __NA: true }, '', href);
        }, [href]);
        return null;
      }
      const tree = (href: string) =>
        createElement('div', null, createElement(Consumer), createElement(HistoryUpdaterLike, { href }));

      const { rerender, unmount } = render(tree('/destiny?tab=ziwei'));
      // 模拟挂载完成后发生客户端路由跳转（appRouterState 变化 → HistoryUpdater 的 insertion effect 重跑）
      rerender(tree('/destiny?tab=bazi'));
      unmount();

      const insertionErrors = errorSpy.mock.calls.filter((args) =>
        String(args[0]).includes('useInsertionEffect must not schedule updates'),
      );
      expect(insertionErrors).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('useDestinyChromeNight 紫微与星座共用外层框架入夜判定（F-3 收口）', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/destiny?tab=astrology');
    useDestinyWorkspaceStore.setState({ activeModule: 'astrology' });
    useDestinyWorkspaceStore.setState((s) => ({ astrology: { ...s.astrology, step: 'result', entryView: 'form', error: null } }));
    useSettingsStore.setState({ resolvedTheme: 'light' });
    useZiweiThemeStore.setState({ pref: null });
  });

  afterEach(async () => {
    const { useAstrologyNightThemeStore } = await import('@/stores/astrology-night-theme-store');
    useAstrologyNightThemeStore.setState({ pref: null });
    useDestinyWorkspaceStore.setState({ activeModule: null });
    useSettingsStore.setState({ resolvedTheme: 'light' });
  });

  it('星座结果步全局亮且未手动夜幕时 chrome 不入夜，手动夜幕时 chrome 入夜', async () => {
    const { useDestinyChromeNight } = await import('./use-page-effective-theme');
    const { useAstrologyNightThemeStore } = await import('@/stores/astrology-night-theme-store');
    expect(renderHook(() => useDestinyChromeNight()).result.current).toBe(false);

    useAstrologyNightThemeStore.setState({ pref: 'night' });
    expect(renderHook(() => useDestinyChromeNight()).result.current).toBe(true);

    useAstrologyNightThemeStore.setState({ pref: 'day' });
    expect(renderHook(() => useDestinyChromeNight()).result.current).toBe(false);
  });

  it('星座遵循全局暗下恒夜幕契约：全局 dark 即使用户 pref=day chrome 也入夜', async () => {
    const { useDestinyChromeNight } = await import('./use-page-effective-theme');
    const { useAstrologyNightThemeStore } = await import('@/stores/astrology-night-theme-store');
    useSettingsStore.setState({ resolvedTheme: 'dark' });
    useAstrologyNightThemeStore.setState({ pref: 'day' });
    expect(renderHook(() => useDestinyChromeNight()).result.current).toBe(true);
  });

  it('星座处于表单步（非结果、非带错误的 loading）时 chrome 不入夜；紫微切至白昼时 chrome 也不入夜', async () => {
    const { useDestinyChromeNight } = await import('./use-page-effective-theme');
    const { useAstrologyNightThemeStore } = await import('@/stores/astrology-night-theme-store');
    useSettingsStore.setState({ resolvedTheme: 'dark' });
    useAstrologyNightThemeStore.setState({ pref: 'night' });
    useDestinyWorkspaceStore.setState((s) => ({ astrology: { ...s.astrology, step: 'form', entryView: 'form' } }));
    expect(renderHook(() => useDestinyChromeNight()).result.current).toBe(false);

    useDestinyWorkspaceStore.setState((s) => ({ astrology: { ...s.astrology, step: 'form', entryView: 'loading', error: '网络异常' } }));
    expect(renderHook(() => useDestinyChromeNight()).result.current).toBe(true);

    window.history.replaceState({}, '', '/destiny?tab=ziwei');
    useDestinyWorkspaceStore.setState((s) => ({
      activeModule: 'ziwei',
      ziwei: { ...s.ziwei, step: 'result' },
    }));
    useZiweiThemeStore.setState({ pref: 'day' });
    expect(renderHook(() => useDestinyChromeNight()).result.current).toBe(false);
  });
});

it('星座 result 步（entryView 非 loading、error 为 null）且全局暗色时 chrome 入夜（验证 step===result 的 || 左支独立成立）', async () => {
  const { useDestinyChromeNight } = await import('./use-page-effective-theme');
  window.history.replaceState({}, '', '/destiny?tab=astrology');
  useDestinyWorkspaceStore.setState({ activeModule: 'astrology' });
  useDestinyWorkspaceStore.setState((s) => ({ astrology: { ...s.astrology, step: 'result', entryView: 'form', error: null } }));
  useSettingsStore.setState({ resolvedTheme: 'dark' });
  expect(renderHook(() => useDestinyChromeNight()).result.current).toBe(true);
});

it('星座 step=form、entryView=form 但 error 非空（表单内残留上次失败提示）时不入夜（验证 loading && Boolean(error) 必须双真）', async () => {
  const { useDestinyChromeNight } = await import('./use-page-effective-theme');
  window.history.replaceState({}, '', '/destiny?tab=astrology');
  useDestinyWorkspaceStore.setState({ activeModule: 'astrology' });
  useDestinyWorkspaceStore.setState((s) => ({ astrology: { ...s.astrology, step: 'form', entryView: 'form', error: '上次排盘超时' } }));
  useSettingsStore.setState({ resolvedTheme: 'dark' });
  expect(renderHook(() => useDestinyChromeNight()).result.current).toBe(false);
});
