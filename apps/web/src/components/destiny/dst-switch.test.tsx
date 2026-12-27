import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { DstSwitch } from './dst-switch';

describe('DstSwitch 夏令时开关显示条件', () => {
  afterEach(cleanup);

  it('夏令时时段内默认开启并显示，点击关闭传出 isStandardTime=true', () => {
    const onChange = vi.fn();
    render(<DstSwitch year={1988} month={7} day={1} hour="12" minute="00" onChange={onChange} />);
    const switchEl = screen.getByRole('switch');
    expect(switchEl.getAttribute('data-state')).toBe('checked');
    fireEvent.click(switchEl);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('非夏令时时段与港澳时段不显示', () => {
    const { container, rerender } = render(
      <DstSwitch year={1988} month={1} day={1} hour="12" minute="00" onChange={() => {}} />
    );
    expect(container.firstChild).toBeNull();
    rerender(<DstSwitch year={1988} month={7} day={1} hour="12" minute="00" timezone="Asia/Hong_Kong" onChange={() => {}} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('DstSwitch 边界输入', () => {
  afterEach(cleanup);
  it('非数字小时返回 null；缺省 idSuffix 时使用默认 id；非法时区回退上海', () => {
    const { container, unmount } = render(
      <DstSwitch year={1988} month={7} day={1} hour="abc" minute="00" onChange={() => {}} />
    );
    expect(container.firstChild).toBeNull();
    unmount();

    render(<DstSwitch year={1988} month={7} day={1} hour="12" minute="00" timezone="America/New_York" onChange={() => {}} />);
    expect(screen.getByRole('switch').getAttribute('id')).toBe('dst-switch-default');
  });

  it('有 idSuffix 时生成对应 id，checked 状态反映 isStandardTime', () => {
    render(<DstSwitch idSuffix="qimen" year={1988} month={7} day={1} hour="12" minute="00" isStandardTime onChange={() => {}} />);
    const sw = screen.getByRole('switch');
    expect(sw.getAttribute('id')).toBe('dst-switch-qimen');
    expect(sw.getAttribute('data-state')).toBe('unchecked');
  });
});

describe('DstSwitch 实际排盘时刻提示', () => {
  afterEach(cleanup);

  it('开关开启时提示按扣减 1 小时后的时刻排盘；关闭后不提示', () => {
    const { rerender } = render(
      <DstSwitch year={1988} month={7} day={1} hour="10" minute="30" onChange={() => {}} />
    );
    expect(screen.getByText(/提交时将按/).textContent).toContain('09:30（10:30 扣减 1 小时）');

    rerender(
      <DstSwitch year={1988} month={7} day={1} hour="10" minute="30" isStandardTime onChange={() => {}} />
    );
    expect(screen.queryByText(/提交时将按/)).toBeNull();
  });

  it('跨零点：00:30 扣减后显示 23:30', () => {
    render(<DstSwitch year={1988} month={7} day={1} hour="0" minute="30" onChange={() => {}} />);
    expect(screen.getByText(/提交时将按/).textContent).toContain('23:30（00:30 扣减 1 小时）');
  });
});
