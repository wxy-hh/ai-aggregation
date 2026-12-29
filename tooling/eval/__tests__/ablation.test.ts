import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  runAblationSuite,
  printAblationMatrix,
  validateAblationGroups,
  defaultAblationGroups,
  type AblationGroup,
} from '../ablation';
import { createDryRunReplayAdapter, loadBenchmarkDataset } from '../runner';
import { REAL_ADAPTER_CAPABILITIES } from '../../../packages/shared/src/eval/real-adapter-facts';
import {
  BASELINE_ABLATION_CONFIG,
  ablationConfigDiff,
  type AblationConfigSnapshot,
  type AblationVariable,
} from '../../../packages/shared/src/eval/ablation-contract';

afterEach(() => {
  vi.restoreAllMocks();
});

/** 受控桩适配器的构造选项 */
interface StubOptions {
  /** 该桩声明支持的消融变量；缺省表示不声明任何变量可达 */
  supportedVariables?: AblationVariable[];
  /** 不支持变量的原因文本 */
  unsupportedReasons?: Partial<Record<AblationVariable, string>>;
  /** 每题时延偏移 */
  latencyOffset?: number;
  /** 每题 Token 偏移 */
  tokenOffset?: number;
  /** 用量是否估算 */
  usageEstimated?: boolean;
  /** 每题质检执行事实；缺省表示不产出该字段 */
  evaluatorExecuted?: boolean | ((caseId: string) => boolean | undefined);
}

/** 桩适配器工厂的调用记录 */
interface StubCall {
  config: AblationConfigSnapshot;
  executeCount: number;
}

/**
 * 构造受控桩适配器：真实种类 + 回放轨迹 + 真实能力集合，不调模型。
 * 逐组创建实例，配置固定在实例闭包内。
 */
function createControlledStub(
  options: StubOptions
): import('../../../packages/shared/src/eval/case-executor').CaseExecutor {
  const base = createDryRunReplayAdapter();
  return {
    kind: 'real',
    provenance: 'real-execution',
    declaredCapabilities: REAL_ADAPTER_CAPABILITIES,
    ...(options.supportedVariables
      ? {
          variableReachability: {
            supportedVariables: new Set(options.supportedVariables),
            unsupportedReasons: options.unsupportedReasons,
          },
        }
      : {}),
    executeCase(testCase: any) {
      const execution = base.executeCase(testCase) as any;
      const evaluatorExecuted =
        typeof options.evaluatorExecuted === 'function'
          ? options.evaluatorExecuted(testCase.id)
          : options.evaluatorExecuted;
      return {
        ...execution,
        latencyMs: execution.latencyMs + (options.latencyOffset ?? 0),
        usage: {
          ...execution.usage,
          totalTokens: execution.usage.totalTokens + (options.tokenOffset ?? 0),
        },
        usageEstimated: options.usageEstimated ?? execution.usageEstimated,
        appliedConfig: undefined,
        evaluatorExecuted,
      };
    },
  };
}

/** 采集 console.log 输出 */
function captureLogs(): { lines: string[]; readonly text: string; restore: () => void } {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map((a) => String(a)).join(' '));
  });
  return {
    lines,
    get text() {
      return lines.join('\n');
    },
    restore: () => spy.mockRestore(),
  };
}

/** 三组星形配置：基准组 + 无规划组 + 无精排组 */
function threeStarGroups(): AblationGroup[] {
  return [
    { label: '基准组', configSnapshot: { ...BASELINE_ABLATION_CONFIG } },
    {
      label: '无规划组',
      configSnapshot: { ...BASELINE_ABLATION_CONFIG, enablePlanning: false },
      switchedVariable: 'enablePlanning',
    },
    {
      label: '无精排组',
      configSnapshot: { ...BASELINE_ABLATION_CONFIG, disableRerank: true },
      switchedVariable: 'disableRerank',
    },
  ];
}

/** 造一组「跳过全部 plan_created」的轨迹改写 */
function stripPlans(_caseId: string, events: any[]): any[] {
  return events.filter((e) => e.type !== 'plan_created');
}

/** 造一组「只保留第一题 plan_created」的轨迹改写 */
function stripPlansExceptFirst(caseId: string, events: any[]): any[] {
  if (caseId !== 'plan-001') return stripPlans(caseId, events);
  return events;
}

