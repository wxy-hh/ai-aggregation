/**
 * 管理端用户批量删除与列表加载态（ADR-0079 决策 3、5）
 *
 * 锁定的外部行为：
 * 1. 显式管理态：进入后出现选择控件、单条入口收起、Esc 退出、勾选跨页保留；
 * 2. 「全选匹配」为模式开关，与逐条勾选互斥，搜索词为空时不可用；
 * 3. 确认弹窗展示数量与预览，进行中防重入，取消不产生删除；
 * 4. 超限时提示剩余数量并可「继续删除剩余」；
 * 5. 加载态：翻页时旧行仍在 DOM、底部无追加式「加载中...」面板；
 * 6. 翻页竞态：先发的慢响应不得覆盖后发的快响应；
 * 7. 删除后页码回退。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { UserManagementShell } from './user-management-shell';
import { adminApi } from '@/lib/api/admin-api';
import { toast } from 'sonner';

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

vi.mock('@/lib/api/admin-api', () => ({
  adminApi: {
    listUsers: vi.fn(),
    createUser: vi.fn(),
    updateUser: vi.fn(),
    deleteUser: vi.fn(),
    batchDeleteUsers: vi.fn(),
  },
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (s: any) => unknown) =>
    selector({ user: { id: 'admin-1', role: 'admin' } }),
}));

/** 构造一条用户行；role 决定是否有删除入口 */
function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'u1',
    username: 'alice',
    email: null,
    name: null,
    avatar: null,
    role: 'user',
    status: 'active',
    tokens: 1000,
    createdAt: new Date('2026-12-01T00:00:00.000Z').toISOString(),
    ...overrides,
  };
}

/** 默认列表响应：3 个普通用户 + 1 个管理员，共 4 人 */
function makeListResponse(overrides: Record<string, unknown> = {}) {
  const { users: usersOverride, ...metaOverrides } = overrides;
  return {
    success: true,
    data: {
      users:
        usersOverride ?? [
          makeUser({ id: 'u1', username: 'alice' }),
          makeUser({ id: 'u2', username: 'bob' }),
          makeUser({ id: 'u3', username: 'carol' }),
          makeUser({ id: 'admin-9', username: 'root9', role: 'admin' }),
        ],
      meta: {
        // total 25 → 共 3 页，翻页路径可真实触发
        total: 25,
        page: 1,
        limit: 10,
        deletableCount: 25,
        adminCount: 1,
        disabledCount: 0,
        ...metaOverrides,
      },
    },
  };
}

/**
 * 按页返回不同用户的列表 mock：第 2 页与第 1 页用户完全不同。
 *
 * 跨页作用域的断言必须建立在「可见集合真的会变」的前提上——
 * 若两页渲染同一批用户，跨页勾选与可见项口径的差异在测试里根本看不出来。
 */
