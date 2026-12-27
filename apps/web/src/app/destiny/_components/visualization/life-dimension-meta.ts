import type { DestinyLifeDimension, LifeDimensionKey, LifeDimensionLevel } from '../types';

export const LIFE_DIMENSION_META: Record<LifeDimensionKey, { label: string; hint: string }> = {
  career: { label: '事业', hint: '职场节奏、目标感与做事方式' },
  wealth: { label: '财运', hint: '求财方式、资源安排与收支习惯' },
  health: { label: '健康', hint: '精力状态、作息与日常恢复' },
  love: { label: '感情', hint: '亲密关系、表达与相处模式' },
  wisdom: { label: '智慧/创造', hint: '学习吸收、思考深度与表达输出' },
};

export const LIFE_DIMENSION_LEVEL_TEXT: Record<LifeDimensionLevel, string> = {
  strong: '较强',
  steady: '平稳',
  caution: '需留意',
};

/** 旧数据无 summary 时按档位给一句温和兜底（不出现分数或吉凶） */
const LEVEL_FALLBACK: Record<LifeDimensionKey, Record<LifeDimensionLevel, string>> = {
  career: {
    strong: '规则与目标感较足，推进职责型事务相对顺手。',
    steady: '做事节奏相对均衡，按既定步骤推进更稳当。',
    caution: '外部要求容易集中到自己身上，注意分清主次。',
  },
  wealth: {
    strong: '对收支与资源配置比较敏感，适合按计划打理。',
    steady: '收支习惯相对平稳，适合细水长流地积累。',
    caution: '人情与合伙开销容易分薄结余，先留好预算。',
  },
  health: {
    strong: '精力底子与恢复习惯相对较好，保持规律即可。',
    steady: '整体作息处于平稳区间，注意劳逸结合。',
    caution: '忙碌时容易压缩睡眠和吃饭时间，先把作息定稳。',
  },
  love: {
    strong: '在关系里愿意付出也听得进话，相处较有温度。',
    steady: '相处节奏偏温和，适合慢慢建立信任。',
    caution: '亲近时说话容易偏直，小事上多留一点缓冲。',
  },
  wisdom: {
    strong: '吸收新知与整理思路的速度比较快。',
    steady: '学习与思考节奏平稳，适合持续打磨。',
    caution: '想法容易停在脑子里，先小步落地成作品。',
  },
};

function isValidLevel(d: DestinyLifeDimension): boolean {
  return d.level === 'strong' || d.level === 'steady' || d.level === 'caution';
}

const DISPLAY_ORDER: LifeDimensionKey[] = ['career', 'wealth', 'health', 'love', 'wisdom'];

export function resolveLifeDimensionsForDisplay(
  lifeDimensions?: DestinyLifeDimension[] | null
): DestinyLifeDimension[] | null {
  if (!lifeDimensions || lifeDimensions.length !== 5) return null;
  if (!lifeDimensions.every(isValidLevel)) return null;
  const map = new Map(lifeDimensions.map((d) => [d.key, d]));
  return DISPLAY_ORDER.map((key) => map.get(key)).filter((d): d is DestinyLifeDimension => Boolean(d));
}

export function getLifeDimensionDisplaySummary(dimension: DestinyLifeDimension): string {
  const trimmed = dimension.summary?.trim();
  if (trimmed) return trimmed;
  return LEVEL_FALLBACK[dimension.key][dimension.level];
}
