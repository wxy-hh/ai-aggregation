/**
 * 安卓离线命理应用 · 引擎打包入口的公共外壳。
 *
 * 五个模块的入口都从这里取「把黄金样例跑一遍并投影成可比对结构」的能力，
 * 避免在五个入口里重复写一遍投影与样例读取逻辑。
 *
 * 注意：这里只 import 引擎运行时与黄金样例的输入/投影，不 import 快照文件本身 ——
 * 快照由宿主侧（Node）读取并比对，这样 vm 里跑的只有真实会装进 APK 的代码。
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

/** 参照时刻（黄金样例固定值） */
export const REFERENCE_INSTANT_ISO = REFERENCE_DATE.toISOString();

/** 宿主侧调用的模块接口 */
export type SpikeModule = {
  /** 模块 id */
  id: string;
  /** 样例 id 列表 */
  caseIds: string[];
  /** 跑单个样例，返回可 JSON 化的投影结果 */
  run: (caseId: string) => unknown;
};

/**
 * 把模块实现挂到全局，供 vm 宿主调用。
 * vm 里没有模块系统，只能靠全局变量传话。
 */
export function expose(module: SpikeModule): void {
  (globalThis as unknown as { __spike: SpikeModule }).__spike = module;
}

/** 抛出「未知样例 id」而不是静默返回 undefined */
export function requireCase<T extends { id: string }>(cases: T[], caseId: string): T {
  const found = cases.find((c) => c.id === caseId);
  if (!found) {
    throw new Error(`未知样例 id：${caseId}（可用：${cases.map((c) => c.id).join(', ')}）`);
  }
  return found;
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
