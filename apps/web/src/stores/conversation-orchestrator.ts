'use client';

/**
 * 会话编排模块 —— 跨 store 会话动作的唯一协调位置。
 *
 * 职责：按确定顺序调用会话、聊天、对比 store 的原子操作，集中处理
 * 模式流转、在途流中止、运行时加载与外部唤起；store 之间不再互相编排。
 *
 * 本模块不持有状态；状态读取与订阅仍直接走各 store。
 */

import { useEffect } from 'react';
import { toast } from 'sonner';
import { deleteConversations as deleteServerConversations } from '@/lib/api/conversations';
import {
  fetchChannelConversation,
  fetchChannelConversations,
  type ChannelConversationDetailDto,
  type ChannelConversationSummaryDto,
} from '@/lib/api/channels';
import { abortAgentRun } from '@/lib/utils/chat-stream';
import { useConversationsStore, type Conversation } from './conversations-store';
import { conversationStorage } from '@/lib/storage/conversation-storage';
import {
  getBoundLocalDataOwner,
  canWriteLocalData,
  canRehydrateConversationsNow,
  unbindLocalDataOwner,
} from '@/lib/storage/local-data-owner';
import { hydrateScopedStoresForUser } from '@/lib/storage/hydrate-scoped-stores';
import { useChatStore } from './chat-store';
import { useComparisonStore } from './comparison-store';
import { useHistoryStore } from './history-store';
import { useAuthStore } from './auth-store';
import { useSettingsStore } from './settings-store';
import { useAudioHistoryStore } from './audio-history-store';
import { markSourcesInvalidBySourceIds, useRelayStore } from './relay-store';
import { hasRetainableContent } from './chat-projectors';
import { fromArchivedMessages } from '@/lib/conversation/message-snapshots';
import { resolveChatEntryIntent } from '@/lib/chat/chat-entry';
import { AGENT_DEFAULT_MODEL, AGENT_DEFAULT_PROVIDER } from '@/lib/constants/chat-models';
import { setConversationPort, type ConversationPort } from './conversation-port';
import type { ChatHistoryItem, HistoryType } from '@/types/history';
import type { Message } from '@/types/chat-message';
import type { Artifact, ArtifactType, RelayBundle } from '@repo/shared';

export type SessionMode = 'single' | 'compare';

/**
 * 会话端口默认实现：聊天 store 的落盘请求经此路由到会话与历史 store。
 * 应用加载本模块即完成注册；测试可注入假实现覆盖。
 */
const defaultConversationPort: ConversationPort = {
  saveMessages(id, messages, artifacts) {
    useConversationsStore.getState().updateMessages(id, messages, artifacts);
  },
  saveToolOverrides(id, toolOverrides) {
    useConversationsStore.getState().updateConversationToolOverrides(id, toolOverrides);
  },
  saveKnowledgeScope(id, knowledgeScope) {
    useConversationsStore.getState().updateConversationKnowledgeScope(id, knowledgeScope);
  },
  appendHistory(item) {
    useHistoryStore.getState().addItem(item);
  },
};

setConversationPort(defaultConversationPort);

/**
 * 服务端记忆清理的单批上限，与 DELETE /api/conversations 的 MAX_IDS 一致。
 * 超过上限时由客户端分片并发发出，服务端契约不变。
 */
const SERVER_PURGE_BATCH_SIZE = 100;

/**
 * 会话删除代际与在途删除引用计数，防止同步拉取并发把已删会话重新写回本地列表
 */
const deleteEpochs = new Map<string, number>();
const pendingDeleteCounts = new Map<string, number>();

function markDeletesStarted(ids: string[]): void {
  for (const id of ids) {
    deleteEpochs.set(id, (deleteEpochs.get(id) ?? 0) + 1);
    pendingDeleteCounts.set(id, (pendingDeleteCounts.get(id) ?? 0) + 1);
  }
}

function markDeletesFinished(ids: string[]): void {
  for (const id of ids) {
    const next = (pendingDeleteCounts.get(id) ?? 0) - 1;
    if (next <= 0) {
      pendingDeleteCounts.delete(id);
    } else {
      pendingDeleteCounts.set(id, next);
    }
  }
}

/**
 * 清理服务端记忆与渠道会话（ADR-0058 / PRD-06）。本地删除保持即时；失败时提示用户重试，
 * 不静默吞掉「服务端仍有记忆/会话」的隐私或同步缺口。
 *
 * 超过单批上限时按上限分片并发清理；单片失败不影响其余分片完成，
 * 只要有分片失败就提示用户重试。
 */
async function purgeServerMemory(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  markDeletesStarted(ids);
  try {
    const batches: string[][] = [];
    for (let index = 0; index < ids.length; index += SERVER_PURGE_BATCH_SIZE) {
      batches.push(ids.slice(index, index + SERVER_PURGE_BATCH_SIZE));
    }
    const results = await Promise.allSettled(
      batches.map((batch) => deleteServerConversations(batch))
    );
    if (results.some((result) => result.status === 'rejected')) {
      toast.error('服务端记忆清理失败，请重试');
    }
  } finally {
    markDeletesFinished(ids);
  }
}

/** 刷新恢复是否已执行（应用生命周期内只恢复一次） */
let hasInitialized = false;
let resumeTriggersBound = false;

/** 绑定网络恢复与回到前台时的待挂载运行重试（ADR-0061 / 工单 04） */
const bindResumeTriggers = (): void => {
  if (resumeTriggersBound || typeof window === 'undefined') return;
  resumeTriggersBound = true;
  const resume = () => {
    try {
      useChatStore.getState().resumePendingRuns();
    } catch {
      // 聊天 store 未初始化时忽略
    }
  };
  window.addEventListener('online', resume);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resume();
  });
};

/** 对话页面入口参数：执行后统一清理，避免刷新重复触发 */
const CHAT_ENTRY_PARAMS = [
  'new',
  'goal',
  'pack',
  'agent',
  'historyId',
  'artifactId',
  'comparisonId',
] as const;

/** 定点删除入口参数，保留 relayId、prompt 与未知参数 */
function clearChatEntryParams(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  for (const key of CHAT_ENTRY_PARAMS) {
    url.searchParams.delete(key);
  }
  const nextSearch = url.searchParams.toString();
  window.history.replaceState(
    {},
    '',
    `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash}`
  );
}

/**
 * 切换目标模式（或切到目标模式的会话）前，挂起被离开模式的在途流以便后台继续：
 * - 目标为 compare：单聊与 Agent 均平稳退居后台流池继续输出/运行，不中止；
 * - 目标为 single：对比会话同样保留在后台运行时池继续输出，切回直接重挂。
 */
