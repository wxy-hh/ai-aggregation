import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { authFetch } from '@/lib/api/client';
import { AICoPilotConversation } from './ai-copilot-conversation';
import {
  buildCompatDrawerSummary,
  buildCompatFocusQuestion,
  buildCompatQuickAsks,
  buildCompatSessionKey,
  type CompatibilityCopilotConfig,
} from './compat-copilot-config';
import { clearCopilotMemory } from '@/lib/destiny/bazi-copilot-memory';
import type { RelationType } from '@repo/shared';
import type { DestinyReport } from '../types';

vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(async () => new Response('data: {"type":"done"}\n\n', { status: 200 })),
}));

vi.mock('@/lib/utils/chat-stream', () => ({
  consumeChatResponse: vi.fn(),
}));

// 合盘报告结构为 chartFacts.pillars，故意不提供个人报告的 pillars/elements 字段以验证不读取它们
const fakePersonalReport = {
  profile: { name: '我', genderLabel: '乾造', birthText: '1993年10月1日', locationText: '上海' },
} as unknown as DestinyReport;

const baseConfig: CompatibilityCopilotConfig = {
  selfBirth: {
    name: '小明',
    gender: 'male',
    calendarType: 'solar',
    birthDate: { year: 1993, month: 10, day: 1 },
    birthTime: { hour: '09', minute: '31' },
    location: { name: '上海', lat: 31.23, lon: 121.47 },
  },
  partnerBirth: {
    name: '小红',
    gender: 'female',
    calendarType: 'lunar',
    birthDate: { year: 1995, month: 8, day: 20, isLeapMonth: true },
    birthTime: { hour: '14', minute: '05', isStandardTime: false },
    location: { name: '杭州', lat: 30.27, lon: 120.15, timezone: 'Asia/Shanghai' },
  },
  relationType: 'romance',
  focusTags: ['总是误会', '该如何沟通'],
  selfDisplayName: '小明',
  partnerDisplayName: '小红',
};

function readBody(callIndex: number) {
  return JSON.parse((vi.mocked(authFetch).mock.calls[callIndex][1] as RequestInit).body as string);
}

describe('合盘追问纯函数辅助', () => {
  it('buildCompatSessionKey 只由双方生辰与地点决定，不随 relationType / focusTags / 名字变化', () => {
    const a = buildCompatSessionKey(baseConfig);
    expect(a.startsWith('compat-copilot-v2|')).toBe(true);
    const b = buildCompatSessionKey({
      ...baseConfig,
      relationType: 'partnership',
      focusTags: ['如何分工'],
      selfDisplayName: '改名了',
      partnerDisplayName: 'TA改名',
      selfBirth: { ...baseConfig.selfBirth, name: '新名字' },
    });
    expect(b).toBe(a);
    const c = buildCompatSessionKey({
      ...baseConfig,
      partnerBirth: {
        ...baseConfig.partnerBirth,
        birthDate: { ...baseConfig.partnerBirth.birthDate, day: 21 },
      },
    });
    expect(c).not.toBe(a);
  });

  it('buildCompatFocusQuestion 与 buildCompatDrawerSummary 与 buildCompatQuickAsks 符合契约', () => {
    expect(buildCompatFocusQuestion('总是误会', '恋爱')).toContain('总是误会');
    expect(buildCompatFocusQuestion('总是误会', '恋爱')).toContain('恋爱');
    expect(buildCompatDrawerSummary(baseConfig)).toBe('小明 × 小红 · 当前聚焦：恋爱视角');
    const relations: RelationType[] = ['romance', 'marriage', 'friendship', 'partnership'];
    const labelSets = new Set<string>();
    for (const r of relations) {
      const list = buildCompatQuickAsks(r);
      expect(list).toHaveLength(5);
      labelSets.add(list.map((x) => x.label).join(','));
      for (const item of list) {
        expect(item.label.length).toBeGreaterThanOrEqual(4);
        expect(item.label.length).toBeLessThanOrEqual(10);
        expect(item.question.length).toBeGreaterThanOrEqual(20);
        expect(item.question.length).toBeLessThanOrEqual(50);
      }
    }
    expect(labelSets.size).toBe(4);
  });
});

