import { describe, expect, it } from 'vitest';
import { qimenStrategyOverviewSchema, qimenTimingWindowsSchema } from '../../qimen-schema';
import { buildLocalQimenReport } from '../local-report';
import { computeQimenCoreChart } from '../zhuanpan';
import { findForbiddenQimenWord } from '../dictionaries';
import type { QimenQuestionCategory } from '../yongshen';

const CATEGORIES: QimenQuestionCategory[] = ['career', 'wealth', 'love', 'health', 'decision', 'study', 'other'];

describe('本地三分区合成器与三档契约组装', () => {
  const input = {
    datetime: '2000-02-04 20:45',
    longitude: 104.07,
    timezone: 'Asia/Shanghai',
    juMethod: 'chaibu' as const,
    category: 'career' as QimenQuestionCategory,
    outputLength: 'detailed' as const,
  };

  it('事业分类：主用神宫为开门所在宫，三分区全部通过 Zod，chartSummary 120–240 字', () => {
    const out = buildLocalQimenReport(input);
    expect(qimenStrategyOverviewSchema.safeParse(out.strategyOverview).success).toBe(true);
    expect(qimenTimingWindowsSchema.safeParse(out.timingWindows).success).toBe(true);
    expect(out.timingWindows).toHaveLength(4);
    expect(out.chartSummary.length).toBeGreaterThanOrEqual(120);
    expect(out.chartSummary.length).toBeLessThanOrEqual(240);
    expect(out.strategyOverview.overallAssessment).toContain('开门');
    expect(out.stance.reasons).toHaveLength(3);
  });

  it('简版 brief 输出 2 个时间窗口，风险与建议各 3 条；详版 detailed 4 个窗口', () => {
    const brief = buildLocalQimenReport({ ...input, outputLength: 'brief' });
    expect(brief.timingWindows).toHaveLength(2);
    expect(brief.strategyOverview.riskAlerts).toHaveLength(3);
    expect(brief.strategyOverview.actionSuggestions).toHaveLength(3);
    const detailed = buildLocalQimenReport({ ...input, outputLength: 'detailed' });
    expect(detailed.timingWindows).toHaveLength(4);
    expect(detailed.strategyOverview.riskAlerts.length).toBeGreaterThanOrEqual(4);
    expect(detailed.strategyOverview.actionSuggestions.length).toBeGreaterThanOrEqual(4);
  });

  it('同一输入输出完全确定，三次运行 JSON 全等', () => {
    const a = buildLocalQimenReport(input);
    const b = buildLocalQimenReport(input);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('1000 盘随机混跑：三分区全过 schema、零禁用词、零「腾蛇」、内部列表无重复句、硬依据恒 3 条', () => {
    let seed = 314159;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) >>> 0;
      return seed % n;
    };
    const lons = [104.07, 116.4, 121.47, 87.62, 113.26];
    const pad = (n: number) => String(n).padStart(2, '0');
    for (let i = 0; i < 1000; i++) {
      const category = CATEGORIES[rand(CATEGORIES.length)]!;
      const juMethod = (['chaibu', 'zhirun', 'maoshan'] as const)[rand(3)]!;
      const outputLength = i % 2 === 0 ? 'brief' : 'detailed';
      const out = buildLocalQimenReport({
        datetime: `${1985 + rand(40)}-${pad(1 + rand(12))}-${pad(1 + rand(28))} ${pad(rand(24))}:${pad(rand(60))}`,
        longitude: lons[rand(lons.length)]!,
        timezone: 'Asia/Shanghai',
        juMethod,
        category,
        outputLength,
      });
      expect(qimenStrategyOverviewSchema.safeParse(out.strategyOverview).success).toBe(true);
      expect(qimenTimingWindowsSchema.safeParse(out.timingWindows).success).toBe(true);
      expect(out.timingWindows.length).toBe(outputLength === 'brief' ? 2 : 4);
      expect(out.stance.reasons).toHaveLength(3);
      expect(new Set(out.stance.reasons).size).toBe(3);
      expect(new Set(out.strategyOverview.riskAlerts).size).toBe(out.strategyOverview.riskAlerts.length);
      expect(new Set(out.strategyOverview.actionSuggestions).size).toBe(out.strategyOverview.actionSuggestions.length);
      const allText = [
        out.strategyOverview.overallAssessment,
        ...out.strategyOverview.riskAlerts,
        ...out.strategyOverview.actionSuggestions,
        ...out.timingWindows.flatMap((w) => [w.period, w.guidance]),
        out.chartSummary,
        ...out.stance.reasons,
      ].join('\n');
      expect(findForbiddenQimenWord(allText), `第 ${i} 盘禁用词`).toBeNull();
      expect(out.chartSummary.length).toBeGreaterThanOrEqual(120);
      expect(out.chartSummary.length).toBeLessThanOrEqual(240);
    }
  });

  it('buildLocalQimenReport 输出自带 baseResult（schemaVersion 2、无 score、克应名替代拼接）', () => {
    const out = buildLocalQimenReport(input);
    const base = out.baseResult;
    expect(base.schemaVersion).toBe(2);
    expect(base.juMethod).toBe('chaibu');
    expect('score' in base).toBe(false);
    expect(base.timeKongWang.length).toBe(2);
    expect(base.dayKongWang.length).toBe(2);
    expect(base.board).toHaveLength(9);
    expect(base.stance.label).toBe(out.stance.label);
    for (const cell of base.board) {
      if (cell.luoshu === 5) continue;
      expect(cell.pattern).toBe(cell.tenStemPattern?.name ?? '');
      expect(cell.pattern).not.toContain('+');
    }
  });
});

