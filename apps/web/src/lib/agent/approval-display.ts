/**
 * 审批卡片的展示态推导（AGENT-HITL-ACTION / ADR-0041）。
 *
 * 纯函数，供 ApprovalCard 渲染与 chat-store 恢复/失效判断共用。
 * 前端判断只用于展示，最终以服务端校验为准。
 */

import type { ChatStreamToolApproval } from '@repo/shared';
import type { WireMessage } from '@repo/shared';

/** 卡片状态：待确认 / 已确认 / 已拒绝 / 已失效 */
export type ApprovalStatus = 'pending' | 'confirmed' | 'rejected' | 'expired';

/** 飞书工具参数体积硬上限（20 KB UTF-8） */
export const FEISHU_DRAFT_MAX_BYTES = 20 * 1024;

const FEISHU_CLIENT_HOSTS = ['open.feishu.cn', 'open.larksuite.com'] as const;

/** 判断是否飞书群机器人域名（前端同源展示与编辑门控） */
export function isFeishuHostClient(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  if (!normalized) return false;
  return FEISHU_CLIENT_HOSTS.some((h) => normalized === h || normalized.endsWith(`.${h}`));
}

/** 审批执行回执（单卡就地闭环状态机，ADR-0092） */
export interface ApprovalExecutionReceipt {
  state: 'executing' | 'succeeded' | 'failed';
  summary?: string;
  durationMs?: number;
  completedAt?: number;
  argsSummary?: string;
  sentText?: string;
}

/** 已发送后的直发补发记录（B1-Post） */
export interface ApprovalResendRecord {
  id: string;
  status: 'executing' | 'succeeded' | 'failed';
  text: string;
  summary?: string;
  durationMs?: number;
  sentAt: number;
}

/**
 * 提取审批卡收件人可见正文：
 * - 优先解析 `content` 中的 `{ "text": "..." }` JSON 字符串；
 * - 若为飞书域名纯文本模板（`params.text`），返回 `params.text`；
 * - 其余通用参数返回 null，走键值列表展示。
 */
export function extractApprovalPreviewText(
  params: Record<string, unknown>,
  host?: string
): string | null {
  const content = params.content;
  if (typeof content === 'string') {
    try {
      const parsed = JSON.parse(content) as { text?: unknown };
      if (typeof parsed.text === 'string' && parsed.text) return parsed.text;
    } catch {
      // 非 JSON 的 content 回落下方处理
    }
  }
  if (host && isFeishuHostClient(host) && typeof params.text === 'string' && params.text) {
    return params.text;
  }
  return null;
}

/**
 * 判定当前审批是否开放「飞书纯文本就地编辑」（非 MCP + 飞书域名 + 可提取纯文本）。
 */
export function isFeishuEditableApproval(approval: {
  host: string;
  params: Record<string, unknown>;
  serverName?: string;
}): boolean {
  if (approval.serverName) return false;
  if (!isFeishuHostClient(approval.host)) return false;
  return extractApprovalPreviewText(approval.params, approval.host) !== null;
}

/**
 * 把用户就地修改的正文写入本地展示参数（保持载体形态一致，不修改原引用）。
 */
export function applyEditedFeishuParams(
  params: Record<string, unknown>,
  editedText: string
): Record<string, unknown> {
  if (typeof params.content === 'string') {
    return {
      ...params,
      msg_type: typeof params.msg_type === 'string' ? params.msg_type : 'text',
      content: JSON.stringify({ text: editedText }),
    };
  }
  if (typeof params.text === 'string') {
    return {
      ...params,
      text: editedText,
    };
  }
  return {
    ...params,
    msg_type: 'text',
    content: JSON.stringify({ text: editedText }),
  };
}

/**
 * 与服务端 `checkFeishuPayloadByteLimit` 同口径计算草稿序列化后的 UTF-8 字节数。
 */
export function measureFeishuDraftPayloadBytes(
  params: Record<string, unknown>,
  draftText: string
): number {
  const payload = applyEditedFeishuParams(params, draftText);
  return new TextEncoder().encode(JSON.stringify(payload)).length;
}

/** 规范化序列化：对象键排序，保证同一参数无论键序都得到同一串（前后端共享唯一实现） */
export function canonicalizeApprovalParams(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalizeApprovalParams).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalizeApprovalParams(record[k])}`)
    .join(',')}}`;
}

