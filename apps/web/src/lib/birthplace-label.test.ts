import { describe, expect, it } from 'vitest';
import { searchBirthplaces } from '@repo/shared';
import { formatBirthplaceLabel, normalizeBirthplaceQuery } from './birthplace-label';

describe('formatBirthplaceLabel 城市展示名加分隔', () => {
  it('直辖市去掉「XX城区」伪层级并用「 · 」分隔', () => {
    expect(formatBirthplaceLabel({ name: '东城区', fullName: '北京市北京城区东城区' })).toBe('北京 · 东城区');
    expect(formatBirthplaceLabel({ name: '浦东新区', fullName: '上海市上海城区浦东新区' })).toBe('上海 · 浦东新区');
    expect(formatBirthplaceLabel({ name: '和平区', fullName: '天津市天津城区和平区' })).toBe('天津 · 和平区');
  });

  it('普通地级市取末两级行政区并用「 · 」分隔', () => {
    expect(formatBirthplaceLabel({ name: '上城区', fullName: '浙江省杭州市上城区' })).toBe('杭州 · 上城区');
    expect(formatBirthplaceLabel({ name: '天河区', fullName: '广东省广州市天河区' })).toBe('广州 · 天河区');
  });

  it('自治州、盟或直辖县不出现无分隔粘连', () => {
    const label = formatBirthplaceLabel({ name: '大理市', fullName: '云南省大理白族自治州大理市' });
    expect(label).toContain(' · ');
    expect(label.endsWith('大理市')).toBe(true);
  });

  it('边界：末级名与全名相同或末级名为空时不硬拆；盟/旗等非市非州中段不被截尾', () => {
    expect(formatBirthplaceLabel({ name: '东城区', fullName: '东城区' })).toBe('东城区');
    expect(formatBirthplaceLabel({ name: '', fullName: '浙江省杭州市' })).toBe('浙江省杭州市');
    expect(formatBirthplaceLabel({ name: '乌兰浩特市', fullName: '内蒙古自治区兴安盟乌兰浩特市' })).toBe('兴安盟 · 乌兰浩特市');
  });

  it('normalizeBirthplaceQuery 去掉分隔点后可用 searchBirthplaces 搜回原城市', () => {
    for (const full of ['北京市北京城区东城区', '浙江省杭州市上城区', '广东省广州市天河区']) {
      const label = formatBirthplaceLabel({ name: full.slice(-3), fullName: full });
      const query = normalizeBirthplaceQuery(label);
      expect(query).not.toContain('·');
      const hits = searchBirthplaces(query, { limit: 10, scope: 'china' });
      expect(hits.some((h) => h.fullName === full), `${label} 应能搜回 ${full}`).toBe(true);
    }
  });
});

describe('splitBirthplaceLabel 与港澳/特殊地名分隔（UI 报告 B-U4 收尾）', () => {
  it('港澳地区「香港特别行政区中西区」无中间地级时显示为「香港 · 中西区」，且可被拆成左右两段', async () => {
    const { formatBirthplaceLabel: fmt, splitBirthplaceLabel } = await import('./birthplace-label');
    expect(fmt({ name: '中西区', fullName: '香港特别行政区中西区' })).toBe('香港 · 中西区');
    expect(fmt({ name: '大堂区', fullName: '澳门特别行政区大堂区' })).toBe('澳门 · 大堂区');
    expect(splitBirthplaceLabel({ name: '中西区', fullName: '香港特别行政区中西区' })).toEqual({
      primary: '中西区',
      secondary: '香港',
    });
  });

  it('splitBirthplaceLabel 返回末级主段与上级次段；海外与无上级时不硬造次段', async () => {
    const { splitBirthplaceLabel } = await import('./birthplace-label');
    expect(splitBirthplaceLabel({ name: '东城区', fullName: '北京市北京城区东城区' })).toEqual({
      primary: '东城区',
      secondary: '北京',
    });
    expect(splitBirthplaceLabel({ name: '上城区', fullName: '浙江省杭州市上城区' })).toEqual({
      primary: '上城区',
      secondary: '杭州',
    });
    expect(splitBirthplaceLabel({ name: '大理市', fullName: '云南省大理白族自治州大理市' })).toEqual({
      primary: '大理市',
      secondary: '大理白族自治州',
    });
    expect(splitBirthplaceLabel({ name: '东京', fullName: '日本东京', overseas: true })).toEqual({
      primary: '日本东京',
      secondary: null,
    });
    expect(splitBirthplaceLabel({ name: '东城区', fullName: '东城区' })).toEqual({
      primary: '东城区',
      secondary: null,
    });
  });
});