const abortCrossModeStreams = (targetMode: SessionMode) => {
  if (targetMode === 'compare') {
    try {
      useChatStore.getState().suspendForSwitch();
    } catch {
      // 单聊 store 未初始化时忽略
    }
  }
};

/** 把单聊会话快照加载进运行时（调用方已完成模式与指针切换） */
const loadSingleRuntime = (conversation: ReturnType<typeof useConversationsStore.getState>['conversations'][number]) => {  try {
    useChatStore.getState().loadConversation(
      conversation.id,
      conversation.messages,
      conversation.provider as never,
      conversation.model,
      conversation.capabilityPack,
      conversation.toolOverrides,
      conversation.artifacts,
      conversation.knowledgeScope
    );
  } catch {
    // 聊天 store 未初始化时忽略
  }
};

/** 删除正在该会话上生成的流（含后台单聊、后台并行对比与后台挂起的 Agent 运行） */
const stopStreamIfGenerating = (id: string): void => {
  let handledActiveChat = false;
  try {
    const chat = useChatStore.getState();
    if (chat.activeConversationId === id && chat.isLoading) {
      chat.stop();
      handledActiveChat = true;
    } else {
      chat.abortConversationStream(id);
    }
  } catch {
    // 聊天 store 未初始化时忽略
  }

  try {
    useComparisonStore.getState().abortComparison(id);
  } catch {
    // 对比 store 未初始化时忽略
  }

  if (handledActiveChat) return;

  const target = useConversationsStore
    .getState()
    .conversations.find((conversation) => conversation.id === id);
  if (!target) return;

  for (const message of target.messages) {
    if (
      message.role === 'assistant' &&
      message.runId &&
      (message.runPending || message.isStreaming)
    ) {
      void abortAgentRun(message.runId).catch((error) => {
        console.warn('[orchestrator] 删除后台会话时中止远端运行失败', error);
      });
    }
  }
};

/**
 * 汇总接力来源 id：消息接力的来源是消息 id，删除会话时需连带标记会话内全部消息，
 * 否则接力包无法命中来源、不会显示「来源已删」。
 * 必须在会话从列表移除前调用。
 */
const collectRelaySourceIds = (ids: string[]): string[] => {
  if (ids.length === 0) return ids;
  const idSet = new Set(ids);
  const messageIds = useConversationsStore
    .getState()
    .conversations.filter((conversation) => idSet.has(conversation.id))
    .flatMap((conversation) => conversation.messages.map((message) => message.id));
  return messageIds.length > 0 ? [...ids, ...messageIds] : ids;
};

/**
 * 从会话列表移除记录并清理失效指针；若当前会话被删，按同模式候选或新建草稿流转。
 * 只负责会话侧，历史与接力传播由各删除命令统一补齐。
 */
const removeConversationsAndRebind = (ids: string[]): void => {
  if (ids.length === 0) return;

  const idSet = new Set(ids);
  const state = useConversationsStore.getState();
  const isDeletingCurrent = state.currentConversationId
    ? idSet.has(state.currentConversationId)
    : false;
  const remaining = state.conversations.filter((conversation) => !idSet.has(conversation.id));

  const pointerPatch: {
    conversations: typeof remaining;
    currentConversationId?: string | null;
    lastActiveSingleId?: string | null;
    lastActiveCompareId?: string | null;
  } = { conversations: remaining };
  if (state.lastActiveSingleId && idSet.has(state.lastActiveSingleId)) {
    pointerPatch.lastActiveSingleId = null;
  }
  if (state.lastActiveCompareId && idSet.has(state.lastActiveCompareId)) {
    pointerPatch.lastActiveCompareId = null;
  }

  // 若 comparison-store 当前指向已删会话，同步重置运行时
  try {
    const comparison = useComparisonStore.getState();
    if (comparison.activeComparisonId && idSet.has(comparison.activeComparisonId)) {
      comparison.startNewComparison();
    }
  } catch {
    // 对比 store 未初始化时忽略
  }

  if (isDeletingCurrent) {
    const sameModeCandidates = remaining.filter((conversation) =>
      state.mode === 'compare'
        ? conversation.mode === 'compare'
        : conversation.mode !== 'compare'
    );

    if (sameModeCandidates.length > 0) {
      const nextId = sameModeCandidates[0].id;
      useConversationsStore.setState({ ...pointerPatch, currentConversationId: nextId });
      conversationOrchestrator.switchConversation(nextId);
    } else {
      useConversationsStore.setState({ ...pointerPatch, currentConversationId: null });
      conversationOrchestrator.startNewSession(state.mode);
    }
  } else {
    useConversationsStore.setState(pointerPatch);
  }
};

/**
 * 会话侧传播内核（ADR-0076）：停流 → 移除会话并重绑指针 → 删除历史归档 → 标记接力来源失效 → 清服务端记忆。
 *
 * 批量删除的两条命令（会话域与历史域）共用本内核，保证传播规则只有一份；
 * 调用方必须在会话被移除前收集接力来源 id，否则接力包命中不到来源、不会显示「来源已删」。
 *
 * @param conversationIds 会话域 id：停流、移除重绑与服务端记忆清理的作用域
 * @param historyIds 历史域 id：历史归档移除的作用域（历史域命令含语音/图片等非对话记录）
 * @param sourceIds 接力来源 id（含会话内消息 id）
 */
const purgeChatConversations = async (
  conversationIds: string[],
  historyIds: string[],
  sourceIds: string[]
): Promise<void> => {
  if (conversationIds.length === 0 && historyIds.length === 0) return;
  conversationIds.forEach(stopStreamIfGenerating);
  if (conversationIds.length > 0) {
    removeConversationsAndRebind(conversationIds);
  }
  if (historyIds.length > 0) {
    useHistoryStore.getState().deleteItems(historyIds);
  }
  markSourcesInvalidBySourceIds(sourceIds);
  await purgeServerMemory(conversationIds);
};

/**
 * 把待删 id 解析为会话域 id：只保留会话列表中真实存在的会话，
 * 未知 id 不产生任何删除副作用与服务端请求。
 */
const resolveConversationIds = (ids: string[]): string[] => {
  const existing = new Set(
    useConversationsStore.getState().conversations.map((conversation) => conversation.id)
  );
  return ids.filter((id) => existing.has(id));
};

