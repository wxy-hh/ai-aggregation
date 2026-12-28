'use client';

import { create } from 'zustand';
import { createDefaultBaziFormData } from '@/app/destiny/_components/bazi-mappers';
import { createDefaultQimenFormData } from '@/app/destiny/_components/qimen-mappers';
import {
  createDefaultAstrologyFormData,
  type AstrologyFormData,
} from '@/app/destiny/_components/astrology-types';
import type { BaziFormData } from '@/app/destiny/_components/bazi-types';
import type { QimenFormData } from '@/app/destiny/_components/qimen-types';
import type {
  QimenAnalysisBaseResult,
  QimenAsyncSectionKey,
  QimenAsyncSections,
  QimenBaseStatus,
  QimenSectionStatus,
} from '@/app/destiny/_components/qimen-types';
import type {
  DestinyReport,
  ZiweiChartData,
  ZiweiReport,
} from '@/app/destiny/_components/types';
import type { AstrologyChartFacts } from '@/lib/astrology/chart-facts';
import type { AstrologyChartAnalysis } from '@/lib/astrology/chart-analysis';
import type { AstrologyInterpretationReport } from '@/lib/astrology/interpretation';
import type { DestinyModuleKey } from '@/app/destiny/_components/layout/left-nav';

export type DestinyWorkspaceStep = 'form' | 'result';
export type DestinyWorkspaceLastView = DestinyWorkspaceStep;
export type BaziErrorKind = 'validation' | 'model' | 'timeout' | 'unknown';
export type ZiweiErrorKind = 'validation' | 'model' | 'timeout' | 'unknown';
export type QimenErrorKind = 'validation' | 'model' | 'timeout' | 'unknown';
export type ZiweiPanelTab = 'overview' | 'timeline' | 'relations' | 'glossary';

/** 八字受保护的数据与协议运行时字段（禁止通用 patch 写入） */
export type BaziProtectedFieldKey =
  | 'report'
  | 'lockedSections'
  | 'streaming'
  | 'streamStatus'
  | 'blockingLoading'
  | 'activeReportHistoryId';

/** 八字工作区通用 patch 允许写入的 UI 交互字段（compatActive 保留 UI 权限） */
export type BaziUIPatchState = Omit<BaziWorkspaceCache, BaziProtectedFieldKey>;

/** 奇门遁甲受保护的数据与协议运行时字段（禁止通用 patch 写入） */
export type QimenProtectedFieldKey =
  | 'analysisId'
  | 'baseResult'
  | 'baseStatus'
  | 'baseError'
  | 'sections'
  | 'sectionStatuses'
  | 'sectionErrors'
  | 'blockingLoading';

/** 奇门工作区通用 patch 允许写入的 UI 交互字段 */
export type QimenUIPatchState = Omit<QimenWorkspaceCache, QimenProtectedFieldKey>;

/** 紫微斗数受保护的数据与协议运行时字段（禁止通用 patch 写入） */
export type ZiweiProtectedFieldKey =
  | 'report'
  | 'chartData'
  | 'blockingLoading';

/** 紫微工作区通用 patch 允许写入的 UI 交互字段 */
export type ZiweiUIPatchState = Omit<ZiweiWorkspaceCache, ZiweiProtectedFieldKey>;

/** 工作区通用 patch 支持的字段状态映射表（可按模块逐个渐进启用 Omit 保护） */
export type DestinyWorkspaceUIPatchState = {
  bazi: BaziUIPatchState;
  ziwei: ZiweiUIPatchState;
  qimen: QimenUIPatchState;
  astrology: Omit<AstrologyWorkspaceCache, 'chartFacts' | 'analysis' | 'interpretation'>;
};

export type DestinyWorkspacePatch<TModule extends DestinyModuleKey> = Partial<
  DestinyWorkspaceUIPatchState[TModule]
>;

/** 奇门单分区推演结果联合 */
export type QimenSectionOutcome<K extends QimenAsyncSectionKey = QimenAsyncSectionKey> =
  | {
      status: 'completed';
      data: NonNullable<QimenAsyncSections[K]>;
    }
  | {
      status: 'failed';
      error: string;
    };

