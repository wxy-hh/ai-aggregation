/**
 * astrology-workspace.test.tsx —— 星座寰宇工作区三视图分发状态机测试（ADR-0095）
 */

import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useHistoryStore } from '@/stores/history-store';
import { AstrologyWorkspace } from '../astrology-workspace';

vi.mock('./astrology-entry-home', () => ({
  AstrologyEntryHome: () => <div data-testid="stub-entry-home" />,
}));
vi.mock('./astrology-form', () => ({
  AstrologyForm: () => <div data-testid="stub-form" />,
}));
vi.mock('./astrology-ritual', () => ({
  AstrologyRitualResult: () => <div data-testid="stub-ritual-result" />,
}));

describe('AstrologyWorkspace 视图状态机', () => {
  afterEach(() => {
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
    useHistoryStore.setState({ isInitialized: true });
  });

  function setView(step: 'form' | 'result', entryView: 'home' | 'form' | 'loading') {
    useHistoryStore.setState({ isInitialized: true });
    useDestinyWorkspaceStore.setState((s) => ({ astrology: { ...s.astrology, step, entryView } }));
  }

  it('step=form 且 entryView=home 时渲染入口首页', () => {
    setView('form', 'home');
    const { unmount } = render(<AstrologyWorkspace isActive={false} />);
    expect(screen.getByTestId('stub-entry-home')).toBeInTheDocument();
    expect(screen.queryByTestId('stub-form')).toBeNull();
    expect(screen.queryByTestId('stub-ritual-result')).toBeNull();
    unmount();
  });

  it('step=form 且 entryView=form 时渲染两步表单', () => {
    setView('form', 'form');
    const { unmount } = render(<AstrologyWorkspace isActive={false} />);
    expect(screen.getByTestId('stub-form')).toBeInTheDocument();
    expect(screen.queryByTestId('stub-entry-home')).toBeNull();
    expect(screen.queryByTestId('stub-ritual-result')).toBeNull();
    unmount();
  });

  it('step=result 时即使 entryView 为 home/form/loading 也渲染结果树（入口分支不误判）', () => {
    for (const entryView of ['home', 'form', 'loading'] as const) {
      setView('result', entryView);
      const { unmount } = render(<AstrologyWorkspace isActive={false} />);
      expect(screen.getByTestId('stub-ritual-result')).toBeInTheDocument();
      expect(screen.queryByTestId('stub-entry-home')).toBeNull();
      expect(screen.queryByTestId('stub-form')).toBeNull();
      unmount();
    }
  });

  it('step=form 且 entryView=loading 时渲染加载仪式树而不渲染入口或表单', () => {
    setView('form', 'loading');
    const { unmount } = render(<AstrologyWorkspace isActive={false} />);
    expect(screen.getByTestId('stub-ritual-result')).toBeInTheDocument();
    expect(screen.queryByTestId('stub-entry-home')).toBeNull();
    expect(screen.queryByTestId('stub-form')).toBeNull();
    unmount();
  });
});