/**
 * 刷新恢复：残留流式消息收尾为「已停止」，无内容草稿直接过滤。
 * 未变化的消息保持原引用，便于调用方判断是否需要回写。
 *
 * 计划终态收敛不在此处完成：水合恢复若抢先置 isStreaming:false，
 * 会让下游 loadConversation 按「是否残留流式态」判定的收敛分支不命中，
 * 计划中的运行中阶段将永远停留在运行态（agent-plan-dag-fix-1 / TC01）。
 * 此处只负责保留内容与待挂载标记，终态判定交由 loadConversation 统一负责。
 */
const restoreHydratedMessages = (messages: Message[]): Message[] => {
  const restored: Message[] = [];
  for (const message of messages) {
    if (!message.isStreaming && !message.stopped) {
      restored.push(message);
      continue;
    }
    // 零产出的流式/停止草稿不保留
    if (!hasRetainableContent(message)) continue;
    const isExplicitlyStopped =
      Boolean(message.stopped) ||
      message.deliveryState === 'stopped' ||
      message.deliveryState === 'stop_requested';
    restored.push({
      ...message,
      stopped: true,
      // 用户已主动停止的消息不再自动重连；仅未停止且带 runId 的运行保留待挂载标记，交给 loadConversation 自动挂载
      ...(message.runId && !isExplicitlyStopped ? { runPending: true } : {}), // qa-mutate-ignore: 与 chat-store loadConversation 第 1983 行互为双保险
    });
  }
  return restored;
};

