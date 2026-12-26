/**
 * 深度调研证据缺口（EvidenceGap）判定与增量补查（IncrementalResearchFollowUp）纯函数（ADR-0104）
 *
 * 严格对齐 plan-progress.ts / agent-runner.ts 真实 summary 文案常量，不凭模糊印象匹配；
 * 原报告产物只按 message.artifactIds 精确匹配，绝不回退到产物池末尾文档。
 */

import type { AgentPlan, Artifact, PlanStep } from '@repo/shared';
import {
  ARTIFACT_MARKDOWN_INJECT_LIMIT,
  ARTIFACT_OTHER_INJECT_LIMIT,
  parseMarkdownHeadings,
} from '@repo/shared';
import type { ArtifactContextRequest } from '@repo/shared';
import type { Message } from '@/types/chat-message';

/** 补查进入无工具收尾步前通过既有 agent_note 下发的固定旁白，驱动前端过程条显示「正在撰写报告…」 */
export const RESEARCH_FOLLOW_UP_COMPOSING_NOTE = '补查检索完成，正在撰写更新后的报告';

/** 主动提前交付导致的跳过不属于证据缺口（模型主动收敛） */
const EARLY_DELIVERY_SUMMARY = '提前交付，步骤已略过';

/** 判断单个步骤本身是否为有证据缺口的环节（仅非末步检索/执行环节参与标题收集） */
function isStepEvidenceGap(step: PlanStep): boolean {
  if (step.status === 'failed') return true;
  if (step.status === 'skipped' && step.summary !== EARLY_DELIVERY_SUMMARY) return true;
  const summary = step.summary || '';
  return summary.includes('未继续补充检索') || summary.includes('部分检索因');
}

/**
 * 收集计划中有证据缺口的非末步环节标题（保持原计划顺序）。
 * 末步交付摘要本身因预算降级触发的缺口不混入检索环节标题。
 */
export function collectEvidenceGapStepTitles(plan: AgentPlan): string[] {
  return plan.steps
    .slice(0, -1)
    .filter(isStepEvidenceGap)
    .map((s) => s.title);
}

export interface ResearchFollowUpContext {
  isAgentMode: boolean;
  isLastAssistant: boolean;
  isStreaming: boolean;
  isLoading: boolean;
}

/**
 * 判断一条助手消息是否展示「补充未完成的检索并更新报告」入口（ADR-0104）。
 * 前置条件：Agent 上下文、当前会话最后一条 assistant 消息、非流式/未在生成、带 ≥2 步计划。
 */
export function hasResearchEvidenceGap(
  message: Pick<Message, 'role' | 'plan' | 'stopped' | 'failed'>,
  context: ResearchFollowUpContext
): boolean {
  if (
    !context.isAgentMode ||
    !context.isLastAssistant ||
    context.isStreaming ||
    context.isLoading
  ) {
    return false;
  }
  if (message.role !== 'assistant') return false;
  const plan = message.plan;
  if (!plan || plan.steps.length < 2) return false;

  if (message.stopped || message.failed) return true;

  const nonLastSteps = plan.steps.slice(0, -1);
  if (nonLastSteps.some(isStepEvidenceGap)) return true;

  // 末步交付降级摘要（如「已基于已收集资料完成报告交付（部分检索因达到上限未执行）」）
  const lastSummary = plan.steps[plan.steps.length - 1]?.summary ?? '';
  return lastSummary.includes('未继续补充检索') || lastSummary.includes('部分检索因');
}

export interface ResearchFollowUpArtifactTarget {
  /** 按 message.artifactIds 精确命中的原报告产物（未命中为 undefined） */
  targetArtifact?: Artifact;
  /** 是否满足原位 SectionPatch 条件（命中且未超服务端全文注入上限） */
  canPatchInPlace: boolean;
  /**
   * 传给服务端 artifactContext 的手工构造上下文：
   * - 强制 workspaceOpen: true（后台注入，不改变用户屏幕工作台开关）；
   * - 未超限时供原位补丁读取全文；超限时服务端会复核为 oversize 并指示新建产物。
   */
  context?: ArtifactContextRequest;
}

export function resolveResearchFollowUpArtifactTarget(
  message: Pick<Message, 'artifactIds'>,
  artifacts: readonly Artifact[]
): ResearchFollowUpArtifactTarget {
  const ids = message.artifactIds ?? [];
  // 逆序取最后一个在产物池命中且为完成态非图片产物的关联项；绝不回退到 artifacts 末尾
  let targetArtifact: Artifact | undefined;
  for (let i = ids.length - 1; i >= 0; i--) {
    const hit = artifacts.find(
      (a) => a.id === ids[i] && a.status === 'complete' && a.type !== 'image'
    );
    if (hit) {
      targetArtifact = hit;
      break;
    }
  }

  if (!targetArtifact) {
    return { canPatchInPlace: false };
  }

  const headings =
    targetArtifact.type === 'markdown' ? parseMarkdownHeadings(targetArtifact.content) : [];
  const limit =
    targetArtifact.type === 'markdown' && headings.length > 0
      ? ARTIFACT_MARKDOWN_INJECT_LIMIT
      : ARTIFACT_OTHER_INJECT_LIMIT;
  const canPatchInPlace = targetArtifact.content.length <= limit;

  const context: ArtifactContextRequest = {
    workspaceOpen: true,
    directory: [{ id: targetArtifact.id, type: targetArtifact.type, title: targetArtifact.title }],
    focus: {
      id: targetArtifact.id,
      type: targetArtifact.type,
      title: targetArtifact.title,
      content: targetArtifact.content,
      ...(headings.length > 0 ? { outline: headings.map((h) => h.line) } : {}),
    },
  };

  return { targetArtifact, canPatchInPlace, context };
}

/**
 * 构造补查的用户可见消息文本：纯自然语言，不含隐藏机器前缀，
 * 缺口详情随消息正文自然进入对话上下文。
 */
export function buildResearchFollowUpPrompt(gapTitles: readonly string[], canPatchInPlace: boolean): string {
  const scope =
    gapTitles.length > 0 ? gapTitles.slice(0, 3).join('；') : '原报告尚未覆盖或论证不足的重点';
  const targetHint = canPatchInPlace
    ? '请在右侧工作台原报告的基础上补充更新对应章节。'
    : '请整合原报告已有信息与本次补充检索成果，生成一份完整的补查更新版报告。';
  return `补充未完成的检索（${scope}）并更新报告。${targetHint}`;
}
