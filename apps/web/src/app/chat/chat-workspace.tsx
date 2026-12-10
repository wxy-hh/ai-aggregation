// 标记为客户端组件（Next.js 15 App Router 特性）
// 这意味着这个组件会在浏览器中运行，可以使用 React Hooks 和浏览器 API
'use client';

// ============ 导入外部组件 ============
import React from 'react';
import { AppLayout } from '@/components/layout/app-layout';
import { AuthGuard } from '@/components/auth/auth-guard'; // 应用的整体布局组件（包含侧边栏、头部等）
import { MessageItem } from '@/components/chat/message-item'; // 单条聊天消息的展示组件
import { ChatInput } from '@/components/chat/chat-input'; // 聊天输入框组件（底部的输入区域）
import { ModelBrandIcon, resolveModelBrandProvider } from '@/components/chat/model-brand-icon';
import { ArtifactWorkspace } from '@/components/chat/artifacts/artifact-workspace'; // P1 交付物独立工作台（ADR-0015）
import { ArtifactWorkspaceDock } from '@/components/chat/artifacts/artifact-workspace-dock'; // 桌面端工作台容器（可拖拽调宽）
import { ComparisonView } from '@/components/chat/comparison/comparison-view'; // 并行对比视图（多模型）
import { ModelSelector } from '@/components/chat/comparison/model-selector'; // 多模型选择器（对比模式）
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';
// 跨模态接力：目标侧接收（引用条 + 预填 + 派生）
import { ReferenceBar } from '@/components/relay/reference-bar';
import { ReferenceSourcePreview } from '@/components/relay/reference-source-preview';
import { useRelayReceive } from '@/components/relay/use-relay-receive';
import { RELAY_COPY } from '@/lib/relay/copy';
import { isNearBottom } from '@/lib/utils/scroll';
import { useSettingsStore } from '@/stores/settings-store';
import { CAPABILITY_PACKS, type CitationAnchor } from '@repo/shared';
import { DocumentPreviewDrawer } from '@/app/knowledge/_components/document-preview-drawer';
import { ChatBatchDeleteDialog } from '@/app/chat/_components/chat-batch-delete-dialog';
import { collectDocumentAnchors } from '@/lib/chat/citation-anchors';
import type { MatchedCitationAnchor } from '@/types/citation';

// ============ 导入状态管理 Store ============
// 直接路径导入，避免桶文件把无关状态库打进代码块
import {
  useConversationsStore, // 会话列表与当前指针 Store
  useConversationsActions, // 会话 store 的原子操作方法
  type ChatMessage as ConvMessage, // 对话消息类型（别名为 ConvMessage）
} from '@/stores/conversations-store';
// 跨 store 的会话编排动作（切换、模式流转、新建、外部唤起、删除）统一由编排模块提供
import { conversationOrchestrator } from '@/stores/conversation-orchestrator';
import {
  useChatStore, // 当前单聊消息管理 Store（管理当前单聊的消息、发送与流式状态）
  type ProviderName, // AI 服务提供商类型（如 'xunfei'、'doubao'）
} from '@/stores/chat-store';

// 对比模式类型（'single' | 'compare'）
import type { ComparisonMode } from '@/types/comparison';

// ============ 导入 React Hooks ============
import { useRef, useEffect, useCallback, useState, useMemo } from 'react';
// useRef: 用于引用 DOM 元素或保存不触发重渲染的值
// useEffect: 用于处理副作用（如数据加载、订阅等）
// useCallback: 用于缓存函数，避免不必要的重新创建
// useState: 用于管理组件内部状态
// useMemo: 用于缓存计算结果，避免重复计算

// ============ 导入图标组件 ============
import {
  Plus, // 加号图标（新建对话按钮）
  Search, // 搜索图标（搜索历史对话）
  MessageSquare, // 消息方框图标（对话列表项）
  BarChart2, // 柱状图图标（页面标题）
  Trash2, // 垃圾桶图标（删除对话）
  Bot, // 机器人图标（欢迎页面）
  FileText, // 文件图标（功能卡片）
  Lightbulb, // 灯泡图标（功能卡片）
  ShieldCheck, // 盾牌图标（功能说明）
  Globe, // 地球图标（功能说明）
  FileEdit, // 编辑图标（功能卡片）
  PanelLeft,
  SlidersHorizontal,
  GitCompareArrows, // 对比图标（并行对比会话标识）
  Sparkles,
  Wrench,
  BookOpen,
  ArrowLeft,
} from 'lucide-react';

// ============ 导入工具函数 ============
import { cn } from '@/lib/utils'; // 用于合并 CSS 类名的工具函数
import { useShallow } from 'zustand/react/shallow'; // Zustand 的浅比较 Hook，用于优化性能

// ============ 模型配置常量 ============
// 定义所有支持的 AI 模型及其配置信息
// Record<ProviderName, ...> 表示这是一个对象，键是 ProviderName 类型
const MODELS: Record<ProviderName, { name: string; models: { id: string; label: string }[] }> = {
  // 讯飞星火模型配置
  xunfei: {
    name: '讯飞星火', // 显示名称
    models: [
      { id: 'lite', label: 'Spark Lite (免费)' }, // 免费版本
      { id: 'generalv3.5', label: 'Spark Max' }, // 标准版本
      { id: '4.0Ultra', label: 'Spark 4.0 Ultra' }, // 高级版本
    ],
  },
  // 豆包模型配置
  doubao: {
    name: '豆包', // 显示名称
    models: [
      { id: 'doubao-seed-evolving', label: 'Doubao-Seed-Evolving' }, // 最新版本
      { id: 'doubao-seed-2-0-pro-260215', label: 'Doubao Pro (专业级)' }, // 专业级版本
    ],
  },
  // DeepSeek 模型配置
  deepseek: {
    name: 'DeepSeek', // 显示名称
    models: [
      { id: 'deepseek-flash', label: 'DeepSeek Flash' }, // 官方高性价比模型
    ],
  },
};

/** 长按 650ms 防误触删除按钮（clip-path 红色进度填充） */
function HoldToDeleteButton({ onConfirm }: { onConfirm: () => void }) {
  const [holding, setHolding] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const confirmedRef = useRef(false);

  const cancelHold = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setHolding(false);
  }, []);

  useEffect(() => () => cancelHold(), [cancelHold]);

  return (
    <button
      type="button"
      aria-label="删除此对话"
      title="长按确认删除"
      onClick={(e) => {
        e.stopPropagation();
        if (!confirmedRef.current) {
          toast.info('请长按垃圾桶图标确认删除，防止误触');
        }
        confirmedRef.current = false;
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        confirmedRef.current = false;
        setHolding(true);
        timerRef.current = setTimeout(() => {
          confirmedRef.current = true;
          setHolding(false);
          onConfirm();
        }, 650);
      }}
      onPointerUp={cancelHold}
      onPointerLeave={cancelHold}
      onPointerCancel={cancelHold}
      className={cn(
        'hold-del-btn relative inline-flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-lg text-slate-400 transition-[opacity,color,background-color,transform] duration-[160ms] ease-out-expo active:scale-95',
        'opacity-70 [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-85 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-rose-500/10 [@media(hover:hover)_and_(pointer:fine)]:hover:text-rose-600 [@media(hover:hover)_and_(pointer:fine)]:hover:opacity-100',
        holding && 'is-holding opacity-100'
      )}
    >
      <Trash2 className="h-3.5 w-3.5" />
      <span className="hold-del-fill" aria-hidden="true">
        <Trash2 className="h-3.5 w-3.5" />
      </span>
    </button>
  );
}

/** 分组选择复选框：三态（全选 / 部分选中 / 未选），部分选中由原生 indeterminate 表达 */
function GroupSelectCheckbox({
  checked,
  indeterminate,
  onChange,
  label,
  testId,
}: {
  checked: boolean;
  indeterminate: boolean;
  onChange: () => void;
  label: string;
  testId?: string;
}) {
  const checkboxRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (checkboxRef.current) {
      checkboxRef.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  return (
    <input
      ref={checkboxRef}
      type="checkbox"
      checked={checked}
      onChange={onChange}
      aria-label={label}
      data-testid={testId}
      className="h-4 w-4 shrink-0 cursor-pointer accent-[#4a72f5]"
    />
  );
}

// ============ 对话模式分段控制器 ============
// 纯 transform: translateX 合成层位移 + 去黑化浅瓷白浮起滑块（严格对齐 MIGRATION.md）
export function ModeSegmentedControl({
  mode,
  onChange,
  id,
}: {
  mode: ComparisonMode;
  onChange: (mode: ComparisonMode) => void;
  id?: string;
}) {
  const isCompare = mode === 'compare';

  return (
    <div
      role="tablist"
      aria-label="对话模式切换"
      id={id}
      data-active={mode}
      className="relative grid min-w-[164px] flex-shrink-0 grid-cols-2 rounded-full border border-slate-900/[0.08] bg-slate-100/85 p-[3px] backdrop-blur-xl dark:border-white/[0.09] dark:bg-slate-900/80"
    >
      {/* 硬件加速滑动胶囊：纯 transform: translateX 合成层位移，去黑化改为浅瓷白浮起 */}
      <div
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute top-[3px] bottom-[3px] left-[3px] w-[calc(50%-3px)] rounded-full border border-slate-900/[0.06] bg-white shadow-[0_3px_10px_-3px_rgba(15,23,42,0.14),0_1px_2px_rgba(15,23,42,0.05)] transition-transform duration-[220ms] ease-in-out-expo dark:border-white/[0.12] dark:bg-white/[0.14] dark:shadow-[0_4px_12px_-4px_rgba(0,0,0,0.55)]',
          isCompare ? 'translate-x-full' : 'translate-x-0'
        )}
      />

      {/* 单聊选项 */}
      <button
        type="button"
        role="tab"
        aria-selected={!isCompare}
        onClick={() => onChange('single')}
        className={cn(
          'relative z-10 inline-flex min-h-[30px] items-center justify-center rounded-full px-3 text-xs font-semibold select-none outline-none transition-[color,transform] duration-[160ms] ease-out-expo active:scale-[0.97]',
          !isCompare
            ? 'text-slate-900 dark:text-slate-100'
            : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
        )}
      >
        单聊
      </button>

      {/* 并行对比选项 */}
      <button
        type="button"
        role="tab"
        aria-selected={isCompare}
        onClick={() => onChange('compare')}
        className={cn(
          'relative z-10 inline-flex min-h-[30px] items-center justify-center rounded-full px-3 text-xs font-semibold select-none outline-none transition-[color,transform] duration-[160ms] ease-out-expo active:scale-[0.97]',
          isCompare
            ? 'text-slate-900 dark:text-slate-100'
            : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
        )}
      >
        并行对比
      </button>
    </div>
  );
}

