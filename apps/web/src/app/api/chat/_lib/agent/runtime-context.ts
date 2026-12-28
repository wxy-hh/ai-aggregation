/**
 * Agent 运行时上下文深模块（AgentRuntimeContext）— 架构评审 Candidate 04 / ADR-0011
 *
 * 核心职责（把低阶工具脚手架从 HTTP 路由层收归运行时内部）：
 * 1. 按需加载用户自定义 Webhook 工具：缺省查库（enabled=true 且非匿名，spec §4.6），
 *    加载失败降级为「无用户工具」路径，仅告警留痕、不阻断对话；
 * 2. 装配快照：调用 createUserWebhookToolsSnapshot 合并内置工具与用户 Webhook 工具注册表，
 *    并持有每请求生命周期内的调次闭包计数器；
 * 3. 统一产出完成态观测元数据：finishMetadata() 在流完成时读取实际派发次数，
 *    由编排器随 StreamCompletionFact 一次性交付给结算侧，路由层不再触碰闭包 getter。
 *
 * 接口即测试表面：loadUserTools 为可注入数据源（测试替身），baseRegistry 支持注入内存注册表，
 * 全流程可脱离数据库与网络进行确定性验证。
 */

import { prisma, type UserWebhookTool } from '@repo/db';
import { getCapabilityPack } from '@repo/shared';
import { createToolRegistry, type ToolRegistry } from '@/lib/agent/registry';
import { createMcpClientManager } from '@/lib/agent/mcp/client';
import { createUserWebhookToolsSnapshot } from './tools/user-webhook';
import {
  createUserConnectorToolsSnapshot,
  type LoadedFeishuConnector,
} from './tools/user-connectors';
import { decryptFeishuBindingCredentials } from '@/lib/connectors/feishu-docs-client';
import {
  createUserMcpToolsSnapshot,
  defaultLoadMcpServers,
  type LoadedMcpServerBundle,
  type McpAuditWriter,
  type McpRunClient,
  type McpRuntimeClientOptions,
} from './tools/user-mcp';
import { getDefaultToolRegistry } from './tools';

/** 完成态观测元数据（仅观测，不影响计费口径） */
export interface AgentRuntimeFinishMetadata {
  /** 本次请求用户 Webhook 工具实际派发次数（被每请求上限拦截的调用不计入） */
  webhookCalls: number;
  /** 本次请求用户 MCP 工具实际派发次数（仅用于结算 metadata 留痕，不改变一口价） */
  mcpCalls?: number;
}

/** Agent 运行时上下文：工具注册表与结算观测元数据的唯一来源 */
export interface AgentRuntimeContext {
  /** 合并后的工具注册表（内置工具 + 用户自定义 Webhook 工具 + MCP 工具），供编排器派发 */
  readonly registry: ToolRegistry;
  /** 流完成时索取观测元数据（窄接口：读取运行时内部闭包计数） */
  finishMetadata(): AgentRuntimeFinishMetadata;
  /** 幂等释放运行时持有的连接（如本次运行内的 MCP 会话）；异常只告警不抛出 */
  dispose?(): Promise<void>;
}

export interface AgentRuntimeContextOptions {
  /** 当前请求用户 id */
  userId: string;
  /** 日志关联 id（工具加载失败时留痕用） */
  errorId?: string;
  /** 用户工具加载注入点（测试替身 / 自定义数据源），缺省走数据库查询 */
  loadUserTools?: (userId: string) => Promise<UserWebhookTool[]>;
  /** 用户 MCP 配置与快照加载注入点，缺省走数据库查询 */
  loadMcpServers?: (userId: string) => Promise<LoadedMcpServerBundle[]>;
  /** 是否挂载官方连接器（默认 false：只有网页端对话显式开启，飞书机器人入站与调试调用不开启） */
  mountOfficialConnectors?: boolean;
  /** 加载已启用且凭证就绪的飞书文档连接器；缺省查数据库 */
  loadFeishuConnector?: (userId: string) => Promise<LoadedFeishuConnector | null>;
  /** 运行内 MCP 客户端创建注入点，缺省为受控 McpClientManager */
  createMcpClient?: () => McpRunClient;
  /** MCP 客户端调用额外选项（仅受控测试服务注入，生产不传） */
  mcpClientOptions?: McpRuntimeClientOptions;
  /** MCP 调用审计写入注入点 */
  mcpCallAudit?: McpAuditWriter;
  /** 基础注册表（缺省为内置工具注册表单例），供测试注入内存注册表 */
  baseRegistry?: ToolRegistry;
  /** 可选场景能力包 key（ADR-0014 / 工单 01） */
  capabilityPack?: string;
  /** 会话级临时停用的工具键名列表（ADR-0014 / 工单 02） */
  disabledToolKeys?: string[];
  /** 用户有效知识库探活注入点（工单 08 / QA-010：无库过滤），缺省走数据库 count 查询 */
  hasKnowledgeBases?: (userId: string) => Promise<boolean>;
  /** 用户会话记忆检索开关状态，缺省时自动查询数据库判断用户是否已开启 (工单 09) */
  memorySearchEnabled?: boolean;
  /** 飞书闭环隔离开关：true 时屏蔽全部用户 Webhook 与 MCP 外部工具，仅挂载内置闭环白名单 */
  excludeExternalTools?: boolean;
  /** 增量补查只读开关（ADR-0104）：仅放行内置只读检索（web_search/web_fetch/有库时 knowledge_search），忽略停用搜索键 */
  readonlyResearchOnly?: boolean;
  /** 本轮跳过知识检索（工单 17）：为 true 时将 knowledge_search 与 knowledge_outline 纳入禁用集 */
  skipKnowledgeRetrieval?: boolean;
}

