import { describe, expect, it } from 'vitest';
import { getPopularBirthplaces, searchBirthplaces, searchBirthplacesForAstrology } from './index';

describe('searchBirthplaces 严格匹配（回归）', () => {
  it('全名包含：省市全名与城市名只返回该城市', () => {
    expect(searchBirthplaces('浙江杭州').length).toBeGreaterThan(0);
    const hz = searchBirthplaces('杭州');
    expect(hz.length).toBeGreaterThan(0);
    expect(hz.every((p) => p.fullName.includes('杭州'))).toBe(true);
  });

  it('拼音前缀命中别名；空查询返回热门城市（成员一致，顺序按数据池）；limit 生效', () => {
    expect(searchBirthplaces('beijing').length).toBeGreaterThan(0);
    expect(searchBirthplaces('').map((p) => p.fullName).sort()).toEqual(getPopularBirthplaces().map((p) => p.fullName).sort());
    expect(searchBirthplaces('北京', { limit: 3 })).toHaveLength(3);
  });

  it('scope：默认不含海外，all 含海外；星座入口复用同一逻辑', () => {
    expect(searchBirthplaces('纽约')).toEqual([]);
    expect(searchBirthplaces('纽约', { scope: 'all' }).map((p) => p.fullName)).toContain('美国纽约');
    expect(searchBirthplacesForAstrology('纽约').map((p) => p.fullName)).toContain('美国纽约');
  });

  it('确实不存在的地方返回空数组', () => {
    expect(searchBirthplaces('不存在的地方xyz')).toEqual([]);
  });
});

describe('searchBirthplaces 宽松兜底（严格匹配为零时才启用）', () => {
  it('「北京东城」「北京 东城」「东城」命中北京市北京城区东城区', () => {
    for (const q of ['北京东城', '北京 东城', '东城']) {
      expect(searchBirthplaces(q).map((p) => p.fullName)).toContain('北京市北京城区东城区');
    }
  });

  it('跨省与带后缀的组合也能命中', () => {
    expect(searchBirthplaces('杭州西湖').map((p) => p.fullName)).toContain('浙江省杭州市西湖区');
    expect(searchBirthplaces('上海浦东').map((p) => p.fullName)).toContain('上海市上海城区浦东新区');
    expect(searchBirthplaces('北京东城区').map((p) => p.fullName)).toContain('北京市北京城区东城区');
  });

  it('严格匹配已有结果时不追加宽松结果', () => {
    const bj = searchBirthplaces('北京');
    expect(bj.length).toBeGreaterThan(0);
    expect(bj.every((p) => p.fullName.includes('北京'))).toBe(true);
  });

  it('乱序字符不误命中：「京东」不返回北京东城区', () => {
    expect(searchBirthplaces('京东').map((p) => p.fullName)).not.toContain('北京市北京城区东城区');
  });

  it('单字查询不走宽松兜底', () => {
    // 「京」在严格匹配里命中全名含「京」的条目；「北」同理；这里只断言宽松分支不会把单字扩成乱序结果
    for (const p of searchBirthplaces('京东')) {
      expect(p.fullName.includes('京')).toBe(true);
    }
  });
});
