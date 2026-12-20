'use client';

/**
 * 多模型比较对话 — 运行时编排 store
 *
 * 职责：
 * - 管理比较模式状态（已选模型、轮次、焦点槽位）
 * - 复用 /api/chat，为每个模型发起独立并发 SSE 请求（独立 AbortController、独立流式状态）
 * - 分支隔离：每个模型维护自己的 branchMessages，绝不串上下文
 * - 故障局部化：单模型慢/失败/停止不阻塞其它模型
 * - 持久化镜像：turns 同步到 conversations-store（localStorage），刷新可恢复
 *
 * 单一写入方约定：活动会话期间以本 store 的 turns 为权威；
 * conversations-store.turns 仅作持久化镜像，在流中 1s 节流落盘，并在流式完成/失败/停止时终局兜底同步。
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { useShallow } from 'zustand/react/shallow';
import type {
  ComparisonMode,
  SelectedModel,
  ComparisonTurn,
  ModelRun,
  ModelCatalogItem,
} from '@/types/comparison';
import { toModelKey } from '@/types/comparison';
import {
  buildBatchReserveRequestBody,
  buildChatRequestBody,
} from '@/lib/chat/request-projection';
import {
  CHAT_MODEL_CATALOG,
  DEFAULT_COMPARE_MODEL_KEYS,
  MIN_COMPARE_MODELS,
  MAX_COMPARE_MODELS,
} from '@/lib/constants/chat-models';
import { streamChatResponse } from '@/lib/utils/chat-stream';
import { authFetch } from '@/lib/api/client';
import { useConversationsStore } from './conversations-store';
import { useHistoryStore } from './history-store';
import { createComparisonHistoryItem } from '@/lib/utils/history-helpers';
import { checkAndWarnLowBalance } from '@/lib/billing/balance-warning';
import type { ChatHistoryItem } from '@/types/history';
import type { DerivationMetadata } from '@repo/shared';

// ==================== 模块级非响应式状态 ====================

/** 单个并行对比会话的后台运行期状态（与当前前台视图解耦） */
interface ComparisonSessionRuntime {
  comparisonId: string;
  turns: ComparisonTurn[];
  selectedModels: SelectedModel[];
  abortControllers: Map<string, AbortController>;
  lastPersistAt: number;
  activeRunCount: number;
}

/** 正在运行或挂起的并行对比会话池：comparisonId -> ComparisonSessionRuntime */
const activeComparisonRuntimes = new Map<string, ComparisonSessionRuntime>();

// 内容刷新节流：`${comparisonId}|${turnId}|${modelKey}` -> { content, raf }，按会话与模型隔离每帧合帧
const contentFlushState = new Map<string, { content: string; raf: number | null }>();

// ==================== 工具函数 ====================

// 由默认 modelKey 组合构造已选模型列表
function defaultSelected(): SelectedModel[] {
  const result: SelectedModel[] = [];
  for (const key of DEFAULT_COMPARE_MODEL_KEYS) {
    const item = CHAT_MODEL_CATALOG.find((c) => toModelKey(c.provider, c.model) === key);
    if (item) {
      result.push({
        provider: item.provider,
        model: item.model,
        providerLabel: item.providerLabel,
        label: `${item.providerLabel} · ${item.label}`,
      });
    }
  }
  return result;
}

// 确保返回指定对比会话的运行时条目，已有时更新最新回合与已选模型快照
function ensureComparisonRuntime(
  comparisonId: string,
  turns: ComparisonTurn[],
  selectedModels: SelectedModel[]
): ComparisonSessionRuntime {
  const existing = activeComparisonRuntimes.get(comparisonId);
  if (existing) {
    existing.turns = turns;
    existing.selectedModels = selectedModels;
    return existing;
  }
  const created: ComparisonSessionRuntime = {
    comparisonId,
    turns,
    selectedModels,
    abortControllers: new Map(),
    lastPersistAt: 0,
    activeRunCount: 0,
  };
  activeComparisonRuntimes.set(comparisonId, created);
  return created;
}

