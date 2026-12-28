'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MessageCircleQuestion, Send, Square, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { authFetch } from '@/lib/api/client';
import type { QimenContextInput, QimenQuestionCategory } from '@repo/shared';
import { CATEGORY_LABEL } from '@repo/shared';

type Msg = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status?: 'streaming' | 'done' | 'error';
  focusLabel?: string;
  stopped?: boolean;
};

export type QimenFollowUpLaunch = {
  nonce?: number;
  question?: string;
  focusPalace?: number;
  focusPalaceName?: string;
};

const MAX_ROUNDS = 10;
const PALACE_LABEL: Record<number, string> = {
  1: '坎一宫', 2: '坤二宫', 3: '震三宫', 4: '巽四宫', 5: '坤二宫（中五寄宫）', 6: '乾六宫', 7: '兑七宫', 8: '艮八宫', 9: '离九宫',
};


/** 首字到达前的动态等待提示：每秒更新已等待秒数，避免长时间只有静态文案被误认为卡死 */
function QimenPendingStatus() {
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span
      role="status"
      aria-label="正在结合盘局推演"
      className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300"
    >
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-500" aria-hidden />
      <span className="tabular-nums">
        正在结合你的盘局推演…已等待 {elapsedSec} 秒（复杂盘局约需 10–30 秒）
      </span>
    </span>
  );
}

