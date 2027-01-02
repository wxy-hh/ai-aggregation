import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import * as React from 'react';
import { KnowledgeWorkspace } from './knowledge-workspace';

const fetchWithAuthMock = vi.fn();
const handleFileUploadSuccessMock = vi.fn(async () => {});
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
}));

vi.mock('@/lib/api/client', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

vi.mock('@/lib/api/channels', () => ({
  fetchChannelsOverview: vi.fn(async () => ({ feishu: { status: 'disconnected' } })),
}));

vi.mock('sonner', () => ({
  toast: {
    success: toastMock.success,
    error: toastMock.error,
    warning: toastMock.warning,
  },
}));

vi.mock('./_lib/use-knowledge-lifecycle', () => ({
  useKnowledgeLifecycle: () => ({
    knowledgeBases: [
      {
        id: 'kb-1',
        name: '产品资料库',
        status: 'active',
        documentCount: 1,
        chunkCount: 10,
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
    ],
    selectedKbId: 'kb-1',
    selectedKb: {
      id: 'kb-1',
      name: '产品资料库',
      status: 'active',
      documentCount: 1,
      chunkCount: 10,
    },
    documents: [
      {
        id: 'doc-1',
        name: 'policy.md',
        status: 'ready',
        version: 1,
        servingVersion: 1,
        chunkCount: 10,
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
    ],
    loading: false,
    docsLoading: false,
    lastSyncedAt: null,
    setSelectedKbId: vi.fn(),
    refreshAll: vi.fn(async () => {}),
    refreshCurrentDocs: vi.fn(async () => {}),
    handleFileUploadSuccess: handleFileUploadSuccessMock,
    handleUrlImportSuccess: vi.fn(async () => {}),
    handleMetadataSuccess: vi.fn(async () => {}),
    handleCreateKbSuccess: vi.fn(async () => {}),
    handleDocumentDeleteSuccess: vi.fn(async () => {}),
    handleKbDeleteSuccess: vi.fn(async () => {}),
  }),
}));

vi.mock('@/app/channels/_components/feishu-connect-modal', () => ({
  FeishuConnectModal: () => null,
}));
vi.mock('./_components/retrieval-debugger', () => ({
  RetrievalDebugger: () => null,
}));
vi.mock('./_components/faq-management-panel', () => ({
  FaqManagementPanel: () => null,
}));
vi.mock('./_components/document-preview-drawer', () => ({
  DocumentPreviewDrawer: () => null,
}));
vi.mock('./_components/url-import-dialog', () => ({
  UrlImportDialog: () => null,
}));
vi.mock('./_components/document-metadata-dialog', () => ({
  DocumentMetadataDialog: () => null,
}));

/** 按 createErrorResponse 真实结构构造响应（附加字段位于 details 下） */
function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function uploadInputFile(file: File) {
  const input = screen.getByTestId('document-file-input') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
}

describe('KnowledgeWorkspace 网页同名上传确认弹框（工单 03 / US-2）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/knowledge');
  });

  afterEach(() => {
    cleanup();
  });

  it('同名首次上传收到 409 + existingDocument 时弹出确认对话框；点「取消」不再发请求且不刷新版本', async () => {
    fetchWithAuthMock.mockResolvedValueOnce(
      jsonResponse(409, {
        success: false,
        error: '文档《policy.md》已存在（当前最新提交版本 v1），请确认是否更新',
        errorCode: 'INVALID_REQUEST',
        details: {
          existingDocument: { id: 'doc-1', name: 'policy.md', currentVersion: 1, servingVersion: 1 },
        },
      })
    );

    render(<KnowledgeWorkspace />);
    const file = new File(['# 新版正文 B'], 'policy.md', { type: 'text/markdown' });
    uploadInputFile(file);

    // 弹出确认框，按钮 testid 符合契约
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByTestId('reupload-confirm-cancel')).toBeInTheDocument();
    expect(screen.getByTestId('reupload-confirm-update')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('policy.md');
    expect(dialog).toHaveTextContent('v1');
    expect(dialog).toHaveTextContent('v2');
    expect(dialog).toHaveTextContent('旧版正文不再提供检索');
    expect(screen.getByTestId('reupload-confirm-cancel')).toHaveClass('min-h-[44px]');
    expect(screen.getByTestId('reupload-confirm-update')).toHaveClass('min-h-[44px]');

    // 首次只发出 1 次上传请求，不触发静默覆盖
    expect(fetchWithAuthMock).toHaveBeenCalledTimes(1);
    const firstForm = fetchWithAuthMock.mock.calls[0][1].body as FormData;
    expect(firstForm.get('documentId')).toBeNull();
    expect(firstForm.get('requestId')).toBeTruthy();

    fireEvent.click(screen.getByTestId('reupload-confirm-cancel'));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(fetchWithAuthMock).toHaveBeenCalledTimes(1);
    expect(handleFileUploadSuccessMock).not.toHaveBeenCalled();
  });

  it('点「更新」后复用同一 file 与 requestId、携带 documentId 和 expectedVersion 重传，成功后关闭弹框并刷新列表', async () => {
    fetchWithAuthMock
      .mockResolvedValueOnce(
        jsonResponse(409, {
          success: false,
          error: '文档《policy.md》已存在',
          errorCode: 'INVALID_REQUEST',
          details: {
            existingDocument: {
              id: 'doc-1',
              name: 'policy.md',
              currentVersion: 1,
              servingVersion: 1,
            },
          },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(202, {
          success: true,
          data: { document: { id: 'doc-1', name: 'policy.md', version: 2, status: 'pending' } },
          message: '文档已上传并加入排队',
        })
      );

    render(<KnowledgeWorkspace />);
    const file = new File(['# 确认更新后的正文 B'], 'policy.md', { type: 'text/markdown' });
    uploadInputFile(file);

    await screen.findByRole('dialog');
    fireEvent.click(screen.getByTestId('reupload-confirm-update'));

    await waitFor(() => {
      expect(fetchWithAuthMock).toHaveBeenCalledTimes(2);
    });

    const firstForm = fetchWithAuthMock.mock.calls[0][1].body as FormData;
    const secondForm = fetchWithAuthMock.mock.calls[1][1].body as FormData;
    expect(secondForm.get('documentId')).toBe('doc-1');
    expect(secondForm.get('expectedVersion')).toBe('1');
    expect(secondForm.get('requestId')).toBe(firstForm.get('requestId'));
    const uploadedFile = secondForm.get('file') as File;
    expect(uploadedFile.name).toBe('policy.md');
    expect(await uploadedFile.text()).toBe('# 确认更新后的正文 B');

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(handleFileUploadSuccessMock).toHaveBeenCalledTimes(1);
  });

  it('确认更新期间版本已被他人推进（返回普通版本冲突 409 无 existingDocument）时关闭弹框并提示版本冲突，不死循环重弹确认框', async () => {
    fetchWithAuthMock
      .mockResolvedValueOnce(
        jsonResponse(409, {
          success: false,
          error: '文档《policy.md》已存在',
          errorCode: 'INVALID_REQUEST',
          details: {
            existingDocument: { id: 'doc-1', name: 'policy.md', currentVersion: 1, servingVersion: 1 },
          },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(409, {
          success: false,
          error: '文档已被更新（当前最新提交版本 v2），请刷新后重试',
          errorCode: 'INVALID_REQUEST',
          details: { currentVersion: 2, servingVersion: 1 },
        })
      );

    render(<KnowledgeWorkspace />);
    uploadInputFile(new File(['内容 B'], 'policy.md', { type: 'text/markdown' }));

    await screen.findByRole('dialog');
    fireEvent.click(screen.getByTestId('reupload-confirm-update'));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(fetchWithAuthMock).toHaveBeenCalledTimes(2);
    expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('v2'));
    expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('文档已被更新'));
    // 不发生第三次上传，不重新弹出同名确认框
    expect(fetchWithAuthMock).toHaveBeenCalledTimes(2);
    expect(handleFileUploadSuccessMock).not.toHaveBeenCalled();
  });

  it('非同名确认结构的普通 409（如幂等冲突）不弹出同名确认对话框', async () => {
    fetchWithAuthMock.mockResolvedValueOnce(
      jsonResponse(409, {
        success: false,
        error: '相同请求标识对应的文件内容不一致，存在幂等冲突',
        errorCode: 'INVALID_REQUEST',
      })
    );

    render(<KnowledgeWorkspace />);
    uploadInputFile(new File(['任意内容'], 'other.md', { type: 'text/markdown' }));

    await waitFor(() => {
      expect(fetchWithAuthMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId('reupload-confirm-update')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('按 Esc 或遮罩关闭确认框按取消处理，不发第二次上传请求', async () => {
    fetchWithAuthMock.mockResolvedValueOnce(
      jsonResponse(409, {
        success: false,
        error: '同名确认',
        errorCode: 'INVALID_REQUEST',
        details: {
          existingDocument: { id: 'doc-1', name: 'policy.md', currentVersion: 2, servingVersion: 1 },
        },
      })
    );

    render(<KnowledgeWorkspace />);
    uploadInputFile(new File(['内容 C'], 'policy.md', { type: 'text/markdown' }));

    await screen.findByRole('dialog');
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape', code: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(fetchWithAuthMock).toHaveBeenCalledTimes(1);
    expect(handleFileUploadSuccessMock).not.toHaveBeenCalled();
  });
});

describe('同名确认之外的 409 响应处理', () => {
  it('409 但无 currentVersion（如幂等冲突）时不按版本冲突文案处理、不弹确认框', async () => {
    fetchWithAuthMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/documents') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ success: false, error: '相同请求标识对应的文件内容不一致', details: {} }),
          { status: 409 }
        );
      }
      return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
    });

    const { container } = render(<KnowledgeWorkspace />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['# 内容'], 'policy.md', { type: 'text/markdown' });
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith('相同请求标识对应的文件内容不一致');
    });
    expect(screen.queryByTestId('reupload-confirm-update')).toBeNull();
  });
});

describe('版本冲突文案与普通错误文案区分', () => {
  it('HTTP 409 且 details.currentVersion 为数字（非同名确认）时提示刷新重试文案', async () => {
    fetchWithAuthMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/documents') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ success: false, error: '原始冲突消息', details: { currentVersion: 4, servingVersion: 3 } }),
          { status: 409 }
        );
      }
      return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
    });

    const { container } = render(<KnowledgeWorkspace />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'policy.md')] } });
    });

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith('文档已被更新（当前最新提交版本 v4），请刷新后重试');
    });
    expect(screen.queryByTestId('reupload-confirm-update')).toBeNull();
  });

  it('非 409（如 500）即使 details 带 currentVersion 也展示原始错误消息而非版本冲突文案', async () => {
    fetchWithAuthMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/documents') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ success: false, error: '服务内部故障', details: { currentVersion: 4 } }),
          { status: 500 }
        );
      }
      return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
    });

    const { container } = render(<KnowledgeWorkspace />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'policy.md')] } });
    });

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith('服务内部故障');
    });
    expect(screen.queryByTestId('reupload-confirm-update')).toBeNull();
  });
});
