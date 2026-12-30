import { describe, it, expect, beforeEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DepositArtifactDialog } from './deposit-artifact-dialog';
import { useChatStore } from '@/stores/chat-store';
import type { Artifact } from '@repo/shared';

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

describe('DepositArtifactDialog 组件交互 (TC07 / ADR-0034)', () => {
  const sampleArtifact: Artifact = {
    id: 'art_100',
    type: 'markdown',
    title: '深度对比分析表',
    content: '# 对比\n\n- 方案A\n- 方案B',
    status: 'complete',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useChatStore.getState().reset();
    useChatStore.setState({
      artifacts: [sampleArtifact],
      activeArtifactId: sampleArtifact.id,
      isWorkspaceOpen: true,
    });

    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: [
              { id: 'kb_1', name: '技术知识库' },
              { id: 'kb_2', name: '行业研报库' },
            ],
          }),
        };
      }
      if (url.includes('/documents/artifact')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: { id: 'doc_new_1', name: '深度对比分析表' },
          }),
        };
      }
      return { ok: false, json: async () => ({ success: false }) };
    });
  });

  it('断言 1: 打开弹窗自动拉取知识库列表并回显标题', async () => {
    const onOpenChange = vi.fn();
    render(
      <DepositArtifactDialog
        open={true}
        onOpenChange={onOpenChange}
        artifact={sampleArtifact}
      />
    );

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith('/api/knowledge-bases');
    });

    expect(screen.getByText('沉淀至知识库')).toBeInTheDocument();
    const titleInput = screen.getByTestId('artifact-title-input');
    expect(titleInput).toHaveValue('深度对比分析表');
    expect(screen.getByText('技术知识库')).toBeInTheDocument();
  });

  it('断言 2: 支持通过回车添加多维标签 Badge 并支持移除', async () => {
    render(
      <DepositArtifactDialog
        open={true}
        onOpenChange={vi.fn()}
        artifact={sampleArtifact}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('artifact-tag-input')).toBeInTheDocument();
    });

    const tagInput = screen.getByTestId('artifact-tag-input');
    fireEvent.change(tagInput, { target: { value: '竞品调研' } });
    fireEvent.keyDown(tagInput, { key: 'Enter', code: 'Enter' });

    expect(screen.getByText('竞品调研')).toBeInTheDocument();

    // 移除标签
    const removeBtn = screen.getByRole('button', { name: '移除标签 竞品调研' });
    fireEvent.click(removeBtn);

    expect(screen.queryByText('竞品调研')).not.toBeInTheDocument();
  });

  it('断言 3: 选择知识库并点击确认后提交沉淀请求并标记 Store 已入库', async () => {
    const onOpenChange = vi.fn();
    render(
      <DepositArtifactDialog
        open={true}
        onOpenChange={onOpenChange}
        artifact={sampleArtifact}
        sessionId="sess_test_1"
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('confirm-deposit-btn')).toBeInTheDocument();
    });

    const confirmBtn = screen.getByTestId('confirm-deposit-btn');
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        '/api/knowledge-bases/kb_1/documents/artifact',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"title":"深度对比分析表"'),
        })
      );
    });

    // 验证 Store 中的产物已被标记为已入库
    const storedArt = useChatStore.getState().artifacts.find((a) => a.id === sampleArtifact.id);
    expect(storedArt?.kbDeposit?.deposited).toBe(true);
    expect(storedArt?.kbDeposit?.documentId).toBe('doc_new_1');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
  it('[TC10-6] 入库版本落后于当前版：提示当前已有新版本，提交内容为当前版并把入库版本绑定到当前版', async () => {
    const stale: Artifact = {
      id: 'art_200',
      type: 'markdown',
      title: '多版本研报',
      content: '# 研报\n\n第二版内容',
      status: 'complete',
      versions: [
        { id: 'v1', seq: 1, content: '# 研报\n\n第一版内容', createdAt: 1, source: { kind: 'generated' } },
        { id: 'v2', seq: 2, content: '# 研报\n\n第二版内容', createdAt: 2, source: { kind: 'patch' } },
      ],
      kbDeposit: {
        deposited: true,
        knowledgeBaseId: 'kb_1',
        knowledgeBaseName: '技术知识库',
        documentId: 'doc_old',
        depositedAt: new Date().toISOString(),
        versionId: 'v1',
      },
    };
    useChatStore.setState({ artifacts: [stale], activeArtifactId: stale.id, isWorkspaceOpen: true });

    render(<DepositArtifactDialog open={true} onOpenChange={vi.fn()} artifact={stale} />);

    await waitFor(() => {
      expect(screen.getByTestId('already-deposited-hint')).toHaveTextContent('入库于 v1，当前已有新版本 v2');
    });
    expect(screen.getByTestId('confirm-deposit-btn')).toHaveTextContent('确认另存新文档');

    fireEvent.click(screen.getByTestId('confirm-deposit-btn'));
    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        '/api/knowledge-bases/kb_1/documents/artifact',
        expect.objectContaining({ method: 'POST' })
      );
    });
    const call = mockFetchWithAuth.mock.calls.find((c) => String(c[0]).includes('/documents/artifact'))!;
    const body = JSON.parse(call[1].body as string);
    expect(body.content).toBe('# 研报\n\n第二版内容');
    expect(body.content).not.toContain('第一版');

    await waitFor(() => {
      const stored = useChatStore.getState().artifacts.find((a) => a.id === 'art_200');
      expect(stored?.kbDeposit?.versionId).toBe('v2');
      expect(stored?.kbDeposit?.documentId).toBe('doc_new_1');
    });
  });

  it('首次入库时记录入库版本；老数据无版本链时记为 v1', async () => {
    render(<DepositArtifactDialog open={true} onOpenChange={vi.fn()} artifact={sampleArtifact} />);
    await waitFor(() => expect(screen.getByTestId('confirm-deposit-btn')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('confirm-deposit-btn'));
    await waitFor(() => {
      const stored = useChatStore.getState().artifacts.find((a) => a.id === sampleArtifact.id);
      expect(stored?.kbDeposit?.versionId).toBe('v1');
    });
  });

  it('断言 6: open=false 不预请求；展示来源、目标库、版本与可编辑正文核对区，取消不写入', async () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <DepositArtifactDialog open={false} onOpenChange={onOpenChange} artifact={sampleArtifact} />
    );
    expect(mockFetchWithAuth).not.toHaveBeenCalled();

    rerender(
      <DepositArtifactDialog
        open={true}
        onOpenChange={onOpenChange}
        artifact={sampleArtifact}
        sessionId="sess_art_1"
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('artifact-review-summary')).toBeInTheDocument();
    });
    expect(screen.getByTestId('artifact-review-summary')).toHaveTextContent('技术知识库');
    expect(screen.getByTestId('artifact-review-summary')).toHaveTextContent('v1');
    expect(screen.getByTestId('artifact-review-summary')).toHaveTextContent('sess_art_1');

    const contentInput = screen.getByTestId('artifact-content-input');
    fireEvent.change(contentInput, { target: { value: '# 修订后的正文' } });
    expect(contentInput).toHaveValue('# 修订后的正文');

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(
      mockFetchWithAuth.mock.calls.some((c) => String(c[0]).includes('/documents/artifact'))
    ).toBe(false);
  });

  it('断言 7: 产物未完成时必须勾选完整性确认才可提交，且成功提示为「已保存，等待验证」', async () => {
    const { toast } = await import('sonner');
    const streamingArt: Artifact = {
      ...sampleArtifact,
      id: 'art_inc_1',
      status: 'streaming',
    };
    useChatStore.setState({ artifacts: [streamingArt], activeArtifactId: streamingArt.id });

    render(
      <DepositArtifactDialog
        open={true}
        onOpenChange={vi.fn()}
        artifact={streamingArt}
        sessionId="sess_inc"
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('artifact-incomplete-warning')).toBeInTheDocument();
    });

    const confirmBtn = screen.getByTestId('confirm-deposit-btn');
    expect(confirmBtn).toBeDisabled();

    fireEvent.click(screen.getByTestId('artifact-completeness-confirm-checkbox'));
    expect(confirmBtn).not.toBeDisabled();

    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('已保存，等待验证');
    });

    const call = mockFetchWithAuth.mock.calls.find((c) => String(c[0]).includes('/documents/artifact'))!;
    const body = JSON.parse(call[1].body as string);
    expect(body.completenessConfirmed).toBe(true);
    expect(body.operationKey).toBeTruthy();
    expect(body.saveMode).toBe('default');
    expect(body.sourceDeliveryState).toBe('incomplete');
  });

  it('断言 8: 遇 409 ALREADY_DEPOSITED 先展示已有条目，点击确认另存新文档才换新 operationKey 与 save_as_new 提交', async () => {
    const { toast } = await import('sonner');
    let attempt = 0;
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [{ id: 'kb_1', name: '技术知识库' }] }),
        };
      }
      if (url.includes('/documents/artifact')) {
        attempt += 1;
        if (attempt === 1) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              success: false,
              code: 'ALREADY_DEPOSITED',
              error: '该产物版本已保存',
              details: {
                existingItems: [
                  { id: 'doc_old_1', title: '深度对比分析表', knowledgeBaseName: '技术知识库' },
                ],
              },
            }),
          };
        }
        return {
          ok: true,
          status: 201,
          json: async () => ({ success: true, data: { id: 'doc_copy_2', name: '深度对比分析表' } }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    });

    render(
      <DepositArtifactDialog open={true} onOpenChange={vi.fn()} artifact={sampleArtifact} />
    );

    await waitFor(() => expect(screen.getByTestId('confirm-deposit-btn')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('confirm-deposit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('artifact-existing-deposit-items')).toBeInTheDocument();
    });
    expect(screen.getByTestId('artifact-existing-deposit-items')).toHaveTextContent('深度对比分析表');

    fireEvent.click(screen.getByTestId('artifact-save-as-new-btn'));
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('已保存，等待验证');
    });

    const calls = mockFetchWithAuth.mock.calls.filter((c) => String(c[0]).includes('/documents/artifact'));
    expect(calls).toHaveLength(2);
    const first = JSON.parse(calls[0][1].body as string);
    const second = JSON.parse(calls[1][1].body as string);
    expect(first.saveMode).toBe('default');
    expect(second.saveMode).toBe('save_as_new');
    expect(second.operationKey).not.toBe(first.operationKey);
  });

  it('断言 9 (工单 25): 保存返回 depositIntent 后展示 DepositResultPanel 并通过 onDepositSaved 同步给产物区', async () => {
    const onDepositSaved = vi.fn();
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [{ id: 'kb_1', name: '技术知识库' }] }),
        };
      }
      if (url.includes('/documents/artifact')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              id: 'doc_saved_9',
              name: '深度对比分析表',
              depositIntent: {
                id: 'int_art_9',
                knowledgeBaseId: 'kb_1',
                targetDocumentId: 'doc_saved_9',
                status: 'saved',
                verificationStatus: 'pending_verification',
              },
            },
          }),
        };
      }
      if (url.includes('/deposits/int_art_9/verify')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              intentId: 'int_art_9',
              knowledgeBaseId: 'kb_1',
              assetKind: 'artifact',
              status: 'saved',
              revoked: false,
              verificationStatus: 'verified',
              verificationLabel: '已可检索',
              reasonCode: 'verified',
              reason: '核验通过',
              queryUsed: '方案A的取值是什么？',
              verificationDurationMs: 36,
              discardedStale: false,
              targetFaqId: null,
              targetDocumentId: 'doc_saved_9',
              targetUrl: '/knowledge?kbId=kb_1&docId=doc_saved_9&fromChat=1&conversationId=sess_art_9',
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    });

    render(
      <DepositArtifactDialog
        open={true}
        onOpenChange={vi.fn()}
        artifact={sampleArtifact}
        sessionId="sess_art_9"
        onDepositSaved={onDepositSaved}
      />
    );

    await waitFor(() => expect(screen.getByTestId('confirm-deposit-btn')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('confirm-deposit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('deposit-result-panel')).toBeInTheDocument();
    });
    expect(onDepositSaved).toHaveBeenCalledWith(
      expect.objectContaining({
        intentId: 'int_art_9',
        knowledgeBaseId: 'kb_1',
        assetKind: 'artifact',
        targetDocumentId: 'doc_saved_9',
      })
    );
    await waitFor(() => {
      expect(screen.getByTestId('deposit-status-badge')).toHaveTextContent('已可检索');
    });
  });

  it('未传 sourceDeliveryState 且产物 streaming 或产物 complete 但 sourceDeliveryState=stopped 均视为未完成且默认未勾选确认', async () => {
    const streamingArt: Artifact = {
      ...sampleArtifact,
      id: 'art_stream',
      status: 'streaming',
    };
    const { rerender } = render(
      <DepositArtifactDialog
        open={true}
        onOpenChange={vi.fn()}
        artifact={streamingArt}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('artifact-completeness-confirm-checkbox')).toBeInTheDocument();
    });
    expect(screen.getByTestId('artifact-completeness-confirm-checkbox')).not.toBeChecked();
    expect(screen.getByTestId('confirm-deposit-btn')).toBeDisabled();

    rerender(
      <DepositArtifactDialog
        open={true}
        onOpenChange={vi.fn()}
        artifact={{ ...sampleArtifact, id: 'art_stopped_src', status: 'complete' }}
        sourceDeliveryState="stopped"
      />
    );
    await waitFor(() => {
      expect(screen.getByTestId('artifact-completeness-confirm-checkbox')).toBeInTheDocument();
    });
    expect(screen.getByTestId('confirm-deposit-btn')).toBeDisabled();
  });

  it('兼容 { knowledgeBases: [] } 嵌套列表响应格式', async () => {
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url === '/api/knowledge-bases') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: { knowledgeBases: [{ id: 'kb_nested', name: '嵌套结构产物库' }] },
          }),
        };
      }
      return { ok: false, json: async () => ({ success: false }) };
    });

    render(
      <DepositArtifactDialog
        open={true}
        onOpenChange={vi.fn()}
        artifact={sampleArtifact}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('artifact-review-summary')).toHaveTextContent('嵌套结构产物库');
    });
  });
});
