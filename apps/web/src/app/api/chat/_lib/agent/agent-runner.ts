/**
 * Agent 有界多步自主循环编排器（spec §4 / D-二期-4/5/6/7/8）
 *
 * 流程：
 * 1. 主循环：
 *    - 决策步（streamText + tools，每轮 stopWhen: stepCountIs(1)）
 *    - 决策步文本先缓冲，步末路由：
 *      - 有自有工具调用 → 以 agent_note 事件一次性下发（进过程卡片、不进正文、不入历史持久化）
 *      - 无自有工具调用且有文本 → 以 text-delta 下发（它就是最终回答，降级路径行为不变，循环结束）
 *      - 无自有工具调用且无文本（典型：providerExecuted 搜索被 maxToolCalls 截断）→
 *        不终结，注入仅进模型通道的引导语后续一轮（步数上限兜底）
 *    - 工具顺序执行：成对推送 tool_call / tool_result 事件，支持退化保护与边界封顶
 *    - 工具执行结果回注消息序列 → 继续下一轮决策
 * 2. 收尾步：
 *    - 若达到 maxSteps 上限或因熔断/超限/超时提前退出循环且尚未产出回答，
 *      再调一次不挂 tools 的 streamText（收尾步），强制流式产出最终回答。
 *    - 全程模型调用总数 ≤ maxSteps。
 *
 * 边界四件套（收敛于 agent-config.ts）：
 * - AGENT_MAX_STEPS = 5（最多 3 轮常规「决策 + 工具」+ 1 步自愈预留 + 1 次强制收尾步，ADR-0039）；
 * - AGENT_MAX_TOOL_CALLS_PER_ROUND = 3（单轮工具上限）；
 * - AGENT_MAX_TOOL_CALLS_TOTAL = 10（每请求全局工具上限）；
 * - AGENT_RUN_TIME_BUDGET_MS = 240s（整请求运行时间预算，决策前与工具执行前双重检查）。
 *
 * 工具治理（去重缓存 / 单轮、全局、出图三重上限 / 连败熔断 / 时间预算 / 合规二道检查 /
 * 重试引导）已收敛于深模块 ToolExecutionPipeline（lib/agent/tool-pipeline.ts，ADR-0008）；
 * 服务端工具（web_search）与自有工具在流层的统一投影与动作契约规约已收敛于
 * 适配器 ToolStreamProjector（lib/agent/tool-projector.ts，ADR-0009）：
 * 编排器完全消除对 providerExecuted 与查询词提取的特异分支与类型断言。
 *
 * 链式调用状态（previous_response_id 追踪、增量推演与无 ID 断链自愈全量回退）已收敛于
 * 深模块 ChainedMessageSession（lib/agent/chained-session.ts，ADR-0010）：
 * 编排器完全消除对 previousResponseId、pendingIncrement 与 currentMessages 的散落维护。
 *
 * 传输与协议：
 * - 一期 400 根因 = SDK store:true 默认下把响应历史项序列化为 item_reference，Ark 拒绝（并非 Responses API 不支持多轮）；
 * - 现为 Responses API + 请求内 previous_response_id 链式 + 仅回发增量工具结果；
 * - 本地全量累积历史由会话深模块维护，作为无链（响应无 id）时的发送回退与断链自愈依据；
 * - 三态判定不变：「有产出」= 正文或工具成功交付产物任一存在，中断/异常按 hasOutput 判 partial/failed；
 * - usage 逐轮累加，漏步时记录警告日志；截断提示（finishReason === 'length'）继续生效。
 */

import {
  stepCountIs,
  streamText,
  tool,
  zodSchema,
  type ModelMessage,
  type StreamTextResult,
  type ToolSet,
} from 'ai';
import { jsonSchema, generateText } from 'ai';
import {
  buildFeishuTextPayload,
  checkFeishuPayloadByteLimit,
  clampFeishuTitle,
  evaluateFeishuDirectShortText,
  extractFeishuCandidateText,
  generateFeishuDigest,
  isFeishuWebhookHost,
  renderFeishuCardDigestText,
  renderFeishuPayload,
  type FeishuPayloadMode,
} from '@/lib/webhook/feishu-digest';
import { createProvider, type ProviderName } from '@repo/providers';
import {
  getCapabilityPack,
  createArtifactStreamExtractor,
  sanitizeCitationRecord,
  stripToolCallCitationSnapshots,
  type AgentPlan,
  type PlanStepStatus,
  updatePlanStepStatus,
  attachToolCallToRunningStep,
  finalizePlanExecution,
} from '@repo/shared';
import {
  generateAgentPlan,
  normalizeResearchPlanSteps,
  shouldGeneratePlanForInput,
} from './planner';
import {
  buildPlanExecutionGuidance,
  buildPlanSummaryGuidance,
  computeSummaryEntryTransitions,
  computeToolRoundStepTransitions,
  summarizeStageToolCalls,
  type RoundToolCallInfo,
} from './plan-progress';
import {
  evaluateAgentProgress,
  buildRemedyNote,
  buildRemedyNudge,
  buildLimitationPrompt,
  extractUserPrompt,
} from './evaluator';
import { normalizeUsage } from '@/lib/ai-usage';
import type {
  ChatStreamEvidenceGap,
  ChatStreamRetrievalResultEvent,
  ChatStreamRetrievalUsage,
  ChatStreamTerminalEvent,
  WireMessage,
} from '@repo/shared';
import { encodeSseEvent } from '../sse';
import { buildChatBlockedText, detectChatSensitiveTopic } from '../chat-safety';
import { resolveChatStreamUsage } from '../chat-usage';
import type { StreamCompletionFact, EvaluatorAuditMetadata } from '../types';
import { summarizeArgs } from '@/lib/agent/tool-policy';
import { createToolExecutionPipeline } from '@/lib/agent/tool-pipeline';
import { MessageEvidenceRegistry } from '@/lib/rag/evidence-packer';
import { projectDecisionStream, type RawToolCall } from '@/lib/agent/tool-projector';
import { createChainedMessageSession } from '@/lib/agent/chained-session';
import { issueApprovalToken } from '@/lib/agent/approval-token';
import {
  AGENT_MAX_CONSECUTIVE_FAILURES,
  AGENT_MAX_IMAGE_GENERATES,
  AGENT_MAX_STEPS,
  AGENT_MAX_TOOL_CALLS_PER_ROUND,
  AGENT_MAX_TOOL_CALLS_TOTAL,
  AGENT_RESEARCH_MAX_TOOL_CALLS_TOTAL,
  AGENT_RUN_TIME_BUDGET_MS,
  AGENT_SUMMARY_OUTPUT_LIMIT,
  resolveDecisionStepOutputLimit,
} from './agent-config';
import { isZodParameters, type AuthorizedKnowledgeScope, type ToolRegistry } from '@/lib/agent/registry';
import { formatMentionedToolsPrompt } from '@/lib/agent/tool-mentions';
import { prisma } from '@repo/db';
import { resolveConnectorDocBody } from '@/lib/connectors/source-body';
import type { ObservabilityTrace } from '@/lib/observability/langfuse-client';
import type { AgentRuntimeScope } from './runtime-scope';
import { RESEARCH_FOLLOW_UP_COMPOSING_NOTE } from '@/lib/agent/research-follow-up';

export interface AgentRunOptions {
  userId: string;
  provider: ProviderName;
  model: string;
  messages: WireMessage[];
  /** 单步输出上限（决策步单轮基准 cap，如 4,096） */
  stepOutputLimit: number;
  /** 本次会话总预留输出限额（用于决策步多轮累计剩余额度动态封顶） */
  totalOutputLimit?: number;
  /** 收尾步输出上限（用于长篇技术研报/完整交付物，默认 8192） */
  summaryOutputLimit?: number;
  signal: AbortSignal;
  errorId: string;
  /**
   * 运行时所有权 scope（ADR-0073 §3）：工具注册表与完成态观测元数据的唯一来源。
   * 编排器只经此窄接口取注册表与产出 webhookCalls，不接触工具装配细节；
   * 入口一次性交接所有权，此后由编排器的全部终态唯一释放运行时连接。
   */
  runtime: AgentRuntimeScope;
  /**
   * 完成事实回调（ADR-0074）：编排器只提供执行事实原料，
   * 返回值是完成生命周期投影出的唯一公共终止事件。
   */
  onFinish: (fact: StreamCompletionFact) => Promise<ChatStreamTerminalEvent>;
  /** 最大模型调用步数（默认为 AGENT_MAX_STEPS = 5），为后续自适应降级预留参数面 */
  maxSteps?: number;
  /** 全局工具调用次数上限覆盖（未传时按 capabilityPack 取默认：深度调研 24，其余 10，ADR-0103） */
  maxToolCallsTotal?: number;
  /** 整请求运行时间预算毫秒数（默认为 AGENT_RUN_TIME_BUDGET_MS = 240,000） */
  runTimeBudgetMs?: number;
  /** 绑定的场景能力包 key（ADR-0014 / 工单 01） */
  capabilityPack?: string;
  /** 专属系统提示词（如能力包系统提示词；未传时自动按 capabilityPack 解析） */
  systemPrompt?: string;
  /** 会话级临时停用的工具键名列表（ADR-0014 / 工单 02） */
  disabledToolKeys?: string[];
  /** 用户通过 @ 显式点名的已挂载模型工具名（T5 / ADR-0100 决策 6） */
  mentionedToolNames?: string[];
  /** 是否开启深度思考模式（ADR-0016 / 工单 03） */
  thinking?: boolean;
  /** 可选的可观测性 Root Trace 实例（工单 01 观测底座接入） */
  trace?: ObservabilityTrace;
  /** 产物上下文注入文本（ADR-0037 §4，服务端复核后生成）：仅追加到当次系统提示词 */
  artifactContextPrompt?: string;
  /**
   * 飞书收件人正文的渲染源（RecipientBody / ADR-0088）：标题 + 用于提炼要点的源文本。
   * 与工作台开关解耦——聚焦产物全文优先，缺省时由路由层回退到最近一条助手回复。
   * 仅在飞书 Webhook 写操作签发凭证前用于生成正文，不写回产物；缺省时飞书推送被显式阻止。
   */
  feishuPushSource?: {
    title: string;
    content: string;
  };
  /** 官方连接器建文档取源上下文（仅连接器审批使用；ADR-0101 决策 4） */
  connectorSourceContext?: {
    artifactContext?: unknown;
  };
  /** 是否开启前置规划阶段（ADR-0038 / AGENT-PLAN-DAG，默认 true） */
  enablePlanning?: boolean;
  /** 是否禁用质检反思节点（消融实验变量切缝，默认 false，即默认开启反思质检） */
  disableEvaluator?: boolean;
  /** 增量补查模式（ADR-0104）：无计划只读补查环，决策步纯文本统一转无工具收尾步 */
  researchFollowUp?: boolean;
  /** 增量补查是否原位章节补丁更新原产物（服务端 artifactResolution.mode === 'full' 时传 true） */
  researchFollowUpPatchInPlace?: boolean;
  /** 审批凭证绑定的会话范围（AGENT-HITL-ACTION / ADR-0041），缺省为空串 */
  approvalScope?: string;
  /** 会话授权知识检索边界（工单 17 / ADR-0105） */
  authorizedKnowledgeScope?: AuthorizedKnowledgeScope;
  /**
   * 已验签的审批恢复调用（ADR-0041 §3）：编排器在首轮决策前直接执行这一次被批准的调用，
   * 并把「调用 + 结果」合成一对工具消息注入上下文，模型据此继续，不重新决策。
   * 调用方（handler）必须已完成验签与一次性标记。
   */
  resume?: {
    callId: string;
    toolName: string;
    params: unknown;
    /** 服务端签发时判定的「仍有后续步骤」；false 表示终态单步，走 Fast Finish（ADR-0082） */
    hasPendingSteps?: boolean;
  };
}

/**
 * 交付物与产物规范提示词（ADR-0037）：
 * 产物输出格式 + 修改既有产物时的 identifier 沿用、章节补丁、另起文档与工作台关闭约束。
 */
