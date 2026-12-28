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
