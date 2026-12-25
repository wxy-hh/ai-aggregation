import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Artifact } from '@repo/shared';
import { ArtifactSendToolDialog } from './artifact-send-tool-dialog';

const mocks = vi.hoisted(() => ({
  fetchAgentTools: vi.fn(),
  dispatchArtifactToTool: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('@/lib/api/agent-tools', () => ({
  fetchAgentTools: mocks.fetchAgentTools,
}));

vi.mock('@/lib/api/artifact-dispatch', () => ({
  dispatchArtifactToTool: mocks.dispatchArtifactToTool,
}));

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: vi.fn(),
  },
}));

const SAMPLE_ARTIFACT: Artifact = {
  id: 'art-1',
  type: 'markdown',
  title: '季度技术复盘',
  content: '# 核心亮点\n\n稳定性提升至 99.95%',
  status: 'complete',
};

describe('ArtifactSendToolDialog 一键直发弹窗', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchAgentTools.mockResolvedValue([
      {
        id: 'wh-wecom',
        userId: 'u1',
        name: '企微值班群',
        callName: 'wecom_bot',
        description: '企业微信通知',
        url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo',
        method: 'POST',
        hasAuthHeaderValue: false,
        authHeaderName: null,
        params: [{ name: 'content', type: 'string', required: true }],
        enabled: true,
        requiresApproval: true,
        requiredKeyword: '周报',
        createdAt: '2026-12-25T00:00:00Z',
        updatedAt: '2026-12-25T00:00:00Z',
      },
      {
        id: 'wh-get',
        userId: 'u1',
        name: '只读 GET 工具',
        callName: 'get_info',
        description: 'GET 不支持直发',
        url: 'https://hooks.example.com/get',
        method: 'GET',
        hasAuthHeaderValue: false,
        authHeaderName: null,
        params: [{ name: 'text', type: 'string', required: true }],
        enabled: true,
        requiresApproval: false,
        createdAt: '2026-12-25T00:00:00Z',
        updatedAt: '2026-12-25T00:00:00Z',
      },
    ]);
    mocks.dispatchArtifactToTool.mockResolvedValue({
      targetKind: 'webhook',
      targetId: 'wh-wecom',
      targetName: '企微值班群',
      summary: '发送成功（HTTP 200）',
      statusCode: 200,
      truncated: false,
    });
  });

  it('展示确定性预览、实时字节计数与 requiredKeyword 提醒，超限禁用发送，确认直发成功', async () => {
    const onOpenChange = vi.fn();
    render(
      <ArtifactSendToolDialog open onOpenChange={onOpenChange} artifact={SAMPLE_ARTIFACT} />
    );

    expect(await screen.findByDisplayValue('季度技术复盘')).toBeInTheDocument();
    expect(screen.getByTestId('dispatch-byte-counter')).toHaveTextContent('/ 3800 字节');
    expect(screen.getByTestId('dispatch-keyword-hint')).toHaveTextContent('尚未命中');

    // 超限禁用发送按钮
    const bodyInput = screen.getByTestId('dispatch-body-input');
    fireEvent.change(bodyInput, { target: { value: '字'.repeat(1500) } });
    expect(screen.getByTestId('confirm-dispatch-btn')).toBeDisabled();

    // 恢复合规且命中关键词后可发送
    fireEvent.change(bodyInput, { target: { value: '【周报】稳定性提升至 99.95%' } });
    expect(screen.getByTestId('dispatch-keyword-hint')).toHaveTextContent('已包含必填关键词');
    expect(screen.getByTestId('confirm-dispatch-btn')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('confirm-dispatch-btn'));
    await waitFor(() => {
      expect(mocks.dispatchArtifactToTool).toHaveBeenCalledWith(
        expect.objectContaining({
          artifactId: 'art-1',
          targetKind: 'webhook',
          targetId: 'wh-wecom',
          overrides: {
            title: '季度技术复盘',
            body: '【周报】稳定性提升至 99.95%',
          },
        })
      );
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已发送至「企微值班群」');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('支持 table 与 code 产物类型直发映射', async () => {
    render(
      <ArtifactSendToolDialog
        open
        onOpenChange={() => {}}
        artifact={{ id: 'art-t', type: 'table', title: '数据表', content: '|a|b|\n|1|2|', status: 'complete' }}
      />
    );
    await screen.findByDisplayValue('数据表');
    fireEvent.click(screen.getByTestId('confirm-dispatch-btn'));
    await waitFor(() => {
      expect(mocks.dispatchArtifactToTool).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'table', targetId: 'wh-wecom' })
      );
    });

    render(
      <ArtifactSendToolDialog
        open
        onOpenChange={() => {}}
        artifact={{ id: 'art-c', type: 'code', title: '脚本', content: 'console.log(1)', status: 'complete' }}
      />
    );
    await screen.findByDisplayValue('脚本');
    fireEvent.click(screen.getAllByTestId('confirm-dispatch-btn')[1]!);
    await waitFor(() => {
      expect(mocks.dispatchArtifactToTool).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'code', targetId: 'wh-wecom' })
      );
    });
  });

  it('加载期间显示加载提示，且默认跳过停用和不支持工具选中首个可用 POST 工具', async () => {
    let resolveList!: (val: unknown) => void;
    mocks.fetchAgentTools.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        })
    );

    render(
      <ArtifactSendToolDialog open onOpenChange={() => {}} artifact={SAMPLE_ARTIFACT} />
    );
    expect(screen.getByText('正在加载工具…')).toBeInTheDocument();

    resolveList([
      {
        id: 'wh-disabled',
        userId: 'u1',
        name: '已停用 POST 工具',
        callName: 'disabled_post',
        description: '停用状态不应默认选中',
        url: 'https://hooks.example.com/disabled',
        method: 'POST',
        hasAuthHeaderValue: false,
        authHeaderName: null,
        params: [{ name: 'content', type: 'string', required: true }],
        enabled: false,
        requiresApproval: true,
        createdAt: '2026-12-25T00:00:00Z',
        updatedAt: '2026-12-25T00:00:00Z',
      },
      {
        id: 'wh-get',
        userId: 'u1',
        name: '只读 GET 工具',
        callName: 'get_info',
        description: 'GET 不支持直发',
        url: 'https://hooks.example.com/get',
        method: 'GET',
        hasAuthHeaderValue: false,
        authHeaderName: null,
        params: [{ name: 'text', type: 'string', required: true }],
        enabled: true,
        requiresApproval: false,
        createdAt: '2026-12-25T00:00:00Z',
        updatedAt: '2026-12-25T00:00:00Z',
      },
      {
        id: 'wh-wecom',
        userId: 'u1',
        name: '企微值班群',
        callName: 'wecom_bot',
        description: '企业微信通知',
        url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo',
        method: 'POST',
        hasAuthHeaderValue: false,
        authHeaderName: null,
        params: [{ name: 'content', type: 'string', required: true }],
        enabled: true,
        requiresApproval: true,
        createdAt: '2026-12-25T00:00:00Z',
        updatedAt: '2026-12-25T00:00:00Z',
      },
    ]);

    await waitFor(() => {
      expect(screen.getByTestId('dispatch-tool-select')).toHaveValue('wh-wecom');
    });
  });

  it('关闭态不提前拉取工具列表', () => {
    render(
      <ArtifactSendToolDialog open={false} onOpenChange={() => {}} artifact={SAMPLE_ARTIFACT} />
    );
    expect(mocks.fetchAgentTools).not.toHaveBeenCalled();
  });

  it('无可用工具时引导前往 /tools#webhook', async () => {
    mocks.fetchAgentTools.mockResolvedValueOnce([]);
    render(
      <ArtifactSendToolDialog open onOpenChange={() => {}} artifact={SAMPLE_ARTIFACT} />
    );
    const link = await screen.findByRole('link', { name: /前往我的工具添加/ });
    expect(link).toHaveAttribute('href', '/tools#webhook');
  });

  it('dispatchArtifactToTool 真实封装覆盖 429、字段级错误与成功载荷解析', async () => {
    const actual = await vi.importActual<typeof import('@/lib/api/artifact-dispatch')>(
      '@/lib/api/artifact-dispatch'
    );
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      fetchSpy.mockResolvedValueOnce(new Response('', { status: 429 }));
      await expect(
        actual.dispatchArtifactToTool({
          artifactId: 'a1',
          title: 't',
          content: 'c',
          type: 'markdown',
          targetKind: 'webhook',
          targetId: 'w1',
        })
      ).rejects.toThrow('发送过于频繁，请稍后再试');

      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            error: '参数错误',
            details: { errors: { content: ['   ', '正文格式非法'] } },
          }),
          { status: 400 }
        )
      );
      await expect(
        actual.dispatchArtifactToTool({
          artifactId: 'a1',
          title: 't',
          content: 'c',
          type: 'markdown',
          targetKind: 'webhook',
          targetId: 'w1',
        })
      ).rejects.toThrow('正文格式非法');

      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false, error: '业务拒绝' }), { status: 200 })
      );
      await expect(
        actual.dispatchArtifactToTool({
          artifactId: 'a1',
          title: 't',
          content: 'c',
          type: 'markdown',
          targetKind: 'webhook',
          targetId: 'w1',
        })
      ).rejects.toThrow('业务拒绝');

      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false, error: '目标工具已停用' }), { status: 400 })
      );
      await expect(
        actual.dispatchArtifactToTool({
          artifactId: 'a1',
          title: 't',
          content: 'c',
          type: 'markdown',
          targetKind: 'webhook',
          targetId: 'w1',
        })
      ).rejects.toThrow('目标工具已停用');

      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              targetKind: 'webhook',
              targetId: 'w1',
              targetName: '飞书群',
              summary: '成功',
              statusCode: 200,
              truncated: false,
            },
          }),
          { status: 200 }
        )
      );
      const res = await actual.dispatchArtifactToTool({
        artifactId: 'a1',
        title: 't',
        content: 'c',
        type: 'markdown',
        targetKind: 'webhook',
        targetId: 'w1',
      });
      expect(res.targetName).toBe('飞书群');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
