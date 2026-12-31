'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { authFetch } from '@/lib/api/client';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { consumeChatResponse } from '@/lib/utils/chat-stream';
import type { DestinyReport } from '../types';
import { Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ThinkingParticles } from './thinking-particles';
import { readCopilotMemory, writeCopilotMemory, type CopilotMemoryMsg } from '@/lib/destiny/bazi-copilot-memory';
import {
  buildCompatFocusQuestion,
  type CompatibilityCopilotConfig,
} from './compat-copilot-config';
import { RELATION_LABEL } from '@repo/destiny-engine/compatibility/relation-copy';

export type { CompatibilityCopilotConfig } from './compat-copilot-config';

type MsgStatus = 'complete' | 'thinking' | 'typing' | 'failed';
type Msg = CopilotMemoryMsg;

export type CopilotFocus = {
  decadeName?: string;
  year?: number;
  module?: 'personality' | 'career' | 'love' | 'wealth' | 'health';
};

export type QueuedQuestion = {
  id: number;
  text: string;
  focus?: CopilotFocus;
};

/** 外部预填草稿：仅入输入框，绝不自动发送 */
export type ExternalDraft = {
  id: string;
  text: string;
};

const WELCOME_MESSAGE =
  '我是你的命理顾问。四柱、身强弱、用神与神煞已由算法确定，你可以直接追问某方面运势、某步大运或具体年份怎么安排。';

function buildSummaryLine(genderLabel: string, pillarsText: string): string {
  const g = genderLabel.trim() ? genderLabel.trim() : '八字';
  const p = pillarsText.trim() ? pillarsText.trim() : '待补充';
  return `盘面摘要：${g}；四柱：${p}`;
}

export function buildCopilotContext(report: DestinyReport) {
  const pillars = report.pillars
    .map((p) => `${p.label || ''}:${(p.stem || '').trim()}${(p.branch || '').trim()}`.replace(/:$/, ''))
    .filter((s) => Boolean(s.replace(/^.*?[:：]/, '').trim()))
    .join('，');
  const elements = report.elements
    .map((e) => `${e.label || ''}${String(e.value || '')}`.trim())
    .filter((s) => s.length > 0)
    .join('，');
  const lifeDimensions = report.lifeDimensions?.length
    ? report.lifeDimensions
        .map((item) => {
          const name = (item.label || '').trim();
          if (!name) return '';
          const levelText = item.level === 'strong' ? '较强' : item.level === 'caution' ? '需留意' : '平稳';
          return `${name}${levelText}`;
        })
        .filter(Boolean)
        .join('，')
    : '';
  const tenGodDomains = report.tenGodDomains?.length
    ? report.tenGodDomains
        .map((item) => {
          const name = (item.label || '').trim();
          return name ? `${name}${String(item.value || '')}` : '';
        })
        .filter(Boolean)
        .join('，')
    : '';
  // 去掉句末句号再统一拼接，避免片段自带句号叠成「。。」；空白片段不拼前缀避免产生空「亮点总结：」
  const trimEndDot = (s: string) => s.trim().replace(/。+$/u, '');
  const strengthRaw = report.lifeDimensionHighlights ? report.lifeDimensionHighlights.strength : '';
  const cautionRaw = report.lifeDimensionHighlights ? report.lifeDimensionHighlights.caution : '';
  const strengthText = strengthRaw ? trimEndDot(strengthRaw) : '';
  const cautionText = cautionRaw ? trimEndDot(cautionRaw) : '';

  return [
    buildSummaryLine(report.profile.genderLabel, pillars),
    lifeDimensions ? `人生五维：${lifeDimensions}` : '',
    tenGodDomains ? `十神五域：${tenGodDomains}` : '',
    elements ? `五行能量：${elements}` : '',
    strengthText ? `亮点总结：${strengthText}` : '',
    cautionText ? `留意提醒：${cautionText}` : '',
  ]
    .filter(Boolean)
    .join('；');
}

