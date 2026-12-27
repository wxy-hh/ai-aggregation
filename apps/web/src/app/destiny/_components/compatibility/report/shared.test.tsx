import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DimensionGrid, FrictionsList, UsefulReferenceCard } from './shared';
import type { CompatibilityChartFacts } from '../types';

describe('shared 合盘共用展示组件（三档徽章 / 用神参考 / 摩擦三段）', () => {
  afterEach(cleanup);

  it('DimensionGrid 三档徽章文案与配色分别对应 strong/steady/caution，无数字分数', () => {
    render(
      <DimensionGrid
        dimensions={[
          { key: 'expression', label: '情感表达', level: 'strong', note: '心里话愿意说' },
          { key: 'pace', label: '沟通节奏', level: 'steady', note: '节奏有快慢' },
          { key: 'intimacy', label: '亲密需求', level: 'caution', note: '多表达需要' },
        ]}
      />
    );
    expect(screen.getByTestId('dim-level-expression')).toHaveTextContent('较强');
    expect(screen.getByTestId('dim-level-pace')).toHaveTextContent('平稳');
    expect(screen.getByTestId('dim-level-intimacy')).toHaveTextContent('需留意');
    expect(screen.getByTestId('dim-level-expression').className).toContain('emerald');
    expect(screen.getByTestId('dim-level-pace').className).toContain('blue');
    expect(screen.getByTestId('dim-level-intimacy').className).toContain('amber');
    expect(screen.queryByText('80')).not.toBeInTheDocument();
  });

  it('DimensionGrid 对三类 level 逐一单独渲染（不并列掩盖错配）', () => {
    for (const [level, zh] of [['strong', '较强'], ['steady', '平稳'], ['caution', '需留意']] as const) {
      const { unmount } = render(<DimensionGrid dimensions={[{ key: 'x1', label: '测试维', level, note: '说明' }]} />);
      expect(screen.getByTestId('dim-level-x1')).toHaveTextContent(zh);
      unmount();
    }
  });

  it('FrictionsList 展示触发场景、惯性反应、可做动作三段，why 展开收起可用', () => {
    const onToggleWhy = vi.fn();
    render(
      <FrictionsList
        frictions={[
          { trigger: '回消息慢', reaction: '一方追问一方沉默', action: '约定回话时间', why: '节奏差异原因' },
          { trigger: '家务分配', reaction: '各自心里记账', action: '写清主责人' },
        ]}
        whyOpen="fric-0"
        onToggleWhy={onToggleWhy}
      />
    );
    expect(screen.getByText('一方追问一方沉默')).toBeInTheDocument();
    expect(screen.getByText(/约定回话时间/)).toBeInTheDocument();
    expect(screen.getByText('节奏差异原因')).toBeInTheDocument();
    // 奇偶项图标色板交替精确断言（杀 i % 2 === 0 变异）
    const items = screen.getAllByText('触发场景').map((el) => el.closest('li')!);
    expect(items[0].querySelector('svg.lucide-message-circle')).not.toBeNull();
    expect(items[0].querySelector('svg.lucide-heart')).toBeNull();
    expect(items[1].querySelector('svg.lucide-heart')).not.toBeNull();
    expect(items[1].querySelector('svg.lucide-message-circle')).toBeNull();
    expect(items[0].querySelector('.bg-blue-500\\/10')).not.toBeNull();
    expect(items[1].querySelector('.bg-rose-500\\/10')).not.toBeNull();
    const whyBtn = screen.getByRole('button', { name: '为什么' });
    fireEvent.click(whyBtn);
    expect(onToggleWhy).toHaveBeenCalledWith('fric-0');
  });

  it('UsefulReferenceCard 只有一方有 analysis 时也照常渲染，双方都没有时不渲染', () => {
    const facts = {
      self: { name: '明轩', analysis: { strength: '身偏弱', useful: '水', method: '调候', structure: '七杀格' }, pillars: [{ name: '乙卯' }] },
      partner: { name: '晚晴', pillars: [{ name: '壬申' }] },
    } as unknown as CompatibilityChartFacts;
    const { unmount } = render(<UsefulReferenceCard facts={facts} />);
    expect(screen.getByTestId('compat-useful-card')).toBeInTheDocument();
    expect(screen.getByTestId('compat-useful-card').textContent).toContain('水');
    unmount();

    const emptyFacts = {
      self: { name: '明轩', pillars: [] },
      partner: { name: '晚晴', pillars: [] },
    } as unknown as CompatibilityChartFacts;
    const { container } = render(<UsefulReferenceCard facts={emptyFacts} />);
    expect(container).toBeEmptyDOMElement();
  });
});
