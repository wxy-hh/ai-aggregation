/**
 * qa-suggestions.ts —— 星语问答 · 3 条动态追问芯片（ADR-0095 第 18 条）
 *
 * 纯函数、零副作用：按本盘真实结构确定性生成 3 条互不相同的自然问题：
 * - 第 1 条优先围绕关注主题 topic（topic 无对应数据时落入通用优先序）；
 * - 其余槽位按 ①未用过的空 7/10 宫飞宫 → ②格局 → ③最强行运（非月亮优先）→
 *   ④命主星飞宫或主导元素失衡 → ⑤日月落座/最强相位安全兜底，恰好补足 3 条；
 * - 无宫位档绝不提上升、天顶、宫位数或宫主星，空宫只问宫主飞宫不杜撰宫内行星。
 */

import type { AstrologyChartFacts, PlanetBody } from '@repo/destiny-engine/astrology';
import type { AstrologyChartAnalysis, ChartPattern } from '@repo/destiny-engine/astrology';
import type { ZodiacElement } from '@repo/destiny-engine/astrology';
import { PLANET_CN, ZODIAC_CN } from '@repo/destiny-engine/astrology';

type GuideTopic = 'self' | 'love' | 'career' | 'recent' | null;

const ELEMENT_CN: Record<ZodiacElement, string> = {
  fire: '火象',
  earth: '土象',
  air: '风象',
  water: '水象',
};

const PATTERN_CN: Record<ChartPattern['kind'], string> = {
  grandCross: '大十字格局',
  tSquare: 'T 三角格局',
  grandTrine: '大三角格局',
  stellium: '群星汇聚',
};

function patternQuestion(p: ChartPattern): string {
  if (p.kind === 'stellium') {
    return `我的${PATTERN_CN[p.kind]}集中在${p.sign ? ZODIAC_CN[p.sign] : '同一星座'}，这会带来什么样的表达倾向？`;
  }
  return `盘里的${PATTERN_CN[p.kind]}在我的日常选择和关系里会怎样表现？`;
}

