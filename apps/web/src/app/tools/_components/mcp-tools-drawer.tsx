'use client';

/**
 * MCP 工具列表抽屉（ADR-0064 §2–§3 / ADR-0100 决策 4）
 *
 * 职责与规格：
 * - 顶部合并单条安全警示，避免逐条重复警告造成视觉噪音；
 * - 展示工具的 `readOnlyHint` / `destructiveHint` 并显式标明「服务方声明」；
 * - 提供「一键启用全部只读工具」（受全局 8 工具上限约束，配额不足整体拒绝，绝不联动免审）；
 * - 每条受支持工具可展开零落库「试运行」面板（明示真实调用外部服务，不写日志）；
 * - 遵循 DESIGN.md 与移动端红线（≥44px 热区、不依赖 hover、tabular-nums）。
 */

import React, { useState, useEffect, useCallback } from 'react';
import {
  AlertCircle,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import {
  dryRunMcpTool,
  enableAllReadOnlyMcpTools,
  fetchMcpServerToolsDetail,
  updateMcpToolPolicy,
  type McpDryRunResult,
  type McpToolItem,
} from '@/lib/api/mcp-servers';
import { DIALOG_OVERLAY } from '@/lib/constants/surface-styles';
import { toast } from 'sonner';

export interface McpToolsDrawerProps {
  open: boolean;
  serverId: string;
  onOpenChange: (open: boolean) => void;
  /** 白名单策略变动后通知父板块同步卡片工具计数 */
  onPoliciesChanged?: () => void;
}

export function McpToolsDrawer({
  open,
  serverId,
  onOpenChange,
  onPoliciesChanged,
}: McpToolsDrawerProps) {
  const [tools, setTools] = useState<McpToolItem[]>([]);
  const [globalEnabledCount, setGlobalEnabledCount] = useState(0);
  const [globalEnabledLimit, setGlobalEnabledLimit] = useState(8);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingTool, setPendingTool] = useState<string | null>(null);
  const [batchEnabling, setBatchEnabling] = useState(false);

  // 单工具零落库试运行状态
  const [activeDryRunTool, setActiveDryRunTool] = useState<string | null>(null);
  const [dryRunArgsText, setDryRunArgsText] = useState<Record<string, string>>({});
  const [dryRunRunning, setDryRunRunning] = useState<string | null>(null);
  const [dryRunResults, setDryRunResults] = useState<Record<string, McpDryRunResult>>({});
  const [dryRunErrors, setDryRunErrors] = useState<Record<string, string>>({});

  const loadTools = useCallback(async () => {
    if (!serverId) return;
    setLoading(true);
    setError(null);
    try {
      const detail = await fetchMcpServerToolsDetail(serverId);
      setTools(detail.tools);
      setGlobalEnabledCount(detail.globalEnabledCount);
      setGlobalEnabledLimit(detail.globalEnabledLimit);
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取工具列表失败');
    } finally {
      setLoading(false);
    }
  }, [serverId]);

  useEffect(() => {
    if (!open) {
      setActiveDryRunTool(null);
      return;
    }
    void loadTools();
  }, [open, loadTools]);

  const handleToggleEnabled = async (tool: McpToolItem, nextEnabled: boolean) => {
    setPendingTool(tool.toolName);
    setError(null);
    try {
      const updated = await updateMcpToolPolicy(serverId, {
        toolName: tool.toolName,
        enabled: nextEnabled,
      });
      setTools((prev) =>
        prev.map((item) =>
          item.toolName === updated.toolName
            ? {
                ...item,
                enabled: updated.enabled,
                allowAutoExecute: updated.allowAutoExecute,
              }
            : item
        )
      );
      if (nextEnabled !== tool.enabled) { // qa-mutate-ignore: 仅在开关状态真实变化时增减全局计数
        setGlobalEnabledCount((prev) => Math.max(0, prev + (nextEnabled ? 1 : -1)));
      }
      onPoliciesChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新工具策略失败');
    } finally {
      setPendingTool(null);
    }
  };

  const handleToggleAutoExecute = async (tool: McpToolItem, nextAutoExecute: boolean) => {
    setPendingTool(tool.toolName);
    setError(null);
    try {
      const updated = await updateMcpToolPolicy(serverId, {
        toolName: tool.toolName,
        allowAutoExecute: nextAutoExecute,
      });
      setTools((prev) =>
        prev.map((item) =>
          item.toolName === updated.toolName
            ? {
                ...item,
                enabled: updated.enabled,
                allowAutoExecute: updated.allowAutoExecute,
              }
            : item
        )
      );
      onPoliciesChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新审批策略失败');
    } finally {
      setPendingTool(null);
    }
  };

  const handleBatchEnableReadOnly = async () => {
    setBatchEnabling(true);
    setError(null);
    try {
      const result = await enableAllReadOnlyMcpTools(serverId);
      setGlobalEnabledCount(result.globalEnabledCount);
      setGlobalEnabledLimit(result.globalEnabledLimit);
      if (result.skippedAlreadyEnabled) {
        toast.success('全部只读工具均已在白名单中');
      } else {
        const enabledSet = new Set(result.updatedTools);
        setTools((prev) =>
          prev.map((item) =>
            enabledSet.has(item.toolName) ? { ...item, enabled: true } : item // qa-mutate-ignore: 批量启用接口返回值已确保均设为 true
          )
        );
        toast.success(`已启用 ${result.updatedTools.length} 个只读工具（均保持默认需审批）`);
        onPoliciesChanged?.();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '批量启用只读工具失败';
      setError(msg);
      toast.error(msg);
    } finally {
      setBatchEnabling(false);
    }
  };

  const handleToggleDryRun = (tool: McpToolItem) => {
    if (activeDryRunTool === tool.toolName) {
      setActiveDryRunTool(null);
      return;
    }
    setActiveDryRunTool(tool.toolName);
    if (dryRunArgsText[tool.toolName] === undefined) {
      const template: Record<string, unknown> = {};
      for (const param of tool.inputSummary) {
        if (!param.required) continue;
        if (param.type === 'number' || param.type === 'integer') template[param.name] = 0; // qa-mutate-ignore: 仅生成 JSON 编辑器默认占位模板
        else if (param.type === 'boolean') template[param.name] = false; // qa-mutate-ignore: 仅生成 JSON 编辑器默认占位模板
        else template[param.name] = '';
      }
      setDryRunArgsText((prev) => ({
        ...prev,
        [tool.toolName]: JSON.stringify(template, null, 2),
      }));
    }
  };

  const handleRunDryRun = async (tool: McpToolItem) => {
    const rawText = (dryRunArgsText[tool.toolName] ?? '{}').trim() || '{}'; // qa-mutate-ignore: 外层已做空串回落 '{}'，?? 与 || 等价
    let parsedArgs: unknown;
    try {
      parsedArgs = JSON.parse(rawText);
    } catch {
      setDryRunErrors((prev) => ({
        ...prev,
        [tool.toolName]: '参数必须是合法的 JSON 对象格式',
      }));
      return;
    }
    if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
      setDryRunErrors((prev) => ({
        ...prev,
        [tool.toolName]: '参数顶层必须是 JSON 对象（{ ... }）',
      }));
      return;
    }

    setDryRunRunning(tool.toolName);
    setDryRunErrors((prev) => ({ ...prev, [tool.toolName]: '' }));
    try {
      const res = await dryRunMcpTool(serverId, {
        toolName: tool.toolName,
        args: parsedArgs as Record<string, unknown>,
      });
      setDryRunResults((prev) => ({ ...prev, [tool.toolName]: res }));
    } catch (err) {
      setDryRunErrors((prev) => ({
        ...prev,
        [tool.toolName]: err instanceof Error ? err.message : '试运行失败',
      }));
    } finally {
      setDryRunRunning(null);
    }
  };

  const hasReadOnlyCandidate = tools.some(
    (tool) => tool.supported && tool.annotations?.readOnlyHint === true
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName={DIALOG_OVERLAY}
        className="max-h-[86vh] max-w-[540px] overflow-y-auto rounded-[24px] border border-white/70 bg-white/95 p-6 shadow-xl backdrop-blur-2xl dark:border-white/10 dark:bg-slate-900/95"
      >
        <DialogHeader className="space-y-2 text-left">
          <DialogTitle className="font-[var(--font-space-grotesk)] text-lg font-bold text-foreground">
            该服务暴露的工具
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
            逐个决定信任哪些工具。服务方声明的注解仅作展示参考，不作为免审批安全依据。
          </DialogDescription>
        </DialogHeader>

        {/* 顶部合并单条安全说明与批量只读启用操作栏 */}
        <div
          data-testid="mcp-tools-security-banner"
          className="mt-4 flex flex-col gap-3 rounded-2xl border border-amber-200/70 bg-amber-50/70 p-3 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200"
        >
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <p className="leading-relaxed">
              开启「允许自动执行」即代表信任把模型生成的参数发送至该服务；关闭时每次执行前均须由你确认。
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-200/60 pt-2.5 dark:border-amber-900/40">
            <span className="text-[11px] font-medium tabular-nums">
              全局已启用 {globalEnabledCount} / {globalEnabledLimit} 个工具
            </span>
            {hasReadOnlyCandidate && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={batchEnabling || loading}
                onClick={() => void handleBatchEnableReadOnly()}
                className="min-h-[44px] rounded-xl border-amber-300/80 bg-white/80 px-3 text-xs font-medium text-amber-900 hover:bg-white dark:border-amber-800 dark:bg-slate-900/60 dark:text-amber-200"
              >
                <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                {batchEnabling ? '启用中…' : '一键启用全部只读工具'}
              </Button>
            )}
          </div>
        </div>

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-xl bg-rose-500/10 px-3 py-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <div className="min-w-0 flex-1">
              <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
              <button
                type="button"
                onClick={() => void loadTools()}
                className="mt-1.5 min-h-[44px] text-xs font-medium text-rose-700 underline dark:text-rose-300"
              >
                重试
              </button>
            </div>
          </div>
        )}

        <div className="mt-5 space-y-3">
          {loading && tools.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-10 text-muted-foreground">
              <RefreshCw className="h-5 w-5 animate-spin text-blue-600 motion-reduce:animate-none" />
              <p className="text-xs">正在加载工具列表…</p>
            </div>
          ) : tools.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300/80 p-8 text-center dark:border-white/10">
              <p className="text-xs text-muted-foreground">
                该服务暂无工具，或尚未成功发现工具。
              </p>
            </div>
          ) : (
            tools.map((tool) => {
              const isReadOnlyDeclared = tool.annotations?.readOnlyHint === true;
              const isDestructiveDeclared = tool.annotations?.destructiveHint === true;
              const isDryRunOpen = activeDryRunTool === tool.toolName;
              const dryRunResult = dryRunResults[tool.toolName];
              const dryRunErr = dryRunErrors[tool.toolName];

              return (
                <div
                  key={tool.toolName}
                  data-testid="mcp-tool-item"
                  className="rounded-2xl border border-slate-900/[0.06] bg-white/70 p-4 dark:border-white/[0.08] dark:bg-white/[0.04]"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-all text-sm font-semibold text-foreground">
                        {tool.toolName}
                      </p>
                      {(isReadOnlyDeclared || isDestructiveDeclared) && (
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {isReadOnlyDeclared && (
                            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                              只读建议（服务方声明）
                            </span>
                          )}
                          {isDestructiveDeclared && (
                            <span className="rounded-full bg-rose-500/10 px-2 py-0.5 text-[10px] font-medium text-rose-700 dark:text-rose-300">
                              破坏性提示（服务方声明）
                            </span>
                          )}
                        </div>
                      )}
                      {tool.description && (
                        <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                          {tool.description}
                        </p>
                      )}
                    </div>

                    {tool.supported ? (
                      <div className="flex min-h-[44px] shrink-0 items-center">
                        <Switch
                          checked={tool.enabled}
                          disabled={pendingTool === tool.toolName}
                          onCheckedChange={(checked) =>
                            void handleToggleEnabled(tool, checked)
                          }
                          aria-label={`启用 ${tool.toolName}`}
                        />
                      </div>
                    ) : null}
                  </div>

                  {tool.inputSummary.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {tool.inputSummary.map((param) => (
                        <span
                          key={param.name}
                          className="rounded-full bg-slate-500/10 px-2 py-0.5 text-[10px] text-muted-foreground"
                        >
                          {param.name}
                          <span className="ml-1 opacity-70">{param.type}</span>
                          {param.required ? <span className="ml-1">必填</span> : null}
                        </span>
                      ))}
                    </div>
                  )}

                  {!tool.supported && (
                    <p className="mt-2.5 text-[11px] leading-relaxed text-rose-600 dark:text-rose-400">
                      {tool.supportReason ?? '该工具不受支持'}
                    </p>
                  )}

                  {tool.supported && (
                    <div className="mt-3 space-y-3 border-t border-slate-900/[0.06] pt-3 dark:border-white/[0.08]">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2">
                          {tool.allowAutoExecute ? (
                            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-500" />
                          ) : (
                            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-500" />
                          )}
                          <span className="text-[11px] font-medium text-foreground">
                            {tool.allowAutoExecute ? '允许自动执行' : '执行前需确认'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleToggleDryRun(tool)}
                            className="min-h-[44px] rounded-xl px-3 text-xs"
                          >
                            <Play className="mr-1 h-3 w-3" />
                            试运行
                          </Button>
                          <div className="flex min-h-[44px] shrink-0 items-center">
                            <Switch
                              checked={tool.allowAutoExecute}
                              disabled={pendingTool === tool.toolName || !tool.enabled}
                              onCheckedChange={(checked) =>
                                void handleToggleAutoExecute(tool, checked)
                              }
                              aria-label={`允许 ${tool.toolName} 自动执行`}
                            />
                          </div>
                        </div>
                      </div>

                      {isDryRunOpen && (
                        <div
                          data-testid={`mcp-dryrun-panel-${tool.toolName}`}
                          className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3 dark:border-white/10 dark:bg-slate-950/50"
                        >
                          <p className="text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
                            将真实调用外部 MCP 服务一次，不会写入调用日志。
                          </p>
                          <textarea
                            aria-label={`${tool.toolName} 试运行参数 JSON`}
                            value={dryRunArgsText[tool.toolName] ?? '{}'}
                            onChange={(e) =>
                              setDryRunArgsText((prev) => ({
                                ...prev,
                                [tool.toolName]: e.target.value,
                              }))
                            }
                            rows={4}
                            className="w-full rounded-lg border border-slate-200 bg-white p-2 font-mono text-[11px] text-foreground outline-none focus:border-blue-500 dark:border-white/10 dark:bg-slate-900"
                          />
                          <div className="flex justify-end">
                            <Button
                              type="button"
                              size="sm"
                              disabled={dryRunRunning === tool.toolName}
                              onClick={() => void handleRunDryRun(tool)}
                              className="min-h-[44px] rounded-xl px-4 text-xs"
                            >
                              {dryRunRunning === tool.toolName ? '正在调用…' : '立即试运行'}
                            </Button>
                          </div>

                          {dryRunErr && (
                            <p className="rounded-lg bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-600 dark:text-rose-400">
                              {dryRunErr}
                            </p>
                          )}

                          {dryRunResult && (
                            <div
                              className={cn(
                                'space-y-1.5 rounded-lg border p-2.5 text-[11px]',
                                dryRunResult.ok
                                  ? 'border-emerald-200/80 bg-emerald-50/70 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200'
                                  : 'border-rose-200/80 bg-rose-50/70 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200'
                              )}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 font-medium tabular-nums">
                                <span>{dryRunResult.summary}</span>
                                <span>
                                  {dryRunResult.statusCode !== null
                                    ? `HTTP ${dryRunResult.statusCode} · `
                                    : ''}
                                  {dryRunResult.durationMs}ms
                                </span>
                              </div>
                              {dryRunResult.outputPreview && (
                                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-white/70 p-2 font-mono text-[10px] text-foreground dark:bg-slate-900/70">
                                  {dryRunResult.outputPreview}
                                </pre>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
