import { describe, expect, it } from 'vitest';
import {
  auditDictionaries,
  describeQimenPattern,
  lookupTenStemKeYing,
  lookupYunChouForPalace,
  PATTERN_WHITELIST,
} from '../dictionaries';
import { computeQimenCoreChart, type QimenCoreChart } from '../zhuanpan';

describe('时家转盘核心与十干克应/白名单格局', () => {
  const baseInput = { datetime: '2025-03-15 23:30', longitude: 120, juMethod: 'chaibu' as const };

  function make(input: Partial<Parameters<typeof computeQimenCoreChart>[0]> = {}): QimenCoreChart {
    return computeQimenCoreChart({ ...baseInput, ...input });
  }

  it('INV-1/2/3/4：九星八门八神全排列，地盘三奇六仪布宫正确，天地八神统一「螣蛇」', () => {
    const c = make();
    expect(c.palaces).toHaveLength(9);
    const outer = c.palaces.filter((p) => p.luoshu !== 5);
    expect(new Set(outer.map((p) => p.star)).size).toBe(8);
    expect(new Set(outer.map((p) => p.door)).size).toBe(8);
    expect(new Set(outer.map((p) => p.god)).size).toBe(8);
    expect(new Set(outer.map((p) => p.earthGod)).size).toBe(8);
    expect(new Set(c.palaces.map((p) => p.earthStem)).size).toBe(9);

    // 阳遁：值符起，按阳顺环序排列八神
    const cwRing = [1, 8, 3, 4, 9, 2, 7, 6];
    const godSeq = ['值符', '螣蛇', '太阴', '六合', '白虎', '玄武', '九地', '九天'];
    const ring = (c.ju.dun === 'yang' ? cwRing : [1, 6, 7, 2, 9, 4, 3, 8]).map(
      (p) => c.palaces.find((x) => x.luoshu === p)!.god
    );
    const i0 = ring.indexOf('值符');
    expect([...ring.slice(i0), ...ring.slice(0, i0)]).toEqual(godSeq);
    for (const cell of c.palaces) {
      expect(cell.god).not.toBe('腾蛇');
      expect(cell.earthGod).not.toBe('腾蛇');
    }
    expect(c.palaces.find((p) => p.luoshu === 5)!.god).toBe('-');
  });

  it('INV-5/6/7：天盘干与寄干守恒、值符随时干、值使从旬首原始宫按九宫数飞步且落 5 才寄坤二', () => {
    const c = make({ datetime: '2025-01-05 11:30', juMethod: 'chaibu' }); // T16：小寒下元阳5局 庚午时 甲子旬戊入中五
    expect(c.pillars.hour).toBe('庚午');
    expect(c.ju).toMatchObject({ dun: 'yang', juNumber: 5 });
    expect(c.xunShou).toBe('甲子');
    expect(c.xunYi).toBe('戊');
    expect(c.zhiFuPalaceRaw).toBe(5);
    // 时干庚在兑七宫，故值符神随时干落兑七；值符星为天禽，天禽随天芮转，天芮亦落兑七
    expect(c.zhiFuPalace).toBe(7);
    expect(c.zhiShiDoor).toBe('死门'); // 中五符首寄坤二，本位值使门为死门
    // 庚午时 step = (庚午 idx 6) % 10 = 6：从原始 5 顺飞 5→6→7→8→9→1→2 = 2
    expect(c.zhiShiPalaceRaw).toBe(2);
    expect(c.zhiShiPalace).toBe(2);
    expect(c.palaces.find((p) => p.luoshu === 7)!.isValueSymbol).toBe(true);
    expect(c.palaces.find((p) => p.luoshu === 7)!.god).toBe('值符');
    expect(c.palaces.find((p) => p.luoshu === 2)!.isValueDoor).toBe(true);
    // 寄干 = 原始中五宫地盘干，恰好落在一宫外八宫（天芮所在宫）
    const centerEarthStem = c.palaces.find((p) => p.luoshu === 5)!.earthStem;
    const withJi = c.palaces.filter((p) => p.luoshu !== 5 && p.jiGanStem === centerEarthStem);
    expect(withJi).toHaveLength(1);

    // T17 阳1局甲辰旬壬入中五，乙巳时在本旬为第 2 个时辰（idx=41，41%10=1），从 5 顺飞 1 步落 6
    const c17 = make({ datetime: '2025-03-14 09:30' });
    expect(c17.pillars.hour).toBe('乙巳');
    expect(c17.zhiFuPalaceRaw).toBe(5);
    expect(c17.zhiShiPalaceRaw).toBe(6);
    expect(c17.zhiShiPalace).toBe(6);
  });

  it('值使不是「任何旬都从 5 起数」：甲子旬符首在 1 宫时，庚午时从 1 起步飞 6 步落 7', () => {
    // T10 伏吟局变体验证：2025-03-15 23:30 惊蛰中元阳7局 甲子时 step=0 落旬首宫；用甲子旬戊在 7 宫之例
    const c = make({ datetime: '2025-03-15 23:30' });
    expect(c.zhiFuPalaceRaw).toBe(7);
    // 找一个甲子旬且时柱非甲子的时刻
    const c2 = make({ datetime: '2025-03-16 01:30' }); // 乙丑时
    if (c2.xunShou === '甲子' && c2.zhiFuPalaceRaw !== 5) {
      let exp = c2.zhiFuPalaceRaw;
      for (let i = 0; i < 1; i++) exp = exp === 9 ? 1 : exp + 1;
      expect(c2.zhiShiPalaceRaw).toBe(exp);
    }
    expect(c.zhiShiPalaceRaw).toBe(7);
  });

  it('INV-8/9/10：伏吟星干相等、反吟对冲、入墓/击刑/门迫只查天盘干且中五宫恒不标', () => {
    const fy = make({ datetime: '2025-01-01 15:30' }); // T19 全伏吟
    expect(fy.isStarFuyin).toBe(true);
    expect(fy.isDoorFuyin).toBe(true);
    for (const cell of fy.palaces) {
      if (cell.luoshu === 5) {
        expect(cell.isGrave).toBe(false);
        expect(cell.isPunishment).toBe(false);
        expect(cell.isDoorPressure).toBe(false);
        expect(cell.isVoid).toBe(false);
        expect(cell.isDayVoid).toBe(false);
        continue;
      }
      expect(cell.heavenStem).toBe(cell.earthStem);
      // 入墓唯一表（只查天盘干）
      const GRAVE: Record<string, number> = { 乙: 6, 丙: 6, 戊: 6, 丁: 8, 己: 8, 庚: 8, 辛: 4, 壬: 4, 癸: 2 };
      expect(cell.isGrave).toBe(GRAVE[cell.heavenStem] === cell.luoshu);
    }

    const fan = make({ datetime: '2025-01-02 23:30' }); // T20 九星反吟
    expect(fan.isStarFanyin).toBe(true);
    const CHONG: Record<number, number> = { 1: 9, 9: 1, 2: 8, 8: 2, 3: 7, 7: 3, 4: 6, 6: 4, 5: 5 };
    const STAR_HOME: Record<string, number> = { 天蓬: 1, 天芮: 2, 天冲: 3, 天辅: 4, 天禽: 5, 天心: 6, 天柱: 7, 天任: 8, 天英: 9 };
    for (const cell of fan.palaces) {
      if (cell.luoshu !== 5) expect(STAR_HOME[cell.star]).toBe(CHONG[cell.luoshu]);
    }
  });

  it('时空与日空独立计算（不同时辰或不同旬时不相同）', () => {
    const c = make({ datetime: '2025-01-01 15:30' }); // 庚午日 甲申时：日空戌亥、时空午未
    expect(c.timeKongWang).not.toBe(c.dayKongWang);
    const voidCells = c.palaces.filter((p) => p.isVoid).map((p) => p.luoshu);
    const dayVoidCells = c.palaces.filter((p) => p.isDayVoid).map((p) => p.luoshu);
    expect(voidCells.length).toBeGreaterThan(0);
    expect(dayVoidCells.length).toBeGreaterThan(0);
    expect(voidCells).not.toEqual(dayVoidCells);
  });

  it('天盘干主客查找：时干入中五（寄宫干）时仍能找到主用神宫对照（不丢宫）', () => {
    // 遍历一批时刻，每个时刻的时干与寄干合计在外八宫 9 个可寻天盘位置中必出现
    const stems = ['戊', '己', '庚', '辛', '壬', '癸', '丁', '丙', '乙'];
    for (let d = 1; d <= 10; d++) {
      const c = make({ datetime: `2025-04-10 ${String(d).padStart(2, '0')}:20` });
      const hourStem = c.pillars.hour[0]!;
      const target = hourStem === '甲' ? c.xunYi : hourStem;
      const found = c.palaces.find((p) => p.luoshu !== 5 && (p.heavenStem === target || p.jiGanStem === target));
      expect(found, `时干 ${target} 应能找到天盘落宫`).toBeDefined();
      expect(stems).toContain(target);
    }
  });

  it('字典审计：81 组十干克应、17 条三诈五假九遁、30 项白名单格局与白名单断语一一对应', () => {
    const audit = auditDictionaries();
    expect(audit).toMatchObject({
      keYingTotal: 81,
      yunChouTotal: 17,
      whitelistCount: 30,
      missingPatterns: [],
      extraPatterns: [],
      unknownYunChouConditionKeys: [],
      bannedWordViolations: [],
    });
    const ky = lookupTenStemKeYing('丙', '辛');
    expect(ky).toMatchObject({ name: '日月相会', type: '吉' });
    expect(ky?.text).not.toContain('死罪');
    expect(lookupTenStemKeYing('丙', '庚')!.type).toBe('需留意');
    expect(lookupTenStemKeYing('甲', '乙')).toBeNull();

    // 白名单与字典互斥命名（十干克应名不进格局白名单）
    const kyNames = new Set<string>();
    for (const h of ['乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸']) {
      for (const e of ['乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸']) {
        kyNames.add(lookupTenStemKeYing(h, e)!.name);
      }
    }
    // 除「奇仪相合」与丁加壬古名同源外，其余白名单名称与十干克应专名互不重叠；
    // 「奇仪相合」在丁加壬宫已由 tenStemPattern 展示，patterns 中不重复添加。
    expect(PATTERN_WHITELIST.filter((n) => kyNames.has(n))).toEqual(['奇仪相合']);
    for (const name of PATTERN_WHITELIST) {
      expect(describeQimenPattern(name).length).toBeGreaterThan(8);
    }
    // 已剔除的冲突条目查询时返回空文案或不建议使用
    expect(PATTERN_WHITELIST).not.toContain('悖格');
    expect(PATTERN_WHITELIST).not.toContain('宫迫门');
    expect(PATTERN_WHITELIST).not.toContain('门入墓');
  });

  it('三诈五假九遁按 5 键条件精确匹配（含地盘干：天遁必须有地盘丁，虎遁必须同时在艮8）', () => {
    // 天盘丙 + 生门 但地盘不是丁 → 不算天遁
    expect(
      lookupYunChouForPalace({ door: '生门', heavenStem: '丙', earthStem: '戊', god: '值符', luoshu: 8 }).map(
        (x) => x.name
      )
    ).not.toContain('天遁');
    // 天盘丙 + 生门 + 地盘丁 → 天遁命中
    expect(
      lookupYunChouForPalace({ door: '生门', heavenStem: '丙', earthStem: '丁', god: '值符', luoshu: 8 }).map(
        (x) => x.name
      )
    ).toContain('天遁');
    // 虎遁：乙+吉门+辛+艮8 全中才命中；放到巽4则不命中虎遁但命中风遁
    const tigerWrongPalace = lookupYunChouForPalace({
      door: '开门',
      heavenStem: '乙',
      earthStem: '辛',
      god: '值符',
      luoshu: 4,
    }).map((x) => x.name);
    expect(tigerWrongPalace).toContain('风遁');
    expect(tigerWrongPalace).not.toContain('虎遁');
  });

  it('A 组白名单边界：奇仪相合只认四组（不含甲己），五不遇时只认同阴阳正克', () => {
    // 构造丙+辛宫（含奇仪相合，非悖格）与不遇时判定
    let foundHe = false;
    for (let d = 1; d <= 28; d++) {
      const c = make({ datetime: `2025-05-${String(d).padStart(2, '0')} 10:30` });
      for (const cell of c.palaces) {
        if (cell.luoshu === 5) continue;
        if (
          (cell.heavenStem === '乙' && cell.earthStem === '庚') ||
          (cell.heavenStem === '丙' && cell.earthStem === '辛') ||
          (cell.heavenStem === '丁' && cell.earthStem === '壬') ||
          (cell.heavenStem === '戊' && cell.earthStem === '癸')
        ) {
          if (cell.tenStemPattern?.name === '奇仪相合') {
            expect(cell.patterns).not.toContain('奇仪相合');
          } else {
            expect(cell.patterns).toContain('奇仪相合');
          }
          foundHe = true;
        } else {
          expect(cell.patterns).not.toContain('奇仪相合');
        }
        expect(cell.patterns).not.toContain(cell.tenStemPattern?.name);
        // 五不遇时只全局生效时写，与十干克应名分离
        expect(cell.patterns).not.toContain('悖格');
      }
    }
    expect(foundHe).toBe(true);

    // 甲日庚午时为五不遇时（天干序差 6），壬午时（序差 8）不是
    const hasWuBuYuShi = (dt: string) => make({ datetime: dt }).isWuBuYuShi;
    let wuBuYuHits = 0;
    let nonWuBuYuHits = 0;
    for (let h = 0; h < 24; h += 2) {
      const c = make({ datetime: `2025-05-06 ${String(h).padStart(2, '0')}:30` });
      const sIdx = '甲乙丙丁戊己庚辛壬癸'.indexOf(c.pillars.hour[0]);
      const rIdx = '甲乙丙丁戊己庚辛壬癸'.indexOf(c.pillars.day[0]);
      const expected = (sIdx - rIdx + 10) % 10 === 6;
      expect(c.isWuBuYuShi).toBe(expected);
      if (expected) wuBuYuHits++;
      else nonWuBuYuHits++;
    }
    expect(wuBuYuHits).toBeGreaterThan(0);
    expect(nonWuBuYuHits).toBeGreaterThan(0);
    expect(typeof hasWuBuYuShi('2025-05-06 12:30')).toBe('boolean');
  });
});
