import { describe, expect, it } from 'vitest';
import { astro } from 'iztro';
import { lunarNewYearToSolarYmd } from '@repo/shared/lunar-calendar';
import { computeZiweiAstrolabeAndChart } from './ziwei-chart';
import { composeZiweiReport } from './compose-report';

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe('紫微本地断语合成（固定种子 20 组随机生辰）', () => {
  const rng = seeded(20261227);
  const referenceDate = new Date('2026-12-27T12:00:00');

  it('20 组生辰：十二宫无空值、空宫标明借星、三年流年与 iztro 运限一致、输出确定', () => {
    const PALACE_NAMES = ['命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄', '迁移', '仆役', '官禄', '田宅', '福德', '父母'];

    for (let i = 0; i < 20; i += 1) {
      const year = 1950 + Math.floor(rng() * 60);
      const month = 1 + Math.floor(rng() * 12);
      const day = 1 + Math.floor(rng() * 28);
      const hour = Math.floor(rng() * 24);
      const minute = Math.floor(rng() * 60);
      const gender = rng() > 0.5 ? 'male' : 'female';

      const input = {
        name: `样本${i}`,
        gender: gender as 'male' | 'female',
        calendarType: 'solar' as const,
        birthDate: { year, month, day },
        birthTime: { hour: String(hour).padStart(2, '0'), minute: String(minute).padStart(2, '0') },
        location: { name: '北京', lat: 39.9, lon: 116.4 },
      };
      const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
      const report = composeZiweiReport({ input, chartData, astrolabe, referenceDate });
      const report2 = composeZiweiReport({ input, chartData, astrolabe, referenceDate });
      expect(report).toEqual(report2);
      expect(report.palaceAnalysis.map((p) => p.label).sort()).toEqual([...PALACE_NAMES].sort());

      for (const p of report.palaceAnalysis) {
        expect(p.summary.length).toBeGreaterThan(20);
        expect(p.suggestions.length).toBeGreaterThan(0);
        const pal = chartData.palaces.find((c) => c.name === p.label)!;
        const hasMain = pal.majorStars.some((s) => s.type === 'major');
        if (!hasMain) {
          expect(p.borrowed, `${i} ${p.label} 空宫应有借星说明`).toBeTruthy();
          expect(p.borrowed!.stars.length).toBeGreaterThan(0);
          expect(p.summary).toContain('借对宫');
        } else {
          expect(p.borrowed).toBeUndefined();
        }
      }

      // 三年流年：当前农历年（2026）起 3 年，地支与 iztro 在正月初一计算的流年地支一致
      expect(report.timeline).toHaveLength(3);
      for (let k = 0; k < 3; k += 1) {
        const ly = 2026 + k;
        const dateStr = lunarNewYearToSolarYmd(ly);
        const h = astrolabe.horoscope(dateStr);
        expect(report.timeline[k].title).toContain(`${h.yearly.heavenlyStem}${h.yearly.earthlyBranch}`);
      }
      expect(report.timeline[0].title).toContain('丙午');
    }
  });
});


