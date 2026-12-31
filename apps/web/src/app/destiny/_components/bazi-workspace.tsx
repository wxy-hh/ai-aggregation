'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useHistoryStore } from '@/stores/history-store';
import { baziSession } from '@/lib/destiny/bazi-session';
import { clearCopilotMemory } from '@/lib/destiny/bazi-copilot-memory';
import { cn } from '@/lib/utils';
import type { DestinyHistoryItem } from '@/types/history';
import { BaziInputForm } from './bazi-input-form';
import { AICoPilotDrawer } from './chat/ai-copilot-drawer';
import type { QueuedQuestion } from './chat/ai-copilot-conversation';
import type { CompatibilityCopilotConfig } from './chat/compat-copilot-config';
import { DestinyShell } from './layout/destiny-shell';
import { DestinyPageScaffold } from './layout/destiny-page-scaffold';
import { StarDecodeOverlay } from './onboarding/star-decode-overlay';
import type { BaziFormData } from './bazi-types';
import type {
  DestinyReport,
  PartialDestinyReport,
} from './types';
import type { DestinyModuleKey } from './layout/left-nav';
import { RELATION_OPTIONS } from '@repo/destiny-engine/compatibility/relation-copy';
import { createDefaultPartnerForm } from './compatibility/constants';
import { CompatibilityPartnerForm } from './compatibility/partner-form';
import { CompatibilityReportView } from './compatibility/report/compatibility-report';
import { useCompatibilityFlow, unwrapCompatibilityReport } from './compatibility/hooks/use-compatibility-flow';
import type {
  CompatibilityFlowStep,
  CompatibilityReport,
  PartnerProfileForm,
  RelationType,
} from './compatibility/types';

/** 从历史合盘档案回填对方资料表单 */
function partnerFormFromHistory(item: DestinyHistoryItem): PartnerProfileForm {
  const form = (item.formData || {}) as {
    partner?: {
      name?: string;
      gender?: 'male' | 'female' | null;
      calendarType?: 'lunar' | 'solar';
      birthDate?: PartnerProfileForm['birthDate'];
      birthTime?: PartnerProfileForm['birthTime'];
      location?: { name?: string; lat?: number | null; lon?: number | null; timezone?: string } | null;
    };
    focusTags?: string[];
  };
  const partner = form.partner;
  const defaults = createDefaultPartnerForm();
  if (!partner) {
    return { ...defaults, consentConfirmed: true, focusTags: form.focusTags || [] };
  }
  return {
    displayName: partner.name?.trim() || '',
    gender:
      partner.gender === 'male' || partner.gender === 'female' ? partner.gender : 'unspecified',
    calendarType: partner.calendarType || 'solar',
    birthDate: partner.birthDate || defaults.birthDate,
    birthTime: partner.birthTime ?? null,
    location: partner.location?.name
      ? {
          name: partner.location.name,
          lat: partner.location.lat ?? null,
          lon: partner.location.lon ?? null,
          timezone: partner.location.timezone,
        }
      : null,
    locationSkipped: false,
    consentConfirmed: true,
    focusTags: form.focusTags || [],
  };
}

/**
 * 在历史中找与当前八字最相关的合盘档案：
 * 1) sourceBaziHistoryId 精确关联
 * 2) 我方姓名与当前八字表单匹配
 * 3) 兜底取最新一份合盘（同会话回看）
 */
function findRelatedCompatibilityItem(
  items: ReturnType<typeof useHistoryStore.getState>['items'],
  opts: { sourceBaziHistoryId?: string | null; selfName?: string }
): DestinyHistoryItem | null {
  const compatItems = items.filter(
    (item): item is DestinyHistoryItem =>
      item.type === 'destiny' && item.subType === 'bazi-compatibility'
  );
  if (compatItems.length === 0) return null;

  const byUpdated = [...compatItems].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );

  if (opts.sourceBaziHistoryId) {
    const linked = byUpdated.find((item) => {
      const report = unwrapCompatibilityReport(item.reportData);
      return report?.sourceBaziHistoryId === opts.sourceBaziHistoryId;
    });
    if (linked) return linked;
  }

  const selfName = opts.selfName?.trim();
  if (selfName) {
    const bySelf = byUpdated.find((item) => {
      const form = item.formData as { self?: { name?: string } };
      return form.self?.name?.trim() === selfName;
    });
    if (bySelf) return bySelf;
  }

  // 无姓名可匹配时不盲目回填他人合盘，避免串档
  return null;
}

