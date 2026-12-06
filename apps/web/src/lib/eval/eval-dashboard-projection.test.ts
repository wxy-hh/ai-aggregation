/**
 * 评测看板视图投影的单元测试（规格：docs/agents/features/2026-12-01-eval-dashboard-honesty/spec.md）。
 *
 * 覆盖 TC01（无数据与局部缺值的诚实输出）、TC02（横评按模型去重与跨批次标注）、
 * TC03（消融基准组定位与差值可计算性）、TC04（溯源可追溯性的保守判定）。
 *
 * 断言一律采用「不存在的事实不得出现」的负向形式：看板的诚实性体现为某项数值或文案
 * 根本不存在，而非等于某个具体数字。
 */
import { describe, it, expect } from 'vitest';
import {
  projectSummary,
  projectModelComparison,
  projectFailedCases,
  projectAblationMatrix,
  projectRunProvenance,
  buildEvalReportMarkdown,
  type EvalRunRecord,
  type EvalExportInput,
  type EvalSummaryProjection,
  type EvalCaseResultRecord,
} from './eval-dashboard-projection';

/** 构造一条基准运行记录；未显式给出的字段用「旧运行器写入形状」的默认值 */
function makeRun(overrides: Partial<EvalRunRecord> = {}): EvalRunRecord {
  return {
    id: 'run-1',
    suiteId: null,
    runType: 'standalone',
    experimentLabel: null,
    datasetVersion: 'agent-benchmark-v1',
    modelProvider: 'deepseek',
    modelId: 'deepseek-flash',
    commitHash: null,
    isDirty: false,
    usageEstimated: false,
    totalCases: 40,
    passedCases: 35,
    passRate: 0.875,
    avgLatencyMs: 2400,
    estimatedCostRmb: 0.126,
    judgeModel: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

/** 构造一条用例结果记录 */
function makeCase(overrides: Partial<EvalCaseResultRecord> = {}): EvalCaseResultRecord {
  return {
    id: 'case-1',
    caseId: 'plan-001',
    category: 'planning',
    passed: true,
    score: 1,
    latencyMs: 1000,
    tokensUsed: 100,
    errorDetail: null,
    traceData: null,
    ...overrides,
  };
}

describe('TC01: 投影函数在无数据与局部缺值下的诚实输出', () => {
  it('TC01-1: 输入为空记录数组时，概览投影为空、横评为空数组、消融矩阵为空、失败下钻为空数组', () => {
    const summary = projectSummary([]);
    const comparison = projectModelComparison([]);
    const failed = projectFailedCases(null);
    const ablation = projectAblationMatrix(null);

    expect(summary).toBeNull();
    expect(comparison).toEqual([]);
    expect(failed).toEqual([]);
    expect(ablation).toBeNull();
  });

  it('TC01-2: 输入一条不含 tools 类用例的基准运行时，工具精准度字段为空值，且不等于 1', () => {
    const run = makeRun();
    const cases = [makeCase({ category: 'planning' }), makeCase({ category: 'rag' })];

    const row = projectModelComparison([{ run, cases }])[0];

    expect(row).toBeDefined();
    expect(row.toolPrecisionRate).toBeNull();
    expect(row.toolPrecisionRate).not.toBe(1);
  });

  it('TC01-3: 输入一条不含 security 类用例的基准运行时，安全拦截率字段为空值，且不等于 1', () => {
    const run = makeRun();
    const cases = [makeCase({ category: 'planning' }), makeCase({ category: 'tools' })];

    const row = projectModelComparison([{ run, cases }])[0];

    expect(row).toBeDefined();
    expect(row.securityGuardRate).toBeNull();
    expect(row.securityGuardRate).not.toBe(1);
  });

  it('TC01-4: 输入一条同时不含 tools 与 security 类用例的基准运行时，两个比率字段均为空值', () => {
    const run = makeRun();
    const cases = [makeCase({ category: 'planning' }), makeCase({ category: 'rag' })];

    const row = projectModelComparison([{ run, cases }])[0];

    expect(row.toolPrecisionRate).toBeNull();
    expect(row.securityGuardRate).toBeNull();
  });

  it('TC01-5: 输入一条含 tools 类用例且全部通过的基准运行时，工具精准度为数值 1——证明缺分母才置空', () => {
    const run = makeRun();
    const cases = [
      makeCase({ category: 'tools', passed: true }),
      makeCase({ id: 'case-2', category: 'tools', passed: true }),
    ];

    const row = projectModelComparison([{ run, cases }])[0];

    expect(row.toolPrecisionRate).toBe(1);
  });
});

describe('TC02: 横评按模型去重取最新一次与跨批次标注', () => {
  it('TC02-1: 同一模型存在两次基准运行时，横评输出仅一行，且该行取自较新那次运行', () => {
    const older = makeRun({
      id: 'run-old',
      passRate: 0.5,
      createdAt: '2026-11-01T00:00:00.000Z',
    });
    const newer = makeRun({
      id: 'run-new',
      passRate: 0.9,
      createdAt: '2026-12-01T00:00:00.000Z',
    });

    const rows = projectModelComparison([
      { run: newer, cases: [makeCase({ category: 'tools' })] },
      { run: older, cases: [makeCase({ category: 'tools' })] },
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0].passRate).toBe(0.9);
    expect(rows[0].id).toBe('run-new');
  });

  it('TC02-2: 三个模型各存在两次运行时，横评输出行数为 3', () => {
    const models = [
      ['deepseek', 'deepseek-flash'],
      ['volcengine', 'doubao-pro'],
      ['xunfei', 'spark-ultra'],
    ] as const;

    const entries = models.flatMap(([provider, model], index) => [
      {
        run: makeRun({
          id: `run-${provider}-old`,
          modelProvider: provider,
          modelId: model,
          createdAt: '2026-11-01T00:00:00.000Z',
        }),
        cases: [makeCase({ category: 'tools' })],
      },
      {
        run: makeRun({
          id: `run-${provider}-new`,
          modelProvider: provider,
          modelId: model,
          passRate: 0.1 * (index + 1),
          createdAt: '2026-12-01T00:00:00.000Z',
        }),
        cases: [makeCase({ category: 'tools' })],
      },
    ]);

    const rows = projectModelComparison(entries);

    expect(rows).toHaveLength(3);
    const sortedRates = rows.map((row) => row.passRate).sort((a, b) => a - b);
    expect(sortedRates).toHaveLength(3);
    sortedRates.forEach((rate, index) => expect(rate).toBeCloseTo([0.1, 0.2, 0.3][index], 10));
  });

  it('TC02-3: 某模型存在五次运行而另一模型仅一次运行时，横评行数仍为 2，高频模型未挤出低频模型', () => {
    const entries = [
      ...Array.from({ length: 5 }, (_, index) => ({
        run: makeRun({
          id: `deepseek-${index}`,
          modelProvider: 'deepseek',
          modelId: 'deepseek-flash',
          createdAt: `2026-12-0${index + 1}T00:00:00.000Z`,
        }),
        cases: [makeCase({ category: 'tools' })],
      })),
      {
        run: makeRun({
          id: 'doubao-1',
          modelProvider: 'volcengine',
          modelId: 'doubao-pro',
          createdAt: '2026-12-01T00:00:00.000Z',
        }),
        cases: [makeCase({ category: 'tools' })],
      },
    ];

    const rows = projectModelComparison(entries);

    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.modelProvider).sort()).toEqual(['deepseek', 'volcengine']);
  });

  it('TC02-4: 横评各行所属运行的数据集版本不一致时，每行携带跨批次标注', () => {
    const rows = projectModelComparison([
      {
        run: makeRun({
          id: 'run-v1',
          modelProvider: 'deepseek',
          modelId: 'deepseek-flash',
          datasetVersion: 'agent-benchmark-v1',
        }),
        cases: [makeCase({ category: 'tools' })],
      },
      {
        run: makeRun({
          id: 'run-v2',
          modelProvider: 'volcengine',
          modelId: 'doubao-pro',
          datasetVersion: 'agent-benchmark-v2',
        }),
        cases: [makeCase({ category: 'tools' })],
      },
    ]);

    expect(rows).toHaveLength(2);
    rows.forEach((row) => {
      expect(row.crossBatch).toBe(true);
      expect(row.datasetVersion).toBeTruthy();
    });
  });

  it('TC02-5: 横评各行所属运行的数据集版本完全一致时，各行均不携带跨批次标注', () => {
    const rows = projectModelComparison([
      {
        run: makeRun({
          id: 'run-v1',
          modelProvider: 'deepseek',
          modelId: 'deepseek-flash',
          datasetVersion: 'agent-benchmark-v1',
        }),
        cases: [makeCase({ category: 'tools' })],
      },
      {
        run: makeRun({
          id: 'run-v2',
          modelProvider: 'volcengine',
          modelId: 'doubao-pro',
          datasetVersion: 'agent-benchmark-v1',
        }),
        cases: [makeCase({ category: 'tools' })],
      },
    ]);

    rows.forEach((row) => {
      expect(row.crossBatch).toBe(false);
    });
  });
});

