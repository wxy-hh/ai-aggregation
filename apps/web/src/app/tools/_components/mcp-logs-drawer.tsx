'use client';

/**
 * MCP 服务器元数据审计日志与健康概览抽屉（ADR-0100 决策 4 / ADR-0064 §4）
 *
 * 纪律：
 * - 仅展示脱敏元数据（工具名、事件类型、结果、状态码、耗时、字节数、错误类别）；
 * - 5 态诚实渲染：success（绿）/ pending_approval（琥珀）/ skipped（灰）/ blocked（琥珀）/ failed（红）；
 * - 已恢复历史故障不再常驻亮红条，仅 lastFailureAt > lastSuccessAt 时展示活跃故障；
 * - 遵循移动端红线（触控热区 ≥44px、无横向溢出、tabular-nums）。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  MinusCircle,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DIALOG_OVERLAY } from '@/lib/constants/surface-styles';
import {
  fetchMcpServerLogs,
  type McpAuditLogItem,
  type McpServerLogsStats,
  type SanitizedMcpServer,
} from '@/lib/api/mcp-servers';

export interface McpLogsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  server: SanitizedMcpServer | null;
}

const PAGE_LIMIT = 20;

const EVENT_TYPE_LABEL: Record<McpAuditLogItem['eventType'], string> = {
  discover: '首次发现',
  refresh: '刷新工具',
  call: '工具调用',
  pending_approval: '待确认',
  blocked: '安全拦截',
};

function formatMcpErrorLabel(errorKind: string | null): string {
  switch (errorKind) {
    case 'outbound_blocked':
      return '出站被拦截';
    case 'response_too_large':
      return '响应超 200KB';
    case 'timeout_or_aborted':
      return '超时或中止';
    case 'auth_decrypt_failed':
      return '凭证解密失败';
    case 'discovery_failed':
      return '发现失败';
    case 'refresh_failed':
      return '刷新失败';
    case 'call_failed':
      return '调用失败';
    default:
      return errorKind ? `异常（${errorKind}）` : '调用失败';
  }
}

function formatLogTime(raw: string): string {
  try {
    return new Date(raw).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return raw;
  }
}

function isActiveFailure(stats: McpServerLogsStats | null): boolean {
  if (!stats?.lastFailureAt || !stats.lastErrorSummary) return false;
  if (!stats.lastSuccessAt) return true;
  return Date.parse(stats.lastFailureAt) > Date.parse(stats.lastSuccessAt);
}

export function McpLogsDrawer({ open, onOpenChange, server }: McpLogsDrawerProps) {
  const [logs, setLogs] = useState<McpAuditLogItem[]>([]);
  const [stats, setStats] = useState<McpServerLogsStats | null>(null);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false); // qa-mutate-ignore: 初始空态，加载完成即由服务端结果覆写
  const [loading, setLoading] = useState(false); // qa-mutate-ignore: 初始空态，打开抽屉即触发置 true
  const [loadingMore, setLoadingMore] = useState(false); // qa-mutate-ignore: 初始空态，点击加载更多即置 true
  const [error, setError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);

  const loadLogs = useCallback(
    async (offset = 0, append = false) => { // qa-mutate-ignore: 默认参数与调用方显式传 false 等价
      if (!server) return;
      const seq = (requestSeqRef.current += 1);
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await fetchMcpServerLogs(server.id, { limit: PAGE_LIMIT, offset });
        if (seq !== requestSeqRef.current) return;
        setStats(res.stats);
        setTotal(res.total);
        setHasMore(res.hasMore);
        setLogs((prev) => (append ? [...prev, ...res.logs] : res.logs));
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setError(err instanceof Error ? err.message : '获取 MCP 调用日志失败');
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [server]
  );

  useEffect(() => {
    if (open && server) {
      void loadLogs(0, false);
    } else if (!open) {
      requestSeqRef.current += 1;
      setLogs([]);
      setStats(null);
      setTotal(0);
      setHasMore(false);
      setError(null);
    }
  }, [open, server, loadLogs]);

  const showActiveError = isActiveFailure(stats);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="mcp-logs-drawer"
        overlayClassName={DIALOG_OVERLAY}
        className="max-h-[86vh] max-w-[560px] overflow-y-auto rounded-[24px] border border-white/70 bg-white/95 p-6 shadow-xl backdrop-blur-2xl dark:border-white/10 dark:bg-slate-900/95"
      >
        <DialogHeader className="space-y-2 text-left">
          <div className="flex items-start justify-between gap-3 pr-10">
            <div className="min-w-0">
              <DialogTitle className="font-[var(--font-space-grotesk)] text-lg font-bold text-foreground">
                调用与发现日志
              </DialogTitle>
              <DialogDescription className="mt-1 truncate text-xs text-muted-foreground">
                {server ? `${server.name} · 仅记录元数据（不含参数、响应正文与密钥）` : '元数据审计记录'}
              </DialogDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading || !server}
              onClick={() => void loadLogs(0, false)}
              className="min-h-[44px] min-w-[44px] shrink-0 rounded-xl p-0 text-xs"
              aria-label="刷新日志"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin motion-reduce:animate-none')} />
            </Button>
          </div>
        </DialogHeader>

        {/* 健康概览指标 */}
        {stats && (
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-900/[0.06] bg-white/70 p-3 dark:border-white/[0.08] dark:bg-white/[0.04]">
                <p className="text-[11px] text-muted-foreground">已执行</p>
                <p className="mt-1 text-base font-bold tabular-nums text-foreground">
                  {stats.settledCalls}
                </p>
                {stats.pendingCount > 0 && (
                  <p className="mt-0.5 text-[10px] tabular-nums text-amber-600 dark:text-amber-400">
                    另有 {stats.pendingCount} 待确认
                  </p>
                )}
              </div>
              <div className="rounded-xl border border-slate-900/[0.06] bg-white/70 p-3 dark:border-white/[0.08] dark:bg-white/[0.04]">
                <p className="text-[11px] text-muted-foreground">成功率</p>
                <p className="mt-1 text-base font-bold tabular-nums text-foreground">
                  {stats.successRate !== null ? `${stats.successRate}%` : '—'}
                </p>
              </div>
              <div className="rounded-xl border border-slate-900/[0.06] bg-white/70 p-3 dark:border-white/[0.08] dark:bg-white/[0.04]">
                <p className="text-[11px] text-muted-foreground">平均耗时</p>
                <p className="mt-1 text-base font-bold tabular-nums text-foreground">
                  {stats.avgDurationMs !== null ? `${stats.avgDurationMs}ms` : '—'}
                </p>
              </div>
              <div className="rounded-xl border border-slate-900/[0.06] bg-white/70 p-3 dark:border-white/[0.08] dark:bg-white/[0.04]">
                <p className="text-[11px] text-muted-foreground">总记录</p>
                <p className="mt-1 text-base font-bold tabular-nums text-foreground">{total}</p>
              </div>
            </div>

            {showActiveError && stats.lastErrorSummary && (
              <div
                data-testid="mcp-logs-active-error"
                className="flex items-start gap-2 rounded-xl border border-rose-200/80 bg-rose-50/80 px-3 py-2.5 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>当前存在故障：{stats.lastErrorSummary}</span>
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-xl bg-rose-500/10 px-3 py-2.5 text-xs text-rose-600 dark:text-rose-400">
            {error}
          </div>
        )}

        {/* 5 态明细列表 */}
        <div className="mt-5 space-y-2.5">
          {loading && logs.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-10 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin text-blue-600 motion-reduce:animate-none" />
              <p className="text-xs">正在加载日志…</p>
            </div>
          ) : logs.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-300/80 py-10 text-center dark:border-white/10">
              <Activity className="h-6 w-6 text-muted-foreground/60" />
              <p className="text-xs text-muted-foreground">暂无调用与发现记录</p>
            </div>
          ) : (
            logs.map((log) => {
              const badge = (() => {
                if (log.outcome === 'success') {
                  return {
                    icon: <CheckCircle2 className="h-3.5 w-3.5" />,
                    label: '成功',
                    className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
                  };
                }
                if (log.outcome === 'pending_approval') {
                  return {
                    icon: <Clock className="h-3.5 w-3.5" />,
                    label: '待确认（未出站）',
                    className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
                  };
                }
                if (log.outcome === 'skipped') {
                  return {
                    icon: <MinusCircle className="h-3.5 w-3.5" />,
                    label: '已跳过（达上限）',
                    className: 'bg-slate-500/10 text-slate-600 dark:text-slate-300',
                  };
                }
                if (log.outcome === 'blocked') {
                  return {
                    icon: <ShieldAlert className="h-3.5 w-3.5" />,
                    label: `安全拦截（${formatMcpErrorLabel(log.errorKind)}）`,
                    className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
                  };
                }
                return {
                  icon: <XCircle className="h-3.5 w-3.5" />,
                  label: `失败（${formatMcpErrorLabel(log.errorKind)}）`,
                  className: 'bg-rose-500/10 text-rose-700 dark:text-rose-300',
                };
              })();

              return (
                <div
                  key={log.id}
                  data-testid="mcp-log-item"
                  className="rounded-xl border border-slate-900/[0.06] bg-white/70 p-3 dark:border-white/[0.08] dark:bg-white/[0.04]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                        {EVENT_TYPE_LABEL[log.eventType] ?? log.eventType}
                      </Badge>
                      {log.toolName && (
                        <span className="truncate text-xs font-medium text-foreground">
                          {log.toolName}
                        </span>
                      )}
                    </div>
                    <span
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                        badge.className
                      )}
                    >
                      {badge.icon}
                      {badge.label}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums text-muted-foreground">
                    <span>{formatLogTime(log.createdAt)}</span>
                    <span>耗时 {log.durationMs}ms</span>
                    {log.statusCode !== null && (
                      <span
                        className={cn(
                          log.outcome === 'failed'
                            ? 'text-rose-600 dark:text-rose-400'
                            : log.outcome === 'success'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : undefined
                        )}
                      >
                        HTTP {log.statusCode}
                      </span>
                    )}
                    {log.responseBytes > 0 && <span>{log.responseBytes} B</span>}
                    {log.snapshotVersion !== null && <span>快照 v{log.snapshotVersion}</span>}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {hasMore && (
          <div className="mt-4 flex justify-center">
            <Button
              type="button"
              variant="outline"
              disabled={loadingMore}
              onClick={() => void loadLogs(logs.length, true)}
              className="min-h-[44px] w-full rounded-xl text-xs"
            >
              {loadingMore ? '正在加载更多…' : `加载更多（已显示 ${logs.length} / ${total}）`}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
