import type { RelationType } from '@repo/shared';
import { RELATION_LABEL } from '@repo/destiny-engine/compatibility/relation-copy';

/** 合盘单人生辰输入（与后端追问契约对齐，partner.gender 允许为 null） */
export type CompatPersonBirthInput = {
  name: string;
  gender: 'male' | 'female' | null;
  calendarType: 'lunar' | 'solar';
  birthDate: { year: number; month: number; day: number; isLeapMonth?: boolean };
  birthTime: { hour: string; minute: string; isStandardTime?: boolean };
  location: { name: string; lat: number; lon: number; timezone?: string };
};

export type CompatibilityCopilotConfig = {
  selfBirth: CompatPersonBirthInput & { gender: 'male' | 'female' };
  partnerBirth: CompatPersonBirthInput;
  relationType: RelationType;
  focusTags: string[];
  selfDisplayName: string;
  partnerDisplayName: string;
};

/** 只按双方生辰、时间与出生地生成会话 key：切视角、改关心标签、改名都不重开会话 */
export function buildCompatSessionKey(config: CompatibilityCopilotConfig): string {
  const parts = [config.selfBirth, config.partnerBirth].flatMap((person) => [
    `${person.birthDate.year}-${person.birthDate.month}-${person.birthDate.day}-${person.birthDate.isLeapMonth ? 1 : 0}`,
    `${person.birthTime.hour}:${person.birthTime.minute}`,
    `${person.location.name}@${person.location.lat},${person.location.lon}`,
  ]);
  return `compat-copilot-v2|${parts.join('|')}`;
}

export function buildCompatFocusQuestion(tag: string, relationLabel: string): string {
  return `关于${relationLabel}，我最关心「${tag}」：结合我们的四柱与当前相处模式，说说这方面最容易卡在哪里、这周可以怎么做？`;
}

/** 四个关系视角各自的 5 个预设追问 */
export function buildCompatQuickAsks(relationType: RelationType): Array<{ key: string; label: string; question: string }> {
  switch (relationType) {
    case 'marriage':
      return [
        { key: 'chores', label: '家务分工', question: '结合我们的四柱特点，日常家务和生活分工怎么安排更少埋怨？' },
        { key: 'finance', label: '财务协作', question: '从我们的财星与消费习性看，家庭收支和储蓄怎么共管更稳妥？' },
        { key: 'boundary', label: '家庭边界', question: '面对双方父母和原生家庭干涉，我们该怎样一起守住小家庭的边界？' },
        { key: 'conflict', label: '吵架修复', question: '我们争吵后各自的真实需要是什么，冷战或翻旧账时怎么打破僵局？' },
        { key: 'vision', label: '共同规划', question: '结合未来节奏，我们在居住、生育或置业等大方向上怎么对齐步伐？' },
      ];
    case 'friendship':
      return [
        { key: 'closer', label: '如何更亲近', question: '从我们的性格底色看，怎样相处能自然拉近信任又不让对方有压力？' },
        { key: 'contact', label: '联系节奏', question: '我们平时联系的频率和方式容易哪里错位，怎样保持舒服的默契？' },
        { key: 'drain', label: '避免内耗', question: '这段友情里最容易产生误会或内耗的点是什么，怎样说开不伤感情？' },
        { key: 'awkward', label: '修复尴尬', question: '如果因为一句话或一件事闹僵了，适合用什么方式主动破冰修复？' },
        { key: 'support', label: '彼此支持', question: '当对方处在低谷时，我怎样做才算真的帮上忙而不是添乱？' },
      ];
    case 'partnership':
      return [
        { key: 'division', label: '如何分工', question: '结合双方的能力倾向与行事节奏，我们的职责和分工怎样切分最互补？' },
        { key: 'decision', label: '如何决策', question: '遇到方向分歧时谁更适合拍板，怎样决策既快又不伤彼此信任？' },
        { key: 'feedback', label: '如何反馈', question: '给对方提意见时怎么说对方最容易听得进去，不会激起防御心？' },
        { key: 'risk', label: '风险怎么谈', question: '合作中最需要提前摊开谈的风险和利益边界有哪些，怎么谈不伤和气？' },
        { key: 'money', label: '利益与分钱', question: '从双方财星与契约意识看，收益分配和账目透明怎么做最长久？' },
      ];
    case 'romance':
    default:
      return [
        { key: 'closer', label: '如何靠近', question: '结合我们的情感需求，对方最吃哪一套靠近方式，怎样推进关系更自然？' },
        { key: 'misread', label: '为什么误会', question: '我们沟通时最容易互相误解对方意思的地方是什么，怎么表达更准确？' },
        { key: 'pace', label: '相处节奏', question: '我们在亲密与独处需求上的节奏差在哪里，怎么磨合都不委屈？' },
        { key: 'next', label: '关系下一步', question: '以目前的相处状态看，关系往下一步推进的关键信号和阻力是什么？' },
        { key: 'repair', label: '吵架怎么哄', question: '我们闹别扭时各自真正想听到什么话，冷战后怎样破冰最有效？' },
      ];
  }
}

export function buildCompatDrawerSummary(config: CompatibilityCopilotConfig): string {
  return `${config.selfDisplayName} × ${config.partnerDisplayName} · 当前聚焦：${RELATION_LABEL[config.relationType]}视角`;
}
