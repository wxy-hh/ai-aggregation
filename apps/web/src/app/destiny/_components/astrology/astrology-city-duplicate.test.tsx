import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, fireEvent, cleanup, act } from '@testing-library/react';
import { AstrologyFormStep2 } from './astrology-form-step2';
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
    render(<AstrologyFormStep2 formData={form} fieldErrors={{}} disabled={false} onPatch={onPatch} />);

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