export function buildAstrologyGuideQuestions(
  facts: AstrologyChartFacts,
  analysis: AstrologyChartAnalysis,
  topic: GuideTopic
): string[] {
  const hasHouses =
    facts.dataCompleteness === 'with-houses' && facts.houses.length > 0;
  const planetOf = (body: PlanetBody) => facts.planets.find((p) => p.body === body);
  const sunSign = planetOf('sun')?.sign ?? null; // qa-mutate-ignore: 星座枚举为非空字符串或 null/undefined，?? 与 || 均回退 null
  const moonSign = planetOf('moon')?.sign ?? null; // qa-mutate-ignore: 星座枚举为非空字符串或 null/undefined，?? 与 || 均回退 null
  const venusSign = planetOf('venus')?.sign ?? null; // qa-mutate-ignore: 星座枚举为非空字符串或 null/undefined，?? 与 || 均回退 null
  const mcSign = facts.angles.midheaven.sign;

  const isHouseEmpty = (num: number) =>
    hasHouses && !facts.planets.some((p) => p.house === num && p.sign !== null);

  const rulerEntryOf = (num: number) => analysis.houseRulers.find((h) => h.house === num) ?? null;

  // 各类候选问题（带标签，便于避免同槽位重复）
  type Item = { key: string; text: string };
  const loveFly = (): Item | null => {
    if (!hasHouses) return null;
    const r7 = rulerEntryOf(7);
    if (!r7) return null;
    const where = r7.placementHouse ? `飞入第 ${r7.placementHouse} 宫` : '的落点';
    return {
      key: 'fly7',
      text: isHouseEmpty(7)
        ? `我的 7 宫是空宫，宫主星${PLANET_CN[r7.ruler]}${where}，亲密关系该从哪里看懂自己？`
        : `我的 7 宫主${PLANET_CN[r7.ruler]}${where}，这会影响我怎样的伴侣模式？`,
    };
  };
  const careerFly = (): Item | null => {
    if (!hasHouses) return null;
    const r10 = rulerEntryOf(10);
    if (!r10) return null;
    const where = r10.placementHouse ? `落在第 ${r10.placementHouse} 宫` : '的落点';
    return {
      key: 'fly10',
      text: isHouseEmpty(10)
        ? `我的 10 宫是空宫，宫主星${PLANET_CN[r10.ruler]}${where}，事业发展更适合走哪条路？`
        : `我的 10 宫主${PLANET_CN[r10.ruler]}${where}，我的事业发力点在哪里？`,
    };
  };
  const selfRulerQ = (): Item | null => {
    if (!hasHouses || !analysis.chartRuler) return null;
    const cr = analysis.chartRuler;
    const where = cr.placementHouse ? `落在第 ${cr.placementHouse} 宫` : '的落点';
    return {
      key: 'selfRuler',
      text: `我的命主星${PLANET_CN[cr.ruler]}${where}，它怎样塑造我的行动方式？`,
    };
  };
  const dominantMismatchQ = (): Item | null => {
    if (!analysis.dominantMismatch || !analysis.dominantElement || !sunSign) return null;
    return {
      key: 'mismatch',
      text: `我的${ELEMENT_CN[analysis.dominantElement]}能量最突出，却和太阳落${ZODIAC_CN[sunSign]}的气质不完全一致，日常会有什么拉扯？`,
    };
  };
  const transitQ = (): Item | null => {
    const nonMoon = facts.transits.find((t) => t.transitingBody !== 'moon');
    const first = nonMoon ?? facts.transits[0];
    if (!first) return null;
    return {
      key: `transit:${first.transitingBody}:${first.aspect}:${first.natalTarget}`,
      text: `本周行运${PLANET_CN[first.transitingBody]}触碰我的本命${PLANET_CN[first.natalTarget]}，这周节奏上适合留意什么？`,
    };
  };
  const patternItem = analysis.patterns[0]
    ? { key: `pattern:${analysis.patterns[0].id}`, text: patternQuestion(analysis.patterns[0]) }
    : null;

  const loveTopicQ = (): Item => {
    const fly = loveFly();
    if (fly && isHouseEmpty(7)) return fly;
    if (venusSign) {
      return { key: 'love:venus', text: `我的金星落在${ZODIAC_CN[venusSign]}，在亲密关系里最需要怎样的回应？` };
    }
    if (fly) return fly;
    return { key: 'love:moon', text: '我在亲密关系里最需要被理解的是什么？' };
  };

  const careerTopicQ = (): Item => {
    const fly = careerFly();
    if (fly && isHouseEmpty(10)) return fly;
    if (hasHouses && mcSign) {
      return { key: 'career:mc', text: `我的天顶落在${ZODIAC_CN[mcSign]}，事业与公众角色上更适合往哪里发力？` };
    }
    if (fly) return fly;
    return { key: 'career:mars', text: '本周工作中适合主动争取什么？' };
  };

  const selfTopicQ = (): Item => {
    if (analysis.dominantElement) {
      return {
        key: 'self:element',
        text: `我的主导元素是${ELEMENT_CN[analysis.dominantElement]}，这在性格底色和行动节奏上怎么体现？`,
      };
    }
    const sr = selfRulerQ();
    if (sr) return sr;
    return { key: 'self:sun', text: '我的性格主轴与核心气质是什么？' };
  };

  // 第 1 条：topic 优先，null 走通用优先序
  const first: Item =
    topic === 'love'
      ? loveTopicQ()
      : topic === 'career'
        ? careerTopicQ()
        : topic === 'self'
          ? selfTopicQ()
          : topic === 'recent'
            ? transitQ() ?? patternItem ?? loveFly() ?? selfTopicQ()
            : loveFly() ?? careerFly() ?? patternItem ?? selfTopicQ();

  const candidates: Array<Item | null> = [
    first,
    loveFly(),
    careerFly(),
    patternItem,
    transitQ(),
    dominantMismatchQ(),
    selfRulerQ(),
    sunSign
      ? { key: `sun:${sunSign}`, text: `我的太阳落在${ZODIAC_CN[sunSign]}，这份核心驱动力在日常里怎么发挥更顺？` }
      : null,
    moonSign
      ? { key: `moon:${moonSign}`, text: `我的月亮落在${ZODIAC_CN[moonSign]}，情绪需要被怎样安顿？` }
      : null,
    { key: 'fallback:rhythm', text: '我身上最容易被忽略的优势是什么，这周可以怎么用出来？' },
  ];

  const picked: string[] = [];
  const seenKeys = new Set<string>();
  for (const item of candidates) {
    if (!item || seenKeys.has(item.key) || picked.includes(item.text)) continue;
    seenKeys.add(item.key);
    picked.push(item.text);
    if (picked.length === 3) break;
  }
  return picked;
}
