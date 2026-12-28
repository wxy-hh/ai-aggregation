import React from 'react';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, act } from '@testing-library/react';
import { BaziInputForm } from './bazi-input-form';
import { CompatibilityPartnerForm } from './compatibility/partner-form';
import { createDefaultBaziFormData } from './bazi-mappers';
import { createDefaultPartnerForm } from './compatibility/constants';
import { ZiweiChartHeader } from './ziwei-chart-header';
import { useCompatibilityFlow } from './compatibility/hooks/use-compatibility-flow';
import type { ZiweiChartData } from '@repo/shared';

const mocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
  addItem: vi.fn(),
  getItemById: vi.fn(() => undefined),
  updateItem: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ authFetch: mocks.authFetch }));
vi.mock('@/stores/history-store', () => ({
  useHistoryStore: { getState: () => ({ addItem: mocks.addItem, updateItem: mocks.updateItem, getItemById: mocks.getItemById }) },
}));
vi.mock('@/lib/utils/history-helpers', () => ({ createDestinyHistoryItem: vi.fn((t: string, form: unknown) => ({ type: 'destiny', form })) }));

afterEach(cleanup);

describe('F3：八字表单农历日期先转公历再判定夏令时开关', () => {
  it('农历 1988 年三月初十（公历 1988-04-25，夏令时内）显示开关；农历 1988 年正月初十（公历 2-26，非夏令时）隐藏', () => {
    const base = createDefaultBaziFormData();
    const props = {
      submitting: false,
      error: null,
      fieldErrors: {},
      onChange: vi.fn(),
      onSubmit: vi.fn(),
      onReset: vi.fn(),
    };
    const { container, rerender } = render(
      <BaziInputForm
        {...props}
        value={{ ...base, calendarType: 'lunar', birthDate: { year: 1988, month: 3, day: 10 } }}
      />
    );
    expect(container.querySelector('[data-testid="dst-switch"]')).not.toBeNull();

    rerender(
      <BaziInputForm
        {...props}
        value={{ ...base, calendarType: 'lunar', birthDate: { year: 1988, month: 1, day: 10 } }}
      />
    );
    expect(container.querySelector('[data-testid="dst-switch"]')).toBeNull();

    // 非法农历日期（不存在的闰月）回退原日期不抛错
    expect(() =>
      rerender(
        <BaziInputForm
          {...props}
          value={{ ...base, calendarType: 'lunar', birthDate: { year: 2024, month: 2, day: 10, isLeapMonth: true } }}
        />
      )
    ).not.toThrow();
  });

  it('从 2023 闰二月切换到无闰月的 2024 年时清除 isLeapMonth', () => {
    const onChange = vi.fn();
    const base = createDefaultBaziFormData();
    render(
      <BaziInputForm
        submitting={false}
        error={null}
        fieldErrors={{}}
        onChange={onChange}
        onSubmit={vi.fn()}
        onReset={vi.fn()}
        value={{ ...base, calendarType: 'lunar', birthDate: { year: 2025, month: 6, day: 10, isLeapMonth: true } }}
      />
    );
    // 年份下拉是生日区域第一个 Radix combobox
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    const triggers = document.querySelectorAll('button[role="combobox"]');
    const yearTrigger = Array.from(triggers).find((b) => (b.textContent || '').includes('2025年')) as HTMLElement;
    expect(yearTrigger).toBeTruthy();
    fireEvent.pointerDown(yearTrigger, { button: 0 });
    fireEvent.click(yearTrigger);
    return screen.findByRole('option', { name: '2024年' }).then((opt) => {
      fireEvent.click(opt);
      expect(onChange).toHaveBeenCalledWith(
        'birthDate',
        expect.objectContaining({ year: 2024, isLeapMonth: false })
      );
    });
  });
});

describe('F4：合盘对方表单农历先转公历再判定夏令时开关', () => {
  it('农历 1988 年三月初十显示开关（idSuffix=partner）', () => {
    const base = createDefaultPartnerForm();
    const { container } = render(
      <CompatibilityPartnerForm
        selfSummary={{ name: '我', birthText: '1990-01-01' }}
        value={{
          ...base,
          calendarType: 'lunar',
          birthDate: { year: 1988, month: 3, day: 10 },
          birthTime: { hour: '12', minute: '00' },
        }}
        relationType="romance"
        onRelationChange={() => {}}
        onChange={() => {}}
        onBack={() => {}}
        onSubmit={() => {}}
      />
    );
    const dst = container.querySelector('[data-testid="dst-switch"]');
    expect(dst).not.toBeNull();
    expect(dst?.querySelector('#dst-switch-partner')).not.toBeNull();
  });
});

