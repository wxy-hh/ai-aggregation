import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GlossaryTooltip } from './ziwei-glossary';

afterEach(() => {
  cleanup();
  window.innerWidth = 1024;
});

function setWidth(width: number) {
  window.innerWidth = width;
  window.dispatchEvent(new Event('resize'));
}

describe('GlossaryTooltip 移动端底部弹层与桌面浮层（第③档 T3-3）', () => {
  it('移动端（390px）：点击触发器打开贴底弹层，Esc 关闭后焦点归还触发器', async () => {
    setWidth(390);
    render(
      <GlossaryTooltip term="紫微" trigger="button">
        紫微
      </GlossaryTooltip>
    );
    const trigger = screen.getByRole('button', { name: '紫微' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog');
    expect(dialog.getAttribute('data-testid')).toBe('ziwei-glossary-sheet');
    expect(dialog.className).toContain('bottom-0');
    expect(dialog.className).toContain('rounded-t-[28px]');
    expect(dialog.textContent).toContain('北斗主星，帝星');

    fireEvent.keyDown(document.activeElement || dialog, { key: 'Escape', code: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('移动端（390px）：span 触发器也可用键盘 Enter 打开弹层', async () => {
    setWidth(390);
    render(<GlossaryTooltip term="天府">天府</GlossaryTooltip>);
    const trigger = screen.getByRole('button', { name: '天府' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(await screen.findByRole('dialog')).toHaveTextContent('南斗主星，库星');
  });

  it('桌面（1024px）：沿用浮层（role="dialog" 为 Popover 内容），不出现底部弹层 testid', async () => {
    setWidth(1024);
    render(
      <GlossaryTooltip term="紫微" trigger="button">
        紫微
      </GlossaryTooltip>
    );
    fireEvent.click(screen.getByRole('button', { name: '紫微' }));
    const pop = await screen.findByText(/北斗主星，帝星/);
    expect(pop).toBeInTheDocument();
    expect(screen.queryByTestId('ziwei-glossary-sheet')).not.toBeInTheDocument();
  });

  it('词表里没有的词直接渲染子元素，不包一层交互控件', () => {
    setWidth(390);
    render(<GlossaryTooltip term="不存在的术语xyz">原文</GlossaryTooltip>);
    expect(screen.getByText('原文')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
