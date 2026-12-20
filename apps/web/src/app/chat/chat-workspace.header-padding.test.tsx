import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, act } from '@testing-library/react';
import ChatWorkspace from './chat-workspace';
import { useChatStore } from '@/stores/chat-store';
import { useConversationsStore } from '@/stores/conversations-store';

vi.mock('@/components/layout/app-layout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div data-testid="app-layout">{children}</div>,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/chat',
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

vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(),
}));

describe('ChatWorkspace Header 防遮挡自适应顶部间距', () => {
  beforeEach(() => {
    useChatStore.setState({
      messages: [
        {
          id: 'user-msg-1',
          role: 'user',
          content: '调研一下各个厂商的 token plan 的套餐用量',
        },
      ],
      isLoading: false,
      error: null,
      provider: 'doubao',
      model: 'doubao-pro',
      activeConversationId: 'test-conv-1',
      activeCapabilityPackKey: null,
      attachment: null,
    });
    useConversationsStore.setState({
      conversations: [
        {
          id: 'test-conv-1',
          title: '主流厂商Token套餐调研',
          messages: [],
          provider: 'doubao',
          model: 'doubao-pro',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      ],
      currentConversationId: 'test-conv-1',
      isLoaded: true,
      mode: 'single',
    });
  });

  it('消息列表滚动容器具备防遮挡安全顶部内边距（pt-[116px] sm:pt-[124px] 及动态 paddingTop）', () => {
    render(<ChatWorkspace />);

    // 获取消息滚动容器
    const scrollContainer = screen.getByTestId('messages-scroll-container');
    expect(scrollContainer).toBeInTheDocument();

    // 静态 Tailwind 类名应具备安全兜底间距（防止首条消息被 107px 的悬浮 Header 遮挡）
    expect(scrollContainer.className).toContain('pt-[116px]');
    expect(scrollContainer.className).toContain('sm:pt-[124px]');

    // 用户消息正常渲染
    expect(screen.getByText('调研一下各个厂商的 token plan 的套餐用量')).toBeInTheDocument();
  });

  it('对话页顶栏不再渲染材质浓度切换器，根节点不携带 data-chat-intensity', () => {
    const { container } = render(<ChatWorkspace />);

    // 正向对照：顶栏确实渲染了，否则「切换器不存在」会因顶栏缺席而空过成假绿
    expect(container.querySelector('header')).not.toBeNull();
    expect(screen.getByTestId('messages-scroll-container')).toBeInTheDocument();

    // 反例自证：切换器角色与三个档位文案全部不存在
    expect(screen.queryByRole('radiogroup', { name: '材质浓度' })).toBeNull();
    expect(screen.queryByRole('radio', { name: '饱和' })).toBeNull();
    expect(screen.queryByRole('radio', { name: '轻雾' })).toBeNull();
    expect(screen.queryByRole('radio', { name: '顶角' })).toBeNull();

    // 遗留 localStorage 偏好值不再影响外观：不再有节点携带驱动三档的属性
    expect(container.querySelector('[data-chat-intensity]')).toBeNull();
  });

  it('顶栏挂载后内联 paddingTop 生效（回归：isLoaded 加载态曾导致 ResizeObserver 永不挂载）', async () => {
    // happy-dom 无布局，offsetHeight 恒为 0；桩成窄屏顶栏实测高度 65px
    const offsetSpy = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockReturnValue(65);

    try {
      // 首帧处于加载态：顶栏不渲染。旧实现里依赖 [] 的 effect 会在此处因 headerRef.current 为 null 早退
      useConversationsStore.setState({ isLoaded: false });
      const { container } = render(<ChatWorkspace />);
      expect(container.querySelector('header')).toBeNull();

      await act(async () => {
        useConversationsStore.setState({ isLoaded: true });
      });

      expect(container.querySelector('header')).not.toBeNull();
      const scrollContainer = screen.getByTestId('messages-scroll-container');
      // 65px 顶栏 + 16px 安全间距；旧实现会停在 undefined、只剩静态 pt-[116px]
      expect(scrollContainer.style.paddingTop).toBe('81px');
    } finally {
      offsetSpy.mockRestore();
    }
  });

  it('非空对话态顶栏使用合法高遮罩表面，禁止静默失效的裸透明度刻度（防滚动透字重叠）', () => {
    render(<ChatWorkspace />);

    const header = screen.getByTestId('chat-workspace-header');
    expect(header).toBeInTheDocument();
    expect(header.className).not.toMatch(/\/92\b|\/94\b|\/76\b/);
    expect(header.className).toContain('bg-white/[0.96]');
  });
});
