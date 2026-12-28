'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MessageCircleQuestion, Send, Square, X } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { authFetch } from '@/lib/api/client';
import type { BaziFormData } from '@/app/destiny/_components/bazi-types';
import { mapFormToBaziRequest } from '@/app/destiny/_components/bazi-mappers';

type Msg = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status?: 'streaming' | 'done' | 'error';
  /** 本条用户问题带有的宫位/流年聚焦，只用于在气泡下显示徽标 */
  focus?: { focusPalace?: string; focusYear?: number };
  /** 回答被用户手动停止 */
  stopped?: boolean;
};

export type ZiweiFollowUpLaunch = {
  question?: string;
  focusPalace?: string;
  focusYear?: number;
};

const MAX_ROUNDS = 10; // 最多保留 10 轮（20 条消息）

/** 助手回答的 Markdown 排版：标题降级为加粗段落，链接只保留文字不跳转 */
const ASSISTANT_MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => <p className="text-sm font-bold">{children}</p>,
  h2: ({ children }) => <p className="text-sm font-bold">{children}</p>,
  h3: ({ children }) => <p className="text-sm font-semibold">{children}</p>,
  h4: ({ children }) => <p className="text-sm font-semibold">{children}</p>,
  p: ({ children }) => <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-1.5 list-disc space-y-1 pl-4">{children}</ul>,
  ol: ({ children }) => <ol className="my-1.5 list-decimal space-y-1 pl-4">{children}</ol>,
  li: ({ children }) => <li className="leading-relaxed">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  a: ({ children }) => <span className="underline">{children}</span>,
  code: ({ children }) => <code className="rounded bg-[color:var(--zw-surface-3)] px-1 font-mono text-xs">{children}</code>,
  pre: ({ children }) => <pre className="my-1.5 overflow-x-auto rounded-lg bg-[color:var(--zw-surface-3)] p-2">{children}</pre>,
  blockquote: ({ children }) => (
    <blockquote className="my-1.5 border-l-2 border-[color:var(--zw-gold-a40)] pl-3">{children}</blockquote>
  ),
};

function focusLabel(focus?: { focusPalace?: string; focusYear?: number }): string | null {
  const parts = [focus?.focusPalace, focus?.focusYear ? `${focus.focusYear}年` : null].filter(Boolean);
  return parts.length > 0 ? `聚焦：${parts.join(' · ')}` : null;
}

/**
 * 去掉落单的 `**`：流式中途（或被停止时）加粗只到了一半，会露出字面星号。
 * 判据是 `**` 出现奇数次（必然有一个没配上对），此时删掉最后一个；
 * 闭合标记到达后次数为偶数，文本自然渲染成加粗。
 */
function stripDanglingBold(content: string): string {
  const markerCount = content.match(/\*\*/g)?.length ?? 0;
  if (markerCount % 2 === 0) return content;
  const idx = content.lastIndexOf('**');
  return content.slice(0, idx) + content.slice(idx + 2);
}

