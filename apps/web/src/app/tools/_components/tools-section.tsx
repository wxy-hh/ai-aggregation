'use client';

/**
 * 「我的工具」工作台 Webhook 工具板块
 *
 * 职责与规格：
 * - 获取当前用户 Webhook 工具列表（GET /api/agent-tools）；
 * - 卡片列表展示（显示名、描述截断、URL 域名、方法徽章、凭证状态、启停开关）；
 * - 达到 10 个硬上限时禁用新建入口并提示；
 * - 空状态引导「添加第一个工具」（含一句话说明）；
 * - 底部升起抽屉（编辑/新增表单）；
 * - 删除二次确认流程；
 * - 匿名与未登录用户友好引导，无异常报错；
 * - 全程遵循 DESIGN.md 与 AGENTS.md 移动端红线规范。
 */

import React, { useState, useEffect, useCallback } from 'react';
import {
  Wrench,
  Plus,
  RefreshCw,
  AlertCircle,
  LogIn,
  AlertTriangle,
} from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth-store';
import {
  fetchAgentToolsWithStats,
  updateAgentTool,
  deleteAgentTool,
  type SanitizedAgentTool,
  type AgentToolStats,
} from '@/lib/api/agent-tools';
import { ToolCard } from './tool-card';
import { ToolDrawer } from './tool-drawer';
import { ToolLogsDrawer } from './tool-logs-drawer';
import { ToolEntryModal } from './tool-entry-modal';
import type { ToolTemplate } from './tool-templates';
import type { ToolPrefillDto } from '@/lib/agent/tool-prefill';
import { GLASS_CARD, DIALOG_OVERLAY, HAIRLINE } from '@/lib/constants/surface-styles';
import { toast } from 'sonner';

/** 单用户最多允许登记的自定义工具数硬上限 */
const MAX_TOOLS_LIMIT = 10;