/**
 * 默认加载实现：查询该用户已启用的 Webhook 工具。
 * 与旧路由层 defaultGetUserTools 行为完全一致，仅归属地迁移至此。
 */
async function defaultLoadUserTools(userId: string): Promise<UserWebhookTool[]> {
  return prisma.userWebhookTool.findMany({
    where: { userId, enabled: true },
  });
}

/**
 * 默认知识库探活实现：查询用户是否存在有效知识库 (QA-010)
 */
async function defaultHasKnowledgeBases(userId: string): Promise<boolean> {
  try {
    const count = await prisma.knowledgeBase.count({
      where: { userId, status: 'active' },
    });
    return count > 0;
  } catch (error) {
    console.warn('[runtime-context] 查询用户知识库存在性失败，降级为无库处理', error);
    return false;
  }
}

/**
 * 创建单次请求的 Agent 运行时上下文。
 *
 * 异步：内部可能发起数据库查询；任何加载异常均被吞掉并降级（不向外抛）。
 */
/** 默认从数据库加载已启用且飞书绑定已连接、有本人标识的飞书文档连接器 */
async function defaultLoadFeishuConnector(
  userId: string
): Promise<LoadedFeishuConnector | null> {
  const [connector, binding] = await Promise.all([
    prisma.userConnector.findUnique({
      where: { userId_provider: { userId, provider: 'feishu_docs' } },
    }),
    prisma.userChannelBinding.findUnique({
      where: { userId_channelType: { userId, channelType: 'feishu' } },
    }),
  ]);
  if (!connector?.enabled || !binding || binding.status !== 'connected' || !binding.externalUserId) {
    return null;
  }
  const creds = decryptFeishuBindingCredentials(binding);
  return {
    connectorId: connector.id,
    ownerOpenId: binding.externalUserId,
    appId: creds.appId,
    appSecret: creds.appSecret,
  };
}