// 同步当前存在在途模型请求的对比会话 ID 列表供侧边栏指示器订阅
function syncRunningComparisonIds() {
  useComparisonStore.setState({
    runningComparisonIds: Array.from(activeComparisonRuntimes.keys()),
  });
}

// 读取指定对比会话当前最新回合列表：处于前台时优先读 store 视图，否则读后台运行时
function getSessionTurns(comparisonId: string): ComparisonTurn[] {
  const state = useComparisonStore.getState();
  if (state.activeComparisonId === comparisonId) {
    return state.turns;
  }
  const runtime = activeComparisonRuntimes.get(comparisonId);
  return runtime ? runtime.turns : [];
}

// 把 rAF 队列里暂存的正文合入对应回合（clear=true 时取消待执行帧并移除缓存条目）
function mergeBufferedContentIntoTurns(
  comparisonId: string,
  baseTurns: ComparisonTurn[],
  clear: boolean
): ComparisonTurn[] {
  const prefix = `${comparisonId}|`;
  return baseTurns.map((turn) => {
    const buffered = new Map<string, string>();
    for (const [key, run] of Object.entries(turn.runs)) {
      const flushKey = `${prefix}${turn.id}|${key}`;
      const entry = contentFlushState.get(flushKey);
      if (entry && entry.content !== run.content) {
        buffered.set(key, entry.content);
      }
      if (clear && entry) {
        if (typeof entry.raf === 'number') {
          cancelAnimationFrame(entry.raf);
        }
        contentFlushState.delete(flushKey);
      }
    }
    if (buffered.size === 0) return turn;

    const runs: ComparisonTurn['runs'] = {};
    for (const [key, run] of Object.entries(turn.runs)) {
      const content = buffered.get(key);
      runs[key] = content !== undefined ? { ...run, content } : run;
    }
    return { ...turn, runs };
  });
}

// 按指定对比会话更新某轮某模型的运行状态（同步后台运行时与激活前台）
function updateRunForSession(
  comparisonId: string,
  turnId: string,
  modelKey: string,
  updater: (run: ModelRun) => ModelRun
) {
  const mapTurns = (turns: ComparisonTurn[]) =>
    turns.map((t) =>
      t.id === turnId && t.runs[modelKey]
        ? { ...t, runs: { ...t.runs, [modelKey]: updater(t.runs[modelKey]) } }
        : t
    );

  const runtime = activeComparisonRuntimes.get(comparisonId);
  if (runtime) {
    runtime.turns = mapTurns(runtime.turns);
  }
  if (useComparisonStore.getState().activeComparisonId === comparisonId) {
    useComparisonStore.setState((state) => ({ turns: mapTurns(state.turns) }));
  }
}

// 节流：调度指定对比会话内某模型内容刷新（每帧最多一次）
function scheduleContentFlush(
  comparisonId: string,
  turnId: string,
  modelKey: string,
  content: string
) {
  const key = `${comparisonId}|${turnId}|${modelKey}`;
  let entry = contentFlushState.get(key);
  if (!entry) {
    entry = { content, raf: null };
    contentFlushState.set(key, entry);
  }
  entry.content = content;
  if (entry.raf !== null) return;
  entry.raf = requestAnimationFrame(() => {
    entry!.raf = null;
    if (!activeComparisonRuntimes.has(comparisonId)) return;
    updateRunForSession(comparisonId, turnId, modelKey, (r) => ({ ...r, content: entry!.content }));
  });
}

// 清理指定对比会话内某模型的节流状态（完成/失败/停止时调用，并取消未执行的帧）
function clearContentFlush(comparisonId: string, turnId: string, modelKey: string) {
  const key = `${comparisonId}|${turnId}|${modelKey}`;
  const entry = contentFlushState.get(key);
  if (entry?.raf !== null && entry?.raf !== undefined) {
    cancelAnimationFrame(entry.raf);
  }
  contentFlushState.delete(key);
}

