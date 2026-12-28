/**
 * 奇门分析契约层（ADR-0094 最终契约：时家转盘，无日家/风格/侧重/假分数）。
 */
import type { JuMethod } from './qimen/ju';
import type { QimenStance } from './qimen/yongshen';

export type QimenQuestionCategory =
  | 'career'
  | 'wealth'
  | 'love'
  | 'health'
  | 'decision'
  | 'study'
  | 'other';

export type QimenOutputLength = 'brief' | 'detailed';

export type { JuMethod };

export type QimenContextInput = {
  datetime: string;
  location: string;
  longitude: number;
  timezone?: string;
  isStandardTime?: boolean;
  juMethod?: JuMethod;
};

export type QimenAnalyzeRequest = {
  context: QimenContextInput;
  question: {
    category: QimenQuestionCategory;
    description: string;
    outputLength: QimenOutputLength;
  };
};

export type QimenKeYingPattern = {
  name: string;
  type: '吉' | '平' | '凶' | '需留意';
  text: string;
};

export type QimenBoardCell = {
  palace: string;
  luoshu: number;
  direction: string;
  god: string;
  star: string;
  door: string;
  heavenStem: string;
  earthStem: string;
  isValueSymbol?: boolean;
  isValueDoor?: boolean;
  /** 时空（时柱旬空） */
  isVoid?: boolean;
  isHorse?: boolean;
  wuxing?: string;
  /** 十干克应专名（未命中为空串） */
  pattern?: string;
  jiGanStem?: string | null;
  earthGod?: string;
  hiddenStem?: string;
  isDayVoid?: boolean;
  isGrave?: boolean;
  isPunishment?: boolean;
  isDoorPressure?: boolean;
  tenStemPattern?: QimenKeYingPattern | null;
  jiTenStemPattern?: QimenKeYingPattern | null;
  patterns?: string[];
};

export type QimenAnalysisBaseResult = {
  schemaVersion: 2;
  juMethod: JuMethod;
  timeKongWang: string;
  dayKongWang: string;
  stance: QimenStance;
  chartTitle: string;
  chartMeta: {
    dun: string;
    ju: string;
    horsePosition: string;
    valueSymbol: string;
    valueDoor: string;
    xunshou: string;
    riGan: string;
    shiGan: string;
    trueSolarTime?: string;
    timeCorrectionSummary?: string;
  };
  board: QimenBoardCell[];
  disclaimer: string;
};

export type QimenStrategyOverview = {
  overallAssessment: string;
  riskAlerts: string[];
  actionSuggestions: string[];
};

export type QimenTimingWindow = {
  period: string;
  guidance: string;
};

export type QimenSectionResultMap = {
  strategyOverview: QimenStrategyOverview;
  timingWindows: QimenTimingWindow[];
  chartSummary: string;
};

export type QimenLocalSections = QimenSectionResultMap;

export type QimenAnalysisStartResponse = {
  success: true;
  baseResult: QimenAnalysisBaseResult;
  sections: QimenLocalSections;
};