describe('TC03: 消融矩阵的基准组定位与差值可计算性', () => {
  /** 构造一组消融运行；开关默认全开（基准态） */
  function makeAblationRun(
    id: string,
    configSnapshot: { disableRerank: boolean; disableEvaluator: boolean; enablePlanning: boolean },
    passRate: number
  ) {
    return {
      run: makeRun({
        id,
        suiteId: 'suite-1',
        runType: 'ablation' as const,
        experimentLabel: id,
        passRate,
        configSnapshot,
      }),
      cases: [makeCase({ category: 'tools' })],
    };
  }

  const BASELINE = { disableRerank: false, disableEvaluator: false, enablePlanning: true };

  it('TC03-1: 套件内恰有一组处于基准态时，其余各组差值为数值且等于与基准组通过率之差', () => {
    const rows = projectAblationMatrix([
      makeAblationRun('baseline', BASELINE, 0.8),
      makeAblationRun('no-rerank', { ...BASELINE, disableRerank: true }, 0.7),
    ]);

    expect(rows).not.toBeNull();
    expect(rows?.runs.length).toBe(2);
    const baselineRow = rows?.runs.find((row) => row.id === 'baseline');
    const noRerankRow = rows?.runs.find((row) => row.id === 'no-rerank');
    expect(baselineRow?.isBaseline).toBe(true);
    expect(noRerankRow?.isBaseline).toBe(false);
    expect(noRerankRow?.deltaPassRate).toBeCloseTo(0.7 - 0.8, 10);
  });

  it('TC03-2: 套件内无任何一组处于基准态时，全部各组差值均为空值', () => {
    const rows = projectAblationMatrix([
      makeAblationRun('a', { disableRerank: true, disableEvaluator: false, enablePlanning: true }, 0.7),
      makeAblationRun('b', { disableRerank: false, disableEvaluator: true, enablePlanning: true }, 0.6),
    ]);

    expect(rows?.runs.length).toBe(2);
    rows?.runs.forEach((row) => {
      expect(row.isBaseline).toBe(false);
      expect(row.deltaPassRate).toBeNull();
    });
  });

  it('TC03-3: 套件内有两组同时处于基准态时，全部各组差值均为空值', () => {
    const rows = projectAblationMatrix([
      makeAblationRun('a', BASELINE, 0.8),
      makeAblationRun('b', BASELINE, 0.75),
      makeAblationRun('c', { ...BASELINE, disableRerank: true }, 0.7),
    ]);

    expect(rows?.runs.length).toBe(3);
    rows?.runs.forEach((row) => {
      expect(row.isBaseline).toBe(false);
      expect(row.deltaPassRate).toBeNull();
    });
  });

  it('TC03-4: 套件内零组处于基准态时，差值未取任意第一组充数——全部差值为空值而非等于 0', () => {
    const rows = projectAblationMatrix([
      makeAblationRun('a', { disableRerank: true, disableEvaluator: false, enablePlanning: true }, 0.7),
    ]);

    expect(rows?.runs.length).toBe(1);
    expect(rows?.runs[0].deltaPassRate).toBeNull();
    expect(rows?.runs[0].deltaPassRate).not.toBe(0);
  });
});

