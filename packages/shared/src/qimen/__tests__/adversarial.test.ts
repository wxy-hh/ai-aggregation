import { describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 30000 });
import { computeQimenCoreChart } from '../zhuanpan';
import { CHANGSHENG_GRAVE, DOOR_WX, PALACE_WX, WX_RESTRICTS } from '../zhuanpan';

/**
 * 对抗性边界回归：期望值取自 02-dataset.mjs 按 tyme4ts 独立计算的 `ref` 表，
 * 其中 T25 为茅山法专用样本（拆补法按日柱符头定元，其值独立手算为清明下元阳7）。
 */
const DATASET_CHAIBU: Array<{
  id: string;
  datetime: string;
  longitude: number;
  timezone?: string;
  term: string;
  yuan: string;
  dun: 'yang' | 'yin';
  ju: number;
  day: string;
  hour: string;
  zfRaw: number;
  zsRaw: number;
}> = [
  { id: 'T01', datetime: '2000-02-04 20:35', longitude: 120, term: '大寒', yuan: '下元', dun: 'yang', ju: 6, day: '壬辰', hour: '庚戌', zfRaw: 1, zsRaw: 7 },
  { id: 'T02', datetime: '2000-02-04 20:45', longitude: 120, term: '立春', yuan: '下元', dun: 'yang', ju: 2, day: '壬辰', hour: '庚戌', zfRaw: 6, zsRaw: 3 },
  { id: 'T03', datetime: '2000-02-04 20:45', longitude: 121.47, term: '立春', yuan: '下元', dun: 'yang', ju: 2, day: '壬辰', hour: '庚戌', zfRaw: 6, zsRaw: 3 },
  { id: 'T04', datetime: '2000-02-04 20:55', longitude: 104.07, term: '立春', yuan: '下元', dun: 'yang', ju: 2, day: '壬辰', hour: '庚戌', zfRaw: 6, zsRaw: 3 },
  { id: 'T05', datetime: '2000-02-04 21:10', longitude: 104.07, term: '立春', yuan: '下元', dun: 'yang', ju: 2, day: '壬辰', hour: '庚戌', zfRaw: 6, zsRaw: 3 },
  { id: 'T06', datetime: '2000-02-04 22:10', longitude: 87.62, term: '立春', yuan: '下元', dun: 'yang', ju: 2, day: '壬辰', hour: '庚戌', zfRaw: 6, zsRaw: 3 },
  { id: 'T07', datetime: '2000-02-04 23:10', longitude: 87.62, term: '立春', yuan: '下元', dun: 'yang', ju: 2, day: '壬辰', hour: '庚戌', zfRaw: 6, zsRaw: 3 },
  { id: 'T08', datetime: '2024-02-04 16:22', longitude: 120, term: '大寒', yuan: '上元', dun: 'yang', ju: 3, day: '戊戌', hour: '庚申', zfRaw: 8, zsRaw: 5 },
  { id: 'T09', datetime: '2024-02-04 16:32', longitude: 120, term: '立春', yuan: '上元', dun: 'yang', ju: 8, day: '戊戌', hour: '庚申', zfRaw: 4, zsRaw: 1 },
  { id: 'T10', datetime: '2025-03-15 23:30', longitude: 120, term: '惊蛰', yuan: '中元', dun: 'yang', ju: 7, day: '甲申', hour: '甲子', zfRaw: 7, zsRaw: 7 },
  { id: 'T11', datetime: '2025-03-31 23:30', longitude: 120, term: '春分', yuan: '中元', dun: 'yang', ju: 9, day: '庚子', hour: '丙子', zfRaw: 1, zsRaw: 3 },
  { id: 'T12', datetime: '2025-06-21 23:30', longitude: 120, term: '夏至', yuan: '下元', dun: 'yin', ju: 6, day: '壬戌', hour: '庚子', zfRaw: 3, zsRaw: 6 },
  { id: 'T13', datetime: '1986-05-06 04:20', longitude: 121.47, timezone: 'Asia/Shanghai', term: '谷雨', yuan: '上元', dun: 'yang', ju: 5, day: '庚戌', hour: '戊寅', zfRaw: 6, zsRaw: 1 },
  { id: 'T14', datetime: '1990-06-22 00:15', longitude: 116.41, timezone: 'Asia/Shanghai', term: '芒种', yuan: '中元', dun: 'yang', ju: 3, day: '丁巳', hour: '辛亥', zfRaw: 7, zsRaw: 5 },
  { id: 'T15', datetime: '1990-06-22 00:15', longitude: 114.17, timezone: 'Asia/Hong_Kong', term: '夏至', yuan: '中元', dun: 'yin', ju: 3, day: '戊午', hour: '壬子', zfRaw: 8, zsRaw: 9 },
  { id: 'T16', datetime: '2025-01-05 11:30', longitude: 120, term: '小寒', yuan: '下元', dun: 'yang', ju: 5, day: '甲戌', hour: '庚午', zfRaw: 5, zsRaw: 2 },
  { id: 'T17', datetime: '2025-03-14 09:30', longitude: 120, term: '惊蛰', yuan: '上元', dun: 'yang', ju: 1, day: '壬午', hour: '乙巳', zfRaw: 5, zsRaw: 6 },
  { id: 'T18', datetime: '2025-06-21 21:30', longitude: 120, term: '夏至', yuan: '下元', dun: 'yin', ju: 6, day: '辛酉', hour: '己亥', zfRaw: 3, zsRaw: 7 },
  { id: 'T19', datetime: '2025-01-01 15:30', longitude: 120, term: '冬至', yuan: '中元', dun: 'yang', ju: 7, day: '庚午', hour: '甲申', zfRaw: 9, zsRaw: 9 },
  { id: 'T20', datetime: '2025-01-02 23:30', longitude: 120, term: '冬至', yuan: '中元', dun: 'yang', ju: 7, day: '壬申', hour: '庚子', zfRaw: 1, zsRaw: 7 },
  { id: 'T21', datetime: '2025-01-03 03:30', longitude: 120, term: '冬至', yuan: '中元', dun: 'yang', ju: 7, day: '壬申', hour: '壬寅', zfRaw: 1, zsRaw: 9 },
  { id: 'T22', datetime: '2025-04-04 20:40', longitude: 120, term: '春分', yuan: '中元', dun: 'yang', ju: 9, day: '癸卯', hour: '壬戌', zfRaw: 5, zsRaw: 4 },
  { id: 'T23', datetime: '2025-04-04 20:55', longitude: 120, term: '清明', yuan: '中元', dun: 'yang', ju: 1, day: '癸卯', hour: '壬戌', zfRaw: 6, zsRaw: 5 },
  { id: 'T24', datetime: '2025-04-09 20:30', longitude: 120, term: '清明', yuan: '下元', dun: 'yang', ju: 7, day: '戊申', hour: '壬戌', zfRaw: 3, zsRaw: 2 },
  { id: 'T25', datetime: '2025-04-09 21:00', longitude: 120, term: '清明', yuan: '下元', dun: 'yang', ju: 7, day: '戊申', hour: '壬戌', zfRaw: 3, zsRaw: 2 },
  { id: 'T26', datetime: '2024-12-15 12:00', longitude: 120, term: '大雪', yuan: '上元', dun: 'yin', ju: 4, day: '癸丑', hour: '戊午', zfRaw: 8, zsRaw: 4 },
  { id: 'T27', datetime: '2025-06-21 23:30', longitude: 120, term: '夏至', yuan: '下元', dun: 'yin', ju: 6, day: '壬戌', hour: '庚子', zfRaw: 3, zsRaw: 6 },
  { id: 'T28', datetime: '2023-01-20 17:30', longitude: 120, term: '大寒', yuan: '下元', dun: 'yang', ju: 6, day: '戊寅', hour: '辛酉', zfRaw: 2, zsRaw: 9 },
];

