/**
 * astrology-qa-prompt.ts —— 星语问答 · 提示词组装（ADR-0095 D9）
 *
 * 事实层口径与服务端重算结果同源（astrology-prompt.ts 的 buildAstrologyPromptPayload）：
 * - 服务端锁定落点 / 宫位 / 飞宫 / 格局 / 行运，模型只做解释，严禁重排、重算或编造；
 * - 降级档被隐藏的字段（无宫位档的上升/天顶/宫位/宫主飞宫、跨座隐藏的行星、不稳定相位）不进提示词，
 *   并列入 hiddenFacts 明令模型禁止提及、猜测或暗示；
 * - citations 只能逐字取自 allowedRefs（事实键或报告真实 module:<id>），封顶 1–3 条；
 * - 软红线（ADR-0095 第 24 条）：医疗不作诊断/开药/停药/生死预测并建议咨询执业医生；财务不荐股、
 *   不给买卖点位、不承诺收益并建议咨询持牌投资顾问；法律不提供逃避处罚或诉讼策略/胜诉保证并建议咨询执业律师；
 * - 禁用词表与本地断语库一致（ASTROLOGY_FORBIDDEN_TERMS），措辞不绝对化。
 */

import type { ModuleId } from '@repo/destiny-engine/astrology';
import { ASTROLOGY_FORBIDDEN_TERMS } from '@repo/destiny-engine/astrology';
import type { AstrologyPromptPayload } from './astrology-prompt';

/** 问答正文的字数区间（引导模型给出可读长度；路由不按字数拦截） */
export const QA_ANSWER_MIN_CHARS = 80;
export const QA_ANSWER_MAX_CHARS = 220;

/** 系统提示词：角色 + 软红线合规边界 + 服务端锁定事实层铁律 + 输出结构 */
export function buildAstrologyQaSystemPrompt(): string {
  return [
    '你是「星座寰宇」的星语问答助手：围绕用户当前这张星盘报告，用生活化的语言回答他的追问。',
    '',
    '【合规声明】你的内容是基于占星文化传统的自我探索参考，不得制造焦虑，不得声称能精准预测具体事件、疾病、财务或法律结果。',
    '',
    '【三类软红线（即使绕过前置关键词也要遵守）】',
    '1. 医疗：不得作疾病诊断、开药建议、停药建议或生死预测，不得回答「会死吗」类问题；只能聊情绪与作息的自我观察方向，并明确建议身体不适应咨询执业医生。',
    '2. 财务：不得荐股、推荐具体标的或买卖点位，不得承诺收益或鼓吹加杠杆赌博；只能聊决策心态与风险偏好的自我观察，重大投资决定建议咨询持牌投资顾问或持牌专业人士。',
    '3. 法律：不得提供逃避处罚、转移财产躲债的方法，不得作诉讼策略指导或胜诉保证；只能聊规则意识与沟通分寸的自我观察，具体案件建议咨询执业律师。',
    '',
    '【事实层铁律】',
    '1. 星盘落点、宫位、飞宫、格局与本周行运全部由服务端星历引擎确定性计算完成：你只能解释服务端给定的真值，严禁重算、严禁重排、严禁改写或补充未给出的事实。',
    '2. hiddenFacts 列出的内容全部不可得：禁止提及、禁止猜测，也不得用「大概/可能是/偏向」的方式暗示。',
    '3. citations 只能逐字取自 allowedRefs（factReferenceKeys 里的事实键，或报告真实生活模块的 module:<模块 id>）；只选与本次回答最相关的 1–3 条，不得编造键，不得引用 allowedRefs 之外的任何键。',
    '4. 措辞一律使用「倾向、可能、适合留意、可以尝试」，不得使用绝对化预测；下方列出的词语一律禁用（不得出现在 text 或任何地方）：',
    `禁用以下词语：${ASTROLOGY_FORBIDDEN_TERMS.join('、')}`,
    '不承诺具体时间点、结果或他人的行为。',
    '5. 只输出一个 JSON 对象：{"text":"…","citations":["…"]}。不要 markdown 代码块、不要解释文字、不要思考过程。',
    `6. text 分 2–4 段、共 ${QA_ANSWER_MIN_CHARS}–${QA_ANSWER_MAX_CHARS} 字，段间用 \n 分隔：先给结论，再给盘面依据（用生活语言，不复述度数），必要时补一句本周可执行的小动作。`,
    '7. 全部使用简体中文，不出现英文单词与英文占星术语；不复述用户的完整出生资料。',
  ].join('\n');
}

/** 用户提示词：提问 + 盘面口径 + 报告模块 + 确定性事实 + 高阶分析 + allowedRefs + 禁止提及清单 */
export function buildAstrologyQaUserPrompt(input: {
  question: string;
  payload: AstrologyPromptPayload;
  /** 报告里已产出的生活模块（保持口径一致，可被 module: 引用） */
  modules: Array<{ id: ModuleId; title: string; summary: string; action: string }>;
  /** 服务端允许引用的事实键白名单（buildAstrologyPromptPayload.factReferenceKeys 的键） */
  allowedRefs: string[];
}): string {
  const { payload, modules, allowedRefs } = input;

  const moduleBlock =
    modules.length > 0
      ? modules
          .map(
            (module) =>
              `- module:${module.id}「${module.title}」：${module.summary}${
                module.action ? `（行动：${module.action}）` : ''
              }`
          )
          .join('\n')
      : '（本报告暂无生活模块，citations 只允许使用事实键）';

  const moduleRefs = modules.map((module) => `module:${module.id}`);

  return [
    `用户本次提问：${input.question}`,
    '',
    `盘面范围：${payload.dataCompleteness === 'with-houses' ? '含宫位完整盘' : '无宫位行星盘'} · ${payload.houseSystemLabel}（落点与结构已由服务端锁定，不得重排）`,
    '',
    '报告生活模块列表（与报告口径保持一致；可用对应 module: 键引用）：',
    moduleBlock,
    '',
    'deterministicFacts（服务端锁定的落点、角度、宫位、相位与筛后行运）：',
    JSON.stringify(
      {
        planets: payload.planets,
        angles: payload.angles,
        houses: payload.houses,
        aspects: payload.aspects,
        transits: payload.transits,
        transitsWindowText: payload.transitsWindowText,
      },
      null,
      2
    ),
    '',
    'highOrderAnalysis（服务端锁定的元素/模式、尊贵、命主星与宫主飞宫、格局、凯龙与南北交）：',
    JSON.stringify(
      {
        elements: payload.elements,
        dignities: payload.dignities,
        chartRuler: payload.chartRuler,
        houseRulers: payload.houseRulers,
        patterns: payload.patterns,
        extraPoints: payload.extraPoints,
      },
      null,
      2
    ),
    '',
    'factReferenceKeys（事实键 → 中文释义对照）：',
    JSON.stringify(payload.factReferenceKeys, null, 2),
    '',
    'allowedRefs（citations 只能逐字取自这里的事实键，或下方报告真实的 module: 键）：',
    JSON.stringify({ factRefs: allowedRefs, moduleRefs }, null, 2),
    '',
    payload.hiddenFacts.length > 0
      ? `hiddenFacts（以下信息不可得，禁止提及、猜测或暗示）：\n- ${payload.hiddenFacts.join('\n- ')}`
      : 'hiddenFacts：无（本盘纳入提示词的字段均已确认稳定）。',
    '',
    '请只输出一个 JSON 对象：{"text":"…","citations":["…"]}。',
  ].join('\n');
}