/** 按组返回不同变体的受控桩 */
function stubByConfig(options: {
    transform?: (caseId: string, events: any[]) => any[];
    latencyOffset?: number;
    tokenOffset?: number;
    usageEstimated?: boolean;
    evaluatorExecuted?: boolean | ((caseId: string) => boolean | undefined);
  }) {
    return (config: AblationConfigSnapshot) => {
      // transform 只作用于对照组：基准组必须保留原轨迹，否则规划守卫会被误触发
      const stub = createControlledStub(
        {
          supportedVariables: ['enablePlanning', 'disableRerank', 'disableEvaluator'],
          latencyOffset: options.latencyOffset,
          tokenOffset: options.tokenOffset,
          usageEstimated: options.usageEstimated,
        });
      const isControl = config.enablePlanning === false;
      return {
        ...stub,
        async executeCase(testCase: any) {
          const execution = (await stub.executeCase(testCase)) as any;
          // transform 只作用于对照组：基准组必须保留原轨迹，否则规划守卫会被误触发
          const events =
            isControl && options.transform
              ? options.transform(testCase.id, execution.traceEvents)
              : execution.traceEvents;
          return {
            ...execution,
            traceEvents: events,
            latencyMs: execution.latencyMs + (isControl ? (options.latencyOffset ?? 0) : 0),
            usage: {
              ...execution.usage,
              totalTokens:
                execution.usage.totalTokens + (isControl ? (options.tokenOffset ?? 0) : 0),
            },
            usageEstimated: options.usageEstimated ?? execution.usageEstimated,
            evaluatorExecuted:
              typeof options.evaluatorExecuted === 'function'
                ? options.evaluatorExecuted(testCase.id)
                : options.evaluatorExecuted,
          };
        },
      };
    };
  }


describe('TC01: 消融入口显式说明落入的档位', () => {
  it('TC01-1: 无参数运行时输出回放档说明', async () => {
    const logs = captureLogs();
    const argv = process.argv;
    process.argv = [...argv, '--ablation-no-flag'];
    try {
      await (await import('../ablation')).main();
    } finally {
      process.argv = argv;
      logs.restore();
    }
    expect(logs.text).toContain('未指定 `--confirm-real-run` → 按回放档执行（只验编排，不产生实验结论）');
  });

  it('TC01-2: --dry-run 运行时输出回放档说明', async () => {
    const logs = captureLogs();
    const argv = process.argv;
    process.argv = [...argv, '--dry-run'];
    try {
      await (await import('../ablation')).main();
    } finally {
      process.argv = argv;
      logs.restore();
    }
    expect(logs.text).toContain('未指定 `--confirm-real-run` → 按回放档执行（只验编排，不产生实验结论）');
  });

  it('TC01-3: 回放档输出含真实档用法提示', async () => {
    const logs = captureLogs();
    const argv = process.argv;
    process.argv = [...argv, '--dry-run'];
    try {
      await (await import('../ablation')).main();
    } finally {
      process.argv = argv;
      logs.restore();
    }
    expect(logs.text).toContain('pnpm eval:agent:ablation --confirm-real-run');
  });

  it('TC01-4: 反例——真实档输出不含回放档说明', async () => {
    const logs = captureLogs();
    const argv = process.argv;
    process.argv = [...argv, '--confirm-real-run'];
    try {
      // 反例必须走与正例同一条被测路径（main），否则负向断言恒成立；
      // 适配器工厂注入桩，避免真实档调用真实模型
      const { main } = await import('../ablation');
      await main({
        adapterFactory: () =>
          createControlledStub(
            { supportedVariables: ['enablePlanning'] }),
      });
    } finally {
      process.argv = argv;
      logs.restore();
    }
    expect(logs.text).not.toContain('未指定 `--confirm-real-run` → 按回放档执行（只验编排，不产生实验结论）');
    // 真实档的档位说明必须出现，证明本用例确实走进了 main 的真实档分支
    expect(logs.text).toContain('已指定 `--confirm-real-run` → 按真实档执行');
  });

  it('TC01-5: 档位说明出现在矩阵标题之前', async () => {
    const logs = captureLogs();
    const argv = process.argv;
    process.argv = [...argv, '--dry-run'];
    try {
      await (await import('../ablation')).main();
    } finally {
      process.argv = argv;
      logs.restore();
    }
    const noticeIndex = logs.lines.findIndex((l) => l.includes('按回放档执行'));
    const matrixIndex = logs.lines.findIndex((l) => l.includes('Ablation Matrix'));
    expect(noticeIndex).toBeGreaterThanOrEqual(0);
    expect(matrixIndex).toBeGreaterThanOrEqual(0);
    expect(noticeIndex).toBeLessThan(matrixIndex);
  });
});

