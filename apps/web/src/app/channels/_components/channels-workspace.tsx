'use client';

/**
 * 消息渠道管理工作台 (/channels)
 *
 * 设计契约（DESIGN.md §10 / PRD-06 §5.4）：
 * - 四态（未连接 / 已连接 / 待审批 / 已断开）完全由后端真实状态推导，不提供手动状态切换控件；
 * - 页头无 eyebrow 标签，标题独立承担视觉层级；
 * - 遵守容器层无玻璃套玻璃纪律：主卡使用 GLASS_CARD，内部配置块使用实卡或极浅中性底；
 * - 所有可交互控件保证 >= 44px 触控热区，数据计数使用 tabular-nums。
 */

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Clock,
  Loader2,
  MessageSquareText,
  QrCode,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Unlink,
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  ChannelKnowledgeBaseOption,
  ChannelSubscriptionSummary,
  FeishuChannelSummary,
} from '@repo/shared';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import {
  DIALOG_OVERLAY,
  GLASS_CARD,
  SOLID_CARD,
} from '@/lib/constants/surface-styles';
import {
  fetchChannelsOverview,
  sendFeishuTestMessage,
  unbindFeishuChannel,
  updateFeishuChannelConfig,
} from '@/lib/api/channels';
import { FeishuConnectModal } from './feishu-connect-modal';
import { ChannelSubscriptionsPanel } from './channel-subscriptions-panel';

const PLANNED_CHANNELS = [
  {
    id: 'dingtalk',
    name: '钉钉机器人',
    desc: '支持个人/团队群随手转发入库与卡片触达',
  },
  {
    id: 'wecom',
    name: '企业微信',
    desc: '连接自建应用与外部会话沉淀工作资料',
  },
  {
    id: 'wechat',
    name: '个人微信',
    desc: '轻量转发公众号文章与聊天截图入库',
  },
] as const;

