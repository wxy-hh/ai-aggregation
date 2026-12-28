'use client';

/**
 * 比较输入区 — 空态时居中（740px），发消息后固定在工作区底部
 *
 * 空态下收起顶部冗余模型 Chip 行（模型由左上角引擎槽统一管理），保持三态视觉一致；
 * 已开始对比后在底部保留紧凑模型焦点条，方便观察当前聚焦槽位。
 */

import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Loader2, X, Layers } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Textarea } from '@/components/ui/textarea';
import { ModelSelector } from './model-selector';
import { ModelBrandIcon } from '../model-brand-icon';
import { toModelKey } from '@/types/comparison';
import { CHAT_MODEL_CATALOG, MIN_COMPARE_MODELS } from '@/lib/constants/chat-models';
import {
  useComparisonStore,
  useSelectedModels,
  useComparisonTurns,
} from '@/stores/comparison-store';
import { useConversationsStore } from '@/stores/conversations-store';
import { useChatStore } from '@/stores/chat-store';
import { KnowledgeScopeBar } from '../knowledge-scope-bar';
import { ReferenceBar } from '@/components/relay/reference-bar';
import { ReferenceSourcePreview } from '@/components/relay/reference-source-preview';
import { useRelayReceive } from '@/components/relay/use-relay-receive';
import { RELAY_COPY } from '@/lib/relay/copy';

const TEXTAREA_MAX_HEIGHT_DESKTOP = 220;
const TEXTAREA_MAX_HEIGHT_MOBILE = 144;

export interface ComparisonInputProps {
  /** 是否处于空态居中布局 */
  isEmptyCentered?: boolean;
}

