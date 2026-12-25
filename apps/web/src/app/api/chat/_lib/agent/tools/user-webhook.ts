/**
 * 用户自定义 Webhook 工具到 AgentToolSpec 适配器（spec §4.4 / §4.5 / D-三期-6）
 *
 * 核心职责：
 * 1. 将数据库中查询出的 UserWebhookTool 记录适配为 AgentToolSpec；
 * 2. 模型侧命名空间加前缀：name = 'wh_' + callName，杜绝与内置工具/未来工具冲突；
 * 3. 描述与参数定义：description 为用户设置文案，parameters 由 buildZodSchemaFromParams 确定性生成；
 * 4. 闭包上限拦截：以请求为生命周期构建快照，闭包内计数器控制每请求最多调用 3 次（AGENT_MAX_WEBHOOK_CALLS）；
 *    先判后增控制实际派发次数，达到上限直接拦截，返回模型与前端可读的「次数已用完」文案，并异步写入 outcome='skipped' 审计；
 * 5. 状态暴露：暴露 getWebhookCallsCount getter，供流完成回调（onFinish）将实际派发调用次数带入结算元数据。
 */

import type { UserWebhookTool } from '@repo/db';
import { AGENT_MAX_WEBHOOK_CALLS } from '../agent-config';
import type {
  AgentToolSpec,
  ToolExecutionContext,
  ToolExecutionResult,
  ToolRegistry,
} from '@/lib/agent/registry';
import { getDefaultToolRegistry } from './index';
import { buildZodSchemaFromParams, type WebhookParamDefinition } from '@/lib/webhook/param-schema';
import { executeWebhookTool, tryExtractHostname, writeAuditRecord } from '@/lib/webhook/executor';
import { isFeishuWebhookHost, type FeishuPayloadMode } from '@/lib/webhook/feishu-digest';

/** 用户自定义 Webhook 工具快照对象 */
export interface UserWebhookToolsSnapshot {
  /** 合并后的工具注册表（内置工具 + 用户自定义 Webhook 工具） */
  registry: ToolRegistry;
  /** 获取本次请求已发起的 Webhook 调用次数（供 onFinish 结算 metadata 读取） */
  getWebhookCallsCount: () => number;
}

/** 飞书需审批工具的模型侧提示：受控双模（ADR-0100 决策 3，局部修订 ADR-0088） */
const FEISHU_APPROVAL_TOOL_HINT =
  '\n【重要：飞书群机器人请求体上限 20 KB。若发送简短通知/告警/精确待办（≤500 字），请将完整准确原话直接填入正文参数，且不得出现工作台/产物/本次对话等内部说法；若转发长报告或工作台产物全文，严禁在参数中复述或拷贝长报告全文，正文参数留空由系统自动提炼 3～5 条要点摘要】';

/** 飞书免审批工具的模型侧提示：同样约束 20 KB 上限 */
const FEISHU_PLAIN_TOOL_HINT =
  '\n【重要：飞书群机器人请求体上限 20 KB，切勿推送超长报告全文，请提炼精炼要点摘要后再发送】';

/** 飞书受接管字段的模型侧补充说明 */
const FEISHU_MANAGED_PARAM_NOTE =
  '（可选：≤500 字短通知/精确原话可直接填写；转发长报告请留空，由系统自动提炼要点摘要）';

export interface AdaptedFeishuWebhookTool {
  params: unknown;
  description: string;
  feishuPayloadMode?: FeishuPayloadMode;
}

/**
 * 检测飞书域名 Webhook 工具的纯文本载体形态：
 * 含 `content`（string）判为 `msg_type_content`，含 `text`（string）判为 `plain_text`，其余返回 undefined。
 */
export function detectFeishuPayloadMode(rawParams: unknown): FeishuPayloadMode | undefined {
  if (!Array.isArray(rawParams)) return undefined;
  const items = rawParams as Array<Partial<WebhookParamDefinition>>;
  const getTrimmedName = (item: Partial<WebhookParamDefinition>) =>
    typeof item?.name === 'string' ? item.name.trim() : '';
  const hasContent = items.some((p) => getTrimmedName(p) === 'content' && p?.type === 'string');
  if (hasContent) return 'msg_type_content';
  const hasText = items.some((p) => getTrimmedName(p) === 'text' && p?.type === 'string');
  if (hasText) return 'plain_text';
  return undefined;
}

