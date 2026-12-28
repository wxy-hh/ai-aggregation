/**
 * dictionaries/extra-points.ts —— 凯龙、北交点、南交点断语库（ADR-0095 D5）
 *
 * 克制、非命定的成长向短句；落宫说明仅在 house !== null 时拼入。
 */

import type { ExtraPointId, ZodiacSign } from '../chart-facts';
import { ZODIAC_CN } from '../zh-names';

const CHIRON_SIGN_READINGS: Record<ZodiacSign, string> = {
  aries: '凯龙落白羊：对「我够不够勇敢」格外敏感，行动前允许自己不必准备完美也能开始。',
  taurus: '凯龙落金牛：自我价值感容易绑在物质与安稳上，练习相信自己本身就值得被珍惜。',
  gemini: '凯龙落双子：曾担心表达不够好，其实你的好奇心本身就是最自然的连接方式。',
  cancer: '凯龙落巨蟹：对家的期待既深又脆，学会给自己当一次温柔的大人。',
  leo: '凯龙落狮子：渴望被看见又怕被评价，先为自己鼓掌，别人的目光就没那么重。',
  virgo: '凯龙落处女：容易放大自己的小瑕疵，把「修到完美」换成「够好就出发」。',
  libra: '凯龙落天秤：怕破坏和谐而委屈自己，温和地拒绝也是一种成熟的关系能力。',
  scorpio: '凯龙落天蝎：对背叛与失去格外警觉，信任可以一点一点给，不必一次全开。',
  sagittarius: '凯龙落射手：信念受挫时容易怀疑意义，允许答案在行走与阅读中慢慢长出来。',
  capricorn: '凯龙落摩羯：很早就像个小大人扛事，承认「我也会累」是一种真正的力量。',
  aquarius: '凯龙落水瓶：因与众不同而有过疏离感，你的独特不需要通过合群来换认可。',
  pisces: '凯龙落双鱼：太容易接住别人的苦，先分清哪些情绪不属于你，温柔才有边界。',
};

const NORTH_NODE_SIGN_READINGS: Record<ZodiacSign, string> = {
  aries: '北交点落白羊：今生的成长方向是练习为自己做主，不必每次都等别人点头。',
  taurus: '北交点落金牛：从紧绷的危机意识走向稳定的日常节奏，慢慢积累属于自己的踏实。',
  gemini: '北交点落双子：少钻单一真理的牛角尖，多听听不同视角，好奇心会带你破局。',
  cancer: '北交点落巨蟹：练习柔软地依赖与被爱，把情绪说出来比独自硬扛更接近幸福。',
  leo: '北交点落狮子：从幕后观察者走向台前创作者，大大方方地展示你的热爱。',
  virgo: '北交点落处女：把宏大想象拆成今天能做的一件小事，具体的秩序会带来安心。',
  libra: '北交点落天秤：在坚持自我之余学会倾听与协商，好的关系是彼此成就而非竞争。',
  scorpio: '北交点落天蝎：敢于面对真实的渴望与深层变化，深度联结比表面安稳更有营养。',
  sagittarius: '北交点落射手：跳出手边琐碎的细节，去更大的世界验证你的直觉与信念。',
  capricorn: '北交点落摩羯：把敏感收放成可落地的结构，长期主义会给你想要的安全感。',
  aquarius: '北交点落水瓶：跳出个人的小剧场，走到同频的群体里分享你超前的想法。',
  pisces: '北交点落双鱼：放下对掌控的执念，练习信任直觉、留白与臣服于生命的流动。',
};

const SOUTH_NODE_SIGN_READINGS: Record<ZodiacSign, string> = {
  aries: '南交点落白羊：你天生习惯独自冲锋，熟悉之余也记得回头看看队友的手。',
  taurus: '南交点落金牛：对熟悉与安逸有天然的依恋，偶尔换条路线会遇见新可能。',
  gemini: '南交点落双子：信息摄入停不下来，适时关掉噪音才能听见内心的声音。',
  cancer: '南交点落巨蟹：照顾家人与怀旧是你的本能，也要给自己的生活腾出新空间。',
  leo: '南交点落狮子：自带舞台感与表现欲，把掌声让出去一点反而收获更多支持。',
  virgo: '南交点落处女：细节和条理信手拈来，别因为一点小误差就否定整件事的价值。',
  libra: '南交点落天秤：太懂怎么迁就别人，定期问一句「我自己真正想要的是什么」。',
  scorpio: '南交点落天蝎：危机嗅觉敏锐、情感浓烈，不必总把自己放在紧绷的戒备里。',
  sagittarius: '南交点落射手：道理和远方张口就来，记得把宏大的话落回今天的地面。',
  capricorn: '南交点落摩羯：责任与自律早已刻进骨子里，学着给努力之外的自己放个假。',
  aquarius: '南交点落水瓶：抽离和理性是你的舒适区，试着让心里的话带着温度说出来。',
  pisces: '南交点落双鱼：共情与逃避往往只隔一层纱，把感受写下来就是很好的落地。',
};

const EXTRA_POINT_HOUSE_NOTES: Record<number, string> = {
  1: '这份课题直接写在你的外在气质与自我认知里。',
  2: '它与金钱观、自我价值感紧密相连，值得细细觉察。',
  3: '它常在说话、学习与日常信息的交换里被触发。',
  4: '它的根源常与原生家庭及安全感记忆有关。',
  5: '它在恋爱、创作与自我表达的领域里最容易显形。',
  6: '它会体现在日常习惯、工作节奏与身体状态上。',
  7: '它最容易在亲密关系与重要合作中被照见。',
  8: '它与深层信任、共享资源及情感执念有关。',
  9: '它会推动你通过远行、进修或哲学思考来扩展视野。',
  10: '它与你的职业角色、社会期待及外在成就相连。',
  11: '它在朋友社群、团队愿景与理想主义中反复出现。',
  12: '它常藏在潜意识、梦境与不被注意的惯性里。',
};

export function extraPointCopy(
  point: ExtraPointId,
  sign: ZodiacSign | null,
  house: number | null
): string {
  const label = point === 'chiron' ? '凯龙' : point === 'northNode' ? '北交点' : '南交点';
  if (!sign) {
    return `${label}在当前时间精度下区间跨座，先保留观察，不作单点定论。`;
  }
  const base =
    point === 'chiron'
      ? CHIRON_SIGN_READINGS[sign]
      : point === 'northNode'
        ? NORTH_NODE_SIGN_READINGS[sign]
        : SOUTH_NODE_SIGN_READINGS[sign];
  const housePart = house && house >= 1 && house <= 12 ? `${EXTRA_POINT_HOUSE_NOTES[house]}（落第 ${house} 宫，${ZODIAC_CN[sign]}）` : '';
  return `${base}${housePart}`;
}
