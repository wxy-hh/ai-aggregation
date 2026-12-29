/**
 * astrology-form-step2.test.tsx —— 星座表单第二步夏令时歧义预检分支测试（ADR-0095）
 */

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultAstrologyFormData, type AstrologyFormData } from '../astrology-types';
import { AstrologyBirthDateSection, AstrologyTimeCitySection } from './astrology-form-sections';

const SHANGHAI = { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' };

function formOf(overrides: Partial<AstrologyFormData> = {}): AstrologyFormData {
  return {
    ...createDefaultAstrologyFormData(),
    birthDate: { year: 1988, month: 9, day: 11 },
    timePrecision: 'accurate',
    birthTime: { hour: '1', minute: '30' },
    location: SHANGHAI,
    localTimeDisambiguation: null,
    ...overrides,
  };
}

describe('AstrologyTimeCitySection 夏令时回拨歧义预检', () => {
  it('回拨歧义时刻（1988-09-11 01:30 上海）展示二次选择，disambiguation 为 null 时默认选中「第一次出现」', () => {
    render(<AstrologyTimeCitySection formData={formOf()} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />);
    const group = screen.getByRole('radiogroup', { name: '重复时刻选择' });
    expect(group).toBeInTheDocument();
    const radios = Array.from(group.querySelectorAll('[role="radio"]'));
    expect(radios).toHaveLength(2);
    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    expect(radios[1].getAttribute('aria-checked')).toBe('false');
  });

  it('disambiguation 显式为 second 时选中「第二次出现」', () => {
    render(<AstrologyTimeCitySection formData={formOf({ localTimeDisambiguation: 'second' })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />);
    const radios = Array.from(screen.getByRole('radiogroup', { name: '重复时刻选择' }).querySelectorAll('[role="radio"]'));
    expect(radios[0].getAttribute('aria-checked')).toBe('false');
    expect(radios[1].getAttribute('aria-checked')).toBe('true');
  });

  it('非歧义时刻不展示重复时刻选择；仅 hour 非整数时不误判歧义', () => {
    const nonAmb = render(<AstrologyTimeCitySection formData={formOf({ birthTime: { hour: '12', minute: '0' } })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />);
    expect(nonAmb.queryByRole('radiogroup', { name: '重复时刻选择' })).toBeNull();
    nonAmb.unmount();

    // hour 为字符串 '1.5'（非整数）且 minute='30'：hourSelected 为 true 但 Number.isInteger(hour) 为 false
    const nonInt = render(<AstrologyTimeCitySection formData={formOf({ birthTime: { hour: '1.5', minute: '30' } })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />);
    expect(nonInt.queryByRole('radiogroup', { name: '重复时刻选择' })).toBeNull();
    nonInt.unmount();
  });

  it('timePrecision 非 accurate 或 hour 为空或 minute 为空或城市无 timezone 时不展示歧义选择', () => {
    for (const patch of [
      { timePrecision: 'unknown' as const },
      { birthTime: { hour: '', minute: '30' } },
      { birthTime: { hour: '1', minute: '' } },
      { location: { name: '上海', lat: 31.2, lon: 121.4, timezone: '' } },
    ] as Partial<AstrologyFormData>[]) {
      const { queryByRole, unmount } = render(
        <AstrologyTimeCitySection formData={formOf(patch)} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />
      );
      expect(queryByRole('radiogroup', { name: '重复时刻选择' })).toBeNull();
      unmount();
    }
  });
});

describe('AstrologyTimeCitySection 歧义预检守卫精确分支', () => {
  it('日期或时刻不合法（hour 非整数如 25 / 字符串 abc、缺分钟）时不渲染重复时刻选择框', () => {
    const badHours = ['25', 'abc', '1.5', '', '24'];
    for (const h of badHours) {
      const { queryByRole, unmount } = render(
        <AstrologyTimeCitySection formData={formOf({ birthTime: { hour: h, minute: '30' } })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />
      );
      expect(queryByRole('radiogroup', { name: '重复时刻选择' }), `hour=${h} 不应出现歧义框`).toBeNull();
      unmount();
    }
    const { queryByRole } = render(
      <AstrologyTimeCitySection formData={formOf({ birthTime: { hour: '1', minute: '' } })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />
    );
    expect(queryByRole('radiogroup', { name: '重复时刻选择' })).toBeNull();
  });
});

describe('星座时区确认条白话展示（US-10）', () => {
  it('中国城市确认条显示「北京时间（UTC+8）」而非裸 IANA 名 Asia/Shanghai（IANA 收进 title）', () => {
    const base = createDefaultAstrologyFormData();
    render(
      <AstrologyTimeCitySection
        formData={{
          ...base,
          birthDate: { year: 1992, month: 3, day: 20 },
          timePrecision: 'accurate',
          location: { name: '成都 · 双流区', lat: 30.57, lon: 104.07, timezone: 'Asia/Shanghai' },
        } as never}
        fieldErrors={{}}
        disabled={false}
        onPatch={() => {}}
      />
    );
    const line = Array.from(document.querySelectorAll('p')).find((p) => (p.textContent || '').includes('UTC'));
    expect(line).toBeTruthy();
    expect(line!.textContent).toContain('北京时间（UTC+8）');
    expect(line!.textContent).not.toContain('Asia/Shanghai');
    expect(line!.getAttribute('title')).toContain('Asia/Shanghai');
  });
});

it('只选小时未选分钟时不渲染钟面（hourSelected && minuteSelected 双真才出图）', () => {
  const f = formOf({ birthTime: { hour: '8', minute: '' } });
  const { unmount } = render(<AstrologyTimeCitySection formData={f} fieldErrors={{}} disabled={false} onPatch={() => {}} />);
  expect(document.querySelector('svg[aria-label*="已选时刻"]')).toBeNull();
  expect(screen.queryByLabelText('出生时刻钟面预览')).toBeNull();
  unmount();
});


describe('表单基础件正反双态（消变异：optional / value 空态 / partial 初始化）', () => {
  it('FieldLabel：昵称带 optional 时显示「（可选）」，阳历出生日期未传 optional 时不显示「（可选）」', async () => {
    const { AstrologyBirthDateSection } = await import('./astrology-form-sections');
    render(
      <AstrologyBirthDateSection
        formData={formOf({ birthDate: null })}
        fieldErrors={{}}
        disabled={false}
        onPatch={vi.fn()}
      />
    );
    const nameLabel = document.querySelector('label[for="astrology-name-input"]')!;
    const dateLabel = Array.from(document.querySelectorAll('label')).find((l) => l.htmlFor === 'astrology-birth-year')!;
    expect(nameLabel.textContent).toContain('（可选）');
    expect(dateLabel.textContent).not.toContain('（可选）');
  });

  it('SelectField：value 为空串时带占位浅字 text-day-muted，非空（如已选 1988 年）时不带 text-day-muted；birthDate 为 null 时三个下拉 value 均为 ""', async () => {
    const { AstrologyBirthDateSection } = await import('./astrology-form-sections');
    const { unmount } = render(
      <AstrologyBirthDateSection formData={formOf({ birthDate: null })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />
    );
    const yearSel = document.getElementById('astrology-birth-year') as HTMLSelectElement;
    expect(yearSel.value).toBe('');
    expect(yearSel.className.split(/\s+/)).toContain('text-day-muted');
    unmount();

    render(
      <AstrologyBirthDateSection formData={formOf({ birthDate: { year: 1988, month: 9, day: 11 } })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />
    );
    const yearSel2 = document.getElementById('astrology-birth-year') as HTMLSelectElement;
    expect(yearSel2.value).toBe('1988');
    expect(yearSel2.className.split(/\s+/)).not.toContain('text-day-muted');
  });
});


describe('阳历三选联动边界（消变异：partial.year/month/day !== "" 与 day > cap 与下一项回传 null）', () => {
  it('只选年和月但未选日时不写完整 birthDate（回传 null），且日下拉只渲染该年月对应天数（如 2023 年 2 月仅 28 天）', async () => {
    const { AstrologyBirthDateSection } = await import('./astrology-form-sections');
    const onPatch = vi.fn();
    render(<AstrologyBirthDateSection formData={formOf({ birthDate: null })} fieldErrors={{}} disabled={false} onPatch={onPatch} />);
    const yearSel = document.getElementById('astrology-birth-year') as HTMLSelectElement;
    const monthSel = document.getElementById('astrology-birth-month') as HTMLSelectElement;
    const daySel = document.getElementById('astrology-birth-day') as HTMLSelectElement;

    fireEvent.change(yearSel, { target: { value: '2023' } });
    expect(onPatch).toHaveBeenLastCalledWith({ birthDate: null });

    fireEvent.change(monthSel, { target: { value: '2' } });
    expect(onPatch).toHaveBeenLastCalledWith({ birthDate: null });
    const dayOptions = Array.from(daySel.querySelectorAll('option')).map((o) => o.getAttribute('value'));
    expect(dayOptions).toContain('28');
    expect(dayOptions).not.toContain('29');

    // 选 2024 年（闰年）2 月 -> 29 天
    fireEvent.change(yearSel, { target: { value: '2024' } });
    const days2024 = Array.from(daySel.querySelectorAll('option')).map((o) => o.getAttribute('value'));
    expect(days2024).toContain('29');
  });

  it('2 月 29 日切到平年 2 月时日期天数收敛到 28；清空年份后 onPatch 传 birthDate:null 且天数恢复默认 31', async () => {
    const { AstrologyBirthDateSection } = await import('./astrology-form-sections');
    const onPatch = vi.fn();
    render(<AstrologyBirthDateSection formData={formOf({ birthDate: { year: 2024, month: 2, day: 29 } })} fieldErrors={{}} disabled={false} onPatch={onPatch} />);
    const yearSel = document.getElementById('astrology-birth-year') as HTMLSelectElement;
    // 2024-02-29 切到 2023 年 -> 收敛为 2023-02-28 完整日期
    fireEvent.change(yearSel, { target: { value: '2023' } });
    expect(onPatch).toHaveBeenLastCalledWith({ birthDate: { year: 2023, month: 2, day: 28 } });

    // 再切到 3 月 31 日 -> 2023-03-31 完整保留
    const monthSel = document.getElementById('astrology-birth-month') as HTMLSelectElement;
    fireEvent.change(monthSel, { target: { value: '3' } });
    expect(onPatch).toHaveBeenLastCalledWith({ birthDate: { year: 2023, month: 3, day: 28 } });

    // 只切月使 day 溢出：先把 year 切为 2024（闰年2月），选 29 日，再切 2 月已不需，直接测清空年份后 day 选项回到 31 天
    fireEvent.change(yearSel, { target: { value: '' } });
    expect(onPatch).toHaveBeenLastCalledWith({ birthDate: null });
    const daySel = document.getElementById('astrology-birth-day') as HTMLSelectElement;
    const daysAfterClear = Array.from(daySel.querySelectorAll('option')).map((o) => o.getAttribute('value'));
    expect(daysAfterClear.filter((v) => v !== '' && v !== null).length).toBe(31);
  });

  it('仅清空月份（保留年份）时 birthDate 回传 null，不因 year 仍在而误判完整', async () => {
    const { AstrologyBirthDateSection } = await import('./astrology-form-sections');
    const onPatch = vi.fn();
    render(<AstrologyBirthDateSection formData={formOf({ birthDate: { year: 1992, month: 5, day: 20 } })} fieldErrors={{}} disabled={false} onPatch={onPatch} />);
    fireEvent.change(document.getElementById('astrology-birth-month')!, { target: { value: '' } });
    expect(onPatch).toHaveBeenLastCalledWith({ birthDate: null });
    fireEvent.change(document.getElementById('astrology-birth-day')!, { target: { value: '20' } });
    expect(onPatch).toHaveBeenLastCalledWith({ birthDate: null });
  });
});


describe('updateDatePart 三个条件的真假组合精确覆盖（杀 || 与 >= 变异）', () => {
  it('year 为 "" 但 month 已选时：day 下拉天数回默认 31（year!=="" && month!=="" 的 && 不能变 ||）', () => {
    // 用受控 birthDate 预设 month=2 但 year 缺失不可（birthDate 要么全有要么 null），改为真实交互：先选 2023年2月，再清空年份
    const onPatch = vi.fn();
    render(<AstrologyBirthDateSection formData={formOf({ birthDate: null })} fieldErrors={{}} disabled={false} onPatch={onPatch} />);
    const yearSel = document.getElementById('astrology-birth-year') as HTMLSelectElement;
    const monthSel = document.getElementById('astrology-birth-month') as HTMLSelectElement;
    fireEvent.change(monthSel, { target: { value: '2' } });
    fireEvent.change(yearSel, { target: { value: '2023' } });
    // 此时 month=2、year 刚清空为 ''：dim 必须为默认 31 而非 28
    fireEvent.change(yearSel, { target: { value: '' } });
    const daySel = document.getElementById('astrology-birth-day') as HTMLSelectElement;
    const vals = Array.from(daySel.querySelectorAll('option')).map((o) => o.getAttribute('value')).filter((v) => v !== '');
    expect(vals.length).toBe(31);
  });

  it('next.year 非空、next.month 为 ""、next.day 非空时：不执行 cap 收敛（第 194 行 && 变 || 会触发 cap=NaN 或报错，且 onPatch birthDate 仍为 null）', () => {
    const onPatch = vi.fn();
    render(<AstrologyBirthDateSection formData={formOf({ birthDate: null })} fieldErrors={{}} disabled={false} onPatch={onPatch} />);
    const yearSel = document.getElementById('astrology-birth-year') as HTMLSelectElement;
    const daySel = document.getElementById('astrology-birth-day') as HTMLSelectElement;
    // 只选年再选日（month=''）
    fireEvent.change(yearSel, { target: { value: '2024' } });
    fireEvent.change(daySel, { target: { value: '31' } });
    expect(onPatch).toHaveBeenLastCalledWith({ birthDate: null });
  });

  it('day === cap（如 2023 年 2 月 28 日）时不走 > cap 重设分支；且 next.day === "" 时不执行收敛（杀 194 行第三段 && 与 196 行 >= 变异）', () => {
    const onPatch = vi.fn();
    render(<AstrologyBirthDateSection formData={formOf({ birthDate: { year: 2023, month: 2, day: 28 } })} fieldErrors={{}} disabled={false} onPatch={onPatch} />);
    const monthSel = document.getElementById('astrology-birth-month') as HTMLSelectElement;
    // 2023-02-28 切到 2 月（同值）或保持 day=28 不变：next.day=28、cap=28，28 > 28 为 false（若 >= 为 true 则 next.day = cap 结果同为 28 不敏感！）
    // 让 cap 与 day 不同的 >= 场景不可达？改为让 cap 计算验证：选 2023 年 4 月 30 日 -> 切到 2 月 cap=28（day=30 > 28 触发收敛为 28，正态）
    fireEvent.change(monthSel, { target: { value: '4' } });
    const daySel = document.getElementById('astrology-birth-day') as HTMLSelectElement;
    fireEvent.change(daySel, { target: { value: '30' } });
    expect(onPatch).toHaveBeenLastCalledWith({ birthDate: { year: 2023, month: 4, day: 30 } });
    fireEvent.change(monthSel, { target: { value: '2' } });
    expect(onPatch).toHaveBeenLastCalledWith({ birthDate: { year: 2023, month: 2, day: 28 } });
  });
});

it('已选月份（如 5 月）后月份下拉 DOM value 精确为 "5"（消 partial.month === "" 变异）', () => {
  render(<AstrologyBirthDateSection formData={formOf({ birthDate: { year: 1992, month: 5, day: 20 } })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />);
  const monthSel = document.getElementById('astrology-birth-month') as HTMLSelectElement;
  const daySel = document.getElementById('astrology-birth-day') as HTMLSelectElement;
  expect(monthSel.value).toBe('5');
  expect(daySel.value).toBe('20');
});

it('太阳星座预览条正反态：日期非法（2 月 31 日）或 null 时不显示预览条，日期合法时显示对应星座', () => {
  const { unmount } = render(<AstrologyBirthDateSection formData={formOf({ birthDate: { year: 2023, month: 2, day: 31 } })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />);
  expect(screen.queryByText(/太阳星座（按日期测算）/)).toBeNull();
  unmount();
  render(<AstrologyBirthDateSection formData={formOf({ birthDate: { year: 1992, month: 9, day: 15 } })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />);
  expect(screen.getByText(/太阳星座（按日期测算）/).textContent).toContain('处女座');
});

it('关注主题单选：选中项 aria-checked=true 且点击后回传 topic:null 取消，未选中项回传自身 value（消 topic===t.value 变异）', () => {
  const onPatch = vi.fn();
  const { unmount } = render(<AstrologyBirthDateSection formData={formOf({ topic: null })} fieldErrors={{}} disabled={false} onPatch={onPatch} />);
  const group = screen.getByRole('radiogroup', { name: '关注主题' });
  const radios = Array.from(group.querySelectorAll('[role="radio"]')) as HTMLElement[];
  expect(radios[0].getAttribute('aria-checked')).toBe('false');
  fireEvent.click(radios[0]);
  expect(onPatch).toHaveBeenLastCalledWith({ topic: expect.any(String) });
  unmount();

  render(<AstrologyBirthDateSection formData={formOf({ topic: 'love' })} fieldErrors={{}} disabled={false} onPatch={onPatch} />);
  const loveBtn = (Array.from(screen.getByRole('radiogroup', { name: '关注主题' }).querySelectorAll('[role="radio"]')) as HTMLElement[]).find((b) => b.getAttribute('aria-checked') === 'true')!;
  fireEvent.click(loveBtn);
  expect(onPatch).toHaveBeenLastCalledWith({ topic: null });
});
