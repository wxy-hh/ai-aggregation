/**
 * 运行注册表不变量测试（ADR-0061 / 工单 01）
 *
 * 只通过公开接口观察：创建、追加、订阅、终态、淘汰与上限。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  createRunRegistry,
  getDefaultRunRegistry,
  resetDefaultRunRegistryForTests,
  type RunRegistryLimits,
} from './run-registry';

const frame = (text: string) =>
  new TextEncoder().encode(`data: ${JSON.stringify({ type: 'text-delta', text })}\n\n`);

function setup(overrides: Partial<RunRegistryLimits> = {}) {
  let now = 1_000_000;
  let seq = 0;
  const warn = vi.fn();
  const registry = createRunRegistry({
    now: () => now,
    createRunId: () => `run-${++seq}`,
    logger: { warn },
    limits: {
      retentionMs: 30 * 60 * 1000,
      maxRuns: 128,
      maxBytes: 64 * 1024 * 1024,
      maxActiveRuns: 16,
      maxActiveRunsPerUser: 3,
      maxActiveBytes: 32 * 1024 * 1024,
      maxRunBytes: 8 * 1024 * 1024,
      ...overrides,
    },
  });
  return {
    registry,
    warn,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('运行注册表', () => {
  it('原子挂载：订阅返回历史帧，随后追加的帧不会丢失', () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(frame('历史'));

    const received: Uint8Array[] = [];
    const subscription = registry.subscribe(run.runId, 'u1', (f) => received.push(f))!;

    expect(subscription.frames.map((f) => new TextDecoder().decode(f))).toEqual([
      'data: {"type":"text-delta","text":"历史"}\n\n',
    ]);

    run.append(frame('实时'));
    expect(received).toHaveLength(1);
    expect(new TextDecoder().decode(received[0])).toContain('实时');
  });

  it('两个订阅各自收到完整序列，取消其一不影响另一个', () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(frame('一'));

    const a: string[] = [];
    const b: string[] = [];
    const subA = registry.subscribe(run.runId, 'u1', (f) => a.push(new TextDecoder().decode(f)))!;
    const subB = registry.subscribe(run.runId, 'u1', (f) => b.push(new TextDecoder().decode(f)))!;

    run.append(frame('二'));
    subA.unsubscribe();
    run.append(frame('三'));

    expect(a.join('')).toContain('二');
    expect(a.join('')).not.toContain('三');
    expect(b.join('')).toContain('二');
    expect(b.join('')).toContain('三');
    expect(subB.frames).toHaveLength(1);
  });

  it('终态后保留 30 分钟，超过保留期不可订阅', () => {
    const { registry, advance } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.finalize('completed');

    advance(30 * 60 * 1000 - 1);
    expect(registry.subscribe(run.runId, 'u1', () => {})).not.toBeNull();

    advance(1);
    expect(registry.subscribe(run.runId, 'u1', () => {})).toBeNull();
  });

  it('超过全局上限时只淘汰最久未访问的终态 run，活跃 run 保留', () => {
    const { registry } = setup({ maxRuns: 2 });
    const active = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    const firstDone = registry.start({ userId: 'u1', conversationId: 'c2' })!;
    firstDone.finalize('completed');

    registry.start({ userId: 'u1', conversationId: 'c3' })!;

    expect(registry.inspect(active.runId)).not.toBeNull();
    expect(registry.inspect(firstDone.runId)).toBeNull();
  });

  it('活跃 run 达到数量上限时拒绝创建新 run', () => {
    const { registry } = setup({ maxActiveRuns: 2 });
    expect(registry.start({ userId: 'u1', conversationId: 'c1' })).not.toBeNull();
    expect(registry.start({ userId: 'u1', conversationId: 'c2' })).not.toBeNull();
    expect(registry.start({ userId: 'u1', conversationId: 'c3' })).toBeNull();
  });

  it('单 run 日志超过软上限时告警且不截断', () => {
    const { registry, warn } = setup({ maxRunBytes: 10 });
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(frame('1234567890'));
    run.append(frame('1234567890'));

    expect(warn).toHaveBeenCalledTimes(1);
    expect(registry.inspect(run.runId)?.bytes).toBeGreaterThan(10);
    expect(registry.subscribe(run.runId, 'u1', () => {})?.frames).toHaveLength(2);
  });

  it('重复写入终态不改变终态与 settledAt', () => {
    const { registry, advance } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.finalize('completed');
    const first = registry.inspect(run.runId)!;

    advance(5_000);
    run.finalize('failed');

    expect(registry.inspect(run.runId)).toEqual(first);
    expect(first.status).toBe('completed');
  });

  it('按会话查询活跃 run，终态后不再返回', () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    expect(registry.getActiveByConversation('c1')).toEqual({
      runId: run.runId,
      userId: 'u1',
    });

    run.finalize('aborted');
    expect(registry.getActiveByConversation('c1')).toBeNull();
  });

  it('非归属用户不能订阅', () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    expect(registry.subscribe(run.runId, 'u2', () => {})).toBeNull();
  });

  it('单用户默认并发上限为 3：超限时拒绝创建但不影响其他用户，终态后恢复容量', () => {
    const { registry, warn } = setup();
    const r1 = registry.start({ userId: 'u1', conversationId: 'c1' });
    const r2 = registry.start({ userId: 'u1', conversationId: 'c2' });
    const r3 = registry.start({ userId: 'u1', conversationId: 'c3' });

    expect(r1).not.toBeNull();
    expect(r2).not.toBeNull();
    expect(r3).not.toBeNull();
    expect(registry.hasUserCapacity('u1')).toBe(false);
    expect(registry.start({ userId: 'u1', conversationId: 'c4' })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);

    // 其他用户互不挤压
    expect(registry.hasUserCapacity('u2')).toBe(true);
    expect(registry.start({ userId: 'u2', conversationId: 'c5' })).not.toBeNull();

    // 任一运行进入终态后立即释放该用户的并发名额
    r1!.finalize('completed');
    expect(registry.hasUserCapacity('u1')).toBe(true);
    expect(registry.start({ userId: 'u1', conversationId: 'c4' })).not.toBeNull();
  });

  it('默认注册表单例挂载在 globalThis 上，跨调用共享同一实例且可被测试重置', () => {
    resetDefaultRunRegistryForTests();
    const first = getDefaultRunRegistry();
    const second = getDefaultRunRegistry();
    expect(second).toBe(first);

    const run = first.start({ userId: 'u-global', conversationId: 'c-global' })!;
    expect(second.ownerOf(run.runId)).toBe('u-global');

    resetDefaultRunRegistryForTests();
    const third = getDefaultRunRegistry();
    expect(third).not.toBe(first);
    expect(third.ownerOf(run.runId)).toBeNull();
    resetDefaultRunRegistryForTests();
  });
});

describe('mapTerminalOutcomeToLiveRunStatus (ADR-0074 / TC04-7)', () => {
  it('传输终态到 LiveRun 终态的映射是单一纯函数', async () => {
    const { mapTerminalOutcomeToLiveRunStatus } = await import('./run-stream');
    expect(mapTerminalOutcomeToLiveRunStatus('success')).toBe('completed');
    expect(mapTerminalOutcomeToLiveRunStatus('partial')).toBe('completed');
    expect(mapTerminalOutcomeToLiveRunStatus('failed')).toBe('failed');
    expect(mapTerminalOutcomeToLiveRunStatus('stopped')).toBe('aborted');
  });
});

describe('sanitizeReplayFrames 重放引用安全过滤（工单 12 / ADR-0106）', () => {
  it('即时剥离引用原文副本并过滤已删除/失权来源的旧引用载荷', async () => {
    const { sanitizeReplayFrames } = await import('./run-stream');
    const raw = new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: 'tool_result',
        callId: 'c1',
        name: 'knowledge_search',
        status: 'success',
        summary: '命中 2 条切片',
        citations: {
          1: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-alive',
            documentName: '存活手册',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: '第一章',
            snippet: '必须剥离的原文片段',
            content: '必须剥离的正文',
          },
          2: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-deleted',
            documentName: '已删手册',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: '第二章',
            snippet: '绝不能重发的已删原文',
          },
        },
      })}\n\n`
    );

    const sanitized = sanitizeReplayFrames([raw], {
      isSourceActive: (anchor) => anchor.documentId !== 'doc-deleted',
    });

    expect(sanitized.ok).toBe(true);
    if (!sanitized.ok) return;
    const decoded = new TextDecoder().decode(sanitized.frames[0]);
    expect(decoded).not.toContain('必须剥离的原文片段');
    expect(decoded).not.toContain('必须剥离的正文');
    expect(decoded).not.toContain('doc-deleted');
    expect(decoded).toContain('doc-alive');
  });

  it('损坏或无法安全剥离的旧运行帧返回不可恢复', async () => {
    const { sanitizeReplayFrames } = await import('./run-stream');
    const brokenJson = new TextEncoder().encode('data: {broken json\n\n');
    expect(sanitizeReplayFrames([brokenJson]).ok).toBe(false);

    const corruptCitations = new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: 'tool_result',
        callId: 'c1',
        name: 'knowledge_search',
        status: 'success',
        summary: '异常引用载荷',
        citations: '无法剥离的字符串载荷',
      })}\n\n`
    );
    expect(sanitizeReplayFrames([corruptCitations]).ok).toBe(false);
  });

  it('peekFrames 校验归属并同步返回历史帧快照供重挂安全预检', () => {
    const { registry } = setup();
    const run = registry.start({ userId: 'u1', conversationId: 'c1' })!;
    run.append(frame('片段一'));

    expect(registry.peekFrames?.(run.runId, 'u2')).toBeNull();
    expect(registry.peekFrames?.('non-exist', 'u1')).toBeNull();
    const snapshot = registry.peekFrames?.(run.runId, 'u1');
    expect(snapshot).toHaveLength(1);
  });

  it('retrieval_result 重放清理非法 citations 形态、跳过负索引、保留 0 索引并在缺省守卫时保留全部有效项', async () => {
    const { sanitizeReplayFrames } = await import('./run-stream');
    // 1. 非对象 citations 拒绝重放
    const badFrame = new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: 'retrieval_result',
        citations: 'bad-shape',
      })}\n\n`
    );
    expect(sanitizeReplayFrames([badFrame]).ok).toBe(false);

    // 2. 不带 citations 的 retrieval_result 原样通过
    const noCiteFrame = new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: 'retrieval_result',
        overallStatus: 'ok',
        perKnowledgeBase: [],
      })}\n\n`
    );
    expect(sanitizeReplayFrames([noCiteFrame]).ok).toBe(true);

    // 3. 混合 -1 与 0 索引且不传 isSourceActive 时，跳过 -1 保留 0
    const mixedFrame = new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: 'retrieval_result',
        overallStatus: 'ok',
        perKnowledgeBase: [],
        citations: {
          '-1': {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-neg',
            documentName: '负索引',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: null,
          },
          '0': {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-zero',
            documentName: '零索引',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: null,
          },
        },
      })}\n\n`
    );
    const res = sanitizeReplayFrames([mixedFrame]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const text = new TextDecoder().decode(res.frames[0]);
    expect(text).not.toContain('doc-neg');
    expect(text).toContain('doc-zero');

    // 4. 非 retrieval_result 的普通事件保持 perKnowledgeBase.snippet 原样不被专属分支剥离；retrieval_result 会剥离
    const normalFrame = new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: 'tool_result',
        callId: 'c-norm',
        name: 'web_search',
        status: 'success',
        summary: '完成',
        perKnowledgeBase: [{ knowledgeBaseId: 'kb-keep', snippet: 'must-stay-for-non-retrieval' }],
      })}\n\n`
    );
    const normRes = sanitizeReplayFrames([normalFrame]);
    expect(normRes.ok).toBe(true);
    if (!normRes.ok) return;
    expect(new TextDecoder().decode(normRes.frames[0])).toContain('must-stay-for-non-retrieval');

    const retSnippetFrame = new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: 'retrieval_result',
        overallStatus: 'ok',
        perKnowledgeBase: [{ knowledgeBaseId: 'kb-strip', snippet: 'must-strip-in-retrieval' }],
      })}\n\n`
    );
    const retStripRes = sanitizeReplayFrames([retSnippetFrame]);
    expect(retStripRes.ok).toBe(true);
    if (!retStripRes.ok) return;
    expect(new TextDecoder().decode(retStripRes.frames[0])).not.toContain('must-strip-in-retrieval');

    // 5. retrieval_result 全部引用被过滤后（keptCount === 0），应移除 citations 字段而非保留空对象
    const allFilteredFrame = new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: 'retrieval_result',
        overallStatus: 'ok',
        perKnowledgeBase: [],
        citations: {
          1: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-gone',
            documentName: '已删文档',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: null,
          },
        },
      })}\n\n`
    );
    const filteredRes = sanitizeReplayFrames([allFilteredFrame], { isSourceActive: () => false });
    expect(filteredRes.ok).toBe(true);
    if (!filteredRes.ok) return;
    const filteredObj = JSON.parse(
      new TextDecoder().decode(filteredRes.frames[0]).replace(/^data:\s*/, '').trim()
    ) as Record<string, unknown>;
    expect('citations' in filteredObj).toBe(false);

    // 6. tool_result 不带 retrieval_result 专属分支时，非对象 citations 仍应由通用分支而非专属分支校验
    const normalBadCite = new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: 'tool_result',
        callId: 'c-bad-non-ret',
        name: 'web_search',
        status: 'success',
        summary: '完成',
        citations: { 1: { documentId: 'doc-keep', documentName: '保留', documentVersion: 1, chunkIndex: 0, pageNumber: 1, headingPath: null } },
        perKnowledgeBase: [],
      })}\n\n`
    );
    const normalRetRes = sanitizeReplayFrames([normalBadCite], { isSourceActive: () => false });
    expect(normalRetRes.ok).toBe(true);
    if (!normalRetRes.ok) return;
    expect(new TextDecoder().decode(normalRetRes.frames[0])).not.toContain('doc-keep');
  });

  it('retrieval_result 同载荷嵌套 chunks、resultSummary 与 citationAnchor 时全部穿透清理不早退', async () => {
    const { sanitizeReplayFrames } = await import('./run-stream');
    const nestedFrame = new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: 'retrieval_result',
        overallStatus: 'ok',
        perKnowledgeBase: [{ knowledgeBaseId: 'kb-1', snippet: '库级快照必须剥离' }],
        citations: {
          1: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-alive',
            documentName: '有效文档',
            documentVersion: 2,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: '第一章',
            snippet: '顶层引用快照必须剥离',
          },
          2: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-deleted',
            documentName: '已删文档',
            documentVersion: 1,
            chunkIndex: 1,
            pageNumber: 2,
            headingPath: '第二章',
          },
        },
        chunks: [
          {
            chunkId: 'chk-1',
            content: '切片正文快照必须剥离',
            citationAnchor: {
              knowledgeBaseId: 'kb-1',
              documentId: 'doc-alive',
              documentName: '有效文档',
              documentVersion: 2,
              chunkIndex: 0,
              pageNumber: 1,
              headingPath: '第一章',
              snippet: '切片锚点快照必须剥离',
            },
          },
        ],
        resultSummary: {
          snippet: '摘要快照必须剥离',
          citationAnchor: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-alive',
            documentName: '有效文档',
            documentVersion: 2,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: '第一章',
            content: '摘要锚点正文必须剥离',
          },
        },
        citationAnchor: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-deleted',
          documentName: '已删文档',
          documentVersion: 1,
          chunkIndex: 1,
          pageNumber: 2,
          headingPath: '第二章',
          snippet: '顶层已删锚点快照',
        },
      })}\n\n`
    );

    const res = sanitizeReplayFrames([nestedFrame], {
      isSourceActive: (anchor) => anchor.documentId !== 'doc-deleted',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const decoded = new TextDecoder().decode(res.frames[0]);
    expect(decoded).not.toContain('库级快照必须剥离');
    expect(decoded).not.toContain('顶层引用快照必须剥离');
    expect(decoded).not.toContain('切片锚点快照必须剥离');
    expect(decoded).not.toContain('摘要锚点正文必须剥离');
    expect(decoded).not.toContain('顶层已删锚点快照');
    expect(decoded).not.toContain('doc-deleted');

    const parsed = JSON.parse(decoded.replace(/^data:\s*/, '').trim()) as Record<string, unknown>;
    expect(parsed.citationAnchor).toBeUndefined();
    expect((parsed.citations as Record<string, Record<string, unknown>>)?.['1']?.documentId).toBe(
      'doc-alive'
    );
    expect((parsed.citations as Record<string, Record<string, unknown>>)?.['2']).toBeUndefined();
  });

  it('tool_result 含合法顶层 citations 时仍继续校验嵌套 citationAnchor 与剥离快照', async () => {
    const { sanitizeReplayFrames } = await import('./run-stream');
    const unsafeNestedAnchor = new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: 'tool_result',
        callId: 'c-nested-bad',
        name: 'knowledge_search',
        status: 'success',
        summary: '完成',
        citations: {
          1: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-alive',
            documentName: '有效文档',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: null,
          },
        },
        citationAnchor: 'bad-anchor-shape',
      })}\n\n`
    );
    const badRes = sanitizeReplayFrames([unsafeNestedAnchor]);
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) {
      expect(badRes.reason).toBe('UNSAFE_CITATION_ANCHOR_SHAPE');
    }

    const nestedChunks = new TextEncoder().encode(
      `data: ${JSON.stringify({
        type: 'tool_result',
        callId: 'c-nested-ok',
        name: 'knowledge_search',
        status: 'success',
        summary: '完成',
        citations: {
          1: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-alive',
            documentName: '有效文档',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: null,
            snippet: '顶层快照必须剥离',
          },
        },
        chunks: [
          {
            chunkId: 'chk-2',
            citationAnchor: {
              knowledgeBaseId: 'kb-1',
              documentId: 'doc-alive',
              documentName: '有效文档',
              documentVersion: 1,
              chunkIndex: 0,
              pageNumber: 1,
              headingPath: null,
              snippet: '嵌套快照必须剥离',
            },
          },
        ],
      })}\n\n`
    );
    const okRes = sanitizeReplayFrames([nestedChunks]);
    expect(okRes.ok).toBe(true);
    if (!okRes.ok) return;
    const text = new TextDecoder().decode(okRes.frames[0]);
    expect(text).not.toContain('顶层快照必须剥离');
    expect(text).not.toContain('嵌套快照必须剥离');
    expect(text).toContain('doc-alive');
  });
});
