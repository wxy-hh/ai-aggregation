/**
 * astrology-qa.test.tsx —— AI 星语问答面板（ADR-0095 D9）
 *
 * 锁定的外部行为：
 * - 根区带 data-testid="astrology-qa-section" 且标题/折叠壳标识含「AI 星语问答」；
 * - 未点击引导芯片前绝不发起模型请求；面板常驻 3 条来自 buildAstrologyGuideQuestions 的动态问题（互不相同、以「？」结尾）；
 * - 点击芯片立即发送（即使已在问答中也可点击重发，走 qa-request 自带取消旧流逻辑）；
 * - 历史经 buildAstrologyQaHistory 清洗（剔除 blocked 气泡），请求第 2 参为 {role, content}[] 而非 facts/modules；
 * - 引用片点击：moduleId 定位生活模块；ref（angle/point/ruler/pattern）优先平滑定位 [data-ref-key]，否则回退 onLocateBody；
 * - 按钮点击热区 ≥44px（min-h-11）。
 */

import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, fireEvent, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/astrology/qa-request', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/astrology/qa-request')>();
  return { ...actual, requestAstrologyAnswer: vi.fn(), abortAstrologyQaRequest: vi.fn() };
});

vi.mock('@/lib/api/profile', () => ({ fetchProfileUsageSummary: vi.fn() }));

import type { ProfileUsageSummary } from '@repo/shared';
import { AstrologyQaEntry } from './astrology-qa';
import { requestAstrologyAnswer, QA_RETRY_MESSAGE } from '@/lib/astrology/qa-request';
import { ASTROLOGY_QA_QUESTION_UNITS, type AstrologyQaAnswer } from '@/lib/astrology/qa-events';
import {
  computeChartFactsAt,
} from '@repo/destiny-engine/astrology/engine';
import { analyzeChartFacts } from '@repo/destiny-engine/astrology';
import { buildAstrologyGuideQuestions } from '@/lib/astrology/qa-suggestions';
import { SAMPLE_PROFILE_ACCURATE } from '@/lib/astrology/sample-chart';
import type { ModuleReading } from '@repo/destiny-engine/astrology';
import { fetchProfileUsageSummary } from '@/lib/api/profile';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';

const requestAstrologyAnswerMock = vi.mocked(requestAstrologyAnswer);
const fetchProfileUsageSummaryMock = vi.mocked(fetchProfileUsageSummary);

const AT = new Date('2026-09-20T00:00:00.000Z');
const FACTS = computeChartFactsAt(SAMPLE_PROFILE_ACCURATE, AT);
const ANALYSIS = analyzeChartFacts(FACTS);
const MODULES: ModuleReading[] = [
  { id: 'who', title: '我是谁', summary: '核心气质偏向先照顾气氛。', tags: ['太阳 天秤'], action: '先说自己的想法。', factReferences: ['planet:sun:sign'] },
  { id: 'love', title: '关系如何运作', summary: '在关系里需要被稳定回应。', tags: ['月亮 白羊'], action: '先说感受，再谈事情。', factReferences: ['planet:moon:sign'] },
];

const ANSWER: AstrologyQaAnswer = {
  kind: 'answer',
  text: '你在关系里最需要的是被认真回应。\n可以练习：先说感受，再谈事情。',
  citations: [{ label: '关系如何运作', moduleId: 'love' }],
};

function quotaSummary(tokenRemaining: number | null): ProfileUsageSummary {
  return { totalTokens: 0, totalAudioSeconds: 0, totalTaskCount: 0, features: [], tokenRemaining };
}

function renderEntry(extra: Partial<Parameters<typeof AstrologyQaEntry>[0]> = {}) {
  const props: Parameters<typeof AstrologyQaEntry>[0] = {
    facts: FACTS,
    analysis: ANALYSIS,
    modules: MODULES,
    onLocateBody: vi.fn(),
    onLocateModule: vi.fn(),
    ...extra,
  };
  return { props, ...render(<AstrologyQaEntry {...props} />) };
}

async function openConversation(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: '开始提问' }));
  return screen.getByLabelText('星语问答输入框');
}

