/**
 * 合盘服务端类型别名：统一指向 @repo/shared 权威契约（ADR-0093），避免多处重复定义字段。
 */
import type {
  CompatibilityDimension,
  CompatibilityDimensionLevel,
  CompatibilityReport,
  CompatibilityViewPayload,
} from '@repo/shared/compatibility-contract';

/** 合盘六维档位：较强 / 平稳 / 需留意 */
export type CompatDimensionLevel = CompatibilityDimensionLevel;

/** 合盘六维条目（三档 + 一句依据） */
export type CompatDimension = CompatibilityDimension;

/** 合盘单个关系视角载荷（服务端本地合成） */
export type CompatViewPayload = CompatibilityViewPayload;

/** 合盘完整报告：一次给全四个关系视角 */
export type CompatReport = CompatibilityReport;
