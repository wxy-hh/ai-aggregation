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
});
