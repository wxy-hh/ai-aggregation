import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, act, screen, fireEvent } from '@testing-library/react';
import { toast } from 'sonner';

import ChatWorkspace from './chat-workspace';
import { useChatStore } from '@/stores/chat-store';
import { useConversationsStore } from '@/stores/conversations-store';
import { useSettingsStore } from '@/stores/settings-store';

// 复用能力包测试的 mock 集合，不为错误回归新增 mock
vi.mock('@/components/layout/app-layout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="app-layout">{children}</div>
  ),
}));

vi.mock('@/components/auth/auth-guard', () => ({
  AuthGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/relay/use-relay-receive', () => ({
  useRelayReceive: () => ({
    initialized: true,
    bundle: null,
    replaceCandidate: null,
    isInvalid: false,
    draft: '',
    setDraft: vi.fn(),
    remove: vi.fn(),
    confirmReplace: vi.fn(),
    cancelReplace: vi.fn(),
    commitExecution: vi.fn(),
  }),
}));

// 消息项内的接力发射器依赖 next/navigation 的路由实例，测试环境无 App Router
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock('@/lib/api/agent-tools', () => ({
  fetchAgentTools: vi.fn(async () => []),
}));

vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(),
}));

const { mockPushMessageToFeishu, mockFetchChannelsOverview } = vi.hoisted(() => ({
  mockPushMessageToFeishu: vi.fn(),
  mockFetchChannelsOverview: vi.fn(),
}));

vi.mock('@/lib/api/channels', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/channels')>();
  return {
    ...actual,
    pushMessageToFeishu: (...args: unknown[]) => mockPushMessageToFeishu(...args),
    fetchChannelsOverview: (...args: unknown[]) => mockFetchChannelsOverview(...args),
  };
});

vi.mock('@/app/knowledge/_components/document-preview-drawer', () => ({
  DocumentPreviewDrawer: ({
    documentId,
    fallbackSnippet,
    onSourceInvalidated,
  }: {
    documentId?: string;
    fallbackSnippet?: string;
    onSourceInvalidated?: (payload: {
      knowledgeBaseId: string;
      documentId: string;
      reason: 'deleted';
    }) => void;
  }) => (
    <div>
      <span data-testid="mock-preview-doc-id">{documentId}</span>
      <span data-testid="mock-preview-snippet">{fallbackSnippet ?? ''}</span>
      <button
        type="button"
        data-testid="mock-invalidate-doc-a"
        onClick={() =>
          onSourceInvalidated?.({
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-a',
            reason: 'deleted',
          })
        }
      >
        模拟来源失效
      </button>
    </div>
  ),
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
      <div data-testid="mock-chat-feishu-modal">
        <button type="button" data-testid="mock-chat-feishu-connected" onClick={() => onConnected?.()}>
          模拟绑定完成
        </button>
        <button type="button" data-testid="mock-chat-feishu-cancel" onClick={() => onOpenChange?.(false)}>
          取消
        </button>
      </div>
    ) : null,
}));

