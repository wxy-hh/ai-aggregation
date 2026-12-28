import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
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

describe('奇门表单徽章与城市回显（BUG-08 / BUG-10）', () => {
  it('单页表单不渲染「1/2」步骤徽章', () => {
    setup();
    expect(document.body.textContent).not.toContain('1/2');
  });

  it('同一城市候选在选中时文字不带 ml-6，切为未选中后带 ml-6', async () => {
    const { searchBirthplaces } = await import('@repo/shared');
    const pop = searchBirthplaces('东城区', { limit: 5, scope: 'china' }).find((p) => p.fullName === '北京市北京城区东城区')!;
    const base = createDefaultQimenFormData();
    const props = { submitting: false, error: null, fieldErrors: {}, onChange: vi.fn(), onSubmit: vi.fn(), onReset: () => {} };
    const { view } = setup({ location: { name: '北京 · 东城区', lat: pop.lat, lon: pop.lon, timezone: pop.timezone } });
    view.rerender(<QimenInputForm {...props} value={{ ...base, location: { name: '北京 · 东城区', lat: pop.lat, lon: pop.lon, timezone: pop.timezone } }} />);
    const trigger = screen.getAllByRole('combobox').find((b) => (b.textContent || '').includes('北京 · 东城区'))!;
    fireEvent.click(trigger);
    const findItem = () => within(screen.getByRole('dialog')).getAllByRole('button').find((btn) => btn.className.includes('min-h-[44px]'))!;
    expect(findItem().querySelector('span')!.className).not.toContain('ml-6');

    view.rerender(<QimenInputForm {...props} value={{ ...base, location: { name: '东城区', lat: pop.lat + 1, lon: pop.lon, timezone: pop.timezone } }} />);
    expect(findItem().querySelector('span')!.className).toContain('ml-6');
  });

  it('城市候选与回显使用「 · 」分隔地名，选中后不触发经纬度丢失提示', async () => {
    const { onChange } = setup();
    const cityTrigger = screen.getAllByRole('combobox').find((b) => (b.textContent || '').includes('搜索城市') || (b.getAttribute('aria-labelledby') || '').includes('location'))!;
    fireEvent.click(cityTrigger);
    const input = screen.getByPlaceholderText(/输入城市或地区名称/);
    fireEvent.change(input, { target: { value: '上城区' } });
    const item = await screen.findByText('杭州 · 上城区');
    fireEvent.click(item.closest('button')!);
    expect(onChange).toHaveBeenCalledWith('location', expect.objectContaining({
      name: '杭州 · 上城区',
      timezone: 'Asia/Shanghai',
    }));
    expect(document.body.textContent).not.toContain('浙江省杭州市上城区');
  });
});