/** 八字工作区从历史回填载荷 */
export type RestoreBaziWorkspacePayload = {
  historyId: string;
  report: DestinyReport | null;
  formData: BaziFormData;
};

/** 奇门工作区从历史回填载荷 */
export type RestoreQimenWorkspacePayload = {
  analysisId: string | null;
  baseResult: QimenAnalysisBaseResult | null;
  sections: QimenAsyncSections;
  /** 可选失败分区错误；旧历史缺省时保持原有 idle 兼容语义 */
  sectionErrors?: Partial<Record<QimenAsyncSectionKey, string>>;
  formData: QimenFormData;
};

/** 紫微工作区从历史回填载荷 */
export type RestoreZiweiWorkspacePayload = {
  report: ZiweiReport;
  formData: BaziFormData;
};

type BaseWorkspaceCache<TFormData, TFieldErrors, TErrorKind> = {
  step: DestinyWorkspaceStep;
  hasResult: boolean;
  lastView: DestinyWorkspaceLastView;
  formData: TFormData;
  fieldErrors: TFieldErrors;
  blockingLoading: boolean;
  error: string | null;
  errorKind: TErrorKind | null;
  /** 模块内部是否处于覆盖式流程（如八字合盘层），用于外层隐藏表单专属入口（模型切换/接力横幅） */
  compatActive: boolean;
};

export type BaziWorkspaceCache = BaseWorkspaceCache<
  BaziFormData,
  Partial<Record<keyof BaziFormData, string>>,
  BaziErrorKind
> & {
  streaming: boolean;
  report: DestinyReport | null;
  /** 当前激活报告档案 id（新测算 run 档案 / 历史恢复档案；合盘关联以此为准） */
  activeReportHistoryId: string | null;
};

export type ZiweiWorkspaceCache = BaseWorkspaceCache<
  BaziFormData,
  Partial<Record<keyof BaziFormData, string>>,
  ZiweiErrorKind
> & {
  report: ZiweiReport | null;
  chartData: ZiweiChartData | null;
  tab: ZiweiPanelTab;
  activePalaceLabel: string;
};

export type QimenWorkspaceCache = BaseWorkspaceCache<
  QimenFormData,
  Partial<Record<keyof QimenFormData, string>>,
  QimenErrorKind
> & {
  analysisId: string | null;
  baseResult: QimenAnalysisBaseResult | null;
  baseStatus: QimenBaseStatus;
  baseError: string | null;
  sections: QimenAsyncSections;
  sectionStatuses: Record<QimenAsyncSectionKey, QimenSectionStatus>;
  sectionErrors: Partial<Record<QimenAsyncSectionKey, string>>;
};

export type AstrologyErrorKind = 'validation' | 'model' | 'timeout' | 'unknown';

/** 解读状态：未发起 / 在途 / 就绪（单次 JSON 原子落盘，不再有 unavailable 半份降级态） */
export type AstrologyInterpretationStatus = 'idle' | 'pending' | 'ready';

/** 解读层状态 + 完整报告（ready 时 report 必非空，由 applyAstrologyResult 一次写入） */
export type AstrologyInterpretationState = {
  status: AstrologyInterpretationStatus;
  report: AstrologyInterpretationReport | null;
};

/** 解读层默认态：未发起 */
export function createIdleAstrologyInterpretation(): AstrologyInterpretationState {
  return { status: 'idle', report: null };
}

/** 星座寰宇工作区缓存（ADR-0095：analysis 与 chartFacts 同次原子写入） */
export type AstrologyWorkspaceCache = BaseWorkspaceCache<
  AstrologyFormData,
  Partial<Record<keyof AstrologyFormData, string>>,
  AstrologyErrorKind