function formatSyncTime(iso: string | null): string {
  if (!iso) return '尚未同步';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '尚未同步';
  return new Intl.DateTimeFormat('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function ChannelsWorkspace() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feishu, setFeishu] = useState<FeishuChannelSummary | null>(null);
  const [knowledgeBases, setKnowledgeBases] = useState<ChannelKnowledgeBaseOption[]>([]);
  const [subscriptions, setSubscriptions] = useState<ChannelSubscriptionSummary[]>([]);

  const [connectOpen, setConnectOpen] = useState(false);
  const [connectMode, setConnectMode] = useState<'qr' | 'manual'>('qr');
  const [testing, setTesting] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [unbindOpen, setUnbindOpen] = useState(false);
  const [unbinding, setUnbinding] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await fetchChannelsOverview();
      setFeishu(data.feishu);
      setKnowledgeBases(data.knowledgeBases);
      setSubscriptions(Array.isArray(data.subscriptions) ? data.subscriptions : []);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '加载消息渠道失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const openQrModal = (mode: 'qr' | 'manual' = 'qr') => {
    setConnectMode(mode);
    setConnectOpen(true);
  };

  const handleConfigPatch = async (patch: {
    defaultKbId?: string | null;
    p2pPlainTextBubble?: boolean;
  }) => {
    setSavingConfig(true);
    try {
      const res = await updateFeishuChannelConfig(patch);
      setFeishu(res.feishu);
      toast.success('配置已实时保存');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存配置失败');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSendTest = async () => {
    setTesting(true);
    try {
      await sendFeishuTestMessage();
      toast.success('测试卡片已发送至你的飞书私聊');
      await loadOverview();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '发送测试消息失败');
    } finally {
      setTesting(false);
    }
  };

  const handleUnbind = async () => {
    setUnbinding(true);
    try {
      await unbindFeishuChannel();
      setUnbindOpen(false);
      toast.success('已解绑飞书渠道');
      await loadOverview();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '解绑飞书失败');
    } finally {
      setUnbinding(false);
    }
  };

  const status = feishu?.status ?? 'unbound';

  return (
    <div
      data-testid="channels-workspace"
      className="mx-auto min-h-full w-full max-w-5xl overflow-y-auto overflow-x-hidden custom-scrollbar px-4 py-6 sm:px-6 lg:px-8 lg:py-8"
    >
      {/* 页头：无 eyebrow 标签，标题独立承担视觉层级 */}
      <header className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            消息渠道
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            把飞书变成个人工作 Agent 的低摩擦输入口与异步触达口，随手转发资料入库并在手机端查收图文交付。
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>需要单向推送外部协作群或接入私有 Webhook / MCP 工具？</span>
            <Link
              href="/tools"
              className="inline-flex min-h-[44px] items-center gap-0.5 font-medium text-primary hover:underline sm:min-h-0"
            >
              前往我的工具
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          onClick={() => void loadOverview()}
          disabled={loading}
          className="min-h-[44px] self-start px-4 sm:self-auto"
        >
          <RefreshCw className={cn('mr-1.5 h-4 w-4', loading && 'animate-spin motion-reduce:animate-none')} />
          刷新状态
        </Button>
      </header>

      {loadError && (
        <div
          role="alert"
          className="mb-6 flex items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-700 dark:text-rose-300"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{loadError}</span>
          </div>
          <Button type="button" variant="outline" onClick={() => void loadOverview()} className="min-h-[44px]">
            重试
          </Button>
        </div>
      )}

      {loading && !feishu ? (
        <div className={cn(GLASS_CARD, 'flex min-h-[220px] items-center justify-center p-8')}>
          <div className="flex items-center gap-2.5 text-sm text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" />
            <span>正在加载渠道连接状态...</span>
          </div>
        </div>
      ) : (
        <div className="space-y-8">
          {/* 顶部主卡：仅在非 unbound 态展示，严格按后端推导三态渲染 */}
          {feishu && status !== 'unbound' && (
            <section
              aria-label="已连接渠道"
              data-testid="connected-channel-card"
              className={cn(GLASS_CARD, 'p-6 sm:p-7')}
            >
              {/* 头部：名称 + 真实状态徽标 + 操作区 */}
              <div className="flex flex-col gap-4 border-b border-slate-900/[0.06] pb-5 dark:border-white/[0.08] md:flex-row md:items-center md:justify-between">
                <div className="flex items-start gap-3.5">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                    <Bot className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h2 className="font-heading text-lg font-bold tracking-tight text-foreground">
                        飞书机器人
                      </h2>

                      {status === 'connected' && (
                        <span
                          data-testid="feishu-status-badge"
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold',
                            feishu.connectionOnline
                              ? 'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300'
                              : 'bg-amber-500/10 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300'
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              'h-2 w-2 rounded-full',
                              feishu.connectionOnline ? 'bg-emerald-500' : 'bg-amber-500'
                            )}
                          />
                          {feishu.connectionOnline
                            ? '实时在线'
                            : '已授权 · 长连接未就绪（当前不可用）'}
                        </span>
                      )}

                      {status === 'pending_approval' && (
                        <span
                          data-testid="feishu-status-badge"
                          className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/10 px-3 py-1 text-xs font-semibold text-amber-700 dark:bg-amber-400/15 dark:text-amber-300"
                        >
                          <Clock className="h-3.5 w-3.5" />
                          待管理员审批
                        </span>
                      )}

                      {status === 'disconnected' && (
                        <span
                          data-testid="feishu-status-badge"
                          className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/10 px-3 py-1 text-xs font-semibold text-rose-700 dark:bg-rose-400/15 dark:text-rose-300"
                        >
                          <ShieldAlert className="h-3.5 w-3.5" />
                          已断开
                        </span>
                      )}
                    </div>

                    <p className="mt-1 text-xs text-muted-foreground">
                      App ID：{feishu.appIdMasked || '已加密存储'}
                      {feishu.externalUserId ? ` · 绑定用户 ${feishu.externalUserId}` : ''}
                    </p>
                  </div>
                </div>

                {/* 头部操作按钮组 */}
                <div className="flex flex-wrap items-center gap-2.5">
                  {status === 'connected' && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={testing}
                        onClick={() => void handleSendTest()}
                        className="min-h-[44px] px-4"
                      >
                        {testing ? (
                          <Loader2 className="mr-1.5 h-4 w-4 animate-spin motion-reduce:animate-none" />
                        ) : (
                          <Send className="mr-1.5 h-4 w-4" />
                        )}
                        发一条测试消息
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => openQrModal('qr')}
                        className="min-h-[44px] px-4"
                      >
                        <RefreshCw className="mr-1.5 h-4 w-4" />
                        重新授权
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setUnbindOpen(true)}
                        className="min-h-[44px] px-4 text-destructive hover:text-destructive"
                      >
                        <Unlink className="mr-1.5 h-4 w-4" />
                        解绑
                      </Button>
                    </>
                  )}

                  {status === 'pending_approval' && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void loadOverview()}
                        className="min-h-[44px] px-4"
                      >
                        <RefreshCw className="mr-1.5 h-4 w-4" />
                        刷新状态
                      </Button>
                      <Button type="button" onClick={() => openQrModal('qr')} className="min-h-[44px] px-4">
                        重新授权
                      </Button>
                    </>
                  )}

                  {status === 'disconnected' && (
                    <>
                      <Button type="button" onClick={() => openQrModal('qr')} className="min-h-[44px] px-4">
                        <QrCode className="mr-1.5 h-4 w-4" />
                        一键重新连接
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setUnbindOpen(true)}
                        className="min-h-[44px] px-4 text-destructive hover:text-destructive"
                      >
                        解绑
                      </Button>
                    </>
                  )}
                </div>
              </div>

              {/* 待审批或已断开的中文原因说明 */}
              {status === 'pending_approval' && (
                <div className="mt-4 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4 text-sm text-amber-800 dark:text-amber-200">
                  所在企业开启了应用安装审批，正在等待飞书管理员放行后自动激活长连接；或可选择个人免费创建的独立企业/团队测试租户重新扫码绑定。
                </div>
              )}

              {status === 'disconnected' && (
                <div className="mt-4 rounded-2xl border border-rose-500/25 bg-rose-500/10 p-4 text-sm text-rose-700 dark:text-rose-200">
                  断连原因：{feishu.disconnectReason || '长连接异常中断或应用凭证已失效，请重新连接授权。'}
                </div>
              )}

              {/* 已授权但长连接未就绪：当前收不到飞书消息，需说明排查方向 */}
              {status === 'connected' && !feishu.connectionOnline && (
                <div
                  data-testid="feishu-unavailable-notice"
                  className="mt-4 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4 text-sm text-amber-800 dark:text-amber-200"
                >
                  当前不可用：飞书长连接尚未就绪，机器人暂时收不到你发来的消息。请确认 Worker 服务已启动（本地执行
                  pnpm dev），稍后点击「刷新状态」复查。
                </div>
              )}

              {/* 中部：实时生效配置区（无模糊实底，避免玻璃套玻璃） */}
              <div className="mt-5 grid gap-4 md:grid-cols-2">
                <div className="rounded-2xl border border-slate-900/[0.06] bg-slate-50/90 p-4 dark:border-white/[0.08] dark:bg-white/[0.03]">
                  <label
                    htmlFor="channels-default-kb"
                    className="block text-sm font-semibold text-foreground"
                  >
                    默认入库知识库
                  </label>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    转发文档、链接或截图未指定库名时自动存入此处；修改后实时生效。
                  </p>
                  <select
                    id="channels-default-kb"
                    data-testid="channels-default-kb-select"
                    value={feishu.defaultKbId ?? ''}
                    disabled={savingConfig}
                    onChange={(e) =>
                      void handleConfigPatch({
                        defaultKbId: e.target.value ? e.target.value : null,
                      })
                    }
                    className="mt-3 min-h-[44px] w-full rounded-xl border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    <option value="">
                      {knowledgeBases.length > 0
                        ? '自动回退至最近活跃知识库'
                        : '首次入库自动创建「飞书收件箱」'}
                    </option>
                    {knowledgeBases.map((kb) => (
                      <option key={kb.id} value={kb.id}>
                        {kb.name}（{kb.documentCount} 篇）
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center justify-between gap-4 rounded-2xl border border-slate-900/[0.06] bg-slate-50/90 p-4 dark:border-white/[0.08] dark:bg-white/[0.03]">
                  <div className="min-w-0">
                    <label
                      htmlFor="channels-p2p-plain-bubble"
                      className="block text-sm font-semibold text-foreground"
                    >
                      私聊附带纯净文案气泡
                    </label>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      默认采用单卡一体交付（长文自动折叠在卡片内）；开启后，仅对 600 字以内的短文案自动附带 1 条无格式纯文本，长文随时可引用卡片回复「发纯文本」按需提取。
                    </p>
                  </div>
                  <div className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-end">
                    <Switch
                      id="channels-p2p-plain-bubble"
                      data-testid="channels-plain-bubble-switch"
                      checked={feishu.p2pPlainTextBubble}
                      disabled={savingConfig}
                      onCheckedChange={(checked) =>
                        void handleConfigPatch({ p2pPlainTextBubble: checked })
                      }
                      aria-label="私聊附带纯净文案气泡"
                    />
                  </div>
                </div>
              </div>

              {/* 外部工具联动与飞书远程审批提示（无模糊实底，避免玻璃套玻璃） */}
              {status === 'connected' && (
                <div
                  data-testid="channels-remote-approval-banner"
                  className="mt-4 flex flex-col gap-3 rounded-2xl border border-slate-900/[0.06] bg-slate-50/90 p-4 dark:border-white/[0.08] dark:bg-white/[0.03] sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                      <ShieldCheck className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-foreground">
                        已开放外部工具与飞书端远程拍板
                      </p>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                        飞书对话已接入你在工作台启用的自定义 Webhook 与远程 MCP 工具，外部写操作将推送审批卡片到飞书确认；早期绑定应用可点击上方「重新授权」开启卡片按钮回调（也支持引用审批卡回复「批准」/「拒绝」）。
                      </p>
                    </div>
                  </div>
                  <Button
                    asChild
                    variant="outline"
                    className="min-h-[44px] shrink-0 self-start px-4 sm:self-center"
                  >
                    <Link href="/tools">管理外部工具</Link>
                  </Button>
                </div>
              )}

              {/* 底部：同步状态、本周统计与快捷指令 */}
              <div className="mt-5 flex flex-col gap-3 border-t border-slate-900/[0.06] pt-4 text-xs text-muted-foreground dark:border-white/[0.08] sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-4">
                  <span>最近同步：{formatSyncTime(feishu.lastSyncAt)}</span>
                  <span className="tabular-nums">
                    本周经飞书入库：<strong className="font-semibold text-foreground">{feishu.weeklyIngestCount}</strong> 篇
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <MessageSquareText className="h-3.5 w-3.5 text-primary" />
                  <span>
                    在飞书发送「<strong className="text-foreground">帮助</strong>」或「
                    <strong className="text-foreground">知识库</strong>」可随时速查指令与库列表
                  </span>
                </div>
              </div>
            </section>
          )}

          {feishu && status === 'connected' && (
            <ChannelSubscriptionsPanel
              subscriptions={subscriptions}
              onSubscriptionsChange={setSubscriptions}
              onRefreshOverview={loadOverview}
            />
          )}

          {/* 可接入渠道区域：未连接时飞书作为主卡入口，多渠道矩阵预留规划中占位 */}
          <section aria-label="可接入渠道">
            <h2 className="mb-4 font-heading text-lg font-bold tracking-tight text-foreground">
              {status === 'unbound' ? '可接入渠道' : '更多支持渠道'}
            </h2>

            <div className="grid gap-4 md:grid-cols-2">
              {status === 'unbound' && (
                <div
                  data-testid="feishu-unbound-card"
                  className={cn(
                    GLASS_CARD,
                    'flex flex-col justify-between p-6 md:col-span-2'
                  )}
                >
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex items-start gap-3.5">
                      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                        <Bot className="h-6 w-6" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-heading text-lg font-bold text-foreground">
                            飞书机器人
                          </h3>
                          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
                            <Sparkles className="h-3 w-3" />
                            官方扫码一键接入
                          </span>
                        </div>
                        <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">
                          手机飞书扫码即可自动创建个人专属应用并建立实时长连接（全程免开发者后台配置）。转发网页链接、文档与截图自动沉淀至知识库，下达指令一次生成图文交付卡片。
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-col gap-2 sm:items-end">
                      <Button
                        type="button"
                        data-testid="feishu-scan-connect-btn"
                        onClick={() => openQrModal('qr')}
                        className="min-h-[44px] px-5"
                      >
                        <QrCode className="mr-2 h-4 w-4" />
                        扫码一键连接飞书
                      </Button>
                      <button
                        type="button"
                        onClick={() => openQrModal('manual')}
                        className="min-h-[44px] px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                      >
                        已有自建应用？手动填写 App ID
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {PLANNED_CHANNELS.map((channel) => (
                <div
                  key={channel.id}
                  className={cn(
                    SOLID_CARD,
                    'flex items-center justify-between gap-4 p-5 opacity-80'
                  )}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-semibold text-foreground">{channel.name}</h3>
                      <span className="rounded-full bg-secondary px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                        规划中
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {channel.desc}
                    </p>
                  </div>
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-muted-foreground/40" aria-hidden="true" />
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* 五态扫码弹窗 / 移动端底部抽屉 */}
      <FeishuConnectModal
        open={connectOpen}
        onOpenChange={setConnectOpen}
        knowledgeBases={knowledgeBases}
        initialMode={connectMode}
        onConnected={(summary) => {
          setFeishu(summary);
          void loadOverview();
        }}
      />

      {/* 解绑二次确认弹窗（DESIGN.md §8.7：高风险不可逆操作双端统一居中圆角 Dialog） */}
      <Dialog open={unbindOpen} onOpenChange={setUnbindOpen}>
        <DialogContent
          overlayClassName={DIALOG_OVERLAY}
          className="rounded-2xl border border-slate-200/80 bg-white dark:border-white/10 dark:bg-slate-900"
        >
          <DialogHeader>
            <DialogTitle className="font-heading text-lg font-bold text-foreground">
              确认解绑飞书渠道？
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              解绑后将立即断开飞书长连接并清除服务端保存的应用凭证；已存入知识库的文档与历史渠道会话不会丢失，但之后需重新扫码授权才可继续使用。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-2 gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={unbinding}
              onClick={() => setUnbindOpen(false)}
              className="min-h-[44px]"
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={unbinding}
              onClick={() => void handleUnbind()}
              className="min-h-[44px]"
            >
              {unbinding ? '解绑中...' : '确认解绑'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
