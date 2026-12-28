/**
 * Agent 工具注册表（spec §5.3）
 *
 * 本文件位于 lib 层，禁止 import `@/app/**` 下任何模块（分层守卫）。
 *
 * 工具协议：每个工具声明 name / description / parameters(zod) / execute，
 * 新增工具只需注册一条 spec，编排层（agent-runner）无需改动 —— 开放的扩展点。
 *
 * 架构分工（ADR-0008 / ADR-0009）：
 * - 本注册表管理平台本地执行的自有工具（带 execute 实现）；
 * - 服务端执行工具（如 Ark web_search）由 ToolStreamProjector 在事件流层统一投影与动作规约，
 *   无需注册到本表，抹平双轨差异。
 *
 * parameters 用 zod 声明：既作服务端入参校验的唯一真源，又在交给
 * Vercel AI SDK 时经 zodSchema() 转为模型可见的 JSON Schema（避免双份定义漂移）。
 */

import { z } from 'zod';
import type {
  ChatStreamRetrievalResultEvent,
  CitationAnchor,
  KnowledgeDocumentTarget,
  MetadataFilterLoose,
} from '@repo/shared';
import type { MessageEvidenceRegistry } from '@/lib/rag/evidence-packer';
import { validateMcpToolArguments } from './mcp/schema';
export { ToolError } from './tool-error';

/** 授权给 Agent 知识工具的会话检索边界（工单 17 / ADR-0105） */
export interface AuthorizedKnowledgeScope {
  mode: 'auto' | 'explicit' | 'skipped';
  allowedKnowledgeBaseIds?: string[];
  allowedDocumentTargets?: KnowledgeDocumentTarget[];
  explicitFilter?: MetadataFilterLoose;
  inferredFilter?: MetadataFilterLoose;
}

/** 工具执行上下文（由编排层注入） */
export interface ToolExecutionContext {
  userId: string;
  /** 用户中断信号：工具执行需尽早响应中止（spec §7） */
  signal: AbortSignal;
  /** 本次请求的错误追踪 id（日志用） */
  errorId: string;
  /** 当前工具调用 ID（由执行管道注入，供证据编号登记表关联调用来源，工单 10） */
  callId?: string;
  /** 消息级共享证据编号登记表（由 Agent 运行器创建并注入，工单 10） */
  evidenceRegistry?: MessageEvidenceRegistry;
  /** 会话授权知识检索边界（显式模式下只允许收窄，严禁扩权，工单 17） */
  authorizedKnowledgeScope?: AuthorizedKnowledgeScope;
  /** 知识检索完成回调：发射无原文副本的分库检索结果事件（工单 17） */
  onRetrievalResult?: (event: ChatStreamRetrievalResultEvent) => void;
}

/** 工具执行结果（服务端内部结构） */
export interface ToolExecutionResult {
  /** 是否成功；失败时仍须给出可读的 contentForModel（供模型向用户解释） */
  ok: boolean;
  /** 进模型上下文的完整内容（未截断，由 tool-policy 统一按上限截断） */
  contentForModel: string;
  /** 下发前端事件的展示摘要（截断由 tool-policy 负责） */
  summaryForDisplay: string;
  /** 图像类工具的附件（进 Message.attachments，复用前端既有渲染通道） */
  attachment?: { kind: 'image'; url: string };
  /** 结构化切片引用映射字典（进 Message.citations，供前端直达溯源抽屉） */
  citations?: Record<number, CitationAnchor>;
}

/**
 * 写操作审批声明（AGENT-HITL-ACTION / ADR-0041）。
 *
 * 带此声明的工具不会被管道直接执行：参数校验通过后，管道调用 onPending 并返回「暂停等待审批」，
 * 由编排器下发审批请求事件并结束本次流。声明缺省 = 直接执行（现状）。
 */
export interface ToolApprovalPolicy {
  /** 工具 ID，随审批凭证一起绑定 */
  toolId: string;
  /** 可选工具中文展示名（如自定义 Webhook 名称「飞书群机器人」） */
  displayName?: string;
  /** 目标域名（仅 hostname），随审批请求展示给用户 */
  host: string;
  /** 可选飞书推送载体形态（不从 registry 反向引入 webhook 层，仅传递模式标识） */
  feishuPayloadMode?: 'msg_type_content' | 'plain_text';
  /** 飞书工具是否配置了自定义 bodyTemplate（用于卡片模式避免重复输出【标题】） */
  feishuHasBodyTemplate?: boolean;
  /** 飞书工具参数表是否声明了 string 类型 title 字段 */
  feishuHasTitleParam?: boolean;
  /** 个人远程 MCP 扩展附加安全绑定（Webhook 缺省） */
  mcp?: {
    serverId: string;
    serverName: string;
    snapshotVersion: number;
    configFingerprint: string;
  };
  /** 官方连接器标识（携带时跳过飞书群机器人 Webhook 正文接管，正文按连接器自身取源规则处理） */
  connector?: {
    provider: string;
  };
  /** 暂停时的副作用回调（如写入 pending_approval 审计）；失败不应阻断暂停 */
  onPending(ctx: ToolExecutionContext): Promise<void>;
}

