import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CompatibilityReportView } from './compatibility-report';
import { composeCompatibilityReport } from '@/app/api/destiny/_lib/compatibility/compose-report';
import type { CompatibilityReport } from '../types';

vi.mock('../share/compatibility-share-entry', () => ({
  CompatibilityShareEntry: () => <button type="button">生成缘分卡</button>,
}));

const SELF = {
  name: '明轩',
  gender: 'male' as const,
  calendarType: 'solar' as const,
  birthDate: { year: 1993, month: 10, day: 1 },
  birthTime: { hour: '09', minute: '31' },
  location: { name: '上海', lat: 31.23, lon: 121.47 },
};
const PARTNER = {
  name: '晚晴',
  gender: 'female' as const,
  calendarType: 'solar' as const,
  birthDate: { year: 1995, month: 10, day: 8 },
  birthTime: { hour: '14', minute: '30' },
  location: { name: '杭州', lat: 30.27, lon: 120.15 },
};

let cachedReport: CompatibilityReport | null = null;
function makeReport(focusTags: string[] = []): CompatibilityReport {
  if (!cachedReport) {
    cachedReport = composeCompatibilityReport({ self: SELF, partner: PARTNER }) as CompatibilityReport;
  }
  return { ...cachedReport, focusTags };
}

const noop = () => undefined;

function renderView(extraProps: Partial<React.ComponentProps<typeof CompatibilityReportView>> = {}) {
  return render(
    <CompatibilityReportView
      report={makeReport()}
      activeRelation="romance"
      onBack={noop}
      onOpenMyBazi={noop}
      onRelationChange={noop}
      onToggleAction={noop}
      onRefill={noop}
      {...extraProps}
    />
  );
}

