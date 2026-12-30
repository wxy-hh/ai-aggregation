/**
 * 断点挂载与主动中止 HTTP 级测试（ADR-0061 / 工单 02）
 *
 * 只验证外部可观察契约：状态码、首帧、历史重放、实时衔接、归属与幂等。
 */
import { describe, expect, it, vi } from 'vitest';
import { parseChatStreamEvent } from '@repo/shared';
import { createRunRegistry, type RunRegistry } from './agent/run-registry';
import { createAgentAbortHandler, createAgentResumeHandler } from './agent-resume';

const frame = (text: string) =>
  new TextEncoder().encode(`data: ${JSON.stringify({ type: 'text-delta', text })}\n\n`);

function setup() {
  let now = 1_000_000;
  let seq = 0;
  const registry = createRunRegistry({
    now: () => now,
    createRunId: () => `run-${++seq}`,
  });
  return {
    registry,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function resumeRequest(runId: string) {
  return new Request(`http://localhost/api/chat/agent/resume?runId=${encodeURIComponent(runId)}`);
}

function abortRequest(runId: string) {
  return new Request('http://localhost/api/chat/agent/abort', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId }),
  });
}

function eventFromChunk(chunk: Uint8Array) {
  const text = new TextDecoder().decode(chunk);
  const block = text.split('\n\n').find((item) => item.startsWith('data:'));
  return block ? parseChatStreamEvent(JSON.parse(block.replace(/^data:\s*/, ''))) : null;
}

function handlers(registry: RunRegistry, userId = 'u1') {
  const getUser = vi.fn(async () => ({ id: userId }));
  return {
    resume: createAgentResumeHandler({ runRegistry: registry, getUser }),
    abort: createAgentAbortHandler({ runRegistry: registry, getUser }),
  };
}

describe('断点挂载与主动中止', () => {
  it('resume 首帧为 run_attached（resumed=true），随后全量重放并转实时', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(frame('历史一'));
    run.append(frame('历史二'));
    run.append(
      new TextEncoder().encode(
        'data: {"type":"tool_result","callId":"c1","name":"web_fetch","status":"success","summary":"已抓取"}\n\n'
      )
    );
    run.append(
      new TextEncoder().encode(
        'data: {"type":"artifact_start","artifact":{"id":"a1","type":"markdown","title":"交付物"}}\n\n'
      )
    );
    const { resume } = handlers(registry);

    const response = await resume(resumeRequest(run.runId));
    expect(response.status).toBe(200);

    const reader = response.body!.getReader();
    expect(eventFromChunk((await reader.read()).value!)).toEqual({
      type: 'run_attached',
      runId: run.runId,
      resumed: true,
    });
    expect(eventFromChunk((await reader.read()).value!)).toMatchObject({
      type: 'text-delta',
      text: '历史一',
    });
    expect(eventFromChunk((await reader.read()).value!)).toMatchObject({
      type: 'text-delta',
      text: '历史二',
    });
    expect(eventFromChunk((await reader.read()).value!)).toMatchObject({
      type: 'tool_result',
      name: 'web_fetch',
    });
    expect(eventFromChunk((await reader.read()).value!)).toMatchObject({
      type: 'artifact_start',
      artifact: { id: 'a1', type: 'markdown', title: '交付物' },
    });

    run.append(frame('实时三'));
    expect(eventFromChunk((await reader.read()).value!)).toMatchObject({
      type: 'text-delta',
      text: '实时三',
    });

    await reader.cancel();
  });

  it('同一 run 的两个订阅各自完整重放且互不影响', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(frame('共同历史'));
    const { resume } = handlers(registry);

    const first = await resume(resumeRequest(run.runId));
    const second = await resume(resumeRequest(run.runId));
    const firstReader = first.body!.getReader();
    const secondReader = second.body!.getReader();

    await firstReader.read(); // run_attached
    await secondReader.read();
    expect(eventFromChunk((await firstReader.read()).value!)).toMatchObject({
      text: '共同历史',
    });
    expect(eventFromChunk((await secondReader.read()).value!)).toMatchObject({
      text: '共同历史',
    });

    await firstReader.cancel();
    run.append(frame('只给第二个订阅'));
    expect(eventFromChunk((await secondReader.read()).value!)).toMatchObject({
      text: '只给第二个订阅',
    });

    await secondReader.cancel();
  });

  it('非归属用户 resume 返回 403', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    const { resume } = handlers(registry, 'u2');

    const response = await resume(resumeRequest(run.runId));
    expect(response.status).toBe(403);
  });

  it('不存在或已过期的 run 返回 410 RUN_UNAVAILABLE', async () => {
    const { registry, advance } = setup();
    const { resume } = handlers(registry);

    const missing = await resume(resumeRequest('missing-run'));
    expect(missing.status).toBe(410);
    expect(await missing.json()).toMatchObject({
      code: 'RUN_UNAVAILABLE',
      error: '任务已不可用，可重新执行',
    });

    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.finalize('completed');
    advance(30 * 60 * 1000);
    const expired = await resume(resumeRequest(run.runId));
    expect(expired.status).toBe(410);
  });

  it('abort 触发中止信号；重复调用幂等并返回当前状态', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    const { abort } = handlers(registry);

    const first = await abort(abortRequest(run.runId));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ success: true, status: 'aborting' });
    expect(run.controller.signal.aborted).toBe(true);

    const second = await abort(abortRequest(run.runId));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ success: true, status: 'aborting' });

    run.finalize('aborted');
    const third = await abort(abortRequest(run.runId));
    expect(third.status).toBe(200);
    expect(await third.json()).toEqual({ success: true, status: 'aborted' });
  });

  it('resume 重放 tool_approval_request 时凭证原样返回', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    const approval = {
      callId: 'c1',
      toolName: 'wh_notify',
      host: 'hooks.example.com',
      params: { message: '你好' },
      token: 'tok-123',
      expiresAt: Date.now() + 60_000,
    };
    run.append(
      new TextEncoder().encode(
        `data: ${JSON.stringify({ type: 'tool_approval_request', approval })}\n\n`
      )
    );
    run.append(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
    run.finalize('completed');

    const { resume } = handlers(registry);
    const response = await resume(resumeRequest(run.runId));
    const text = await response.text();
    expect(text).toContain('"token":"tok-123"');
    expect(text).toContain('"toolName":"wh_notify"');
  });

  it('abort 非归属返回 403，不存在返回 410', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    const { abort } = handlers(registry, 'u2');

    const forbidden = await abort(abortRequest(run.runId));
    expect(forbidden.status).toBe(403);

    const missing = await handlers(registry).abort(abortRequest('missing-run'));
    expect(missing.status).toBe(410);
    expect(await missing.json()).toMatchObject({
      code: 'RUN_UNAVAILABLE',
      error: '任务已不可用，可重新执行',
    });
  });
});