describe('F2：合盘提交 payload 透传伴侣 timezone', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getItemById.mockReturnValue(undefined);
  });

  it('香港伴侣的 timezone 随 partner.location 一起提交', async () => {
    const reportJson = { id: 'r1', relationType: 'romance', partnerDisplayName: '阿香', views: { romance: { oneLiner: '好' } } };
    mocks.authFetch.mockResolvedValue(
      new Response(JSON.stringify(reportJson), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );

    type FlowArgs = Parameters<ReturnType<typeof useCompatibilityFlow>['generate']>[0];
    let captured: { generate: (args: FlowArgs) => Promise<void> } | null = null;
    function Capture() {
      captured = useCompatibilityFlow();
      return null;
    }
    render(<Capture />);
    const partner = {
      ...createDefaultPartnerForm(),
      birthTime: { hour: '12', minute: '00' },
      location: { name: '香港特别行政区东区', lat: 22.28, lon: 114.23, timezone: 'Asia/Hong_Kong' },
      consentConfirmed: true,
    };
    await act(async () => {
      await captured!.generate({
        selfForm: createDefaultBaziFormData(),
        partnerForm: partner,
        relationType: 'romance',
        onReport: () => {},
        onError: (m) => { throw new Error(m); },
      });
    });
    expect(mocks.authFetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse((mocks.authFetch.mock.calls[0][1] as { body: string }).body);
    expect(body.partner.location.timezone).toBe('Asia/Hong_Kong');
  });
});

describe('F5：紫微头部修正说明 chip 准确反映扣减情况', () => {
  const chart = { zodiac: '龙', lunarDate: '五月初二', chineseDate: '戊辰 戊午 丁巳 丙午', time: '午时', timeRange: '11:00-13:00', sign: '巨蟹', sihua: { lu: '贪狼', quan: '太阴', ke: '右弼', ji: '天机' }, fiveElementsClass: '木三局', palaces: [] } as unknown as ZiweiChartData;

  it('关闭夏令时时显示未扣减，不误报已扣减；扣减时显示具体分钟数与真太阳时', () => {
    const { rerender } = render(
      <ZiweiChartHeader
        chart={{ ...chart, solarCorrection: '已关闭夏令时扣减，按所填标准时间排盘；已进行真太阳时修正：经度修正向前回拨 1.0 分钟' }}
        name="测试" gender="male"
      />
    );
    const el1 = screen.getByTestId('time-correction-summary').textContent || '';
    expect(el1).not.toContain('已扣减夏令时');
    expect(el1).toContain('未扣夏令时');

    rerender(
      <ZiweiChartHeader
        chart={{ ...chart, solarCorrection: '已按夏令时扣减 60 分钟（7月1日 11:00）；已进行真太阳时修正：经度修正向前回拨 1.0 分钟' }}
        name="测试" gender="male"
      />
    );
    const el2 = screen.getByTestId('time-correction-summary').textContent || '';
    expect(el2).toContain('60');
    expect(el2).toContain('已校正真太阳时');

    rerender(
      <ZiweiChartHeader
        chart={{ ...chart, solarCorrection: '已按夏令时扣减 60 分钟（7月1日 11:00）' }}
        name="测试" gender="male"
      />
    );
    const el3 = screen.getByTestId('time-correction-summary').textContent || '';
    expect(el3).toBe('已扣减夏令时 60 分钟');
  });
});

describe('F3 补充：闰月保留与清除的精确分支', () => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};

  async function pickYear(initial: { calendarType: 'lunar' | 'solar'; month: number; isLeapMonth: boolean }, targetYear: number) {
    const onChange = vi.fn();
    const base = createDefaultBaziFormData();
    render(
      <BaziInputForm
        submitting={false} error={null} fieldErrors={{}}
        onChange={onChange} onSubmit={vi.fn()} onReset={vi.fn()}
        value={{ ...base, calendarType: initial.calendarType, birthDate: { ...base.birthDate, year: 2025, month: initial.month, isLeapMonth: initial.isLeapMonth } }}
      />
    );
    const yearTrigger = Array.from(document.querySelectorAll('button[role="combobox"]')).find((b) => (b.textContent || '').includes('2025年')) as HTMLElement;
    fireEvent.click(yearTrigger);
    const opt = await screen.findByRole('option', { name: `${targetYear}年` });
    fireEvent.click(opt);
    return onChange.mock.calls.at(-1);
  }

  it('2025 闰六月切到同为闰六月的 2017 年时保留闰月', async () => {
    const last = await pickYear({ calendarType: 'lunar', month: 6, isLeapMonth: true }, 2017);
    expect(last).toEqual(['birthDate', expect.objectContaining({ year: 2017, isLeapMonth: true })]);
  });

  it('非闰六月时切到 2017 年清除 isLeapMonth', async () => {
    const last = await pickYear({ calendarType: 'lunar', month: 3, isLeapMonth: true }, 2017);
    expect(last).toEqual(['birthDate', expect.objectContaining({ year: 2017, isLeapMonth: false })]);
  });

  it('公历模式下切换年份也清除 isLeapMonth', async () => {
    const last = await pickYear({ calendarType: 'solar', month: 6, isLeapMonth: true }, 2017);
    expect(last).toEqual(['birthDate', expect.objectContaining({ year: 2017, isLeapMonth: false })]);
  });
});

