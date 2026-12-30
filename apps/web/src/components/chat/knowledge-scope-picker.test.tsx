import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { KnowledgeScopePicker } from './knowledge-scope-picker';

const mockFetchWithAuth = vi.fn();
vi.mock('@/lib/api/client', () => ({
  fetchWithAuth: (...args: unknown[]) => mockFetchWithAuth(...args),
}));

describe('KnowledgeScopePicker 聊天输入区资料选择器（工单 15）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('挂载时不发请求；触发按钮满足 44px 触控热区且按需显示文案', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <KnowledgeScopePicker knowledgeScope={null} onChange={onChange} />
    );

    const btn = screen.getByRole('button', { name: '选择知识库资料' });
    expect(btn).toHaveTextContent('选资料');
    expect(btn.className).toContain('min-h-[44px]');
    expect(btn.className).toContain('min-w-[44px]');
    expect(screen.queryByTestId('knowledge-scope-picker-dialog')).not.toBeInTheDocument();
    expect(mockFetchWithAuth).not.toHaveBeenCalled();

    rerender(
      <KnowledgeScopePicker
        knowledgeScope={{ mode: 'explicit', knowledgeBaseIds: ['kb_1'] }}
        onChange={onChange}
      />
    );
    expect(screen.getByRole('button', { name: '选择知识库资料' })).toHaveTextContent('已选资料');
  });

  it('打开仅展示活跃知识库，支持勾选应用、取消与恢复自动', async () => {
    mockFetchWithAuth.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          knowledgeBases: [
            { id: 'kb_active', name: '报销制度库', status: 'active' },
            { id: 'kb_arch', name: '历史归档库', status: 'archived' },
          ],
        },
      }),
    });

    const onChange = vi.fn();
    render(<KnowledgeScopePicker knowledgeScope={null} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: '选择知识库资料' }));

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith('/api/knowledge-bases');
      expect(screen.getByText('报销制度库')).toBeInTheDocument();
    });
    expect(screen.queryByText('历史归档库')).not.toBeInTheDocument();

    // 勾选活跃库并点击应用范围
    fireEvent.click(screen.getByLabelText('选择知识库 报销制度库'));
    fireEvent.click(screen.getByRole('button', { name: '应用范围' }));
    expect(onChange).toHaveBeenCalledWith({
      mode: 'explicit',
      knowledgeBaseIds: ['kb_active'],
    });

    // 重开后点「恢复自动」回调 null
    fireEvent.click(screen.getByRole('button', { name: '选择知识库资料' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '恢复自动' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: '恢复自动' }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('展开文档按需加载并仅允许勾选已可检索文档；取消库联动清理文档', async () => {
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: {
              knowledgeBases: [{ id: 'kb_1', name: '制度库', status: 'active' }],
            },
          }),
        };
      }
      if (url === '/api/knowledge-bases/kb_1/documents') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: {
              documents: [
                {
                  id: 'doc_ready',
                  name: '差旅表.csv',
                  status: 'ready',
                  version: 3,
                  servingVersion: 2,
                },
                {
                  id: 'doc_pending',
                  name: '排队中.pdf',
                  status: 'processing',
                  version: 1,
                  servingVersion: null,
                },
              ],
            },
          }),
        };
      }
      throw new Error(`未预期请求: ${url}`);
    });

    const onChange = vi.fn();
    render(<KnowledgeScopePicker knowledgeScope={null} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: '选择知识库资料' }));
    await waitFor(() => {
      expect(screen.getByText('制度库')).toBeInTheDocument();
    });

    // 未展开前不请求文档列表
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '展开文档列表 制度库' }));
    await waitFor(() => {
      expect(screen.getByText('差旅表.csv')).toBeInTheDocument();
      expect(screen.getByText('排队中.pdf')).toBeInTheDocument();
    });

    // 未就绪文档禁用勾选
    expect(screen.getByLabelText('选择文档 排队中.pdf')).toBeDisabled();
    expect(screen.getByText('v2')).toBeInTheDocument();

    // 勾选就绪文档应自动包含所属知识库并携带 servingVersion=2
    fireEvent.click(screen.getByLabelText('选择文档 差旅表.csv'));
    fireEvent.click(screen.getByRole('button', { name: '应用范围' }));
    expect(onChange).toHaveBeenCalledWith({
      mode: 'explicit',
      knowledgeBaseIds: ['kb_1'],
      documentTargets: [
        {
          knowledgeBaseId: 'kb_1',
          documentId: 'doc_ready',
          documentVersion: 2,
          documentName: '差旅表.csv',
        },
      ],
    });

    // 再次打开并先取消所属知识库，再应用 -> 清空返回 null
    onChange.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '选择知识库资料' }));
    await waitFor(() => {
      expect(screen.getByLabelText('选择知识库 制度库')).toBeInTheDocument();
    });
    // 从已选状态直接测试取消库联动清除文档
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
  });

  it('从已有文档范围打开后取消知识库会联动移除文档并返回 null', async () => {
    mockFetchWithAuth.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          knowledgeBases: [{ id: 'kb_1', name: '制度库', status: 'active' }],
        },
      }),
    });

    const onChange = vi.fn();
    render(
      <KnowledgeScopePicker
        knowledgeScope={{
          mode: 'explicit',
          knowledgeBaseIds: ['kb_1'],
          documentTargets: [
            {
              knowledgeBaseId: 'kb_1',
              documentId: 'doc_ready',
              documentVersion: 2,
              documentName: '差旅表.csv',
            },
          ],
        }}
        onChange={onChange}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '选择知识库资料' }));
    await waitFor(() => {
      expect(screen.getByLabelText('选择知识库 制度库')).toBeChecked();
    });
    fireEvent.click(screen.getByLabelText('选择知识库 制度库'));
    fireEvent.click(screen.getByRole('button', { name: '应用范围' }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('知识库与文档列表请求失败时展示中文错误提示且不崩溃', async () => {
    mockFetchWithAuth.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ success: false, error: '服务端暂时不可用' }),
    });

    render(<KnowledgeScopePicker knowledgeScope={null} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '选择知识库资料' }));

    await waitFor(() => {
      expect(screen.getByTestId('knowledge-scope-picker-error')).toHaveTextContent(
        '服务端暂时不可用'
      );
    });

    // HTTP 200 但业务字段 success=false 时同样必须展示错误提示（杀 !res.ok || !json.success）
    mockFetchWithAuth.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: false, error: '业务校验未通过' }),
    });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    fireEvent.click(screen.getByRole('button', { name: '选择知识库资料' }));
    await waitFor(() => {
      expect(screen.getByTestId('knowledge-scope-picker-error')).toHaveTextContent(
        '业务校验未通过'
      );
    });

    // 文档列表异常提示
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: { knowledgeBases: [{ id: 'kb_err', name: '故障库', status: 'active' }] },
          }),
        };
      }
      throw new Error('network down');
    });

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    fireEvent.click(screen.getByRole('button', { name: '选择知识库资料' }));
    await waitFor(() => {
      expect(screen.getByText('故障库')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: '展开文档列表 故障库' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('网络异常，无法加载文档列表');
    });
  });

  it('取消勾选已选文档会从 documentTargets 移除且保留知识库', async () => {
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: { knowledgeBases: [{ id: 'kb_1', name: '制度库', status: 'active' }] },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          success: true,
          data: {
            documents: [
              { id: 'doc_1', name: '手册.md', status: 'ready', version: 1, servingVersion: 1 },
            ],
          },
        }),
      };
    });

    const onChange = vi.fn();
    render(
      <KnowledgeScopePicker
        knowledgeScope={{
          mode: 'explicit',
          knowledgeBaseIds: ['kb_1'],
          documentTargets: [
            {
              knowledgeBaseId: 'kb_1',
              documentId: 'doc_1',
              documentVersion: 1,
              documentName: '手册.md',
            },
          ],
        }}
        onChange={onChange}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '选择知识库资料' }));
    await waitFor(() => {
      expect(screen.getByText('制度库')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: '展开文档列表 制度库' }));
    await waitFor(() => {
      expect(screen.getByLabelText('选择文档 手册.md')).toBeChecked();
    });
    fireEvent.click(screen.getByLabelText('选择文档 手册.md'));
    fireEvent.click(screen.getByRole('button', { name: '应用范围' }));
    expect(onChange).toHaveBeenCalledWith({
      mode: 'explicit',
      knowledgeBaseIds: ['kb_1'],
    });
  });

  it('打开后加载期间展示加载提示，且重传处理中但仍有 servingVersion 的文档仍可选', async () => {
    let resolveKbs!: (value: unknown) => void;
    mockFetchWithAuth.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveKbs = resolve;
        })
    );

    render(<KnowledgeScopePicker knowledgeScope={null} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '选择知识库资料' }));

    await waitFor(() => {
      expect(screen.getByText('正在加载知识库…')).toBeInTheDocument();
    });

    resolveKbs({
      ok: true,
      json: async () => ({
        success: true,
        data: { knowledgeBases: [{ id: 'kb_reupload', name: '版本库', status: 'active' }] },
      }),
    });

    await waitFor(() => {
      expect(screen.getByText('版本库')).toBeInTheDocument();
    });

    mockFetchWithAuth.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          documents: [
            {
              id: 'doc_serving_v1',
              name: '更新中旧版可用.csv',
              status: 'processing',
              version: 2,
              servingVersion: 1,
            },
          ],
        },
      }),
    });

    fireEvent.click(screen.getByRole('button', { name: '展开文档列表 版本库' }));
    await waitFor(() => {
      expect(screen.getByLabelText('选择文档 更新中旧版可用.csv')).not.toBeDisabled();
    });
  });
});
