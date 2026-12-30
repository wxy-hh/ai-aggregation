// ============ 导入 React Hooks ============
import { useState, useRef, useCallback, useEffect, useLayoutEffect, useMemo } from 'react';
import Link from 'next/link';
// useState: 管理组件内部状态（如输入内容、弹窗显示状态）
// useRef: 引用 DOM 元素（如文本框、文件输入框）
// useCallback: 缓存函数，避免不必要的重新创建

// ============ 导入 UI 组件 ============
import { Button } from '@/components/ui/button'; // 按钮组件
import { Textarea } from '@/components/ui/textarea'; // 多行文本输入框组件
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'; // 弹出层组件（用于附件选择菜单）
import { SessionToolsPanel } from './session-tools-panel';
import { KnowledgeScopeBar } from './knowledge-scope-bar';
import { KnowledgeScopePicker } from './knowledge-scope-picker';

// ============ 导入状态管理 ============
import { useChatStore, type Attachment } from '@/stores/chat-store';
import { useSettingsStore } from '@/stores/settings-store';
import { getCapabilityPack, getCapabilityPackBudgetBadge } from '@repo/shared';
import { authFetch } from '@/lib/api/client';
import { fetchAgentTools, type SanitizedAgentTool } from '@/lib/api/agent-tools';
import { fetchEnabledConnectorTools } from '@/lib/api/connectors';
import type { EnabledConnectorToolItem } from '@/schemas/connector.schema';
import type { MentionableToolItem as ToolMentionItemType } from '@/lib/agent/tool-mentions';
import { fetchChannelsOverview } from '@/lib/api/channels';
import {
  fetchEnabledMcpTools,
  type EnabledMcpToolItem,
} from '@/lib/api/mcp-servers';
import { detectAgentIntent, type AgentIntentDetectionResult } from '@/lib/agent/agent-intent';
import {
  MAX_MENTIONED_TOOLS,
  buildMentionableToolsList,
  detectActiveMention,
  removeMentionQueryFromText,
  type ActiveMentionMatch,
  type MentionableToolItem,
} from '@/lib/agent/tool-mentions';
import { trackEvent } from '@/lib/events/tracker';
// useChatStore: 聊天状态管理 Store
// Attachment: 附件类型定义（图片或文件）

// ============ 导入图标组件 ============
import {
  Image,
  FileText,
  Search,
  X,
  Loader2,
  AlertCircle,
  FileWarning,
  Paperclip,
  Square,
  Wrench,
  Globe,
  Brain,
  BookOpen,
  Send,
  Plug,
  Webhook,
  AtSign,
} from 'lucide-react';
// Image: 图片图标
// FileText: 文件图标
// X: 关闭/删除图标
// Loader2: 加载动画图标
// AlertCircle: 警告图标
// FileWarning: 文件警告图标

// ============ 导入提示组件 ============
import { toast } from 'sonner'; // 用于显示提示消息（如错误提示、成功提示）
import { cn } from '@/lib/utils';

// ============ 文件上传常量配置 ============
const MAX_IMAGE_SIZE = 10 * 1024 * 1024; // 图片最大大小：10MB（10 * 1024KB * 1024B）
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 文件最大大小：5MB
const UPLOAD_TIMEOUT = 20000; // 上传超时时间：20秒（20000毫秒）
/** 输入框自动增高上限（px）：桌面给足 10 行视野，移动端收紧保住消息区 */
const TEXTAREA_MAX_HEIGHT_DESKTOP = 240;
const TEXTAREA_MAX_HEIGHT_MOBILE = 144;
/** 字数统计阈值：短句不制造视觉噪音，超过 300 字再轻提示 */
const CHAR_COUNT_THRESHOLD = 300;

function getTextareaMaxHeight() {
  if (typeof window !== 'undefined' && window.innerWidth < 640) {
    return TEXTAREA_MAX_HEIGHT_MOBILE;
  }
  return TEXTAREA_MAX_HEIGHT_DESKTOP;
}

// 草稿字典（2026-10-15 评审 H5）：模块级共享，键为 draftKey（会话 id）。
// 组件级 useRef 在单聊↔对比模式切换（ChatInput 卸载）时会丢失草稿，故上提至此；
// 仅存内存（刷新即清，与旧行为一致），页面内同时只有一个输入坞，无并发问题
const DRAFT_STORE = new Map<string, string>();


// ============ 组件属性类型定义 ============
interface ChatInputProps {
  onSend: (
    message: string,
    options?: { mentionedToolNames?: string[] }
  ) => void | boolean | Promise<void | boolean | 'sent' | 'aborted' | 'failed' | 'skipped'>; // 发送消息的回调函数（父组件传入）
  isLoading?: boolean; // 是否正在加载（可选，用于禁用输入）
  // 草稿隔离键（2026-10-15 评审 H5）：通常传当前会话 id。
  // 键变化时未发送草稿按旧键暂存、按新键还原，防止跨会话串扰
  draftKey?: string | null;
  // 跨模态接力：外部草稿预填（仅写入输入框，不自动发送；id 变化才消费一次）
  externalDraft?: { id: string; text: string } | null;
  // 预填被消费后的回调（父组件清除活动草稿）
  onExternalDraftConsumed?: (id: string) => void;
  // 跨模态接力：外部图片附件预填（图片生成页接力到对话时携带的 snapshotMediaUrl）
  // 接力到达时作为附件直接显示，用户可删除或发送
  externalAttachmentUrl?: string | null;
  // 接力图片附件来源标识（用于追踪消费）
  externalAttachmentSourceId?: string | null;
  // 图片附件消费回调（父组件清除接力图片）
  onExternalAttachmentConsumed?: (sourceId: string) => void;
  // 是否处于空态居中输入坞（与并行对比空态共享 740px 骨架与更宽裕的首行输入区）
  isEmptyCentered?: boolean;
  // 开启「完成后飞书通知我」时若未绑定，原位唤起飞书扫码弹层
  onRequireFeishuBind?: () => void;
}

