import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import * as React from 'react';
import { KnowledgeWorkspace } from './knowledge-workspace';
import * as lifecycleModule from './_lib/use-knowledge-lifecycle';
import type { KnowledgeBaseItem, DocumentItem } from './_lib/knowledge-lifecycle-rules';

const fetchWithAuthMock = vi.fn();
const fetchChannelsOverviewMock = vi.fn();
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));

vi.mock('@/lib/api/channels', () => ({
  fetchChannelsOverview: (...args: unknown[]) => fetchChannelsOverviewMock(...args),
}));

vi.mock('@/app/channels/_components/feishu-connect-modal', () => ({
  FeishuConnectModal: ({
    open,
    onConnected,
    onOpenChange,
  }: {
    open: boolean;
    onConnected?: () => void;
    onOpenChange?: (next: boolean) => void;
  }) =>
    open ? (
      <div data-testid="mock-feishu-connect-modal">
        <button type="button" data-testid="mock-feishu-complete" onClick={() => onConnected?.()}>
          完成绑定
        </button>
        <button type="button" data-testid="mock-feishu-close" onClick={() => onOpenChange?.(false)}>
          关闭
        </button>
      </div>
    ) : null,
}));

vi.mock('@/lib/api/client', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

vi.mock('sonner', () => ({
  toast: {
    success: toastMock.success,
    error: toastMock.error,
    warning: toastMock.warning,
  },
}));

// Mock 子组件，使装配测试轻量且专注于页面编排
vi.mock('./_components/retrieval-debugger', () => ({
  RetrievalDebugger: ({ knowledgeBaseId }: { knowledgeBaseId: string }) => (
    <div data-testid="mock-retrieval-debugger">调试台: {knowledgeBaseId}</div>
  ),
}));

vi.mock('./_components/faq-management-panel', () => ({
  FaqManagementPanel: ({ knowledgeBaseId }: { knowledgeBaseId: string }) => (
    <div data-testid="mock-faq-panel">FAQ面板: {knowledgeBaseId}</div>
  ),
}));

vi.mock('./_components/document-preview-drawer', () => ({
  DocumentPreviewDrawer: ({
    open,
    documentId,
    onOpenChange,
    onDelete,
  }: {
    open: boolean;
    documentId: string | null;
    onOpenChange?: (nextOpen: boolean) => void;
    onDelete?: (docId: string) => void;
  }) => (
    <div data-testid="mock-preview-drawer" data-open={open ? 'true' : 'false'}>
      {open && onOpenChange && (
        <button
          type="button"
          data-testid="mock-preview-close-btn"
          onClick={() => onOpenChange(false)}
        >
          关闭预览
        </button>
      )}
      {open && documentId && onDelete && (
        <button
          type="button"
          data-testid="mock-preview-delete-btn"
          onClick={() => onDelete(documentId)}
        >
          抽屉删除
        </button>
      )}
    </div>
  ),
}));

vi.mock('./_components/url-import-dialog', () => ({
  UrlImportDialog: () => <div data-testid="mock-url-import-dialog" />,
}));

vi.mock('./_components/document-metadata-dialog', () => ({
  DocumentMetadataDialog: () => <div data-testid="mock-metadata-dialog" />,
}));

describe('KnowledgeWorkspace (TC05 页面级装配测试)', () => {
  const mockKb1: KnowledgeBaseItem = {
    id: 'kb-1',
    name: '知识库 Alpha',
    description: '描述 A',
    status: 'ready',
    documentCount: 5,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };

  const mockKb2: KnowledgeBaseItem = {
    id: 'kb-2',
    name: '知识库 Beta',
    description: '描述 B',
    status: 'ready',
    documentCount: 2,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };

  const mockDoc: DocumentItem = {
    id: 'doc-1',
    name: '技术规格说明.docx',
    status: 'ready',
    version: 1,
    chunkCount: 12,
    errorMessage: null,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };

  const mockProcessingDoc: DocumentItem = {
    id: 'doc-3',
    name: '索引中文档.pdf',
    status: 'processing',
    version: 1,
    chunkCount: 0,
    errorMessage: null,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };

  function mockLifecycle(overrides: Partial<lifecycleModule.UseKnowledgeLifecycleResult> = {}) {
    return vi.spyOn(lifecycleModule, 'useKnowledgeLifecycle').mockReturnValue({
      knowledgeBases: [mockKb1, mockKb2],
      selectedKbId: 'kb-1',
      selectedKb: mockKb1,
      documents: [mockDoc],
      loading: false,
      docsLoading: false,
      isPolling: false,
      lastSyncedAt: null,
      setSelectedKbId: vi.fn(),
      refreshAll: vi.fn(),
      refreshCurrentDocs: vi.fn(),
      handleFileUploadSuccess: vi.fn(),
      handleUrlImportSuccess: vi.fn(),
      handleMetadataSuccess: vi.fn(),
      handleCreateKbSuccess: vi.fn(),
      handleDocumentDeleteSuccess: vi.fn().mockResolvedValue(undefined),
      handleKbDeleteSuccess: vi.fn().mockResolvedValue(undefined),
      ...overrides,
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('首屏正确渲染标题栏、知识库选择卡片并高亮当前选中项', () => {
    const setSelectedKbId = vi.fn();
    const refreshAll = vi.fn();

    mockLifecycle({ setSelectedKbId, refreshAll });

    render(<KnowledgeWorkspace />);

    expect(screen.getByText('知识库中心')).toBeInTheDocument();
    expect(screen.getAllByText('知识库 Alpha').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('heading', { name: '知识库 Alpha' })).toBeInTheDocument();
    expect(screen.getByText('知识库 Beta')).toBeInTheDocument();
    expect(screen.getByText('5 篇')).toBeInTheDocument();
    expect(screen.getByText('2 篇')).toBeInTheDocument();

    // 点击第二个知识库卡片触发切换
    fireEvent.click(screen.getByText('知识库 Beta'));
    expect(setSelectedKbId).toHaveBeenCalledWith('kb-2');

    // 点击顶部刷新按钮触发 refreshAll
    const refreshBtn = screen.getByRole('button', { name: '刷新' });
    fireEvent.click(refreshBtn);
    expect(refreshAll).toHaveBeenCalled();
  });

  it('支持按关键词与状态筛选文档，并在列表与卡片视图间切换', () => {
    const failedDoc: DocumentItem = {
      id: 'doc-2',
      name: '损坏文档.docx',
      status: 'failed',
      version: 1,
      chunkCount: 0,
      errorMessage: '文件损坏无法解析',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    };

    mockLifecycle({
      knowledgeBases: [mockKb1],
      documents: [mockDoc, failedDoc],
    });

    render(<KnowledgeWorkspace />);

    expect(screen.getByTestId('doc-card-doc-1')).toBeInTheDocument();
    expect(screen.getByTestId('doc-card-doc-2')).toBeInTheDocument();

    // 按状态筛选：仅看失败
    fireEvent.click(screen.getByRole('button', { name: '失败 1' }));
    expect(screen.queryByTestId('doc-card-doc-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('doc-card-doc-2')).toBeInTheDocument();

    // 重置为全部并按关键词搜索
    fireEvent.click(screen.getByRole('button', { name: '全部 2' }));
    const searchInput = screen.getByPlaceholderText('搜索文件名或标签...');
    fireEvent.change(searchInput, { target: { value: '技术规格' } });
    expect(screen.getByTestId('doc-card-doc-1')).toBeInTheDocument();
    expect(screen.queryByTestId('doc-card-doc-2')).not.toBeInTheDocument();

    // 切换至卡片视图
    fireEvent.click(screen.getByRole('button', { name: '卡片视图' }));
    expect(screen.getByTestId('doc-card-doc-1')).toBeInTheDocument();
  });

  it('点击「新建知识库」按钮能够打开新建 Dialog', () => {
    mockLifecycle({
      knowledgeBases: [mockKb1],
      documents: [],
    });

    render(<KnowledgeWorkspace />);

    const newKbBtn = screen.getByRole('button', { name: /新建知识库/ });
    fireEvent.click(newKbBtn);

    expect(screen.getByRole('heading', { name: '新建知识库' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('知识库名称')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认创建' })).toBeInTheDocument();
  });

  it('支持单篇文档删除（含二次确认弹窗、接口调用与生命周期刷新）', async () => {
    const handleDocumentDeleteSuccess = vi.fn().mockResolvedValue(undefined);
    mockLifecycle({
      knowledgeBases: [mockKb1],
      documents: [mockDoc, mockProcessingDoc],
      handleDocumentDeleteSuccess,
    });

    fetchWithAuthMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, message: '文档已删除' }),
    });

    render(<KnowledgeWorkspace />);

    // 索引中的文档同样可以直接点击删除
    fireEvent.click(screen.getByTestId('delete-doc-doc-3'));

    expect(screen.getByTestId('delete-doc-confirm-dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '确认删除文档' })).toBeInTheDocument();
    expect(screen.getByTestId('delete-doc-confirm-dialog')).toHaveTextContent(
      '此前已生成的旧回答正文仍可能含有原事实'
    );

    fireEvent.click(screen.getByTestId('confirm-delete-doc-button'));

    await waitFor(() => {
      expect(fetchWithAuthMock).toHaveBeenCalledWith(
        '/api/knowledge-bases/kb-1/documents/doc-3',
        { method: 'DELETE' }
      );
      expect(handleDocumentDeleteSuccess).toHaveBeenCalledTimes(1);
    });
  });

  it('支持多选批量删除，且搜索词变化时自动清空勾选避免误删', async () => {
    const handleDocumentDeleteSuccess = vi.fn().mockResolvedValue(undefined);
    mockLifecycle({
      knowledgeBases: [mockKb1],
      documents: [mockDoc, mockProcessingDoc],
      handleDocumentDeleteSuccess,
    });

    fetchWithAuthMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, data: { deletedCount: 2 } }),
    });

    render(<KnowledgeWorkspace />);

    // 先勾选一篇，然后修改搜索词，验证批量操作栏自动收起
    fireEvent.click(screen.getByTestId('select-doc-doc-1'));
    expect(screen.getByTestId('batch-action-bar')).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText('搜索文件名或标签...');
    fireEvent.change(searchInput, { target: { value: '索引' } });
    expect(screen.queryByTestId('batch-action-bar')).not.toBeInTheDocument();

    // 清空搜索词后点击表头全选并触发批量删除
    fireEvent.change(searchInput, { target: { value: '' } });
    fireEvent.click(screen.getByTestId('select-all-docs-checkbox'));
    expect(screen.getByTestId('batch-action-bar')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('batch-delete-button'));
    expect(screen.getByRole('heading', { name: '确认批量删除 2 篇文档' })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('confirm-delete-doc-button'));

    await waitFor(() => {
      expect(fetchWithAuthMock).toHaveBeenCalledWith(
        '/api/knowledge-bases/kb-1/documents',
        expect.objectContaining({
          method: 'DELETE',
          body: JSON.stringify({ documentIds: ['doc-1', 'doc-3'] }),
        })
      );
      expect(handleDocumentDeleteSuccess).toHaveBeenCalledTimes(1);
    });
  });

  it('预览抽屉内触发删除后自动关闭抽屉并刷新列表', async () => {
    const handleDocumentDeleteSuccess = vi.fn().mockResolvedValue(undefined);
    mockLifecycle({
      knowledgeBases: [mockKb1],
      documents: [mockDoc],
      handleDocumentDeleteSuccess,
    });

    fetchWithAuthMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, message: '文档已删除' }),
    });

    render(<KnowledgeWorkspace />);

    // 打开预览抽屉
    fireEvent.click(screen.getByTestId('preview-doc-doc-1'));
    expect(screen.getByTestId('mock-preview-drawer')).toHaveAttribute('data-open', 'true');

    // 在抽屉内点击删除并确认
    fireEvent.click(screen.getByTestId('mock-preview-delete-btn'));
    fireEvent.click(screen.getByTestId('confirm-delete-doc-button'));

    await waitFor(() => {
      expect(fetchWithAuthMock).toHaveBeenCalledWith(
        '/api/knowledge-bases/kb-1/documents/doc-1',
        { method: 'DELETE' }
      );
      expect(screen.getByTestId('mock-preview-drawer')).toHaveAttribute('data-open', 'false');
      expect(handleDocumentDeleteSuccess).toHaveBeenCalledTimes(1);
    });
  });

  it('页头「更多」入口可打开并提供点名当前知识库的删除项', async () => {
    mockLifecycle({ knowledgeBases: [mockKb1, mockKb2] });

    render(<KnowledgeWorkspace />);

    fireEvent.click(screen.getByTestId('kb-more-button'));

    const menuItem = await screen.findByTestId('kb-delete-menu-item');
    expect(menuItem).toHaveTextContent('删除知识库');
    expect(menuItem).toHaveTextContent('知识库 Alpha');

    // 点击菜单项后菜单收起（避免菜单悬浮遮挡确认弹窗）
    fireEvent.click(menuItem);
    await waitFor(() => {
      expect(screen.queryByTestId('kb-delete-menu-item')).not.toBeInTheDocument();
    });
  });

  it('删除确认弹窗展示影响面明细：文档数、切片数与标准问答对数', async () => {
    mockLifecycle({ knowledgeBases: [mockKb1] });

    fetchWithAuthMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          knowledgeBase: {
            id: 'kb-1',
            name: '知识库 Alpha',
            documentCount: 5,
            chunkCount: 128,
            faqCount: 0,
          },
        },
      }),
    });

    render(<KnowledgeWorkspace />);

    fireEvent.click(screen.getByTestId('kb-more-button'));
    fireEvent.click(await screen.findByTestId('kb-delete-menu-item'));

    expect(screen.getByTestId('kb-delete-confirm-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('kb-delete-confirm-dialog')).toHaveTextContent(
      '此前已生成的旧回答正文仍可能含有原事实'
    );
    await waitFor(() => {
      expect(screen.getByTestId('kb-delete-impact-documents')).toHaveTextContent('5');
      expect(screen.getByTestId('kb-delete-impact-chunks')).toHaveTextContent('128');
      // 计数为 0 必须如实显示 0，不得退化为占位符
      expect(screen.getByTestId('kb-delete-impact-faqs')).toHaveTextContent('0');
      expect(screen.getByTestId('kb-delete-impact-faqs')).not.toHaveTextContent('—');
    });
    expect(screen.getByTestId('kb-delete-confirm-dialog')).toHaveTextContent('无法恢复');
  });

  it('空知识库的影响面明细如实显示 0（不得退化为占位符）', async () => {
    mockLifecycle({ knowledgeBases: [mockKb1] });

    fetchWithAuthMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          knowledgeBase: {
            id: 'kb-1',
            name: '知识库 Alpha',
            documentCount: 0,
            chunkCount: 0,
            faqCount: 0,
          },
        },
      }),
    });

    render(<KnowledgeWorkspace />);

    fireEvent.click(screen.getByTestId('kb-more-button'));
    fireEvent.click(await screen.findByTestId('kb-delete-menu-item'));

    await waitFor(() => {
      expect(screen.getByTestId('kb-delete-impact-documents')).toHaveTextContent('0');
      expect(screen.getByTestId('kb-delete-impact-chunks')).toHaveTextContent('0');
      expect(screen.getByTestId('kb-delete-impact-faqs')).toHaveTextContent('0');
    });
    expect(screen.getByTestId('kb-delete-impact-documents')).not.toHaveTextContent('—');
    expect(screen.getByTestId('kb-delete-impact-chunks')).not.toHaveTextContent('—');
  });

  it('确认删除后调用删除接口并刷新知识库列表，取消则不发出任何删除请求', async () => {
    const handleKbDeleteSuccess = vi.fn().mockResolvedValue(undefined);
    mockLifecycle({ knowledgeBases: [mockKb1], handleKbDeleteSuccess });

    fetchWithAuthMock.mockImplementation(
      async (url: string, init?: { method?: string }) => {
        if (init?.method === 'DELETE') {
          return {
            ok: true,
            json: async () => ({
              success: true,
              data: { knowledgeBaseId: 'kb-1', reclaimedObjects: 2, residualObjects: 0 },
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: { knowledgeBase: { documentCount: 1, chunkCount: 10, faqCount: 0 } },
          }),
        };
      }
    );

    render(<KnowledgeWorkspace />);

    fireEvent.click(screen.getByTestId('kb-more-button'));
    fireEvent.click(await screen.findByTestId('kb-delete-menu-item'));

    // 先取消：不发出删除请求
    fireEvent.click(screen.getByTestId('cancel-delete-kb-button'));
    await waitFor(() => {
      expect(screen.queryByTestId('kb-delete-confirm-dialog')).not.toBeInTheDocument();
    });
    expect(
      fetchWithAuthMock.mock.calls.filter(([, init]) => (init as { method?: string })?.method === 'DELETE')
    ).toHaveLength(0);

    // 再次打开并确认：调用删除接口并刷新列表
    fireEvent.click(screen.getByTestId('kb-more-button'));
    fireEvent.click(await screen.findByTestId('kb-delete-menu-item'));
    fireEvent.click(screen.getByTestId('confirm-delete-kb-button'));

    await waitFor(() => {
      expect(fetchWithAuthMock).toHaveBeenCalledWith('/api/knowledge-bases/kb-1', {
        method: 'DELETE',
      });
      expect(handleKbDeleteSuccess).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByTestId('kb-delete-confirm-dialog')).not.toBeInTheDocument();
    });
  });

  it('影响面加载失败时在弹窗内展示服务端返回的错误文案', async () => {
    mockLifecycle({ knowledgeBases: [mockKb1] });

    fetchWithAuthMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ success: false, error: '知识库不存在' }),
    });

    render(<KnowledgeWorkspace />);

    fireEvent.click(screen.getByTestId('kb-more-button'));
    fireEvent.click(await screen.findByTestId('kb-delete-menu-item'));

    await waitFor(() => {
      expect(screen.getByTestId('kb-delete-confirm-dialog')).toHaveTextContent('知识库不存在');
    });
  });

  it('影响面加载失败且服务端只给出 message 时，展示该 message', async () => {
    mockLifecycle({ knowledgeBases: [mockKb1] });

    fetchWithAuthMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: false, message: '服务暂时不可用' }),
    });

    render(<KnowledgeWorkspace />);

    fireEvent.click(screen.getByTestId('kb-more-button'));
    fireEvent.click(await screen.findByTestId('kb-delete-menu-item'));

    await waitFor(() => {
      expect(screen.getByTestId('kb-delete-confirm-dialog')).toHaveTextContent('服务暂时不可用');
    });
  });

  it('过期的影响面响应不得写入当前弹窗（切换知识库后不串号）', async () => {
    mockLifecycle({ knowledgeBases: [mockKb1, mockKb2] });

    let resolveStale: (value: unknown) => void = () => {};
    const staleResponse = new Promise((resolve) => {
      resolveStale = resolve;
    });

    // 第一次请求（上一个库的明细）挂起，第二次请求（当前库的明细）立即返回
    fetchWithAuthMock.mockImplementationOnce(() => staleResponse);
    fetchWithAuthMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: { knowledgeBase: { documentCount: 2, chunkCount: 20, faqCount: 1 } },
      }),
    });

    render(<KnowledgeWorkspace />);

    fireEvent.click(screen.getByTestId('kb-more-button'));
    fireEvent.click(await screen.findByTestId('kb-delete-menu-item'));

    // 取消后重新打开 → 当前库的明细先落地
    fireEvent.click(screen.getByTestId('cancel-delete-kb-button'));
    fireEvent.click(screen.getByTestId('kb-more-button'));
    fireEvent.click(await screen.findByTestId('kb-delete-menu-item'));

    await waitFor(() => {
      expect(screen.getByTestId('kb-delete-impact-documents')).toHaveTextContent('2');
    });

    // 上一个库的过期响应此刻才落地：不得覆盖当前弹窗的明细
    resolveStale({
      ok: true,
      json: async () => ({
        success: true,
        data: { knowledgeBase: { documentCount: 99, chunkCount: 990, faqCount: 9 } },
      }),
    });

    await waitFor(() => {
      expect(screen.getByTestId('kb-delete-impact-documents')).not.toHaveTextContent('99');
    });
    expect(screen.getByTestId('kb-delete-impact-chunks')).toHaveTextContent('20');
    expect(screen.getByTestId('kb-delete-impact-faqs')).toHaveTextContent('1');
  });

  it('删除失败时在弹窗内展示服务端返回的失败原因', async () => {
    mockLifecycle({ knowledgeBases: [mockKb1] });

    fetchWithAuthMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { knowledgeBase: { documentCount: 1, chunkCount: 10, faqCount: 0 } },
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({ success: false, error: '删除知识库失败，请稍后重试' }),
      });

    render(<KnowledgeWorkspace />);

    fireEvent.click(screen.getByTestId('kb-more-button'));
    fireEvent.click(await screen.findByTestId('kb-delete-menu-item'));
    fireEvent.click(screen.getByTestId('confirm-delete-kb-button'));

    await waitFor(() => {
      expect(screen.getByTestId('kb-delete-confirm-dialog')).toHaveTextContent(
        '删除知识库失败，请稍后重试'
      );
    });
    // 失败时弹窗保持打开，库仍在
    expect(screen.getByTestId('kb-delete-confirm-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('kb-delete-confirm-dialog')).toHaveTextContent(
      '此前已生成的旧回答正文仍可能含有原事实'
    );
  });

  it('有存储对象未能回收时提示残留存储对象数量', async () => {
    mockLifecycle({ knowledgeBases: [mockKb1] });

    fetchWithAuthMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { knowledgeBase: { documentCount: 1, chunkCount: 10, faqCount: 0 } },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { knowledgeBaseId: 'kb-1', reclaimedObjects: 1, residualObjects: 2 },
        }),
      });

    render(<KnowledgeWorkspace />);

    fireEvent.click(screen.getByTestId('kb-more-button'));
    fireEvent.click(await screen.findByTestId('kb-delete-menu-item'));
    fireEvent.click(screen.getByTestId('confirm-delete-kb-button'));

    await waitFor(() => {
      expect(toastMock.warning).toHaveBeenCalledWith(
        '知识库已删除，但有 2 个存储对象未能回收'
      );
    });
  });

  it('打开删除弹窗拉取影响面遇到非 JSON 网关错误时展示中文兜底提示', async () => {
    mockLifecycle({ knowledgeBases: [mockKb1] });

    fetchWithAuthMock.mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    });

    render(<KnowledgeWorkspace />);

    fireEvent.click(screen.getByTestId('kb-more-button'));
    fireEvent.click(await screen.findByTestId('kb-delete-menu-item'));

    await waitFor(() => {
      expect(screen.getByTestId('kb-delete-confirm-dialog')).toHaveTextContent(
        '加载知识库信息失败'
      );
    });
    expect(screen.getByTestId('kb-delete-confirm-dialog').textContent).not.toContain(
      'Unexpected token'
    );
  });

  it('确认删除遇到非 JSON 网关错误时展示中文兜底提示且不暴露 SyntaxError', async () => {
    mockLifecycle({ knowledgeBases: [mockKb1] });

    fetchWithAuthMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { knowledgeBase: { documentCount: 1, chunkCount: 10, faqCount: 0 } },
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 502,
        json: async () => {
          throw new SyntaxError('Unexpected token <');
        },
      });

    render(<KnowledgeWorkspace />);

    fireEvent.click(screen.getByTestId('kb-more-button'));
    fireEvent.click(await screen.findByTestId('kb-delete-menu-item'));
    fireEvent.click(screen.getByTestId('confirm-delete-kb-button'));

    await waitFor(() => {
      expect(screen.getByTestId('kb-delete-confirm-dialog')).toHaveTextContent(
        '删除知识库失败，请稍后重试'
      );
    });
    expect(toastMock.error).toHaveBeenCalledWith('删除知识库失败，请稍后重试');
    expect(screen.getByTestId('kb-delete-confirm-dialog').textContent).not.toContain(
      'Unexpected token'
    );
    expect(screen.getByTestId('kb-delete-confirm-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('kb-delete-confirm-dialog')).toHaveTextContent(
      '此前已生成的旧回答正文仍可能含有原事实'
    );
  });

  it('点击「在飞书随手转发入库」在已连接态提示成功文案，未连接态唤起原位扫码框并支持完成回调', async () => {
    window.history.replaceState({}, '', '/knowledge');
    mockLifecycle({ knowledgeBases: [mockKb1], documents: [mockDoc] });

    fetchChannelsOverviewMock.mockResolvedValueOnce({
      feishu: { status: 'connected' },
    });
    const view1 = render(<KnowledgeWorkspace />);
    expect(screen.queryByTestId('mock-feishu-connect-modal')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('knowledge-feishu-guide-btn'));
    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith(
        expect.stringContaining('《知识库 Alpha》')
      );
    });
    view1.unmount();

    fetchChannelsOverviewMock.mockResolvedValueOnce({
      feishu: { status: 'unbound' },
    });
    render(<KnowledgeWorkspace />);
    fireEvent.click(screen.getByTestId('knowledge-feishu-guide-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('mock-feishu-connect-modal')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('mock-feishu-complete'));
    expect(toastMock.success).toHaveBeenCalledWith(
      '飞书绑定成功，现在可在飞书直接转发文档或截图入库'
    );
  });

  it('通过 ?kbId=&docId= 或仅 ?docId= 深链访问时均自动打开预览抽屉并清理 URL 查询参数', async () => {
    // 列表仍在加载（loading: false, docsLoading: true）时即便已有残留文档列表也不得提前消费深链
    window.history.replaceState({}, '', '/knowledge?kbId=kb-1&docId=doc-1');
    mockLifecycle({
      knowledgeBases: [mockKb1],
      documents: [mockDoc],
      loading: false,
      docsLoading: true,
    });
    const view1 = render(<KnowledgeWorkspace />);
    expect(screen.getByTestId('mock-preview-drawer')).toHaveAttribute('data-open', 'false');
    expect(window.location.search).toBe('?kbId=kb-1&docId=doc-1');

    mockLifecycle({
      knowledgeBases: [mockKb1],
      documents: [mockDoc],
      loading: false,
      docsLoading: false,
    });
    view1.rerender(<KnowledgeWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('mock-preview-drawer')).toHaveAttribute('data-open', 'true');
    });
    expect(window.location.search).toBe('');

    // 关闭预览抽屉后即使 documents 重刷也不得重复弹出（验证 target.consumed 消费锁）
    fireEvent.click(screen.getByTestId('mock-preview-close-btn'));
    expect(screen.getByTestId('mock-preview-drawer')).toHaveAttribute('data-open', 'false');
    mockLifecycle({
      knowledgeBases: [mockKb1],
      documents: [mockDoc, mockProcessingDoc],
      loading: false,
      docsLoading: false,
    });
    view1.rerender(<KnowledgeWorkspace />);
    expect(screen.getByTestId('mock-preview-drawer')).toHaveAttribute('data-open', 'false');
    view1.unmount();

    // 仅传 docId（无 kbId）同样自动展开预览抽屉并清理 URL
    window.history.replaceState({}, '', '/knowledge?docId=doc-1');
    render(<KnowledgeWorkspace />);
    await waitFor(() => {
      expect(screen.getByTestId('mock-preview-drawer')).toHaveAttribute('data-open', 'true');
    });
    expect(window.location.search).toBe('');
  });

  it('清晰展示五态投递阶段、下次重试时间、坏文件修复提示与最近成功刷新时间', () => {
    const receivedDoc: DocumentItem = {
      id: 'doc-received',
      name: '等待投递.pdf',
      status: 'pending',
      deliveryStage: 'received',
      version: 1,
      chunkCount: 0,
      errorMessage: null,
      createdAt: '2026-12-28T10:00:00.000Z',
      updatedAt: '2026-12-28T10:00:00.000Z',
    };
    const retryingDoc: DocumentItem = {
      id: 'doc-retry',
      name: '暂时故障.md',
      status: 'pending',
      deliveryStage: 'queued',
      attemptCount: 1,
      maxAttempts: 3,
      nextRetryAt: '2026-12-28T12:30:00.000Z',
      version: 1,
      chunkCount: 0,
      errorMessage: '向量化接口 503',
      createdAt: '2026-12-28T10:00:00.000Z',
      updatedAt: '2026-12-28T10:00:00.000Z',
    };
    const fatalDoc: DocumentItem = {
      id: 'doc-fatal',
      name: '损坏文件.pdf',
      status: 'failed',
      deliveryStage: 'failed',
      isFatal: true,
      version: 1,
      chunkCount: 0,
      errorMessage: 'PDF 文件损坏，请重新导出后上传',
      createdAt: '2026-12-28T10:00:00.000Z',
      updatedAt: '2026-12-28T10:00:00.000Z',
    };

    mockLifecycle({
      knowledgeBases: [mockKb1],
      documents: [receivedDoc, retryingDoc, fatalDoc],
      lastSyncedAt: new Date('2026-12-28T12:00:05.000Z').getTime(),
    });

    render(<KnowledgeWorkspace />);

    expect(screen.getAllByText('已接收，等待投递').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('等待重试').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/下次重试/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('文件异常，请修复').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/最近刷新/)).toBeInTheDocument();
  });

  it('双版本展示：新版处理中或失败且旧版有效时清晰提示「当前检索 v1 · 最新提交 v2（处理失败）」', () => {
    const dualDoc: DocumentItem = {
      id: 'doc-dual',
      name: '双版本制度.pdf',
      status: 'ready',
      deliveryStage: 'failed',
      version: 2,
      latestVersion: 2,
      servingVersion: 1,
      servingChunkCount: 6,
      latestVersionStatus: 'failed',
      latestVersionError: '第二版解析损坏',
      chunkCount: 6,
      errorMessage: null,
      createdAt: '2026-12-28T10:00:00.000Z',
      updatedAt: '2026-12-28T10:00:00.000Z',
    };

    mockLifecycle({
      knowledgeBases: [mockKb1],
      documents: [dualDoc],
    });

    render(<KnowledgeWorkspace />);

    expect(
      screen.getAllByText('当前检索 v1 · 最新提交 v2（处理失败）').length
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/v2.*第二版解析损坏/).length).toBeGreaterThanOrEqual(1);
  });
});
