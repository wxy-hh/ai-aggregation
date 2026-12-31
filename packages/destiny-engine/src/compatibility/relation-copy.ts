/**
 * 八字合盘的关系视角、关注项与分档文案。
 *
 * 网页与安卓共用同一份（ADR-0098）。单独开窄入口 `./compatibility/relation-copy`：
 * 客户端组件引它时不会把合盘断语库带进浏览器包。
 */
import type { RelationType } from '@repo/shared/compatibility-contract';

export const RELATION_OPTIONS: Array<{
  key: RelationType;
  label: string;
  hint: string;
  focusTags: string[];
}> = [
  {
    key: 'romance',
    label: '恋爱',
    hint: '暧昧、恋爱、异地、关系修复',
    focusTags: ['如何靠近', '总是误会', '该如何沟通', '关系下一步'],
  },
  {
    key: 'marriage',
    label: '婚姻',
    hint: '新婚、长期婚姻、共同生活',
    focusTags: ['日常分工', '财务协作', '家庭边界', '共同规划'],
  },
  {
    key: 'friendship',
    label: '朋友',
    hint: '新朋友、老友、闺蜜/兄弟',
    focusTags: ['如何更亲近', '联系节奏', '避免内耗', '修复尴尬'],
  },
  {
    key: 'partnership',
    label: '合作',
    hint: '合伙人、同事、项目伙伴',
    focusTags: ['如何分工', '如何决策', '如何反馈', '风险怎么谈'],
  },
];

export const RELATION_LABEL: Record<RelationType, string> = {
  romance: '恋爱',
  marriage: '婚姻',
  friendship: '朋友',
  partnership: '合作',
};

export const SCORE_BAND_COPY = {
  high: {
    title: '默契基础较好',
    hint: '结构契合点较多，属于少见的高契合组合；把差异说清会更稳。',
  },
  mid: {
    title: '互补可经营',
    hint: '大多数组合都落在这个区间，关系需要经营而非契合度差；有吸引也有节奏差异，建议优先解决高频摩擦。',
  },
  low: {
    title: '差异值得被看见',
    hint: '需要更多协商与边界，这不代表关系注定不好，只是要多用点心。',
  },
} as const;

/** 关系视角首屏标题（对齐设计图语气） */
export const RELATION_HERO_TITLE: Record<RelationType, string> = {
  romance: '相合有度，久处更见默契',
  marriage: '把默契放进日常，关系才会更稳',
  friendship: '相处舒服，贵在彼此留有余地',
  partnership: '优势互补，规则先行',
};
