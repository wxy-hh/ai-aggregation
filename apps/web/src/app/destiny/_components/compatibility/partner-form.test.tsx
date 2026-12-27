import React, { useState } from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CompatibilityPartnerForm } from './partner-form';
import { createDefaultPartnerForm } from './constants';
import type { PartnerProfileForm, RelationType } from './types';

afterEach(cleanup);

function buildCompletePartner(overrides: Partial<PartnerProfileForm> = {}): PartnerProfileForm {
  return {
    ...createDefaultPartnerForm(),
    displayName: '小红',
    birthTime: { hour: '14', minute: '30' },
    location: { name: '浙江省杭州市', lat: 30.27, lon: 120.15, timezone: 'Asia/Shanghai' },
    locationSkipped: false,
    consentConfirmed: true,
    ...overrides,
  };
}

function renderForm(
  value: PartnerProfileForm,
  onSubmit = vi.fn(),
  onChange = vi.fn()
) {
  render(
    <CompatibilityPartnerForm
      selfSummary={{ name: '小明', birthText: '1993年10月1日 09:31', locationText: '上海' }}
      value={value}
      relationType={'romance' as RelationType}
      submitting={false}
      error={null}
      onRelationChange={vi.fn()}
      onChange={onChange}
      onBack={vi.fn()}
      onSubmit={onSubmit}
    />
  );
  const submitBtn = screen.getByRole('button', {
    name: /生成你们的八字合盘/,
  }) as HTMLButtonElement;
  return { submitBtn, onSubmit, onChange };
}

function setupControlled(initial: PartnerProfileForm) {
  const onSubmit = vi.fn();
  function Wrapper() {
    const [val, setVal] = useState(initial);
    return (
      <CompatibilityPartnerForm
        selfSummary={{ name: '小明', birthText: '1993年10月1日 09:31', locationText: '上海' }}
        value={val}
        relationType="romance"
        submitting={false}
        error={null}
        onRelationChange={vi.fn()}
        onChange={(patch) => setVal((prev) => ({ ...prev, ...patch }))}
        onBack={vi.fn()}
        onSubmit={onSubmit}
      />
    );
  }
  render(<Wrapper />);
  return { onSubmit };
}