describe('局级白名单格局保留与首屏展示（F2）', () => {
  it('伏吟局 baseResult 中五宫 patterns 保留全局格局（不被清空），三档首条理由方向安全', () => {
    const out = buildLocalQimenReport({
      datetime: '2025-01-01 15:30',
      longitude: 120,
      category: 'career',
      outputLength: 'detailed',
    });
    const center = out.baseResult.board.find((c) => c.luoshu === 5)!;
    expect(center.patterns).toContain('星伏吟');
    expect(center.patterns).toContain('门伏吟');
    // 正常盘也断言 stance 第一条不含「格局标签为凶」当 level 为 favorable 时
    const s = out.stance;
    if (s.level === 'favorable') expect(s.reasons[0]).not.toContain('格局标签为凶');
    if (s.level === 'cautious') expect(s.reasons[0]).not.toContain('格局标签为吉');
  });
});

describe('真太阳时同卡时间口径一致（BUG-06）', () => {
  it('timeCorrectionSummary 中「修正后时间」与 chartMeta.trueSolarTime 为同一 HH:mm', () => {
    const summary = (s: string | undefined) => s ?? '';
    // 多组经度与时间覆盖真太阳时秒数非整分钟的情形
    const cases = [
      { datetime: '2026-12-28 20:27', longitude: 120.16 },
      { datetime: '2026-12-28 20:26', longitude: 120.16 },
      { datetime: '2026-12-28 20:25', longitude: 120.16 },
      { datetime: '1992-03-20 08:30', longitude: 104.06 },
      { datetime: '2026-07-01 22:58', longitude: 116.4 },
    ];
    for (const c of cases) {
      const out = buildLocalQimenReport({
        ...c,
        timezone: 'Asia/Shanghai',
        juMethod: 'chaibu',
        category: 'decision',
        outputLength: 'brief',
      });
      const hm = summary(out.baseResult.chartMeta.trueSolarTime).split(' ')[1];
      const tcs = summary(out.baseResult.chartMeta.timeCorrectionSummary);
      const matched = tcs.match(/修正后时间 \d{4}年\d{1,2}月\d{1,2}日 (\d{2}:\d{2})/);
      expect(matched, `摘要应含修正后时间：${tcs}`).toBeTruthy();
      expect(matched![1]).toBe(hm);
    }
  });
});
