import { describe, expect, it, vi } from 'vitest';
import { computeZiweiAstrolabeAndChart } from '@repo/destiny-engine/ziwei';
import {
  ZIWEI_COPILOT_TIMEOUT_MS,
  ZiweiCopilotBodySchema,
  buildZiweiCopilotMessages,
  parseZiweiBirthParams,
} from './copilot';

describe('紫微追问内部函数单元断言（击杀分支变异）', () => {
  it('超时时间常量与 schema 导出可用（不产生死导出）', () => {
    expect(ZIWEI_COPILOT_TIMEOUT_MS).toBe(100000);
    expect(ZiweiCopilotBodySchema.safeParse({ discipline: 'ziwei', question: 'hi' }).success).toBe(true);
  });

  it('parseZiweiBirthParams：data.birth 存在时直接返回 ok:true；calendarType 为空字符串时回退 lunar；解析失败返回 ok:false', () => {
    const birth = {
      name: 'a', gender: 'male' as const, calendarType: 'solar' as const,
      birthDate: { year: 1990, month: 5, day: 15 }, birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 1, lon: 1 },
    };
    const b = parseZiweiBirthParams({ discipline: 'ziwei', question: 'q', history: [], birth });
    expect(b.ok).toBe(true);

    // calendarType 为空串 '' 时 ?? 不会替换（'' 非 nullish），校验 ZiweiBirthRequestSchema 因 enum 不含 '' 失败 → ok:false
    const bEmptyCal = parseZiweiBirthParams({
      discipline: 'ziwei', question: 'q', history: [],
      name: 'a', gender: 'male', calendarType: '' as unknown as 'lunar',
      birthDate: birth.birthDate, birthTime: birth.birthTime, location: birth.location,
    });
    expect(bEmptyCal.ok).toBe(false); // '' ?? 'lunar' 仍为 '' → 失败；若变异成 || 则得 'lunar' 成功（ok:true）从而击杀

    // 平铺缺 birthDate → ok:false 且 response.status=400
    const bad = parseZiweiBirthParams({ discipline: 'ziwei', question: 'q', history: [], name: 'a', gender: 'male' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.response.status).toBe(400);
  });

  it('buildZiweiCopilotMessages：空宫（majorStars 为空数组）拼「空宫（借对宫主星）」；solarCorrection 为空串时回退「按原始时间」；history 缺省时按空数组处理', () => {
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart({
      name: 'a', gender: 'male', calendarType: 'solar',
      birthDate: { year: 1991, month: 11, day: 20 }, birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 1, lon: 1 },
    });
    // 强制把一宫改成主星空，另一宫亮度设为 '' 空串，solarCorrection 改为 ''
    const modifiedChart = {
      ...chartData,
      solarCorrection: '',
      palaces: chartData.palaces.map((p, i) => ({
        ...p,
        majorStars: i === 0 ? [] : p.majorStars.map((s) => ({ ...s, brightness: '' })),
      })),
    };
    const msgs = buildZiweiCopilotMessages({ chartData: modifiedChart, astrolabe, question: 'Q', history: undefined });
    expect(msgs).toHaveLength(4); // history undefined ?? [] → 无额外消息
    const ctx = msgs[1].content;
    expect(ctx).toContain('空宫（借对宫主星）'); // 若 || 变异成 &&：map join 为 '' 时 '' && 空宫 = '' 不含空宫文案
    expect(ctx).toContain('时间修正：按原始时间'); // solarCorrection || '按原始时间' 回退

    // 有 history 时按序追加
    const msgs2 = buildZiweiCopilotMessages({
      chartData: modifiedChart, astrolabe, question: 'Q2',
      history: [{ role: 'user', content: 'H1' }, { role: 'assistant', content: 'A1' }],
    });
    expect(msgs2.map((m) => m.content)).toEqual(expect.arrayContaining(['H1', 'A1']));
    expect(msgs2[3].content).toBe('H1');
    expect(msgs2[4].content).toBe('A1');
  });
});

describe('focusPalace 对宫查找精确断言', () => {
  it('聚焦「命宫」时展开文案包含正确的对宫名「迁移」（OPP 的 x.name === oppName 精确匹配）', () => {
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart({
      name: 'a', gender: 'male', calendarType: 'solar',
      birthDate: { year: 1990, month: 5, day: 15 }, birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 1, lon: 1 },
    });
    const msgs = buildZiweiCopilotMessages({ chartData, astrolabe, question: 'Q', focusPalace: '命宫' });
    const last = msgs.at(-1)!.content;
    // 聚焦「命宫」：若对宫查找 x.name === oppName 变异为 !==，当聚焦空宫时借星会拿错对宫
    // 构造命宫空宫、迁移宫主星为「破军」的盘，验证借星只拿「破军」
    const fakeChart = {
      ...chartData,
      palaces: chartData.palaces.map((p) => ({
        ...p,
        majorStars: p.name === '迁移' ? [{ name: '破军', type: 'major', brightness: '庙' }] : p.name === '命宫' ? [] : p.majorStars,
      })),
    };
    const m2 = buildZiweiCopilotMessages({ chartData: fakeChart, astrolabe, question: 'Q', focusPalace: '命宫' }).at(-1)!.content;
    expect(m2).toContain('借对宫迁移的破军');
    expect(m2).toContain('对宫为迁移'); // 若 x.name === oppName 变异为 !==，opp 会找到除迁移外的第一个宫，导致主星文案混乱
    // 并且借星展开（命宫为主星非空时不走借星）：改聚焦一个空宫验证 opp.majorStars 来自正确对宫
  });
});

