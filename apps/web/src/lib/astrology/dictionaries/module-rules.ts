/**
 * dictionaries/module-rules.ts —— 五大生活模块选材规则常量（ADR-0095 D5 第 13 条）
 *
 * 把模块选材的「按优先级挑哪些事实与词典」集中在这里声明，供 local-report.ts 确定性拼装，
 * 保证选材透明、可测试，与文案表解耦。
 */


import type { DignityKind } from '../chart-analysis';
import type { ZodiacSign } from '../chart-facts';
import { ZODIAC_CN } from '../zh-names';

/** 古典尊贵标准术语：domicile 入庙、exaltation 擢升、detriment 失势（入庙对宫）、fall 落陷（擢升对宫） */
export const DIGNITY_LABEL: Record<DignityKind, string> = {
  domicile: '入庙',
  exaltation: '擢升',
  detriment: '失势',
  fall: '落陷',
};

/**
 * 各星在该尊贵档的核心白话短解（不写死星座名，避免多座合并列举出错）；
 * 展示时由 dignityPlainNote 拼上本盘真实落座，确保「术语 + 真实落座 + 白话」完整对应。
 */
const DIGNITY_PLAIN_NOTE: Record<DignityKind, Record<string, string>> = {
  domicile: {
    sun: '核心表达回到熟悉的土壤，自信与创造力施展得自然大方。',
    moon: '情绪回到熟悉的安全基地，照顾自己与照顾别人的本能都很顺畅。',
    mercury: '思维与表达落在顺手的频道，学习、归纳与把话说清楚都很省力。',
    venus: '爱与审美落在舒服的土壤，经营关系与感受美好都很在行。',
    mars: '行动推进用的是本命熟悉的方式，目标感和意志力发挥得直接顺畅。',
    jupiter: '信念与善意有舒展的空间，宏观视野和资源信心容易自然生长。',
    saturn: '规则与责任落在擅长的结构里，自律和边界感能稳扎稳打地发挥。',
  },
  exaltation: {
    sun: '自尊与开创力像被添了一把柴，敢担当也更容易被看见。',
    moon: '情绪在稳定的节奏里容易被安抚，遇事的韧性与笃定感更足。',
    mercury: '分析、拆解与优化细节的能力格外敏锐，能把复杂事讲明白。',
    venus: '浪漫与共情力丰盈，审美与体恤他人的能力容易打动人。',
    mars: '行动被自律驾驭，能为了长期目标持久发力而不轻易泄气。',
    jupiter: '善意与保护欲相互滋养，容易在归属感与支持他人时遇到助力。',
    saturn: '分寸感与责任感平衡得好，善于建立公平且可持续的合作规则。',
  },
  detriment: {
    sun: '自我表达容易先迁就群体理念或他人期待，记得也给个人渴望留位置。',
    moon: '难过时习惯用做事或讲道理压住感受，练习允许自己先脆弱一会儿。',
    mercury: '视角跳跃或敏感多虑时容易漏掉细节，重要结论落纸面核对一遍更稳。',
    venus: '关系里容易冲得太快或审得太细，给柔软和不确定留一点空间。',
    mars: '行动前容易先顾虑平衡或舒适，把优先级说清楚后反而更省力。',
    jupiter: '注意力容易陷在细碎信息里，定期把视线抬回大方向更不容易迷路。',
    saturn: '规则要求容易和情感或面子打架，把语气放软一点反而更好执行。',
  },
  fall: {
    sun: '容易把别人的评价放在自我前面，做选择前先问一句「我自己想要什么」。',
    moon: '情绪波动习惯往深处藏，找一个可信任的人把感受说出口会轻松很多。',
    mercury: '直觉和想象力跑在逻辑前面，关键约定和时间点写下来更不容易偏差。',
    venus: '对爱容易挑剔或理想化，看见真实的人比追求完美的剧本更滋养关系。',
    mars: '行动力受安全感或情绪牵制，先安顿好内心节奏再推进事情更稳。',
    jupiter: '扩张愿望容易被现实顾虑或细碎事务绊住，把大目标切成小步慢跑更好走。',
    saturn: '自律要求和当下冲动互相拉扯，把长远纪律拆成短周期任务更容易坚持。',
  },
};

/** 生成「真实落座 + 尊贵术语 + 白话短解」完整段，供结构卡与模块引用 */
export function dignityPlainNote(dignity: DignityKind, body: string, sign: ZodiacSign): string {
  return `${ZODIAC_CN[sign]}（${DIGNITY_LABEL[dignity]}）：${DIGNITY_PLAIN_NOTE[dignity][body]}`;
}

export const ELEMENT_BRIEF: Record<'fire' | 'earth' | 'air' | 'water', string> = {
  fire: '火象的行动直觉',
  earth: '土象的踏实建构',
  air: '风象的思考连接',
  water: '水象的感受共情',
};

export const MODE_BRIEF: Record<'cardinal' | 'fixed' | 'mutable', string> = {
  cardinal: '基本宫的开局推进力',
  fixed: '固定宫的深耕持久力',
  mutable: '变动宫的灵活适应力',
};
