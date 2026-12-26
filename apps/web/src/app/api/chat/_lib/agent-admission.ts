/**
 * Agent 准入判定（AgentAdmission）— ADR-0073
 *
 * 把「配额预留之前」的 Agent 资格判定收进一个 module，跨合规 / FAQ 边界提供两个有序入口：
 *
 * 1. 早段 `probeAgentEnvironment`（合规拦截与 FAQ 直出之前）
 *    - 一次可用额度快照：读取失败时同时沿用既有两条降级（探针不校验配额、步数预算按满配）；
 *    - 环境探针：凭据缺失或可用额度低于最低运行门槛时判定降级为极速对话；
 *    - 降级判定结果交给后续快路径按降级后的 agent 事实裁决。
 *
 * 2. 晚段 `admitAgentRequest`（合规拦截与 FAQ 直出之后、配额预留之前）
 *    - 用同一份额度快照换算步数预算（早段未取快照时在此补读一次，整条请求仍只读一次）；
 *    - 创建运行时上下文并交回带释放责任的 scope；
 *    - 审批恢复验签（早于预留）；
 *    - 过载与容量守卫；
 *    - 准入失败时由 scope 释放运行时连接，不把半成品交给调用方。
 *
 * 边界（ADR-0073 决策 1 / 决策 5）：合规拦截、FAQ 直出、`QuotaSession.reserve`、
 * 预留成功后的审批凭证 `consume`、完成生命周期与公共终止事件都不进入本 module。
 */

import type { ApprovalResumePayload, CapabilityPack } from '@repo/shared';
import { estimateTextTokens } from '@repo/shared';
import { getAvailableQuota } from '@/lib/billing/quota-service';
import { BillingError } from '@/lib/billing/billing-errors';
import { checkAgentEnvironment } from './agent-probe';
import {
  AGENT_MIN_STEPS,
  fullAgentStepBudget,
  resolveAgentStepBudget,
  type AgentStepBudget,
} from './agent/agent-config';
import { createAgentRuntimeContext, type AgentRuntimeContextOptions } from './agent/runtime-context';
import { createAgentRuntimeScope, type AgentRuntimeScope } from './agent/runtime-scope';
import { ApprovalRejectedError, verifyApprovalToken } from '@/lib/agent/approval-token';
import { validateToolArgs } from '@/lib/agent/registry';
import {
  buildFeishuTextPayload,
  checkFeishuPayloadByteLimit,
  isFeishuWebhookHost,
} from '@/lib/webhook/feishu-digest';
import type { RunRegistry } from './agent/run-registry';

/** 准入早段的可用额度快照：探针门槛与步数预算共用同一份读取结果 */
export interface AgentQuotaSnapshot {
  /** 可用额度；读取失败时为 undefined */
  readonly availableQuota: number | undefined;
  /** 额度读取是否失败（失败时沿用既有两条降级） */
  readonly readFailed: boolean;
  /** 读取失败时的错误文案（供晚段沿用既有告警文案） */
  readonly readErrorMessage?: string;
}

/** 早段准入结果：环境资格判定与额度快照 */
export interface AgentAdmissionProbeResult {
  /** 是否继续以 Agent 模式执行；false 表示已降级为极速对话 */
  readonly proceedAsAgent: boolean;
  /** 降级原因（中文）；未降级时为空串 */
  readonly fallbackReason: string;
  /** 可用额度快照，供晚段步数预算换算复用 */
  readonly snapshot: AgentQuotaSnapshot;
}

/** 晚段准入的运行时创建选项（userId 与 errorId 由 module 注入） */
export type AgentAdmissionRuntimeOptions = Omit<
  AgentRuntimeContextOptions,
  'userId' | 'errorId'
>;

