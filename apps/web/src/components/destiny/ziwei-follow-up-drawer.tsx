'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MessageCircleQuestion, Send, X } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { authFetch } from '@/lib/api/client';
import type { BaziFormData } from '@/app/destiny/_components/bazi-types';
import { mapFormToBaziRequest } from '@/app/destiny/_components/bazi-mappers';

type Msg = { id: string; role: 'user' | 'assistant'; content: string; status?: 'streaming' | 'done' | 'error' };

export type ZiweiFollowUpLaunch = {
  question?: string;
  focusPalace?: string;
  focusYear?: number;
};

const MAX_ROUNDS = 10; // 最多保留 10 轮（20 条消息）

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
      const userMsg: Msg = { id: `u-${seq}`, role: 'user', content: q, status: 'done' };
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

      sendingRef.current = true;
      setSending(true);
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
        });

        if (!response.ok) {
          const data = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error || '追问失败，请稍后重试');
        }

        const reader = response.body?.getReader();
        if (!reader) throw new Error('追问响应为空');
        const decoder = new TextDecoder();
        let buffer = '';
        let answer = '';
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
        const msg = err instanceof Error ? err.message : '追问失败，请稍后重试';
        setError(msg);
        setMessages((prev) => prev.map((m) => (m.id === assistantId && !m.content ? { ...m, content: msg, status: 'error' } : m)));
      } finally {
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        data-testid="ziwei-follow-up-drawer"
        className="fixed inset-y-0 right-0 left-auto top-0 flex h-full w-[min(560px,calc(100vw-1rem))] max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-l border-slate-200 bg-[#f8fafc] p-0 shadow-2xl dark:border-white/10 dark:bg-slate-950"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 px-4 py-4 dark:border-white/10">
          <div>
            <DialogTitle className="text-sm font-bold text-slate-900 dark:text-slate-100">紫微命理顾问追问</DialogTitle>
            <DialogDescription className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              服务端按你的生辰重新排盘作答 · 对话仅保留在当前页面，最多记最近 10 轮
            </DialogDescription>
            {(launch?.focusPalace || launch?.focusYear) && (
              <span data-testid="ziwei-follow-up-focus-badge" className="mt-2 inline-block rounded-full bg-violet-500/10 px-2.5 py-1 text-xs font-semibold text-violet-700 dark:text-violet-300">
                聚焦：{[launch?.focusPalace ? `${launch.focusPalace}` : null, launch?.focusYear ? `${launch.focusYear}年` : null].filter(Boolean).join(' · ')}
              </span>
            )}
          </div>
          <button
            type="button"
            aria-label="关闭紫微追问抽屉"
            onClick={() => onOpenChange(false)}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex flex-wrap gap-2 border-b border-slate-100 px-4 py-3 dark:border-white/5">
          {presets.map((p) => (
            <button
              key={p.key}
              type="button"
              disabled={sending}
              data-testid="ziwei-follow-up-preset"
              onClick={() => void sendQuestion(p.question)}
              className="min-h-[44px] rounded-full border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:border-violet-300 hover:text-violet-700 disabled:opacity-50 dark:border-white/10 dark:bg-slate-800 dark:text-slate-200"
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
          {messages.length === 0 && (
            <div className="rounded-2xl bg-white p-4 text-xs leading-relaxed text-slate-500 shadow-sm dark:bg-slate-900 dark:text-slate-400">
              你可以直接点上方问题快速开始，也可以在下方输入你想问的问题。在结果页的宫位卡或流年卡上点「追问」，会自动带上对应宫位的星曜信息。
            </div>
          )}
          {messages.map((m) => (
            <div
              key={m.id}
              data-testid={m.role === 'user' ? 'ziwei-follow-up-user' : 'ziwei-follow-up-assistant'}
              className={
                m.role === 'user'
                  ? 'ml-auto max-w-[85%] rounded-2xl bg-violet-600 px-4 py-2.5 text-sm text-white'
                  : 'mr-auto max-w-[92%] whitespace-pre-wrap rounded-2xl bg-white px-4 py-3 text-sm leading-relaxed text-slate-800 shadow-sm dark:bg-slate-800 dark:text-slate-100'
              }
            >
              {m.content || (m.status === 'streaming' ? '正在结合你的星盘思考…' : '')}
            </div>
          ))}
          {error && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{error}</p>}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendQuestion(input);
          }}
          className="flex items-end gap-2 border-t border-slate-200 bg-white p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] dark:border-white/10 dark:bg-slate-900"
        >
          <textarea
            aria-label="输入紫微追问问题"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="输入你想问的紫微问题（1000字以内）…"
            maxLength={1000}
            rows={2}
            className="min-h-[44px] flex-1 resize-none rounded-xl border border-slate-200 bg-transparent px-3 py-2.5 text-sm outline-none focus:border-violet-400 dark:border-white/10"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-xl bg-violet-600 px-4 text-sm font-semibold text-white disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            <span>发送</span>
          </button>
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
      className="mt-3 inline-flex min-h-[44px] min-w-[44px] items-center gap-1.5 rounded-full border border-violet-300/60 bg-violet-50 px-3 text-xs font-semibold text-violet-700 hover:bg-violet-100 dark:border-violet-500/30 dark:bg-violet-950/40 dark:text-violet-200"
    >
      <MessageCircleQuestion className="h-3.5 w-3.5" />
      <span>{label}</span>
    </button>
  );
}
