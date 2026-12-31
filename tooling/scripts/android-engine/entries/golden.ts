/**
 * 只给 Node 用的黄金样例输入辅助脚本（不进 assets，也不进 APK）。
 *
 * 真实入口轮要拿黄金样例的**输入**去喂真实入口，而输入数据住在
 * `apps/web/src/__tests__/golden/inputs.ts`（TypeScript，Node 不能直接 import）。
 * 这个脚本把它挂到 globalThis.__golden，让沙箱外的宿主能读到。
 */
import {
  ASTROLOGY_CASES,
  BAZI_CASES,
  COMPATIBILITY_CASES,
  QIMEN_CASES,
  REFERENCE_DATE,
  ZIWEI_CASES,
} from '@/__tests__/golden/inputs';

const golden = {
  /** 黄金样例固定的参照时刻（毫秒）—— 真实入口必须用同一个时刻才对得上快照 */
  referenceEpochMs: REFERENCE_DATE.getTime(),
  bazi: BAZI_CASES.map((c) => ({ id: c.id, input: c.input })),
  ziwei: ZIWEI_CASES.map((c) => ({ id: c.id, input: c.input })),
  qimen: QIMEN_CASES.map((c) => ({ id: c.id, input: c.input })),
  astrology: ASTROLOGY_CASES.map((c) => ({ id: c.id, input: c.input })),
  compatibility: COMPATIBILITY_CASES.map((c) => ({ id: c.id, self: c.self, partner: c.partner })),
};

(globalThis as unknown as { __golden: typeof golden }).__golden = golden;
