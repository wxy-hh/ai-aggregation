/**
 * Agent 前置规划节点 (Planner Node) (AGENT-PLAN-DAG / ADR-0038)
 *
 * 职责：
 * 在多步智能体循环开始前，前置驱动模型输出结构化阶段检查点（Checkpoints）。
 * 强约束 Token 预算（≤ 512 Tokens），带 6s 快速规划超时与 Zod 校验，
 * 失败时平滑降级（返回 null），由编排器走常规 ReAct 循环。
 */

import { generateText, type ModelMessage } from 'ai';
import { agentPlanSchema, type AgentPlan } from '@repo/shared';

export interface PlannerToolHint {
  name: string;
  description?: string;
}

export interface PlannerOptions {
  model: any;
  messages: ModelMessage[];
  system?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 本次运行允许的常规工具决策轮数，用于约束计划步数上限 */
  maxToolRounds?: number;
  /** 当前会话可用工具清单，避免规划出纯脑内空步或不可执行步骤 */
  availableTools?: PlannerToolHint[];
  /** 阶段语义推进模式下要求的精确计划步数（含末步交付阶段，ADR-0103）；不传时保持原步数区间逻辑 */
  stagePlanCount?: number;
  /** 本次运行全局工具调用预算（供 Planner 分配检索深度，ADR-0103） */
  maxToolCallsTotal?: number;
}

function buildPlannerSystemPrompt(
  maxToolRounds?: number,
  availableTools?: PlannerToolHint[],
  stagePlanCount?: number,
  maxToolCallsTotal?: number
): string {
  const toolNames = availableTools ? availableTools.map((t) => t.name).filter(Boolean) : [];
  const toolsHint =
    toolNames.length > 0
      ? `\n当前可用工具：${toolNames.join('、')}。前序步骤应尽量对应真实需要调用上述工具的检索或素材生成阶段，严禁把“规划章节结构/构思大纲”等纯脑内思考单独拆成执行步骤。`
      : '';

  if (typeof stagePlanCount === 'number' && stagePlanCount >= 2) {
    const researchCount = stagePlanCount - 1;
    const budgetHint =
      typeof maxToolCallsTotal === 'number'
        ? `\n本次全局工具调用预算 ${maxToolCallsTotal} 次、单轮最多 3 次；前 ${researchCount} 个检索阶段每个阶段最多执行 2 轮工具调用，请按不同维度/子课题拆分使各检索阶段互补、避免重复检索。`
        : `\n前 ${researchCount} 个检索阶段每个阶段最多执行 2 轮工具调用，各阶段应聚焦不同维度或子课题。`;
    return `你是一个专业的任务规划专家。你的任务是根据用户的提问与诉求，将任务目标拆解为恰好 ${stagePlanCount} 个清晰、有序、递进的研究环节（Checkpoints）。${toolsHint}${budgetHint}
前 ${researchCount} 个步骤为检索与交叉验证阶段（若用户诉求包含推送、建文档、生图等外部工具动作，将其安排进前 ${researchCount} 个阶段中的某一阶段内完成）；最后 1 个（第 ${stagePlanCount} 个）步骤固定为唯一的“整合信息并输出最终交付内容”纯整合交付步骤，严禁把“撰写正文”与“校对排版/输出说明”拆分成多个步骤。
必须以纯 JSON 格式输出，不要包含任何 markdown 代码块（如 \`\`\`json）或任何额外文字。
JSON 格式要求如下：
{
  "title": "任务全局目标简短描述（15字以内）",
  "steps": [
    { "id": "step-1", "title": "阶段一动作描述", "status": "pending" },
    { "id": "step-2", "title": "阶段二动作描述", "status": "pending" }
  ]
}`;
  }

  const maxPlannedSteps =
    typeof maxToolRounds === 'number' ? Math.max(2, Math.min(5, maxToolRounds + 1)) : 4;
  return `你是一个专业的任务规划专家。你的任务是根据用户的提问与诉求，将任务目标拆解为 2~${maxPlannedSteps} 个清晰、有序、递进的阶段检查点（Checkpoints）。${toolsHint}
最后 1 个步骤固定为唯一的“整合信息并输出最终交付内容”步骤，严禁把“撰写正文”与“校对排版/输出说明”拆分成多个步骤，确保步骤精简且可执行完毕。
必须以纯 JSON 格式输出，不要包含任何 markdown 代码块（如 \`\`\`json）或任何额外文字。
JSON 格式要求如下：
{
  "title": "任务全局目标简短描述（15字以内）",
  "steps": [
    { "id": "step-1", "title": "阶段一动作描述", "status": "pending" },
    { "id": "step-2", "title": "阶段二动作描述", "status": "pending" }
  ]
}`;
}

/** 提取最后一条用户消息的纯文本（供规划触发判断复用） */
function extractLastUserText(messages: ModelMessage[]): string {
  const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user');
  if (!lastUserMessage) return '';
  return typeof lastUserMessage.content === 'string'
    ? lastUserMessage.content.trim()
    : Array.isArray(lastUserMessage.content)
      ? (lastUserMessage.content as { text?: string }[])
          .map((c) => c.text || '')
          .join(' ')
          .trim()
      : '';
}

