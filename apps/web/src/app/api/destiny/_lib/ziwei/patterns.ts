/**
 * 紫微格局判定与展示适配（ADR-0091）
 * - 判定逻辑：`./patterns-ref-core.ts` 及定贵/定富/定贫贱模块（移植自 Renhuai123/ziwei-doushu，MIT），不含定杂局。
 * - 适配层：把 iztro 命盘转换为参考判定的数据结构（亮度映射与参考仓库一致：庙旺→bright，陷不闲→dim，其余→normal；星曜亮度表不覆写）。
 * - 展示口径：
 *   - 仅 `excellent` 与 `good` 出吉格卡片（文案全部原创，不含古文原句）。
 *   - `caution` 与定贫贱局转成相关宫位「需留意」提示（重写成现代提醒 + 可做的事，绝不出现古籍凶格名称或古文断语）。
 *   - `neutral` 不展示。
 */
import type { ZiweiPattern } from '@repo/shared';
import { detectPatterns } from './patterns-ref-core';
import type { Palace, SiHua, Star, StarBrightness, ZiweiChart } from './patterns-ref-types';

export type AstrolabeLike = ReturnType<typeof import('iztro').astro.bySolar>;

const BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
const STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];

function mapBrightness(brightness?: string): { rough: 'bright' | 'normal' | 'dim'; raw?: StarBrightness } {
  if (!brightness) return { rough: 'normal' };
  const valid: StarBrightness[] = ['庙', '旺', '得', '利', '平', '不', '闲', '陷', '地'];
  const raw = valid.find((v) => brightness.includes(v));
  const rough = brightness.includes('庙') || brightness.includes('旺')
    ? 'bright'
    : brightness.includes('陷') || brightness.includes('不') || brightness.includes('闲')
      ? 'dim'
      : 'normal';
  return { rough, raw };
}

/** 把 iztro 命盘转成参考判定所需的 ZiweiChart 结构 */
export function toReferenceChart(astrolabe: AstrolabeLike): ZiweiChart {
  const sihuaMap = buildSihuaMap(astrolabe);

  const palaces: Palace[] = astrolabe.palaces.map((p, idx) => {
    const branch = BRANCHES.indexOf(p.earthlyBranch);
    const stem = STEMS.indexOf(p.heavenlyStem);
    const stars: Star[] = [...p.majorStars, ...p.minorStars, ...p.adjectiveStars]
      .filter((s) => s.name)
      .map((s) => {
        const { rough, raw } = mapBrightness(s.brightness);
        const siHua = sihuaMap.get(s.name);
        return {
          name: s.name,
          type: s.type === 'major' ? 'major' : 'minor',
          ...(siHua ? { siHua } : {}),
          brightness: rough,
          ...(raw ? { brightnessRaw: raw } : {}),
        };
      });
    return {
      branch,
      stem,
      name: p.name,
      stars,
      isMingGong: p.name === '命宫',
      isShenGong: Boolean(p.isBodyPalace),
      oppositeBranch: (branch + 6) % 12,
      isEmpty: p.majorStars.filter((s) => s.type === 'major').length === 0,
    };
  });

  return {
    mingGongBranch: BRANCHES.indexOf(astrolabe.earthlyBranchOfSoulPalace),
    shenGongBranch: BRANCHES.indexOf(astrolabe.earthlyBranchOfBodyPalace),
    palaces,
  };
}

function buildSihuaMap(astrolabe: AstrolabeLike): Map<string, SiHua> {
  const m = new Map<string, SiHua>();
  // 由生年天干获取四化星名：iztro astrolabe 在 major/minor star 上挂了 mutagen 字段，遍历更稳妥
  for (const p of astrolabe.palaces) {
    for (const s of [...p.majorStars, ...p.minorStars] as Array<{ name: string; mutagen?: string }>) {
      if (s.mutagen === '禄') m.set(s.name, '禄');
      else if (s.mutagen === '权') m.set(s.name, '权');
      else if (s.mutagen === '科') m.set(s.name, '科');
      else if (s.mutagen === '忌') m.set(s.name, '忌');
    }
  }
  return m;
}

