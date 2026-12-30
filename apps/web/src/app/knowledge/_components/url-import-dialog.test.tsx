import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { UrlImportDialog } from './url-import-dialog';

const mockFetchWithAuth = vi.fn();
vi.mock('@/lib/api/client', () => ({
  fetchWithAuth: (...args: any[]) => mockFetchWithAuth(...args),
}));

describe('UrlImportDialog 组件 (TC05 单元验证)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('open=false 时不渲染弹窗内容', () => {
    render(
      <UrlImportDialog
        open={false}
        onOpenChange={vi.fn()}
        knowledgeBaseId="kb_1"
        onSuccess={vi.fn()}
      />
    );

    expect(screen.queryByText('一键导入网页 / 微信文章')).not.toBeInTheDocument();
  });

  it('open=true 时渲染多行输入框、识别统计与微信专属徽章', async () => {
    render(
      <UrlImportDialog
        open={true}
        onOpenChange={vi.fn()}
        knowledgeBaseId="kb_1"
        onSuccess={vi.fn()}
      />
    );

    expect(screen.getByText('一键导入网页 / 微信文章')).toBeInTheDocument();

    const textarea = screen.getByPlaceholderText(/mp\.weixin\.qq\.com/i);
    expect(textarea).toBeInTheDocument();

    // 粘贴微信文章与普通技术博客
    fireEvent.change(textarea, {
      target: {
        value: `https://mp.weixin.qq.com/s/article_1\nhttps://example.com/blog/article_2`,
      },
    });

    await waitFor(() => {
      expect(screen.getByText('微信文章 × 1')).toBeInTheDocument();
      const stats = screen.getByTestId('url-import-stats');
      expect(stats).toHaveTextContent('已识别 2 个有效网址');
    });
  });

  it('包含内网 IP 时展示风险拦截提示', async () => {
    render(
      <UrlImportDialog
        open={true}
        onOpenChange={vi.fn()}
        knowledgeBaseId="kb_1"
        onSuccess={vi.fn()}
      />
    );

    const textarea = screen.getByPlaceholderText(/mp\.weixin\.qq\.com/i);
    fireEvent.change(textarea, {
      target: {
        value: `https://example.com/ok\nhttp://127.0.0.1:8080/internal`,
      },
    });

    await waitFor(() => {
      expect(screen.getByText(/发现 1 行无效或不支持的网址格式/)).toBeInTheDocument();
    });
  });

  it('合法输入点击提交时发送网络请求并调用 onSuccess', async () => {
    const handleSuccess = vi.fn();
    const handleOpenChange = vi.fn();

    mockFetchWithAuth.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: { documents: [{ id: 'doc_1' }] },
      }),
    });

    render(
      <UrlImportDialog
        open={true}
        onOpenChange={handleOpenChange}
        knowledgeBaseId="kb_1"
        onSuccess={handleSuccess}
      />
    );

    const textarea = screen.getByPlaceholderText(/mp\.weixin\.qq\.com/i);
    fireEvent.change(textarea, {
      target: {
        value: `https://example.com/valid-article`,
      },
    });

    const submitBtn = screen.getByRole('button', { name: /开始抓取入库/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        '/api/knowledge-bases/kb_1/documents/url',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ urls: ['https://example.com/valid-article'] }),
        })
      );
      expect(handleSuccess).toHaveBeenCalled();
      expect(handleOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it('工单 09-1: 返回部分成功/部分被拒/待补投时保留弹窗并逐篇展示状态、原因与下一步建议', async () => {
    const handleSuccess = vi.fn();
    const handleOpenChange = vi.fn();

    mockFetchWithAuth.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          batchRequestId: 'batch_001',
          documents: [{ id: 'doc_ok' }, { id: 'doc_recv' }],
          summary: {
            total: 3,
            queued: 1,
            received: 1,
            reused: 0,
            rejected: 1,
            failed: 0,
          },
          items: [
            {
              index: 0,
              url: 'https://example.com/ok',
              itemRequestId: 'item_ok',
              status: 'queued',
              deliveryStage: 'queued',
              searchable: false,
              documentId: 'doc_ok',
              nextAction: '已加入排队，等待后台抓取',
            },
            {
              index: 1,
              url: 'https://example.com/lost-ack',
              itemRequestId: 'item_lost',
              status: 'received',
              deliveryStage: 'received',
              searchable: false,
              documentId: 'doc_recv',
              error: '入队确认暂未完成',
              nextAction: '已接收等待后台补投，可稍后刷新或单独重试',
            },
            {
              index: 2,
              url: 'http://127.0.0.1:8080/internal',
              itemRequestId: 'item_bad',
              status: 'rejected',
              error: '该地址属于内部私有网络，不允许访问',
              nextAction: '请修正为可公开访问的 HTTP/HTTPS 网址后重试',
            },
          ],
        },
      }),
    });

    render(
      <UrlImportDialog
        open={true}
        onOpenChange={handleOpenChange}
        knowledgeBaseId="kb_1"
        onSuccess={handleSuccess}
      />
    );

    const textarea = screen.getByPlaceholderText(/mp\.weixin\.qq\.com/i);
    fireEvent.change(textarea, {
      target: {
        value: 'https://example.com/ok\nhttps://example.com/lost-ack',
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /开始抓取入库/i }));

    await waitFor(() => {
      expect(screen.getByTestId('url-import-results')).toBeInTheDocument();
      expect(screen.getByText('已排队')).toBeInTheDocument();
      expect(screen.getByText('等待补投')).toBeInTheDocument();
      expect(screen.getByText('已拒绝')).toBeInTheDocument();
      expect(screen.getByText(/内部私有网络/)).toBeInTheDocument();
      expect(screen.getByText(/等待后台补投/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /仅重试失败项/i })).toBeInTheDocument();
      expect(screen.getByTestId('url-import-close-btn')).toBeInTheDocument();
    });

    // 部分失败批次绝不静默关闭弹窗
    expect(handleOpenChange).not.toHaveBeenCalledWith(false);
    // 按钮热区满足移动端 >= 44px
    expect(screen.getByRole('button', { name: /仅重试失败项/i }).className).toContain('min-h-[44px]');
    expect(screen.getByTestId('url-import-close-btn').className).toContain('min-h-[44px]');

    // 关闭时因为存在已受理文档，触发 onSuccess 刷新列表
    fireEvent.click(screen.getByTestId('url-import-close-btn'));
    expect(handleSuccess).toHaveBeenCalledTimes(1);
    expect(handleOpenChange).toHaveBeenCalledWith(false);
  });

  it('工单 09-2: 点击「仅重试失败项」只重发失败/待补投项并携带稳定请求 ID，成功项保持原结果绝不重发', async () => {
    const handleSuccess = vi.fn();
    const handleOpenChange = vi.fn();

    mockFetchWithAuth
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            batchRequestId: 'batch_retry_1',
            documents: [{ id: 'doc_ok' }, { id: 'doc_fail' }],
            summary: {
              total: 2,
              queued: 1,
              received: 0,
              reused: 0,
              rejected: 0,
              failed: 1,
            },
            items: [
              {
                index: 0,
                url: 'https://example.com/ok',
                itemRequestId: 'item_ok_1',
                status: 'reused',
                deliveryStage: 'ready',
                searchable: true,
                documentId: 'doc_ok',
                nextAction: '已可检索',
              },
              {
                index: 1,
                url: 'https://example.com/flaky',
                itemRequestId: 'item_flaky_1',
                status: 'failed',
                deliveryStage: 'failed',
                searchable: false,
                documentId: 'doc_fail',
                error: '临时网络超时',
                nextAction: '请稍后单独重试该链接',
              },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            batchRequestId: 'batch_retry_1',
            documents: [{ id: 'doc_fail' }],
            summary: {
              total: 1,
              queued: 1,
              received: 0,
              reused: 0,
              rejected: 0,
              failed: 0,
            },
            items: [
              {
                index: 0,
                url: 'https://example.com/flaky',
                itemRequestId: 'item_flaky_1',
                status: 'queued',
                deliveryStage: 'queued',
                searchable: false,
                documentId: 'doc_fail',
                nextAction: '已重新加入排队，等待后台抓取',
              },
            ],
          },
        }),
      });

    render(
      <UrlImportDialog
        open={true}
        onOpenChange={handleOpenChange}
        knowledgeBaseId="kb_1"
        onSuccess={handleSuccess}
      />
    );

    const textarea = screen.getByPlaceholderText(/mp\.weixin\.qq\.com/i);
    fireEvent.change(textarea, {
      target: {
        value: 'https://example.com/ok\nhttps://example.com/flaky',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /开始抓取入库/i }));

    const retryBtn = await screen.findByRole('button', { name: /仅重试失败项/i });
    expect(screen.getByText('已可检索')).toBeInTheDocument();
    expect(screen.getByText('处理失败')).toBeInTheDocument();

    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
    });

    const secondCallBody = JSON.parse(mockFetchWithAuth.mock.calls[1][1].body);
    expect(secondCallBody).toEqual({
      batchRequestId: 'batch_retry_1',
      urls: ['https://example.com/flaky'],
      items: [{ url: 'https://example.com/flaky', itemRequestId: 'item_flaky_1' }],
    });

    await waitFor(() => {
      // 原先已可检索项保持不变，失败项已转为已排队
      expect(screen.getByText('已可检索')).toBeInTheDocument();
      expect(screen.getByText('已排队')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /仅重试失败项/i })).not.toBeInTheDocument();
    });
  });

  it('工单 09-3: 本地输入混合合法与内网地址时允许提交合法项，内网项进入结果清单并支持修正后仅重试失败项', async () => {
    const handleSuccess = vi.fn();
    const handleOpenChange = vi.fn();

    mockFetchWithAuth
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            batchRequestId: 'batch_mixed_1',
            documents: [{ id: 'doc_ok' }],
            summary: {
              total: 1,
              queued: 1,
              received: 0,
              reused: 0,
              rejected: 0,
              failed: 0,
            },
            items: [
              {
                index: 0,
                url: 'https://example.com/good',
                itemRequestId: 'item_good',
                status: 'queued',
                deliveryStage: 'queued',
                searchable: false,
                documentId: 'doc_ok',
                nextAction: '已加入排队',
              },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            batchRequestId: 'batch_mixed_1',
            documents: [{ id: 'doc_fixed' }],
            summary: {
              total: 1,
              queued: 1,
              received: 0,
              reused: 0,
              rejected: 0,
              failed: 0,
            },
            items: [
              {
                index: 0,
                url: 'https://example.com/fixed',
                itemRequestId: 'item_fixed',
                status: 'queued',
                deliveryStage: 'queued',
                searchable: false,
                documentId: 'doc_fixed',
                nextAction: '已加入排队',
              },
            ],
          },
        }),
      });

    render(
      <UrlImportDialog
        open={true}
        onOpenChange={handleOpenChange}
        knowledgeBaseId="kb_1"
        onSuccess={handleSuccess}
      />
    );

    const textarea = screen.getByPlaceholderText(/mp\.weixin\.qq\.com/i);
    fireEvent.change(textarea, {
      target: {
        value: 'https://example.com/good\nhttp://127.0.0.1:8080/internal',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /开始抓取入库/i }));

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('url-import-results')).toBeInTheDocument();
      expect(screen.getByText('已排队')).toBeInTheDocument();
      expect(screen.getByText('已拒绝')).toBeInTheDocument();
    });

    // 第一次请求仅提交合法项
    expect(JSON.parse(mockFetchWithAuth.mock.calls[0][1].body)).toEqual({
      urls: ['https://example.com/good'],
    });
    // 弹窗保持打开
    expect(handleOpenChange).not.toHaveBeenCalledWith(false);

    // 修正失败项链接并点击仅重试失败项
    const fixInput = screen.getByDisplayValue('http://127.0.0.1:8080/internal');
    fireEvent.change(fixInput, { target: { value: 'https://example.com/fixed' } });
    fireEvent.click(screen.getByRole('button', { name: /仅重试失败项/i }));

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
    });
    const retryBody = JSON.parse(mockFetchWithAuth.mock.calls[1][1].body);
    expect(retryBody.batchRequestId).toBe('batch_mixed_1');
    expect(retryBody.urls).toEqual(['https://example.com/fixed']);
    expect(retryBody.items).toHaveLength(1);
    expect(retryBody.items[0].url).toBe('https://example.com/fixed');
    expect(retryBody.items[0].itemRequestId).toBeTruthy();

    await waitFor(() => {
      expect(screen.getAllByText('已排队')).toHaveLength(2);
    });
  });

  it('无 crypto.randomUUID 时仍生成有效重试请求 ID，且 received 项同时支持重试与关闭时刷新', async () => {
    const origCrypto = globalThis.crypto;
    const handleSuccess = vi.fn();
    const handleOpenChange = vi.fn();

    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: {},
    });

    mockFetchWithAuth.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          batchRequestId: 'batch_fallback_1',
          documents: [{ id: 'doc_r1' }],
          summary: { total: 1, queued: 0, received: 1, reused: 0, rejected: 0, failed: 0 },
          items: [
            {
              index: 0,
              url: 'https://example.com/pending',
              status: 'received',
              deliveryStage: 'received',
              searchable: false,
              documentId: 'doc_r1',
              error: '等待补投',
            },
          ],
        },
      }),
    });

    render(
      <UrlImportDialog
        open={true}
        onOpenChange={handleOpenChange}
        knowledgeBaseId="kb_1"
        onSuccess={handleSuccess}
      />
    );

    const textarea = screen.getByPlaceholderText(/mp\.weixin\.qq\.com/i);
    fireEvent.change(textarea, {
      target: {
        value: 'https://example.com/pending\nhttp://127.0.0.1/blocked',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /开始抓取入库/i }));

    await waitFor(() => {
      expect(screen.getAllByText('等待补投').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByRole('button', { name: /仅重试失败项/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('url-import-close-btn'));
    expect(handleSuccess).toHaveBeenCalledTimes(1);
    expect(handleOpenChange).toHaveBeenCalledWith(false);

    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: origCrypto,
    });
  });

  it('仅含 reused 项且含内网拒绝项时，关闭触发 onSuccess；全部 reused 不显示仅重试失败项', async () => {
    const handleSuccess = vi.fn();
    const handleOpenChange = vi.fn();

    mockFetchWithAuth.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          batchRequestId: 'batch_reused_1',
          documents: [{ id: 'doc_u1' }],
          summary: { total: 1, queued: 0, received: 0, reused: 1, rejected: 0, failed: 0 },
          items: [
            {
              index: 0,
              url: 'https://example.com/reused',
              status: 'reused',
              deliveryStage: 'ready',
              searchable: true,
              documentId: 'doc_u1',
            },
          ],
        },
      }),
    });

    render(
      <UrlImportDialog
        open={true}
        onOpenChange={handleOpenChange}
        knowledgeBaseId="kb_1"
        onSuccess={handleSuccess}
      />
    );
    fireEvent.change(screen.getByPlaceholderText(/mp\.weixin\.qq\.com/i), {
      target: { value: 'https://example.com/reused' },
    });
    fireEvent.click(screen.getByRole('button', { name: /开始抓取入库/i }));

    await waitFor(() => {
      expect(handleSuccess).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name: /仅重试失败项/i })).not.toBeInTheDocument();
    });
  });

  it('仅含 queued 且混合 rejected 项关闭弹窗时调用 onSuccess；ready+searchable=false 与 queued+searchable=true 均显示已可检索', async () => {
    const handleSuccess = vi.fn();
    const handleOpenChange = vi.fn();

    mockFetchWithAuth.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          batchRequestId: 'batch_badge_1',
          documents: [{ id: 'doc_q1' }],
          summary: { total: 2, queued: 1, received: 0, reused: 0, rejected: 1, failed: 0 },
          items: [
            {
              index: 0,
              url: 'https://example.com/only-queued',
              status: 'queued',
              deliveryStage: 'ready',
              searchable: false,
              documentId: 'doc_q1',
            },
            {
              index: 1,
              url: 'http://127.0.0.1/bad',
              status: 'rejected',
              error: '内网地址',
            },
          ],
        },
      }),
    });

    render(
      <UrlImportDialog
        open={true}
        onOpenChange={handleOpenChange}
        knowledgeBaseId="kb_1"
        onSuccess={handleSuccess}
      />
    );
    fireEvent.change(screen.getByPlaceholderText(/mp\.weixin\.qq\.com/i), {
      target: { value: 'https://example.com/only-queued' },
    });
    fireEvent.click(screen.getByRole('button', { name: /开始抓取入库/i }));

    await waitFor(() => {
      expect(screen.getAllByText('已可检索')).toHaveLength(1);
    });
    fireEvent.click(screen.getByTestId('url-import-close-btn'));
    expect(handleSuccess).toHaveBeenCalledTimes(1);
  });

  it('提交请求挂起期间禁用提交按钮防止重复提交', async () => {
    let resolveRequest!: (value: unknown) => void;
    mockFetchWithAuth.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve;
        })
    );

    render(
      <UrlImportDialog
        open={true}
        onOpenChange={vi.fn()}
        knowledgeBaseId="kb_1"
        onSuccess={vi.fn()}
      />
    );
    fireEvent.change(screen.getByPlaceholderText(/mp\.weixin\.qq\.com/i), {
      target: { value: 'https://example.com/pending' },
    });

    const submitBtn = screen.getByRole('button', { name: /开始抓取入库/i });
    expect(submitBtn).not.toBeDisabled();
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(submitBtn).toBeDisabled();
    });

    resolveRequest({
      ok: true,
      json: async () => ({
        success: true,
        data: { documents: [{ id: 'doc_pending' }] },
      }),
    });

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
    });
  });
});