/** 判断当前输入是否需要触发前置 Planner（排除简短问候与计划干预续跑） */
export function shouldGeneratePlanForInput(messages: ModelMessage[]): boolean {
  const userText = extractLastUserText(messages);
  if (!userText || userText.startsWith('请根据已调整的计划继续执行')) return false;
  if (userText.length < 8 && /^(你好|hi|hello|在吗|您好|哈喽|早上好|晚上好|测试|test)/i.test(userText)) {
    return false;
  }
  return true;
}

const FALLBACK_RESEARCH_TITLES = [
  '检索主题背景、行业现状与核心概念',
  '检索关键数据、核心论点与事实依据',
  '多信源交叉验证，对比差异观点与趋势',
];
const DEFAULT_DELIVERY_TITLE = '整合信息，撰写结构化调研报告';
const MERGED_TITLE_MAX_LENGTH = 40;

/**
 * 深度调研阶段语义推进计划规整纯函数（ADR-0103）：
 * - plan 为 null/空步骤时按 searchStepCount 生成 R 个检索阶段 + 1 个交付阶段的本地兜底计划；
 * - 非目标步数时收敛/补齐为 searchStepCount 个检索阶段 + 原末步标题（或默认交付标题），
 *   输出保证通过 agentPlanSchema（id 唯一、status 为 pending）。
 */
export function normalizeResearchPlanSteps(
  plan: AgentPlan | null,
  searchStepCount: number
): AgentPlan {
  const r = Math.max(1, Math.min(7, searchStepCount));
  const rawSteps = plan?.steps ?? [];
  const rawLastTitle = rawSteps[rawSteps.length - 1]?.title?.trim();
  const deliveryTitle = rawLastTitle || DEFAULT_DELIVERY_TITLE;
  const nonLastTitles = rawSteps.slice(0, -1).map((s) => s.title.trim()).filter(Boolean);

  const researchTitles: string[] = [];
  if (nonLastTitles.length >= r) {
    for (let i = 0; i < r - 1; i++) researchTitles.push(nonLastTitles[i]);
    const merged = nonLastTitles.slice(r - 1).join('；');
    researchTitles.push(
      merged.length > MERGED_TITLE_MAX_LENGTH
        ? `${merged.slice(0, MERGED_TITLE_MAX_LENGTH)}…`
        : merged
    );
  } else {
    for (const title of nonLastTitles) researchTitles.push(title);
    for (const fallback of FALLBACK_RESEARCH_TITLES) {
      if (researchTitles.length >= r) break;
      if (!researchTitles.some((t) => t === fallback || fallback.includes(t))) {
        researchTitles.push(fallback);
      }
    }
    while (researchTitles.length < r) {
      researchTitles.push(`补充检索与交叉验证（角度 ${researchTitles.length + 1}）`);
    }
  }

  const normalized: AgentPlan = {
    id: plan?.id || `plan-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: plan?.title || '深度调研执行计划',
    steps: [
      ...researchTitles.map((title, idx) => ({
        id: `step-${idx + 1}`,
        title,
        status: 'pending' as const,
      })),
      {
        id: `step-${r + 1}`,
        title: deliveryTitle,
        status: 'pending' as const,
      },
    ],
    ...(plan?.createdAt ? { createdAt: plan.createdAt } : { createdAt: Date.now() }),
  };
  return agentPlanSchema.parse(normalized);
}

export async function generateAgentPlan(options: PlannerOptions): Promise<AgentPlan | null> {
  const {
    model,
    messages,
    system,
    signal,
    timeoutMs = 6000,
    maxToolRounds,
    availableTools,
    stagePlanCount,
    maxToolCallsTotal,
  } = options;

  // 提取最后一条用户输入文本；简单问候或计划干预续跑不触发规划（TC03-6 / [P-W4] / [P-M1]）
  const userText = extractLastUserText(messages);
  if (!shouldGeneratePlanForInput(messages)) {
    return null;
  }

  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), timeoutMs);
  const onAbort = () => abortController.abort();
  if (signal) {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const result = await generateText({
      model,
      system: [
        system,
        buildPlannerSystemPrompt(maxToolRounds, availableTools, stagePlanCount, maxToolCallsTotal),
      ]
        .filter(Boolean)
        .join('\n\n'),
      messages: [{ role: 'user', content: `请针对以下用户请求制定阶段执行计划：\n${userText}` }],
      maxOutputTokens: 512,
      abortSignal: abortController.signal,
    });

    const rawText = result.text.trim();
    // 容错处理：清除可能被包裹的 ```json 围栏
    const jsonStr = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const parsed = JSON.parse(jsonStr);
    const planCandidate = {
      id: `plan-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title: parsed.title || '任务执行计划',
      steps: (parsed.steps || []).map((s: { id?: string; title?: string }, idx: number) => ({
        id: s.id || `step-${idx + 1}`,
        title: s.title || `步骤 ${idx + 1}`,
        status: 'pending' as const,
      })),
      createdAt: Date.now(),
    };

    const validated = agentPlanSchema.safeParse(planCandidate);
    if (!validated.success) {
      console.warn('[planner] 规划 Schema 校验未通过，降级处理:', validated.error.message);
      return null;
    }

    return validated.data;
  } catch (err) {
    console.warn('[planner] 规划调用失败或超时，平滑降级为常规循环:', err);
    return null;
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}