export function ToolsSection() {
  const user = useAuthStore((s) => s.user);
  const authStatus = useAuthStore((s) => s.status);
  const userId = user ? user.id : null;

  const [tools, setTools] = useState<SanitizedAgentTool[]>([]);
  /**
   * 各工具调用指标（ADR-0080：随列表一次下发）。
   *
   * - `undefined`：**指标不可得**（服务端聚合失败，响应 `stats === null`）——卡片显示「指标暂不可用」；
   * - map：指标快照；某工具不在 map 中（不应发生，服务端保证每工具必有一项）同样按不可得处理。
   */
  const [statsByTool, setStatsByTool] = useState<Record<string, AgentToolStats> | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 四入口选择弹层状态
  const [isEntryModalOpen, setIsEntryModalOpen] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<ToolTemplate | null>(null);
  const [selectedCurlPrefill, setSelectedCurlPrefill] = useState<ToolPrefillDto | null>(null);

  // 表单抽屉状态
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [editingTool, setEditingTool] = useState<SanitizedAgentTool | null>(null);
  const [focusDryRunOnOpen, setFocusDryRunOnOpen] = useState(false); // qa-mutate-ignore: 打开编辑/试运行回调均会显式覆盖该状态

  // 调用记录抽屉状态（工单 03）
  const [logsTool, setLogsTool] = useState<SanitizedAgentTool | null>(null);

  // 删除二次确认状态
  const [deletingTool, setDeletingTool] = useState<SanitizedAgentTool | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // 加载工具列表（连同各工具调用指标，一次请求取回；不依赖短生命周期 accessToken）
  const loadTools = useCallback(async () => {
    if (!userId || authStatus !== 'ready') {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const { tools: data, stats } = await fetchAgentToolsWithStats();
      setTools(data);
      // stats 为 null 表示「指标整体不可得」，与「某工具零调用」是两种不同事实：
      // 前者按不可得呈现，后者才是零值形态
      setStatsByTool(stats ?? undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取工具列表失败');
    } finally {
      setLoading(false);
    }
  }, [userId, authStatus]);

  useEffect(() => {
    void loadTools();
  }, [loadTools]);

  // 工具启停切换
  const handleToggleEnabled = async (tool: SanitizedAgentTool, nextEnabled: boolean) => {
    // 乐观更新
    setTools((prev) =>
      prev.map((item) => (item.id === tool.id ? { ...item, enabled: nextEnabled } : item))
    );

    try {
      const updated = await updateAgentTool(tool.id, { enabled: nextEnabled });
      setTools((prev) =>
        prev.map((item) => (item.id === tool.id ? updated : item))
      );
      toast.success(nextEnabled ? `已启用「${tool.name}」` : `已停用「${tool.name}」`);
    } catch (err) {
      // 失败回滚
      setTools((prev) =>
        prev.map((item) => (item.id === tool.id ? { ...item, enabled: tool.enabled } : item))
      );
      toast.error(err instanceof Error ? err.message : '切换工具状态失败');
    }
  };

  // 打开新建入口（唤起三入口弹层）
  const handleOpenCreate = () => {
    if (tools.length >= MAX_TOOLS_LIMIT) {
      toast.error(`最多只能创建 ${MAX_TOOLS_LIMIT} 个自定义工具`);
      return;
    }
    setEditingTool(null);
    setSelectedTemplate(null);
    setSelectedCurlPrefill(null);
    setIsEntryModalOpen(true);
  };

  // 三入口：选择手动填写
  const handleSelectManual = () => {
    setIsEntryModalOpen(false);
    setSelectedTemplate(null);
    setSelectedCurlPrefill(null);
    setIsDrawerOpen(true);
  };

  // 三入口：选择预置模板
  const handleSelectTemplate = (template: ToolTemplate) => {
    setIsEntryModalOpen(false);
    setSelectedTemplate(template);
    setSelectedCurlPrefill(null);
    setIsDrawerOpen(true);
  };

  // 三入口：选择 cURL 解析导入或 AI 草稿预填
  const handleSelectCurl = (dto: ToolPrefillDto) => {
    setIsEntryModalOpen(false);
    setSelectedTemplate(null);
    setSelectedCurlPrefill(dto);
    setIsDrawerOpen(true);
  };

  // 打开编辑抽屉
  const handleOpenEdit = (tool: SanitizedAgentTool) => {
    setEditingTool(tool);
    setSelectedTemplate(null);
    setSelectedCurlPrefill(null);
    setFocusDryRunOnOpen(false);
    setIsDrawerOpen(true);
  };

  // 从卡片探测琥珀警示态直达编辑抽屉并聚焦「带参试运行」面板
  const handleOpenDryRun = (tool: SanitizedAgentTool) => {
    setEditingTool(tool);
    setSelectedTemplate(null);
    setSelectedCurlPrefill(null);
    setFocusDryRunOnOpen(true);
    setIsDrawerOpen(true);
  };

  // 保存完成回调（新建与编辑共用）
  const handleToolSaved = (savedTool: SanitizedAgentTool) => {
    // 判定「编辑已有工具」还是「新建」：编辑不影响调用记录，指标沿用原快照；
    // 新建工具必然从未被调用，指标是确定的零值形态（ADR-0080 决策 4/5）。
    // handleToolSaved 每次渲染重建，故此处读到的 tools 即当前列表。
    const existed = tools.some((item) => item.id === savedTool.id);

    setTools((prev) => {
      const index = prev.findIndex((item) => item.id === savedTool.id);
      if (index >= 0) {
        const next = [...prev];
        next[index] = savedTool;
        return next;
      }
      return [savedTool, ...prev];
    });

    if (existed) return;

    // 新建工具的指标须以零值形态补入列表快照的 map：若不在此补入，
    // map 里缺该 toolId，卡片会拿到 undefined 而被呈现为「指标暂不可用」——
    // 把「零调用」冒充成「不可得」。创建接口不返回指标，故按「新建即零调用」补齐。
    setStatsByTool((prev) => ({
      ...(prev ?? {}),
      [savedTool.id]: {
        totalCalls: 0,
        settledCalls: 0,
        pendingCount: 0,
        skippedCount: 0,
        successRate: null,
        avgDurationMs: null,
        lastCalledAt: null,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastErrorSummary: null,
      },
    }));
  };

  // 确认删除
  const handleConfirmDelete = async () => {
    if (!deletingTool) return;
    setIsDeleting(true);
    try {
      await deleteAgentTool(deletingTool.id);
      setTools((prev) => prev.filter((item) => item.id !== deletingTool.id));
      toast.success(`已删除「${deletingTool.name}」`);
      setDeletingTool(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除工具失败');
    } finally {
      setIsDeleting(false);
    }
  };

  const isLimitReached = tools.length >= MAX_TOOLS_LIMIT;

  // 未登录用户展示提示卡片
  if (!userId) {
    return (
      <div className={cn(GLASS_CARD, 'p-6 sm:p-8')}>
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-500/10 text-blue-600 dark:bg-blue-400/10 dark:text-blue-300">
            <Wrench className="h-5 w-5" />
          </span>
          <div>
            <h2 className="font-[var(--font-space-grotesk)] text-xl font-bold tracking-tight text-[#0F172A] dark:text-white">
              我的工具
            </h2>
            <p className="mt-0.5 text-[13px] text-[#94A3B8] dark:text-slate-400">
              配置私有 Webhook 接口，供 AI 智能体在对话中自主调度
            </p>
          </div>
        </div>

        <div className="mt-6 flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300/80 p-8 text-center dark:border-white/10">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-600 dark:bg-blue-950/30 dark:text-blue-400">
            <LogIn className="h-6 w-6" />
          </span>
          <h3 className="mt-3 text-base font-bold text-[#0F172A] dark:text-white">
            登录后即可管理您的专属 Webhook 工具
          </h3>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#64748B] dark:text-slate-400">
            您当前处于匿名体验模式。登录账号后，{'可添加最多 ' + MAX_TOOLS_LIMIT + ' 个私有 Webhook 接口'}，并在对话中由 AI 智能体自主调用。
          </p>
          <Button
            asChild
            className="mt-5 h-10 rounded-xl px-5 text-xs font-semibold shadow-[0_10px_24px_rgba(93,124,250,0.32)]"
          >
            <Link href="/login">
              <LogIn className="mr-1.5 h-3.5 w-3.5" />
              前往登录
            </Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className={cn(GLASS_CARD, 'p-6 sm:p-8')}>
        {/* 板块顶部标题与操作 */}
        <div
          className={cn(
            'flex flex-col gap-4 border-b pb-5 sm:flex-row sm:items-center sm:justify-between',
            HAIRLINE
          )}
        >
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-500/10 text-blue-600 dark:bg-blue-400/10 dark:text-blue-300">
              <Wrench className="h-5 w-5" />
            </span>
            <div>
              <div className="flex items-center gap-2.5">
                <h2 className="font-[var(--font-space-grotesk)] text-xl font-bold tracking-tight text-[#0F172A] dark:text-white">
                  我的工具
                </h2>
                <span
                  className={cn(
                    'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold',
                    isLimitReached
                      ? 'bg-amber-500/10 text-amber-600 dark:bg-amber-400/10 dark:text-amber-300'
                      : 'bg-blue-500/10 text-blue-600 dark:bg-blue-400/10 dark:text-blue-300'
                  )}
                >
                  {tools.length} / {MAX_TOOLS_LIMIT}
                </span>
              </div>
              <p className="mt-0.5 text-[13px] text-[#94A3B8] dark:text-slate-400">
                配置私有 Webhook 接口，供 AI 智能体在对话中自主调度
              </p>
              {/* ADR-0041 兼容提示：存量 POST 工具迁移后默认开启调用前确认 */}
              <p className="mt-0.5 text-[13px] text-day-muted dark:text-slate-400">
                POST 工具默认需要你确认后才会执行，已有的 POST 工具已自动开启，可在编辑工具时关闭。
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadTools()}
              disabled={loading}
              className="h-11 rounded-xl border-slate-200/90 bg-white/80 px-3 text-xs font-semibold text-slate-700 shadow-sm hover:bg-white dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/10"
              aria-label="刷新工具列表"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              <span className="ml-1 hidden sm:inline">刷新</span>
            </Button>

            <Button
              type="button"
              disabled={isLimitReached}
              onClick={handleOpenCreate}
              className="h-11 rounded-xl px-4 text-xs font-semibold shadow-[0_10px_24px_rgba(93,124,250,0.32)]"
            >
              <Plus className="mr-1.5 h-4 w-4" />
              {isLimitReached ? `已达上限（最多 ${MAX_TOOLS_LIMIT} 个）` : '添加新工具'}
            </Button>
          </div>
        </div>

        {/* 板块主体区域 */}
        <div className="mt-6">
          {loading && tools.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 py-12 text-[#94A3B8] dark:text-slate-400">
              <RefreshCw className="h-6 w-6 animate-spin text-blue-600" />
              <p className="text-xs">正在加载我的工具列表…</p>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-rose-200/80 bg-rose-50/60 p-6 text-center dark:border-rose-900/40 dark:bg-rose-950/20">
              <AlertCircle className="h-6 w-6 text-rose-600 dark:text-rose-400" />
              <p className="text-xs font-medium text-rose-700 dark:text-rose-300">{error}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void loadTools()}
                className="h-8 rounded-lg text-xs"
              >
                重试
              </Button>
            </div>
          ) : tools.length === 0 ? (
            /* 空状态引导 */
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300/80 p-8 text-center dark:border-white/10 sm:p-12">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-500/10 text-blue-600 dark:bg-blue-400/10 dark:text-blue-300">
                <Wrench className="h-6 w-6" />
              </span>
              <h3 className="mt-4 font-[var(--font-space-grotesk)] text-base font-bold text-[#0F172A] dark:text-white">
                添加第一个工具
              </h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#64748B] dark:text-slate-400">
                配置您的私有 Webhook 接口，使 AI 智能体在对话中能调用您的专属服务与数据。
              </p>
              <Button
                type="button"
                onClick={handleOpenCreate}
                className="mt-5 h-11 rounded-xl px-5 text-sm font-semibold shadow-[0_10px_24px_rgba(93,124,250,0.32)]"
              >
                <Plus className="mr-1.5 h-4 w-4" />
                添加第一个工具
              </Button>
            </div>
          ) : (
            /* 卡片网格列表 */
            <div className="grid gap-4 md:grid-cols-2">
              {tools.map((tool) => (
                <ToolCard
                  key={tool.id}
                  tool={tool}
                  initialStats={statsByTool?.[tool.id]}
                  onEdit={handleOpenEdit}
                  onDelete={(t) => setDeletingTool(t)}
                  onToggleEnabled={handleToggleEnabled}
                  onViewLogs={(t) => setLogsTool(t)}
                  onDryRun={handleOpenDryRun}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 创建工具入口选择弹层 */}
      <ToolEntryModal
        open={isEntryModalOpen}
        onOpenChange={setIsEntryModalOpen}
        onSelectManual={handleSelectManual}
        onSelectTemplate={handleSelectTemplate}
        onSelectCurl={handleSelectCurl}
        onSelectDraft={handleSelectCurl}
      />

      {/* 新增 / 编辑抽屉 */}
      <ToolDrawer
        open={isDrawerOpen}
        onOpenChange={(open) => {
          setIsDrawerOpen(open);
          if (!open) setFocusDryRunOnOpen(false); // qa-mutate-ignore: 下次打开编辑/试运行均会显式设置该标记，等价防御复位
        }}
        tool={editingTool}
        initialTemplate={selectedTemplate}
        initialPrefill={selectedCurlPrefill}
        initialFocusDryRun={focusDryRunOnOpen}
        onSaved={handleToolSaved}
      />

      {/* 调用记录抽屉（工单 03） */}
      <ToolLogsDrawer
        open={Boolean(logsTool)}
        onOpenChange={(open) => {
          if (!open) setLogsTool(null);
        }}
        tool={logsTool}
        initialStats={logsTool ? statsByTool?.[logsTool.id] : undefined}
      />

      {/* 删除二次确认弹层 */}
      <Dialog
        open={Boolean(deletingTool)}
        onOpenChange={(open) => {
          if (!open) setDeletingTool(null);
        }}
      >
        <DialogContent
          overlayClassName={DIALOG_OVERLAY}
          className="max-w-[440px] rounded-[24px] border border-white/70 bg-white/95 p-6 shadow-xl backdrop-blur-2xl dark:border-white/10 dark:bg-slate-900/95"
        >
          <DialogHeader className="space-y-3 text-left">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-rose-500/10 text-rose-600 dark:bg-rose-400/10 dark:text-rose-300">
              <AlertTriangle className="h-5 w-5" />
            </span>
            <DialogTitle className="font-[var(--font-space-grotesk)] text-lg font-bold text-rose-600 dark:text-rose-400">
              确认删除工具「{deletingTool?.name}」？
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed text-[#64748B] dark:text-slate-400">
              删除后，智能体将无法再调用此工具，且配置与鉴权信息无法恢复。确定继续吗？
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="mt-6 flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={isDeleting}
              onClick={() => setDeletingTool(null)}
              className="h-10 rounded-xl text-xs"
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={isDeleting}
              onClick={handleConfirmDelete}
              className="h-10 rounded-xl text-xs"
            >
              {isDeleting ? '正在删除…' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
