/**
 * dictionaries/headlines.ts —— 一句主轴与张力连接断语库（ADR-0095 D5）
 *
 * 28 条审校黄金样例自原 golden-headlines.ts 迁入（日月元素 16 + 相位主题 8 + 太阳元素 4），
 * 另补主导元素与日月错位张力句与格局强调句，全部由确定性规则挑选。
 * 字数口径：不计标点与空白的净字数 18–28 字，第二人称，不含绝对化措辞。
 */

import type { ZodiacElement } from '../interpretation';
import type { PlanetBody, ZodiacSign } from '../chart-facts';
import type { ChartPattern, PatternKind } from '../chart-analysis';
import { ZODIAC_CN } from '../zh-names';

export interface HeadlineCandidate {
  id: string;
  text: string;
  refs: string[];
}

export const SUN_MOON_HEADLINES: Record<`${ZodiacElement}-${ZodiacElement}`, string> = {
  'fire-fire': '心里那团火是真的，练习把它慢慢烧，而不是一次点亮全场。',
  'fire-earth': '想冲的时候也想要稳，练习在行动前先给自己三秒落地。',
  'fire-air': '灵感跑得比行动快，练习先做完一件事，再追下一个想法。',
  'fire-water': '外表一直向前冲，心里其实很柔软，两种状态都值得被允许。',
  'earth-fire': '稳是你的底色，别忽略心里那阵忽然想烧起来的冲动。',
  'earth-earth': '你习惯把一切都扛稳，练习偶尔把重量分给值得的人。',
  'earth-air': '一边想落地，一边想透气，这两个你都需要被认真对待。',
  'earth-water': '你用稳定保护着敏感，练习把感受也写进计划里。',
  'air-fire': '想法转得快，情绪来得急，练习让表达跟上心跳的速度。',
  'air-earth': '脑子里的想法很多，心里的不安也不少，练习把聊天变成依靠。',
  'air-air': '你活在信息与灵感里，练习每天留一段不被打扰的安静。',
  'air-water': '理性分析的背后藏着细腻，练习先说感受，再讲道理。',
  'water-fire': '温柔的外表下有股倔劲，练习直接说出你真正想要的。',
  'water-earth': '共情很强又要求稳，练习在照顾别人之前先照顾自己。',
  'water-air': '感受很深，表达很轻，练习把情绪翻译成别人懂的话。',
  'water-water': '你像深水一样感受世界，练习给情绪找一个稳定的出口。',
};

export const SUN_ELEMENT_HEADLINES: Record<ZodiacElement, string> = {
  fire: '你带着火象的直觉行事，练习给热情配一个可以落脚的计划。',
  earth: '你习惯用踏实验证自己，练习相信过程，而不只看结果。',
  air: '你靠思考理解世界，练习偶尔让感受先于分析发言。',
  water: '你凭感受丈量世界，练习给直觉一个说出口的机会。',
};

/** 主导元素与日月元素均不同时的张力句（净字数 18–28，含具体元素意象） */
export const DOMINANT_MISMATCH_HEADLINES: Record<ZodiacElement, string[]> = {
  fire: [
    '气场里火象的推进感很强，内心却另有一套节奏，允许两种速度并存。',
    '你给外界的感觉冲劲十足，独处时却常是另一种底色，这并不矛盾。',
  ],
  earth: [
    '别人看你务实而稳当，心底却藏着不一样的渴望，两份需要都算数。',
    '现实里你总先把事情落地，内里那部分敏感也值得留出位置安放。',
  ],
  air: [
    '你用思考和表达走在外面的世界，情绪节奏却更慢，给自己一点缓冲。',
    '理性与信息是你熟悉的外衣，感受层面另有节拍，不必急着统一。',
  ],
  water: [
    '你比外表更能吸收氛围，内心潮汐与日常节奏不同，记得留独处。',
    '敏感与共情在你性格里占比很重，同时也别弄丢了自己原本的节奏。',
  ],
};

/** 格局短标签（用于模块标签与格局说明） */
export const PATTERN_KIND_LABEL: Record<PatternKind, string> = {
  stellium: '群星汇聚',
  grandTrine: '大三角',
  tSquare: 'T 三角',
  grandCross: '大十字',
};

export const PATTERN_ELEMENT_LABEL: Record<ZodiacElement, string> = {
  fire: '火象',
  earth: '土象',
  air: '风象',
  water: '水象',
};

const PATTERN_MODE_LABEL = {
  cardinal: '基本宫',
  fixed: '固定宫',
  mutable: '变动宫',
} as const;

/** 格局的白话一句话解释（核心结构区格局徽章卡片展示） */
export function describePattern(pattern: ChartPattern, planetCn: (b: PlanetBody) => string): string {
  const names = pattern.members.map(planetCn).join('、');
  switch (pattern.kind) {
    case 'stellium': {
      const base = `${names}集中在${pattern.sign ? ZODIAC_CN[pattern.sign] : '同一星座'}，让你在某个特质上格外鲜明`;
      return pattern.house
        ? `${base}，这份集中能量主要落进第 ${pattern.house} 宫的生活领域，值得你重点经营。`
        : `${base}，做事与感受都容易带上这个星座的鲜明底色。`;
    }
    case 'grandTrine':
      return `${names}形成${PATTERN_ELEMENT_LABEL[pattern.element || 'fire']}大三角，相关天赋衔接顺畅，顺手之余也要主动给它找用武之地。`;
    case 'tSquare':
      return `${names}构成${PATTERN_MODE_LABEL[pattern.mode || 'cardinal']}T 三角，张力集中在顶点星体，把内耗转化成具体练习就是突破口。`;
    case 'grandCross':
      return `${names}组成${PATTERN_MODE_LABEL[pattern.mode || 'cardinal']}大十字，多股力量互相拉扯，一次只推动一件事更容易破局。`;
  }
}