/** 吉格原创解读文案库（按格名定制，绝不引用古文原句） */
const AUSPICIOUS_COPY: Record<string, { condition: string; bonusHint: string; breakHint: string }> = {
  君臣庆会: { condition: '紫微坐命，且有左辅、右弼同宫或三方来会，团队辅佐力量齐整。', bonusHint: '再有文昌文曲或天魁天钺加会时，统筹与贵人运更顺畅。', breakHint: '若命宫或三方被地空地劫重重冲破，贵人助力容易打折。' },
  紫府同宫: { condition: '紫微与天府两颗主星同守命宫或三方得地会照，帝星与库星相互配合。', bonusHint: '有左辅右弼或禄存来会，管理与守成能力互相加持。', breakHint: '若主星落陷或受煞星重度冲扰，容易想得多、推进慢。' },
  府相朝垣: { condition: '天府、天相分别坐守或会照命宫三方四正，稳重与协调力兼备。', bonusHint: '会合文昌文曲、天魁天钺时，事业口碑与职场人缘更好。', breakHint: '忌煞星同宫过重，容易因顾全规矩而错过果断时机。' },
  阳梁昌禄: { condition: '太阳、天梁与文昌或化禄相互会照，专业清誉与表达才华互相成就。', bonusHint: '在规则清晰的平台深耕专业，更容易建立公信力。', breakHint: '太阳落陷或逢化忌时，付出的努力未必立刻被看见。' },
  武贪格: { condition: '武曲与贪狼在三方四正呼应，务实执行力与开拓欲望兼备。', bonusHint: '晚运发力更明显，中年后累积的财富与资源整合力渐强。', breakHint: '冲动投入且不留备用金时，大开大合的波动会加大。' },
  杀破狼: { condition: '七杀、破军、贪狼在命、财帛、官禄三方会齐，开创与变革能量集中。', bonusHint: '适合有挑战、需要破局的新领域，变动中更能显身手。', breakHint: '容易耐不住平稳，变动过于频繁时难沉淀复利。' },
  机月同梁: { condition: '天机、太阴、天同、天梁在命财官三方会照，心思细腻、擅谋善守。', bonusHint: '在专业机构或稳定平台做策划统筹、顾问参谋更能发挥长处。', breakHint: '煞星冲重时容易思虑过多、行动偏慢。' },
  廉贞天相格: { condition: '廉贞与天相同守或相会，原则性与协调手腕兼具。', bonusHint: '适合制度明确又需要人际斡旋的岗位。', breakHint: '注意人情往来与公私边界，避免卷入是非。' },
  武曲七杀: { condition: '武曲与七杀形成刚强组合，决断力强、执行雷厉风行。', bonusHint: '目标明确时攻坚克难效率很高。', breakHint: '刚硬过强时容易忽略团队情绪，学会沟通缓冲。' },
  天同天梁格: { condition: '天同与天梁相会，温和包容与原则担当相辅相成。', bonusHint: '在人文服务、协调管理类岗位容易获得信任。', breakHint: '过于求稳容易安逸，给自己设一点进取目标。' },
  日月同宫: { condition: '太阳与太阴同守一宫，外显行动力与内在细腻度兼具。', bonusHint: '能看清大方向也不漏小细节，适合综合管理类事务。', breakHint: '两星亮度一明一暗时，状态容易随环境起伏。' },
  日月夹命: { condition: '太阳与太阴在命宫两侧相邻夹辅，得到环境与手足朋友的帮衬。', bonusHint: '做事容易有左右逢源的支持力量。', breakHint: '两星若处落陷之位，夹辅之力会减弱。' },
  巨日同宫: { condition: '巨门与太阳同宫或三方相会，口才思辨配光明磊落的表达力。', bonusHint: '靠专业讲解、教学、谈判或公开表达容易建立名气。', breakHint: '说话太直时留意语气分寸，避免无意伤人。' },
  石中隐玉: { condition: '巨门在特定得地宫位暗藏才学，属于先沉潜后发光的结构。', bonusHint: '年轻时多积累硬本领，中后期专业口碑渐显。', breakHint: '急于辩解或锋芒外露时，反而容易掩盖才华。' },
  明珠出海: { condition: '太阳太阴得地相照，三方四正清亮有序，格局开朗通透。', bonusHint: '在外部平台与公众事务中容易展现才华。', breakHint: '保持踏实作风，避免过度在意虚名。' },
  紫微入命: { condition: '紫微星入命宫，自我意识与统筹全局的倾向清晰。', bonusHint: '有吉星来会时更愿意承担责任、带团队做事。', breakHint: '保持谦逊听取异议，可避免主观偏强。' },
  辅弼夹命: { condition: '左辅、右弼在命宫两侧夹辅，做事易得帮手与助力。', bonusHint: '遇到关键节点常有人伸手相助。', breakHint: '也要培养独立决断力，不把希望全放在别人身上。' },
  昌曲夹命: { condition: '文昌、文曲在命宫两侧夹辅，文化学习力与表达气质加分。', bonusHint: '适合文字、策划、艺术或需要审美表达的领域。', breakHint: '把灵感落实成作品，避免只说不练。' },
  魁钺夹命: { condition: '天魁、天钺在命宫两侧夹辅，贵人星护持明显。', bonusHint: '在求学、求职或关键选择上容易得前辈点拨。', breakHint: '贵人指点后仍需自己努力执行。' },
  双禄朝垣: { condition: '生年禄与禄存同时会照命宫三方，财禄与福气有双重支撑。', bonusHint: '正财基础较稳，适合长期经营主业。', breakHint: '避免安逸守成，给收入增长保留学习投入。' },
  三奇加会: { condition: '化禄、化权、化科三奇在命宫三方四正会齐，机遇、行动力与名声齐备。', bonusHint: '主动出击时最容易把想法变成可见成绩。', breakHint: '若逢地空地劫冲破，落实环节要多下功夫。' },
  化禄入财: { condition: '生年化禄入财帛宫，对金钱流动与赚钱机会感受敏锐。', bonusHint: '在擅长的领域持续投入容易见到回报。', breakHint: '收入活络时记得储蓄，防止边赚边花。' },
  化权入官: { condition: '生年化权入官禄宫，事业心强，有担当与主导项目的意愿。', bonusHint: '敢于争取负责更大范围的事务。', breakHint: '注意授权与团队沟通，避免凡事亲力亲为。' },
  火贪格: { condition: '火星与贪狼同宫或三方得地会照，爆发力与行动力叠加，属于抓住机遇迅速推进的结构。', bonusHint: '在竞争激烈、讲求速度的赛道更容易脱颖而出。', breakHint: '若冲动上头不设止损线，来得快的势头去得也快。' },
  铃贪格: { condition: '铃星与贪狼同宫或三方会照，冷静酝酿后的爆发力强，眼光独到。', bonusHint: '沉住气看准时机再出手，往往能拿到别人没注意的成果。', breakHint: '忌情绪压抑后突然爆发，重要决定保持节奏稳定。' },
  昌曲同会: { condition: '文昌与文曲同宫或在三方相会，学习力、文字表达与审美能力俱佳。', bonusHint: '适合内容创作、策划、研究或需要文化素养的岗位。', breakHint: '把才华落到作品上，少停留在想法层面。' },
  昌曲坐命: { condition: '文昌或文曲入坐命宫，气质文雅、思维清晰、重精神生活。', bonusHint: '在学业与专业积累上容易取得成绩。', breakHint: '避免过于理想化，多接触现实执行。' },
  魁钺同会: { condition: '天魁与天钺贵人星在三方四正相会，人生关键节点易得助力。', bonusHint: '多虚心请教前辈与专业人士，贵人缘更旺。', breakHint: '自身实力扎实，贵人的帮助才接得住。' },
  辅弼同会: { condition: '左辅与右弼同宫或三方相会，团队协作风气好、执行力有支撑。', bonusHint: '善于借助团队力量完成个人难以独揽的任务。', breakHint: '明确职责分工，避免过度依赖他人。' },
  禄存守命: { condition: '禄存星入坐命宫，守财意识与积累能力较好，一生不缺衣食底气。', bonusHint: '适合稳健经营、长期储蓄与资产配置。', breakHint: '守财之外适度投资自己，别过于保守。' },
  禄存守身: { condition: '禄存星入身宫，后天经营与中年以后的财务基础扎实。', bonusHint: '随着年龄增长，积累与抗风险能力逐步增强。', breakHint: '保持稳健现金流，不盲目跟风扩张。' },
  天马入命: { condition: '天马星入命，行动力强、喜欢走动变化，闲不住。', bonusHint: '多走动、多接触外部机会容易打开局面。', breakHint: '变动要有方向，避免无目的奔波。' },
  天马在迁: { condition: '天马星在迁移宫，外出发展与异地机遇更有活力。', bonusHint: '出差、外派或跨城市合作容易带来新机会。', breakHint: '出行注意行程预留与安全细节。' },
  机月同梁三星会: { condition: '天机、太阴、天同、天梁中的三颗在命财官三方汇聚，文气与谋略兼备。', bonusHint: '在体制内或专业型组织做统筹规划更能发挥优势。', breakHint: '减少内耗与犹豫，计划定了就推进。' },
  科权双会: { condition: '化科与化权在命宫三方同会，专业能力与管理决断力互相加持。', bonusHint: '靠专业实力争取话语权，晋升路径更顺。', breakHint: '权威建立在尊重他人的基础上，避免固执。' },
  化科入命: { condition: '生年化科入坐命宫，自身重体面与专业口碑，容易给人可靠好印象。', bonusHint: '多展示作品与专业见解，名声自然积累。', breakHint: '少在意虚名标签，专注真实能力成长。' },
  化科入身: { condition: '生年化科在身宫，后天发展中个人声誉与贵人评价加分。', bonusHint: '在需要信任背书的行业更有优势。', breakHint: '把口碑落在每次交付的细节里。' },
  禄存守身加会: { condition: '禄存与吉星相照，财务安全感稳步提升。', bonusHint: '长期主义最适合你。', breakHint: '保持理性消费即可。' },
};