describe('ADR-0074 旧终止帧负向路径（TC04-8/9/10）', () => {
  const legacyDone = () =>
    new TextEncoder().encode('data: {"type":"done"}\n\n');
  const legacyError = () =>
    new TextEncoder().encode('data: {"type":"error","error":"旧失败"}\n\n');

  it('旧 done 帧写入事件日志后，订阅不因该帧关闭', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(legacyDone());
    const { resume } = handlers(registry);
    const response = await resume(resumeRequest(run.runId));
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    // 首帧 run_attached 后，旧 done 帧被重放但不触发订阅关闭（流仍可读）
    expect(eventFromChunk((await reader.read()).value!)).toMatchObject({ type: 'run_attached' });
    const second = await reader.read();
    expect(second.done).toBe(false);
    expect(eventFromChunk(second.value!)).toBeNull();
    // 显式终态广播前订阅仍可接收新帧
    run.append(frame('仍在运行'));
    const third = await reader.read();
    expect(third.done).toBe(false);
    expect(eventFromChunk(third.value!)).toMatchObject({ type: 'text-delta', text: '仍在运行' });
    await reader.cancel();
  });

  it('旧 error 帧写入事件日志后，订阅不因该帧关闭', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(legacyError());
    const { resume } = handlers(registry);
    const response = await resume(resumeRequest(run.runId));
    const reader = response.body!.getReader();
    expect(eventFromChunk((await reader.read()).value!)).toMatchObject({ type: 'run_attached' });
    const second = await reader.read();
    expect(second.done).toBe(false);
    expect(eventFromChunk(second.value!)).toBeNull();
    run.append(frame('仍在运行'));
    const third = await reader.read();
    expect(third.done).toBe(false);
    expect(eventFromChunk(third.value!)).toMatchObject({ type: 'text-delta', text: '仍在运行' });
    await reader.cancel();
  });

  it('追加旧 done 帧后显式 finalize 仍只关闭订阅一次，重放公共终态计数不变', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(frame('回答'));
    run.append(
      new TextEncoder().encode(
        'data: {"type":"stream_end","outcome":"success"}\n\n'
      )
    );
    run.append(legacyDone());
    const frames = registry.subscribe(run.runId, 'u1', () => {}, () => {})!.frames;
    const terminals = frames
      .map(eventFromChunk)
      .filter((e) => e?.type === 'stream_end');
    expect(terminals).toHaveLength(1);
    // 旧 done 帧不是公共事件：解析为 null，公共事件序列只有 text-delta 与 stream_end
    expect(
      frames
        .map(eventFromChunk)
        .filter((e) => e !== null)
        .map((e) => e.type)
    ).toEqual(['text-delta', 'stream_end']);
    // finalize 幂等：第二次不改变终态
    run.finalize('completed');
    run.finalize('failed');
    expect(registry.inspect(run.runId)?.status).toBe('completed');
  });
});

