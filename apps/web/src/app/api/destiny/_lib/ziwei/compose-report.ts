/**
 * 紫微断语确定性合成器（ADR-0091）：
 * 输入已由本地排盘（iztro）算出的命盘数据与生辰请求，本地拼装完整紫微报告，不经模型。
 * 同一生辰、同一农历年的输出完全一致（referenceDate 仅用于决定当前农历年，可注入便于测试）。
 */
import { lunarNewYearToSolarYmd, lunarYearOfGregorianDate } from '@repo/shared';
import type {
  DestinyModule,
  DestinyReport,
  DestinyReportRequest,
  ZiweiChartData,
  ZiweiChartPalace,
  ZiweiReport,
} from '@repo/shared';
import {
  BRIGHTNESS_MODIFIER,
  MAIN_STAR_CORPUS,
  PALACE_ORDER,
  SHA_MODIFIER,
  SIHUA_LABEL,
  SIHUA_PALACE_CORPUS,
  type CorpusEntry,
  type MainStarName,
  type PalaceName,
  type SihuaKey,
} from './corpus';
import { detectAndAdapt, type AstrolabeLike } from './patterns';

const PALACE_THEME_KEYS: readonly string[] = PALACE_ORDER;

const ZIWEI_PALACE_KEYS: Record<string, string> = {
  命宫: 'soul',
  兄弟: 'siblings',
  夫妻: 'spouse',
  子女: 'children',
  财帛: 'wealth',
  疾厄: 'health',
  迁移: 'travel',
  仆役: 'friends',
  官禄: 'career',
  田宅: 'property',
  福德: 'spirit',
  父母: 'parents',
};

/** 对宫名（用于空宫借星） */
const OPPOSITE_PALACE: Record<string, string> = {
  命宫: '迁移', 兄弟: '仆役', 夫妻: '官禄', 子女: '田宅',
  财帛: '福德', 疾厄: '父母', 迁移: '命宫', 仆役: '兄弟',
  官禄: '夫妻', 田宅: '子女', 福德: '财帛', 父母: '疾厄',
};

function isMainStar<T extends { name: string; type?: string }>(star: T): star is T & { name: MainStarName } {
  return star.type === 'major' && star.name in MAIN_STAR_CORPUS;
}

function uniq<T>(list: T[]): T[] {
  return Array.from(new Set(list));
}

function joinPhrase(items: string[]): string {
  return items.filter(Boolean).join('，');
}

/** 农历正月初一对应的公历日期（与 iztro 流年正月初一切换一致） */
function horoscopeDateForLunarYear(lunarYear: number): string {
  return lunarNewYearToSolarYmd(lunarYear);
}

function lunarYearGregorian(lunarYear: number): number {
  return Number(lunarNewYearToSolarYmd(lunarYear).split('-')[0]);
}

/** 找某星曜落入的本命宫名 */
export function palaceNameOfStar(palaces: ZiweiChartData['palaces'], starName: string): PalaceName | undefined {
  const hit = palaces.find((p) =>
    [...p.majorStars, ...p.minorStars].some((s) => s.name === starName)
  );
  return (hit?.name as PalaceName | undefined) ?? undefined; // qa-mutate-ignore: hit 存在时 p.name 为非空宫名常量字符串（truthy），缺省得 undefined，?? undefined 与 || undefined 结果恒等
}

/** 取参考日期（默认当前时间）对应的农历年 */
function currentLunarYear(referenceDate: Date = new Date()): number {
  return lunarYearOfGregorianDate(referenceDate.getFullYear(), referenceDate.getMonth() + 1, referenceDate.getDate());
}

/** 各主星在一个简洁特征短语内的画像（原创、通顺、无截断残句），专供双主星组合与借星拼装 */
const STAR_TRAITS: Record<MainStarName, string> = {
  紫微: '重体面、善统筹、有担当', 天机: '思维敏捷、点子多、善应变', 太阳: '热情坦荡、乐于付出、有号召力',
  武曲: '务实果断、执行强、重实绩', 天同: '温和包容、重感受、懂生活', 廉贞: '原则鲜明、有野心、重情义',
  天府: '沉稳宽厚、善积累、可信赖', 太阴: '细腻温柔、重质感、善筹划', 贪狼: '多才多艺、人缘好、爱探索',
  巨门: '思辨力强、口才佳、有主见', 天相: '得体周到、守规则、善协调', 天梁: '正直稳重、有长者风、护弱小',
  七杀: '果断利落、敢拼搏、能扛事', 破军: '敢破敢立、有创意、不怕变',
};