export const ARTIFACT_GUIDELINE = `【交付物与产物规范】：当回答包含长篇分析研报（>500字）、对比表格、完整代码文件时，请将其作为独立产物（Artifact）输出。格式：<artifact identifier="唯一英文ID" type="markdown|table|code" title="中文标题" language="可选语言">正文</artifact>。在标签外部仅输出简短导引说明（例如「报告已整理在右侧工作台」），不重复铺陈长文。
修改已有产物时遵守：
1. 修改已有产物必须沿用其原 identifier，不要换新 ID；
2. 对带标题结构的 Markdown 长文，只改动被要求修改的章节：输出 <artifact identifier="原ID" type="markdown" title="原标题" section="## 标题行">，其中 section 必须从「标题目录」中原样抄写该标题行（含 # 号与全部文字，不得改写），标签内容以该标题行开头、只包含被修改的章节（含其子章节），不要输出未修改的章节；需修改多个章节时输出多个带 section 的产物标签；
3. 代码、表格或没有标题结构的短文，沿用原 identifier 整篇输出完整新版本，不使用 section；
4. 用户要求「另起一份」「新建」「英文版」等独立文档时，使用全新的 identifier，不要覆盖原产物；
5. 工作台未展开时你看不到产物正文，不得凭空重写已有产物，应提示用户先打开右侧工作台并聚焦该产物。`;

/** 多步 usage 的累加结构（null 表示至今无任何有效 usage） */
interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

/** 把注册表投影为 AI SDK 的工具集；不提供 execute —— SDK 停在 tool-call，由本编排器执行 */
function buildToolSet(registry: ToolRegistry): ToolSet {
  const set: ToolSet = {};
  for (const spec of registry.list()) {
    set[spec.name] = tool({
      description: spec.description,
      // 入参契约有两种形态：Zod（既有工具）与 JSON Schema 2020-12（MCP 工具）。
      // 两者都由服务端按同一契约校验，模型侧只关心可见的 JSON Schema。
      inputSchema: isZodParameters(spec.parameters)
        ? zodSchema(spec.parameters)
        : jsonSchema(spec.parameters as Record<string, unknown>),
    });
  }
  return set;
}

/** 工具结果注入模型前的合规检查（spec §5.5 检查点 2） */
function guardToolContent(content: string, toolName: string): string {
  const topic = detectChatSensitiveTopic(content);
  if (!topic) return content;
  console.warn('[agent] 工具结果命中合规拦截', { tool: toolName, topic });
  return `${buildChatBlockedText(topic)}\n（以上内容来自工具抓取，已被安全策略拦截）`;
}

/**
 * 签发审批凭证时判定「是否仍有后续步骤」（ADR-0082）。
 * 只统计 pending 步骤：被审批的写操作本身正处于 running（或即将 completed），
 * 把它算作「后续步骤」会让任何单步推送都被误判为多步，Fast Finish 永不触发。
 */
export function computeHasPendingSteps(
  plan: { steps: Array<{ status: string }> } | null | undefined
): boolean {
  return Boolean(plan?.steps.some((s) => s.status === 'pending'));
}

/** 收尾总结阶段无工具可用声明：防止模型在无 tools 参数时输出原始 DSML 调用标记 */
const SUMMARY_NO_TOOL_OVERRIDE = `【最终汇总阶段强制约束】：工具调用阶段已结束，当前没有任何可调用的工具，也禁止调用任何工具。请直接输出完整、结构化、排版清晰的中文正文回答（或使用 <artifact> 标签），严禁输出 <｜DSML｜...>、<|DSML|...>、<function_calls> 等任何工具调用协议标记；若未能成功生成配图，请在文末如实说明，绝不虚构配图。`;

/** 增量补查决策步指引（ADR-0104）：聚焦缺口只读检索，不重复背景，不直接吐长报告 */
const RESEARCH_FOLLOW_UP_GUIDANCE = `【增量补查指引】：本次是对一份已有调研报告的定向补充检索。用户最新提问指明了原报告未完成的环节，上方已提供原报告上下文（如有）。
1. 只针对未完成的缺口环节做精准补充检索（优先用具体关键词搜索，必要时抓取 1~2 个高价值网页核实数据），不要重复搜索原报告已充分覆盖的背景内容；
2. 本次只做只读补充检索，不执行任何外部推送、写文档或配图操作（相关工具未挂载）；
3. 补充检索控制在 1~3 轮内完成。完成或确认现有结果可用后，停止调用工具并输出一句简短的检索小结；严禁在当前轮直接输出长篇报告全文或 <artifact> 标签（系统会在随后的独立无工具撰写阶段统一更新报告）。`;

/** 增量补查无工具收尾指引：原位 SectionPatch 或新「补查更新版」产物二选一（ADR-0104） */
function buildResearchFollowUpSummaryPrompt(patchInPlace: boolean): string {
  if (patchInPlace) {
    return [
      '【补查报告原位更新任务（工具已关闭，严禁调用任何工具）】：请结合上方【当前产物上下文】中的原报告全文与本次补查检索结果，更新原报告产物。',
      '严格规则：',
      '1. 必须沿用原报告产物的原 identifier（见上方 identifier=…），使用章节补丁格式：<artifact identifier="原identifier" type="markdown" title="原标题" section="## 标题行">，标签内容必须以该标题行开头且只包含更新后的该章节正文；',
      '2. section 必须从上方「标题目录」中原样抄写一行（含 # 号与全部文字）。系统补丁机制对目录里不存在的标题会报 not-found 失败，因此严禁编造目录里不存在的新标题作为 section；请把本次补查到的新事实、数据与交叉验证结论合并进内容最相关的 1~3 个既有章节进行整节替换；',
      '3. 不要不带 section 整篇重写原报告，不要改动与补查无关的章节内容，不要编造本次检索没有依据的新数据；',
      '4. 标签外部只输出 1~3 句简短中文说明，告诉用户本次补充了哪些检索发现与更新了哪些章节（不要复述报告全文）。',
    ].join('\n');
  }
  return [
    '【补查报告更新版生成任务（工具已关闭，严禁调用任何工具）】：请整合对话历史中原报告已有结论与本次补充检索到的新资料，输出一份完整、结构化的新版调研报告产物。',
    '严格规则：',
    '1. 使用全新的英文 identifier（不要沿用任何已有 identifier），输出 <artifact identifier="新的英文 identifier" type="markdown" title="原标题（补查更新版）">完整报告正文</artifact>（原标题取原报告主题并加「（补查更新版）」后缀）；',
    '2. 报告正文需完整覆盖原报告核心结论，并把本次补查核实到的新事实、数据、不同观点交叉验证自然融入对应章节；保留关键信息来源名称，不虚构未检索到的数字；',
    '3. 标签外部只输出 1~2 句简短说明，告知用户已生成整合补充内容的新版报告（不重复铺陈报告长文）。',
  ].join('\n');
}

/** 匹配 DeepSeek DSML 工具调用协议起始标记（兼容半角/全角竖线及空白） */
const DSML_START_RE = /<[|｜\s]*DSML/iu;

/** 剔除偶发泄漏的 DSML 工具调用原始文本（先匹配外层 calls/invoke 闭合块，防止内层 parameter 标签提前截断） */
function stripLeakedDsmlMarkup(raw: string): string {
  return raw
    .replace(/<[|｜\s]*DSML[|｜\s]*(?:function_)?calls[\s\S]*?<\/[|｜\s]*DSML[|｜\s]*(?:function_)?calls\s*>/giu, '')
    .replace(/<[|｜\s]*DSML[|｜\s]*invoke[\s\S]*?<\/[|｜\s]*DSML[|｜\s]*invoke\s*>/giu, '')
    .replace(/<[|｜\s]*DSML[|｜\s]*[\s\S]*?<\/[|｜\s]*DSML[|｜\s]*[^>]*>/giu, '')
    .replace(/<[|｜\s]*DSML[\s\S]*$/giu, '')
    .trim();
}

/** 判断用户原始提问是否明确要求生成/配图 */
function userExplicitlyRequestedImage(prompt: string): boolean {
  if (!prompt) return false;
  return /(?:配|画|绘[制画]?|生[成出]|来|做|出)(?:一|两|二|三|几|\d+)?(?:张|幅|组)?(?:配图|图片|插图|头图|海报|配画|图)/u.test(
    prompt
  );
}

/**
 * 执行 agent 编排，返回 SSE 字节流（已编码为契约事件）。
 */