> & {
  /** 入口视图：首页、两步表单或加载仪式 */
  entryView: 'home' | 'form' | 'loading';
  /** 两步表单当前步骤 */
  formStep: 1 | 2;
  /** 单次 JSON 返回的星盘事实；null = 在途或未完成 */
  chartFacts: AstrologyChartFacts | null;
  /** 规则分析层结果（与 chartFacts 同源同次产出） */
  analysis: AstrologyChartAnalysis | null;
  /** 本地合成报告状态（单次 JSON 返回即 ready） */
  interpretation: AstrologyInterpretationState;
};

export type DestinyWorkspaceCacheState = {
  bazi: BaziWorkspaceCache;
  ziwei: ZiweiWorkspaceCache;
  qimen: QimenWorkspaceCache;
  astrology: AstrologyWorkspaceCache;
};

type DestinyWorkspaceStore = DestinyWorkspaceCacheState & {
  /** 当前激活的命理模块(由 DestinyPageClient 同步,供全局 chrome 感知场景,如移动端顶栏入夜) */
  activeModule: DestinyModuleKey | null;
  setActiveModule: (module: DestinyModuleKey | null) => void;
  setWorkspaceState: <TModule extends DestinyModuleKey>(
    module: TModule,
    patch:
      | DestinyWorkspacePatch<TModule>
      | ((current: DestinyWorkspaceCacheState[TModule]) => DestinyWorkspacePatch<TModule>)
  ) => void;
  resetWorkspace: (module: DestinyModuleKey) => void;
  restoreWorkspace: (module: DestinyModuleKey) => void;
  markResultReady: (module: DestinyModuleKey) => void;
  resetAllWorkspaces: () => void;
  /** 八字：发起全新会话（全量重置并进入加载态）。historyId 与本次 run 的历史落盘档案 id 同源 */
  beginBaziSession: (historyId: string) => void;
  /** 八字：本地报告生成完成（一次性写入完整报告并进入结果页） */
  applyBaziComplete: (report: DestinyReport) => void;
  /** 八字：会话失败（落盘错误并释放流状态与阻塞加载） */
  failBaziSession: (message: string, kind: BaziErrorKind) => void;
  /** 八字：安静取消（仅释放运行时标志，绝不写入 error） */
  abortBaziSession: () => void;
  /** 八字：从历史记录无损恢复工作区 */
  restoreBaziWorkspace: (payload: RestoreBaziWorkspacePayload) => void;
  /** 奇门：发起全新会话（全量重置并进入表单加载态） */
  beginQimenSession: () => void;
  /** 奇门：记录分析任务已创建 */
  applyQimenTaskCreated: (analysisId: string) => void;
  /** 奇门：基础盘面就绪，激活三分区加载 */
  applyQimenBaseResult: (result: QimenAnalysisBaseResult) => void;
  /** 奇门：分区结果到达（迟到保护 + 三分区全 settled 原子推进结果态） */
  applyQimenSectionResult: <K extends QimenAsyncSectionKey>(
    key: K,
    outcome: QimenSectionOutcome<K>
  ) => void;
  /** 奇门：会话失败（记录错误并释放 loading，phase='base' 时落盘 baseStatus/baseError） */
  failQimenSession: (
    message: string,
    kind: QimenErrorKind,
    phase?: 'task' | 'base'
  ) => void;
  /** 奇门：安静取消（仅释放 blockingLoading，绝不写入 error） */
  abortQimenSession: () => void;
  /** 奇门：从历史记录无损恢复工作区（按 sections 实际 key 重建 sectionStatuses 并直达结果态） */
  restoreQimenWorkspace: (payload: RestoreQimenWorkspacePayload) => void;
  /** 紫微：发起全新会话（进入本地排盘加载态） */
  beginZiweiSession: () => void;
  /** 紫微：本地报告一次性落盘（释放加载态，进入结果页） */
  applyZiweiReport: (report: ZiweiReport) => void;
  /** 紫微：会话失败（落盘错误并释放阻塞加载） */
  failZiweiSession: (message: string, kind: ZiweiErrorKind) => void;
  /** 紫微：安静取消（仅释放运行时标志，绝不写入 error） */
  abortZiweiSession: () => void;
  /** 紫微：从结果页回到表单修改生辰（保留已填生辰，丢弃当前报告） */
  returnZiweiToForm: () => void;
  /** 紫微：从历史记录无损恢复工作区 */
  restoreZiweiWorkspace: (payload: RestoreZiweiWorkspacePayload) => void;
  /** 发起全新测算或整单重试：进入加载仪式态并重置 facts/analysis 与解读 pending */
  beginAstrologySession: () => void;
  /** 星盘会话失败：记录失败错误与原因档，解读状态回落 idle（可立即重试） */
  failAstrologySession: (error: string, errorKind: AstrologyErrorKind) => void;
  /** 单次 JSON 完整结果原子落盘：一次写入 chartFacts、analysis 与 ready report，留在仪式窗由 900ms 闸门切结果步 */
  applyAstrologyResult: (payload: {
    chartFacts: AstrologyChartFacts;
    analysis: AstrologyChartAnalysis;
    report: AstrologyInterpretationReport;
  }) => void;
  /** 从历史记录恢复星座寰宇工作区：直达结果视图并回填真值、分析与完整报告 */
  restoreAstrologyWorkspace: (payload: {
    formData: AstrologyFormData;
    chartFacts: AstrologyChartFacts;
    analysis: AstrologyChartAnalysis;
    interpretation: AstrologyInterpretationReport;
  }) => void;
};