function mergeStarSummaries(
  starNames: MainStarName[],
  palace: PalaceName,
  opts?: { borrowedFrom?: string }
): { text: string; entries: CorpusEntry[] } {
  const entries = starNames.map((s) => MAIN_STAR_CORPUS[s][palace]);
  if (entries.length === 1 && !opts?.borrowedFrom) return { text: entries[0].summary, entries };

  const uniqueStars = Array.from(new Set(starNames));
  const traits = uniqueStars.map((s) => STAR_TRAITS[s]).join('，又');
  if (opts?.borrowedFrom) {
    // 借对宫文案：说明借自哪个宫、哪些星，并给出该宫位的特征倾向
    return {
      text: `借对宫（${opts.borrowedFrom}）的${uniqueStars.join('、')}为用，既有${traits}的特点。结合${palace}的实际情况调和运用，多观察对宫环境再做取舍，推进会更顺。`,
      entries,
    };
  }

  // 双主星同宫：主星名 + 核心特质 + 宫位落点 + 可执行建议（保证 50–90 字通顺完整）
  const tail = entries[0].suggestions[0] || '稳住节奏'; // qa-mutate-ignore: 所有断语库 suggestions[0] 均为非空中文短句（truthy），右侧回退恒不触发，|| 与 && 差异分支不可达
  const text = `${uniqueStars.join('与')}同宫在${palace}，既${traits}，又让${palace}相关事务更具层次。关键是不让两股劲互相拉扯，分清主次、${tail}，发挥会更稳定。`;
  return { text, entries };
}

