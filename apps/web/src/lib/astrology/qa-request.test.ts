/**
 * qa-request.test.ts —— 星语问答调用侧接缝（ADR-0095 第 16、24 条 / spec D9）
 *
 * 外部行为：
 * - 请求体只发生辰原始字段（从 store formData 映射，含 localTimeDisambiguation）+ question + history，不发 facts/report/modules；
 * - history 过滤 blocked 与非纯文本，截断到 ≤20 条、单条 ≤2000 字；
 * - takeSseFrames 支持跨块切分与 CRLF；只认 text-delta / answer / error，未知帧忽略；
 * - 令牌单调递增、被取代请求收口 aborted、流意外关闭按失败收口；失败映射 quota/auth/validation/model/unknown。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/client', () => ({ authFetch: vi.fn() }));

import { authFetch } from '@/lib/api/client';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import type { AstrologyFormData } from '@/app/destiny/_components/astrology-types';
import {
  ASTROLOGY_QA_ENDPOINT,
  AstrologyQaRequestError,
  abortAstrologyQaRequest,
  astrologyQaErrorMessage,
  buildAstrologyQaHistory,
  isLatestAstrologyQaRequest,
  requestAstrologyAnswer,
  startAstrologyQaRequest,
} from './qa-request';

const authFetchMock = vi.mocked(authFetch);
const encoder = new TextEncoder();

const FORM: AstrologyFormData = {
  name: '小宇',
  birthDate: { year: 1995, month: 10, day: 8 },
  topic: 'love',
  timePrecision: 'accurate',
  birthTime: { hour: '14', minute: '30' },
  approximateSlot: '',
  location: { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
  localTimeDisambiguation: 'second',
};

const QUESTION = '我在亲密关系里最需要被理解的是什么？';
const ANSWER_TEXT = '你在关系里最需要的是被认真回应。\n可以练习：先说感受，再谈事情。';

function manualSseStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    pushRaw(text: string) {
      controller.enqueue(encoder.encode(text));
    },
    push(event: unknown) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\r\n\r\n`));
    },
    close() {
      controller.close();
    },
  };
}

describe('buildAstrologyQaHistory（本地对话历史清洗）', () => {
  it('剔除 blocked 气泡与空文本，保留 user/assistant 顺序，取末尾 20 条且单条截断至 2000 字', () => {
    const raw = [
      { role: 'assistant' as const, text: '早期被挤掉的回复' },
      ...Array.from({ length: 12 }, (_, i) => [
        { role: 'user' as const, text: `第 ${i} 问` },
        { role: 'assistant' as const, text: `这是命中安全拦截的回复`, kind: 'blocked' as const },
        { role: 'assistant' as const, text: `第 ${i} 答` },
      ]).flat(),
    ];
    const out = buildAstrologyQaHistory(raw);
    expect(out.length).toBeLessThanOrEqual(20);
    expect(out.every((m) => m.content.length <= 2000 && !m.content.includes('拦截'))).toBe(true);
    expect(out[out.length - 1]).toEqual({ role: 'assistant', content: '第 11 答' });

    const longOut = buildAstrologyQaHistory([{ role: 'user', text: '长'.repeat(2500) }]);
    expect(longOut[0].content.length).toBe(2000);
    expect(buildAstrologyQaHistory([{ role: 'assistant', text: '   ' }])).toEqual([]);
  });
});

describe('startAstrologyQaRequest（前端 SSE 接缝）', () => {
  beforeEach(() => {
    authFetchMock.mockReset();
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
    useDestinyWorkspaceStore.getState().setWorkspaceState('astrology', { formData: FORM });
  });

  afterEach(() => {
    abortAstrologyQaRequest();
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
  });

  it('POST body 只含生辰原始字段 + question + history，不含 report/facts/modules，跨块 CRLF 正常解析', async () => {
    const deltas: string[] = [];
    const stream = manualSseStream();
    authFetchMock.mockResolvedValue(stream.response);

    const { token, result } = startAstrologyQaRequest(
      QUESTION,
      [{ role: 'user', content: '上一句' }],
      { onDelta: (t) => deltas.push(t) }
    );
    expect(isLatestAstrologyQaRequest(token)).toBe(true);

    await vi.waitFor(() => expect(authFetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = authFetchMock.mock.calls[0];
    expect(url).toBe(ASTROLOGY_QA_ENDPOINT);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.birthDate).toEqual(FORM.birthDate);
    expect(body.location).toEqual(FORM.location);
    expect(body.timePrecision).toBe('accurate');
    expect(body.localTimeDisambiguation).toBe('second');
    expect(body.question).toBe(QUESTION);
    expect(body.history).toEqual([{ role: 'user', content: '上一句' }]);
    expect(body.report).toBeUndefined();
    expect(body.facts).toBeUndefined();
    expect(body.modules).toBeUndefined();

    const fullAnswer = {
      type: 'answer',
      answer: { kind: 'answer', text: ANSWER_TEXT, citations: [{ label: '月亮', body: 'moon' }] },
    };
    const frameText = `data: ${JSON.stringify({ type: 'text-delta', text: '前半' })}\r\n\r\n: keep-alive\r\n\r\ndata: {"type":"unknown-frame"}\r\n\r\n` +
      `data: ${JSON.stringify(fullAnswer)}`.slice(0, 30);
    stream.pushRaw(frameText);
    stream.pushRaw(`${`data: ${JSON.stringify(fullAnswer)}`.slice(30)}\n\n`);
    stream.close();

    const answer = await result;
    expect(deltas.join('')).toBe('前半');
    expect(answer.text).toBe(ANSWER_TEXT);
    expect(answer.citations).toHaveLength(1);
  });

  it('新提问让位旧请求：旧 Promise 以 aborted 收口，旧流迟到帧不回调增量', async () => {
    const s1 = manualSseStream();
    const s2 = manualSseStream();
    authFetchMock.mockResolvedValueOnce(s1.response).mockResolvedValueOnce(s2.response);
    const deltas1: string[] = [];

    const r1 = startAstrologyQaRequest('第一个问题', [], { onDelta: (t) => deltas1.push(t) });
    await vi.waitFor(() => expect(authFetchMock).toHaveBeenCalledTimes(1));
    const r2 = startAstrologyQaRequest('第二个问题', [], {});
    await vi.waitFor(() => expect(authFetchMock).toHaveBeenCalledTimes(2));

    await expect(r1.result).rejects.toMatchObject({ kind: 'aborted' });
    expect(isLatestAstrologyQaRequest(r1.token)).toBe(false);
    expect(isLatestAstrologyQaRequest(r2.token)).toBe(true);

    s1.push({ type: 'text-delta', text: '迟到增量' });
    s2.push({ type: 'answer', answer: { kind: 'answer', text: '第二答', citations: [] } });
    s2.close();
    const a2 = await r2.result;
    expect(a2.text).toBe('第二答');
    expect(deltas1).toEqual([]);
  });

  it('流意外关闭（无 answer 帧）：按失败收口而不拿半句正文充当答案', async () => {
    const s = manualSseStream();
    authFetchMock.mockResolvedValue(s.response);
    const { result } = startAstrologyQaRequest(QUESTION, [], {});
    await vi.waitFor(() => expect(authFetchMock).toHaveBeenCalledTimes(1));
    s.push({ type: 'text-delta', text: '只输出半句' });
    s.close();
    await expect(result).rejects.toBeInstanceOf(AstrologyQaRequestError);
  });

  it('error 帧透出服务端中文错误；失败文案映射正确', async () => {
    const s = manualSseStream();
    authFetchMock.mockResolvedValue(s.response);
    const { result } = startAstrologyQaRequest(QUESTION, [], {});
    await vi.waitFor(() => expect(authFetchMock).toHaveBeenCalledTimes(1));
    s.push({ type: 'error', error: '回答未能送达，请稍后重试' });
    s.close();
    await expect(result).rejects.toMatchObject({ kind: 'model', message: '回答未能送达，请稍后重试' });
  });

  it('HTTP 402/401/400/500 映射 quota/auth/validation/model，文案中文化', async () => {
    for (const [status, kind] of [[402, 'quota'], [401, 'auth'], [400, 'validation'], [500, 'model']] as const) {
      authFetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: '测试错误说明', code: status === 402 ? 'QUOTA_INSUFFICIENT' : undefined }), {
          status,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      const { result } = startAstrologyQaRequest(QUESTION, [], {});
      await expect(result).rejects.toMatchObject({ kind });
    }
  });

  it('abortAstrologyQaRequest 取消在途请求且不污染新状态', async () => {
    const s = manualSseStream();
    authFetchMock.mockResolvedValue(s.response);
    const { result } = startAstrologyQaRequest(QUESTION, [], {});
    await vi.waitFor(() => expect(authFetchMock).toHaveBeenCalledTimes(1));
    abortAstrologyQaRequest();
    await expect(result).rejects.toMatchObject({ kind: 'aborted' });
    expect(astrologyQaErrorMessage(new AstrologyQaRequestError('unknown', 'x'))).toContain('换');
    expect(astrologyQaErrorMessage(new Error('x'))).toBeTruthy();
  });
  it('localTimeDisambiguation 为 null 时请求体回退 first；SSE 帧 data 为 null 或 type=text-delta 但 text 非字符串时忽略', async () => {
    useDestinyWorkspaceStore.getState().setWorkspaceState('astrology', { formData: { ...FORM, localTimeDisambiguation: null } });
    const s1 = manualSseStream();
    authFetchMock.mockResolvedValueOnce(s1.response);
    const deltas: string[] = [];
    const r1 = startAstrologyQaRequest('问题', [], { onDelta: (t) => deltas.push(t) });
    await vi.waitFor(() => expect(authFetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse(String(authFetchMock.mock.calls[0][1]?.body));
    expect(body.localTimeDisambiguation).toBe('first');

    // null JSON：若 !raw || typeof raw !== 'object' 被改成 &&，typeof null === 'object' 使后续 raw.type 抛 TypeError 导致流异常中断
    s1.pushRaw('data: null\n\n');
    // text-delta 但 text 非 string（缺 text）：若 && 变 || 会进入并返回 { text: undefined }，污染 delta
    s1.pushRaw('data: {"type":"text-delta"}\n\n');
    // 未知 type 且带字符串 text：若 type === 被反转也不会误收
    s1.pushRaw('data: {"type":"unknown-type","text":"不应出现的增量"}\n\n');
    s1.push({ type: 'text-delta', text: '有效增量' });
    s1.push({ type: 'answer', answer: { kind: 'answer', text: '最终答案', citations: [] } });
    s1.close();
    const ans = await r1.result;
    expect(ans.text).toBe('最终答案');
    expect(deltas).toEqual(['有效增量']);
  });
});
