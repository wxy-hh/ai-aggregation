import '@testing-library/jest-dom/vitest';
import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PillarsCard } from './pillars-card';
import type { PartialDestinyReport } from '../types';

vi.mock('@/assets/image/bazi.svg', () => ({ default: { src: '/bazi.svg' } }));

describe('PillarsCard 干支宋体碑帖感（UI 报告 1.3）', () => {
  it('天干与地支大字带 font-song 宋体类与干支原文', () => {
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
});