describe('TC02: 回放档只输出配置快照与回放声明', () => {
  it('TC02-1: 回放档输出含基准组与无规划组两个组名', async () => {
    const result = await runAblationSuite({ isDryRun: true });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).toContain('基准组');
    expect(logs.text).toContain('无规划组');
  });

  it('TC02-2: 回放档输出各组三开关快照', async () => {
    const result = await runAblationSuite({ isDryRun: true });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).toContain('Rerank:true / Eval:true / Plan:true');
    expect(logs.text).toContain('Rerank:true / Eval:true / Plan:false');
  });

  it('TC02-3: 回放档输出含回放声明', async () => {
    const result = await runAblationSuite({ isDryRun: true });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).toContain('回放不应用开关，Δ 恒为 0 属预期，非实验结论');
  });

  it('TC02-4: 回放档输出不含任何指标列', async () => {
    const result = await runAblationSuite({ isDryRun: true });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).not.toMatch(/\d%/);
    expect(logs.text).not.toMatch(/\d\s*ms/);
    expect(logs.text).not.toMatch(/¥\s*\d/);
    // Δ 只能出现在「Δ 恒为 0 属预期」的声明句里，不得出现任何带数值的 Δ 列
    expect(logs.text).not.toMatch(/Δ\s*[=:：]\s*-?\d/);
    const noticeLines = logs.lines.filter((l) => l.includes('Δ'));
    expect(noticeLines.length).toBeGreaterThan(0);
    for (const line of noticeLines) {
      expect(line).toContain('Δ 恒为 0 属预期');
    }
  });

  it('TC02-5: 反例——真实档输出命中同一检测手段', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      // 桩必须声明可达性，否则对照组被跳过、差值列为空，检测手段就命中不到
      adapterFactory: () =>
        createControlledStub(
          { supportedVariables: ['enablePlanning'] }),
    });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(result.runs.length).toBe(2);
    expect(result.deltas.length).toBe(1);
    // 同一套检测手段必须同时命中「百分数」与「带数值的 Δ 列」两种形态
    expect(logs.text).toMatch(/\d%/);
    expect(logs.text).toMatch(/Δ\s*[=:：]\s*-?\d/);
  });
});

describe('TC03: 默认套件为基准组 vs 无规划组', () => {
  it('TC03-1: 默认套件恰有 2 组', async () => {
    const result = await runAblationSuite({ isDryRun: true });
    expect(result.runs.length).toBe(2);
  });

  it('TC03-2: 恰有 1 组处于基准态', async () => {
    const result = await runAblationSuite({ isDryRun: true });
    const baselines = result.runs.filter(
      (r) => ablationConfigDiff(r.configSnapshot, BASELINE_ABLATION_CONFIG).length === 0
    );
    expect(baselines.length).toBe(1);
  });

  it('TC03-3: 对照组与基准组恰差 1 个开关且为 enablePlanning', async () => {
    const result = await runAblationSuite({ isDryRun: true });
    const baseline = result.runs.find(
      (r) => ablationConfigDiff(r.configSnapshot, BASELINE_ABLATION_CONFIG).length === 0
    )!;
    const control = result.runs.find((r) => r !== baseline)!;
    const diff = ablationConfigDiff(control.configSnapshot, baseline.configSnapshot);
    expect(diff.length).toBe(1);
    expect(diff[0]).toBe('enablePlanning');
  });

  it('TC03-4: 默认套件无任何组关闭精排或质检', async () => {
    const result = await runAblationSuite({ isDryRun: true });
    for (const r of result.runs) {
      expect(r.configSnapshot.disableRerank).toBe(false);
      expect(r.configSnapshot.disableEvaluator).toBe(false);
    }
  });

  it('TC03-5: 真实档输出列出适配器声明的不可达变量及原因', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: () =>
        createControlledStub(
          {
            supportedVariables: ['enablePlanning'],
            unsupportedReasons: {
              disableRerank: 'SENTINEL-RERANK-A',
              disableEvaluator: 'SENTINEL-EVAL-A',
            },
          }),
    });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).toContain('SENTINEL-RERANK-A');
    expect(logs.text).toContain('SENTINEL-EVAL-A');
    expect(logs.text).toContain('disableRerank');
    expect(logs.text).toContain('disableEvaluator');
  });

  it('TC03-6: 反例——原因随适配器声明变化而非写死', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: () =>
        createControlledStub(
          {
            supportedVariables: ['enablePlanning'],
            unsupportedReasons: {
              disableRerank: 'SENTINEL-RERANK-B',
              disableEvaluator: 'SENTINEL-EVAL-B',
            },
          }),
    });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).toContain('SENTINEL-RERANK-B');
    expect(logs.text).not.toContain('SENTINEL-RERANK-A');
  });
});

