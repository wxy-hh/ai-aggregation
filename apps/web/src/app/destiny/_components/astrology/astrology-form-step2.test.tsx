/**
 * astrology-form-step2.test.tsx —— 星座表单第二步夏令时歧义预检分支测试（ADR-0095）
 */

import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultAstrologyFormData, type AstrologyFormData } from '../astrology-types';
import { AstrologyFormStep2 } from './astrology-form-step2';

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

describe('AstrologyFormStep2 夏令时回拨歧义预检', () => {
  it('回拨歧义时刻（1988-09-11 01:30 上海）展示二次选择，disambiguation 为 null 时默认选中「第一次出现」', () => {
    render(<AstrologyFormStep2 formData={formOf()} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />);
    const group = screen.getByRole('radiogroup', { name: '重复时刻选择' });
    expect(group).toBeInTheDocument();
    const radios = Array.from(group.querySelectorAll('[role="radio"]'));
    expect(radios).toHaveLength(2);
    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    expect(radios[1].getAttribute('aria-checked')).toBe('false');
  });

  it('disambiguation 显式为 second 时选中「第二次出现」', () => {
    render(<AstrologyFormStep2 formData={formOf({ localTimeDisambiguation: 'second' })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />);
    const radios = Array.from(screen.getByRole('radiogroup', { name: '重复时刻选择' }).querySelectorAll('[role="radio"]'));
    expect(radios[0].getAttribute('aria-checked')).toBe('false');
    expect(radios[1].getAttribute('aria-checked')).toBe('true');
  });

  it('非歧义时刻不展示重复时刻选择；仅 hour 非整数时不误判歧义', () => {
    const nonAmb = render(<AstrologyFormStep2 formData={formOf({ birthTime: { hour: '12', minute: '0' } })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />);
    expect(nonAmb.queryByRole('radiogroup', { name: '重复时刻选择' })).toBeNull();
    nonAmb.unmount();

    // hour 为字符串 '1.5'（非整数）且 minute='30'：hourSelected 为 true 但 Number.isInteger(hour) 为 false
    const nonInt = render(<AstrologyFormStep2 formData={formOf({ birthTime: { hour: '1.5', minute: '30' } })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />);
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
        <AstrologyFormStep2 formData={formOf(patch)} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />
      );
      expect(queryByRole('radiogroup', { name: '重复时刻选择' })).toBeNull();
      unmount();
    }
  });
});

describe('AstrologyFormStep2 歧义预检守卫精确分支', () => {
  it('日期或时刻不合法（hour 非整数如 25 / 字符串 abc、缺分钟）时不渲染重复时刻选择框', () => {
    const badHours = ['25', 'abc', '1.5', '', '24'];
    for (const h of badHours) {
      const { queryByRole, unmount } = render(
        <AstrologyFormStep2 formData={formOf({ birthTime: { hour: h, minute: '30' } })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />
      );
      expect(queryByRole('radiogroup', { name: '重复时刻选择' }), `hour=${h} 不应出现歧义框`).toBeNull();
      unmount();
    }
    const { queryByRole } = render(
      <AstrologyFormStep2 formData={formOf({ birthTime: { hour: '1', minute: '' } })} fieldErrors={{}} disabled={false} onPatch={vi.fn()} />
    );
    expect(queryByRole('radiogroup', { name: '重复时刻选择' })).toBeNull();
  });
});
