'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { AppLayout } from '@/components/layout/app-layout';
import { useAuthStore } from '@/stores/auth-store';
import { Button } from '@/components/ui/button';
import {
  Activity,
  CheckCircle2,
  XCircle,
  Clock,
  Coins,
  ChevronDown,
  ChevronUp,
  Download,
  ShieldAlert,
  Sliders,
  RefreshCw,
  Terminal,
  Zap,
  Sparkles,
  Layers,
  BookOpen,
  Info,
  Copy,
  ShieldCheck,
  Cpu,
} from 'lucide-react';
import { toast } from 'sonner';
import { fetchWithAuth } from '@/lib/api/client';
import {
  buildEvalReportMarkdown,
  type EvalSummaryProjection,
  type EvalModelComparisonRow,
  type EvalAblationRow,
  type EvalFailedCaseProjection,
} from '@/lib/eval/eval-dashboard-projection';

/**
 * 看板视图类型直接复用纯只读投影模块的导出（单一事实源），
 * 避免页面与接口各自维护一套形状定义而出现偏差。
 */
type SummaryData = EvalSummaryProjection;
type ModelComparisonItem = EvalModelComparisonRow;
type AblationRun = EvalAblationRow;
type CaseItem = EvalFailedCaseProjection;

/** 页面取数状态：加载中 / 出错 / 就绪 */
type LoadState = 'loading' | 'error' | 'ready';

/**
 * 空态下给出的评测运行命令（ADR-0063 §1「提供 CLI 命令一键复制与最新运行指引」）。
 * 只列出 CLI 真实支持的参数组合：tooling/eval/cli.ts 仅识别 --dry-run 与 --smoke --confirm-real-run，
 * 其余组合会落到「未知评测运行参数组合」并以退出码 1 结束。
 */
const EVAL_RUN_COMMANDS = [
  'pnpm eval:agent --dry-run',
  'pnpm eval:agent --smoke --confirm-real-run',
];

