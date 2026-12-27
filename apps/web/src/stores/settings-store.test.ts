import { describe, it, expect, beforeEach } from 'vitest';
import { useSettingsStore } from './settings-store';

describe('SettingsStore thinkingMode 深度思考模式 (ADR-0016 / 工单 03)', () => {
  beforeEach(() => {
    useSettingsStore.setState({ thinkingModeEnabled: false });
  });

  it('初始状态 thinkingModeEnabled 默认关闭 (false)', () => {
    expect(useSettingsStore.getState().thinkingModeEnabled).toBe(false);
  });

  it('setThinkingMode 能够显式设置思考模式状态', () => {
    useSettingsStore.getState().setThinkingMode(true);
    expect(useSettingsStore.getState().thinkingModeEnabled).toBe(true);

    useSettingsStore.getState().setThinkingMode(false);
    expect(useSettingsStore.getState().thinkingModeEnabled).toBe(false);
  });

  it('toggleThinkingMode 能够翻转思考模式状态', () => {
    useSettingsStore.getState().toggleThinkingMode();
    expect(useSettingsStore.getState().thinkingModeEnabled).toBe(true);

    useSettingsStore.getState().toggleThinkingMode();
    expect(useSettingsStore.getState().thinkingModeEnabled).toBe(false);
  });
});

describe('SettingsStore 页面级强制亮色覆盖（紫微结果页白昼）', () => {
  beforeEach(() => {
    useSettingsStore.setState({ theme: 'dark', resolvedTheme: 'dark', pageLightOverride: false });
    document.documentElement.classList.remove('dark');
  });

  it('无覆盖时暗色主题给 html 加 dark 类', () => {
    useSettingsStore.getState()._applyTheme('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('覆盖为真时暗色主题不加 dark 类（整页按亮色渲染），置假后恢复', () => {
    useSettingsStore.getState().setPageLightOverride(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    // 覆盖期间再次应用暗色（如系统主题变化）仍不加 dark
    useSettingsStore.getState()._applyTheme('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    useSettingsStore.getState().setPageLightOverride(false);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('覆盖不改用户的主题设置本身；亮色主题下覆盖无副作用', () => {
    useSettingsStore.getState().setPageLightOverride(true);
    useSettingsStore.getState()._applyTheme('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(useSettingsStore.getState().resolvedTheme).toBe('dark');
    expect(useSettingsStore.getState().theme).toBe('dark');
    useSettingsStore.setState({ pageLightOverride: false });
  });
});
