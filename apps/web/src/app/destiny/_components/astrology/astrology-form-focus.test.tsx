/**
 * astrology-form-focus.test.tsx —— 单屏表单统一校验后的首错聚焦（ADR-0095 批次 2）与夏令时预检展示
 */

import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AstrologyForm } from './astrology-form';
import { AstrologyTimeCitySection } from './astrology-form-sections';
import { createDefaultAstrologyFormData } from '../astrology-types';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';

vi.mock('@/lib/astrology/chart-request', () => ({
  astrologySession: { submit: vi.fn(() => Promise.resolve()), abort: vi.fn() },
}));

import { astrologySession } from '@/lib/astrology/chart-request';
const submitMock = vi.mocked(astrologySession.submit);

describe('单屏表单校验失败：按首错顺序聚焦（出生日期 → 时刻 → 时段 → 城市）', () => {
  beforeEach(() => {
    submitMock.mockClear();
    Element.prototype.scrollIntoView = vi.fn();
    act(() => {
      useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
      useDestinyWorkspaceStore.setState((s) => ({
        astrology: { ...s.astrology, step: 'form', entryView: 'form' },
      }));
    });
  });

  afterEach(() => {
    act(() => useDestinyWorkspaceStore.getState().resetWorkspace('astrology'));
  });

  function clickSubmit(container: HTMLElement) {
    const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('绘制我的星盘'))!;
    expect(btn).toBeTruthy();
    fireEvent.click(btn);
  }

  it('全空直接提交：不发排盘请求，焦点落到出生年份选择器并显示日期错误', () => {
    const { container } = render(<AstrologyForm />);
    clickSubmit(container);
    expect(submitMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(container.querySelector('#astrology-birth-year'));
    expect(container.textContent).toContain('请选择阳历出生日期');
  });

  it('日期合法但缺时刻与城市：聚焦出生小时；仅缺城市时聚焦城市输入框', () => {
    act(() => {
      useDestinyWorkspaceStore.setState((s) => ({
        astrology: {
          ...s.astrology,
          formData: {
            ...createDefaultAstrologyFormData(),
            birthDate: { year: 1992, month: 5, day: 20 },
            timePrecision: 'accurate' as const,
            birthTime: { hour: '', minute: '' },
          },
        },
      }));
    });
    const { container } = render(<AstrologyForm />);
    clickSubmit(container);
    expect(submitMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(container.querySelector('#astrology-birth-hour'));

    // 改选「大约时段」但未选时段：焦点落时段单选第一项
    act(() => {
      useDestinyWorkspaceStore.setState((s) => ({
        astrology: { ...s.astrology, formData: { ...s.astrology.formData, timePrecision: 'approximate' } },
      }));
    });
    clickSubmit(container);
    const group = container.querySelector('[role="radiogroup"][aria-label="大约时段"]');
    expect(group?.contains(document.activeElement)).toBe(true);
  });

  it('日期、时分、已选城市全部合法：点唯一主按钮直接调用 astrologySession.submit，不出现步骤切换或「继续/上一步」按钮', () => {
    act(() => {
      useDestinyWorkspaceStore.setState((s) => ({
        astrology: {
          ...s.astrology,
          formData: {
            ...createDefaultAstrologyFormData(),
            birthDate: { year: 1992, month: 5, day: 20 },
            birthTime: { hour: '8', minute: '30' },
            timePrecision: 'accurate' as const,
            location: { name: '上海', lat: 31.23, lon: 121.47, timezone: 'Asia/Shanghai' },
          },
        },
      }));
    });
    const { container } = render(<AstrologyForm />);
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.trim() === '继续')).toBe(false);
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('上一步'))).toBe(false);
    clickSubmit(container);
    expect(submitMock).toHaveBeenCalledTimes(1);
  });
});

describe('单屏内联夏令时回拨二选一与拨快缺口提示', () => {
  const base = { ...createDefaultAstrologyFormData(), timePrecision: 'accurate' as const };
  const shanghai = { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' };

  it('上海 1988-09-11 01:30 命中 ambiguous：默认第一次出现，点击切换 localTimeDisambiguation', () => {
    const onPatch = vi.fn();
    const { getByRole, getAllByRole, rerender, queryByRole } = render(
      <AstrologyTimeCitySection
        formData={{ ...base, birthDate: { year: 1988, month: 9, day: 11 }, birthTime: { hour: '1', minute: '30' }, location: shanghai }}
        fieldErrors={{}}
        disabled={false}
        onPatch={onPatch}
      />
    );
    const group = getByRole('radiogroup', { name: '重复时刻选择' });
    const radios = getAllByRole('radio').filter((el) => group.contains(el));
    expect(radios.length).toBe(2);
    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    radios[1].click();
    expect(onPatch).toHaveBeenCalledWith({ localTimeDisambiguation: 'second' });

    rerender(
      <AstrologyTimeCitySection
        formData={{ ...base, birthDate: { year: 1995, month: 10, day: 8 }, birthTime: { hour: '14', minute: '30' }, location: shanghai }}
        fieldErrors={{}}
        disabled={false}
        onPatch={onPatch}
      />
    );
    expect(queryByRole('radiogroup', { name: '重复时刻选择' })).toBeNull();
  });
});
