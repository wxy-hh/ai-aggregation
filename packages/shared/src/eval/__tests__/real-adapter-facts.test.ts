import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_FINISH_REASON_SENTRY,
  extractFinishFacts,
  REAL_ADAPTER_CAPABILITIES,
} from '../real-adapter-facts';

/**
 * 生产智能体编排器源文件路径：从本测试文件向上查找仓库根（以 pnpm-workspace.yaml 为标志），
 * 再拼接到 apps/web 生产源码。避免依赖 vitest 的 cwd 或 __dirname 层级假设。
 */
function resolveRepoRoot(startDir: string): string {
  let current = startDir;
  for (let depth = 0; depth < 10; depth += 1) {
    if (existsSync(path.join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error(`未找到仓库根（自 ${startDir} 向上无 pnpm-workspace.yaml）`);
}

const AGENT_RUNNER_SOURCE = path.join(
  resolveRepoRoot(__dirname),
  'apps/web/src/app/api/chat/_lib/agent/agent-runner.ts'
);

/**
 * 生产真实形状：正常空完成 = failed + 空完成哨兵 reason + 无正文 + 无本地超时。
 * 夹具直接写生产字面量（不引用被测常量），否则常量缺省会让夹具退化成
 * 「不带 reason」的旧形状，重现「测试自己造的形状正确、生产形状错误」的假绿陷阱。
 */
const PRODUCTION_EMPTY_FINISH_REASON = 'agent 未产生任何回答内容';

function normalEmptyFinishFixture() {
  return {
    outcome: 'failed' as const,
    reason: PRODUCTION_EMPTY_FINISH_REASON,
    usage: null,
    durationMs: 4200,
    outputText: '',
  };
}

describe('工单 06: 正常空完成按哨兵 reason 识别', () => {
  it('TC01-1: 生产真实形状（failed + 哨兵 reason + 空正文）判为执行成功', () => {
    const facts = extractFinishFacts(normalEmptyFinishFixture());
    expect(facts.executionSucceeded).toBe(true);
    expect(facts.abnormalReason).toBeUndefined();
  });

  it('TC01-2: 同形但 reason 为真实异常文案，判为执行错误', () => {
    const facts = extractFinishFacts({
      ...normalEmptyFinishFixture(),
      reason: 'TypeError: upstream connection reset',
    });
    expect(facts.executionSucceeded).toBe(false);
    expect(facts.abnormalReason).toBe('error');
  });

  it('TC01-3: 本地超时 / 中止 / 成功三类的归类不因哨兵分支改变', () => {
    expect(
      extractFinishFacts({ ...normalEmptyFinishFixture(), localTimedOut: true }).abnormalReason
    ).toBe('timeout');
    expect(
      extractFinishFacts({ ...normalEmptyFinishFixture(), outcome: 'partial' }).abnormalReason
    ).toBe('aborted');
    expect(
      extractFinishFacts({ ...normalEmptyFinishFixture(), outcome: 'success' }).executionSucceeded
    ).toBe(true);
  });

  it('TC01-4: reason 字段缺省（无该字段）仍按原判据归为正常空完成', () => {
    const facts = extractFinishFacts({
      outcome: 'failed' as const,
      usage: null,
      durationMs: 10,
      outputText: '',
    });
    expect(facts.executionSucceeded).toBe(true);
    expect(facts.abnormalReason).toBeUndefined();
  });

  it('TC01-5: 哨兵分支不误伤正常成功（success + 哨兵字面量的防御性类别）', () => {
    const facts = extractFinishFacts({
      outcome: 'success' as const,
      reason: PRODUCTION_EMPTY_FINISH_REASON,
      usage: null,
      durationMs: 100,
    });
    expect(facts.executionSucceeded).toBe(true);
    expect(facts.abnormalReason).toBeUndefined();
  });
});

describe('工单 07: 能力集合新形状（红灯先行，实现前该组必红）', () => {
  it('TC03-1/2: 能力集合恰含 plan_created 与 final_answer，四项能力外事实不含于集合', () => {
    expect(REAL_ADAPTER_CAPABILITIES.size).toBe(2);
    expect(REAL_ADAPTER_CAPABILITIES.has('plan_created')).toBe(true);
    expect(REAL_ADAPTER_CAPABILITIES.has('final_answer')).toBe(true);
    expect(REAL_ADAPTER_CAPABILITIES.has('tool_call')).toBe(false);
    expect(REAL_ADAPTER_CAPABILITIES.has('approval_intercepted')).toBe(false);
    expect(REAL_ADAPTER_CAPABILITIES.has('ssrf_blocked')).toBe(false);
    expect(REAL_ADAPTER_CAPABILITIES.has('chunks_retrieved')).toBe(false);
  });
});

describe('冻结断言改写可追溯（TC06）', () => {
  const REPO_ROOT = resolveRepoRoot(__dirname);
  const readText = (rel: string) => readFileSync(path.join(REPO_ROOT, rel), 'utf8');

  it('TC06-1: 两处既有测试不再断言「能力集合不含 plan_created」，且显式标注取代 S-H6', () => {
    for (const rel of [
      'tooling/eval/__tests__/real-adapter.test.ts',
      'tooling/eval/__tests__/r3-fixes.test.ts',
    ]) {
      const source = readText(rel);
      expect(source).not.toContain("has('plan_created')).toBe(false)");
      expect(source).toContain('取代');
      expect(source).toContain('S-H6');
    }
  });

  it('TC06-2: 能力集合来源注释写明「规划器独立于工具执行」', () => {
    const source = readText('packages/shared/src/eval/real-adapter-facts.ts');
    expect(source).toContain('规划器独立于工具执行');
  });
});

describe('源文本契约: 生产空完成哨兵字面量与评测常量一致', () => {
  it('TC02-1: agent-runner.ts 实际上报的 reason 字面量与评测侧哨兵常量逐字一致', () => {
    const source = readFileSync(AGENT_RUNNER_SOURCE, 'utf8');
    // 生产上报处形如 reason: 'agent 未产生任何回答内容'（唯一字面量）。
    // 断言该字面量逐字一致且只出现一次；不依赖它在文件中的位置
    // （ADR-0074 后同一文件另有用户停止等 reason 字面量）。
    const literal = `reason: '${EMPTY_FINISH_REASON_SENTRY}'`;
    const occurrences = source.split(literal).length - 1;
    expect(occurrences).toBe(1);
  });
});
