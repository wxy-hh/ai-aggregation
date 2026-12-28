import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QimenInputForm } from './qimen-input-form';
import { createDefaultQimenFormData } from './qimen-mappers';
import { validateQimenForm } from './qimen-workspace';
import type { QimenFormData } from './qimen-types';

// jsdom 补齐 Radix Select 指针捕获 API
if (typeof Element !== 'undefined') {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {};
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
}

function setup(initial?: Partial<QimenFormData>) {
  let current: QimenFormData = { ...createDefaultQimenFormData(), ...initial };
  const onChange = vi.fn(<K extends keyof QimenFormData>(key: K, next: QimenFormData[K]) => {
    current = { ...current, [key]: next };
  });
  const onSubmit = vi.fn();
  const view = render(
    <QimenInputForm
      value={current}
      submitting={false}
      error={null}
      fieldErrors={{}}
      onChange={onChange}
      onSubmit={onSubmit}
      onReset={() => {}}
    />
  );
  return { view, onChange, onSubmit };
}

describe('奇门输入表单零 AI 改造与校验（工单 03）', () => {
  it('不再渲染「日家奇门」「语言风格」「分析侧重」，高级排盘口径默认折叠、展开可切换起局法', () => {
    setup();
    expect(document.body.textContent).not.toContain('日家奇门');
    expect(document.body.textContent).not.toContain('语言风格');
    expect(document.body.textContent).not.toContain('分析侧重');

    // 折叠时显示默认说明，展开后出现起局法选择
    expect(screen.getByText('高级排盘口径（默认：拆补法）')).toBeTruthy();
    fireEvent.click(screen.getByText('高级排盘口径（默认：拆补法）'));
    expect(screen.getByText('拆补法（默认）')).toBeTruthy();
    expect(document.body.textContent).toContain('子初 23:00 换日');
  });

  it('展开高级口径后切换置闰法触发 onChange("juMethod", "zhirun")', async () => {
    const { onChange } = setup();
    fireEvent.click(screen.getByText('高级排盘口径（默认：拆补法）'));
    // Radix Select：打开下拉并点击选项
    const trigger = screen.getByLabelText('起局法');
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    const option = await screen.findByText('置闰法');
    fireEvent.click(option);
    expect(onChange).toHaveBeenCalledWith('juMethod', 'zhirun');
  });

  it('validateQimenForm 要求城市列表经纬度与 10 字以上描述', () => {
    const base = createDefaultQimenFormData();
    expect(validateQimenForm(base).location).toBeTruthy();

    // 手改地点名导致经纬度丢失
    const noLon = { ...base, location: { name: '成都', lat: null, lon: null }, description: '我想问工作的事情' };
    expect(validateQimenForm(noLon).location).toContain('城市列表');

    const valid = { ...base, location: { name: '成都', lat: 30.57, lon: 104.07, timezone: 'Asia/Shanghai' }, description: '我想问换工作这件事是否合适' };
    expect(validateQimenForm(valid)).toEqual({});
  });

  it('选定城市后时间预演展示与服务端一致的真太阳时日柱与时柱（23:00 换日）', () => {
    const { view } = setup({
      datetime: '2025-03-15T23:30',
      location: { name: '上海', lat: 31.23, lon: 120, timezone: 'Asia/Shanghai' },
    });
    const preview = screen.getByTestId('qimen-time-preview');
    // 2025-03-15 真太阳时 23:20 → 次日甲申日，甲子时
    expect(preview.textContent).toContain('甲申');
    expect(preview.textContent).toContain('甲子');
    expect(preview.textContent).toContain('23:00 换日');
    view.unmount();
  });
});
