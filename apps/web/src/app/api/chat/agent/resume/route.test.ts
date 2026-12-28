/**
 * Agent 重挂路由真实来源存活性校验测试 (route.test.ts · 工单 14 / ADR-0106)
 *
 * 验证 /api/chat/agent/resume 在切换前后断线重挂时，
 * 通过 @repo/db 的 evaluateKnowledgeSourceAvailability 核验每条引用来源，
 * 过滤已删除、已归档、版本过期及未授权来源，保留仍活跃来源且绝不重放引用原文副本。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetCurrentUser = vi.fn();
const mockEvaluateAvailability = vi.fn();
const mockRegistry = {
  ownerOf: vi.fn(),
  peekFrames: vi.fn(),
  subscribe: vi.fn(),
  abort: vi.fn(),
  start: vi.fn(),
};

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: (...args: unknown[]) => mockGetCurrentUser(...args),
}));

vi.mock('@repo/db', async () => {
  const actual = await vi.importActual<typeof import('@repo/db')>('@repo/db');
  return {
    ...actual,
    evaluateKnowledgeSourceAvailability: (...args: unknown[]) =>
      mockEvaluateAvailability(...args),
  };
});

vi.mock('../../_lib/agent/run-registry', () => ({
  getDefaultRunRegistry: () => mockRegistry,
}));

const encoder = new TextEncoder();

function makeSseFrame(payload: Record<string, unknown>): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
}

function parseSseEvents(text: string): Array<Record<string, unknown>> {
  return text
    .split('\n\n')
    .map((block) =>
      block
        .split('\n')
        .filter((line) => line.trimStart().startsWith('data:'))
        .map((line) => line.trimStart().slice(5).trimStart())
        .join('\n')
    )
    .filter(Boolean)
    .map((raw) => JSON.parse(raw) as Record<string, unknown>);
}

describe('GET /api/chat/agent/resume 真实 DB 活跃来源校验', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentUser.mockResolvedValue({ id: 'user_resume_1' });
    mockRegistry.ownerOf.mockReturnValue('user_resume_1');
  });

  it('重挂时过滤已删/归档/过期版本引用，仅保留 available 来源并剥离原文副本', async () => {
    const frames = [
      makeSseFrame({ type: 'text-delta', text: '旧答正文仍保留' }),
      makeSseFrame({
        type: 'citations',
        citations: {
          1: {
            knowledgeBaseId: 'kb_1',
            documentId: 'doc_alive',
            documentName: '活跃文档.md',
            documentVersion: 2,
            chunkIndex: 0,
            pageNumber: null,
            headingPath: '第一章',
            snippet: '应被剥离的原文副本',
          },
          2: {
            knowledgeBaseId: 'kb_1',
            documentId: 'doc_deleted',
            documentName: '已删文档.md',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: null,
            headingPath: '第二章',
            snippet: '绝不能重放的已删原文',
          },
          3: {
            knowledgeBaseId: 'kb_2',
            documentId: 'doc_archived',
            documentName: '归档文档.md',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: null,
            headingPath: '第三章',
          },
          4: {
            knowledgeBaseId: 'kb_1',
            documentId: 'doc_old_ver',
            documentName: '换版文档.md',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: null,
            headingPath: '第四章',
          },
        },
      }),
      makeSseFrame({ type: 'stream_end', outcome: 'success' }),
    ];

    mockRegistry.peekFrames.mockReturnValue(frames);
    mockRegistry.subscribe.mockReturnValue({
      frames,
      status: 'completed',
      unsubscribe: vi.fn(),
    });

    mockEvaluateAvailability.mockImplementation(
      async (params: { documentId: string }) => {
        if (params.documentId === 'doc_alive') return 'available';
        if (params.documentId === 'doc_deleted') return 'deleted';
        if (params.documentId === 'doc_archived') return 'archived';
        if (params.documentId === 'doc_old_ver') return 'version_superseded';
        return 'unauthorized_or_missing';
      }
    );

    const { GET } = await import('./route');
    const res = await GET(new Request('http://localhost/api/chat/agent/resume?runId=run_1'));
    expect(res.status).toBe(200);

    const text = await res.text();
    expect(text).not.toContain('应被剥离的原文副本');
    expect(text).not.toContain('绝不能重放的已删原文');
    expect(text).not.toContain('doc_deleted');
    expect(text).not.toContain('doc_archived');
    expect(text).not.toContain('doc_old_ver');

    const events = parseSseEvents(text);
    const citationEvent = events.find((ev) => ev.type === 'citations');
    expect(citationEvent).toBeDefined();
    const citations = citationEvent!.citations as Record<string, Record<string, unknown>>;
    expect(Object.keys(citations)).toEqual(['1']);
    expect(citations['1'].documentId).toBe('doc_alive');
    expect(citations['1'].snippet).toBeUndefined();

    expect(mockEvaluateAvailability).toHaveBeenCalledTimes(4);
    expect(mockEvaluateAvailability).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_resume_1',
        knowledgeBaseId: 'kb_1',
        documentId: 'doc_deleted',
        documentVersion: 1,
      })
    );
  });

  it('来源核验数据库异常时 fail-closed 不重放无法核验的引用', async () => {
    const frames = [
      makeSseFrame({
        type: 'citations',
        citations: {
          1: {
            knowledgeBaseId: 'kb_1',
            documentId: 'doc_err',
            documentName: '未知状态文档.md',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: null,
            headingPath: null,
          },
        },
      }),
      makeSseFrame({ type: 'stream_end', outcome: 'success' }),
    ];

    mockRegistry.peekFrames.mockReturnValue(frames);
    mockRegistry.subscribe.mockReturnValue({
      frames,
      status: 'completed',
      unsubscribe: vi.fn(),
    });
    mockEvaluateAvailability.mockRejectedValueOnce(new Error('DB 连接抖动'));

    const { GET } = await import('./route');
    const res = await GET(new Request('http://localhost/api/chat/agent/resume?runId=run_2'));
    expect(res.status).toBe(200);

    const text = await res.text();
    expect(text).not.toContain('doc_err');
    const events = parseSseEvents(text);
    const citationEvent = events.find((ev) => ev.type === 'citations');
    expect(citationEvent?.citations).toBeUndefined();
  });
});