function createDefaultBaziWorkspaceCache(): BaziWorkspaceCache {
  return {
    step: 'form',
    hasResult: false,
    lastView: 'form',
    formData: createDefaultBaziFormData(),
    fieldErrors: {},
    blockingLoading: false,
    streaming: false,
    error: null,
    errorKind: null,
    report: null,
    compatActive: false,
    activeReportHistoryId: null,
  };
}

function createDefaultZiweiWorkspaceCache(): ZiweiWorkspaceCache {
  return {
    step: 'form',
    hasResult: false,
    lastView: 'form',
    formData: createDefaultBaziFormData(),
    fieldErrors: {},
    blockingLoading: false,
    error: null,
    errorKind: null,
    report: null,
    chartData: null,
    tab: 'overview',
    activePalaceLabel: '命宫',
    compatActive: false,
  };
}

function createDefaultQimenWorkspaceCache(): QimenWorkspaceCache {
  return {
    step: 'form',
    hasResult: false,
    lastView: 'form',
    formData: createDefaultQimenFormData(),
    fieldErrors: {},
    blockingLoading: false,
    error: null,
    errorKind: null,
    analysisId: null,
    baseResult: null,
    baseStatus: 'idle',
    baseError: null,
    sections: {},
    sectionStatuses: {
      strategyOverview: 'idle',
      timingWindows: 'idle',
      chartSummary: 'idle',
    },
    sectionErrors: {},
    compatActive: false,
  };
}

function createDefaultAstrologyWorkspaceCache(): AstrologyWorkspaceCache {
  return {
    step: 'form',
    hasResult: false,
    lastView: 'form',
    entryView: 'home',
    formStep: 1,
    chartFacts: null,
    analysis: null,
    interpretation: createIdleAstrologyInterpretation(),
    formData: createDefaultAstrologyFormData(),
    fieldErrors: {},
    blockingLoading: false,
    error: null,
    errorKind: null,
    compatActive: false,
  };
}

export function createDefaultDestinyWorkspaceState(): DestinyWorkspaceCacheState {
  return {
    bazi: createDefaultBaziWorkspaceCache(),
    ziwei: createDefaultZiweiWorkspaceCache(),
    qimen: createDefaultQimenWorkspaceCache(),
    astrology: createDefaultAstrologyWorkspaceCache(),
  };
}