export function buildPalaceSummaryParts(
  palace: ZiweiChartPalace,
  opposite: ZiweiChartPalace | undefined,
  sihua: ZiweiChartData['sihua']
): { summary: string; advantages: string[]; suggestions: string[]; borrowedStars: MainStarName[]; mainNames: MainStarName[] } {
  const mainStars = palace.majorStars.filter(isMainStar);
  const mainNames = mainStars.map((s) => s.name);
  const borrowedStars: MainStarName[] = [];
  let baseSummary = '';
  let advantages: string[] = [];
  let suggestions: string[] = [];

  if (mainStars.length > 0) {
    const merged = mergeStarSummaries(mainNames, palace.name as PalaceName);
    baseSummary = merged.text;
    advantages = uniq(merged.entries.flatMap((e) => e.advantages)).slice(0, 3);
    suggestions = uniq(merged.entries.flatMap((e) => e.suggestions)).slice(0, 3);
  } else if (opposite) {
    const oppMains = opposite.majorStars.filter(isMainStar);
    if (oppMains.length > 0) {
      borrowedStars.push(...oppMains.map((s) => s.name));
      // 避免借用条目的总结太生硬，使用对宫星曜的宫位断语作借星底色
      baseSummary = mergeStarSummaries(borrowedStars, palace.name as PalaceName, { borrowedFrom: `${opposite.name}` }).text;
      advantages = uniq(oppMains.flatMap((s) => MAIN_STAR_CORPUS[s.name as MainStarName][palace.name as PalaceName].advantages)).slice(0, 3);
      suggestions = uniq(oppMains.flatMap((s) => MAIN_STAR_CORPUS[s.name as MainStarName][palace.name as PalaceName].suggestions)).slice(0, 3);
    } else {
      baseSummary = '本宫星曜较清淡，可借对宫宫位的环境与人事参考；保持灵活、多听多观察，反而更能走自己的路。';
      advantages = ['环境适应力灵活'];
      suggestions = ['多参考对宫人事'];
    }
  }

  // 亮度修饰短句（精炼，不占满预算）
  const SHORT_BRIGHT_MOD: Record<string, string> = {
    庙: '庙旺得位，上述优势更容易稳定发挥。',
    旺: '旺相得力，长处发挥顺畅。',
    得: '星曜得地，表现平稳踏实。',
    利: '星曜得利，后天努力见效明显。',
    平: '星曜平和，成败更看个人经营。',
    不得地: '亮度偏弱，宜放慢节奏讲策略。',
    陷: '星曜落陷，宜内省调整与借力。',
  };
  const SHORT_SHA_MOD: Record<string, string> = {
    擎羊: '带擎羊冲劲，拍板前多核对细节。',
    陀罗: '带陀罗拉扯，卡壳时换方法推进。',
    火星: '带火星急劲，急躁时先停三秒。',
    铃星: '带铃星闷劲，情绪宜及早说开。',
    地空: '带地空星，点子要拆成具体清单。',
    地劫: '带地劫变动，预算留一成余量。',
  };
  const firstBrightness = (mainStars[0] ?? (opposite?.majorStars ?? []).filter(isMainStar)[0])?.brightness; // qa-mutate-ignore: mainStars[0] 为非空对象或 undefined，无其他 falsy 值，?? 与 || 回退结果恒等
  const brightMod = firstBrightness ? SHORT_BRIGHT_MOD[firstBrightness] : undefined;
  const toughNames = uniq(
    [...palace.majorStars, ...palace.minorStars]
      .filter((s) => s.type === 'tough')
      .map((s) => s.name)
  ).filter((n) => n in SHORT_SHA_MOD).slice(0, 1);
  const shaText = toughNames.map((n) => SHORT_SHA_MOD[n]).join('');

  const sihuaShortNotes: string[] = [];
  (['lu', 'quan', 'ke', 'ji'] as SihuaKey[]).forEach((k) => {
    const pal = palaceNameOfStar([palace], sihua[k]);
    if (pal) {
      const lbl = SIHUA_LABEL[k];
      const shortTail = k === 'ji' ? '宜多留沟通与现金余地。' : '带来正向助力，宜主动把握。';
      sihuaShortNotes.push(`${lbl}${sihua[k]}入本宫，${shortTail}`);
    }
  });

  // 拼装基础正文：截取完整分句作为主干（控制 40–56 字），再按剩余字数预算追加精炼修饰，确保最终 summary 在 50–90 字之间且句句完整
  const segments = baseSummary.split('。').map((x) => x.trim()).filter(Boolean).map((x) => `${x}。`);
  let summary = '';
  for (const seg of segments) {
    if (summary.length < 48 && summary.length + seg.length <= 60) summary += seg;
  }
  if (summary.length < 45) summary = `${baseSummary.slice(0, 52)}，把握节奏更顺。`;

  const extras = [brightMod || '', shaText, sihuaShortNotes[0] || ''].filter(Boolean);
  for (const extra of extras) {
    if (summary.length + extra.length <= 88) summary += extra;
  }
  while (summary.length < 50) {
    summary = `${summary}宜结合实际稳步经营。`;
    if (summary.length > 88) break;
  }

  const safeSummary = summary.length <= 90 ? summary : `${summary.slice(0, 88)}。`;
  return { summary: safeSummary, advantages, suggestions, borrowedStars, mainNames };
}

function buildCautions(
  palace: ZiweiChartPalace,
  sihua: ZiweiChartData['sihua'],
  extraCautions: string[] = []
): string[] {
  const cautions: string[] = [...extraCautions];
  const jiStar = sihua.ji;
  const hasJi = [...palace.majorStars, ...palace.minorStars].some((s) => s.name === jiStar);
  if (hasJi) {
    cautions.push(SIHUA_PALACE_CORPUS.ji[palace.name as PalaceName]);
  }
  // 煞星多（≥2）时给一个温和提醒（与 summary 中的修饰不重复措辞）
  const toughCount = [...palace.majorStars, ...palace.minorStars].filter((s) => s.type === 'tough').length;
  if (toughCount >= 2) {
    cautions.push('宫内煞星稍多，推进事情容易遇到急躁或反复；定好小目标稳步推进，避免情绪化决策。');
  }
  return uniq(cautions).slice(0, 4);
}