const GENERIC_GOOD_COPY = {
  condition: '星曜在命财官三方形成良性会照，相关宫位得到吉星扶持。',
  bonusHint: '保持专注投入，吉星的优势更容易变成实际成果。',
  breakHint: '若心性急躁或频繁改道，容易稀释这份助力。',
};

/** 把参考判定的吉格转成 ZiweiPattern（原创卡片文案） */
export function detectAuspiciousPatterns(astrolabe: AstrolabeLike): ZiweiPattern[] {
  return detectAndAdapt(astrolabe).patterns;
}

export type CautionSignal = {
  key: string;
  palaces: string[];
  text: string;
};

export type AdaptedPatterns = {
  patterns: ZiweiPattern[];
  cautions: CautionSignal[];
};

/** 通用兜底转化：不输出古凶格名与古文，只针对宫位性质给出中性现代提醒 */
function cautionTextForPalace(palace: string, hasBreakHint: boolean): string {
  const prefix = hasBreakHint ? '需留意进展易有反复或拉扯' : '需留意精力分散或小摩擦';
  const tips: Record<string, string> = {
    命宫: `${prefix}，做决定前多核对一次客观条件，把节奏放慢半拍反而更稳。`,
    兄弟: `${prefix}，与同辈或朋友有分歧时先就事论事，不把情绪混进交情里。`,
    夫妻: `${prefix}，亲密关系里少争谁对谁错，把需求平和说出来更容易被接住。`,
    子女: `${prefix}，对晚辈少催促多陪伴，给明确规则的同时留出自主空间。`,
    财帛: `${prefix}，涉及金钱往来留好凭证、谨慎大额投入，守住现金流底线。`,
    疾厄: `${prefix}，忙碌时别硬扛疲劳，保持规律作息，身体不适及时检查。`,
    迁移: `${prefix}，出门在外行程多备预案，重要约定用文字确认避免口说无凭。`,
    仆役: `${prefix}，合作把分工与责任写清楚，熟人之间也要明算账。`,
    官禄: `${prefix}，工作推进容易遇到修改或阻力，拆成小步骤逐项推进。`,
    田宅: `${prefix}，家里琐事提前沟通分工，房屋设备定期维护少烦恼。`,
    福德: `${prefix}，别让琐事在脑子里打转，睡前留点时间安静放空。`,
    父母: `${prefix}，与长辈或上级意见不同时先听清对方顾虑，再平和说明想法。`,
  };
  return tips[palace] ?? tips['命宫'];
}

