import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { LifeSummaryCard } from './life-summary-card';
import type { DestinyLifeDimension } from '../types';

afterEach(cleanup);

function dims(levels: Array<'strong' | 'steady' | 'caution'>): DestinyLifeDimension[] {
  const labels = ['事业', '财运', '健康', '感情', '智慧/创造'];
  const keys = ['career', 'wealth', 'health', 'love', 'wisdom'];
  return levels.map((level, i) => ({
    key: keys[i] as DestinyLifeDimension['key'],
    label: labels[i],
    level,
    summary: '示例依据说明保持节奏稳步推进即可。',
  }));
}

describe('LifeSummaryCard 总结标签与亮点一致性（BUG-03）', () => {
  it('有 strong 维度时显示「相对顺手：」标签', () => {
    render(
      <LifeSummaryCard
        lifeDimensions={dims(['strong', 'steady', 'steady', 'steady', 'steady'])}
        lifeDimensionHighlights={{ strength: '你的事业底子较顺，适合主动接有挑战的任务往前推进。', caution: '其他方面保持节奏。' }}
      />
    );
    expect(screen.getByText('相对顺手：')).toBeInTheDocument();
    expect(screen.queryByText('整体节奏：')).not.toBeInTheDocument();
  });

  it('无 strong 但有 caution 时显示中性「整体节奏：」而非绿色「相对顺手：」', () => {
    render(
      <LifeSummaryCard
        lifeDimensions={dims(['caution', 'steady', 'steady', 'caution', 'steady'])}
        lifeDimensionHighlights={{
          strength: '五维里没有特别突出的强项，事业、感情要多留一分心，先把作息和手头的基本盘稳住。',
          caution: '事业、感情方面多留心。',
        }}
      />
    );
    expect(screen.getByText('整体节奏：')).toBeInTheDocument();
    expect(screen.queryByText('相对顺手：')).not.toBeInTheDocument();
    expect(screen.queryByText('五项都偏平稳')).not.toBeInTheDocument();
  });

  it('全平稳（无 strong 无 caution）时也用中性「整体节奏：」', () => {
    render(
      <LifeSummaryCard
        lifeDimensions={dims(['steady', 'steady', 'steady', 'steady', 'steady'])}
        lifeDimensionHighlights={{
          strength: '五项都偏平稳没有特别突出的单项，不用急着补短，先把作息和手头的基本盘稳住就是加分。',
          caution: '五项里没有明显吃力项。',
        }}
      />
    );
    expect(screen.getByText('整体节奏：')).toBeInTheDocument();
    expect(screen.queryByText('相对顺手：')).not.toBeInTheDocument();
  });
});
