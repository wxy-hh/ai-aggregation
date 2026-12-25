/**
 * agent-tools API 客户端 stats 与 logs 扩展测试（工单 03）
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
}));

vi.mock('./client', () => ({
  authFetch: mocks.authFetch,
}));

import {
  fetchAgentToolStats,
  fetchAgentToolLogs,
  fetchAgentTools,
  fetchAgentToolsWithStats,
  testAgentToolConnection,
  dryRunAgentTool,
  AgentToolApiError,
} from './agent-tools';

describe('agent-tools client stats & logs API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('fetchAgentToolStats', () => {
    it('成功获取工具调用统计数据', async () => {
      const mockStats = {
        totalCalls: 10,
        successRate: 90,
        avgDurationMs: 120,
        lastCalledAt: '2026-10-10T10:00:00.000Z',
        lastErrorSummary: '连接超时',
      };

      mocks.authFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: mockStats }),
      });

      const stats = await fetchAgentToolStats('tool_123');
      expect(stats).toEqual(mockStats);
      expect(mocks.authFetch).toHaveBeenCalledWith('/api/agent-tools/tool_123/stats');
    });

    it('遭遇 429 限流时抛出对应 AgentToolApiError', async () => {
      mocks.authFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
      });

      await expect(fetchAgentToolStats('tool_123')).rejects.toThrow(AgentToolApiError);
    });

    it('服务器返回 404 时抛出错误', async () => {
      mocks.authFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ error: '工具不存在', errorCode: 'NOT_FOUND' }),
      });

      await expect(fetchAgentToolStats('tool_123')).rejects.toThrow('工具不存在');
    });
  });

  describe('fetchAgentToolLogs', () => {
    it('成功倒序分页获取调用明细', async () => {
      const mockLogsResponse = {
        logs: [
          {
            id: 'call_1',
            method: 'POST',
            statusCode: 200,
            durationMs: 150,
            outcome: 'success',
            errorKind: null,
            createdAt: '2026-10-10T12:00:00.000Z',
          },
        ],
        total: 1,
        hasMore: false,
      };

      mocks.authFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: mockLogsResponse }),
      });

      const res = await fetchAgentToolLogs('tool_123', { limit: 15, offset: 30 });
      expect(res).toEqual(mockLogsResponse);
      expect(mocks.authFetch).toHaveBeenCalledWith(
        '/api/agent-tools/tool_123/logs?limit=15&offset=30'
      );
    });

    it('不传分页参数时默认不带多余 query', async () => {
      mocks.authFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { logs: [], total: 0, hasMore: false } }),
      });

      await fetchAgentToolLogs('tool_123');
      expect(mocks.authFetch).toHaveBeenCalledWith('/api/agent-tools/tool_123/logs');
    });
  });

  describe('fetchAgentToolsWithStats（ADR-0080 单次取数）', () => {
    /** 列表响应中的单个工具夹具 */
    const mockTool = {
      id: 'tool_1',
      userId: 'user_1',
      name: '查询订单',
      callName: 'query_order',
      description: '描述',
      url: 'https://api.example.com/orders',
      method: 'POST',
      authHeaderName: null,
      hasAuthHeaderValue: false,
      params: [],
      enabled: true,
      requiresApproval: false,
      createdAt: '2026-10-01T12:00:00.000Z',
      updatedAt: '2026-10-01T12:00:00.000Z',
    };

    it('请求带 includeStats=1 的列表端点并返回工具与指标', async () => {
      const mockStats = {
        tool_1: {
          totalCalls: 3,
          successRate: 66.7,
          avgDurationMs: 120,
          lastCalledAt: '2026-10-10T12:00:00.000Z',
          lastErrorSummary: '连接超时',
        },
      };

      mocks.authFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { tools: [mockTool], stats: mockStats } }),
      });

      const res = await fetchAgentToolsWithStats();

      expect(mocks.authFetch).toHaveBeenCalledWith('/api/agent-tools?includeStats=1');
      expect(res.tools).toHaveLength(1);
      expect(res.stats?.tool_1.totalCalls).toBe(3);
      expect(res.stats?.tool_1.lastErrorSummary).toBe('连接超时');
    });

    it('服务端返回 stats=null 时原样透传 null（指标整体不可得 ≠ 零调用）', async () => {
      mocks.authFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { tools: [mockTool], stats: null } }),
      });

      const res = await fetchAgentToolsWithStats();

      // 不得被压成空 map：那会让调用方把「不可得」误当作「零调用」
      expect(res.stats).toBeNull();
      expect(res.tools).toHaveLength(1);
    });

    it('遭遇 429 限流时抛出对应 AgentToolApiError', async () => {
      mocks.authFetch.mockResolvedValue({ ok: false, status: 429 });

      await expect(fetchAgentToolsWithStats()).rejects.toThrow(AgentToolApiError);
      await expect(fetchAgentToolsWithStats()).rejects.toThrow('请求过于频繁，请稍后再试');
    });

    it('非 429 失败时透传服务端的中文错误文案与状态码', async () => {
      mocks.authFetch.mockResolvedValue({
        ok: false,
        status: 503,
        json: async () => ({ error: '工具列表服务暂不可用', errorCode: 'SERVICE_UNAVAILABLE' }),
      });

      await expect(fetchAgentToolsWithStats()).rejects.toThrow('工具列表服务暂不可用');

      const error = await fetchAgentToolsWithStats().catch((err: unknown) => err);
      expect(error).toBeInstanceOf(AgentToolApiError);
      expect((error as AgentToolApiError).statusCode).toBe(503);
      expect((error as AgentToolApiError).errorCode).toBe('SERVICE_UNAVAILABLE');
    });

    it('响应体不可解析时退回到默认中文错误文案', async () => {
      mocks.authFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => {
          throw new Error('响应体不是 JSON');
        },
      });

      await expect(fetchAgentToolsWithStats()).rejects.toThrow('获取工具列表失败');
    });

    it('fetchAgentTools 仍请求不带参数的列表端点（对话页零影响）', async () => {
      mocks.authFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { tools: [] } }),
      });

      await fetchAgentTools();
      expect(mocks.authFetch).toHaveBeenCalledWith('/api/agent-tools');
    });
  });

  describe('dryRunAgentTool 与 testAgentToolConnection 三态错误兜底（T2）', () => {
    it('dryRunAgentTool 成功返回试运行结果', async () => {
      const mockResult = {
        ok: true,
        statusCode: 200,
        durationMs: 35,
        errorKind: null,
        summary: '调用成功 (HTTP 200)',
        businessError: null,
        requestPreview: {
          method: 'POST' as const,
          url: 'https://api.example.com/hook',
          headers: {},
          body: '{"text":"hi"}',
        },
        responsePreview: '{"ok":true}',
        responseTruncated: false,
      };
      mocks.authFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: mockResult }),
      });

      const res = await dryRunAgentTool({
        url: 'https://api.example.com/hook',
        method: 'POST',
        sampleArgs: { text: 'hi' },
      });
      expect(res).toEqual(mockResult);
      expect(mocks.authFetch).toHaveBeenCalledWith(
        '/api/agent-tools/dry-run',
        expect.objectContaining({ method: 'POST' })
      );
    });

    it('dryRunAgentTool 遇到 429 与 400 透传状态码、errorCode 与 fieldErrors', async () => {
      mocks.authFetch.mockResolvedValueOnce({ ok: false, status: 429 });
      await expect(
        dryRunAgentTool({ url: 'https://api.example.com/hook', method: 'POST' })
      ).rejects.toMatchObject({ statusCode: 429, errorCode: 'TOO_MANY_REQUESTS' });

      mocks.authFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({
          error: '草稿地址与已保存工具不同源',
          errorCode: 'CREDENTIAL_ORIGIN_MISMATCH',
          details: { errors: { url: ['跨域名拒绝复用旧凭证'] } },
        }),
      });
      await expect(
        dryRunAgentTool({ url: 'https://other.example.org/hook', method: 'POST' })
      ).rejects.toMatchObject({
        statusCode: 400,
        errorCode: 'CREDENTIAL_ORIGIN_MISMATCH',
        fieldErrors: { url: ['跨域名拒绝复用旧凭证'] },
      });

      mocks.authFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });
      await expect(
        dryRunAgentTool({ url: 'https://api.example.com/hook', method: 'POST' })
      ).rejects.toMatchObject({
        statusCode: 500,
        message: '试运行失败，请稍后重试',
      });
    });

    it('testAgentToolConnection 在 429/500 分支均补齐 level=error 与 message', async () => {
      mocks.authFetch.mockResolvedValueOnce({ ok: false, status: 429 });
      expect(await testAgentToolConnection('tool_1')).toEqual({
        reachable: false,
        level: 'error',
        reason: '操作过于频繁，请稍后再试',
        message: '操作过于频繁，请稍后再试',
      });

      mocks.authFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: '服务异常' }),
      });
      expect(await testAgentToolConnection('tool_1')).toEqual({
        reachable: false,
        level: 'error',
        reason: '服务异常',
        message: '服务异常',
      });
    });
  });
});