describe('TC04: 非法消融配置整套件报错且零组执行', () => {
  /** 真实档 + 计数桩：工厂调用次数与 executeCase 调用次数都必须为 0 */
  async function expectRejected(groups: AblationGroup[]) {
    let factoryCalls = 0;
    let executeCalls = 0;
    await expect(
      runAblationSuite({
        isDryRun: false,
        confirmRealRun: true,
        groups,
        adapterFactory: () => {
          factoryCalls += 1;
          return {
            kind: 'real',
            provenance: 'real-execution',
            executeCase() {
              executeCalls += 1;
              return {
                traceEvents: [],
                missingFacts: [],
                usage: { totalTokens: 0 },
                latencyMs: 0,
                usageEstimated: true,
                provenance: 'replay',
              };
            },
          };
        },
      })
    ).rejects.toThrow(/ABLATION_CONTRACT_INVALID/);
    expect(factoryCalls).toBe(0);
    expect(executeCalls).toBe(0);
  }

  it('TC04-1: 非法开关键被拒绝且零组执行', async () => {
    const groups = defaultAblationGroups();
    (groups[1].configSnapshot as Record<string, unknown>).disableCache = true;
    await expectRejected(groups);
  });

  it('TC04-2: 缺开关键被拒绝且零组执行', async () => {
    const groups = defaultAblationGroups();
    delete (groups[1].configSnapshot as Record<string, unknown>).enablePlanning;
    await expectRejected(groups);
  });

  it('TC04-3: 开关值非布尔被拒绝且零组执行', async () => {
    const groups = defaultAblationGroups();
    (groups[1].configSnapshot as Record<string, unknown>).enablePlanning = 'yes';
    await expectRejected(groups);
  });

  it('TC04-4: 无基准态组被拒绝且零组执行', async () => {
    const groups = defaultAblationGroups();
    groups[0].configSnapshot.enablePlanning = false;
    await expectRejected(groups);
  });

  it('TC04-5: 两个基准态组被拒绝且零组执行', async () => {
    const groups = defaultAblationGroups();
    groups[1].configSnapshot = { ...BASELINE_ABLATION_CONFIG };
    await expectRejected(groups);
  });

  it('TC04-6: 对照组与基准组相差 2 个开关被拒绝且零组执行', async () => {
    const groups = defaultAblationGroups();
    groups[1].configSnapshot = {
      ...BASELINE_ABLATION_CONFIG,
      enablePlanning: false,
      disableEvaluator: true,
    };
    await expectRejected(groups);
  });

  it('TC04-7: 两个对照组切换同一开关被拒绝且零组执行', async () => {
    const groups = [
      { label: '基准组', configSnapshot: { ...BASELINE_ABLATION_CONFIG } },
      {
        label: '无规划组 A',
        configSnapshot: { ...BASELINE_ABLATION_CONFIG, enablePlanning: false },
        switchedVariable: 'enablePlanning' as AblationVariable,
      },
      {
        label: '无规划组 B',
        configSnapshot: { ...BASELINE_ABLATION_CONFIG, enablePlanning: false },
        switchedVariable: 'enablePlanning' as AblationVariable,
      },
    ];
    await expectRejected(groups);
  });

  it('TC04-8: 回放档同样拒绝非法配置', async () => {
    const groups = defaultAblationGroups();
    groups[1].configSnapshot = {
      ...BASELINE_ABLATION_CONFIG,
      enablePlanning: false,
      disableEvaluator: true,
    };
    await expect(runAblationSuite({ isDryRun: true, groups })).rejects.toThrow(
      /ABLATION_CONTRACT_INVALID/
    );
  });

  it('TC04-9: 反例——3 组星形配置通过校验', () => {
    expect(() => validateAblationGroups(threeStarGroups())).not.toThrow();
  });

  it('TC04-10: 反例——4 组星形配置通过校验', () => {
    const groups = [
      { label: '基准组', configSnapshot: { ...BASELINE_ABLATION_CONFIG } },
      {
        label: '无规划组',
        configSnapshot: { ...BASELINE_ABLATION_CONFIG, enablePlanning: false },
        switchedVariable: 'enablePlanning' as AblationVariable,
      },
      {
        label: '无精排组',
        configSnapshot: { ...BASELINE_ABLATION_CONFIG, disableRerank: true },
        switchedVariable: 'disableRerank' as AblationVariable,
      },
      {
        label: '无质检组',
        configSnapshot: { ...BASELINE_ABLATION_CONFIG, disableEvaluator: true },
        switchedVariable: 'disableEvaluator' as AblationVariable,
      },
    ];
    expect(() => validateAblationGroups(groups)).not.toThrow();
  });

  it('TC04-11: 标注的切换变量与配置差分不一致时被拒绝', async () => {
    const groups = defaultAblationGroups();
    // 配置差分显示实际切换 enablePlanning，标注却写 disableRerank
    groups[1].switchedVariable = 'disableRerank';
    await expect(runAblationSuite({ isDryRun: true, groups })).rejects.toThrow(
      /标注切换变量.*但配置差分显示实际切换/
    );
  });

  it('TC04-12: 标注与配置差分一致时通过校验', () => {
    const groups = defaultAblationGroups();
    groups[1].switchedVariable = 'enablePlanning';
    expect(() => validateAblationGroups(groups)).not.toThrow();
  });

  it('TC04-13: 反例——缺省标注不触发差分一致性校验（差分仍是唯一事实来源）', async () => {
    // 不写标注时，组切换的变量仍从配置差分推导 ⇒ 可达性跳过与差值归属同源
    const groups = defaultAblationGroups();
    delete (groups[1] as { switchedVariable?: AblationVariable }).switchedVariable;
    let factoryCalls = 0;
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      groups,
      adapterFactory: () => {
        factoryCalls += 1;
        return createControlledStub(
          { supportedVariables: ['enablePlanning'] });
      },
    });
    // 缺省标注不被拒；对照组按差分推导出的 enablePlanning 执行 ⇒ 两组都跑
    expect(factoryCalls).toBe(2);
    expect(result.runs.length).toBe(2);
    expect(result.skippedGroups.length).toBe(0);
    expect(result.deltas.length).toBe(1);
    expect(result.deltas[0].variable).toBe('enablePlanning');
  });
});