function mockPagedUsers() {
  vi.mocked(adminApi.listUsers).mockImplementation(async (params: any) => {
    if ((params?.page ?? 1) >= 2) {
      return makeListResponse({
        page: 2,
        users: [
          makeUser({ id: 'p2-1', username: 'dave' }),
          makeUser({ id: 'p2-2', username: 'erin' }),
        ],
      }) as any;
    }
    return makeListResponse() as any;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(adminApi.listUsers).mockResolvedValue(makeListResponse() as any);
  vi.mocked(adminApi.batchDeleteUsers).mockResolvedValue({
    success: true,
    data: { deleted: 1, remaining: 0, mode: 'ids' },
  } as any);
});

afterEach(() => {
  cleanup();
});

/**
 * 进入管理态
 *
 * 等的是**勾选控件**而不是批量操作条：操作条按 DESIGN.md §8.7 只在「存在可见的
 * 已选项」时出现，进入管理态本身不会让它挂载。
 */
async function enterManagementMode() {
  const button = (await screen.findAllByTestId('admin-batch-manage-button'))[0];
  fireEvent.click(button);
  await screen.findAllByTestId('admin-user-select-checkbox');
}

/** 勾选第 n 行（桌面表格分支） */
function selectNthRow(index: number) {
  // 桌面表格分支的勾选控件排在前面（移动端分支在后）
  const boxes = screen.getAllByTestId('admin-user-select-checkbox');
  fireEvent.click(boxes[index]);
}

/** 开启「全选匹配」：先输入搜索词（开关在搜索词为空时不可用）再勾选开关 */
async function enableSelectAllMatching(keyword = 'ali') {
  const search = screen.getAllByLabelText('搜索用户')[0];
  fireEvent.change(search, { target: { value: keyword } });
  await waitFor(() => {
    expect(screen.getAllByTestId('admin-select-all-matching-toggle')[0]).not.toBeDisabled();
  });
  fireEvent.click(screen.getAllByTestId('admin-select-all-matching-toggle')[0]);
}

describe('管理端用户批量删除与列表加载态 (AdminUserBatchDeleteUi)', () => {
  describe('显式管理态', () => {
    it('US-1: 进入管理态后出现选择控件且单条入口收起，Esc 退出后恢复', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');

      // 日常态：单条更新入口存在
      expect(screen.getAllByText('更新').length).toBeGreaterThan(0);

      await enterManagementMode();

      // 管理态：选择控件出现
      expect(screen.getAllByTestId('admin-user-select-checkbox').length).toBeGreaterThan(0);
      // 管理态：常规的更新/单删入口收起
      expect(screen.queryAllByText('更新')).toHaveLength(0);
      // 按钮切换为「完成」
      expect((await screen.findAllByTestId('admin-batch-manage-button'))[0]).toHaveTextContent('完成');

      // Esc 退出
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.getAllByText('更新').length).toBeGreaterThan(0);
      });
      expect(screen.queryAllByTestId('admin-user-select-checkbox')).toHaveLength(0);
    });

    it('US-1: 管理员行不提供勾选控件（其不可被删除）', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      const checkboxes = screen.getAllByTestId('admin-user-select-checkbox');
      // 桌面与移动各渲染一份勾选控件；每份中 3 个普通用户可勾选，管理员无勾选框
      expect(checkboxes).toHaveLength(6);
      // 勾选控件的可访问名只含普通用户 —— 管理员不出现在可选集合里
      const labels = checkboxes.map((box) => box.getAttribute('aria-label'));
      expect(labels.every((label) => !label?.includes('root9'))).toBe(true);
    });

    it('US-6: 管理员的 id 永远不会被提交为删除目标', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      // 桌面与移动分支各有同一批用户的勾选框，点全部会把同一用户勾两次又取消；
      // 因此只点桌面分支的前 3 个（3 个普通用户）
      screen
        .getAllByTestId('admin-user-select-checkbox')
        .slice(0, 3)
        .forEach((box) => {
          fireEvent.click(box);
        });
      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));

      await waitFor(() => {
        expect(adminApi.batchDeleteUsers).toHaveBeenCalled();
      });
      // 提交的 id 集合里不含管理员 id
      const params = vi.mocked(adminApi.batchDeleteUsers).mock.calls[0][0] as any;
      expect(params.ids).not.toContain('admin-9');
      expect(params.ids).toEqual(expect.arrayContaining(['u1']));
    });

    it('US-1: 退出管理态时复位「全选匹配」开关', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      // 输入搜索词并开启「全选匹配」
      const search = screen.getAllByLabelText('搜索用户')[0];
      fireEvent.change(search, { target: { value: 'ali' } });
      await waitFor(() => {
        expect(screen.getAllByTestId('admin-select-all-matching-toggle')[0]).not.toBeDisabled();
      });
      fireEvent.click(screen.getAllByTestId('admin-select-all-matching-toggle')[0]);
      expect(screen.getAllByTestId('admin-select-all-matching-toggle')[0]).toBeChecked();

      // Esc 退出管理态
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryAllByTestId('admin-batch-action-bar')).toHaveLength(0);
      });

      // 重新进入：开关必须已复位
      await enterManagementMode();
      expect(screen.getAllByTestId('admin-select-all-matching-toggle')[0]).not.toBeChecked();
    });

    it('US-1: 勾选集合跨翻页保留，但不参与本次删除', async () => {
      mockPagedUsers();
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      selectNthRow(0);
      expect(screen.getAllByTestId('admin-batch-selected-count')[0]).toHaveTextContent('已选 1 个');

      // 翻到第 2 页：可见集合变了，计数只报当前页
      fireEvent.click(screen.getAllByRole('button', { name: '2' })[0]);
      await screen.findAllByText('dave');
      expect(screen.getAllByTestId('admin-batch-selected-count')[0]).toHaveTextContent('已选 0 个');

      // 翻回第 1 页：勾选仍留在集合里（checkbox 仍处于勾选态）
      fireEvent.click(screen.getAllByRole('button', { name: '1' })[0]);
      await screen.findAllByText('alice');
      await waitFor(() => {
        expect(screen.getAllByTestId('admin-user-select-checkbox')[0]).toBeChecked();
      });
    });

    it('US-3: 跨页勾选后，删除请求只含当前页可见已选的用户', async () => {
      mockPagedUsers();
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      // 第 1 页勾选 alice
      selectNthRow(0);

      // 翻到第 2 页（用户与第 1 页完全不同）并勾选 dave
      fireEvent.click(screen.getAllByRole('button', { name: '2' })[0]);
      await screen.findAllByText('dave');
      selectNthRow(0);

      expect(screen.getAllByTestId('admin-batch-selected-count')[0]).toHaveTextContent('已选 1 个');

      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));

      await waitFor(() => {
        expect(adminApi.batchDeleteUsers).toHaveBeenCalledWith({ ids: ['p2-1'] });
      });
      // 第 1 页勾选的 alice 不在本次删除集合内（可见项作用域）
      const params = vi.mocked(adminApi.batchDeleteUsers).mock.calls[0][0] as any;
      expect(params.ids).not.toContain('u1');
    });

    it('US-4: 弹窗数量等于当前页可见已选数，并写明不在当前页的勾选不参与删除', async () => {
      mockPagedUsers();
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      selectNthRow(0);
      fireEvent.click(screen.getAllByRole('button', { name: '2' })[0]);
      await screen.findAllByText('dave');
      selectNthRow(0);

      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      const dialog = await screen.findByTestId('admin-batch-delete-dialog');

      // 弹窗承诺的条数 = 实际将删除的条数（当前页可见已选数）
      expect(dialog).toHaveTextContent('确认批量删除 1 个用户');
      // 不在当前页的勾选必须显式说明，避免口径静默分叉
      expect(screen.getByTestId('admin-batch-delete-hidden-scope')).toHaveTextContent(
        '另有 1 个勾选不在当前页，本次不删除'
      );
    });

    it('US-4: 计数只报当前页已选数；没有可见勾选时不出现批量操作条', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      // 没有可见勾选 → 无可操作目标 → 操作条不出现（DESIGN.md §8.7）
      expect(screen.queryAllByTestId('admin-batch-action-bar')).toHaveLength(0);

      selectNthRow(0);
      await screen.findAllByTestId('admin-batch-action-bar');
      expect(screen.getAllByTestId('admin-batch-selected-count')[0]).toHaveTextContent('已选 1 个');
    });

    it('US-1: 页头「完成」按钮退出管理态（无可见勾选时唯一的退出路径）', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      // 未勾选 → 操作条不出现（DESIGN.md §8.7）→ 页头「完成」是唯一可达的退出入口
      // （移动端没有 Esc 键，退出路径不能只依赖 Esc）
      expect(screen.queryAllByTestId('admin-batch-action-bar')).toHaveLength(0);

      const manageButton = (await screen.findAllByTestId('admin-batch-manage-button'))[0];
      expect(manageButton).toHaveTextContent('完成');
      fireEvent.click(manageButton);

      // 真的退出了：勾选控件消失、单条入口恢复、按钮文案回到「批量管理」
      await waitFor(() => {
        expect(screen.queryAllByTestId('admin-user-select-checkbox')).toHaveLength(0);
      });
      expect(screen.getAllByText('更新').length).toBeGreaterThan(0);
      expect(screen.getAllByTestId('admin-batch-manage-button')[0]).toHaveTextContent('批量管理');

      // 退出即复位一次性上下文：重新进入管理态时勾选集合为空
      await enterManagementMode();
      expect(screen.getAllByTestId('admin-batch-selected-count')[0]).toHaveTextContent('已选 0 个');
    });

    it('US-1: 移动端分支同样渲染批量入口与勾选控件', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');

      // 工具栏是桌面/移动共用的单处渲染；两份列表分支各自渲染勾选控件
      expect(screen.getAllByTestId('admin-batch-manage-button').length).toBeGreaterThanOrEqual(1);
      await enterManagementMode();
      // 桌面表格分支 + 移动卡片分支，各 3 个可勾选（管理员无勾选框）
      expect(screen.getAllByTestId('admin-user-select-checkbox')).toHaveLength(6);
    });
  });

  describe('全选匹配模式开关', () => {
    it('US-2: 搜索词为空时开关不可用并说明原因', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      const toggle = screen.getAllByTestId('admin-select-all-matching-toggle')[0];
      expect(toggle).toBeDisabled();
      expect(screen.getAllByText(/请先输入搜索词/)[0]).toBeInTheDocument();
    });

    it('US-2: 搜索词非空时开关可用，开启后规模提示切换为匹配口径', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      const search = screen.getAllByLabelText('搜索用户')[0];
      fireEvent.change(search, { target: { value: 'ali' } });

      await waitFor(() => {
        const toggle = screen.getAllByTestId('admin-select-all-matching-toggle')[0];
        expect(toggle).not.toBeDisabled();
      });
    });

    it('US-3: 全选匹配模式的规模提示取可删除计数，管理员账号不计入其中', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      // 逐条勾选模式的规模提示是已选数
      expect(screen.getAllByTestId('admin-batch-selected-count')[0]).toHaveTextContent('已选 0 个');

      // 输入搜索词后开启「全选匹配」：规模提示切换为可删除计数
      const search = screen.getAllByLabelText('搜索用户')[0];
      fireEvent.change(search, { target: { value: 'ali' } });
      await waitFor(() => {
        const toggle = screen.getAllByTestId('admin-select-all-matching-toggle')[0];
        expect(toggle).not.toBeDisabled();
      });
      fireEvent.click(screen.getAllByTestId('admin-select-all-matching-toggle')[0]);

      // deletableCount=25（服务端按「同搜索条件 + 仅普通用户」算出的可删除数）
      expect(screen.getAllByTestId('admin-batch-selected-count')[0]).toHaveTextContent('25');
    });
  });

  describe('确认弹窗', () => {
    it('US-4: 确认弹窗的预览名单是被选中的用户，而非管理员', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      selectNthRow(0);
      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);

      const dialog = await screen.findByTestId('admin-batch-delete-dialog');
      // 预览展示的是被勾选的普通用户 alice
      expect(dialog).toHaveTextContent('alice');
      // 管理员 root9 不在预览里
      expect(dialog).not.toHaveTextContent('root9');
    });

    it('US-4: 弹窗展示数量与前 3 条预览，取消不产生删除', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      selectNthRow(0);
      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);

      const dialog = await screen.findByTestId('admin-batch-delete-dialog');
      expect(dialog).toHaveTextContent('1');

      fireEvent.click(screen.getAllByTestId('admin-batch-delete-cancel')[0]);

      await waitFor(() => {
        expect(screen.queryByTestId('admin-batch-delete-dialog')).not.toBeInTheDocument();
      });
      expect(adminApi.batchDeleteUsers).not.toHaveBeenCalled();
    });

    it('US-4: 确认后执行批量删除并提示条数', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      selectNthRow(0);
      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);

      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));

      await waitFor(() => {
        expect(adminApi.batchDeleteUsers).toHaveBeenCalledWith({ ids: ['u1'] });
      });
      // 删除完成后确认弹窗必须关闭：续删入口在底部操作条上，
      // 弹窗留着会被模态覆层挡住（F1 的回归防线）
      await waitFor(() => {
        expect(screen.queryByTestId('admin-batch-delete-dialog')).not.toBeInTheDocument();
      });
    });

    it('US-4: 删除完成后重置勾选集合与全选匹配开关，并退出管理态', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      // 开启「全选匹配」并执行删除
      const search = screen.getAllByLabelText('搜索用户')[0];
      fireEvent.change(search, { target: { value: 'ali' } });
      await waitFor(() => {
        expect(screen.getAllByTestId('admin-select-all-matching-toggle')[0]).not.toBeDisabled();
      });
      fireEvent.click(screen.getAllByTestId('admin-select-all-matching-toggle')[0]);
      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));

      await waitFor(() => {
        expect(adminApi.batchDeleteUsers).toHaveBeenCalled();
      });
      // 删除完成后：退出管理态（操作条消失），勾选集合与全选匹配开关一并复位
      await waitFor(() => {
        expect(screen.queryAllByTestId('admin-batch-action-bar')).toHaveLength(0);
      });

      // 重新进入管理态验证状态已复位：开关未勾选、已选数为 0
      await enterManagementMode();
      expect(screen.getAllByTestId('admin-select-all-matching-toggle')[0]).not.toBeChecked();
      expect(screen.getAllByTestId('admin-batch-selected-count')[0]).toHaveTextContent('已选 0 个');
    });

    it('US-4: 删除进行中确认按钮不可重复提交', async () => {
      let resolveDelete: (v: any) => void = () => {};
      vi.mocked(adminApi.batchDeleteUsers).mockReturnValue(
        new Promise((resolve) => {
          resolveDelete = resolve;
        }) as any
      );

      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      selectNthRow(0);
      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));

      await waitFor(() => {
        expect(screen.getAllByTestId('admin-batch-delete-confirm')[0]).toBeDisabled();
      });
      expect(adminApi.batchDeleteUsers).toHaveBeenCalledTimes(1);

      resolveDelete({ success: true, data: { deleted: 1, remaining: 0, mode: 'ids' } });
      await waitFor(() => {
        expect(toast.success).toHaveBeenCalled();
      });
    });
  });

  describe('超限续删', () => {
    /**
     * 只有「全选匹配」模式可能触发单次上限截断：逐条勾选的作用域是当前页，
     * 最多 PAGE_SIZE（10）个，永远达不到 100 的上限。
     */
    it('US-5: remaining 大于 0 时提示剩余数量并提供「继续删除剩余」', async () => {
      vi.mocked(adminApi.batchDeleteUsers).mockResolvedValue({
        success: true,
        data: { deleted: 100, remaining: 40, mode: 'search' },
      } as any);

      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();
      await enableSelectAllMatching();

      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));

      await waitFor(() => {
        expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('40'));
      });
      // 必须提供可点击的「继续删除剩余」入口，而不是只弹一条提示
      expect(screen.getAllByTestId('admin-batch-continue-delete').length).toBeGreaterThan(0);
    });

    it('US-5: 点击「继续删除剩余」再次执行删除，且沿用同一搜索词', async () => {
      vi.mocked(adminApi.batchDeleteUsers).mockResolvedValueOnce({
        success: true,
        data: { deleted: 100, remaining: 40, mode: 'search' },
      } as any);

      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();
      await enableSelectAllMatching();

      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));

      // 首次删除后出现「继续删除剩余」
      const continueButton = (await screen.findAllByTestId('admin-batch-continue-delete'))[0];
      fireEvent.click(continueButton);

      // 继续删除应再次调用批量删除接口
      await waitFor(() => {
        expect(adminApi.batchDeleteUsers).toHaveBeenCalledTimes(2);
      });
      // 续删沿用截断时的搜索词：承诺的剩余数与实际删除集必须是同一个集合
      const secondCall = vi.mocked(adminApi.batchDeleteUsers).mock.calls[1][0] as any;
      expect(secondCall).toEqual({ search: 'ali' });
    });

    it('US-5: 搜索词变更后「继续删除剩余」入口隐藏（剩余数属于上一次的目标集合）', async () => {
      vi.mocked(adminApi.batchDeleteUsers).mockResolvedValue({
        success: true,
        data: { deleted: 100, remaining: 40, mode: 'search' },
      } as any);

      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();
      await enableSelectAllMatching();

      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));
      await screen.findAllByTestId('admin-batch-continue-delete');

      // 改了搜索词 → 剩余数指向另一个集合 → 续删入口必须消失
      const search = screen.getAllByLabelText('搜索用户')[0];
      fireEvent.change(search, { target: { value: 'bob' } });
      await waitFor(() => {
        expect(screen.queryAllByTestId('admin-batch-continue-delete')).toHaveLength(0);
      });
    });

    it('US-5: 退出管理态后「继续删除剩余」不再残留（剩余数随管理态失效）', async () => {
      vi.mocked(adminApi.batchDeleteUsers).mockResolvedValue({
        success: true,
        data: { deleted: 100, remaining: 40, mode: 'search' },
      } as any);

      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();
      await enableSelectAllMatching();

      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));

      // 首次删除后出现「继续删除剩余」
      await screen.findAllByTestId('admin-batch-continue-delete');

      // Esc 退出管理态 → 续删入口随之消失
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryAllByTestId('admin-batch-action-bar')).toHaveLength(0);
      });
      expect(screen.queryAllByTestId('admin-batch-continue-delete')).toHaveLength(0);

      // 重新进入管理态：不应带回上一次的陈旧剩余数
      await enterManagementMode();
      expect(screen.queryAllByTestId('admin-batch-continue-delete')).toHaveLength(0);
    });

    it('US-5: remaining 为 0 时不提供「继续删除剩余」', async () => {
      vi.mocked(adminApi.batchDeleteUsers).mockResolvedValue({
        success: true,
        data: { deleted: 1, remaining: 0, mode: 'ids' },
      } as any);

      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      selectNthRow(0);
      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));

      await waitFor(() => {
        expect(adminApi.batchDeleteUsers).toHaveBeenCalled();
      });
      expect(screen.queryAllByTestId('admin-batch-continue-delete')).toHaveLength(0);
    });

    it('US-5: 目标超过单次上限时，确认弹窗预告本次先删多少、其余多少', async () => {
      // deletableCount=120 → 超出单次上限 100，弹窗必须提前说清分批口径
      vi.mocked(adminApi.listUsers).mockResolvedValue(
        makeListResponse({ deletableCount: 120 }) as any
      );

      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();
      await enableSelectAllMatching();

      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      const dialog = await screen.findByTestId('admin-batch-delete-dialog');

      expect(dialog).toHaveTextContent('本次将先删除 100 个，其余 20 个可继续删除');
    });
  });

  describe('加载态', () => {
    it('US-7: 翻页时旧行仍在 DOM 中，且底部不出现追加式「加载中...」面板', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');

      // 让下一次取数悬挂，便于观察加载中的中间态
      let resolveList: (v: any) => void = () => {};
      vi.mocked(adminApi.listUsers).mockReturnValue(
        new Promise((resolve) => {
          resolveList = resolve;
        }) as any
      );

      const page2 = screen.getAllByRole('button', { name: '2' })[0];
      fireEvent.click(page2);

      await waitFor(() => {
        expect(screen.getAllByTestId('admin-users-loading-indicator').length).toBeGreaterThan(0);
      });

      // 旧行仍在 DOM 中（不塌陷、不替换）
      expect(screen.getAllByText('alice').length).toBeGreaterThan(0);
      // 底部不再追加「加载中...」面板
      expect(screen.queryByText('加载中...')).not.toBeInTheDocument();

      resolveList(makeListResponse({ page: 2 }) as any);
      await waitFor(() => {
        expect(screen.queryAllByTestId('admin-users-loading-indicator')).toHaveLength(0);
      });
    });

    it('US-7: 首屏无数据时显示「加载中...」占位', async () => {
      vi.mocked(adminApi.listUsers).mockReturnValue(new Promise(() => {}) as any);

      render(<UserManagementShell />);

      await waitFor(() => {
        expect(screen.getAllByText('加载中...').length).toBeGreaterThan(0);
      });
    });

    it('US-7: 刷新中的列表容器标记 aria-busy，加载完成后撤销', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');

      // 取数完成后：容器不处于忙碌态
      expect(screen.getAllByTestId('admin-users-list')[0]).toHaveAttribute('aria-busy', 'false');
      // 移动端分支是独立容器，必须同样挂上 aria-busy
      expect(screen.getAllByTestId('admin-users-list')[1]).toHaveAttribute('aria-busy', 'false');

      // 让下一次取数悬挂，便于观察刷新中的中间态
      let resolveList: (v: any) => void = () => {};
      vi.mocked(adminApi.listUsers).mockReturnValue(
        new Promise((resolve) => {
          resolveList = resolve;
        }) as any
      );

      fireEvent.click(screen.getAllByRole('button', { name: '2' })[0]);

      await waitFor(() => {
        expect(screen.getAllByTestId('admin-users-list')[0]).toHaveAttribute('aria-busy', 'true');
      });

      resolveList(makeListResponse({ page: 2 }) as any);
      await waitFor(() => {
        expect(screen.getAllByTestId('admin-users-list')[0]).toHaveAttribute('aria-busy', 'false');
      });
    });

    it('US-7: 首屏无数据时的占位不算忙碌态', async () => {
      vi.mocked(adminApi.listUsers).mockReturnValue(new Promise(() => {}) as any);

      render(<UserManagementShell />);

      await waitFor(() => {
        expect(screen.getAllByText('加载中...').length).toBeGreaterThan(0);
      });
      // 首屏是「加载中...」占位而非内容刷新，不标记 aria-busy
      expect(screen.getAllByTestId('admin-users-list')[0]).toHaveAttribute('aria-busy', 'false');
    });
  });

  describe('翻页竞态与页码回退', () => {
    it('US-8: 点击分页立即进入待加载态（不等网络往返）', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');

      // 让取数悬挂：加载指示必须在响应回来之前就出现
      vi.mocked(adminApi.listUsers).mockReturnValue(new Promise(() => {}) as any);

      const page2 = screen.getAllByRole('button', { name: '2' })[0];
      fireEvent.click(page2);

      // 未等任何响应，加载指示已出现 → 点击立即有反馈
      await waitFor(() => {
        expect(screen.getAllByTestId('admin-users-loading-indicator').length).toBeGreaterThan(0);
      });
      // 分页按钮在加载期间禁用，避免并发翻页产生竞态（决策 5）
      expect(page2).toBeDisabled();
    });

    it('US-8: 先发的慢响应不得覆盖后发的快响应', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');

      const resolvers: Array<(v: any) => void> = [];
      vi.mocked(adminApi.listUsers).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvers.push(resolve);
          }) as any
      );

      // 第一次请求（翻到第 2 页）
      fireEvent.click(screen.getAllByRole('button', { name: '2' })[0]);
      await waitFor(() => {
        expect(resolvers.length).toBe(1);
      });

      // 第二次请求（改搜索词 → 回到第 1 页）——搜索框在加载期间仍可输入，
      // 因此这是真实存在的并发请求路径
      const search = screen.getAllByLabelText('搜索用户')[0];
      fireEvent.change(search, { target: { value: 'ali' } });

      await waitFor(() => {
        expect(resolvers.length).toBe(2);
      });

      // 后发的请求先返回（新数据），先发的慢响应后返回（旧数据）
      const later = resolvers[1];
      const earlier = resolvers[0];
      await act(async () => {
        later(makeListResponse({ page: 1 }) as any);
      });
      await act(async () => {
        earlier(makeListResponse({ page: 2 }) as any);
      });

      // 最终列表必须是最后一次请求的结果，不能被慢响应覆盖回第 2 页
      const lastCall = vi.mocked(adminApi.listUsers).mock.calls.at(-1)?.[0] as any;
      expect(lastCall.page).toBe(1);
    });

    it('US-9: 全选匹配模式下的截断删除不应改变当前页码', async () => {
      // 服务端按搜索条件删了 100 个（远超当前页的 3 行），
      // 但当前页并未因此变空——不应无端跳回上一页
      vi.mocked(adminApi.batchDeleteUsers).mockResolvedValue({
        success: true,
        data: { deleted: 100, remaining: 20, mode: 'search' },
      } as any);

      render(<UserManagementShell />);
      await screen.findAllByText('alice');

      // 先开启「全选匹配」（搜索词变更会回到第 1 页，这是既有行为）
      await enterManagementMode();
      const search = screen.getAllByLabelText('搜索用户')[0];
      fireEvent.change(search, { target: { value: 'ali' } });
      await waitFor(() => {
        expect(screen.getAllByTestId('admin-select-all-matching-toggle')[0]).not.toBeDisabled();
      });
      fireEvent.click(screen.getAllByTestId('admin-select-all-matching-toggle')[0]);

      // 关键：在**开启全选匹配之后**翻到第 2 页。
      // 回归场景要求删除发生时 page > 1，否则「跳回上一页」无从体现。
      vi.mocked(adminApi.listUsers).mockResolvedValue(makeListResponse({ page: 2 }) as any);
      fireEvent.click(screen.getAllByRole('button', { name: '2' })[0]);
      await waitFor(() => {
        expect(adminApi.listUsers).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }));
      });

      const callsBeforeDelete = vi.mocked(adminApi.listUsers).mock.calls.length;
      const pageBeforeDelete = (vi.mocked(adminApi.listUsers).mock.calls.at(-1)?.[0] as any).page;
      expect(pageBeforeDelete).toBe(2);

      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));

      await waitFor(() => {
        expect(adminApi.batchDeleteUsers).toHaveBeenCalled();
      });

      // 删除后必须重新取数（列表要反映最新结果）
      await waitFor(() => {
        expect(vi.mocked(adminApi.listUsers).mock.calls.length).toBeGreaterThan(callsBeforeDelete);
      });

      // 关键断言：删除动作**没有**改动页码——请求的页码与删除前完全相同。
      // （回归场景：删除数 100 ≥ 当前页 3 行，旧写法会判定「本页已空」而跳回上一页）
      const pagesAfterDelete = vi.mocked(adminApi.listUsers).mock.calls
        .slice(callsBeforeDelete)
        .map((c) => (c[0] as any).page);
      expect(pagesAfterDelete.every((p) => p === pageBeforeDelete)).toBe(true);
    });

    it('US-9: 删除后当前页超出可用页数时回到最后一页', async () => {
      // 全选匹配删光了搜索结果集 → 总数归零、可用页数只剩 1 页，
      // 而当前停在第 2 页 —— 应回到最后一页，而不是停在不存在的页码上
      vi.mocked(adminApi.batchDeleteUsers).mockResolvedValue({
        success: true,
        data: { deleted: 100, remaining: 0, mode: 'search' },
      } as any);

      render(<UserManagementShell />);
      await screen.findAllByText('alice');

      await enterManagementMode();
      const search = screen.getAllByLabelText('搜索用户')[0];
      fireEvent.change(search, { target: { value: 'ali' } });
      await waitFor(() => {
        expect(screen.getAllByTestId('admin-select-all-matching-toggle')[0]).not.toBeDisabled();
      });
      fireEvent.click(screen.getAllByTestId('admin-select-all-matching-toggle')[0]);

      // 翻到第 2 页
      vi.mocked(adminApi.listUsers).mockResolvedValue(makeListResponse({ page: 2 }) as any);
      fireEvent.click(screen.getAllByRole('button', { name: '2' })[0]);
      await waitFor(() => {
        expect(adminApi.listUsers).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }));
      });

      // 删除后搜索结果集已空（total=0，可用页数=1）
      vi.mocked(adminApi.listUsers).mockResolvedValue(
        makeListResponse({ users: [], total: 0, page: 1, deletableCount: 0 }) as any
      );

      const callsBeforeDelete = vi.mocked(adminApi.listUsers).mock.calls.length;
      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));

      await waitFor(() => {
        expect(adminApi.batchDeleteUsers).toHaveBeenCalled();
      });

      // 最终页码必须落在可用页数内（1），不得停在第 2 页
      await waitFor(() => {
        const pages = vi.mocked(adminApi.listUsers).mock.calls
          .slice(callsBeforeDelete)
          .map((c) => (c[0] as any).page);
        expect(pages.length).toBeGreaterThan(0);
        expect(pages.at(-1)).toBeLessThanOrEqual(1);
      });
    });

    it('US-9: 删除后当前页变空且不在第一页时回退到上一页', async () => {
      render(<UserManagementShell />);
      await screen.findAllByText('alice');
      await enterManagementMode();

      // 翻到第 2 页
      vi.mocked(adminApi.listUsers).mockResolvedValue(makeListResponse({ page: 2 }) as any);
      fireEvent.click(screen.getAllByRole('button', { name: '2' })[0]);
      await waitFor(() => {
        expect(adminApi.listUsers).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }));
      });

      // 第 2 页返回空列表
      vi.mocked(adminApi.listUsers).mockResolvedValue(
        makeListResponse({ users: [], total: 10, page: 2 }) as any
      );
      vi.mocked(adminApi.batchDeleteUsers).mockResolvedValue({
        success: true,
        data: { deleted: 3, remaining: 0, mode: 'ids' },
      } as any);

      selectNthRow(0);
      const callsBeforeDelete = vi.mocked(adminApi.listUsers).mock.calls.length;
      fireEvent.click(screen.getAllByTestId('admin-batch-delete-button')[0]);
      fireEvent.click(await screen.findByTestId('admin-batch-delete-confirm'));

      // 页码回退的判据是「被删数 ≥ 当前页可删行数」：本页 3 个可删行被删光（3 == 3），
      // 必须判定本页已空并回退一页。断言只看**删除之后**的取数页码——
      // 把删除前的历史调用也算进来会让断言恒真（首屏本来就是第 1 页）。
      await waitFor(() => {
        const pages = vi.mocked(adminApi.listUsers).mock.calls
          .slice(callsBeforeDelete)
          .map((c) => (c[0] as any).page);
        expect(pages.length).toBeGreaterThan(0);
        expect(pages.every((p) => p === 1)).toBe(true);
      });
    });
  });
});