// 清洗上一页面生命周期残留的死状态：streaming/queued 的 controller 已随页面销毁，
// 不清洗会显示永久「生成中/等待发送」且停止按钮空操作（stale 死卡）。
// 内容保留，状态归为 stopped（语义：中断而非出错，UI 自带重试入口）。
function sanitizeLoadedTurns(turns: ComparisonTurn[]): { turns: ComparisonTurn[]; cleaned: boolean } {
  let cleaned = false;
  const next = turns.map((turn) => {
    let turnDirty = false;
    const runs: ComparisonTurn['runs'] = {};
    for (const [key, run] of Object.entries(turn.runs)) {
      if (run.status === 'streaming' || run.status === 'queued') {
        runs[key] = { ...run, status: 'stopped' };
        turnDirty = true;
      } else {
        runs[key] = run;
      }
    }
    if (turnDirty) {
      cleaned = true;
      return { ...turn, runs };
    }
    return turn;
  });
  return { turns: cleaned ? next : turns, cleaned };
}

/** 重置所有在途对比会话的流中落盘节流（供单元测试使用） */
export function resetStreamPersistThrottle(): void {
  for (const runtime of activeComparisonRuntimes.values()) {
    runtime.lastPersistAt = 0;
  }
}

// 流中节流落盘：按对比会话独立 1s 窗口，在后台切走期间仍持续把最新正文写回 conversations-store
function throttledStreamPersistForSession(comparisonId: string) {
  const runtime = activeComparisonRuntimes.get(comparisonId);
  if (!runtime) return;
  const now = Date.now();
  if (now - runtime.lastPersistAt < 1000) return;
  runtime.lastPersistAt = now;
  const patched = mergeBufferedContentIntoTurns(comparisonId, getSessionTurns(comparisonId), false);
  useConversationsStore.getState().updateComparisonTurns(comparisonId, patched);
}

// 把指定对比会话 turns 镜像到 conversations-store（持久化）
function syncTurnsToConversation(comparisonId: string) {
  const turns = getSessionTurns(comparisonId);
  useConversationsStore.getState().updateComparisonTurns(comparisonId, turns);
}

// 按指定对比会话记录历史（addItem 按 id 去重覆盖，等同 upsert）
// derivation：接力派生元数据（REQ-016），仅在发送成功路径透传
function recordHistoryForSession(comparisonId: string, derivation?: DerivationMetadata) {
  const conv = useConversationsStore
    .getState()
    .conversations.find((c) => c.id === comparisonId);
  if (!conv || conv.mode !== 'compare') return;
  const runtime = activeComparisonRuntimes.get(comparisonId);
  const state = useComparisonStore.getState();
  const turns =
    runtime?.turns ??
    (state.activeComparisonId === comparisonId ? state.turns : (conv.turns ?? []));
  if (turns.length === 0) return;
  const selectedModels =
    runtime?.selectedModels ?? conv.selectedModels ?? state.selectedModels;
  const now = new Date().toISOString();
  const item = {
    id: comparisonId,
    ...createComparisonHistoryItem(comparisonId, turns, selectedModels),
    ...(derivation ?? {}),
    createdAt: now,
    updatedAt: now,
  } as ChatHistoryItem;
  useHistoryStore.getState().addItem(item);
}

// ==================== 核心：单模型流式运行（故障局部化） ====================