/** 晚段准入的输入 */
export interface AgentAdmissionInput {
  /** 当前请求用户 id */
  userId: string;
  /** 错误追踪 id */
  errorId: string;
  /** 预留请求 id（额度不足错误需回填） */
  requestId: string;
  /** 早段产出的可用额度快照；缺省时由晚段读取一次（整条请求仍只读一次） */
  snapshot?: AgentQuotaSnapshot;
  /** 计费输入消息（步数预算换算的输入估算基准） */
  billingMessages: Array<{ content?: string }>;
  /** 场景能力包（步数上限与工具白名单收敛） */
  capabilityPack?: CapabilityPack;
  /** 步数预留基准覆盖（如增量补查固定 5 步，避免按能力包 8 步多预留额度，ADR-0104） */
  maxStepsOverride?: number;
  /** 会话 id（活跃运行冲突判定） */
  conversationId?: string;
  /** 审批恢复请求 */
  approvalResume?: ApprovalResumePayload;
  /** 审批凭证绑定的会话范围 */
  approvalScope: string;
  /** 运行注册表（过载与容量守卫） */
  runRegistry: RunRegistry;
  /** 用户通过 @ 显式点名的模型工具名，须在预留扣费前确认均已在运行时注册表挂载 */
  mentionedToolNames?: string[];
  /** 运行时创建选项（工具装配与外部连接） */
  runtimeOptions: AgentAdmissionRuntimeOptions;
}

/** 晚段准入成功后的结果 */
export interface AgentAdmissionGranted {
  /** 步数预算（步数与预留输出上限） */
  readonly budget: AgentStepBudget;
  /** 运行时所有权 scope：交接前由调用方释放，交接后由执行期唯一释放 */
  readonly scope: AgentRuntimeScope;
  /** 审批恢复验签结果（含服务端签发的终态标志与最终生效参数）；非审批恢复请求为 null */
  readonly verifiedResume: {
    nonce: string;
    hasPendingSteps: boolean;
    effectiveParams: Record<string, unknown>;
  } | null;
}

/**
 * 准入早段：一次可用额度快照 + 环境探针 + 降级判定。
 *
 * 额度读取失败时同时沿用既有两条降级：探针不校验配额（availableQuota 为 undefined），
 * 步数预算按满配尝试预留。
 */
export async function probeAgentEnvironment(params: {
  userId: string;
  errorId: string;
  /** 环境探针注入点（ADR-0060）；缺省时不启用探针 */
  checkAgentEnvironment?: typeof checkAgentEnvironment;
}): Promise<AgentAdmissionProbeResult> {
  let availableQuota: number | undefined;
  let readFailed = false;
  let readErrorMessage: string | undefined;
  try {
    availableQuota = await getAvailableQuota(params.userId);
  } catch (error) {
    readFailed = true;
    readErrorMessage = error instanceof Error ? error.message : String(error);
    console.warn('[chat] 余额预检读取异常', {
      errorId: params.errorId,
      userId: params.userId,
      error,
    });
  }

  const snapshot: AgentQuotaSnapshot = { availableQuota, readFailed, readErrorMessage };

  // 探针缺省时不做环境资格判定，额度快照仍照常产出供晚段换算步数预算
  if (!params.checkAgentEnvironment) {
    return { proceedAsAgent: true, fallbackReason: '', snapshot };
  }

  const probeResult = params.checkAgentEnvironment({ availableQuota });
  if (!probeResult.fallback) {
    return { proceedAsAgent: true, fallbackReason: '', snapshot };
  }

  console.warn('[chat] 智能体环境探针触发自动优雅降级', {
    errorId: params.errorId,
    userId: params.userId,
    reason: probeResult.reason,
  });
  return {
    proceedAsAgent: false,
    fallbackReason: probeResult.reason || '已自动切换为极速对话',
    snapshot,
  };
}

/**
 * 准入晚段：运行时创建 + 步数预算换算 + 审批恢复验签 + 过载与容量守卫。
 *
 * 运行时连接由本函数创建并交回 scope：任一环节失败时在本地释放，不把半成品交给调用方；
 * 成功后由调用方把 scope 交给执行期（`runAgent` 入口一次性交接）。
 */