describe('变异击杀补充：闰月月份边界与空修正说明', () => {
  it('非闰年（nextLeapMonth=0）遇到 month=0 的异常输入也不保留 isLeapMonth', () => {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    const onChange = vi.fn();
    const base = createDefaultBaziFormData();
    render(
      <BaziInputForm
        submitting={false} error={null} fieldErrors={{}}
        onChange={onChange} onSubmit={vi.fn()} onReset={vi.fn()}
        value={{ ...base, calendarType: 'lunar', birthDate: { year: 2025, month: 0, day: 10, isLeapMonth: true } }}
      />
    );
    const yearTrigger = Array.from(document.querySelectorAll('button[role="combobox"]')).find((b) => (b.textContent || '').includes('2025年')) as HTMLElement;
    fireEvent.click(yearTrigger);
    return screen.findByRole('option', { name: '2024年' }).then((opt) => {
      fireEvent.click(opt);
      expect(onChange).toHaveBeenLastCalledWith('birthDate', expect.objectContaining({ year: 2024, isLeapMonth: false }));
    });
  });

  it('summary 既未扣夏令时也无真太阳时修正时显示兜底说明文案', () => {
    const chart = { zodiac: '龙', lunarDate: '五月初二', chineseDate: '戊辰 戊午 丁巳 丙午', time: '午时', timeRange: '11:00-13:00', sign: '巨蟹', sihua: { lu: '贪狼', quan: '太阴', ke: '右弼', ji: '天机' }, fiveElementsClass: '木三局', palaces: [], solarCorrection: '未做夏令时扣减或真太阳时修正，按所填时间排盘。' } as unknown as ZiweiChartData;
    render(<ZiweiChartHeader chart={chart} name="测试" gender="male" />);
    expect(screen.getByTestId('time-correction-summary').textContent).toBe('排盘时间说明');
  });
});

describe('四化印章星名与落宫缺省展示（US-8 对比度收尾）', () => {
  it('有星名有宫名时展示星名与（宫名）；星名为空显示「—」、无落宫宫名时不显示括号宫名', () => {
    const base = makeChartForHeader();
    const view = render(<ZiweiChartHeader chart={base} name="测" gender="male" />);
    expect(document.body.textContent).toContain('太阳');
    expect(document.body.textContent).toContain('(命宫)');

    // 四化星为 null/空且不在任何宫星曜中：宫名为 null，显示占位破折号
    const emptyChart = { ...base, sihua: { lu: '', quan: '', ke: '', ji: '' } } as typeof base;
    view.rerender(<ZiweiChartHeader chart={emptyChart} name="测" gender="male" />);
    expect(document.body.textContent).toContain('—');
    view.unmount();
  });
});

function makeChartForHeader(): ZiweiChartData {
  const names = ['命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄', '迁移', '仆役', '官禄', '田宅', '福德', '父母'];
  return {
    solarDate: '1990-5-15', lunarDate: '一九九〇年', chineseDate: '庚午', time: '午时', timeRange: '', sign: '', zodiac: '',
    yearStem: '庚', yearBranch: '午', soulPalaceBranch: '寅', bodyPalaceBranch: '午', soul: '禄存', body: '火星',
    fiveElementsClass: '木三局', sihua: { lu: '太阳', quan: '武曲', ke: '太阴', ji: '天同' },
    palaces: names.map((name, i) => ({
      name, heavenlyStem: '甲', earthlyBranch: ['寅','卯','辰','巳','午','未','申','酉','戌','亥','子','丑'][i], isBodyPalace: false, isOriginalPalace: false,
      majorStars: i === 0 ? [{ name: '太阳', type: 'major' }] : [], minorStars: [], adjectiveStars: [], changsheng12: '', stageRange: [1, 10], stageStem: '甲', ages: [],
    })),
  } as unknown as ZiweiChartData;
}
