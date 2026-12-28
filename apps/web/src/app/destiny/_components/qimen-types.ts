import type {
  JuMethod as SharedJuMethod,
  QimenAnalysisBaseResult as SharedQimenAnalysisBaseResult,
  QimenAnalysisStartResponse as SharedQimenAnalysisStartResponse,
  QimenBoardCell as SharedQimenBoardCell,
  QimenQuestionCategory as SharedQimenQuestionCategory,
  QimenStrategyOverview as SharedQimenStrategyOverview,
  QimenTimingWindow as SharedQimenTimingWindow,
} from '@repo/shared';

export type QimenQuestionCategory = SharedQimenQuestionCategory;
export type QimenJuMethod = SharedJuMethod;
export type QimenOutputLength = 'brief' | 'detailed';

export type QimenAnalyzeRequest = {
  context: {
    datetime: string;
    location: string;
    longitude: number;
    timezone?: string;
    isStandardTime?: boolean;
    juMethod: QimenJuMethod;
  };
  question: {
    category: QimenQuestionCategory;
    description: string;
    outputLength: QimenOutputLength;
  };
};

export type QimenBoardCell = SharedQimenBoardCell;
export type QimenAnalysisBaseResult = SharedQimenAnalysisBaseResult;
export type QimenStrategyOverview = SharedQimenStrategyOverview;

export type QimenSections = {
  strategyOverview?: QimenStrategyOverview;
  timingWindows?: SharedQimenTimingWindow[];
  chartSummary?: string;
};
export type QimenAsyncSections = QimenSections;

export type QimenAnalysisStartResponse = SharedQimenAnalysisStartResponse;

export type QimenFormData = {
  datetime: string;
  isStandardTime?: boolean;
  location: {
    name: string;
    lat: number | null;
    lon: number | null;
    timezone?: string | null;
  };
  category: QimenQuestionCategory;
  description: string;
  juMethod: QimenJuMethod;
  outputLength: QimenOutputLength;
};