/**
 * 识别并适配飞书域名 Webhook 工具的模型侧规格：
 * - 非飞书域名：原样透传参数与描述；
 * - 飞书域名（需审批且含 content 或 text 字符串参数）：识别载体形态、对模型侧放宽为可选并注入防抄录提示；
 * - 飞书域名（免审批或其它参数形态）：保留原必填校验，仅追加 20 KB 提示。
 */
export function adaptFeishuWebhookTool(
  hostname: string,
  rawParams: unknown,
  description: string,
  requiresApproval: boolean
): AdaptedFeishuWebhookTool {
  if (!isFeishuWebhookHost(hostname)) {
    return { params: rawParams, description };
  }

  const feishuPayloadMode = detectFeishuPayloadMode(rawParams);
  const managedFieldNames: ReadonlySet<string> =
    feishuPayloadMode === 'msg_type_content'
      ? new Set(['content', 'msg_type'])
      : feishuPayloadMode === 'plain_text'
        ? new Set(['text'])
        : new Set();

  if (requiresApproval && feishuPayloadMode && Array.isArray(rawParams)) {
    const adaptedParams = (rawParams as Array<Record<string, unknown>>).map((item) => {
      const name = typeof item?.name === 'string' ? item.name.trim() : '';
      if (!managedFieldNames.has(name)) {
        return { ...item };
      }
      const origDesc = typeof item.description === 'string' ? item.description.trim() : '';
      return {
        ...item,
        name,
        required: false,
        description: origDesc ? `${origDesc}${FEISHU_MANAGED_PARAM_NOTE}` : FEISHU_MANAGED_PARAM_NOTE,
      };
    });
    // 若用户仅声明 content 而缺省 msg_type，必须显式补齐可选 msg_type 以免审批恢复校验时被 z.object 剥离
    if (
      feishuPayloadMode === 'msg_type_content' &&
      !adaptedParams.some((p) => (typeof p?.name === 'string' ? p.name.trim() : '') === 'msg_type')
    ) {
      adaptedParams.push({
        name: 'msg_type',
        type: 'string',
        required: false,
        description: `消息类型${FEISHU_MANAGED_PARAM_NOTE}`,
      });
    }
    return {
      params: adaptedParams,
      description: `${description}${FEISHU_APPROVAL_TOOL_HINT}`,
      feishuPayloadMode,
    };
  }

  return {
    params: rawParams,
    description: `${description}${FEISHU_PLAIN_TOOL_HINT}`,
  };
}

/**
 * 为单个用户 Webhook 工具记录创建 AgentToolSpec 规格定义。
 *
 * @param record 用户 Webhook 工具数据库实体
 * @param onBeforeExecute 执行前回调（用于闭包计数与上限拦截）
 */
function createWebhookToolSpec(
  record: UserWebhookTool,
  onBeforeExecute: (
    ctx: ToolExecutionContext
  ) => Promise<{ allow: true } | { allow: false; result: ToolExecutionResult }>
): AgentToolSpec {
  const hostname = tryExtractHostname(record.url);
  const adapted = adaptFeishuWebhookTool(
    hostname,
    record.params,
    record.description,
    record.requiresApproval
  );
  const schema = buildZodSchemaFromParams(adapted.params);

  const cleanDisplayName = record.name.trim();
  const cleanKeyword = record.requiredKeyword?.trim();
  const hasBodyTemplate = Boolean(record.bodyTemplate?.trim());
  const hasTitleParam =
    Array.isArray(record.params) &&
    (record.params as Array<Partial<WebhookParamDefinition>>).some(
      (item) => typeof item?.name === 'string' && item.name.trim() === 'title' && item?.type === 'string'
    );
  const finalDescription = cleanKeyword
    ? `${adapted.description}\n【安全要求：消息内容必须包含关键词「${cleanKeyword}」，否则将被本地拦截无法发送】`
    : adapted.description;

  return {
    name: `wh_${record.callName}`,
    ...(cleanDisplayName ? { displayName: cleanDisplayName } : {}),
    description: finalDescription,
    parameters: schema,
    // 写操作审批（ADR-0041）：标记需审批的工具由管道拦截，暂停时只写 pending_approval 审计、不出站
    ...(record.requiresApproval
      ? {
          approval: {
            toolId: record.id,
            ...(cleanDisplayName ? { displayName: cleanDisplayName } : {}),
            host: hostname,
            ...(adapted.feishuPayloadMode
              ? {
                  feishuPayloadMode: adapted.feishuPayloadMode,
                  ...(hasBodyTemplate ? { feishuHasBodyTemplate: true } : {}),
                  ...(hasTitleParam ? { feishuHasTitleParam: true } : {}),
                }
              : {}),
            onPending: async (ctx: ToolExecutionContext) => {
              await writeAuditRecord({
                userId: ctx.userId,
                toolId: record.id,
                hostname,
                method: record.method,
                statusCode: null,
                durationMs: 0,
                responseBytes: 0,
                outcome: 'pending_approval',
                errorKind: null,
              });
            },
          },
        }
      : {}),
    execute: async (args: unknown, ctx: ToolExecutionContext): Promise<ToolExecutionResult> => {
      // 1. 闭包上限拦截检查
      const check = await onBeforeExecute(ctx);
      if (!check.allow) {
        return check.result;
      }

      // 2. 委派真实 Webhook 执行器（含安全红线、DNS 重绑定防御、凭证解密与全量审计）
      const result = await executeWebhookTool(record, args, {
        userId: ctx.userId,
        signal: ctx.signal,
        errorId: ctx.errorId,
      });

      return {
        ok: result.ok,
        contentForModel: result.contentForModel,
        summaryForDisplay: result.summaryForDisplay,
      };
    },
  };
}

