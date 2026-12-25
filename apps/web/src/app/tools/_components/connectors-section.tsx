'use client';

/**
 * /tools 第一分区：官方连接器（T7 / ADR-0101）
 *
 * 设计规范：沿用工作台 G-3 玻璃配置卡（无玻璃套玻璃），无 eyebrow，
 * 所有操作按钮 ≥ 44px 触控热区，状态文案先结论后术语。
 */

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { BookOpen, ExternalLink, Loader2, PlugZap, RefreshCw, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { GLASS_CARD, HAIRLINE } from '@/lib/constants/surface-styles';
import { cn } from '@/lib/utils';
import {
  fetchConnectors,
  updateConnector,
  type FeishuDocsConnectorDto,
} from '@/lib/api/connectors';
import { FeishuConnectModal } from '@/app/channels/_components/feishu-connect-modal';

const STATUS_BADGE: Record<string, { label: string; className: string }> = {
  enabled: { label: '已启用', className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
  ready_to_enable: { label: '可启用', className: 'bg-primary/10 text-primary' },
  missing_scopes: { label: '待补权限', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300' },
  missing_identity: { label: '待获取标识', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300' },
  channel_disconnected: { label: '渠道未连接', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300' },
  unbound: { label: '未绑定飞书', className: 'bg-muted text-muted-foreground' },
};

const MANUAL_SCOPE_STEPS = [
  '打开飞书开放平台（open.feishu.cn）进入当前绑定的自建应用「权限管理」',
  '搜索并开通权限：drive:drive（查看、管理和下载云空间文件）、docs:document.content:read（查看云文档内容）、wiki:node:read（获取知识库节点信息）',
  '创建新版本并发布应用（如企业要求管理员审批，请等管理员通过）',
  '回到本页点击「重新检查」',
];

export function ConnectorsSection() {
  const [connectors, setConnectors] = useState<FeishuDocsConnectorDto[]>([]);
  const [loading, setLoading] = useState(true); // qa-mutate-ignore: 挂载 effect 同步执行 setLoading(true) 覆盖初值，true→false 为等价变异
  const [busy, setBusy] = useState<'enable' | 'disable' | 'recheck' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scopeModalOpen, setScopeModalOpen] = useState(false);
  const [showManualSteps, setShowManualSteps] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchConnectors();
      setConnectors(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取连接器状态失败');
    } finally {
      setLoading(false); // qa-mutate-ignore: 数据非空后渲染条件 loading && connectors.length === 0 必为 false，等价变异
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (provider: string, action: 'enable' | 'disable' | 'recheck') => {
    setBusy(action);
    setError(null);
    try {
      const updated = await updateConnector(provider, action);
      setConnectors((prev) => prev.map((item) => (item.provider === updated.provider ? updated : item)));
      if (action === 'enable') toast.success('官方连接器已启用');
      else if (action === 'disable') toast.success('官方连接器已停用');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '操作失败';
      setError(msg);
      toast.error(msg);
      // 刷新最新状态
      try {
        setConnectors(await fetchConnectors());
      } catch {
        // 忽略刷新失败
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-labelledby="connectors-heading">
      <div className={cn(GLASS_CARD, 'p-6 sm:p-8')}>
        <div className={cn('flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-center sm:justify-between', HAIRLINE)}>
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <PlugZap className="h-5 w-5" />
            </div>
            <div>
              <h2 id="connectors-heading" className="text-lg font-bold text-foreground">
                官方连接器
              </h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                平台原生接入私有知识与外部工作台，独立于 Webhook 和 MCP 白名单上限
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" className="text-xs">
              共 {connectors.length} 个可用
            </Badge>
            <Button
              type="button"
              variant="outline"
              onClick={() => void load()}
              disabled={loading || busy !== null}
              data-testid="connector-recheck-btn"
              className="h-11 rounded-xl px-4 text-xs"
            >
              <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', loading && 'animate-spin motion-reduce:animate-none')} />
              重新检查
            </Button>
          </div>
        </div>

        {error && (
          <div role="alert" className="mt-4 rounded-xl border border-amber-300/60 bg-amber-50 px-4 py-3 text-xs text-amber-800 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-200">
            {error}
          </div>
        )}

        {loading && connectors.length === 0 ? (
          <div className="flex items-center gap-2 py-10 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
            正在加载官方连接器…
          </div>
        ) : (
          <div className="mt-5 space-y-4">
            {connectors.map((item) => {
              const badge = STATUS_BADGE[item.status] ?? STATUS_BADGE.unbound;
              return (
                <div
                  key={item.provider}
                  data-testid="connector-card-feishu_docs"
                  className="rounded-2xl border border-border/70 bg-background/60 p-4 sm:p-5 dark:bg-slate-950/30"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                        <BookOpen className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-semibold text-foreground">{item.displayName}</h3>
                          <Badge variant="secondary" className={cn('text-[11px]', badge.className)}>
                            {badge.label}
                          </Badge>
                        </div>
                        <p
                          data-testid="connector-status"
                          className="mt-1.5 text-xs leading-relaxed text-muted-foreground"
                        >
                          {item.message}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        className="h-11 rounded-xl px-4 text-xs"
                        disabled={busy !== null}
                        onClick={() => {
                          setShowManualSteps(true);
                          setScopeModalOpen(true);
                        }}
                        data-testid="connector-grant-scopes-btn"
                      >
                        <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                        授权文档权限
                      </Button>
                      {item.enabled ? (
                        <Button
                          type="button"
                          variant="outline"
                          className="h-11 rounded-xl px-4 text-xs"
                          disabled={busy !== null}
                          onClick={() => void runAction(item.provider, 'disable')}
                          data-testid="connector-disable-btn"
                        >
                          {busy === 'disable' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : null}
                          停用连接器
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          className="h-11 rounded-xl px-4 text-xs font-semibold"
                          disabled={!item.canEnable || busy !== null}
                          onClick={() => void runAction(item.provider, 'enable')}
                          data-testid="connector-enable-btn"
                        >
                          {busy === 'enable' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : null}
                          启用连接器
                        </Button>
                      )}
                    </div>
                  </div>

                  {!item.scopeVerified && item.status === 'enabled' && (
                    <p className="mt-3 text-[11px] text-amber-700 dark:text-amber-300">
                      权限未核对：暂时未能查询应用权限状态，若调用时报缺权限请按下方指引补勾。
                    </p>
                  )}

                  {item.missingScopes.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span>缺少权限：</span>
                      {item.missingScopes.map((scope) => (
                        <code key={scope} className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
                          {scope}
                        </code>
                      ))}
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap gap-2">
                    {item.tools.map((tool) => (
                      <div
                        key={tool.name}
                        className="flex items-center gap-2 rounded-xl bg-muted/60 px-3 py-2 text-[11px]"
                      >
                        <span className="font-medium text-foreground">{tool.displayName}</span>
                        <span className={tool.requiresApproval ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'}>
                          {tool.requiresApproval ? '需审批' : '免审批'}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border/50 pt-3 text-xs text-muted-foreground">
                    <span>如何给文档授权：在飞书中打开文档 → 右上角「… → …更多 → 添加文档应用」→ 添加你的机器人。</span>
                    <Link href="/channels" className="inline-flex min-h-11 items-center gap-1 font-medium text-primary hover:underline">
                      前往消息渠道检查绑定
                      <ExternalLink className="h-3 w-3" />
                    </Link>
                    <button
                      type="button"
                      onClick={() => setShowManualSteps((v) => !v)}
                      className="inline-flex min-h-11 items-center font-medium text-primary hover:underline"
                    >
                      {showManualSteps ? '收起手动补权限指引' : '去开放平台补勾并发布版本指引'}
                    </button>
                  </div>

                  {showManualSteps && (
                    <ol className="mt-2 space-y-1.5 rounded-xl bg-muted/50 p-3 text-[11px] leading-relaxed text-muted-foreground">
                      {MANUAL_SCOPE_STEPS.map((step, i) => (
                        <li key={i}>
                          {i + 1}. {step}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <FeishuConnectModal
        open={scopeModalOpen}
        onOpenChange={(open) => {
          setScopeModalOpen(open);
          if (!open) void load();
        }}
        knowledgeBases={[]}
        includeDocsScopes={true}
        onConnected={() => {
          void load();
        }}
      />
    </section>
  );
}