const COMPAT_WELCOME_MESSAGE =
  '你好，我是你的命理顾问。你和 TA 的四柱与关系特点我已了解，可以直接问我关于你们相处的问题。';

function initialMessages(compatMode: boolean): Msg[] {
  return [{ id: 'm0', role: 'assistant', content: compatMode ? COMPAT_WELCOME_MESSAGE : WELCOME_MESSAGE, status: 'complete' }];
}

export function AICoPilotConversation({
  report,
  sessionKey,
  focusDecadeName,
  focusYear,
  focusModule,
  queuedQuestion,
  onQueuedQuestionHandled,
  externalDraft,
  onExternalDraftHandled,
  onExternalDraftSent,
  onSendingChange,
  className,
  compatConfig = null,
}: {
  report: DestinyReport | null;
  sessionKey: string;
  compatConfig?: CompatibilityCopilotConfig | null;
  focusDecadeName?: string;
  focusYear?: number;
  focusModule?: 'personality' | 'career' | 'love' | 'wealth' | 'health';
  queuedQuestion?: QueuedQuestion | null;
  onQueuedQuestionHandled?: (id: number) => void;
  externalDraft?: ExternalDraft | null;
  onExternalDraftHandled?: (id: string) => void;
  /** 外部预填草稿内容发送成功后触发的通知回调 */
  onExternalDraftSent?: (id: string) => void;
  onSendingChange?: (sending: boolean) => void;
  className?: string;
}) {
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 绑定 sessionKey 的状态结构：避免切换会话时旧 messages 被写进新 key（React 派生状态模式）
  const compatMode = compatConfig !== null;
  const [msgState, setMsgState] = useState<{ key: string; list: Msg[] }>(() => ({
    key: sessionKey,
    list: readCopilotMemory(sessionKey) || initialMessages(compatMode),
  }));
  const messages: Msg[] = msgState.key === sessionKey ? msgState.list : readCopilotMemory(sessionKey) || initialMessages(compatMode);
  const setMessages = (updater: Msg[] | ((prev: Msg[]) => Msg[])) => {
    setMsgState((prev) => {
      const base = prev.key === sessionKey ? prev.list : messages;
      const next = typeof updater === 'function' ? (updater as (p: Msg[]) => Msg[])(base) : updater;
      writeCopilotMemory(sessionKey, next);
      return { key: sessionKey, list: next };
    });
  };
  const sendingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const streamedAnswerRef = useRef('');
  const messagesRef = useRef<Msg[]>(messages);
  const listRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<NodeJS.Timeout | null>(null);
  // 记录本次外部预填草稿的 id 与文本
  const externalDraftRef = useRef<{ id: string; text: string } | null>(null);
  const externalDraftSentRef = useRef<string | null>(null);
  // 防止 queuedQuestion effect 重复触发（React 18 StrictMode 会导致 effect 执行两次）
  const queuedQuestionSentRef = useRef<number | null>(null);
  // 跟踪上一次的 sessionKey，仅在真正切换时才重置会话
  const prevSessionKeyRef = useRef(sessionKey);

  const canSend = input.trim().length > 0;
  // 合盘模式不读取个人报告结构（合盘报告无 report.pillars/elements）
  // 发送时始终读取最新 compatConfig（切换视角/关心标签后下一轮请求立即生效）
  const compatConfigRef = useRef<CompatibilityCopilotConfig | null>(compatConfig);
  compatConfigRef.current = compatConfig;

  useEffect(() => {
    sendingRef.current = sending;
    onSendingChange?.(sending);
  }, [onSendingChange, sending]);



  useEffect(() => {
    // 仅在 sessionKey 真正变化时才重置会话（避免 report 引用变化触发误重置）
    if (prevSessionKeyRef.current === sessionKey) return;
    prevSessionKeyRef.current = sessionKey;
    setInput('');
    setError(null);
    setSending(false);
    sendingRef.current = false;
  }, [sessionKey]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const scrollToBottom = () => {
    queueMicrotask(() =>
      listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
    );
  };

  // 打字机效果
  const startTypingEffect = (msgId: string, fullContent: string) => {
    let charIndex = 0;
    const typeNextChar = () => {
      if (charIndex < fullContent.length) {
        charIndex++;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId
              ? { ...m, displayedContent: fullContent.slice(0, charIndex), status: 'typing' }
              : m
          )
        );
        scrollToBottom();
        typingTimerRef.current = setTimeout(typeNextChar, 25); // 25ms/字符
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId ? { ...m, displayedContent: fullContent, status: 'complete' } : m
          )
        );
        scrollToBottom();
      }
    };
    typeNextChar();
  };

  // 跳过打字机动画
  const skipTyping = (msgId: string) => {
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId ? { ...m, displayedContent: m.content, status: 'complete' } : m
      )
    );
  };

  const sendQuestion = async (rawQuestion?: string, explicitFocus?: CopilotFocus) => {
    const q = (rawQuestion ?? input).trim().slice(0, 1000);
    if (!q || sendingRef.current) return;

    // 判定本次发送是否源自外部预填草稿
    const fromExternalDraft = externalDraftRef.current !== null && q === externalDraftRef.current.text;

    setError(null);
    setInput('');
    setSending(true);
    sendingRef.current = true;

    const userMsg: Msg = { id: `u-${Date.now()}`, role: 'user', content: q, status: 'complete' };
    const thinkingMsg: Msg = {
      id: `a-${Date.now()}`,
      role: 'assistant',
      content: '',
      status: 'thinking',
    };
    const nextMessages = [...messagesRef.current, userMsg, thinkingMsg];
    setMessages(nextMessages);
    scrollToBottom();

    try {
      // 历史只带已完成的对话（最近 10 轮 = 20 条），不带刚发出的本轮问题与空的 thinking 占位；
      // 提问与回答成对保留，失败或被停止且无内容的轮次整对剔除
      const turns = messagesRef.current.filter((m) => m.id !== 'm0');
      const isDone = (m?: Msg) => Boolean(m && (m.status === 'complete' || !m.status) && m.content.trim());
      const priorTurns = turns
        .filter((m, i) => isDone(m) && (m.role === 'assistant' || (turns[i + 1]?.role === 'assistant' && isDone(turns[i + 1]))))
        .slice(-20)
        .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));

      const birthSource = report?.baziBasis?.originalInput;
      const birthParams = birthSource
        ? {
            name: birthSource.name,
            gender: birthSource.gender,
            calendarType: birthSource.calendarType,
            birthDate: birthSource.birthDate,
            birthTime: birthSource.birthTime,
            location: birthSource.location,
          }
        : {};

      const focus = explicitFocus ?? {
        ...(focusDecadeName ? { decadeName: focusDecadeName } : {}),
        ...(focusYear ? { year: focusYear } : {}),
        ...(focusModule ? { module: focusModule } : {}),
      };

      const activeCompat = compatConfigRef.current;
      const requestBody = activeCompat
        ? {
            discipline: 'bazi-compatibility',
            self: activeCompat.selfBirth,
            partner: activeCompat.partnerBirth,
            relationType: activeCompat.relationType,
            focusTags: activeCompat.focusTags,
            question: q,
            history: priorTurns,
          }
        : {
            discipline: 'bazi',
            ...birthParams,
            question: q,
            history: priorTurns,
            ...(focus.decadeName ? { focusDecadeName: focus.decadeName } : {}),
            ...(focus.year ? { focusYear: focus.year } : {}),
            ...(focus.module ? { focusModule: focus.module } : {}),
          };

      const controller = new AbortController();
      abortRef.current = controller;
      const response = await authFetch('/api/destiny/copilot', {
        method: 'POST',
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      if (!response.ok) {
        const json = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(json?.error || '追问失败，请稍后重试');
      }

      let streamedAnswer = '';
      streamedAnswerRef.current = '';
      await consumeChatResponse(response, {
        onChunk: (chunk) => {
          streamedAnswer += chunk;
          streamedAnswerRef.current = streamedAnswer;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === thinkingMsg.id
                ? {
                    ...m,
                    content: streamedAnswer,
                    displayedContent: streamedAnswer,
                    status: 'typing',
                  }
                : m
            )
          );
          scrollToBottom();
        },
      });

      setMessages((prev) =>
        prev.map((m) =>
          m.id === thinkingMsg.id
            ? {
                ...m,
                content: streamedAnswer || '本次追问没有返回内容，请稍后重试。',
                displayedContent: streamedAnswer || '本次追问没有返回内容，请稍后重试。',
                status: streamedAnswer ? 'complete' : 'failed',
              }
            : m
        )
      );

      // 外部预填草稿发送成功：触发通知回调
      if (fromExternalDraft && externalDraftRef.current && externalDraftSentRef.current !== externalDraftRef.current.id) {
        externalDraftSentRef.current = externalDraftRef.current.id;
        onExternalDraftSent?.(externalDraftRef.current.id);
        externalDraftRef.current = null;
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        // 用户主动停止：保留已生成文字并结束本轮，不覆盖成失败文案
        const partial = streamedAnswerRef.current.trim();
        setMessages((prev) => prev.map((m) =>
          m.id === thinkingMsg.id
            ? { ...m, content: partial, displayedContent: partial, status: 'complete' }
            : m
        ));
        if (!partial) setMessages((prev) => prev.filter((m) => m.id !== thinkingMsg.id));
        return;
      }
      const message = err instanceof Error ? err.message : '追问失败，请稍后重试';
      setError(message);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === thinkingMsg.id
            ? {
                ...m,
                content: `本次追问暂时失败：${message}`,
                displayedContent: `本次追问暂时失败：${message}`,
                status: 'failed',
              }
            : m
        )
      );
    } finally {
      if (abortRef.current) abortRef.current = null;
      setSending(false);
      sendingRef.current = false;
      scrollToBottom();
    }
  };

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (typingTimerRef.current) {
        clearTimeout(typingTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!queuedQuestion) return;
    // 防止 React 18 StrictMode 重复触发同一问题的发送
    if (queuedQuestionSentRef.current === queuedQuestion.id) return;
    queuedQuestionSentRef.current = queuedQuestion.id;
    void sendQuestion(queuedQuestion.text, queuedQuestion.focus);
    onQueuedQuestionHandled?.(queuedQuestion.id);
    // sessionKey 变化会重置会话后再消费新的快捷问题
  }, [queuedQuestion?.id, sessionKey]);

  // 外部预填：只 setInput，绝不自动触发发送
  // 预填仅入输入框，不自动发送；发送成功由 onExternalDraftSent 回调
  useEffect(() => {
    if (!externalDraft) return;
    externalDraftRef.current = { id: externalDraft.id, text: externalDraft.text };
    setInput((current) => (current.trim() ? current : externalDraft.text));
    onExternalDraftHandled?.(externalDraft.id);

  }, [externalDraft?.id, sessionKey]);

  return (
    <div className={cn('flex min-h-0 flex-col bg-white dark:bg-slate-950', className)}>
      <div
        ref={listRef}
        className="custom-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto bg-white px-3 py-3 sm:px-4 sm:py-4 dark:bg-slate-950"
      >
        {messages.map((m) => {
          const isUser = m.role === 'user';
          const isThinking = m.status === 'thinking';
          const isTyping = m.status === 'typing';
          const displayContent = m.displayedContent ?? m.content;

          return (
            <div
              key={m.id}
              className={cn('max-w-[92%] rounded-2xl border shadow-sm', {
                'ml-auto border-[#4969E9]/25 bg-[#eef2ff] dark:border-[#4969E9]/30 dark:bg-[#1e2a55]': isUser,
                'mr-auto border-slate-200/80 bg-slate-50 dark:border-white/10 dark:bg-slate-900': !isUser,
              })}
            >
              {isThinking ? (
                <ThinkingParticles />
              ) : (
                <div className="p-2.5 sm:p-3 text-[13px] sm:text-sm leading-relaxed text-slate-700">
                  <pre className="whitespace-pre-wrap break-words font-sans">{displayContent}</pre>
                  {isTyping && (
                    <button
                      type="button"
                      onClick={() => skipTyping(m.id)}
                      className="mt-2 text-[11px] sm:text-xs text-slate-400 hover:text-slate-600 underline"
                    >
                      立即显示全部
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="shrink-0 border-t border-slate-200/60 bg-white p-3 sm:p-4 dark:border-white/10 dark:bg-slate-950">
        <p className="mb-2 text-[11px] text-day-muted dark:text-night-faint">对话仅保留在当前页面 · 每次提问按账号额度计费</p>
        {error ? (
          <div className="mb-2 text-[11px] sm:text-xs leading-relaxed text-red-500 break-words">{error}</div>
        ) : null}
        {compatConfig && compatConfig.focusTags.length >= 1 ? (
          <div className="mb-2">
            <div className="mb-1.5 text-[11px] font-medium text-muted-foreground sm:text-xs">当前关心（点击追问）</div>
            <div className="flex flex-wrap gap-2">
              {compatConfig.focusTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  data-testid="compat-focus-prefill-chip"
                  disabled={sending}
                  onClick={() =>
                    void sendQuestion(
                      buildCompatFocusQuestion(tag, RELATION_LABEL[compatConfig.relationType])
                    )
                  }
                  className="h-11 min-h-11 rounded-full border border-border bg-muted/50 px-3 text-xs font-semibold text-foreground transition-colors hover:bg-accent disabled:opacity-50"
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {/* 单行 flex：输入与发送同属一个圆角容器，避免 absolute 在侧栏里错位 */}
        <div
          className={cn(
            'flex items-end gap-2 rounded-2xl border border-slate-200/80 bg-slate-50 p-2 pl-3 dark:border-white/10 dark:bg-slate-900',
            'focus-within:border-[#5D7CFA]/40 focus-within:ring-2 focus-within:ring-[#5D7CFA]/15'
          )}
        >
          <Textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="输入你的追问…（Enter 发送，Shift+Enter 换行）"
            rows={3}
            className={cn(
              'block min-h-[56px] sm:min-h-[72px] max-h-[140px] min-w-0 flex-1 resize-none',
              'border-0 bg-transparent py-2 pr-1 shadow-none',
              'focus-visible:ring-0 focus-visible:ring-offset-0'
            )}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendQuestion();
              }
            }}
          />
          {sending ? (
            <button
              type="button"
              aria-label="停止生成"
              onClick={() => abortRef.current?.abort()}
              className="mb-1 inline-flex min-h-11 h-11 shrink-0 items-center gap-1.5 rounded-full border border-slate-300 bg-slate-100 px-4 text-sm font-semibold text-slate-800 hover:bg-slate-200 dark:border-white/20 dark:bg-white/10 dark:text-white"
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden />
              <span>停止生成</span>
            </button>
          ) : (
            <Button
              type="button"
              onClick={() => void sendQuestion()}
              disabled={!canSend}
              className={cn(
                'mb-1 h-11 min-h-11 shrink-0 rounded-full px-4',
                'bg-gradient-to-r from-[#4969E9] to-[#7B8FFF] text-sm font-bold text-white',
                'shadow-[0_6px_16px_rgba(93,124,250,0.28)]',
                'hover:brightness-[1.03] active:scale-[0.98] disabled:opacity-50'
              )}
            >
              发送
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
