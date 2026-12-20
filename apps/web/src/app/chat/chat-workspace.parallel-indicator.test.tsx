/**
 * chat-workspace.parallel-indicator.test.tsx —— 侧边栏 Agent 后台运行态呼吸指示圆点测试
 *
 * 覆盖 P1-1：
 * 1. 后台挂起（runPending: true + runId）的非当前会话显示呼吸指示圆点；
 * 2. 当前活跃会话处于 Agent 流式运行态（isLoading: true + runId + isStreaming）时显示指示圆点；
 * 3. 已完成或普通无 runId 会话不显示指示圆点；
 * 4. 进入批量管理态时隐藏指示圆点，退出管理态后恢复。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import ChatWorkspace from './chat-workspace';
import { useChatStore } from '@/stores/chat-store';
import { useComparisonStore } from '@/stores/comparison-store';
import { useConversationsStore } from '@/stores/conversations-store';

vi.mock('@/components/layout/app-layout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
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

vi.mock('@/lib/api/agent-tools', () => ({
  fetchAgentTools: vi.fn(async () => []),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/chat',
  useParams: () => ({}),
}));

vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(async () => ({ ok: true, json: async () => ({ deleted: 0 }) })),
}));

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

describe('侧边栏 Agent 后台运行态指示圆点（P1-1）', () => {
  beforeEach(() => {
    const now = Date.now();
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-active-agent',
          title: '当前运行对话',
          messages: [
            { id: 'u1', role: 'user', content: '问题1' },
            { id: 'a1', role: 'assistant', content: '正在输出', isStreaming: true, runId: 'run-1' },
          ],
          provider: 'deepseek',
          model: 'deepseek-flash',
          createdAt: now,
          updatedAt: now,
          mode: 'single',
        },
        {
          id: 'conv-bg-agent',
          title: '后台并行对话',
          messages: [
            { id: 'u2', role: 'user', content: '问题2' },
            {
              id: 'a2',
              role: 'assistant',
              content: '',
              isStreaming: false,
              runPending: true,
              runId: 'run-2',
            },
          ],
          provider: 'deepseek',
          model: 'deepseek-flash',
          createdAt: now - 10,
          updatedAt: now - 10,
          mode: 'single',
        },
        {
          id: 'conv-done',
          title: '已完成对话',
          messages: [
            { id: 'u3', role: 'user', content: '问题3' },
            {
              id: 'a3',
              role: 'assistant',
              content: '已完成内容',
              isStreaming: false,
              runPending: false,
              runId: 'run-3',
            },
          ],
          provider: 'deepseek',
          model: 'deepseek-flash',
          createdAt: now - 20,
          updatedAt: now - 20,
          mode: 'single',
        },
        {
          id: 'conv-plain',
          title: '普通会话',
          messages: [
            { id: 'u4', role: 'user', content: '普通' },
            { id: 'a4', role: 'assistant', content: '普通回复', isStreaming: false },
          ],
          provider: 'xunfei',
          model: 'lite',
          createdAt: now - 30,
          updatedAt: now - 30,
          mode: 'single',
        },
      ],
      currentConversationId: 'conv-active-agent',
      mode: 'single',
      lastActiveSingleId: 'conv-active-agent',
      lastActiveCompareId: null,
      isLoaded: true,
    });

    useChatStore.setState({
      activeConversationId: 'conv-active-agent',
      isLoading: true,
      messages: [
        { id: 'u1', role: 'user', content: '问题1' },
        { id: 'a1', role: 'assistant', content: '正在输出', isStreaming: true, runId: 'run-1' },
      ],
    });
  });

  afterEach(() => {
    cleanup();
    useChatStore.getState().reset();
    useComparisonStore.getState().reset();
  });

  it('为当前运行态与后台 runPending 会话显示呼吸圆点，已完成和普通会话不显示，管理态隐藏', () => {
    render(<ChatWorkspace />);

    // 桌面侧栏与移动抽屉共用同一套 renderConversationList（移动端未打开抽屉时仅渲染一份）
    const activeIndicator = screen.getByTestId('conversation-running-indicator-conv-active-agent');
    const bgIndicator = screen.getByTestId('conversation-running-indicator-conv-bg-agent');
    expect(activeIndicator).toBeInTheDocument();
    expect(bgIndicator).toBeInTheDocument();
    expect(activeIndicator).toHaveAttribute('aria-label', '后台任务运行中');

    // 验证包含无障碍减动效收敛类（左侧原位细弧转圈）
    expect(bgIndicator.innerHTML).toContain('chat-run-spinner');
    expect(bgIndicator.innerHTML).toContain('motion-reduce:animate-none');

    // 已完成与普通会话不渲染指示圆点
    expect(screen.queryByTestId('conversation-running-indicator-conv-done')).not.toBeInTheDocument();
    expect(screen.queryByTestId('conversation-running-indicator-conv-plain')).not.toBeInTheDocument();

    // 进入管理态后隐藏指示圆点
    fireEvent.click(screen.getByTestId('sidebar-manage-button'));
    expect(
      screen.queryByTestId('conversation-running-indicator-conv-active-agent')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId('conversation-running-indicator-conv-bg-agent')
    ).not.toBeInTheDocument();

    // 退出管理态后恢复指示圆点
    fireEvent.click(screen.getByTestId('manage-cancel-button'));
    expect(
      screen.getByTestId('conversation-running-indicator-conv-bg-agent')
    ).toBeInTheDocument();
  });

  it('活跃普通对话（无 runId）流式输出或空闲时均不误显圆点；活跃会话处于 runPending/reconnectingAttempt 时也显示圆点', () => {
    const now = Date.now();
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-active-plain',
          title: '普通流式对话',
          messages: [
            { id: 'u1', role: 'user', content: '你好' },
            { id: 'a1', role: 'assistant', content: '输出中', isStreaming: true },
          ],
          provider: 'xunfei',
          model: 'lite',
          createdAt: now,
          updatedAt: now,
          mode: 'single',
        },
        {
          id: 'conv-active-reconnect',
          title: '重连中对话',
          messages: [
            { id: 'u2', role: 'user', content: '重连问题' },
            {
              id: 'a2',
              role: 'assistant',
              content: '半截',
              isStreaming: false,
              runPending: false,
              reconnectingAttempt: 2,
              runId: 'run-reconn',
            },
          ],
          provider: 'deepseek',
          model: 'deepseek-flash',
          createdAt: now - 10,
          updatedAt: now - 10,
          mode: 'single',
        },
      ],
      currentConversationId: 'conv-active-plain',
      mode: 'single',
      lastActiveSingleId: 'conv-active-plain',
      lastActiveCompareId: null,
      isLoaded: true,
    });

    // 普通对话正在流式输出（isLoading: true 且 assistant 无 runId）不应显示 Agent 指示圆点
    useChatStore.setState({
      activeConversationId: 'conv-active-plain',
      isLoading: true,
      messages: [
        { id: 'u1', role: 'user', content: '你好' },
        { id: 'a1', role: 'assistant', content: '输出中', isStreaming: true },
      ],
    });
    const { rerender } = render(<ChatWorkspace />);
    expect(
      screen.queryByTestId('conversation-running-indicator-conv-active-plain')
    ).not.toBeInTheDocument();

    // 若活跃会话是 Agent 正在重连（isStreaming: false, runPending: false, reconnectingAttempt: 2），应显示指示圆点；
    // 一旦 isLoading 变为 false，活跃会话指示圆点应消失
    useConversationsStore.setState({ currentConversationId: 'conv-active-reconnect' });
    useChatStore.setState({
      activeConversationId: 'conv-active-reconnect',
      isLoading: true,
      messages: [
        { id: 'u2', role: 'user', content: '重连问题' },
        {
          id: 'a2',
          role: 'assistant',
          content: '半截',
          isStreaming: false,
          runPending: false,
          reconnectingAttempt: 2,
          runId: 'run-reconn',
        },
      ],
    });
    rerender(<ChatWorkspace />);
    expect(
      screen.getByTestId('conversation-running-indicator-conv-active-reconnect')
    ).toBeInTheDocument();

    useChatStore.setState({ isLoading: false });
    rerender(<ChatWorkspace />);
    expect(
      screen.queryByTestId('conversation-running-indicator-conv-active-reconnect')
    ).not.toBeInTheDocument();
  });

  it('单聊后台流与并行对比后台流同时运行时均显示呼吸圆点，完成后消失、管理态隐藏', () => {
    const now = Date.now();
    useConversationsStore.setState({
      conversations: [
        {
          id: 'single-bg',
          title: '单聊后台任务',
          messages: [{ id: 'u1', role: 'user', content: '单聊' }],
          provider: 'xunfei',
          model: 'lite',
          createdAt: now,
          updatedAt: now,
          mode: 'single',
        },
        {
          id: 'compare-bg',
          title: '并行对比后台任务',
          messages: [],
          turns: [],
          provider: 'xunfei',
          model: 'lite',
          createdAt: now - 10,
          updatedAt: now - 10,
          mode: 'compare',
        },
      ],
      currentConversationId: 'single-bg',
      mode: 'single',
      lastActiveSingleId: 'single-bg',
      lastActiveCompareId: 'compare-bg',
      isLoaded: true,
    });

    act(() => {
      useChatStore.setState({
        activeConversationId: 'single-bg',
        isLoading: false,
        messages: [{ id: 'u1', role: 'user', content: '单聊' }],
        runningSingleConversationIds: ['single-bg'],
      });
      useComparisonStore.setState({ runningComparisonIds: ['compare-bg'] });
    });

    const { rerender } = render(<ChatWorkspace />);
    expect(screen.getByTestId('conversation-running-indicator-single-bg')).toBeInTheDocument();
    expect(screen.getByTestId('conversation-running-indicator-compare-bg')).toBeInTheDocument();

    // 批量管理态时统一隐藏
    fireEvent.click(screen.getByTestId('sidebar-manage-button'));
    expect(
      screen.queryByTestId('conversation-running-indicator-single-bg')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId('conversation-running-indicator-compare-bg')
    ).not.toBeInTheDocument();

    // 退出管理态且两者均完成后消失
    fireEvent.click(screen.getByTestId('manage-cancel-button'));
    act(() => {
      useChatStore.setState({ runningSingleConversationIds: [] });
      useComparisonStore.setState({ runningComparisonIds: [] });
    });
    rerender(<ChatWorkspace />);
    expect(
      screen.queryByTestId('conversation-running-indicator-single-bg')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId('conversation-running-indicator-compare-bg')
    ).not.toBeInTheDocument();
  });
});