describe('ChatWorkspace 错误提示去重', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/chat');
    useConversationsStore.setState({
      conversations: [],
      currentConversationId: null,
      mode: 'single',
      isLoaded: true,
    });
    useChatStore.setState({
      messages: [],
      isLoading: false,
      error: null,
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      activeConversationId: null,
      attachment: null,
    });
    useSettingsStore.setState({ agentModeEnabled: false });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('同一错误只产生一次提示，无关状态变化不重复', () => {
    const errorSpy = vi.spyOn(toast, 'error');
    render(<ChatWorkspace />);

    act(() => {
      useChatStore.setState({ error: new Error('生成失败') });
    });
    expect(errorSpy).toHaveBeenCalledTimes(1);

    act(() => {
      useChatStore.setState({ isLoading: true });
    });
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('错误消息为空时使用通用文案', () => {
    const errorSpy = vi.spyOn(toast, 'error');
    render(<ChatWorkspace />);

    act(() => {
      useChatStore.setState({ error: new Error('') });
    });

    expect(errorSpy).toHaveBeenCalledWith('请求失败，请稍后重试');
  });

  it('附件校验错误原样展示具体消息', () => {
    const errorSpy = vi.spyOn(toast, 'error');
    render(<ChatWorkspace />);

    act(() => {
      useChatStore.setState({ error: new Error('附件功能仅支持豆包模型') });
    });

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith('附件功能仅支持豆包模型');
  });

  it('pendingDraft 在空态与对话态同步写入底部输入框，且纯审批单卡隐藏重新生成按钮 (ADR-0092)', () => {
    // 1. 空态下点击快捷模板写入 relayDraft 并消费后，应正确清空 relayDraft，不遮蔽后续 pendingDraft（杀死 === -> !== 与 || -> &&）
    render(<ChatWorkspace />);
    const quickChips = screen.getByTestId('quick-actions-chips').querySelectorAll('button');
    fireEvent.click(quickChips[0]!);
    act(() => {
      useChatStore.getState().requestInputDraft('空态待发送草稿');
    });
    const emptyTa = screen.getByPlaceholderText(/输入/) as HTMLTextAreaElement;
    expect(emptyTa.value).toBe('空态待发送草稿');
    expect(useChatStore.getState().pendingDraft).toBeNull();

    // 2. 对话态末条为纯审批卡（content 为空）-> 隐藏重新生成回答按钮，且 pendingDraft 仍生效
    act(() => {
      useChatStore.setState({
        messages: [
          { id: 'u-1', role: 'user', content: '发送到飞书' },
          {
            id: 'a-1',
            role: 'assistant',
            content: '',
            approval: {
              callId: 'c1',
              toolName: 'wh_feishu_bot',
              toolDisplayName: '飞书群机器人',
              host: 'open.feishu.cn',
              params: { msg_type: 'text', content: JSON.stringify({ text: '已发送摘要' }) },
              token: 'tok-1',
              expiresAt: Date.now() + 60_000,
              status: 'confirmed',
              execution: { state: 'succeeded', summary: '调用成功 (HTTP 200)', sentText: '已发送摘要' },
            },
          },
        ],
      });
    });
    expect(screen.queryByRole('button', { name: '重新生成回答' })).not.toBeInTheDocument();

    act(() => {
      useChatStore.getState().requestInputDraft('对话态改写草稿');
    });
    const chatTa = screen.getByPlaceholderText(/输入/) as HTMLTextAreaElement;
    expect(chatTa.value).toBe('对话态改写草稿');
    expect(useChatStore.getState().pendingDraft).toBeNull();

    // 3. 携带正文的审批气泡并非纯审批卡 -> 仍允许重新生成（杀死 && -> || 变异）
    act(() => {
      useChatStore.setState({
        messages: [
          { id: 'u-1', role: 'user', content: '发送到飞书' },
          {
            id: 'a-2',
            role: 'assistant',
            content: '已完成任务并附加正文总结。',
            approval: {
              callId: 'c2',
              toolName: 'wh_feishu_bot',
              host: 'open.feishu.cn',
              params: {},
              token: 'tok-2',
              expiresAt: Date.now() + 60_000,
              status: 'confirmed',
            },
          },
        ],
      });
    });
    expect(screen.getByRole('button', { name: '重新生成回答' })).toBeInTheDocument();
  });

  it('推到飞书与完成后通知开关在未绑定时打开原位扫码弹层并在绑定后自动续接', async () => {
    const { ChannelApiError } = await import('@/lib/api/channels');
    const successSpy = vi.spyOn(toast, 'success');
    const errorSpy = vi.spyOn(toast, 'error');

    act(() => {
      useConversationsStore.setState({
        conversations: [
          {
            id: 'conv-push-test',
            title: '海报精修对话',
            messages: [],
            mode: 'single',
            provider: 'doubao',
            model: 'doubao-seed-evolving',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        currentConversationId: 'conv-push-test',
      });
      useChatStore.setState({
        messages: [
          { id: 'u-p1', role: 'user', content: '做张海报' },
          {
            id: 'a-p1',
            role: 'assistant',
            content: '海报精修结果正文',
            isStreaming: false,
            attachments: [
              { id: 'img-1', type: 'image', name: 'p1.png', imageUrl: 'https://cdn.example.com/p1.png', status: 'ready' },
            ],
            citations: {
              1: {
                knowledgeBaseId: 'kb-1',
                documentId: 'doc-1',
                documentName: '规范.pdf',
                documentVersion: 1,
                pageNumber: null,
                headingPath: null,
                chunkIndex: 0,
                snippet: '摘录',
              },
            },
          },
        ],
      });
    });

    render(<ChatWorkspace />);

    // 1. 点击推到飞书遇到未绑定 -> 弹原位框 -> 完成绑定后自动续推成功
    mockPushMessageToFeishu
      .mockRejectedValueOnce(new ChannelApiError('未绑定', 400, 'FEISHU_NOT_BOUND'))
      .mockResolvedValueOnce({
        conversationId: 'conv-push-test',
        channelMessageId: 'cm-1',
        feishuMessageId: 'om-1',
      });

    fireEvent.click(screen.getByTestId('message-push-feishu-btn'));
    await screen.findByTestId('mock-chat-feishu-modal');

    fireEvent.click(screen.getByTestId('mock-chat-feishu-connected'));
    await screen.findByText(/海报精修结果正文/);
    expect(mockPushMessageToFeishu).toHaveBeenCalledTimes(2);
    expect(mockPushMessageToFeishu).toHaveBeenLastCalledWith({
      conversationId: 'conv-push-test',
      title: '海报精修对话',
      content: '海报精修结果正文',
      images: [{ url: 'https://cdn.example.com/p1.png' }],
      citations: ['规范.pdf'],
    });
    expect(successSpy).toHaveBeenCalledWith('已推送到你的飞书私聊');

    // 2. 其他推送错误 -> error toast
    mockPushMessageToFeishu.mockRejectedValueOnce(new Error('服务异常'));
    fireEvent.click(screen.getByTestId('message-push-feishu-btn'));
    await vi.waitFor(() => {
      expect(errorSpy).toHaveBeenCalledWith('服务异常');
    });

    // 3. ChannelApiError(非 NOT_BOUND 且非 404) 与纯文本（无 title、无 attachments、无 citations）分支
    mockPushMessageToFeishu.mockRejectedValueOnce(
      new ChannelApiError('服务端限流', 429, 'RATE_LIMIT')
    );
    act(() => {
      useConversationsStore.setState({
        conversations: [
          {
            id: 'conv-plain',
            title: '',
            messages: [],
            mode: 'single',
            provider: 'doubao',
            model: 'doubao-seed-evolving',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        currentConversationId: 'conv-plain',
      });
      useChatStore.setState({
        messages: [
          {
            id: 'a-plain',
            role: 'assistant',
            content: '纯文本回答',
            isStreaming: false,
            attachments: [
              { id: 'f1', type: 'file', name: 'doc.pdf', fileId: 'file-1', status: 'ready' },
              { id: 'i-empty', type: 'image', name: 'empty.png', imageUrl: '', status: 'ready' },
            ],
          },
        ],
      });
    });
    fireEvent.click(screen.getByTestId('message-push-feishu-btn'));
    await vi.waitFor(() => {
      expect(errorSpy).toHaveBeenCalledWith('服务端限流');
    });
    expect(mockPushMessageToFeishu).toHaveBeenLastCalledWith({
      conversationId: 'conv-plain',
      title: undefined,
      content: '纯文本回答',
      images: [],
      citations: [],
    });

    // 4. 完成后通知开关未绑定 -> 弹原位框 -> 绑定完成后自动开启 notifyFeishuOnComplete
    mockFetchChannelsOverview.mockResolvedValueOnce({ feishu: { status: 'unbound' } });
    fireEvent.click(screen.getByTestId('chat-notify-feishu-toggle'));
    await screen.findByTestId('mock-chat-feishu-modal');
    fireEvent.click(screen.getByTestId('mock-chat-feishu-connected'));
    await vi.waitFor(() => {
      expect(useChatStore.getState().notifyFeishuOnComplete).toBe(true);
    });
  });

  it('来源失效时清理匹配引用并保留无关引用，全删则置 undefined 且标 invalidated；restoreScroll 按 URL conversationId 切换会话', async () => {
    window.history.replaceState({}, '', '/chat?restoreScroll=1&conversationId=conv-target');
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-origin',
          title: '原会话',
          messages: [],
          mode: 'single',
          provider: 'doubao',
          model: 'doubao-seed-evolving',
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'conv-target',
          title: '目标会话',
          messages: [],
          mode: 'single',
          provider: 'doubao',
          model: 'doubao-seed-evolving',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      currentConversationId: 'conv-origin',
      isLoaded: true,
    });

    render(<ChatWorkspace />);

    await vi.waitFor(() => {
      expect(useConversationsStore.getState().currentConversationId).toBe('conv-target');
    });

    act(() => {
      useChatStore.setState({
        messages: [
          {
            id: 'm-no-cite',
            role: 'assistant',
            content: '无引用消息',
            isStreaming: false,
          },
          {
            id: 'm-only-a',
            role: 'assistant',
            content: '仅引用 doc-a',
            isStreaming: false,
            citations: {
              1: {
                knowledgeBaseId: 'kb-1',
                documentId: 'doc-a',
                documentName: '文档A',
                documentVersion: 1,
                chunkIndex: 0,
                pageNumber: 1,
                headingPath: null,
              },
            },
          },
          {
            id: 'm-mixed',
            role: 'assistant',
            content: '同时引用 doc-a 与 doc-b',
            isStreaming: false,
            citations: {
              1: {
                knowledgeBaseId: 'kb-1',
                documentId: 'doc-a',
                documentName: '文档A',
                documentVersion: 1,
                chunkIndex: 0,
                pageNumber: 1,
                headingPath: null,
              },
              2: {
                knowledgeBaseId: 'kb-1',
                documentId: 'doc-b',
                documentName: '文档B',
                documentVersion: 1,
                chunkIndex: 0,
                pageNumber: 1,
                headingPath: null,
              },
            },
          },
        ],
      });
    });

    fireEvent.click(screen.getByTestId('mock-invalidate-doc-a'));

    const msgs = useChatStore.getState().messages;
    const onlyA = msgs.find((m) => m.id === 'm-only-a');
    expect(onlyA?.citations).toBeUndefined();
    expect(onlyA?.provenanceStatus).toBe('invalidated');

    const mixed = msgs.find((m) => m.id === 'm-mixed');
    expect(mixed?.citations?.[1]).toBeUndefined();
    expect(mixed?.citations?.[2]?.documentId).toBe('doc-b');
    expect(mixed?.provenanceStatus).toBe('invalidated');

    const noCite = msgs.find((m) => m.id === 'm-no-cite');
    expect(noCite?.provenanceStatus).toBeUndefined();

    // 再次触发失效时已无匹配引用，messages 引用应保持不变（杀 let changed = false）
    const snapshotBefore = useChatStore.getState().messages;
    fireEvent.click(screen.getByTestId('mock-invalidate-doc-a'));
    expect(useChatStore.getState().messages).toBe(snapshotBefore);
  });

  it('预览 doc-b 时触发 doc-a 失效不得清空 doc-b 的 fallbackSnippet', async () => {
    useChatStore.setState({
      messages: [
        {
          id: 'm-cite-b',
          role: 'assistant',
          content: '详见说明 [^1]',
          isStreaming: false,
          citations: {
            1: {
              knowledgeBaseId: 'kb-1',
              documentId: 'doc-b',
              documentName: '文档B',
              documentVersion: 1,
              chunkIndex: 0,
              pageNumber: 1,
              headingPath: null,
              snippet: '保留的文档B片段',
            },
          },
        },
      ],
    });
    render(<ChatWorkspace />);
    const badge = await screen.findByTestId('citation-badge-1');
    fireEvent.click(badge);
    expect(screen.getByTestId('mock-preview-doc-id')).toHaveTextContent('doc-b');
    expect(screen.getByTestId('mock-preview-snippet')).toHaveTextContent('保留的文档B片段');

    fireEvent.click(screen.getByTestId('mock-invalidate-doc-a'));
    expect(screen.getByTestId('mock-preview-snippet')).toHaveTextContent('保留的文档B片段');
  });

  it('restoreScroll=1 且 URL 不含 conversationId 时从 sessionStorage 恢复目标会话', async () => {
    window.sessionStorage.setItem(
      'ai-agg:citation-return-state:v1',
      JSON.stringify({ conversationId: 'conv-from-storage', scrollTop: 120, savedAt: 1 })
    );
    window.history.replaceState({}, '', '/chat?restoreScroll=1');
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-origin',
          title: '原会话',
          messages: [],
          mode: 'single',
          provider: 'doubao',
          model: 'doubao-seed-evolving',
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'conv-from-storage',
          title: '存储会话',
          messages: [],
          mode: 'single',
          provider: 'doubao',
          model: 'doubao-seed-evolving',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      currentConversationId: 'conv-origin',
      isLoaded: true,
    });

    render(<ChatWorkspace />);
    await vi.waitFor(() => {
      expect(useConversationsStore.getState().currentConversationId).toBe('conv-from-storage');
    });
  });

  it('isLoaded=false 时即使 URL 含 restoreScroll=1 也不得提前消费或切换会话', () => {
    window.sessionStorage.setItem(
      'ai-agg:citation-return-state:v1',
      JSON.stringify({ conversationId: 'conv-wait', scrollTop: 80, savedAt: 1 })
    );
    window.history.replaceState({}, '', '/chat?restoreScroll=1&conversationId=conv-wait');
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-origin',
          title: '原会话',
          messages: [],
          mode: 'single',
          provider: 'doubao',
          model: 'doubao-seed-evolving',
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'conv-wait',
          title: '待恢复会话',
          messages: [],
          mode: 'single',
          provider: 'doubao',
          model: 'doubao-seed-evolving',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      currentConversationId: 'conv-origin',
      isLoaded: false,
    });

    render(<ChatWorkspace />);
    expect(useConversationsStore.getState().currentConversationId).toBe('conv-origin');
    expect(window.sessionStorage.getItem('ai-agg:citation-return-state:v1')).not.toBeNull();
  });
});