/** 随消息落盘的审批请求（服务端载荷 + 本地状态 + 单卡回执） */
export interface MessageApproval extends ChatStreamToolApproval {
  status: ApprovalStatus;
  /** 单步终态执行回执（就地闭环，不拆第二气泡，ADR-0092） */
  execution?: ApprovalExecutionReceipt;
  /** 已发送后的直发补发记录 */
  resends?: ApprovalResendRecord[];
}

/**
 * 推导卡片实际展示状态：待确认且凭证已过期时按已失效展示。
 * 已确认 / 已拒绝是用户的终态决定，不被时间覆盖。
 */
export function resolveApprovalStatus(approval: MessageApproval, now: number = Date.now()): ApprovalStatus {
  if (approval.status === 'pending' && now > approval.expiresAt) {
    return 'expired';
  }
  return approval.status;
}

interface MessageWithApproval {
  approval?: MessageApproval;
}

/**
 * 把过期或已被新消息取代的待确认卡片置为已失效。
 *
 * - 仅处理 pending：已确认 / 已拒绝是用户终态，不改；
 * - 判断依据：凭证已过期，或该消息之后还有别的消息；
 * - 无变化时原样返回同一数组与同一消息对象，便于调用方用引用比较判断是否需要回写。
 */
export function expireStaleApprovals<T extends MessageWithApproval>(
  messages: T[],
  now: number = Date.now()
): T[] {
  let changed = false;
  const next = messages.map((m, index) => {
    if (m.approval?.status !== 'pending') return m;
    const superseded = index < messages.length - 1;
    if (!superseded && now <= m.approval.expiresAt) return m;
    changed = true;
    return { ...m, approval: { ...m.approval, status: 'expired' as const } };
  });
  return changed ? next : messages;
}

/** 刷新/重连恢复后的中断提示文案 */
const INTERRUPTED_APPROVAL_SUMMARY = '页面刷新前未收到最终结果，请先检查目标群是否已收到消息';

/**
 * 收敛持久化快照中残留的「执行中」审批与补发状态，避免页面刷新后无限停留在加载态。
 * 无任何 executing 残留时原样返回同一数组引用。
 */
export function sanitizeInterruptedApprovals<T extends MessageWithApproval>(messages: T[]): T[] {
  let changed = false;
  const next = messages.map((m) => {
    const approval = m.approval;
    if (!approval) return m;
    const execPending = approval.execution?.state === 'executing';
    const hasPendingResend = Boolean(approval.resends?.some((r) => r.status === 'executing'));
    if (!execPending && !hasPendingResend) return m;
    changed = true;
    return {
      ...m,
      approval: {
        ...approval,
        ...(execPending && approval.execution
          ? {
              execution: {
                ...approval.execution,
                state: 'failed' as const,
                summary: approval.execution.summary || INTERRUPTED_APPROVAL_SUMMARY,
              },
            }
          : {}),
        ...(hasPendingResend && approval.resends
          ? {
              resends: approval.resends.map((r) =>
                r.status === 'executing'
                  ? {
                      ...r,
                      status: 'failed' as const,
                      summary: r.summary || INTERRUPTED_APPROVAL_SUMMARY,
                    }
                  : r
              ),
            }
          : {}),
      },
    };
  });
  return changed ? next : messages;
}

interface PlanLike {
  steps: Array<{ title: string; status: string; summary?: string }>;
}

/**
 * 恢复请求携带的计划已完成检查点：只含已完成步骤，提示模型沿用计划、不重复已完成的工作。
 * 没有已完成步骤时返回 null。输出为窄化线上消息，直接并入请求投影历史（评审 C4）。
 */
export function buildPlanCheckpointMessage(plan: PlanLike | undefined): WireMessage | null {
  if (!plan) return null;
  const done = plan.steps.filter((s) => s.status === 'completed');
  if (done.length === 0) return null;
  const lines = done.map((s, i) => `${i + 1}. ${s.title}${s.summary ? `：${s.summary}` : ''}`);
  return {
    role: 'system',
    content: `此前已完成的计划步骤（沿用该计划，不要重复这些步骤）：\n${lines.join('\n')}`,
  };
}
