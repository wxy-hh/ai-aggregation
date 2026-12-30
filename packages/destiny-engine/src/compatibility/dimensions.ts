import type { RelationType } from '@repo/shared/compatibility-contract';

/**
 * 合盘关系视角的六维条目（key + 中文标签）。
 *
 * 原先与合盘功能开关、表单选项一起放在 Web 页面目录 `compatibility/constants.ts`，
 * 引擎组装代码反向引用页面目录是搬迁要解掉的结（ADR-0096 决策 5）。
 * 这里只搬引擎真正用到的这一份常量；功能开关、报告文案与表单默认值留在页面目录。
 */
export const DIMENSIONS_BY_RELATION: Record<
  RelationType,
  Array<{ key: string; label: string }>
> = {
  romance: [
    { key: 'expression', label: '情感表达' },
    { key: 'pace', label: '沟通节奏' },
    { key: 'intimacy', label: '亲密需求' },
    { key: 'practical', label: '现实协作' },
    { key: 'repair', label: '冲突修复' },
    { key: 'stability', label: '关系稳定感' },
  ],
  marriage: [
    { key: 'bond', label: '情感连接' },
    { key: 'chores', label: '日常分工' },
    { key: 'finance', label: '财务协作' },
    { key: 'boundary', label: '家庭边界' },
    { key: 'repair', label: '冲突修复' },
    { key: 'vision', label: '共同愿景' },
  ],
  friendship: [
    { key: 'trust', label: '信任感' },
    { key: 'contact', label: '联系节奏' },
    { key: 'support', label: '情绪支持' },
    { key: 'interest', label: '共同兴趣' },
    { key: 'boundary', label: '边界与互惠' },
    { key: 'repair', label: '分歧修复' },
  ],
  partnership: [
    { key: 'alignment', label: '目标对齐' },
    { key: 'decision', label: '决策节奏' },
    { key: 'execution', label: '执行推进' },
    { key: 'feedback', label: '反馈方式' },
    { key: 'risk', label: '风险共识' },
    { key: 'credit', label: '利益与信用边界' },
  ],
};