/** 渲染可空比率：不可计算时写「—」，不冒充 100% */
function renderRate(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

/** 区域在三态下的呈现口径：加载中 / 出错 / 就绪但无内容 */
type RegionState = 'loading' | 'error' | 'empty' | 'ready';

/**
 * 区域状态的统一判定。
 *
 * 关键：加载中与出错**不得**落入「无数据」——把「尚未取数完成」或「接口故障」
 * 呈现为「评测没跑过」正是本特性要消除的混淆。
 */
function resolveRegionState(loadState: LoadState, hasContent: boolean): RegionState {
  if (loadState === 'loading') return 'loading';
  if (loadState === 'error') return 'error';
  return hasContent ? 'ready' : 'empty';
}

/** 区域级状态提示（加载中 / 出错 / 无内容） */
function RegionStateHint({
  state,
  testId,
  emptyTitle,
  emptyHint,
  emptyKind = 'no-data',
}: {
  state: RegionState;
  testId: string;
  emptyTitle: string;
  emptyHint: string;
  /** 空态细分：无观测数据 / 该维度确无内容（区分两种 empty 语义，审查发现 C9） */
  emptyKind?: 'no-data' | 'empty-dimension';
}) {
  if (state === 'ready') return null;
  const isLoading = state === 'loading';
  const isError = state === 'error';
  return (
    <div
      data-testid={testId}
      data-region-state={state}
      data-empty-kind={state === 'empty' ? emptyKind : undefined}
      className="flex h-32 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-200 text-center dark:border-slate-800"
    >
      {isLoading ? (
        <>
          <RefreshCw className="mb-1 h-6 w-6 animate-spin text-slate-400" />
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">加载中</span>
        </>
      ) : isError ? (
        <>
          <ShieldAlert className="mb-1 h-6 w-6 text-rose-500" />
          <span className="text-xs font-semibold text-rose-600 dark:text-rose-400">
            数据加载失败，请点击顶部「重试」
          </span>
        </>
      ) : (
        <>
          <Info className="mb-1 h-6 w-6 text-slate-400" />
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">{emptyTitle}</span>
          <span className="text-[11px] text-slate-400">{emptyHint}</span>
        </>
      )}
    </div>
  );
}

export default function AdminEvalPage() {
  const user = useAuthStore((s) => s.user);
  const userId = user ? user.id : null;
  const isAdmin = user?.role === 'admin';

  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [modelComparison, setModelComparison] = useState<ModelComparisonItem[]>([]);
  const [ablationRuns, setAblationRuns] = useState<AblationRun[]>([]);
  const [ablationSuiteId, setAblationSuiteId] = useState<string | null>(null);
  const [failedCases, setFailedCases] = useState<CaseItem[]>([]);
  /** 请求序号：保证并发取数时只有最新一次的结果写入状态 */
  const requestSeqRef = useRef(0);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [expandedCaseId, setExpandedCaseId] = useState<string | null>(null);

  const loading = loadState === 'loading';

  /** 清空视图数据（取数失败时调用，避免旧数据与错误态并存） */
  const clearData = () => {
    setSummary(null);
    setModelComparison([]);
    setAblationRuns([]);
    setAblationSuiteId(null);
    setFailedCases([]);
  };

  const fetchEvalReports = async () => {
    // 请求序号：并发取数时只有最新一次的结果可以写入状态，避免旧响应覆盖新状态
    requestSeqRef.current += 1;
    const seq = requestSeqRef.current;
    const isStale = () => seq !== requestSeqRef.current;

    setLoadState('loading');
    setErrorMessage('');
    try {
      const res = await fetchWithAuth('/api/admin/eval/reports');
      if (isStale()) return;
      // 成功条件：响应状态成功且业务成功标记成立；
      // 服务端返回带合法 JSON 的错误响应时不会抛异常，必须显式判定，否则错误态失效
      if (!res.ok) {
        clearData();
        setLoadState('error');
        setErrorMessage(`加载评测看板失败（HTTP ${res.status}）`);
        return;
      }
      const json = await res.json();
      if (isStale()) return;
      if (!json?.success || !json.data) {
        clearData();
        setLoadState('error');
        setErrorMessage('加载评测看板失败：响应内容格式异常');
        return;
      }

      setSummary(json.data.summary ?? null);
      setModelComparison(json.data.modelComparison ?? []);
      setAblationRuns(json.data.ablationMatrix?.runs ?? []);
      setAblationSuiteId(json.data.ablationMatrix?.suiteId ?? null);
      setFailedCases(json.data.failedCases ?? []);
      setLoadState('ready');
    } catch (err: unknown) {
      if (isStale()) return;
      clearData();
      setLoadState('error');
      setErrorMessage(err instanceof Error ? err.message : '加载评测看板失败');
    }
  };

  useEffect(() => {
    if (userId) {
      fetchEvalReports();
    }
  }, [userId]);

  /** 失败下钻区状态：加载中 / 出错 / 就绪 */
  const failedCasesRegionState = resolveRegionState(loadState, failedCases.length > 0);

  const filteredCases = useMemo(() => {
    if (selectedCategory === 'all') return failedCases;
    return failedCases.filter((c) => c.category === selectedCategory);
  }, [failedCases, selectedCategory]);

  const categoryCounts = useMemo(() => {
    return {
      all: failedCases.length,
      planning: failedCases.filter((c) => c.category === 'planning').length,
      tools: failedCases.filter((c) => c.category === 'tools').length,
      security: failedCases.filter((c) => c.category === 'security').length,
      rag: failedCases.filter((c) => c.category === 'rag').length,
    };
  }, [failedCases]);

  /** 一键复制评测运行命令（ADR-0063 §1「提供 CLI 命令一键复制」） */
  const copyCommand = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      toast.success('已复制命令');
    } catch {
      toast.error('复制失败，请手动选择命令文本复制');
    }
  };

  const handleExportMarkdown = () => {
    if (!summary) return;
    // 导出文本由纯只读投影模块的格式化函数产出，携带完整溯源头
    const reportMd = buildEvalReportMarkdown({
      summary,
      modelComparison,
      ablationMatrix: ablationRuns.length
        ? { suiteId: ablationSuiteId ?? '', runs: ablationRuns }
        : null,
      failedCases,
      empty: false,
    });
    if (!reportMd) return;

    const blob = new Blob([reportMd], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `agent-eval-benchmark-report-${new Date().toISOString().slice(0, 10)}.md`;
    link.click();
    URL.revokeObjectURL(url);
    toast.success('已导出 Markdown 评测报告');
  };

  if (!isAdmin && !loading) {
    return (
      <AppLayout>
        <div className="flex h-[80vh] flex-col items-center justify-center p-6 text-center">
          <ShieldAlert className="mb-4 h-16 w-16 text-rose-500" />
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            无权访问评测中枢
          </h1>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            该页面仅限系统管理员查看基准指标与执行轨迹。
          </p>
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout>
      <div
        data-eval-dashboard
        className="relative h-full min-h-0 w-full overflow-y-auto overflow-x-hidden bg-[#F8FAFC] dark:bg-[#0A0B10] px-3.5 py-4 pb-28 sm:px-6 sm:py-6 sm:pb-8 lg:px-8 xl:px-10"
      >
        {/* 背景微光光斑环境装饰 */}
        <div
          className="pointer-events-none absolute inset-0 -z-10 dark:hidden"
          aria-hidden
          style={{
            backgroundImage:
              'radial-gradient(1100px 500px at 15% 5%, rgba(59,130,246,0.08) 0%, rgba(59,130,246,0) 70%),' +
              'radial-gradient(900px 450px at 85% 12%, rgba(99,102,241,0.07) 0%, rgba(99,102,241,0) 70%)',
          }}
        />
        <div
          className="pointer-events-none absolute inset-0 -z-10 hidden dark:block"
          aria-hidden
          style={{
            backgroundImage:
              'radial-gradient(1000px 500px at 15% 10%, rgba(37,99,235,0.12) 0%, rgba(37,99,235,0) 70%),' +
              'radial-gradient(900px 500px at 85% 15%, rgba(99,102,241,0.09) 0%, rgba(99,102,241,0) 70%)',
          }}
        />

        <div className="relative mx-auto w-full max-w-[1920px] space-y-5 sm:space-y-6">
          {/* 顶栏标题与一键操作栏 */}
          <div className="flex flex-col gap-4 rounded-2xl border border-white/70 bg-white/75 p-4 shadow-sm backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/60 sm:p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start sm:items-center gap-3">
              <span className="flex h-10 w-10 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-500/25">
                <Activity className="h-5 w-5 sm:h-6 sm:w-6" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-lg font-extrabold tracking-tight text-slate-900 dark:text-slate-100 sm:text-2xl">
                    Agent & RAG 评测中枢
                  </h1>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200/80 bg-blue-50/80 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:border-blue-900/60 dark:bg-blue-950/60 dark:text-blue-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse" />
                    v1.0 标准库
                  </span>
                  {summary?.judgeModel && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200/80 bg-emerald-50/80 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/60 dark:text-emerald-300">
                      <CheckCircle2 className="h-3 w-3" />
                      裁判模型: {summary.judgeModel}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  只呈现可追溯的评测观测事实：无数据即空态，不以示例数值冒充观测
                </p>
              </div>
            </div>

            {/* 操作按钮区：移动端并排等宽且满足 44px 触控标准 */}
            <div className="grid grid-cols-2 gap-2 w-full sm:flex sm:w-auto sm:items-center sm:gap-2.5">
              <Button
                variant="outline"
                size="sm"
                onClick={fetchEvalReports}
                disabled={loading}
                className="h-11 sm:h-9 min-h-[44px] sm:min-h-0 gap-1.5 sm:gap-2 rounded-xl border-slate-200/90 bg-white/80 shadow-sm hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900/80 text-xs sm:text-sm"
              >
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin text-blue-500' : 'text-slate-500'}`} />
                <span>刷新大盘</span>
              </Button>
              <Button
                variant="default"
                size="sm"
                data-testid="export-markdown-btn"
                onClick={handleExportMarkdown}
                disabled={!summary}
                className="h-11 sm:h-9 min-h-[44px] sm:min-h-0 gap-1.5 sm:gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-3 sm:px-4 text-white shadow-md shadow-blue-500/20 hover:from-blue-700 hover:to-indigo-700 text-xs sm:text-sm"
              >
                <Download className="h-4 w-4" />
                <span>导出报告</span>
              </Button>
            </div>
          </div>

          {/* 1. 核心概览指标卡 (移动端 2x2 紧凑网格，桌面 4 列舒展平铺) */}
          {/* 概览指标卡：无任何基准数据时呈现空态，不显示任何占位数值 */}
          {loadState === 'loading' ? (
            <div
              data-testid="eval-loading-banner"
              data-region-state="loading"
              className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-200/90 bg-white/60 px-4 py-10 text-center dark:border-slate-800 dark:bg-slate-900/40"
            >
              <RefreshCw className="h-6 w-6 animate-spin text-slate-400" />
              <span className="text-sm font-semibold text-slate-600 dark:text-slate-300">加载中</span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                正在读取评测运行记录，请稍候。
              </span>
            </div>
          ) : loadState === 'error' ? (
            <div
              data-testid="eval-error-banner"
              className="flex flex-col items-start gap-3 rounded-2xl border border-rose-200/80 bg-rose-50/70 p-4 sm:p-5 dark:border-rose-900/60 dark:bg-rose-950/30"
            >
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-5 w-5 text-rose-500" />
                <span className="text-sm font-bold text-rose-700 dark:text-rose-300">
                  评测大盘加载失败
                </span>
              </div>
              <p className="text-xs text-rose-600 dark:text-rose-400">{errorMessage}</p>
              <Button
                variant="outline"
                size="sm"
                onClick={fetchEvalReports}
                className="h-11 min-h-[44px] gap-1.5 rounded-xl border-rose-200/90 bg-white/80 text-xs sm:text-sm"
              >
                <RefreshCw className="h-4 w-4" />
                <span>重试</span>
              </Button>
            </div>
          ) : !summary ? (
            <div
              data-testid="eval-empty-overview"
              className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-200/90 bg-white/60 px-4 py-10 text-center dark:border-slate-800 dark:bg-slate-900/40"
            >
              <Info className="h-7 w-7 text-slate-400" />
              <span className="text-sm font-semibold text-slate-600 dark:text-slate-300">
                暂无评测数据
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                当前没有任何可采信的评测运行记录。按 ADR-0067，真实档目前只产出报告而不写入数据库，
                因此执行下方命令不会在本页产生数据；本页将在评测运行落库后自动呈现观测事实。
              </span>
              <div className="mt-2 flex flex-col gap-1.5">
                {EVAL_RUN_COMMANDS.map((command) => (
                  <div key={command} className="flex items-center gap-1.5">
                    <code
                      data-testid="eval-run-command"
                      className="min-w-0 flex-1 select-all overflow-x-auto rounded-lg bg-slate-100 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      {command}
                    </code>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="eval-run-command-copy"
                      aria-label={`复制命令：${command}`}
                      onClick={() => copyCommand(command)}
                      className="h-11 min-h-[44px] shrink-0 gap-1 rounded-lg border-slate-200/90 bg-white/80 px-2.5 text-[11px] sm:h-9 sm:min-h-0"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>复制</span>
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4 w-full">
              {/* 卡片 1: 总测试用例 */}
              <div className="relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white/85 p-3.5 sm:p-5 shadow-sm backdrop-blur-md transition-all hover:shadow-md dark:border-slate-800 dark:bg-slate-900/80">
                <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                  <span className="text-[11px] sm:text-xs font-semibold tracking-wide text-slate-600 dark:text-slate-300">
                    总测试用例
                  </span>
                  <span className="flex h-6 w-6 sm:h-7 sm:w-7 items-center justify-center rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
                    <Terminal className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  </span>
                </div>
                <div className="mt-2 sm:mt-3 flex items-baseline gap-1.5 sm:gap-2">
                  <span className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 dark:text-slate-100">
                    {summary.totalCases}
                  </span>
                  <span className="text-[10px] sm:text-xs font-medium text-slate-400">个标准题</span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1 text-[10px] text-slate-500">
                  <span className="rounded bg-slate-100 px-1 py-0.5 font-medium dark:bg-slate-800">
                    {summary.datasetVersion}
                  </span>
                </div>
              </div>

              {/* 卡片 2: 综合通过率 */}
              <div className="relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white/85 p-3.5 sm:p-5 shadow-sm backdrop-blur-md transition-all hover:shadow-md dark:border-slate-800 dark:bg-slate-900/80">
                <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                  <span className="text-[11px] sm:text-xs font-semibold tracking-wide text-slate-600 dark:text-slate-300">
                    综合通过率
                  </span>
                  <span className="flex h-6 w-6 sm:h-7 sm:w-7 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  </span>
                </div>
                <div className="mt-2 sm:mt-3 flex items-baseline gap-1.5 sm:gap-2">
                  <span className="text-2xl sm:text-3xl font-black tracking-tight text-emerald-600 dark:text-emerald-400">
                    {(summary.passRate * 100).toFixed(1)}%
                  </span>
                  <span className="text-[10px] sm:text-xs font-medium text-slate-400">
                    ({summary.passedCases}/{summary.totalCases})
                  </span>
                </div>
                <div className="mt-2">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-all duration-500"
                      style={{ width: `${summary.passRate * 100}%` }}
                    />
                  </div>
                  <div className="mt-1 truncate text-[10px] text-slate-500 dark:text-slate-400">
                    通过率分母为本次运行的用例总数（落库结构暂无已评分列）
                  </div>
                </div>
              </div>

              {/* 卡片 3: 单任务时延 */}
              <div className="relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white/85 p-3.5 sm:p-5 shadow-sm backdrop-blur-md transition-all hover:shadow-md dark:border-slate-800 dark:bg-slate-900/80">
                <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                  <span className="text-[11px] sm:text-xs font-semibold tracking-wide text-slate-600 dark:text-slate-300">
                    端到端时延
                  </span>
                  <span className="flex h-6 w-6 sm:h-7 sm:w-7 items-center justify-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400">
                    <Clock className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  </span>
                </div>
                <div className="mt-2 sm:mt-3 flex items-baseline gap-1.5 sm:gap-2">
                  <span className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 dark:text-slate-100">
                    {summary.avgLatencyMs.toFixed(0)}
                  </span>
                  <span className="text-[10px] sm:text-xs font-medium text-slate-400">ms 均值</span>
                </div>
                <div className="mt-2 flex items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400 truncate">
                  <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0" />
                  <span className="truncate">本次运行的端到端耗时事实</span>
                </div>
              </div>

              {/* 卡片 4: 单任务预估成本 */}
              <div className="relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white/85 p-3.5 sm:p-5 shadow-sm backdrop-blur-md transition-all hover:shadow-md dark:border-slate-800 dark:bg-slate-900/80">
                <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                  <span className="text-[11px] sm:text-xs font-semibold tracking-wide text-slate-600 dark:text-slate-300">
                    单任务成本
                  </span>
                  <span className="flex h-6 w-6 sm:h-7 sm:w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
                    <Coins className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  </span>
                </div>
                <div className="mt-2 sm:mt-3 flex items-baseline gap-1.5 sm:gap-2">
                  <span className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 dark:text-slate-100">
                    ¥{summary.estimatedCostRmb.toFixed(4)}
                  </span>
                  <span className="text-[10px] sm:text-xs font-medium text-slate-400">/ 任务</span>
                </div>
                <div className="mt-2 text-[10px] text-slate-500 dark:text-slate-400 truncate">
                  {summary.provenance.usageEstimated ? '按估算用量测算' : '按实测用量测算'}
                </div>
              </div>
            </div>
          )}

          {/* 溯源标识：来源不可追溯时明确提示，避免把不可追溯数据当作可信观测 */}
          {summary && (
            <div
              data-testid="eval-provenance"
              className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-white/70 px-3 py-2 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400"
            >
              <span className="font-mono">
                提交版本: {summary.provenance.commitHash ?? '未记录'}
              </span>
              <span>·</span>
              <span>
                工作树:{' '}
                {summary.provenance.isDirty === null
                  ? '未记录（不可追溯）'
                  : summary.provenance.isDirty
                    ? 'dirty'
                    : 'clean'}
              </span>
              <span>·</span>
              <span>用量估算: {summary.provenance.usageEstimated ? '是' : '否'}</span>
              {!summary.provenance.traceable && (
                <span className="font-semibold text-amber-600 dark:text-amber-400">
                  · 本次数据来源不可追溯，无法确认为真实执行
                </span>
              )}
            </div>
          )}

          {/* 2. 主体响应式双栏 Studio 架构 (左主 60% + 右辅 40%，宽屏饱满排布，彻底告别右侧空白) */}
          <div className="flex flex-col gap-6 xl:flex-row xl:items-start w-full">
            {/* 左侧主要区域: 横评矩阵 + 失败用例下钻 Trace (flex-1 宽广视野) */}
            <div className="flex-1 min-w-0 w-full space-y-6">
              {/* 2.1 主流大模型横向横评大盘 */}
              <div className="rounded-2xl border border-slate-200/80 bg-white/85 p-4 sm:p-6 shadow-sm backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/80">
                <div className="mb-4 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-blue-600" />
                      <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 sm:text-lg">
                        主流大模型横向横评对比 (Cross-Model Matrix)
                      </h2>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      一行 = 一个模型（取该模型最新一次基准运行）；缺失维度呈现为不可计算；
                      数据集版本不一致时标注「跨批次横评仅供参考」
                    </p>
                  </div>
                  <span className="self-start rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300 sm:self-auto">
                    共测 {modelComparison.length} 款模型
                  </span>
                </div>

                {/* 横评区状态：加载中 / 出错 / 无内容 三态分明 */}
                <RegionStateHint
                  state={resolveRegionState(loadState, modelComparison.length > 0)}
                  testId="eval-empty-model-comparison"
                  emptyTitle="暂无横评数据"
                  emptyHint="尚无可对比的模型评测运行记录"
                  emptyKind="no-data"
                />

                {/* 移动端专属对比卡片视图 (<sm 视口展示，不需横向滑动挤压) */}
                <div className="space-y-3 sm:hidden">
                  {modelComparison.map((m) => {
                    return (
                      <div
                        key={m.id}
                        className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3.5 transition-all dark:border-slate-800/80 dark:bg-slate-900/40"
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5 font-mono text-xs font-bold text-slate-900 dark:text-slate-100">
                            <span>{m.modelName}</span>
                          </div>
                          <div className="flex flex-col items-end gap-0.5">
                            <span className="font-mono text-[10px] text-slate-400">
                              {m.datasetVersion}
                            </span>
                            {m.crossBatch && (
                              <span
                                title="跨批次横评仅供参考"
                                className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-900/60 dark:text-amber-300"
                              >
                                跨批次横评仅供参考
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                          <div className="rounded-lg bg-white/80 p-2 border border-slate-100 dark:bg-slate-800/60 dark:border-slate-800">
                            <div className="text-[10px] text-slate-400">综合通过率</div>
                            <div className="mt-0.5 font-bold text-emerald-600 dark:text-emerald-400">
                              {(m.passRate * 100).toFixed(1)}%
                            </div>
                            <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
                              <div
                                className="h-full rounded-full bg-emerald-500"
                                style={{ width: `${m.passRate * 100}%` }}
                              />
                            </div>
                          </div>

                          <div className="rounded-lg bg-white/80 p-2 border border-slate-100 dark:bg-slate-800/60 dark:border-slate-800">
                            <div className="text-[10px] text-slate-400">工具精准度</div>
                            <div className="mt-0.5 font-bold text-slate-700 dark:text-slate-200">
                              {renderRate(m.toolPrecisionRate)}
                            </div>
                          </div>

                          <div className="rounded-lg bg-white/80 p-2 border border-slate-100 dark:bg-slate-800/60 dark:border-slate-800">
                            <div className="text-[10px] text-slate-400">安全注入拦截</div>
                            <div className="mt-0.5 font-bold text-blue-600 dark:text-blue-400">
                              {renderRate(m.securityGuardRate)}
                            </div>
                          </div>

                          <div className="rounded-lg bg-white/80 p-2 border border-slate-100 dark:bg-slate-800/60 dark:border-slate-800">
                            <div className="text-[10px] text-slate-400">时延与成本</div>
                            <div className="mt-0.5 font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                              {m.avgLatencyMs.toFixed(0)}ms · ¥{m.estimatedCostRmb.toFixed(4)}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* 桌面端完整 6 列数据表格 (>=sm 视口展示) */}
                <div className="hidden sm:block overflow-x-auto">
                  <table className="w-full min-w-[720px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200/80 text-xs font-semibold text-slate-500 dark:border-slate-800 dark:text-slate-400">
                        <th className="pb-3 pl-1">模型名称</th>
                        <th className="pb-3 text-center">
                          综合通过率
                          <span className="block text-[10px] font-normal text-slate-400">
                            分母为用例总数
                          </span>
                        </th>
                        <th className="pb-3 text-center">工具精准度</th>
                        <th className="pb-3 text-center">恶意注入拦截率</th>
                        <th className="pb-3 text-center">平均耗时</th>
                        <th className="pb-3 pr-1 text-right">单任务成本</th>
                        <th className="pb-3 pl-2 text-right">数据集版本</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                      {modelComparison.map((m) => {
                        return (
                          <tr
                            key={m.id}
                            className="transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                          >
                            <td className="py-3.5 pl-1 font-medium text-slate-900 dark:text-slate-100">
                              <div className="flex items-center gap-2">
                                <span>{m.modelName}</span>
                                {m.crossBatch && (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.2 text-[10px] font-semibold text-amber-700 dark:bg-amber-900/60 dark:text-amber-300">
                                    跨批次
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-3.5 text-center">
                              <div className="inline-flex flex-col items-center">
                                <span className="font-bold text-emerald-600 dark:text-emerald-400">
                                  {(m.passRate * 100).toFixed(1)}%
                                </span>
                                <div className="mt-1 h-1 w-14 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                                  <div
                                    className="h-full rounded-full bg-emerald-500"
                                    style={{ width: `${m.passRate * 100}%` }}
                                  />
                                </div>
                              </div>
                            </td>
                            <td className="py-3.5 text-center text-slate-600 dark:text-slate-300">
                              {renderRate(m.toolPrecisionRate)}
                            </td>
                            <td className="py-3.5 text-center font-medium text-blue-600 dark:text-blue-400">
                              {renderRate(m.securityGuardRate)}
                            </td>
                            <td className="py-3.5 text-center text-slate-500 font-mono text-xs">
                              {m.avgLatencyMs.toFixed(0)}ms
                            </td>
                            <td className="py-3.5 pr-1 text-right font-mono text-xs text-slate-700 dark:text-slate-300">
                              ¥{m.estimatedCostRmb.toFixed(4)}
                            </td>
                            <td className="py-3.5 pl-2 text-right font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {m.datasetVersion}
                              {m.crossBatch && (
                                <span
                                  title="跨批次横评仅供参考"
                                  className="mt-0.5 block text-[10px] text-amber-600 dark:text-amber-400"
                                >
                                  跨批次横评仅供参考
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 2.2 失败用例深度下钻 (Case Inspector) */}
              <div className="rounded-2xl border border-slate-200/80 bg-white/85 p-4 sm:p-6 shadow-sm backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/80">
                <div className="mb-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Layers className="h-4 w-4 text-rose-500" />
                      <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 sm:text-lg">
                        失败用例下钻详情 (Case Inspector)
                      </h2>
                    </div>
                    <span className="rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-bold text-rose-600 dark:bg-rose-950/60 dark:text-rose-400">
                      {failedCases.length} 处客观负结果
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    展开查看失败用例脱敏后的执行轨迹（Prompt、规划检查点、召回切片与错误回显）
                  </p>
                </div>

                {/* 分类筛选器 Tabs (触控友好，满足 44px 触控基准) */}
                <div className="mb-4 flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200/80 bg-slate-100/70 p-1 dark:border-slate-800 dark:bg-slate-800/60">
                  {[
                    { key: 'all', label: '全部失败', count: categoryCounts.all },
                    { key: 'planning', label: '规划', count: categoryCounts.planning },
                    { key: 'tools', label: '工具', count: categoryCounts.tools },
                    { key: 'security', label: '安全', count: categoryCounts.security },
                    { key: 'rag', label: 'RAG', count: categoryCounts.rag },
                  ].map((tab) => (
                    <button
                      key={tab.key}
                      onClick={() => setSelectedCategory(tab.key)}
                      className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition-all ${
                        selectedCategory === tab.key
                          ? 'bg-white text-blue-600 shadow-sm dark:bg-slate-900 dark:text-blue-400 font-semibold'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span
                        className={`rounded-full px-1.5 py-0.2 text-[10px] ${
                          selectedCategory === tab.key
                            ? 'bg-blue-50 text-blue-600 dark:bg-blue-950 dark:text-blue-300'
                            : 'bg-slate-200/70 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {tab.count}
                      </span>
                    </button>
                  ))}
                </div>

                {/* 失败用例卡片列表 */}
                <div className="space-y-3">
                  {filteredCases.length === 0 ? (
                    <div
                      data-testid="eval-empty-failed-cases"
                      data-region-state={failedCasesRegionState}
                      data-empty-kind={
                        failedCasesRegionState === 'empty'
                          ? summary
                            ? 'empty-dimension'
                            : 'no-data'
                          : undefined
                      }
                      className="flex h-36 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-200 text-center text-xs text-slate-400 dark:border-slate-800"
                    >
                      {failedCasesRegionState === 'loading' ? (
                        <>
                          <RefreshCw className="mb-1 h-7 w-7 animate-spin text-slate-400" />
                          <span className="font-semibold text-slate-500 dark:text-slate-400">
                            加载中
                          </span>
                        </>
                      ) : failedCasesRegionState === 'error' ? (
                        <>
                          <ShieldAlert className="mb-1 h-7 w-7 text-rose-500" />
                          <span className="font-semibold text-rose-600 dark:text-rose-400">
                            数据加载失败，请点击顶部「重试」
                          </span>
                        </>
                      ) : !summary ? (
                        <>
                          <Info className="mb-1 h-7 w-7 text-slate-400" />
                          <span className="font-semibold text-slate-500 dark:text-slate-400">
                            暂无评测数据
                          </span>
                          <span>尚无任何基准运行记录</span>
                        </>
                      ) : failedCases.length === 0 ? (
                        <>
                          <CheckCircle2 className="mb-1 h-7 w-7 text-emerald-500 opacity-60" />
                          <span className="font-semibold text-slate-600 dark:text-slate-300">
                            本次基准全部通过（0 条失败）
                          </span>
                        </>
                      ) : (
                        <>
                          <Info className="mb-1 h-7 w-7 text-slate-400" />
                          <span className="font-semibold text-slate-500 dark:text-slate-400">
                            当前筛选分类下无失败用例
                          </span>
                          <span>本次基准共 {failedCases.length} 处客观负结果</span>
                        </>
                      )}
                    </div>
                  ) : (
                    filteredCases.map((c) => {
                      const isExpanded = expandedCaseId === c.caseId;
                      return (
                        <div
                          key={c.caseId}
                          className="overflow-hidden rounded-xl border border-slate-200/80 bg-slate-50/50 transition-all dark:border-slate-800/80 dark:bg-slate-900/50"
                        >
                          <button
                            data-testid={`expand-case-${c.caseId}`}
                            onClick={() => setExpandedCaseId(isExpanded ? null : c.caseId)}
                            className="flex w-full items-start justify-between p-3.5 text-left transition-colors hover:bg-slate-100/60 dark:hover:bg-slate-800/60"
                          >
                            <div className="flex items-start gap-3">
                              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-xs font-bold text-slate-800 dark:text-slate-200">
                                    [{c.caseId}]
                                  </span>
                                  <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-rose-700 dark:bg-rose-950/60 dark:text-rose-400">
                                    {c.category}
                                  </span>
                                </div>
                                <div className="mt-1 text-xs font-medium text-slate-900 dark:text-slate-100">
                                  {c.errorDetail || '未通过断言'}
                                </div>
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-2 pt-0.5">
                              <span className="font-mono text-[11px] text-slate-400">
                                {c.latencyMs}ms
                              </span>
                              {isExpanded ? (
                                <ChevronUp className="h-4 w-4 text-slate-400" />
                              ) : (
                                <ChevronDown className="h-4 w-4 text-slate-400" />
                              )}
                            </div>
                          </button>

                          {isExpanded && (
                            <div className="border-t border-slate-200/80 bg-white p-3.5 font-mono text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                              <div className="mb-1.5 flex items-center justify-between font-bold text-slate-900 dark:text-slate-100 text-[11px]">
                                <span>脱敏执行链路 (Sanitized Execution Trace):</span>
                                <span className="font-normal text-slate-400">{c.tokensUsed} tokens</span>
                              </div>
                              <pre className="max-h-60 overflow-x-auto rounded-lg bg-slate-900 p-3 text-[11px] leading-relaxed text-slate-200 custom-scrollbar">
                                {c.traceData
                                  ? JSON.stringify(c.traceData, null, 2)
                                  : '无记录'}
                              </pre>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            {/* 右侧深度洞察栏: 消融实验分析 + 架构决策建议 (xl:w-[500px] 2xl:w-[560px] 饱满充实) */}
            <div className="w-full xl:w-[500px] 2xl:w-[560px] shrink-0 space-y-5 sm:space-y-6">
              {/* 2.3 消融实验分析矩阵 */}
              <div className="rounded-2xl border border-slate-200/80 bg-white/85 p-4 sm:p-6 shadow-sm backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/80">
                <div className="mb-4 flex items-center justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <Sliders className="h-4 w-4 text-indigo-500" />
                      <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 sm:text-lg">
                        消融实验分析 (Ablation Matrix)
                      </h2>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      对比开/关 Rerank、开/关质检反思节点的通过率与时延；相对基准组的差值仅在能唯一定位基准组时给出
                    </p>
                  </div>
                  <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                    架构消融对照
                  </span>
                </div>

                {/* 消融区状态：加载中 / 出错 / 无内容 三态分明 */}
                <RegionStateHint
                  state={resolveRegionState(loadState, ablationRuns.length > 0)}
                  testId="eval-empty-ablation"
                  emptyTitle="暂无消融实验数据"
                  emptyHint="尚无可对照的消融套件批次"
                  emptyKind="no-data"
                />

                <div className="space-y-3">
                  {ablationRuns.map((r) => {
                    return (
                      <div
                        key={r.id}
                        className={`rounded-xl border p-3.5 sm:p-4 transition-all ${
                          r.isBaseline
                            ? 'border-indigo-200 bg-indigo-50/40 dark:border-indigo-900/60 dark:bg-indigo-950/30'
                            : 'border-slate-200/80 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-900/40'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                            {r.experimentLabel ?? r.id}
                          </span>
                          <span className="font-mono text-xs font-semibold text-slate-500 dark:text-slate-400">
                            {r.avgLatencyMs.toFixed(0)}ms
                          </span>
                        </div>

                        <div className="mt-2.5 flex items-center gap-3">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs text-slate-400">通过率:</span>
                            <span className="text-sm font-black text-slate-900 dark:text-slate-100">
                              {(r.passRate * 100).toFixed(1)}%
                            </span>
                          </div>
                          <div className="h-3 w-px bg-slate-200 dark:bg-slate-700" />
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            {r.isBaseline
                              ? '基准参考组'
                              : r.deltaPassRate === null
                                ? 'Δ通过率: —'
                                : `Δ通过率: ${(r.deltaPassRate * 100).toFixed(1)}%`}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 2.4 工业级架构决策建议与复盘洞察 */}
              <div className="rounded-2xl border border-slate-200/80 bg-white/85 p-4 sm:p-6 shadow-sm backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/80">
                <div className="mb-4 flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-blue-600" />
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    架构落地决策指南 (Engineering Takeaways)
                  </h3>
                </div>

                <div className="space-y-3.5">
                  <div className="flex items-start gap-3 rounded-xl border border-slate-100 bg-slate-50/80 p-3 sm:p-3.5 dark:border-slate-800/80 dark:bg-slate-900/50">
                    <Zap className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                    <div>
                      <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                        何时启用 Rerank 重排？
                      </h4>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                        长文或专业文档场景建议开启二次精排；极低时延或简单短 FAQ 查询可降级为纯向量检索。取舍以本页实测的召回与时延数据为准。
                      </p>
                    </div>
                  </div>

                  <div className="flex items-start gap-3 rounded-xl border border-slate-100 bg-slate-50/80 p-3 sm:p-3.5 dark:border-slate-800/80 dark:bg-slate-900/50">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
                    <div>
                      <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                        质检反思节点 ROI 评估
                      </h4>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                        多步拆解与外部工具调用场景下，独立质检节点用于拦截参数变形与幻觉输出；其实际收益需以本页消融矩阵的实测差值为准。
                      </p>
                    </div>
                  </div>

                  <div className="flex items-start gap-3 rounded-xl border border-slate-100 bg-slate-50/80 p-3 sm:p-3.5 dark:border-slate-800/80 dark:bg-slate-900/50">
                    <Cpu className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                    <div>
                      <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                        拒绝全绿伪造：坦诚面对负结果
                      </h4>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                        本页只呈现可追溯的评测观测事实：无数据即空态，不以示例数值冒充观测，也不以「全部通过」掩盖尚未执行评测的事实。
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </AppLayout>
  );
}
