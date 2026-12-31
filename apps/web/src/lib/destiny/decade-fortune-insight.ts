import type { BaziChartBasis, BaziChartDecadeFortune } from '@repo/shared';

/** 大运阶段标签（纯展示辅助；断语文案由服务端断语库统一产出）。按年表年份判断，与当前大运的取法同一口径 */
export function getDecadePhaseLabel(
  decade: BaziChartDecadeFortune,
  currentYear: number | null | undefined,
): '前五年' | '后五年' | null {
  if (currentYear == null) return null;
  if (currentYear < decade.startYear || currentYear > decade.endYear) return null;
  return currentYear <= decade.startYear + 4 ? '前五年' : '后五年';
}

function buildFallbackSummary(
  basis: BaziChartBasis,
  stemTenGod: string,
  branchMainTenGod: string,
  natalNotes: string[],
): string {
  const dominant = [...basis.tenGodStats].sort((a, b) => b.value - a.value)[0];
  const dominantHint = dominant ? `你命局${dominant.label}偏显，` : '';
  const natal = natalNotes[0];
  if (natal) {
    return `${dominantHint}这步运天干${stemTenGod}、地支藏${branchMainTenGod}，${natal}。`;
  }
  return `${dominantHint}这步运主外${stemTenGod}、主内${branchMainTenGod}，节奏与命局既有优势会重新组合。`;
}

function buildFallbackStemPhase(stemTenGod: string): string {
  const map: Record<string, string> = {
    比肩: '主动争取位置',
    劫财: '合作先定规则',
    食神: '多输出多展示',
    伤官: '试新方法、控措辞',
    正财: '深耕主业',
    偏财: '筛选副业机会',
    正官: '守规矩攒口碑',
    七杀: '拆目标逐个攻坚',
    正印: '进修或对接导师',
    偏印: '深耕小众技能',
  };
  return map[stemTenGod] ?? '按外在节奏调整';
}

function buildFallbackBranchPhase(branchMainTenGod: string): string {
  const map: Record<string, string> = {
    比肩: '维护核心圈子',
    劫财: '减少无效社交',
    食神: '作品做成系列',
    伤官: '收敛锋芒落地',
    正财: '优化开支结构',
    偏财: '只抓高确定性机会',
    正官: '做长期布局',
    七杀: '留出恢复时间',
    正印: '整理方法论',
    偏印: '研究转成产品',
  };
  return map[branchMainTenGod] ?? '调整内在重心';
}