async function runModel(
  comparisonId: string,
  turnId: string,
  model: SelectedModel,
  prompt: string,
  appendToBranch: boolean,
  billingReservation?: { requestId: string; reservationId: string }
): Promise<void> {
  const runtime = activeComparisonRuntimes.get(comparisonId);
  if (!runtime) return;

  const modelKey = toModelKey(model.provider, model.model);
  const controller = new AbortController();
  runtime.abortControllers.set(modelKey, controller);
  runtime.activeRunCount += 1;
  syncRunningComparisonIds();
  const startedAt = Date.now();

  // 1) 置为 streaming，并把本轮 user prompt 写入该模型自己的分支
  updateRunForSession(comparisonId, turnId, modelKey, (run) => ({
    ...run,
    status: 'streaming',
    startedAt,
    completedAt: undefined,
    error: undefined,
    truncationWarning: undefined,
    usage: undefined,
    content: '',
    branchMessages: appendToBranch
      ? [...run.branchMessages, { role: 'user', content: prompt }]
      : [{ role: 'user', content: prompt }],
  }));

  let accumulated = '';

  try {
    // 读取更新后的分支作为请求上下文（分支隔离：只发该模型自己的上下文）
    const branch =
      getSessionTurns(comparisonId).find((t) => t.id === turnId)?.runs[modelKey]?.branchMessages ?? [];

    // fetch → !ok 抛错 → SSE 消费已抽离（streamChatResponse，评审 C4），
    // 本 store 只保留 RAF 节流与 stopped/failed 语义映射；请求体经唯一投影出口组装
    await streamChatResponse(
      {
        body: buildChatRequestBody({
          mode: 'compare',
          messages: branch,
          provider: model.provider,
          model: model.model,
          thinking: false,
          agentMode: false,
          requestId: billingReservation?.requestId,
          reservationId: billingReservation?.reservationId,
        }),
        signal: controller.signal,
      },
      {
        onChunk: (accumulatedText) => {
          accumulated = accumulatedText;
          scheduleContentFlush(comparisonId, turnId, modelKey, accumulatedText);
          throttledStreamPersistForSession(comparisonId); // 按会话 1s 节流落盘：切走后后台仍持续更新
        },
        onWarning: (warning) => {
          updateRunForSession(comparisonId, turnId, modelKey, (r) => ({
            ...r,
            truncationWarning: warning,
          }));
        },
        onDone: (usage) => {
          if (usage) {
            updateRunForSession(comparisonId, turnId, modelKey, (r) => ({ ...r, usage }));
          }
        },
      }
    );

    // 2) 完成：先取消未执行的节流帧，再写入最终内容与 assistant 分支
    clearContentFlush(comparisonId, turnId, modelKey);
    updateRunForSession(comparisonId, turnId, modelKey, (r) => ({
      ...r,
      status: 'completed',
      content: accumulated,
      completedAt: Date.now(),
      branchMessages: [...r.branchMessages, { role: 'assistant', content: accumulated }],
    }));
  } catch (err) {
    clearContentFlush(comparisonId, turnId, modelKey);
    if (err instanceof Error && err.name === 'AbortError') {
      // 用户主动停止：保留已生成内容，允许重试
      updateRunForSession(comparisonId, turnId, modelKey, (r) => ({
        ...r,
        status: 'stopped',
        content: accumulated,
        completedAt: Date.now(),
      }));
    } else {
      const message = err instanceof Error ? err.message : '未知错误';
      updateRunForSession(comparisonId, turnId, modelKey, (r) => ({
        ...r,
        status: 'failed',
        content: accumulated,
        completedAt: Date.now(),
        error: `${model.label} 暂时不可用：${message}，可重试该模型`,
      }));
    }
  } finally {
    if (runtime.abortControllers.get(modelKey) === controller) {
      runtime.abortControllers.delete(modelKey);
    }
    if (activeComparisonRuntimes.get(comparisonId) === runtime) {
      runtime.activeRunCount = Math.max(0, runtime.activeRunCount - 1);
      // 终局全量兜底落盘：流中虽有 1s 节流落盘，但终局（完成/失败/停止）仍需同步最终状态与使用量
      syncTurnsToConversation(comparisonId);
      if (runtime.activeRunCount === 0) {
        activeComparisonRuntimes.delete(comparisonId);
      }
      syncRunningComparisonIds();
    }
  }
}

