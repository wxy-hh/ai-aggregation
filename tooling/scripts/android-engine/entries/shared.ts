/**
 * 安卓离线命理应用 · 引擎打包入口的公共外壳。
 *
 * 五个模块的入口都从这里取「把黄金样例跑一遍并投影成可比对结构」的能力，
 * 避免在五个入口里重复写一遍投影与样例读取逻辑。
 *
 * 注意：这里只 import 引擎运行时与黄金样例的输入/投影，不 import 快照文件本身 ——
 * 快照由宿主侧（Node）读取并比对，这样 vm 里跑的只有真实会装进 APK 的代码。
 *
 * 工单 08：同一份 bundle 上再挂一个真实入口 `globalThis.__mingli.chart(inputJson, referenceEpochMs)`
 * （ADR-0097 决策 1）—— 验证入口 `__spike.run(caseId)` 原样不动。
 */
import { REFERENCE_DATE } from '@/__tests__/golden/inputs';
import {
  projectAstrologyFacts,
  projectAstrologyReport,
  projectBaziBasis,
  projectBaziReport,
  projectCompatibilityFacts,
  projectCompatibilityReport,
  projectQimenReport,
  projectZiweiChart,
  projectZiweiReport,
} from '@/__tests__/golden/projection';

/** 构建期注入的引擎版本（`bundle.mjs` 用 esbuild define 替换） */
declare const __ENGINE_VERSION__: string;

/** 参照时刻（黄金样例固定值） */
export const REFERENCE_INSTANT_ISO = REFERENCE_DATE.toISOString();

/** 宿主侧调用的模块接口（验证入口） */
export type SpikeModule = {
  /** 模块 id */
  id: string;
  /** 样例 id 列表 */
  caseIds: string[];
  /** 跑单个样例，返回可 JSON 化的投影结果 */
  run: (caseId: string) => unknown;
};

/** 宿主侧调用的真实入口 */
export type RealModule = {
  /** 模块 id */
  id: string;
  /** 按生辰出盘：输入 JSON + 参照时刻（毫秒），返回版本信封对象 */
  chart: (inputJson: string, referenceEpochMs: number) => unknown;
};

/**
 * 把模块实现挂到全局，供 vm 宿主调用。
 * vm 里没有模块系统，只能靠全局变量传话。
 */
export function expose(module: SpikeModule): void {
  (globalThis as unknown as { __spike: SpikeModule }).__spike = module;
}

/** 把真实入口挂到 globalThis.__mingli */
export function exposeReal(module: RealModule): void {
  (globalThis as unknown as { __mingli: RealModule }).__mingli = module;
}

/** 抛出「未知样例 id」而不是静默返回 undefined */
export function requireCase<T extends { id: string }>(cases: T[], caseId: string): T {
  const found = cases.find((c) => c.id === caseId);
  if (!found) {
    throw new Error(`未知样例 id：${caseId}（可用：${cases.map((c) => c.id).join(', ')}）`);
  }
  return found;
}

/** 输入不合法的错误（与引擎内部异常区分开） */
export class RealInputError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** 成功信封（ADR-0097 决策 3） */
export function envelope(discipline: string, payload: unknown, startedAt: number) {
  return {
    ok: true,
    discipline,
    engineVersion: __ENGINE_VERSION__,
    // 2：payload 带界面要显示的现算内容（校正后的出生时间等），历史回看不重算
    schemaVersion: 2,
    elapsedMs: Date.now() - startedAt,
    payload,
  };
}

/** 失败信封：可预期的输入错误给 INVALID_INPUT，引擎异常给 ENGINE_EXCEPTION */
export function failure(error: unknown) {
  const err = error as { code?: string; message?: string };
  return {
    ok: false,
    error: {
      code: err?.code ?? 'ENGINE_EXCEPTION',
      message: err?.message ?? String(error),
    },
  };
}

/** 解析宿主传来的输入 JSON；解析失败算输入不合法 */
export function parseInput(inputJson: string): any {
  try {
    return JSON.parse(inputJson);
  } catch (error) {
    throw new RealInputError('INVALID_INPUT', `输入不是合法 JSON：${(error as Error)?.message ?? error}`);
  }
}

export {
  REFERENCE_DATE,
  projectAstrologyFacts,
  projectAstrologyReport,
  projectBaziBasis,
  projectBaziReport,
  projectCompatibilityFacts,
  projectCompatibilityReport,
  projectQimenReport,
  projectZiweiChart,
  projectZiweiReport,
};