export async function admitAgentRequest(input: AgentAdmissionInput): Promise<AgentAdmissionGranted> {
  const { userId, errorId, requestId, runRegistry } = input;

  // 1. 额度快照：早段已取则复用，未取则在此补读一次（整条请求仍只读一次）
  const snapshot = input.snapshot ?? (await readQuotaSnapshot(userId, errorId));

  // 2. 步数预算：与探针共用同一份快照；读取失败时按满配尝试预留
  const budget = resolveStepBudget(snapshot, input.billingMessages, input.capabilityPack, {
    errorId,
    userId,
    maxStepsOverride: input.maxStepsOverride,
  });

  // 3. 运行时创建：此后运行时连接由本函数持有，失败路径在此释放
  const runtime = await createAgentRuntimeContext({
    ...input.runtimeOptions,
    userId,
    errorId,
  });
  const scope = createAgentRuntimeScope(runtime);

  try {
    // 4. 额度不足拒绝（步数下限）：先于验签与守卫，避免为注定被拒的请求继续消耗资源
    if (budget.steps < AGENT_MIN_STEPS) {
      throw new BillingError('QUOTA_INSUFFICIENT', '当前额度不足以处理本次对话', {
        requestId,
      });
    }

    // 4.5 显式 @ 点名工具可用性校验（T5 / ADR-0100 决策 6）：先于预留扣费，杜绝全局停用/未入白名单越权与白扣费
    if (input.mentionedToolNames && input.mentionedToolNames.length > 0) { // qa-mutate-ignore: 空数组时下方 missingTools 亦为空，等价防御
      const missingTools = input.mentionedToolNames.filter(
        (toolName) => !runtime.registry.get(toolName)
      );
      if (missingTools.length > 0) {
        throw new AgentMentionedToolUnavailableError(missingTools);
      }
    }

    // 5. 审批恢复验签（ADR-0041 §4 / ADR-0092）：先验签名/绑定/有效期，再确认工具仍可用与编辑边界
    let verifiedResume: {
      nonce: string;
      hasPendingSteps: boolean;
      effectiveParams: Record<string, unknown>;
    } | null = null;
    if (input.approvalResume) {
      // 工具已停用、删除或不再需要审批：没有可绑定的工具身份，直接视为不可用
      const resumeTool = runtime.registry.get(input.approvalResume.toolName);
      const resumeApproval = resumeTool?.approval;
      if (!resumeTool || !resumeApproval) {
        throw new ApprovalRejectedError('tool_unavailable');
      }
      // 工具 ID、目标域名与 MCP 配置指纹全部取自当前服务端配置与快照，不接受请求体传入；
      // 修改 URL / 鉴权 / 刷新 Schema / 停用 Server / 改策略后旧凭证一律失效
      const verified = verifyApprovalToken(input.approvalResume.token, {
        userId,
        scope: input.approvalScope,
        toolName: input.approvalResume.toolName,
        toolId: resumeApproval.toolId,
        host: resumeApproval.host,
        params: input.approvalResume.params,
        ...(resumeApproval.mcp
          ? {
              mcp: {
                serverId: resumeApproval.mcp.serverId,
                snapshotVersion: resumeApproval.mcp.snapshotVersion,
                configFingerprint: resumeApproval.mcp.configFingerprint,
              },
            }
          : {}),
      });

      let effectiveParams = input.approvalResume.params;
      if (input.approvalResume.editedText !== undefined) {
        // 仅允许非 MCP 的飞书文本工具在发前就地编辑正文（ADR-0092）
        if (
          resumeApproval.mcp ||
          !resumeApproval.feishuPayloadMode ||
          !isFeishuWebhookHost(resumeApproval.host)
        ) {
          throw new ApprovalRejectedError('invalid', '仅支持在发送前就地修改飞书群机器人纯文本消息');
        }
        const editedText = input.approvalResume.editedText;
        if (!editedText.trim()) {
          throw new ApprovalRejectedError('invalid', '发送内容不能为空');
        }
        effectiveParams = buildFeishuTextPayload(
          input.approvalResume.params,
          editedText,
          resumeApproval.feishuPayloadMode
        );
        const byteCheck = checkFeishuPayloadByteLimit(JSON.stringify(effectiveParams));
        if (!byteCheck.ok) {
          throw new ApprovalRejectedError(
            'params_too_large',
            `编辑后的飞书消息超过 20 KB（当前 ${byteCheck.bytes.toLocaleString('en-US')} 字节），请精简后再试`
          );
        }
        const argCheck = validateToolArgs(resumeTool, effectiveParams);
        if (!argCheck.ok) {
          throw new ApprovalRejectedError('invalid', argCheck.reason);
        }
      }

      verifiedResume = {
        ...verified,
        effectiveParams,
      };
    }

    // 6. 过载与容量守卫（ADR-0061 / 工单 06）：必须在配额预留之前拒绝
    if (input.conversationId) {
      const activeRun = runRegistry.getActiveByConversation(input.conversationId);
      if (activeRun) {
        throw new AgentAdmissionConflictError(activeRun.userId === userId ? activeRun.runId : undefined);
      }
    }
    if (!runRegistry.hasCapacity()) {
      throw new AgentAdmissionOverloadedError();
    }
    if (!runRegistry.hasUserCapacity(userId)) {
      throw new AgentAdmissionOverloadedError(
        '同时进行的智能体任务已达上限（最多 3 个），请等待任一任务完成后再试',
        'AGENT_USER_CONCURRENCY_LIMIT'
      );
    }

    return { budget, scope, verifiedResume };
  } catch (error) {
    // 准入失败：运行时连接在本层释放，不泄漏
    await scope.release();
    throw error;
  }
}

