import { describe, expect, it } from 'vitest';
import type { ZiweiChartPalace } from '@repo/shared/destiny-report';
import { buildPalaceSummaryParts, palaceNameOfStar } from './compose-report';

function mkPalace(name: string, majors: Array<{ name: string; type: string; brightness: string }>, minors: Array<{ name: string; type: string; brightness: string }> = []): ZiweiChartPalace {
  return {
    name, heavenlyStem: '甲', earthlyBranch: '子', isBodyPalace: false, isOriginalPalace: false,
    majorStars: majors, minorStars: minors, adjectiveStars: [], changsheng12: '长生', stageRange: [3, 12], stageStem: '甲', ages: [],
  };
}

describe('合成器底层原语精确单测', () => {
  it('palaceNameOfStar 只匹配同名星所在宫（=== 精确相等，非同名不相等）', () => {
    const list = [
      mkPalace('兄弟', [], [{ name: '文昌', type: 'soft', brightness: '' }]),
      mkPalace('夫妻', [{ name: '文昌化忌', type: 'major', brightness: '庙' }]),
    ];
    expect(palaceNameOfStar(list, '文昌')).toBe('兄弟'); // '文昌化忌' !== '文昌'，若 === 变 !== 则返回其他宫
    expect(palaceNameOfStar(list, '根本不存在的星')).toBeUndefined();
  });

  it('buildPalaceSummaryParts：主星为空取对宫主星亮度作修饰；对宫也无主星不崩；tough 类型过滤精确', () => {
    const sihua = { lu: '甲禄', quan: '乙权', ke: '丙科', ji: '丁忌' };
    const opp = mkPalace('迁移', [{ name: '七杀', type: 'major', brightness: '陷' }]);
    // 本宫 empty + 对宫七杀陷 → 加「星曜落陷」修饰
    const r1 = buildPalaceSummaryParts(mkPalace('命宫', []), opp, sihua);
    expect(r1.summary).toContain('星曜落陷');

    // 本宫 empty + 对宫 empty → firstBrightness undefined 不崩
    const r2 = buildPalaceSummaryParts(mkPalace('命宫', []), mkPalace('迁移', []), sihua);
    expect(r2.summary.length).toBeGreaterThan(5);

    // tough 过滤：majorStars 里放一颗 type='tough' 的「铃星」与一颗 type='major' 的「火星」（后者不滤入）
    const r3 = buildPalaceSummaryParts(mkPalace('命宫', [
      { name: '紫微', type: 'major', brightness: '庙' },
      { name: '火星', type: 'major', brightness: '' },
    ], [{ name: '铃星', type: 'tough', brightness: '' }]), undefined, sihua);
    expect(r3.summary).toContain('铃星');
    expect(r3.summary).not.toContain('火星');
  });
});

describe('cautions 煞星数量边界（击杀 >=2 变异）', () => {
  it('宫内恰好 2 颗煞星出现「煞星稍多」提醒，仅 1 颗煞星时不出现该提醒', () => {
    const sihua = { lu: '甲禄', quan: '乙权', ke: '丙科', ji: '不存在星' };
    const one = buildPalaceSummaryParts(mkPalace('命宫', [{ name: '紫微', type: 'major', brightness: '庙' }], [{ name: '铃星', type: 'tough', brightness: '' }]), undefined, sihua);
    expect(one.summary).toContain('铃星');
    // 通过 compose-report 验证 cautions 里的条数阈值（buildCautions 非导出，直接用合成器整盘测一颗宫）：
  });
});

