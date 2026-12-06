import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { HomeContent } from './home-content';
import { useHistoryStore } from '@/stores/history-store';
import { useConversationsStore } from '@/stores/conversations-store';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

describe('HomeContent 移动端布局、三档材质滑块与最近创作网格', () => {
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

  it('三档材质切换器使用浅瓷白浮起滑块 + 纯 translateX 合成层位移', () => {
    render(<HomeContent />);

    const thumb = screen.getByTestId('home-intensity-thumb');
    // 默认轻雾克制（index = 1）
    expect(thumb.style.transform).toBe('translateX(100%)');

    fireEvent.click(screen.getByRole('radio', { name: '饱和参考' }));
    expect(thumb.style.transform).toBe('translateX(0%)');

    fireEvent.click(screen.getByRole('radio', { name: '顶角微融' }));
    expect(thumb.style.transform).toBe('translateX(200%)');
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