export const useDestinyWorkspaceStore = create<DestinyWorkspaceStore>()((set) => ({
      ...createDefaultDestinyWorkspaceState(),

      activeModule: null,
      setActiveModule: (activeModule) => set({ activeModule }),

      setWorkspaceState: (module, patch) =>
        set((state) => {
          const current = state[module];
          const nextPatch = typeof patch === 'function' ? patch(current as never) : patch;
          return {
            [module]: {
              ...current,
              ...nextPatch,
            },
          } as Partial<DestinyWorkspaceStore>;
        }),

      resetWorkspace: (module) =>
        set((state) => ({
          ...state,
          [module]: createDefaultDestinyWorkspaceState()[module],
        })),

      restoreWorkspace: (module) =>
        set((state) => {
          const current = state[module];
          const nextStep: DestinyWorkspaceStep = current.hasResult ? 'result' : 'form';
          return {
            ...state,
            [module]: {
              ...current,
              step: nextStep,
              lastView: nextStep,
            },
          };
        }),

      markResultReady: (module) =>
        set((state) => ({
          ...state,
          [module]: {
            ...state[module],
            hasResult: true,
            step: 'result',
            lastView: 'result',
          },
        })),

      resetAllWorkspaces: () => set(() => ({ ...createDefaultDestinyWorkspaceState() })),

      // 奇门：发起全新会话（全量重置并进入表单加载态）
      beginQimenSession: () =>
        set((state) => ({
          ...state,
          qimen: {
            ...state.qimen,
            step: 'form',
            lastView: 'form',
            hasResult: false,
            blockingLoading: true,
            error: null,
            errorKind: null,
            analysisId: null,
            baseResult: null,
            baseStatus: 'loading',
            baseError: null,
            sections: {},
            sectionErrors: {},
            sectionStatuses: {
              strategyOverview: 'idle',
              timingWindows: 'idle',
              chartSummary: 'idle',
            },
          },
        })),

      // 奇门：记录分析任务已创建
      applyQimenTaskCreated: (analysisId) =>
        set((state) => ({
          ...state,
          qimen: {
            ...state.qimen,
            analysisId,
          },
        })),

      // 奇门：基础盘面就绪，激活三分区加载
      applyQimenBaseResult: (result) =>
        set((state) => ({
          ...state,
          qimen: {
            ...state.qimen,
            baseResult: result,
            baseStatus: 'completed',
            baseError: null,
            sectionStatuses: {
              strategyOverview: 'loading',
              timingWindows: 'loading',
              chartSummary: 'loading',
            },
          },
        })),

      // 奇门：分区结果到达（迟到保护 + 三分区全 settled 原子推进结果态）
      applyQimenSectionResult: (key, outcome) =>
        set((state) => {
          const current = state.qimen;
          // 迟到保护：该分区当前如果已是 completed，则整体丢弃
          if (current.sectionStatuses[key] === 'completed') {
            return state;
          }

          const nextSections: QimenAsyncSections = { ...current.sections };
          const nextStatuses: Record<QimenAsyncSectionKey, QimenSectionStatus> = {
            ...current.sectionStatuses,
          };
          const nextErrors: Partial<Record<QimenAsyncSectionKey, string>> = {
            ...current.sectionErrors,
          };

          if (outcome.status === 'completed') {
            nextSections[key] = outcome.data as never;
            nextStatuses[key] = 'completed';
            delete nextErrors[key];
          } else {
            nextStatuses[key] = 'failed';
            nextErrors[key] = outcome.error;
          }

          // 检查三分区是否全部 settled
          const requiredKeys: QimenAsyncSectionKey[] = [
            'strategyOverview',
            'timingWindows',
            'chartSummary',
          ];
          const allSettled = requiredKeys.every(
            (k) => nextStatuses[k] === 'completed' || nextStatuses[k] === 'failed'
          );

          return {
            ...state,
            qimen: {
              ...current,
              sections: nextSections,
              sectionStatuses: nextStatuses,
              sectionErrors: nextErrors,
              ...(allSettled
                ? {
                    blockingLoading: false,
                    hasResult: true,
                    step: 'result',
                    lastView: 'result',
                  }
                : {}),
            },
          };
        }),

      // 奇门：会话失败（记录错误并释放 loading，phase='base' 时落盘 baseStatus/baseError）
      failQimenSession: (message, kind, phase) =>
        set((state) => ({
          ...state,
          qimen: {
            ...state.qimen,
            blockingLoading: false,
            error: message,
            errorKind: kind,
            ...(phase === 'base'
              ? {
                  baseStatus: 'failed',
                  baseError: message,
                }
              : {}),
          },
        })),

      // 奇门：安静取消（仅释放 blockingLoading，绝不写入 error）
      abortQimenSession: () =>
        set((state) => ({
          ...state,
          qimen: {
            ...state.qimen,
            blockingLoading: false,
            error: null,
            errorKind: null,
          },
        })),

      // 奇门：从历史记录无损恢复工作区（按 sections 实际 key 重建 sectionStatuses 并直达结果态）
      restoreQimenWorkspace: (payload) =>
        set((state) => {
          const sections = payload.sections || {};
          const sectionErrors = payload.sectionErrors ?? {};
          const hasSection = (key: QimenAsyncSectionKey) =>
            Object.prototype.hasOwnProperty.call(sections, key) && sections[key] !== undefined;

          return {
            ...state,
            qimen: {
              ...state.qimen,
              step: 'result',
              lastView: 'result',
              hasResult: true,
              blockingLoading: false,
              error: null,
              errorKind: null,
              analysisId: payload.analysisId,
              baseResult: payload.baseResult,
              baseStatus: 'completed',
              baseError: null,
              sections,
              sectionErrors,
              formData: payload.formData,
              fieldErrors: {},
              sectionStatuses: {
                strategyOverview: hasSection('strategyOverview')
                  ? 'completed'
                  : sectionErrors.strategyOverview
                    ? 'failed'
                    : 'idle',
                timingWindows: hasSection('timingWindows')
                  ? 'completed'
                  : sectionErrors.timingWindows
                    ? 'failed'
                    : 'idle',
                chartSummary: hasSection('chartSummary')
                  ? 'completed'
                  : sectionErrors.chartSummary
                    ? 'failed'
                    : 'idle',
              },
            },
          };
        }),

      // 八字：发起全新会话（本地排盘请求，一次性返回完整报告）
      beginBaziSession: (historyId) =>
        set((state) => ({
          ...state,
          bazi: {
            ...state.bazi,
            step: 'form',
            lastView: 'form',
            hasResult: false,
            blockingLoading: true,
            streaming: true,
            error: null,
            errorKind: null,
            report: null,
            activeReportHistoryId: historyId,
          },
        })),

      applyBaziComplete: (report) =>
        set((state) => ({
          ...state,
          bazi: {
            ...state.bazi,
            report,
            streaming: false,
            blockingLoading: false,
            hasResult: true,
            step: 'result',
            lastView: 'result',
            error: null,
            errorKind: null,
          },
        })),

      failBaziSession: (message, kind) =>
        set((state) => ({
          ...state,
          bazi: {
            ...state.bazi,
            error: message,
            errorKind: kind,
            blockingLoading: false,
            streaming: false,
          },
        })),

      abortBaziSession: () =>
        set((state) => ({
          ...state,
          bazi: {
            ...state.bazi,
            blockingLoading: false,
            streaming: false,
            error: null,
            errorKind: null,
          },
        })),

      restoreBaziWorkspace: (payload) =>
        set((state) => ({
          ...state,
          bazi: {
            ...state.bazi,
            step: 'result',
            lastView: 'result',
            hasResult: true,
            blockingLoading: false,
            streaming: false,
            error: null,
            errorKind: null,
            report: payload.report,
            formData: payload.formData,
            fieldErrors: {},
            activeReportHistoryId: payload.historyId,
          },
        })),

      // 紫微：发起本地排盘（进入表单加载态）
      beginZiweiSession: () =>
        set((state) => ({
          ...state,
          ziwei: {
            ...state.ziwei,
            step: 'form',
            lastView: 'form',
            hasResult: false,
            blockingLoading: true,
            error: null,
            errorKind: null,
            report: null,
            chartData: null,
            tab: 'overview',
            activePalaceLabel: '命宫',
          },
        })),

      // 紫微：一次性应用完整本地报告（原子推进至结果态）
      applyZiweiReport: (report) =>
        set((state) => ({
          ...state,
          ziwei: {
            ...state.ziwei,
            report,
            chartData: report.chartData,
            blockingLoading: false,
            hasResult: true,
            step: 'result',
            lastView: 'result',
            error: null,
            errorKind: null,
            tab: 'overview',
            activePalaceLabel: report.palaceAnalysis[0]?.label || '命宫',
          },
        })),

      failZiweiSession: (message, kind) =>
        set((state) => ({
          ...state,
          ziwei: {
            ...state.ziwei,
            error: message,
            errorKind: kind,
            blockingLoading: false,
          },
        })),

      abortZiweiSession: () =>
        set((state) => ({
          ...state,
          ziwei: {
            ...state.ziwei,
            blockingLoading: false,
            error: null,
            errorKind: null,
          },
        })),

      // 紫微：回到表单修改生辰。保留 formData，丢弃当前报告；hasResult 置 false 后，
      // 切到别的学科再切回时 restoreWorkspace 仍停在表单，不会把用户拉回已放弃的报告
      returnZiweiToForm: () =>
        set((state) => ({
          ...state,
          ziwei: {
            ...state.ziwei,
            step: 'form',
            lastView: 'form',
            hasResult: false,
            blockingLoading: false,
            error: null,
            errorKind: null,
            report: null,
            chartData: null,
            fieldErrors: {},
          },
        })),

      restoreZiweiWorkspace: (payload) =>
        set((state) => ({
          ...state,
          ziwei: {
            ...state.ziwei,
            step: 'result',
            lastView: 'result',
            hasResult: true,
            blockingLoading: false,
            error: null,
            errorKind: null,
            report: payload.report,
            chartData: payload.report.chartData,
            tab: 'overview',
            activePalaceLabel: payload.report.palaceAnalysis[0]?.label || '命宫',
            formData: payload.formData,
            fieldErrors: {},
          },
        })),

      // 发起全新测算或整单重试：进入加载仪式态并重置 facts/analysis 与解读 pending
      beginAstrologySession: () =>
        set((state) => ({
          ...state,
          astrology: {
            ...state.astrology,
            step: 'form',
            entryView: 'loading',
            chartFacts: null,
            analysis: null,
            interpretation: { status: 'pending', report: null },
            error: null,
            errorKind: null,
          },
        })),

      // 星盘会话失败：记录错误并把 interpretation.status 回落 idle（可立即重试）
      failAstrologySession: (error, errorKind) =>
        set((state) => ({
          ...state,
          astrology: {
            ...state.astrology,
            step: 'form',
            entryView: 'loading',
            interpretation: { status: 'idle', report: null },
            error,
            errorKind,
          },
        })),

      // 单次 JSON 完整结果原子落盘：保持 step: 'form' + entryView: 'loading'，避免绕过 900ms 仪式转场闸门
      applyAstrologyResult: ({ chartFacts, analysis, report }) =>
        set((state) => ({
          ...state,
          astrology: {
            ...state.astrology,
            step: 'form',
            entryView: 'loading',
            lastView: 'form',
            hasResult: false,
            chartFacts,
            analysis,
            interpretation: { status: 'ready', report },
            error: null,
            errorKind: null,
          },
        })),

      // 从历史记录恢复星座寰宇工作区：直达结果视图并回填真值、分析与完整报告
      restoreAstrologyWorkspace: (payload) =>
        set((state) => ({
          ...state,
          astrology: {
            ...state.astrology,
            step: 'result',
            lastView: 'result',
            hasResult: true,
            chartFacts: payload.chartFacts,
            analysis: payload.analysis,
            interpretation: { status: 'ready', report: payload.interpretation },
            formData: payload.formData,
            fieldErrors: {},
            error: null,
            errorKind: null,
          },
        })),
    }));

// 清理旧版持久化的模型选择键（ADR-0090：不再提供模型选择）
if (typeof window !== 'undefined') {
  try {
    window.localStorage.removeItem('destiny-provider');
  } catch {
    // 隐私模式等场景读取本地存储失败时忽略
  }
}
