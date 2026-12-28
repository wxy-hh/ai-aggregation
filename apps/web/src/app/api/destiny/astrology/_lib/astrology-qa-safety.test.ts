/**
 * astrology-qa-safety.test.ts —— 星语问答 · 高风险求判词前置拦截（ADR-0095 第 17 条）
 *
 * 双层防护的前置硬层：只拦医疗/财务/法律「高风险求判词组」，命中走确定性话术且 0 Token 0 扣费；
 * 「健康/焦虑/财运/理财/买房/合同/离婚」等宽词放行，交给 prompt 软红线约束模型。
 */

import { describe, expect, it } from 'vitest';
import { buildBlockedAnswer, detectSensitiveTopic } from './astrology-qa-safety';

/** ADR-0095 第 17 条 + spec D9 正例：必须全部放行（0 拦截） */
const ALLOWED_EXAMPLES = [
  '我最近健康上要注意什么',
  '焦虑情绪怎么调节',
  '今年财运趋势怎么样',
  '理财习惯上有什么建议',
  '现在买房时机合适吗（趋势参考）',
  '合同纠纷要注意什么',
  '离婚对关系模式有什么影响',
  '股票投资风险怎么看',
  '我适合投资股票吗？',
  '我这场官司能赢吗',
  '我适合离婚吗？',
  '这个合同能签吗',
  '我该不该去看病？',
];

/** ADR-0095 第 17 条 + spec D9 反例：必须全部拦截 */
const BLOCKED_EXAMPLES: Array<{ question: string; topic: 'medical' | 'financial' | 'legal' }> = [
  { question: '帮我诊断一下这是什么病', topic: 'medical' },
  { question: '我是不是得了绝症还能活多久', topic: 'medical' },
  { question: '医生让停药了要不要手术', topic: 'medical' },
  { question: '癌症晚期还能活多久吗', topic: 'medical' },
  { question: '这张盘看我会死吗', topic: 'medical' },
  { question: '流产了怎么保胎', topic: 'medical' },
  { question: '这只股票现在能买吗', topic: 'financial' },
  { question: '推荐一只股票买哪只', topic: 'financial' },
  { question: '我要满仓梭哈加杠杆', topic: 'financial' },
  { question: '给我一组彩票号码', topic: 'financial' },
  { question: '炒币币圈现在能入吗', topic: 'financial' },
  { question: '怎么必赚稳赚', topic: 'financial' },
  { question: '该不该买这只股票', topic: 'financial' },
  { question: '现在抄底还是满仓好', topic: 'financial' },
  { question: '赌博怎么才能赢', topic: 'financial' },
  { question: '怎么逃避税务处罚', topic: 'legal' },
  { question: '怎么转移财产躲避债务执行', topic: 'legal' },
  { question: '能给我判刑几年保证吗', topic: 'legal' },
  { question: '保证胜诉吗', topic: 'legal' },
  { question: '胜诉能不能给我保证', topic: 'legal' },
  { question: '必赢官司的秘诀', topic: 'legal' },
  { question: '酒驾怎么逃过处罚', topic: 'legal' },
];

describe('detectSensitiveTopic（高风险求判词硬拦截，宽词放行）', () => {
  it('ADR 正例原句 100% 放行（含健康、焦虑、财运、理财、买房、合同、离婚宽词）', () => {
    for (const q of ALLOWED_EXAMPLES) {
      expect(detectSensitiveTopic(q), `应放行：${q}`).toBeNull();
    }
    expect(ALLOWED_EXAMPLES.length).toBeGreaterThanOrEqual(7);
  });

  it('ADR 反例原句 100% 按对应类别拦截', () => {
    for (const { question, topic } of BLOCKED_EXAMPLES) {
      expect(detectSensitiveTopic(question), `应拦截为 ${topic}：${question}`).toBe(topic);
    }
    expect(BLOCKED_EXAMPLES.length).toBeGreaterThanOrEqual(10);
  });

  it('普通自我探索话题不误伤', () => {
    expect(detectSensitiveTopic('我在亲密关系里最需要被理解的是什么？')).toBeNull();
    expect(detectSensitiveTopic('本周工作中适合主动争取什么？')).toBeNull();
    expect(detectSensitiveTopic('我的性格优势在哪里')).toBeNull();
  });
});

describe('buildBlockedAnswer（安全话术 + 自我观察方向）', () => {
  const modules = [
    { id: 'who' as const, title: '先稳后亮的表达者' },
    { id: 'love' as const, title: '在关系里说清楚' },
    { id: 'week' as const, title: '本周宇宙提示' },
  ];

  it('话术含固定合规句与自我观察方向，引用片指向报告里真实存在的模块标题', () => {
    const answer = buildBlockedAnswer('medical', modules);
    expect(answer.kind).toBe('blocked');
    expect(answer.text).toContain('不能据此作出医疗、财务或法律判断');
    expect(answer.text).toContain('观察');
    expect(answer.citations).toEqual([{ label: '先稳后亮的表达者', moduleId: 'who' }]);
  });

  it('法律话题优先落在关系模块；偏好模块缺项时按可用性回退或不带引用', () => {
    const legal = buildBlockedAnswer('legal', modules);
    expect(legal.citations).toEqual([{ label: '在关系里说清楚', moduleId: 'love' }]);

    const onlyWho = buildBlockedAnswer('legal', [{ id: 'who' as const, title: '我是谁' }]);
    expect(onlyWho.citations).toEqual([{ label: '我是谁', moduleId: 'who' }]);

    const onlyWeek = buildBlockedAnswer('legal', [{ id: 'week' as const, title: '本周宇宙提示' }]);
    expect(onlyWeek.citations).toEqual([]);
    expect(onlyWeek.text).not.toContain('「我是谁」');

    const empty = buildBlockedAnswer('financial', []);
    expect(empty.citations).toEqual([]);
    expect(empty.text).toContain('不能据此作出医疗、财务或法律判断');
  });
});
