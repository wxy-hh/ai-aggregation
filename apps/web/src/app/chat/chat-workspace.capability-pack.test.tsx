import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import ChatWorkspace from './chat-workspace';
import { useChatStore } from '@/stores/chat-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useConversationsStore } from '@/stores/conversations-store';

vi.mock('@/components/layout/app-layout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div data-testid="app-layout">{children}</div>,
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

describe('ChatWorkspace 场景能力包空态卡片交互 (ADR-0014 / 工单 01)', () => {
  beforeEach(() => {
    useChatStore.setState({
      messages: [],
      isLoading: false,
      error: null,
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      activeConversationId: 'test-conv-1',
      activeCapabilityPackKey: null,
      attachment: null,
    });
    useConversationsStore.setState({
      conversations: [
        {
          id: 'test-conv-1',
          title: '新对话',
          messages: [],
          provider: 'doubao',
          model: 'doubao-seed-evolving',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          mode: 'single',
        },
      ],
      currentConversationId: 'test-conv-1',
      mode: 'single',
      isLoaded: true,
    });
    useSettingsStore.setState({ agentModeEnabled: false });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('未开启 Agent 模式时：空态页展示通用助手入口，不展示能力包卡片网格', () => {
    useSettingsStore.setState({ agentModeEnabled: false });
    render(<ChatWorkspace />);

    expect(screen.queryByTestId('capability-packs-grid')).not.toBeInTheDocument();
    expect(screen.getByText('生成周报框架')).toBeInTheDocument();
  });

  it('开启 Agent 模式且对话为空时：空态页渲染能力包卡片网格（深度调研与图文报告）', () => {
    useSettingsStore.setState({ agentModeEnabled: true });
    render(<ChatWorkspace />);

    const grid = screen.getByTestId('capability-packs-grid');
    expect(grid).toBeInTheDocument();

    const researchCard = screen.getByTestId('capability-pack-card-deep-research');
    expect(researchCard).toBeInTheDocument();
    expect(researchCard).toHaveTextContent('深度调研');
    expect(researchCard).toHaveTextContent('最多 4 个研究环节');
    expect(researchCard).not.toHaveTextContent('步上限');

    const visualCard = screen.getByTestId('capability-pack-card-visual-report');
    expect(visualCard).toBeInTheDocument();
    expect(visualCard).toHaveTextContent('图文报告');
    expect(visualCard).toHaveTextContent('5 步上限');

    const knowledgeCard = screen.getByTestId('capability-pack-card-knowledge-qa');
    expect(knowledgeCard).toBeInTheDocument();
    expect(knowledgeCard).toHaveTextContent('知识库问答');
    expect(knowledgeCard).toHaveTextContent('5 步上限');
  });

  it('点击「深度调研」卡片：自动设置能力包标记并预填调研模板到输入框', async () => {
    useSettingsStore.setState({ agentModeEnabled: true });
    render(<ChatWorkspace />);

    const researchCard = screen.getByTestId('capability-pack-card-deep-research');
    await act(async () => {
      fireEvent.click(researchCard);
    });

    // 1. 设置能力包标记为 deep-research
    expect(useChatStore.getState().activeCapabilityPackKey).toBe('deep-research');

    // 2. 输入框中预填了专业调研 Prompt 模板
    const textarea = screen.getByPlaceholderText('输入消息…') as HTMLTextAreaElement;
    expect(textarea.value).toContain('深度调研');
    expect(textarea.value).toContain('交叉验证');

    // 3. 输入坞上方渲染出「深度调研」能力包徽标
    expect(screen.getByTestId('capability-pack-badge')).toHaveTextContent('深度调研');
  });

  it('点击「图文报告」卡片：自动设置能力包标记并预填图文报告模板到输入框', async () => {
    useSettingsStore.setState({ agentModeEnabled: true });
    render(<ChatWorkspace />);

    const visualCard = screen.getByTestId('capability-pack-card-visual-report');
    await act(async () => {
      fireEvent.click(visualCard);
    });

    // 1. 设置能力包标记为 visual-report
    expect(useChatStore.getState().activeCapabilityPackKey).toBe('visual-report');

    // 2. 输入框中预填了图文报告 Prompt 模板
    const textarea = screen.getByPlaceholderText('输入消息…') as HTMLTextAreaElement;
    expect(textarea.value).toContain('图文并茂');

    // 3. 输入坞上方渲染出「图文报告」能力包徽标
    expect(screen.getByTestId('capability-pack-badge')).toHaveTextContent('图文报告');
  });

  it('点击「知识库问答」卡片：自动设置能力包标记并预填知识库问答模板到输入框 (工单 08 / QA-013)', async () => {
    useSettingsStore.setState({ agentModeEnabled: true });
    render(<ChatWorkspace />);

    const knowledgeCard = screen.getByTestId('capability-pack-card-knowledge-qa');
    await act(async () => {
      fireEvent.click(knowledgeCard);
    });

    // 1. 设置能力包标记为 knowledge-qa
    expect(useChatStore.getState().activeCapabilityPackKey).toBe('knowledge-qa');

    // 2. 输入框中预填了知识库问答 Prompt 模板
    const textarea = screen.getByPlaceholderText('输入消息…') as HTMLTextAreaElement;
    expect(textarea.value).toContain('知识库');
    expect(textarea.value).toContain('[^n]');

    // 3. 输入坞上方渲染出「知识库问答」能力包徽标
    expect(screen.getByTestId('capability-pack-badge')).toHaveTextContent('知识库问答');
  });

  it('顶栏三态切换（单聊 / 并行对比 / Agent）正确投影到双 store 并锁定 Agent 托管模型', async () => {
    render(<ChatWorkspace />);

    // 初始在单聊，居中空态输入坞已渲染
    expect(screen.getByTestId('empty-centered-dock')).toBeInTheDocument();

    // 切到 Agent：保持 mode=single，开启 agentModeEnabled 并切换至 DeepSeek Flash
    const agentTabs = screen.getAllByTestId('mode-tab-agent');
    await act(async () => {
      fireEvent.click(agentTabs[0]);
    });
    expect(useConversationsStore.getState().mode).toBe('single');
    expect(useSettingsStore.getState().agentModeEnabled).toBe(true);
    expect(useChatStore.getState().provider).toBe('deepseek');
    expect(useChatStore.getState().model).toBe('deepseek-flash');
    expect(screen.getAllByTestId('agent-engine-pill').length).toBeGreaterThan(0);

    // 切到并行对比：mode=compare
    const compareTabs = screen.getAllByTestId('mode-tab-compare');
    await act(async () => {
      fireEvent.click(compareTabs[0]);
    });
    expect(useConversationsStore.getState().mode).toBe('compare');

    // 切回单聊：mode=single 且 agentModeEnabled=false
    const singleTabs = screen.getAllByTestId('mode-tab-single');
    await act(async () => {
      fireEvent.click(singleTabs[0]);
    });
    expect(useConversationsStore.getState().mode).toBe('single');
    expect(useSettingsStore.getState().agentModeEnabled).toBe(false);
  });

  it('单聊顶部模型槽支持打开分组 Popover、搜索过滤与一键切换模型', async () => {
    render(<ChatWorkspace />);

    const trigger = screen.getByTestId('single-model-trigger');
    await act(async () => {
      fireEvent.click(trigger);
    });

    expect(screen.getByTestId('single-model-popover')).toBeInTheDocument();
    const searchInput = screen.getByTestId('single-model-search-input');
    await act(async () => {
      fireEvent.change(searchInput, { target: { value: 'DeepSeek' } });
    });

    const dsOption = screen.getByTestId('single-model-option-deepseek-deepseek-flash');
    expect(dsOption).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(dsOption);
    });

    expect(useChatStore.getState().provider).toBe('deepseek');
    expect(useChatStore.getState().model).toBe('deepseek-flash');
    expect(screen.queryByTestId('single-model-popover')).not.toBeInTheDocument();
  });

  it('桌面端与移动端分段器宽度、外部切入/退出 Agent 时的弹层自动收起均符合契约', async () => {
    render(<ChatWorkspace />);

    const tablists = screen.getAllByRole('tablist', { name: '对话模式切换' });
    const desktopTablist = tablists.find((el) => el.id === 'desktop');
    const mobileTablist = tablists.find((el) => el.id === 'mobile');
    expect(desktopTablist).toHaveClass('min-w-[246px]');
    expect(desktopTablist).not.toHaveClass('w-full');
    expect(mobileTablist).toHaveClass('w-full');

    // 打开单聊模型 Popover 后，外部开启 Agent 应立即收起单聊 Popover
    await act(async () => {
      fireEvent.click(screen.getByTestId('single-model-trigger'));
    });
    expect(screen.getByTestId('single-model-popover')).toBeInTheDocument();

    await act(async () => {
      useSettingsStore.setState({ agentModeEnabled: true });
    });
    expect(screen.queryByTestId('single-model-popover')).not.toBeInTheDocument();

    // 切回单聊后，先前被收起的单聊模型 Popover 不应残留重新弹开
    await act(async () => {
      useSettingsStore.setState({ agentModeEnabled: false });
    });
    expect(screen.queryByTestId('single-model-popover')).not.toBeInTheDocument();

    // 再次切到 Agent 并打开托管说明 Popover，外部关闭 Agent 后再切回不应残留
    await act(async () => {
      useSettingsStore.setState({ agentModeEnabled: true });
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('agent-engine-pill'));
    });
    expect(screen.getByRole('dialog', { name: 'Agent 引擎托管说明' })).toBeInTheDocument();

    await act(async () => {
      useSettingsStore.setState({ agentModeEnabled: false });
    });
    expect(screen.queryByRole('dialog', { name: 'Agent 引擎托管说明' })).not.toBeInTheDocument();
  });
});