async function reserveComparisonModels(
  prompt: string,
  models: SelectedModel[]
): Promise<Map<string, { requestId: string; reservationId: string }>> {
  const response = await authFetch('/api/chat/batch-reserve', {
    method: 'POST',
    body: JSON.stringify(buildBatchReserveRequestBody(prompt, models)),
  });
  const data = (await response.json().catch(() => ({}))) as {
    reservations?: Array<{
      provider: string;
      model: string;
      requestId: string;
      reservationId: string;
    }>;
    error?: string;
  };
  if (!response.ok) throw new Error(data.error || `额度预留失败: ${response.status}`);

  return new Map(
    (data.reservations ?? []).map((item) => [
      toModelKey(item.provider as SelectedModel['provider'], item.model),
      { requestId: item.requestId, reservationId: item.reservationId },
    ])
  );
}

// ==================== Store 接口 ====================

interface ComparisonState {
  // 状态
  mode: ComparisonMode;
  selectedModels: SelectedModel[];
  turns: ComparisonTurn[];
  activeComparisonId: string | null;
  /** 当前仍有模型在后台或前台流式输出中的对比会话 ID 列表 */
  runningComparisonIds: string[];
  input: string;
  error: Error | null;

  // 操作
  setMode: (mode: ComparisonMode) => void;
  toggleModel: (item: ModelCatalogItem) => void;
  setInput: (value: string) => void;
  sendComparison: (prompt?: string, derivation?: DerivationMetadata) => Promise<'sent' | 'skipped'>;
  continueComparison: (prompt?: string, derivation?: DerivationMetadata) => Promise<'sent' | 'skipped'>;
  stopModel: (modelKey: string) => void;
  /** 按对比会话 ID 精准中止并清理后台运行时（删除会话或整体停流时避免误杀其他会话） */
  abortComparison: (id: string) => void;
  retryModel: (turnId: string, modelKey: string) => Promise<void>;
  setFocus: (turnId: string, slot: 'left' | 'right', modelKey: string) => void;
  loadComparison: (id: string) => void;
  startNewComparison: () => void;
  reset: () => void;
}

// ==================== Store 实现 ====================

