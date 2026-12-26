import { describe, it, expect } from 'vitest';
import {
  CAPABILITY_PACKS,
  getCapabilityPack,
  getCapabilityPackBudgetBadge,
  isCapabilityPackKey,
  type CapabilityPack,
} from '../capability-pack';

describe('CapabilityPack 配置中心 (ADR-0014 / 工单 01)', () => {
  it('应包含 deep-research、visual-report 与 knowledge-qa 三大内置能力包', () => {
    const keys = CAPABILITY_PACKS.map((pack) => pack.key);
    expect(keys).toContain('deep-research');
    expect(keys).toContain('visual-report');
    expect(keys).toContain('knowledge-qa');
  });

  describe('deep-research (深度调研)', () => {
    it('应严格限制工具白名单为 web_search 与 web_fetch，步数上限为 8 步', () => {
      const pack = getCapabilityPack('deep-research');
      expect(pack).toBeDefined();
      expect(pack?.key).toBe('deep-research');
      expect(pack?.name).toBe('深度调研');
      expect(pack?.maxSteps).toBe(8);
      expect(pack?.toolWhitelist).toEqual(['web_search', 'web_fetch']);
      // 绝不出图：不得包含 image_generate
      expect(pack?.toolWhitelist).not.toContain('image_generate');
      // 必须包含专属系统提示词与提示模板
      expect(pack?.systemPrompt).toContain('深度调研');
      expect(pack?.promptTemplate.length).toBeGreaterThan(10);
    });

    it('入口描述与徽标按「最多 4 个研究环节」口径展示，不再外露「8 步上限」（ADR-0103）', () => {
      const research = getCapabilityPack('deep-research');
      const visual = getCapabilityPack('visual-report');
      const knowledge = getCapabilityPack('knowledge-qa');

      expect(getCapabilityPackBudgetBadge(research!)).toBe('最多 4 个研究环节');
      expect(research!.description).toContain('最多 4 个研究环节');
      expect(research!.description).not.toContain('8 步');
      // 反态：其他能力包保留 5 步上限
      expect(getCapabilityPackBudgetBadge(visual!)).toBe('5 步上限');
      expect(getCapabilityPackBudgetBadge(knowledge!)).toBe('5 步上限');
      // maxSteps 保留为后端配额预留基准 8
      expect(research!.maxSteps).toBe(8);
    });
  });

  describe('visual-report (图文报告)', () => {
    it('应限制工具白名单为 image_generate 与 web_search，步数上限为 5 步', () => {
      const pack = getCapabilityPack('visual-report');
      expect(pack).toBeDefined();
      expect(pack?.key).toBe('visual-report');
      expect(pack?.name).toBe('图文报告');
      expect(pack?.maxSteps).toBe(5);
      expect(pack?.toolWhitelist).toEqual(['image_generate', 'web_search']);
      expect(pack?.systemPrompt).toContain('图文');
      expect(pack?.promptTemplate.length).toBeGreaterThan(10);
    });
  });

  describe('knowledge-qa (知识库问答)', () => {
    it('应限制工具白名单为 knowledge_search、web_search 与 web_fetch，步数上限为 5 步', () => {
      const pack = getCapabilityPack('knowledge-qa');
      expect(pack).toBeDefined();
      expect(pack?.key).toBe('knowledge-qa');
      expect(pack?.name).toBe('知识库问答');
      expect(pack?.maxSteps).toBe(5);
      expect(pack?.toolWhitelist).toEqual(['knowledge_search', 'web_search', 'web_fetch']);
      // 绝不出图：不得包含 image_generate
      expect(pack?.toolWhitelist).not.toContain('image_generate');
      // 必须包含专属系统提示词与提示模板
      expect(pack?.systemPrompt).toContain('知识库');
      expect(pack?.systemPrompt).toContain('[^n]');
      expect(pack?.promptTemplate.length).toBeGreaterThan(10);
    });
  });

  describe('查询与类型守卫', () => {
    it('非合法 key 应返回 undefined，isCapabilityPackKey 正确判断', () => {
      expect(getCapabilityPack('unknown-pack')).toBeUndefined();
      expect(getCapabilityPack('')).toBeUndefined();
      expect(isCapabilityPackKey('deep-research')).toBe(true);
      expect(isCapabilityPackKey('visual-report')).toBe(true);
      expect(isCapabilityPackKey('knowledge-qa')).toBe(true);
      expect(isCapabilityPackKey('general')).toBe(false);
      expect(isCapabilityPackKey('random')).toBe(false);
    });
  });
});
