/**
 * 批量删除确认弹窗（ADR-0079 决策 3）
 *
 * 锁定的外部行为：
 * 1. 展示删除数量与前 3 条预览，超出显示「等共 N 条」；
 * 2. 全选匹配模式额外展示搜索词，让用户看清删除范围；
 * 3. 超限提示按「本次先删多少、其余多少」预告分批口径；
 * 4. 作用域说明：不在当前页的勾选不参与本次删除；
 * 5. 删除进行中确认按钮禁用、不可重复提交；取消不触发删除。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { BatchDeleteUsersDialog } from './batch-delete-users-dialog';

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

/** 渲染弹窗并返回 props，便于断言回调 */
function renderDialog(props: Partial<React.ComponentProps<typeof BatchDeleteUsersDialog>> = {}) {
  const onConfirm = props.onConfirm ?? vi.fn();
  const onOpenChange = props.onOpenChange ?? vi.fn();
  render(
    <BatchDeleteUsersDialog
      open
      onOpenChange={onOpenChange}
      usernames={['alice', 'bob', 'carol']}
      count={3}
      deleting={false}
      onConfirm={onConfirm}
      {...props}
    />
  );
  return { onConfirm, onOpenChange };
}

describe('批量删除确认弹窗 (AdminBatchDeleteUsersDialog)', () => {
  it('展示删除数量', () => {
    renderDialog({ count: 42 });
    expect(screen.getByTestId('admin-batch-delete-dialog')).toHaveTextContent('42');
  });

  it('展示前 3 条预览，超出显示「等共 N 条」', () => {
    renderDialog({ usernames: ['alice', 'bob', 'carol', 'dave', 'erin'], count: 5 });
    const dialog = screen.getByTestId('admin-batch-delete-dialog');
    expect(dialog).toHaveTextContent('alice');
    expect(dialog).toHaveTextContent('bob');
    expect(dialog).toHaveTextContent('carol');
    // 第 4、5 条不单独展示
    expect(dialog).not.toHaveTextContent('dave');
    expect(dialog).toHaveTextContent('等共 5 个用户');
  });

  it('预览不超过 3 条时不显示「等共」', () => {
    renderDialog({ usernames: ['alice'], count: 1 });
    expect(screen.getByTestId('admin-batch-delete-dialog')).not.toHaveTextContent('等共');
  });

  it('全选匹配模式展示搜索词与删除范围说明', () => {
    renderDialog({ searchKeyword: 'test_user', count: 120 });
    const dialog = screen.getByTestId('admin-batch-delete-dialog');
    expect(dialog).toHaveTextContent('test_user');
    expect(dialog).toHaveTextContent('全部匹配');
  });

  it('逐条勾选模式不展示搜索词', () => {
    renderDialog({ usernames: ['alice'], count: 1 });
    expect(screen.getByTestId('admin-batch-delete-dialog')).not.toHaveTextContent('全部匹配');
  });

  it('remaining 大于 0 时提示本次先删多少、其余多少', () => {
    renderDialog({ remaining: 20, count: 120 });
    const dialog = screen.getByTestId('admin-batch-delete-dialog');
    // 本次实际删除数 = 总量 − 预测剩余量 = 100
    expect(dialog).toHaveTextContent('本次将先删除 100 个，其余 20 个可继续删除');
  });

  it('remaining 为 0 时不展示超限提示', () => {
    renderDialog({ remaining: 0, count: 10 });
    expect(screen.getByTestId('admin-batch-delete-dialog')).not.toHaveTextContent('剩余');
  });

  it('hiddenSelectedCount 大于 0 时说明不在当前页的勾选不参与删除', () => {
    renderDialog({ hiddenSelectedCount: 3, count: 2 });
    expect(screen.getByTestId('admin-batch-delete-hidden-scope')).toHaveTextContent(
      '另有 3 个勾选不在当前页，本次不删除'
    );
  });

  it('hiddenSelectedCount 为 0 时不展示作用域说明', () => {
    renderDialog({ hiddenSelectedCount: 0, count: 2 });
    expect(screen.queryByTestId('admin-batch-delete-hidden-scope')).not.toBeInTheDocument();
  });

  it('点击确认触发 onConfirm', () => {
    const { onConfirm } = renderDialog();
    fireEvent.click(screen.getByTestId('admin-batch-delete-confirm'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('删除进行中确认按钮禁用，不可重复提交', () => {
    const { onConfirm } = renderDialog({ deleting: true });
    const confirm = screen.getByTestId('admin-batch-delete-confirm');
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('取消触发 onOpenChange(false) 且不触发 onConfirm', () => {
    const { onConfirm, onOpenChange } = renderDialog();
    fireEvent.click(screen.getByTestId('admin-batch-delete-cancel'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('不可逆警示始终可见', () => {
    renderDialog();
    expect(screen.getByTestId('admin-batch-delete-dialog')).toHaveTextContent('不可撤销');
  });

  it('只有一个关闭控件（不与 Dialog 默认关闭按钮重复）', () => {
    renderDialog();
    // 默认 Dialog 的关闭按钮带 aria-label="关闭"，本弹窗自绘的关闭钮用 sr-only 文本；
    // 两者可访问名同为「关闭」，若默认按钮也在就会出现两个关闭入口
    const closeControls = [
      ...screen.queryAllByLabelText('关闭'),
      ...screen.queryAllByText('关闭', { selector: '.sr-only' }),
    ];
    expect(closeControls).toHaveLength(1);
  });
});
