/**
 * astrology-form.test.tsx —— 星座表单容器 disambiguation 清理规则测试（ADR-0095）
 */

import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { createDefaultAstrologyFormData } from '../astrology-types';
import { AstrologyForm } from './astrology-form';

vi.mock('@/lib/astrology/chart-request', () => ({
  astrologySession: { submit: vi.fn(() => Promise.resolve()), abort: vi.fn() },
}));

describe('AstrologyForm patch 清理 localTimeDisambiguation 规则', () => {
  afterEach(() => {
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
  });

  function seed() {
    act(() => {
    const formData = {
      ...createDefaultAstrologyFormData(),
      birthDate: { year: 1988, month: 9, day: 11 },
      localTimeDisambiguation: 'second' as const,
    };
    useDestinyWorkspaceStore.setState((s) => ({
      astrology: { ...s.astrology, step: 'form', entryView: 'form', formStep: 1, formData },
    }));
    });
  }

  it('修改日期（birthDate）且未显式传 disambiguation 时清空为 null；仅改昵称保留原 disambiguation', () => {
    seed();
    render(<AstrologyForm />);

    const yearInput = document.querySelector('#astrology-birth-year') as HTMLInputElement;
    expect(yearInput).toBeTruthy();
    fireEvent.change(yearInput, { target: { value: '1989' } });
    expect(useDestinyWorkspaceStore.getState().astrology.formData.localTimeDisambiguation).toBeNull();

    seed();
    const nameInput = document.querySelector('#astrology-name-input') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '新昵称' } });
    expect(useDestinyWorkspaceStore.getState().astrology.formData.name).toBe('新昵称');
    expect(useDestinyWorkspaceStore.getState().astrology.formData.localTimeDisambiguation).toBe('second');
  });
});

describe('AstrologyForm location 单独修改清空 disambiguation', () => {
  afterEach(() => {
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
  });

  it('仅修改 location（未传 localTimeDisambiguation）同样清空 localTimeDisambiguation 为 null', () => {
    act(() => {
      const formData = {
        ...createDefaultAstrologyFormData(),
        birthDate: { year: 1988, month: 9, day: 11 },
        timePrecision: 'accurate' as const,
        birthTime: { hour: '1', minute: '30' },
        location: { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
        localTimeDisambiguation: 'second' as const,
      };
      useDestinyWorkspaceStore.setState((s) => ({
        astrology: { ...s.astrology, step: 'form', entryView: 'form', formStep: 2, formData },
      }));
    });
    render(<AstrologyForm />);
    const cityInput = document.querySelector('#astrology-city-input') as HTMLInputElement;
    expect(cityInput).toBeTruthy();
    fireEvent.change(cityInput, { target: { value: '北京' } });
    const st = useDestinyWorkspaceStore.getState().astrology.formData;
    expect(st.location.name).toBe('');
    expect(st.localTimeDisambiguation).toBeNull();
  });
});

describe('星座两步表单白话标题、去编号、CTA 与未选时分空盘（US-10）', () => {
  it('第 1 步无「01」数字徽章、无「出生资料 · 两步完成」眉注，白话标题「你的出生日期」与分段进度可见', () => {
    act(() => {
      useDestinyWorkspaceStore.setState((s) => ({ astrology: { ...s.astrology, step: 'form', entryView: 'form', formStep: 1, formData: createDefaultAstrologyFormData() } }));
    });
    const { unmount } = render(<AstrologyForm />);
    expect(document.body.textContent).not.toContain('出生资料 · 两步完成');
    expect(document.body.textContent).not.toContain('黄道时空定位');
    expect(document.body.textContent).not.toContain('黄道历法基准');
    expect(document.querySelector('h1')!.textContent).toBe('你的出生日期');
    // 无章节数字 01 / 02 徽章
    const badges = Array.from(document.querySelectorAll('span')).map((s) => (s.textContent || '').trim());
    expect(badges).not.toContain('01');
    expect(badges).not.toContain('02');
    const bar = document.querySelector('[data-testid="astrology-submit-bar"]') as HTMLElement;
    expect(bar).not.toBeNull();
    unmount();
  });

  it('第 2 步标题「出生时间与城市」；未选时/分不画空钟面，选好后显示「已选时刻」钟面', async () => {
    act(() => {
      const formData = {
        ...createDefaultAstrologyFormData(),
        name: '小星',
        birthDate: { year: 1992, month: 3, day: 20 },
        birthTime: { hour: '', minute: '' },
        timePrecision: 'accurate' as const,
      };
      useDestinyWorkspaceStore.setState((s) => ({
        astrology: { ...s.astrology, step: 'form', entryView: 'form', formStep: 2, formData },
      }));
    });
    const { unmount } = render(<AstrologyForm />);
    expect(document.querySelector('h1')!.textContent).toBe('出生时间与城市');
    expect(document.querySelector('svg[aria-label="出生时刻钟面预览"]')).toBeNull();

    const hourSelect = document.getElementById('astrology-birth-hour') as HTMLSelectElement;
    const minSelect = document.getElementById('astrology-birth-minute') as HTMLSelectElement;
    fireEvent.change(hourSelect, { target: { value: '8' } });
    fireEvent.change(minSelect, { target: { value: '30' } });
    const clock = document.querySelector('svg[role="img"][aria-label*="已选时刻"]') || document.querySelector('svg[aria-label*="已选时刻"]');
    expect(clock).not.toBeNull();
    expect(clock!.getAttribute('aria-label')).toBe('已选时刻 8:30');
    unmount();
  });
});

it('分段进度指示第 1 步与第 2 步激活态严格区分，副标随步骤切换（US-10）', () => {
  act(() => {
    useDestinyWorkspaceStore.setState((s) => ({ astrology: { ...s.astrology, step: 'form', entryView: 'form', formStep: 1 } }));
  });
  const { unmount } = render(<AstrologyForm />);
  const ind1 = document.querySelector('[data-testid="astrology-step-indicator-1"]') as HTMLElement;
  const ind2 = document.querySelector('[data-testid="astrology-step-indicator-2"]') as HTMLElement;
  expect(ind1.className).not.toContain('bg-emerald-500/45');
  expect(ind2.className).toContain('bg-slate-200');
  expect(document.querySelector('h1')!.parentElement!.textContent).toContain('选择公历出生的年、月、日，本地确定太阳落座');

  act(() => {
    useDestinyWorkspaceStore.setState((s) => ({ astrology: { ...s.astrology, formStep: 2 } }));
  });
  expect(document.querySelector('[data-testid="astrology-step-indicator-1"]')!.className).toContain('bg-emerald-500/45');
  expect(document.querySelector('[data-testid="astrology-step-indicator-2"]')!.className).not.toContain('bg-slate-200');
  expect(document.querySelector('h1')!.parentElement!.textContent).toContain('填写出生时刻与出生城市，校准上升星座与宫位');
  unmount();
});
