import { describe, it, expect, beforeEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DistillFaqDialog } from './distill-faq-dialog';
import type { Message } from '@/types/chat-message';
import { toast } from 'sonner';

const mockFetchWithAuth = vi.fn();
vi.mock('@/lib/api/client', () => ({
  fetchWithAuth: (...args: any[]) => mockFetchWithAuth(...args),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

describe('DistillFaqDialog 组件交互 (工单 24 / ADR-0107)', () => {
  const baseMessage: Message = {
    id: 'msg_101',
    role: 'assistant',
    content: '2025 年差旅报销标准为 500 元/天。',
    deliveryState: 'complete',
    citations: {
      1: {
        knowledgeBaseId: 'kb_1',
        documentId: 'doc_1',
        documentName: '财务报销制度',
        documentVersion: 2,
        chunkIndex: 0,
        pageNumber: 1,
        headingPath: '第 1 节',
      },
    },
    sourceProof: {
      messageId: 'msg_101',
      mode: 'kb_grounded',
      sources: [{ knowledgeBaseId: 'kb_1', documentId: 'doc_1', documentVersion: 2 }],
      faqIds: [],
      token: 'proof_tok_1',
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: [{ id: 'kb_1', name: '财务知识库' }],
          }),
        };
      }
      if (url === '/api/chat/distill-faq') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              question: '2025 年差旅报销标准是多少？',
              answer: '2025 年差旅报销标准为 500 元/天。',
              similarQuestions: ['2025 出差补贴多少'],
              isFallback: false,
            },
          }),
        };
      }
      if (url.includes('/faqs')) {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            success: true,
            data: { id: 'faq_new_1' },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    });
  });

  it('断言 1: open=false 时不预请求提炼或知识库接口', () => {
    render(
      <DistillFaqDialog
        open={false}
        onOpenChange={vi.fn()}
        userQuery="2025 报销标准"
        aiResponse="500 元/天"
        sourceMessage={baseMessage}
      />
    );
    expect(mockFetchWithAuth).not.toHaveBeenCalled();
  });

  it('断言 2: 展示来源与目标核对区并提示修改草稿不解除来源约束；取消不写入', async () => {
    const onOpenChange = vi.fn();
    render(
      <DistillFaqDialog
        open={true}
        onOpenChange={onOpenChange}
        userQuery="2025 报销标准"
        aiResponse="500 元/天"
        sessionId="sess_1"
        sourceMessage={baseMessage}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('draft-review-summary')).toBeInTheDocument();
    });
    const summary = screen.getByTestId('draft-review-summary');
    expect(summary).toHaveTextContent('财务知识库');
    expect(summary).toHaveTextContent('财务报销制度');
    expect(summary).toHaveTextContent('v2');
    expect(summary).toHaveTextContent('修改草稿不解除来源约束');

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(
      mockFetchWithAuth.mock.calls.some((call) => String(call[0]).includes('/faqs'))
    ).toBe(false);
  });

  it('断言 3: 中断回答必须勾选完整性确认后才可提交，且绝不改变原消息状态', async () => {
    const stoppedMessage: Message = {
      ...baseMessage,
      id: 'msg_stopped',
      deliveryState: 'stopped',
      stopped: true,
    };

    render(
      <DistillFaqDialog
        open={true}
        onOpenChange={vi.fn()}
        userQuery="如何报销"
        aiResponse="登录财务系统提交"
        sessionId="sess_2"
        sourceMessage={stoppedMessage}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('draft-incomplete-warning')).toBeInTheDocument();
    });

    const checkbox = screen.getByTestId('completeness-confirm-checkbox');
    const confirmBtn = screen.getByTestId('confirm-distill-faq-btn');
    expect(confirmBtn).toBeDisabled();

    fireEvent.click(checkbox);
    expect(confirmBtn).not.toBeDisabled();

    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('已保存，等待验证');
    });

    const faqCall = mockFetchWithAuth.mock.calls.find((c) => String(c[0]).includes('/faqs'));
    expect(faqCall).toBeTruthy();
    const payload = JSON.parse(faqCall![1].body as string);
    expect(payload.completenessConfirmed).toBe(true);
    expect(payload.sourceDeliveryState).toBe('stopped');
    expect(payload.sourceMessageId).toBe('msg_stopped');
    expect(payload.sourceSessionId).toBe('sess_2');
    expect(payload.saveMode).toBe('default');
    expect(payload.operationKey).toBeTruthy();
    expect(payload.provenance).toEqual({
      sourceKnowledgeBaseId: 'kb_1',
      sourceDocumentId: 'doc_1',
      sourceDocumentVersion: 2,
    });
    expect(stoppedMessage.deliveryState).toBe('stopped');
  });

  it('断言 4: 部分有据与未完成并存时两项警告与门禁同时生效', async () => {
    const bothMsg: Message = {
      ...baseMessage,
      id: 'msg_both',
      deliveryState: 'incomplete',
      evidenceGap: { partial: true, missingSummary: '缺少 2026 Q4 数据' },
    };

    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [{ id: 'kb_1', name: '财务知识库' }] }),
        };
      }
      if (url === '/api/chat/distill-faq') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              question: '2025 与 2026 Q4 报销标准是多少？',
              answer: '2025 年为 500 元/天。',
              similarQuestions: ['2026 Q4 出差补贴多少'],
              isFallback: false,
            },
          }),
        };
      }
      return { ok: true, status: 201, json: async () => ({ success: true, data: { id: 'faq_1' } }) };
    });

    render(
      <DistillFaqDialog
        open={true}
        onOpenChange={vi.fn()}
        userQuery="2025 与 2026 Q4 报销标准"
        aiResponse="2025 年为 500 元/天"
        sourceMessage={bothMsg}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('draft-incomplete-warning')).toBeInTheDocument();
      expect(screen.getByTestId('draft-partial-evidence-warning')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('completeness-confirm-checkbox'));
    fireEvent.click(screen.getByTestId('confirm-distill-faq-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('draft-validation-error')).toHaveTextContent('2026 Q4');
    });
    expect(
      mockFetchWithAuth.mock.calls.some((c) => String(c[0]).includes('/faqs'))
    ).toBe(false);
  });

  it('断言 5: 提炼降级时展示原文仅供对照面板且相似问留空', async () => {
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [{ id: 'kb_1', name: '财务知识库' }] }),
        };
      }
      if (url === '/api/chat/distill-faq') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              question: '口语化原问题',
              answer: '口语化原回答',
              similarQuestions: [],
              isFallback: true,
              fallbackReferenceOnly: true,
              referenceOriginalQuery: '请问口语化原问题？',
              referenceOriginalAnswer: '口语化原回答',
            },
          }),
        };
      }
      return { ok: true, status: 201, json: async () => ({ success: true, data: { id: 'faq_1' } }) };
    });

    render(
      <DistillFaqDialog
        open={true}
        onOpenChange={vi.fn()}
        userQuery="请问口语化原问题？"
        aiResponse="口语化原回答"
        sourceMessage={baseMessage}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('distill-fallback-reference')).toBeInTheDocument();
    });
    expect(screen.getByTestId('distill-fallback-reference')).toHaveTextContent('原文仅供对照');
    expect(screen.queryAllByTestId('similar-question-badge')).toHaveLength(0);
  });

  it('断言 6: 遇 409 ALREADY_DEPOSITED 先展示已有条目，点击另存为独立副本才换新 operationKey 与 save_as_new 提交', async () => {
    let faqAttempt = 0;
    mockFetchWithAuth.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [{ id: 'kb_1', name: '财务知识库' }] }),
        };
      }
      if (url === '/api/chat/distill-faq') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              question: '2025 年差旅报销标准是多少？',
              answer: '500 元/天。',
              similarQuestions: [],
              isFallback: false,
            },
          }),
        };
      }
      if (url.includes('/faqs')) {
        faqAttempt += 1;
        if (faqAttempt === 1) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              success: false,
              code: 'ALREADY_DEPOSITED',
              error: '该内容已保存',
              details: {
                existingItems: [
                  { id: 'faq_old_1', question: '2025 年差旅报销标准是多少？', knowledgeBaseName: '财务知识库' },
                ],
              },
            }),
          };
        }
        return {
          ok: true,
          status: 201,
          json: async () => ({ success: true, data: { id: 'faq_copy_2' }, bodyEcho: init?.body }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    });

    render(
      <DistillFaqDialog
        open={true}
        onOpenChange={vi.fn()}
        userQuery="2025 报销标准"
        aiResponse="500 元/天"
        sourceMessage={baseMessage}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('confirm-distill-faq-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('confirm-distill-faq-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('existing-deposit-items')).toBeInTheDocument();
    });
    expect(screen.getByTestId('existing-deposit-items')).toHaveTextContent('2025 年差旅报销标准是多少？');

    fireEvent.click(screen.getByTestId('save-as-new-btn'));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('已保存，等待验证');
    });

    const faqCalls = mockFetchWithAuth.mock.calls.filter((c) => String(c[0]).includes('/faqs'));
    expect(faqCalls).toHaveLength(2);
    const firstBody = JSON.parse(faqCalls[0][1].body as string);
    const secondBody = JSON.parse(faqCalls[1][1].body as string);
    expect(firstBody.saveMode).toBe('default');
    expect(secondBody.saveMode).toBe('save_as_new');
    expect(secondBody.operationKey).not.toBe(firstBody.operationKey);
  });

  it('断言 7: 202 处理中与 200 revoked 状态如实提示', async () => {
    let mode: 'pending' | 'revoked' = 'pending';
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [{ id: 'kb_1', name: '财务知识库' }] }),
        };
      }
      if (url === '/api/chat/distill-faq') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { question: '问题', answer: '答案', similarQuestions: [], isFallback: false },
          }),
        };
      }
      if (url.includes('/faqs')) {
        if (mode === 'pending') {
          return { ok: true, status: 202, json: async () => ({ success: true, data: { status: 'pending' } }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { depositIntent: { revoked: true } } }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    });

    const { rerender } = render(
      <DistillFaqDialog
        open={true}
        onOpenChange={vi.fn()}
        userQuery="问题"
        aiResponse="答案"
        sourceMessage={baseMessage}
      />
    );

    await waitFor(() => expect(screen.getByTestId('confirm-distill-faq-btn')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('confirm-distill-faq-btn'));
    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('正在保存处理中'));
    });

    mode = 'revoked';
    rerender(
      <DistillFaqDialog
        open={false}
        onOpenChange={vi.fn()}
        userQuery="问题"
        aiResponse="答案"
        sourceMessage={baseMessage}
      />
    );
    rerender(
      <DistillFaqDialog
        open={true}
        onOpenChange={vi.fn()}
        userQuery="问题"
        aiResponse="答案"
        sourceMessage={baseMessage}
      />
    );
    await waitFor(() => expect(screen.getByTestId('confirm-distill-faq-btn')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('confirm-distill-faq-btn'));
    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('已撤销'));
    });
  });

  it('断言 8 (工单 25): 保存返回 depositIntent 后展示 DepositResultPanel 并通过 onDepositSaved 同步给原消息', async () => {
    const onDepositSaved = vi.fn();
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [{ id: 'kb_1', name: '财务知识库' }] }),
        };
      }
      if (url === '/api/chat/distill-faq') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              question: '2025 年差旅报销标准是多少？',
              answer: '500 元/天。',
              similarQuestions: [],
              isFallback: false,
            },
          }),
        };
      }
      if (url.endsWith('/faqs')) {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            success: true,
            data: {
              faq: { id: 'faq_saved_9' },
              depositIntent: {
                id: 'int_faq_9',
                knowledgeBaseId: 'kb_1',
                targetFaqId: 'faq_saved_9',
                status: 'saved',
                verificationStatus: 'pending_verification',
              },
            },
          }),
        };
      }
      if (url.includes('/deposits/int_faq_9/verify')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              intentId: 'int_faq_9',
              knowledgeBaseId: 'kb_1',
              assetKind: 'faq',
              status: 'saved',
              revoked: false,
              verificationStatus: 'verified',
              verificationLabel: '已可检索',
              reasonCode: 'verified',
              reason: '核验通过',
              queryUsed: '2025 年差旅报销标准是多少？',
              verificationDurationMs: 28,
              discardedStale: false,
              targetFaqId: 'faq_saved_9',
              targetDocumentId: null,
              targetUrl: '/knowledge?kbId=kb_1&tab=faqs&faqId=faq_saved_9&fromChat=1&conversationId=sess_1',
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    });

    render(
      <DistillFaqDialog
        open={true}
        onOpenChange={vi.fn()}
        userQuery="2025 报销标准"
        aiResponse="500 元/天"
        sessionId="sess_1"
        sourceMessage={baseMessage}
        onDepositSaved={onDepositSaved}
      />
    );

    await waitFor(() => expect(screen.getByTestId('confirm-distill-faq-btn')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('confirm-distill-faq-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('deposit-result-panel')).toBeInTheDocument();
    });
    expect(onDepositSaved).toHaveBeenCalledWith(
      expect.objectContaining({
        intentId: 'int_faq_9',
        knowledgeBaseId: 'kb_1',
        assetKind: 'faq',
        targetFaqId: 'faq_saved_9',
      })
    );
    await waitFor(() => {
      expect(screen.getByTestId('deposit-status-badge')).toHaveTextContent('已可检索');
    });
  });

  it('断言 8: 兼容 { knowledgeBases: [] } 列表响应、无 missingTopics 的部分有据请求及空提炼字段回退原文', async () => {
    let capturedDistillBody: Record<string, unknown> | null = null;
    const partialNoTopicsMsg: Message = {
      ...baseMessage,
      id: 'msg_gap_no_topics',
      evidenceGap: { partial: true, missingSummary: '' },
    };

    mockFetchWithAuth.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { knowledgeBases: [{ id: 'kb_nested', name: '嵌套结构知识库' }] },
          }),
        };
      }
      if (url === '/api/chat/distill-faq') {
        capturedDistillBody = JSON.parse(String(init?.body ?? '{}'));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              question: '',
              answer: '',
              similarQuestions: [],
              isFallback: false,
            },
          }),
        };
      }
      return { ok: true, status: 201, json: async () => ({ success: true, data: { id: 'faq_x' } }) };
    });

    render(
      <DistillFaqDialog
        open={true}
        onOpenChange={vi.fn()}
        userQuery="原始提问文本"
        aiResponse="原始回答文本"
        sourceMessage={partialNoTopicsMsg}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('draft-review-summary')).toHaveTextContent('嵌套结构知识库');
    });
    expect(capturedDistillBody).toMatchObject({
      evidenceGap: { partial: true },
    });
    expect(capturedDistillBody).not.toHaveProperty('missingTopics');
    expect(screen.queryByTestId('distill-fallback-reference')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('原始提问文本')).toBeInTheDocument();
    expect(screen.getByDisplayValue('原始回答文本')).toBeInTheDocument();
  });

  it('断言 9: isFallback=true 且 fallbackReferenceOnly=false 时仍按仅对照处理并清空相似问', async () => {
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [{ id: 'kb_1', name: '财务知识库' }] }),
        };
      }
      if (url === '/api/chat/distill-faq') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              question: '降级问题',
              answer: '降级答案',
              similarQuestions: ['不应保留的相似问'],
              isFallback: true,
              fallbackReferenceOnly: false,
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    });

    render(
      <DistillFaqDialog
        open={true}
        onOpenChange={vi.fn()}
        userQuery="原始问"
        aiResponse="原始答"
        sourceMessage={baseMessage}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('distill-fallback-reference')).toBeInTheDocument();
    });
    expect(screen.queryAllByTestId('similar-question-badge')).toHaveLength(0);
  });

  it('断言 10: isFallback=false 且 similarQuestions 缺省时不崩溃且显示为空列表', async () => {
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [{ id: 'kb_1', name: '财务知识库' }] }),
        };
      }
      if (url === '/api/chat/distill-faq') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              question: '标准问题',
              answer: '标准答案',
              isFallback: false,
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    });

    render(
      <DistillFaqDialog
        open={true}
        onOpenChange={vi.fn()}
        userQuery="原始问"
        aiResponse="原始答"
        sourceMessage={baseMessage}
      />
    );

    await waitFor(() => {
      expect(screen.getByDisplayValue('标准问题')).toBeInTheDocument();
    });
    expect(screen.queryAllByTestId('similar-question-badge')).toHaveLength(0);
  });
});
