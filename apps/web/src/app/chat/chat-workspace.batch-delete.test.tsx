/**
 * chat-workspace.batch-delete.test.tsx —— 侧边栏批量管理态交互
 *
 * 锁定的外部行为（ADR-0076 / 决策 3、决策 6）：
 * 1. 进入管理态后身份图标原位让位给选择控件，日常长按删除入口收起；
 * 2. 分组标题行是分组级全选/取消的唯一可点区域，呈现全选/半选/计数三态；
 * 3. 搜索变更保留已选集合，但批量删除只作用于当前可见项；
 * 4. 删除前有二次确认弹窗（数量 + 标题预览），取消不产生任何删除；
 * 5. Esc 立即退出管理态，已选清空。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import ChatWorkspace from './chat-workspace';
import { useChatStore } from '@/stores/chat-store';
import { useConversationsStore } from '@/stores/conversations-store';
import { useHistoryStore } from '@/stores/history-store';
import { toast } from 'sonner';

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

// 消息项内的接力发射器依赖 next/navigation 的路由实例，测试环境无 App Router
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

// 服务端记忆清理：批量删除成功后回一个成功响应，避免请求落到真实网络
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

const CONVERSATIONS = [
  { id: 'conv-a', title: '会话甲', updatedAt: Date.now() },
  { id: 'conv-b', title: '会话乙', updatedAt: Date.now() },
  { id: 'conv-c', title: '会话丙', updatedAt: Date.now() },
];

const seedConversations = () => {
  useConversationsStore.setState({
    conversations: CONVERSATIONS.map((conversation, index) => ({
      id: conversation.id,
      title: conversation.title,
      messages: [{ id: `${conversation.id}-m1`, role: 'user', content: '你好' }],
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      createdAt: Date.now() - index,
      updatedAt: conversation.updatedAt,
      mode: 'single' as const,
    })),
    currentConversationId: 'conv-a',
    mode: 'single',
    lastActiveSingleId: 'conv-a',
    lastActiveCompareId: null,
    isLoaded: true,
  });
};

const remainingTitles = () =>
  useConversationsStore.getState().conversations.map((conversation) => conversation.title);

/** 进入管理态 */
const enterManageMode = () => {
  fireEvent.click(screen.getByTestId('sidebar-manage-button'));
};

