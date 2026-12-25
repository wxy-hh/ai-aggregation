import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
}));

vi.mock('./client', () => ({
  authFetch: mocks.authFetch,
}));

import {
  McpServerApiError,
  dryRunMcpTool,
  enableAllReadOnlyMcpTools,
  fetchMcpServerLogs,
  fetchMcpServerToolsDetail,
} from './mcp-servers';

describe('MCP 服务器前端 API 客户端（mcp-servers）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetchMcpServerToolsDetail 返回工具列表与全局配额（缺省兜底 0/8）', async () => {
    mocks.authFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: { tools: [{ toolName: 'ro_1' }], globalEnabledCount: 3, globalEnabledLimit: 8 },
        }),
        { status: 200 }
      )
    );
    const detail = await fetchMcpServerToolsDetail('srv-1');
    expect(detail.globalEnabledCount).toBe(3);
    expect(detail.globalEnabledLimit).toBe(8);
    expect(detail.tools).toHaveLength(1);

    mocks.authFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: {} }), { status: 200 })
    );
    const fallback = await fetchMcpServerToolsDetail('srv-1');
    expect(fallback).toEqual({ tools: [], globalEnabledCount: 0, globalEnabledLimit: 8 });
  });

  it('enableAllReadOnlyMcpTools 携带 enable_read_only_batch 并在 400/429 时抛出中文异常', async () => {
    mocks.authFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            updatedTools: ['ro_1'],
            globalEnabledCount: 4,
            globalEnabledLimit: 8,
            skippedAlreadyEnabled: false,
          },
        }),
        { status: 200 }
      )
    );
    const ok = await enableAllReadOnlyMcpTools('srv-1');
    expect(ok.updatedTools).toEqual(['ro_1']);
    expect(mocks.authFetch).toHaveBeenCalledWith(
      '/api/mcp-servers/srv-1/tools',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ action: 'enable_read_only_batch' }),
      })
    );

    mocks.authFetch.mockResolvedValueOnce(new Response('', { status: 429 }));
    await expect(enableAllReadOnlyMcpTools('srv-1')).rejects.toMatchObject({
      name: 'McpServerApiError',
      statusCode: 429,
      message: '请求过于频繁，请稍后再试',
    });
  });

  it('fetchMcpServerLogs 与 dryRunMcpTool 正确组装 URL/载荷并映射错误', async () => {
    mocks.authFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: { logs: [], total: 0, hasMore: false, stats: { totalCalls: 0, settledCalls: 0 } },
        }),
        { status: 200 }
      )
    );
    await fetchMcpServerLogs('srv-1', { limit: 20, offset: 20 });
    expect(mocks.authFetch).toHaveBeenCalledWith('/api/mcp-servers/srv-1/logs?limit=20&offset=20');

    mocks.authFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: { ok: true, statusCode: 200, durationMs: 42, outputPreview: 'ok', truncated: false },
        }),
        { status: 200 }
      )
    );
    const dryRes = await dryRunMcpTool('srv-1', { toolName: 'ro_1', args: { id: '1' } });
    expect(dryRes.ok).toBe(true);

    mocks.authFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, error: '参数校验失败' }), { status: 400 })
    );
    await expect(dryRunMcpTool('srv-1', { toolName: 'ro_1', args: {} })).rejects.toBeInstanceOf(
      McpServerApiError
    );
  });
});
