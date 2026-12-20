/**
 * 飞书订阅式定时简报契约、东八区排期算法与自然语言指令解析 (PRD-06 场景 4 / ADR-0095)
 *
 * 严禁引入任何 Node 内置模块，供 Worker 与前后端共享调用。
 */

import { z } from 'zod';

/** 单用户有效订阅数量上限（克制边界） */
export const CHANNEL_SUBSCRIPTION_MAX_PER_USER = 5 as const;

/** 连续失败触发自动暂停的阈值 */
export const CHANNEL_SUBSCRIPTION_AUTO_PAUSE_FAILURES = 3 as const;

/** 默认调度时区（固定东八区，与服务器运维口径一致） */
export const CHANNEL_SUBSCRIPTION_DEFAULT_TIMEZONE = 'Asia/Shanghai' as const;

const CHANNEL_SUBSCRIPTION_FREQUENCIES = ['daily', 'weekdays', 'weekly'] as const;
export type ChannelSubscriptionFrequency = (typeof CHANNEL_SUBSCRIPTION_FREQUENCIES)[number];

const CHANNEL_SUBSCRIPTION_STATUSES = ['active', 'paused'] as const;
export type ChannelSubscriptionStatus = (typeof CHANNEL_SUBSCRIPTION_STATUSES)[number];

export type ChannelSubscriptionLastRunStatus =
  | 'success'
  | 'partial'
  | 'approval_pending'
  | 'failed';

export type ChannelSubscriptionFeedbackAction = 'helpful' | 'noise' | 'pause';

/** 飞书简报卡片回调按钮载荷（`card.action.trigger`） */
export interface FeishuBriefingCardCallbackValue {
  v: 1;
  kind: 'briefing';
  action: ChannelSubscriptionFeedbackAction;
  subscriptionId: string;
}

/** 订阅视图 DTO（Web `/channels` 与飞书列表卡共用） */
export interface ChannelSubscriptionSummary {
  id: string;
  channelType: 'feishu';
  title: string;
  prompt: string;
  frequency: ChannelSubscriptionFrequency;
  dayOfWeek: number | null;
  hour: number;
  minute: number;
  timezone: string;
  scheduleLabel: string;
  status: ChannelSubscriptionStatus;
  pauseReason: string | null;
  consecutiveFailures: number;
  helpfulCount: number;
  noiseCount: number;
  lastRunAt: string | null;
  lastRunStatus: ChannelSubscriptionLastRunStatus | null;
  lastError: string | null;
  nextRunAt: string;
  createdAt: string;
  updatedAt: string;
}

export type ParsedSubscriptionCommand =
  | { kind: 'list' }
  | {
      kind: 'create';
      title: string;
      prompt: string;
      frequency: ChannelSubscriptionFrequency;
      dayOfWeek: number | null;
      hour: number;
      minute: number;
    }
  | { kind: 'rejected_frequency'; reason: string }
  | {
      kind: 'pause' | 'resume' | 'delete' | 'run_now';
      targetQuery: string;
      targetIndex: number | null;
    };

const WEEKDAY_CN_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const WEEKDAY_CHAR_TO_NUM: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 格式化订阅周期人类可读标签（如「每天 09:00」「每周五 17:00」） */
export function formatSubscriptionScheduleLabel(input: {
  frequency: ChannelSubscriptionFrequency;
  dayOfWeek?: number | null;
  hour: number;
  minute: number;
}): string {
  const hh = String(Math.min(23, Math.max(0, Math.floor(input.hour)))).padStart(2, '0');
  const mm = String(Math.min(59, Math.max(0, Math.floor(input.minute)))).padStart(2, '0');
  const timeStr = `${hh}:${mm}`;

  if (input.frequency === 'daily') {
    return `每天 ${timeStr}`;
  }
  if (input.frequency === 'weekdays') {
    return `每个工作日 ${timeStr}`;
  }
  const dow =
    typeof input.dayOfWeek === 'number' && input.dayOfWeek >= 0 && input.dayOfWeek <= 6
      ? input.dayOfWeek
      : 5;
  return `每${WEEKDAY_CN_LABELS[dow]} ${timeStr}`;
}