export const useComparisonStore = create<ComparisonState>()(
  persist(
    (set, get) => ({
      mode: 'compare',
      selectedModels: defaultSelected(),
      turns: [],
      activeComparisonId: null,
      runningComparisonIds: [],
      input: '',
      error: null,

      // 仅更新对比运行时自身的模式镜像；跨 store 的模式流转由
      // conversationOrchestrator.switchMode 统一编排，store 之间不互相调用
      setMode: (mode) => set({ mode }),

      setInput: (value) => set({ input: value }),

      toggleModel: (item) => {
        const { selectedModels, activeComparisonId } = get();
        const key = toModelKey(item.provider, item.model);
        const exists = selectedModels.some((m) => toModelKey(m.provider, m.model) === key);
        let next: SelectedModel[];
        if (exists) {
          next = selectedModels.filter((m) => toModelKey(m.provider, m.model) !== key);
        } else {
          if (selectedModels.length >= MAX_COMPARE_MODELS) return; // 达上限忽略
          next = [
            ...selectedModels,
            {
              provider: item.provider,
              model: item.model,
              providerLabel: item.providerLabel,
              label: `${item.providerLabel} · ${item.label}`,
            },
          ];
        }
        set({ selectedModels: next });
        // 同步到持久化会话与在途后台运行时：避免刷新/重挂后已选模型回退
        if (activeComparisonId) {
          const runtime = activeComparisonRuntimes.get(activeComparisonId);
          if (runtime) runtime.selectedModels = next;
          useConversationsStore.getState().updateComparisonSelectedModels(activeComparisonId, next);
        }
      },

      sendComparison: async (promptOverride, derivation) => {
        const { selectedModels, input } = get();
        const prompt = (promptOverride ?? input).trim();
        if (!prompt) return 'skipped';
        if (selectedModels.length < MIN_COMPARE_MODELS) {
          set({ error: new Error(`请至少选择 ${MIN_COMPARE_MODELS} 个模型进行对比`) });
          return 'skipped';
        }

        let billingReservations: Map<string, { requestId: string; reservationId: string }>;
        try {
          billingReservations = await reserveComparisonModels(prompt, selectedModels);
        } catch (error) {
          set({ error: error instanceof Error ? error : new Error('额度预留失败，请稍后重试') });
          return 'skipped';
        }

        const turnId = `turn-${Date.now()}`;
        const runs: Record<string, ModelRun> = {};
        for (const m of selectedModels) {
          const modelKey = toModelKey(m.provider, m.model);
          runs[modelKey] = {
            modelKey,
            provider: m.provider,
            model: m.model,
            label: m.label,
            status: 'queued',
            content: '',
            branchMessages: [],
          };
        }
        const keys = Object.keys(runs);
        const turn: ComparisonTurn = {
          id: turnId,
          prompt,
          createdAt: Date.now(),
          runs,
          focusSlots: { left: keys[0], right: keys[1] ?? keys[0] },
        };

        // 若无激活会话则创建持久化会话
        let convId = get().activeComparisonId;
        if (!convId) {
          convId = useConversationsStore
            .getState()
            .createComparisonConversation(selectedModels, prompt);
          set({ activeComparisonId: convId });
        }

        const nextTurns = [...get().turns, turn];
        ensureComparisonRuntime(convId, nextTurns, selectedModels);
        set({ turns: nextTurns, input: '', error: null });

        // 并发：各自独立，互不阻塞
        await Promise.allSettled(
          selectedModels.map((m) =>
            runModel(
              convId,
              turnId,
              m,
              prompt,
              false,
              billingReservations.get(toModelKey(m.provider, m.model))
            )
          )
        );

        recordHistoryForSession(convId, derivation);
        void checkAndWarnLowBalance(convId);
        // 本轮已发出并记录（单模型失败局部化，不阻断整轮；REQ-016 语义：轮次发出即视为执行成功）
        return 'sent';
      },

      continueComparison: async (promptOverride, derivation) => {
        const { turns, input, selectedModels, activeComparisonId } = get();
        const prompt = (promptOverride ?? input).trim();
        const lastTurn = turns[turns.length - 1];
        if (!prompt || !lastTurn || !activeComparisonId) return 'skipped';
        if (selectedModels.length < MIN_COMPARE_MODELS) {
          set({ error: new Error(`请至少选择 ${MIN_COMPARE_MODELS} 个模型进行对比`) });
          return 'skipped';
        }

        let billingReservations: Map<string, { requestId: string; reservationId: string }>;
        try {
          billingReservations = await reserveComparisonModels(prompt, selectedModels);
        } catch (error) {
          set({ error: error instanceof Error ? error : new Error('额度预留失败，请稍后重试') });
          return 'skipped';
        }

        const turnId = `turn-${Date.now()}`;
        const runs: Record<string, ModelRun> = {};
        // 新一轮只向当前已选模型发送（设计文档 §3.6/§4.5）：被取消的模型保留在历史轮次中，不再参与
        for (const m of selectedModels) {
          const modelKey = toModelKey(m.provider, m.model);
          // 追溯该模型最近一次出现的轮次分支：中途取消再选回也不丢失它自己的上下文
          let branchMessages: ModelRun['branchMessages'] = [];
          for (let i = turns.length - 1; i >= 0; i--) {
            const prev = turns[i].runs[modelKey];
            if (prev) {
              branchMessages = [...prev.branchMessages];
              break;
            }
          }
          runs[modelKey] = {
            modelKey,
            provider: m.provider,
            model: m.model,
            label: m.label,
            status: 'queued',
            content: '',
            branchMessages,
          };
        }
        const keys = Object.keys(runs);
        // 焦点继承：被取消的焦点模型重定向到新一轮可用模型，避免悬空槽位（只显示一列）
        const prevFocus = lastTurn.focusSlots;
        const left = runs[prevFocus.left] ? prevFocus.left : keys[0];
        const right = runs[prevFocus.right] ? prevFocus.right : (keys[1] ?? keys[0]);
        const turn: ComparisonTurn = {
          id: turnId,
          prompt,
          createdAt: Date.now(),
          runs,
          focusSlots: { left, right },
        };

        const targetConvId = activeComparisonId;
        const nextTurns = [...get().turns, turn];
        ensureComparisonRuntime(targetConvId, nextTurns, selectedModels);
        set({ turns: nextTurns, input: '', error: null });

        await Promise.allSettled(
          selectedModels.map((m) =>
            runModel(
              targetConvId,
              turnId,
              m,
              prompt,
              true,
              billingReservations.get(toModelKey(m.provider, m.model))
            )
          )
        );

        recordHistoryForSession(targetConvId, derivation);
        void checkAndWarnLowBalance(targetConvId);
        // 追问轮次发出并记录即视为执行成功（REQ-016）
        return 'sent';
      },

      stopModel: (modelKey) => {
        const activeId = get().activeComparisonId;
        if (!activeId) return;
        // 只终止当前激活对比会话内该模型的请求，不影响同会话其余模型及其他后台会话
        activeComparisonRuntimes.get(activeId)?.abortControllers.get(modelKey)?.abort();
      },

      abortComparison: (id) => {
        const runtime = activeComparisonRuntimes.get(id);
        if (!runtime) return;
        const flushedTurns = mergeBufferedContentIntoTurns(
          id,
          get().activeComparisonId === id ? get().turns : runtime.turns,
          true
        );
        const { turns: stoppedTurns } = sanitizeLoadedTurns(flushedTurns);

        activeComparisonRuntimes.delete(id);
        syncRunningComparisonIds();

        if (get().activeComparisonId === id) {
          set({ turns: stoppedTurns });
        }
        useConversationsStore.getState().updateComparisonTurns(id, stoppedTurns);

        for (const controller of runtime.abortControllers.values()) {
          controller.abort();
        }
        runtime.abortControllers.clear();
      },

      retryModel: async (turnId, modelKey) => {
        const targetConvId = get().activeComparisonId;
        if (!targetConvId) return;
        const turn = get().turns.find((t) => t.id === turnId);
        const run = turn?.runs[modelKey];
        if (!turn || !run) return;
        // 找到该模型分支中最后一条 user 作为重发内容
        const lastUserIndex = [...run.branchMessages]
          .map((m, i) => ({ m, i }))
          .reverse()
          .find((x) => x.m.role === 'user')?.i;
        if (lastUserIndex === undefined) return;
        const lastUser = run.branchMessages[lastUserIndex];
        const prior = run.branchMessages.slice(0, lastUserIndex);

        ensureComparisonRuntime(targetConvId, get().turns, get().selectedModels);

        // 回退到该轮之前的历史，重发当前轮
        updateRunForSession(targetConvId, turnId, modelKey, (r) => ({
          ...r,
          status: 'queued',
          content: '',
          error: undefined,
          branchMessages: prior,
        }));

        await runModel(
          targetConvId,
          turnId,
          { provider: run.provider, model: run.model, providerLabel: '', label: run.label },
          lastUser.content,
          true
        );
        recordHistoryForSession(targetConvId);
        void checkAndWarnLowBalance(targetConvId);
      },

      setFocus: (turnId, slot, modelKey) => {
        // focusSlots 只影响 UI，不同步历史/持久化，但需同步进在途运行时避免切回丢失槽位选择
        const activeId = get().activeComparisonId;
        const updateFocus = (turns: ComparisonTurn[]) =>
          turns.map((t) =>
            t.id === turnId ? { ...t, focusSlots: { ...t.focusSlots, [slot]: modelKey } } : t
          );
        if (activeId) {
          const runtime = activeComparisonRuntimes.get(activeId);
          if (runtime) runtime.turns = updateFocus(runtime.turns);
        }
        set((s) => ({ turns: updateFocus(s.turns) }));
      },

      loadComparison: (id) => {
        const conv = useConversationsStore.getState().conversations.find((c) => c.id === id);
        if (!conv || conv.mode !== 'compare') return;

        // 离开旧对比会话时把未合帧增量落入后台运行时并继续后台输出，不中止任何旧请求
        const prevId = get().activeComparisonId;
        if (prevId && prevId !== id) {
          const prevRuntime = activeComparisonRuntimes.get(prevId);
          if (prevRuntime) {
            prevRuntime.turns = mergeBufferedContentIntoTurns(prevId, get().turns, true);
            useConversationsStore.getState().updateComparisonTurns(prevId, prevRuntime.turns);
          }
        }

        // 目标会话仍有活流在后台运行时：直接挂载实时快照回前台并跳过中断清洗
        const liveRuntime = activeComparisonRuntimes.get(id);
        if (liveRuntime && liveRuntime.activeRunCount > 0) {
          liveRuntime.turns = mergeBufferedContentIntoTurns(id, liveRuntime.turns, true);
          set({
            activeComparisonId: id,
            turns: liveRuntime.turns,
            selectedModels: liveRuntime.selectedModels,
            mode: 'compare',
            input: '',
            error: null,
          });
          return;
        }

        const { turns, cleaned } = sanitizeLoadedTurns(conv.turns ?? []);
        set({
          activeComparisonId: id,
          turns,
          selectedModels: conv.selectedModels ?? get().selectedModels,
          mode: 'compare',
          input: '',
          error: null,
        });
        // 有脏数据被清洗时立即写回镜像（见过即干净）；无脏数据不写盘
        if (cleaned) {
          syncTurnsToConversation(id);
        }
      },

      startNewComparison: () => {
        // 新建空白对比草稿：仅把当前在途会话未合帧增量同步进后台运行时并继续后台输出
        const prevId = get().activeComparisonId;
        if (prevId) {
          const prevRuntime = activeComparisonRuntimes.get(prevId);
          if (prevRuntime) {
            prevRuntime.turns = mergeBufferedContentIntoTurns(prevId, get().turns, true);
            useConversationsStore.getState().updateComparisonTurns(prevId, prevRuntime.turns);
          }
        }
        set({ turns: [], activeComparisonId: null, input: '', error: null });
      },

      reset: () => {
        const runtimes = Array.from(activeComparisonRuntimes.values());
        activeComparisonRuntimes.clear();
        for (const entry of contentFlushState.values()) {
          if (entry.raf !== null) cancelAnimationFrame(entry.raf);
        }
        contentFlushState.clear();
        for (const runtime of runtimes) {
          for (const controller of runtime.abortControllers.values()) {
            controller.abort();
          }
          runtime.abortControllers.clear();
        }
        set({
          turns: [],
          activeComparisonId: null,
          runningComparisonIds: [],
          input: '',
          error: null,
          selectedModels: defaultSelected(),
        });
      },
    }),
    {
      name: 'ai-chat-comparison',
      storage: createJSONStorage(() => localStorage),
      // 仅持久化已选模型配置；mode 与 activeComparisonId 统一由 conversations-store 作为单一权威持久化，杜绝双写撕裂
      partialize: (state) => ({
        selectedModels: state.selectedModels,
      }),
    }
  )
);

// ==================== 选择器（useShallow 避免不必要重渲染） ====================

// 模式权威来自 conversations-store（单一事实源 SSOT）
export const useComparisonMode = () => useConversationsStore((s) => s.mode);
export const useSelectedModels = () => useComparisonStore((s) => s.selectedModels);
export const useComparisonTurns = () => useComparisonStore((s) => s.turns);
export const useComparisonInput = () => useComparisonStore((s) => s.input);
export const useActiveComparisonId = () => useComparisonStore((s) => s.activeComparisonId);
export const useRunningComparisonIds = () => useComparisonStore((s) => s.runningComparisonIds);

export const useComparisonActions = () =>
  useComparisonStore(
    useShallow((s) => ({
      setMode: s.setMode,
      toggleModel: s.toggleModel,
      setInput: s.setInput,
      sendComparison: s.sendComparison,
      continueComparison: s.continueComparison,
      stopModel: s.stopModel,
      abortComparison: s.abortComparison,
      retryModel: s.retryModel,
      setFocus: s.setFocus,
      loadComparison: s.loadComparison,
      startNewComparison: s.startNewComparison,
      reset: s.reset,
    }))
  );