describe('focusPalace 四化引动精确匹配（击杀 s.name === sihua[k] 变异）', () => {
  it('财帛宫坐生年化禄星时，聚焦展开明确包含该化禄星名，且不包含未坐本宫的其他四化星名', () => {
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart({
      name: 'a', gender: 'male', calendarType: 'solar',
      birthDate: { year: 1990, month: 5, day: 15 }, birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 1, lon: 1 },
    });
    // 把 财帛宫 放 lu 星，把官禄宫放 ji 星
    const palaces = chartData.palaces.map((p) => ({
      ...p,
      majorStars: p.name === '财帛' ? [{ name: chartData.sihua.lu, type: 'major', brightness: '庙' }]
        : p.name === '官禄' ? [{ name: chartData.sihua.ji, type: 'major', brightness: '庙' }]
        : [],
      minorStars: [],
    }));
    const last = buildZiweiCopilotMessages({
      chartData: { ...chartData, palaces }, astrolabe, question: 'Q', focusPalace: '财帛',
    }).at(-1)!.content;
    expect(last).toContain(`本宫引动本命四化：${chartData.sihua.lu}化禄`);
    expect(last).not.toContain(`${chartData.sihua.ji}化忌。`);
    expect(last).toContain('本宫引动本命四化：');
    expect(last).not.toContain('本宫未直接坐生年四化');
  });
});

describe('紫微追问上下文注入命盘格局与各宫辅煞星（回归）', () => {
  it('不传 focusPalace 时，本命盘事实上下文也包含本地判定的命盘吉格与各宫辅煞星', () => {
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart({
      name: '格局回归', gender: 'male', calendarType: 'solar',
      birthDate: { year: 1990, month: 5, day: 15 }, birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    });
    const msgs = buildZiweiCopilotMessages({ chartData, astrolabe, question: '综合看看我的格局和事业' });
    const ctx = msgs[1].content;
    expect(ctx).toContain('命盘吉格（本地算法判定）：');
    expect(ctx).toContain('辅煞：');
  });
});

describe('时间锚点与回答长度约束', () => {
  const birth = {
    name: '锚点', gender: 'male' as const, calendarType: 'solar' as const,
    birthDate: { year: 1990, month: 5, day: 15 }, birthTime: { hour: '10', minute: '00' },
    location: { name: '北京', lat: 39.9, lon: 116.4 },
  };

  it('时间锚点只出现在最新用户消息：含中国时区公历日期与当前流年干支；system 与盘面事实不含日期；历史顺序不变', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T20:00:00+08:00'));
    try {
      const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(birth);
      const msgs = buildZiweiCopilotMessages({
        chartData, astrolabe, question: '今年运势如何？',
        history: [{ role: 'user', content: 'H1' }, { role: 'assistant', content: 'A1' }],
      });
      expect(msgs).toHaveLength(6);
      expect(msgs[0].content).not.toContain('时间锚点');
      expect(msgs[1].content).not.toContain('时间锚点');
      expect(msgs[3].content).toBe('H1');
      expect(msgs[4].content).toBe('A1');
      const last = msgs.at(-1)!.content;
      expect(last).toContain('【时间锚点】当前公历日期 2026-12-27；当前流年干支 丙午。');
      expect(last).toContain('用户问题：今年运势如何？');
    } finally {
      vi.useRealTimers();
    }
  });

  it('中国时区跨日：北京时间已是新的一天时，锚点用中国日期而不是 UTC 日期', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T18:00:00Z')); // 北京时间 2026-12-28 02:00
    try {
      const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(birth);
      const last = buildZiweiCopilotMessages({ chartData, astrolabe, question: 'Q' }).at(-1)!.content;
      expect(last).toContain('当前公历日期 2026-12-28');
    } finally {
      vi.useRealTimers();
    }
  });

  it('带宫位聚焦时锚点仍在最前，聚焦展开与用户问题保持原有顺序', () => {
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(birth);
    const last = buildZiweiCopilotMessages({ chartData, astrolabe, question: 'Q', focusPalace: '命宫' }).at(-1)!.content;
    expect(last.startsWith('【时间锚点】')).toBe(true);
    expect(last.indexOf('【用户本轮聚焦宫位】')).toBeGreaterThan(0);
    expect(last.endsWith('用户问题：Q')).toBe(true);
  });

  it('system 消息含回答长度与结构约束', () => {
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(birth);
    const sys = buildZiweiCopilotMessages({ chartData, astrolabe, question: 'Q' })[0];
    expect(sys.role).toBe('system');
    expect(sys.content).toContain('400–600 字');
    expect(sys.content).toContain('先给一句结论');
  });
});