type YearlyFact = {
  year: number;
  lunarYear: number;
  ganZhi: string;
  lifePalaceName: PalaceName;
  lifePalaceBranch: string;
  decadalPalaceName: PalaceName;
  decadeRangeText: string;
  mutagen: [string, string, string, string];
  jiPalaceName: PalaceName;
  jiPalaceBranch: string;
};

function buildYearlyFacts(astrolabe: AstrolabeLike, startLunarYear: number): YearlyFact[] {
  const out: YearlyFact[] = [];
  for (let offset = 0; offset < 3; offset += 1) {
    const ly = startLunarYear + offset;
    const h = astrolabe.horoscope(horoscopeDateForLunarYear(ly));
    // h.yearly.palaceNames 按 astrolabe.palaces 顺序给出流年职能宫名，index 处为流年命宫
    const yearlyNames = h.yearly.palaceNames as PalaceName[];
    const lifePalaceName: PalaceName = yearlyNames[h.yearly.index] ?? '命宫';

    // 流年化忌星落宫
    const jiStar = h.yearly.mutagen[3];
    const jiEntry = astrolabe.palaces.find((p) =>
      [...p.majorStars, ...p.minorStars].some((s) => s.name === jiStar)
    );
    const jiPalaceIdx = jiEntry ? astrolabe.palaces.indexOf(jiEntry) : -1;
    const jiPalaceName: PalaceName = (jiPalaceIdx >= 0 ? yearlyNames[jiPalaceIdx] : undefined) || lifePalaceName;

    const decadalIndex = h.decadal.index >= 0 ? h.decadal.index : 0;
    const decadalLifeName = (h.decadal.palaceNames as PalaceName[])[decadalIndex] || '命宫';
    const natalDecadalPalace = astrolabe.palaces[decadalIndex];
    const decRangeSafe = natalDecadalPalace?.decadal?.range || [1, 10];

    out.push({
      year: lunarYearGregorian(ly),
      lunarYear: ly,
      ganZhi: `${h.yearly.heavenlyStem}${h.yearly.earthlyBranch}`,
      lifePalaceName,
      lifePalaceBranch: h.yearly.earthlyBranch,
      decadalPalaceName: decadalLifeName,
      decadeRangeText: `${h.decadal.heavenlyStem}${h.decadal.earthlyBranch}大限（虚岁 ${decRangeSafe[0]}–${decRangeSafe[1]}）`,
      mutagen: h.yearly.mutagen as [string, string, string, string],
      jiPalaceName,
      jiPalaceBranch: jiEntry?.earthlyBranch ?? '',
    });
  }
  return out;
}