describe('28+ 对抗样本与 10 项数学不变量回归', () => {
  it('拆补法 28 例：节气、三元、阴阳遁、局数、日时柱、旬首原始宫、值使未寄宫逐项匹配', () => {
    for (const row of DATASET_CHAIBU) {
      const c = computeQimenCoreChart({
        datetime: row.datetime,
        longitude: row.longitude,
        timezone: row.timezone ?? 'Asia/Shanghai',
        juMethod: 'chaibu',
      });
      expect(
        [c.ju.solarTerm, c.ju.yuan, c.ju.dun, c.ju.juNumber, c.pillars.day, c.pillars.hour, c.zhiFuPalaceRaw, c.zhiShiPalaceRaw],
        row.id
      ).toEqual([row.term, row.yuan, row.dun, row.ju, row.day, row.hour, row.zfRaw, row.zsRaw]);
    }
  });

  it('三法在关键边界的差异：茅山 120h 换元、置闰闰奇与拆补切节气互不混淆', () => {
    const m1 = computeQimenCoreChart({ datetime: '2025-04-09 20:30', longitude: 120, juMethod: 'maoshan' });
    expect([m1.ju.yuan, m1.ju.juNumber]).toEqual(['上元', 4]);
    const m2 = computeQimenCoreChart({ datetime: '2025-04-09 21:00', longitude: 120, juMethod: 'maoshan' });
    expect([m2.ju.yuan, m2.ju.juNumber]).toEqual(['中元', 1]);
    // 置闰 2025-06-21 23:30：真太阳时子初换日为壬戌日（甲子旬？壬戌在甲寅旬，idx=58，58%15=13）
    // 但置闰看 15 日符头槽位：该时刻尚未进入夏至槽，仍在芒种闰奇后接气下元阳 9 局
    const z1 = computeQimenCoreChart({ datetime: '2025-06-21 23:30', longitude: 120, juMethod: 'zhirun' });
    expect([z1.ju.effectiveTerm, z1.ju.yuan, z1.ju.dun, z1.ju.juNumber]).toEqual(['芒种', '下元', 'yang', 9]);
  });

  it('500 个伪随机盘面跑满 10 项数学不变量（三法混跑）', () => {
    const STAR_HOME: Record<string, number> = {
      天蓬: 1, 天芮: 2, 天冲: 3, 天辅: 4, 天禽: 5, 天心: 6, 天柱: 7, 天任: 8, 天英: 9,
    };
    const DOOR_RING = ['休门', '生门', '伤门', '杜门', '景门', '死门', '惊门', '开门'];
    const GOD_SEQ = ['值符', '螣蛇', '太阴', '六合', '白虎', '玄武', '九地', '九天'];
    const SANQI = ['戊', '己', '庚', '辛', '壬', '癸', '丁', '丙', '乙'];
    const CW = [1, 8, 3, 4, 9, 2, 7, 6];
    const CCW = [1, 6, 7, 2, 9, 4, 3, 8];
    const CHONG: Record<number, number> = { 1: 9, 9: 1, 2: 8, 8: 2, 3: 7, 7: 3, 4: 6, 6: 4, 5: 5 };

    let checkedCount = 0;
    let seed = 20261227;
    const rand = (n: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % n;
    };

    for (let i = 0; i < 500; i++) {
      const year = 1980 + rand(50);
      const month = 1 + rand(12);
      const day = 1 + rand(28);
      const hour = rand(24);
      const minute = rand(60);
      const lon = 80 + (rand(16000) / 100);
      const method = (['chaibu', 'zhirun', 'maoshan'] as const)[rand(3)]!;
      const pad = (n: number) => String(n).padStart(2, '0');
      const c = computeQimenCoreChart({
        datetime: `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}`,
        longitude: Number(lon.toFixed(2)),
        juMethod: method,
      });
      const byP = Object.fromEntries(c.palaces.map((p) => [p.luoshu, p]));
      const outer = [1, 2, 3, 4, 6, 7, 8, 9];

      // INV-1 九星全排列（外八宫）
      expect(new Set(outer.map((p) => byP[p].star)).size).toBe(8);
      // INV-2 八门环序
      const ring = CW.map((p) => byP[p].door);
      const iDoor = ring.indexOf('休门');
      expect([...ring.slice(iDoor), ...ring.slice(0, iDoor)]).toEqual(DOOR_RING);
      // INV-3 八神阳顺阴逆 + 值符神同宫
      const godRing = (c.ju.dun === 'yang' ? CW : CCW).map((p) => byP[p].god);
      const iGod = godRing.indexOf('值符');
      expect([...godRing.slice(iGod), ...godRing.slice(0, iGod)]).toEqual(GOD_SEQ);
      expect(byP[c.zhiFuPalace].god).toBe('值符');
      // INV-4 地盘三奇六仪
      expect(new Set(c.palaces.map((p) => p.earthStem)).size).toBe(9);
      for (let k = 0; k < 9; k++) {
        const p = c.ju.dun === 'yang' ? ((c.ju.juNumber - 1 + k) % 9) + 1 : (((c.ju.juNumber - 1 - k) % 9) + 9) % 9 + 1;
        expect(byP[p].earthStem).toBe(SANQI[k]);
      }
      // INV-5 天盘干与星本位守恒，寄干守恒
      for (const p of outer) {
        expect(byP[p].heavenStem).toBe(byP[STAR_HOME[byP[p].star]].earthStem);
      }
      expect(outer.filter((p) => byP[p].jiGanStem !== null)).toHaveLength(1);
      // INV-6 值符随时干
      const effH = c.pillars.hour[0] === '甲' ? c.xunYi : c.pillars.hour[0];
      const sgRaw = [1, 2, 3, 4, 5, 6, 7, 8, 9].find((p) => byP[p].earthStem === effH)!;
      expect(c.zhiFuPalace).toBe(sgRaw === 5 ? 2 : sgRaw);
      // INV-7 值使独立飞步公式
      const gzChars = '甲乙丙丁戊己庚辛壬癸';
      const bzChars = '子丑寅卯辰未申酉戌亥'; // 故意只用干支序推：直接用 hour stem/branch index 计算
      void bzChars;
      void gzChars;
      // 时干支序号 = 六十甲子表查（独立小循环）
      let hIdx = 0;
      while (!(hIdx % 10 === STEM_INDEX[c.pillars.hour[0]] && hIdx % 12 === BRANCH_INDEX[c.pillars.hour[1]])) hIdx++;
      let zs = c.zhiFuPalaceRaw;
      for (let s = 0; s < hIdx % 10; s++) zs = c.ju.dun === 'yang' ? (zs === 9 ? 1 : zs + 1) : (zs === 1 ? 9 : zs - 1);
      expect(c.zhiShiPalaceRaw).toBe(zs);
      expect(c.zhiShiPalace).toBe(zs === 5 ? 2 : zs);
      // INV-8/9 伏吟反吟一致
      if (c.isStarFuyin) for (const p of outer) expect(byP[p].heavenStem).toBe(byP[p].earthStem);
      if (c.isStarFanyin) for (const p of outer) expect(STAR_HOME[byP[p].star]).toBe(CHONG[p]);
      // INV-10 单一入墓/击刑/门迫/时空非全假
      for (const p of outer) {
        expect(byP[p].isGrave).toBe(CHANGSHENG_GRAVE[byP[p].heavenStem] === p);
        expect(byP[p].isDoorPressure).toBe(WX_RESTRICTS[DOOR_WX[byP[p].door]] === PALACE_WX[p]);
      }
      expect(c.palaces.some((p) => p.isVoid)).toBe(true);
      checkedCount++;
    }
    expect(checkedCount).toBe(500);
  });
});

const STEM_INDEX: Record<string, number> = { 甲: 0, 乙: 1, 丙: 2, 丁: 3, 戊: 4, 己: 5, 庚: 6, 辛: 7, 壬: 8, 癸: 9 };
const BRANCH_INDEX: Record<string, number> = { 子: 0, 丑: 1, 寅: 2, 卯: 3, 辰: 4, 巳: 5, 午: 6, 未: 7, 申: 8, 酉: 9, 戌: 10, 亥: 11 };
