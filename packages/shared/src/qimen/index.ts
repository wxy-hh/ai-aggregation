/**
 * 奇门自研纯 TS 时家转盘子模块出口（ADR-0094）。
 * 工单 01 阶段以独立命名导出，不覆盖旧 `computeQimenChart`（旧链路在工单 03/04 切换与清除）。
 */
export {
  buildQimenDualClock,
  computeQimenFourPillars,
  previewQimenTime,
  formatClockPointHM,
  type ClockPoint,
  type FourPillars,
  type QimenDualClock,
  type QimenTimePreview,
} from './clock-adapter';
export {
  buildZhiRunSchedule,
  determineQimenJu,
  getFuTouAndYuan,
  type DunType,
  type JuMethod,
  type JuResult,
  type YuanName,
} from './ju';
export {
  computeQimenCoreChart,
  findHeavenStemPalace,
  collectAllQimenPatterns,
  PALACE_NAME,
  PALACE_DIRECTION,
  PALACE_WX,
  DOOR_WX,
  WX_RESTRICTS,
  WX_GENERATES,
  CHANGSHENG_GRAVE,
  type QimenCoreChart,
  type QimenCoreInput,
  type QimenCorePalace,
} from './zhuanpan';
export {
  describeQimenPattern,
  lookupTenStemKeYing,
  lookupYunChouForPalace,
  auditDictionaries,
  findForbiddenQimenWord,
  isWhitelistedPattern,
  QIMEN_GOD_BRIEF,
  PATTERN_WHITELIST,
  FORBIDDEN_QIMEN_WORDS,
  type KeYingType,
  type KeYingView,
} from './dictionaries';
export {
  findYongShenPalace,
  computeZhuKeRelation,
  buildQimenStance,
  YONG_SHEN_DOOR_MAP,
  CATEGORY_LABEL,
  CATEGORY_YONG_SHEN_LABEL,
  type QimenCategory,
  type QimenStance,
  type QimenStanceLevel,
  type QimenStanceLabel,
  type ZhuKeRelation,
} from './yongshen';
export { computeQimenStance } from './stance';
export {
  buildLocalQimenReport,
  JU_METHOD_LABEL,
  type QimenLocalReport,
  type QimenLocalReportInput,
  type QimenLocalBaseResult,
  type QimenLocalBoardCell,
} from './local-report';
