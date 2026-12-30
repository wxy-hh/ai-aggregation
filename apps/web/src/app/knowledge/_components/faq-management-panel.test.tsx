import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FaqManagementPanel } from './faq-management-panel';

const mockFetchWithAuth = vi.fn();
vi.mock('@/lib/api/client', () => ({
  fetchWithAuth: (...args: any[]) => mockFetchWithAuth(...args),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('FaqManagementPanel 组件单元与交互测试 (ADR-0027)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('1. 初始渲染与空状态：呈现搜索框、新建问答、导入导出按钮及空状态引导', async () => {
    mockFetchWithAuth.mockResolvedValueOnce({
      json: async () => ({ success: true, data: { faqs: [] } }),
    });

    render(<FaqManagementPanel knowledgeBaseId="kb_test_1" />);

    expect(screen.getByPlaceholderText(/搜索标准问题/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /新建问答/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /导入 CSV/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /导出 CSV/ })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('暂无问答对 (FAQ)')).toBeInTheDocument();
    });
  });

  it('2. 列表渲染：正确呈现已有 FAQ、相似问标签与启用状态', async () => {
    mockFetchWithAuth.mockResolvedValueOnce({
      json: async () => ({
        success: true,
        data: {
          faqs: [
            {
              id: 'faq_1',
              knowledgeBaseId: 'kb_test_1',
              userId: 'user_1',
              question: '如何申请退款？',
              answer: '请在订单中心点击退款。',
              enabled: true,
              hitCount: 3,
              similarQuestions: ['怎么退钱', '退货流程'],
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        },
      }),
    });

    render(<FaqManagementPanel knowledgeBaseId="kb_test_1" />);

    await waitFor(() => {
      expect(screen.getByText('如何申请退款？')).toBeInTheDocument();
      expect(screen.getByText('请在订单中心点击退款。')).toBeInTheDocument();
      expect(screen.getByText('怎么退钱')).toBeInTheDocument();
      expect(screen.getByText('退货流程')).toBeInTheDocument();
      expect(screen.getByText('已启用')).toBeInTheDocument();
    });
  });

  it('3. 状态切换：点击 Switch 触发 toggle 接口', async () => {
    const user = userEvent.setup();
    mockFetchWithAuth
      .mockResolvedValueOnce({
        json: async () => ({
          success: true,
          data: {
            faqs: [
              {
                id: 'faq_1',
                knowledgeBaseId: 'kb_test_1',
                userId: 'user_1',
                question: '如何申请退款？',
                answer: '请在订单中心点击退款。',
                enabled: true,
                hitCount: 0,
                similarQuestions: [],
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        json: async () => ({ success: true }),
      });

    render(<FaqManagementPanel knowledgeBaseId="kb_test_1" />);

    await waitFor(() => {
      expect(screen.getByText('如何申请退款？')).toBeInTheDocument();
    });

    const toggleSwitch = screen.getByRole('switch');
    await user.click(toggleSwitch);

    expect(mockFetchWithAuth).toHaveBeenCalledWith(
      '/api/knowledge-bases/kb_test_1/faqs/faq_1/toggle',
      expect.objectContaining({
        method: 'PATCH',
      })
    );
  });

  it('4. 新建问答弹窗交互：输入标准问、答案、相似问回车添加并保存', async () => {
    const user = userEvent.setup();
    mockFetchWithAuth
      .mockResolvedValueOnce({
        json: async () => ({ success: true, data: { faqs: [] } }),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          success: true,
          data: {
            faq: {
              id: 'faq_new',
              question: '怎么开发票？',
              answer: '在财务面板索取发票。',
              similarQuestions: ['发票抬头怎么填'],
              enabled: true,
              hitCount: 0,
            },
          },
        }),
      });

    render(<FaqManagementPanel knowledgeBaseId="kb_test_1" />);

    await waitFor(() => {
      expect(screen.getByText('暂无问答对 (FAQ)')).toBeInTheDocument();
    });

    // 点击新建按钮
    const createBtn = screen.getByRole('button', { name: /新建问答/ });
    await user.click(createBtn);

    // 弹窗出现
    expect(screen.getByText('新建标准问答 (FAQ)')).toBeInTheDocument();

    const qInput = screen.getByPlaceholderText(/例如：如何申请退款？/);
    const aInput = screen.getByPlaceholderText(/输入该问题的权威口径答案/);
    const simInput = screen.getByPlaceholderText(/例如：退钱流程是什么/);

    await user.type(qInput, '怎么开发票？');
    await user.type(aInput, '在财务面板索取发票。');
    await user.type(simInput, '发票抬头怎么填{enter}');

    // 相似问 Tag 出现
    expect(screen.getByText('发票抬头怎么填')).toBeInTheDocument();

    // 点击提交按钮
    const submitBtn = screen.getByRole('button', { name: /创建并向量化/ });
    await user.click(submitBtn);

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        '/api/knowledge-bases/kb_test_1/faqs',
        expect.objectContaining({
          method: 'POST',
        })
      );
    });
  });

  it('5. 批量导入弹窗：点击导入 CSV 弹出导入对话框', async () => {
    const user = userEvent.setup();
    mockFetchWithAuth.mockResolvedValueOnce({
      json: async () => ({ success: true, data: { faqs: [] } }),
    });

    render(<FaqManagementPanel knowledgeBaseId="kb_test_1" />);

    const importBtn = screen.getByRole('button', { name: /导入 CSV/ });
    await user.click(importBtn);

    expect(screen.getByText('批量导入问答对 (CSV)')).toBeInTheDocument();
    expect(screen.getByText('下载标准模板')).toBeInTheDocument();
  });

  it('6. 删除问答对：弹出统一确认弹窗，确认后调用 DELETE 接口并移除条目', async () => {
    const user = userEvent.setup();

    mockFetchWithAuth
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            faqs: [
              {
                id: 'faq_del_1',
                knowledgeBaseId: 'kb_test_1',
                userId: 'user_1',
                question: '什么是量子纠缠',
                answer: '量子力学现象',
                enabled: true,
                hitCount: 0,
                similarQuestions: [],
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true }),
      });

    render(<FaqManagementPanel knowledgeBaseId="kb_test_1" />);

    await waitFor(() => {
      expect(screen.getByText('什么是量子纠缠')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('delete-faq-faq_del_1'));

    expect(screen.getByTestId('delete-faq-confirm-dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '确认删除问答对' })).toBeInTheDocument();

    await user.click(screen.getByTestId('confirm-delete-faq-button'));

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        '/api/knowledge-bases/kb_test_1/faqs/faq_del_1',
        { method: 'DELETE' }
      );
      expect(screen.queryByText('什么是量子纠缠')).not.toBeInTheDocument();
    });
  });

  it('点击导出 CSV 时通过 fetchWithAuth 带认证下载 Blob，不再裸调 window.open', async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.fn(() => 'blob:http://localhost/faq-csv');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    mockFetchWithAuth
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            faqs: [
              {
                id: 'faq_exp_1',
                knowledgeBaseId: 'kb_test_1',
                question: '如何导出',
                answer: '点按钮',
                similarQuestions: [],
                enabled: true,
                hitCount: 0,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
          },
        }),
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Disposition': 'attachment; filename="kb-faq.csv"' }),
        blob: async () => new Blob(['q,a'], { type: 'text/csv' }),
      } as unknown as Response);

    render(<FaqManagementPanel knowledgeBaseId="kb_test_1" />);

    await waitFor(() => {
      expect(screen.getByText('如何导出')).toBeInTheDocument();
    });

    const originalCreateElement = document.createElement.bind(document);
    const createdLinks: HTMLAnchorElement[] = [];
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = originalCreateElement(tagName);
      if (tagName.toLowerCase() === 'a') {
        createdLinks.push(el as HTMLAnchorElement);
      }
      return el;
    });

    await user.click(screen.getByRole('button', { name: '导出 CSV' }));

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith('/api/knowledge-bases/kb_test_1/faqs/export');
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(createdLinks[0]?.download).toBe('kb-faq.csv');
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/faq-csv');
    });

    createSpy.mockRestore();
    clickSpy.mockRestore();
  });

  it('导出 CSV 缺少 Content-Disposition 时回退默认文件名，失败时优先展示接口错误或 HTTP 状态提示', async () => {
    const user = userEvent.setup();
    const { toast } = await import('sonner');
    const createObjectURL = vi.fn(() => 'blob:http://localhost/fallback');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const originalCreateElement = document.createElement.bind(document);
    const createdLinks: HTMLAnchorElement[] = [];
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = originalCreateElement(tagName);
      if (tagName.toLowerCase() === 'a') {
        createdLinks.push(el as HTMLAnchorElement);
      }
      return el;
    });

    mockFetchWithAuth
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            faqs: [
              {
                id: 'faq_fb_1',
                knowledgeBaseId: 'kb_test_1',
                question: '回退文件名测试',
                answer: '答案内容',
                similarQuestions: [],
                enabled: true,
                hitCount: 0,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
          },
        }),
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        blob: async () => new Blob(['q,a'], { type: 'text/csv' }),
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({ error: '无权限导出' }),
      } as unknown as Response);

    render(<FaqManagementPanel knowledgeBaseId="kb_test_1" />);
    await waitFor(() => {
      expect(screen.getByText('回退文件名测试')).toBeInTheDocument();
    });

    const exportBtn = screen.getByRole('button', { name: '导出 CSV' });
    await user.click(exportBtn);
    await waitFor(() => {
      expect(createdLinks[0]?.download).toBe('kb-kb_test_1-faq-export.csv');
    });

    await user.click(exportBtn);
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('导出失败（HTTP 500）');
    });

    await user.click(exportBtn);
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('无权限导出');
    });

    createSpy.mockRestore();
    clickSpy.mockRestore();
  });

  it('工单 07: 待复核 FAQ 展示徽标与原因，点击确认独立使用（>=44x44热区）后保留原停用状态', async () => {
    const user = userEvent.setup();
    const { toast } = await import('sonner');

    mockFetchWithAuth
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            faqs: [
              {
                id: 'faq_pending_1',
                knowledgeBaseId: 'kb_test_1',
                userId: 'user_1',
                question: '报销标准是多少？',
                answer: '每天 500 元。',
                enabled: false,
                hitCount: 2,
                reviewStatus: 'pending_review',
                reviewReason: '来源文档已删除，请复核后确认可独立使用或删除该条目',
                isIndependent: false,
                editRevision: 4,
                similarQuestions: [],
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
          },
        }),
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            faq: {
              id: 'faq_pending_1',
              knowledgeBaseId: 'kb_test_1',
              userId: 'user_1',
              question: '报销标准是多少？',
              answer: '每天 500 元。',
              enabled: false,
              hitCount: 2,
              reviewStatus: 'approved',
              reviewReason: null,
              isIndependent: true,
              sourceDocumentId: null,
              sourceDocumentVersion: null,
              sourceKnowledgeBaseId: null,
              editRevision: 5,
              similarQuestions: [],
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          },
        }),
      } as unknown as Response);

    render(<FaqManagementPanel knowledgeBaseId="kb_test_1" />);

    await waitFor(() => {
      expect(screen.getByText('待复核')).toBeInTheDocument();
      expect(
        screen.getByText('来源文档已删除，请复核后确认可独立使用或删除该条目')
      ).toBeInTheDocument();
    });

    const confirmBtn = screen.getByRole('button', { name: /确认独立使用/ });
    expect(confirmBtn.className).toContain('min-h-[44px]');
    expect(confirmBtn.className).toContain('min-w-[44px]');

    await user.click(confirmBtn);

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        '/api/knowledge-bases/kb_test_1/faqs/faq_pending_1/review',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            action: 'confirm_independent',
            expectedEditRevision: 4,
          }),
        })
      );
      expect(screen.queryByText('待复核')).not.toBeInTheDocument();
      // 必须保留原有的停用选择
      expect(screen.getByText('已停用')).toBeInTheDocument();
      expect(screen.getByRole('switch')).not.toBeChecked();
      expect(toast.success).toHaveBeenCalledWith('已确认独立使用');
    });
  });

  it('工单 26: 传入 highlightFaqId 时高亮目标 FAQ 卡片并展示「来自对话」徽标', async () => {
    mockFetchWithAuth.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          faqs: [
            {
              id: 'faq_other',
              knowledgeBaseId: 'kb_test_1',
              userId: 'user_1',
              question: '普通问答',
              answer: '普通答案',
              enabled: true,
              hitCount: 0,
              similarQuestions: [],
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            {
              id: 'faq_target_42',
              knowledgeBaseId: 'kb_test_1',
              userId: 'user_1',
              question: '来自原对话的问答',
              answer: '目标答案',
              enabled: true,
              hitCount: 0,
              similarQuestions: [],
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        },
      }),
    } as unknown as Response);

    render(<FaqManagementPanel knowledgeBaseId="kb_test_1" highlightFaqId="faq_target_42" />);

    await waitFor(() => {
      expect(screen.getByText('来自原对话的问答')).toBeInTheDocument();
    });

    const targetCard = screen.getByTestId('faq-card-faq_target_42');
    const otherCard = screen.getByTestId('faq-card-faq_other');
    expect(targetCard).toHaveAttribute('data-highlighted', 'true');
    expect(otherCard).toHaveAttribute('data-highlighted', 'false');
    expect(screen.getByText('来自对话')).toBeInTheDocument();
  });

  it('确认独立使用覆盖 409 默认文案与 success=false 错误提示，且高亮卡片触发 scrollIntoView', async () => {
    const user = userEvent.setup();
    const { toast } = await import('sonner');
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    mockFetchWithAuth
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            faqs: [
              {
                id: 'faq_rev_1',
                knowledgeBaseId: 'kb_test_1',
                userId: 'user_1',
                question: '待复核问答',
                answer: '旧答案',
                enabled: true,
                reviewStatus: 'pending_review',
                hitCount: 0,
                similarQuestions: [],
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
          },
        }),
      })
      // 409 且不返回 error 文案，应使用默认中文提示并刷新列表
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            faqs: [
              {
                id: 'faq_rev_1',
                knowledgeBaseId: 'kb_test_1',
                userId: 'user_1',
                question: '待复核问答',
                answer: '旧答案',
                enabled: true,
                reviewStatus: 'pending_review',
                hitCount: 0,
                similarQuestions: [],
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
          },
        }),
      })
      // ok: true 但 success: false 且无 error 字段 -> 兜底提示
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: false }),
      });

    render(<FaqManagementPanel knowledgeBaseId="kb_test_1" highlightFaqId="faq_rev_1" />);

    await waitFor(() => {
      expect(screen.getByText('待复核问答')).toBeInTheDocument();
      expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);
    });

    const confirmBtn = screen.getByRole('button', { name: /确认独立使用/ });
    await user.click(confirmBtn);
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('条目已被其他操作修改，请刷新后重试');
    });

    await user.click(screen.getByRole('button', { name: /确认独立使用/ }));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('确认独立使用失败，请稍后重试');
    });
  });

  it('无 highlightFaqId 时不触发 scrollIntoView；ok:true 且 success:true 但缺 data.faq 时仍提示失败', async () => {
    const user = userEvent.setup();
    const { toast } = await import('sonner');
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    mockFetchWithAuth
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            faqs: [
              {
                id: 'faq_no_hl',
                knowledgeBaseId: 'kb_test_1',
                userId: 'user_1',
                question: '缺 faq 响应测试',
                answer: '答案',
                enabled: true,
                reviewStatus: 'pending_review',
                hitCount: 0,
                similarQuestions: [],
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: {} }),
      });

    render(<FaqManagementPanel knowledgeBaseId="kb_test_1" />);
    await waitFor(() => {
      expect(screen.getByText('缺 faq 响应测试')).toBeInTheDocument();
    });
    expect(scrollIntoViewMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /确认独立使用/ }));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('确认独立使用失败，请稍后重试');
    });
  });
});