export function QimenFollowUpDrawer({
  open,
  onOpenChange,
  context,
  category,
  initialDraft,
  launch,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  context: QimenContextInput;
  category: QimenQuestionCategory;
  /** 主 CTA 预填文案（只入输入框，绝不自动发送） */
  initialDraft?: string | null;
  launch?: QimenFollowUpLaunch | null;
}) {
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<Msg[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sendingRef = useRef(false);
  const messagesRef = useRef<Msg[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const lastHandledLaunchKeyRef = useRef<string>('');
  const contextRef = useRef(context);
  contextRef.current = context;
  const categoryRef = useRef(category);
  categoryRef.current = category;
  messagesRef.current = messages;

  // 内部聚焦 state：随盘面参数（时间/经度/起局法）变化自动清空，防止上一局遗留聚焦污染新盘
  const chartFingerprint = `${context.datetime}|${context.longitude}|${context.juMethod ?? 'chaibu'}|${context.timezone ?? ''}`;
  const [focusState, setFocusState] = useState<{ fingerprint: string; focusPalace: number; label: string } | null>(null);

  const activeFocus =
    focusState && focusState.fingerprint === chartFingerprint
      ? { focusPalace: focusState.focusPalace, label: focusState.label }
      : null;
  const activeFocusRef = useRef(activeFocus);
  activeFocusRef.current = activeFocus;

  const presets = useMemo(
    () => [
      { key: 'pace', label: '主动推进还是观望？', question: `结合我的问事背景，这件事主动推进和观望等待哪边更有利？各自要注意什么？` },
      { key: 'risk', label: '警惕风险与时间窗口', question: '这局里我最需要警惕的风险点是什么？对应的时间窗口大概在什么时候？' },
      { key: 'direction', label: '事情走向判断', question: `按目前的发展态势，这件事接下来大概往什么方向走？我最该先做哪一步？` },
    ],
    []
  );

  const sendQuestion = useCallback(
    async (question: string, explicitFocus?: { focusPalace: number; label: string } | null) => {
      const q = question.trim();
      if (!q || q.length > 1000 || sendingRef.current) return;
      const focusUsed = explicitFocus !== undefined ? explicitFocus : activeFocusRef.current;

      setError(null);
      setInput('');
      seqRef.current += 1;
      const seq = seqRef.current;
      const userMsg: Msg = { id: `u-${seq}`, role: 'user', content: q, status: 'done', ...(focusUsed ? { focusLabel: focusUsed.label } : {}) };
      const assistantId = `a-${seq}`;

      const priorHistory = messagesRef.current.filter((m) => m.status !== 'error' && m.content.trim() !== '');
      let priorRounds = priorHistory.slice(-MAX_ROUNDS * 2);
      if (priorRounds.length % 2 === 1) priorRounds = priorRounds.slice(1);
      // 确保 history 以 assistant 结尾（一问一答成对）
      while (priorRounds.length > 0 && priorRounds[priorRounds.length - 1].role !== 'assistant') {
        priorRounds = priorRounds.slice(0, -1);
      }
      const historyPayload = priorRounds.map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));

      const displayBase = priorRounds.length > 0 ? priorRounds : priorHistory.slice(-(MAX_ROUNDS * 2 - 2));
      setMessages([
        ...displayBase,
        userMsg,
        { id: assistantId, role: 'assistant', content: '', status: 'streaming' },
      ]);

      const controller = new AbortController();
      abortRef.current = controller;
      sendingRef.current = true;
      setSending(true);
      let answer = '';
      try {
        const body: Record<string, unknown> = {
          discipline: 'qimen',
          qimenContext: {
            datetime: contextRef.current.datetime,
            location: contextRef.current.location || '起局地点',
            longitude: contextRef.current.longitude,
            ...(contextRef.current.timezone ? { timezone: contextRef.current.timezone } : {}),
            ...(contextRef.current.isStandardTime !== undefined ? { isStandardTime: contextRef.current.isStandardTime } : {}),
            juMethod: contextRef.current.juMethod ?? 'chaibu',
          },
          category: categoryRef.current,
          question: q,
          history: historyPayload,
        };
        if (focusUsed) body.focusPalace = focusUsed.focusPalace;

        const response = await authFetch('/api/destiny/copilot', {
          method: 'POST',
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!response.ok) {
          const data = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error || '追问失败，请稍后重试');
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Error('追问响应为空');
        const decoder = new TextDecoder();
        let buffer = '';
        let streamError: string | null = null;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx = buffer.indexOf('\n\n');
          while (idx !== -1) {
            const block = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 2);
            idx = buffer.indexOf('\n\n');
            const line = block.startsWith('data:') ? block.slice(5).trim() : block;
            if (!line) continue;
            try {
              const ev = JSON.parse(line) as { type?: string; text?: string; error?: string };
              if (ev.type === 'text-delta' && ev.text) {
                answer += ev.text;
                const cur = answer;
                setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, content: cur } : m)));
              } else if (ev.type === 'error') {
                streamError = ev.error || '模型服务暂时不可用，请稍后重试';
              }
            } catch {
              // 忽略空帧或非 JSON 心跳
            }
          }
        }

        if (streamError) throw new Error(streamError);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, content: answer || '本次追问没有返回内容，请稍后重试。', status: answer ? 'done' : 'error' }
              : m
          )
        );
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          setMessages((prev) =>
            prev
              .map((m) => (m.id === assistantId ? (answer ? { ...m, content: answer, status: 'done' as const, stopped: true } : null) : m))
              .filter((m): m is Msg => m !== null)
          );
          if (!answer) setError('已停止生成');
          return;
        }
        const msg = err instanceof Error ? err.message : '追问失败，请稍后重试';
        setError(msg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? m.content
                ? { ...m, status: 'done' }
                : { ...m, content: msg, status: 'error' }
              : m
          )
        );
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        sendingRef.current = false;
        setSending(false);
      }
    },
    []
  );

  // 盘面参数变化时清除旧聚焦（跨起局生命周期隔离）
  useEffect(() => {
    setFocusState((prev) => (prev && prev.fingerprint !== chartFingerprint ? null : prev));
  }, [chartFingerprint]);

  const focusLabelFor = (p: number, explicit?: string) => {
    if (p === 5) return '坤二宫（中五寄宫）';
    return explicit || PALACE_LABEL[p] || `第${p}宫`;
  };

  // 处理外部启动：区分「预填草稿」与「预设直接发问」
  useEffect(() => {
    if (!open) return;
    const key = JSON.stringify({
      open: true,
      kind: launch?.question ? 'question' : 'open',
      question: launch?.question ?? '',
      initialDraft: initialDraft ?? '',
      focus: launch?.focusPalace ?? null,
      focusName: launch?.focusPalaceName ?? '',
      nonce: launch?.nonce ?? null,
      chartFingerprint,
    });
    if (lastHandledLaunchKeyRef.current === key) return;
    lastHandledLaunchKeyRef.current = key;

    const nextFocus = launch?.focusPalace
      ? {
          fingerprint: chartFingerprint,
          focusPalace: launch.focusPalace === 5 ? 2 : launch.focusPalace,
          label: focusLabelFor(launch.focusPalace, launch.focusPalaceName),
        }
      : null;
    setFocusState(nextFocus);

    if (launch?.question) {
      void sendQuestion(launch.question, nextFocus ? { focusPalace: nextFocus.focusPalace, label: nextFocus.label } : null);
      return;
    }
    if (initialDraft != null) setInput(initialDraft);
  }, [open, launch, initialDraft, chartFingerprint, sendQuestion]);

  // 卸载清理在途流
  useEffect(() => () => abortRef.current?.abort(), []);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        contentAnimation="none"
        data-testid="qimen-follow-up-drawer"
        data-sending={sending ? "true" : "false"}
        style={{ left: 'auto', top: 0, right: 0, transform: 'none' }}
        className="fixed flex w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 bg-white/95 p-0 dark:bg-[#0D1226]/95 max-lg:inset-x-0 max-lg:bottom-0 max-lg:!top-auto max-lg:h-[85dvh] max-lg:max-h-[85dvh] max-lg:rounded-t-[28px] max-lg:rounded-b-none max-lg:border-t max-lg:border-indigo-200/70 max-lg:pb-[env(safe-area-inset-bottom)] lg:inset-y-0 lg:left-auto lg:right-0 lg:h-dvh lg:w-[min(560px,calc(100vw-2rem))] lg:rounded-none lg:border-l lg:border-indigo-200/70 dark:lg:border-white/10"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-4 dark:border-white/10">
          <div className="min-w-0">
            <DialogTitle className="text-base font-bold text-slate-900 dark:text-slate-100">奇门一事一断顾问</DialogTitle>
            <DialogDescription className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              已结合你的盘局（{CATEGORY_LABEL[category]}）作答 · 对话仅保留在当前页面（最多记 10 轮）
            </DialogDescription>
            {activeFocus ? (
              <span data-testid="qimen-follow-up-focus-badge" className="mt-2 inline-block rounded-full bg-indigo-100 px-2.5 py-1 text-xs font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                聚焦：{activeFocus.label}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="关闭奇门追问抽屉"
            onClick={() => onOpenChange(false)}
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-200/60 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex flex-wrap gap-2 border-b border-slate-200 px-4 py-3 dark:border-white/10">
          {presets.map((p) => (
            <button
              key={p.key}
              type="button"
              disabled={sending}
              data-testid="qimen-follow-up-preset"
              onClick={() => void sendQuestion(p.question)}
              className="min-h-[44px] rounded-full border border-indigo-200/70 bg-white px-3 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-50 disabled:opacity-50 dark:border-indigo-500/25 dark:bg-slate-900 dark:text-indigo-300"
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
          {messages.length === 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-4 text-xs leading-relaxed text-slate-600 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300">
              输入框已为你预填或可直接填写具体背景（如对方给出的截止时间、你的备选方案）。点「发送」后将结合当前盘局由 AI 深度作答；也可点上方高频问题直接发问。
            </div>
          )}
          {messages.map((m) => (
            <div
              key={m.id}
              className={m.role === 'user' ? 'ml-auto flex max-w-[85%] flex-col items-end gap-1' : 'mr-auto flex max-w-[92%] flex-col items-start gap-1'}
            >
              <div
                data-testid={m.role === 'user' ? 'qimen-follow-up-user' : 'qimen-follow-up-assistant'}
                className={
                  m.role === 'user'
                    ? 'rounded-2xl bg-indigo-600 px-4 py-2.5 text-sm text-white'
                    : 'rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm leading-relaxed text-slate-800 dark:border-white/10 dark:bg-slate-900 dark:text-slate-100'
                }
              >
                {m.content ? (
                  m.role === 'assistant' ? (
                    <div className="space-y-2 [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:pl-4">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                    </div>
                  ) : (
                    m.content
                  )
                ) : m.status === 'streaming' ? (
                  <QimenPendingStatus />
                ) : null}
              </div>
              {m.focusLabel ? <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">聚焦：{m.focusLabel}</span> : null}
              {m.stopped ? <span className="text-[11px] text-slate-400">已停止生成</span> : null}
            </div>
          ))}
          {error ? <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">{error}</p> : null}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendQuestion(input);
          }}
          className="flex items-end gap-2 border-t border-slate-200 bg-white p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] dark:border-white/10 dark:bg-slate-950"
        >
          <textarea
            aria-label="输入奇门追问问题"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="补充你的具体情况，向 AI 深度一断（1000字以内）…"
            maxLength={1000}
            rows={2}
            className="min-h-[44px] flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-800 outline-none placeholder:text-slate-400 focus:border-indigo-400 dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
          />
          {sending ? (
            <button
              type="button"
              aria-label="停止生成"
              onClick={() => abortRef.current?.abort()}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50 dark:border-white/25 dark:bg-white/10 dark:text-white"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              <span>停止</span>
            </button>
          ) : (
            <Button
              type="button"
              disabled={!input.trim()}
              onClick={() => void sendQuestion(input)}
              className="min-h-11 shrink-0 rounded-full px-4 text-sm font-semibold"
            >
              <Send className="h-4 w-4" />
              <span>发送</span>
            </Button>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 追问芯片按钮（热区 ≥44px，复用 shadcn Button） */
export function QimenAskChip({
  label = '追问',
  testId,
  onClick,
  variant = 'outline',
}: {
  label?: string;
  testId?: string;
  onClick: () => void;
  variant?: 'primary' | 'outline';
}) {
  return (
    <Button
      type="button"
      data-testid={testId}
      onClick={onClick}
      variant={variant === 'primary' ? 'default' : 'outline'}
      className={variant === 'primary' ? 'min-h-[44px] rounded-full px-5 text-sm font-bold' : 'min-h-[44px] rounded-full px-3.5 text-xs font-semibold'}
    >
      <MessageCircleQuestion className="mr-1.5 h-4 w-4 shrink-0" />
      <span>{label}</span>
    </Button>
  );
}
