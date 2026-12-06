import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import * as React from 'react';
import { KnowledgeWorkspace } from './knowledge-workspace';
import * as lifecycleModule from './_lib/use-knowledge-lifecycle';
import type { KnowledgeBaseItem, DocumentItem } from './_lib/knowledge-lifecycle-rules';

const fetchWithAuthMock = vi.fn();

vi.mock('@/lib/api/client', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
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
    onDelete,
  }: {
    open: boolean;
    documentId: string | null;
    onDelete?: (docId: string) => void;
  }) => (
    <div data-testid="mock-preview-drawer" data-open={open ? 'true' : 'false'}>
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
      setSelectedKbId: vi.fn(),
      refreshAll: vi.fn(),
      refreshCurrentDocs: vi.fn(),
      handleFileUploadSuccess: vi.fn(),
      handleUrlImportSuccess: vi.fn(),
      handleMetadataSuccess: vi.fn(),
      handleCreateKbSuccess: vi.fn(),
      handleDocumentDeleteSuccess: vi.fn().mockResolvedValue(undefined),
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
});
