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
