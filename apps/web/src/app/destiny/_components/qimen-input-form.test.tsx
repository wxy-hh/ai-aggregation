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
    const items = (await screen.findAllByText('上城区')).map((el) => el.closest('button')).filter((b): b is HTMLButtonElement => Boolean(b && b.querySelector('[data-city-primary]')));
    expect(items.length).toBeGreaterThan(0);
    fireEvent.click(items[0]);
    expect(onChange).toHaveBeenCalledWith('location', expect.objectContaining({
      name: '杭州 · 上城区',
      timezone: 'Asia/Shanghai',
    }));
    expect(document.body.textContent).not.toContain('浙江省杭州市上城区');
  });
});

describe('奇门表单 BUG-11 校验错误分层与自动滚聚（US-1 / US-2 / US-3）', () => {
  it('城市触发按钮带稳定 id，本地校验错误不依赖全局参数红条', () => {
    const view = render(
      <QimenInputForm
        value={{ ...createDefaultQimenFormData(), location: { name: '成都', lat: 30.57, lon: 104.07, timezone: 'Asia/Shanghai' }, description: '只有三个字' }}
        submitting={false}
        error={null}
        fieldErrors={{ location: '请从城市列表选择起局地点', description: '问题描述至少 10 个字' }}
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onReset={vi.fn()}
      />
    );
    expect(document.getElementById('qimen-location-trigger')).not.toBeNull();
    expect(document.body.textContent).not.toContain('参数错误：请先完善表单信息后再开始分析');
    expect(document.body.textContent).toContain('问题描述至少 10 个字');
    // 奇门表单只有一套提交按钮，且外层容器具备 <lg 吸底与 lg: 复位类
    const submitBtns = Array.from(document.querySelectorAll('button')).filter((b) => (b.textContent || '').trim() === '开始演化分析');
    expect(submitBtns).toHaveLength(1);
    const actionBar = submitBtns[0].closest('[data-testid="qimen-action-bar"]') || submitBtns[0].parentElement!;
    expect(actionBar.className).toContain('fixed');
    expect(actionBar.className).toContain('lg:static');
    view.unmount();
  });

  it('本地字段校验失败只写 fieldErrors、不发请求、不写全局 error 并聚焦首个出错字段', async () => {
    const { QimenWorkspace } = await import('./qimen-workspace');
    const { useDestinyWorkspaceStore } = await import('@/stores/destiny-workspace-store');
    const { qimenSession } = await import('@/lib/destiny/qimen-session');
    const { waitFor } = await import('@testing-library/react');

    const startSpy = vi.spyOn(qimenSession, 'start').mockResolvedValue();
    useDestinyWorkspaceStore.getState().resetWorkspace('qimen');
    useDestinyWorkspaceStore.getState().setWorkspaceState('qimen', {
      formData: { ...createDefaultQimenFormData(), description: '短' },
      error: '上一次服务端错误残留',
      errorKind: 'unknown',
    });

    const view = render(<QimenWorkspace isActive={true} />);
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView');
    fireEvent.click(screen.getByRole('button', { name: '开始演化分析' }));

    await waitFor(() => {
      const st = useDestinyWorkspaceStore.getState().qimen;
      expect(st.fieldErrors.location).toBeTruthy();
      expect(st.fieldErrors.description).toBe('问题描述至少 10 个字');
    });
    const st = useDestinyWorkspaceStore.getState().qimen;
    expect(startSpy).not.toHaveBeenCalled();
    expect(st.error).toBeNull();
    expect(st.errorKind).toBeNull();
    expect(screen.queryByText('参数错误：请先完善表单信息后再开始分析')).toBeNull();
    expect(document.body.textContent).not.toContain('上一次服务端错误残留');

    await waitFor(() => {
      const locBtn = document.getElementById('qimen-location-trigger');
      expect(document.activeElement).toBe(locBtn);
    });
    expect(scrollSpy).toHaveBeenCalled();

    scrollSpy.mockRestore();
    startSpy.mockRestore();
    view.unmount();
    useDestinyWorkspaceStore.getState().resetWorkspace('qimen');
  });

  it('结果态触发本地校验失败时切回表单、不显示「分析失败」卡并聚焦错误字段', async () => {
    const { QimenWorkspace } = await import('./qimen-workspace');
    const { useDestinyWorkspaceStore } = await import('@/stores/destiny-workspace-store');
    const { qimenSession } = await import('@/lib/destiny/qimen-session');
    const { waitFor } = await import('@testing-library/react');

    const startSpy = vi.spyOn(qimenSession, 'start').mockResolvedValue();
    useDestinyWorkspaceStore.getState().resetWorkspace('qimen');
    useDestinyWorkspaceStore.setState((s) => ({
      qimen: {
        ...s.qimen,
        step: 'result',
        lastView: 'result',
        hasResult: false,
        baseResult: null,
        error: '上一次起局失败',
        errorKind: 'unknown',
        formData: { ...createDefaultQimenFormData(), description: '短' },
      },
    }));

    const view = render(<QimenWorkspace isActive={false} />);
    // 结果层直接挂载「重试分析」或在结果态触发 submit；此处模拟无 baseResult 结果态的「重试分析」按钮
    const retryBtn = screen.getByRole('button', { name: '重试分析' });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(useDestinyWorkspaceStore.getState().qimen.step).toBe('form');
    });
    const st = useDestinyWorkspaceStore.getState().qimen;
    expect(st.error).toBeNull();
    expect(startSpy).not.toHaveBeenCalled();
    expect(screen.queryByText('分析失败')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(document.getElementById('qimen-location-trigger'));
    });

    startSpy.mockRestore();
    view.unmount();
    useDestinyWorkspaceStore.getState().resetWorkspace('qimen');
  });

  it('正态反例：表单参数齐全时本地校验放行，正常调用 qimenSession.start 并进入推演', async () => {
    const { QimenWorkspace } = await import('./qimen-workspace');
    const { useDestinyWorkspaceStore } = await import('@/stores/destiny-workspace-store');
    const { qimenSession } = await import('@/lib/destiny/qimen-session');

    const startSpy = vi.spyOn(qimenSession, 'start').mockResolvedValue();
    useDestinyWorkspaceStore.getState().resetWorkspace('qimen');
    useDestinyWorkspaceStore.getState().setWorkspaceState('qimen', {
      formData: {
        ...createDefaultQimenFormData(),
        location: { name: '杭州 · 上城区', lat: 30.24, lon: 120.17, timezone: 'Asia/Shanghai' },
        description: '我明年春节后准备跳槽到新消费品牌做负责人，想评估合适的推进时机和谈判边界。',
      },
      error: null,
      fieldErrors: {},
    });

    const view = render(<QimenWorkspace isActive={true} />);
    fireEvent.click(screen.getByRole('button', { name: '开始演化分析' }));

    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(useDestinyWorkspaceStore.getState().qimen.fieldErrors).toEqual({});

    startSpy.mockRestore();
    view.unmount();
    useDestinyWorkspaceStore.getState().resetWorkspace('qimen');
  });
});

