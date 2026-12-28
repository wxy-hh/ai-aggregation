/**
 * astrology-form-focus.test.tsx —— 表单校验失败后的焦点归位（可访问性）
 *
 * 锁定的外部行为：
 * - 第一步校验失败：焦点落到出生年份选择器（第一个出错控件）；
 * - 第二步校验失败：按本步字段顺序聚焦第一个出错控件（出生时刻 → 大约时段 → 出生城市）；
 * - 没有对应错误时不抢焦点（焦点留在用户点击的提交按钮上）。
 */

import '@testing-library/jest-dom/vitest';
import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AstrologyFormStep1 } from './astrology-form-step1';
import { AstrologyFormStep2 } from './astrology-form-step2';
import { createDefaultAstrologyFormData } from '../astrology-types';

const baseForm = createDefaultAstrologyFormData();

function renderStep1(fieldErrors: Record<string, string> = {}) {
  return render(
    <AstrologyFormStep1 formData={baseForm} fieldErrors={fieldErrors} disabled={false} onPatch={vi.fn()} />
  );
}

describe('第一步：校验失败聚焦第一个出错控件', () => {
  it('出生日期出错：焦点落到出生年份选择器（aria-label 出生年份）', () => {
    renderStep1({ birthDate: '请选择阳历出生日期' });

    const year = document.querySelector('#astrology-birth-year');
    expect(year).not.toBeNull();
    expect(document.activeElement).toBe(year);
  });

  it('无错误时不抢焦点', () => {
    renderStep1({});
    expect(document.activeElement).toBe(document.body);
  });
});

describe('第二步：校验失败按字段顺序聚焦第一个出错控件', () => {
  const accurateForm = { ...baseForm, timePrecision: 'accurate' as const };
  const approximateForm = { ...baseForm, timePrecision: 'approximate' as const };

  it('出生时刻出错：焦点落到出生小时选择器', () => {
    render(
      <AstrologyFormStep2
        formData={accurateForm}
        fieldErrors={{ birthTime: '请选择出生时刻（时与分）' }}
        disabled={false}
        onPatch={vi.fn()}
      />
    );

    expect(document.activeElement).toBe(document.querySelector('#astrology-birth-hour'));
  });

  it('城市出错（无时刻错误）：焦点落到城市搜索输入框', () => {
    render(
      <AstrologyFormStep2
        formData={accurateForm}
        fieldErrors={{ location: '请从候选列表中精确选择出生城市' }}
        disabled={false}
        onPatch={vi.fn()}
      />
    );

    expect(document.activeElement).toBe(document.querySelector('#astrology-city-input'));
  });

  it('时刻与城市同时出错：时刻在前，焦点落在出生小时', () => {
    render(
      <AstrologyFormStep2
        formData={accurateForm}
        fieldErrors={{ birthTime: '请选择出生时刻（时与分）', location: '请从候选列表中精确选择出生城市' }}
        disabled={false}
        onPatch={vi.fn()}
      />
    );

    expect(document.activeElement).toBe(document.querySelector('#astrology-birth-hour'));
  });

  it('大约时段出错：焦点落到时段单选里的第一个单选项', () => {
    render(
      <AstrologyFormStep2
        formData={approximateForm}
        fieldErrors={{ approximateSlot: '请选择一个大约时段' }}
        disabled={false}
        onPatch={vi.fn()}
      />
    );

    const group = document.querySelector('[role="radiogroup"][aria-label="大约时段"]');
    expect(group).not.toBeNull();
    const firstRadio = group!.querySelector('[role="radio"]');
    expect(document.activeElement).toBe(firstRadio);
  });

  it('出生日期错（第一步的字段，提交时已切回第一步）：本步不抢焦点', () => {
    render(
      <AstrologyFormStep2
        formData={accurateForm}
        fieldErrors={{ birthDate: '请选择阳历出生日期' }}
        disabled={false}
        onPatch={vi.fn()}
      />
    );

    expect(document.activeElement).toBe(document.body);
  });
});

describe('夏令时回拨二选一与拨快缺口提示（US-2）', () => {
  const accurateForm = { ...baseForm, timePrecision: 'accurate' as const };
  const shanghaiLocation = { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' };

  it('上海 1988-09-11 01:30 命中 ambiguous：默认选中第一次出现，点击第二次触发 localTimeDisambiguation 补丁', () => {
    const onPatch = vi.fn();
    const { getByRole, getAllByRole, rerender } = render(
      <AstrologyFormStep2
        formData={{
          ...accurateForm,
          birthDate: { year: 1988, month: 9, day: 11 },
          birthTime: { hour: '1', minute: '30' },
          location: shanghaiLocation,
          localTimeDisambiguation: null,
        }}
        fieldErrors={{}}
        disabled={false}
        onPatch={onPatch}
      />
    );
    const group = getByRole('radiogroup', { name: '重复时刻选择' });
    expect(group).not.toBeNull();
    const radios = getAllByRole('radio').filter((el) => group.contains(el));
    expect(radios.length).toBe(2);
    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    expect(radios[1].getAttribute('aria-checked')).toBe('false');

    rerender(
      <AstrologyFormStep2
        formData={{
          ...accurateForm,
          birthDate: { year: 1988, month: 9, day: 11 },
          birthTime: { hour: '1', minute: '30' },
          location: shanghaiLocation,
          localTimeDisambiguation: 'second',
        }}
        fieldErrors={{}}
        disabled={false}
        onPatch={onPatch}
      />
    );
    expect(radios[1].getAttribute('aria-checked')).toBe('true');

    radios[0].click();
    expect(onPatch).toHaveBeenCalledWith({ localTimeDisambiguation: 'first' });
    radios[1].click();
    expect(onPatch).toHaveBeenLastCalledWith({ localTimeDisambiguation: 'second' });
  });

  it('非歧义时刻不显示重复时刻二选一控件', () => {
    const { queryByRole } = render(
      <AstrologyFormStep2
        formData={{
          ...accurateForm,
          birthDate: { year: 1995, month: 10, day: 8 },
          birthTime: { hour: '14', minute: '30' },
          location: shanghaiLocation,
        }}
        fieldErrors={{}}
        disabled={false}
        onPatch={vi.fn()}
      />
    );
    expect(queryByRole('radiogroup', { name: '重复时刻选择' })).toBeNull();
  });

  it('拨快缺口时刻在时刻下方显示中文提示，提交前预检拦截在 validateAstrologyStep2 完成', () => {
    const { getByText } = render(
      <AstrologyFormStep2
        formData={{
          ...accurateForm,
          birthDate: { year: 1988, month: 4, day: 17 },
          birthTime: { hour: '2', minute: '30' },
          location: shanghaiLocation,
        }}
        fieldErrors={{ birthTime: '该时刻因夏令时拨快而不存在，请核对或改选其他时间' }}
        disabled={false}
        onPatch={vi.fn()}
      />
    );
    expect(getByText('该时刻因夏令时拨快而不存在，请核对或改选其他时间').textContent).toBe(
      '该时刻因夏令时拨快而不存在，请核对或改选其他时间'
    );
  });
});