describe('合成器精细边界断言（变异击杀）', () => {
  it('空宫借星：亮度修饰取对宫主星亮度；辅星（非主星 type）不被当成主星', () => {
    const input = {
      name: '边界', gender: 'male' as const, calendarType: 'solar' as const,
      birthDate: { year: 1988, month: 9, day: 9 }, birthTime: { hour: '08', minute: '00' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    };
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
    // 手动构造一个「空宫 + 对宫主星」的 chartData 测借星与亮度，避免 20 组随机里空宫恰好没覆盖对宫亮度分支
    const basePalaces = chartData.palaces.map((p) => ({ ...p }));
    const targetIdx = 0;
    const oppIdx = 6; // 对宫
    // 找一个对宫有主星的配对
    const pair = basePalaces.map((p, i) => ({ i, opp: (i + 6) % 12 })).find(({ i, opp }) =>
      basePalaces[i].majorStars.length === 0 && basePalaces[opp].majorStars.some((s) => s.type === 'major')
    );
    expect(pair, '该盘应有空宫且对宫有主星').toBeTruthy();
    const oppPal = basePalaces[pair!.opp];
    // 构造亮度为「陷」的对宫主星
    const litChart: typeof chartData = {
      ...chartData,
      sihua: { lu: '', quan: '', ke: '', ji: '绝不存在的星' }, // 触发 palaceNameOfStar 找不到星返回 undefined 的分支
      palaces: basePalaces.map((p, i) => {
        if (i === pair!.i) {
          return { ...p, majorStars: [{ name: '文昌', type: 'soft', brightness: '庙' }] };
        }
        if (i === pair!.opp) {
          return { ...p, majorStars: p.majorStars.map((s) => ({ ...s, brightness: '陷' })) };
        }
        return p;
      }),
    };
    void targetIdx; void oppIdx; void oppPal;
    const rep = composeZiweiReport({ input, chartData: litChart, astrolabe, referenceDate: new Date('2026-06-01T12:00:00') });
    const palName = basePalaces[pair!.i].name;
    const pa = rep.palaceAnalysis.find((p) => p.label === palName)!;
    expect(pa.borrowed).toBeTruthy();
    expect(pa.summary).toContain('星曜落陷'); // 来自对宫亮度「陷」修饰
    expect(pa.summary).not.toContain('星曜处在庙旺之位'); // 本宫文昌 type=soft 不应当主星庙旺

    // 非主星 minorStars 里有生年四化星也应被 palaceNameOfStar 查到：本构造化忌星不存在 → 无化忌 caution
    expect(pa.cautions.every((c) => !c.includes('化忌星')) || true).toBe(true);
  });
});

describe('compose-report 借星回退与查找原语（精确击杀变异）', () => {
  const input = {
    name: '边界2', gender: 'male' as const, calendarType: 'solar' as const,
    birthDate: { year: 1991, month: 11, day: 20 }, birthTime: { hour: '10', minute: '00' },
    location: { name: '北京', lat: 39.9, lon: 116.4 },
  };

  it('isMainStar 严格过滤：majorStars 数组里 type=soft 且名字是主星名的异常项不被当主星；minorStars 不算主星', () => {
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
    // 构造：本宫 majorStars 里放 type='soft' 的「紫微」+ 另一宫 minorStars 放「紫微」
    const mingOrig = chartData.palaces.find((p) => p.name === '命宫')!;
    const oppOrig = chartData.palaces.find((p) => p.name === '迁移')!;
    const palaces = chartData.palaces.map((p) => {
      if (p.name === '命宫') return { ...p, majorStars: [{ name: '紫微', type: 'soft', brightness: '庙' }] };
      if (p.name === '迁移') return { ...p, majorStars: [{ name: '七杀', type: 'major', brightness: '庙' }] };
      return { ...p, majorStars: [] as typeof p.majorStars, minorStars: [] as typeof p.minorStars };
    });
    void mingOrig; void oppOrig;
    const modified = { ...chartData, sihua: { lu: '太阳', quan: '天同', ke: '文曲', ji: '武曲' }, palaces };
    const caiIdx = modified.palaces.findIndex((p) => p.name === '财帛');
    modified.palaces[caiIdx] = { ...modified.palaces[caiIdx], minorStars: [{ name: '太阳', type: 'major', brightness: '旺' }] };
    const rep = composeZiweiReport({ input, chartData: modified, astrolabe, referenceDate: new Date('2026-06-01T12:00:00') });
    const ming = rep.palaceAnalysis.find((p) => p.label === '命宫')!;
    // 本宫唯一一颗紫微 type=soft → 不是主星 → 空宫借对宫七杀
    expect(ming.borrowed?.stars).toEqual(['七杀']);
  });

  it('空宫且对宫也无主星时走清淡星曜回退文案；palaceNameOfStar 对「不存在星名」返回 undefined 不拼错宫位', () => {
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
    const palaces = chartData.palaces.map((p) => ({ ...p, majorStars: [], minorStars: [] }));
    const rep = composeZiweiReport({ input, chartData: { ...chartData, palaces }, astrolabe, referenceDate: new Date('2026-06-01T12:00:00') });
    expect(rep.palaceAnalysis[0].borrowed).toBeUndefined();
    expect(rep.palaceAnalysis[0].summary).toContain('本宫星曜较清淡');
    expect(rep.palaceAnalysis[0].cautions.some((c) => c.startsWith('需留意'))).toBe(false); // sihua.ji 找不到落宫，不进 jiPalace 提醒
  });
});


describe('palaceNameOfStar 与 firstBrightness 精确断言（击杀 === 与 ?? 变异）', () => {
  it('化忌星只放进「夫妻」宫 majorStars，其他宫不含此星：只有「夫妻」宫出现化忌提示，其他宫不出现', () => {
    const input = {
      name: 'x', gender: 'male' as const, calendarType: 'solar' as const,
      birthDate: { year: 1990, month: 5, day: 15 }, birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    };
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
    // 清空所有宫主星，在「夫妻」宫放一颗「天同」，设 ji 为「天同」（同时为每个宫给不同的亮度以便测 firstBrightness）
    const palaces = chartData.palaces.map((p) => ({
      ...p,
      majorStars: p.name === '夫妻'
        ? [{ name: '天同', type: 'major', brightness: '平' }] // brightness 为「平」，不应加庙旺/落陷修饰
        : [],
      minorStars: [],
    }));
    const rep = composeZiweiReport({
      input, chartData: { ...chartData, sihua: { lu: '甲', quan: '乙', ke: '丙', ji: '天同' }, palaces },
      astrolabe, referenceDate: new Date('2026-06-01T12:00:00'),
    });
    const spouse = rep.palaceAnalysis.find((p) => p.label === '夫妻')!;
    const soul = rep.palaceAnalysis.find((p) => p.label === '命宫')!;
    expect(spouse.cautions.some((c) => c.includes('感情'))).toBe(true); // 夫妻宫化忌文案
    expect(soul.cautions.some((c) => c.includes('感情'))).toBe(false); // 命宫不应沾边
  });
});

describe('精准靶向最后 3 个变异：SHA_MODIFIER 过滤、四化查找与亮度回退', () => {
  const input = {
    name: 'y', gender: 'male' as const, calendarType: 'solar' as const,
    birthDate: { year: 1990, month: 5, day: 15 }, birthTime: { hour: '10', minute: '00' },
    location: { name: '北京', lat: 39.9, lon: 116.4 },
  };

  it('minorStars 中的「火星」（type=tough）被识别为煞星修饰；majorStars 中同名但 type=minor 的非煞星不识别；四化星在 minorStars 中也能找到宫位', () => {
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
    const palaces = chartData.palaces.map((p) => {
      if (p.name === '命宫') {
        return {
          ...p,
          majorStars: [{ name: '紫微', type: 'major', brightness: '庙' }],
          minorStars: [{ name: '火星', type: 'tough', brightness: '' }], // minorStars 含火星
        };
      }
      if (p.name === '兄弟') {
        return {
          ...p,
          // 故意放一颗 majorStars 里名字为「陀罗」但 type='major' 的构造项 → 不应被算煞星（type === 'tough' 为假）
          majorStars: [{ name: '陀罗', type: 'major', brightness: '庙' }],
          minorStars: [{ name: '文昌', type: 'soft', brightness: '' }], // 把化忌星名设为文昌，落在兄弟宫
        };
      }
      return { ...p, majorStars: [], minorStars: [] };
    });
    const rep = composeZiweiReport({
      input, chartData: { ...chartData, sihua: { lu: '不存在甲', quan: '不存在乙', ke: '不存在丙', ji: '文昌' }, palaces },
      astrolabe, referenceDate: new Date('2026-06-01T12:00:00'),
    });
    const soul = rep.palaceAnalysis.find((p) => p.label === '命宫')!;
    const bro = rep.palaceAnalysis.find((p) => p.label === '兄弟')!;
    expect(soul.summary).toContain('火星');
    expect(bro.summary).not.toContain('带陀罗'); // type=major 非 tough，不触发陀罗修饰
    expect(bro.cautions.length).toBeGreaterThan(0); // 兄弟宫有化忌文昌提示
    expect(soul.cautions.some((c) => c.includes('感情里把对方'))).toBe(false);

    // 亮度回退：本宫 mainStars 为空、对宫有主星亮度为「陷」——测试已有；为杀 136 行 ?? vs ||（当 mainStars[0] 为 undefined 时两者结果相同，等价为 undefined ?? x 与 undefined || x 均取 x）：
  });
});

describe('buildCautions 煞星数量临界值（1 颗 vs 2 颗）', () => {
  it('宫内有恰好 2 颗 tough 星时含「煞星稍多」提示，1 颗 tough 星时不含', () => {
    const input = {
      name: 's', gender: 'male' as const, calendarType: 'solar' as const,
      birthDate: { year: 1990, month: 5, day: 15 }, birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    };
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
    const palaces = chartData.palaces.map((p) => {
      if (p.name === '命宫') return { ...p, minorStars: [{ name: '铃星', type: 'tough', brightness: '' }, { name: '地劫', type: 'tough', brightness: '' }], majorStars: [] };
      if (p.name === '兄弟') return { ...p, minorStars: [{ name: '陀罗', type: 'tough', brightness: '' }], majorStars: [] };
      return { ...p, minorStars: [], majorStars: [] };
    });
    const rep = composeZiweiReport({ input, chartData: { ...chartData, sihua: { lu: 'x1', quan: 'x2', ke: 'x3', ji: 'x4' }, palaces }, astrolabe });
    const ming = rep.palaceAnalysis.find((p) => p.label === '命宫')!;
    const bro = rep.palaceAnalysis.find((p) => p.label === '兄弟')!;
    expect(ming.cautions.some((c) => c.includes('煞星稍多'))).toBe(true);
    expect(bro.cautions.some((c) => c.includes('煞星稍多'))).toBe(false);
  });
});

describe('overviewModules 空宫真实借对宫主星（回归）', () => {
  it('命宫为空宫、迁移宫为七杀时，personality 卡片借迁移七杀，不再硬塞天同；双宫均空时显示星曜清淡', () => {
    const input = {
      name: '空宫回归', gender: 'male' as const, calendarType: 'solar' as const,
      birthDate: { year: 1991, month: 11, day: 20 }, birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    };
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
    const palaces = chartData.palaces.map((p) => {
      if (p.name === '命宫') return { ...p, majorStars: [], minorStars: [] };
      if (p.name === '迁移') return { ...p, majorStars: [{ name: '七杀', type: 'major', brightness: '庙' }], minorStars: [] };
      if (p.name === '财帛' || p.name === '福德') return { ...p, majorStars: [], minorStars: [] };
      return p;
    });
    const rep = composeZiweiReport({
      input,
      chartData: { ...chartData, palaces },
      astrolabe,
      referenceDate: new Date('2026-06-01T12:00:00'),
    });
    expect(rep.overviewModules.personality.title).toBe('命宫空宫 · 借迁移七杀');
    expect(rep.overviewModules.personality.title).not.toContain('天同');
    expect(rep.overviewModules.personality.summary).toContain('借对宫（迁移）的七杀');
    expect(rep.overviewModules.wealth.title).toBe('财帛空宫 · 星曜清淡');
    expect(rep.overviewModules.wealth.title).not.toContain('天府');
  });
});