describe('CompatibilityPartnerForm 双方出生时间与地点必填（US-3 / 工单 02）', () => {
  it('不再展示「改为不清楚出生时间」「暂不提供地点」与 amber 跳过提示', () => {
    renderForm(buildCompletePartner({ birthTime: null, location: null, consentConfirmed: true }));
    expect(screen.queryByText('改为不清楚出生时间')).not.toBeInTheDocument();
    expect(screen.queryByText('暂不提供地点')).not.toBeInTheDocument();
    expect(
      screen.queryByText('将不展示依赖时柱的细节，仍可生成基础关系解读。')
    ).not.toBeInTheDocument();
    expect(screen.getByText('出生时间（必填）')).toBeInTheDocument();
    expect(screen.getByText('出生地点（必填，从城市列表选定）')).toBeInTheDocument();
  });

  it('birthTime 为 null 时不静默写 12:00，显示未填提示且禁止提交；手动填写后仍缺地点不可提交', () => {
    const { submitBtn, onChange, onSubmit } = renderForm(
      buildCompletePartner({ birthTime: null, consentConfirmed: true })
    );
    expect(submitBtn).toBeDisabled();
    expect(onChange).not.toHaveBeenCalledWith(
      expect.objectContaining({ birthTime: { hour: '12', minute: '00' } })
    );
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('alert')[0]).toHaveTextContent(/出生时间/);

    const manualBtn = screen.getByText('手动填写出生时间').closest('button')!;
    fireEvent.click(manualBtn);
    expect(onChange).toHaveBeenCalledWith({
      birthTime: { hour: '', minute: '' },
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('F1 回归：地点与同意均已就绪时点击「手动填写出生时间」也不得自动填入 12:00，须显式选时后才可提交', () => {
    const { onSubmit } = setupControlled(buildCompletePartner({ birthTime: null }));
    const btn = screen.getByRole('button', { name: /生成你们的八字合盘/ });
    expect(btn).toBeDisabled();

    fireEvent.click(screen.getByText('手动填写出生时间').closest('button')!);
    // 展开空的时/分下拉框，按钮依然禁用
    expect(btn).toBeDisabled();
    expect(screen.getByText('选择小时')).toBeInTheDocument();
    expect(screen.getByText('选择分钟')).toBeInTheDocument();

    const hourEl = screen.getByText('选择小时').closest('select')!;
    const minuteEl = screen.getByText('选择分钟').closest('select')!;
    expect(hourEl.value).toBe('');
    expect(minuteEl.value).toBe('');

    fireEvent.change(hourEl, { target: { value: '14' } });
    expect(btn).toBeDisabled();
    fireEvent.change(minuteEl, { target: { value: '30' } });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('birthTime 的 hour 或 minute 为空字符串时不能提交并提示补全时间', () => {
    const { submitBtn } = renderForm(
      buildCompletePartner({ birthTime: { hour: '', minute: '30' }, consentConfirmed: true })
    );
    expect(submitBtn).toBeDisabled();
    expect(screen.getAllByRole('alert').some((el) => /出生时间/.test(el.textContent || ''))).toBe(
      true
    );
  });

  it('缺地点或缺经纬度时不能提交，提示从城市列表选定出生地点', () => {
    const { submitBtn: btnNoLoc } = renderForm(
      buildCompletePartner({ location: null, consentConfirmed: true })
    );
    expect(btnNoLoc).toBeDisabled();
    expect(screen.getAllByRole('alert').some((el) => /出生地点|城市列表/.test(el.textContent || ''))).toBe(
      true
    );
    cleanup();

    const { submitBtn: btnNullLat } = renderForm(
      buildCompletePartner({
        location: { name: '杭州', lat: null, lon: 120.15 },
        consentConfirmed: true,
      })
    );
    expect(btnNullLat).toBeDisabled();
  });

  it('城市已选定但改动搜索词未重新选定时不能提交并提示重新选定，重选后恢复', () => {
    const { onSubmit } = setupControlled(buildCompletePartner());
    const btn = screen.getByRole('button', { name: /生成你们的八字合盘/ });
    expect(btn).toBeEnabled();

    fireEvent.click(
      screen.getAllByRole('combobox').find((el) => el.tagName === 'BUTTON')!
    );
    const input = screen.getByPlaceholderText('输入城市或地区名称...');
    fireEvent.change(input, { target: { value: '北京' } });

    expect(btn).toBeDisabled();
    expect(screen.getAllByRole('alert').some((el) => /重新.*选定/.test(el.textContent || ''))).toBe(
      true
    );

    const candidates = screen
      .getAllByRole('button')
      .filter(
        (b) =>
          b.getAttribute('role') !== 'combobox' &&
          (b.textContent || '').includes('北京') &&
          (b.textContent || '').length < 40
      );
    expect(candidates.length).toBeGreaterThan(0);
    fireEvent.click(candidates[0]);

    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('未勾选同意时不能提交并提示勾选同意', () => {
    const { submitBtn } = renderForm(
      buildCompletePartner({ consentConfirmed: false })
    );
    expect(submitBtn).toBeDisabled();
    expect(screen.getAllByRole('alert').some((el) => /同意/.test(el.textContent || ''))).toBe(true);
  });

  it('资料完整且已同意时可以提交，且主要按钮热区不小于 44px', () => {
    const { submitBtn, onSubmit } = renderForm(buildCompletePartner());
    expect(submitBtn).toBeEnabled();
    expect(submitBtn.className).toMatch(/min-h-1[12]/);
    fireEvent.click(submitBtn);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('partner-form 默认值与日期字段补充断言', () => {
  it('createDefaultPartnerForm 默认值精确：非闰月、未跳过地点、未同意', () => {
    const def = createDefaultPartnerForm();
    expect(def.birthDate.isLeapMonth).toBe(false);
    expect(def.locationSkipped).toBe(false);
    expect(def.consentConfirmed).toBe(false);
    expect(def.birthTime).toBeNull();
  });

  it('任一日期字段缺失（month 缺而 year/day 在）都拦截提交并提示先选日期', () => {
    const { submitBtn } = renderForm(buildCompletePartner({ birthDate: { year: 1995, month: 0, day: 15 } as never }));
    expect(submitBtn).toBeDisabled();
    expect(screen.getAllByRole('alert').some((el) => el.textContent?.includes('请先选择 TA 的出生日期'))).toBe(true);

    cleanup();
    const onlyMonth = renderForm(buildCompletePartner({ birthDate: { year: 0, month: 6, day: 0 } as never }));
    expect(onlyMonth.submitBtn).toBeDisabled();
  });
});

describe('合盘特性开关常量断言', () => {
  it('BAZI_COMPATIBILITY_ENABLED 与 env 字符串严格判断一致', async () => {
    const { BAZI_COMPATIBILITY_ENABLED } = await import('./constants');
    expect(BAZI_COMPATIBILITY_ENABLED).toBe(process.env.NEXT_PUBLIC_BAZI_COMPATIBILITY_ENABLED !== 'false');
    expect(typeof BAZI_COMPATIBILITY_ENABLED).toBe('boolean');
  });
});