export async function createAgentRuntimeContext(
  options: AgentRuntimeContextOptions
): Promise<AgentRuntimeContext> {
  const {
    userId,
    errorId,
    loadUserTools = defaultLoadUserTools,
    loadMcpServers = defaultLoadMcpServers,
    createMcpClient,
    mcpClientOptions,
    mcpCallAudit,
    mountOfficialConnectors = false,
    loadFeishuConnector = defaultLoadFeishuConnector,
    baseRegistry,
    capabilityPack,
    disabledToolKeys,
    hasKnowledgeBases,
    excludeExternalTools = false,
    readonlyResearchOnly = false,
    skipKnowledgeRetrieval = false,
  } = options;

  // 0. 规范化临时停用键名集合（容错清洗非字符串项）
  const disabledSet = new Set(
    Array.isArray(disabledToolKeys)
      ? disabledToolKeys.filter((k): k is string => typeof k === 'string' && Boolean(k.trim()))
      : []
  );

  // 本轮不查：禁用知识库检索与大纲工具（工单 17）
  if (skipKnowledgeRetrieval) {
    disabledSet.add('knowledge_search');
    disabledSet.add('knowledge_outline');
  }

  // 会话记忆检索动态剔除闸门 (工单 09 / QA-005 / QA-006)：若未开启记忆检索，将 memory_search 剔除
  let isMemoryEnabled = options.memorySearchEnabled;
  if (isMemoryEnabled === undefined) {
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { memorySearchEnabled: true },
      });
      isMemoryEnabled = user?.memorySearchEnabled === true;
    } catch {
      isMemoryEnabled = false;
    }
  }

  if (!isMemoryEnabled) {
    disabledSet.add('memory_search');
  }

  // 1. 加载用户工具：飞书等闭环入口指定 excludeExternalTools 时强制零挂载；其余失败降级为无用户工具
  let userTools: UserWebhookTool[] = [];
  if (!excludeExternalTools) {
    try {
      const loadedUserTools = await loadUserTools(userId);
      userTools = Array.isArray(loadedUserTools) ? loadedUserTools : [];
    } catch (error) {
      console.warn('[chat] 加载用户自定义工具失败，按无用户工具继续', {
        errorId,
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
      userTools = [];
    }
  }

  // 二次过滤用户自定义 Webhook 工具：剔除被临时停用的工具（支持按 id、callName 或 wh_ 前缀）
  const effectiveUserTools = userTools.filter((tool) => {
    if (disabledSet.has(tool.id)) return false;
    if (disabledSet.has(tool.callName)) return false;
    if (disabledSet.has(`wh_${tool.callName}`)) return false;
    return true;
  });

  // 1.1 查询用户是否有名下有效知识库（QA-010：无知识库动态剔除 knowledge_search，避免浪费 prompt tokens）
  let userHasKb = false;
  try {
    userHasKb = await (hasKnowledgeBases ?? defaultHasKnowledgeBases)(userId);
  } catch (error) {
    console.warn('[runtime-context] 检查用户知识库存在性异常，按无知识库降级处理', {
      userId,
      errorId,
      error: error instanceof Error ? error.message : String(error),
    });
    userHasKb = false;
  }

  // 2. 基础内置工具注册表：依据能力包白名单、临时停用键与无知识库过滤进行动态收敛（双重安全闸门，ADR-0014 / QA-010）
  const initialBaseRegistry = baseRegistry ?? getDefaultToolRegistry();
  let effectiveBaseRegistry = initialBaseRegistry;
  const pack = getCapabilityPack(capabilityPack);
  const whitelist = pack ? new Set(pack.toolWhitelist) : null;
  const initialSpecs = initialBaseRegistry.list();

  const filteredSpecs = initialSpecs.filter((spec) => {
    // 增量补查只读检索白名单（ADR-0104）：优先于能力包白名单与临时停用键，物理排除画图与一切非只读内置工具
    if (readonlyResearchOnly) {
      if (spec.name === 'web_search' || spec.name === 'web_fetch') return true;
      if (spec.name === 'knowledge_search') return userHasKb && !skipKnowledgeRetrieval;
      return false;
    }
    // 场景能力包白名单严格拦截（非白名单内置工具绝对过滤）
    if (whitelist && !whitelist.has(spec.name)) return false;
    // 会话级临时停用过滤
    if (disabledSet.has(spec.name)) return false;
    // QA-010：用户无有效知识库时动态剔除 knowledge_search
    if (spec.name === 'knowledge_search' && !userHasKb) return false;
    return true;
  });

  // 仅在实际发生过滤或能力包指定时创建新注册表；若无变化则复用 initialBaseRegistry 保持零开销
  if (filteredSpecs.length !== initialSpecs.length || pack) {
    effectiveBaseRegistry = createToolRegistry(filteredSpecs);
  }

  // 3. 装配快照：合并已收敛的内置工具与用户 Webhook 扩展插槽 + 每请求调次闭包计数器
  const snapshot = createUserWebhookToolsSnapshot(effectiveUserTools, effectiveBaseRegistry);

  // 3.1 加载并合并用户 MCP 工具（excludeExternalTools 时彻底跳过）
  let mcpBundles: LoadedMcpServerBundle[] = [];
  if (!excludeExternalTools) {
    try {
      const loadedMcp = await loadMcpServers(userId);
      mcpBundles = Array.isArray(loadedMcp) ? loadedMcp : [];
    } catch (error) {
      console.warn('[chat] 加载用户 MCP 工具失败，按无 MCP 工具继续', {
        errorId,
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
      mcpBundles = [];
    }
  }

  let activeMcpClient: McpRunClient | null =
    !excludeExternalTools && (mcpBundles.length > 0 || Boolean(createMcpClient))
      ? (createMcpClient ?? (() => createMcpClientManager()))()
      : null;

  const mcpSnapshot =
    mcpBundles.length > 0 && activeMcpClient
      ? createUserMcpToolsSnapshot(mcpBundles, snapshot.registry, {
          disabledKeys: disabledSet,
          mcpClient: activeMcpClient,
          mcpClientOptions,
          writeAudit: mcpCallAudit,
        })
      : {
          registry: snapshot.registry,
          getMcpCallsCount: () => 0,
          hasMountedTools: false,
        };

  // 3.2 官方连接器：默认关闭，仅网页端对话显式开启（ADR-0101）
  let connectorBaseRegistry = mcpSnapshot.registry;
  if (mountOfficialConnectors && !excludeExternalTools) {
    try {
      const loadedFeishu = await loadFeishuConnector(userId);
      if (loadedFeishu) {
        connectorBaseRegistry = createUserConnectorToolsSnapshot([loadedFeishu], mcpSnapshot.registry, {
          disabledKeys: disabledSet,
        }).registry;
      }
    } catch (error) {
      console.warn('[chat] 加载官方连接器失败，按无连接器工具继续', {
        errorId,
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  let disposePromise: Promise<void> | null = null;
  const dispose = (): Promise<void> => {
    if (disposePromise) return disposePromise;
    const target = activeMcpClient;
    activeMcpClient = null;
    disposePromise = (async () => {
      if (!target) return;
      try {
        await target.close();
      } catch (error) {
        console.warn('[runtime-context] 释放 MCP 客户端连接失败，已忽略:', {
          errorId,
          userId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
    return disposePromise;
  };

  // 4. 窄接口暴露：注册表给编排器，观测元数据给完成态结算，dispose 给运行结束与提前退出路径
  return {
    registry: connectorBaseRegistry,
    finishMetadata: () => ({
      webhookCalls: snapshot.getWebhookCallsCount(),
      mcpCalls: mcpSnapshot.getMcpCallsCount(),
    }),
    dispose,
  };
}