it('地点已选时不加未选提示色，未选时加 text-slate-500；空值使用 || 与 ?? 不混同（空串 firstKey 兜底）', () => {
  const { container, unmount } = render(
    <QimenInputForm
      value={{ ...createDefaultQimenFormData(), location: { name: '', lat: null, lon: null } }}
      submitting={false} error={null} fieldErrors={{}} onChange={vi.fn()} onSubmit={vi.fn()} onReset={vi.fn()}
    />
  );
  const trig = container.querySelector('#qimen-location-trigger') as HTMLElement;
  expect(trig.className).toContain('text-slate-500');
  expect(trig.className).not.toContain('dark:text-slate-500');
  unmount();
});

it('已在 form 步且重复触发校验失败时仍重新定位首错字段；prefer-reduced-motion 时滚动 behavior=auto', async () => {
  const { QimenWorkspace } = await import('./qimen-workspace');
  const { useDestinyWorkspaceStore } = await import('@/stores/destiny-workspace-store');
  const { waitFor } = await import('@testing-library/react');
  useDestinyWorkspaceStore.getState().resetWorkspace('qimen');
  const origMatchMedia = window.matchMedia;
  window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView');
  const view = render(<QimenWorkspace isActive={false} />);

  fireEvent.click(screen.getByRole('button', { name: '开始演化分析' }));
  await waitFor(() => expect(scrollSpy).toHaveBeenCalled());
  expect(scrollSpy.mock.calls[0][0]).toEqual({ block: 'center', behavior: 'auto' });
  scrollSpy.mockClear();

  // 第二次点击同一份错误表单：ref 已被清空但 fieldErrors 对象换新生成也会触发；且 step 已是 form
  fireEvent.click(screen.getByRole('button', { name: '开始演化分析' }));
  await waitFor(() => expect(scrollSpy).toHaveBeenCalled());
  expect(document.activeElement).toBe(document.getElementById('qimen-location-trigger'));

  scrollSpy.mockRestore();
  window.matchMedia = origMatchMedia;
  view.unmount();
  useDestinyWorkspaceStore.getState().resetWorkspace('qimen');
});