// ============ 聊天输入组件 ============
// 这是聊天页面的输入区域，负责：
// 1. 接收用户输入的文本消息
// 2. 上传图片和文件附件（仅豆包模型支持）
// 3. 处理键盘事件（如 Enter 发送）
// 4. 显示附件预览和删除
export function ChatInput({
  onSend,
  isLoading,
  draftKey,
  externalDraft,
  onExternalDraftConsumed,
  externalAttachmentUrl,
  externalAttachmentSourceId,
  onExternalAttachmentConsumed,
  isEmptyCentered = false,
  onRequireFeishuBind,
}: ChatInputProps) {
  // ============ 组件内部状态 ============

  // 输入框的文本内容
  const [input, setInput] = useState('');

  // 草稿隔离（2026-10-15 评审 H5）：以 draftKey（会话 id）为键读写模块级草稿字典。
  // 切换会话时保存旧键草稿、还原新键草稿；切模式组件卸载也不丢（字典在组件外）
  const draftsRef = useRef(DRAFT_STORE);
  const draftKeyRef = useRef<string | null>(null);

  // 是否正在使用输入法（如中文拼音输入）
  // 输入法激活时，按 Enter 不应该发送消息，而是确认输入法的选择
  const [isComposing, setIsComposing] = useState(false);
  const knowledgeScope = useChatStore((s) => s.knowledgeScope);
  const skipKnowledgeThisTurn = useChatStore((s) => s.skipKnowledgeThisTurn);
  const pendingScopeConfirmation = useChatStore((s) => s.pendingScopeConfirmation);
  const confirmationInFlight = useChatStore((s) => s.confirmationInFlight);
  const lastScopeStatusLabel = useChatStore((s) => s.lastScopeStatusLabel);
  const setKnowledgeScope = useChatStore((s) => s.setKnowledgeScope);
  const setSkipKnowledgeThisTurn = useChatStore((s) => s.setSkipKnowledgeThisTurn);
  const respondScopeConfirmation = useChatStore((s) => s.respondScopeConfirmation);

  // 附件选择弹窗的显示状态
  const [isPopoverOpen, setIsPopoverOpen] = useState(false);

  // 外部模板注入时的输入坞短脉冲反馈（280ms）
  const [isDraftPulsing, setIsDraftPulsing] = useState(false);
  const draftPulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 发送按钮禁用 → 可用瞬间的一次性微弹唤醒
  const [isSendJustReady, setIsSendJustReady] = useState(false);
  const wasSendDisabledRef = useRef(true);

  // ============ 智能意图升级芯片状态（ADR-0012 / 工单 04）============
  // 当前检测命中的意图：{ signal: 'url' | 'keyword', keyword?: string } | null
  const [detectedIntent, setDetectedIntent] = useState<AgentIntentDetectionResult | null>(null);

  // 本条草稿级 dismiss 标记：true 表示当前草稿已被用户忽略，同一草稿继续编辑不再提示
  const [isDraftDismissed, setIsDraftDismissed] = useState(false);

  // 记录上次曝光去抖键（${signal}:${keyword || ''}），同一草稿同信号只曝光一次
  const lastImpressionKeyRef = useRef<string | null>(null);
  // ============ DOM 元素引用 ============

  // 引用多行文本输入框元素
  // 用于：1. 自动调整高度  2. 发送后重置高度
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // 溢出滚动时的顶/底 14px 边缘渐隐状态
  const [scrollFade, setScrollFade] = useState<'none' | 'top' | 'bottom' | 'both'>('none');

  const syncScrollFade = useCallback((el: HTMLTextAreaElement) => {
    const canScroll = el.scrollHeight > el.clientHeight + 2;
    if (!canScroll) {
      setScrollFade((prev) => (prev === 'none' ? prev : 'none'));
      return;
    }
    const hasTop = el.scrollTop > 4;
    const hasBottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    const next = hasTop && hasBottom ? 'both' : hasTop ? 'top' : hasBottom ? 'bottom' : 'none';
    setScrollFade((prev) => (prev === next ? prev : next));
  }, []);

  // 在 DOM 提交新 value 后同步测量 scrollHeight，避免外部模板注入/草稿切换读到旧高度锁死在 1 行；
  // 高频键盘动作不加 height transition，保持瞬时跟手。
  const syncTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const maxHeight = getTextareaMaxHeight();
    el.style.height = 'auto';
    const scrollHeight = el.scrollHeight;
    const nextHeight = Math.min(scrollHeight, maxHeight);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = scrollHeight > maxHeight ? 'auto' : 'hidden';
    syncScrollFade(el);
  }, [syncScrollFade]);

  useLayoutEffect(() => {
    syncTextareaHeight();
  }, [input, syncTextareaHeight]);

  useEffect(() => {
    window.addEventListener('resize', syncTextareaHeight);
    return () => window.removeEventListener('resize', syncTextareaHeight);
  }, [syncTextareaHeight]);

  // 统一写输入框：同步 state 与当前会话草稿字典（草稿隔离 H5）；高度由 useLayoutEffect 统一测量
  const applyInput = useCallback((text: string) => {
    setInput(text);
    const key = draftKeyRef.current ?? '__none__';
    if (text) {
      draftsRef.current.set(key, text);
    } else {
      draftsRef.current.delete(key);
    }
  }, []);

  // 引用隐藏的图片文件选择器
  // 用户点击"上传图片"按钮时，触发这个隐藏的 input 元素
  const imageInputRef = useRef<HTMLInputElement>(null);

  // 引用隐藏的文件选择器
  // 用户点击"上传文件"按钮时，触发这个隐藏的 input 元素
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ============ 从 Store 获取状态和方法 ============

  // provider: 当前使用的 AI 提供商（如 'xunfei'、'doubao'）
  // attachment: 当前附件对象（图片或文件）
  // setAttachment: 设置附件的方法
  const {
    provider,
    attachment,
    setAttachment,
    activeCapabilityPackKey,
    setCapabilityPackKey,
    toolOverrides,
    setToolOverride,
  } = useChatStore();
  const stop = useChatStore((s) => s.stop);
  const switchProvider = useChatStore((s) => s.switchProvider);
  const notifyFeishuOnComplete = useChatStore((s) => s.notifyFeishuOnComplete);
  const setNotifyFeishuOnComplete = useChatStore((s) => s.setNotifyFeishuOnComplete);

  // 监听激活会话 ID（切会话消失）
  const activeConversationId = useChatStore((s) => s.activeConversationId);

  // 会话切换时重置芯片意图、dismiss 状态与 @工具 点名态
  useEffect(() => {
    setDetectedIntent(null);
    setIsDraftDismissed(false);
    lastImpressionKeyRef.current = null;
    setMentionedTools([]);
    setActiveMention(null);
    setMentionHighlightIndex(0);
  }, [activeConversationId]);

  // ============ Agent 模式开关 ============
  // agentModeEnabled：是否开启工具调用模式（settings-store，不跨会话记忆，默认每次进站为关）
  // 开启后请求体带 agent 标志：服务端切到支持 function calling 的豆包模型、走工具编排、按 chat-agent 计费。
  // 这里刻意不去改全局 provider/model —— agent 期间生效模型由服务端决定，头部选择器会置灰提示不生效。
  const agentModeEnabled = useSettingsStore((s) => s.agentModeEnabled);
  const setAgentMode = useSettingsStore((s) => s.setAgentMode);
  const thinkingModeEnabled = useSettingsStore((s) => s.thinkingModeEnabled);
  const toggleThinkingMode = useSettingsStore((s) => s.toggleThinkingMode);

  // 场景能力包（ADR-0014 / 工单 01）：当前激活的能力包配置
  const activeCapabilityPack = agentModeEnabled
    ? getCapabilityPack(activeCapabilityPackKey)
    : undefined;

  // 记录最近一次检测到意图时的完整草稿文本（用于 paste 即时触发场景下的兜底全文发送）
  const lastIntentDraftRef = useRef('');

  // 意图检测调度函数（双通道共用）
  const updateIntentDetection = useCallback(
    (text: string) => {
      // 1. 如果草稿变空，重置 dismiss 标记和曝光去抖键，清空命中意图
      if (!text.trim()) {
        setIsDraftDismissed(false);
        lastImpressionKeyRef.current = null;
        setDetectedIntent(null);
        lastIntentDraftRef.current = '';
        return;
      }

      // 2. 纯函数检测意图
      const intent = detectAgentIntent(text);
      setDetectedIntent(intent);
      if (intent) {
        lastIntentDraftRef.current = text;
      }

      // 3. 曝光埋点去抖（未开启 agent 模式、未被 dismiss、命中了意图）
      if (intent && !agentModeEnabled && !isDraftDismissed) {
        const impressionKey = `${intent.signal}:${intent.keyword || ''}`;
        if (lastImpressionKeyRef.current !== impressionKey) {
          lastImpressionKeyRef.current = impressionKey;
          trackEvent('agent_intent_chip.impression', {
            signal: intent.signal,
            ...(intent.keyword ? { keyword: intent.keyword } : {}),
          });
        }
      }
    },
    [agentModeEnabled, isDraftDismissed]
  );

  // 点击芯片语义：开启 agent 模式，以当前草稿全文触发既有发送链路
  const handleChipClick = () => {
    const draftToSend = input.trim() ? input : lastIntentDraftRef.current;
    if (!detectedIntent || !draftToSend.trim()) return;

    trackEvent('agent_intent_chip.click', {
      signal: detectedIntent.signal,
      ...(detectedIntent.keyword ? { keyword: detectedIntent.keyword } : {}),
    });

    setAgentMode(true);
    switchProvider('deepseek', 'deepseek-flash');
    handleSend(draftToSend);
    setDetectedIntent(null);
  };

  // 点击 X 关闭芯片：本条草稿级 dismiss
  const handleChipDismiss = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (detectedIntent) {
      trackEvent('agent_intent_chip.dismiss', {
        signal: detectedIntent.signal,
        ...(detectedIntent.keyword ? { keyword: detectedIntent.keyword } : {}),
      });
    }
    setIsDraftDismissed(true);
  };

  // ============ Agent 自定义 Webhook 与 MCP 工具状态（懒加载守住 ADR-0080） ============
  const [userTools, setUserTools] = useState<SanitizedAgentTool[]>([]);
  const [mcpTools, setMcpTools] = useState<EnabledMcpToolItem[]>([]);
  const [connectorTools, setConnectorTools] = useState<EnabledConnectorToolItem[]>([]);
  const [mentionToolsLoading, setMentionToolsLoading] = useState(false); // qa-mutate-ignore: loading 初始状态，仅在触发 ensureToolsLoaded 时显式置 true
  const toolsLoadedRef = useRef(false); // qa-mutate-ignore: 单聊初始化 useEffect 会显式复位为 false
  const toolsLoadingRef = useRef(false); // qa-mutate-ignore: 单聊初始化 useEffect 会显式复位为 false
  const isMountedRef = useRef(true); // qa-mutate-ignore: 组件挂载后 useEffect 立即置 true、卸载置 false

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false; // qa-mutate-ignore: 卸载期防异步回写 React 警告守卫
    };
  }, []);

  // ============ @工具 快捷点名状态（T5 / ADR-0100 决策 6） ============
  const [activeMention, setActiveMention] = useState<ActiveMentionMatch | null>(null);
  const [mentionedTools, setMentionedTools] = useState<MentionableToolItem[]>([]);
  const [mentionHighlightIndex, setMentionHighlightIndex] = useState(0);

  // 幂等懒加载：未敲 @ 且非 Agent 模式时绝不主动发请求；单聊敲 @ 后切 Agent 直接复用已缓存数据
  const ensureToolsLoaded = useCallback(() => {
    if (toolsLoadedRef.current || toolsLoadingRef.current) return;
    toolsLoadingRef.current = true;
    setMentionToolsLoading(true);

    const loadWebhook = Promise.resolve()
      .then(() => fetchAgentTools())
      .then((tools) => {
        if (isMountedRef.current) setUserTools(tools || []); // qa-mutate-ignore: 防御异常空响应兜底
      })
      .catch(() => {
        if (isMountedRef.current) setUserTools([]);
      });

    const loadMcp = Promise.resolve()
      .then(() => fetchEnabledMcpTools())
      .then((tools) => {
        if (isMountedRef.current) setMcpTools(tools || []); // qa-mutate-ignore: 防御异常空响应兜底
      })
      .catch(() => {
        if (isMountedRef.current) setMcpTools([]);
      });

    const loadConnectors = Promise.resolve()
      .then(() => fetchEnabledConnectorTools())
      .then((tools) => {
        if (isMountedRef.current) setConnectorTools(tools || []);
      })
      .catch(() => {
        if (isMountedRef.current) setConnectorTools([]);
      });

    void Promise.all([loadWebhook, loadMcp, loadConnectors]).finally(() => {
      toolsLoadingRef.current = false; // qa-mutate-ignore: 紧随其后置 toolsLoadedRef=true 且切回单聊 useEffect 会复位，等价防御
      toolsLoadedRef.current = true;
      if (isMountedRef.current) {
        setMentionToolsLoading(false);
      }
    });
  }, []);

  // 仅当 Agent 开关开启时确保加载一次；关回单聊时清缓存与已加载标志，不主动预拉
  useEffect(() => {
    if (!agentModeEnabled) {
      setUserTools([]);
      setMcpTools([]);
      setConnectorTools([]);
      toolsLoadedRef.current = false;
      toolsLoadingRef.current = false;
      return;
    }

    ensureToolsLoaded();
  }, [agentModeEnabled, ensureToolsLoaded]);

  // 当前候选工具列表（严格过滤全局停用 Webhook）
  const mentionCandidates = useMemo(() => {
    if (!activeMention) return [];
    const mappedConnectorTools: ToolMentionItemType[] = connectorTools.map((c) => ({
      kind: 'connector',
      modelToolName: c.modelToolName,
      displayName: c.displayName,
      description: c.description,
      overrideKeys: [c.modelToolName],
      requiresApproval: c.requiresApproval,
      serverName: c.serverName,
      sessionDisabled: toolOverrides[c.modelToolName] === false,
    }));
    return buildMentionableToolsList({
      userTools,
      mcpTools,
      connectorTools: mappedConnectorTools,
      toolOverrides,
      query: activeMention.query,
    });
  }, [activeMention, userTools, mcpTools, connectorTools, toolOverrides]);

  // 同步检测光标前活跃的 @query；仅在首次有效触发时按需懒加载工具列表
  const syncActiveMention = useCallback(
    (text: string, cursorPos: number | null) => {
      const safePos = cursorPos ?? text.length;
      const match = detectActiveMention(text, safePos);
      setActiveMention(match);
      setMentionHighlightIndex(0);
      if (match) {
        ensureToolsLoaded();
      }
    },
    [ensureToolsLoaded]
  );

  // 选中 @工具 候选：移除 @query、加芯片（上限 3）、显式升维 Agent 并仅恢复会话级临时关闭态
  const handleSelectMentionTool = useCallback(
    (item: MentionableToolItem) => {
      if (!activeMention) return;

      const alreadySelected = mentionedTools.some(
        (t) => t.modelToolName === item.modelToolName
      );
      if (!alreadySelected && mentionedTools.length >= MAX_MENTIONED_TOOLS) {
        toast.info(`单条消息最多同时点名 ${MAX_MENTIONED_TOOLS} 个工具`);
        setActiveMention(null);
        return;
      }

      const { nextText, nextCursor } = removeMentionQueryFromText(input, activeMention);
      applyInput(nextText);
      updateIntentDetection(nextText);
      setActiveMention(null);
      setMentionHighlightIndex(0);

      if (!alreadySelected) {
        setMentionedTools((prev) => [...prev, item]);
      }

      // 显式切换本会话进入 Agent 模式（ADR-0100 决策 6）
      setAgentMode(true);
      switchProvider('deepseek', 'deepseek-flash');

      // 仅恢复当前会话中被临时关掉的覆盖项，绝不绕过全局停用或白名单
      for (const key of item.overrideKeys) {
        if (toolOverrides[key] === false) {
          setToolOverride(key, true);
        }
      }

      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [
      activeMention,
      mentionedTools,
      input,
      applyInput,
      updateIntentDetection,
      setAgentMode,
      switchProvider,
      toolOverrides,
      setToolOverride,
    ]
  );

  const handleRemoveMentionedTool = useCallback((modelToolName: string) => {
    setMentionedTools((prev) =>
      prev.filter((item) => item.modelToolName !== modelToolName)
    );
  }, []);

  // ============ 附件功能开关 ============
  // 只有豆包（doubao）模型支持附件功能。
  // agent 模式虽强制走豆包，但编排器暂不支持附件输入（会静默丢弃），
  // 故 agent 模式下不显示附件入口，消除「能选图、传不进去」的不一致（二期顺手债 #4）。
  const showAttachment = provider === 'doubao' && !agentModeEnabled;

  // ============ 键盘事件处理 ============
  // 处理用户按下键盘按键的事件（含 @工具 点名浮层键盘导航）
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (activeMention && !isComposing) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setActiveMention(null);
        return;
      }
      if (mentionCandidates.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setMentionHighlightIndex((prev) => (prev + 1) % mentionCandidates.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setMentionHighlightIndex(
            (prev) => (prev - 1 + mentionCandidates.length) % mentionCandidates.length
          );
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          const target =
            mentionCandidates[mentionHighlightIndex] ?? mentionCandidates[0];
          if (target) {
            handleSelectMentionTool(target);
          }
          return;
        }
      }
    }

    // 检查是否按下 Enter 键，且没有同时按下 Shift 键，且不在输入法激活状态
    // - Enter: 发送消息
    // - Shift + Enter: 换行（不发送）
    // - 输入法激活时（如正在输入拼音）: 不发送
    if (e.key === 'Enter' && !e.shiftKey && !isComposing) {
      e.preventDefault(); // 阻止默认行为（防止换行）
      handleSend(); // 调用发送函数
    }
  };

  // ============ 输入法事件处理 ============
  // 这两个函数用于处理中文、日文等需要输入法的语言

  // 输入法开始工作（如开始输入拼音）
  const handleCompositionStart = () => {
    setIsComposing(true); // 标记输入法激活
  };

  // 输入法结束工作（如选择了汉字）
  const handleCompositionEnd = () => {
    setIsComposing(false); // 标记输入法关闭
  };

  // ============ 发送消息处理 ============
  const handleSend = async (messageText?: unknown) => {
    // 兼容可能传入的 MouseEvent，仅当为 string 时使用传入值，否则使用 input
    const textToSend = typeof messageText === 'string' ? messageText : input;

    // 发送条件检查：
    // 1. 如果没有附件，必须有文本内容（去除空格后不为空）
    // 2. 如果有附件，可以没有文本内容
    // 3. 不能在加载状态下发送
    if ((!textToSend.trim() && !attachment) || isLoading) return;

    // 如果有附件，必须在 ready（准备就绪）状态才能发送
    // 其他状态：uploading（上传中）、error（错误）都不能发送
    if (attachment && attachment.status !== 'ready') return;

    // 暂存草稿与已点名工具，以防发送失败或准入拒绝时丢失（ADR-0012 / T5）
    const savedDraft = textToSend;
    const savedMentions = mentionedTools;

    // 清空输入框与点名状态（applyInput 同步草稿字典与高度）
    applyInput('');
    setActiveMention(null);
    setMentionHighlightIndex(0);
    setMentionedTools([]);

    // 重置芯片意图与 dismiss 状态
    setDetectedIntent(null);
    setIsDraftDismissed(false);
    lastImpressionKeyRef.current = null;
    lastIntentDraftRef.current = '';

    // 调用父组件传入的发送函数（仅在存在点名工具时传递第二参数，保持旧调用方单参兼容）
    try {
      const result =
        savedMentions.length > 0
          ? await onSend(textToSend, {
              mentionedToolNames: savedMentions.map((t) => t.modelToolName),
            })
          : await onSend(textToSend);
      // 若 onSend 返回 false（例如网络失败、准入拒绝、额度不足等），恢复草稿与已点名芯片
      if (result === false) {
        applyInput(savedDraft);
        setMentionedTools(savedMentions);
      } else {
        // 发送成功后同步清理外部接力附件来源
        if (attachment?.sourceId && onExternalAttachmentConsumed) {
          onExternalAttachmentConsumed(attachment.sourceId);
        }
      }
    } catch {
      // 异常情况下同样恢复草稿与已点名芯片
      applyInput(savedDraft);
      setMentionedTools(savedMentions);
    }
  };

  // ============ 输入框内容变化处理 ============
  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextVal = e.target.value;
    // 更新输入内容（applyInput 同步草稿字典与高度）
    applyInput(nextVal);

    // 实时检测意图（不防抖）
    updateIntentDetection(nextVal);

    // 检测光标前活跃的 @工具 提及（未敲 @ 绝不触发工具列表请求）
    syncActiveMention(nextVal, e.target.selectionStart);
  };

  // ============ 剪贴板粘贴即时检测（双通道触发） ============
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const pastedText = e.clipboardData?.getData('text');
    if (!pastedText) return;

    // 即时预测粘贴后的文本内容
    const target = e.currentTarget;
    const start = target.selectionStart || 0;
    const end = target.selectionEnd || 0;
    const nextVal = input.slice(0, start) + pastedText + input.slice(end);

    // 即时检测意图（贴 URL 是最强信号通道，立刻唤出芯片）
    updateIntentDetection(nextVal);
  };

  // ============ 跨模态接力：外部草稿预填（仅写入，不自动发送） ============
  useEffect(() => {
    if (!externalDraft) return;
    const el = textareaRef.current;
    applyInput(externalDraft.text);
    updateIntentDetection(externalDraft.text);
    if (el) {
      el.focus();
      const len = externalDraft.text.length;
      el.setSelectionRange(len, len);
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.scrollTop = textareaRef.current.scrollHeight;
          syncScrollFade(textareaRef.current);
        }
      });
    }
    setIsDraftPulsing(true);
    if (draftPulseTimerRef.current) {
      clearTimeout(draftPulseTimerRef.current);
    }
    draftPulseTimerRef.current = setTimeout(() => {
      setIsDraftPulsing(false);
    }, 280);
    onExternalDraftConsumed?.(externalDraft.id);
    // 仅在草稿 id 变化时消费一次

  }, [externalDraft?.id, updateIntentDetection, onExternalDraftConsumed, applyInput]);

  useEffect(() => {
    return () => {
      if (draftPulseTimerRef.current) {
        clearTimeout(draftPulseTimerRef.current);
      }
    };
  }, []);

  // ============ 草稿隔离：会话切换时保存/还原未发送草稿（2026-10-15 评审 H5） ============
  // 草稿内容已随输入实时写入 draftsRef（见 applyInput），此 effect 只负责换键时的还原与复位
  useEffect(() => {
    const key = draftKey ?? '__none__';
    const prevKey = draftKeyRef.current;
    if (prevKey === key) return;
    draftKeyRef.current = key;
    applyInput(draftsRef.current.get(key) ?? '');
    // 意图芯片是草稿级状态，随会话切换复位
    setDetectedIntent(null);
    setIsDraftDismissed(false);
    lastImpressionKeyRef.current = null;
    lastIntentDraftRef.current = '';
  }, [draftKey, applyInput]);

  // ============ 跨模态接力：外部图片附件预填 ============
  // 图像生成页接力到对话时携带的 snapshotMediaUrl（DataURL）作为图片附件直接显示
  // 用户可删除或发送，不影响本地上传流程
  useEffect(() => {
    if (!externalAttachmentUrl || !externalAttachmentSourceId) return;
    // 已经是这张接力图，避免重复预填引发循环
    if (attachment?.sourceId === externalAttachmentSourceId) return;
    // 用户已自行上传其他附件（非接力图，无 sourceId），不覆盖
    if (attachment && !attachment.sourceId) return;

    // 创建图片附件对象（状态为 ready，无需额外上传）
    const relayImage: Attachment = {
      id: `relay-img-${externalAttachmentSourceId}`,
      sourceId: externalAttachmentSourceId, // 追踪接力来源，便于消费后清理
      type: 'image',
      name: '接力图片',
      status: 'ready',
      imageUrl: externalAttachmentUrl, // DataURL 直接作为图片源
    };

    setAttachment(relayImage);
    // 注意：预填成功不调用 onExternalAttachmentConsumed。
    // 切换 provider 时 switchProvider 会清空 attachment，需靠 externalAttachmentSourceId
    // 仍存活、由 effect 重新预填；来源清理统一在删除/发送成功/移除引用时处理。
  }, [externalAttachmentUrl, externalAttachmentSourceId, attachment]);

  // ============ 图片上传处理 ============
  // useCallback 用于缓存函数，避免每次渲染都创建新函数
  const handleImageSelect = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      // 获取用户选择的文件
      const file = e.target.files?.[0];

      // 立即关闭附件选择弹窗，无论上传是否成功
      setIsPopoverOpen(false);

      // 如果没有选择文件，直接返回
      if (!file) return;

      // ============ 验证文件类型 ============
      // 只允许图片类型（MIME type 以 'image/' 开头）
      if (!file.type.startsWith('image/')) {
        // 显示自定义的错误提示（磨玻璃效果）
        toast.custom(
          (t) => (
            <div
              className="relative rounded-2xl shadow-2xl overflow-hidden"
              style={{ boxShadow: '0 25px 50px -12px rgba(59, 130, 246, 0.12)' }}
            >
              {/* 磨玻璃背景层 */}
              <div
                className="absolute inset-0 backdrop-blur-xl"
                style={{
                  background:
                    'linear-gradient(135deg, rgba(219, 234, 254, 0.6) 0%, rgba(191, 219, 254, 0.55) 50%, rgba(147, 197, 253, 0.6) 100%)',
                }}
              />
              {/* 内边框 */}
              <div className="absolute inset-0 rounded-2xl border border-white/60" />

              {/* 光效装饰 */}
              <div
                className="absolute -top-10 -right-10 w-32 h-32 rounded-full blur-3xl pointer-events-none"
                style={{
                  background: 'radial-gradient(circle, rgba(255,255,255,0.7) 0%, transparent 70%)',
                }}
              />
              <div
                className="absolute -bottom-6 -left-6 w-24 h-24 rounded-full blur-2xl pointer-events-none"
                style={{
                  background: 'radial-gradient(circle, rgba(255,255,255,0.5) 0%, transparent 70%)',
                }}
              />

              {/* 提示内容 */}
              <div className="relative p-4 flex items-start gap-4">
                <div className="flex-shrink-0">
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/40 backdrop-blur-sm border border-white/50 shadow-sm">
                    <Image className="h-6 w-6 text-blue-600" strokeWidth={2} />
                  </div>
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-base font-semibold text-slate-700 mb-1 tracking-tight">
                    请选择图片文件
                  </h3>
                  <p className="text-sm text-slate-500">支持 JPG、PNG、GIF、WebP 格式</p>
                </div>
                <button
                  onClick={() => toast.dismiss(t)}
                  className="flex-shrink-0 p-1.5 rounded-lg bg-white/30 hover:bg-white/50 transition-colors border border-white/40"
                >
                  <X className="h-4 w-4 text-slate-500" />
                </button>
              </div>
            </div>
          ),
          { duration: 3000, position: 'top-center' }
        );

        // 清空文件选择器，允许重新选择同一个文件
        e.target.value = '';
        return;
      }

      // ============ 验证文件大小 ============
      // 图片不能超过 10MB
      if (file.size > MAX_IMAGE_SIZE) {
        // 计算当前文件大小（MB）
        const currentSize = (file.size / (1024 * 1024)).toFixed(1);

        // 显示文件过大的错误提示
        toast.custom(
          (t) => (
            <div
              className="relative rounded-2xl shadow-2xl overflow-hidden"
              style={{ boxShadow: '0 25px 50px -12px rgba(59, 130, 246, 0.12)' }}
            >
              {/* 磨玻璃背景 */}
              <div
                className="absolute inset-0 backdrop-blur-xl"
                style={{
                  background:
                    'linear-gradient(135deg, rgba(219, 234, 254, 0.6) 0%, rgba(191, 219, 254, 0.55) 50%, rgba(147, 197, 253, 0.6) 100%)',
                }}
              />
              <div className="absolute inset-0 rounded-2xl border border-white/60" />

              {/* 光效 */}
              <div
                className="absolute -top-10 -right-10 w-32 h-32 rounded-full blur-3xl pointer-events-none"
                style={{
                  background: 'radial-gradient(circle, rgba(255,255,255,0.7) 0%, transparent 70%)',
                }}
              />
              <div
                className="absolute -bottom-8 -left-8 w-24 h-24 rounded-full blur-2xl pointer-events-none"
                style={{
                  background: 'radial-gradient(circle, rgba(255,255,255,0.5) 0%, transparent 70%)',
                }}
              />

              {/* 内容 */}
              <div className="relative p-4 flex items-start gap-4 pb-5">
                <div className="flex-shrink-0">
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/40 backdrop-blur-sm border border-white/50 shadow-sm">
                    <Image className="h-6 w-6 text-blue-600" strokeWidth={2} />
                  </div>
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-base font-semibold text-slate-700 mb-1 tracking-tight">
                    图片大小超出限制
                  </h3>
                  <div className="space-y-1">
                    <p className="text-sm text-slate-500">
                      当前图片: <span className="font-medium text-slate-700">{currentSize} MB</span>
                    </p>
                    <p className="text-sm text-slate-500">
                      限制大小: <span className="font-medium text-slate-700">10 MB</span>
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => toast.dismiss(t)}
                  className="flex-shrink-0 p-1.5 rounded-lg bg-white/30 hover:bg-white/50 transition-colors border border-white/40"
                >
                  <X className="h-4 w-4 text-slate-500" />
                </button>
              </div>

              {/* 进度条（显示文件大小占比） */}
              <div className="absolute bottom-0 left-0 right-0 h-1 bg-white/40">
                <div
                  className="h-full bg-blue-400/70 rounded-full"
                  style={{ width: `${Math.min((parseFloat(currentSize) / 10) * 100, 100)}%` }}
                />
              </div>
            </div>
          ),
          { duration: 4000, position: 'top-center' }
        );

        // 清空文件选择器
        e.target.value = '';
        return;
      }

      // ============ 创建临时附件对象 ============
      // 在图片读取完成前，先创建一个临时对象显示在界面上
      const tempAttachment: Attachment = {
        id: `img-${Date.now()}`, // 使用时间戳生成唯一 ID
        type: 'image', // 附件类型：图片
        name: file.name, // 文件名
        size: file.size, // 文件大小（字节）
        status: 'uploading', // 状态：上传中
      };

      // 将临时附件设置到 Store 中，界面会显示上传中的状态
      setAttachment(tempAttachment);

      try {
        // ============ 将图片转换为 base64 格式 ============
        // base64 是一种将二进制数据编码为文本的方式
        // 可以直接在 HTML 中显示，也可以发送给 AI 模型

        const reader = new FileReader(); // 创建文件读取器

        // 读取成功的回调
        reader.onload = () => {
          const base64 = reader.result as string; // 获取 base64 字符串

          // 更新附件状态为准备就绪
          setAttachment({
            ...tempAttachment, // 保留其他属性
            imageUrl: base64, // 添加图片的 base64 数据
            status: 'ready', // 状态改为准备就绪，可以发送了
          });
        };

        // 读取失败的回调
        reader.onerror = () => {
          setAttachment({
            ...tempAttachment,
            status: 'error', // 状态改为错误
            error: '图片读取失败', // 错误信息
          });
        };

        // 开始读取文件为 base64 格式
        reader.readAsDataURL(file);
      } catch (error) {
        // 捕获其他可能的错误
        setAttachment({
          ...tempAttachment,
          status: 'error',
          error: error instanceof Error ? error.message : '未知错误',
        });
      }

      // 清空文件选择器，允许重新选择同一个文件
      e.target.value = '';
    },
    [setAttachment] // 依赖项：setAttachment 方法
  );

  // 文件上传处理
  const handleFileSelect = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];

      // 立即关闭 popover，无论是否成功
      setIsPopoverOpen(false);

      if (!file) return;

      // 验证文件类型 - 只支持 PDF
      const allowedTypes = ['application/pdf'];
      if (!allowedTypes.includes(file.type)) {
        toast.custom(
          (t) => (
            <div
              className="relative rounded-2xl shadow-2xl overflow-hidden"
              style={{ boxShadow: '0 25px 50px -12px rgba(59, 130, 246, 0.12)' }}
            >
              {/* 背景层 */}
              <div
                className="absolute inset-0 backdrop-blur-xl"
                style={{
                  background:
                    'linear-gradient(135deg, rgba(219, 234, 254, 0.6) 0%, rgba(191, 219, 254, 0.55) 50%, rgba(147, 197, 253, 0.6) 100%)',
                }}
              />
              {/* 内边框 */}
              <div className="absolute inset-0 rounded-2xl border border-white/60" />

              {/* 光效 */}
              <div
                className="absolute -top-10 -right-10 w-32 h-32 rounded-full blur-3xl pointer-events-none"
                style={{
                  background: 'radial-gradient(circle, rgba(255,255,255,0.7) 0%, transparent 70%)',
                }}
              />
              <div
                className="absolute -bottom-6 -left-6 w-24 h-24 rounded-full blur-2xl pointer-events-none"
                style={{
                  background: 'radial-gradient(circle, rgba(255,255,255,0.5) 0%, transparent 70%)',
                }}
              />

              {/* 内容 */}
              <div className="relative p-4 flex items-start gap-4">
                <div className="flex-shrink-0">
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/40 backdrop-blur-sm border border-white/50 shadow-sm">
                    <AlertCircle className="h-6 w-6 text-blue-600" strokeWidth={2} />
                  </div>
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-base font-semibold text-slate-700 mb-1 tracking-tight">
                    不支持的文件格式
                  </h3>
                  <p className="text-sm text-slate-500">
                    请选择 <span className="font-medium text-slate-700">PDF</span> 格式的文档
                  </p>
                </div>
                <button
                  onClick={() => toast.dismiss(t)}
                  className="flex-shrink-0 p-1.5 rounded-lg bg-white/30 hover:bg-white/50 transition-colors border border-white/40"
                >
                  <X className="h-4 w-4 text-slate-500" />
                </button>
              </div>
            </div>
          ),
          {
            duration: 4000,
            position: 'top-center',
          }
        );

        e.target.value = '';
        return;
      }

      // 验证文件大小
      if (file.size > MAX_FILE_SIZE) {
        const currentSize = (file.size / (1024 * 1024)).toFixed(1);

        // 自定义磨玻璃渐变主题 toast
        toast.custom(
          (t) => (
            <div
              className="relative rounded-2xl shadow-2xl overflow-hidden"
              style={{ boxShadow: '0 25px 50px -12px rgba(59, 130, 246, 0.12)' }}
            >
              {/* 背景层 */}
              <div
                className="absolute inset-0 backdrop-blur-xl"
                style={{
                  background:
                    'linear-gradient(135deg, rgba(219, 234, 254, 0.6) 0%, rgba(191, 219, 254, 0.55) 50%, rgba(147, 197, 253, 0.6) 100%)',
                }}
              />
              {/* 内边框 */}
              <div className="absolute inset-0 rounded-2xl border border-white/60" />

              {/* 光效 */}
              <div
                className="absolute -top-10 -right-10 w-32 h-32 rounded-full blur-3xl pointer-events-none"
                style={{
                  background: 'radial-gradient(circle, rgba(255,255,255,0.7) 0%, transparent 70%)',
                }}
              />
              <div
                className="absolute -bottom-8 -left-8 w-24 h-24 rounded-full blur-2xl pointer-events-none"
                style={{
                  background: 'radial-gradient(circle, rgba(255,255,255,0.5) 0%, transparent 70%)',
                }}
              />

              {/* 内容 */}
              <div className="relative p-4 flex items-start gap-4 pb-5">
                <div className="flex-shrink-0">
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/40 backdrop-blur-sm border border-white/50 shadow-sm">
                    <FileWarning className="h-6 w-6 text-blue-600" strokeWidth={2} />
                  </div>
                </div>

                <div className="flex-1 min-w-0">
                  <h3 className="text-base font-semibold text-slate-700 mb-1 tracking-tight">
                    文件大小超出限制
                  </h3>
                  <div className="space-y-1">
                    <p className="text-sm text-slate-500">
                      当前文件: <span className="font-medium text-slate-700">{currentSize} MB</span>
                    </p>
                    <p className="text-sm text-slate-500">
                      限制大小: <span className="font-medium text-slate-700">5 MB</span>
                    </p>
                  </div>
                  <p className="mt-2 text-xs text-slate-400">请压缩文件或选择较小的文档</p>
                </div>

                <button
                  onClick={() => toast.dismiss(t)}
                  className="flex-shrink-0 p-1.5 rounded-lg bg-white/30 hover:bg-white/50 transition-colors border border-white/40"
                >
                  <X className="h-4 w-4 text-slate-500" />
                </button>
              </div>

              {/* 进度条 - 基于 5MB 限制计算 */}
              <div className="absolute bottom-0 left-0 right-0 h-1 bg-white/40">
                <div
                  className="h-full bg-blue-400/70 rounded-full"
                  style={{ width: `${Math.min((parseFloat(currentSize) / 5) * 100, 100)}%` }}
                />
              </div>
            </div>
          ),
          {
            duration: 5000,
            position: 'top-center',
          }
        );

        // 清空 input
        e.target.value = '';
        return;
      }

      // 创建临时附件对象
      const tempAttachment: Attachment = {
        id: `file-${Date.now()}`,
        type: 'file',
        name: file.name,
        size: file.size,
        status: 'uploading',
      };
      setAttachment(tempAttachment);

      try {
        // 上传到服务器
        const formData = new FormData();
        formData.append('file', file);

        // 创建 AbortController 用于超时控制
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT);

        const response = await authFetch('/api/files', {
          method: 'POST',
          body: formData,
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        const result = await response.json();

        if (!response.ok || !result.success) {
          throw new Error(result.error || '上传失败');
        }

        setAttachment({
          ...tempAttachment,
          fileId: result.fileId,
          status: 'ready',
        });
      } catch (error) {
        let displayError = '上传失败';

        if (error instanceof Error) {
          if (error.name === 'AbortError') {
            displayError = '上传超时，请检查网络连接或稍后重试';
          } else if (
            error.message.includes('processing') ||
            error.message.includes('timeout') ||
            error.message.includes('超时')
          ) {
            displayError = '文件处理中，请稍后重试。大文件需要更长的处理时间。';
          } else if (
            error.message.includes('InvalidParameter') ||
            error.message.includes('file type')
          ) {
            displayError = '文件格式不支持，请上传 PDF 文档。';
          } else {
            displayError = error.message;
          }
        }

        setAttachment({
          ...tempAttachment,
          status: 'error',
          error: displayError,
        });
      }

      // 清空 input
      e.target.value = '';
    },
    [setAttachment]
  );

  // ============ 删除附件处理 ============
  // 用户点击附件预览上的删除按钮时调用
  const handleRemoveAttachment = useCallback(async () => {
    // ============ 删除云端文件 ============
    // 如果附件有 fileId（说明已上传到服务器），需要先删除云端文件
    if (attachment?.fileId) {
      try {
        console.log('[ChatInput] 删除远程文件:', attachment.fileId);

        // 调用删除 API
        const response = await authFetch(
          `/api/files?fileId=${encodeURIComponent(attachment.fileId)}`,
          {
            method: 'DELETE',
          }
        );

        if (response.ok) {
          console.log('[ChatInput] 远程文件删除成功');
        } else {
          console.warn('[ChatInput] 远程文件删除失败:', response.status);
        }
      } catch (error) {
        // 远程删除失败不影响本地清理
        // 用户可能已经离线，或者服务器出错
        console.error('[ChatInput] 删除远程文件出错:', error);
      }
    }

    // ============ 清除本地附件状态 ============
    // 无论远程删除是否成功，都要清除本地状态
    // 这样用户界面会立即更新，不会看到附件预览
    setAttachment(null);
    // 如果删除的是接力图片，清理来源追踪，避免重新预填
    if (attachment?.sourceId && onExternalAttachmentConsumed) {
      onExternalAttachmentConsumed(attachment.sourceId);
    }
  }, [attachment, setAttachment, onExternalAttachmentConsumed]); // 依赖项：attachment 和 setAttachment

  // ============ 格式化文件大小显示 ============
  // 将字节数转换为人类可读的格式（B、KB、MB）
  const formatFileSize = (bytes?: number) => {
    if (!bytes) return ''; // 如果没有大小信息，返回空字符串

    if (bytes < 1024) return `${bytes} B`; // 小于 1KB，显示字节

    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`; // 小于 1MB，显示 KB

    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`; // 否则显示 MB
  };

  const attachButton = showAttachment ? (
    <Popover open={isPopoverOpen} onOpenChange={setIsPopoverOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-9 w-9 shrink-0 rounded-xl text-slate-400 hover:bg-white/50 hover:text-slate-600 dark:hover:bg-white/5 dark:hover:text-slate-300 select-none transition-[color,background-color,transform] duration-fast ease-out-expo active:scale-95"
          aria-label="添加附件"
        >
          <Paperclip className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-48 rounded-2xl border-slate-200/80 bg-white/95 p-1.5 shadow-lg backdrop-blur-xl dark:border-slate-700 dark:bg-slate-900/95"
        align="start"
        side="top"
        sideOffset={8}
      >
        <div className="flex flex-col gap-0.5">
          <button
            type="button"
            onClick={() => imageInputRef.current?.click()}
            className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-slate-700 select-none transition-colors duration-fast ease-out-expo hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800 active:scale-[0.98]"
          >
            <Image className="h-4 w-4 text-green-500" />
            上传图片
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-slate-700 select-none transition-colors duration-fast ease-out-expo hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800 active:scale-[0.98]"
          >
            <FileText className="h-4 w-4 text-blue-500" />
            上传文件
          </button>
          <p className="px-3 pb-1 pt-1 text-[10px] text-slate-400">PDF，≤ 5MB</p>
        </div>
      </PopoverContent>
    </Popover>
  ) : agentModeEnabled ? (
    // agent 模式下彻底隐藏附件入口而非置灰：置灰文案「当前模型不支持附件」在 agent 下
    // 不成立（模型支持、是编排不支持），隐藏才与工单口径「不显示附件入口」一致
    null
  ) : (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="h-9 w-9 shrink-0 cursor-not-allowed rounded-xl text-slate-300 dark:text-slate-600"
      disabled
      aria-label="当前模型不支持附件"
    >
      <Paperclip className="h-4 w-4" />
    </Button>
  );

  // 注：Agent 模式开关已统一收口至顶栏三态分段器 [ 单聊 | 并行对比 | Agent ]，
  // 输入坞底栏仅保留辅助能力（深度思考、附件、会话工具面板），消除双入口心智冲突。

  // 深度思考模式开关（ADR-0016 / 工单 03）
  const thinkingButton = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-testid="thinking-mode-toggle"
      onClick={toggleThinkingMode}
      aria-pressed={thinkingModeEnabled}
      aria-label={thinkingModeEnabled ? '关闭深度思考' : '开启深度思考'}
      title={
        thinkingModeEnabled
          ? '深度思考已开启：模型将输出完整思维链推理过程'
          : '开启深度思考：让模型进行深入推理（耗时与消耗稍高）'
      }
      className={cn(
        "relative h-[34px] shrink-0 gap-1.5 rounded-full border px-3 text-xs font-semibold select-none after:absolute after:-inset-1 after:content-['']",
        'transition-[color,background-color,border-color,transform] duration-[160ms] ease-out-expo active:scale-[0.97]',
        thinkingModeEnabled
          ? 'border-[#7360ee]/30 bg-[#7360ee]/[0.11] text-[#6d5ce7] hover:bg-[#7360ee]/[0.16] dark:border-[#a78bfa]/35 dark:bg-[#8b5cf6]/[0.17] dark:text-[#b8a5ff]'
          : 'border-slate-900/[0.08] bg-slate-50/85 text-slate-600 hover:bg-white hover:text-slate-900 dark:border-white/[0.09] dark:bg-slate-800/75 dark:text-slate-300 dark:hover:bg-slate-800'
      )}
    >
      <Brain className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">深度思考</span>
    </Button>
  );

  const handleToggleNotifyFeishu = useCallback(async () => {
    if (notifyFeishuOnComplete) {
      setNotifyFeishuOnComplete(false);
      return;
    }
    try {
      const overview = await fetchChannelsOverview();
      if (overview.feishu.status !== 'connected') {
        if (onRequireFeishuBind) {
          onRequireFeishuBind();
          return;
        }
        toast.info('请先在消息渠道绑定飞书机器人');
        return;
      }
      setNotifyFeishuOnComplete(true);
    } catch {
      if (onRequireFeishuBind) {
        onRequireFeishuBind();
        return;
      }
      toast.info('请先绑定飞书机器人后再开启完成通知');
    }
  }, [notifyFeishuOnComplete, onRequireFeishuBind, setNotifyFeishuOnComplete]);

  // 显式开启「完成后飞书通知我」（默认关闭，绝不静默推送）
  const notifyFeishuButton = (
    <button
      type="button"
      data-testid="chat-notify-feishu-toggle"
      onClick={() => void handleToggleNotifyFeishu()}
      aria-pressed={notifyFeishuOnComplete}
      title={
        notifyFeishuOnComplete
          ? '已开启：本轮完成后将自动推送到你的飞书私聊'
          : '勾选后在回答完成时主动通知到你的飞书私聊'
      }
      className={cn(
        'inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium select-none',
        'transition-[color,background-color,border-color,transform] duration-[160ms] ease-out-expo active:scale-[0.97]',
        notifyFeishuOnComplete
          ? 'border-[#4a72f5]/30 bg-[#4a72f5]/[0.1] text-[#3557d4] dark:border-[#7d98ff]/35 dark:bg-[#4a72f5]/20 dark:text-[#a8beff]'
          : 'border-slate-900/[0.08] bg-slate-50/85 text-slate-600 hover:bg-white hover:text-slate-900 dark:border-white/[0.09] dark:bg-slate-800/75 dark:text-slate-300 dark:hover:bg-slate-800'
      )}
    >
      <Send className="h-3.5 w-3.5" />
      <span>完成后飞书通知我</span>
    </button>
  );

  // 芯片展示条件（ADR-0012 / 工单 04）：命中意图 且 agentMode 关 且 本草稿未 dismiss
  const showIntentChip =
    Boolean(detectedIntent) && !agentModeEnabled && !isDraftDismissed;

  const isSendDisabled = isLoading
    ? false
    : (!input.trim() && !attachment) || attachment?.status === 'uploading';

  useEffect(() => {
    if (isLoading) {
      wasSendDisabledRef.current = true;
      setIsSendJustReady(false);
      return;
    }
    if (wasSendDisabledRef.current && !isSendDisabled) {
      setIsSendJustReady(true);
      const timer = setTimeout(() => setIsSendJustReady(false), 200);
      wasSendDisabledRef.current = false;
      return () => clearTimeout(timer);
    }
    wasSendDisabledRef.current = isSendDisabled;
  }, [isSendDisabled, isLoading]);

  return (
    <div className={cn('mx-auto w-full', isEmptyCentered ? 'max-w-[740px]' : 'max-w-[820px]')}>
      {/* 附件预览：仅在有附件时占用额外高度 */}
      {attachment && (
        <div className="mb-2 flex items-center gap-2 px-1">
          <div className="inline-flex max-w-full items-center gap-2 rounded-xl border border-slate-900/[0.06] bg-white/70 px-2.5 py-1.5 backdrop-blur-md dark:border-white/10 dark:bg-slate-800/60">
            {attachment.status === 'uploading' ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-slate-500" />
            ) : attachment.type === 'image' ? (
              <div className="h-7 w-7 shrink-0 overflow-hidden rounded-md bg-slate-200 dark:bg-slate-600">
                {attachment.imageUrl && (
                  <img
                    src={attachment.imageUrl}
                    alt={attachment.name}
                    className="h-full w-full object-cover"
                  />
                )}
              </div>
            ) : (
              <FileText className="h-3.5 w-3.5 shrink-0 text-[#4a72f5]" />
            )}
            <span className="truncate text-xs text-slate-700 dark:text-slate-200 max-w-[140px] sm:max-w-[200px]">
              {attachment.name}
            </span>
            {attachment.size ? (
              <span className="shrink-0 text-[10px] text-slate-400">
                {formatFileSize(attachment.size)}
              </span>
            ) : null}
            {(attachment.status === 'ready' || attachment.status === 'error') && (
              <button
                type="button"
                onClick={handleRemoveAttachment}
                className="shrink-0 rounded-md p-0.5 hover:bg-slate-200 dark:hover:bg-slate-600"
                aria-label="删除附件"
              >
                <X className="h-3.5 w-3.5 text-slate-500" />
              </button>
            )}
            {attachment.status === 'error' && (
              <span className="truncate text-[10px] text-red-500" title={attachment.error}>
                {attachment.error || '失败'}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 智能意图升级芯片（能力发现 L0 路径，ADR-0012）：不抢焦点、不挡输入区 */}
      {showIntentChip && (
        <div className="mb-2 flex items-center px-1 animate-in fade-in slide-in-from-bottom-2 duration-fast ease-out-expo">
          <div
            data-testid="agent-intent-chip"
            onClick={handleChipClick}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleChipClick();
              }
            }}
            className={cn(
              'group inline-flex items-center gap-2 rounded-full border border-[#5e84fb]/30 bg-[#5e84fb]/[0.11] px-3 py-1.5 text-xs text-[#4a72f5] shadow-sm backdrop-blur-md',
              'transition-[background-color,border-color,box-shadow,transform] duration-fast ease-out-expo hover:bg-[#5e84fb]/[0.18] active:scale-[0.98] cursor-pointer select-none',
              'dark:border-[#7d98ff]/35 dark:bg-[#7d98ff]/[0.15] dark:text-[#93c5fd] dark:hover:bg-[#7d98ff]/[0.22]'
            )}
          >
            <span className="flex items-center gap-1 font-medium">
              <Globe className="h-3.5 w-3.5 shrink-0 text-[#4a72f5] dark:text-[#7d98ff]" />
              <span>联网查一下？</span>
            </span>
            <button
              type="button"
              onClick={handleChipDismiss}
              aria-label="关闭联网查询提示"
              className="relative -mr-1 flex h-6 w-6 items-center justify-center rounded-full text-[#4a72f5]/70 hover:bg-[#5e84fb]/20 hover:text-[#2f55d4] dark:text-[#93c5fd] dark:hover:bg-[#7d98ff]/20 after:absolute after:-inset-2.5 after:content-['']"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}

      {/* Agent 模式局部提示与工具感知状态条：不挤压输入坞布局、不遮挡发送按钮 */}
      {agentModeEnabled && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-1">
          <div className="flex flex-wrap items-center gap-2">
            <div
              data-testid="agent-mode-notice"
              className="flex items-center gap-1.5 text-[10px] sm:text-[11px] leading-tight text-[#4a72f5] dark:text-[#7d98ff]"
            >
              <Wrench className="h-3 w-3 shrink-0" />
              <span>Agent 模式 · 已切换至 DeepSeek Flash · 额度消耗更高</span>
            </div>

            {/* 场景能力包专属徽标（ADR-0014 / 工单 01） */}
            {activeCapabilityPack && (
              <div
                data-testid="capability-pack-badge"
                className="inline-flex items-center gap-1.5 rounded-full border border-[#5e84fb]/30 bg-[#5e84fb]/[0.11] px-2.5 py-0.5 text-[11px] font-medium text-[#2f55d4] shadow-sm backdrop-blur-md dark:border-[#7d98ff]/35 dark:bg-[#7d98ff]/[0.15] dark:text-[#93c5fd]"
              >
                <span className="flex items-center gap-1">
                  {activeCapabilityPack.key === 'deep-research' ? (
                    <Search className="h-3 w-3 text-[#4a72f5] dark:text-[#7d98ff]" />
                  ) : activeCapabilityPack.key === 'knowledge-qa' ? (
                    <BookOpen className="h-3 w-3 text-[#2f7a59] dark:text-[#6ee7b7]" />
                  ) : (
                    <FileText className="h-3 w-3 text-[#6d5ce7] dark:text-[#b8a5ff]" />
                  )}
                  <span>{activeCapabilityPack.name}</span>
                </span>
                <span className="text-[10px] opacity-80 shrink-0">
                  ({getCapabilityPackBudgetBadge(activeCapabilityPack)})
                </span>
                <button
                  type="button"
                  onClick={() => setCapabilityPackKey(null)}
                  aria-label="取消选择能力包"
                  className="ml-0.5 rounded-full p-0.5 hover:bg-[#5e84fb]/20"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 已选 @工具 芯片条（最多 3 个，可一键移除；无额外玻璃嵌套） */}
      {mentionedTools.length > 0 && (
        <div
          data-testid="mentioned-tools-bar"
          className="mb-2 flex flex-wrap items-center gap-1.5 px-1"
        >
          {mentionedTools.map((tool) => (
            <span
              key={tool.modelToolName}
              data-testid={`mentioned-tool-chip-${tool.modelToolName}`}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[#5e84fb]/30 bg-[#5e84fb]/[0.10] py-1 pl-2.5 pr-1.5 text-xs font-medium text-[#2f55d4] dark:border-[#7d98ff]/35 dark:bg-[#7d98ff]/[0.14] dark:text-[#93c5fd]"
            >
              <AtSign className="h-3 w-3 shrink-0" />
              <span className="truncate max-w-[160px]">{tool.displayName}</span>
              <button
                type="button"
                aria-label={`移除点名工具 ${tool.displayName}`}
                onClick={() => handleRemoveMentionedTool(tool.modelToolName)}
                className="relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full hover:bg-[#5e84fb]/20 after:absolute after:-inset-2.5 after:content-['']"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* 会话知识范围条与内联确认卡片（工单 15 / ADR-0105） */}
      <KnowledgeScopeBar
        mode="single"
        knowledgeScope={knowledgeScope}
        skipKnowledgeThisTurn={skipKnowledgeThisTurn}
        lastStatusLabel={lastScopeStatusLabel}
        pendingConfirmation={pendingScopeConfirmation}
        confirmationInFlight={confirmationInFlight}
        onToggleSkip={() => setSkipKnowledgeThisTurn(!skipKnowledgeThisTurn)}
        onResetAuto={() => setKnowledgeScope(null)}
        onRespondConfirmation={(optionId) => {
          void respondScopeConfirmation(optionId);
        }}
      />

      {/* 统一液态磨玻璃输入坞：聚焦微抬 + 顶光点亮 + 流式边框呼吸弥散光晕 */}
      <div
        className={cn(
          'chat-composer-box relative flex flex-col px-3.5 pt-3 pb-2.5',
          isDraftPulsing && 'is-draft-pulse',
          isLoading && 'is-streaming'
        )}
      >
        {/* @工具 候选浮层（实色高对比面，避免玻璃套玻璃；每项热区 ≥ 44px） */}
        {activeMention && (
          <div
            role="listbox"
            aria-label="选择要调用的工具"
            data-testid="tool-mention-menu"
            className="custom-scrollbar absolute bottom-full left-0 right-0 z-40 mb-2 max-h-[280px] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
          >
            {mentionToolsLoading && mentionCandidates.length === 0 ? (
              <div className="flex min-h-[44px] items-center justify-center gap-2 px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>正在加载可用工具…</span>
              </div>
            ) : mentionCandidates.length === 0 ? (
              <div className="flex flex-col items-center gap-1.5 px-3 py-4 text-center">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {activeMention.query
                    ? `未找到匹配「${activeMention.query}」的已启用工具`
                    : '暂无已启用的自定义或 MCP 工具'}
                </p>
                <Link
                  href="/tools"
                  onClick={() => setActiveMention(null)}
                  className="inline-flex min-h-[44px] items-center text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  前往我的工具配置
                </Link>
              </div>
            ) : (
              mentionCandidates.map((item, idx) => {
                const isHighlighted = idx === mentionHighlightIndex;
                return (
                  <button
                    key={item.modelToolName}
                    type="button"
                    role="option"
                    aria-selected={isHighlighted}
                    data-testid={`tool-mention-option-${item.modelToolName}`}
                    onMouseDown={(e) => {
                      // 阻止按钮抢占输入框焦点，避免点击完成前浮层失焦闪烁
                      e.preventDefault();
                    }}
                    onClick={() => handleSelectMentionTool(item)}
                    className={cn(
                      'flex w-full min-h-[44px] items-start gap-2.5 rounded-xl px-3 py-2 text-left transition-colors',
                      isHighlighted
                        ? 'bg-blue-50 text-slate-900 dark:bg-blue-950/50 dark:text-white'
                        : 'text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800/70'
                    )}
                  >
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800">
                      {item.kind === 'mcp' ? (
                        <Plug className="h-3.5 w-3.5 text-sky-500" />
                      ) : (
                        <Webhook className="h-3.5 w-3.5 text-amber-500" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-semibold">
                          {item.displayName}
                        </span>
                        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {item.kind === 'mcp'
                            ? item.serverName || 'MCP'
                            : item.kind === 'connector'
                              ? '官方连接器'
                              : 'Webhook'}
                        </span>
                        {item.requiresApproval && (
                          <span className="shrink-0 rounded-full bg-amber-500/10 px-1.5 py-0 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                            需审批
                          </span>
                        )}
                        {item.serverHealthStatus === 'unhealthy' && (
                          <span className="shrink-0 rounded-full bg-rose-500/10 px-1.5 py-0 text-[10px] font-medium text-rose-600 dark:text-rose-400">
                            连接异常
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {item.sessionDisabled
                          ? '当前会话已临时关闭（选中将自动恢复）'
                          : item.description}
                      </p>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        )}
        <span className="composer-top-highlight" aria-hidden="true" />
        {/* 上层：多行文本输入区（独占 100% 宽度，无动画瞬时自增高：移动 144px / 桌面 240px，溢出时自动显示顶底 14px 渐隐） */}
        <Textarea
          ref={textareaRef}
          rows={1}
          value={input}
          onChange={handleInput}
          onScroll={(e) => syncScrollFade(e.currentTarget)}
          onPaste={handlePaste}
          onKeyDown={handleKeyDown}
          onCompositionStart={handleCompositionStart}
          onCompositionEnd={handleCompositionEnd}
          placeholder={attachment ? '补充说明…' : '输入消息…'}
          title="按 ↵ 发送，Shift + ↵ 换行"
          style={
            scrollFade === 'both'
              ? {
                  WebkitMaskImage:
                    'linear-gradient(to bottom, transparent 0, #000 14px, #000 calc(100% - 14px), transparent 100%)',
                  maskImage:
                    'linear-gradient(to bottom, transparent 0, #000 14px, #000 calc(100% - 14px), transparent 100%)',
                }
              : scrollFade === 'top'
                ? {
                    WebkitMaskImage:
                      'linear-gradient(to bottom, transparent 0, #000 14px, #000 100%)',
                    maskImage:
                      'linear-gradient(to bottom, transparent 0, #000 14px, #000 100%)',
                  }
                : scrollFade === 'bottom'
                  ? {
                      WebkitMaskImage:
                        'linear-gradient(to bottom, #000 0, #000 calc(100% - 14px), transparent 100%)',
                      maskImage:
                        'linear-gradient(to bottom, #000 0, #000 calc(100% - 14px), transparent 100%)',
                    }
                  : undefined
          }
          className={cn(
            'custom-scrollbar max-h-[144px] sm:max-h-[240px] w-full resize-none border-0 bg-transparent px-0.5 py-0.5 text-[14.5px] leading-[1.58] text-slate-900 shadow-none outline-none caret-[#4a72f5] placeholder:text-slate-400 focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 dark:text-slate-100 dark:caret-[#7d98ff]',
            isEmptyCentered ? 'min-h-[50px]' : 'min-h-[40px]'
          )}
          disabled={isLoading}
        />

        {/* 下层：工具栏与唯一暗色圆形发送/停止主钮 */}
        <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-900/[0.06] pt-2 dark:border-white/[0.08]">
          {/* 左侧：辅助功能开关 */}
          <div className="flex flex-wrap items-center gap-1.5">
            {thinkingButton}

            {attachButton}

            {notifyFeishuButton}

            {/* 选择知识库与文档范围入口（工单 15 / US-4 / ADR-0105） */}
            <KnowledgeScopePicker
              knowledgeScope={knowledgeScope}
              onChange={setKnowledgeScope}
              disabled={isLoading}
            />

            {/* Agent 模式可用工具入口（ADR-0014 / 工单 02） */}
            {agentModeEnabled && (
              <SessionToolsPanel userTools={userTools} mcpTools={mcpTools} connectorTools={connectorTools} />
            )}
          </div>

          {/* 右侧：字数辅助（超过 300 字出现）与发送↔停止轻模糊形态桥接主按钮 */}
          <div className="flex items-center gap-2">
            {input.length > CHAR_COUNT_THRESHOLD && (
              <span className="text-[11px] tabular-nums text-slate-400/80 dark:text-slate-500/80 select-none">
                {input.length}
              </span>
            )}

            <Button
              type="button"
              onClick={isLoading ? stop : handleSend}
              disabled={isSendDisabled}
              className={cn(
                "chat-send-btn relative h-10 w-10 shrink-0 rounded-full border-0 p-0 select-none after:absolute after:-inset-1 after:content-['']",
                isLoading && 'is-swapped is-stopping',
                isSendJustReady && !isLoading && 'is-just-ready'
              )}
              size="icon"
              aria-label={isLoading ? '停止生成' : '发送'}
              title={isLoading ? '停止生成' : '发送'}
            >
              <span className="icon-swap h-4 w-4">
                <svg
                  className="icon-a h-4 w-4"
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
                <Square className="icon-b h-3.5 w-3.5 fill-current text-white" aria-hidden="true" />
              </span>
            </Button>
          </div>
        </div>
      </div>

      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        onChange={handleImageSelect}
        className="hidden"
      />
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf"
        onChange={handleFileSelect}
        className="hidden"
      />

      {/* 辅助说明：无额外边框，弱对比融入底板 */}
      <p className="mt-1.5 px-1 text-center text-[11px] leading-tight text-slate-400/85 dark:text-slate-500">
        <span className="hidden sm:inline">
          {isLoading ? 'AI 正在回复… · ' : ''}
          ↵ 发送 · Shift+↵ 换行 ·{' '}
        </span>
        生成内容请自行核实
      </p>
    </div>
  );
}