export function ZiweiFollowUpDrawer({
  open,
  onOpenChange,
  formData,
  launch,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  formData: BaziFormData;
  launch?: ZiweiFollowUpLaunch | null;
}) {
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<Msg[]>([]);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const seqRef = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const messagesRef = useRef<Msg[]>([]);
  const lastHandledLaunchRef = useRef<string>('');
  const abortRef = useRef<AbortController | null>(null);
  messagesRef.current = messages;

  const currentYear = new Date().getFullYear();
  const presets = useMemo(
    () => [
      { key: 'overview', label: '今年整体运势', question: `请结合我的本命盘与大运流年，分析我${currentYear}年的整体运势重点与注意事项。` },
      { key: 'career', label: '事业发展方向', question: `结合我的官禄宫与${currentYear}流年，看看我${currentYear}年在事业上适合深耕还是调整方向？` },
      { key: 'wealth', label: '财运与理财', question: `结合我的财帛宫主星与四化，分析我${currentYear}年的财运特点与理财建议。` },
      { key: 'love', label: '感情相处建议', question: '结合我的夫妻宫主星与桃花星曜，给我一些亲密关系经营的建议。' },
    ],
    [currentYear]
  );

  const sendQuestion = useCallback(
    async (question: string, focus?: { focusPalace?: string; focusYear?: number }) => {
      const q = question.trim();
      if (!q || q.length > 1000 || sendingRef.current) return;
      setError(null);
      setInput('');

      seqRef.current += 1;
      const seq = seqRef.current;
      const userMsg: Msg = { id: `u-${seq}`, role: 'user', content: q, status: 'done', ...(focus ? { focus } : {}) };
      const assistantId = `a-${seq}`;
      // 发给服务端的历史：仅取本轮之前的已完成对话，按整轮（一问一答成对）保留最近 10 轮，不含当前问题
      const priorHistory = messagesRef.current.filter((m) => m.status !== 'error' && m.content.trim() !== '');
      const priorRounds = priorHistory.slice(-MAX_ROUNDS * 2);
      const alignedPrior = priorRounds.length % 2 === 1 ? priorRounds.slice(1) : priorRounds;
      const historyPayload = alignedPrior.map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));

      // 页面内展示的消息列表：保留最近 10 轮完整配对 + 本轮提问与流式回答
      const displayTrimmed = [...alignedPrior, userMsg];
      const withPlaceholder: Msg[] = [...displayTrimmed, { id: assistantId, role: 'assistant', content: '', status: 'streaming' }];
      setMessages(withPlaceholder);

      const controller = new AbortController();
      abortRef.current = controller;
      sendingRef.current = true;
      setSending(true);
      let answer = '';
      try {
        const response = await authFetch('/api/destiny/copilot', {
          method: 'POST',
          body: JSON.stringify({
            discipline: 'ziwei',
            ...mapFormToBaziRequest(formData),
            question: q,
            ...(focus?.focusPalace ? { focusPalace: focus.focusPalace } : {}),
            ...(focus?.focusYear ? { focusYear: focus.focusYear } : {}),
            history: historyPayload,
          }),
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
              // 忽略非 JSON 空帧
            }
          }
        }

        if (streamError) throw new Error(streamError);
        setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, content: answer || '本次追问没有返回内容，请稍后重试。', status: 'done' } : m)));
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          // 用户主动停止：保留已生成的文字；一个字都没有则移除空气泡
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
                ? { ...m, status: 'done' } // 已有部分文字：结束流式态，错误在下方提示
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
    [formData]
  );

  // 外部一键发起（预设、宫位、流年、总入口自动问）：打开时触发一次
  useEffect(() => {
    if (!open) {
      lastHandledLaunchRef.current = '';
      // 关闭抽屉不立即清空本页对话；刷新或离开页面后自然不保留（仅内存状态）
      return;
    }
    if (launch?.question) {
      const key = JSON.stringify(launch);
      if (lastHandledLaunchRef.current !== key) {
        lastHandledLaunchRef.current = key;
        void sendQuestion(launch.question, { focusPalace: launch.focusPalace, focusYear: launch.focusYear });
      }
    }
  }, [open, launch, sendQuestion]);

  // 卸载时中止在途请求，避免继续消费上游流
  useEffect(() => () => abortRef.current?.abort(), []);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        contentAnimation="none"
        data-testid="ziwei-follow-up-drawer"
        className="zw-dialog flex w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 p-0 lg:w-[560px] max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:!top-auto max-lg:h-[85dvh] max-lg:max-h-[85dvh] max-lg:rounded-t-[28px] max-lg:rounded-b-none max-lg:border-t max-lg:pb-[env(safe-area-inset-bottom)] lg:fixed lg:inset-y-0 lg:left-auto lg:right-0 lg:h-full lg:rounded-none lg:border-l lg:border-t-0"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[color:var(--zw-border-subtle)] px-4 py-4">
          <div>
            <DialogTitle className="text-sm font-bold text-[color:var(--zw-text-1)]">紫微命理顾问追问</DialogTitle>
            <DialogDescription className="mt-1 text-xs text-[color:var(--zw-text-3)]">
              已结合你的紫微命盘作答 · 对话仅保留在当前页面，最多记最近 10 轮
            </DialogDescription>
          </div>
          <button
            type="button"
            aria-label="关闭紫微追问抽屉"
            onClick={() => onOpenChange(false)}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[color:var(--zw-text-3)] hover:bg-[color:var(--zw-surface-3)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex flex-wrap gap-2 border-b border-[color:var(--zw-border-subtle)] px-4 py-3">
          {presets.map((p) => (
            <button
              key={p.key}
              type="button"
              disabled={sending}
              data-testid="ziwei-follow-up-preset"
              onClick={() => void sendQuestion(p.question)}
              className="min-h-[44px] rounded-full border border-[color:var(--zw-border-subtle)] bg-[color:var(--zw-surface-3)] px-3 text-xs font-medium text-[color:var(--zw-text-2)] transition-colors hover:border-[color:var(--zw-violet-a50)] hover:text-[color:var(--zw-violet-soft)] disabled:opacity-50"
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
          {messages.length === 0 && (
            <div className="rounded-2xl bg-[color:var(--zw-surface-3)] p-4 text-xs leading-relaxed text-[color:var(--zw-text-3)]">
              你可以直接点上方问题快速开始，也可以在下方输入你想问的问题。在结果页的宫位卡或流年卡上点「追问」，会自动带上对应宫位的星曜信息。
            </div>
          )}
          {messages.map((m) => {
            const badge = m.role === 'user' ? focusLabel(m.focus) : null;
            return (
              <div
                key={m.id}
                className={m.role === 'user' ? 'ml-auto flex max-w-[85%] flex-col items-end gap-1' : 'mr-auto flex max-w-[92%] flex-col items-start gap-1'}
              >
                <div
                  data-testid={m.role === 'user' ? 'ziwei-follow-up-user' : 'ziwei-follow-up-assistant'}
                  className={
                    m.role === 'user'
                      ? 'zw-bubble-user rounded-2xl px-4 py-2.5 text-sm'
                      : 'rounded-2xl border border-[color:var(--zw-card-border)] bg-[color:var(--zw-card-bg)] px-4 py-3 text-sm leading-relaxed text-[color:var(--zw-text-1b)]'
                  }
                >
                  {m.content ? (
                    m.role === 'assistant' ? (
                      <>
                        <ReactMarkdown remarkPlugins={[remarkGfm]} components={ASSISTANT_MARKDOWN_COMPONENTS}>
                          {stripDanglingBold(m.content)}
                        </ReactMarkdown>
                        {m.status === 'streaming' && (
                          <span aria-hidden className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-[color:var(--zw-violet-soft)] align-middle" />
                        )}
                      </>
                    ) : (
                      m.content
                    )
                  ) : m.status === 'streaming' ? (
                    <span role="status" aria-label="正在结合你的星盘思考" className="flex items-center gap-1.5 py-1">
                      {[0, 0.2, 0.4].map((delay) => (
                        <span
                          key={delay}
                          className="acw-thinking-dot h-1.5 w-1.5 rounded-full bg-[color:var(--zw-violet-soft)]"
                          style={{ animationDelay: `${delay}s` }}
                        />
                      ))}
                    </span>
                  ) : (
                    ''
                  )}
                </div>
                {badge && (
                  <span data-testid="ziwei-follow-up-focus-badge" className="text-[11px] font-semibold text-[color:var(--zw-violet-soft)]">
                    {badge}
                  </span>
                )}
                {m.stopped && <span className="text-[11px] text-[color:var(--zw-text-3)]">已停止生成</span>}
              </div>
            );
          })}
          {error && <p role="alert" className="zw-text-danger text-xs">{error}</p>}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendQuestion(input);
          }}
          className="flex items-end gap-2 border-t border-[color:var(--zw-border-subtle)] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
        >
          <textarea
            aria-label="输入紫微追问问题"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="输入你的问题（1000 字以内）"
            maxLength={1000}
            rows={2}
            className="min-h-[44px] flex-1 resize-none rounded-xl border border-[color:var(--zw-border-subtle)] bg-[color:var(--zw-surface-3)] px-3 py-2.5 text-base text-[color:var(--zw-text-1)] outline-none lg:text-sm placeholder:text-[color:var(--zw-text-4)] focus:border-[color:var(--zw-violet-a50)]"
          />
          {sending ? (
            <button type="button" aria-label="停止生成" onClick={() => abortRef.current?.abort()} className="zw-gold-btn">
              <Square className="mr-1 h-4 w-4 fill-current" />
              <span>停止生成</span>
            </button>
          ) : (
            <button type="submit" disabled={!input.trim()} className="zw-gold-btn disabled:opacity-50">
              <Send className="mr-1 h-4 w-4" />
              <span>发送</span>
            </button>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 一键追问小按钮（供宫位卡与流年卡使用，热区 ≥44px） */
export function ZiweiAskChip({
  label = '追问',
  testId,
  onClick,
}: {
  label?: string;
  testId?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="zw-ask-chip mt-3 inline-flex min-h-[44px] min-w-[44px] items-center gap-1.5 rounded-lg px-1 text-xs font-semibold"
    >
      <MessageCircleQuestion className="h-3.5 w-3.5" />
      <span>{label}</span>
    </button>
  );
}