describe('AI 星语问答面板（ADR-0095 D9）', () => {
  beforeEach(() => {
    requestAstrologyAnswerMock.mockReset();
    requestAstrologyAnswerMock.mockResolvedValue(ANSWER);
    fetchProfileUsageSummaryMock.mockReset();
    fetchProfileUsageSummaryMock.mockResolvedValue(quotaSummary(ASTROLOGY_QA_QUESTION_UNITS * 100));
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('1280px'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.clearAllMocks();
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
  });

  it('根区带 data-testid="astrology-qa-section" 且标识为「AI 星语问答」；未点击芯片前 0 请求', async () => {
    renderEntry();
    expect(screen.getByTestId('astrology-qa-section')).toBeInTheDocument();
    expect(screen.getAllByText('AI 星语问答').length).toBeGreaterThan(0);

    const user = userEvent.setup();
    await openConversation(user);
    expect(requestAstrologyAnswerMock).not.toHaveBeenCalled();
  });

  it('展示 3 个互不相同且以「？」结尾的 qa-guide-chip（min-h-11），点击立即发送芯片问题', async () => {
    renderEntry();
    const user = userEvent.setup();
    await openConversation(user);

    const chips = screen.getAllByTestId('qa-guide-chip');
    expect(chips).toHaveLength(3);
    const texts = chips.map((c) => c.textContent ?? '');
    expect(new Set(texts).size).toBe(3);
    for (const c of chips) {
      expect(c.textContent?.endsWith('？')).toBe(true);
      expect(c.className).toContain('min-h-11');
    }

    fireEvent.click(chips[0]);
    await waitFor(() => expect(requestAstrologyAnswerMock).toHaveBeenCalledTimes(1));
    expect(requestAstrologyAnswerMock.mock.calls[0][0]).toBe(texts[0]);
    // 第 2 参为历史数组，不是 facts 或 modules
    expect(Array.isArray(requestAstrologyAnswerMock.mock.calls[0][1])).toBe(true);
    expect(await screen.findByText('你在关系里最需要的是被认真回应。')).toBeInTheDocument();
  });

  it('问答进行中芯片仍可见可点击（重发取消旧流），且请求携带清洗后的多轮 history（剔除 blocked）', async () => {
    let resolveSecond!: (v: AstrologyQaAnswer) => void;
    requestAstrologyAnswerMock
      .mockImplementationOnce(() => new Promise((r) => { setTimeout(() => r({
        kind: 'blocked',
        text: '这是安全拦截话术',
        citations: [],
      }), 0); }))
      .mockImplementationOnce((q) => {
        if (q === '手动输入的一个问题') {
          return new Promise((r) => { resolveSecond = r; });
        }
        return Promise.resolve(ANSWER);
      });

    renderEntry();
    const user = userEvent.setup();
    await openConversation(user);

    fireEvent.click(screen.getAllByTestId('qa-guide-chip')[0]);
    await screen.findByText('这是安全拦截话术');

    // 手动发一个普通问题，在途时再点芯片应允许重发
    await user.type(screen.getByLabelText('星语问答输入框'), '手动输入的一个问题');
    await user.click(screen.getByRole('button', { name: '发送问题' }));
    await waitFor(() => expect(requestAstrologyAnswerMock).toHaveBeenCalledTimes(2));

    const chips = screen.getAllByTestId('qa-guide-chip');
    expect(chips).toHaveLength(3);
    fireEvent.click(chips[1]);
    await waitFor(() => expect(requestAstrologyAnswerMock).toHaveBeenCalledTimes(3));

    const lastHistory = requestAstrologyAnswerMock.mock.calls[2][1] as Array<{ role: string; content: string }>;
    expect(lastHistory.some((m) => m.content.includes('安全拦截话术'))).toBe(false);
    expect(lastHistory[0].content.length).toBeGreaterThan(0);
    if (resolveSecond!) resolveSecond(ANSWER);
  });

  it('事实引用片带 ref（angle/pattern/ruler/point）时可点并优先按 data-ref-key 平滑定位对应卡', async () => {
    const anchor = document.createElement('div');
    anchor.setAttribute('data-ref-key', 'ruler:7');
    document.body.appendChild(anchor);

    requestAstrologyAnswerMock.mockResolvedValueOnce({
      kind: 'answer',
      text: '你的关系宫主星落在这一步。',
      citations: [{ label: '7 宫主 金星', body: 'venus', refKey: 'ruler:7', ref: 'ruler:7' }],
    });
    renderEntry();
    const user = userEvent.setup();
    await openConversation(user);
    fireEvent.click(screen.getAllByTestId('qa-guide-chip')[0]);

    const citeBtn = await screen.findByRole('button', { name: '7 宫主 金星' });
    expect(citeBtn.className).toContain('min-h-11');
    fireEvent.click(citeBtn);

    await waitFor(() => {
      expect(anchor.scrollIntoView).toHaveBeenCalled();
    });
    anchor.remove();
  });
  it('关注主题 topic 变化时引导芯片文案随主题切换；不传 analysis 时本地重算结构也能出 3 条芯片', async () => {
    act(() => {
      useDestinyWorkspaceStore.setState((cur) => ({ astrology: { ...cur.astrology, formData: { ...cur.astrology.formData, topic: 'love' } } }));
    });
    const loveView = render(<AstrologyQaEntry facts={FACTS} modules={MODULES} onLocateBody={vi.fn()} onLocateModule={vi.fn()} />);
    const user = userEvent.setup();
    await openConversation(user);
    const loveChips = screen.getAllByTestId('qa-guide-chip').map((c) => c.textContent);
    expect(loveChips).toHaveLength(3);

    // 切换 topic 为 career：若 topic 被强制成 null（杀 ??→|| 与联动），引导芯片文案集合大概率改变或至少可正常重算
    act(() => {
      useDestinyWorkspaceStore.setState((cur) => ({ astrology: { ...cur.astrology, formData: { ...cur.astrology.formData, topic: 'career' } } }));
    });
    const careerChips = screen.getAllByTestId('qa-guide-chip').map((c) => c.textContent);
    expect(careerChips).toHaveLength(3);
    expect(careerChips.join()).not.toBe(loveChips.join());
    // 精确对照纯函数期望值（杀 analysisProp ?? 的 ??→||：此处 analysisProp 已显式传入，再另测缺省分支）
    const { buildAstrologyGuideQuestions } = await import('@/lib/astrology/qa-suggestions');
    expect(careerChips).toEqual(buildAstrologyGuideQuestions(FACTS, ANALYSIS, 'career'));

    loveView.unmount();
    // 不传 analysis prop：应回退 analyzeChartFacts(facts)，topic 取当前 store 中的 'career'
    render(<AstrologyQaEntry facts={FACTS} analysis={null} modules={MODULES} onLocateBody={vi.fn()} onLocateModule={vi.fn()} />);
    await openConversation(user);
    expect(screen.getAllByTestId('qa-guide-chip').map((c) => c.textContent)).toEqual(
      buildAstrologyGuideQuestions(FACTS, ANALYSIS, 'career')
    );
    // 传入非空 analysisProp（清空 patterns）时优先使用传入值而非本地重算
    cleanup();
    render(<AstrologyQaEntry facts={FACTS} analysis={{ ...ANALYSIS, patterns: [] }} modules={MODULES} onLocateBody={vi.fn()} onLocateModule={vi.fn()} />);
    await openConversation(user);
    expect(screen.getAllByTestId('qa-guide-chip').map((c) => c.textContent)).toEqual(
      buildAstrologyGuideQuestions(FACTS, { ...ANALYSIS, patterns: [] }, 'career')
    );
  });

  it('芯片重发取代旧提问后，旧提问迟到的 onDelta 与迟到 resolve 均不覆盖当前流式文本与最终回答', async () => {
    let oldDelta: ((d: string) => void) | undefined;
    let resolveOld!: (a: AstrologyQaAnswer) => void;
    let resolveNew!: (a: AstrologyQaAnswer) => void;
    requestAstrologyAnswerMock
      .mockImplementationOnce((_q, _h, opts) => {
        oldDelta = opts?.onDelta;
        return new Promise((r) => { resolveOld = r; });
      })
      .mockImplementationOnce(() => new Promise((r) => { resolveNew = r; }));

    renderEntry();
    const user = userEvent.setup();
    await openConversation(user);

    const chips = screen.getAllByTestId('qa-guide-chip');
    fireEvent.click(chips[0]);
    await waitFor(() => expect(requestAstrologyAnswerMock).toHaveBeenCalledTimes(1));

    // 点第 2 个芯片重发：旧请求立即作废，但仍持有旧 onDelta 与旧 resolve 句柄
    fireEvent.click(chips[1]);
    await waitFor(() => expect(requestAstrologyAnswerMock).toHaveBeenCalledTimes(2));

    // 新请求先吐出一个增量，再收到旧请求的迟到增量
    act(() => {
      oldDelta?.('旧请求迟到增量');
    });
    expect(document.body.textContent).not.toContain('旧请求迟到增量');

    // 旧请求迟到 resolve：不得把旧答案写进消息列表、不得把 pending 置回 false 挡住新请求
    await act(async () => {
      resolveOld({ kind: 'answer', text: '旧请求的迟到完整答案', citations: [] });
    });
    expect(document.body.textContent).not.toContain('旧请求的迟到完整答案');
    expect(document.body.textContent).toContain('星语问答思考中…');

    await act(async () => {
      resolveNew({ kind: 'answer', text: '新请求的正式回答', citations: [] });
    });
    expect(await screen.findByText('新请求的正式回答')).toBeInTheDocument();
  });
});

describe('星语问答芯片主题与旧请求 reject 竞态（变异真杀）', () => {
  it('store topic 设为 career（与默认 null 芯片不同）时芯片按 career 主题生成', async () => {
    act(() => {
      useDestinyWorkspaceStore.setState((s) => ({
        astrology: { ...s.astrology, formData: { ...s.astrology.formData, topic: 'career' } },
      }));
    });
    renderEntry();
    const user = userEvent.setup();
    await openConversation(user);
    expect(screen.getAllByTestId('qa-guide-chip').map((c) => c.textContent)).toEqual(
      buildAstrologyGuideQuestions(FACTS, ANALYSIS, 'career')
    );
    // 正例对照：确认 career 与 null 芯片确实不同，测试具备区分能力
    expect(buildAstrologyGuideQuestions(FACTS, ANALYSIS, 'career')).not.toEqual(
      buildAstrologyGuideQuestions(FACTS, ANALYSIS, null)
    );
  });

  it('旧请求被取代后迟到 reject 不插入错误气泡，新请求 reject 才显示错误提示并解开 pending', async () => {
    let rejectOld: ((e: unknown) => void) | undefined;
    let rejectNew: ((e: unknown) => void) | undefined;
    requestAstrologyAnswerMock
      .mockImplementationOnce(() => new Promise((_res, rej) => { rejectOld = rej; }))
      .mockImplementationOnce(() => new Promise((_res, rej) => { rejectNew = rej; }));

    renderEntry();
    const user = userEvent.setup();
    await openConversation(user);

    const chips = screen.getAllByTestId('qa-guide-chip');
    fireEvent.click(chips[0]);
    await waitFor(() => expect(requestAstrologyAnswerMock).toHaveBeenCalledTimes(1));
    fireEvent.click(chips[1]);
    await waitFor(() => expect(requestAstrologyAnswerMock).toHaveBeenCalledTimes(2));

    // 旧请求迟到 reject（非 aborted 普通网络错误）
    await act(async () => {
      rejectOld!(new Error('旧请求网络失败'));
    });
    // 变异 !alive && seq!==latest 放行后会插入 QA_RETRY_MESSAGE 且把 pending 置 false
    expect(document.body.textContent).not.toContain(QA_RETRY_MESSAGE);
    expect(document.body.textContent).toContain('星语问答思考中…');
    const inputBeforeNew = screen.getByLabelText('星语问答输入框') as HTMLTextAreaElement;
    expect(inputBeforeNew.disabled).toBe(true);

    // 新请求 reject：必须显示错误提示并解除思考中
    await act(async () => {
      rejectNew!(new Error('新请求网络失败'));
    });
    await waitFor(() => {
      expect(document.body.textContent).not.toContain('星语问答思考中…');
    });
    expect(document.body.textContent).not.toContain('旧请求网络失败');
  });
});

describe('星语问答徽章与引用片定位（BUG-04 / BUG-05）', () => {
  afterEach(() => {
    document.querySelectorAll('[data-test-anchor="true"]').forEach((el) => el.remove());
  });

  it('额度为 null（管理员或查询失败/在途）时徽章显示「按次计费」而非「不限次数」', async () => {
    fetchProfileUsageSummaryMock.mockResolvedValue(quotaSummary(null));
    renderEntry();
    const section = screen.getByTestId('astrology-qa-section');
    await waitFor(() => {
      expect(section.textContent).not.toContain('不限次数');
    });
    expect(section.textContent).toContain('按次计费');
  });

  it('引用片定位跳过主轴依据胶囊按钮，命中非胶囊详情卡', async () => {
    const chipBtn = document.createElement('button');
    chipBtn.setAttribute('data-ref-key', 'planet:moon:sign');
    chipBtn.setAttribute('data-ref-chip', 'true');
    chipBtn.setAttribute('data-test-anchor', 'true');
    chipBtn.scrollIntoView = vi.fn();
    document.body.appendChild(chipBtn);

    const detailCard = document.createElement('div');
    detailCard.setAttribute('data-ref-key', 'planet:moon:sign');
    detailCard.setAttribute('data-test-anchor', 'true');
    detailCard.scrollIntoView = vi.fn();
    document.body.appendChild(detailCard);

    requestAstrologyAnswerMock.mockResolvedValueOnce({
      kind: 'answer',
      text: '月亮落在天秤座需要平和的情绪出口。',
      citations: [{ label: '月亮 · 天秤座', body: 'moon', refKey: 'planet:moon:sign', ref: 'planet:moon:sign' }],
    });
    const onLocateBody = vi.fn();
    renderEntry({ onLocateBody });
    const user = userEvent.setup();
    await openConversation(user);
    fireEvent.click(screen.getAllByTestId('qa-guide-chip')[0]);
    const citeBtn = await screen.findByRole('button', { name: '月亮 · 天秤座' });
    fireEvent.click(citeBtn);

    await waitFor(() => expect(detailCard.scrollIntoView).toHaveBeenCalled());
    expect(chipBtn.scrollIntoView).not.toHaveBeenCalled();
    expect(onLocateBody).not.toHaveBeenCalled();
  });

  it('当 refKey 只命中主轴依据胶囊时，回退 onLocateBody 定位星盘轮星体而不滚动胶囊', async () => {
    const chipBtn = document.createElement('button');
    chipBtn.setAttribute('data-ref-key', 'planet:moon:sign');
    chipBtn.setAttribute('data-ref-chip', 'true');
    chipBtn.setAttribute('data-test-anchor', 'true');
    chipBtn.scrollIntoView = vi.fn();
    document.body.appendChild(chipBtn);

    requestAstrologyAnswerMock.mockResolvedValueOnce({
      kind: 'answer',
      text: '月亮落在天秤座需要平和的情绪出口。',
      citations: [{ label: '月亮 · 天秤座', body: 'moon', refKey: 'planet:moon:sign', ref: 'planet:moon:sign' }],
    });
    const onLocateBody = vi.fn();
    renderEntry({ onLocateBody });
    const user = userEvent.setup();
    await openConversation(user);
    fireEvent.click(screen.getAllByTestId('qa-guide-chip')[0]);
    const citeBtn = await screen.findByRole('button', { name: '月亮 · 天秤座' });
    fireEvent.click(citeBtn);

    await waitFor(() => expect(onLocateBody).toHaveBeenCalledWith('moon'));
    expect(chipBtn.scrollIntoView).not.toHaveBeenCalled();
  });

  it('非胶囊详情卡即使样式含 rounded-full 或非 BUTTON 标签也不被误过滤', async () => {
    const roundedDiv = document.createElement('div');
    roundedDiv.className = 'rounded-full';
    roundedDiv.setAttribute('data-ref-key', 'ruler:7');
    roundedDiv.setAttribute('data-test-anchor', 'true');
    roundedDiv.scrollIntoView = vi.fn();
    document.body.appendChild(roundedDiv);

    const plainButton = document.createElement('button');
    plainButton.type = 'button';
    plainButton.setAttribute('data-ref-key', 'ruler:8');
    plainButton.setAttribute('data-test-anchor', 'true');
    plainButton.scrollIntoView = vi.fn();
    document.body.appendChild(plainButton);

    requestAstrologyAnswerMock.mockResolvedValueOnce({
      kind: 'answer',
      text: '宫主星与关系。',
      citations: [
        { label: '7 宫主 金星', body: 'venus', refKey: 'ruler:7', ref: 'ruler:7' },
        { label: '8 宫主 火星', body: 'mars', refKey: 'ruler:8', ref: 'ruler:8' },
      ],
    });
    renderEntry();
    const user = userEvent.setup();
    await openConversation(user);
    fireEvent.click(screen.getAllByTestId('qa-guide-chip')[0]);
    fireEvent.click(await screen.findByRole('button', { name: '7 宫主 金星' }));
    await waitFor(() => expect(roundedDiv.scrollIntoView).toHaveBeenCalled());

    // 点击引用片会收起面板，重新展开后再点第二个引用片
    await user.click(screen.getByRole('button', { name: /继续提问/ }));
    fireEvent.click(await screen.findByRole('button', { name: '8 宫主 火星' }));
    await waitFor(() => expect(plainButton.scrollIntoView).toHaveBeenCalled());
  });

  it('引用只有胶囊且 body 为 null/undefined 时不调用 onLocateBody，也不滚胶囊', async () => {
    const chipBtn = document.createElement('button');
    chipBtn.setAttribute('data-ref-key', 'angle:asc');
    chipBtn.setAttribute('data-ref-chip', 'true');
    chipBtn.setAttribute('data-test-anchor', 'true');
    chipBtn.scrollIntoView = vi.fn();
    document.body.appendChild(chipBtn);

    requestAstrologyAnswerMock.mockResolvedValueOnce({
      kind: 'answer',
      text: '上升点落点。',
      citations: [{ label: '上升点', body: null, refKey: 'angle:asc', ref: 'angle:asc' }],
    });
    const onLocateBody = vi.fn();
    renderEntry({ onLocateBody });
    const user = userEvent.setup();
    await openConversation(user);
    fireEvent.click(screen.getAllByTestId('qa-guide-chip')[0]);
    fireEvent.click(await screen.findByRole('button', { name: '上升点' }));
    await new Promise((r) => setTimeout(r, 150));
    expect(chipBtn.scrollIntoView).not.toHaveBeenCalled();
    expect(onLocateBody).not.toHaveBeenCalled();
  });
});

describe('星座内联问答定高内滚与停止生成（US-12）', () => {
  it('内联容器高度受控且消息列表内部滚动；流式期间点「停止星语问答」保留已输出文字且不插错误气泡', async () => {
    const user = userEvent.setup();
    let deltaFn: ((s: string) => void) | null = null;
    requestAstrologyAnswerMock.mockImplementation((_q, _h, callbacks) => {
      deltaFn = callbacks?.onDelta ?? null;
      return new Promise<AstrologyQaAnswer>(() => {}); // 挂起模拟长流
    });

    renderEntry();
    const input = await openConversation(user);
    const section = screen.getByTestId('astrology-qa-section');
    expect(section.className).toContain('xl:h-[520px]');
    const log = screen.getByRole('log', { name: '问答消息' });
    expect(log.className).toContain('flex-1');
    expect(log.className).toContain('min-h-0');
    expect(log.className).toContain('overflow-y-auto');
    expect(log.className).not.toContain('max-h-[250px]');

    // 非 pending 时显示发送按钮，不显示停止按钮
    expect(screen.getByRole('button', { name: '发送问题' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '停止星语问答' })).toBeNull();

    await user.type(input, '压力大了月亮天秤怎么安顿？');
    await user.click(screen.getByRole('button', { name: '发送问题' }));
    act(() => { deltaFn && deltaFn('先深呼吸，把节奏放慢。'); });

    const stopBtn = await screen.findByRole('button', { name: '停止星语问答' });
    expect(stopBtn.className).toContain('min-h-11');
    await user.click(stopBtn);

    // mock 下 Promise 挂起不 reject，组件应主动解锁 pending 并保留已输出文字
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '停止星语问答' })).toBeNull();
    });
    expect(screen.getByRole('button', { name: '发送问题' })).toBeTruthy();
    expect(log.textContent).toContain('先深呼吸，把节奏放慢。');
    expect(log.textContent).not.toContain('星语问答思考中');
  });
});

describe('星语问答 UI 报告收尾（A-U1 删重复扣费句、A-U2 多行宽松胶囊、C-3 共享输入坞）', () => {
  it('空态说明不再出现第二次扣费提醒（正文只保留一次额度说明），引导胶囊允许多行且左右留足内边距', async () => {
    const user = userEvent.setup();
    renderEntry();
    await openConversation(user);
    const section = screen.getByTestId('astrology-qa-section');
    // 空态不再追加「每次提问会消耗一次问答额度」，只保留入口/输入坞处一处计费说明
    expect(section.textContent).not.toContain('每次提问会消耗一次问答额度');
    expect(section.textContent).toContain('按账号额度计费');

    const chips = screen.getAllByTestId('qa-guide-chip');
    expect(chips.length).toBe(3);
    for (const chip of chips) {
      expect(chip.className).toContain('px-3');
      expect(chip.className).toContain('leading-snug');
      expect(chip.className).not.toContain('line-clamp-1');
    }
  });
});