export function detectAndAdapt(astrolabe: AstrolabeLike): AdaptedPatterns {
  const refChart = toReferenceChart(astrolabe);
  const hits = detectPatterns(refChart);
  const patterns: ZiweiPattern[] = [];
  const cautions: CautionSignal[] = [];
  const seenCaution = new Set<string>();

  for (const h of hits) {
    // 安全红线：虽在某些条件下 level 被判为 good/excellent，但古名本身带煞气或生僻刑具词（如马头带箭、刑囚夹印、羊刃入庙），
    // 一律不得作为吉格卡片展示，统一走下方 caution 分支转成宫位「需留意」现代提示。
    const disallowedPatternName = BANNED_AS_CARD_NAMES.has(h.name);
    if (!disallowedPatternName && (h.level === 'excellent' || h.level === 'good')) {
      const copy = AUSPICIOUS_COPY[h.name] ?? { condition: GENERIC_GOOD_COPY.condition, bonusHint: h.conditions?.bonus?.length ? `命盘会照吉星条件齐备：共得 ${h.conditions.bonus.length} 项加成助力。` : GENERIC_GOOD_COPY.bonusHint, breakHint: GENERIC_GOOD_COPY.breakHint };
      // bonus 文案必须全部原创：不直接引用参考库的 conditions.bonus（含「古书云」「武职大贵」等古文与旧词）
      const bonus = copy.bonusHint ? [copy.bonusHint] : [];
      patterns.push({
        name: h.name,
        level: h.level,
        condition: copy.condition,
        bonus,
        breakHint: h.conditions?.breaking?.length ? '当前盘有破格因素提示：关键细节多复核、避免冲动拍板可缓解。' : copy.breakHint,
        source: h.source || '紫微斗数传统格局整理（按星曜会照结构判定）',
        palaces: Array.from(new Set(h.palaces && h.palaces.length ? h.palaces : ['命宫'])),
      });
    } else if (h.level === 'caution' || disallowedPatternName) {
      // 凶格与定贫贱局：不暴露古名、不引用古文，映射到相关宫位重写成现代「需留意」
      const rawTargets = (h.palaces ?? []).map((n) => n.replace(/宫$/, ''));
      const targets = rawTargets.filter((n) => PALACE_LABEL_SET.has(n));
      const finalTargets = targets.length > 0 ? targets : inferCautionPalaces(h.name);
      for (const pal of finalTargets.slice(0, 2)) {
        const text = cautionTextForPalace(pal, Boolean(h.conditions?.breaking?.length));
        const dedupKey = `${pal}:${text}`;
        if (!seenCaution.has(dedupKey)) {
          seenCaution.add(dedupKey);
          cautions.push({ key: `pattern-${cautions.length}`, palaces: [pal], text });
        }
      }
    }
    // neutral 不展示
  }

  // 同名吉格去重（严格表与宽松版合并后仍可能同名）
  const dedupMap = new Map<string, ZiweiPattern>();
  for (const p of patterns) {
    if (!dedupMap.has(p.name)) dedupMap.set(p.name, p);
  }
  return { patterns: [...dedupMap.values()], cautions };
}

/** 禁出卡片古名集合：或带武职杀伐凶名，或虽列贵局但古名带刑/刃（如刑囚夹印、羊刃入庙） */
const BANNED_AS_CARD_NAMES = new Set([
  '马头带箭', '马头带剑', '刑囚夹印', '羊刃入庙',
]);

const PALACE_LABEL_SET = new Set(['命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄', '迁移', '仆役', '官禄', '田宅', '福德', '父母']);

/** 部分识别器（如化忌落宫）只给泛化宫位时，按格名类型推断落点宫位 */
function inferCautionPalaces(name: string): string[] {
  if (name.includes('化忌')) return ['命宫', '迁移'];
  if (name.includes('夹命') || name.includes('夹忌')) return ['命宫'];
  return ['命宫'];
}