describe('TC12: 缺省真实档按组创建适配器实例', () => {
  it('TC12-1: 缺省路径下每组各得一个适配器实例，配置随组不同', async () => {
    // 缺省路径（pnpm eval:agent:ablation --confirm-real-run）此前只创建一个无参适配器
    // 并在所有组间复用，导致无规划组实际收到的仍是 enablePlanning=true。
    // 断言口径：被创建实例收到的配置里，enablePlanning=false 的恰有一个、true 的恰有一个。
    const createdConfigs: AblationConfigSnapshot[] = [];
    vi.doMock('../../../apps/web/src/eval/case-executor/index.ts', () => ({
      createRealAgentAdapter: (config: AblationConfigSnapshot) => {
        createdConfigs.push({ ...config });
        return createControlledStub(
          { supportedVariables: ['enablePlanning'] });
      },
    }));
    vi.resetModules();
    try {
      const { runAblationSuite: runFresh } = await import('../ablation');
      const result = await runFresh({ isDryRun: false, confirmRealRun: true });
      expect(result.runs.length).toBe(2);
      expect(createdConfigs.length).toBe(2);
      expect(createdConfigs.filter((c) => c.enablePlanning === false).length).toBe(1);
      expect(createdConfigs.filter((c) => c.enablePlanning === true).length).toBe(1);
    } finally {
      vi.doUnmock('../../../apps/web/src/eval/case-executor/index.ts');
      vi.resetModules();
    }
  });
});

describe('TC05: 真实档跳过适配器未声明支持的对照组', () => {
  it('TC05-1: 未声明支持的变量对应组不执行', async () => {
    const calls: StubCall[] = [];
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      groups: threeStarGroups(),
      adapterFactory: (config) => {
        const call: StubCall = { config, executeCount: 0 };
        calls.push(call);
        const stub = createControlledStub({ supportedVariables: ['enablePlanning'] });
        return {
          ...stub,
          async executeCase(testCase: any) {
            call.executeCount += 1;
            return stub.executeCase(testCase);
          },
        };
      },
    });
    // 第三个组对应 disableRerank，桩不支持 ⇒ 其实例不得执行任何用例
    const noRerankCall = calls.find(
      (c) => c.config.disableRerank === true
    )!;
    expect(noRerankCall).toBeDefined();
    expect(noRerankCall.executeCount).toBe(0);
  });

  it('TC05-2: 实际执行的组恰为基准组与无规划组', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      groups: threeStarGroups(),
      adapterFactory: () =>
        createControlledStub({ supportedVariables: ['enablePlanning'] }),
    });
    expect(result.runs.length).toBe(2);
  });

  it('TC05-3: 跳过组记录变量与原因', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      groups: threeStarGroups(),
      adapterFactory: () =>
        createControlledStub(
          {
            supportedVariables: ['enablePlanning'],
            unsupportedReasons: { disableRerank: 'SENTINEL-SKIP-REASON' },
          }),
    });
    expect(result.skippedGroups.length).toBe(1);
    expect(result.skippedGroups[0].variable).toBe('disableRerank');
    expect(result.skippedGroups[0].reason).toBe('SENTINEL-SKIP-REASON');
  });

  it('TC05-4: 输出标注实际执行组数', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      groups: threeStarGroups(),
      adapterFactory: () =>
        createControlledStub({ supportedVariables: ['enablePlanning'] }),
    });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).toContain('实际执行 2 组 / 共 3 组');
  });

  it('TC05-5: 反例——桩支持全部变量时全部组都执行', async () => {
    const calls: StubCall[] = [];
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      groups: threeStarGroups(),
      adapterFactory: (config) => {
        const call: StubCall = { config, executeCount: 0 };
        calls.push(call);
        const stub = createControlledStub({
          supportedVariables: ['enablePlanning', 'disableRerank', 'disableEvaluator'],
        });
        return {
          ...stub,
          async executeCase(testCase: any) {
            call.executeCount += 1;
            return stub.executeCase(testCase);
          },
        };
      },
    });
    expect(result.runs.length).toBe(3);
    const datasetSize = loadBenchmarkDataset().cases.length;
    const noRerankCall = calls.find((c) => c.config.disableRerank === true)!;
    expect(noRerankCall.executeCount).toBe(datasetSize);
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).toContain('实际执行 3 组 / 共 3 组');
  });

  it('TC05-6: 桩完全不声明可达性时只执行基准组', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      groups: threeStarGroups(),
      adapterFactory: () => createControlledStub({}),
    });
    expect(result.runs.length).toBe(1);
    expect(result.skippedGroups.length).toBe(2);
    for (const skipped of result.skippedGroups) {
      expect(skipped.reason.length).toBeGreaterThan(0);
    }
  });

  it('TC05-7: 回放档不做可达性跳过', async () => {
    const result = await runAblationSuite({
      isDryRun: true,
      groups: threeStarGroups(),
    });
    expect(result.runs.length).toBe(3);
  });
});