// ============ 聊天页面主组件 ============
// 这是整个聊天页面的核心组件，负责：
// 1. 管理对话列表（左侧边栏）
// 2. 显示当前对话的消息（中间区域）
// 3. 处理用户输入和发送消息（底部输入框）
// 4. 切换 AI 模型和对话
export default function ChatWorkspace() {
  // ============ 组件内部状态 ============

  // 控制模型选择器的显示/隐藏状态
  // showModelSelector 为 true 时，显示模型下拉列表
  const [showModelSelector, setShowModelSelector] = useState(false);
  const [showConversationDrawer, setShowConversationDrawer] = useState(false);
  const [showMobileModelDrawer, setShowMobileModelDrawer] = useState(false);

  // 搜索框的输入内容
  // 用于过滤左侧的历史对话列表
  const [searchQuery, setSearchQuery] = useState('');

  // ============ 侧边栏批量管理态（ADR-0076） ============
  // 进入管理态后会话图标原位让位给选择控件；已选集合跨搜索保留，
  // 但批量删除只作用于当前可见项，避免误删被搜索隐藏的会话。
  const [manageMode, setManageMode] = useState(false);
  const [selectedConversationIds, setSelectedConversationIds] = useState<Set<string>>(
    () => new Set()
  );
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [isBatchDeleting, setIsBatchDeleting] = useState(false);

  const enterManageMode = useCallback(() => {
    setManageMode(true);
    setSelectedConversationIds(new Set());
  }, []);

  const exitManageMode = useCallback(() => {
    setManageMode(false);
    setSelectedConversationIds(new Set());
    setBatchDeleteOpen(false);
  }, []);

  const toggleConversationSelection = useCallback((id: string) => {
    setSelectedConversationIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  /** 分组级全选/取消：作用域是该分组当前可见的会话 */
  const toggleGroupSelection = useCallback((ids: string[]) => {
    setSelectedConversationIds((previous) => {
      const next = new Set(previous);
      const allSelected = ids.length > 0 && ids.every((id) => next.has(id));
      ids.forEach((id) => {
        if (allSelected) {
          next.delete(id);
        } else {
          next.add(id);
        }
      });
      return next;
    });
  }, []);

  // Esc 立即退出管理态（键盘触发不加延迟动画）
  useEffect(() => {
    if (!manageMode) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // 确认弹窗打开时，Esc 归弹窗处理，不连带退出管理态并清空已选
        if (document.querySelector('[role="dialog"]')) return;
        event.preventDefault();
        exitManageMode();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [manageMode, exitManageMode]);

  // 知识库文档全文预览抽屉状态 (ADR-0025 / KB-CHAT-CITE)
  const [citationPreviewState, setCitationPreviewState] = useState<{
    isOpen: boolean;
    knowledgeBaseId: string | null;
    documentId: string | null;
    documentName?: string;
    documentVersion?: number;
    focusedAnchor?: {
      chunkIndex: number;
      headingPath?: string | null;
      pageNumber?: number | null;
    };
    allMatchedAnchors: MatchedCitationAnchor[];
    fallbackSnippet?: string;
  }>({
    isOpen: false,
    knowledgeBaseId: null,
    documentId: null,
    allMatchedAnchors: [],
  });

  // ============ Refs（引用） ============

  // 指向消息列表底部的 DOM 元素
  // 用于实现自动滚动到最新消息的功能
  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // 指向悬浮顶栏 Header 的 DOM 引用与实时高度，用于精准自适应消息滚动列表的顶部内边距（防遮挡）。
  // 必须用回调 ref + state 而非 useRef：组件首帧因 isLoaded 未就绪会走加载态分支、header 不渲染，
  // 依赖 [] 的 effect 会在 headerRef.current 为 null 时早退，ResizeObserver 永不挂载，
  // 导致 headerHeight 恒为 0、内联 paddingTop 从未生效、只剩静态兜底类名。
  // 回调 ref 在 commit 阶段（浏览器绘制前）同步测量，避免首帧用静态兜底值、测量完成后再跳变。
  const [headerHeight, setHeaderHeight] = useState<number>(0);
  const [headerEl, setHeaderEl] = useState<HTMLElement | null>(null);

  const measureHeader = useCallback((node: HTMLElement | null) => {
    setHeaderEl(node);
    if (node && node.offsetHeight > 0) {
      setHeaderHeight(node.offsetHeight);
    }
  }, []);

  useEffect(() => {
    if (!headerEl) return;
    const updateHeight = () => {
      if (headerEl.offsetHeight > 0) {
        setHeaderHeight(headerEl.offsetHeight);
      }
    };
    const ro = new ResizeObserver(updateHeight);
    ro.observe(headerEl);
    return () => ro.disconnect();
  }, [headerEl]);

  // 跟踪滚动容器当前是否处于底部（吸底判断，使用 ref 避免触发组件重新渲染）
  const isAtBottomRef = useRef(true);

  // 滚动容器滚动事件：监听用户是否处于底部（距离底部 <= 80px 视为在底部）
  const handleMessagesScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    isAtBottomRef.current = isNearBottom(e.currentTarget);
  }, []);

  // 指向模型选择器的 DOM 元素
  // 用于检测点击外部区域时关闭下拉列表
  const modelSelectorRef = useRef<HTMLDivElement>(null);

  // 标记页面是否已经初始化
  // 防止 useEffect 重复执行初始化逻辑
  const hasInitialized = useRef(false);

  // ============ 从 Conversations Store（编排中枢）获取状态和方法 ============
  // 会话中枢作为全局唯一的活动会话与模式权威（单一事实源 SSOT）

  // 获取所有对话列表（数组）
  const conversations = useConversationsStore((state) => state.conversations);

  // 获取当前激活的对话 ID
  const currentConversationId = useConversationsStore((state) => state.currentConversationId);

  // 获取数据是否已从本地存储加载完成的标志
  const isLoaded = useConversationsStore((state) => state.isLoaded);

  // 当前全局模式权威：单聊 / 并行对比
  const comparisonMode = useConversationsStore((state) => state.mode);
  const isCompareMode = comparisonMode === 'compare';

  // agent 模式开关（与输入坞的开关同源）：开启期间头部模型选择器置灰 ——
  // 此时它不再决定实际生效的模型（服务端强制豆包 seed），置灰是说真话而不是撒谎。
  const agentModeEnabled = useSettingsStore((state) => state.agentModeEnabled);

  // agent 开启时立即收起已展开的模型选择 UI：否则置灰的只是触发器，列表里的选项仍可点。
  useEffect(() => {
    if (!agentModeEnabled) return;
    setShowModelSelector(false);
    setShowMobileModelDrawer(false);
  }, [agentModeEnabled]);

  // 批量获取会话 store 的原子操作方法（浅比较优化）
  const {
    findEmptyConversation,
    getGroupedConversations,
    getCurrentConversation,
  } = useConversationsActions();

  // 跨 store 编排动作从编排模块取用（模块常量，非 hook 返回值）
  const {
    switchConversation,
    deleteConversation,
    switchMode,
    startNewSession,
  } = conversationOrchestrator;

  // 模式切换别名，兼容分段控制器命名
  const setComparisonMode = switchMode;

  // ============ 从 Chat Store 获取单聊状态和方法 ============
  // Chat Store 负责管理单聊会话的消息、流式输出、附件与发送状态
  const {
    messages,
    isLoading,
    error,
    provider,
    model,
    activeConversationId,
    reload,
    reset,
    artifacts,
    activeArtifactId,
    isWorkspaceOpen,
    setWorkspaceOpen,
  } = useChatStore(
    useShallow((state) => ({
      messages: state.messages,
      isLoading: state.isLoading,
      error: state.error,
      provider: state.provider,
      model: state.model,
      activeConversationId: state.activeConversationId,
      reload: state.reload,
      reset: state.reset,
      artifacts: state.artifacts,
      activeArtifactId: state.activeArtifactId,
      isWorkspaceOpen: state.isWorkspaceOpen,
      setWorkspaceOpen: state.setWorkspaceOpen,
    }))
  );

  // 仅将非图片资产（研报、表格、代码）视为工作台有效产物，避免生图结果污染工作台与触发分栏
  const validArtifacts = useMemo(
    () => (artifacts ?? []).filter((a) => a.type !== 'image'),
    [artifacts]
  );
  const hasArtifacts = validArtifacts.length > 0;
  // 移动端单视图双 Tab 模式（ADR-0060）
  const [mobileActiveTab, setMobileActiveTab] = useState<'chat' | 'artifacts'>('chat');

  // ============ 跨模态接力：对话目标接收 ============
  // 携文本/转写/报告段落接力到对话：引用条在输入坞上方，草稿经 externalDraft 预填，不自动发送
  const relay = useRelayReceive('chat');
  // 承载传给 ChatInput 的外部草稿（id 用于只消费一次）
  const [relayDraft, setRelayDraft] = useState<{ id: string; text: string } | null>(null);
  // 产物工作台「让模型重试」：把文本预填进输入框（复用外部草稿通道，只预填不自动发送）
  const prefillInputDraft = useCallback((text: string) => {
    setRelayDraft({ id: `artifact-retry-${Date.now()}`, text });
  }, []);
  // 承载传给 ChatInput 的外部图片附件（来自图像生成页接力，snapshotMediaUrl）
  const [relayAttachmentUrl, setRelayAttachmentUrl] = useState<string | null>(null);
  const [relayAttachmentSourceId, setRelayAttachmentSourceId] = useState<string | null>(null);
  // 查看来源快照预览
  const [relayPreviewOpen, setRelayPreviewOpen] = useState(false);
  // 接力到达且有文本快照时，若当前输入为空则直接预填，非空则由「填入输入框」显式触发
  const relayBundleText = relay.bundle?.items[0]?.snapshotText ?? '';
  const relayBundleMediaUrl = relay.bundle?.items[0]?.snapshotMediaUrl ?? '';
  // 接力到达：草稿与附件属于页面 UI 状态；落点保证与图片判定由编排命令完成
  useEffect(() => {
    if (!relay.initialized || !relay.bundle) return;
    if (!isLoaded) return;

    // 接力上下文进入输入框：文本作为用户引导句（可编辑），不自动发送
    if (relayBundleText && !relay.draft) {
      setRelayDraft({ id: relay.bundle.id, text: relayBundleText });
      relay.setDraft(relayBundleText);
    }

    // 落点保证（E-1 契约）、图片判定与自动切模型；命令幂等，重复执行不重复切换
    const { switchedModel, isImageRelay } =
      conversationOrchestrator.applyRelayArrival(relay.bundle);
    if (isImageRelay) {
      setRelayAttachmentUrl(relayBundleMediaUrl);
      setRelayAttachmentSourceId(relay.bundle.id);
    }
    if (switchedModel) {
      toast.success('已自动切换到豆包模型以支持图片附件');
    }
  }, [relay.initialized, relay.bundle?.id, isLoaded]);

  // ============ 错误提示全局监听 ============
  // 当对话发生异常时（如网络故障、提供方错误、配额超限），统一向用户弹出友好提示
  useEffect(() => {
    if (error) {
      toast.error(error.message || '请求失败，请稍后重试');
    }
  }, [error]);

  // ============ 计算属性（派生状态） ============
  // 这些值是从 Store 中的数据计算得出的，不需要单独存储

  // 获取当前激活的对话对象（包含完整信息）
  const currentConversation = getCurrentConversation();

  // 获取按时间分组的对话列表
  // 返回格式：[{ title: '今天', items: [...] }, { title: '昨天', items: [...] }, ...]
  const groupedConversations = getGroupedConversations();

  // ============ URL 参数处理（页面初始化逻辑） ============
  // 入口优先级、执行与 URL 清理统一由会话编排命令处理；
  // 页面只消费需要呈现的草稿预填文本，并在本页面生命周期内只执行一次
  useEffect(() => {
    if (!isLoaded || hasInitialized.current) return;
    hasInitialized.current = true;

    const { draftText } = conversationOrchestrator.enterChatFromUrl(
      window.location.search
    );
    if (draftText) {
      setRelayDraft({ id: `goal-${Date.now()}`, text: draftText });
    }
  }, [isLoaded]);

  // 点击外部关闭模型选择器
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (modelSelectorRef.current && !modelSelectorRef.current.contains(event.target as Node)) {
        setShowModelSelector(false);
      }
    }

    if (showModelSelector) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showModelSelector]);

  // 切换会话时重置吸底状态：加载历史会话应定位到最新消息
  // 声明顺序必须先于下方的自动滚动 effect，保证同一渲染周期内先重置再滚动
  useEffect(() => {
    isAtBottomRef.current = true;
  }, [activeConversationId]);

  // ============ 自动滚动到最新消息 ============
  // 在消息列表容器内滚动，避免误滚到外层布局；仅在吸底状态下执行
  // 流式期间使用 auto（即时滚动）避免每个 chunk 反复重启 smooth 平滑动画
  useEffect(() => {
    const scrollEl = messagesScrollRef.current;
    if (!scrollEl || !isAtBottomRef.current) return;
    scrollEl.scrollTo({
      top: scrollEl.scrollHeight,
      behavior: isLoading ? 'auto' : 'smooth',
    });
  }, [messages, isLoading]);

  // ============ 消息展示处理 ============
  const isEmptyChat = messages.length === 0;

  // ============ 发送消息处理函数 ============
  // 会话创建、接力两段式与附件清理统一由编排命令处理；
  // 页面只负责吸底滚动、接力图片的 UI 状态与输入框需要的布尔结果
  const handleSend = useCallback(async (content: string) => {
    // 发送消息即表达阅读到底的意图：强制将吸底标记置为 true 并立即滚动到底部
    isAtBottomRef.current = true;
    const scrollEl = messagesScrollRef.current;
    if (scrollEl) {
      scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: 'auto' });
    }

    const result = await conversationOrchestrator.sendChatMessage(content);
    // 成功才清理接力图片 UI 状态；失败/取消/早退保留引用允许原地重试
    if (result === 'sent') {
      setRelayAttachmentUrl(null);
      setRelayAttachmentSourceId(null);
      return true;
    }
    return false;
  }, []);

  // ============ 新建会话处理函数 ============
  // 用户点击"新建对话"按钮时调用，由中枢根据全局模式权威统一执行新建契约
  const handleNewConversation = useCallback(() => {
    startNewSession();
  }, [startNewSession]);

  // ============ 切换 AI 提供商和模型 ============
  // 用户在模型选择器中选择不同的模型时调用
  const handleSwitchProvider = useCallback(
    (newProvider: ProviderName, newModel: string) => {
      // 运行时 provider/model 与当前会话绑定由编排命令同时更新，
      // 保证下次加载或刷新该会话时使用正确的模型
      conversationOrchestrator.updateSessionModel(newProvider, newModel);
    },
    []
  );

  // ============ 打开知识库切片全文预览抽屉 ============
  const handleOpenCitation = useCallback(
    (anchor: CitationAnchor) => {
      // 同文档切片的聚合、去重、排序与空结果回退由纯函数处理
      const anchors = collectDocumentAnchors(messages, anchor);

      setCitationPreviewState({
        isOpen: true,
        knowledgeBaseId: anchor.knowledgeBaseId || null,
        documentId: anchor.documentId,
        documentName: anchor.documentName,
        documentVersion: anchor.documentVersion,
        focusedAnchor: {
          chunkIndex: anchor.chunkIndex,
          headingPath: anchor.headingPath,
          pageNumber: anchor.pageNumber,
        },
        allMatchedAnchors: anchors,
        fallbackSnippet: anchor.snippet,
      });
    },
    [messages]
  );

  // ============ 搜索过滤逻辑 ============
  // useMemo 用于缓存计算结果，避免每次渲染都重新计算
  // 只有当 groupedConversations 或 searchQuery 变化时，才会重新计算
  const filteredGroups = useMemo(() => {
    // 如果搜索框为空，直接返回所有分组
    if (!searchQuery.trim()) return groupedConversations;

    // 将搜索关键词转为小写，实现不区分大小写的搜索
    const lowerQuery = searchQuery.toLowerCase();

    // 过滤逻辑：
    return (
      groupedConversations
        .map((group) => ({
          ...group, // 保留分组的其他属性（如 title）
          // 过滤每个分组中的对话项
          // 只保留标题包含搜索关键词的对话
          items: group.items.filter((item) => item.title.toLowerCase().includes(lowerQuery)),
        }))
        // 过滤掉没有对话项的分组
        // 例如："今天"分组中没有匹配的对话，就不显示这个分组
        .filter((group) => group.items.length > 0)
    );
  }, [groupedConversations, searchQuery]); // 依赖项：对话列表或搜索关键词变化时重新计算

  // 批量操作的作用域是当前可见的会话：被搜索隐藏的已选项保留在集合中但不参与删除
  const visibleSelectedConversations = useMemo(
    () =>
      filteredGroups
        .flatMap((group) => group.items)
        .filter((item) => selectedConversationIds.has(item.id)),
    [filteredGroups, selectedConversationIds]
  );

  const handleConfirmBatchDelete = useCallback(async () => {
    const ids = visibleSelectedConversations.map((item) => item.id);
    if (ids.length === 0) return;
    setIsBatchDeleting(true);
    try {
      await conversationOrchestrator.deleteConversations(ids);
      toast.success(`已删除 ${ids.length} 条对话`);
      exitManageMode();
    } finally {
      setIsBatchDeleting(false);
    }
  }, [visibleSelectedConversations, exitManageMode]);

  // ============ 当前模型显示名称 ============
  // 根据当前选中的 provider 和 model，获取要显示的模型名称

  // 1. 获取当前提供商的配置信息
  const currentModelConfig = MODELS[provider];

  // 2. 查找当前模型的显示标签
  //    如果找不到，依次尝试：当前 model ID -> 第一个模型的标签 -> '未知模型'
  const currentModelLabel =
    currentModelConfig?.models.find((m) => m.id === model)?.label || // 查找匹配的模型标签
    model || // 如果找不到，使用 model ID
    currentModelConfig?.models[0]?.label || // 如果还找不到，使用第一个模型的标签
    '未知模型'; // 最后的兜底值

  // 3. 获取当前对话的标题
  //    如果没有对话或对话没有标题，显示"新对话"
  const currentTitle = currentConversation?.title || '新对话';

  // ============ 空状态快捷入口（四象限 Gradient Series 材质 + 业务分类标签） ============
  const quickActions = [
    {
      title: '生成周报框架',
      category: '汇报',
      description: '四板块 Markdown 模板，改填即用。',
      prompt:
        '请生成一份通用周报框架（Markdown），包含「本周完成」「关键数据与亮点」「遇到的问题」「下周计划」四个部分。每部分用项目符号列出 2～3 条示例占位内容，方便我直接改成自己的实际情况。',
      icon: FileEdit,
      themeClass: 'chat-gs-amber',
    },
    {
      title: '站会纪要模板',
      category: '会议',
      description: '议题、决议与待办清单结构化呈现。',
      prompt:
        '请给我一份适用于 30 分钟团队站会的会议纪要模板（Markdown 表格）。需包含：日期与参会人、议题列表、讨论要点、决议结论、待办事项（负责人 + 截止时间），并各填一行示例说明写法。',
      icon: FileText,
      themeClass: 'chat-gs-violet',
    },
    {
      title: '产品复盘提纲',
      category: '复盘',
      description: '上线后数据指标、根因与迭代建议。',
      prompt:
        '请列出一份「功能上线后产品复盘」的完整提纲，按顺序覆盖：复盘背景与目标、核心数据指标、用户反馈摘要、做得好的地方、问题与根因、经验教训、后续迭代建议。每个板块用 1～2 句话说明应写什么。',
      icon: BarChart2,
      themeClass: 'chat-gs-blue',
    },
    {
      title: '述职汇报结构',
      category: '晋升',
      description: '六大章节写什么、怎么写，务实不空泛。',
      prompt:
        '请设计一份季度述职汇报的文档结构（约 6 个章节），说明每章建议篇幅、核心要点和可写的示例要点。面向技术研发岗位，语气务实，避免空泛套话。',
      icon: Lightbulb,
      themeClass: 'chat-gs-green',
    },
  ] as const;

  const renderConversationList = (onSelect?: () => void) => (
    <>
      {/* 去黑化浅雾蓝瓷玻璃新建对话按钮 */}
      <button
        type="button"
        onClick={() => {
          handleNewConversation();
          onSelect?.();
        }}
        data-testid="new-conversation-button"
        className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[16px] border border-[#4a72f5]/[0.22] bg-[linear-gradient(135deg,rgba(235,245,255,0.92)_0%,rgba(238,242,255,0.92)_100%)] px-4 text-[13.5px] font-semibold text-[#2f55d4] shadow-[0_6px_16px_-10px_rgba(74,114,245,0.28),inset_0_1px_0_rgba(255,255,255,0.92)] select-none transition-[transform,border-color,box-shadow,color] duration-[160ms] ease-out-expo active:scale-[0.97] dark:border-[#7d98ff]/[0.34] dark:bg-[#5d7cfa]/[0.16] dark:text-[#dbeafe] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.10)] [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-[1px] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[#4a72f5]/[0.42] [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[0_10px_22px_-10px_rgba(74,114,245,0.34),inset_0_1px_0_rgba(255,255,255,0.96)]"
      >
        <Plus className="h-4 w-4" strokeWidth={2.4} />
        新建对话
      </button>

      {/* 搜索框上移至新建对话正下方（顺应自上而下动线） */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          placeholder="搜索历史对话..."
          aria-label="搜索历史对话"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="h-9 w-full rounded-[12px] border border-slate-900/[0.08] bg-slate-50/85 pl-8 pr-3 text-[12.5px] text-slate-900 outline-none caret-[#4a72f5] placeholder:text-slate-400 transition-[border-color,background-color,box-shadow] duration-[160ms] ease-out-expo focus:border-[#4a72f5]/[0.38] focus:bg-white focus:shadow-[0_0_0_3px_rgba(94,132,251,0.10)] dark:border-white/[0.09] dark:bg-[#0c101c]/80 dark:text-slate-100 dark:focus:border-[#7d98ff]/40 dark:focus:bg-[#121826]"
        />
      </div>

      <div className="custom-scrollbar flex-1 space-y-3.5 overflow-y-auto pr-0.5">
        {filteredGroups.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-400">
            {searchQuery ? '未找到匹配的对话' : '暂无对话记录'}
          </div>
        ) : (
          filteredGroups.map((group) => {
            const groupIds = group.items.map((item) => item.id);
            const groupSelectedCount = groupIds.filter((id) =>
              selectedConversationIds.has(id)
            ).length;
            const groupAllSelected =
              groupIds.length > 0 && groupSelectedCount === groupIds.length;
            const groupPartiallySelected =
              groupSelectedCount > 0 && !groupAllSelected;
            return (
            <div key={group.title}>
              {manageMode ? (
                <div className="flex min-h-[44px] items-center justify-between gap-2 px-2">
                  <label className="flex min-h-[44px] flex-1 cursor-pointer items-center gap-2">
                    <GroupSelectCheckbox
                      checked={groupAllSelected}
                      indeterminate={groupPartiallySelected}
                      onChange={() => toggleGroupSelection(groupIds)}
                      label={`全选${group.title}分组`}
                      testId={`select-group-${group.title}`}
                    />
                    <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      {group.title}
                    </span>
                  </label>
                  <span
                    className="shrink-0 text-[11px] tabular-nums text-slate-400 dark:text-slate-500"
                    data-testid={`group-selected-count-${group.title}`}
                  >
                    已选 {groupSelectedCount}/{groupIds.length}
                  </span>
                </div>
              ) : (
                <div className="px-2 pb-1.5 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                  {group.title}
                </div>
              )}
              <div className="space-y-1">
                {group.items.map((item) => {
                  const isActive = item.id === currentConversationId;
                  const isCompare = item.mode === 'compare';
                  const isSelected = selectedConversationIds.has(item.id);
                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      data-testid={`conversation-item-${item.id}`}
                      className={cn(
                        'group relative flex min-h-[40px] w-full cursor-pointer items-center gap-2 rounded-[12px] border px-2.5 py-2 pl-3 text-left text-[13px] transition-[background-color,color,border-color,transform] duration-[160ms] ease-out-expo active:scale-[0.985]',
                        manageMode && 'min-h-[44px]',
                        manageMode && isSelected
                          ? 'border-[#5e84fb]/[0.34] bg-[#5e84fb]/[0.08] font-semibold text-slate-900 dark:border-[#7d98ff]/[0.40] dark:bg-[#5d7cfa]/[0.14] dark:text-slate-100'
                          : isActive
                            ? 'border-[#5e84fb]/[0.28] bg-white font-semibold text-slate-900 shadow-[0_6px_18px_-12px_rgba(74,114,245,0.28)] dark:border-[#7d98ff]/[0.34] dark:bg-[#121826] dark:text-slate-100'
                            : 'border-transparent text-slate-600 dark:text-slate-400 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-slate-900/[0.04] [@media(hover:hover)_and_(pointer:fine)]:hover:text-slate-900 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:bg-white/[0.05] dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-slate-100'
                      )}
                      onClick={() => {
                        if (manageMode) {
                          toggleConversationSelection(item.id);
                          return;
                        }
                        switchConversation(item.id);
                        onSelect?.();
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          if (manageMode) {
                            toggleConversationSelection(item.id);
                            return;
                          }
                          switchConversation(item.id);
                          onSelect?.();
                        }
                      }}
                    >
                      {/* 左侧 3px 雾蓝渐变激活指示竖线 */}
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute left-[3px] top-[9px] bottom-[9px] w-[3px] rounded-full bg-[linear-gradient(180deg,#64d6ea,#4a72f5)]"
                        />
                      )}
                      {manageMode ? (
                        // label 包裹：把 14px 复选框的有效命中区扩到 44×44（input 是替换元素，伪元素扩展无效）
                        <label
                          className="-m-4 flex shrink-0 cursor-pointer items-center justify-center p-4"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleConversationSelection(item.id)}
                            aria-label={`选择会话 ${item.title}`}
                            data-testid={`select-conversation-${item.id}`}
                            className="h-3.5 w-3.5 cursor-pointer accent-[#4a72f5]"
                          />
                        </label>
                      ) : isCompare ? (
                        <GitCompareArrows
                          className={cn(
                            'h-3.5 w-3.5 shrink-0',
                            isActive ? 'text-[#4a72f5] dark:text-[#7d98ff]' : 'opacity-60'
                          )}
                        />
                      ) : (
                        <MessageSquare
                          className={cn(
                            'h-3.5 w-3.5 shrink-0',
                            isActive ? 'text-[#4a72f5] dark:text-[#7d98ff]' : 'opacity-60'
                          )}
                        />
                      )}
                      <span className="flex-1 truncate">{item.title}</span>
                      {isCompare && (
                        <span className="shrink-0 rounded-[6px] bg-[#7360ee]/[0.11] px-1.5 py-0.5 text-[10px] font-semibold text-[#6d5ce7] dark:bg-[#8b5cf6]/[0.17] dark:text-[#b8a5ff]">
                          对比
                        </span>
                      )}
                      {!manageMode && (
                        <HoldToDeleteButton onConfirm={() => deleteConversation(item.id)} />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            );
          })
        )}
      </div>

      <div className="mt-auto flex items-center justify-between gap-2 border-t border-slate-900/[0.08] pt-2 text-[11px] text-slate-400 dark:border-white/[0.09] dark:text-slate-500">
        {manageMode ? (
          <>
            <span data-testid="manage-selected-count" className="tabular-nums">
              已选 {visibleSelectedConversations.length} 条
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={exitManageMode}
                data-testid="manage-cancel-button"
                className="min-h-[44px] min-w-[44px] rounded-xl px-2.5 text-xs font-semibold text-slate-600 transition-colors duration-[160ms] ease-out-expo active:scale-[0.97] hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => setBatchDeleteOpen(true)}
                disabled={visibleSelectedConversations.length === 0}
                data-testid="manage-batch-delete-button"
                className="min-h-[44px] min-w-[44px] rounded-xl bg-rose-500 px-2.5 text-xs font-semibold text-white transition-[opacity,transform] duration-[160ms] ease-out-expo active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40"
              >
                删除
              </button>
            </div>
          </>
        ) : (
          <>
            <span>长按垃圾桶确认删除</span>
            <button
              type="button"
              onClick={enterManageMode}
              data-testid="sidebar-manage-button"
              className="min-h-[44px] min-w-[44px] rounded-xl px-2.5 text-xs font-semibold text-slate-600 transition-colors duration-[160ms] ease-out-expo active:scale-[0.97] hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
            >
              管理
            </button>
          </>
        )}
      </div>
    </>
  );

  const renderModelOptions = (onSelect?: () => void) =>
    (Object.entries(MODELS) as [ProviderName, (typeof MODELS)[ProviderName]][]).map(
      ([providerKey, config]) => (
        <div key={providerKey} className="px-2 py-1">
          <div className="text-xs text-slate-400 font-medium px-2 py-1">{config.name}</div>
          {config.models.map((m) => (
            <button
              key={m.id}
              onClick={() => {
                handleSwitchProvider(providerKey, m.id);
                setShowModelSelector(false);
                onSelect?.();
              }}
              className={cn(
                'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors',
                provider === providerKey && model === m.id
                  ? 'bg-[#5e84fb]/[0.11] font-semibold text-[#4a72f5] dark:bg-[#7d98ff]/[0.15] dark:text-[#7d98ff]'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
              )}
            >
              <ModelBrandIcon provider={providerKey} modelName={m.label} size={15} />
              <span className="truncate">{m.label}</span>
            </button>
          ))}
        </div>
      )
    );

  // ============ 加载状态显示 ============
  // 如果数据还没从本地存储加载完成，显示加载动画
  if (!isLoaded) {
    return (
      <AuthGuard>
        <AppLayout>
          <div className="flex items-center justify-center w-full h-full">
            {/* 旋转的加载动画 */}
            <div className="animate-spin w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full" />
          </div>
        </AppLayout>
      </AuthGuard>
    );
  }

  const activeBrandProvider = resolveModelBrandProvider(
    agentModeEnabled ? 'deepseek' : `${provider} ${model}`
  );

  return (
    <AuthGuard>
      <AppLayout>
        {/* 移动端 main 无确定高度（仅 min-h-screen），h-full 百分比链会失效导致壳体被内容撑爆；
            改为 100dvh 减去固定顶栏/底栏让位（变量来源 AppLayout），桌面端维持 h-full 原链路 */}
        <div className="chat-surface-shell relative flex min-h-0 w-full h-[calc(100dvh_-_var(--app-mobile-chrome-top)_-_var(--app-mobile-chrome-bottom))] lg:h-full lg:gap-[14px] lg:py-[14px] lg:pr-[18px] lg:pl-[6px]">
          {/* 左侧悬浮会话栏 */}
          <aside className="relative z-10 hidden lg:flex w-[264px] flex-shrink-0 flex-col gap-[11px] rounded-[26px] border border-white/80 bg-white/80 p-[14px] shadow-[0_18px_42px_-18px_rgba(30,58,138,0.11),0_2px_8px_rgba(15,23,42,0.03),inset_0_1px_0_rgba(255,255,255,0.65)] backdrop-blur-[22px] backdrop-saturate-150 dark:border-white/[0.13] dark:bg-[#0f1420]/80 dark:shadow-[0_22px_48px_-18px_rgba(0,0,0,0.62),inset_0_1px_0_rgba(255,255,255,0.08)]">
            {renderConversationList()}
          </aside>

          {/* 右侧主对话玻璃舞台 */}
          <div className="relative z-10 flex h-full min-h-0 flex-1 flex-col p-2.5 lg:p-0 min-w-0">
            <div className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-[28px] border border-white/80 bg-white/80 shadow-[0_18px_42px_-18px_rgba(30,58,138,0.11),0_2px_8px_rgba(15,23,42,0.03),inset_0_1px_0_rgba(255,255,255,0.65)] backdrop-blur-[22px] backdrop-saturate-150 dark:border-white/[0.13] dark:bg-[#0f1420]/80 dark:shadow-[0_22px_48px_-18px_rgba(0,0,0,0.62),inset_0_1px_0_rgba(255,255,255,0.08)]">
              {/* 头部：单行三段式精简毛玻璃顶栏 */}
              <header
                ref={measureHeader}
                className={cn(
                  'absolute inset-x-0 top-0 z-20 flex-none px-4 py-2.5 sm:px-5 sm:py-3',
                  'border-b border-slate-900/[0.08] bg-white/75 backdrop-blur-xl backdrop-saturate-150',
                  'dark:border-white/[0.09] dark:bg-[#0f1420]/80',
                  'transition-[border-color,background-color] duration-fast ease-out-expo'
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 min-w-0">
                  {/* 左段：移动端会话抽屉按钮 + 对话标题 + Origin-aware 模型胶囊
                      窄屏换行断点分两种情况（改动分段控件宽度或模型胶囊宽度时必须重算）：
                      ① 无产物页签：<600px 换行。单行可用宽度 = 视口 - 54px（顶栏 inset 22 + px-4 32），
                         固定控件 379px（分段控件 164 + 模型胶囊 143 + 间距 30）+ 标题设计上限 160px
                         = 539px → 视口 ≥593px，取 600px 留余量。
                      ② 有产物页签：<1024px 一律换行。产物页签只在 <lg 显示，此时右段最宽
                         = 产物页签 155 + 分段控件 164 + 模型胶囊 141 + 间距 16 = 476px，
                         与左段标题抢空间会把标题压成 0px（实测 600px 标题宽 0、640px 宽 1）。
                      换行后标题独占一行（360px 可用 306-44-10=252px），右段控件落到第二行右对齐。 */}
                  <div
                    className={cn(
                      'flex min-w-0 flex-1 items-center gap-2.5',
                      // 独占整行时必须同时归零 grow / 收掉 shrink，
                      // 否则 flex-1 简写的 basis:0% 会与 basis-full 打架，两段挤在同一行
                      'max-[599px]:basis-full max-[599px]:grow-0 max-[599px]:shrink-0',
                      hasArtifacts && 'max-[1023px]:basis-full max-[1023px]:grow-0 max-[1023px]:shrink-0'
                    )}
                  >
                    <button
                      type="button"
                      aria-label="打开会话列表"
                      onClick={() => setShowConversationDrawer(true)}
                      className="lg:hidden inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-900/[0.08] bg-white text-slate-700 transition-transform duration-[140ms] ease-out-expo active:scale-95 dark:border-white/10 dark:bg-[#121826] dark:text-slate-200"
                    >
                      <PanelLeft className="h-4 w-4" />
                    </button>

                    <h1
                      title={currentTitle}
                      className={cn(
                        'truncate text-[15px] font-bold leading-snug text-slate-900 dark:text-slate-100',
                        // 宽度上限必须与换行断点成对给出，二者不能同时用 sm:：
                        // ① 无产物页签：<600px 独占整行不设上限；≥600px 用 160/200px 设计上限。
                        // ② 有产物页签：<1024px 独占整行不设上限；≥1024px 仍用 200px 设计上限。
                        // 关键：产物态上限不能用 sm:（min-width:640px）——它与 max-[1023px] 在 640–1023px
                        // 区间同时命中，而 Tailwind 把命名 sm: 排在任意 max- 变体之后，会反压 max-w-none，
                        // 标题在两行布局里仍被截回 200px（实测 768px 产物态标题宽 200）。
                        hasArtifacts
                          ? 'max-[1023px]:max-w-none max-[1023px]:min-w-0 max-[1023px]:flex-1 min-[1024px]:max-w-[200px]'
                          : 'max-w-[160px] sm:max-w-[200px] max-[599px]:max-w-none max-[599px]:min-w-0 max-[599px]:flex-1'
                      )}
                    >
                      {currentTitle}
                    </h1>

                    <div className="hidden items-center gap-2 lg:flex">
                      {isCompareMode ? (
                        <ModelSelector variant="header" />
                      ) : (
                        <div className="relative" ref={modelSelectorRef}>
                          <button
                            type="button"
                            disabled={agentModeEnabled}
                            aria-expanded={showModelSelector}
                            title={
                              agentModeEnabled
                                ? 'Agent 模式由系统托管 DeepSeek Flash，关闭 Agent 后可自由切换'
                                : undefined
                            }
                            onClick={() => setShowModelSelector(!showModelSelector)}
                            className={cn(
                              'inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-[transform,border-color,color,background-color] duration-[160ms] ease-out-expo',
                              agentModeEnabled
                                ? 'cursor-default border-[#5e84fb]/[0.28] bg-[#5e84fb]/[0.11] text-[#4a72f5] dark:border-[#7d98ff]/[0.34] dark:bg-[#7d98ff]/[0.15] dark:text-[#7d98ff]'
                                : 'border-slate-900/[0.08] bg-white text-slate-600 active:scale-[0.97] dark:border-white/[0.09] dark:bg-[#121826] dark:text-slate-300 [@media(hover:hover)_and_(pointer:fine)]:hover:border-[#5e84fb]/[0.32] [@media(hover:hover)_and_(pointer:fine)]:hover:text-slate-900 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-white'
                            )}
                          >
                            <ModelBrandIcon
                              provider={agentModeEnabled ? 'deepseek' : provider}
                              modelName={agentModeEnabled ? 'DeepSeek Flash' : currentModelLabel}
                              size={15}
                            />
                            <span>
                              {agentModeEnabled ? 'DeepSeek Flash · Agent 托管' : currentModelLabel}
                            </span>
                            {!agentModeEnabled && (
                              <svg
                                className={cn(
                                  'h-3 w-3 text-slate-400 transition-transform duration-[160ms] ease-out-expo',
                                  showModelSelector && 'rotate-180'
                                )}
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                                strokeWidth={2.4}
                              >
                                <polyline points="6 9 12 15 18 9" />
                              </svg>
                            )}
                          </button>

                          {/* Origin-aware 模型下拉（transform-origin: top left） */}
                          {showModelSelector && (
                            <div
                              role="menu"
                              className="origin-top-left absolute left-0 top-[calc(100%+8px)] z-50 w-[252px] rounded-[20px] border border-slate-900/[0.08] bg-white/95 p-2 shadow-[0_18px_40px_-12px_rgba(15,23,42,0.16),0_2px_6px_rgba(15,23,42,0.06)] backdrop-blur-xl animate-in fade-in zoom-in-95 duration-150 dark:border-white/10 dark:bg-[#121826]/95 dark:shadow-[0_24px_48px_-12px_rgba(0,0,0,0.7)]"
                            >
                              {(
                                Object.entries(MODELS) as [
                                  ProviderName,
                                  (typeof MODELS)[ProviderName],
                                ][]
                              ).map(([providerKey, config]) => (
                                <div key={providerKey} className="mb-1 last:mb-0">
                                  <div className="px-2.5 pt-1.5 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                                    {config.name}
                                  </div>
                                  {config.models.map((m) => {
                                    const isSelected = provider === providerKey && model === m.id;
                                    return (
                                      <button
                                        key={m.id}
                                        type="button"
                                        onClick={() => {
                                          handleSwitchProvider(providerKey, m.id);
                                          setShowModelSelector(false);
                                        }}
                                        className={cn(
                                          'flex min-h-[36px] w-full items-center justify-between rounded-[11px] px-2.5 py-1.5 text-left text-[13px] transition-[background-color,color,transform] duration-[150ms] ease-out-expo active:scale-[0.98]',
                                          isSelected
                                            ? 'bg-[#5e84fb]/[0.11] font-semibold text-[#4a72f5] dark:bg-[#7d98ff]/[0.15] dark:text-[#7d98ff]'
                                            : 'font-medium text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.06] dark:hover:text-white'
                                        )}
                                      >
                                        <span className="flex items-center gap-2 truncate">
                                          <ModelBrandIcon provider={providerKey} modelName={m.label} size={15} />
                                          <span className="truncate">{m.label}</span>
                                        </span>
                                        {isSelected && (
                                          <span className="shrink-0 text-[11px] opacity-75">当前</span>
                                        )}
                                      </button>
                                    );
                                  })}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 中段：硬件加速 translateX 滑动分段器（单聊 / 并行对比） */}
                  <div className="hidden lg:flex">
                    <ModeSegmentedControl mode={comparisonMode} onChange={setComparisonMode} id="desktop" />
                  </div>

                  {/* 右段：工作台入口 + 移动端操作
                      窄屏下 basis-full 让右段独占一行并右对齐，flex-wrap 允许内部换行——
                      产物页签出现时本段内容最宽（实测 360px 下页签 155 + 分段控件 164 + 模型胶囊 44 = 379px，
                      超出可用 306px 达 73px）。
                      有产物页签时断点放宽到 <1024px：产物页签只在 <lg 显示，右段最宽达 476px，
                      与左段标题抢空间会把标题压成 0px（实测 600px 宽 0、640px 宽 1）。
                      换行后头部变高由 headerHeight 实测驱动，消息区 paddingTop 自动跟随。 */}
                  <div
                    className={cn(
                      'flex items-center gap-2',
                      'max-[599px]:basis-full max-[599px]:flex-wrap max-[599px]:justify-end',
                      hasArtifacts && 'max-[1023px]:basis-full max-[1023px]:flex-wrap max-[1023px]:justify-end'
                    )}
                  >
                    {/* 移动端专属双 Tab 切换器（ADR-0060）：点击热区严格 >= 44x44px */}
                    {!isCompareMode && hasArtifacts && (
                      <div className="flex lg:hidden items-center p-0.5 rounded-2xl bg-slate-100/90 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700/80">
                        <button
                          type="button"
                          data-testid="mobile-tab-chat"
                          onClick={() => setMobileActiveTab('chat')}
                          className={cn(
                            'min-h-[44px] min-w-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all select-none',
                            mobileActiveTab === 'chat'
                              ? 'bg-white dark:bg-slate-700 text-[#4a72f5] dark:text-[#7d98ff] shadow-sm'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                          )}
                        >
                          <MessageSquare className="w-4 h-4" />
                          <span>对话</span>
                        </button>
                        <button
                          type="button"
                          data-testid="mobile-tab-artifacts"
                          onClick={() => setMobileActiveTab('artifacts')}
                          className={cn(
                            'min-h-[44px] min-w-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all select-none',
                            mobileActiveTab === 'artifacts'
                              ? 'bg-white dark:bg-slate-700 text-[#4a72f5] dark:text-[#7d98ff] shadow-sm'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                          )}
                        >
                          <FileText className="w-4 h-4 text-[#4a72f5]" />
                          <span>交付物</span>
                          <span className="rounded-full bg-[#5e84fb]/15 px-1.5 py-0.5 text-[10px] text-[#4a72f5] dark:text-[#7d98ff]">
                            {validArtifacts.length}
                          </span>
                        </button>
                      </div>
                    )}

                    {/* 桌面端产物工作台切换按钮（ADR-0015） */}
                    {!isCompareMode && hasArtifacts && (
                      <button
                        type="button"
                        aria-label={isWorkspaceOpen ? '收起产物工作台' : '打开产物工作台'}
                        title={isWorkspaceOpen ? '收起产物工作台' : '打开产物工作台'}
                        onClick={() => setWorkspaceOpen(!isWorkspaceOpen)}
                        className={cn(
                          'hidden lg:inline-flex h-[34px] items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-all select-none',
                          isWorkspaceOpen
                            ? 'border-[#5e84fb]/40 bg-[#5e84fb]/[0.11] text-[#4a72f5] dark:border-[#7d98ff]/40 dark:bg-[#7d98ff]/[0.15] dark:text-[#7d98ff]'
                            : 'border-slate-900/[0.08] bg-white text-slate-700 hover:border-[#5e84fb]/30 dark:border-white/10 dark:bg-[#121826] dark:text-slate-200'
                        )}
                      >
                        <FileText className="w-3.5 h-3.5 text-[#4a72f5]" />
                        <span className="hidden sm:inline">工作台</span>
                        <span className="rounded-full bg-[#5e84fb]/15 px-1.5 text-[10px] text-[#4a72f5] dark:text-[#7d98ff]">
                          {validArtifacts.length}
                        </span>
                      </button>
                    )}

                    {/* 窄屏模式切换 */}
                    <div className="lg:hidden">
                      <ModeSegmentedControl mode={comparisonMode} onChange={setComparisonMode} id="mobile" />
                    </div>

                    {isCompareMode ? (
                      <div className="lg:hidden">
                        <ModelSelector variant="header" />
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-label="打开模型选择"
                        disabled={agentModeEnabled}
                        title={
                          agentModeEnabled
                            ? 'Agent 模式由系统托管 DeepSeek Flash，此处暂不可切换'
                            : undefined
                        }
                        onClick={() => setShowMobileModelDrawer(true)}
                        className={cn(
                          'lg:hidden inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors',
                          agentModeEnabled
                            ? 'cursor-not-allowed border-[#5e84fb]/25 bg-[#5e84fb]/[0.08] text-[#4a72f5]/70 dark:text-[#7d98ff]/70'
                            : 'border-slate-900/[0.08] bg-white text-slate-600 dark:border-white/10 dark:bg-[#121826] dark:text-slate-300'
                        )}
                      >
                        <SlidersHorizontal className="w-4 h-4" />
                        {/* 窄屏顶栏装不下「会话按钮 44 + 分段控件 164 + 完整模型名胶囊 141 + 间距 18 = 367px」，
                            实测可用宽度只有 306–336px（360/375/390px 视口），左段被 flex-1 min-w-0 压到 13px
                            后会话按钮会溢出压住分段控件。<420px 只留图标保证 44×44 热区与零重叠，
                            420px 起（可用 366px，模型名按 max-w-[100px] 封顶仍余 2px）恢复完整模型名 */}
                        <span className="hidden max-w-[100px] truncate min-[420px]:inline">
                          {currentModelLabel}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              </header>

              {isCompareMode ? (
                <ComparisonView headerHeight={headerHeight} />
              ) : (
                <>
                  {/* 消息滚动区域外壳 */}
                  <div className="relative min-h-0 flex-1">
                    <div
                      ref={messagesScrollRef}
                      data-testid="messages-scroll-container"
                      onScroll={handleMessagesScroll}
                      style={{
                        paddingTop: headerHeight > 0 ? `${headerHeight + 16}px` : undefined,
                      }}
                      className={cn(
                        'h-full w-full overflow-y-auto overscroll-y-contain custom-scrollbar',
                        // 顶栏内边距兜底：headerHeight 由回调 ref + ResizeObserver 实时测量，
                        // 静态类名只在首帧测量完成前兜底。空态窄屏顶栏实测 65px，取 65 + 16 = 81px；
                        // 非空态保留 116px，覆盖产物页签出现后更高的顶栏，避免消息被顶栏遮挡
                        isEmptyChat
                          ? 'bg-transparent px-4 pb-4 pt-[81px] sm:px-6 sm:pb-5 sm:pt-[124px]'
                          : 'bg-transparent px-4 pt-[116px] pb-[4.5rem] sm:px-6 sm:pt-[124px] sm:pb-20'
                      )}
                    >
                    {isEmptyChat ? (
                      <div className="mx-auto flex min-h-full w-full max-w-[974px] flex-col justify-center gap-3 py-2 sm:gap-[18px]">
                        {agentModeEnabled ? (
                          <>
                            {/* Agent 模式雾蓝极光 Hero + 托管模型 Lobe Icon + 工具角标
                                窄屏（<640px）整体隐藏：输入坞在流内占 193px（安全区 + 输入框 + 工具行 + 提示语），
                                360px 视口留给内容区仅 348px，要让首卡 CTA 完整露出必须省掉 Hero 的 90px。
                                Hero 属说明性内容，窄屏隐藏后首屏直接是能力包卡（移动端细则「控制首屏信息密度」）。 */}
                            <section className="chat-hero-surface hidden flex-col items-start justify-between gap-5 px-5 py-4 sm:flex sm:flex-row sm:items-center sm:px-7 sm:py-6">
                              <div className="relative z-10">
                                <span className="mb-2.5 inline-flex items-center gap-1.5 rounded-full border border-white/90 bg-white/75 px-3 py-1 text-[11px] font-bold tracking-[0.02em] text-[#2f55d4] backdrop-blur-md dark:border-white/15 dark:bg-white/10 dark:text-[#dbeafe]">
                                  <Wrench className="h-3 w-3" />
                                  <span>Agent 场景能力包</span>
                                </span>
                                <h2 className="text-[22px] font-extrabold tracking-[-0.02em] text-slate-900 dark:text-slate-50">
                                  自主检索、编排与产物交付
                                </h2>
                                <p className="mt-1.5 max-w-[48ch] text-[13px] leading-[1.55] text-slate-900/75 dark:text-[#a6aed2]">
                                  已开启 Agent 模式（头部模型胶囊已切换为只读托管态），点选下方能力包即可载入结构化模板。
                                </p>
                              </div>

                              <div
                                aria-hidden="true"
                                className="relative z-10 hidden shrink-0 items-center rounded-[20px] border border-white/90 bg-white/65 p-1.5 shadow-[0_10px_26px_-14px_rgba(74,114,245,0.28),inset_0_1px_0_rgba(255,255,255,0.92)] backdrop-blur-md dark:border-slate-400/20 dark:bg-slate-900/55 sm:inline-flex"
                              >
                                <div className="relative flex h-12 w-12 items-center justify-center rounded-[15px] border border-[#4a72f5]/35 bg-[linear-gradient(145deg,rgba(255,255,255,0.96),rgba(244,248,255,0.9))] shadow-[0_0_0_2.5px_rgba(94,132,251,0.14),0_8px_18px_-8px_rgba(74,114,245,0.36)] dark:bg-[linear-gradient(145deg,rgba(30,41,59,0.92),rgba(15,23,42,0.88))]">
                                  <ModelBrandIcon provider="deepseek" modelName="DeepSeek Flash" size={25} />
                                  <span className="absolute -right-[3px] -bottom-[3px] flex h-4 w-4 items-center justify-center rounded-[6px] border-[1.5px] border-white bg-[linear-gradient(135deg,#4a72f5,#64d6ea)] text-white shadow-[0_2px_6px_rgba(74,114,245,0.38)] dark:border-[#131c31]">
                                    <Wrench className="h-2.5 w-2.5" strokeWidth={2.6} />
                                  </span>
                                </div>
                              </div>
                            </section>

                            {/* 场景能力包网格（Gradient Series 卡片材质） */}
                            <div
                              className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3"
                              data-testid="capability-packs-grid"
                            >
                              {CAPABILITY_PACKS.map((pack) => {
                                const isResearch = pack.key === 'deep-research';
                                const isKnowledgeQa = pack.key === 'knowledge-qa';
                                const PackIcon = isResearch ? Search : isKnowledgeQa ? BookOpen : FileText;
                                const themeClass = isResearch
                                  ? 'chat-gs-blue'
                                  : isKnowledgeQa
                                    ? 'chat-gs-green'
                                    : 'chat-gs-violet';
                                return (
                                  <button
                                    key={pack.key}
                                    type="button"
                                    data-testid={`capability-pack-card-${pack.key}`}
                                    onClick={() => {
                                      conversationOrchestrator.updateSessionCapabilityPack(pack.key);
                                      setRelayDraft({
                                        id: `pack-${pack.key}-${Date.now()}`,
                                        text: pack.promptTemplate,
                                      });
                                    }}
                                    className={cn(
                                      'chat-gs-card group flex cursor-pointer flex-col justify-between gap-3.5 p-[18px] sm:p-5 text-left select-none',
                                      themeClass
                                    )}
                                  >
                                    <div>
                                      <div className="mb-2.5 flex items-center justify-between gap-2.5">
                                        <span
                                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] border border-[rgba(var(--glow,94,132,251),0.14)] dark:border-white/10"
                                          style={{
                                            background: 'var(--accent-bg)',
                                            color: 'var(--accent-fg)',
                                          }}
                                        >
                                          <PackIcon className="h-[18px] w-[18px]" />
                                        </span>
                                        <span className="rounded-full border border-slate-900/[0.08] bg-slate-50/85 px-2.5 py-0.5 text-[11px] font-semibold text-slate-500 dark:border-white/10 dark:bg-slate-800/80 dark:text-slate-400">
                                          {pack.maxSteps} 步探索上限
                                        </span>
                                      </div>

                                      <div className="text-[15px] font-bold text-slate-900 dark:text-slate-100">
                                        {pack.name}
                                      </div>
                                      <div className="mt-1 text-[12.5px] leading-[1.55] text-slate-600 dark:text-[#a6aed2]">
                                        {pack.description}
                                      </div>
                                    </div>

                                    <div className="flex items-center justify-between gap-3">
                                      <span className="chat-gs-cta flex min-w-0 items-center justify-center text-center text-[12.5px] leading-tight font-semibold whitespace-nowrap">
                                        <span className="truncate">载入模板</span>
                                      </span>
                                      <span
                                        className="chat-gs-arrow flex shrink-0 items-center justify-center [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5"
                                        aria-hidden="true"
                                      >
                                        <svg
                                          width="15"
                                          height="15"
                                          viewBox="0 0 24 24"
                                          fill="none"
                                          stroke="currentColor"
                                          strokeWidth="2.4"
                                          aria-hidden="true"
                                        >
                                          <line x1="5" y1="12" x2="19" y2="12" />
                                          <polyline points="12 5 19 12 12 19" />
                                        </svg>
                                      </span>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </>
                        ) : (
                          <>
                            {/* 单聊常规空态 Hero + 右侧 3 模型 Lobe Icons 轻雾玻璃卡组
                                窄屏（<640px）整体隐藏，规则与 Agent 模式 Hero 一致。 */}
                            <section className="chat-hero-surface hidden flex-col items-start justify-between gap-5 px-5 py-4 sm:flex sm:flex-row sm:items-center sm:px-7 sm:py-6">
                              <div className="relative z-10">
                                <span className="mb-2.5 inline-flex items-center gap-1.5 rounded-full border border-white/90 bg-white/75 px-3 py-1 text-[11px] font-bold tracking-[0.02em] text-[#2f55d4] backdrop-blur-md dark:border-white/15 dark:bg-white/10 dark:text-[#dbeafe]">
                                  Mist Blue · 智能对话
                                </span>
                                <h2 className="text-[22px] font-extrabold tracking-[-0.02em] text-slate-900 dark:text-slate-50">
                                  今天想一起解决什么？
                                </h2>
                                <p className="mt-1.5 max-w-[48ch] text-[13px] leading-[1.55] text-slate-900/75 dark:text-[#a6aed2]">
                                  复用首页雾蓝轻雾与星芒微纹材质，支持多模型切换、图文附件理解与产物工作台联动。
                                </p>
                              </div>

                              {/* 3 模型 Lobe Icons 轻雾玻璃卡组（点击切换并与顶部模型下拉双向同步） */}
                              <div
                                role="group"
                                aria-label="快速切换对话模型"
                                className="relative z-10 inline-flex shrink-0 items-center gap-2 rounded-[20px] border border-white/90 bg-white/65 p-1.5 shadow-[0_10px_26px_-14px_rgba(74,114,245,0.28),inset_0_1px_0_rgba(255,255,255,0.92)] backdrop-blur-md dark:border-slate-400/20 dark:bg-slate-900/55 dark:shadow-[0_12px_26px_-12px_rgba(0,0,0,0.55)]"
                              >
                                {(
                                  [
                                    {
                                      brand: 'doubao' as const,
                                      providerKey: 'doubao' as ProviderName,
                                      modelId: 'doubao-seed-2-0-pro-260215',
                                      label: '切换为 Doubao Pro',
                                    },
                                    {
                                      brand: 'deepseek' as const,
                                      providerKey: 'deepseek' as ProviderName,
                                      modelId: 'deepseek-flash',
                                      label: '切换为 DeepSeek Flash',
                                    },
                                    {
                                      brand: 'spark' as const,
                                      providerKey: 'xunfei' as ProviderName,
                                      modelId: '4.0Ultra',
                                      label: '切换为 Spark 4.0 Ultra',
                                    },
                                  ]
                                ).map((item) => {
                                  const isSelected = activeBrandProvider === item.brand;
                                  return (
                                    <button
                                      key={item.brand}
                                      type="button"
                                      title={item.label}
                                      aria-label={item.label}
                                      aria-pressed={isSelected}
                                      onClick={() => handleSwitchProvider(item.providerKey, item.modelId)}
                                      className={cn(
                                        'flex h-[42px] w-[42px] items-center justify-center rounded-[14px] border bg-[linear-gradient(145deg,rgba(255,255,255,0.96),rgba(244,248,255,0.9))] transition-[transform,opacity] duration-200 ease-out-expo active:scale-[0.97] dark:bg-[linear-gradient(145deg,rgba(30,41,59,0.92),rgba(15,23,42,0.88))]',
                                        isSelected
                                          ? 'opacity-100 border-[#4a72f5]/35 shadow-[0_0_0_2.5px_rgba(94,132,251,0.14),0_8px_18px_-8px_rgba(74,114,245,0.36)]'
                                          : 'opacity-70 border-slate-900/[0.06] dark:border-slate-400/15 [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-[1px] [@media(hover:hover)_and_(pointer:fine)]:hover:opacity-100'
                                      )}
                                    >
                                      <ModelBrandIcon provider={item.brand} size={22} />
                                    </button>
                                  );
                                })}
                              </div>
                            </section>

                            {/* 四象限 Gradient Series 快捷卡 */}
                            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                              {quickActions.map((action) => {
                                const ActionIcon = action.icon;
                                return (
                                  <button
                                    key={action.title}
                                    type="button"
                                    onClick={() => {
                                      setRelayDraft({
                                        id: `quick-${action.title}-${Date.now()}`,
                                        text: action.prompt,
                                      });
                                    }}
                                    className={cn(
                                      'chat-gs-card group flex cursor-pointer flex-col justify-between gap-3.5 p-[18px] sm:p-5 text-left select-none',
                                      action.themeClass
                                    )}
                                  >
                                    <div>
                                      <div className="mb-2.5 flex items-center justify-between gap-2.5">
                                        <span
                                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] border border-[rgba(var(--glow,94,132,251),0.14)] dark:border-white/10"
                                          style={{
                                            background: 'var(--accent-bg)',
                                            color: 'var(--accent-fg)',
                                          }}
                                        >
                                          <ActionIcon className="h-[18px] w-[18px]" />
                                        </span>
                                        <span className="rounded-full border border-slate-900/[0.08] bg-slate-50/85 px-2.5 py-0.5 text-[11px] font-semibold text-slate-500 dark:border-white/10 dark:bg-slate-800/80 dark:text-slate-400">
                                          {action.category}
                                        </span>
                                      </div>

                                      <div className="text-[15px] font-bold text-slate-900 dark:text-slate-100">
                                        {action.title}
                                      </div>
                                      <div className="mt-1 text-[12.5px] leading-[1.55] text-slate-600 dark:text-[#a6aed2]">
                                        {action.description}
                                      </div>
                                    </div>

                                    <div className="flex items-center justify-between gap-3">
                                      <span className="chat-gs-cta flex min-w-0 items-center justify-center text-center text-[12.5px] leading-tight font-semibold whitespace-nowrap">
                                        <span className="truncate">填入模板</span>
                                      </span>
                                      <span
                                        className="chat-gs-arrow flex shrink-0 items-center justify-center [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5"
                                        aria-hidden="true"
                                      >
                                        <svg
                                          width="15"
                                          height="15"
                                          viewBox="0 0 24 24"
                                          fill="none"
                                          stroke="currentColor"
                                          strokeWidth="2.4"
                                          aria-hidden="true"
                                        >
                                          <line x1="5" y1="12" x2="19" y2="12" />
                                          <polyline points="12 5 19 12 12 19" />
                                        </svg>
                                      </span>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </>
                        )}
                      </div>
                    ) : (
                      // 消息列：桌面端限制阅读列宽
                      <div className="mx-auto flex w-full max-w-[780px] flex-col pb-4">
                        {messages.map((msg, i) => {
                          // 「重新生成」仅挂在最后一条 AI 消息上：线性会话只允许重生成最后一轮（防中间轮截断丢消息）
                          const isLastAssistant =
                            msg.role === 'assistant' && i === messages.length - 1;
                          const prevUser = isLastAssistant
                            ? [...messages.slice(0, i)].reverse().find((m) => m.role === 'user')
                            : undefined;
                          return (
                            <MessageItem
                              key={msg.id}
                              message={msg}
                              onRegenerate={
                                isLastAssistant && prevUser
                                  ? () => void reload(prevUser.id)
                                  : undefined
                              }
                              onOpenCitation={handleOpenCitation}
                            />
                          );
                        })}
                        <div ref={messagesEndRef} />
                      </div>
                    )}
                  </div>

                  {/* 底部过渡，仅柔化输入坞背景与消息列表的衔接，不遮挡消息内容 */}
                  {!isEmptyChat && (
                    <div
                      className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-8 bg-gradient-to-t from-[rgba(248,250,252,0.9)] via-[rgba(248,250,252,0.45)] to-transparent dark:from-[rgba(15,23,42,0.88)] dark:via-[rgba(15,23,42,0.35)]"
                      aria-hidden
                    />
                  )}
                </div>

                  {/* 接力引用条：模型标签与输入框之间（REQ-007） */}
                  {(relay.bundle || relay.replaceCandidate || relay.isInvalid) && (
                    <div className="relative z-10 flex-none px-4 pt-2 sm:px-5">
                      {relay.replaceCandidate ? (
                        <ReferenceBar
                          bundle={relay.replaceCandidate.incoming}
                          isReplaceCandidate
                          onConfirmReplace={relay.confirmReplace}
                          onCancelReplace={relay.cancelReplace}
                          onRemove={relay.remove}
                        />
                      ) : relay.bundle ? (
                        <ReferenceBar
                          bundle={relay.bundle}
                          onViewSource={() => setRelayPreviewOpen(true)}
                          onRemove={() => {
                            const bundleId = relay.bundle?.id;
                            relay.remove();
                            // 同步清理对话输入框中的接力图片附件
                            setRelayAttachmentUrl(null);
                            setRelayAttachmentSourceId(null);
                            if (bundleId && useChatStore.getState().attachment?.sourceId === bundleId) {
                              useChatStore.getState().setAttachment(null);
                            }
                          }}
                          showFill={Boolean(relayBundleText) && !relayDraft}
                          fillLabel={RELAY_COPY.referenceBar.fillInput}
                          onFill={() => {
                            if (relay.bundle) {
                              setRelayDraft({ id: relay.bundle.id, text: relayBundleText });
                              relay.setDraft(relayBundleText);
                            }
                          }}
                        />
                      ) : (
                        <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500 dark:border-white/10 dark:bg-slate-900">
                          {RELAY_COPY.referenceBar.invalid}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 移动端底部轻量浮动横幅（ADR-0060）：点击切换到交付物视图 */}
                  {!isCompareMode && hasArtifacts && mobileActiveTab === 'chat' && (
                    <div className="relative z-10 flex-none px-4 pt-1 sm:px-5 lg:hidden">
                      <button
                        type="button"
                        data-testid="mobile-artifact-floating-banner"
                        onClick={() => setMobileActiveTab('artifacts')}
                        className="w-full min-h-[44px] flex items-center justify-between px-4 py-2.5 rounded-2xl border border-blue-200/80 bg-blue-50/90 text-blue-700 dark:border-blue-800/40 dark:bg-blue-950/60 dark:text-blue-300 shadow-sm transition-transform active:scale-[0.98]"
                      >
                        <div className="flex items-center gap-2 text-xs font-medium">
                          <FileText className="w-4 h-4 text-blue-500" />
                          <span>已生成交付物，点击切换查看</span>
                        </div>
                        <span className="rounded-full bg-blue-200/80 dark:bg-blue-800/60 px-2 py-0.5 text-xs font-semibold">
                          {validArtifacts.length}
                        </span>
                      </button>
                    </div>
                  )}

                  {/* 输入坞：与主卡片同层背景；底部留白兼顾安全区与桌面拇指区 */}
                  <div className="relative z-10 flex-none px-4 pt-2 pb-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] sm:px-5 sm:pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)]">
                    <ChatInput
                      onSend={handleSend}
                      isLoading={isLoading}
                      // 草稿按会话隔离（2026-10-15 评审 H5）：切换会话时各自暂存/还原
                      draftKey={activeConversationId}
                      externalDraft={relayDraft}
                      onExternalDraftConsumed={() => setRelayDraft(null)}
                      externalAttachmentUrl={relayAttachmentUrl}
                      externalAttachmentSourceId={relayAttachmentSourceId}
                      onExternalAttachmentConsumed={() => {
                        setRelayAttachmentUrl(null);
                        setRelayAttachmentSourceId(null);
                      }}
                    />
                  </div>

                  {/* 接力来源快照预览（只读） */}
                  <ReferenceSourcePreview
                    open={relayPreviewOpen}
                    onOpenChange={setRelayPreviewOpen}
                    item={relay.bundle?.items[0] ?? null}
                  />
                </>
              )}
            </div>
          </div>

          {/* 桌面端 Artifacts 工作台：单聊模式、展开且有产物时常驻双栏（ADR-0015） */}
          {!isCompareMode && isWorkspaceOpen && hasArtifacts && (
            <ArtifactWorkspaceDock onPrefillInput={prefillInputDraft} />
          )}
        </div>

        {/* 移动端单视图 Artifacts 交付物模式（ADR-0060） */}
        {!isCompareMode && hasArtifacts && mobileActiveTab === 'artifacts' && (
          <div className="fixed inset-0 z-40 flex flex-col bg-white dark:bg-slate-900 lg:hidden pt-[var(--app-mobile-chrome-top)] pb-[calc(var(--app-mobile-chrome-bottom)+env(safe-area-inset-bottom,0px))] overflow-y-auto overflow-x-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm sticky top-0 z-10">
              <button
                type="button"
                data-testid="mobile-artifact-back-button"
                onClick={() => setMobileActiveTab('chat')}
                className="min-h-[44px] min-w-[44px] flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>返回对话</span>
              </button>
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                交付物 ({validArtifacts.length})
              </div>
              <div className="min-w-[44px]" />
            </div>
            <div className="flex-1 p-3">
              <ArtifactWorkspace
                isMobile={true}
                onPrefillInput={(draft) => {
                  prefillInputDraft(draft);
                  setMobileActiveTab('chat');
                }}
              />
            </div>
          </div>
        )}

        {/* 侧边栏批量删除的二次确认弹窗 */}
        <ChatBatchDeleteDialog
          open={batchDeleteOpen}
          titles={visibleSelectedConversations.map((item) => item.title)}
          count={visibleSelectedConversations.length}
          deleting={isBatchDeleting}
          onOpenChange={setBatchDeleteOpen}
          onConfirm={() => {
            void handleConfirmBatchDelete();
          }}
        />

        <Dialog
          open={showConversationDrawer}
          onOpenChange={(open) => {
            setShowConversationDrawer(open);
            // 关闭移动端会话抽屉时退出管理态并清空已选
            if (!open && manageMode) exitManageMode();
          }}
        >
          <DialogContent className="inset-x-0 bottom-0 top-auto w-full max-w-none translate-x-0 translate-y-0 rounded-t-[28px] rounded-b-none border-0 bg-white p-0 data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom dark:bg-slate-950 lg:hidden">
            <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
              <DialogTitle className="text-left text-base font-semibold text-slate-900 dark:text-white">
                对话列表
              </DialogTitle>
              <DialogDescription className="mt-1 text-left text-sm text-slate-500 dark:text-slate-400">
                在移动端快速切换历史会话
              </DialogDescription>
            </div>
            <div className="max-h-[78vh] overflow-y-auto custom-scrollbar p-4 flex flex-col gap-4">
              {renderConversationList(() => setShowConversationDrawer(false))}
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={showMobileModelDrawer} onOpenChange={setShowMobileModelDrawer}>
          <DialogContent className="inset-x-0 bottom-0 top-auto w-full max-w-none translate-x-0 translate-y-0 rounded-t-[28px] rounded-b-none border-0 bg-white p-0 data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom dark:bg-slate-950 lg:hidden">
            <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
              <DialogTitle className="text-left text-base font-semibold text-slate-900 dark:text-white">
                模型选择
              </DialogTitle>
              <DialogDescription className="mt-1 text-left text-sm text-slate-500 dark:text-slate-400">
                选择当前对话使用的模型与提供商
              </DialogDescription>
            </div>
            <div className="max-h-[78vh] overflow-y-auto custom-scrollbar px-4 py-4">
              {renderModelOptions(() => setShowMobileModelDrawer(false))}
            </div>
          </DialogContent>
        </Dialog>

        {/* 知识库文档全文预览与切片定位高亮抽屉 (ADR-0025 / KB-CHAT-CITE) */}
        <DocumentPreviewDrawer
          open={citationPreviewState.isOpen}
          onOpenChange={(open) =>
            setCitationPreviewState((prev) => ({ ...prev, isOpen: open }))
          }
          knowledgeBaseId={citationPreviewState.knowledgeBaseId || ''}
          documentId={citationPreviewState.documentId || ''}
          documentName={citationPreviewState.documentName}
          documentVersion={citationPreviewState.documentVersion}
          focusedAnchor={citationPreviewState.focusedAnchor}
          allMatchedAnchors={citationPreviewState.allMatchedAnchors}
          onSelectAnchor={(targetAnchor) => {
            setCitationPreviewState((prev) => ({
              ...prev,
              focusedAnchor: {
                chunkIndex: targetAnchor.chunkIndex,
                headingPath: targetAnchor.headingPath,
                pageNumber: targetAnchor.pageNumber,
              },
            }));
          }}
          modal={false}
          fallbackSnippet={citationPreviewState.fallbackSnippet}
        />
      </AppLayout>
    </AuthGuard>
  );
}
