/**
 * dictionaries/transit-guidance.ts —— 本周行运行动三角断语库（ADR-0095 D5 第 13 条）
 *
 * 按行运星组（外行星/社会行星/个人星/月亮）× 本命目标主题 × 相位性质 × phase（approaching/separating）
 * 确定性生成 opportunity / caution / action，并嵌入真实 minOrb 与峰值日期。
 * 无行运时由 local-report.ts 直接输出空串与空引用，不在这里生成兜底空句。
 */

import type { AspectType, PlanetBody, TransitFact } from '../chart-facts';
import { ASPECT_CN, PLANET_CN } from '../zh-names';

const SLOW_PLANETS = new Set<PlanetBody>(['jupiter', 'saturn', 'uranus', 'neptune', 'pluto']);

const TARGET_FIELD: Record<PlanetBody, { theme: string; area: string }> = {
  sun: { theme: '核心方向与自我认同', area: '长期目标与外在角色' },
  moon: { theme: '情绪安全感与日常节律', area: '居住环境与亲密关系' },
  mercury: { theme: '思考表达与信息流动', area: '沟通协作与学习计划' },
  venus: { theme: '关系审美与价值判断', area: '合作默契与财务配置' },
  mars: { theme: '行动节奏与竞争欲望', area: '执行推进与体能管理' },
  jupiter: { theme: '信念扩张与资源信心', area: '跨界机会与长期投入' },
  saturn: { theme: '责任边界与规则结构', area: '流程纪律与承诺兑现' },
  uranus: { theme: '独立创新与改变冲动', area: '固有习惯与协作模式' },
  neptune: { theme: '直觉想象与理想投射', area: '边界意识与灵感转化' },
  pluto: { theme: '深层意志与掌控议题', area: '权力分配与深度信任' },
};

function peakLabel(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(new Date(iso));
  const m = parts.find((p) => p.type === 'month')?.value || '';
  const d = parts.find((p) => p.type === 'day')?.value || '';
  return `${Number(m)} 月 ${Number(d)} 日`;
}

export interface TransitTriangle {
  opportunity: string;
  caution: string;
  action: string;
  transitNote: string;
}

export function buildTransitGuidance(transits: TransitFact[], timeZone: string): TransitTriangle | null {
  if (transits.length === 0) return null;
  const first = transits[0];
  const target = TARGET_FIELD[first.natalTarget];
  const transitingCn = PLANET_CN[first.transitingBody];
  const isHard = first.aspect === 'square' || first.aspect === 'opposition';
  const isSlow = SLOW_PLANETS.has(first.transitingBody);
  const applying = first.phase === 'applying';
  const peak = peakLabel(first.peakAt, timeZone);

  let opportunity: string;
  let caution: string;
  let action: string;

  if (isHard) {
    opportunity = `${peak}前后适合做减法校准，把${target.area}里长期含糊的标准重新谈清楚。`;
    caution = first.exact
      ? `本周正值精确成相，${target.theme}的紧绷感最容易被推到台前，别在情绪最满的那几个小时拍板。`
      : `偏差 ${first.minOrb.toFixed(2)} 度，越靠近精确点${target.theme}的摩擦感越明显，重要决定多留一晚缓冲。`;
    action = `本周给${target.area}列一件最想推进的事，只做到 80 分先交出去，留下调整余地。`;
  } else if (first.aspect === 'conjunction') {
    opportunity = `${peak}前后${transitingCn}点亮${target.theme}，适合启动新计划或把搁置的想法正式摆上台面。`;
    caution = `偏差 ${first.minOrb.toFixed(2)} 度的近相位容易让人过度投入，启动时也同步想好收尾边界。`;
    action = `围绕${target.area}写下本周一个清晰小目标，在 ${peak} 前完成第一个可见动作。`;
  } else {
    opportunity = `${peak}前后${transitingCn}与目标顺畅呼应，${target.area}容易获得外部配合，适合主动邀约。`;
    caution = `偏差 ${first.minOrb.toFixed(2)} 度的和谐能量舒服但易偷懒，别只停在口头聊得开心。`;
    action = `借顺流窗口把${target.area}里最顺手的一件事往前推一步，并当场约下一个跟进时间。`;
  }

  // 按相位性质微调一组非硬相位文案（六合与拱略有分工，避免千篇一律）
  if (!isHard && first.aspect === 'sextile') {
    opportunity = `${peak}前后${transitingCn}送来轻量级机会窗口，多回应一条消息就可能打开新局面。`;
    caution = `偏差 ${first.minOrb.toFixed(2)} 度的小相位力量温和，不主动伸手接就容易悄悄溜过去。`;
    action = `主动给两位相关的人发条具体消息，聊聊${target.area}有没有能搭把手的地方。`;
  }

  const phaseNote = applying ? '正走向本周最紧点' : '已过本周最紧点';
  const slowNote = isSlow ? '（慢行星底色，影响带有整周持续性）' : '';
  const transitNote = `行运${transitingCn}与本命${PLANET_CN[first.natalTarget]}成${ASPECT_CN[first.aspect]}，最小偏差 ${first.minOrb.toFixed(2)} 度，${phaseNote}${slowNote}`;

  return { opportunity, caution, action, transitNote };
}
