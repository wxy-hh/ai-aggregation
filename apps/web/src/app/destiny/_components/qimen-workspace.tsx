'use client';

import React, { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useHistoryStore } from '@/stores/history-store';
import { qimenSession } from '@/lib/destiny/qimen-session';
import { cn } from '@/lib/utils';
import { DestinyPageScaffold } from './layout/destiny-page-scaffold';
import { QimenInputForm } from './qimen-input-form';
import { QimenAnalysisResult } from './qimen-analysis-result';
import { QimenFollowUpDrawer, type QimenFollowUpLaunch } from '@/components/destiny/qimen-follow-up-drawer';
import type { QimenFormData } from './qimen-types';

type QimenWorkspaceProps = {
  isActive: boolean;
  onLoadingChange?: (loading: boolean) => void;
};

export function validateQimenForm(formData: QimenFormData): Partial<Record<keyof QimenFormData, string>> {
  const errors: Partial<Record<keyof QimenFormData, string>> = {};

  if (!formData.datetime.trim()) {
    errors.datetime = '请填写起局时间';
  }
  if (!formData.location.name.trim()) {
    errors.location = '请从城市列表选择起局地点';
  } else if (typeof formData.location.lon !== 'number' || !Number.isFinite(formData.location.lon)) {
    errors.location = '请从城市列表选择带坐标的起局城市（需重新点选城市）';
  }

  const desc = formData.description.trim();
  if (!desc) {
    errors.description = '请填写问题描述';
  } else if (desc.length < 10) {
    errors.description = '问题描述至少 10 个字';
  }

  return errors;
}

