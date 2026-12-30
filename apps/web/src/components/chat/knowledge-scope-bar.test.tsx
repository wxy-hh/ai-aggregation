import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { KnowledgeScopeBar } from './knowledge-scope-bar';

describe('KnowledgeScopeBar 会话知识范围与确认卡片（工单 15）', () => {
  it('展示会话范围、「本轮不查」按钮且支持切换与恢复自动（热区 ≥ 44px）', () => {
    const onToggleSkip = vi.fn();
    const onResetAuto = vi.fn();
    render(
      <KnowledgeScopeBar
        mode="single"
        knowledgeScope={{ mode: 'explicit', knowledgeBaseIds: ['kb-1', 'kb-2'] }}
        skipKnowledgeThisTurn={false}
        pendingConfirmation={null}
        confirmationInFlight={false}
        onToggleSkip={onToggleSkip}
        onResetAuto={onResetAuto}
        onRespondConfirmation={vi.fn()}
      />
    );

    expect(screen.getByText(/已选 2 个知识库/)).toBeTruthy();
    const skipBtn = screen.getByRole('button', { name: '本轮不查' });
    expect(skipBtn.className).toContain('min-h-[44px]');
    fireEvent.click(skipBtn);
    expect(onToggleSkip).toHaveBeenCalledTimes(1);

    const resetBtn = screen.getByRole('button', { name: '恢复自动' });
    expect(resetBtn.className).toContain('min-h-[44px]');
    fireEvent.click(resetBtn);
    expect(onResetAuto).toHaveBeenCalledTimes(1);
  });

  it('对比模式明确提示不使用已选资料且切回后保留选择', () => {
    render(
      <KnowledgeScopeBar
        mode="compare"
        knowledgeScope={{ mode: 'explicit', knowledgeBaseIds: ['kb-1'] }}
        skipKnowledgeThisTurn={false}
        pendingConfirmation={null}
        confirmationInFlight={false}
        onToggleSkip={vi.fn()}
        onResetAuto={vi.fn()}
        onRespondConfirmation={vi.fn()}
      />
    );

    expect(screen.getByText('对比模式不使用已选资料，切回后保留当前选择').textContent).toBe(
      '对比模式不使用已选资料，切回后保留当前选择'
    );
    expect(screen.queryByRole('button', { name: '本轮不查' })).toBeNull();
  });

  it('内联确认卡片展示选项，confirmationInFlight 时禁用防止重复点击', () => {
    const onRespond = vi.fn();
    const pending = {
      type: 'scope_confirmation_required' as const,
      confirmationId: 'conf-1',
      kind: 'replace_invalid_scope' as const,
      title: '部分已选资料已失效',
      message: '有 1 项已选资料失效，是否使用剩余资料并更新会话范围？',
      decisionToken: 'tok-1',
      invalidCount: 1,
      remainingScope: { mode: 'explicit' as const, knowledgeBaseIds: ['kb-2'] },
      options: [
        {
          id: 'use_remaining',
          label: '使用剩余 1 个库并更新会话范围',
          action: 'confirm' as const,
          updatesSessionScope: true,
        },
        { id: 'reselect', label: '重新选择', action: 'reselect' as const },
        { id: 'cancel', label: '取消', action: 'cancel' as const },
      ],
    };

    const { rerender } = render(
      <KnowledgeScopeBar
        mode="single"
        knowledgeScope={{ mode: 'explicit', knowledgeBaseIds: ['kb-1', 'kb-2'] }}
        skipKnowledgeThisTurn={false}
        pendingConfirmation={pending}
        confirmationInFlight={false}
        onToggleSkip={vi.fn()}
        onResetAuto={vi.fn()}
        onRespondConfirmation={onRespond}
      />
    );

    expect(screen.getByText('部分已选资料已失效')).toBeTruthy();
    const confirmBtn = screen.getByRole('button', { name: '使用剩余 1 个库并更新会话范围' });
    fireEvent.click(confirmBtn);
    expect(onRespond).toHaveBeenCalledWith('use_remaining');

    rerender(
      <KnowledgeScopeBar
        mode="single"
        knowledgeScope={{ mode: 'explicit', knowledgeBaseIds: ['kb-1', 'kb-2'] }}
        skipKnowledgeThisTurn={false}
        pendingConfirmation={pending}
        confirmationInFlight={true}
        onToggleSkip={vi.fn()}
        onResetAuto={vi.fn()}
        onRespondConfirmation={onRespond}
      />
    );

    expect(
      (screen.getByRole('button', { name: '使用剩余 1 个库并更新会话范围' }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect((screen.getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('覆盖全部范围摘要组合：库+文档、仅文档、空选范围以及自动范围（knowledgeScope=null）', () => {
    const { rerender } = render(
      <KnowledgeScopeBar
        mode="single"
        knowledgeScope={{
          mode: 'explicit',
          knowledgeBaseIds: ['kb-1'],
          documentTargets: [{ knowledgeBaseId: 'kb-1', documentId: 'doc-1' }],
        }}
        skipKnowledgeThisTurn={false}
        pendingConfirmation={null}
        confirmationInFlight={false}
        onToggleSkip={vi.fn()}
        onResetAuto={vi.fn()}
        onRespondConfirmation={vi.fn()}
      />
    );
    expect(screen.getByText('已选 1 个知识库 · 1 篇文档').textContent).toBe('已选 1 个知识库 · 1 篇文档');

    rerender(
      <KnowledgeScopeBar
        mode="single"
        knowledgeScope={{
          mode: 'explicit',
          knowledgeBaseIds: [],
          documentTargets: [{ knowledgeBaseId: 'kb-1', documentId: 'doc-1' }],
        }}
        skipKnowledgeThisTurn={false}
        pendingConfirmation={null}
        confirmationInFlight={false}
        onToggleSkip={vi.fn()}
        onResetAuto={vi.fn()}
        onRespondConfirmation={vi.fn()}
      />
    );
    expect(screen.getByText('已选 1 篇文档').textContent).toBe('已选 1 篇文档');

    rerender(
      <KnowledgeScopeBar
        mode="single"
        knowledgeScope={{ mode: 'explicit', knowledgeBaseIds: [] }}
        skipKnowledgeThisTurn={false}
        pendingConfirmation={null}
        confirmationInFlight={false}
        onToggleSkip={vi.fn()}
        onResetAuto={vi.fn()}
        onRespondConfirmation={vi.fn()}
      />
    );
    expect(screen.getByText('已选资料为空').textContent).toBe('已选资料为空');

    rerender(
      <KnowledgeScopeBar
        mode="single"
        knowledgeScope={null}
        skipKnowledgeThisTurn={true}
        pendingConfirmation={null}
        confirmationInFlight={false}
        onToggleSkip={vi.fn()}
        onResetAuto={vi.fn()}
        onRespondConfirmation={vi.fn()}
      />
    );
    expect(screen.getByText(/自动范围/).textContent).toContain('自动范围');
  });

  it('仅开启 skipKnowledgeThisTurn、仅显式范围、全空时分别正确决定是否渲染', () => {
    const { container, rerender } = render(
      <KnowledgeScopeBar
        mode="single"
        knowledgeScope={null}
        skipKnowledgeThisTurn={false}
        pendingConfirmation={null}
        confirmationInFlight={false}
        onToggleSkip={vi.fn()}
        onResetAuto={vi.fn()}
        onRespondConfirmation={vi.fn()}
      />
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <KnowledgeScopeBar
        mode="single"
        knowledgeScope={null}
        skipKnowledgeThisTurn={true}
        pendingConfirmation={null}
        confirmationInFlight={false}
        onToggleSkip={vi.fn()}
        onResetAuto={vi.fn()}
        onRespondConfirmation={vi.fn()}
      />
    );
    expect(screen.getByTestId('knowledge-scope-bar').textContent).toContain('本轮未检索');

    rerender(
      <KnowledgeScopeBar
        mode="single"
        knowledgeScope={{ mode: 'explicit', knowledgeBaseIds: ['kb-1'] }}
        skipKnowledgeThisTurn={false}
        pendingConfirmation={null}
        confirmationInFlight={false}
        onToggleSkip={vi.fn()}
        onResetAuto={vi.fn()}
        onRespondConfirmation={vi.fn()}
      />
    );
    expect(screen.getByText('已选 1 个知识库').textContent).toBe('已选 1 个知识库');

    rerender(
      <KnowledgeScopeBar
        mode="single"
        knowledgeScope={null}
        skipKnowledgeThisTurn={false}
        lastStatusLabel="本轮已检索"
        pendingConfirmation={null}
        confirmationInFlight={false}
        onToggleSkip={vi.fn()}
        onResetAuto={vi.fn()}
        onRespondConfirmation={vi.fn()}
      />
    );
    expect(screen.getByTestId('knowledge-scope-bar').textContent).toContain('本轮已检索');
  });
});