/**
 * 基于东八区（UTC+8）计算严格晚于 `fromDate` 的下一次触发 UTC 时间：
 * - `daily`：每日指定时刻；
 * - `weekdays`：跳过周六/周日，仅在周一～周五触发；
 * - `weekly`：在指定 `dayOfWeek`（缺省周五=5）触发。
 */
export function computeNextSubscriptionRunAt(
  schedule: {
    frequency: ChannelSubscriptionFrequency;
    dayOfWeek?: number | null;
    hour: number;
    minute: number;
    timezone?: string;
  },
  fromDate: Date = new Date()
): Date {
  const safeHour = Math.min(23, Math.max(0, Math.floor(schedule.hour)));
  const safeMinute = Math.min(59, Math.max(0, Math.floor(schedule.minute)));
  const targetDow =
    typeof schedule.dayOfWeek === 'number' && schedule.dayOfWeek >= 0 && schedule.dayOfWeek <= 6
      ? schedule.dayOfWeek
      : 5;

  const shNow = new Date(fromDate.getTime() + SHANGHAI_OFFSET_MS);
  const baseYear = shNow.getUTCFullYear();
  const baseMonth = shNow.getUTCMonth();
  const baseDay = shNow.getUTCDate();

  for (let offsetDays = 0; offsetDays <= 14; offsetDays += 1) {
    const candidateUtcMs =
      Date.UTC(baseYear, baseMonth, baseDay + offsetDays, safeHour, safeMinute, 0, 0) -
      SHANGHAI_OFFSET_MS;
    if (candidateUtcMs <= fromDate.getTime()) {
      continue;
    }
    const candidateShDow = new Date(candidateUtcMs + SHANGHAI_OFFSET_MS).getUTCDay();
    if (schedule.frequency === 'weekdays' && (candidateShDow === 0 || candidateShDow === 6)) {
      continue;
    }
    if (schedule.frequency === 'weekly' && candidateShDow !== targetDow) {
      continue;
    }
    return new Date(candidateUtcMs);
  }

  return new Date(fromDate.getTime() + DAY_MS);
}

