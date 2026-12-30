/**
 * extra-points.test.ts —— 凯龙与南北交文案精确分支测试（ADR-0095）
 */

import { describe, expect, it } from 'vitest';
import { extraPointCopy } from './extra-points';
import { ZODIAC_CN } from '../zh-names';

describe('extraPointCopy 标签、落座断语与落宫后缀', () => {
  it('sign 为 null 时按 chiron / northNode / southNode 分别输出「凯龙 / 北交点 / 南交点」标签', () => {
    const c = extraPointCopy('chiron', null, null);
    const n = extraPointCopy('northNode', null, null);
    const s = extraPointCopy('southNode', null, null);
    expect(c).toContain('凯龙');
    expect(c).not.toContain('北交');
    expect(n).toContain('北交点');
    expect(s).toContain('南交点');
    expect(s).not.toBe(n);
    expect(new Set([c, n, s]).size).toBe(3);
  });

  it('sign 非空时三种星点分别使用各自的落座断语（互不相同），label 前缀归属正确', () => {
    const c = extraPointCopy('chiron', 'leo', null);
    const n = extraPointCopy('northNode', 'leo', null);
    const s = extraPointCopy('southNode', 'leo', null);
    expect(new Set([c, n, s]).size).toBe(3);
    expect(c).not.toContain('落第');
    expect(n).not.toContain('落第');
    expect(s).not.toContain('落第');

    // 同一星座下，加上合法 house 时前缀必须与对应无宫断语严格一致（证明 chiron 没用 northNode 断语）
    const cH = extraPointCopy('chiron', 'leo', 1);
    const nH = extraPointCopy('northNode', 'leo', 1);
    const sH = extraPointCopy('southNode', 'leo', 1);
    expect(cH.startsWith(c)).toBe(true);
    expect(nH.startsWith(n)).toBe(true);
    expect(sH.startsWith(s)).toBe(true);
    expect(cH.endsWith(`（落第 1 宫，狮子座）`)).toBe(true);
    expect(nH.endsWith(`（落第 1 宫，狮子座）`)).toBe(true);
    expect(sH.endsWith(`（落第 1 宫，狮子座）`)).toBe(true);
  });

  it('house 边界精确为 1..12：1 与 12 带落宫后缀，0 / 13 / -1 / null 均不带落宫后缀', () => {
    const bare = extraPointCopy('chiron', 'aries', null);
    for (const house of [1, 12]) {
      const withH = extraPointCopy('chiron', 'aries', house);
      expect(withH.startsWith(bare)).toBe(true);
      expect(withH).toContain(`落第 ${house} 宫`);
      expect(withH).not.toContain('undefined');
    }
    for (const bad of [0, 13, -1, null]) {
      const out = extraPointCopy('northNode', 'aries', bad);
      expect(out, `house=${bad}`).toBe(extraPointCopy('northNode', 'aries', null));
      expect(out).not.toContain('落第');
      expect(out).not.toContain('undefined');
    }
  });
});

describe('extraPointCopy 三表断语归属精确锁定', () => {
  it('北交狮子使用北交专属断语而非凯龙或南交断语', () => {
    expect(extraPointCopy('northNode', 'leo', null)).toBe('北交点落狮子：从幕后观察者走向台前创作者，大大方方地展示你的热爱。');
    expect(extraPointCopy('chiron', 'leo', null)).toBe('凯龙落狮子：渴望被看见又怕被评价，先为自己鼓掌，别人的目光就没那么重。');
    expect(extraPointCopy('southNode', 'leo', null)).toBe('南交点落狮子：自带舞台感与表现欲，把掌声让出去一点反而收获更多支持。');
  });
});