describe('侧边栏批量管理态 (ADR-0076)', () => {
  beforeEach(() => {
    useChatStore.setState({
      messages: [],
      isLoading: false,
      error: null,
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      activeConversationId: 'conv-a',
      attachment: null,
    });
    seedConversations();
    useHistoryStore.setState({ items: [], isLoading: false, isInitialized: true });
    vi.mocked(toast.success).mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('日常态：会话标题左侧是身份图标且长按删除入口可见', () => {
    render(<ChatWorkspace />);

    // 取非当前会话（当前会话标题同时出现在页头，标题文本不唯一）
    const title = screen.getByText('会话乙');
    expect(title.previousElementSibling?.tagName.toLowerCase()).toBe('svg');
    expect(title.previousElementSibling?.querySelector('input')).toBeNull();
    expect(screen.getAllByLabelText('删除此对话').length).toBeGreaterThan(0);
  });

  it('管理入口以「管理」文案呈现', () => {
    render(<ChatWorkspace />);

    const manageButton = screen.getByRole('button', { name: '管理' });
    expect(manageButton).toBeInTheDocument();
    expect(manageButton).toHaveTextContent('管理');
  });

  it('进入管理态：身份图标原位让位给选择控件、长按删除入口收起', () => {
    render(<ChatWorkspace />);

    // 进入前的行结构：身份图标占据标题左侧的槽位，标题在行内的序号记下来
    const titleBefore = screen.getByText('会话乙');
    const rowBefore = titleBefore.parentElement as HTMLElement;
    const slotIndexBefore = Array.from(rowBefore.children).indexOf(titleBefore);

    enterManageMode();

    // 原位替换：标题左侧的槽位从身份图标变成选择控件（label 包裹复选框以扩大命中区），
    // 标题在行内的序号不变（零横向位移）
    const title = screen.getByText('会话乙');
    const rowAfter = title.parentElement as HTMLElement;
    const slot = title.previousElementSibling as HTMLElement;
    expect(slot.querySelector('input[type="checkbox"]')).toBeInTheDocument();
    expect(Array.from(rowAfter.children).indexOf(title)).toBe(slotIndexBefore);
    expect(screen.queryByLabelText('删除此对话')).not.toBeInTheDocument();
    expect(screen.getByTestId('manage-selected-count')).toHaveTextContent('已选 0 条');
  });

  it('管理态底栏：未选中时删除按钮禁用，选中一条后可点击', () => {
    render(<ChatWorkspace />);
    enterManageMode();

    expect(screen.getByTestId('manage-batch-delete-button')).toBeDisabled();
    fireEvent.click(screen.getByTestId('select-conversation-conv-a'));
    expect(screen.getByTestId('manage-selected-count')).toHaveTextContent('已选 1 条');
    expect(screen.getByTestId('manage-batch-delete-button')).not.toBeDisabled();
  });

  it('分组标题行是分组级全选与取消的唯一可点区域，并显示已选计数', () => {
    render(<ChatWorkspace />);
    enterManageMode();

    const groupCheckbox = screen.getByTestId('select-group-今天');
    fireEvent.click(groupCheckbox);

    expect(screen.getByTestId('group-selected-count-今天')).toHaveTextContent('已选 3/3');
    expect(screen.getByTestId('manage-selected-count')).toHaveTextContent('已选 3 条');

    fireEvent.click(groupCheckbox);

    expect(screen.getByTestId('group-selected-count-今天')).toHaveTextContent('已选 0/3');
    expect(screen.getByTestId('manage-selected-count')).toHaveTextContent('已选 0 条');
  });

  it('分组部分选中时呈现半选态', () => {
    render(<ChatWorkspace />);
    enterManageMode();

    fireEvent.click(screen.getByTestId('select-conversation-conv-a'));

    const groupCheckbox = screen.getByTestId(
      'select-group-今天'
    ) as HTMLInputElement;
    expect(groupCheckbox.indeterminate).toBe(true);
    expect(groupCheckbox.checked).toBe(false);
  });

  it('搜索变更后已选集合保留，但批量删除只作用于当前可见项', async () => {
    render(<ChatWorkspace />);
    enterManageMode();
    fireEvent.click(screen.getByTestId('select-group-今天'));
    expect(screen.getByTestId('group-selected-count-今天')).toHaveTextContent('已选 3/3');

    const searchBox = screen.getByLabelText('搜索历史对话');
    fireEvent.change(searchBox, { target: { value: '会话甲' } });

    // 搜索后分组计数按「当前可见」作用域显示
    expect(screen.getByTestId('group-selected-count-今天')).toHaveTextContent('已选 1/1');

    // 清空搜索后，被隐藏期间选中的两条仍在已选集合中
    fireEvent.change(searchBox, { target: { value: '' } });
    expect(screen.getByTestId('group-selected-count-今天')).toHaveTextContent('已选 3/3');

    // 再次只看「会话甲」并删除：只删可见项
    fireEvent.change(searchBox, { target: { value: '会话甲' } });
    fireEvent.click(screen.getByTestId('manage-batch-delete-button'));
    // 确认弹窗与底部操作条的计数一致，且等于实际将删除的条数
    const dialog = screen.getByTestId('batch-delete-conversations-dialog');
    expect(dialog).toHaveTextContent('确认删除 1 条对话');
    expect(screen.getByTestId('manage-selected-count')).toHaveTextContent('已选 1 条');

    fireEvent.click(screen.getByTestId('confirm-batch-delete-conversations'));

    await act(async () => {
      await Promise.resolve();
    });

    expect(remainingTitles()).toEqual(['会话乙', '会话丙']);
  });

  it('删除确认弹窗展示数量与标题预览，取消不产生任何删除', async () => {
    render(<ChatWorkspace />);
    enterManageMode();
    fireEvent.click(screen.getByTestId('select-group-今天'));
    fireEvent.click(screen.getByTestId('manage-batch-delete-button'));

    expect(screen.getByTestId('batch-delete-conversations-dialog')).toHaveTextContent(
      '确认批量删除 3 条对话'
    );
    expect(screen.getByTestId('batch-delete-conversations-dialog')).toHaveTextContent('会话甲');

    fireEvent.click(screen.getByTestId('cancel-batch-delete-conversations'));

    expect(remainingTitles()).toEqual(['会话甲', '会话乙', '会话丙']);
    expect(screen.queryByTestId('batch-delete-conversations-dialog')).not.toBeInTheDocument();
  });

  it('确认删除后：会话被移除、提示已删除条数并自动退出管理态', async () => {
    render(<ChatWorkspace />);
    enterManageMode();
    fireEvent.click(screen.getByTestId('select-conversation-conv-a'));
    fireEvent.click(screen.getByTestId('manage-batch-delete-button'));
    fireEvent.click(screen.getByTestId('confirm-batch-delete-conversations'));

    await act(async () => {
      await Promise.resolve();
    });

    expect(remainingTitles()).toEqual(['会话乙', '会话丙']);
    expect(toast.success).toHaveBeenCalledWith('已删除 1 条对话');
    expect(screen.queryByTestId('manage-selected-count')).not.toBeInTheDocument();
    expect(screen.getByTestId('sidebar-manage-button')).toBeInTheDocument();
  });

  it('按 Esc 立即退出管理态：长按删除入口恢复、已选清空', () => {
    render(<ChatWorkspace />);
    enterManageMode();
    fireEvent.click(screen.getByTestId('select-conversation-conv-a'));

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.queryByTestId('manage-selected-count')).not.toBeInTheDocument();
    expect(screen.getAllByLabelText('删除此对话').length).toBeGreaterThan(0);
    expect(screen.getByTestId('sidebar-manage-button')).toBeInTheDocument();

    // 再次进入管理态：已选确已清空
    enterManageMode();
    expect(screen.getByTestId('manage-selected-count')).toHaveTextContent('已选 0 条');
  });

  it('日常态：直接点击删除按钮弹出确认弹窗，取消保留、确认则删除该对话', () => {
    render(<ChatWorkspace />);

    const deleteButtons = screen.getAllByLabelText('删除此对话');
    fireEvent.click(deleteButtons[1]);

    const dialog = screen.getByTestId('batch-delete-conversations-dialog');
    expect(dialog).toHaveTextContent('确认删除 1 条对话');
    expect(dialog).toHaveTextContent('会话乙');

    // 点击取消不删除
    fireEvent.click(screen.getByTestId('cancel-batch-delete-conversations'));
    expect(screen.queryByTestId('batch-delete-conversations-dialog')).not.toBeInTheDocument();
    expect(remainingTitles()).toEqual(['会话甲', '会话乙', '会话丙']);

    // 再次点击并确认删除
    fireEvent.click(screen.getAllByLabelText('删除此对话')[1]);
    fireEvent.click(screen.getByTestId('confirm-batch-delete-conversations'));

    expect(screen.queryByTestId('batch-delete-conversations-dialog')).not.toBeInTheDocument();
    expect(remainingTitles()).toEqual(['会话甲', '会话丙']);
    expect(toast.success).toHaveBeenCalledWith('已删除对话');
  });
});