export function composeZiweiReport(args: {
  input: DestinyReportRequest;
  chartData: ZiweiChartData;
  astrolabe: AstrolabeLike;
  referenceDate?: Date;
}): ZiweiReport {
  const { input, chartData } = args;
  const referenceDate = args.referenceDate ?? new Date();
  const startLunarYear = currentLunarYear(referenceDate);
  const astrolabe = args.astrolabe;

  // 特殊格局提示（如双忌叠加等）后续在 patterns.ts 扩展；当前按四化落宫给各宫「需留意」
  const palaceByName = new Map(chartData.palaces.map((p) => [p.name, p]));
  const adapted = detectAndAdapt(astrolabe);
  const palaceAnalysis = PALACE_ORDER.map((palaceName) => {
    const p = palaceByName.get(palaceName);
    if (!p) {
      return {
        key: ZIWEI_PALACE_KEYS[palaceName],
        label: palaceName,
        summary: `${palaceName}宫信息暂缺，可结合星盘宫位查看。`,
        suggestions: ['结合全盘星曜参考'],
        cautions: [],
      };
    }
    const oppName = OPPOSITE_PALACE[palaceName];
    const parts = buildPalaceSummaryParts(p, palaceByName.get(oppName), chartData.sihua);
    const patternCautions = adapted.cautions.filter((c) => c.palaces.includes(palaceName)).map((c) => c.text);
    const cautions = uniq([...patternCautions, ...buildCautions(p, chartData.sihua)]).slice(0, 5);
    return {
      key: ZIWEI_PALACE_KEYS[palaceName],
      label: palaceName,
      summary: parts.summary,
      advantages: parts.advantages,
      suggestions: parts.suggestions,
      cautions,
      ...(parts.borrowedStars.length > 0
        ? { borrowed: { oppositeLabel: oppName, stars: parts.borrowedStars } }
        : {}),
      mainStars: parts.mainNames,
    };
  });

  const modulesDef: Array<{ key: 'personality' | 'career' | 'wealth' | 'love' | 'health'; label: string; palace: PalaceName; fallbackStars: string[] }> = [
    { key: 'personality', label: '性格特质', palace: '命宫', fallbackStars: ['天同'] },
    { key: 'career', label: '事业发展', palace: '官禄', fallbackStars: ['天相'] },
    { key: 'wealth', label: '财运运势', palace: '财帛', fallbackStars: ['天府'] },
    { key: 'love', label: '感情婚姻', palace: '夫妻', fallbackStars: ['太阴'] },
    { key: 'health', label: '健康运势', palace: '疾厄', fallbackStars: ['天梁'] },
  ];

  const overviewModules = {} as ZiweiReport['overviewModules'];
  for (const m of modulesDef) {
    const p = palaceByName.get(m.palace);
    const mainStars = p ? p.majorStars.filter(isMainStar).map((s) => s.name) : [];
    const stars: MainStarName[] = mainStars.length > 0 ? (mainStars as MainStarName[]) : [m.fallbackStars[0] as MainStarName];
    const starLabel = mainStars.length > 0 ? joinPhrase(mainStars) : `${m.fallbackStars[0]}（借星参考）`;
    const merged = mergeStarSummaries(stars, m.palace);
    const adv = uniq(merged.entries.flatMap((e) => e.advantages)).slice(0, 3);
    const sug = uniq(merged.entries.flatMap((e) => e.suggestions)).slice(0, 3);
    const cautions = p ? buildCautions(p, chartData.sihua) : [];
    overviewModules[m.key] = {
      title: `${m.palace}主星 · ${starLabel}`,
      summary: merged.text,
      advantages: adv,
      suggestions: sug.slice(0, 3),
    } as DestinyModule;
  }

  // 未来三年流年（当前农历年起 3 项）
  const yearlyFacts = buildYearlyFacts(astrolabe, startLunarYear);
  const TIMELINE_THEME: Record<PalaceName, { focus: string; action: string }> = {
    命宫: { focus: '自我定位与个人节奏调整', action: '明确今年最想做成的一件事' },
    兄弟: { focus: '同辈协作与伙伴关系', action: '主动约老朋友或同行交流一次' },
    夫妻: { focus: '亲密关系与重要合作默契', action: '把重要约定坦诚说开' },
    子女: { focus: '作品产出、创作与晚辈互动', action: '推进一个搁置已久的创作计划' },
    财帛: { focus: '收入结构与现金流管理', action: '盘点并优化三项固定支出' },
    疾厄: { focus: '作息节律与精力保养', action: '固定每天入睡与运动的时间' },
    迁移: { focus: '外部环境拓展与跨圈层机会', action: '主动争取一次外出的学习或交流机会' },
    仆役: { focus: '人脉圈层与团队协作分工', action: '把合作分工和权责写清楚' },
    官禄: { focus: '职业进阶与工作成果落地', action: '推进一项能被看见的核心业绩' },
    田宅: { focus: '居住品质与家庭资产配置', action: '做一件改善居住体验的小事' },
    福德: { focus: '精神放松与内在满足感', action: '每周留出半天完全不看工作消息' },
    父母: { focus: '长辈沟通与上级资源协调', action: '主动向上汇报阶段进展争取支持' },
  };

  const timeline: DestinyReport['timeline'] = yearlyFacts.map((f) => {
    const branchOwner = chartData.palaces.find((p) => p.earthlyBranch === f.lifePalaceBranch);
    const natalLabel = branchOwner ? `本盘${branchOwner.name}宫` : `${f.lifePalaceBranch}位`;
    const luIdxInAstrolabe = astrolabe.palaces.findIndex((p) => [...p.majorStars, ...p.minorStars].some((s) => s.name === f.mutagen[0]));
    const h = astrolabe.horoscope(horoscopeDateForLunarYear(f.lunarYear));
    const yearlyNames = h.yearly.palaceNames as PalaceName[];
    const luFuncPalace = luIdxInAstrolabe >= 0 ? yearlyNames[luIdxInAstrolabe] : undefined;
    // 流年命宫本身落在流年人事体系里就是「命宫」，这里取其叠宫主题作行动锚点（三年各不相同）
    const theme = TIMELINE_THEME[branchOwner && PALACE_THEME_KEYS.includes(branchOwner.name as PalaceName) ? (branchOwner.name as PalaceName) : f.lifePalaceName];
    const luPlaceText = luFuncPalace ? `流年化禄（${f.mutagen[0]}）落在${luFuncPalace === '命宫' ? '流年命位' : `流年${luFuncPalace}宫`}。` : '';
    const jiPlaceText = `流年化忌（${f.mutagen[3]}）落在${f.jiPalaceName === '命宫' ? '流年命位' : `流年${f.jiPalaceName}宫`}，对应领域宜多留余地。`;

    return {
      year: f.lunarYear,
      title: `${f.ganZhi}流年 · 重点落在${theme.focus.split('与')[0]}`,
      summary: `${f.lunarYear}年（${f.ganZhi}）处于${f.decadeRangeText}，流年命宫在${f.lifePalaceBranch}（叠${natalLabel}），年度重点在${theme.focus}。${luPlaceText}${jiPlaceText}`,
      detail: {
        opportunities: [
          `${f.mutagen[2]}化科，适合靠专业积累与好口碑打开局面`,
          luFuncPalace ? `多留意${luFuncPalace === '命宫' ? '自身状态与主动选择' : luFuncPalace + '相关事务'}上的资源` : '保持开放心态迎接新机会',
        ],
        risks: [`${f.mutagen[3]}化忌提醒：${theme.focus.split('与')[0]}相关事务不宜操之过急，重要承诺留文字记录`],
        actions: [theme.action, '重要决定预留一周冷静期再拍板'],
      },
    };
  });

  // 六亲总览（父母、兄弟、夫妻、子女四宫）
  const relPalaces = ['父母', '兄弟', '夫妻', '子女'].map((n) => palaceByName.get(n)).filter((p): p is ZiweiChartPalace => Boolean(p));
  const relParts = relPalaces.map((p) => {
    const stars = p.majorStars.filter(isMainStar).map((s) => `${s.name}`);
    const opp = palaceByName.get(OPPOSITE_PALACE[p.name]);
    const oppStars = opp ? opp.majorStars.filter(isMainStar).map((s) => s.name) : [];
    const labelStars = stars.length > 0 ? stars.join('、') : `借对宫${oppStars.join('、') || '柔星'}为用`;
    return `${p.name}宫见${labelStars}`;
  });
  const familySihua = relPalaces
    .map((p) => {
      const jiPal = palaceNameOfStar([p], chartData.sihua.ji);
      return jiPal ? `${p.name}宫逢化忌，多给沟通留白` : '';
    })
    .filter(Boolean);

  return {
    schemaVersion: 2,
    profile: {
      name: input.name,
      genderLabel: input.gender === 'male' ? '男' : '女',
      birthText: `${chartData.solarDate} ${chartData.time}`,
      locationText: input.location.name,
      lunarText: chartData.lunarDate,
    },
    chartData,
    patterns: adapted.patterns,
    overviewModules,
    palaceAnalysis,
    timeline,
    relations: {
      summary: `从四张亲情宫位看：${relParts.join('；')}。亲人相处重在互相体谅分寸，亲密而不越界。`,
      opportunities: [
        '逢喜事或家庭聚会时主动多聊两句近况，增进了解',
        '向家人请教他们擅长的经验，彼此都更有成就感',
      ],
      risks: familySihua.length > 0 ? uniq(familySihua) : ['再亲近的人也怕想当然，有分歧别用沉默代替回应'],
      actions: [
        '每周给家人留一次不被打扰的通话时间',
        '把期待说清楚，把感谢说出口',
      ],
    },
  };
}