/**
 * 入参契约的两种形态：
 * - `zod`：既有内置工具与 Webhook 工具的形态，校验走 Zod；
 * - `jsonSchema`：MCP 工具的形态（MCP 现行协议使用 JSON Schema 2020-12，
 *   允许 `oneOf`/`anyOf`/条件/`$defs`），转 Zod 会丢约束或误拒协议合法工具，
 *   因此保留原契约并用标准校验器校验。
 */
export type ToolParameters = z.ZodType | Record<string, unknown>;

/** 判定入参契约是否为 Zod 形态 */
export function isZodParameters(
  parameters: ToolParameters
): parameters is z.ZodType {
  return parameters instanceof z.ZodType;
}

/** 判定入参契约是否为 JSON Schema 形态（非 Zod 实例） */
function isJsonSchemaParameters(
  parameters: ToolParameters
): parameters is Record<string, unknown> {
  return !isZodParameters(parameters) && typeof parameters === 'object' && parameters !== null;
}

/** 工具规格 */
export interface AgentToolSpec {
  /** 唯一工具名（模型可见，蛇形命名） */
  name: string;
  /** 可选工具中文展示名（用于过程条与审批回执对用户友好呈现） */
  displayName?: string;
  /** 给模型看的工具说明（中文） */
  description: string;
  /** 入参 schema（Zod 或 JSON Schema 2020-12） */
  parameters: ToolParameters;
  /**
   * 单次执行超时（毫秒）。缺省时回落到 `ToolPolicy.timeoutMs`。
   * 供耗时量级明显高于其它工具者声明（如文生图实测 10.7–13.9s，远超通用 15s 的合理余量）。
   */
  timeoutMs?: number;
  /** 写操作审批声明；缺省表示无需审批、直接执行 */
  approval?: ToolApprovalPolicy;
  /** 可选来源服务名称（仅 MCP 工具携带，供 SSE 与过程卡片展示 `[MCP: <Server>]`） */
  serverName?: string;
  /** 执行工具；抛出的 ToolError 会被 policy 原样透传给用户文案 */
  execute(args: unknown, ctx: ToolExecutionContext): Promise<ToolExecutionResult>;
}

export interface ToolRegistry {
  /** 按名查找工具 */
  get(name: string): AgentToolSpec | undefined;
  /** 全部工具（交给模型时使用） */
  list(): AgentToolSpec[];
  /** 是否已注册 */
  has(name: string): boolean;
}

/** 创建工具注册表；重名时后者覆盖前者并告警，避免静默丢失 */
export function createToolRegistry(specs: AgentToolSpec[]): ToolRegistry {
  const map = new Map<string, AgentToolSpec>();
  for (const spec of specs) {
    if (map.has(spec.name)) {
      console.warn(`[agent] 工具重名，后者覆盖前者: ${spec.name}`);
    }
    map.set(spec.name, spec);
  }
  return {
    get: (name) => map.get(name),
    list: () => [...map.values()],
    has: (name) => map.has(name),
  };
}

/** 参数校验结果 */
export type ToolArgsValidation =
  | { ok: true; args: unknown }
  | { ok: false; reason: string };

/**
 * 用工具的 zod schema 校验模型给出的参数。
 * 失败时给出可读原因（会作为工具失败文案回给模型，帮助其修正重试）。
 */
export function validateToolArgs(spec: AgentToolSpec, rawArgs: unknown): ToolArgsValidation {
  if (isJsonSchemaParameters(spec.parameters)) {
    const result = validateMcpToolArguments(spec.parameters, rawArgs);
    if (result.ok) return { ok: true, args: result.value };
    return { ok: false, reason: result.reason };
  }

  const parsed = spec.parameters.safeParse(rawArgs);
  if (parsed.success) {
    return { ok: true, args: parsed.data };
  }
  const first = parsed.error.issues[0];
  const path = first?.path?.length ? `${first.path.join('.')}: ` : '';
  return { ok: false, reason: `参数校验失败（${path}${first?.message ?? '不符合要求'}）` };
}
