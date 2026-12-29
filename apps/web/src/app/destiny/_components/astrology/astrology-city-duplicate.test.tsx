import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, fireEvent, cleanup, act } from '@testing-library/react';
import { AstrologyTimeCitySection } from './astrology-form-sections';
import { createDefaultAstrologyFormData } from '../astrology-types';
import { searchBirthplaces, searchBirthplacesForAstrology } from '@repo/shared';

describe('F7：星座区县级城市候选消歧与唯一 key', () => {
  afterEach(cleanup);

  it('搜索「朝阳区」候选均带全名消歧，选中后 location.name 为完整全名', () => {
    const onPatch = vi.fn();
    const form = {
      ...createDefaultAstrologyFormData(),
      location: { name: '', lat: null, lon: null, timezone: null },
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<AstrologyTimeCitySection formData={form} fieldErrors={{}} disabled={false} onPatch={onPatch} />);

    const input = document.querySelector('#astrology-city-input') as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '朝阳区' } });

    const options = Array.from(document.querySelectorAll('button[role="option"]'));
    expect(options.length).toBeGreaterThanOrEqual(2);
    const texts = options.map((o) => (o.textContent || '').replace(/\s+/g, ' ').trim());
    // 每个选项都展示可区分的完整全名
    expect(texts.some((t) => t.includes('北京'))).toBe(true);
    expect(texts.some((t) => t.includes('长春'))).toBe(true);
    expect(new Set(texts).size).toBe(options.length);
    // 无 React duplicate key 警告
    const dupKey = spy.mock.calls.some((args) => String(args[0]).includes('same key'));
    spy.mockRestore();
    expect(dupKey).toBe(false);

    // 模拟真实鼠标 mousedown 选择
    act(() => {
      options[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    expect(onPatch).toHaveBeenCalledWith(expect.objectContaining({
      location: expect.objectContaining({
        name: expect.stringContaining('朝阳区'),
        timezone: 'Asia/Shanghai',
      }),
    }));
    const name = onPatch.mock.calls[0][0].location.name as string;
    expect(name.length).toBeGreaterThan('朝阳区'.length);
  });
});

describe('F6：拼音与港澳台别名可搜', () => {
  it('xiaogan / xianggang / hongkong / aomen / macau 在中国学科与星座均能搜到', () => {
    for (const q of ['xiaogan', 'xianggang', 'hongkong', 'aomen', 'macau']) {
      expect(searchBirthplaces(q, { limit: 5 }).length, q).toBeGreaterThan(0);
      expect(searchBirthplacesForAstrology(q).length, q).toBeGreaterThan(0);
    }
  });
});

it('星座选中城市后 location.name 使用「北京 · 东城区」分隔展示（海外城市不硬拆），且不破坏 city 搜索', () => {
  const onPatch = vi.fn();
  const form = { ...createDefaultAstrologyFormData(), location: { name: '', lat: null, lon: null, timezone: null } };
  render(<AstrologyTimeCitySection formData={form} fieldErrors={{}} disabled={false} onPatch={onPatch} />);
  const input = document.querySelector('#astrology-city-input') as HTMLInputElement;
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: '东城区' } });
  const btn = Array.from(document.querySelectorAll('button[role="option"]')).find((b) => (b.textContent || '').includes('东城'));
  expect(btn).toBeTruthy();
  fireEvent.mouseDown(btn!);
  const patchArg = onPatch.mock.calls.find((args) => args[0] && args[0].location && args[0].location.lat !== null);
  if (!patchArg) throw new Error('未捕获到选择城市的 location patch');
  expect(patchArg[0].location.name).toContain(' · ');
  expect(patchArg[0].location.name).not.toContain('北京市北京城区东城区');
});
