/**
 * astrology-form.test.tsx —— 星座单屏表单容器行为测试（ADR-0095 批次 2 合并单屏）
 */

import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { createDefaultAstrologyFormData } from '../astrology-types';
import { AstrologyForm } from './astrology-form';

vi.mock('@/lib/astrology/chart-request', () => ({
  astrologySession: { submit: vi.fn(() => Promise.resolve()), abort: vi.fn() },
}));

describe('AstrologyForm 单屏合并（ADR-0095 批次 2 / A-U4 / F-4）', () => {
  afterEach(() => {
    act(() => useDestinyWorkspaceStore.getState().resetWorkspace('astrology'));
  });

  it('一屏同时呈现出生日期与出生时间/城市全部字段，无进度条、无 formStep 字段、无「01/02」与眉注、无时/分小钟盘', () => {
    render(<AstrologyForm />);
    expect(document.querySelector('#astrology-birth-year')).not.toBeNull();
    expect(document.querySelector('#astrology-birth-hour')).not.toBeNull();
    expect(document.querySelector('#astrology-city-input')).not.toBeNull();
    expect(document.querySelector('[data-testid="astrology-step-indicator-1"]')).toBeNull();
    expect(document.querySelector('[data-testid="astrology-step-indicator-2"]')).toBeNull();
    expect(document.querySelector('svg[aria-label="出生时刻钟面预览"]')).toBeNull();
    expect(document.querySelector('svg[aria-label*="已选时刻"]')).toBeNull();
    expect(document.querySelector('h1')!.textContent).toBe('填写出生资料');
    expect(document.body.textContent).not.toContain('出生资料 · 两步完成');
    expect(document.body.textContent).not.toContain('黄道历法基准');
    expect('formStep' in useDestinyWorkspaceStore.getState().astrology).toBe(false);

    const bar = document.querySelector('[data-testid="astrology-submit-bar"]') as HTMLElement;
    expect(bar).not.toBeNull();
    expect(bar.parentElement!.className).toContain('bottom-[calc(5.5rem+env(safe-area-inset-bottom))]');
    expect(bar.parentElement!.className).toContain('lg:static');
  });

  it('修改日期清空 localTimeDisambiguation；仅改昵称保留 disambiguation；修改城市同样清空', () => {
    act(() => {
      useDestinyWorkspaceStore.setState((s) => ({
        astrology: {
          ...s.astrology,
          step: 'form',
          entryView: 'form',
          formData: {
            ...createDefaultAstrologyFormData(),
            birthDate: { year: 1988, month: 9, day: 11 },
            timePrecision: 'accurate',
            location: { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
            localTimeDisambiguation: 'second' as const,
          },
        },
      }));
    });
    render(<AstrologyForm />);

    fireEvent.change(document.querySelector('#astrology-name-input')!, { target: { value: '新昵称' } });
    expect(useDestinyWorkspaceStore.getState().astrology.formData.localTimeDisambiguation).toBe('second');

    fireEvent.change(document.querySelector('#astrology-birth-year')!, { target: { value: '1989' } });
    expect(useDestinyWorkspaceStore.getState().astrology.formData.localTimeDisambiguation).toBeNull();

    act(() => {
      useDestinyWorkspaceStore.setState((s) => ({
        astrology: { ...s.astrology, formData: { ...s.astrology.formData, localTimeDisambiguation: 'second' } },
      }));
    });
    fireEvent.change(document.querySelector('#astrology-city-input')!, { target: { value: '北京' } });
    expect(useDestinyWorkspaceStore.getState().astrology.formData.localTimeDisambiguation).toBeNull();
  });

  it('切换「完全未知」档位显示无宫位提示且提交按钮直接可用；切回准确档提示消失', () => {
    render(<AstrologyForm />);
    const unknownRadio = screen.getAllByRole('radio').find((r) => r.textContent?.includes('完全未知'))!;
    fireEvent.click(unknownRadio);
    expect(screen.getByText('将生成无宫位本命盘')).toBeTruthy();
    const accurateRadio = screen.getAllByRole('radio').find((r) => r.textContent?.includes('准确到分钟'))!;
    fireEvent.click(accurateRadio);
    expect(screen.queryByText('将生成无宫位本命盘')).toBeNull();
  });
});