export const conversationOrchestrator = {
  /** 切换会话：自动进入目标会话所属模式并加载对应运行时 */
  switchConversation(id: string): void {
    const conversation = useConversationsStore
      .getState()
      .conversations.find((item) => item.id === id);
    if (!conversation) return;

    const isCompare = conversation.mode === 'compare';

    if (isCompare) {
      abortCrossModeStreams('compare');
      useConversationsStore.getState().setSessionState({
        currentConversationId: id,
        mode: 'compare',
        lastActiveCompareId: id,
      });
      try {
        useComparisonStore.getState().loadComparison(id);
      } catch {
        // 对比 store 未初始化时忽略
      }
    } else {
      abortCrossModeStreams('single');
      useConversationsStore.getState().setSessionState({
        currentConversationId: id,
        mode: 'single',
        lastActiveSingleId: id,
      });
      loadSingleRuntime(conversation);
    }
  },

  /** 模式切换：双模式记忆流转，离开模式前落盘当前单聊产物池 */
  switchMode(targetMode: SessionMode): void {
    const store = useConversationsStore.getState();
    if (store.mode === targetMode) return;

    const pointerPatch: {
      mode: SessionMode;
      currentConversationId?: string | null;
      lastActiveSingleId?: string | null;
      lastActiveCompareId?: string | null;
    } = { mode: targetMode };

    if (store.mode === 'single' && store.currentConversationId) {
      pointerPatch.lastActiveSingleId = store.currentConversationId;
      // 同步当前单聊产物池，防切走前未及落盘导致产物丢失（ADR-0015）
      const activeArtifacts = useChatStore.getState().artifacts;
      if (activeArtifacts && activeArtifacts.length > 0) {
        store.updateMessages(
          store.currentConversationId,
          useChatStore.getState().messages,
          activeArtifacts
        );
      }
    } else if (store.mode === 'compare' && store.currentConversationId) {
      pointerPatch.lastActiveCompareId = store.currentConversationId;
    }

    if (targetMode === 'compare') {
      abortCrossModeStreams('compare');
      const targetId = pointerPatch.lastActiveCompareId ?? store.lastActiveCompareId;
      const targetConversation = targetId
        ? store.conversations.find((item) => item.id === targetId && item.mode === 'compare')
        : null;

      if (targetConversation) {
        useConversationsStore.getState().setSessionState({
          ...pointerPatch,
          currentConversationId: targetConversation.id,
        });
        try {
          useComparisonStore.getState().loadComparison(targetConversation.id);
        } catch {
          // 对比 store 未初始化时忽略
        }
      } else {
        useConversationsStore.getState().setSessionState({
          ...pointerPatch,
          currentConversationId: null,
        });
        try {
          useComparisonStore.getState().startNewComparison();
        } catch {
          // 对比 store 未初始化时忽略
        }
      }
      return;
    }

    abortCrossModeStreams('single');
    const targetId = pointerPatch.lastActiveSingleId ?? store.lastActiveSingleId;
    const targetConversation = targetId
      ? store.conversations.find((item) => item.id === targetId && item.mode !== 'compare')
      : null;

    if (targetConversation) {
      useConversationsStore.getState().setSessionState({
        ...pointerPatch,
        currentConversationId: targetConversation.id,
      });
      loadSingleRuntime(targetConversation);
      return;
    }

    const emptyConversation = store.findEmptyConversation();
    if (emptyConversation && emptyConversation.mode !== 'compare') {
      useConversationsStore.getState().setSessionState({
        ...pointerPatch,
        currentConversationId: emptyConversation.id,
      });
      try {
        useChatStore
          .getState()
          .loadConversation(
            emptyConversation.id,
            [],
            emptyConversation.provider as never,
            emptyConversation.model
          );
      } catch {
        // 聊天 store 未初始化时忽略
      }
      return;
    }

    useConversationsStore.getState().setSessionState(pointerPatch);
    const chat = useChatStore.getState();
    const provider = chat?.provider || 'xunfei';
    const model = chat?.model || 'lite';
    const newId = store.createConversation(provider, model);
    try {
      useChatStore.getState().loadConversation(newId, [], provider, model);
    } catch {
      // 聊天 store 未初始化时忽略
    }
  },

  /** 统一新建入口：对比模式置空草稿；单聊优先复用空白会话，否则新建 */
  startNewSession(targetMode?: SessionMode): void {
    const mode = targetMode ?? useConversationsStore.getState().mode;

    if (mode === 'compare') {
      useConversationsStore.getState().setSessionState({
        mode: 'compare',
        currentConversationId: null,
      });
      try {
        useComparisonStore.getState().startNewComparison();
      } catch {
        // 对比 store 未初始化时忽略
      }
      return;
    }

    useConversationsStore.getState().setSessionState({ mode: 'single' });
    const emptyConversation = useConversationsStore.getState().findEmptyConversation();
    if (emptyConversation && emptyConversation.mode !== 'compare') {
      conversationOrchestrator.switchConversation(emptyConversation.id);
      return;
    }

    const chat = useChatStore.getState();
    const provider = chat?.provider || 'xunfei';
    const model = chat?.model || 'lite';
    const newId = useConversationsStore.getState().createConversation(provider, model);
    try {
      useChatStore.getState().loadConversation(newId, [], provider, model);
    } catch {
      // 聊天 store 未初始化时忽略
    }
  },

  /** 外部唤起对比会话（E-1 契约） */
  openComparisonSession(id: string): void {
    conversationOrchestrator.switchConversation(id);
  },

  /** 外部从历史记录唤起单聊会话（E-1 契约） */
  openHistorySession(historyItem: ChatHistoryItem): void {
    const targetId = historyConversationId(historyItem);

    // 会话已在列表（回填或此前唤起过）：直接切换，避免每次点历史都复制一份。
    // 复用 id 后，后续 appendHistory 按 id 覆写同一条历史记录。
    const existing = useConversationsStore
      .getState()
      .conversations.find((conversation) => conversation.id === targetId);
    if (existing) {
      conversationOrchestrator.switchConversation(existing.id);
      return;
    }

    // 历史归档 → 会话记录：恢复正文、工具记录、计划、审批与工具产出附件；
    // 引用与产物关联不恢复（归档不保存这两类字段，属已知语义）
    const conversation = archivedHistoryToConversation(historyItem);
    useConversationsStore.getState().importConversations([conversation]);
    useConversationsStore.getState().setSessionState({
      mode: 'single',
      currentConversationId: conversation.id,
      lastActiveSingleId: conversation.id,
    });
    loadSingleRuntime(conversation);
  },

  /**
   * 页面入口命令：按固定优先级执行 URL 入口意图，并清理已消费的入口参数。
   * 返回新建分支的 goal 预填文本，供页面写入外部草稿通道。
   */
  enterChatFromUrl(search: string): { draftText: string | null } {
    const state = useConversationsStore.getState();
    const firstSingle = state.conversations.find(
      (conversation) => conversation.mode !== 'compare'
    );
    const intent = resolveChatEntryIntent(search, {
      currentConversationId: state.currentConversationId,
      mode: state.mode,
      firstSingleConversationId: firstSingle?.id ?? null,
    });

    let draftText: string | null = null;

    switch (intent.kind) {
      case 'comparison':
        conversationOrchestrator.openComparisonSession(intent.comparisonId);
        break;
      case 'history': {
        const existing = useConversationsStore
          .getState()
          .conversations.find((conversation) => conversation.id === intent.historyId);
        if (existing) {
          // 会话还在列表里时直接打开，同时异步检测服务端是否有更新版本
          conversationOrchestrator.switchConversation(existing.id);
          void conversationOrchestrator.syncRemoteChannelConversation(intent.historyId);
        } else {
          const historyItem = useHistoryStore.getState().getItemById(intent.historyId);
          if (historyItem?.type === 'chat') {
            conversationOrchestrator.openHistorySession(historyItem);
          } else {
            // 本地工作台与历史归档均未命中时，按需从服务端 ChannelConversation 导入
            void conversationOrchestrator.syncRemoteChannelConversation(intent.historyId);
          }
        }
        // 跨端深链（工单 05）：artifactId 只作为 history 分支的附加定位信息，
        // 打开会话后聚焦对应产物并展开工作台；无该参数时行为不变。
        if (intent.artifactId) {
          const chat = useChatStore.getState();
          // 只在 artifactId 确实属于当前会话产物池时聚焦并展开：
          // 避免伪造/失效的深链把用户带进空白工作台（也让深链行为可证伪）。
          if (chat.artifacts.some((a) => a.id === intent.artifactId)) {
            chat.setActiveArtifactId(intent.artifactId);
            chat.setWorkspaceOpen(true);
          }
        }
        break;
      }
      case 'new':
        conversationOrchestrator.startNewSession();
        if (intent.enableAgent) {
          useSettingsStore.getState().setAgentMode(true);
          conversationOrchestrator.updateSessionModel(AGENT_DEFAULT_PROVIDER, AGENT_DEFAULT_MODEL);
        }
        if (intent.capabilityPack) {
          conversationOrchestrator.updateSessionCapabilityPack(intent.capabilityPack);
        }
        draftText = intent.goal;
        break;
      case 'restore-first-single':
        conversationOrchestrator.switchConversation(intent.conversationId);
        break;
      case 'keep-current':
        break;
    }

    clearChatEntryParams();
    return { draftText };
  },

  /**
   * 从服务端 ChannelConversation 按需拉取并导入/更新本地工作台（PRD-06 / ADR-0093）。
   * 仅当本地缺失或服务端 version 更高时触发，失败/404 静默降级不阻塞主界面。
   */
  async syncRemoteChannelConversation(
    historyId: string,
    fetcher: (id: string) => Promise<ChannelConversationDetailDto> = fetchChannelConversation,
    options?: { switchTo?: boolean }
  ): Promise<boolean> {
    if (!historyId || !historyId.startsWith('conv-')) {
      return false;
    }
    if ((pendingDeleteCounts.get(historyId) ?? 0) > 0) {
      return false;
    }
    const startDeleteEpoch = deleteEpochs.get(historyId) ?? 0;

    try {
      const detail = await fetcher(historyId);
      if (
        (pendingDeleteCounts.get(historyId) ?? 0) > 0 ||
        (deleteEpochs.get(historyId) ?? 0) !== startDeleteEpoch
      ) {
        return false;
      }
      const localExisting = useConversationsStore
        .getState()
        .conversations.find((c) => c.id === detail.conversation.id);
      const localVer =
        typeof localExisting?.remoteVersion === 'number' ? localExisting.remoteVersion : 0;

      if (localExisting && detail.conversation.version <= localVer && localExisting.messages.length > 0) {
        return false;
      }

      const importedArtifacts: Artifact[] = [];
      const seenArtifactIds = new Set<string>();

      const mappedMessages = detail.messages.map((m) => {
        const mappedImgs = Array.isArray(m.attachments)
          ? m.attachments
              .filter((att) => att && typeof att.url === 'string' && att.url.length > 0 && att.status !== 'failed')
              .map((att, idx) => ({
                id: `${m.id}-img-${idx}`,
                type: 'image' as const,
                imageUrl: att.url!,
                name: `配图 ${idx + 1}.png`,
                status: 'ready' as const,
              }))
          : [];

        const msgArtifactIds: string[] = [];
        if (Array.isArray(m.artifacts)) {
          for (const rawArt of m.artifacts) {
            if (!rawArt || typeof rawArt !== 'object') continue;
            const art = rawArt as Record<string, unknown>;
            const id = typeof art.id === 'string' ? art.id.trim() : '';
            const content = typeof art.content === 'string' ? art.content : '';
            if (!id || !content.trim()) continue;
            const rawType = typeof art.type === 'string' ? art.type : 'markdown';
            const type: ArtifactType =
              rawType === 'table' || rawType === 'code' || rawType === 'image' ? rawType : 'markdown';
            const title =
              typeof art.title === 'string' && art.title.trim() ? art.title.trim() : '生成文档';
            const artifactObj: Artifact = {
              id,
              type,
              title,
              ...(typeof art.language === 'string' && art.language.trim()
                ? { language: art.language.trim() }
                : {}),
              content,
              status: art.status === 'error' ? 'error' : 'complete',
              createdAt:
                typeof art.createdAt === 'number'
                  ? art.createdAt
                  : new Date(m.createdAt).getTime() || Date.now(),
            };
            msgArtifactIds.push(id);
            const existingIdx = importedArtifacts.findIndex((item) => item.id === id);
            if (existingIdx >= 0) {
              importedArtifacts[existingIdx] = artifactObj;
            } else if (!seenArtifactIds.has(id)) {
              seenArtifactIds.add(id);
              importedArtifacts.push(artifactObj);
            }
          }
        }

        return {
          id: m.id,
          role: (m.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
          content: m.content,
          timestamp: new Date(m.createdAt).getTime() || Date.now(),
          ...(mappedImgs.length > 0 ? { attachments: mappedImgs } : {}),
          ...(msgArtifactIds.length > 0 ? { artifactIds: msgArtifactIds } : {}),
        };
      });

      const imported: Conversation = {
        id: detail.conversation.id,
        title: detail.conversation.title || '飞书协作会话',
        messages: mappedMessages,
        provider: AGENT_DEFAULT_PROVIDER,
        model: AGENT_DEFAULT_MODEL,
        createdAt: new Date(detail.conversation.createdAt).getTime() || Date.now(),
        updatedAt: new Date(detail.conversation.updatedAt).getTime() || Date.now(),
        mode: 'single',
        remoteVersion: detail.conversation.version,
        ...(importedArtifacts.length > 0 ? { artifacts: importedArtifacts } : {}),
      };

      useConversationsStore.getState().upsertRemoteChannelConversation(imported);
      const shouldSwitch = options?.switchTo !== false;
      if (shouldSwitch) {
        conversationOrchestrator.switchConversation(imported.id);
      } else if (useConversationsStore.getState().currentConversationId === imported.id) {
        let isBusy = false;
        try {
          isBusy = useChatStore.getState().isLoading;
        } catch {
          isBusy = false;
        }
        if (!isBusy) {
          loadSingleRuntime(imported);
        }
      }
      return true;
    } catch {
      return false;
    }
  },

  /**
   * 静默同步近期飞书/渠道会话至 Web 本地列表（不抢占当前会话焦点）。
   */
  async syncRecentChannelConversations(
    listFetcher?: () => Promise<{ conversations: ChannelConversationSummaryDto[] }>,
    detailFetcher: (id: string) => Promise<ChannelConversationDetailDto> = fetchChannelConversation
  ): Promise<number> {
    if (!listFetcher && !useAuthStore.getState().isAuthenticated) {
      return 0;
    }

    try {
      const fetchList = listFetcher ?? fetchChannelConversations;
      const { conversations } = await fetchList();
      if (!Array.isArray(conversations) || conversations.length === 0) {
        return 0;
      }

      const localList = useConversationsStore.getState().conversations;
      const localMap = new Map(localList.map((c) => [c.id, c]));

      // 筛选缺失或服务端版本更高的近期会话（最多 10 条），按从旧到新写入，使最新会话排在最前
      const candidates = conversations
        .slice(0, 10)
        .filter((item) => {
          if (!item?.id || !item.id.startsWith('conv-')) return false;
          if ((pendingDeleteCounts.get(item.id) ?? 0) > 0) return false;
          const local = localMap.get(item.id);
          if (!local) return true;
          const localVer = typeof local.remoteVersion === 'number' ? local.remoteVersion : 0;
          return item.version > localVer || local.messages.length === 0;
        })
        .reverse();

      let syncedCount = 0;
      for (const item of candidates) {
        const ok = await conversationOrchestrator.syncRemoteChannelConversation(
          item.id,
          detailFetcher,
          { switchTo: false }
        );
        if (ok) syncedCount += 1;
      }
      return syncedCount;
    } catch {
      return 0;
    }
  },

  /** 外部跨模态接力到达对话时的就绪保证（E-1 契约） */
  prepareRelaySession(): void {
    if (useConversationsStore.getState().mode === 'compare') {
      conversationOrchestrator.switchMode('single');
    }
    const currentConversation = useConversationsStore.getState().getCurrentConversation();
    if (!currentConversation || currentConversation.mode === 'compare') {
      conversationOrchestrator.startNewSession('single');
    }
  },

  /**
   * Relay 到达处理：保证单聊落点；图片来源在非豆包模型下自动切换并返回决策结果。
   * 草稿填充、附件状态与提示文案由页面负责；命令本身幂等。
   */
  applyRelayArrival(bundle: RelayBundle): {
    switchedModel: boolean;
    isImageRelay: boolean;
  } {
    conversationOrchestrator.prepareRelaySession();

    const firstItem = bundle.items[0];
    const isImageRelay =
      Boolean(firstItem?.snapshotMediaUrl) &&
      firstItem?.sourceType === 'image' &&
      firstItem?.sourceModule === 'image';

    if (!isImageRelay) return { switchedModel: false, isImageRelay };

    if (useChatStore.getState().provider === 'doubao') {
      return { switchedModel: false, isImageRelay };
    }

    conversationOrchestrator.updateSessionModel('doubao', 'doubao-seed-evolving');
    return { switchedModel: true, isImageRelay };
  },

  /**
   * 更新当前会话模型：运行时 provider/model 与本地快照绑定同时更新。
   */
  updateSessionModel(provider: string, model: string): void {
    try {
      useChatStore.getState().switchProvider(provider as never, model);
    } catch {
      // 聊天 store 未初始化时忽略
    }

    const currentId = useConversationsStore.getState().currentConversationId;
    if (currentId) {
      useConversationsStore
        .getState()
        .updateConversationSettings(currentId, provider, model);
    }
  },

  /**
   * 更新当前会话能力包：运行时能力包与本地快照绑定同时更新。
   * 没有当前会话时只更新运行时，避免凭空创建会话。
   */
  updateSessionCapabilityPack(capabilityPack: string | null): void {
    try {
      useChatStore.getState().setCapabilityPackKey(capabilityPack);
    } catch {
      // 聊天 store 未初始化时忽略
    }

    const currentId = useConversationsStore.getState().currentConversationId;
    if (currentId) {
      useConversationsStore
        .getState()
        .updateConversationCapabilityPack(currentId, capabilityPack);
    }
  },

  /**
   * 发送前保证存在可承载消息的单聊会话：已有单聊会话直接复用，
   * 否则创建并加载一次运行时；返回承载会话 id。
   */
  ensureActiveConversation(): string {
    const store = useConversationsStore.getState();
    const current = store.getCurrentConversation();
    const chat = useChatStore.getState();
    // 保留空会话态发送前用户已选的知识范围与「本轮不查」标记，避免绑定或建会话时被清空
    const pendingScope = chat?.knowledgeScope ?? undefined; // qa-mutate-ignore: 对象或 null/undefined，?? 与 || 等价
    const pendingSkip = Boolean(chat?.skipKnowledgeThisTurn);

    if (current && current.mode !== 'compare') {
      // 会话列表已有当前会话，但运行时可能尚未加载（刷新/新建后直接发送）：
      // 同步 chat-store 的 activeConversationId，否则请求体缺少 conversationId，
      // 服务端会因缺少会话身份跳过记忆持久化。
      if (chat.activeConversationId !== current.id) {
        if (!current.knowledgeScope && pendingScope) {
          store.updateConversationKnowledgeScope(current.id, pendingScope);
          loadSingleRuntime({ ...current, knowledgeScope: pendingScope });
        } else {
          loadSingleRuntime(current);
        }
        if (pendingSkip) {
          useChatStore.getState().setSkipKnowledgeThisTurn(true);
        }
      }
      return current.id;
    }

    const provider = chat?.provider || 'xunfei';
    const model = chat?.model || 'lite';
    const newId = store.createConversation(provider, model);
    if (pendingScope) {
      store.updateConversationKnowledgeScope(newId, pendingScope);
    }
    try {
      useChatStore
        .getState()
        .loadConversation(
          newId,
          [],
          provider as never,
          model,
          undefined,
          undefined,
          undefined,
          pendingScope
        );
      if (pendingSkip) {
        useChatStore.getState().setSkipKnowledgeThisTurn(true);
      }
    } catch {
      // 聊天 store 未初始化时忽略
    }
    return newId;
  },

  /**
   * 发送事务：确保会话 → 读取接力派生元数据 → 发送 → 成功才提交接力并清理匹配附件。
   * 返回聊天 store 的四态结果，供页面决定输入框恢复与提示。
   */
  async sendChatMessage(
    content: string,
    options?: { mentionedToolNames?: string[] }
  ): Promise<'sent' | 'aborted' | 'failed' | 'skipped'> {
    conversationOrchestrator.ensureActiveConversation();

    const relay = useRelayStore.getState();
    const activeId = relay.activeByTarget.chat;
    const bundle = activeId ? relay.bundles[activeId] : null;
    // 接力两段式：发送前只读派生元数据，成功后才清引用与草稿（REQ-016）
    const derivation = bundle
      ? {
          derivedFromRelayId: bundle.id,
          derivedFromReferenceIds: bundle.items.map((item) => item.id),
        }
      : undefined;

    const result = options
      ? await useChatStore.getState().sendMessage(content, derivation, options)
      : await useChatStore.getState().sendMessage(content, derivation);

    if (result !== 'sent') return result;

    if (bundle) {
      relay.clearActiveForTarget('chat');
      relay.clearDraftForTarget('chat');

      // 只清理来源匹配的接力附件，避免误删用户手动上传的附件
      const attachment = useChatStore.getState().attachment;
      if (attachment?.sourceId === bundle.id) {
        useChatStore.getState().setAttachment(null);
      }
    }

    return result;
  },

  /**
   * 刷新恢复：按上次打开的会话恢复运行时，与切换会话共用同一条加载路径。
   * 由应用初始化入口在水合完成后调用。
   */
  initialize(): void {
    bindResumeTriggers();
    const state = useConversationsStore.getState();
    const { mode, currentConversationId, conversations } = state;
    if (!currentConversationId) return;

    const conversation = conversations.find((item) => item.id === currentConversationId);
    if (!conversation) return;

    if (mode === 'compare') {
      if (conversation.mode === 'compare') {
        try {
          useComparisonStore.getState().loadComparison(conversation.id);
        } catch {
          // 对比 store 未初始化时忽略
        }
      }
      return;
    }

    if (conversation.mode === 'compare') return;

    const restoredMessages = restoreHydratedMessages(conversation.messages);
    const repaired =
      restoredMessages.length !== conversation.messages.length ||
      restoredMessages.some((message, index) => message !== conversation.messages[index]);

    if (repaired) {
      useConversationsStore
        .getState()
        .updateMessages(conversation.id, restoredMessages, conversation.artifacts);
    }

    loadSingleRuntime({ ...conversation, messages: restoredMessages });
  },

  /** 应用生命周期内只执行一次刷新恢复，避免初始化入口重复触发 */
  initializeOnce(): void {
    if (hasInitialized) return;
    hasInitialized = true;
    conversationOrchestrator.initialize();
  },

  /**
   * 侧边栏删除会话：停流 → 会话删除与同模式流转 → 历史删除 → 接力来源失效。
   * 同一删除的每个关联副作用只执行一次。
   */
  deleteConversation(id: string): void {
    stopStreamIfGenerating(id);
    // 会话移除前收集来源 id（含会话内消息 id），确保消息接力包能被标记失效
    const sourceIds = collectRelaySourceIds([id]);
    removeConversationsAndRebind([id]);
    useHistoryStore.getState().deleteItem(id);
    markSourcesInvalidBySourceIds(sourceIds);
    void purgeServerMemory([id]);
  },

  /**
   * 历史页单删：历史删除 → 按记录类型传播（chat 删会话、voice 删音频侧）→ 接力来源失效。
   */
  async deleteHistoryItem(id: string): Promise<void> {
    const item = useHistoryStore.getState().getItemById(id);
    const projectedChat = useConversationsStore
      .getState()
      .conversations.some((conversation) => conversation.id === id);
    const sourceIds = collectRelaySourceIds([id]);
    useHistoryStore.getState().deleteItem(id);

    if (item?.type === 'chat' || (!item && projectedChat)) {
      stopStreamIfGenerating(id);
      removeConversationsAndRebind([id]);
      await purgeServerMemory([id]);
    } else if (item?.type === 'voice') {
      await useAudioHistoryStore.getState().deleteAudioItemOnly(id);
    }

    markSourcesInvalidBySourceIds(sourceIds);
  },

  /**
   * 侧边栏批量删会话：会话移除 → 历史归档同步移除 → 接力来源失效 → 清服务端记忆。
   * 与历史页批删共用会话侧传播内核，保证传播规则只有一份。
   */
  async deleteConversations(ids: string[]): Promise<void> {
    const unique = [...new Set(ids.filter(Boolean))];
    const conversationIds = resolveConversationIds(unique);
    if (conversationIds.length === 0) return;

    // 会话移除前收集来源 id（含会话内消息 id），确保接力包能被标记失效
    const sourceIds = collectRelaySourceIds(conversationIds);
    await purgeChatConversations(conversationIds, conversationIds, sourceIds);
  },

  /**
   * 历史页批删：先按删除前的记录快照分类，再一次性移除历史并传播关联副作用。
   * 投影会话（只存在于会话列表、尚未写入历史归档的对话）按对话范围一并处理。
   */
  async deleteHistoryItems(ids: string[]): Promise<void> {
    if (ids.length === 0) return;

    const unique = [...new Set(ids.filter(Boolean))];
    const items = useHistoryStore.getState().items.filter((item) => unique.includes(item.id));
    const voiceIds = items.filter((item) => item.type === 'voice').map((item) => item.id);
    // 对话域 = 已归档的对话记录 + 命中会话列表的投影会话
    const chatIds = [
      ...new Set([
        ...items.filter((item) => item.type === 'chat').map((item) => item.id),
        ...resolveConversationIds(unique),
      ]),
    ];
    const sourceIds = collectRelaySourceIds(unique);

    await purgeChatConversations(chatIds, unique, sourceIds);

    // 各语音记录相互独立，并发删除避免逐条等待 IndexedDB 事务
    await Promise.all(
      voiceIds.map((voiceId) =>
        useAudioHistoryStore.getState().deleteAudioItemOnly(voiceId)
      )
    );
  },

  /**
   * 清空历史：按删除前的记录快照传播，每个关联副作用按各自记录执行一次。
   */
  async clearHistory(type?: HistoryType): Promise<void> {
    const items = useHistoryStore
      .getState()
      .items.filter((item) => !type || item.type === type);
    const ids = items.map((item) => item.id);
    const chatIds = items.filter((item) => item.type === 'chat').map((item) => item.id);
    const voiceIds = items.filter((item) => item.type === 'voice').map((item) => item.id);
    const sourceIds = collectRelaySourceIds(ids);

    useHistoryStore.getState().clearHistory(type);
    chatIds.forEach(stopStreamIfGenerating);
    removeConversationsAndRebind(chatIds);

    // 各语音记录相互独立，并发删除避免逐条等待 IndexedDB 事务
    await Promise.all(
      voiceIds.map((voiceId) =>
        useAudioHistoryStore.getState().deleteAudioItemOnly(voiceId)
      )
    );

    await purgeServerMemory(chatIds);
    markSourcesInvalidBySourceIds(sourceIds);
  },

  /**
   * 音频库删除入口：删两侧（音频详情 + 统一历史摘要）并标记接力来源失效。
   */
  async deleteAudioItems(ids: string[]): Promise<void> {
    if (ids.length === 0) return;

    // 各音频记录相互独立，并发删除避免逐条等待 IndexedDB 事务
    await Promise.all(
      ids.map((id) => useAudioHistoryStore.getState().deleteItem(id))
    );

    markSourcesInvalidBySourceIds(ids);
  },
};

// ==================== 历史回填（一次性迁移） ====================

/** 回填标记键：写入会话库元数据区，避免每次启动重复扫描历史 */
const HISTORY_RECOVERY_META_KEY = 'history-recovery-v1';

/** 等待历史库水合的上限；超时放弃本轮（不写标记，下次启动重试） */
const HISTORY_HYDRATION_TIMEOUT_MS = 5000;

/** 同一会话的记录 id：比较归档自带 conversationId，单聊归档直接复用条目 id */
const historyConversationId = (historyItem: ChatHistoryItem): string =>
  historyItem.conversationId ?? historyItem.id;

/**
 * 历史归档 → 会话记录。回填与 openHistorySession 共用本映射，避免两处规则漂移；
 * 映射出的会话 id 与历史条目 id 对齐，后续写入历史时按 id 覆写而不是新增副本。
 */
const archivedHistoryToConversation = (historyItem: ChatHistoryItem): Conversation => {
  const id = historyConversationId(historyItem);
  const createdAt = Date.parse(historyItem.createdAt);
  const updatedAt = Date.parse(historyItem.updatedAt);
  const fallbackTime = Date.now();

  return {
    id,
    title: historyItem.title || '历史对话',
    messages: fromArchivedMessages(historyItem.messages ?? [], id),
    provider: historyItem.provider || 'xunfei',
    model: historyItem.model || 'lite',
    createdAt: Number.isFinite(createdAt) ? createdAt : fallbackTime,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : fallbackTime,
    mode: 'single',
  };
};

/** 进行中的回填：并发调用共享同一次执行，避免重复扫描 */
let historyRecoveryPromise: Promise<number> | null = null;

/**
 * 一次性历史回填：把旧版只存在于 history-store 的单聊归档补进会话库，
 * 使用户升级后仍能在侧边栏看到过去的对话。
 *
 * - 只恢复列表，不切换当前会话；已存在的 id 不覆盖（importConversations 语义）；
 * - 成功后才写标记；会话库读取失败时不写标记，下次启动重试；
 * - 组件卸载不取消本回填（页面已加载 storage 模块，回填照常完成）。
 */
export function recoverConversationsFromHistory(): Promise<number> {
  if (historyRecoveryPromise) return historyRecoveryPromise;

  const run = async (): Promise<number> => {
    const done = await conversationStorage.getMeta<{ doneAt: number }>(
      HISTORY_RECOVERY_META_KEY
    );
    if (done) return 0;

    // 历史库可能尚未水合完成：等一次水合再扫描，避免把空列表当成「无历史」。
    // 先订阅再复查，消除「检查与订阅之间刚好水合完成」导致的永久等待。
    // 超时未完成时放弃本轮且不写标记，宁可下次启动重试也不漏掉历史。
    if (!useHistoryStore.persist.hasHydrated()) {
      const hydrated = await new Promise<boolean>((resolve) => {
        let unsubscribe: (() => void) | null = null;
        const finish = (ok: boolean) => {
          clearTimeout(timer);
          unsubscribe?.();
          resolve(ok);
        };
        const timer = setTimeout(() => finish(false), HISTORY_HYDRATION_TIMEOUT_MS);
        unsubscribe = useHistoryStore.persist.onFinishHydration(() => finish(true));
        if (useHistoryStore.persist.hasHydrated()) finish(true);
      });
      if (!hydrated) {
        console.warn('[conversation-orchestrator] 历史库水合超时，本轮跳过回填');
        return 0;
      }
    }

    const existing = new Set(
      useConversationsStore.getState().conversations.map((conversation) => conversation.id)
    );
    const restored = useHistoryStore
      .getState()
      .items.filter(
        (item): item is ChatHistoryItem =>
          item?.type === 'chat' && !existing.has(historyConversationId(item))
      )
      .map(archivedHistoryToConversation);

    if (restored.length > 0) {
      useConversationsStore.getState().importConversations(restored);
    }

    // 先把导入结果冲刷进库，再写完成标记；否则标记可能先落盘、会话数据后落盘，
    // 页面若在这两步之间被关闭，下次启动会因标记存在而永久跳过回填。
    await conversationStorage.flushPending();

    // 会话库读取失败时适配器会拒绝写入：内存导入保留供本次使用，但不写标记
    if (!conversationStorage.didReadFail()) {
      await conversationStorage.setMeta(HISTORY_RECOVERY_META_KEY, {
        doneAt: Date.now(),
        recovered: restored.length,
      });
    }

    return restored.length;
  };

  historyRecoveryPromise = run().catch((error) => {
    // 失败不写标记：允许下次启动重试
    historyRecoveryPromise = null;
    console.warn('[conversation-orchestrator] 历史回填失败，下次启动重试:', error);
    return 0;
  });

  return historyRecoveryPromise;
}

/** 跨标签页再水合防抖：广播可能连发（流式结束、批量删除），合并成一次读库 */
const REMOTE_REHYDRATE_DEBOUNCE_MS = 200;

/**
 * 从认证状态推导当前可绑定的本地数据归属。
 * 认证引导未完成（status !== 'ready'）或未认证时一律返回 null，不读本地数据。
 */
function resolveReadyOwnerUserId(state: {
  status: string;
  isAuthenticated: boolean;
  ownerUserId: string | null;
}): string | null {
  if (state.status !== 'ready' || !state.isAuthenticated) return null;
  return state.ownerUserId;
}

/**
 * 应用初始化入口：归属确定且完成水合后执行一次刷新恢复与历史回填。
 * 由 components/providers/conversation-orchestrator-mount.tsx 懒加载挂载。
 */
export function OrchestratorEffect(): null {
  const authStatus = useAuthStore((s) => s.status);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const ownerUserId = useAuthStore((s) => s.ownerUserId);

  useEffect(() => {
    const resolvedOwnerId = resolveReadyOwnerUserId({
      status: authStatus,
      isAuthenticated,
      ownerUserId,
    });
    // 归属未知时不读盘、不恢复；若此前已绑定归属而当前登录态失效，
    // 立即解绑，保证整页重载前不再写库。归属不一致则由 hydrateScopedStoresForUser 解绑拒绝。
    if (!resolvedOwnerId) {
      if (getBoundLocalDataOwner()) unbindLocalDataOwner();
      return;
    }

    let cancelled = false;
    void (async () => {
      const hydrated = await hydrateScopedStoresForUser(resolvedOwnerId);
      if (cancelled || !hydrated) return;
      if (getBoundLocalDataOwner() !== resolvedOwnerId) return;

      // 会话与历史均已水合后才执行刷新恢复与一次性历史回填（各自保持幂等）
      conversationOrchestrator.initializeOnce();
      void recoverConversationsFromHistory();
    })();

    return () => {
      cancelled = true;
    };
  }, [authStatus, isAuthenticated, ownerUserId]);

  // 其他标签页写入会话库后，本页防抖再水合，避免长期持有过期快照。
  // 仅在已绑定归属且会话库已完成首次水合时生效；归属未知/解绑后收到广播一律忽略。
  // 后台页不读库（省电、避免与用户正在操作的页抢焦点状态）；
  // 本页有流式生成时推迟到结束后再水合，防止覆盖正在流出的消息。
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** 有尚未处理的远端写入（后台/流式期间挂起） */
    let pendingRemote = false;

    const isBoundAndHydrated = (): boolean => canWriteLocalData('conversations');

    const canRehydrateNow = (): boolean => {
      try {
        return canRehydrateConversationsNow(
          typeof document !== 'undefined' ? document.visibilityState : 'hidden',
          useChatStore.getState().isLoading
        );
      } catch {
        return canWriteLocalData('conversations');
      }
    };

    /** 串行化再水合，避免连续广播并发读库互相覆盖 */
    let rehydrateChain: Promise<void> = Promise.resolve();

    const runRehydrate = () => {
      timer = null;
      if (!pendingRemote || !canRehydrateNow()) return;
      pendingRemote = false;
      rehydrateChain = rehydrateChain.then(async () => {
        if (!canWriteLocalData('conversations')) return;
        // 先落库本页待写数据：再水合会用库中快照合并内存态，
        // 若本页还有未冲刷的改动，读到的旧库会把它们从内存里挤掉。
        await conversationStorage.flushPending();
        if (!canWriteLocalData('conversations')) return;
        if (conversationStorage.didReadFail()) return;
        await useConversationsStore.persist.rehydrate();
      });
    };

    const scheduleRemoteRehydrate = () => {
      if (!isBoundAndHydrated()) return;
      pendingRemote = true;
      if (!canRehydrateNow()) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(runRehydrate, REMOTE_REHYDRATE_DEBOUNCE_MS);
    };

    const unsubscribeStorage = conversationStorage.subscribe(scheduleRemoteRehydrate);

    const unsubscribeChat = useChatStore.subscribe((state, previous) => {
      if (pendingRemote && previous.isLoading && !state.isLoading) {
        scheduleRemoteRehydrate();
      }
    });

    const handleVisibility = () => {
      if (pendingRemote && document.visibilityState === 'visible') {
        scheduleRemoteRehydrate();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      if (timer) clearTimeout(timer);
      unsubscribeStorage();
      unsubscribeChat();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, []);
  return null;
}
