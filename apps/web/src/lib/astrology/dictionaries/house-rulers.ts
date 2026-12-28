/**
 * dictionaries/house-rulers.ts —— 宫主星飞宫断语库（ADR-0095 D5 第 13 条）
 *
 * 三套视角严格分离，严禁共用完整句式：
 * - 命主星（第一宫宫主）飞 12 宫：写「自我驱动力落点」；
 * - 7 宫主飞 12 宫：只写关系 / 合作 / 亲密关系语境（不出现事业、职业、职场词）；
 * - 10 宫主飞 12 宫：只写事业 / 社会角色 / 职业路径语境（不出现感情、伴侣、亲密词）。
 * 落宫文案只在该宫主星 house !== null 时输出；空宫（该宫无行星落入）时由合成器显式补一句空宫飞宫说明。
 */

import type { PlanetBody } from '../chart-facts';
import { PLANET_CN } from '../zh-names';

/** 命主星飞宫目标宫位的「自我驱动力」领域短语 */
const SELF_DOMAIN: Record<number, string> = {
  1: '自我呈现与外在节奏',
  2: '收入方式与个人价值感',
  3: '学习表达与日常交流',
  4: '家庭根基与内在安全感',
  5: '创造表达与兴趣爱好',
  6: '日常秩序与身体节律',
  7: '一对一关系与协作互动',
  8: '深度信任与资源共享',
  9: '远方视野与信念体系',
  10: '社会角色与长期成就',
  11: '社群连接与未来愿景',
  12: '内在独处与潜意识世界',
};

/** 7 宫主飞宫目标宫位的「关系落点」短语（纯关系语境） */
const RELATION_DOMAIN: Record<number, string> = {
  1: '你自身的姿态与相处第一印象',
  2: '相处里的安全感与价值认同',
  3: '日常聊天与彼此理解的方式',
  4: '家庭氛围与私下相处的温度',
  5: '恋爱里的浪漫感与共同玩乐',
  6: '相处细节与日常互相照顾',
  7: '关系本身的对等承诺与回应',
  8: '亲密信任与深层次的情感交融',
  9: '三观磨合与一起看世界的经历',
  10: '关系在外界眼中的模样与名分',
  11: '像朋友一样的默契与共同圈子',
  12: '那些没说出口的心疼与潜意识投射',
};

/** 10 宫主飞宫目标宫位的「事业落点」短语（纯事业语境） */
const CAREER_DOMAIN: Record<number, string> = {
  1: '个人品牌与专业形象的直接输出',
  2: '薪资回报与可变现的专业技能',
  3: '内容输出、谈判与信息整合能力',
  4: '内部根基、团队归属或家族资源',
  5: '作品创意与个人风格的辨识度',
  6: '流程打磨、专业执行与服务细节',
  7: '客户合作、商务契约与外部联盟',
  8: '资源整合、危机处理与深度研究',
  9: '跨界视野、专业深造与理念传播',
  10: '行业位置、权责担当与社会认可',
  11: '平台资源、团队影响力与长期布局',
  12: '幕后统筹、独立钻研与隐性积累',
};

const SELF_TAIL: Record<number, string> = {
  1: '你很清楚自己要什么，先照顾好自己的方向再顾及周围会更顺。',
  2: '把时间和力气花在能沉淀价值的事上，你的底气会越来越足。',
  3: '多表达、多提问，你的动力会在具体的信息交换里被点亮。',
  4: '先把住处和内心安顿好，外面的事情反而更容易推进。',
  5: '做真正让你眼睛发亮的事，创造力往往比硬撑更有效率。',
  6: '规律作息和把小事做扎实，是你恢复掌控感的快捷方式。',
  7: '你的方向感常在与人碰撞后变清晰，找一个靠谱的搭档很重要。',
  8: '你适合钻研有深度、需要长期投入的领域，不必急着向外证明。',
  9: '给自己设定更大的坐标系，旅行、阅读或进修都能帮你充电。',
  10: '你渴望做出看得见的结果，把目标拆成阶段里程碑会更踏实。',
  11: '找到同频的圈子一起做事，会比单打独斗更快进入状态。',
  12: '你需要不被打扰的留白期，很多答案是在安静里长出来的。',
};

const RELATION_TAIL: Record<number, string> = {
  1: '你很容易把自己的状态投射到关系里，先稳住自己就很好相处。',
  2: '对方是否让你感到被重视，往往比甜言蜜语更影响你的投入度。',
  3: '聊得来对你是关系的刚需，误会出现时把话说开比冷处理有效。',
  4: '你在乎能不能在对方面前卸下防备，熟悉的家常感最打动你。',
  5: '关系里需要一点心动和新鲜感，一起做点好玩的事能快速回温。',
  6: '你在意对方有没有落实到小事里的关心，一起把生活理顺很加分。',
  7: '你重承诺也看重回应，把期待说出口比等对方猜更省力气。',
  8: '你一旦信任就会交得很深，练习给彼此留一点各自的边界。',
  9: '一起看展、远行或讨论观念，精神上的同频让你更有亲近感。',
  10: '你希望这段关系拿得出手也被祝福，别忘了私下多照顾感受本身。',
  11: '像朋友那样轻松相处是你的舒适区，别因为熟悉就省略了浪漫。',
  12: '你容易替对方找理由、把委屈藏起来，练习把不满提前说一点点。',
};

