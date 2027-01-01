import '@testing-library/jest-dom/vitest';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PillarsCard } from './pillars-card';
import type { PartialDestinyReport } from '../types';

vi.mock('@/assets/image/bazi.svg', () => ({ default: { src: '/bazi.svg' } }));

describe('四柱命盘', () => {
  it('缺少排盘依据时仍保留四柱原文和原有展示字形', () => {
    const pillars = [
        { label: '年柱', stem: '辛', branch: '巳', element: 'metal', tooltip: '' },
        { label: '月柱', stem: '癸', branch: '巳', element: 'water', tooltip: '' },
        { label: '日柱', stem: '戊', branch: '寅', element: 'earth', tooltip: '' },
        { label: '时柱', stem: '丁', branch: '巳', element: 'fire', tooltip: '' },
    ] as PartialDestinyReport['pillars'];
    const { container } = render(<PillarsCard pillars={pillars} />);
    expect(container.textContent).toContain('辛');
    const fontNodes = Array.from(container.querySelectorAll('*')).filter((el) => el.className && typeof el.className === 'string' && el.className.includes('font-song'));
    expect(fontNodes.length).toBeGreaterThanOrEqual(8);
  });

  it('按柱名匹配十神和三组藏干，日柱标明日主，点击后仍可展开解读', () => {
    const pillars = [
      { label: '年柱', stem: '庚', branch: '辰', element: 'metal', tooltip: '年柱详解' },
      { label: '月柱', stem: '己', branch: '丑', element: 'earth', tooltip: '月柱详解' },
      { label: '日柱', stem: '丁', branch: '亥', element: 'fire', tooltip: '日柱详解' },
      { label: '时柱', stem: '丙', branch: '午', element: 'fire', tooltip: '时柱详解' },
    ] as const;
    const baziBasis = {
      pillars: [
        { label: '日柱', stemTenGod: '比肩', hiddenStems: [] },
        { label: '年柱', stemTenGod: '正财', sound: '白蜡金', hiddenStems: [
          { stem: '戊', type: 'main', tenGod: '伤官' },
          { stem: '乙', type: 'middle', tenGod: '偏印' },
          { stem: '癸', type: 'residual', tenGod: '七杀' },
        ] },
      ],
    } as PartialDestinyReport['baziBasis'];
    render(<PillarsCard pillars={[...pillars]} baziBasis={baziBasis} />);
    const year = screen.getByRole('button', { name: /年柱/ });
    expect(year).toHaveTextContent(/正财.*戊伤官.*乙偏印.*癸七杀.*白蜡金/);
    expect(screen.getByRole('button', { name: /日柱/ })).toHaveTextContent('日主');
    expect(year.firstElementChild).toHaveClass('hover:bg-blue-50');
    expect(screen.getByText('日主')).toHaveClass('text-indigo-700');
    expect(screen.getByText('正财')).not.toHaveClass('text-indigo-700');
    fireEvent.click(year);
    expect(screen.getByText('年柱详解')).toBeVisible();
  });
});