type BaziWorkspaceProps = {
  isActive: boolean;
  activeModule: DestinyModuleKey;
  onModuleChange?: (key: DestinyModuleKey) => void;
  onLoadingChange?: (loading: boolean) => void;
};

function validateForm(formData: BaziFormData): Partial<Record<keyof BaziFormData, string>> {
  const errors: Partial<Record<keyof BaziFormData, string>> = {};

  if (!formData.name.trim()) {
    errors.name = '请填写姓名';
  }
  if (!formData.location.name.trim()) {
    errors.location = '请填写出生地点';
  } else if (formData.location.lat == null || formData.location.lon == null) {
    errors.location = '请从城市列表中选定出生地点，以获取经纬度';
  }

  return errors;
}

export function BaziWorkspace({
  isActive,
  activeModule,
  onModuleChange,
  onLoadingChange,
}: BaziWorkspaceProps) {
  const {
    step,
    formData,
    fieldErrors,
    blockingLoading,
    streaming,
    error,
    report,
    activeReportHistoryId,
    setWorkspaceState,
    restoreWorkspace,
  } = useDestinyWorkspaceStore(
    useShallow((state) => ({
      ...state.bazi,
      setWorkspaceState: state.setWorkspaceState,
      restoreWorkspace: state.restoreWorkspace,
    }))
  );

  // ─── 八字合盘本地流程状态（与个人报告 step 分离，独立占满主内容区） ───
  // 必须放在 submit / 历史恢复 effect 之前声明，保证闭包与 hooks 顺序稳定
  const [compatStep, setCompatStep] = useState<CompatibilityFlowStep>('idle');
  const [compatSubmitting, setCompatSubmitting] = useState(false);
  const [compatRelation, setCompatRelation] = useState<RelationType>('romance');
  const [partnerForm, setPartnerForm] = useState<PartnerProfileForm>(() =>
    createDefaultPartnerForm()
  );
  const [compatReport, setCompatReport] = useState<CompatibilityReport | null>(null);
  const [compatError, setCompatError] = useState<string | null>(null);
  const [focusTagsByRel, setFocusTagsByRel] = useState<Partial<Record<RelationType, string[]>>>({});
  const [compatDrawerOpen, setCompatDrawerOpen] = useState(false);
  const [compatQueuedQuestion, setCompatQueuedQuestion] = useState<QueuedQuestion | null>(null);
  const { generate: generateCompatibility, abort: abortCompatibility } =
    useCompatibilityFlow();

  // 清空合盘本地状态助手（主盘提交与重算前调用，留在页面，绝不传入 session）
  const resetLocalCompatibilityState = useCallback(() => {
    abortCompatibility();
    setCompatStep('idle');
    setCompatSubmitting(false);
    setCompatReport(null);
    setCompatError(null);
    setFocusTagsByRel({});
    setPartnerForm(createDefaultPartnerForm());
    setCompatRelation('romance');
  }, [abortCompatibility]);

  // 同步合盘流程激活态到 store：合盘层是覆盖式全屏视图，外层需隐藏表单专属入口（模型切换/接力横幅）
  useEffect(() => {
    setWorkspaceState('bazi', (current) => {
      const next = compatStep !== 'idle';
      return current.compatActive === next ? {} : { compatActive: next };
    });
  }, [compatStep, setWorkspaceState]);

  // 订阅历史列表：用于本地态丢失后仍能回看「上次合盘」
  const historyItems = useHistoryStore((s) => s.items);
  const isHistoryReady = useHistoryStore((s) => s.isInitialized);


  useEffect(() => {
    onLoadingChange?.(blockingLoading);
  }, [blockingLoading, onLoadingChange]);

  useEffect(() => {
    if (isActive) {
      restoreWorkspace('bazi');
    }
  }, [isActive, restoreWorkspace]);

  const isBaziHistoryInitialized = useHistoryStore((state) => state.isInitialized);

  // 从历史记录恢复（个人八字 / 八字合盘）
  useEffect(() => {
    if (!isActive || !isBaziHistoryInitialized) return;
    const params = new URLSearchParams(window.location.search);
    const historyId = params.get('historyId');
    if (!historyId) return;
    const historyItem = useHistoryStore.getState().getItemById(historyId);
    if (historyItem?.type !== 'destiny') return;

    // 合盘档案：直接进入独立合盘报告层
    if (historyItem.subType === 'bazi-compatibility') {
      if (compatStep !== 'idle') return;
      const restoredReport = unwrapCompatibilityReport(historyItem.reportData);
      if (!restoredReport) {
        // 已删除的旧版合盘记录：干净回到表单并清掉 URL 参数，不报错、不提示
        setWorkspaceState('bazi', { step: 'form', lastView: 'form', hasResult: false, error: null });
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('historyId');
        window.history.replaceState({}, '', cleanUrl.toString());
        setCompatStep('idle');
        return;
      }
      const form = historyItem.formData as {
        self?: BaziFormData;
        partner?: {
          name?: string;
          gender?: 'male' | 'female' | null;
          calendarType?: 'lunar' | 'solar';
          birthDate?: PartnerProfileForm['birthDate'];
          birthTime?: PartnerProfileForm['birthTime'];
          location?: { name?: string; lat?: number | null; lon?: number | null; timezone?: string } | null;
        };
        relationType?: RelationType;
        focusTags?: string[];
      };
      if (form.self) {
        setWorkspaceState('bazi', {
          formData: form.self,
          fieldErrors: {},
          error: null,
          errorKind: null,
        });
      }
      if (form.partner) {
        setPartnerForm({
          displayName: form.partner.name?.trim() || '',
          gender:
            form.partner.gender === 'male' || form.partner.gender === 'female'
              ? form.partner.gender
              : 'unspecified',
          calendarType: form.partner.calendarType || 'solar',
          birthDate: form.partner.birthDate || createDefaultPartnerForm().birthDate,
          birthTime: form.partner.birthTime ?? null,
          location: form.partner.location?.name
            ? {
                name: form.partner.location.name,
                lat: form.partner.location.lat ?? null,
                lon: form.partner.location.lon ?? null,
                timezone: form.partner.location.timezone,
              }
            : null,
          locationSkipped: false,
          consentConfirmed: true,
          focusTags: form.focusTags || [],
        });
      }
      const rel = restoredReport.relationType || form.relationType || 'romance';
      setFocusTagsByRel({
        [rel]: restoredReport.focusTags ?? [],
      });
      setCompatReport(restoredReport);
      setCompatRelation(rel);
      setCompatStep('report');
      return;
    }

    if (historyItem.subType !== 'bazi') return;
    const restored = baziSession.restoreFromHistory(historyId);
    if (!restored) {
      // 已删除的旧版八字记录：清掉 URL 参数并留在表单页，不报错
      setWorkspaceState('bazi', { step: 'form', lastView: 'form', hasResult: false, error: null });
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('historyId');
      window.history.replaceState({}, '', cleanUrl.toString());
      return;
    }

    // 恢复个人八字时，若存在关联合盘，预填以便结果页展示「查看合盘」
    const linkedCompat = findRelatedCompatibilityItem(useHistoryStore.getState().items, {
      sourceBaziHistoryId: historyId,
      selfName: (historyItem.formData as BaziFormData | undefined)?.name,
    });
    if (linkedCompat) {
      const compatData = unwrapCompatibilityReport(linkedCompat.reportData);
      if (compatData?.chartFacts && compatData.views) {
        setCompatReport(compatData);
        setPartnerForm(partnerFormFromHistory(linkedCompat));
        const form = linkedCompat.formData as { relationType?: RelationType };
        setCompatRelation(compatData.relationType || form.relationType || 'romance');
        setCompatStep('idle');
      }
    }
  }, [isActive, isBaziHistoryInitialized]);

  useEffect(() => {
    return () => {
      baziSession.cancel();
      clearCopilotMemory();
    };
  }, []);


  // 工作区常驻挂载仅靠显隐切换：切离八字 tab（去紫微/奇门/星座）视同离开页面，清空追问记忆并关合盘抽屉
  const prevActiveRef = useRef(isActive);
  useEffect(() => {
    if (prevActiveRef.current && !isActive) {
      clearCopilotMemory();
      setCompatDrawerOpen(false);
      setCompatQueuedQuestion(null);
    }
    prevActiveRef.current = isActive;
  }, [isActive]);

  const onChange = <K extends keyof BaziFormData>(key: K, next: BaziFormData[K]) => {
    setWorkspaceState('bazi', (current) => ({
      formData: { ...current.formData, [key]: next },
      fieldErrors: { ...current.fieldErrors, [key]: undefined },
    }));
  };

  const submit = async () => {
    const errors = validateForm(formData);
    setWorkspaceState('bazi', { fieldErrors: errors });
    if (Object.keys(errors).length > 0) {
      setWorkspaceState('bazi', {
        errorKind: 'validation',
        error: '参数错误：请先完善表单信息后再开始分析',
      });
      return;
    }

    resetLocalCompatibilityState();
    await baziSession.start(formData);
  };

  const reset = () => {
    baziSession.reset();
  };

  const handleRecalculate = () => {
    resetLocalCompatibilityState();
    baziSession.reset();
  };


  const relatedCompatHistory = useMemo(() => {
    if (!isHistoryReady) return null;
    return findRelatedCompatibilityItem(historyItems, {
      sourceBaziHistoryId: activeReportHistoryId,
      selfName: formData.name,
    });
  }, [historyItems, isHistoryReady, activeReportHistoryId, formData.name, compatReport?.id]);

  // 本地尚无合盘结果时，从历史档案回填（同会话返回 / 刷新后仍可「查看上次合盘」）
  useEffect(() => {
    if (compatReport?.chartFacts && compatReport.views) return;
    if (!relatedCompatHistory) return;
    const reportData = unwrapCompatibilityReport(relatedCompatHistory.reportData);
    if (!reportData?.chartFacts || !reportData.views) return;

    setCompatReport(reportData);
    setPartnerForm(partnerFormFromHistory(relatedCompatHistory));
    const form = relatedCompatHistory.formData as { relationType?: RelationType };
    setCompatRelation(reportData.relationType || form.relationType || 'romance');
  }, [relatedCompatHistory, compatReport?.chartFacts, compatReport?.views]);

  const historyCompatReport = relatedCompatHistory
    ? unwrapCompatibilityReport(relatedCompatHistory.reportData)
    : null;

  const hasExistingCompatibility = Boolean(
    (compatReport?.chartFacts &&
      compatReport.views &&
      Object.keys(compatReport.views).length > 0) ||
      (historyCompatReport?.chartFacts &&
        historyCompatReport.views &&
        Object.keys(historyCompatReport.views).length > 0)
  );

  const existingCompatibilityLabel = useMemo(() => {
    if (!hasExistingCompatibility) return undefined;
    const partner =
      compatReport?.partnerDisplayName?.trim() ||
      historyCompatReport?.partnerDisplayName?.trim() ||
      partnerForm.displayName.trim() ||
      'TA';
    return `查看与${partner}的合盘`;
  }, [
    hasExistingCompatibility,
    compatReport?.partnerDisplayName,
    historyCompatReport?.partnerDisplayName,
    partnerForm.displayName,
  ]);

  const selfSummary = useMemo(() => {
    const d = formData.birthDate;
    return {
      name: formData.name || '我',
      birthText: `${d.year}年${d.month}月${d.day}日`,
      locationText: formData.location?.name || undefined,
    };
  }, [formData]);

  // 合盘追问抽屉所需的双方生辰参数（全部服务端重算，不取前端报告内容）
  const compatDrawerConfig: CompatibilityCopilotConfig | null = useMemo(() => {
    if (!partnerForm.birthTime || !partnerForm.location) return null;
    const sLat = formData.location?.lat;
    const sLon = formData.location?.lon;
    const pLat = partnerForm.location.lat;
    const pLon = partnerForm.location.lon;
    if (
      sLat == null || !Number.isFinite(sLat) || sLon == null || !Number.isFinite(sLon) ||
      pLat == null || !Number.isFinite(pLat) || pLon == null || !Number.isFinite(pLon)
    ) {
      return null;
    }
    const selfBirth = {
      name: formData.name || '我',
      gender: formData.gender as 'male' | 'female',
      calendarType: formData.calendarType,
      birthDate: formData.birthDate,
      birthTime: formData.birthTime,
      location: { name: formData.location.name, lat: sLat, lon: sLon, timezone: formData.location.timezone ?? undefined },
    };
    const partnerBirth = {
      name: partnerForm.displayName.trim() || 'TA',
      gender: partnerForm.gender === 'unspecified' ? null : partnerForm.gender,
      calendarType: partnerForm.calendarType,
      birthDate: partnerForm.birthDate,
      birthTime: partnerForm.birthTime,
      location: { name: partnerForm.location.name, lat: pLat, lon: pLon, timezone: partnerForm.location.timezone ?? undefined },
    };
    return {
      selfBirth,
      partnerBirth,
      relationType: compatRelation,
      focusTags: focusTagsByRel[compatRelation] ?? [],
      selfDisplayName: selfBirth.name,
      partnerDisplayName: partnerBirth.name,
    };
  }, [formData, partnerForm, compatRelation, focusTagsByRel]);

  /**
   * 开启 / 重新测算合盘：进入对方资料表单。
   * 不清空已有报告与对方资料，方便从八字结果页再次进入后编辑重算；
   * 仅在首次无资料时初始化默认表单。
   */
  const startCompatibility = useCallback(() => {
    setCompatError(null);
    setCompatSubmitting(false);
    setPartnerForm((prev) => {
      // 已有对方资料（含上次合盘）则保留，避免无效重填
      if (prev.displayName.trim() || prev.consentConfirmed || compatReport) {
        return prev;
      }
      return createDefaultPartnerForm();
    });
    setCompatStep('partner-form');
  }, [compatReport]);

  /** 回看已生成的合盘报告（不重算、不扣费）；必要时先从历史回填 */
  const resumeCompatibilityReport = useCallback(() => {
    if (!compatReport?.chartFacts || !compatReport.views) {
      if (!relatedCompatHistory) return;
      const fromHistory = unwrapCompatibilityReport(relatedCompatHistory.reportData);
      if (!fromHistory?.chartFacts || !fromHistory.views) return;
      setCompatReport(fromHistory);
      setPartnerForm(partnerFormFromHistory(relatedCompatHistory));
      const form = relatedCompatHistory.formData as { relationType?: RelationType };
      setCompatRelation(fromHistory.relationType || form.relationType || 'romance');
    }
    setCompatError(null);
    setCompatSubmitting(false);
    setCompatStep('report');
  }, [compatReport, relatedCompatHistory]);

  /**
   * 从合盘层回到八字结果/表单。
   * 保留 compatReport / partnerForm，使八字页可再进入「查看上次合盘」。
   */
  const backFromCompatibility = useCallback(() => {
    abortCompatibility();
    setCompatDrawerOpen(false);
    setCompatQueuedQuestion(null);
    setCompatStep('idle');
    setCompatSubmitting(false);
    // 合盘恢复依赖 URL 的 historyId（重挂载后重放），退出合盘层时清理，避免下次进入八字时误恢复
    const url = new URL(window.location.href);
    if (url.searchParams.has('historyId')) {
      url.searchParams.delete('historyId');
      window.history.replaceState({}, '', url.toString());
    }
    // 若个人报告已就绪，确保落在结果步，避免返回后只剩表单
    if (report) {
      setWorkspaceState('bazi', {
        step: 'result',
        lastView: 'result',
        hasResult: true,
      });
    }
  }, [abortCompatibility, report, setWorkspaceState]);

  const submitCompatibility = async () => {
    if (!partnerForm.consentConfirmed) {
      setCompatError('请先确认已获得对方同意');
      return;
    }
    // 合盘双方出生时间与出生地经纬度必填：任一缺失时停留在资料表单并给出明确提示
    const hasSelfTime = Boolean(
      formData.birthTime?.hour?.trim() && formData.birthTime?.minute?.trim()
    );
    const hasSelfLocation =
      formData.location?.lat != null &&
      Number.isFinite(formData.location.lat) &&
      formData.location?.lon != null &&
      Number.isFinite(formData.location.lon);
    if (!hasSelfTime || !hasSelfLocation) {
      setCompatError('发起合盘前，请先在我的八字资料中补全出生时间和出生地经纬度');
      setCompatStep('partner-form');
      return;
    }
    const hasPartnerTime = Boolean(
      partnerForm.birthTime?.hour?.trim() && partnerForm.birthTime?.minute?.trim()
    );
    const hasPartnerLocation =
      partnerForm.location?.lat != null &&
      Number.isFinite(partnerForm.location.lat) &&
      partnerForm.location?.lon != null &&
      Number.isFinite(partnerForm.location.lon);
    if (!hasPartnerTime || !hasPartnerLocation) {
      setCompatError('请先补全对方的出生时间，并从城市列表选定出生地点');
      setCompatStep('partner-form');
      return;
    }
    setCompatError(null);
    setCompatSubmitting(true);

    await generateCompatibility({
      selfForm: formData,
      partnerForm,
      relationType: compatRelation,
      sourceBaziHistoryId: activeReportHistoryId,
      onReport: (next) => {
        setCompatReport(next);
        setFocusTagsByRel((prev) => ({
          ...prev,
          ...Object.fromEntries(
            RELATION_OPTIONS.map((o) => [
              o.key,
              o.key === compatRelation ? (partnerForm.focusTags ?? []) : (prev[o.key] ?? []),
            ])
          ),
        }));
        setCompatRelation(compatRelation);
        setCompatStep('report');
        setCompatSubmitting(false);
      },
      onError: (message) => {
        setCompatError(message);
        setCompatStep('partner-form');
        setCompatSubmitting(false);
      },
    });
    setCompatSubmitting(false);
  };

  /** 四个视角一次已给全：Tab 切换只做本地状态切换，零请求、零等待 */
  const handleCompatRelationChange = (next: RelationType) => {
    if (next === compatRelation) return;
    setCompatError(null);
    setCompatRelation(next);
  };

  const stepTransitionClass =
    'transition-all duration-300 motion-reduce:transition-opacity motion-reduce:duration-150';
  const stepTransitionStyle = {
    transitionTimingFunction: 'cubic-bezier(0.4, 0, 0.2, 1)',
  } as const;

  const inCompatFlow = compatStep !== 'idle';

  return (
    <DestinyPageScaffold withNavOffset tone="blue">
      <div className="relative h-full min-h-0 w-full overflow-hidden">
        <div className="relative flex h-full min-h-0 flex-col p-4 sm:p-6">
          {step === 'form' && !inCompatFlow && (
            <header className="flex shrink-0 flex-col gap-2">
              <div className="flex items-start justify-between gap-3" data-testid="destiny-workspace-toolbar">
                <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
                  <h1 className="font-heading text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
                    八字格局精批
                  </h1>
                  <span className="inline-flex items-center rounded-full bg-blue-500/10 px-3 py-1 text-xs font-semibold text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
                    信息输入
                  </span>
                </div>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                填写生辰时空信息，本地为你生成完整命理解读
              </p>
            </header>
          )}

          <div className={cn('relative min-h-0 flex-1', !inCompatFlow && 'mt-4 sm:mt-6')}>
            {/* 合盘全屏层：独立报告页，不与个人报告混排；内部自管滚动，避免底栏 fixed 穿透左侧导航 */}
            {inCompatFlow ? (
              <div className="absolute inset-0 z-20 flex min-h-0 flex-col overflow-hidden">
                {compatStep === 'partner-form' && (
                  <CompatibilityPartnerForm
                    selfSummary={selfSummary}
                    value={partnerForm}
                    relationType={compatRelation}
                    submitting={compatSubmitting}
                    error={compatError}
                    onRelationChange={setCompatRelation}
                    onChange={(patch) => setPartnerForm((prev) => ({ ...prev, ...patch }))}
                    onBack={backFromCompatibility}
                    onSubmit={() => {
                      void submitCompatibility();
                    }}
                  />
                )}
                {compatStep === 'report' && compatReport && (
                  <CompatibilityReportView
                    report={compatReport}
                    activeRelation={compatRelation}
                    error={compatError}
                    onBack={backFromCompatibility}
                    onOpenMyBazi={backFromCompatibility}
                    onRelationChange={handleCompatRelationChange}
                    focusTagsByRelation={focusTagsByRel}
                    onToggleFocusTag={(rel, tag) => {
                      setFocusTagsByRel((prev) => {
                        const cur = prev[rel] ?? [];
                        return {
                          ...prev,
                          [rel]: cur.includes(tag) ? cur.filter((t) => t !== tag) : [tag, ...cur],
                        };
                      });
                    }}
                    onOpenCopilot={(preset) => {
                      setCompatDrawerOpen(true);
                      if (preset) {
                        setCompatQueuedQuestion({ id: Date.now(), text: preset });
                      }
                    }}
                    onToggleAction={(actionId) => {
                      setCompatReport((prev) => {
                        if (!prev) return prev;
                        const view = prev.views[compatRelation];
                        if (!view) return prev;
                        return {
                          ...prev,
                          views: {
                            ...prev.views,
                            [compatRelation]: {
                              ...view,
                              weeklyActions: view.weeklyActions.map((a) =>
                                a.id === actionId ? { ...a, done: !a.done } : a
                              ),
                            },
                          },
                        };
                      });
                    }}
                    onRefill={() => setCompatStep('partner-form')}
                  />
                )}
              </div>
            ) : null}

            {/* 表单步 */}
            <div
              className={cn(
                'absolute inset-0 min-h-0 overflow-y-auto pr-1 form-scrollbar max-lg:transform-none',
                stepTransitionClass,
                step === 'form' && !inCompatFlow
                  ? 'pointer-events-auto z-10 opacity-100 translate-y-0'
                  : 'pointer-events-none z-0 opacity-0 translate-y-2 motion-reduce:translate-y-0'
              )}
              style={stepTransitionStyle}
              data-testid="bazi-form-scroll"
              aria-hidden={step !== 'form' || inCompatFlow}
              inert={step !== 'form' || inCompatFlow}
              data-step-layer="form"
            >
              <BaziInputForm
                value={formData}
                submitting={blockingLoading || streaming}
                error={error}
                fieldErrors={fieldErrors}
                onChange={onChange}
                onSubmit={() => {
                  void submit();
                }}
                onReset={reset}
                requireExactLocation
              />
            </div>

            {/* 结果步 */}
            <div
              className={cn(
                'absolute inset-0 h-full min-h-0 w-full',
                stepTransitionClass,
                step === 'result' && !inCompatFlow
                  ? 'pointer-events-auto z-10 opacity-100 translate-y-0'
                  : 'pointer-events-none z-0 opacity-0 translate-y-2 motion-reduce:translate-y-0'
              )}
              style={stepTransitionStyle}
              aria-hidden={step !== 'result' || inCompatFlow}
              inert={step !== 'result' || inCompatFlow}
              data-step-layer="result"
              data-testid="bazi-report"
            >

              <DestinyShell
                report={report}
                streaming={streaming}
                streamError={error}
                activeModule={activeModule}
                title="八字格局精批"
                subtitleTag="八字格局精批"
                onModuleChange={onModuleChange}
                onRecalculate={handleRecalculate}
                onStartCompatibility={startCompatibility}
                hasExistingCompatibility={hasExistingCompatibility}
                onViewExistingCompatibility={resumeCompatibilityReport}
                existingCompatibilityLabel={existingCompatibilityLabel}
              />
            </div>
          </div>
        </div>
      </div>

      <StarDecodeOverlay open={blockingLoading} />

      {compatReport && compatDrawerConfig ? (
        <AICoPilotDrawer
          open={compatDrawerOpen}
          onOpenChange={setCompatDrawerOpen}
          report={null}
          compatConfig={compatDrawerConfig}
          queuedQuestion={compatQueuedQuestion}
          onQueuedQuestionHandled={() => setCompatQueuedQuestion(null)}
        />
      ) : null}
    </DestinyPageScaffold>
  );
}