describe('TC06: 开关注入探针透传到每题结果', () => {
  it('TC06-1: 桩工厂收到的配置恰为一份基准态与一份无规划', async () => {
    const calls: StubCall[] = [];
    await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: (config) => {
        calls.push({ config, executeCount: 0 });
        return createControlledStub({});
      },
    });
    expect(calls.length).toBe(2);
    expect(calls.filter((c) => c.config.enablePlanning === false).length).toBe(1);
    expect(calls.filter((c) => c.config.enablePlanning === true).length).toBe(1);
  });

  it('TC06-2: 每题结果带执行端收到的配置', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: (config) => {
        const stub = createControlledStub({ supportedVariables: ['enablePlanning'] });
        return {
          ...stub,
          async executeCase(testCase: any) {
            const execution = (await stub.executeCase(testCase)) as any;
            return { ...execution, appliedConfig: { ...config } };
          },
        };
      },
    });
    const control = result.runs.find(
      (r) => ablationConfigDiff(r.configSnapshot, BASELINE_ABLATION_CONFIG).length === 1
    );
    const datasetSize = loadBenchmarkDataset().cases.length;
    expect(control).toBeDefined();
    expect(control!.caseResults.length).toBe(datasetSize);
    for (const c of control!.caseResults) {
      expect(c.appliedConfig?.enablePlanning).toBe(false);
    }
  });

  it('TC06-3: 基准组每题结果带基准态配置', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: (config) => {
        const stub = createControlledStub({ supportedVariables: ['enablePlanning'] });
        return {
          ...stub,
          async executeCase(testCase: any) {
            const execution = (await stub.executeCase(testCase)) as any;
            return { ...execution, appliedConfig: { ...config } };
          },
        };
      },
    });
    const baseline = result.runs.find(
      (r) => ablationConfigDiff(r.configSnapshot, BASELINE_ABLATION_CONFIG).length === 0
    );
    const datasetSize = loadBenchmarkDataset().cases.length;
    expect(baseline).toBeDefined();
    expect(baseline!.caseResults.length).toBe(datasetSize);
    for (const c of baseline!.caseResults) {
      expect(c.appliedConfig?.enablePlanning).toBe(true);
    }
  });
});

