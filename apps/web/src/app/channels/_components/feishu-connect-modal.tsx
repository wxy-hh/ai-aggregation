'use client';

/**
 * 飞书五态扫码授权与手动兜底弹层（可被 /channels、/knowledge 与 /chat 原位复用）
 *
 * 交互与视觉契约（DESIGN.md / PRD-06 §5.4.5）：
 * - 桌面端（>=1024px）：居中 Modal；移动端（<1024px）：底部抽屉（rounded-t-[28px] + 顶部抓手 + 安全区）
 * - 支持 Esc 关闭与背景滚锁；遵循 prefers-reduced-motion
 * - 五态流转：二维码就绪 / 等待手机确认 / 连接成功（内联首配）/ 二维码过期 / 手动接入
 * - 所有可交互控件热区 >= 44px；倒计时强制 tabular-nums
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  Send,
  Smartphone,
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  ChannelKnowledgeBaseOption,
  FeishuChannelSummary,
  FeishuQrModalState,
} from '@repo/shared';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { DIALOG_OVERLAY } from '@/lib/constants/surface-styles';
import {
  bindFeishuManual,
  createFeishuQrSession,
  pollFeishuQrSession,
  sendFeishuTestMessage,
  updateFeishuChannelConfig,
} from '@/lib/api/channels';

export interface FeishuConnectModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  knowledgeBases: ChannelKnowledgeBaseOption[];
  initialMode?: 'qr' | 'manual';
  onConnected?: (summary: FeishuChannelSummary) => void;
  /** 扫码时附带云文档连接器所需权限（T7 / ADR-0101） */
  includeDocsScopes?: boolean;
}

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function FeishuConnectModal({
  open,
  onOpenChange,
  knowledgeBases,
  initialMode = 'qr',
  onConnected,
  includeDocsScopes = false,
}: FeishuConnectModalProps) {
  const [modalState, setModalState] = useState<FeishuQrModalState>('ready');
  const [loadingQr, setLoadingQr] = useState(false); // qa-mutate-ignore: ready 态首帧 useEffect 立即设 true，manual 态不读取该状态
  const [qrSessionId, setQrSessionId] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState<string>('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [pairCode, setPairCode] = useState<string>('');
  const [remainingSeconds, setRemainingSeconds] = useState<number>(600);
  const [qrError, setQrError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false); // qa-mutate-ignore: open=true 首帧 useEffect 第 145 行同步重置为 false

  // 手动接入表单状态
  const [manualAppId, setManualAppId] = useState('');
  const [manualAppSecret, setManualAppSecret] = useState('');
  const [manualOpenId, setManualOpenId] = useState('');
  const [manualSubmitting, setManualSubmitting] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  // 连接成功后的内联首配状态
  const [connectedSummary, setConnectedSummary] = useState<FeishuChannelSummary | null>(null);
  const [selectedKbId, setSelectedKbId] = useState<string>('');
  const [savingKb, setSavingKb] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);

  // 移动端底部抽屉手势下拉拖拽状态（仅 <1024px 激活）
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startY: number;
    startTime: number;
    lastDeltaY: number;
  }>({
    active: false,
    pointerId: null,
    startY: 0,
    startTime: 0,
    lastDeltaY: 0,
  });

  const mountedRef = useRef(true); // qa-mutate-ignore: useEffect 内显式重置并在卸载时清理
  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadQrSession = useCallback(async () => {
    setLoadingQr(true);
    setQrError(null);
    setModalState('ready');
    setConnectedSummary(null);
    try {
      const session = await createFeishuQrSession(includeDocsScopes ? { includeDocsScopes: true } : undefined);
      if (!mountedRef.current) return;
      setQrSessionId(session.sessionId);
      setQrUrl(session.qrUrl);
      setPairCode(session.pairCode);
      setRemainingSeconds(session.expireInSeconds);

      try {
        const dataUrl = await QRCode.toDataURL(session.qrUrl, {
          width: 216,
          margin: 1,
          color: { dark: '#0f172a', light: '#ffffff' },
        });
        if (mountedRef.current) setQrDataUrl(dataUrl);
      } catch {
        if (mountedRef.current) setQrDataUrl('');
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setQrError(error instanceof Error ? error.message : '生成飞书授权二维码失败');
    } finally {
      if (mountedRef.current) setLoadingQr(false);
    }
  }, [includeDocsScopes]);

  // 打开弹窗时按初始模式启动（避免测试或重复打开残留旧状态），关闭时清理拖拽残留
  useEffect(() => {
    if (!open) {
      dragRef.current.active = false;
      dragRef.current.pointerId = null;
      dragRef.current.lastDeltaY = 0;
      setIsDragging(false);
      setDragOffsetY(0);
      return;
    }
    setCopiedCode(false);
    setManualError(null);
    setQrError(null);
    if (initialMode === 'manual') {
      setModalState('manual');
      return;
    }
    void loadQrSession();
  }, [open, initialMode, loadQrSession]);

  // 10 分钟倒计时
  useEffect(() => {
    if (!open || (modalState !== 'ready' && modalState !== 'scanned_waiting') || !qrSessionId) {
      return;
    }
    const timer = setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          setModalState('expired');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [open, modalState, qrSessionId]);

  // 轮询扫码授权结果
  useEffect(() => {
    if (!open || !qrSessionId || (modalState !== 'ready' && modalState !== 'scanned_waiting')) {
      return;
    }

    const pollTimer = setInterval(async () => {
      try {
        const result = await pollFeishuQrSession(qrSessionId);
        if (!mountedRef.current) return;

        if (result.status === 'scanned_waiting') {
          setModalState('scanned_waiting');
        } else if (result.status === 'expired') {
          setModalState('expired');
        } else if (result.status === 'failed') {
          setQrError(result.errorMessage || '扫码授权未完成，请重试');
        } else if (
          (result.status === 'connected' || result.status === 'pending_approval') &&
          result.binding
        ) {
          setConnectedSummary(result.binding);
          setSelectedKbId(result.binding.defaultKbId || knowledgeBases[0]?.id || '');
          setModalState('connected');
          toast.success(
            result.status === 'pending_approval'
              ? '飞书应用已提交，等待企业管理员审批放行'
              : '飞书授权连接成功'
          );
          onConnectedRef.current?.(result.binding);
        }
      } catch {
        // 单次轮询网络抖动忽略，等待下次轮询
      }
    }, 2000);

    return () => clearInterval(pollTimer);
  }, [open, qrSessionId, modalState, knowledgeBases]);

  const handleCopyPairCode = async () => {
    if (!pairCode) return;
    try {
      await navigator.clipboard.writeText(pairCode);
      setCopiedCode(true);
      setTimeout(() => {
        if (mountedRef.current) setCopiedCode(false);
      }, 1600);
    } catch {
      toast.error('复制失败，请手动记录配对码');
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);
    if (!manualAppId.trim() || !manualAppSecret.trim()) {
      setManualError('请填写完整的 App ID 与 App Secret');
      return;
    }
    setManualSubmitting(true);
    try {
      const res = await bindFeishuManual({
        appId: manualAppId.trim(),
        appSecret: manualAppSecret.trim(),
        externalUserId: manualOpenId.trim() || undefined,
      });
      if (!mountedRef.current) return;
      setConnectedSummary(res.feishu);
      setSelectedKbId(res.feishu.defaultKbId || knowledgeBases[0]?.id || '');
      setModalState('connected');
      toast.success(
        res.feishu.status === 'pending_approval'
          ? '飞书应用已提交，等待企业管理员审批放行'
          : '飞书自建应用接入成功'
      );
      onConnectedRef.current?.(res.feishu);
    } catch (error) {
      if (!mountedRef.current) return;
      setManualError(error instanceof Error ? error.message : '接入飞书应用失败');
    } finally {
      if (mountedRef.current) setManualSubmitting(false);
    }
  };

  const handleSaveDefaultKb = async (nextKbId: string) => {
    setSelectedKbId(nextKbId);
    setSavingKb(true);
    try {
      const res = await updateFeishuChannelConfig({
        defaultKbId: nextKbId || null,
      });
      if (!mountedRef.current) return;
      setConnectedSummary(res.feishu);
      onConnectedRef.current?.(res.feishu);
      toast.success('默认入库知识库已保存');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存默认知识库失败');
    } finally {
      if (mountedRef.current) setSavingKb(false);
    }
  };

  const handleSendTest = async () => {
    setSendingTest(true);
    try {
      await sendFeishuTestMessage();
      toast.success('测试卡片已发送至你的飞书私聊');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '发送测试消息失败');
    } finally {
      if (mountedRef.current) setSendingTest(false);
    }
  };

  const handleDrawerPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (typeof window === 'undefined' || window.innerWidth >= 1024) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest('button, a, input, select, textarea, label')) {
      return;
    }
    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startY: e.clientY,
      startTime: Date.now(),
      lastDeltaY: 0,
    };
    setIsDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handleDrawerPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (!dragRef.current.active) return;
    const deltaY = Math.max(0, e.clientY - dragRef.current.startY);
    dragRef.current.lastDeltaY = deltaY;
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setDragOffsetY(reduced ? 0 : deltaY);
  };

  const finishDrawerDrag = (shouldEvaluateClose: boolean, currentTarget?: HTMLElement | null) => {
    if (!dragRef.current.active) return;
    const { pointerId, startTime, lastDeltaY } = dragRef.current;
    dragRef.current.active = false;
    dragRef.current.pointerId = null;
    dragRef.current.lastDeltaY = 0;
    if (pointerId !== null) {
      currentTarget?.releasePointerCapture?.(pointerId);
    }
    setIsDragging(false);
    setDragOffsetY(0);

    if (shouldEvaluateClose) {
      const elapsed = Date.now() - startTime;
      const velocity = elapsed > 0 ? lastDeltaY / elapsed : 0;
      if (lastDeltaY >= 80 || (lastDeltaY >= 36 && velocity >= 0.5)) {
        onOpenChange(false);
      }
    }
  };

  const handleDrawerPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    finishDrawerDrag(true, e.currentTarget);
  };

  const handleDrawerPointerCancel = (e: React.PointerEvent<HTMLElement>) => {
    finishDrawerDrag(false, e.currentTarget);
  };

  const isPendingApproval = connectedSummary?.status === 'pending_approval';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="feishu-qr-modal"
        overlayClassName={DIALOG_OVERLAY}
        contentAnimation="none"
        style={dragOffsetY > 0 ? { transform: `translateY(${dragOffsetY}px)` } : undefined}
        className={cn(
          'z-[60] w-full border border-slate-200/80 bg-white p-0 shadow-2xl dark:border-white/10 dark:bg-slate-900',
          'data-[state=open]:animate-in data-[state=open]:fade-in-0 duration-150',
          isDragging ? 'transition-none' : 'transition-transform duration-200 ease-out-expo',
          // 移动端（<1024px）自动变为贴底抽屉 + 安全区
          'bottom-0 left-0 right-0 top-auto max-w-none translate-x-0 translate-y-0 rounded-b-none rounded-t-[28px] sm:rounded-b-none sm:rounded-t-[28px] pb-[calc(env(safe-area-inset-bottom)+1.5rem)]',
          // 桌面端（>=1024px）居中 Modal
          'lg:bottom-auto lg:left-[50%] lg:right-auto lg:top-[50%] lg:max-w-lg lg:translate-x-[-50%] lg:translate-y-[-50%] lg:rounded-[24px] lg:pb-6',
          'motion-reduce:transition-none'
        )}
      >
        {/* 移动端顶部抽屉抓手（支持下拉手势关闭，热区 >= 44px） */}
        <div
          data-testid="feishu-drawer-handle"
          onPointerDown={handleDrawerPointerDown}
          onPointerMove={handleDrawerPointerMove}
          onPointerUp={handleDrawerPointerUp}
          onPointerCancel={handleDrawerPointerCancel}
          className="flex min-h-[44px] w-full cursor-grab touch-none select-none items-center justify-center active:cursor-grabbing lg:hidden"
        >
          <div className="h-1.5 w-10 rounded-full bg-slate-200 dark:bg-slate-700" />
        </div>

        <div
          data-testid="feishu-drawer-header"
          onPointerDown={handleDrawerPointerDown}
          onPointerMove={handleDrawerPointerMove}
          onPointerUp={handleDrawerPointerUp}
          onPointerCancel={handleDrawerPointerCancel}
          className="touch-none select-none px-6 pt-2 lg:px-7 lg:pt-6"
        >
          <DialogHeader className="text-left">
            <DialogTitle className="font-heading text-xl font-bold tracking-tight text-foreground">
              {modalState === 'connected'
                ? isPendingApproval
                  ? '已提交授权，等待管理员审批'
                  : '飞书已连接，完成首项配置'
                : modalState === 'manual'
                  ? '手动接入飞书自建应用'
                  : '扫码一键连接飞书'}
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {modalState === 'connected'
                ? isPendingApproval
                  ? '企业管理员审批放行后，可在渠道页点击「刷新状态」自动激活长连接。'
                  : '确认默认入库知识库后，即可直接在飞书随手转发资料与生成图文。'
                : modalState === 'manual'
                  ? '适用于已有独立企业/团队测试租户并已创建自建应用的用户。'
                  : '使用手机飞书扫描下方二维码，无需进入开发者后台即可创建个人专属工作流助手。'}
            </DialogDescription>
          </DialogHeader>
        </div>

        <div className="mt-5 px-6 lg:px-7">
          {/* 状态 1 & 2 & 4：二维码就绪 / 等待手机确认 / 已过期 */}
          {(modalState === 'ready' || modalState === 'scanned_waiting' || modalState === 'expired') && (
            <div className="space-y-4">
              <div className="relative mx-auto flex w-full max-w-[260px] flex-col items-center rounded-2xl border border-slate-200/80 bg-slate-50/80 p-5 dark:border-white/10 dark:bg-white/[0.03]">
                <div className="relative flex h-[216px] w-[216px] items-center justify-center overflow-hidden rounded-xl bg-white p-2 shadow-sm">
                  {loadingQr ? (
                    <div className="flex flex-col items-center gap-2 text-muted-foreground">
                      <Loader2 className="h-7 w-7 animate-spin motion-reduce:animate-none" />
                      <span className="text-xs">正在生成安全授权码...</span>
                    </div>
                  ) : qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt="飞书授权二维码"
                      className={cn(
                        'h-full w-full object-contain transition-opacity duration-200',
                        modalState === 'expired' && 'opacity-20'
                      )}
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-2 px-3 text-center text-xs text-muted-foreground">
                      <AlertCircle className="h-6 w-6 text-amber-500" />
                      <span>{qrError || '暂未生成二维码图像，可使用下方授权链接或刷新重试'}</span>
                    </div>
                  )}

                  {modalState === 'scanned_waiting' && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/90 px-4 text-center dark:bg-slate-900/90">
                      <Smartphone className="h-8 w-8 text-primary" />
                      <p className="text-sm font-semibold text-foreground">已扫码，请在手机确认</p>
                      <p className="text-xs text-muted-foreground">点击同意授权后将自动完成连接</p>
                    </div>
                  )}

                  {modalState === 'expired' && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white/90 px-4 text-center dark:bg-slate-900/90">
                      <p className="text-sm font-semibold text-foreground">二维码已过期</p>
                      <Button
                        type="button"
                        onClick={() => void loadQrSession()}
                        className="min-h-[44px] px-4"
                      >
                        <RefreshCw className="mr-1.5 h-4 w-4" />
                        重新获取二维码
                      </Button>
                    </div>
                  )}
                </div>

                {/* 倒计时与刷新按钮 */}
                <div className="mt-3 flex w-full items-center justify-between text-xs text-muted-foreground">
                  <span data-testid="feishu-qr-countdown" className="tabular-nums">
                    有效期剩余 {formatCountdown(remainingSeconds)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void loadQrSession()}
                    disabled={loadingQr}
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-end gap-1 font-medium text-primary hover:underline disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    刷新
                  </button>
                </div>

                {/* 配对码 */}
                {pairCode && (
                  <div className="mt-1 flex w-full items-center justify-between rounded-xl border border-slate-200/80 bg-white px-3 py-1.5 dark:border-white/10 dark:bg-slate-900/80">
                    <span className="text-xs text-muted-foreground">
                      配对码 <strong className="ml-1 font-mono text-foreground">{pairCode}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyPairCode()}
                      aria-label="复制配对码"
                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {copiedCode ? (
                        <Check className="h-4 w-4 text-emerald-500" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                )}
              </div>

              {qrError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs leading-relaxed text-rose-700 dark:text-rose-300"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{qrError}</span>
                </div>
              )}

              {/* 备选链接与折叠手动接入入口 */}
              <div className="flex flex-col gap-2 border-t border-slate-200/70 pt-3 dark:border-white/10">
                {qrUrl && (
                  <a
                    href={qrUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200/80 px-4 text-sm font-medium text-foreground transition-colors hover:bg-slate-50 dark:border-white/10 dark:hover:bg-white/[0.04]"
                  >
                    <ExternalLink className="h-4 w-4" />
                    在当前浏览器打开飞书授权页
                  </a>
                )}

                <button
                  type="button"
                  data-testid="feishu-manual-toggle"
                  onClick={() => setModalState('manual')}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  已有自建应用？手动填写 App ID / Secret
                  <ChevronDown className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {/* 状态 5：高级手动接入 */}
          {modalState === 'manual' && (
            <form onSubmit={handleManualSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="feishu-app-id" className="block text-xs font-semibold text-foreground">
                  App ID
                </label>
                <Input
                  id="feishu-app-id"
                  value={manualAppId}
                  onChange={(e) => setManualAppId(e.target.value)}
                  placeholder="例如：cli_a1b2c3d4e5f6"
                  className="min-h-[44px]"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="feishu-app-secret"
                  className="block text-xs font-semibold text-foreground"
                >
                  App Secret
                </label>
                <Input
                  id="feishu-app-secret"
                  type="password"
                  value={manualAppSecret}
                  onChange={(e) => setManualAppSecret(e.target.value)}
                  placeholder="输入应用密钥（服务端加密保存，永不回显）"
                  className="min-h-[44px]"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="feishu-open-id"
                  className="block text-xs font-semibold text-foreground"
                >
                  你的飞书 Open ID（可选，用于发送测试消息与 Web 推送）
                </label>
                <Input
                  id="feishu-open-id"
                  value={manualOpenId}
                  onChange={(e) => setManualOpenId(e.target.value)}
                  placeholder="例如：ou_xxxxx（留空也可在飞书发「帮助」自动绑定）"
                  className="min-h-[44px]"
                />
              </div>

              {manualError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs leading-relaxed text-rose-700 dark:text-rose-300"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{manualError}</span>
                </div>
              )}

              <div className="flex flex-col gap-2 pt-1">
                <Button
                  type="submit"
                  disabled={manualSubmitting}
                  className="min-h-[44px] w-full"
                >
                  {manualSubmitting ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none" />
                      正在校验租户与机器人能力...
                    </>
                  ) : (
                    '校验并连接飞书'
                  )}
                </Button>

                <button
                  type="button"
                  onClick={() => void loadQrSession()}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  <ChevronUp className="h-4 w-4" />
                  返回扫码一键连接
                </button>
              </div>
            </form>
          )}

          {/* 状态 3：连接成功或待审批（内联首配） */}
          {modalState === 'connected' && connectedSummary && (
            <div className="space-y-4">
              {isPendingApproval ? (
                <div className="flex items-start gap-3 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4">
                  <Clock className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <div className="min-w-0 text-sm">
                    <p className="font-semibold text-foreground">等待企业管理员审批</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                      App ID：{connectedSummary.appIdMasked || '已加密绑定'}。管理员放行后，点击渠道页「刷新状态」即可自动激活长连接。
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-3 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 p-4">
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <div className="min-w-0 text-sm">
                    <p className="font-semibold text-foreground">飞书应用已就绪</p>
                    <p className="text-xs text-muted-foreground">
                      App ID：{connectedSummary.appIdMasked || '已加密绑定'}
                    </p>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="feishu-connect-default-kb"
                  className="block text-xs font-semibold text-foreground"
                >
                  默认入库知识库
                </label>
                <select
                  id="feishu-connect-default-kb"
                  value={selectedKbId}
                  disabled={savingKb}
                  onChange={(e) => void handleSaveDefaultKb(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="">
                    {knowledgeBases.length > 0
                      ? '自动选择最近活跃库（默认）'
                      : '首次入库自动创建「飞书收件箱」'}
                  </option>
                  {knowledgeBases.map((kb) => (
                    <option key={kb.id} value={kb.id}>
                      {kb.name}（{kb.documentCount} 篇）
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row">
                {!isPendingApproval && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={sendingTest || !connectedSummary.externalUserId}
                    onClick={() => void handleSendTest()}
                    className="min-h-[44px] flex-1"
                  >
                    {sendingTest ? (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin motion-reduce:animate-none" />
                    ) : (
                      <Send className="mr-1.5 h-4 w-4" />
                    )}
                    发一条测试消息
                  </Button>
                )}
                <Button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="min-h-[44px] flex-1"
                >
                  完成配置
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
