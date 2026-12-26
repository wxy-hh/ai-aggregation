import { describe, it, expect } from 'vitest';
import type { AgentPlan, Artifact, PlanStep } from '@repo/shared';
import {
  RESEARCH_FOLLOW_UP_COMPOSING_NOTE,
  collectEvidenceGapStepTitles,
  hasResearchEvidenceGap,
  resolveResearchFollowUpArtifactTarget,
  buildResearchFollowUpPrompt,
} from './research-follow-up';

function step(overrides: Partial<PlanStep> = {}): PlanStep {
  return {
    id: 'step-1',
    title: '检索主题背景',
    status: 'completed',
    ...overrides,
  };
}

function planOf(steps: PlanStep[]): AgentPlan {
  return { id: 'plan-1', title: '深度调研', steps };
}

function artifactOf(overrides: Partial<Artifact> = {}): Artifact {
  return {
    id: 'art-1',
    type: 'markdown',
    title: '行业深度研报',
    content: '# 行业深度研报\n\n## 背景现状\n\n旧正文背景。\n\n## 交叉验证\n\n旧正文验证。',
    status: 'complete',
    createdAt: 1000,
    ...overrides,
  } as Artifact;
}

const baseCtx = {
  isAgentMode: true,
  isLastAssistant: true,
  isStreaming: false,
  isLoading: false,
};