it('QimenWorkspace 表单滚动层在 <lg 带 transform-none 且外壳无 backdrop-blur 劫持，避免 fixed 吸底失效（US-3）', async () => {
  const { QimenWorkspace } = await import('./qimen-workspace');
  const { useDestinyWorkspaceStore } = await import('@/stores/destiny-workspace-store');
  useDestinyWorkspaceStore.getState().resetWorkspace('qimen');
  const { container, unmount } = render(<QimenWorkspace isActive={false} />);
  const formScrollLayer = container.querySelector('[data-testid="qimen-form-scroll"]') as HTMLElement;
  expect(formScrollLayer).not.toBeNull();
  expect(formScrollLayer.className).toContain('max-lg:transform-none');
  const shell = container.querySelector('.rounded-\\[32px\\]') as HTMLElement;
  expect(shell.className).toContain('max-lg:[backdrop-filter:none]');
  unmount();
  useDestinyWorkspaceStore.getState().resetWorkspace('qimen');
});


it('QimenWorkspace 隐藏层 inert 正反双态：表单步表单层不带 inert、结果层带 inert；结果步反之（消 !== 变异）', async () => {
  const { QimenWorkspace } = await import('./qimen-workspace');
  const { useDestinyWorkspaceStore } = await import('@/stores/destiny-workspace-store');
  const { act } = await import('@testing-library/react');
  act(() => { useDestinyWorkspaceStore.setState((s) => ({ qimen: { ...s.qimen, step: 'form' } })); });
  const { container, unmount } = render(<QimenWorkspace isActive={true} />);
  const formLayer = container.querySelector('[data-testid="qimen-form-scroll"]') as HTMLElement;
  expect(formLayer.getAttribute('aria-hidden')).toBe('false');
  expect(formLayer.hasAttribute('inert')).toBe(false);

  // 结果层：同父下另一个带 aria-hidden="true" 的兄弟滚动层
  const parent = formLayer.parentElement!;
  const resultLayer = Array.from(parent.children).find(
    (el) => el !== formLayer && el.getAttribute('aria-hidden') === 'true'
  ) as HTMLElement;
  expect(resultLayer).toBeTruthy();
  expect(resultLayer.hasAttribute('inert')).toBe(true);

  act(() => { useDestinyWorkspaceStore.setState((s) => ({ qimen: { ...s.qimen, step: 'result' } })); });
  expect(formLayer.getAttribute('aria-hidden')).toBe('true');
  expect(formLayer.hasAttribute('inert')).toBe(true);
  expect(resultLayer.getAttribute('aria-hidden')).toBe('false');
  expect(resultLayer.hasAttribute('inert')).toBe(false);

  act(() => { useDestinyWorkspaceStore.getState().resetWorkspace('qimen'); });
  unmount();
});
