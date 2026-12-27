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

describe('BaziInputForm 提交提示与无障碍关联', () => {
  it('按钮禁用时在下方说明缺什么，且 aria-describedby 指向该提示', () => {
    const { button } = setupForm({ name: '', location: { name: '', lat: null, lon: null } });
    expect(button).toBeDisabled();
    const hintId = button.getAttribute('aria-describedby');
    expect(hintId).toMatch(/submit-hint$/);
    expect(document.getElementById(hintId!)).toHaveTextContent('请填写姓名和出生地点后再开始测算');
  });

  it('只缺姓名 / 只缺地点 / 地点未点选，各自给出对应提示', () => {
    setupForm({ name: '   ' });
    expect(screen.getByText('请填写姓名后再开始测算')).toBeInTheDocument();
    cleanup();

    setupForm({ location: { name: '', lat: null, lon: null } }, false);
    expect(screen.getByText('请填写出生地点后再开始测算')).toBeInTheDocument();
    cleanup();

    setupForm({ location: { name: '北京市', lat: null, lon: null } });
    // 城市区的警示与提交提示是同一句话
    expect(screen.getAllByText('请从城市列表中点选一个城市，以获取经纬度用于真太阳时校准')).toHaveLength(2);
  });

  it('可提交时提示为空且按钮不挂 aria-describedby', () => {
    const { button } = setupForm();
    expect(button).toBeEnabled();
    expect(button.getAttribute('aria-describedby')).toBeNull();
  });

  it('姓名、年月日时分与城市触发器都有可访问名；两个表单同时挂载时 id 不重复', () => {
    render(
      <>
        <BaziInputForm
          value={createDefaultBaziFormData()}
          submitting={false}
          error={null}
          fieldErrors={{}}
          onChange={vi.fn()}
          onSubmit={vi.fn()}
          onReset={vi.fn()}
        />
        <BaziInputForm
          value={createDefaultBaziFormData()}
          submitting={false}
          error={null}
          fieldErrors={{}}
          onChange={vi.fn()}
          onSubmit={vi.fn()}
          onReset={vi.fn()}
        />
      </>
    );
    const names = screen.getAllByLabelText('姓名') as HTMLInputElement[];
    expect(names).toHaveLength(2);
    expect(new Set(names.map((el) => el.id)).size).toBe(2);
    for (const label of ['年', '月', '日', '时', '分', '城市或地区']) {
      expect(screen.getAllByLabelText(label)).toHaveLength(2);
    }
  });

  it('字段错误标 aria-invalid 并由 aria-describedby 指向错误文案', () => {
    render(
      <BaziInputForm
        value={{ ...createDefaultBaziFormData(), name: '张三' }}
        submitting={false}
        error={null}
        fieldErrors={{ name: '姓名有误' }}
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onReset={vi.fn()}
      />
    );
    const input = screen.getByLabelText('姓名');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(document.getElementById(input.getAttribute('aria-describedby')!)).toHaveTextContent('姓名有误');
  });

  it('城市搜索无结果时提示改用城市简称', () => {
    setupForm();
    fireEvent.click(screen.getByLabelText('城市或地区'));
    fireEvent.change(screen.getByPlaceholderText(/输入城市或地区名称/), { target: { value: '不存在的地方xyz' } });
    expect(screen.getByText('未找到匹配城市，试试输入城市简称（如「北京」「上海」）')).toBeInTheDocument();
  });
});

describe('BaziInputForm 步骤徽章开关（第③档 T3-4）', () => {
  it('默认渲染「1/2」徽章（八字保持原样）', () => {
    setupForm();
    expect(screen.getByText('1/2')).toHaveTextContent('1/2');
  });

  it('showStepBadge={false} 时不渲染「1/2」，出生时间说明包含「仅供参考」', () => {
    const base = createDefaultBaziFormData();
    render(
      <BaziInputForm
        value={{ ...base, name: '测试用户' }}
        submitting={false}
        error={null}
        fieldErrors={{}}
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onReset={vi.fn()}
        showStepBadge={false}
      />
    );
    expect(screen.queryByText('1/2')).not.toBeInTheDocument();
    expect(screen.getByText(/出生时间用于精准排盘/)).toHaveTextContent('仅供参考');
  });
});