describe('TC08: 真实档矩阵输出绝对值与基于执行事实的 Δ', () => {
  it('TC08-1: 两组轨迹完全相同时三个 Δ 均为 0', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({}),
    });
    expect(result.deltas.length).toBe(1);
    expect(result.deltas[0].delta.passRateDelta).toBe(0);
    expect(result.deltas[0].delta.avgLatencyMsDelta).toBe(0);
    expect(result.deltas[0].delta.totalTokensDelta).toBe(0);
  });

  it('TC08-2: 对照组去掉计划后规划类子集 Δ 等于负的基准规划通过率', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({ transform: stripPlans }),
    });
    const baseline = result.runs.find(
      (r) => ablationConfigDiff(r.configSnapshot, BASELINE_ABLATION_CONFIG).length === 0
    )!;
    const baselinePlanning = baseline.caseResults.filter((c) => c.category === 'planning');
    const baselineScored = baselinePlanning.filter(
      (c) => c.status === 'passed' || c.status === 'failed'
    );
    const baselineRate = baselineScored.filter((c) => c.status === 'passed').length / baselineScored.length;
    expect(baselineRate).toBeGreaterThan(0);
    expect(result.deltas[0].delta.planningPassRateDelta).toBe(
      Number((0 - baselineRate).toFixed(6))
    );
  });

  it('TC08-3: 全量通过率 Δ 等于两组通过率之差', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({ transform: stripPlans }),
    });
    const baseline = result.runs.find(
      (r) => ablationConfigDiff(r.configSnapshot, BASELINE_ABLATION_CONFIG).length === 0
    )!;
    const control = result.runs.find(
      (r) => ablationConfigDiff(r.configSnapshot, BASELINE_ABLATION_CONFIG).length === 1
    )!;
    expect(result.deltas[0].delta.passRateDelta).toBe(
      Number((control.passRate - baseline.passRate).toFixed(6))
    );
  });

  it('TC08-4: 对照组每题少 100ms 时平均时延 Δ 为 -100', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({ latencyOffset: -100 }),
    });
    expect(result.deltas[0].delta.avgLatencyMsDelta).toBe(-100);
  });

  it('TC08-5: 对照组每题少 50 Token 时总 Token Δ 等于 -50 * datasetSize (-1950)', async () => {
    const datasetSize = loadBenchmarkDataset().cases.length;
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({ tokenOffset: -50 }),
    });
    expect(result.deltas[0].delta.totalTokensDelta).toBe(-50 * datasetSize);
    expect(result.deltas[0].delta.totalTokensDelta).toBe(-1950);
  });

  it('TC08-6: 已评分为 0 时通过率 Δ 不可计算而时延 Δ 仍为数值', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: () => ({
        kind: 'real',
        provenance: 'real-execution',
        declaredCapabilities: new Set<string>(),
        variableReachability: {
          supportedVariables: new Set<AblationVariable>([
            'enablePlanning',
            'disableRerank',
            'disableEvaluator',
          ]),
        },
        async executeCase(testCase: any) {
          return {
            traceEvents: [],
            missingFacts: [],
            usage: { totalTokens: 10 },
            latencyMs: 100,
            usageEstimated: true,
            provenance: 'real-execution',
          };
        },
      }),
    });
    const delta = result.deltas[0].delta;
    expect(delta.passRateDelta).toBeNull();
    expect(delta.planningPassRateDelta).toBeNull();
    expect(delta.avgLatencyMsDelta).toBe(0);
    // 守卫不触发（基准组规划题全部未评分 ⇒ 无从判断变量是否有生效机会）
    expect(delta.unavailableReason).toBeUndefined();
    // 但必须显式标注观测缺口，不得让读者把「无从判断」误读成「变量无影响」
    expect(delta.planningObservationGap).toContain('全部未评分');
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).toContain('全部未评分');
    // 输出层必须把不可计算的通过率 Δ 渲染为不可计算占位 `—`，不得以 0 冒充
    // （UnmeasurableMetric 契约：不可计算 ≠ 零值）
    const deltaLine = logs.lines.find((l) => l.includes('全量通过率 Δ='));
    expect(deltaLine).toBeDefined();
    expect(deltaLine).toContain('全量通过率 Δ=—');
    expect(deltaLine).toContain('规划类子集 Δ=—');
    // 反例：数值型 Δ 不得被渲染成 `—`（防止把「有值」也误标为不可计算）
    expect(deltaLine).not.toMatch(/全量通过率 Δ=0(?!\.)/);
  });

  it('TC08-7: 用量含估算时总 Token Δ 标注含估算用量', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({ usageEstimated: true }),
    });
    expect(result.deltas[0].delta.usageEstimated).toBe(true);
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).toContain('含估算用量');
  });

  it('TC08-8: 反例——用量非估算时不含该标注', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({ usageEstimated: false }),
    });
    expect(result.deltas[0].delta.usageEstimated).toBe(false);
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).not.toContain('含估算用量');
  });

  it('TC08-9: 矩阵展示的绝对值与组摘要一致', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({}),
    });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    for (const r of result.runs) {
      expect(logs.text).toContain(`${(r.passRate * 100).toFixed(1)}%`);
      expect(logs.text).toContain(`${r.avgLatencyMs.toFixed(0)}ms`);
      expect(logs.text).toContain(String(r.totalTokens));
      // 三态计数列：已评分/未评分/执行错误 必须与组摘要一致
      expect(logs.text).toContain(
        `${String(r.scoredCases).padStart(4)}/${String(r.unscoredCases).padStart(4)}/${String(r.executionErrors).padStart(4)}`
      );
    }
  });

  it('TC08-10: 质检执行题数按上报事实统计', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({
        evaluatorExecuted: (caseId: string) =>
          ['plan-001', 'plan-002', 'plan-003'].includes(caseId) ? true : false,
      }),
    });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    const datasetSize = loadBenchmarkDataset().cases.length;
    expect(logs.text).toContain('质检节点执行题数');
    expect(logs.text).toContain(`3/${datasetSize}`);
  });

  it('TC08-11: 反例——未上报质检事实时显示不可计算而非 0', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({}),
    });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    const evaluatorLines = logs.lines.filter((l) => l.includes('质检节点执行题数'));
    expect(evaluatorLines.length).toBeGreaterThan(0);
    expect(logs.text).toContain('质检节点执行题数:');
    // 未上报事实时必须显示不可计算占位，而不是 0 或空串
    expect(logs.text).toMatch(/质检节点执行题数[\s\S]*?:\s*—/);
    expect(logs.text).not.toContain('0/40');
  });

  it('TC08-12: 规划类子集 Δ 附裁决定义说明', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({}),
    });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).toContain('主要由裁决定义决定，不构成规划节点架构收益的证据');
  });

  it('TC08-13: 输出强制标注单次运行不构成结论', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({}),
    });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).toContain('单次运行，未做重复采样，Δ 不构成结论，仅作方向性参考');
  });
});