export function QimenWorkspace({ isActive, onLoadingChange }: QimenWorkspaceProps) {
  const {
    step,
    formData,
    fieldErrors,
    blockingLoading,
    error,
    errorKind,
    baseResult,
    sections,
    setWorkspaceState,
    restoreWorkspace,
  } = useDestinyWorkspaceStore(
    useShallow((state) => ({
      ...state.qimen,
      setWorkspaceState: state.setWorkspaceState,
      restoreWorkspace: state.restoreWorkspace,
    }))
  );

  useEffect(() => {
    onLoadingChange?.(blockingLoading);
  }, [blockingLoading, onLoadingChange]);

  // 历史库水合完成后才允许 URL 恢复：冷启动时 IndexedDB 水合异步，过早读取会静默失败且不重试
  const isQimenHistoryInitialized = useHistoryStore((state) => state.isInitialized);

  // 模块激活时恢复视图，并尝试从 URL 历史参数恢复
  useEffect(() => {
    if (isActive) {
      restoreWorkspace('qimen');
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const historyId = params.get('historyId');
        if (historyId && isQimenHistoryInitialized) {
          qimenSession.restoreFromHistory(historyId);
        }
      }
    }
  }, [isActive, restoreWorkspace, isQimenHistoryInitialized]);

  // 组件卸载时安静暂停推演，释放在途网络与定时器
  useEffect(() => {
    return () => {
      qimenSession.cancel();
    };
  }, []);

  const onChange = <K extends keyof QimenFormData>(key: K, next: QimenFormData[K]) => {
    setWorkspaceState('qimen', (current) => ({
      formData: { ...current.formData, [key]: next },
      fieldErrors: { ...current.fieldErrors, [key]: undefined },
    }));
  };

  const [copilotOpen, setCopilotOpen] = React.useState(false);
  const [copilotLaunch, setCopilotLaunch] = React.useState<QimenFollowUpLaunch | null>(null);
  const [copilotDraft, setCopilotDraft] = React.useState<string | null>(null);

  const handleAsk = (launch?: { question?: string; focusPalace?: number; focusPalaceName?: string; initialDraft?: string }) => {
    setCopilotLaunch(launch && (launch.question || launch.focusPalace) ? { ...launch, nonce: Date.now() } : null);
    setCopilotDraft(launch && typeof launch.initialDraft === 'string' ? launch.initialDraft : null);
    setCopilotOpen(true);
  };

  // 本地校验失败待聚焦的字段键：结果态切回表单后也要等 DOM 可交互再定位聚焦
  const pendingFocusKeyRef = React.useRef<keyof QimenFormData | null>(null);

  useEffect(() => {
    if (step !== 'form') return;
    const pendingKey = pendingFocusKeyRef.current;
    if (!pendingKey) return;
    pendingFocusKeyRef.current = null;
    const idMap: Partial<Record<keyof QimenFormData, string>> = {
      datetime: 'qimen-datetime',
      location: 'qimen-location-trigger',
      description: 'qimen-description',
    };
    const target = idMap[pendingKey] ? document.getElementById(idMap[pendingKey]!) : null;
    if (!target) return;
    const reduceMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    target.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
    target.focus();
  }, [step, fieldErrors]);

  const submit = async () => {
    const errors = validateQimenForm(formData);
    if (Object.keys(errors).length > 0) {
      // BUG-11：前端本地格式校验只写 fieldErrors，不写全局 error；服务端接口错误才走全局通道
      const firstKey = (['datetime', 'location', 'description'] as const).find((k) => Boolean(errors[k])) || null;
      pendingFocusKeyRef.current = firstKey;
      setWorkspaceState('qimen', {
        fieldErrors: errors,
        error: null,
        errorKind: null,
        ...(step !== 'form' ? { step: 'form' as const, lastView: 'form' as const } : {}),
      });
      return;
    }
    pendingFocusKeyRef.current = null;
    setWorkspaceState('qimen', { fieldErrors: errors });

    await qimenSession.start(formData);
  };

  const reset = () => {
    qimenSession.reset();
  };

  const stepTransitionClass =
    'transition-all duration-300 motion-reduce:transition-opacity motion-reduce:duration-150';
  const stepTransitionStyle = {
    transitionTimingFunction: 'cubic-bezier(0.4, 0, 0.2, 1)',
  } as const;

  return (
    <DestinyPageScaffold withNavOffset tone="indigo">
      <div className="relative h-full min-h-0 w-full overflow-hidden">
        <div className="relative flex h-full min-h-0 flex-col p-4 sm:p-6">
          {step === 'form' && (
            <header className="flex shrink-0 flex-col gap-2">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
                  <h1 className="font-heading text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
                    奇门遁甲演化
                  </h1>
                  <span className="inline-flex items-center rounded-full bg-violet-500/10 px-3 py-1 text-xs font-semibold text-violet-600 dark:bg-violet-500/15 dark:text-violet-400">
                    信息输入
                  </span>
                </div>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                填写起局时空与问题描述，系统基于时家奇门进行演化分析
              </p>
            </header>
          )}

          <div className="relative mt-4 min-h-0 flex-1 sm:mt-6">
            <div
              className={cn(
                'absolute inset-0 min-h-0 overflow-y-auto pr-1 form-scrollbar max-lg:transform-none',
                stepTransitionClass,
                step === 'form'
                  ? 'pointer-events-auto z-10 opacity-100 translate-y-0'
                  : 'pointer-events-none z-0 opacity-0 translate-y-2 motion-reduce:translate-y-0'
              )}
              style={stepTransitionStyle}
              data-testid="qimen-form-scroll"
              aria-hidden={step !== 'form'}
              inert={step !== 'form'}
            >
              <QimenInputForm
                value={formData}
                submitting={blockingLoading}
                error={error}
                fieldErrors={fieldErrors}
                onChange={onChange}
                onSubmit={() => {
                  void submit();
                }}
                onReset={reset}
              />
            </div>

            <div
              className={cn(
                'absolute inset-0 min-h-0 overflow-y-auto pr-1 custom-scrollbar',
                stepTransitionClass,
                step === 'result'
                  ? 'pointer-events-auto z-10 opacity-100 translate-y-0'
                  : 'pointer-events-none z-0 opacity-0 translate-y-2 motion-reduce:translate-y-0'
              )}
              style={stepTransitionStyle}
              aria-hidden={step !== 'result'}
              inert={step !== 'result'}
              data-testid="qimen-result"
            >
              <QimenAnalysisResult
                baseResult={baseResult}
                sections={sections}
                error={error}
                errorKind={errorKind}
                onAsk={handleAsk}
                description={formData.description}
                onBackToForm={() =>
                  setWorkspaceState('qimen', {
                    step: 'form',
                    lastView: 'form',
                  })
                }
                onRetry={() => {
                  void submit();
                }}
              />
            </div>
          </div>
        </div>
        <QimenFollowUpDrawer
          open={copilotOpen}
          onOpenChange={setCopilotOpen}
          context={{
            datetime: formData.datetime.replace('T', ' '),
            location: formData.location.name || '起局地点',
            longitude: formData.location.lon ?? 120,
            timezone: formData.location.timezone ?? 'Asia/Shanghai',
            isStandardTime: formData.isStandardTime,
            juMethod: formData.juMethod,
          }}
          category={formData.category}
          initialDraft={copilotDraft}
          launch={copilotLaunch}
        />
      </div>
    </DestinyPageScaffold>
  );
}