export function runAgent(options: AgentRunOptions): ReadableStream<Uint8Array> {
  const { runtime, signal, errorId, stepOutputLimit, onFinish } = options;
  const registry = runtime.registry;
  // 运行时所有权一次性交接（ADR-0073 §3）：准入期的 scope 交由执行期接管，
  // 此后准入侧释放为空操作，连接只由本执行期的全部终态释放。
  runtime.transfer();

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      /** 全流程累计正文（最终回答文本），用于结算估算与输出合规审计 */
      let text = '';
      /** 全流程累计 usage；null = 无有效 usage（结算侧走估算兜底） */
      let totals: UsageTotals | null = null;
      /** 是否有工具成功产出（生成的图片或抓到的正文）——已随事件下发给用户 */
      let toolProducedOutput = false;
      /** 当前计划卡片状态机实体 (ADR-0038 / AGENT-PLAN-DAG) */
      let currentPlan: AgentPlan | null = null;
      /** 质检节点审计元数据 (ADR-0039 / AGENT-EVAL-CHECK) */
      const evaluatorMeta: EvaluatorAuditMetadata = {
        executed: false,
        passed: true,
        remedied: false,
      };
      /** 质检反思注入的回答局限性说明约束 */
      let evaluationLimitationPrompt: string | null = null;
      // 停止原因分类（ADR-0102）：预算耗尽（时间/全局上限）走降级正常收敛，绝不标步骤 failed；
      // 仅真实连败熔断才标当前真实执行步骤 failed。
      let budgetHaltReason: 'time' | 'total_calls' | null = null;
      /** 整请求起始时刻：运行时间预算（AGENT_RUN_TIME_BUDGET_MS）的判定基准 */
      const startedAt = Date.now();
      // 高精度起始刻度：完成上报的耗时用它计算（Date.now 毫秒精度会把亚毫秒瞬时崩溃记成 0，
      // 与「未记录耗时」的默认值 0 语义碰撞）
      const startedAtPerf = performance.now();

      // 边界与预算计算（支持能力包自适应扩容，ADR-0014 / 工单 01）
      const pack = getCapabilityPack(options.capabilityPack);
      const basePrompt = options.systemPrompt ?? pack?.systemPrompt;
      const searchGuideline = `【联网检索与精读协同规范 (ADR-0017)】：
1. 查询新闻、时效线索、最新价格或官方文档时，必须优先使用 web_search 工具输入关键词 Query，严禁使用 web_fetch 抓取搜索引擎结果页（如 bing/duckduckgo/google/baidu）。
2. 高效两步收敛：先用 web_search 检索获取权威线索与 URL；若搜索摘要已足够详尽，直接组织最终回答；若需要深读官方定价表或具体细则，挑选 1~2 个最权威的官方 URL 使用 web_fetch 进行单页精读。
3. 避免过度循环：单次任务尽量在 1~3 次工具调用内快速收敛，组织出完整、详实、重点突出的最终专业回答。`;
      // 匹配用户显式 @ 点名的已挂载工具，注入强调用意图系统提示词（不硬锁 tool_choice）
      const mentionedToolSpecs = (options.mentionedToolNames || [])
        .map((name) => registry.get(name))
        .filter((spec): spec is NonNullable<typeof spec> => Boolean(spec))
        .map((spec) => ({
          name: spec.name,
          displayName: spec.displayName ?? spec.approval?.displayName,
        }));
      const mentionedToolsPrompt = formatMentionedToolsPrompt(mentionedToolSpecs);
      // 产物上下文仅追加到当次请求的系统提示词，不进入消息历史、不落库（ADR-0037 §4）
      const guidelineParts = [
        basePrompt,
        searchGuideline,
        ARTIFACT_GUIDELINE,
        mentionedToolsPrompt,
        options.artifactContextPrompt,
      ];
      const effectiveSystemPrompt = guidelineParts.filter(Boolean).join('\n\n');
      const effectiveMaxSteps = options.maxSteps ?? pack?.maxSteps ?? AGENT_MAX_STEPS;
      // 深度调研全局工具预算默认 24，普通 Agent 默认 10；可通过 maxToolCallsTotal 显式覆盖（ADR-0103）
      const effectiveMaxToolCallsTotal =
        options.maxToolCallsTotal !== undefined
          ? Math.max(1, Math.floor(options.maxToolCallsTotal))
          : pack?.key === 'deep-research'
            ? AGENT_RESEARCH_MAX_TOOL_CALLS_TOTAL
            : AGENT_MAX_TOOL_CALLS_TOTAL;
      const runTimeBudgetMs = options.runTimeBudgetMs ?? AGENT_RUN_TIME_BUDGET_MS;
      const disabledSet = new Set(options.disabledToolKeys ?? []);
      const canUseWebSearch =
        (!pack || pack.toolWhitelist.includes('web_search')) && !disabledSet.has('web_search');
      // 自适应工具挂载（ADR-0016）：web_search 为火山方舟 Ark 专属服务端工具，仅在 doubao 供应方下挂载
      const canUseArkWebSearch = options.provider === 'doubao' && canUseWebSearch;

      // 流式产物标签抽取器（ADR-0015）
      const artifactExtractor = createArtifactStreamExtractor();

      // P1 工单 02：收集运行记录审计元数据（ADR-0015）
      const recordedToolCalls: NonNullable<StreamCompletionFact['toolCalls']> = [];
      const recordedArtifactRefs: NonNullable<StreamCompletionFact['artifactRefs']> = [];

      // 服务端搜索调用计数，仅观测
      let searchCallsCount = 0;

      // 单次 Agent 运行共享同一消息级证据编号登记表（工单 10）
      const evidenceRegistry = new MessageEvidenceRegistry();

      // 累计检索用量与缺证标志（工单 17）
      let aggregatedRetrievalUsage: ChatStreamRetrievalUsage | undefined;
      let aggregatedEvidenceGap: ChatStreamEvidenceGap | undefined;

      const handleRetrievalResult = (event: ChatStreamRetrievalResultEvent) => {
        const sanitizedCitations = sanitizeCitationRecord(event.citations);
        const safeEvent: ChatStreamRetrievalResultEvent = {
          ...event,
          ...(sanitizedCitations ? { citations: sanitizedCitations } : { citations: undefined }),
        };
        if (!sanitizedCitations) {
          delete safeEvent.citations;
        }
        // 汇总跨工具调用的检索用量
        if (safeEvent.retrievalUsage) {
          aggregatedRetrievalUsage = {
            embeddingCalls:
              (aggregatedRetrievalUsage?.embeddingCalls ?? 0) + // qa-mutate-ignore: 计数值非负整数或 undefined，0 ?? 0 与 0 || 0 等价
              safeEvent.retrievalUsage.embeddingCalls,
            rerankCalls:
              (aggregatedRetrievalUsage?.rerankCalls ?? 0) + safeEvent.retrievalUsage.rerankCalls, // qa-mutate-ignore: 计数值非负整数或 undefined，0 ?? 0 与 0 || 0 等价
            queriedKnowledgeBaseCount: Math.max(
              aggregatedRetrievalUsage?.queriedKnowledgeBaseCount ?? 0, // qa-mutate-ignore: 计数值非负整数或 undefined，0 ?? 0 与 0 || 0 等价
              safeEvent.retrievalUsage.queriedKnowledgeBaseCount
            ),
            durationMs:
              (aggregatedRetrievalUsage?.durationMs ?? 0) + safeEvent.retrievalUsage.durationMs, // qa-mutate-ignore: 耗时非负整数或 undefined，0 ?? 0 与 0 || 0 等价
            generationBilled: true,
          };
        }
        // 任意分库失败或范围失效均标记缺证（独立于生成终态）
        const failedKbs = safeEvent.perKnowledgeBase.filter(
          (kb) =>
            kb.status === 'partial_failed' ||
            kb.status === 'all_failed' ||
            kb.status === 'scope_invalid'
        );
        if (
          failedKbs.length > 0 ||
          safeEvent.overallStatus === 'partial_failed' ||
          safeEvent.overallStatus === 'all_failed'
        ) {
          const names = failedKbs.map((kb) => kb.knowledgeBaseName ?? kb.knowledgeBaseId);
          aggregatedEvidenceGap = {
            partial: true,
            ...(names.length > 0
              ? { missingSummary: `以下知识库未完成核实：${Array.from(new Set(names)).join('、')}` }
              : { missingSummary: '部分知识库检索失败' }),
          };
        }
        controller.enqueue(encodeSseEvent(safeEvent));
      };

      // 工具执行管道：本请求全部工具治理的唯一归属（去重 / 三重上限 / 连败熔断 /
      // 时间预算 / 合规二道检查 / 重试引导，见 ADR-0008）
      const pipeline = createToolExecutionPipeline({
        registry,
        ctx: {
          userId: options.userId,
          signal,
          errorId,
          evidenceRegistry,
          ...(options.authorizedKnowledgeScope
            ? { authorizedKnowledgeScope: options.authorizedKnowledgeScope }
            : {}),
          onRetrievalResult: handleRetrievalResult,
        },
        limits: {
          maxTotalCalls: effectiveMaxToolCallsTotal,
          maxCallsPerRound: AGENT_MAX_TOOL_CALLS_PER_ROUND,
          maxImageGenerates: AGENT_MAX_IMAGE_GENERATES,
          maxConsecutiveFailures: AGENT_MAX_CONSECUTIVE_FAILURES,
        },
        startedAt,
        runTimeBudgetMs,
        guardContent: guardToolContent,
        trace: options.trace,
      });

      // 链式会话状态机：收敛 previousResponseId 链式追踪、增量推演与断链全量回退自愈（ADR-0010）
      // 注意：仅豆包 Ark Responses API 支持服务端链式增量传输；DeepSeek 等无状态 OpenAI 兼容模型必须回发全量上下文
      const session = createChainedMessageSession({
        initialMessages: options.messages,
        supportsChaining: options.provider === 'doubao',
      });

      // 最终文本步的 finishReason 与截断阶段定位（区分决策步截断与收尾步截断）
      let finalFinishReason = 'stop';
      let lastStepKind: 'decision' | 'summary' = 'decision';
      let lastDecisionOutcome: { truncatedToolCall?: boolean } | null = null;
      // 是否已在无工具调用的决策步产出最终回答（无需收尾步）
      let finalAnswerDelivered = false;
      // 决策步轮次计数需在完成快照出口（buildFinishPayload）可见，故声明于 try 外与累积状态同域
      let roundIndex = 0;
      // 是否因写操作等待用户审批而暂停（ADR-0041）：暂停时计划保持原状，不收敛为完成
      let pausedForApproval = false;
      let blockedBeforeIssue = false;
      // Fast Path 计划事件缓冲（ADR-0082）：规划照常在决策前完成以保住步骤推进，
      // 但 plan_created / 首步 running / 首轮 step_update 先缓存；首轮决策后若因审批暂停则丢弃，
      // 否则按序 flush。这样单步写操作不展示假计划，多步任务的步骤推进与事件顺序不受影响。
      let planEventBuffer: Uint8Array[] | null = null;
      const enqueuePlanEvent = (event: Parameters<typeof encodeSseEvent>[0]) => {
        const encoded = encodeSseEvent(event);
        if (planEventBuffer) planEventBuffer.push(encoded);
        else controller.enqueue(encoded);
      };
      // 审批恢复终态单步写操作（Fast Finish，ADR-0082）：执行被批准调用后跳过决策/质检/收尾三节点，
      // 但仍走下方完成态收口（onFinish + 唯一 stream_end），避免前端因缺终止帧报错。
      let fastFinish = false;
      // 审批信息暂存（ADR-0082）：凭证签发延迟到 Fast Path 判定之后，
      // 以便用判定后的 currentPlan 状态计算 hasPendingSteps。
      // 用对象容器承载：TS 控制流不追踪闭包对裸 let 变量的赋值，容器属性可正常窄化。
      const pendingApprovalBox: {
        info: {
          callId: string;
          toolName: string;
          toolDisplayName?: string;
          approvalServerName?: string;
          host: string;
          params: Record<string, unknown>;
          toolId: string;
          feishuPayloadMode?: FeishuPayloadMode;
          feishuHasBodyTemplate?: boolean;
          feishuHasTitleParam?: boolean;
          mcp?: { serverId: string; snapshotVersion: number; configFingerprint: string };
          connector?: { provider: string };
          summary: string;
          durationMs?: number;
        } | null;
      } = { info: null };

      const accumulate = (rawUsage: unknown, step: string) => {
        const n = normalizeUsage(rawUsage);
        if (n.totalTokens === null) {
          // 漏步留痕（B-8）：该步 token 不计入结算（少计费方向，安全侧）
          console.warn('[agent] 某步缺少 usage 数据，该步不计入结算', { errorId, step });
          return;
        }
        totals = {
          inputTokens: (totals?.inputTokens ?? 0) + (n.inputTokens ?? 0),
          outputTokens: (totals?.outputTokens ?? 0) + (n.outputTokens ?? 0),
          totalTokens: (totals?.totalTokens ?? 0) + (n.totalTokens ?? 0),
        };
      };

      const emitText = (chunk: string) => {
        if (!chunk) return;
        const events = artifactExtractor.push(chunk);
        for (const event of events) {
          if (event.type === 'text-delta') {
            text += event.text;
          } else if (event.type === 'artifact_start') {
            toolProducedOutput = true;
            if (!recordedArtifactRefs.some((r) => r.id === event.artifact.id)) {
              recordedArtifactRefs.push({
                id: event.artifact.id,
                type: event.artifact.type,
                title: event.artifact.title,
              });
            }
          } else if (event.type.startsWith('artifact_')) {
            toolProducedOutput = true;
          }
          controller.enqueue(encodeSseEvent(event));
        }
      };

      /**
       * 全流程是否「有产出」。
       * 判态不能只看正文：工具可能已成功交付产物（如图片），正文为空也必须按 partial/success 计费。
       */
      const hasOutput = () => Boolean(text) || toolProducedOutput;

      // 完成事实出口（评审 C5 工单 03 / ADR-0074）：正常与异常路径共用同一份执行事实
      // 生成完成上报，审计字段一律取自编排过程累积状态，字段完整性不再依赖两处调用点手工同步。
      // 唯一公共终止事件由完成生命周期投影，本出口只提供完成事实原料。
      const buildCompletionFact = (payload: {
        outcome: StreamCompletionFact['outcome'];
        reason?: string;
        /** 异常中断路径：steps 只计实际尝试过的决策轮次，不预支未发生的收尾步 */
        abnormal?: boolean;
        /** 传输终态；缺省由 outcome 推导 */
        terminalOutcome?: StreamCompletionFact['terminalOutcome'];
        /** 用户可读的中文错误文案（失败终态投影用） */
        errorMessage?: string;
      }): StreamCompletionFact => {
        const meta = runtime.finishMetadata();
        return {
          outcome: payload.outcome,
          usage: totals,
          outputText: text,
          billable: true,
          searchCalls: searchCallsCount,
          // 观测元数据由运行时上下文统一产出（ADR-0011）：路由层不接触调次闭包
          webhookCalls: meta.webhookCalls,
          mcpCalls: meta.mcpCalls ?? 0,
          steps: payload.abnormal
            ? roundIndex
            : roundIndex + (finalAnswerDelivered ? 0 : 1),
          toolCalls: stripToolCallCitationSnapshots(recordedToolCalls),
          artifactRefs: recordedArtifactRefs,
          // 计时取整后保底 1ms：0 会被误读为「未记录耗时」（与数据库默认值 0 的失效语义碰撞）
          durationMs: Math.max(1, Math.round(performance.now() - startedAtPerf)),
          ...(payload.reason ? { reason: payload.reason } : {}),
          ...(payload.terminalOutcome ? { terminalOutcome: payload.terminalOutcome } : {}),
          ...(payload.errorMessage ? { errorMessage: payload.errorMessage } : {}),
          ...(aggregatedRetrievalUsage ? { retrievalUsage: aggregatedRetrievalUsage } : {}),
          ...(aggregatedEvidenceGap ? { evidenceGap: aggregatedEvidenceGap } : {}),
          evaluator: evaluatorMeta,
        };
      };

      try {
        const aiProvider = createProvider(options.provider);
        const agentModel = aiProvider(options.model);

        // 决策步最大轮次：留出至少 1 步作为强制收尾步 (ADR-0039)
        const maxDecisionSteps = Math.max(0, effectiveMaxSteps - 1);
        // 常规决策步上限：决策步 ≥ 2 时预留 1 步专供质检自愈，不需要自愈时该步不使用 (ADR-0039)
        const regularDecisionStepsLimit =
          maxDecisionSteps >= 2 ? maxDecisionSteps - 1 : maxDecisionSteps;

        // ==================== 前置规划节点 (ADR-0038 / AGENT-PLAN-DAG) ====================
        currentPlan = null;
        // 深度调研阶段语义推进模式（ADR-0103）：仅 deep-research 能力包且非「调整计划续跑」时启用
        const lastUserTextRaw = [...options.messages]
          .reverse()
          .find((m) => m.role === 'user')?.content;
        const lastUserTextStr = typeof lastUserTextRaw === 'string' ? lastUserTextRaw : '';
        const isPlanInterventionResume = lastUserTextStr
          .trim()
          .startsWith('请根据已调整的计划继续执行');
        const isStageResearchMode = pack?.key === 'deep-research' && !isPlanInterventionResume;
        // 常规决策轮数上限内可容的检索阶段数 R（低余额准入步数收缩时保证排入的检索阶段都能跑完，不烂尾）
        const researchSearchStepCount = isStageResearchMode
          ? Math.min(3, Math.max(1, Math.floor(regularDecisionStepsLimit / 2)))
          : 0;
        // 当前检索阶段内累计轮数、工具结果与零进展拦截次数
        let stageToolRoundCount = 0;
        // 整场检索工具决策轮累计（纯文本推进/零进展 nudge 不占此额度，避免前序文字轮挤占后续检索步的工具预算）
        let searchToolRoundsTotal = 0;
        let stageToolCalls: RoundToolCallInfo[] = [];
        let zeroProgressNudges = 0;
        // 标记末步是否已完成它的 1 次常规交付决策（保证末步最多 1 次交付决策 + 1 轮工具机会）
        let deliveryDecisionDone = false;

        const emitStepUpdate = (
          stepId: string,
          status: PlanStepStatus,
          summary?: string
        ) => {
          if (!currentPlan) return;
          currentPlan = updatePlanStepStatus(currentPlan, stepId, status, summary);
          enqueuePlanEvent({
            type: 'plan_step_update',
            stepId,
            status,
            ...(summary ? { summary } : {}),
          });
        };

        if (options.enablePlanning !== false && !signal.aborted && !isPlanInterventionResume) {
          try {
            const availableTools = [
              ...registry.list().map((spec) => ({ name: spec.name, description: spec.description })),
              ...(canUseArkWebSearch ? [{ name: 'web_search', description: '联网搜索' }] : []),
            ];
            const plannerMessages = session.getStepPayload().messages;
            let planned = await generateAgentPlan({
              model: agentModel,
              messages: plannerMessages,
              system: effectiveSystemPrompt,
              signal,
              maxToolRounds: regularDecisionStepsLimit,
              availableTools,
              ...(isStageResearchMode
                ? {
                    stagePlanCount: researchSearchStepCount + 1,
                    maxToolCallsTotal: effectiveMaxToolCallsTotal,
                  }
                : {}),
            });
            if (isStageResearchMode) {
              // 仅对真正需要规划的任务做本地兜底/规整：简短问候（如「你好」）Planner 本就不出计划，不强行塞 4 步卡片
              if (shouldGeneratePlanForInput(plannerMessages as ModelMessage[])) {
                planned = normalizeResearchPlanSteps(planned, researchSearchStepCount);
              }
            }
            currentPlan = planned;
            if (currentPlan && currentPlan.steps.length > 0) {
              // Fast Path：先开启缓冲，计划事件暂不下发（首轮决策后按结果决定丢弃或 flush）
              planEventBuffer = [];
              // 1. 推送完整初始计划（缓存）
              enqueuePlanEvent({ type: 'plan_created', plan: currentPlan });
              // 2. 乐观执行：立即自动将第 1 个 Checkpoint 置为 running（缓存）
              const firstStepId = currentPlan.steps[0].id;
              emitStepUpdate(firstStepId, 'running');
            }
          } catch (planErr) {
            console.warn('[agent] 前置规划失败，平滑降级为常规循环:', planErr);
            currentPlan = null;
          }
        }

        /**
         * 签发待审批写操作的凭证并下发审批卡（渲染先于签发；Fast Finish 标志取签发时刻的 currentPlan）。
         * 由主循环与质检自愈步共用：两处调用 executeDecisionStep 都可能产生 pendingApproval，
         * 必须统一消费 pendingApprovalBox，否则自愈步的写操作会被静默丢弃（审查 F1）。
         */
        const flushPendingApproval = async () => {
          if (!pendingApprovalBox.info) return;
          const info = pendingApprovalBox.info;
          pendingApprovalBox.info = null;

          // 飞书收件人正文（ADR-0088）：目标是飞书域名且存在受接管载体形态（msg_type+content 或 text）时一律由系统生成正文，
          // 渲染先于凭证签发——改写后的 params 进入参数哈希，审批卡预览与实发同源。
          // 渲染不出合格正文或渲染后超过飞书 20 KB 硬上限时不签发凭证、显式阻止推送，绝不静默透传模型原文。
          let finalParams = info.params;
          const isConnectorApproval = Boolean(info.connector);
          if (isConnectorApproval) {
            // 连接器建文档：按 ADR-0101 决策 4 取原文；参数名固定为 markdown，绝不进入群消息摘要接管
            const candidateMarkdown = typeof info.params.markdown === 'string' ? info.params.markdown : '';
            if (!candidateMarkdown.trim()) {
              const resolved = resolveConnectorDocBody({
                artifactContext: options.connectorSourceContext?.artifactContext,
                messages: options.messages,
              });
              if (!resolved.ok) {
                blockedBeforeIssue = true;
                try {
                  await prisma.connectorAuditRecord.create({
                    data: {
                      userId: options.userId,
                      provider: 'feishu_docs',
                      action: 'create',
                      outcome: 'blocked',
                      errorKind: 'source_unavailable',
                      durationMs: 0,
                    },
                  });
                } catch (auditErr) {
                  console.warn('[agent] 连接器阻断审计写入失败:', auditErr);
                }
                const reasonText = `这次新建飞书文档未执行：${resolved.reason}`;
                controller.enqueue(
                  encodeSseEvent({
                    type: 'tool_result',
                    callId: info.callId,
                    name: info.toolName,
                    status: 'failed',
                    summary: reasonText,
                  })
                );
                const recordedIndex = recordedToolCalls.findIndex((c) => c.id === info.callId);
                if (recordedIndex >= 0) {
                  recordedToolCalls[recordedIndex] = {
                    ...recordedToolCalls[recordedIndex],
                    status: 'failed',
                    summary: reasonText,
                  };
                }
                emitText(reasonText);
                if (currentPlan) {
                  const runningStep = currentPlan.steps.find((s) => s.status === 'running');
                  if (runningStep) emitStepUpdate(runningStep.id, 'failed', reasonText);
                }
                pausedForApproval = false;
                return;
              }
              finalParams = { ...info.params, markdown: resolved.markdown };
            }
          }

          const feishuMode: FeishuPayloadMode | null = !isConnectorApproval && isFeishuWebhookHost(info.host)
            ? info.feishuPayloadMode
              ? info.feishuPayloadMode
              : typeof info.params.content === 'string'
                ? 'msg_type_content'
                : typeof info.params.text === 'string'
                  ? 'plain_text'
                  : null
            : null;

          if (feishuMode !== null) {
            /** 阻止本次推送：纠正此前因暂停而下发的「等待用户确认」成功态，并告知用户原因 */
            const blockPush = (reason: string) => {
              const summary = `未执行：${reason}`;
              controller.enqueue(
                encodeSseEvent({
                  type: 'tool_result',
                  callId: info.callId,
                  name: info.toolName,
                  status: 'failed',
                  summary,
                  ...(info.approvalServerName ? { serverName: info.approvalServerName } : {}),
                })
              );
              const recordedIndex = recordedToolCalls.findIndex((call) => call.id === info.callId);
              if (recordedIndex >= 0) {
                recordedToolCalls[recordedIndex] = {
                  ...recordedToolCalls[recordedIndex],
                  status: 'failed',
                  summary,
                };
              }
              emitText(
                `这次推送已取消：${reason}。请重新发起推送，或先让智能体产出一份可对外发送的内容。`
              );
              // 多步计划中推送在签发前被阻止：将当前运行中步骤诚实标记为 failed，避免收尾误标 completed（F3）
              if (currentPlan) {
                const runningStep = currentPlan.steps.find((s) => s.status === 'running');
                if (runningStep) {
                  emitStepUpdate(runningStep.id, 'failed', summary);
                }
              }
              // 任务已结束，不再等待审批：计划照常收敛
              pausedForApproval = false;
            };

            const candidateText = extractFeishuCandidateText(info.params, feishuMode);
            const directShort = evaluateFeishuDirectShortText(candidateText);

            if (directShort.ok) {
              // 受控双模（ADR-0100 决策 3）：合规短文本原话直入审批预览，跳过额外摘要模型调用
              finalParams = buildFeishuTextPayload(info.params, directShort.text, feishuMode);
              if (
                info.feishuHasBodyTemplate &&
                info.feishuHasTitleParam &&
                (typeof finalParams.title !== 'string' || !finalParams.title.trim())
              ) {
                finalParams = { ...finalParams, title: '消息通知' };
              }
              const payloadSizeCheck = checkFeishuPayloadByteLimit(JSON.stringify(finalParams));
              if (!payloadSizeCheck.ok) {
                blockPush('生成后的飞书消息体超过 20 KB 上限');
                return;
              }
            } else {
              const source = options.feishuPushSource;
              if (!source) {
                const reasonByRejection: Record<string, string> = {
                  sender_side_term: '消息正文包含仅发送方可见的内部说法（如工作台/产物/本会话），且当前没有可用的摘要源',
                  dangling_media: '消息正文包含纯文本无法呈现的配图描述语，且当前没有可用的摘要源',
                  too_long: '消息正文超过 500 字短消息直通上限，且当前会话没有可用于提炼摘要的内容',
                };
                blockPush(reasonByRejection[directShort.reason] ?? '当前会话没有可推送的内容'); // qa-mutate-ignore: 映射值均为非空中文文案，?? 与 || 等价
                return;
              }

              try {
                const outcome = await generateFeishuDigest({
                  title: source.title,
                  content: source.content,
                  generateText: async ({ system, prompt, maxOutputTokens, signal: digestSignal }) => {
                    const result = await generateText({
                      model: agentModel,
                      system,
                      prompt,
                      maxOutputTokens,
                      ...(digestSignal ? { abortSignal: digestSignal } : {}),
                    });
                    return { text: result.text };
                  },
                  signal,
                });
                if (!outcome.ok) {
                  blockPush(outcome.reason);
                  return;
                }
                if (info.feishuHasBodyTemplate && feishuMode === 'plain_text') {
                  finalParams = {
                    ...info.params,
                    ...(info.feishuHasTitleParam ? { title: clampFeishuTitle(source.title) } : {}),
                    text: renderFeishuCardDigestText(outcome.digest),
                  };
                } else {
                  const rendered = renderFeishuPayload(
                    {
                      title: source.title,
                      digest: outcome.digest,
                    },
                    feishuMode
                  );
                  finalParams = { ...info.params, ...rendered };
                }
                const payloadSizeCheck = checkFeishuPayloadByteLimit(JSON.stringify(finalParams));
                if (!payloadSizeCheck.ok) {
                  blockPush('生成后的飞书消息体超过 20 KB 上限');
                  return;
                }
              } catch (error) {
                // 渲染异常同样不得退化为透传：宁可阻止，也不把模型原文发进群
                console.warn('[agent] 飞书收件人正文渲染异常，已阻止推送:', errorId, error);
                blockPush('生成收件人正文时出错');
                return;
              }
            }
          }

          const issued = issueApprovalToken({
            userId: options.userId,
            scope: options.approvalScope ?? '',
            toolName: info.toolName,
            toolId: info.toolId,
            host: info.host,
            params: finalParams,
            // 连接器建文档必须让模型在收尾把链接与结果总结给用户（Fast Finish 会直接跳过总结导致用户拿不到链接）
            hasPendingSteps: isConnectorApproval
              ? true
              : computeHasPendingSteps(currentPlan),
            ...(info.mcp ? { mcp: info.mcp } : {}),
          });
          controller.enqueue(
            encodeSseEvent({
              type: 'tool_approval_request',
              approval: {
                callId: info.callId,
                toolName: info.toolName,
                ...(info.toolDisplayName ? { toolDisplayName: info.toolDisplayName } : {}),
                ...(info.approvalServerName ? { serverName: info.approvalServerName } : {}),
                host: info.host,
                params: finalParams,
                token: issued.token,
                expiresAt: issued.expiresAt,
              },
            })
          );
        };

        /**
         * 执行单轮决策步（由常规主循环与自愈决策步共用，消除行为分叉与代码重复，S-J1）
         */
        const executeDecisionStep = async (
          roundLabel: string,
          stepIndex: number,
          isRemedy = false
        ): Promise<{
          answerDelivered?: boolean;
          halted?: boolean;
          paused?: boolean;
          shouldSummarize?: boolean;
          truncatedToolCall?: boolean;
        }> => {
          pipeline.beginRound();
          lastStepKind = 'decision';
          const decisionStart = Date.now();
          const stepPayload = session.getStepPayload();
          const runningStepIndexForGuidance = currentPlan
            ? currentPlan.steps.findIndex((s) => s.status === 'running')
            : -1;
          const isDeliveryStepForGuidance =
            currentPlan !== null &&
            runningStepIndexForGuidance >= 0 &&
            runningStepIndexForGuidance === currentPlan.steps.length - 1;
          const stepSystemPrompt = currentPlan
            ? [
                effectiveSystemPrompt,
                buildPlanExecutionGuidance(currentPlan, {
                  stageResearch: isStageResearchMode,
                  searchStepCount: researchSearchStepCount,
                  isDeliveryStep: isDeliveryStepForGuidance,
                  maxToolCallsTotal: effectiveMaxToolCallsTotal,
                }),
              ]
                .filter(Boolean)
                .join('\n\n')
            : options.researchFollowUp
              ? [effectiveSystemPrompt, RESEARCH_FOLLOW_UP_GUIDANCE].join('\n\n')
              : effectiveSystemPrompt;

          const effectiveStepLimit =
            options.totalOutputLimit !== undefined
              ? resolveDecisionStepOutputLimit(
                  options.totalOutputLimit,
                  totals ? totals.outputTokens : 0,
                  stepOutputLimit
                )
              : stepOutputLimit;

          // 决策步：挂 tools，stopWhen 为 1 步
          const decision: StreamTextResult<ToolSet, any> = streamText<ToolSet>({
            model: agentModel,
            messages: stepPayload.messages,
            ...(stepSystemPrompt ? { system: stepSystemPrompt } : {}),
            tools: {
              ...buildToolSet(registry),
              // Ark 服务端执行的内置联网搜索：依据能力包白名单与供应方自适应挂载
              ...(canUseArkWebSearch ? { web_search: aiProvider.tools.webSearch({}) } : {}),
            },
            // 教学重点：stopWhen: stepCountIs(1) 将单步决策控制权夺回到我们自己的 Node.js 运行时中
            // 严禁让上游 SDK 黑盒自动多步循环，这样我们才能在每一步执行去重、耗时统计、连败熔断与自定义 SSE 事件推送
            stopWhen: stepCountIs(1),
            maxOutputTokens: effectiveStepLimit,
            abortSignal: signal,
            headers:
              options.thinking !== undefined
                ? { 'x-deepseek-thinking': options.thinking ? 'enabled' : 'disabled' }
                : undefined,
            providerOptions: {
              openai: {
                ...(stepPayload.isChained && stepPayload.previousResponseId
                  ? { previousResponseId: stepPayload.previousResponseId }
                  : {}),
                maxToolCalls: AGENT_MAX_TOOL_CALLS_PER_ROUND,
              },
            },
          });

          // 工具流投影适配器：统一消费流事件、直透服务端工具事件、规约标准决策动作（ADR-0009）
          const rawCalls = (await decision.toolCalls) as RawToolCall[];
          const projectorOutcome = await projectDecisionStream(decision.fullStream, rawCalls, {
            onEvent: (event) => controller.enqueue(encodeSseEvent(event)),
          });
          searchCallsCount += projectorOutcome.searchCallsIncrement;

          const decisionResponse = (await decision.response) as {
            id?: string;
            messages?: ModelMessage[];
          };
          // 记录模型响应：更新链追踪 ID，缺 id 触发断链自愈回退机制（ADR-0010）
          session.recordResponse(decisionResponse);
          accumulate(await decision.usage, roundLabel);
          finalFinishReason = await decision.finishReason;

          const action = projectorOutcome.action;
          const incompleteToolCut =
            finalFinishReason === 'length' &&
            (action.type === 'deliver_answer' || action.type === 'empty_finish') &&
            projectorOutcome.hadIncompleteToolCall;

          // 决策步可观测 Generation 记录（工单 01）
          if (options.trace) {
            const norm = normalizeUsage(await decision.usage);
            const usageType: 'actual' | 'missing' =
              norm && norm.totalTokens !== null ? 'actual' : 'missing';
            let outputSummary: string;
            if (action.type === 'deliver_answer') {
              outputSummary = action.text;
            } else if (action.type === 'execute_local_tools') {
              outputSummary = action.noteText
                ? `[agent_note] ${action.noteText}`
                : `[tool_calls] ${action.localCalls.map((c) => c.toolName).join(', ')}`;
            } else if (action.type === 'nudge_continue') {
              outputSummary = `[nudge] ${action.nudgeMessage}`;
            } else {
              outputSummary = `[action: ${action.type}]`;
            }

            const gen = options.trace.generation({
              name: roundLabel,
              model: options.model,
              input: stepPayload.messages,
              output: outputSummary,
              usage:
                norm && norm.totalTokens !== null
                  ? {
                      promptTokens: norm.inputTokens ?? undefined,
                      completionTokens: norm.outputTokens ?? undefined,
                      totalTokens: norm.totalTokens ?? undefined,
                    }
                  : undefined,
              usageType,
              startTime: new Date(decisionStart),
              endTime: new Date(),
              metadata: {
                stepIndex,
                actionType: action.type,
                finishReason: finalFinishReason,
                priceBookVersion: '2026.1',
                ...(isRemedy ? { isRemedy: true } : {}),
              },
            });
            gen.end();
          }

          // 深度调研检索阶段推进辅助：激活下一个检索步，或在全部检索步完成时进入末步交付收尾
          const advanceStageAfterCurrent = (): {
            answerDelivered: boolean;
            halted: boolean;
            shouldSummarize?: boolean;
          } => {
            if (!currentPlan) return { answerDelivered: false, halted: false };
            const lastIdx = currentPlan.steps.length - 1;
            const nextPending = currentPlan.steps.find((s) => s.status === 'pending');
            stageToolRoundCount = 0;
            stageToolCalls = [];
            zeroProgressNudges = 0;
            if (nextPending && currentPlan.steps.indexOf(nextPending) <= researchSearchStepCount - 1) {
              emitStepUpdate(nextPending.id, 'running', `正在执行检索环节：${nextPending.title}`);
              return { answerDelivered: false, halted: false };
            }
            // 无剩余检索环节：激活末步交付阶段，给末步 1 次交付决策机会（直接输出正文或执行最多 1 轮必要工具后转无工具收尾）
            const lastStep = currentPlan.steps[lastIdx];
            if (lastStep && lastStep.status === 'pending') {
              emitStepUpdate(lastStep.id, 'running', '正在基于已收集资料整合并准备撰写报告');
            }
            return { answerDelivered: false, halted: false };
          };

          // 决策动作规约派发：消除编排器特异分支与防御断言
          if (action.type === 'deliver_answer' || action.type === 'empty_finish') {
            const isStageResearchCtx =
              isStageResearchMode && currentPlan !== null && !isRemedy;
            const runIdxStage = currentPlan
              ? currentPlan.steps.findIndex((s) => s.status === 'running')
              : -1;
            const isInSearchStage =
              runIdxStage >= 0 && runIdxStage < researchSearchStepCount;

            // 深度调研检索/自愈轮内工具参数被 length 截断（incompleteToolCut）：半截 JSON 未执行，不判整单死刑；
            // 回注「极简参数、直接调用单个工具、勿写长思考」提示并继续（仍受决策轮数与预算硬顶约束，不会无限循环）。
            if (incompleteToolCut && isStageResearchMode && currentPlan !== null && (isInSearchStage || isRemedy)) {
              session.appendNudge({
                role: 'user',
                content:
                  '上一轮工具调用参数超出单步输出长度被截断，未执行。请立即直接调用 1 个检索工具（query 控制在 20 字以内，不要附带长篇思考或正文说明）继续完成当前检索。',
              });
              return { answerDelivered: false, halted: false };
            }

            const isStageHandled = !incompleteToolCut && isStageResearchCtx;
            if (isStageHandled && currentPlan) {
              const runIdx = runIdxStage;
              const isDeliveryNow =
                runIdx === currentPlan.steps.length - 1 || runIdx === -1;
              // 处于检索阶段：模型不再调工具（返回文本或空决策 empty_finish），作为本阶段推进/收敛信号
              if (runIdx >= 0 && runIdx < researchSearchStepCount) {
                if (stageToolCalls.some((c) => c.ok)) {
                  if (action.type === 'deliver_answer') {
                    controller.enqueue(encodeSseEvent({ type: 'agent_note', text: action.text }));
                  }
                  emitStepUpdate(
                    currentPlan.steps[runIdx].id,
                    'completed',
                    summarizeStageToolCalls(stageToolCalls)
                  );
                  return advanceStageAfterCurrent();
                }
                if (zeroProgressNudges === 0) {
                  zeroProgressNudges = 1;
                  session.appendNudge({
                    role: 'user',
                    content:
                      '当前检索阶段尚未获取到有效检索结果，请先针对本阶段目标调用检索工具收集信息，不要直接跳过。',
                  });
                  return { answerDelivered: false, halted: false };
                }
                // 连续第二次零工具进展返回文本：尊重模型「信息已充分」判断，诚实跳过剩余检索阶段
                emitStepUpdate(
                  currentPlan.steps[runIdx].id,
                  'skipped',
                  '当前阶段未检索到有效结果，按信息充分判断略过'
                );
                const lastIdx = currentPlan.steps.length - 1;
                for (let i = runIdx + 1; i < lastIdx; i++) {
                  if (currentPlan.steps[i].status === 'pending') {
                    emitStepUpdate(currentPlan.steps[i].id, 'skipped', '前序检索已收敛，本阶段未执行');
                  }
                }
                const lastStep = currentPlan.steps[lastIdx];
                if (lastStep.status === 'pending') {
                  emitStepUpdate(lastStep.id, 'running', '信息已充分，准备基于已有资料撰写报告');
                }
                return { answerDelivered: false, halted: false };
              }
              // 末步交付阶段：模型返回纯文本（deliver_answer）或空决策（empty_finish）时，统一转入无工具收尾撰写步流式输出正文。
              // 不直接 emit 决策步文本的原因（真机探针实证）：决策步 maxOutputTokens 受会话累计已消耗 token 挤压，
              // 直接交付长报告会被截断（finishReason=length）；收尾步拥有独立 summaryOutputLimit 且先经质检把关。
              if (isDeliveryNow) {
                deliveryDecisionDone = true;
                if (action.type === 'deliver_answer') {
                  controller.enqueue(encodeSseEvent({ type: 'agent_note', text: action.text }));
                }
                return { answerDelivered: false, halted: false, shouldSummarize: true };
              }
            }
            // 增量补查模式（ADR-0104）：正常停止调用工具（纯文本 deliver_answer 或空决策 empty_finish）时不直接输出长文，
            // 统一把文本小结作为旁白后转入独立无工具收尾步；半截工具参数截断（incompleteToolCut）维持诚实截断终止不掩盖
            if (options.researchFollowUp && !incompleteToolCut) {
              if (action.type === 'deliver_answer' && action.text.trim()) {
                controller.enqueue(encodeSseEvent({ type: 'agent_note', text: action.text }));
              }
              return { shouldSummarize: true };
            }
            // 非阶段处理或非空文本分支终止于此，下面仅处理 deliver_answer
            if (action.type === 'empty_finish') {
              if (!incompleteToolCut && recordedToolCalls.length > 0) {
                return { answerDelivered: false, halted: false, shouldSummarize: true };
              }
              finalAnswerDelivered = true;
              return { answerDelivered: true, halted: incompleteToolCut, truncatedToolCall: incompleteToolCut };
            }

            if (!incompleteToolCut && recordedToolCalls.length > 0) {
              // 自适应两阶段收敛：已执行过工具调研时，决策步停止调工具输出的文本作为阶段小结下发（agent_note），
              // 不直接推入主回答正文，保持 finalAnswerDelivered = false，优雅退出决策循环并转入 8192 Token 独立收尾步，
              // 彻底消除 2048 Token 截断导致的半成品报告与未闭合 Artifact。
              controller.enqueue(encodeSseEvent({ type: 'agent_note', text: action.text }));
              return { answerDelivered: false, halted: false, shouldSummarize: true };
            }

            // 零工具调研场景或工具调用本身因 length 截断：直接交付当前正文并止步收口（绝不转入 summary 掩盖截断）
            emitText(action.text);
            finalAnswerDelivered = true;
            return { answerDelivered: true, halted: incompleteToolCut, truncatedToolCall: incompleteToolCut };
          }

          if (action.type === 'nudge_continue') {
            // 服务端工具执行完毕且无文本（如搜索被截断）：补入系统引导语续跑一轮
            session.appendNudge(action.nudgeMessage);
            return { answerDelivered: false, halted: false };
          }

          // 动作类型为 execute_local_tools：有待本地执行的自有工具
          if (action.type === 'execute_local_tools') {
            if (action.noteText) {
              // 决策步思考文本以 agent_note 事件下发，绝不进 text-delta
              controller.enqueue(encodeSseEvent({ type: 'agent_note', text: action.noteText }));
            }

            // 顺序执行本轮本地工具调用（去重 / 上限 / 熔断 / 合规 / 引导全部收归管道内部）
            const toolResultParts: Array<{
              type: 'tool-result';
              toolCallId: string;
              toolName: string;
              output: { type: 'text'; value: string };
            }> = [];
            const roundToolCalls: RoundToolCallInfo[] = [];

            for (const call of action.localCalls) {
              const callId = call.toolCallId;
              const name = call.toolName;
              const toolSpec = registry.get(name);
              const serverName = toolSpec?.serverName;
              const displayName = toolSpec?.displayName;

              if (currentPlan) {
                currentPlan = attachToolCallToRunningStep(currentPlan, callId);
              }

              // 工具调用事件推送（先于治理判定：即使随即被 skip，前端也先收到卡片）
              controller.enqueue(
                encodeSseEvent({
                  type: 'tool_call',
                  call: {
                    id: callId,
                    name,
                    ...(displayName ? { displayName } : {}),
                    argsSummary: summarizeArgs(call.input),
                    ...(serverName ? { serverName } : {}),
                  },
                })
              );

              const outcome = await pipeline.executeCall({
                toolCallId: callId,
                toolName: name,
                input: call.input,
              });

              // 写操作待审批（ADR-0041）：签发凭证、下发审批请求并结束本次流。
              // 同轮其后的调用一律不执行；本轮此前已执行的只读结果不带入恢复请求。
              // 凭证签发失败（密钥缺失）直接抛出，由外层按失败关闭收尾。
              if (outcome.pendingApproval) {
                const mcpApproval = outcome.pendingApproval.mcp;
                const approvalServerName = mcpApproval?.serverName ?? serverName;
                const toolDisplayName = displayName;
                // 暂存审批信息；凭证签发与审批卡下发延迟到首轮决策后的 Fast Path 判定处，
                // 以便用判定后的计划状态计算终态标志（ADR-0082）。
                pendingApprovalBox.info = {
                  callId,
                  toolName: name,
                  ...(toolDisplayName ? { toolDisplayName } : {}),
                  ...(approvalServerName ? { approvalServerName } : {}),
                  host: outcome.pendingApproval.host,
                  params: outcome.pendingApproval.params as Record<string, unknown>,
                  toolId: outcome.pendingApproval.toolId,
                  ...(outcome.pendingApproval.feishuPayloadMode
                    ? { feishuPayloadMode: outcome.pendingApproval.feishuPayloadMode }
                    : {}),
                  ...(outcome.pendingApproval.feishuHasBodyTemplate !== undefined
                    ? { feishuHasBodyTemplate: outcome.pendingApproval.feishuHasBodyTemplate }
                    : {}),
                  ...(outcome.pendingApproval.feishuHasTitleParam !== undefined
                    ? { feishuHasTitleParam: outcome.pendingApproval.feishuHasTitleParam }
                    : {}),
                  ...(mcpApproval
                    ? {
                        mcp: {
                          serverId: mcpApproval.serverId,
                          snapshotVersion: mcpApproval.snapshotVersion,
                          configFingerprint: mcpApproval.configFingerprint,
                        },
                      }
                    : {}),
                  ...(outcome.pendingApproval.connector
                    ? { connector: outcome.pendingApproval.connector }
                    : {}),
                  summary: outcome.summaryForDisplay,
                  ...(outcome.durationMs !== undefined ? { durationMs: outcome.durationMs } : {}), // qa-mutate-ignore: 可选展示元数据，非核心行为
                };
                controller.enqueue(
                  encodeSseEvent({
                    type: 'tool_result',
                    callId,
                    name,
                    ...(displayName ? { displayName } : {}),
                    status: 'success',
                    summary: outcome.summaryForDisplay,
                    ...(approvalServerName ? { serverName: approvalServerName } : {}),
                    ...(outcome.durationMs !== undefined ? { durationMs: outcome.durationMs } : {}),
                  })
                );
                recordedToolCalls.push({
                  id: callId,
                  name,
                  ...(displayName ? { displayName } : {}),
                  argsSummary: summarizeArgs(call.input),
                  ...(approvalServerName ? { serverName: approvalServerName } : {}),
                  status: 'success',
                  summary: outcome.summaryForDisplay,
                });
                // 等待审批本身是有效终态：按「有产出」正常结算与收尾
                toolProducedOutput = true;
                finalAnswerDelivered = true;
                pausedForApproval = true;
                return { answerDelivered: true, halted: false, paused: true };
              }

              // 工具成功交付产物即视为本轮有产出（是否按 success 结算由 hasOutput 三态判定）
              if (outcome.ok) {
                toolProducedOutput = true;
              }

              // 推送 tool_result 事件（重复调用不带 attachment，由管道保证；携带真实耗时与最小定位引用字典）
              const sanitizedCitations = sanitizeCitationRecord(outcome.citations);
              controller.enqueue(
                encodeSseEvent({
                  type: 'tool_result',
                  callId,
                  name,
                  ...(displayName ? { displayName } : {}),
                  status: outcome.ok ? 'success' : 'failed',
                  summary: outcome.summaryForDisplay,
                  ...(serverName ? { serverName } : {}),
                  ...(outcome.attachment ? { attachment: outcome.attachment } : {}),
                  ...(outcome.durationMs !== undefined ? { durationMs: outcome.durationMs } : {}),
                  ...(sanitizedCitations ? { citations: sanitizedCitations } : {}),
                })
              );

              // 记录到运行审计流水（ADR-0015 / ADR-0106）：仅落盘最小定位信息，禁止写入原文副本
              recordedToolCalls.push({
                id: callId,
                name,
                ...(displayName ? { displayName } : {}),
                argsSummary: summarizeArgs(call.input),
                ...(serverName ? { serverName } : {}),
                status: outcome.ok ? 'success' : 'failed',
                summary: outcome.summaryForDisplay,
                ...(outcome.durationMs !== undefined ? { durationMs: outcome.durationMs } : {}),
                ...(sanitizedCitations ? { citations: sanitizedCitations } : {}),
              });

              // 若工具产出有效附件（如生成的图片），标记为有效产出，不向工作台冗余注入 image artifact
              if (outcome.ok && outcome.attachment) {
                toolProducedOutput = true;
              }

              roundToolCalls.push({
                name,
                summary: outcome.summaryForDisplay,
                ok: outcome.ok,
                ...(outcome.skipped ? { skipped: true } : {}),
              });

              // 回注给模型的内容：软提示 / 未执行 / 过检后内容均由管道组装完毕
              toolResultParts.push({
                type: 'tool-result',
                toolCallId: callId,
                toolName: name,
                output: { type: 'text', value: outcome.contentForModel },
              });
            }

            // 教学重点：工具结果回注（Tool Re-injection）
            // 按照 LLM 标准协议，将本地执行的结果包装为 role: 'tool' 消息，
            // 其中 toolResultParts 的每一项都携带了对应模型申请的 toolCallId 与返回值 content，
            // 重新追加到 session 历史中，模型在下一轮决策才能“看到”工具的数据产出
            const toolMessage: ModelMessage = { role: 'tool', content: toolResultParts };
            session.appendToolResult(toolMessage);

            // 退化保护与边界收敛（ADR-0102）：先判停止原因再推进步骤，杜绝「真失败步涂绿、甩锅下一步涂红」
            const haltReason = pipeline.haltReason();
            if (haltReason === 'consecutive_failures') {
              if (currentPlan) {
                const runningStep = currentPlan.steps.find((s) => s.status === 'running');
                if (runningStep) {
                  emitStepUpdate(
                    runningStep.id,
                    'failed',
                    `连续 ${AGENT_MAX_CONSECUTIVE_FAILURES} 次工具执行失败，已停止重试并基于已收集信息收尾`
                  );
                }
              }
              return { answerDelivered: false, halted: true };
            }

            if (haltReason === 'time' || haltReason === 'total_calls') {
              // 预算耗尽属于正常降级收尾：轮末立即记录预算原因，并将本轮已执行成功的工具结果并入当前检索阶段累计摘要
              budgetHaltReason = haltReason;
              if (isStageResearchMode && !isRemedy && currentPlan) {
                const runIdx = currentPlan.steps.findIndex((s) => s.status === 'running');
                if (runIdx >= 0 && runIdx < researchSearchStepCount) {
                  stageToolCalls.push(...roundToolCalls);
                  searchToolRoundsTotal += 1;
                }
              }
            } else if (currentPlan) {
              const runIdx = currentPlan.steps.findIndex((s) => s.status === 'running');
              if (isStageResearchMode && !isRemedy && runIdx >= 0) {
                if (runIdx < researchSearchStepCount) {
                  // 检索阶段：允许阶段内多轮工具，跑满 2 轮硬顶才强制推进
                  stageToolRoundCount += 1;
                  searchToolRoundsTotal += 1;
                  stageToolCalls.push(...roundToolCalls);
                  zeroProgressNudges = 0;
                  const stageSummary = summarizeStageToolCalls(stageToolCalls);
                  if (stageToolRoundCount >= 2) {
                    emitStepUpdate(currentPlan.steps[runIdx].id, 'completed', stageSummary);
                    return advanceStageAfterCurrent();
                  }
                  emitStepUpdate(currentPlan.steps[runIdx].id, 'running', stageSummary);
                  return { answerDelivered: false, halted: false };
                }
                // 末步交付阶段（常规非自愈）：记录末步交付决策已用，最多执行 1 轮必要工具动作即转入收尾撰写
                deliveryDecisionDone = true;
                for (const transition of computeToolRoundStepTransitions(currentPlan, roundToolCalls)) {
                  emitStepUpdate(transition.stepId, transition.status, transition.summary);
                }
                return { answerDelivered: false, halted: false, shouldSummarize: true };
              }

              // 步骤流转 (AGENT-PLAN-DAG / ADR-0038)：未触发停止时，本轮全部工具执行完成后汇总摘要并推进至下一步
              for (const transition of computeToolRoundStepTransitions(currentPlan, roundToolCalls)) {
                emitStepUpdate(transition.stepId, transition.status, transition.summary);
              }
            }
          }

          return { answerDelivered: false, halted: false };
        };

        // ==================== 审批恢复：直接执行被批准的那一次调用 (ADR-0041 §3) ====================
        // 调用方已验签并标记凭证已用；这里不经过模型决策，参数即凭证所绑定的参数。
        if (options.resume && !signal.aborted) {
          const { callId, toolName, params } = options.resume;
          const resumeSpec = registry.get(toolName);
          const serverName = resumeSpec?.serverName;
          const displayName = resumeSpec?.displayName;
          pipeline.beginRound();
          controller.enqueue(
            encodeSseEvent({
              type: 'tool_call',
              call: {
                id: callId,
                name: toolName,
                ...(displayName ? { displayName } : {}),
                argsSummary: summarizeArgs(params),
                ...(serverName ? { serverName } : {}),
              },
            })
          );
          const resumed = await pipeline.executeCall({
            toolCallId: callId,
            toolName,
            input: params,
            preApproved: true,
          });
          if (resumed.ok) {
            toolProducedOutput = true;
          }
          controller.enqueue(
            encodeSseEvent({
              type: 'tool_result',
              callId,
              name: toolName,
              ...(displayName ? { displayName } : {}),
              status: resumed.ok ? 'success' : 'failed',
              summary: resumed.summaryForDisplay,
              ...(serverName ? { serverName } : {}),
              ...(resumed.durationMs !== undefined ? { durationMs: resumed.durationMs } : {}),
            })
          );
          recordedToolCalls.push({
            id: callId,
            name: toolName,
            ...(displayName ? { displayName } : {}),
            argsSummary: summarizeArgs(params),
            ...(serverName ? { serverName } : {}),
            status: resumed.ok ? 'success' : 'failed',
            summary: resumed.summaryForDisplay,
            ...(resumed.durationMs !== undefined ? { durationMs: resumed.durationMs } : {}),
          });
          // 合成「调用 + 结果」工具消息对注入上下文，模型据此继续 ReAct 循环
          session.appendIncrement(
            {
              role: 'assistant',
              content: [{ type: 'tool-call', toolCallId: callId, toolName, input: params }],
            },
            { withDecisionMessages: false }
          );
          session.appendToolResult({
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolCallId: callId,
                toolName,
                output: { type: 'text', value: resumed.contentForModel },
              },
            ],
          });

          // Fast Finish：终态单步写操作执行完即跳过后续全部模型节点（ADR-0082）。
          // 标志来自服务端签发凭证时锁定、验签读回，客户端无从传入。
          if (options.resume?.hasPendingSteps !== true) {
            fastFinish = true;
            // Fast Finish 的确定产出是「工具已执行」这件事本身（无论成败）：
            // 供下方 hasOutput() 判定 success，避免失败时误报「模型未返回任何内容」。
            // 真实成败由 tool_result.status 与回执卡承载（ADR-0082）。
            toolProducedOutput = true;
          }
        }

        // ==================== 主循环：决策步 + 工具执行 ====================
        // 深度调研下：检索阶段工具决策轮总上限为 searchStepCount * 2（足额 6 轮），纯文本推进/nudge 不消耗工具轮额度；
        // 模型决策总轮数严格不超过 maxDecisionSteps（为无工具收尾步留出 1 次模型调用预算）；
        // 末步交付阶段最多再给 1 次常规交付决策机会（deliveryDecisionDone 标记）。
        const canContinueMainLoop = () => {
          if (fastFinish) return false;
          if (!isStageResearchMode || !currentPlan) {
            return roundIndex < regularDecisionStepsLimit;
          }
          if (roundIndex >= maxDecisionSteps) return false;
          const runIdx = currentPlan.steps.findIndex((s) => s.status === 'running');
          if (runIdx >= 0 && runIdx < researchSearchStepCount) {
            return searchToolRoundsTotal < researchSearchStepCount * 2;
          }
          if (runIdx === currentPlan.steps.length - 1) {
            return !deliveryDecisionDone;
          }
          return false;
        };
        while (canContinueMainLoop()) {
          // 每轮决策开始前检查：用户中断或治理停止条件（时间预算 / 连败熔断 / 全局上限）
          // 真实连败熔断已在轮末标好归属步骤；此处仅处理非中断下的预算耗尽降级收敛。
          if (signal.aborted || pipeline.shouldHalt()) {
            const reason = signal.aborted ? null : pipeline.haltReason();
            if (reason === 'time' || reason === 'total_calls') {
              budgetHaltReason = reason;
            }
            break;
          }

          roundIndex++;
          const outcome = await executeDecisionStep(
            `decision_round_${roundIndex}`,
            roundIndex,
            false
          );
          lastDecisionOutcome = outcome;

          // Fast Path 判定（ADR-0082）：首轮决策后决定缓存的计划事件去向。
          // 首个决策即待审批写调用（paused）→ 单步写操作，丢弃假计划，currentPlan 清空，
          // 使签发凭证时 computeHasPendingSteps 得到 false → 恢复后走 Fast Finish。
          if (roundIndex === 1 && planEventBuffer) {
            if (outcome.paused) {
              planEventBuffer = null;
              currentPlan = null; // Fast Path：丢弃假计划
            } else {
              const buffered = planEventBuffer;
              planEventBuffer = null;
              for (const frame of buffered) controller.enqueue(frame);
            }
          }

          // 审批凭证签发与审批卡下发（延迟到 Fast Path 判定之后，ADR-0082）：
          // 此刻 currentPlan 已按判定结果清空（Fast Path）或保留（多步），标志计算准确。
          await flushPendingApproval();

          if (
            outcome.answerDelivered ||
            outcome.halted ||
            outcome.paused ||
            outcome.shouldSummarize
          ) {
            break;
          }
        }

        // 兜底：决策循环未执行（如步数上限为 0）时仍有缓存计划事件，按序下发避免丢失
        if (planEventBuffer) {
          const buffered = planEventBuffer;
          planEventBuffer = null;
          for (const frame of buffered) controller.enqueue(frame);
        }

        // 预算耗尽降级收尾时（ADR-0102）：跳过质检自愈，直接注入诚实局限性约束进入收尾步；
        // 连败熔断仍保留 ADR-0039 首检（pipeline.shouldHalt() 为真已阻止追加自愈重试）。
        if (budgetHaltReason) {
          evaluationLimitationPrompt = buildLimitationPrompt([
            budgetHaltReason === 'time'
              ? '执行时间已达本次预算上限，部分检索未能继续完成'
              : '本次工具调用次数已达上限，部分补充检索未执行',
          ]);
        }

        // ==================== 收尾前独立质检节点与自愈 (AGENT-EVAL-CHECK / ADR-0039) ====================
        let evaluatorRetriesCount = 0;
        while (
          !fastFinish &&
          !budgetHaltReason &&
          !options.disableEvaluator &&
          !finalAnswerDelivered &&
          (recordedToolCalls.length > 0 || Boolean(currentPlan)) &&
          !signal.aborted &&
          evaluatorRetriesCount <= 1
        ) {
          evaluatorMeta.executed = true;
          const toolResultsSummary = recordedToolCalls
            .map((c, i) => `[工具调用 ${i + 1}: ${c.name}] 参数摘要: ${c.argsSummary}；执行结果: ${c.summary}`)
            .join('\n');
          const userPrompt = extractUserPrompt(options.messages);

          let evalResult = await evaluateAgentProgress({
            model: agentModel,
            userPrompt,
            toolResultsSummary,
            planTitle: currentPlan?.title,
            signal,
            trace: options.trace,
          });
          if (
            evalResult.passed &&
            registry.has('image_generate') &&
            !recordedToolCalls.some((c) => c.name === 'image_generate') &&
            userExplicitlyRequestedImage(userPrompt) &&
            evaluatorRetriesCount < 1 &&
            roundIndex < maxDecisionSteps &&
            !pipeline.shouldHalt()
          ) {
            evalResult = {
              ...evalResult,
              passed: false,
              missingAspects: ['尚未调用 image_generate 工具生成用户要求的配图'],
              suggestion:
                '现有文字检索素材已足够，请立即并行调用 image_generate 工具生成用户要求的配图（单次最多 3 张，入参为 prompt 与 size），本轮不要再调用 knowledge_search 或 knowledge_outline。',
            };
          }
          evaluatorMeta.passed = evalResult.passed;

          // 质检模型 Token 计入整场会话结算 (P-M1, S-J2)
          if (evalResult.usage) {
            accumulate(evalResult.usage, 'evaluator_check');
          }

          if (evalResult.passed) {
            // 质检通过，无需局限性约束，结束质检 (P-W6)
            evaluationLimitationPrompt = '';
            break;
          }

          // 质检未通过：
          if (evaluatorRetriesCount < 1 && roundIndex < maxDecisionSteps && !pipeline.shouldHalt()) {
            evaluatorRetriesCount++;
            evaluatorMeta.remedied = true;
            const remedyNote = buildRemedyNote(evalResult.missingAspects);

            if (currentPlan) {
              const runningStep =
                currentPlan.steps.find((s) => s.status === 'running') ??
                currentPlan.steps[currentPlan.steps.length - 1];
              if (runningStep) {
                emitStepUpdate(runningStep.id, 'running', remedyNote);
              }
            } else {
              controller.enqueue(encodeSseEvent({ type: 'agent_note', text: remedyNote }));
            }

            session.appendNudge({
              role: 'user',
              content: buildRemedyNudge(evalResult.suggestion),
            });

            // 驱动追加的自愈决策步与工具执行 (共用 executeDecisionStep 消除代码重复 / S-J1)
            roundIndex++;
            const remedyOutcome = await executeDecisionStep(
              `decision_round_${roundIndex}_remedy`,
              roundIndex,
              true
            );
            lastDecisionOutcome = remedyOutcome;
            // 自愈决策步也可能触发待审批写操作（审查 F1）：与主循环统一签发，不能静默丢弃
            await flushPendingApproval();

            if (remedyOutcome.answerDelivered || remedyOutcome.shouldSummarize) {
              break;
            }
            if (remedyOutcome.halted) {
              // 自愈步执行中触发熔断：不再复检，按本轮缺失项注入局限性约束诚实收尾 (ADR-0039 §3 熔断优先于自愈)
              evaluationLimitationPrompt = buildLimitationPrompt(evalResult.missingAspects);
              break;
            }
            // 补充检索执行完毕，继续循环，进入下一轮对新收集材料进行复检 (P-W6)
          } else {
            // 步数已满或已重试过仍未通过：注入诚实回答局限性约束 (P-W6)
            evaluationLimitationPrompt = buildLimitationPrompt(evalResult.missingAspects);
            break;
          }
        }

        // ==================== 收尾步（若仍需收尾） ====================
        if (!fastFinish && !finalAnswerDelivered) {
          if (options.researchFollowUp && !signal.aborted) {
            // 固定旁白信号：早于收尾正文/产物标签发出，驱动前端过程条显示「正在撰写报告…」（零新增 SSE 事件类型）
            controller.enqueue(
              encodeSseEvent({ type: 'agent_note', text: RESEARCH_FOLLOW_UP_COMPOSING_NOTE })
            );
          }
          if (currentPlan) {
            for (const transition of computeSummaryEntryTransitions(currentPlan, {
              reason:
                budgetHaltReason === 'time'
                  ? 'time_budget'
                  : budgetHaltReason === 'total_calls'
                    ? 'budget'
                    : 'default',
              stageResearch: isStageResearchMode,
              ...(stageToolCalls.length > 0
                ? { stageToolSummary: summarizeStageToolCalls(stageToolCalls) }
                : {}),
              maxStepsReached: !budgetHaltReason,
            })) {
              emitStepUpdate(transition.stepId, transition.status, transition.summary);
            }
            // 深度调研进入无工具收尾撰写时，如实刷新末步摘要为「正在撰写」口径（非预算耗尽降级路径）
            if (isStageResearchMode && !budgetHaltReason) {
              const lastStep = currentPlan.steps[currentPlan.steps.length - 1];
              if (lastStep && lastStep.status === 'running') {
                emitStepUpdate(lastStep.id, 'running', '正在基于已收集资料撰写调研报告');
              }
            }
          }
          const summaryStart = Date.now();
          const summaryPayload = session.getStepPayload();
          // 补查收尾规则同时写入 system：链式会话（isChained=true）收尾不会把 summaryBasePrompt 拼进 user 消息
          const followUpSummaryRule = options.researchFollowUp
            ? buildResearchFollowUpSummaryPrompt(options.researchFollowUpPatchInPlace === true)
            : null;
          const summarySystemPrompt = [
            effectiveSystemPrompt,
            currentPlan ? buildPlanSummaryGuidance(currentPlan) : null,
            SUMMARY_NO_TOOL_OVERRIDE,
            followUpSummaryRule,
          ]
            .filter(Boolean)
            .join('\n\n');

          // 收尾步不挂 tools，强制产出最终文本回答（充分利用收尾上限，同时受会话剩余预留输出额度封顶，不超预留计费）
          const requestedSummaryLimit =
            options.summaryOutputLimit ?? Math.max(stepOutputLimit, AGENT_SUMMARY_OUTPUT_LIMIT);
          const effectiveSummaryLimit =
            options.totalOutputLimit !== undefined
              ? resolveDecisionStepOutputLimit(
                  options.totalOutputLimit,
                  totals ? totals.outputTokens : 0,
                  requestedSummaryLimit
                )
              : requestedSummaryLimit;

          const summaryBasePrompt = followUpSummaryRule
            ? followUpSummaryRule
            : [
                '当前为最终汇总阶段（工具已关闭，不可调用任何工具）。请基于上述各轮调研检索与工具结果，直接整理并输出完整、详尽、结构化的最终中文回答，严禁输出 <｜DSML｜...> 或任何工具调用标记。',
                // 篇幅指引仅在深度调研（收尾上限放宽至 12,288）注入，普通模式保持原指引不变（US-8 作用域隔离）
                ...(pack?.key === 'deep-research'
                  ? [
                      '篇幅要求：结构完整、重点突出，优先保证所有章节与对比表格完整收尾闭合，建议正文控制在 3500~5500 汉字左右，避免堆砌大段冗长原文摘录导致末尾被截断。',
                    ]
                  : []),
              ].join('\n\n');
          const summaryPromptText = [summaryBasePrompt, evaluationLimitationPrompt]
            .filter(Boolean)
            .join('\n\n');

          const summaryMessages: ModelMessage[] = summaryPayload.isChained
            ? [
                ...summaryPayload.messages,
                ...(evaluationLimitationPrompt
                  ? [{ role: 'user' as const, content: evaluationLimitationPrompt }]
                  : []),
              ]
            : [
                ...summaryPayload.messages,
                {
                  role: 'user',
                  content: summaryPromptText,
                },
              ];

          const summary = streamText({
            model: agentModel,
            messages: summaryMessages,
            ...(summarySystemPrompt ? { system: summarySystemPrompt } : {}),
            maxOutputTokens: effectiveSummaryLimit,
            abortSignal: signal,
            headers:
              options.thinking !== undefined
                ? { 'x-deepseek-thinking': options.thinking ? 'enabled' : 'disabled' }
                : undefined,
            providerOptions: {
              openai: {
                ...(summaryPayload.isChained && summaryPayload.previousResponseId
                  ? { previousResponseId: summaryPayload.previousResponseId }
                  : {}),
              },
            },
          });

          const DSML_CARRY_WINDOW = 16;
          let summaryCarry = '';
          let dsmlDetected = false;

          for await (const part of summary.fullStream) {
            if (part.type === 'text-delta') {
              if (dsmlDetected) continue;
              const combined = summaryCarry + part.text;
              const dsmlIdx = combined.search(DSML_START_RE);
              if (dsmlIdx >= 0) {
                const safePrefix = combined.slice(0, dsmlIdx);
                if (safePrefix) emitText(safePrefix);
                summaryCarry = '';
                dsmlDetected = true;
                console.warn('[agent] 收尾步检测到 DSML 原始标记泄漏，已拦截丢弃', { errorId });
                continue;
              }
              const tailStart = Math.max(0, combined.length - DSML_CARRY_WINDOW);
              const pendingLtIdx = combined.indexOf('<', tailStart);
              if (pendingLtIdx >= 0) {
                if (pendingLtIdx > 0) {
                  emitText(combined.slice(0, pendingLtIdx));
                }
                summaryCarry = combined.slice(pendingLtIdx);
              } else {
                if (combined) emitText(combined);
                summaryCarry = '';
              }
            }
          }
          if (!dsmlDetected && summaryCarry) {
            const cleanedTail = stripLeakedDsmlMarkup(summaryCarry);
            if (cleanedTail) emitText(cleanedTail);
          }
          accumulate(await summary.usage, 'summary');
          finalFinishReason = await summary.finishReason;
          lastStepKind = 'summary';

          // 收尾步可观测 Generation 记录（工单 01）
          if (options.trace) {
            const norm = normalizeUsage(await summary.usage);
            const usageType: 'actual' | 'missing' =
              norm && norm.totalTokens !== null ? 'actual' : 'missing';
            const gen = options.trace.generation({
              name: 'summary_step',
              model: options.model,
              input: summaryMessages,
              output: text,
              usage:
                norm && norm.totalTokens !== null
                  ? {
                      promptTokens: norm.inputTokens ?? undefined,
                      completionTokens: norm.outputTokens ?? undefined,
                      totalTokens: norm.totalTokens ?? undefined,
                    }
                  : undefined,
              usageType,
              startTime: new Date(summaryStart),
              endTime: new Date(),
              metadata: {
                summaryOutputLimit: effectiveSummaryLimit,
                finishReason: finalFinishReason,
                priceBookVersion: '2026.1',
              },
            });
            gen.end();
          }
        }

        // 清空流式抽取器剩余缓冲区与未闭合标签自愈（ADR-0015）
        const flushEvents = artifactExtractor.flush();
        for (const event of flushEvents) {
          if (event.type === 'text-delta') {
            text += event.text;
          } else if (event.type === 'artifact_start') {
            toolProducedOutput = true;
            if (!recordedArtifactRefs.some((r) => r.id === event.artifact.id)) {
              recordedArtifactRefs.push({
                id: event.artifact.id,
                type: event.artifact.type,
                title: event.artifact.title,
              });
            }
          } else if (event.type.startsWith('artifact_')) {
            toolProducedOutput = true;
          }
          controller.enqueue(encodeSseEvent(event));
        }

        // ==================== 完成态上报 ====================
        const isTruncated = finalFinishReason === 'length';
        const truncatedToolCall =
          isTruncated && lastStepKind === 'decision' && Boolean(lastDecisionOutcome?.truncatedToolCall);
        // 计划收尾 (AGENT-PLAN-DAG / ADR-0038 / [P-W1] / [P-W13])：诚实状态机收敛
        // 因等待审批而暂停时不收敛：任务尚未交付，计划保持当前状态等待恢复；
        // 输出被 maxOutputTokens 截断时禁止伪造「任务交付完成」与「提前交付，步骤已略过」。
        if (currentPlan && !pausedForApproval) {
          const hasFailure = currentPlan.steps.some((s) => s.status === 'failed');
          for (const step of currentPlan.steps) {
            if (step.status === 'running') {
              if (hasFailure) {
                emitStepUpdate(step.id, 'failed', '前序故障中止执行');
              } else if (isTruncated) {
                emitStepUpdate(
                  step.id,
                  'failed',
                  truncatedToolCall
                    ? '工具调用参数超过单步输出上限被截断，未执行'
                    : '模型输出达到上限被截断，本步骤未完成'
                );
              } else if (budgetHaltReason) {
                emitStepUpdate(
                  step.id,
                  'completed',
                  budgetHaltReason === 'time'
                    ? '已基于已收集资料完成报告交付（部分检索因执行时间已达上限未执行）'
                    : '已基于已收集资料完成报告交付（部分检索因达到上限未执行）'
                );
              } else {
                emitStepUpdate(step.id, 'completed', '任务交付完成');
              }
            } else if (step.status === 'pending') {
              // 诚实状态机：未执行的步骤无论是否失败，均不能冒充 completed，应标记为 skipped
              emitStepUpdate(
                step.id,
                'skipped',
                hasFailure
                  ? '前序故障已跳过'
                  : isTruncated
                    ? '前序步骤因输出截断中止，未执行'
                    : budgetHaltReason === 'time'
                      ? '执行时间已达上限，未执行'
                      : budgetHaltReason === 'total_calls'
                        ? '检索预算已达上限，未执行'
                        : '提前交付，步骤已略过'
              );
            }
          }
        }

        // 输出被 maxOutputTokens 截断时显式提示警告（B-3）
        if (isTruncated) {
          const warningMessage = truncatedToolCall
            ? '工具调用参数超过单步输出上限，回答在此处被截断，后续操作未执行'
            : lastStepKind === 'decision' && Boolean(currentPlan)
              ? '回答在此处被截断，计划中的后续步骤未执行'
              : '回答在此处被截断，内容可能不完整';
          controller.enqueue(encodeSseEvent({ type: 'warning', warning: warningMessage }));
        }

        // 判定是否有产出（正文或工具交付产物任一存在）
        const produced = hasOutput();
        const finalOutcome: StreamCompletionFact['outcome'] = blockedBeforeIssue && !recordedToolCalls.some((c) => c.status === 'success')
          ? 'failed'
          : !produced
          ? 'failed'
          : isTruncated
            ? 'partial'
            : 'success';
        // 用户主动停止是传输终态（stopped），不进入计费三态枚举（ADR-0074）：
        // 计费 outcome 仍按既有产出判定，stopped 只体现在公共终止事件上。
        const userStopped = signal.aborted;
        // 完成事实 → 完成生命周期闭环 → 唯一公共终止事件（ADR-0074）
        const terminal = await onFinish(
          buildCompletionFact({
            outcome: finalOutcome,
            ...(userStopped
              ? {
                  reason: '用户已停止本次运行',
                  terminalOutcome: 'stopped' as const,
                }
              : produced
                ? isTruncated
                  ? {
                      reason: truncatedToolCall
                        ? '工具调用参数超过单步输出上限被截断'
                        : '模型输出达到上限被截断',
                    }
                  : {}
                : isTruncated
                  ? {
                      reason: truncatedToolCall
                        ? '工具调用参数超过单步输出上限被截断'
                        : '模型输出达到上限被截断',
                      errorMessage: truncatedToolCall
                        ? '工具调用参数过长导致输出被截断，操作未执行，请精简内容或改为摘要推送后重试'
                        : '模型输出达到上限被截断且未生成有效正文，请精简输入或重试',
                    }
                  : {
                      reason: 'agent 未产生任何回答内容',
                      errorMessage: '模型未返回任何内容，请重试',
                    }),
          })
        );

        // 结束 Root Trace（工单 01）
        if (options.trace) {
          const currentTotals = totals as UsageTotals | null;
          options.trace.update({
            output: text,
            metadata: {
              outcome: finalOutcome,
              steps: roundIndex + (finalAnswerDelivered ? 0 : 1),
              durationMs: Date.now() - startedAt,
              totalTokens: currentTotals?.totalTokens,
              evaluator: evaluatorMeta,
            },
          });
          options.trace.end();
        }

        // 先于终止帧释放运行内 MCP 连接（幂等，异常只告警），确保消费方收到终态帧时连接已关闭
        await runtime.dispose?.().catch((disposeError) => {
          console.warn('[agent] 释放运行时连接失败', { errorId, disposeError });
        });

        // 唯一公共终止事件（ADR-0074）：完成生命周期闭环后才发出，且是最后一个事件
        // 终态单步 Fast Finish 无任何模型调用（normalized 为 null）时不下发估算 usage（ADR-0092），避免显示假 token
        const normalized = totals ? normalizeUsage(totals) : null;
        const shouldEmitUsage = produced && !(fastFinish && !normalized);
        controller.enqueue(
          shouldEmitUsage
            ? encodeSseEvent({
                ...terminal,
                usage: resolveChatStreamUsage(normalized, options.messages, text),
              })
            : encodeSseEvent(terminal)
        );
        controller.close();
      } catch (error) {
        const cause = error instanceof Error && (error as any).cause ? (error as any).cause : null;
        const causeMessage = cause instanceof Error ? cause.message : (cause ? JSON.stringify(cause) : '');
        const baseReason = error instanceof Error ? error.message : String(error);
        const reason = causeMessage ? `${baseReason} (cause: ${causeMessage})` : baseReason;
        console.warn('[agent] 编排失败', { errorId, reason, cause });
        if (currentPlan) {
          currentPlan = finalizePlanExecution(currentPlan, signal.aborted ? 'aborted' : 'failed', reason);
        }
        // 中断或异常同样以「有产出」判 partial：工具已交付产物的轮次不得整轮退款。
        // 产出判定扩展为含「成功执行的工具调用」——任务已实际推进（工具成功或挂起审批）即视为有产出，
        // 与冻结测试契约（qa-plan TC04-2/3）对齐；被取消/失败的工具不计入产出（整轮释放语义保持），
        // 正常收尾分支的产出判定维持现状不变
        const interruptedWithOutput =
          Boolean(text) ||
          toolProducedOutput ||
          recordedToolCalls.some((tc) => tc.status === 'success');
        // 用户主动停止是传输终态（stopped），不进入计费三态枚举（ADR-0074）；
        // 其余异常按「有产出即 partial」判定。
        const userStopped = signal.aborted;
        const terminal = await onFinish(
          buildCompletionFact({
            outcome: interruptedWithOutput ? 'partial' : 'failed',
            reason,
            abnormal: true,
            ...(userStopped ? { terminalOutcome: 'stopped' as const } : {}),
            // 停止终态不携带失败文案：前端在 stopped 时优先展示 error 字段，
            // 带上内部 reason 会把编排异常细节当成用户可见提示显示出来。
            ...(interruptedWithOutput || userStopped
              ? {}
              : { errorMessage: reason || '生成失败，请重试' }),
          })
        );
        if (options.trace) {
          options.trace.update({
            output: text,
            metadata: {
              outcome: hasOutput() ? 'partial' : 'failed',
              error: reason,
              durationMs: Date.now() - startedAt,
            },
          });
          options.trace.end();
        }
        await runtime.dispose?.().catch((disposeError) => {
          console.warn('[agent] 异常收尾释放运行时连接失败', { errorId, disposeError });
        });
        try {
          // 唯一公共终止事件（ADR-0074）：完成事实闭环后发出，且是最后一个事件
          controller.enqueue(encodeSseEvent(terminal));
        } catch {
          // 流已被消费者取消（用户中断）：忽略入队异常
        }
        try {
          controller.close();
        } catch {
          // 忽略关闭异常
        }
      } finally {
        await runtime.dispose?.().catch((disposeError) => {
          console.warn('[agent] finally 释放运行时连接失败', { errorId, disposeError });
        });
      }
    },
  });
}