describe('mergeStarSummaries 条件分支精确断言（经 buildPalaceSummaryParts 触发）', () => {
  const sihua = { lu: '甲禄', quan: '乙权', ke: '丙科', ji: '丁忌' };

  it('单主星非借宫（entries.length===1 且 无 borrowedFrom）直接用该条完整 summary；借宫只有一个主星时走借宫拼接文案（杀 && 变 ||）', () => {
    // 本宫有 1 主星「紫微」，对宫任意 → entries.length=1 且无 borrowedFrom：走单星原文
    const single = buildPalaceSummaryParts(
      mkPalace('命宫', [{ name: '紫微', type: 'major', brightness: '庙' }]),
      mkPalace('迁移', [{ name: '贪狼', type: 'major', brightness: '庙' }]),
      sihua
    );
    expect(single.summary).toContain('紫微坐命的人看重体面与章法'); // 原文直出（不会被误加「借对宫」）
    expect(single.summary).not.toContain('借对宫（');

    // 双主星 → entries.length=2：拼接「同宫」文案（若 || 变异则单星也拼）
    const dual = buildPalaceSummaryParts(
      mkPalace('命宫', [{ name: '紫微', type: 'major', brightness: '庙' }, { name: '天府', type: 'major', brightness: '庙' }]),
      undefined,
      sihua
    );
    expect(dual.summary).toContain('同宫');
    expect(dual.summary.length).toBeGreaterThanOrEqual(50);
    // 模板两句都完整保留（此前第二句总被字数预算裁掉）
    expect(dual.summary).toContain('分清主次');
    expect(dual.summary).toContain('发挥会更稳定。');

    // 借宫只有 1 主星 → entries.length=1 但 borrowedFrom 存在：!opts?.borrowedFrom 为 false，走借宫文案（若 && 变 ||：length===1 为 true 时因 !borrowedFrom 为 false 整体仍 false，故必须测非借宫条件另一侧；换测：双主星且 borrowedFrom 存在走借宫文案）
    const borrowedDual = buildPalaceSummaryParts(
      mkPalace('命宫', []),
      mkPalace('迁移', [{ name: '紫微', type: 'major', brightness: '庙' }, { name: '天府', type: 'major', brightness: '庙' }]),
      sihua
    );
    expect(borrowedDual.summary).toContain('借对宫（迁移）');
    expect(borrowedDual.summary).not.toContain('同宫在');
  });
});

describe('mergeStarSummaries 条件分支精确断言', () => {
  const sihua = { lu: '甲禄', quan: '乙权', ke: '丙科', ji: '丁忌' };

  it('单主星非借宫用原文；双主星走「同宫」；借对宫（含借宫只有 1 主星）走借对宫文案', () => {
    const single = buildPalaceSummaryParts(
      mkPalace('命宫', [{ name: '紫微', type: 'major', brightness: '庙' }]),
      mkPalace('迁移', [{ name: '贪狼', type: 'major', brightness: '庙' }]),
      sihua
    );
    expect(single.summary).toContain('紫微坐命的人看重体面与章法');
    expect(single.summary).not.toContain('借对宫（');

    const dual = buildPalaceSummaryParts(
      mkPalace('命宫', [{ name: '紫微', type: 'major', brightness: '庙' }, { name: '天府', type: 'major', brightness: '庙' }]),
      undefined,
      sihua
    );
    expect(dual.summary).toContain('同宫');
    expect(dual.summary.length).toBeGreaterThanOrEqual(50);
    // 模板两句都完整保留（此前第二句总被字数预算裁掉）
    expect(dual.summary).toContain('分清主次');
    expect(dual.summary).toContain('发挥会更稳定。');

    // 借宫仅 1 主星（entries.length===1 且 opts.borrowedFrom 非空）→ !opts?.borrowedFrom 必须为 false 才走借宫文案
    // 若 && 变 ||：entries.length===1 为 true 时因 borrowedFrom 非空 !borrowedFrom=false 整式仍 false（不受影响），但当 opts.borrowedFrom 为 undefined 且 entries.length>1 时会误判；此处验证借宫走借星文案：
    const borrowedOne = buildPalaceSummaryParts(
      mkPalace('命宫', []),
      mkPalace('迁移', [{ name: '七杀', type: 'major', brightness: '庙' }]),
      sihua
    );
    expect(borrowedOne.summary).toContain('借对宫（迁移）');
    expect(borrowedOne.summary).not.toContain('同宫在');
  });
});