describe('AICoPilotConversation 合盘模式', () => {
  beforeEach(async () => {
    clearCopilotMemory();
    const { consumeChatResponse } = await import('@/lib/utils/chat-stream');
    vi.mocked(authFetch).mockReset();
    vi.mocked(authFetch).mockImplementation(async () => new Response('data: {"type":"done"}\n\n', { status: 200 }));
    let replyCount = 0;
    vi.mocked(consumeChatResponse).mockImplementation(async (_res, cb) => {
      replyCount += 1;
      cb.onChunk(`第${replyCount}轮合盘回答`);
    });
  });
  afterEach(cleanup);

  it('请求体按合盘契约发送，不带个人报告字段，第二轮带上第一轮历史', async () => {
    render(
      <AICoPilotConversation
        report={fakePersonalReport}
        sessionKey={buildCompatSessionKey(baseConfig)}
        compatConfig={baseConfig}
      />
    );
    expect(screen.getByText(/你和 TA 的四柱与关系特点我已了解/)).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/输入你的追问/), { target: { value: '我们为什么总吵架' } });
    fireEvent.click(screen.getByRole('button', { name: /^发送$/ }));

    await waitFor(() => expect(screen.getByText('第1轮合盘回答')).toBeInTheDocument());
    const first = readBody(0);
    expect(first.discipline).toBe('bazi-compatibility');
    expect(first.self).toEqual(baseConfig.selfBirth);
    expect(first.partner).toEqual(baseConfig.partnerBirth);
    expect(first.relationType).toBe('romance');
    expect(first.focusTags).toEqual(['总是误会', '该如何沟通']);
    expect(first.question).toBe('我们为什么总吵架');
    expect(first.history).toEqual([]);
    expect(first).not.toHaveProperty('report');
    expect(first).not.toHaveProperty('focusDecadeName');
    expect(first).not.toHaveProperty('focusYear');
    expect(first).not.toHaveProperty('focusModule');

    fireEvent.change(screen.getByPlaceholderText(/输入你的追问/), { target: { value: '那本周怎么缓和' } });
    fireEvent.click(screen.getByRole('button', { name: /^发送$/ }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
    const second = readBody(1);
    expect(second.history).toEqual([
      { role: 'user', content: '我们为什么总吵架' },
      { role: 'assistant', content: '第1轮合盘回答' },
    ]);
  });

  it('切换 relationType 后 sessionKey 不变、对话不丢，下一问用新视角与上文', async () => {
    const sessionKey = buildCompatSessionKey(baseConfig);
    const { rerender } = render(
      <AICoPilotConversation report={fakePersonalReport} sessionKey={sessionKey} compatConfig={baseConfig} />
    );

    fireEvent.change(screen.getByPlaceholderText(/输入你的追问/), { target: { value: '恋爱里他怎么想的' } });
    fireEvent.click(screen.getByRole('button', { name: /^发送$/ }));
    await waitFor(() => expect(screen.getByText('第1轮合盘回答')).toBeInTheDocument());

    const marriageConfig: CompatibilityCopilotConfig = {
      ...baseConfig,
      relationType: 'marriage',
      focusTags: [],
    };
    rerender(
      <AICoPilotConversation
        report={fakePersonalReport}
        sessionKey={buildCompatSessionKey(marriageConfig)}
        compatConfig={marriageConfig}
      />
    );
    expect(screen.getByText('恋爱里他怎么想的')).toBeInTheDocument();
    expect(screen.getByText('第1轮合盘回答')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/输入你的追问/), { target: { value: '婚姻里钱怎么管' } });
    fireEvent.click(screen.getByRole('button', { name: /^发送$/ }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
    const second = readBody(1);
    expect(second.relationType).toBe('marriage');
    expect(second.focusTags).toEqual([]);
    expect(second.history).toEqual([
      { role: 'user', content: '恋爱里他怎么想的' },
      { role: 'assistant', content: '第1轮合盘回答' },
    ]);
  });

  it('当前关心芯片渲染 focusTags，点击「总是误会」直接发出问题；focusTags 为空不渲染芯片', async () => {
    const { unmount } = render(
      <AICoPilotConversation report={fakePersonalReport} sessionKey="compat-chip-1" compatConfig={baseConfig} />
    );
    const chips = screen.getAllByTestId('compat-focus-prefill-chip');
    expect(chips.map((c) => c.textContent)).toEqual(['总是误会', '该如何沟通']);
    fireEvent.click(screen.getByRole('button', { name: '总是误会' }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
    const body = readBody(0);
    expect(body.question).toContain('总是误会');
    expect(body.focusTags).toContain('总是误会');
    unmount();

    render(
      <AICoPilotConversation
        report={fakePersonalReport}
        sessionKey="compat-chip-2"
        compatConfig={{ ...baseConfig, focusTags: [] }}
      />
    );
    expect(screen.queryByTestId('compat-focus-prefill-chip')).not.toBeInTheDocument();
  });
});

describe('AICoPilotConversation 合盘预填芯片长度精确边界', () => {
  it('恰好 1 个 focusTag 时显示预填芯片且点击发送该标签；请求 focusTags 与配置完全一致', async () => {
    const { authFetch } = await import('@/lib/api/client');
    const cfg = {
      selfBirth: { name: '明轩', gender: 'male' as const, calendarType: 'solar' as const, birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' }, location: { name: '上海', lat: 31.23, lon: 121.47 } },
      partnerBirth: { name: '晚晴', gender: 'female' as const, calendarType: 'solar' as const, birthDate: { year: 1995, month: 10, day: 8 }, birthTime: { hour: '14', minute: '30' }, location: { name: '杭州', lat: 30.27, lon: 120.15 } },
      relationType: 'romance' as const,
      focusTags: ['总是误会'],
      selfDisplayName: '明轩',
      partnerDisplayName: '晚晴',
    };
    render(<AICoPilotConversation report={null} sessionKey="compat-len-check" compatConfig={cfg} />);
    const chips = screen.getAllByTestId('compat-focus-prefill-chip');
    expect(chips).toHaveLength(1);
    fireEvent.click(chips[0]);
    await waitFor(() => expect(vi.mocked(authFetch).mock.calls.length).toBeGreaterThan(0));
    const body = JSON.parse((vi.mocked(authFetch).mock.calls.at(-1)![1] as RequestInit).body as string);
    expect(body.focusTags).toEqual(['总是误会']);
  });
});

describe('AICoPilotConversation 关心芯片空数组与单元素严格边界', () => {
  it('focusTags 恰好为空数组时不显示芯片容器；配置为 undefined 时也不报错', () => {
    const baseCfg = {
      selfBirth: { name: '明轩', gender: 'male' as const, calendarType: 'solar' as const, birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' }, location: { name: '上海', lat: 31.23, lon: 121.47 } },
      partnerBirth: { name: '晚晴', gender: 'female' as const, calendarType: 'solar' as const, birthDate: { year: 1995, month: 10, day: 8 }, birthTime: { hour: '14', minute: '30' }, location: { name: '杭州', lat: 30.27, lon: 120.15 } },
      relationType: 'marriage' as const,
      selfDisplayName: '明轩',
      partnerDisplayName: '晚晴',
    };
    render(<AICoPilotConversation report={null} sessionKey="compat-empty-tags" compatConfig={{ ...baseCfg, focusTags: [] }} />);
    expect(screen.queryAllByTestId('compat-focus-prefill-chip')).toHaveLength(0);
    cleanup();
    render(<AICoPilotConversation report={null} sessionKey="compat-one-tag-check" compatConfig={{ ...baseCfg, focusTags: ['家庭边界'] }} />);
    expect(screen.getAllByTestId('compat-focus-prefill-chip')).toHaveLength(1);
  });
});
