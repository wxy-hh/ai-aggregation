import { describe, expect, it } from 'vitest';
import { buildQimenDualClock, computeQimenFourPillars, previewQimenTime } from '../clock-adapter';
import { buildZhiRunSchedule, determineQimenJu, getFuTouAndYuan } from '../ju';

describe('定局双时钟：复用 resolveBirthTime 的北京标准时与真太阳时', () => {
  it('2000 年立春交节 20:40:24 前后 5 分钟严格按北京标准时间切节气（经度不改节气）', () => {
    // 立春 2000-02-04 20:40:24（北京时间）
    const before = buildQimenDualClock({ datetime: '2000-02-04 20:35', longitude: 104.07 });
    const after = buildQimenDualClock({ datetime: '2000-02-04 20:45', longitude: 104.07 });
    expect(before.beijing.year).toBe(2000);
    expect(before.beijing.hour).toBe(20);
    expect(before.beijing.minute).toBe(35);
    const juBefore = determineQimenJu('chaibu', before.beijing, '壬辰');
    const juAfter = determineQimenJu('chaibu', after.beijing, '壬辰');
    expect(juBefore.solarTerm).toBe('大寒');
    expect(juBefore.dun).toBe('yang');
    expect(juBefore.juNumber).toBe(6);
    expect(juAfter.solarTerm).toBe('立春');
    expect(juAfter.dun).toBe('yang');
    expect(juAfter.juNumber).toBe(2);
    expect(juAfter.yuan).toBe('下元');
  });

  it('2000-02-04 20:45 在 120°、上海、成都、乌鲁木齐均定立春阳遁 2 局，年月日柱一致、时柱随各自真太阳时', () => {
    for (const lon of [120, 121.47, 104.07, 87.62]) {
      const clock = buildQimenDualClock({ datetime: '2000-02-04 20:45', longitude: lon });
      const pillars = computeQimenFourPillars(clock.beijing, clock.trueSolar);
      expect(pillars).toMatchObject({ year: '庚辰', month: '戊寅', day: '壬辰' });
      // 120/上海/成都真太阳时在 19:27–20:37（戌时）；乌鲁木齐真太阳时 18:21（酉时，壬日酉时为己酉）
      expect(pillars.hour).toBe(lon === 87.62 ? '己酉' : '庚戌');
      const ju = determineQimenJu('chaibu', clock.beijing, pillars.day);
      expect(ju).toMatchObject({ solarTerm: '立春', dun: 'yang', yuan: '下元', juNumber: 2 });
    }
  });

  it('1986 上海夏令时与 1990 香港无夏令时区分，isStandardTime 关闭扣减', () => {
    // 1986-05-06 04:20 上海墙上时钟在夏令时 → 北京标准时 03:20
    const sh = buildQimenDualClock({
      datetime: '1986-05-06 04:20',
      longitude: 121.47,
      timezone: 'Asia/Shanghai',
    });
    expect(sh.dstMinutes).toBe(60);
    expect(sh.beijing).toMatchObject({ year: 1986, month: 5, day: 6, hour: 3, minute: 20 });

    // 香港 1990 未实行夏令时 → 不扣 60 分钟
    const hk = buildQimenDualClock({
      datetime: '1990-06-22 00:15',
      longitude: 114.17,
      timezone: 'Asia/Hong_Kong',
    });
    expect(hk.dstMinutes).toBe(0);
    expect(hk.beijing).toMatchObject({ month: 6, day: 22, hour: 0, minute: 15 });

    // 关闭夏令时开关
    const off = buildQimenDualClock({
      datetime: '1986-05-06 04:20',
      longitude: 121.47,
      timezone: 'Asia/Shanghai',
      isStandardTime: true,
    });
    expect(off.dstMinutes).toBe(0);
    expect(off.beijing.hour).toBe(4);
  });

  it('1990 北京夏令时 00:15 扣至前一日 23:15（北京标准时未到次日，真太阳时未过 23:00 不换日）', () => {
    const clock = buildQimenDualClock({
      datetime: '1990-06-22 00:15',
      longitude: 116.41,
      timezone: 'Asia/Shanghai',
    });
    expect(clock.beijing).toMatchObject({ month: 6, day: 21, hour: 23, minute: 15 });
    const pillars = computeQimenFourPillars(clock.beijing, clock.trueSolar);
    // 真太阳时约 22:59，未到 23:00，日柱仍为丁巳
    expect(pillars.day).toBe('丁巳');
    expect(pillars.hour).toBe('辛亥');
  });

  it('真太阳时 23:00 晚子时换日：癸未日 23:30 换为甲申日且时柱按次日五鼠遁起甲子', () => {
    const clock = buildQimenDualClock({ datetime: '2025-03-15 23:30', longitude: 120 });
    const pillars = computeQimenFourPillars(clock.beijing, clock.trueSolar);
    expect(pillars.day).toBe('甲申');
    expect(pillars.hour).toBe('甲子');
    const ft = getFuTouAndYuan(pillars.day);
    expect(ft.yuan).toBe('中元');
    const ju = determineQimenJu('chaibu', clock.beijing, pillars.day);
    // 惊蛰中元阳遁 7 局
    expect(ju).toMatchObject({ solarTerm: '惊蛰', dun: 'yang', yuan: '中元', juNumber: 7 });
  });

  it('乌鲁木齐 23:10 北京时已过子初，但真太阳时仅 20:46，日柱不换日仍用壬辰', () => {
    const clock = buildQimenDualClock({ datetime: '2000-02-04 23:10', longitude: 87.62 });
    expect(clock.beijing.hour).toBe(23);
    expect(clock.trueSolar.hour).toBe(20);
    const pillars = computeQimenFourPillars(clock.beijing, clock.trueSolar);
    expect(pillars.day).toBe('壬辰');
    const ju = determineQimenJu('chaibu', clock.beijing, pillars.day);
    // 若误用北京时日干支会在子初换癸巳（中元 5 局），此处必须仍为下元 2 局
    expect(ju.yuan).toBe('下元');
    expect(ju.juNumber).toBe(2);
  });

  it('茅山法按精确小时差每 120h 一元（119.69h 上元 4 局，120.19h 中元 1 局，240h 临界点切换下元）', () => {
    const c1 = buildQimenDualClock({ datetime: '2025-04-09 20:30', longitude: 120 });
    expect(determineQimenJu('maoshan', c1.beijing, '戊申')).toMatchObject({
      solarTerm: '清明',
      yuan: '上元',
      juNumber: 4,
    });
    const c2 = buildQimenDualClock({ datetime: '2025-04-09 21:00', longitude: 120 });
    expect(determineQimenJu('maoshan', c2.beijing, '戊申')).toMatchObject({
      solarTerm: '清明',
      yuan: '中元',
      juNumber: 1,
    });
    const c3 = buildQimenDualClock({ datetime: '2025-04-14 20:49', longitude: 120 }); // 交节 4/4 20:48:36 + 240h 之后
    const ju3 = determineQimenJu('maoshan', c3.beijing, '丁未');
    expect(ju3.yuan).toBe('下元');
    expect(ju3.juNumber).toBe(7);
  });

  it('置闰法：2024 闰大雪与 2025 夏至后接气窗口不提前跳节气，且日界跟真太阳时 23:00', () => {
    const cLeap = buildQimenDualClock({ datetime: '2024-12-15 12:00', longitude: 120 });
    expect(determineQimenJu('zhirun', cLeap.beijing, '癸丑', cLeap.trueSolar)).toMatchObject({
      effectiveTerm: '大雪',
      isLeapTerm: true,
      zhiRunStatus: 'runqi',
      juNumber: 4,
      dun: 'yin',
    });
    // 2025-06-21 23:30 北京时与真太阳时均在子初后，换日进入新日干支，置闰仍属芒种闰奇下元（9 局）
    const cJieqi = buildQimenDualClock({ datetime: '2025-06-21 23:30', longitude: 120 });
    const juJ = determineQimenJu('zhirun', cJieqi.beijing, '壬戌', cJieqi.trueSolar);
    expect(juJ).toMatchObject({
      solarTerm: '夏至',
      effectiveTerm: '芒种',
      isLeapTerm: false,
      zhiRunStatus: 'jieqi',
      yuan: '下元',
      juNumber: 9,
      dun: 'yang',
    });
    // 2023-01-20 17:30 大寒交节后 1 小时仍在小寒接气窗口（小寒下元 5 局），不提前跳大寒
    const c2023 = buildQimenDualClock({ datetime: '2023-01-20 17:30', longitude: 120 });
    expect(determineQimenJu('zhirun', c2023.beijing, '戊寅', c2023.trueSolar)).toMatchObject({
      effectiveTerm: '小寒',
      zhiRunStatus: 'jieqi',
      juNumber: 5,
    });
  });

  it('2020–2028 年置闰 15 日周期连续 228 个无断层，闰大雪落在 2021/2024/2027 年 12 月', () => {
    const slots = buildZhiRunSchedule(2020, 2028);
    expect(slots).toHaveLength(228);
    for (let i = 1; i < slots.length; i++) {
      expect(slots[i].startDayMs - slots[i - 1].startDayMs).toBe(15 * 86400000);
    }
    const leaps = slots.filter((s) => s.isLeap);
    expect(leaps.map((s) => s.termName)).toEqual(['大雪', '大雪', '大雪']);
    expect(leaps.map((s) => new Date(s.startDayMs).getUTCFullYear())).toEqual([2021, 2024, 2027]);
  });

  it('previewQimenTime 客户端预演与服务端共用同一真太阳时日柱与时柱', () => {
    const preview = previewQimenTime('2025-03-15 23:30', 120, 'Asia/Shanghai', false);
    expect(preview.dayGanZhi).toBe('甲申');
    expect(preview.hourGanZhi).toBe('甲子');
    // 东经 120° 真太阳时经度修正 0，均时差约 -10 分钟 → 23:20，仍属子时
    expect(preview.trueSolarText).toMatch(/^2025-03-15 23:/);
    expect(preview.shiChen).toBe('子时');
  });

  it('非法起局时间格式与非有限经度拒绝', () => {
    expect(() => buildQimenDualClock({ datetime: '2025/03/15 23:30', longitude: 120 })).toThrow();
    expect(() => buildQimenDualClock({ datetime: '2025-03-15 23:30Z', longitude: 120 })).toThrow();
  });
});
