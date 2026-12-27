import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BaziInputForm } from './bazi-input-form';
import { createDefaultBaziFormData } from './bazi-mappers';
import type { BaziFormData } from './bazi-types';

afterEach(cleanup);

function setupForm(overrides: Partial<BaziFormData> = {}, requireExactLocation = true) {
  const base = createDefaultBaziFormData();
  const value: BaziFormData = {
    ...base,
    name: '测试用户',
    location: { name: '北京市', lat: 39.9042, lon: 116.4074, timezone: 'Asia/Shanghai' },
    ...overrides,
  };
  const onChange = vi.fn();
  const onSubmit = vi.fn();
  const utils = render(
    <BaziInputForm
      value={value}
      submitting={false}
      error={null}
      fieldErrors={{}}
      onChange={onChange}
      onSubmit={onSubmit}
      onReset={vi.fn()}
      requireExactLocation={requireExactLocation}
    />
  );
  const button = screen.getByRole('button', { name: /开始测算|测算中/ }) as HTMLButtonElement;
  return { ...utils, button, onChange, onSubmit, value };
}

describe('BaziInputForm 出生地必须从列表选定（US-6 / 工单 02）', () => {
  it('已选定带经纬度的城市时可以提交', () => {
    const { button, onSubmit } = setupForm();
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('缺经纬度时不能提交，并看到明确提示', () => {
    const { button } = setupForm({
      location: { name: '北京市', lat: null, lon: null },
    });
    expect(button).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/城市列表/);
    expect(screen.getByRole('alert')).toHaveTextContent(/经纬度|重新选定/);
  });

  it('选定城市后又改动搜索框未重新选定时，阻止提交并提示；重新选定后恢复', () => {
    // 用受控组件模拟父组件同步 location
    function Wrapper() {
      const [val, setVal] = React.useState<BaziFormData>(() =>
        setupInitial()
      );
      return (
        <BaziInputForm
          value={val}
          submitting={false}
          error={null}
          fieldErrors={{}}
          onChange={(key, next) => setVal((prev) => ({ ...prev, [key]: next }))}
          onSubmit={vi.fn()}
          onReset={vi.fn()}
          requireExactLocation
        />
      );
    }
    function setupInitial(): BaziFormData {
      return {
        ...createDefaultBaziFormData(),
        name: '测试用户',
        location: { name: '北京市', lat: 39.9042, lon: 116.4074, timezone: 'Asia/Shanghai' },
      };
    }

    render(<Wrapper />);
    const btn = screen.getByRole('button', { name: /开始测算/ }) as HTMLButtonElement;
    expect(btn).toBeEnabled();

    // 打开城市弹窗并改动搜索框（不点选候选）
    fireEvent.click(screen.getAllByRole('combobox').find((b) => (b.textContent || '').includes('北京') || (b.textContent || '').includes('搜索城市'))!);
    const input = screen.getByPlaceholderText(/输入城市或地区名称/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '上海市区' } });

    expect(btn).toBeDisabled();
    expect(screen.getByRole('alert')).toBeInTheDocument();

    // 关闭弹窗（点击外部/触发器）再重开，未重新选定时仍不能提交
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(btn).toBeDisabled();

    // 重新打开并选定城市列表里的项
    fireEvent.click(screen.getAllByRole('combobox').find((b) => b.getAttribute('aria-haspopup') === 'dialog' || (b.textContent || '').includes('北京'))!);
    const nextInput = screen.getByPlaceholderText(/输入城市或地区名称/) as HTMLInputElement;
    fireEvent.change(nextInput, { target: { value: '北京' } });
    // 点击第一个候选按钮（含「北京」且非触发器）
    const candidates = screen.getAllByRole('button').filter((b) =>
      (b.textContent || '').includes('北京') && b.getAttribute('role') !== 'combobox' && (b.textContent || '').length < 40
    );
    expect(candidates.length).toBeGreaterThan(0);
    fireEvent.click(candidates[0]);

    expect(screen.getByRole('button', { name: /开始测算/ })).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('反向：未开启 requireExactLocation（紫微表单复用）时不因缺经纬度禁用提交', () => {
    const { button } = setupForm(
      { location: { name: '北京市', lat: null, lon: null } },
      false
    );
    expect(button).toBeEnabled();
  });

  it('省略 requireExactLocation prop（如紫微表单）时默认 false：缺经纬度也可提交；姓名纯空格时不可提交', () => {
    const base = createDefaultBaziFormData();
    const { rerender } = render(
      <BaziInputForm
        value={{ ...base, name: '张三', location: { name: '自定义地点', lat: null, lon: null } }}
        submitting={false}
        error={null}
        fieldErrors={{}}
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onReset={vi.fn()}
      />
    );
    expect((screen.getByRole('button', { name: '开始测算' }) as HTMLButtonElement).disabled).toBe(false);

    rerender(
      <BaziInputForm
        value={{ ...base, name: '   ', location: { name: '北京市', lat: 39.9, lon: 116.4 } }}
        submitting={false}
        error={null}
        fieldErrors={{}}
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onReset={vi.fn()}
        requireExactLocation
      />
    );
    expect((screen.getByRole('button', { name: '开始测算' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('表单文案符合首屏零 AI 口径：不出现「AI 将生成」或「AI 命理推算」', () => {
    render(
      <BaziInputForm
        value={createDefaultBaziFormData()}
        submitting={false}
        error={null}
        fieldErrors={{}}
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onReset={vi.fn()}
      />
    );
    expect(document.body.textContent).not.toContain('AI 将生成');
    expect(document.body.textContent).not.toContain('AI 命理推算');
    expect(document.body.textContent).toContain('系统将为你生成完整命理解读');
  });

});