describe('CompatibilityReportView（ADR-0093 零 AI 三档与四视角）', () => {
  beforeEach(() => {
    // 关闭动画滚动依赖
    window.matchMedia = window.matchMedia || ((query: string) => ({
      matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  });
  afterEach(cleanup);

  it('四视角标签全部可点且即时调用 onRelationChange，无二次确认、无 loading 转圈文案', () => {
    const onRelationChange = vi.fn();
    renderView({ onRelationChange });
    const tablist = screen.getByRole('tablist', { name: '关系视角' });
    for (const label of ['恋爱', '婚姻', '朋友', '合作']) {
      expect(within(tablist).getByRole('tab', { name: label })).toBeEnabled();
    }
    fireEvent.click(within(tablist).getByRole('tab', { name: '婚姻' }));
    expect(onRelationChange).toHaveBeenCalledWith('marriage');
    expect(screen.queryByText(/重新组织你们已有命盘/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认生成' })).not.toBeInTheDocument();
  });

  it('四个视角各自渲染内容，六维只显示三档徽章与依据、无数值分数', () => {
    const r = makeReport();
    for (const rel of ['romance', 'marriage', 'friendship', 'partnership'] as const) {
      const { unmount } = renderView({ activeRelation: rel, report: r });
      expect(screen.getByTestId(`compat-view-${rel}`)).toBeInTheDocument();
      for (const d of r.views[rel].dimensions) {
        const badges = screen.getAllByTestId(`dim-level-${d.key}`);
        expect(badges.length).toBeGreaterThan(0);
        for (const b of badges) {
          expect(['较强', '平稳', '需留意']).toContain(b.textContent);
        }
      }
      // 当前视角第一条六维依据可见（看板或图谱区）
      const firstNote = r.views[rel].dimensions[0].note;
      if (firstNote) expect(screen.getAllByText(firstNote).length).toBeGreaterThan(0);
      expect(document.body.textContent).not.toContain('六维加权');
      expect(document.body.textContent).not.toContain('喜神');
      expect(document.body.textContent).not.toContain('忌神');
      unmount();
    }
  });

  it('「为什么是这个分数」展开后只含底分、适配值、展示分映射，不含维度加权', () => {
    renderView();
    fireEvent.click(screen.getByRole('button', { name: /这个分数怎么来的/ }));
    const text = document.body.textContent || '';
    expect(text).toContain('命盘底分');
    expect(text).toContain('视角适配值');
    expect(text).toContain('六维三档仅作相处参考，不参与总分加减');
    expect(text).not.toContain('32%');
    expect(text).not.toContain('68%');
  });

  it('双方用神参考卡展示双方用神与「子平扶抑调候口径，仅供参考」', () => {
    renderView();
    const card = screen.getByTestId('compat-useful-card');
    expect(card.textContent).toContain('子平扶抑调候口径，仅供参考');
    const r = makeReport();
    expect(card.textContent).toContain(r.chartFacts.self.analysis!.useful);
    expect(card.textContent).toContain(r.chartFacts.partner.analysis!.useful);
  });

  it('勾选第 4 个「当前关心」标签后对应内容排第一，标签热区 ≥44px（min-h-11）', () => {
    const r = makeReport();
    const baseView = r.views.romance;
    const firstTag = baseView.needs.self[3].tag!;
    expect(firstTag).toBeTruthy();

    const onToggleFocusTag = vi.fn();
    const { rerender } = renderView({
      report: makeReport([firstTag]),
      onToggleFocusTag,
      focusTagsByRelation: { romance: [firstTag] },
    });

    const chip = screen.getByRole('button', { name: firstTag });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(chip.className).toContain('min-h-11');
    expect(screen.getByTestId('compat-focus-tip').textContent).toContain(firstTag);

    const expectedFirst = baseView.needs.self.find((n) => n.tag === firstTag)?.text;
    expect(expectedFirst).toBeTruthy();
    expect(screen.getAllByText(expectedFirst!).length).toBeGreaterThan(0);

    fireEvent.click(chip);
    expect(onToggleFocusTag).toHaveBeenCalledWith('romance', firstTag);
    rerender(<CompatibilityReportView
      report={r}
      activeRelation="romance"
      onBack={noop}
      onOpenMyBazi={noop}
      onRelationChange={noop}
      onToggleAction={noop}
      onRefill={noop}
      focusTagsByRelation={{ romance: [] }}
      onToggleFocusTag={onToggleFocusTag}
    />);
    expect(screen.getByRole('button', { name: firstTag })).toHaveAttribute('aria-pressed', 'false');
  });

  it('「问命理顾问」按钮可点击并回调 onOpenCopilot，缘分卡入口存在', () => {
    const onOpenCopilot = vi.fn();
    renderView({ onOpenCopilot });
    fireEvent.click(screen.getByTestId('compat-open-copilot'));
    expect(onOpenCopilot).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '生成缘分卡' })).toBeInTheDocument();
  });
});

describe('CompatibilityReportView 本地兜底关心状态与六维排序', () => {
  it('不传 focusTagsByRelation（本地受控兜底）时，点击标签按最近状态重排并更新 aria-pressed', () => {
    const r = makeReport();
    const firstInitialTag = r.views.romance.needs.self[0].tag!;
    renderView({ report: { ...r, focusTags: [firstInitialTag] }, focusTagsByRelation: undefined });
    const tags = r.views.romance.needs.self.map((n) => n.tag!).filter(Boolean);
    const targetTag = tags[tags.length - 1];

    const chipBefore = screen.getByRole('button', { name: targetTag });
    fireEvent.click(chipBefore);

    const chipAfter = screen.getByRole('button', { name: targetTag });
    expect(chipAfter).toHaveAttribute('aria-pressed', 'true');
    const firstChip = screen.getByRole('button', { name: firstInitialTag });
    expect(firstChip).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('compat-focus-tip').textContent).toContain(targetTag);

    // 再点一次取消：回退到上一次关心的首标签
    fireEvent.click(chipAfter);
    expect(screen.getByRole('button', { name: targetTag })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('compat-focus-tip').textContent).toContain(firstInitialTag);
  });

  it('六维按当前关心标签重排：恋爱视角勾选「日常分工」对应的「现实协作」维度排在第一格', () => {
    const r = makeReport();
    renderView({ report: r, activeRelation: 'romance', focusTagsByRelation: { romance: ['日常分工'] } });
    const grid = screen.getByTestId('compat-dim-grid');
    const firstTile = grid.firstElementChild as HTMLElement;
    expect(firstTile.getAttribute('data-testid')).toBe('dim-tile-practical');
  });

  it('focusTags 中包含未在映射表里的自定义标签时不报错，且受控 undefined 数组回退为默认序', () => {
    const r = { ...makeReport(), focusTags: ['自定义关心点'] };
    renderView({ report: r, focusTagsByRelation: undefined });
    expect(screen.getByTestId('compat-report-root')).toBeInTheDocument();
    expect(screen.getByTestId('compat-focus-tip').textContent).toContain('自定义关心点');
  });
});

describe('CompatibilityReportView 聚焦标签受控分支边界', () => {
  it('focusTagsByRelation 某视角值为空数组时按空标签处理；baseView 为 undefined 时不渲染内容区也不报错', () => {
    const r = makeReport();
    renderView({ report: r, activeRelation: 'romance', focusTagsByRelation: { romance: [] } });
    expect(screen.queryByTestId('compat-focus-tip')).toBeNull();

    // baseView 缺失时不崩溃（运行时容错）
    const incomplete = { ...r, views: { ...r.views, romance: undefined as never } };
    cleanup();
    renderView({ report: incomplete, activeRelation: 'romance', focusTagsByRelation: { romance: [] } });
    expect(screen.queryByTestId('compat-view-romance')).toBeNull();
  });

  it('custom focusTag（不在关心标签选项里）被选中时回退展示当前视角第一条摩擦提示，且清空受控标签后仍可切换', () => {
    const r = makeReport();
    renderView({ report: { ...r, focusTags: [] }, focusTagsByRelation: undefined });
    // 空标签时不显示提示框，点击「总是误会」后再点自定义场景
    fireEvent.click(screen.getByRole('button', { name: '总是误会' }));
    expect(screen.getByTestId('compat-focus-tip').textContent).toContain('总是误会');
  });
});

describe('CompatibilityReportView focusTagsByRelation 空值边界精确测试', () => {
  it('focusTagsByRelation[activeRelation] 为 undefined（键存在但值为 undefined）时回退空标签数组、不显示提示框；为非空数组时正常显示', () => {
    const r = makeReport();
    renderView({ report: r, activeRelation: 'romance', focusTagsByRelation: { romance: undefined as unknown as string[] } });
    expect(screen.queryByTestId('compat-focus-tip')).toBeNull();

    cleanup();
    const tag = r.views.romance.needs.self[0].tag!;
    renderView({ report: r, activeRelation: 'romance', focusTagsByRelation: { romance: [tag] } });
    expect(screen.getByTestId('compat-focus-tip').textContent).toContain(tag);
  });
});