/** 从管理指令文本抽取序号（如「第2个」「#1」）与检索词 */
function extractTargetRef(rawTarget: string): { targetQuery: string; targetIndex: number | null } {
  const trimmed = rawTarget.trim().replace(/[《》「」"'`。.!！?？]/gu, '').trim();
  const indexMatch = trimmed.match(/^(?:第\s*(\d+)\s*[个条份项]?|#(\d+))$/u);
  if (indexMatch) {
    const num = Number.parseInt(indexMatch[1] || indexMatch[2] || '', 10);
    if (Number.isInteger(num) && num >= 1 && num <= CHANNEL_SUBSCRIPTION_MAX_PER_USER) {
      return { targetQuery: trimmed, targetIndex: num };
    }
  }
  return { targetQuery: trimmed, targetIndex: null };
}

/** 从自然语言时间表达解析 (hour, minute)，无匹配返回默认 09:00 */
function parseClockTimeFromText(text: string): {
  hour: number;
  minute: number;
  matchedSpan: string | null;
} {
  const colonMatch = text.match(
    /(?:(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|今晚|每晚)\s*)?(\d{1,2})\s*[:：]\s*(\d{2})/u
  );
  if (colonMatch) {
    let hour = Number.parseInt(colonMatch[2]!, 10);
    const minute = Number.parseInt(colonMatch[3]!, 10);
    const period = colonMatch[1];
    if (
      period &&
      (period === '下午' || period === '傍晚' || period === '晚上' || period === '今晚' || period === '每晚') &&
      hour >= 1 &&
      hour <= 11
    ) {
      hour += 12;
    } else if (period === '中午' && hour >= 1 && hour <= 10) {
      hour += 12;
    }
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return { hour, minute, matchedSpan: colonMatch[0] };
    }
  }

  const cnMatch = text.match(
    /(?:(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上)\s*)?(\d{1,2})\s*[点时]\s*(?:(半)|(\d{1,2})\s*分?)?/u
  );
  if (cnMatch) {
    let hour = Number.parseInt(cnMatch[2]!, 10);
    const minute = cnMatch[3] ? 30 : cnMatch[4] ? Number.parseInt(cnMatch[4], 10) : 0;
    const period = cnMatch[1];
    if (
      period &&
      (period === '下午' || period === '傍晚' || period === '晚上') &&
      hour >= 1 &&
      hour <= 11
    ) {
      hour += 12;
    } else if (period === '中午' && hour >= 1 && hour <= 10) {
      hour += 12;
    }
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return { hour, minute, matchedSpan: cnMatch[0] };
    }
  }

  return { hour: 9, minute: 0, matchedSpan: null };
}

/** 从简报指令正文提炼简短订阅标题（≤ 24 字） */
export function deriveSubscriptionTitle(prompt: string): string {
  const cleaned = prompt
    .replace(/^(?:帮我|请帮我|请|麻烦|定时|订阅|给我|推送给我?)\s*/gu, '')
    .replace(/(?:并推给我|发给我|推送给我|发到飞书|推给我)[。.!！]*$/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '飞书定时简报';
  return cleaned.length > 24 ? `${cleaned.slice(0, 23)}…` : cleaned;
}

/**
 * 解析飞书聊天流自然语言订阅管理与创建指令：
 * - 严格防止误拦截普通对话（如「帮我写个周报」「帮我写个明天请假半天的邮件」返回 null）；
 * - 显式拦截每小时/每分钟等超出「最小每天 1 次」的请求。
 */
export function parseNaturalSubscriptionCommand(rawText: string): ParsedSubscriptionCommand | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const noTailPunct = trimmed.replace(/[。.!！?？\s]+$/gu, '');

  // 1. 列表查询速查指令
  if (/^(?:我的订阅|查看订阅|订阅列表|定时订阅|定时简报|定时任务列表|简报列表)$/u.test(noTailPunct)) {
    return { kind: 'list' };
  }

  // 2. 暂停 / 恢复 / 删除 / 立即试跑（显式以订阅/定时任务作宾语）
  const pauseMatch = noTailPunct.match(
    /^(?:暂停|停止|关闭|停用)(?:定时)?(?:简报|订阅|定时任务)[:：\s]*(.*)$/u
  );
  if (pauseMatch) {
    const ref = extractTargetRef(pauseMatch[1] ?? '');
    return { kind: 'pause', ...ref };
  }

  const resumeMatch = noTailPunct.match(
    /^(?:恢复|开启|启用|重新开启)(?:定时)?(?:简报|订阅|定时任务)[:：\s]*(.*)$/u
  );
  if (resumeMatch) {
    const ref = extractTargetRef(resumeMatch[1] ?? '');
    return { kind: 'resume', ...ref };
  }

  const deleteMatch = noTailPunct.match(
    /^(?:删除|删掉|移除|取消)(?:定时)?(?:简报|订阅|定时任务)[:：\s]*(.*)$/u
  );
  if (deleteMatch) {
    const ref = extractTargetRef(deleteMatch[1] ?? '');
    return { kind: 'delete', ...ref };
  }

  const runNowMatch = noTailPunct.match(
    /^(?:立即执行|立即运行|立即试跑|马上执行|试跑一下|试跑|立即推送)(?:定时)?(?:简报|订阅|定时任务)[:：\s]*(.*)$/u
  );
  if (runNowMatch) {
    const ref = extractTargetRef(runNowMatch[1] ?? '');
    return { kind: 'run_now', ...ref };
  }

  // 3. 高频周期超限拦截（分钟 / 小时级 + 定时/订阅/简报/推送意图）
  const tooFrequentRe = /(?:每\s*(?:\d+\s*)?(?:分钟|小时|秒)|每隔\s*\d*\s*(?:分钟|小时|秒)|每半小时)/u;
  const subscriptionContextRe =
    /(?:订阅|定时|简报|汇总|总结|周报|日报|推送|推给我|发给我|追踪|提醒)/u;
  if (tooFrequentRe.test(trimmed) && subscriptionContextRe.test(trimmed)) {
    return {
      kind: 'rejected_frequency',
      reason: '为避免过度打扰与额度浪费，定时简报最小支持周期为「每天 1 次」，暂不支持按小时或分钟级推送。',
    };
  }

  // 4. 创建定时简报：必须出现显式周期词，避免普通写作/请假邮件被误抢路由
  let frequency: ChannelSubscriptionFrequency | null = null;
  let dayOfWeek: number | null = null;
  let freqSpan = '';

  const weeklyMatch = trimmed.match(/每(?:个)?(?:周|星期)([一二三四五六日天])/u);
  const weekdayMatch = trimmed.match(/(?:每个?工作日|工作日每天|每周一[到至-]周五)/u);
  const dailyMatch = trimmed.match(/(?:每天|每日)/u);

  if (weeklyMatch) {
    frequency = 'weekly';
    dayOfWeek = WEEKDAY_CHAR_TO_NUM[weeklyMatch[1]!] ?? 5;
    freqSpan = weeklyMatch[0];
  } else if (weekdayMatch) {
    frequency = 'weekdays';
    dayOfWeek = null;
    freqSpan = weekdayMatch[0];
  } else if (dailyMatch) {
    frequency = 'daily';
    dayOfWeek = null;
    freqSpan = dailyMatch[0];
  }

  if (!frequency) {
    return null;
  }

  const clock = parseClockTimeFromText(trimmed);
  let taskPrompt = trimmed.replace(freqSpan, ' ');
  if (clock.matchedSpan) {
    taskPrompt = taskPrompt.replace(clock.matchedSpan, ' ');
  }
  taskPrompt = taskPrompt
    .replace(/^(?:请|帮我|麻烦|订阅|定时|给我|设置(?:一个)?定时(?:任务|简报)?[：:]?)\s*/gu, '')
    .replace(/^[，,、\s]+/u, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (taskPrompt.length < 3) {
    return null;
  }

  return {
    kind: 'create',
    title: deriveSubscriptionTitle(taskPrompt),
    prompt: taskPrompt,
    frequency,
    dayOfWeek,
    hour: clock.hour,
    minute: clock.minute,
  };
}

/** 新增定时订阅接口校验契约（支持自然语言一句话或结构化表单二选一） */
export const createChannelSubscriptionSchema = z
  .object({
    naturalText: z.string().trim().min(2).max(500).optional(),
    title: z.string().trim().min(1, '请填写简报标题').max(60, '标题不超过 60 字').optional(),
    prompt: z.string().trim().min(3, '请填写简报执行指令').max(800, '指令不超过 800 字').optional(),
    frequency: z.enum(CHANNEL_SUBSCRIPTION_FREQUENCIES).optional(),
    dayOfWeek: z.number().int().min(0).max(6).nullable().optional(),
    hour: z.number().int().min(0).max(23).optional(),
    minute: z.number().int().min(0).max(59).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.naturalText) {
      if (!data.prompt) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['prompt'],
          message: '请填写简报内容指令或直接输入自然语言订阅描述',
        });
      }
      if (!data.frequency) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['frequency'],
          message: '请选择推送频率（每天 / 每个工作日 / 每周）',
        });
      }
    }
  });

export type CreateChannelSubscriptionInput = z.infer<typeof createChannelSubscriptionSchema>;

/** 更新定时订阅接口校验契约 */
export const updateChannelSubscriptionSchema = z
  .object({
    title: z.string().trim().min(1, '标题不能为空').max(60, '标题不超过 60 字').optional(),
    prompt: z.string().trim().min(3, '指令至少 3 个字符').max(800, '指令不超过 800 字').optional(),
    frequency: z.enum(CHANNEL_SUBSCRIPTION_FREQUENCIES).optional(),
    dayOfWeek: z.number().int().min(0).max(6).nullable().optional(),
    hour: z.number().int().min(0).max(23).optional(),
    minute: z.number().int().min(0).max(59).optional(),
    status: z.enum(CHANNEL_SUBSCRIPTION_STATUSES).optional(),
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.prompt !== undefined ||
      data.frequency !== undefined ||
      data.dayOfWeek !== undefined ||
      data.hour !== undefined ||
      data.minute !== undefined ||
      data.status !== undefined,
    { message: '请至少提供一个要修改的字段' }
  );

export type UpdateChannelSubscriptionInput = z.infer<typeof updateChannelSubscriptionSchema>;