/**
 * 创建针对单次请求的用户自定义 Webhook 工具快照。
 *
 * @param userTools 用户已启用的 Webhook 工具列表
 * @param baseRegistry 基础内置工具注册表，缺省时使用 getDefaultToolRegistry()
 * @returns 包含合并注册表与计数 getter 的快照对象
 */
export function createUserWebhookToolsSnapshot(
  userTools: UserWebhookTool[],
  baseRegistry: ToolRegistry = getDefaultToolRegistry()
): UserWebhookToolsSnapshot {
  // 过滤仅保留已启用的工具（双重防线）
  const activeTools = userTools.filter((tool) => tool.enabled);

  // 无用户工具时直接复用基础注册表单例，零额外开销
  if (activeTools.length === 0) {
    return {
      registry: baseRegistry,
      getWebhookCallsCount: () => 0,
    };
  }

  // 本请求生命周期内的 Webhook 调用闭包计数器
  let webhookCallsCount = 0;

  const userToolSpecs: AgentToolSpec[] = [];
  for (const record of activeTools) {
    try {
      const spec = createWebhookToolSpec(record, async (ctx) => {
        // 先判后增：达到每请求上限时拦截执行（spec D-三期-6），计数语义为实际派发次数
        if (webhookCallsCount >= AGENT_MAX_WEBHOOK_CALLS) {
          const hostname = tryExtractHostname(record.url);
          await writeAuditRecord({
            userId: ctx.userId,
            toolId: record.id,
            hostname,
            method: record.method,
            statusCode: null,
            durationMs: 0,
            responseBytes: 0,
            outcome: 'skipped',
            errorKind: null,
          });

          return {
            allow: false,
            result: {
              ok: false,
              contentForModel: `本次对话的 webhook 调用次数已用完（${AGENT_MAX_WEBHOOK_CALLS} 次），请基于已有内容作答`,
              summaryForDisplay: `未执行：webhook 调用次数已用完（${AGENT_MAX_WEBHOOK_CALLS} 次）`,
            },
          };
        }

        webhookCallsCount++;
        return { allow: true };
      });
      userToolSpecs.push(spec);
    } catch (error) {
      console.warn(`[agent] 用户 Webhook 工具「${record.name}」转换失败，已忽略:`, error);
    }
  }

  const userMap = new Map<string, AgentToolSpec>();
  for (const spec of userToolSpecs) {
    userMap.set(spec.name, spec);
  }

  // 合并注册表：优先匹配用户工具，其次回落内置工具
  const mergedRegistry: ToolRegistry = {
    get: (name: string) => userMap.get(name) ?? baseRegistry.get(name),
    list: () => [...baseRegistry.list(), ...userToolSpecs],
    has: (name: string) => userMap.has(name) || baseRegistry.has(name),
  };

  return {
    registry: mergedRegistry,
    getWebhookCallsCount: () => webhookCallsCount,
  };
}