describe('重放引用安全门禁与 410 如实提示（工单 12 / ADR-0106）', () => {
  it('重放时剥离引用原文副本并过滤已删除/失权来源的旧引用载荷', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(
      new TextEncoder().encode(
        `data: ${JSON.stringify({
          type: 'tool_result',
          callId: 'c-kb',
          name: 'knowledge_search',
          status: 'success',
          summary: '命中 2 条切片',
          citations: {
            1: {
              knowledgeBaseId: 'kb-1',
              documentId: 'doc-ok',
              documentName: '有效文档',
              documentVersion: 1,
              chunkIndex: 0,
              pageNumber: 1,
              headingPath: null,
              snippet: '不得重发的原文快照',
            },
            2: {
              knowledgeBaseId: 'kb-1',
              documentId: 'doc-gone',
              documentName: '已删文档',
              documentVersion: 1,
              chunkIndex: 0,
              pageNumber: 1,
              headingPath: null,
              snippet: '不得重发的已删原文',
            },
          },
        })}\n\n`
      )
    );
    run.append(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
    run.finalize('completed');

    const getUser = vi.fn(async () => ({ id: 'u1' }));
    const resume = createAgentResumeHandler({
      runRegistry: registry,
      getUser,
      isSourceActive: (anchor) => anchor.documentId !== 'doc-gone',
    });

    const response = await resume(resumeRequest(run.runId));
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain('不得重发的原文快照');
    expect(body).not.toContain('doc-gone');
    expect(body).toContain('doc-ok');
  });

  it('存在损坏或无法安全剥离的旧运行帧时拒绝原样重放并返回 410 RUN_UNRECOVERABLE', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(new TextEncoder().encode('data: {corrupted-json\n\n'));
    const { resume } = handlers(registry);

    const response = await resume(resumeRequest(run.runId));
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({
      code: 'RUN_UNRECOVERABLE',
      error: '原任务不可恢复，已保留已接收内容，请重新生成',
    });
  });

  it('存在非对象损坏 citations 载荷时返回 410 RUN_UNRECOVERABLE', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(
      new TextEncoder().encode(
        `data: ${JSON.stringify({
          type: 'tool_result',
          callId: 'c-bad',
          name: 'knowledge_search',
          status: 'success',
          summary: '损坏引用',
          citations: 'not-an-object',
        })}\n\n`
      )
    );
    const { resume } = handlers(registry);

    const response = await resume(resumeRequest(run.runId));
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({
      code: 'RUN_UNRECOVERABLE',
      error: '原任务不可恢复，已保留已接收内容，请重新生成',
    });
  });

  it('提取引用锚点核验时容忍心跳注释、非对象载荷、数组 citations 并提取独立 citationAnchor', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(new TextEncoder().encode(': heartbeat\n\n'));
    run.append(new TextEncoder().encode('data: null\n\n'));
    run.append(new TextEncoder().encode('data: [1,2,3]\n\n'));
    run.append(
      new TextEncoder().encode(
        `data: ${JSON.stringify({
          type: 'tool_result',
          callId: 'c-arr',
          name: 'knowledge_search',
          status: 'success',
          summary: '数组引用',
          citations: [],
        })}\n\n`
      )
    );
    run.append(
      new TextEncoder().encode(
        `data: ${JSON.stringify({
          type: 'tool_result',
          callId: 'c-single',
          name: 'knowledge_search',
          status: 'success',
          summary: '单锚点引用',
          citationAnchor: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-single',
            documentName: '独立锚点文档',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: null,
          },
        })}\n\n`
      )
    );
    run.append(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
    run.finalize('completed');

    const resolveSourceAvailability = vi.fn(
      async (_userId: string, anchor: { documentId: string }) => anchor.documentId !== 'doc-single'
    );

    const resume = createAgentResumeHandler({
      runRegistry: registry,
      getUser: vi.fn(async () => ({ id: 'u1' })),
      resolveSourceAvailability,
    });
    const response = await resume(resumeRequest(run.runId));
    expect(response.status).toBe(410);
    expect(resolveSourceAvailability).toHaveBeenCalled();
    const checkedDocIds = resolveSourceAvailability.mock.calls.map((c) => c[1].documentId);
    expect(checkedDocIds).toContain('doc-single');
  });

  it('合法 citations 字典经 resolveSourceAvailability 核验并剔除已失效来源，非对象 citations 与 citationAnchor 被安全跳过', async () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(
      new TextEncoder().encode(
        `data: ${JSON.stringify({
          type: 'tool_result',
          callId: 'c-dict',
          name: 'knowledge_search',
          status: 'success',
          summary: '命中 2 条切片',
          citations: {
            1: {
              knowledgeBaseId: 'kb-1',
              documentId: 'doc-keep',
              documentName: '保留文档',
              documentVersion: 1,
              chunkIndex: 0,
              pageNumber: 1,
              headingPath: null,
            },
            2: {
              knowledgeBaseId: 'kb-1',
              documentId: 'doc-drop',
              documentName: '失效文档',
              documentVersion: 1,
              chunkIndex: 0,
              pageNumber: 1,
              headingPath: null,
            },
          },
        })}\n\n`
      )
    );
    // 携带合法对象外不含 citations 的普通事件，验证不会因 undefined 抛错
    run.append(new TextEncoder().encode('data: {"type":"text-delta","text":"普通文本"}\n\n'));
    run.append(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
    run.finalize('completed');

    const resolveSourceAvailability = vi.fn(
      async (_userId: string, anchor: { documentId: string }) => anchor.documentId === 'doc-keep'
    );
    const resume = createAgentResumeHandler({
      runRegistry: registry,
      getUser: vi.fn(async () => ({ id: 'u1' })),
      resolveSourceAvailability,
    });
    const response = await resume(resumeRequest(run.runId));
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('doc-keep');
    expect(body).not.toContain('doc-drop');
    expect(resolveSourceAvailability.mock.calls.map((c) => c[1].documentId)).toEqual(
      expect.arrayContaining(['doc-keep', 'doc-drop'])
    );
  });

  it('resolveSourceAvailability 抛出异常时按 fail-closed 过滤该引用，无锚点帧不误调用核验', async () => {
    const { registry } = setup();
    // 1. 核验函数抛错 -> fail-closed 过滤
    const runErr = registry.start({ userId: 'u1', conversationId: 'c-err' })!;
    runErr.append(
      new TextEncoder().encode(
        `data: ${JSON.stringify({
          type: 'tool_result',
          callId: 'c-err',
          name: 'knowledge_search',
          status: 'success',
          summary: '核验异常测试',
          citations: {
            1: {
              knowledgeBaseId: 'kb-1',
              documentId: 'doc-boom',
              documentName: '异常文档',
              documentVersion: 1,
              chunkIndex: 0,
              pageNumber: 1,
              headingPath: null,
            },
          },
        })}\n\n`
      )
    );
    runErr.append(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
    runErr.finalize('completed');

    const failVerify = vi.fn(async () => {
      throw new Error('数据库超时');
    });
    const resumeErr = createAgentResumeHandler({
      runRegistry: registry,
      getUser: vi.fn(async () => ({ id: 'u1' })),
      resolveSourceAvailability: failVerify,
    });
    const errRes = await resumeErr(resumeRequest(runErr.runId));
    expect(errRes.status).toBe(200);
    expect(await errRes.text()).not.toContain('doc-boom');

    // 2. 无锚点帧时仍正常返回 200 且不调用 resolveSourceAvailability
    const runPlain = registry.start({ userId: 'u1', conversationId: 'c-plain' })!;
    runPlain.append(frame('纯文本历史'));
    runPlain.append(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
    runPlain.finalize('completed');

    const spyVerify = vi.fn(async () => true);
    const resumePlain = createAgentResumeHandler({
      runRegistry: registry,
      getUser: vi.fn(async () => ({ id: 'u1' })),
      resolveSourceAvailability: spyVerify,
    });
    const plainRes = await resumePlain(resumeRequest(runPlain.runId));
    expect(plainRes.status).toBe(200);
    expect(spyVerify).not.toHaveBeenCalled();

    // 3. 同时传同步 isSourceActive(拦截) 与异步 resolveSourceAvailability(放行) 时，同步拒绝必须优先拦截
    const runBoth = registry.start({ userId: 'u1', conversationId: 'c-both' })!;
    runBoth.append(
      new TextEncoder().encode(
        `data: ${JSON.stringify({
          type: 'tool_result',
          callId: 'c-both',
          name: 'knowledge_search',
          status: 'success',
          summary: '双守卫测试',
          citations: {
            1: {
              knowledgeBaseId: 'kb-1',
              documentId: 'doc-sync-deny',
              documentName: '同步拦截文档',
              documentVersion: 1,
              chunkIndex: 0,
              pageNumber: 1,
              headingPath: null,
            },
          },
        })}\n\n`
      )
    );
    runBoth.append(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
    runBoth.finalize('completed');
    const resumeBoth = createAgentResumeHandler({
      runRegistry: registry,
      getUser: vi.fn(async () => ({ id: 'u1' })),
      isSourceActive: (anchor) => anchor.documentId !== 'doc-sync-deny',
      resolveSourceAvailability: vi.fn(async () => true),
    });
    const bothRes = await resumeBoth(resumeRequest(runBoth.runId));
    expect(bothRes.status).toBe(200);
    expect(await bothRes.text()).not.toContain('doc-sync-deny');
  });
});