const CAREER_TAIL: Record<number, string> = {
  1: '你适合冲在前面挑头做事，个人辨识度就是你的职业名片。',
  2: '把一项核心技能练到可定价，你的职业回报会更直接可见。',
  3: '写作、讲解、策划或跨团队沟通，是你容易被看见的能力点。',
  4: '稳固的后方与大本营能给你底气，做内勤统筹或深耕本地都有发挥。',
  5: '你的职业成就感离不开作品和创意，给想法留出被展示的舞台。',
  6: '你擅长把粗糙的流程理顺，细节控和专业度是你的护城河。',
  7: '找对客户、伙伴或平台，借助契约与协作能放大你的专业价值。',
  8: '金融风控、心理洞察或深度调研这类需要穿透力的方向适合你。',
  9: '教育、出版、出海或跨文化事务容易打开你的职业格局。',
  10: '你很有扛事和带队的潜力，适合往权责清晰的管理或专家岗走。',
  11: '在大平台、社群运营或面向未来的项目里，你更容易借力起飞。',
  12: '幕后策划、研究支持或独立工作室这类安静深耕的形态更适合你。',
};

export interface RulerReadingCopy {
  /** 完整白话段落（用于模块正文或结构卡说明） */
  text: string;
  /** 一句话短标签 */
  shortLabel: string;
}

/** 命主星飞宫文案（未提供 placementHouse 时给出通用命主星落座提示） */
export function buildSelfRulerCopy(ruler: PlanetBody, placementHouse: number | null, signCn: string | null): RulerReadingCopy {
  const star = PLANET_CN[ruler];
  if (!placementHouse || placementHouse < 1 || placementHouse > 12) {
    return {
      shortLabel: '命主星落宫待定',
      text: `${star}是你的命主星，现阶段先不按单一宫位框定它的用力方向，可以先从它${signCn ? `落在${signCn}的气质` : '日常的表达习惯'}里观察自我驱动力。`,
    };
  }
  return {
    shortLabel: `命主星落第 ${placementHouse} 宫`,
    text: `命主星${star}落入第 ${placementHouse} 宫，你的自我驱动力集中投向${SELF_DOMAIN[placementHouse]}。${SELF_TAIL[placementHouse]}`,
  };
}

/** 7 宫主飞宫文案：仅关系/合作/亲密关系语境 */
export function buildSeventhRulerCopy(ruler: PlanetBody, placementHouse: number | null): RulerReadingCopy {
  const star = PLANET_CN[ruler];
  if (!placementHouse || placementHouse < 1 || placementHouse > 12) {
    return {
      shortLabel: '7 宫主落宫待定',
      text: `你的 7 宫主是${star}，它掌管亲密关系与一对一合作；因为出生时段跨了宫位交界，它的具体落点先不下定论，可以多观察相处里的安全感来源。`,
    };
  }
  return {
    shortLabel: `7 宫主飞入第 ${placementHouse} 宫`,
    text: `7 宫主${star}飞入第 ${placementHouse} 宫，亲密关系里的功课与期待更多落在${RELATION_DOMAIN[placementHouse]}。${RELATION_TAIL[placementHouse]}`,
  };
}

/** 10 宫主飞宫文案：仅事业/社会角色/职业路径语境 */
export function buildTenthRulerCopy(ruler: PlanetBody, placementHouse: number | null): RulerReadingCopy {
  const star = PLANET_CN[ruler];
  if (!placementHouse || placementHouse < 1 || placementHouse > 12) {
    return {
      shortLabel: '10 宫主落宫待定',
      text: `你的 10 宫主是${star}，它指向职业方向与社会角色；职业发力落点在这段时间里还有出入，先结合它守护的第十宫主题来规划节奏。`,
    };
  }
  return {
    shortLabel: `10 宫主飞入第 ${placementHouse} 宫`,
    text: `10 宫主${star}飞入第 ${placementHouse} 宫，事业发力的突破口落在${CAREER_DOMAIN[placementHouse]}。${CAREER_TAIL[placementHouse]}`,
  };
}

/** 空宫标注短句（独立成句，供飞宫说明补充，绝不与上面的主句混用） */
export function emptyHouseNotice(house: number, kind: 'love' | 'career'): string {
  if (kind === 'love') {
    return house === 7
      ? '7 宫为空宫（宫内无行星常驻）并不代表关系议题缺席。'
      : `${house} 宫为空宫（宫内无行星常驻），参考其宫主星落点更清楚。`;
  }
  return house === 10
    ? '10 宫为空宫（宫内无行星常驻）并不代表事业平淡。'
    : `${house} 宫为空宫（宫内无行星常驻），参考其宫主星落点更清楚。`;
}