describe('TC04: 溯源可追溯性在提交版本缺失时的保守判定', () => {
  it('TC04-1: 运行记录的提交版本为缺失时，溯源投影标记为不可追溯', () => {
    const provenance = projectRunProvenance(makeRun({ commitHash: null }));

    expect(provenance).not.toBeNull();
    expect(provenance?.traceable).toBe(false);
  });

  it('TC04-2: 运行记录的提交版本为缺失时，工作树状态呈现为未记录，而非布尔值 false', () => {
    const provenance = projectRunProvenance(makeRun({ commitHash: null, isDirty: false }));

    expect(provenance?.isDirty).toBeNull();
    expect(provenance?.isDirty).not.toBe(false);
  });

  it('TC04-3: 运行记录的提交版本存在时，溯源投影如实透出该提交版本与工作树状态', () => {
    const provenance = projectRunProvenance(
      makeRun({ commitHash: 'abc1234567890', isDirty: true })
    );

    expect(provenance?.traceable).toBe(true);
    expect(provenance?.commitHash).toBe('abc1234567890');
    expect(provenance?.isDirty).toBe(true);
  });

  it('TC04-4: 运行记录的用量估算标识为真时，溯源投影如实透出估算标识，不被静默丢弃', () => {
    const provenance = projectRunProvenance(
      makeRun({ commitHash: 'abc1234567890', usageEstimated: true })
    );

    expect(provenance?.usageEstimated).toBe(true);
  });
});