describe('TC09: 规划守卫——基准组规划题无计划时 Δ 不可计算', () => {
  it('TC09-1: 基准组无计划时四个 Δ 全部为空值', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: (config: AblationConfigSnapshot) => {
        const stub = createControlledStub(
          { supportedVariables: ['enablePlanning', 'disableRerank', 'disableEvaluator'] });
        const isControl = config.enablePlanning === false;
        return {
          ...stub,
          async executeCase(testCase: any) {
            const execution = (await stub.executeCase(testCase)) as any;
            return {
              ...execution,
              traceEvents: isControl ? stripPlans(testCase.id, execution.traceEvents) : stripPlans(testCase.id, execution.traceEvents),
            };
          },
        };
      },
    });
    const delta = result.deltas[0].delta;
    expect(delta.passRateDelta).toBeNull();
    expect(delta.planningPassRateDelta).toBeNull();
    expect(delta.avgLatencyMsDelta).toBeNull();
    expect(delta.totalTokensDelta).toBeNull();
    expect(delta.unavailableReason).toContain('变量无生效机会');
  });

  it('TC09-2: 输出写明变量无生效机会', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: (config: AblationConfigSnapshot) => {
        const stub = createControlledStub(
          { supportedVariables: ['enablePlanning', 'disableRerank', 'disableEvaluator'] });
        return {
          ...stub,
          async executeCase(testCase: any) {
            const execution = (await stub.executeCase(testCase)) as any;
            return { ...execution, traceEvents: stripPlans(testCase.id, execution.traceEvents) };
          },
        };
      },
    });
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).toContain('变量无生效机会：基准组规划类题未产出任何计划');
  });

  it('TC09-3: 反例——基准组产出计划时四个 Δ 都是数值', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: stubByConfig({ transform: stripPlans }),
    });
    const delta = result.deltas[0].delta;
    expect(delta.passRateDelta).not.toBeNull();
    expect(delta.planningPassRateDelta).not.toBeNull();
    expect(delta.avgLatencyMsDelta).not.toBeNull();
    expect(delta.totalTokensDelta).not.toBeNull();
    expect(delta.unavailableReason).toBeUndefined();
    // 守卫未触发时，输出层不得出现「变量无生效机会」文案
    const logs = captureLogs();
    try {
      printAblationMatrix(result);
    } finally {
      logs.restore();
    }
    expect(logs.text).not.toContain('变量无生效机会');
  });

  it('TC09-4: 边界——基准组恰好 1 题产出计划时守卫通过', async () => {
    const result = await runAblationSuite({
      isDryRun: false,
      confirmRealRun: true,
      adapterFactory: (config: AblationConfigSnapshot) => {
        const stub = createControlledStub(
          { supportedVariables: ['enablePlanning', 'disableRerank', 'disableEvaluator'] });
        const isControl = config.enablePlanning === false;
        return {
          ...stub,
          async executeCase(testCase: any) {
            const execution = (await stub.executeCase(testCase)) as any;
            return {
              ...execution,
              traceEvents: isControl
                ? stripPlans(testCase.id, execution.traceEvents)
                : stripPlansExceptFirst(testCase.id, execution.traceEvents),
            };
          },
        };
      },
    });
    const delta = result.deltas[0].delta;
    // 四个 Δ 都必须是数值，不能只看其中一个
    expect(delta.passRateDelta).not.toBeNull();
    expect(delta.planningPassRateDelta).not.toBeNull();
    expect(delta.avgLatencyMsDelta).not.toBeNull();
    expect(delta.totalTokensDelta).not.toBeNull();
    expect(delta.unavailableReason).toBeUndefined();
  });
});