/**
 * 活跃运行冲突（ADR-0061）：同会话已有活跃任务时拒绝本次 Agent 请求。
 * 携带 runId 时仅在冲突运行属于当前用户时暴露（沿用既有语义）。
 */
export class AgentAdmissionConflictError extends Error {
  /** 冲突运行的 runId（仅属于当前用户时存在） */
  readonly runId?: string;

  constructor(runId?: string) {
    super('当前任务仍在执行，请先停止或等待完成');
    this.name = 'AgentAdmissionConflictError';
    this.runId = runId;
  }
}

/** 过载或并发限流错误码 */
export type AgentOverloadCode = 'AGENT_RUN_OVERLOADED' | 'AGENT_USER_CONCURRENCY_LIMIT';

/** 运行容量已满或单用户并发超限（ADR-0061 / 工单 06） */
export class AgentAdmissionOverloadedError extends Error {
  readonly code: AgentOverloadCode;

  constructor(
    message = '当前任务过多，请稍后再试',
    code: AgentOverloadCode = 'AGENT_RUN_OVERLOADED'
  ) {
    super(message);
    this.name = 'AgentAdmissionOverloadedError';
    this.code = code;
  }
}

/** 显式 @ 点名的工具未在当前用户运行时注册表中挂载（停用/删除/未入白名单） */
export class AgentMentionedToolUnavailableError extends Error {
  readonly missingTools: string[];

  constructor(missingTools: string[]) {
    super('所点名的工具当前未启用或不可用，请前往「我的工具」确认启用状态后重试');
    this.name = 'AgentMentionedToolUnavailableError';
    this.missingTools = missingTools;
  }
}

/** 读取一次可用额度并产出快照（读取失败不抛出，由调用方沿用既有降级） */
async function readQuotaSnapshot(userId: string, errorId: string): Promise<AgentQuotaSnapshot> {
  try {
    const availableQuota = await getAvailableQuota(userId);
    return { availableQuota, readFailed: false };
  } catch (error) {
    console.warn('[chat] 余额预检读取异常', {
      errorId,
      userId,
      error,
    });
    return {
      availableQuota: undefined,
      readFailed: true,
      readErrorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

/** 步数预算换算：快照读取失败时按满配尝试预留 */
function resolveStepBudget(
  snapshot: AgentQuotaSnapshot,
  billingMessages: Array<{ content?: string }>,
  capabilityPack: CapabilityPack | undefined,
  context: { errorId: string; userId: string; maxStepsOverride?: number }
): AgentStepBudget {
  const budgetMaxSteps = context.maxStepsOverride ?? capabilityPack?.maxSteps;
  if (snapshot.readFailed || snapshot.availableQuota === undefined) {
    console.warn('[chat] 余额预检异常，按满配步数尝试预留', {
      errorId: context.errorId,
      userId: context.userId,
      error: snapshot.readErrorMessage ?? '余额预检读取失败',
    });
    return fullAgentStepBudget(budgetMaxSteps);
  }
  return resolveAgentStepBudget(
    snapshot.availableQuota,
    estimateTextTokens(billingMessages),
    budgetMaxSteps
  );
}
