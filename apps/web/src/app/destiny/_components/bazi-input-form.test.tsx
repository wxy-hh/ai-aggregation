import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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

describe('BaziInputForm 右上角「本地免费排盘」徽章（取代原 1/2 假步骤开关）', () => {
  it('单页表单无论 showStepBadge 为何值均不再渲染「1/2」假徽章，显式 showStepBadge={true} 渲染「本地免费排盘」', () => {
    setupForm();
    expect(screen.queryByText('1/2')).not.toBeInTheDocument();
    cleanup();
    const base = createDefaultBaziFormData();
    render(
      <BaziInputForm
        value={base}
        submitting={false}
        error={null}
        fieldErrors={{}}
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onReset={vi.fn()}
        showStepBadge={true}
      />
    );
    expect(screen.queryByText('1/2')).toBeNull();
    expect(screen.getByTestId('bazi-local-badge')).toHaveTextContent('本地免费排盘');
  });

  it('showStepBadge={false} 时不渲染右上角徽章、绝不渲染「1/2」，出生时间说明包含「仅供参考」', () => {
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

describe('农历闰月开关还原与城市回显（BUG-01 / BUG-10）', () => {
  function LunarWrapper({ initialMonth = 1 }: { initialMonth?: number }) {
    const [val, setVal] = React.useState<BaziFormData>(() => ({
      ...createDefaultBaziFormData(),
      name: '测试用户',
      calendarType: 'lunar',
      birthDate: { year: 2001, month: initialMonth, day: 1, isLeapMonth: false },
      location: { name: '北京 · 东城区', lat: 39.928, lon: 116.416, timezone: 'Asia/Shanghai' },
    }));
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

  it('1月打开闰月切到闰四月（month=4），关闭开关还原为1月；开关文案为「闰四月」', () => {
    render(<LunarWrapper initialMonth={1} />);
    expect(screen.getByText('闰四月')).toBeInTheDocument();
    const sw = screen.getByRole('switch');
    // 开关 id 唯一不重复
    expect(sw.id).not.toBe('leap-month');
    expect(sw).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(sw);
    expect(sw).toHaveAttribute('aria-checked', 'true');
    const monthTrigger = document.querySelector('button[aria-labelledby$="month-label"]') as HTMLElement;
    expect(monthTrigger.textContent).toContain('4月');

    fireEvent.click(sw);
    expect(sw).toHaveAttribute('aria-checked', 'false');
    expect(monthTrigger.textContent).toContain('1月');
  });

  it('开关关闭状态下用户手动选其他月份（非闰月），关闭开关不篡改月份', () => {
    render(<LunarWrapper initialMonth={3} />);
    const monthTrigger = document.querySelector('button[aria-labelledby$="month-label"]') as HTMLElement;
    expect(monthTrigger.textContent).toContain('3月');
    const sw = screen.getByRole('switch');
    expect(sw).toHaveAttribute('aria-checked', 'false');
    // 未开启闰月时触发一次关闭（模拟重复关闭）不应改变已选 3 月
    fireEvent.click(sw); // 开 -> 4月
    expect(monthTrigger.textContent).toContain('4月');
    fireEvent.click(sw); // 关 -> 3月
    expect(monthTrigger.textContent).toContain('3月');
  });

  it('同一城市候选在选中时文字不带 ml-6，切为未选中后带 ml-6', async () => {
    const { searchBirthplaces } = await import('@repo/shared');
    const pop = searchBirthplaces('东城区', { limit: 5, scope: 'china' }).find((p) => p.fullName === '北京市北京城区东城区')!;
    const base = createDefaultBaziFormData();
    const props = { submitting: false, error: null, fieldErrors: {}, onChange: vi.fn(), onSubmit: vi.fn(), onReset: vi.fn() };
    const { rerender } = render(<BaziInputForm {...props} value={{ ...base, name: '测', location: { name: '北京 · 东城区', lat: pop.lat, lon: pop.lon, timezone: pop.timezone } }} />);
    fireEvent.click(screen.getByLabelText('城市或地区'));
    const findItem = () => within(screen.getByRole('dialog')).getAllByRole('button').find((btn) => btn.className.includes('min-h-11'))!;
    expect(findItem().querySelector('span')!.className).not.toContain('ml-6');

    rerender(<BaziInputForm {...props} value={{ ...base, name: '测', location: { name: '', lat: null, lon: null } }} />);
    expect(findItem().querySelector('span')!.className).toContain('ml-6');
  });

  it('城市候选与选中回显使用带分隔的地名（北京 · 东城区），且选中后提交按钮可用不误报地点改动', async () => {
    render(<LunarWrapper />);
    const cityTrigger = screen.getByLabelText('城市或地区');
    expect(cityTrigger.textContent).toContain('北京 · 东城区');

    fireEvent.click(cityTrigger);
    const input = screen.getByPlaceholderText(/输入城市或地区名称/);
    fireEvent.change(input, { target: { value: '东城区' } });
    const candidate = (await screen.findAllByText('东城区')).map((el) => el.closest('button')).find((b) => b && b.querySelector('[data-city-primary]'))!;
    fireEvent.click(candidate.closest('button')!);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect((screen.getByRole('button', { name: /开始测算/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByLabelText('城市或地区').textContent).toContain('北京 · 东城区');
    expect(document.body.textContent).not.toContain('北京市北京城区东城区');
  });
});

describe('八字表单外壳去裁切/去套娃与移动端吸底提交（US-3）', () => {
  it('全 DOM 仅一套提交按钮，面板无 backdrop-blur 玻璃套娃，按钮容器为移动端吸底+桌面流内复位', () => {
    const { container, unmount } = render(
      <BaziInputForm
        value={{
          name: '张三',
          gender: 'male',
          calendarType: 'solar',
          isLeapMonth: false,
          birthDate: { year: '2001', month: '4', day: '1' },
          birthTime: { hour: '12', minute: '00', isDstStandard: false },
          location: { name: '北京 · 东城区', lat: 39.92, lon: 116.41, timezone: 'Asia/Shanghai' },
        } as never}
        submitting={false}
        error={null}
        fieldErrors={{}}
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onReset={vi.fn()}
      />
    );
    const submitBtns = Array.from(container.querySelectorAll('button')).filter((b) => (b.textContent || '').trim() === '开始测算');
    expect(submitBtns).toHaveLength(1);
    const bar = submitBtns[0].parentElement!;
    expect(bar.getAttribute('data-testid')).toBe('bazi-action-bar');
    expect(bar.className).toContain('fixed');
    expect(bar.className).toContain('lg:static');
    expect(bar.className).toContain('bottom-[calc(5.5rem+env(safe-area-inset-bottom))]');

    const sections = Array.from(container.querySelectorAll('section'));
    expect(sections.length).toBeGreaterThan(0);
    for (const sec of sections) {
      expect(sec.className).not.toContain('backdrop-blur');
    }
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).not.toContain('overflow-hidden');
    unmount();
  });
});

describe('表单角标与闰月防误碰说明（C-1 / B-U5 / Z-U5）', () => {
  it('默认显示「本地免费排盘」徽章，不再出现「1/2」假步骤徽章', () => {
    render(<BaziInputForm value={createDefaultBaziFormData()} submitting={false} error={null} fieldErrors={{}} onChange={vi.fn()} onSubmit={vi.fn()} onReset={vi.fn()} />);
    expect(screen.getByTestId('bazi-local-badge')).toHaveTextContent('本地免费排盘');
    expect(screen.queryByText('1/2')).toBeNull();
  });

  it('闰月开关旁提供可点击的「?」说明按钮（热区 ≥44px），点击显示「仅农历含闰月的年份需要勾选」', () => {
    // 2023 年农历二月后确有闰二月，开关会出现
    setupForm({ calendarType: 'lunar', birthDate: { year: 2023, month: 2, day: 15, hour: 10, minute: 0 } as BaziFormData['birthDate'] });
    const hintBtn = screen.queryByRole('button', { name: '闰月勾选说明' });
    expect(hintBtn).not.toBeNull();
    expect(hintBtn!.className).toContain('min-h-11');
    fireEvent.click(hintBtn!);
    expect(document.body.textContent).toContain('仅农历含闰月的年份需要勾选');
  });
});

describe('城市候选下拉左右双列排版（B-U4）', () => {
  it('候选列表主段末级区名居左加粗，上级城市居右浅灰小字（主段「东城区」、次段「北京」）', () => {
    setupForm({ location: { name: '北京 · 东城区', lat: 39.928, lon: 116.416, timezone: 'Asia/Shanghai' } });
    fireEvent.click(screen.getByLabelText('城市或地区'));
    // 打开城市 Popover 并输入东城区关键词
    const input = screen.getByPlaceholderText(/输入城市或地区名称/) || document.querySelector('input[placeholder*="城市"]');
    fireEvent.click(input);
    fireEvent.change(input, { target: { value: '北京市东城区' } });
    const matches = screen.getAllByText('东城区').map((el) => el.closest('button')).filter(Boolean) as HTMLElement[];
    const match = matches.find((m) => m.querySelector('[data-city-primary]')) || matches[0];
    expect(match).toBeTruthy();
    const primary = match!.querySelector('[data-city-primary]') as HTMLElement;
    const secondary = match!.querySelector('[data-city-secondary]') as HTMLElement;
    expect(primary?.textContent).toBe('东城区');
    expect(secondary?.textContent).toBe('北京');
    expect(secondary.className).toContain('text-xs');
  });
});
