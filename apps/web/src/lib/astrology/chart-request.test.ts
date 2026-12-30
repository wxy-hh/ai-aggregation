/**
 * chart-request.test.ts —— 星座寰宇单次 JSON 请求门面测试（ADR-0095 D7）
 *
 * 锁定外部行为：
 * - submit 只发一次 JSON POST（不带模式分支），收到 { schemaVersion: 2, chartFacts, analysis, report }
 *   后调 applyAstrologyResult 原子写 store 并写 v2 历史；
 * - retryFacts 为 submit 转发别名；abort(reason?) 取消在途请求并递增令牌；
 * - 连续提交时迟到响应整体丢弃（不写 store、不写历史）；
 * - 非 2xx / 非 JSON / 超时均抛中文 ChartFactsRequestError，并落 failAstrologySession；
 * - takeSseFrames / parseSseFrame / retryInterpretation 不再从本模块导出。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/client', () => ({ authFetch: vi.fn() }));

import { authFetch } from '@/lib/api/client';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useHistoryStore } from '@/stores/history-store';
import { useAuthStore } from '@/stores/auth-store';
import { createDefaultAstrologyFormData, type AstrologyFormData } from '@/app/destiny/_components/astrology-types';
import { SAMPLE_CHART_ACCURATE } from './sample-chart';
import { analyzeChartFacts } from '@repo/destiny-engine/astrology';
import { buildLocalAstrologyReport } from '@repo/destiny-engine/astrology';
import {
  ASTROLOGY_REPORT_ENDPOINT,
  ChartFactsRequestError,
  astrologySession,
} from './chart-request';
import * as mod from './chart-request';

const authFetchMock = vi.mocked(authFetch);
const AT = new Date('2026-09-20T00:00:00.000Z');

function buildForm(): AstrologyFormData {
  return {
    ...createDefaultAstrologyFormData(),
    name: '小宇',
    birthDate: { year: 1995, month: 10, day: 8 },
    topic: 'career',
    timePrecision: 'accurate',
    birthTime: { hour: '14', minute: '30' },
    location: { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
  };
}
const FORM = buildForm();
const analysis = analyzeChartFacts(SAMPLE_CHART_ACCURATE);
const report = buildLocalAstrologyReport(SAMPLE_CHART_ACCURATE, analysis, { topic: 'career', at: AT });

function okPayload(facts = SAMPLE_CHART_ACCURATE) {
  return { schemaVersion: 2, chartFacts: facts, analysis, report };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('astrologySession 单次 JSON 请求门面', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    authFetchMock.mockReset();
    useAuthStore.setState({ user: { id: 'u-json' } as never, isAuthenticated: true });
    useHistoryStore.setState({ items: [] });
    useDestinyWorkspaceStore.setState((s) => ({
      astrology: { ...s.astrology, step: 'form', entryView: 'form', chartFacts: null, analysis: null, interpretation: { status: 'idle', report: null }, error: null, errorKind: null },
    }));
  });

  afterEach(() => {
    astrologySession.abort('测试清理');
    vi.useRealTimers();
  });

  it('submit：POST JSON 到固定端点，原子写 store 并落 v2 历史（payload 键名为 interpretation）', async () => {
    authFetchMock.mockResolvedValueOnce(new Response(JSON.stringify(okPayload()), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await astrologySession.submit(FORM);
    expect(authFetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = authFetchMock.mock.calls[0];
    expect(url).toBe(ASTROLOGY_REPORT_ENDPOINT);
    expect(init?.method).toBe('POST');
    const body = JSON.parse(String(init?.body));
    expect(body.birthDate).toEqual(FORM.birthDate);
    expect(body.localTimeDisambiguation).toBeTruthy();

    const s = useDestinyWorkspaceStore.getState().astrology;
    expect(s.step).toBe('form');
    expect(s.entryView).toBe('loading');
    expect(s.chartFacts).toEqual(SAMPLE_CHART_ACCURATE);
    expect(s.analysis).toEqual(analysis);
    expect(s.interpretation).toEqual({ status: 'ready', report });
    expect(useHistoryStore.getState().items).toHaveLength(1);
    const stored = useHistoryStore.getState().items[0].reportData as Record<string, unknown>;
    expect(stored.schemaVersion).toBe(2);
    expect(stored.interpretation).toBeTruthy();
    expect(stored.analysis).toBeTruthy();
  });

  it('retryFacts 是 submit 的转发别名；死导出 takeSseFrames / parseSseFrame / retryInterpretation 不再导出', async () => {
    authFetchMock.mockResolvedValue(new Response(JSON.stringify(okPayload()), { status: 200 }));
    await astrologySession.retryFacts(FORM);
    expect(authFetchMock).toHaveBeenCalledTimes(1);
    expect('retryInterpretation' in astrologySession).toBe(false);
    expect('takeSseFrames' in mod).toBe(false);
    expect('parseSseFrame' in mod).toBe(false);
    expect('startChartFactsRequest' in mod).toBe(false);
  });

  it('迟到响应整体丢弃：先发请求后返回时不覆盖后发结果，也不写历史', async () => {
    const slow = deferred<Response>();
    const fastPayload = okPayload(SAMPLE_CHART_ACCURATE);
    authFetchMock
      .mockImplementationOnce(() => slow.promise)
      .mockResolvedValueOnce(new Response(JSON.stringify(fastPayload), { status: 200 }));
    const p1 = astrologySession.submit(FORM).catch((e) => e);
    const p2 = astrologySession.submit(FORM);
    await p2;
    slow.resolve(new Response(JSON.stringify({ ...fastPayload, report: { ...report, headline: { text: '迟到脏主轴文字', factReferences: [] } } }), { status: 200 }));
    await p1;
    expect(useDestinyWorkspaceStore.getState().astrology.interpretation.report?.headline?.text).toBe(report.headline?.text);
    expect(useHistoryStore.getState().items).toHaveLength(1);
  });

  it('400 返回 validation 错误、500 返回中文错误文案、非 JSON 返回可读错误，并落 failAstrologySession', async () => {
    authFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: '出生时刻因夏令时拨快而不存在' }), { status: 400 }));
    const e1 = await astrologySession.submit(FORM).catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(ChartFactsRequestError);
    expect((e1 as ChartFactsRequestError).kind).toBe('validation');
    expect(useDestinyWorkspaceStore.getState().astrology.interpretation.status).toBe('idle');
    expect(useHistoryStore.getState().items).toHaveLength(0);

    authFetchMock.mockResolvedValueOnce(new Response('boom', { status: 500 }));
    const e2 = await astrologySession.submit(FORM).catch((e: unknown) => e);
    expect(e2).toBeInstanceOf(ChartFactsRequestError);
    expect((e2 as Error).message).toMatch(/[一-龥]/);

    authFetchMock.mockResolvedValueOnce(new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
    const e3 = await astrologySession.submit(FORM).catch((e: unknown) => e);
    expect(e3).toBeInstanceOf(ChartFactsRequestError);
  });

  it('20s 超时自动中止并抛 timeout 档中文错误；abort(reason?) 中止在途且不写错误态', async () => {
    authFetchMock.mockImplementation((_u, init) => new Promise<Response>((_res, rej) => {
      const signal = init?.signal as AbortSignal | undefined;
      signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
    }));
    const p = astrologySession.submit(FORM).catch((e) => e);
    await vi.advanceTimersByTimeAsync(20_100);
    const err = await p;
    expect(err).toBeInstanceOf(ChartFactsRequestError);
    expect((err as ChartFactsRequestError).kind).toBe('timeout');
    expect(useDestinyWorkspaceStore.getState().astrology.errorKind).toBe('timeout');

    astrologySession.submit(FORM).catch(() => {});
    astrologySession.abort('返回修改资料');
    expect(useDestinyWorkspaceStore.getState().astrology.error).toBeNull();
  });
  it('非 2xx 错误文案与状态映射精确覆盖 400/401/403/500 及 error 字符串 / error.message / message / 空串回退', async () => {
    const cases: Array<[number, unknown, string, string]> = [
      [400, { error: '自定义参数错误' }, 'validation', '自定义参数错误'],
      [400, {}, 'validation', '出生资料校验未通过，请检查后重试'],
      [401, { error: '未授权访问' }, 'model', '未授权访问'],
      [401, { message: '会话已过期' }, 'model', '会话已过期'],
      [401, {}, 'model', '登录状态已失效，请重新登录后再试'],
      [403, { error: { message: '角色无权使用' } }, 'model', '角色无权使用'],
      [403, { error: { message: '' }, message: '备用权限文案' }, 'model', '备用权限文案'],
      [403, { error: '错误' }, 'model', '错误'],
      [403, { error: '' }, 'model', '当前账号暂无权限使用该功能'],
      [500, { error: { message: 123 } }, 'model', '星盘计算服务暂时异常，请稍后重试'],
      [500, null, 'model', '星盘计算服务暂时异常，请稍后重试'],
    ];
    for (const [status, payload, kind, msg] of cases) {
      authFetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
      );
      const err = (await astrologySession.submit(FORM).catch((e: unknown) => e)) as ChartFactsRequestError;
      expect(err, `${status} ${JSON.stringify(payload)}`).toBeInstanceOf(ChartFactsRequestError);
      expect(err.kind).toBe(kind);
      expect(err.message).toBe(msg);
    }
  });

  it('localTimeDisambiguation 为 null 时请求体回退 first，为 second 时保持 second', async () => {
    for (const [input, expected] of [[null, 'first'], ['second', 'second']] as const) {
      authFetchMock.mockResolvedValueOnce(new Response(JSON.stringify(okPayload()), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      await astrologySession.submit({ ...FORM, localTimeDisambiguation: input });
      const body = JSON.parse(String(authFetchMock.mock.calls[authFetchMock.mock.calls.length - 1][1]?.body));
      expect(body.localTimeDisambiguation).toBe(expected);
    }
  });
});
