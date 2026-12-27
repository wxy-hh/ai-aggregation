/**
 * zhiji-bazi 适配器（只经根入口调用，不改源码、不用其历法、不透出喜忌与病药文案）。
 * 天干地支拼音编码与 zhiji-bazi 内部编码一致（午为 `wu_dz`）。
 */
import {
  analyzePattern,
  analyzeYongShenFromBaZi,
  buildBaZiFromPillars,
  determineStrength,
  formationStateLabel,
  formationTag,
  preciseName,
} from 'zhiji-bazi';
import type { DiZhi } from 'zhiji-bazi';
import type { TianGan } from 'zhiji-bazi';
import type { BaziStrengthLevel } from '../bazi-analysis-types';
import type { FiveElementKey } from '../bazi-chart';

const STEM_TO_CODE: Record<string, TianGan> = {
  甲: 'jia',
  乙: 'yi',
  丙: 'bing',
  丁: 'ding',
  戊: 'wu',
  己: 'ji',
  庚: 'geng',
  辛: 'xin',
  壬: 'ren',
  癸: 'gui',
};

const BRANCH_TO_CODE: Record<string, DiZhi> = {
  子: 'zi',
  丑: 'chou',
  寅: 'yin',
  卯: 'mao',
  辰: 'chen',
  巳: 'si',
  午: 'wu_dz',
  未: 'wei',
  申: 'shen',
  酉: 'you',
  戌: 'xu',
  亥: 'hai',
};

const USEFUL_METHOD_MAX_LEN = 80;

function stemToCode(stem: string): TianGan {
  const code = STEM_TO_CODE[stem];
  if (!code) throw new Error(`无法识别的天干：${stem}`);
  return code;
}

function branchToCode(branch: string): DiZhi {
  const code = BRANCH_TO_CODE[branch];
  if (!code) throw new Error(`无法识别的地支：${branch}`);
  return code;
}

export type ZhijiCoreResult = {
  strength: { level: BaziStrengthLevel; deLing: boolean; deDi: boolean; deShi: boolean };
  structure: { name: string; formation: string };
  useful: { element: FiveElementKey; method: string };
};

/** 用本项目排好的四柱干支调 zhiji 判定身强弱、格局、用神 */
export function analyzeCoreWithZhiji(pillars: ReadonlyArray<{ stem: string; branch: string }>): ZhijiCoreResult {
  if (pillars.length < 4) {
    throw new Error('八字判定至少需要四柱干支');
  }
  const [year, month, day, hour] = pillars.map((p) => ({
    tianGan: stemToCode(p.stem),
    diZhi: branchToCode(p.branch),
  }));

  const bazi = buildBaZiFromPillars({
    yearPillar: year,
    monthPillar: month,
    dayPillar: day,
    hourPillar: hour,
    isMale: null,
  });

  const strength = determineStrength({
    dayMaster: day.tianGan,
    monthBranch: month.diZhi,
    allPillars: [year, month, day, hour],
    bazi,
  });
  const yong = analyzeYongShenFromBaZi(bazi);
  const pattern = analyzePattern({ bazi, strength });

  // 不透出喜神、忌神、仇神，也不透出 disease / medicine / reasoning 文本
  const method = yong.method.slice(0, USEFUL_METHOD_MAX_LEN);
  const formation = formationTag(pattern) || formationStateLabel(pattern.formationState);

  return {
    strength: {
      level: strength.level,
      deLing: strength.deLing,
      deDi: strength.deDi,
      deShi: strength.deShi,
    },
    structure: {
      name: preciseName(pattern, yong.method),
      formation,
    },
    useful: {
      element: yong.yongShen as FiveElementKey,
      method,
    },
  };
}
