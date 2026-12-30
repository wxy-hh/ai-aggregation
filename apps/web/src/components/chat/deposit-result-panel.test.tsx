import { describe, it, expect, beforeEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DepositResultPanel, type DepositResultRecord } from './deposit-result-panel';
import { useChatStore } from '@/stores/chat-store';

const mockFetchWithAuth = vi.fn();
vi.mock('@/lib/api/client', () => ({
  fetchWithAuth: (...args: unknown[]) => mockFetchWithAuth(...args),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

describe('DepositResultPanel 保存后核验与切库追问（工单 25 / ADR-0107）', () => {
  const baseRecord: DepositResultRecord = {
    intentId: 'int_101',
    knowledgeBaseId: 'kb_fin',
    knowledgeBaseName: '财务知识库',
    assetKind: 'faq',
    title: '退款期限是多少？',
    targetFaqId: 'faq_101',
    conversationId: 'conv_88',
    writeDurationMs: 128,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useChatStore.getState().reset();
    useChatStore.setState({
      knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb_origin'] },
    });
  });

  it('先展示「已保存，等待验证」与写入耗时，自动核验通过后切换为「已可检索」且不改变原会话选库', async () => {
    let resolveVerify!: (val: unknown) => void;
    mockFetchWithAuth.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveVerify = resolve;
        })
    );

    render(<DepositResultPanel record={baseRecord} />);

    // 核验未返回前必须先看到「已保存，等待验证」与写入耗时
    expect(screen.getByTestId('deposit-result-panel')).toHaveTextContent('已保存，等待验证');
    expect(screen.getByTestId('deposit-write-duration')).toHaveTextContent('128');

    // 自动发起 /verify 请求
    expect(mockFetchWithAuth).toHaveBeenCalledWith(
      '/api/knowledge-bases/kb_fin/deposits/int_101/verify',
      expect.objectContaining({ method: 'POST' })
    );

    resolveVerify({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          intentId: 'int_101',
          knowledgeBaseId: 'kb_fin',
          assetKind: 'faq',
          status: 'saved',
          revoked: false,
          verificationStatus: 'verified',
          verificationLabel: '已可检索',
          reasonCode: 'verified',
          reason: '已命中本次保存的标准问答且一致。',
          queryUsed: '退款期限是多少？',
          verificationDurationMs: 64,
          verificationEpoch: 1,
          discardedStale: false,
          targetFaqId: 'faq_101',
          targetDocumentId: null,
          targetUrl: '/knowledge?kbId=kb_fin&tab=faqs&faqId=faq_101&fromChat=1&conversationId=conv_88',
        },
      }),
    });

    await waitFor(() => {
      expect(screen.getByTestId('deposit-status-badge')).toHaveTextContent('已可检索');
    });
    expect(screen.getByTestId('deposit-verify-duration')).toHaveTextContent('64');

    // 校验深链存在且原会话范围未被擅自修改
    const openLink = screen.getByRole('link', { name: '打开本次保存的条目' });
    expect(openLink).toHaveAttribute(
      'href',
      '/knowledge?kbId=kb_fin&tab=faqs&faqId=faq_101&fromChat=1&conversationId=conv_88'
    );
    expect(useChatStore.getState().knowledgeScope).toEqual({
      mode: 'explicit',
      knowledgeBaseIds: ['kb_origin'],
    });
  });

  it('核验失败时并列展示冲突依据与保留说明；补充问题重试仅调 /verify；主动点击才切到目标库追问', async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            intentId: 'int_101',
            knowledgeBaseId: 'kb_fin',
            assetKind: 'faq',
            status: 'saved',
            revoked: false,
            verificationStatus: 'verification_failed',
            verificationLabel: '核验失败',
            reasonCode: 'unresolved_conflict',
            reason: '存在同题标准问答未决冲突，暂不自动直出；已保存条目仍保留。',
            queryUsed: '退款期限是多少？',
            verificationDurationMs: 55,
            verificationEpoch: 1,
            discardedStale: false,
            targetFaqId: 'faq_101',
            targetDocumentId: null,
            targetUrl: '/knowledge?kbId=kb_fin&tab=faqs&faqId=faq_101&fromChat=1',
            conflictSummary: {
              status: 'unresolved',
              kind: 'faq_vs_faq',
              reason: '答案存在实质性差异',
              candidates: [
                { sourceType: 'faq', label: '标准问答 A', summary: '7 天内可退款' },
                { sourceType: 'faq', label: '标准问答 B', summary: '15 天内可退款' },
              ],
              followUpQuestions: ['请问适用商品类型是什么？'],
            },
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            intentId: 'int_101',
            knowledgeBaseId: 'kb_fin',
            assetKind: 'faq',
            status: 'saved',
            revoked: false,
            verificationStatus: 'verified',
            verificationLabel: '已可检索',
            reasonCode: 'verified',
            reason: '重试核验通过',
            queryUsed: '未拆封商品退款期限多久？',
            verificationDurationMs: 41,
            verificationEpoch: 2,
            discardedStale: false,
            targetFaqId: 'faq_101',
            targetDocumentId: null,
            targetUrl: '/knowledge?kbId=kb_fin&tab=faqs&faqId=faq_101&fromChat=1',
          },
        }),
      });

    render(<DepositResultPanel record={baseRecord} />);

    await waitFor(() => {
      expect(screen.getByTestId('deposit-status-badge')).toHaveTextContent('核验失败');
    });
    expect(screen.getByTestId('deposit-conflict-candidates')).toHaveTextContent('7 天内可退款');
    expect(screen.getByTestId('deposit-conflict-candidates')).toHaveTextContent('15 天内可退款');
    expect(screen.getByTestId('deposit-result-panel')).toHaveTextContent('已保存条目仍保留');

    // 补充核验问题并点击重试核验
    fireEvent.change(screen.getByTestId('deposit-custom-query-input'), {
      target: { value: '未拆封商品退款期限多久？' },
    });
    fireEvent.click(screen.getByTestId('deposit-retry-verify-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('deposit-status-badge')).toHaveTextContent('已可检索');
    });
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
    expect(mockFetchWithAuth).toHaveBeenLastCalledWith(
      '/api/knowledge-bases/kb_fin/deposits/int_101/verify',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ customQuery: '未拆封商品退款期限多久？' }),
      })
    );

    // 主动点击「切到目标库追问」才更新 knowledgeScope
    fireEvent.click(screen.getByRole('button', { name: '切到目标库追问' }));
    expect(useChatStore.getState().knowledgeScope).toEqual({
      mode: 'explicit',
      knowledgeBaseIds: ['kb_fin'],
    });
  });

  it('撤销本次保存：处理 409 DEPOSIT_ASSET_MODIFIED 跳转链接与 200 revoked 成功态', async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          success: false,
          code: 'DEPOSIT_ASSET_MODIFIED',
          error: '该条目已编辑，不能直接撤销',
          details: {
            manageUrl: '/knowledge?kbId=kb_fin&tab=faqs&faqId=faq_101&fromChat=1',
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: '已撤销',
          data: {
            outcome: 'revoked',
            alreadyRevoked: false,
            assetKind: 'faq',
            intentId: 'int_101',
            knowledgeBaseId: 'kb_fin',
            targetFaqId: 'faq_101',
            targetDocumentId: null,
            revokedAt: '2026-12-29T00:00:00.000Z',
          },
        }),
      });

    render(<DepositResultPanel record={baseRecord} autoVerify={false} />);

    fireEvent.click(screen.getByRole('button', { name: '撤销本次保存' }));
    await waitFor(() => {
      expect(screen.getByTestId('deposit-undo-error')).toHaveTextContent('已编辑');
    });
    const manageLink = screen.getByRole('link', { name: '前往知识库处理' });
    expect(manageLink).toHaveAttribute(
      'href',
      '/knowledge?kbId=kb_fin&tab=faqs&faqId=faq_101&fromChat=1'
    );

    // 再次模拟成功撤销
    fireEvent.click(screen.getByRole('button', { name: '撤销本次保存' }));
    await waitFor(() => {
      expect(screen.getByTestId('deposit-status-badge')).toHaveTextContent('已撤销');
    });
    expect(screen.getByTestId('deposit-result-panel')).toHaveTextContent('原对话与原产物已保留');
  });

  it('初始核验耗时为 0ms 时仍原样渲染，优先使用传入 targetUrl，且重试按钮初始非核验中态', () => {
    render(
      <DepositResultPanel
        autoVerify={false}
        record={{
          ...baseRecord,
          targetUrl: '/knowledge?kbId=custom-override',
          initialVerificationDurationMs: 0,
        }}
      />
    );

    expect(screen.getByTestId('deposit-verify-duration')).toHaveTextContent('0');
    expect(screen.getByRole('link', { name: '打开本次保存的条目' })).toHaveAttribute(
      'href',
      '/knowledge?kbId=custom-override'
    );
    expect(screen.getByTestId('deposit-retry-verify-btn')).not.toBeDisabled();
  });

  it('intentId 为空时不发起 /verify 请求，已撤销记录点击也不发请求，在途期间防并发重复提交', async () => {
    const first = render(
      <DepositResultPanel
        autoVerify={true}
        record={{
          ...baseRecord,
          intentId: '',
        }}
      />
    );
    expect(mockFetchWithAuth).not.toHaveBeenCalled();
    first.unmount();

    // 已撤销记录独立挂载时自动与手动均不得发起 /verify
    const second = render(
      <DepositResultPanel
        autoVerify={true}
        record={{
          ...baseRecord,
          intentId: 'int_rev',
          status: 'revoked',
        }}
      />
    );
    expect(mockFetchWithAuth).not.toHaveBeenCalled();
    second.unmount();

    // 在途请求未完成时重复触发仅发起 1 次
    let resolvePending!: (val: unknown) => void;
    mockFetchWithAuth.mockImplementationOnce(
      () => new Promise((resolve) => { resolvePending = resolve; })
    );
    render(
      <DepositResultPanel
        autoVerify={false}
        record={{
          ...baseRecord,
          intentId: 'int_inflight',
          status: 'saved',
        }}
      />
    );
    const retryBtn = screen.getByTestId('deposit-retry-verify-btn');
    fireEvent.click(retryBtn);
    fireEvent.click(retryBtn);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
    resolvePending({ ok: false, status: 500, json: async () => ({ success: false }) });
    await waitFor(() => {
      expect(screen.getByTestId('deposit-retry-verify-btn')).not.toBeDisabled();
    });
  });
});
