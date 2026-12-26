import { describe, expect, it } from 'vitest';
import { getPopularBirthplaces, searchBirthplaces } from '../birthplace';
import data from '../birthplace/birthplaces.generated.json';

describe('公用出生城市库（工单 04、05）', () => {
  it('区县、拼音别名、省略「市」均可搜到', () => {
    const byName = searchBirthplaces('浦东新区');
    expect(byName.length).toBeGreaterThan(0);
    expect(byName[0].fullName).toContain('浦东');

    const byBeijing = searchBirthplaces('beijing');
    expect(byBeijing.some((p) => p.fullName.includes('北京'))).toBe(true);

    const withoutShi = searchBirthplaces('上海');
    expect(withoutShi.length).toBeGreaterThan(0);
    expect(searchBirthplaces('北京市').length).toBeGreaterThan(0);
  });

  it('四个补录城市、港澳台可搜到；港澳台时区正确', () => {
    for (const name of ['东莞', '中山', '嘉峪关', '儋州']) {
      expect(searchBirthplaces(name).some((p) => p.name === name)).toBe(true);
    }
    const hk = searchBirthplaces('香港');
    expect(hk.some((p) => p.timezone === 'Asia/Hong_Kong')).toBe(true);
    const mo = searchBirthplaces('澳门');
    expect(mo.some((p) => p.timezone === 'Asia/Macau')).toBe(true);
    const tw = searchBirthplaces('台北');
    expect(tw.some((p) => p.timezone === 'Asia/Taipei')).toBe(true);
  });

  it('海外城市仅在 scope=all 出现', () => {
    expect(searchBirthplaces('东京')).toHaveLength(0);
    expect(searchBirthplaces('东京', { scope: 'all' }).length).toBeGreaterThan(0);
    expect(searchBirthplaces('纽约', { scope: 'all' }).length).toBeGreaterThan(0);
  });

  it('生成数据满足 97 条经度偏差乡镇规则并收录西部偏差乡镇', () => {
    const gen = data as { outlierCount: number; places: Array<{ name: string; fullName: string }> };
    expect(gen.outlierCount).toBe(97);
    // 花土沟镇原属典型大经度偏差乡镇（距茫崖市席位超 5 分钟时差）
    expect(gen.places.some((p) => p.name.includes('花土沟'))).toBe(true);
  });

  it('热门城市返回非空', () => {
    expect(getPopularBirthplaces().length).toBeGreaterThan(0);
  });
});