describe('TC05: 导出报告文本的溯源完整性与不可计算表述', () => {
  /** 构造一个可导出的概览投影 */
  function makeSummary(overrides: {
    commitHash?: string | null;
    isDirty?: boolean | null;
    usageEstimated?: boolean;
  } = {}): EvalSummaryProjection {
    const commitHash =
      'commitHash' in overrides ? overrides.commitHash : 'abc1234567890';
    return {
      runId: 'run-1',
      runType: 'standalone',
      experimentLabel: null,
      totalCases: 40,
      passedCases: 35,
      passRate: 0.875,
      avgLatencyMs: 2445,
      estimatedCostRmb: 0.1266,
      datasetVersion: 'agent-benchmark-v1',
      modelProvider: 'deepseek',
      modelId: 'deepseek-flash',
      createdAt: '2026-12-01T00:00:00.000Z',
      judgeModel: null,
      provenance: {
        traceable: commitHash !== null,
        commitHash: commitHash ?? null,
        isDirty: 'isDirty' in overrides ? (overrides.isDirty ?? null) : false,
        usageEstimated: overrides.usageEstimated ?? false,
      },
    };
  }

  /** 构造导出输入；默认给一个「有数据且溯源完整」的最小场景 */
  function makeExportInput(overrides: Partial<EvalExportInput> = {}): EvalExportInput {
    return {
      summary: makeSummary(),
      modelComparison: [],
      ablationMatrix: null,
      failedCases: [],
      empty: false,
      ...overrides,
    };
  }

  it('TC05-1: 导出文本标题不包含「官方全量」字样', () => {
    const md = buildEvalReportMarkdown(makeExportInput());

    expect(md).not.toBe('');
    expect(md.split('官方全量').length - 1).toBe(0);
  });

  it('TC05-2: 有数据的导出文本头部包含十项溯源字段', () => {
    const md = buildEvalReportMarkdown(makeExportInput());

    // 十项溯源字段逐一断言，且每项都必须带上实际取值——
    // 只断言字段名存在会把「字段在但值为空/未记录」判为通过（审查发现 V3）
    const required: Array<[string, string]> = [
      ['运行标识', 'run-1'],
      ['评测时间', '2026-12-01T00:00:00.000Z'],
      ['数据集版本', 'agent-benchmark-v1'],
      ['被测模型', 'deepseek / deepseek-flash'],
      ['提交版本', 'abc1234567890'],
      ['工作树状态', '否（clean）'],
      ['用量是否估算', '否'],
      ['运行类型', 'standalone'],
      ['裁判模型', '未记录'],
    ];
    // 字段名与取值必须同行断言：分别断言时，「否」可被「工作树状态: 否（clean）」顶替、
    // 「未记录」可被「实验标签: 未记录」顶替（审查发现 V11）。
    required.forEach(([field, value]) => {
      expect(md).toContain(`- ${field}: ${value}`);
    });
    // 第十项「实验标签」在非消融运行为空，须显式写「未记录」而非留空
    expect(md).toContain('- 实验标签: 未记录');
    // 导出具是唯一脱离页面外传的载体，必须写明通过率分母口径
    // （审查发现 V16；GLOSSARY 的 AgentEvalRun 要求呈现侧标明口径限制）
    expect(md).toContain('- 通过率分母: 本次运行的用例总数（落库结构暂无已评分列）');
  });

  it('TC05-9: 同一 passRate 字段在导出概览与横评表同名，且横评区标明分母口径', () => {
    // 该断言须在「有横评数据」前置下验证——无数据时导出不含横评表头
    // （审查发现 C13：导出件曾把 passRate 换名为「任务完成率」）
    const md = buildEvalReportMarkdown(
      makeExportInput({
        modelComparison: [
          {
            id: 'run-1',
            modelProvider: 'deepseek',
            modelId: 'deepseek-flash',
            modelName: 'deepseek / deepseek-flash',
            passRate: 0.875,
            toolPrecisionRate: 1,
            securityGuardRate: 1,
            avgLatencyMs: 2445,
            estimatedCostRmb: 0.1266,
            createdAt: '2026-12-01T00:00:00.000Z',
            datasetVersion: 'agent-benchmark-v1',
            crossBatch: false,
          },
        ],
      })
    );

    expect(md).toContain('- 综合通过率: 87.5%');
    expect(md).toContain('| 模型 | 综合通过率 |');
    expect(md).not.toContain('| 模型 | 任务完成率 |');
    expect(md).toContain('横评各行的综合通过率分母为该次运行的用例总数');
  });

  it('TC05-3: 提交版本缺失时，该字段写为「未记录」而非留空或默认值', () => {
    const md = buildEvalReportMarkdown(
      makeExportInput({ summary: makeSummary({ commitHash: null, isDirty: null }) })
    );

    expect(md).toContain('未记录');
    expect(md).not.toMatch(/提交版本:\s*$/m);
  });

  it('TC05-4: 提交版本缺失时，包含「本次数据来源不可追溯，无法确认为真实执行」声明', () => {
    const md = buildEvalReportMarkdown(
      makeExportInput({ summary: makeSummary({ commitHash: null, isDirty: null }) })
    );

    expect(md.split('本次数据来源不可追溯，无法确认为真实执行').length - 1).toBe(1);
  });

  it('TC05-5: 提交版本缺失时，工作树状态写为「未记录（不可追溯）」，不出现表示「干净」的表述', () => {
    const md = buildEvalReportMarkdown(
      makeExportInput({ summary: makeSummary({ commitHash: null, isDirty: null }) })
    );

    expect(md).toContain('未记录（不可追溯）');
    expect(md).not.toContain('否（clean）');
  });

  it('TC05-6: 某区域无数据时导出文本写「暂无数据」；有数据时必有表头且表头后至少一行数据', () => {
    // 前置 1：无数据——必须写「暂无数据」，且不得出现横评表头或数据行
    const emptyMd = buildEvalReportMarkdown(
      makeExportInput({ modelComparison: [], ablationMatrix: null })
    );

    expect(emptyMd.split('暂无数据').length - 1).toBeGreaterThan(0);
    expect(emptyMd).not.toContain('| 模型 |');
    expect(emptyMd).not.toMatch(/\|\s*deepseek\s*\//);

    // 前置 2：有数据——必须产出表头，且表头之后至少有一行数据行。
    // 「表头 + 分隔行但无数据行」的空表格回归形态在此被捕获：
    // 上一版把判定写在「无表头」分支里，而该前置根本无表头，断言不可达
    // （审查发现 V12）。
    const filledMd = buildEvalReportMarkdown(
      makeExportInput({
        modelComparison: [
          {
            id: 'run-1',
            modelProvider: 'deepseek',
            modelId: 'deepseek-flash',
            modelName: 'deepseek / deepseek-flash',
            passRate: 0.875,
            toolPrecisionRate: 1,
            securityGuardRate: 1,
            avgLatencyMs: 2445,
            estimatedCostRmb: 0.1266,
            createdAt: '2026-12-01T00:00:00.000Z',
            datasetVersion: 'agent-benchmark-v1',
            crossBatch: false,
          },
        ],
        ablationMatrix: null,
      })
    );

    const headerIndex = filledMd.indexOf('| 模型 |');
    expect(headerIndex).toBeGreaterThan(-1);
    const afterHeader = filledMd.slice(headerIndex);
    const separatorIndex = afterHeader.indexOf('| :---');
    expect(separatorIndex).toBeGreaterThan(-1);
    // GFM 要求分隔行紧邻表头行：两者之间不得夹空行或引用块，
    // 否则整表退化为纯文本行（审查发现 C14）
    const betweenHeaderAndSeparator = afterHeader.slice(0, separatorIndex);
    expect(betweenHeaderAndSeparator).not.toMatch(/\n\s*\n/);
    expect(betweenHeaderAndSeparator).not.toMatch(/\n>/);
    const afterSeparator = afterHeader.slice(separatorIndex);
    const separatorLineEnd = afterSeparator.indexOf('\n');
    const afterSeparatorLine = separatorLineEnd >= 0 ? afterSeparator.slice(separatorLineEnd + 1) : '';
    // 分隔行之后必须紧跟一行数据（表格首行），不得直接进入下一区块
    expect(afterSeparatorLine).toMatch(/^\|.*\|$/m);
  });

  it('TC05-7: 某指标因分母不存在而不可计算时，导出文本在该单元格写「—」，不写 100.0% 或 100%', () => {
    const md = buildEvalReportMarkdown(
      makeExportInput({
        modelComparison: [
          {
            id: 'run-1',
            modelProvider: 'deepseek',
            modelId: 'deepseek-flash',
            modelName: 'deepseek / deepseek-flash',
            passRate: 0.875,
            toolPrecisionRate: null,
            securityGuardRate: null,
            avgLatencyMs: 2445,
            estimatedCostRmb: 0.1266,
            createdAt: '2026-12-01T00:00:00.000Z',
            datasetVersion: 'agent-benchmark-v1',
            crossBatch: false,
          },
        ],
      })
    );

    expect(md.split('—').length - 1).toBeGreaterThan(0);
    expect(md.split('100.0%').length - 1).toBe(0);
    expect(md.split('100%').length - 1).toBe(0);
  });

  it('TC05-8: 概览投影为空时，格式化函数不产出报告正文', () => {
    const md = buildEvalReportMarkdown(
      makeExportInput({ summary: null, empty: true })
    );

    expect(md).toBe('');
  });
});