describe('research-follow-up 证据缺口与补查目标纯函数（ADR-0104）', () => {
  it('导出补查撰写态固定旁白常量且为非空中文文案', () => {
    expect(RESEARCH_FOLLOW_UP_COMPOSING_NOTE).toBe('补查检索完成，正在撰写更新后的报告');
  });

  describe('hasResearchEvidenceGap / collectEvidenceGapStepTitles', () => {
    it('正态：非末步检索步 skipped（信息已充分未执行检索）命中缺口并返回该环节标题', () => {
      const msg = {
        role: 'assistant' as const,
        plan: planOf([
          step({ id: 's1', title: '背景检索', status: 'completed', summary: '已完成：搜索' }),
          step({ id: 's2', title: '交叉验证', status: 'skipped', summary: '信息已充分，本阶段未执行检索' }),
          step({ id: 's3', title: '撰写报告', status: 'completed', summary: '任务交付完成' }),
        ]),
      };
      expect(hasResearchEvidenceGap(msg, baseCtx)).toBe(true);
      expect(collectEvidenceGapStepTitles(msg.plan)).toEqual(['交叉验证']);
    });

    it('正态：非末步 failed、预算未继续补充检索、末步部分检索因上限未执行、stopped/failed 分别命中', () => {
      const failedStep = planOf([
        step({ id: 's1', status: 'failed', summary: '执行异常终止' }),
        step({ id: 's2', status: 'completed', summary: '任务交付完成' }),
      ]);
      expect(hasResearchEvidenceGap({ role: 'assistant', plan: failedStep }, baseCtx)).toBe(true);
      expect(collectEvidenceGapStepTitles(failedStep)).toEqual(['检索主题背景']);

      const budgetMid = planOf([
        step({ id: 's1', status: 'completed', summary: '已完成：搜索（检索预算已达上限，未继续补充检索）' }),
        step({ id: 's2', status: 'completed', summary: '任务交付完成' }),
      ]);
      expect(hasResearchEvidenceGap({ role: 'assistant', plan: budgetMid }, baseCtx)).toBe(true);
      expect(collectEvidenceGapStepTitles(budgetMid)).toEqual(['检索主题背景']);

      // 末步 summary 含「部分检索因」，即使前序全 completed 也命中
      const budgetLast = planOf([
        step({ id: 's1', status: 'completed', summary: '已完成阶段检索' }),
        step({ id: 's2', status: 'completed', summary: '已基于已收集资料完成报告交付（部分检索因达到上限未执行）' }),
      ]);
      expect(hasResearchEvidenceGap({ role: 'assistant', plan: budgetLast }, baseCtx)).toBe(true);
      expect(collectEvidenceGapStepTitles(budgetLast)).toEqual([]);

      // 时间预算变体
      const timeLast = planOf([
        step({ id: 's1', status: 'completed', summary: '已完成阶段检索' }),
        step({ id: 's2', status: 'completed', summary: '已基于已收集资料完成报告交付（部分检索因执行时间已达上限未执行）' }),
      ]);
      expect(hasResearchEvidenceGap({ role: 'assistant', plan: timeLast }, baseCtx)).toBe(true);

      expect(
        hasResearchEvidenceGap(
          { role: 'assistant', stopped: true, plan: planOf([step(), step({ id: 's2' })]) },
          baseCtx
        )
      ).toBe(true);
      expect(
        hasResearchEvidenceGap(
          { role: 'assistant', failed: true, plan: planOf([step(), step({ id: 's2' })]) },
          baseCtx
        )
      ).toBe(true);
    });

    it('正态：其他真实跳过文案（前序检索已收敛/检索预算已达上限，未执行/执行时间已达上限，未执行）命中，提前交付略过不命中', () => {
      for (const summary of [
        '前序检索已收敛，本阶段未执行',
        '检索预算已达上限，未执行',
        '执行时间已达上限，未执行',
      ]) {
        const p = planOf([
          step({ id: 's1', status: 'skipped', summary }),
          step({ id: 's2', status: 'completed' }),
        ]);
        expect(hasResearchEvidenceGap({ role: 'assistant', plan: p }, baseCtx)).toBe(true);
      }

      const earlyDelivery = planOf([
        step({ id: 's1', status: 'completed', summary: '信息已充分，直接进入最终交付' }),
        step({ id: 's2', status: 'skipped', summary: '提前交付，步骤已略过' }),
        step({ id: 's3', status: 'completed', summary: '任务交付完成' }),
      ]);
      expect(hasResearchEvidenceGap({ role: 'assistant', plan: earlyDelivery }, baseCtx)).toBe(false);
      expect(collectEvidenceGapStepTitles(earlyDelivery)).toEqual([]);
    });

    it('反态：全绿完整报告、仅「部分完成」但已完成的步骤、plan 为空或不足 2 步均不命中', () => {
      const allGreen = planOf([
        step({ id: 's1', status: 'completed', summary: '已完成：搜索' }),
        step({ id: 's2', status: 'completed', summary: '部分完成（1 项成功，2 项未执行（单轮上限））：搜索' }),
        step({ id: 's3', status: 'completed', summary: '任务交付完成' }),
      ]);
      expect(hasResearchEvidenceGap({ role: 'assistant', plan: allGreen }, baseCtx)).toBe(false);

      expect(hasResearchEvidenceGap({ role: 'assistant' }, baseCtx)).toBe(false);
      expect(
        hasResearchEvidenceGap({ role: 'assistant', plan: planOf([step()]) }, baseCtx)
      ).toBe(false);
    });

    it('反态：非最后一条助手消息、用户消息、流式中、全局加载中、非 Agent 模式均不命中', () => {
      const gapMsg = {
        role: 'assistant' as const,
        plan: planOf([
          step({ id: 's1', status: 'skipped', summary: '信息已充分，本阶段未执行检索' }),
          step({ id: 's2', status: 'completed' }),
        ]),
      };
      expect(hasResearchEvidenceGap(gapMsg, { ...baseCtx, isLastAssistant: false })).toBe(false);
      expect(hasResearchEvidenceGap({ ...gapMsg, role: 'user' }, baseCtx)).toBe(false);
      expect(hasResearchEvidenceGap(gapMsg, { ...baseCtx, isStreaming: true })).toBe(false);
      expect(hasResearchEvidenceGap(gapMsg, { ...baseCtx, isLoading: true })).toBe(false);
      expect(hasResearchEvidenceGap(gapMsg, { ...baseCtx, isAgentMode: false })).toBe(false);
    });
  });

  describe('resolveResearchFollowUpArtifactTarget', () => {
    it('精确按 message.artifactIds 匹配原报告，不回退到产物池最后一个产物', () => {
      const reportA = artifactOf({ id: 'art-a', title: '报告A' });
      const laterDocB = artifactOf({ id: 'art-b', title: '后来的宣传文案' });
      // 产物池最后一个是 B，但 sourceMessage 只关联了 A
      const res = resolveResearchFollowUpArtifactTarget(
        { artifactIds: ['art-a'] },
        [reportA, laterDocB]
      );
      expect(res.canPatchInPlace).toBe(true);
      expect(res.targetArtifact?.id).toBe('art-a');
      expect(res.context?.workspaceOpen).toBe(true);
      expect(res.context?.focus?.id).toBe('art-a');
      expect(res.context?.focus?.content).toBe(reportA.content);
      expect(res.context?.directory).toEqual([{ id: 'art-a', type: 'markdown', title: '报告A' }]);
      expect(res.context?.focus?.outline).toContain('## 交叉验证');
    });

    it('多个 artifactIds 命中时取最后一个命中的完成态非图片产物；草稿、图片或池内不存在的 id 忽略', () => {
      const a1 = artifactOf({ id: 'a1', title: '初版' });
      const a2 = artifactOf({ id: 'a2', title: '修订版' });
      const img = artifactOf({ id: 'img1', type: 'image', title: '配图', content: '' });
      const draft = artifactOf({ id: 'draft1', status: 'streaming' });
      const res = resolveResearchFollowUpArtifactTarget(
        { artifactIds: ['a1', 'a2', 'img1', 'draft1', 'missing'] },
        [a1, a2, img, draft]
      );
      expect(res.canPatchInPlace).toBe(true);
      expect(res.targetArtifact?.id).toBe('a2');
    });

    it('反态：artifactIds 为空、未命中产物池、或聚焦 id 失效时不回退到其他文档，canPatchInPlace=false', () => {
      const other = artifactOf({ id: 'other' });
      const emptyIds = resolveResearchFollowUpArtifactTarget({}, [other]);
      expect(emptyIds.canPatchInPlace).toBe(false);
      expect(emptyIds.targetArtifact).toBeUndefined();
      expect(emptyIds.context).toBeUndefined();

      const notInPool = resolveResearchFollowUpArtifactTarget({ artifactIds: ['gone'] }, [other]);
      expect(notInPool.canPatchInPlace).toBe(false);
      expect(notInPool.targetArtifact).toBeUndefined();
      expect(notInPool.context).toBeUndefined();
    });

    it('篇幅超限判定：带标题 Markdown >30,000 字不可原位补丁（context 仍传 focus 供服务端按超限提示新建），无标题 >6,000 字不可原位补丁', () => {
      const hugeMd = artifactOf({ id: 'huge-md', content: `# 标题\n\n${'字'.repeat(30_001)}` });
      const resHuge = resolveResearchFollowUpArtifactTarget({ artifactIds: ['huge-md'] }, [hugeMd]);
      expect(resHuge.targetArtifact?.id).toBe('huge-md');
      expect(resHuge.canPatchInPlace).toBe(false);
      expect(resHuge.context?.workspaceOpen).toBe(true);

      const noHeadingHuge = artifactOf({ id: 'nh', content: '纯段落无标题'.repeat(1_000) });
      // 7000 字且无标题 -> 超 6000
      const longPlain = artifactOf({ id: 'lp', content: '段'.repeat(7_000) });
      void noHeadingHuge;
      const resPlain = resolveResearchFollowUpArtifactTarget({ artifactIds: ['lp'] }, [longPlain]);
      expect(resPlain.canPatchInPlace).toBe(false);

      const okMd = artifactOf({ id: 'ok', content: `## 一、背景\n\n${'字'.repeat(29_990)}` });
      expect(resolveResearchFollowUpArtifactTarget({ artifactIds: ['ok'] }, [okMd]).canPatchInPlace).toBe(true);
    });
  });

  describe('buildResearchFollowUpPrompt', () => {
    it('生成干净自然语言用户补查请求，不含任何隐藏机器前缀', () => {
      const text = buildResearchFollowUpPrompt(['交叉验证价格数据', '补充竞品趋势'], false);
      expect(text).toContain('交叉验证价格数据');
      expect(text).toContain('补充竞品趋势');
      expect(text.startsWith('请根据已调整的计划继续执行')).toBe(false);
      expect(text).toContain('补充未完成的检索');
    });
  });
});
