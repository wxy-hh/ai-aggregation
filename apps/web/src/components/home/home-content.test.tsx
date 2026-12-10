import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { HomeContent } from './home-content';
import { useHistoryStore } from '@/stores/history-store';
import { useConversationsStore } from '@/stores/conversations-store';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

describe('HomeContent 移动端布局、单一视觉系统与最近创作网格', () => {
  beforeEach(() => {
    useHistoryStore.setState({
      items: [],
      isInitialized: true,
      isLoading: false,
    });
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-home-1',
          title: '移动端适配复盘',
          messages: [{ id: 'm1', role: 'user', content: '整理移动端改版要点' }],
          provider: 'doubao',
          model: 'doubao-seed-evolving',
          createdAt: Date.now() - 60_000,
          updatedAt: Date.now() - 60_000,
        },
      ],
      currentConversationId: 'conv-home-1',
      isLoaded: true,
      mode: 'single',
    });
  });

  it('首页不再渲染三档材质切换器，根节点不携带 data-home-intensity', () => {
    const { container } = render(<HomeContent />);

    // 正向对照：页面主体确实渲染了，否则下面的「不存在」断言会空过成假绿
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.getByTestId('home-feature-grid')).toBeInTheDocument();

    // 反例自证：控件、角色与三个档位文案全部不存在
    expect(screen.queryByTestId('home-intensity-switcher')).toBeNull();
    expect(screen.queryByTestId('home-intensity-thumb')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: '首页材质风格切换' })).toBeNull();
    expect(screen.queryByRole('radio', { name: '饱和参考' })).toBeNull();
    expect(screen.queryByRole('radio', { name: '轻雾克制' })).toBeNull();
    expect(screen.queryByRole('radio', { name: '顶角微融' })).toBeNull();

    // 遗留 localStorage 偏好值不再影响外观：根节点不再携带驱动三档的属性
    expect(container.firstElementChild).not.toHaveAttribute('data-home-intensity');
  });

  it('最近创作 2 列网格卡片不再残留 min-w-[240px] 撑爆类，且非图片卡仅渲染 1 个类型角标', () => {
    render(<HomeContent />);

    const grid = screen.getByTestId('recent-creations-grid');
    expect(grid.innerHTML).not.toContain('min-w-[240px]');
    expect(grid.innerHTML).not.toContain('min-w-[280px]');

    const card = screen.getByTestId('recent-creation-card');
    expect(card.className).toContain('min-w-0');
    const badges = card.querySelectorAll('[data-testid="recent-creation-type-badge"]');
    expect(badges).toHaveLength(1);
    expect(card).toHaveTextContent('继续');
  });
});
