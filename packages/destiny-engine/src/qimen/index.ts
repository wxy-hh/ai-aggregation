/**
 * 奇门遁甲引擎入口（窄入口，ADR-0096）。
 *
 * 奇门内核留在 `@repo/shared`（ADR-0094 的纯 TS 实现），这里只做再导出，
 * 让五个学科的引擎入口形状一致；不引 `@repo/shared` 根 barrel。
 */
export {
  buildLocalQimenReport,
  JU_METHOD_LABEL,
  type QimenLocalReport,
  type QimenLocalReportInput,
  type QimenLocalBaseResult,
  type QimenLocalBoardCell,
} from '@repo/shared/qimen';
