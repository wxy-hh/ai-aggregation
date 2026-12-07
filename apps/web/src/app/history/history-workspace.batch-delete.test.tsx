/**
 * history-workspace.batch-delete.test.tsx —— 历史大厅布局升级与批量删除
 *
 * 锁定的外部行为（ADR-0076 / 决策 4、5、6、7）：
 * 1. 顶栏去掉无功能占位，收敛为「页头 + 工具条」两层；
 * 2. 文本类视图走等高网格，媒体类视图保留瀑布流，卡片/列表可切换且视图状态写回 URL；
 * 3. 多选态只能由显式入口进入，选择态下点击记录只切换选中、不跳转；
 * 4. 底部批量操作条随可见已选项出现与消失；
 * 5. 单删与批量删共用一个确认弹窗，取消不产生任何删除。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import HistoryWorkspace from './history-workspace';
import { useConversationsStore } from '@/stores/conversations-store';
import { useHistoryStore } from '@/stores/history-store';
import { conversationOrchestrator } from '@/stores/conversation-orchestrator';
import { toast } from 'sonner';
import type {
  ChatHistoryItem,
  DestinyHistoryItem,
  ImageHistoryItem,
  VideoHistoryItem,
  VoiceHistoryItem,
} from '@/types/history';

const { replaceMock, pushMock, searchParamsRef } = vi.hoisted(() => ({
  replaceMock: vi.fn(),
  pushMock: vi.fn(),
  searchParamsRef: { current: new URLSearchParams() },
}));

vi.mock('@/components/layout/app-layout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/components/auth/auth-guard', () => ({
  AuthGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// 智能体审计视图依赖服务端分页，测试环境不触网
vi.mock('@/components/history/agent-run-history-view', () => ({
  AgentRunHistoryView: () => <div data-testid="agent-run-history-view" />,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: replaceMock, back: vi.fn() }),
  useSearchParams: () => searchParamsRef.current,
  usePathname: () => '/history',
}));

vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(async () => ({ ok: true, json: async () => ({ items: [] }) })),
}));

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

const NOW = '2026-12-06T00:00:00.000Z';

const chatItem = (id: string, title: string): ChatHistoryItem => ({
  id,
  type: 'chat',
  title,
  preview: '这是预览正文',
  date: '刚刚',
  model: 'doubao',
  provider: 'doubao',
  messages: [],
  createdAt: NOW,
  updatedAt: NOW,
});

const voiceItem = (id: string, title: string): VoiceHistoryItem => ({
  id,
  type: 'voice',
  title,
  preview: '转写摘要',
  date: '刚刚',
  duration: '00:10',
  model: 'whisper',
  fileName: 'a.wav',
  fileSize: 1024,
  transcription: '转写正文',
  createdAt: NOW,
  updatedAt: NOW,
});

const imageItem = (id: string, title: string): ImageHistoryItem => ({
  id,
  type: 'image',
  title,
  preview: '画面描述',
  date: '刚刚',
  model: 'agnes',
  imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
  prompt: '一只猫',
  createdAt: NOW,
  updatedAt: NOW,
});

const videoItem = (id: string, title: string): VideoHistoryItem => ({
  id,
  type: 'video',
  title,
  preview: '画面描述',
  date: '刚刚',
  model: 'agnes',
  videoUrl: 'data:video/mp4;base64,',
  prompt: '一只猫',
  createdAt: NOW,
  updatedAt: NOW,
});

const destinyItem = (id: string, title: string): DestinyHistoryItem => ({
  id,
  type: 'destiny',
  subType: 'bazi',
  title,
  preview: '命盘描述',
  date: '刚刚',
  model: 'qimen',
  formData: {},
  reportData: null,
  coreTone: '格局稳健',
  createdAt: NOW,
  updatedAt: NOW,
});

const seedHistory = () => {
  useHistoryStore.setState({
    items: [chatItem('chat-1', '对话甲'), chatItem('chat-2', '对话乙'), voiceItem('voice-1', '语音丙')],
    isLoading: false,
    isInitialized: true,
    filter: { type: 'all' },
  });
  useConversationsStore.setState({
    conversations: [],
    currentConversationId: null,
    mode: 'single',
    isLoaded: true,
  });
};

describe('历史大厅布局升级与批量删除 (ADR-0076)', () => {
  beforeEach(async () => {
    // 等待 persist 水合完成，避免 rehydrate 覆盖预置状态
    await Promise.resolve();
    seedHistory();
    searchParamsRef.current = new URLSearchParams();
    replaceMock.mockReset();
    pushMock.mockReset();
    vi.mocked(toast.success).mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('顶栏去掉无功能占位：页头只剩视图切换与批量管理两个按钮', () => {
    render(<HistoryWorkspace />);

    const header = screen.getByTestId('history-header');
    const buttonLabels = Array.from(header.querySelectorAll('button')).map((node) =>
      (node.innerText ?? '').trim()
    );
    expect(buttonLabels).toEqual(['卡片', '列表', '批量管理']);
    // 旧版的无功能占位按钮与无效筛选按钮一个都不剩
    expect(screen.queryByText('文档')).not.toBeInTheDocument();
    expect(screen.queryByText('社区')).not.toBeInTheDocument();
    expect(screen.queryByText('筛选')).not.toBeInTheDocument();
    expect(header.querySelectorAll('button[aria-label]')).toHaveLength(0);
  });

  it('顶栏呈两层：页头含标题与总数徽章、视图切换与批量管理；工具条含分类 Tab 与搜索', () => {
    render(<HistoryWorkspace />);

    expect(screen.getByText('生成历史')).toBeInTheDocument();
    expect(screen.getByText('3 条记录')).toBeInTheDocument();
    expect(screen.getByTestId('history-view-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('history-batch-manage-button')).toBeInTheDocument();
    expect(screen.getByTestId('history-tabs')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('搜索历史记录...')).toBeInTheDocument();
  });

  it('文本类视图走等高网格，媒体类视图保留瀑布流', () => {
    render(<HistoryWorkspace />);

    // 等高网格与瀑布流是两种互斥的容器（不靠样式类名判定，避免把实现写死进断言）
    const grid = screen.getByTestId('history-card-grid');
    expect(grid).toBeInTheDocument();
    expect(screen.queryByTestId('history-grid')).not.toBeInTheDocument();
    expect(grid.children.length).toBeGreaterThan(0);

    fireEvent.click(screen.getByText('图片'));

    expect(screen.getByTestId('history-grid')).toBeInTheDocument();
    expect(screen.queryByTestId('history-card-grid')).not.toBeInTheDocument();
  });

  it('全部视图下五类记录都渲染在等高网格容器内，语音与命理视图同样走等高网格', () => {
    useHistoryStore.setState({
      items: [
        chatItem('chat-1', '对话甲'),
        voiceItem('voice-1', '语音乙'),
        imageItem('image-1', '图片丙'),
        videoItem('video-1', '视频丁'),
        destinyItem('destiny-1', '命理戊'),
      ],
    });
    render(<HistoryWorkspace />);

    const grid = screen.getByTestId('history-card-grid');
    expect(grid.children).toHaveLength(5);
    expect(screen.getByText('对话甲')).toBeInTheDocument();
    expect(screen.getByText('语音乙')).toBeInTheDocument();
    // 媒体与命理卡不展示标题文本，按其可访问名（删除按钮的 aria-label）确认在场
    expect(screen.getByLabelText('删除记录 图片丙')).toBeInTheDocument();
    expect(screen.getByLabelText('删除记录 视频丁')).toBeInTheDocument();
    expect(screen.getByLabelText('删除记录 命理戊')).toBeInTheDocument();

    // 语音与命理是文本类视图，同样走等高网格
    fireEvent.click(screen.getByText('语音'));
    expect(screen.getByTestId('history-card-grid')).toBeInTheDocument();
    expect(screen.queryByTestId('history-grid')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('命理'));
    expect(screen.getByTestId('history-card-grid')).toBeInTheDocument();
    expect(screen.queryByTestId('history-grid')).not.toBeInTheDocument();
  });

  it('媒体类视图下不提供视图切换入口', () => {
    render(<HistoryWorkspace />);

    fireEvent.click(screen.getByText('图片'));

    expect(screen.queryByTestId('history-view-toggle')).not.toBeInTheDocument();
  });

  it('切到列表视图后呈现列表行，并把视图状态写回 URL', () => {
    render(<HistoryWorkspace />);

    fireEvent.click(screen.getByTestId('history-view-list'));

    expect(screen.getByTestId('history-list-view')).toBeInTheDocument();
    const row = screen.getByTestId('history-list-row-chat-1');
    expect(row).toBeInTheDocument();
    // 六类信息齐备：类型图标、标题、摘要、模型、时间、单删按钮
    expect(screen.getByTestId('history-list-row-icon-chat-1')).toBeInTheDocument();
    expect(row).toHaveTextContent('对话甲');
    expect(row).toHaveTextContent('这是预览正文');
    expect(row).toHaveTextContent('doubao');
    expect(row).toHaveTextContent('刚刚');
    expect(screen.getByTestId('delete-record-chat-1')).toBeInTheDocument();
    expect(replaceMock).toHaveBeenCalledWith('/history?view=list', { scroll: false });
  });

  it('带 view=list 进入时直接读回列表视图（刷新后视图选择保持）', () => {
    searchParamsRef.current = new URLSearchParams('view=list');
    render(<HistoryWorkspace />);

    expect(screen.getByTestId('history-list-view')).toBeInTheDocument();
    expect(screen.getByTestId('history-view-list')).toHaveAttribute('aria-pressed', 'true');
  });

  it('智能体视图下不出现视图切换与批量管理入口', () => {
    render(<HistoryWorkspace />);

    fireEvent.click(screen.getByText('智能体'));

    expect(screen.queryByTestId('history-view-toggle')).not.toBeInTheDocument();
    expect(screen.queryByTestId('history-batch-manage-button')).not.toBeInTheDocument();
  });

  it('多选态只能由「批量管理」显式进入，进入后记录展示选择控件且按钮变为「完成」', () => {
    render(<HistoryWorkspace />);

    expect(screen.queryByTestId('select-record-chat-1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('history-batch-manage-button'));

    expect(screen.getByTestId('select-record-chat-1')).toBeInTheDocument();
    expect(screen.getByTestId('history-batch-manage-button')).toHaveTextContent('完成');
  });

  it('多选态下点击卡片主体只切换选中，不发生跳转', () => {
    render(<HistoryWorkspace />);
    fireEvent.click(screen.getByTestId('history-batch-manage-button'));

    // 点的是卡片标题（卡片主体），不是选择控件本身
    fireEvent.click(screen.getByText('对话甲'));

    expect(pushMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('history-batch-selected-count')).toHaveTextContent('已选 1 条');
    expect(screen.getByTestId('select-record-chat-1')).toBeChecked();
    // 卡片自身的选中标记同步翻转
    const card = screen.getByText('对话甲').closest('[data-selected]');
    expect(card).toHaveAttribute('data-selected', 'true');
  });

  it('批量操作条随可见已选项出现，取消最后一项后消失', async () => {
    render(<HistoryWorkspace />);

    expect(screen.queryByTestId('history-batch-action-bar')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('history-batch-manage-button'));
    fireEvent.click(screen.getByTestId('select-record-chat-1'));
    // 入场：挂载后下一帧才完成位移与淡入
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByTestId('history-batch-action-bar')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('select-record-chat-1'));
    // 退场：150ms 后才卸载
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(screen.queryByTestId('history-batch-action-bar')).not.toBeInTheDocument();
  });

  it('多选态下记录右上角的单删按钮仍可点击，且只删这一条', async () => {
    render(<HistoryWorkspace />);
    fireEvent.click(screen.getByTestId('history-batch-manage-button'));
    fireEvent.click(screen.getByTestId('select-record-chat-1'));

    fireEvent.click(screen.getByLabelText('删除记录 对话甲'));

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByTestId('history-delete-confirm-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('history-batch-selected-count')).toHaveTextContent('已选 1 条');

    // 确认后只删这一条，其余记录与已选集合不受影响
    fireEvent.click(screen.getByTestId('confirm-history-delete'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(useHistoryStore.getState().items.map((item) => item.id)).toEqual([
      'chat-2',
      'voice-1',
    ]);
    expect(toast.success).toHaveBeenCalledWith('已删除 1 条记录');
  });

  it('批量删除确认弹窗展示数量与类型摘要，确认后记录被移除并提示条数', async () => {
    render(<HistoryWorkspace />);
    fireEvent.click(screen.getByTestId('history-batch-manage-button'));
    fireEvent.click(screen.getByTestId('select-record-chat-1'));
    fireEvent.click(screen.getByTestId('select-record-chat-2'));
    fireEvent.click(screen.getByTestId('history-batch-delete'));

    const dialog = screen.getByTestId('history-delete-confirm-dialog');
    expect(dialog).toHaveTextContent('确认批量删除 2 条记录');
    expect(screen.getByTestId('history-delete-type-summary')).toHaveTextContent('2 条对话');
    // 标题预览逐条可见
    expect(dialog).toHaveTextContent('对话甲');
    expect(dialog).toHaveTextContent('对话乙');

    fireEvent.click(screen.getByTestId('confirm-history-delete'));

    await act(async () => {
      await Promise.resolve();
    });

    expect(useHistoryStore.getState().items.map((item) => item.id)).toEqual(['voice-1']);
    expect(toast.success).toHaveBeenCalledWith('已删除 2 条记录');
  });

  it('取消删除确认不产生任何删除', async () => {
    render(<HistoryWorkspace />);
    fireEvent.click(screen.getByTestId('history-batch-manage-button'));
    fireEvent.click(screen.getByTestId('select-record-chat-1'));
    fireEvent.click(screen.getByTestId('history-batch-delete'));

    fireEvent.click(screen.getByTestId('cancel-history-delete'));

    await act(async () => {
      await Promise.resolve();
    });

    expect(useHistoryStore.getState().items).toHaveLength(3);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('按 Esc 退出多选态：选择控件消失、已选清空', () => {
    render(<HistoryWorkspace />);
    fireEvent.click(screen.getByTestId('history-batch-manage-button'));
    fireEvent.click(screen.getByTestId('select-record-chat-1'));

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.queryByTestId('select-record-chat-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('history-batch-manage-button')).toHaveTextContent('批量管理');
  });

  it('切换分类 Tab 后已选集合保留，批量删除只作用于当前可见项', async () => {
    render(<HistoryWorkspace />);
    fireEvent.click(screen.getByTestId('history-batch-manage-button'));
    fireEvent.click(screen.getByTestId('select-record-chat-1'));

    // 切到语音 Tab：对话记录被隐藏，没有可见已选项 → 底部操作条按契约收起（退场 150ms）
    fireEvent.click(screen.getByText('语音'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(screen.queryByTestId('history-batch-action-bar')).not.toBeInTheDocument();

    // 切回对话 Tab：原先选中的那条仍在选中态，已选集合未被搜索/筛选清空
    fireEvent.click(screen.getByText('对话'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByTestId('select-record-chat-1')).toBeChecked();
    expect(screen.getByTestId('history-batch-selected-count')).toHaveTextContent('已选 1 条');

    // 删除只作用于当前可见项：只删掉可见且已选的对话甲；未选中的对话乙与被隐藏的语音记录都还在
    fireEvent.click(screen.getByTestId('history-batch-delete'));
    fireEvent.click(screen.getByTestId('confirm-history-delete'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(useHistoryStore.getState().items.map((item) => item.id)).toEqual([
      'chat-2',
      'voice-1',
    ]);
  });

  it('待删条数超过 3 条时预览区显示「等共 N 条」', () => {
    useHistoryStore.setState({
      items: [
        chatItem('chat-1', '记录一'),
        chatItem('chat-2', '记录二'),
        chatItem('chat-3', '记录三'),
        chatItem('chat-4', '记录四'),
      ],
    });
    render(<HistoryWorkspace />);
    fireEvent.click(screen.getByTestId('history-batch-manage-button'));
    screen.getAllByTestId(/^select-record-/).forEach((node) => {
      fireEvent.click(node);
    });
    fireEvent.click(screen.getByTestId('history-batch-delete'));

    const dialog = screen.getByTestId('history-delete-confirm-dialog');
    expect(dialog).toHaveTextContent('确认批量删除 4 条记录');
    expect(dialog).toHaveTextContent('等共 4 条记录');
  });

  it('删除进行中确认按钮显示进行中且不可再次触发', async () => {
    let release: (() => void) | null = null;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const deleteSpy = vi
      .spyOn(conversationOrchestrator, 'deleteHistoryItems')
      .mockImplementation(() => pending);

    render(<HistoryWorkspace />);
    fireEvent.click(screen.getByTestId('history-batch-manage-button'));
    fireEvent.click(screen.getByTestId('select-record-chat-1'));
    fireEvent.click(screen.getByTestId('select-record-chat-2'));
    fireEvent.click(screen.getByTestId('history-batch-delete'));
    fireEvent.click(screen.getByTestId('confirm-history-delete'));

    await act(async () => {
      await Promise.resolve();
    });

    const confirmButton = screen.getByTestId('confirm-history-delete');
    expect(confirmButton).toBeDisabled();
    expect(confirmButton).toHaveTextContent('删除中...');

    // 防重入：进行中再次点击不会产生第二次删除调用
    fireEvent.click(confirmButton);
    expect(deleteSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      release?.();
      await pending;
    });
    deleteSpy.mockRestore();
  });

  it('删除完成后自动退出多选态并回到「批量管理」入口', async () => {
    render(<HistoryWorkspace />);
    fireEvent.click(screen.getByTestId('history-batch-manage-button'));
    fireEvent.click(screen.getByTestId('select-record-chat-1'));
    fireEvent.click(screen.getByTestId('history-batch-delete'));
    fireEvent.click(screen.getByTestId('confirm-history-delete'));

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByTestId('history-batch-manage-button')).toHaveTextContent('批量管理');
    expect(toast.success).toHaveBeenCalledWith('已删除 1 条记录');
    // 退场 150ms 后操作条卸载
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(screen.queryByTestId('history-batch-action-bar')).not.toBeInTheDocument();
  });

  it('列表视图清洗摘要中的 Markdown 标记，并支持按时间分组三态全选', () => {
    searchParamsRef.current = new URLSearchParams('view=list');
    useHistoryStore.setState({
      items: [
        {
          ...chatItem('chat-md', '周报模板'),
          preview: '# 通用周报 ## 本周完成 - **任务执行**：落地改版',
          date: '刚刚',
        },
        {
          ...chatItem('chat-today-2', '计划整理'),
          date: '刚刚',
        },
        {
          ...voiceItem('voice-old', '历史录音'),
          date: '昨天 16:40',
        },
      ],
    });

    render(<HistoryWorkspace />);

    const mdRow = screen.getByTestId('history-list-row-chat-md');
    expect(mdRow).toHaveTextContent('通用周报 本周完成 · 任务执行：落地改版');
    expect(mdRow).not.toHaveTextContent('**');
    expect(screen.getByText('今天')).toBeInTheDocument();
    expect(screen.getByText('昨天')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('history-batch-manage-button'));
    const todayGroupCheckbox = screen.getByLabelText('选择今天分组全部记录') as HTMLInputElement;
    expect(todayGroupCheckbox.checked).toBe(false);
    expect(todayGroupCheckbox.indeterminate).toBe(false);

    // 选中「今天」分组中的 1 条 → 分组复选框进入半选态 indeterminate
    fireEvent.click(screen.getByTestId('select-record-chat-md'));
    expect(todayGroupCheckbox.checked).toBe(false);
    expect(todayGroupCheckbox.indeterminate).toBe(true);

    // 点击分组复选框 → 全选「今天」分组的 2 条，不影响「昨天」分组
    fireEvent.click(todayGroupCheckbox);
    expect(todayGroupCheckbox.checked).toBe(true);
    expect(todayGroupCheckbox.indeterminate).toBe(false);
    expect(screen.getByTestId('select-record-chat-today-2')).toBeChecked();
    expect(screen.getByTestId('select-record-voice-old')).not.toBeChecked();
  });
});