export const ComparisonInput = memo(function ComparisonInput({
  isEmptyCentered = false,
}: ComparisonInputProps = {}) {
  const selectedModels = useSelectedModels();
  const turns = useComparisonTurns();
  const input = useComparisonStore((s) => s.input);
  const setInput = useComparisonStore((s) => s.setInput);
  const sendComparison = useComparisonStore((s) => s.sendComparison);
  const continueComparison = useComparisonStore((s) => s.continueComparison);
  const toggleModel = useComparisonStore((s) => s.toggleModel);
  const loadComparison = useComparisonStore((s) => s.loadComparison);

  const [isComposing, setIsComposing] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 跨模态接力：对比模式共享输入区接收（引用只在底部共享输入区，不复制到每个回答面板）
  const relay = useRelayReceive('chat');
  const [relayPreviewOpen, setRelayPreviewOpen] = useState(false);
  const relayBundleText = relay.bundle?.items[0]?.snapshotText ?? '';
  const knowledgeScope = useChatStore((s) => s.knowledgeScope);
  const pendingScopeConfirmation = useChatStore((s) => s.pendingScopeConfirmation);
  const confirmationInFlight = useChatStore((s) => s.confirmationInFlight);
  const respondScopeConfirmation = useChatStore((s) => s.respondScopeConfirmation);
  const setKnowledgeScope = useChatStore((s) => s.setKnowledgeScope);
  const setSkipKnowledgeThisTurn = useChatStore((s) => s.setSkipKnowledgeThisTurn);
  const skipKnowledgeThisTurn = useChatStore((s) => s.skipKnowledgeThisTurn);

  // H6 落点固定：接力到达时若 activeComparisonId 为 null 但存在对比会话，恢复最近一个为落点
  useEffect(() => {
    if (!relay.initialized || !relay.bundle) return;
    if (useComparisonStore.getState().activeComparisonId) return;
    const latestCompare = useConversationsStore
      .getState()
      .conversations.find((c) => c.mode === 'compare');
    if (latestCompare) loadComparison(latestCompare.id);
  }, [relay.initialized, relay.bundle?.id, loadComparison]);

  // 到达且有文本快照且当前输入为空时直接预填，不自动发送
  useEffect(() => {
    if (!relay.initialized || !relay.bundle) return;
    if (relayBundleText && !input.trim()) {
      setInput(relayBundleText);
      relay.setDraft(relayBundleText);
    }
  }, [relay.initialized, relay.bundle?.id]);

  // 同步文本域高度（无 height transition，保持瞬时跟手）
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const maxH =
      typeof window !== 'undefined' && window.innerWidth < 640
        ? TEXTAREA_MAX_HEIGHT_MOBILE
        : TEXTAREA_MAX_HEIGHT_DESKTOP;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, maxH)}px`;
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden';
  }, [input]);

  const hasTurns = turns.length > 0;
  const isStreaming = turns.some((t) => Object.values(t.runs).some((r) => r.status === 'streaming'));
  const canSend = input.trim().length > 0 && selectedModels.length >= MIN_COMPARE_MODELS && !isStreaming;

  // 当前轮焦点（用于对话态 chip 高亮）
  const lastTurn = turns[turns.length - 1];
  const focusKeys = lastTurn
    ? new Set([lastTurn.focusSlots.left, lastTurn.focusSlots.right])
    : new Set<string>();

  const handleSend = async () => {
    if (!canSend) return;
    const derivation = relay.prepareExecution();
    const result = hasTurns
      ? await continueComparison(input, derivation)
      : await sendComparison(input, derivation);
    if (result === 'sent') {
      relay.commitExecution();
    }
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !isComposing) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className={cn('mx-auto w-full', isEmptyCentered ? 'max-w-[740px]' : 'max-w-4xl')}>
      {/* 对话态下保留已选模型焦点条，空态时隐藏以对齐统一极简骨架 */}
      {!isEmptyCentered && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1">
          {selectedModels.map((m) => {
            const key = toModelKey(m.provider, m.model);
            const focused = focusKeys.has(key);
            return (
              <span
                key={key}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                  focused
                    ? 'border-blue-400/60 bg-blue-50/70 text-blue-700 dark:border-blue-500/40 dark:bg-blue-500/15 dark:text-blue-300'
                    : 'border-white/60 bg-white/50 text-slate-600 dark:border-white/10 dark:bg-slate-800/50 dark:text-slate-300'
                )}
              >
                <ModelBrandIcon provider={m.provider} modelName={m.label} size={14} />
                {m.label}
                <button
                  type="button"
                  onClick={() => {
                    const item = CHAT_MODEL_CATALOG.find(
                      (c) => toModelKey(c.provider, c.model) === key
                    );
                    if (item) toggleModel(item);
                  }}
                  className="ml-0.5 rounded-full p-0.5 hover:bg-slate-200/70 dark:hover:bg-slate-700/70"
                  aria-label={`移除 ${m.label}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            );
          })}
          <ModelSelector variant="add" />
        </div>
      )}

      {/* 接力引用条：对比模式下位于共享输入区上方（REQ-007） */}
      {relay.replaceCandidate ? (
        <div className="mb-2 px-1">
          <ReferenceBar
            bundle={relay.replaceCandidate.incoming}
            isReplaceCandidate
            onConfirmReplace={relay.confirmReplace}
            onCancelReplace={relay.cancelReplace}
            onRemove={relay.remove}
          />
        </div>
      ) : relay.bundle ? (
        <div className="mb-2 px-1">
          <ReferenceBar
            bundle={relay.bundle}
            onRemove={relay.remove}
            onViewSource={() => setRelayPreviewOpen(true)}
            showFill={Boolean(relayBundleText) && input.trim() !== relayBundleText}
            onFill={() => {
              setInput(relayBundleText);
              relay.setDraft(relayBundleText);
            }}
          />
        </div>
      ) : relay.isInvalid ? (
        <p className="mb-2 px-1 text-xs text-amber-600 dark:text-amber-400">
          {RELAY_COPY.referenceBar.invalid}
        </p>
      ) : null}

      {/* 对比模式知识范围提示：不使用已选资料，切回后保留当前选择（工单 15 / ADR-0105） */}
      <KnowledgeScopeBar
        mode="compare"
        knowledgeScope={knowledgeScope}
        skipKnowledgeThisTurn={skipKnowledgeThisTurn}
        pendingConfirmation={pendingScopeConfirmation}
        confirmationInFlight={confirmationInFlight}
        onToggleSkip={() => setSkipKnowledgeThisTurn(!skipKnowledgeThisTurn)}
        onResetAuto={() => setKnowledgeScope(null)}
        onRespondConfirmation={(optionId) => {
          void respondScopeConfirmation(optionId);
        }}
      />

      {/* 统一液态磨玻璃输入坞：与单聊/Agent 共用一致的双层布局（上层输入区 + 下层状态与发送主钮） */}
      <div
        className={cn(
          'chat-composer-box flex flex-col px-3.5 pt-3 pb-2.5',
          isStreaming && 'is-streaming'
        )}
      >
        <span className="composer-top-highlight" aria-hidden="true" />
        <Textarea
          ref={textareaRef}
          rows={isEmptyCentered ? 2 : 1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={() => setIsComposing(false)}
          placeholder={
            hasTurns
              ? '继续追问，各模型将基于各自上下文作答…'
              : '输入一个问题，同时发给已选的多个模型横向对比…'
          }
          title="Enter 发送，Shift + Enter 换行"
          className={cn(
            'custom-scrollbar w-full resize-none border-0 bg-transparent px-0.5 py-0.5 text-[14.5px] leading-[1.58] text-slate-900 shadow-none outline-none caret-[#4a72f5] placeholder:text-slate-400 focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 dark:text-slate-100 dark:caret-[#7d98ff]',
            isEmptyCentered
              ? 'min-h-[50px] max-h-[144px] sm:max-h-[220px]'
              : 'min-h-[40px] max-h-[144px] sm:max-h-[220px]'
          )}
        />

        <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-900/[0.06] pt-2 dark:border-white/[0.08]">
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <Layers className="h-3.5 w-3.5 shrink-0 text-[#4a72f5] dark:text-[#7d98ff]" />
            <span>
              同时发给 <strong className="font-semibold text-slate-700 dark:text-slate-200">{selectedModels.length}</strong> 个模型
            </span>
            {selectedModels.length < MIN_COMPARE_MODELS && (
              <span className="text-amber-500">（至少选 {MIN_COMPARE_MODELS} 个）</span>
            )}
          </div>

          <button
            type="button"
            onClick={handleSend}
            disabled={!canSend}
            aria-label="同时发送"
            title="同时发送（Enter）"
            className="chat-send-btn relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-0 select-none after:absolute after:-inset-1 after:content-['']"
          >
            {isStreaming ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.3"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="12" y1="19" x2="12" y2="5" />
                <polyline points="5 12 12 5 19 12" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {/* 接力来源只读预览 */}
      <ReferenceSourcePreview
        open={relayPreviewOpen}
        onOpenChange={setRelayPreviewOpen}
        item={relay.bundle?.items[0] ?? null}
      />
    </div>
  );
});
