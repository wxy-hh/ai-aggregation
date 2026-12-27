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
  日月同宫: { condition: '太阳与太阴在丑宫或未宫同守一宫，明朗外显与细腻内敛同在一处。', bonusHint: '能看清大方向也不漏小细节，适合综合管理类事务。', breakHint: '两星亮度一明一暗时，状态容易随环境起伏。' },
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
  // ── 《全书》定贵局 / 定富局严格判定的 21 格（原落通用兜底，现按格名定制）──
  坐贵向贵: { condition: '天魁与天钺一颗坐命宫、一颗在对宫照应，贵人星一坐一拱。', bonusHint: '遇到关键节点容易得到长辈或前辈的实质帮助。', breakHint: '对宫贵人在外，遇到难题别闷头自己扛，主动开口请教更容易打开思路。' },
  七杀朝斗: { condition: '七杀守命，且命宫落在子、寅、午或申宫，冲劲与决断力有发挥空间。', bonusHint: '适合承担有难度、需要拍板的任务，越有挑战越能出状态。', breakHint: '锋芒太露时容易四面树敌，重要决定先听一圈意见。' },
  日月夹财: { condition: '武曲守命宫或财帛宫，太阴在前一宫、太阳在后一宫相夹。', bonusHint: '赚钱靠务实执行，主业收入之外也容易遇到资源与贵人的帮衬。', breakHint: '容易把他人的帮衬当成理所当然，涉及利益分配时先主动把账算清。' },
  辅弼拱主: { condition: '紫微守命，左辅与右弼同宫、夹辅或在三方来会。', bonusHint: '紫微坐命本有统筹意识，左右手齐备时更适合把大目标拆给合适的人。', breakHint: '有人分担执行时，也要留一个敢提反对意见的人，别只听顺耳话。' },
  日出扶桑: { condition: '太阳在卯宫，命宫或官禄宫同在卯宫，光明磊落的特质更明显。', bonusHint: '在公开表达、专业服务类事务上更容易被看见。', breakHint: '表现亮眼时容易把别人的期待都扛上身，学会把部分责任分给搭档。' },
  紫府朝垣: { condition: '命宫在寅或申，紫微与天府同宫坐命，帝星与库星同守。', bonusHint: '既有统筹全局的意识，也有守成积累的耐心。', breakHint: '稳重过头容易错过窗口，该出手时别只等万全。' },
  日月照璧: { condition: '太阳与太阴同在田宅宫，居家与置业方面有明暗两重助力。', bonusHint: '适合把精力放在家庭空间与长期资产的打理上。', breakHint: '居家事务上别只顾大体面，细节与现金流更要留心。' },
  日月同临: { condition: '太阳与太阴同守命宫，你既有往前冲的劲头，也有体察细节的耐心。', bonusHint: '在需要自己拿主意、又要照顾搭档感受的合作里，更容易被人托付事情。', breakHint: '别为了兼顾两头把自己绷得太紧，重要决定先放一晚再拍板。' },
  日月并明: { condition: '太阳在巳宫、太阴在酉宫，且命宫落在巳宫或酉宫。', bonusHint: '名声与实质容易两头兼顾，适合靠专业口碑立足。', breakHint: '两星各在一方时助力偏分散，专注一件事更容易做出成果。' },
  巨机居卯: { condition: '巨门与天机同在卯宫守命，思辨口才与机谋策划同宫。', bonusHint: '靠分析、策划与表达吃饭的岗位最能发挥长处。', breakHint: '口才太好容易变成争辩，表达时多留三分余地。' },
  月落亥宫: { condition: '太阴在亥宫守命，内敛细腻与筹划能力在命宫得地。', bonusHint: '适合需要耐心、审美与长期筹划的工作。', breakHint: '容易把情绪压在心底，找信任的人聊一聊比独自消化更稳。' },
  金灿光辉: { condition: '太阳单守命宫且命在午宫，光明外显的特质最为鲜明。', bonusHint: '在需要露面、主导与照亮他人的场合容易出彩。', breakHint: '一直处在聚光灯下容易疲惫，给自己留一段不被打扰的时间。' },
  武曲守垣: { condition: '武曲守命于卯宫，做事重实效、讲执行的特质更鲜明。', bonusHint: '做事讲效率与结果，适合靠硬本事立足。', breakHint: '过于讲求效率时容易忽略人情，沟通上多留一分柔和。' },
  权禄生逢: { condition: '命宫同时坐化权与化禄，且两星都不落陷，担当与财禄同来。', bonusHint: '有主导事务的意愿，也有实际资源可以调动。', breakHint: '权柄与资源都在手里时容易揽事过多，学会分权与授权。' },
  月生沧海: { condition: '太阴在子宫守田宅宫，居家与内在安定感有依托。', bonusHint: '家庭空间与长期积累方面容易有稳定的好结果。', breakHint: '把安定看得太重时容易保守，适度给自己一点新尝试。' },
  科权禄拱: { condition: '化禄、化权、化科同会命宫三方四正，资源、决断与口碑彼此呼应。', bonusHint: '在跨部门协作或争取外部支持时，更容易拿到实质资源与话语空间。', breakHint: '资源、话语权与好名声别全抓在自己手里，把出风头的环节分给搭档更长久。' },
  明禄暗禄: { condition: '禄存守命宫，对宫又有化禄来照，明暗两重财禄相会。', bonusHint: '自己守得住基本盘，也常有外部合作或新机会主动找上门。', breakHint: '外面的机会一多容易分心折腾，先守好手头稳定收入再考虑扩展。' },
  禄马佩印: { condition: '天马守命，禄存或化禄同宫或紧随其后，天相也同宫坐守。', bonusHint: '动中求财的机会较多，适合奔走、外派与跨地域的事务。', breakHint: '奔波太多时容易顾此失彼，出行与变动前先留备选方案。' },
  科明暗禄: { condition: '命宫坐化科，对宫有禄存来照，名声与财禄互相衬托。', bonusHint: '专业口碑容易带来实际的收益，适合靠信誉做事。', breakHint: '名声与收益未必同步到账，别为撑场面提前透支。' },
  贪火相逢: { condition: '贪狼与火星同宫守命，且两星都处在庙旺的亮度。', bonusHint: '热情与表现力容易被现场气氛带动，适合需要人气与互动的工作。', breakHint: '熟人局里一拍即合容易直接投钱，合伙投入前先把规则与退出条件写清。' },
  财禄夹马: { condition: '天马守命，武曲与禄存在前后两宫相夹，行动与财禄互相带动。', bonusHint: '在走动与变动中更容易遇到赚钱的机会。', breakHint: '变动频繁时财务容易失焦，重要收支留好记录。' },
};

/** 「X化禄入命」文案（按化禄星生成；十天干各化一星，参考判定只给格名不给星性） */
const HUA_LU_RU_MING_COPY: Record<string, { trait: string; bonusHint: string; breakHint: string }> = {
  廉贞: { trait: '秩序感与企图心同在，做事讲原则也有目标', bonusHint: '在制度明确的环境里容易把目标落到实处', breakHint: '情绪起伏时容易钻牛角尖，先冷处理再决定' },
  天机: { trait: '思路活、点子多，善于谋划与变通', bonusHint: '适合策划、分析与需要快速反应的工作', breakHint: '想法太多容易迟迟不动手，先定一个最小动作' },
  天同: { trait: '温和随和，人缘与福气偏厚', bonusHint: '在协调、服务类事务上容易得到好感', breakHint: '容易安于舒服的节奏而推迟正事，先给本周定一件必完成的小事' },
  太阴: { trait: '细腻内敛，善于筹划与积累', bonusHint: '适合需要耐心、审美与长期积累的领域', breakHint: '筹划得太细容易迟迟不敢投入，有七成把握就可以先小步试一试' },
  贪狼: { trait: '多才多艺，社交与应酬能力突出', bonusHint: '人脉与才艺容易带来实际机会', breakHint: '人脉广不等于每局都要到，饭局应酬先挑对主业有帮助的几场' },
  武曲: { trait: '务实果断，执行力与理财意识强', bonusHint: '靠硬本事与实业经营更容易见到回报', breakHint: '算得太精容易伤人情，合作上多留余地' },
  太阳: { trait: '光明外显，热情且愿意付出', bonusHint: '乐于分享资源与机会，在需要带头聚人气的场合更容易打开局面', breakHint: '付出多时容易忽略自己，先照顾好自身状态' },
  巨门: { trait: '口才与思辨突出，善于分析与表达', bonusHint: '靠咨询、谈判或专业内容输出，更容易把口才转成实际收益', breakHint: '表达太直容易引发争议，注意语气与场合' },
  天梁: { trait: '原则感强，有长辈缘与照顾他人的倾向', bonusHint: '在需要把关、顾问与带人的角色上更合适', breakHint: '替人兜底太多容易累，先分清责任边界' },
  破军: { trait: '开创与变革的劲头足，敢于打破旧局面', bonusHint: '在需要破局与重建的事务上容易做出成绩', breakHint: '变动太猛时容易伤及既有积累，动之前留后手' },
};

/** 命中破格因素时的专属提示（按格名；参考库的破格短语含古文与凶格名，不展示） */
const BREAKING_COPY: Record<string, string> = {
  府相朝垣: '本盘命宫或三方煞星偏重，守规矩时也容易急躁或卡壳，重要事先定个拍板期限。',
  日月同宫: '本盘日月宫有煞星同坐，状态起伏时先把节奏放慢，别在低点做决定。',
  武贪格: '本盘武贪宫带煞或遇空劫，投入前先设止损线与备用金，大开大合才可控。',
  机月同梁: '本盘煞星偏重，思虑过多时给自己定一个行动截止时间，先做再调整。',
  紫府同宫: '本盘紫府宫遇空劫或双煞，想得多、推进慢时先把目标拆小，一件件落地。',
  火贪格: '本盘贪狼宫带煞或遇空劫，势头来得快去得也快，见好就收比追高更稳。',
  铃贪格: '本盘铃贪宫带煞或遇空劫，酝酿后的爆发要留余地，重要决定避开情绪高点。',
  双禄朝垣: '本盘命宫遇空劫，财禄容易来去匆匆，账目与储蓄更要自己盯紧。',
  日月夹命: '本盘日月落陷，夹辅之力偏弱，重要事务别只靠外部助力，自己多走一步。',
  阳梁昌禄: '本盘太阳落陷或三方煞重，付出未必立刻被看见，把成果落在可验证的作品上。',
  君臣庆会: '本盘命宫三方四正会聚空劫星较多，贵人助力容易打折，关键事务先备好替代方案。',
  明珠出海: '本盘三方四正煞星会照偏多，才华展示容易受干扰，先在熟悉的领域把口碑做实。',
};

/** 未定制破格提示时的兜底（理论上吉格不会走到这里，保留以防新增识别器漏配） */
const GENERIC_BREAKING_COPY = '当前盘有破格因素提示：关键细节多复核、避免冲动拍板可缓解。';

/** 取吉格文案：静态表 →「X化禄入命」按星生成 → null（交调用方兜底） */
function auspiciousCopyFor(name: string): { condition: string; bonusHint: string; breakHint: string } | null {
  const staticCopy = AUSPICIOUS_COPY[name];
  if (staticCopy) return staticCopy;
  const matched = /^(.+?)化禄入命$/.exec(name);
  const huaLu = matched ? HUA_LU_RU_MING_COPY[matched[1]] : undefined;
  if (matched && huaLu) {
    return {
      condition: `生年${matched[1]}化禄入坐命宫，${huaLu.trait}。`,
      bonusHint: huaLu.bonusHint,
      breakHint: huaLu.breakHint,
    };
  }
  return null;
}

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
      const copy = auspiciousCopyFor(h.name) ?? { condition: GENERIC_GOOD_COPY.condition, bonusHint: h.conditions?.bonus?.length ? `命盘会照吉星条件齐备：共得 ${h.conditions.bonus.length} 项加成助力。` : GENERIC_GOOD_COPY.bonusHint, breakHint: GENERIC_GOOD_COPY.breakHint };
      // bonus 文案必须全部原创：不直接引用参考库的 conditions.bonus（含「古书云」「武职大贵」等古文与旧词）
      const bonus = copy.bonusHint ? [copy.bonusHint] : [];
      patterns.push({
        name: h.name,
        level: h.level,
        condition: copy.condition,
        bonus,
        breakHint: h.conditions?.breaking?.length ? (BREAKING_COPY[h.name] ?? GENERIC_BREAKING_COPY) : copy.breakHint,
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

  // 恒共现格局合并：严格版是宽松版的子集，同盘只会同时命中，保留宽松版一张卡
  const hitNames = new Set(patterns.map((p) => p.name));
  const merged = patterns.filter((p) => {
    const counterpart = CO_OCCURRING_COUNTERPART.get(p.name);
    return !(counterpart && hitNames.has(counterpart));
  });

  // 同名吉格去重（严格表与宽松版合并后仍可能同名）
  const dedupMap = new Map<string, ZiweiPattern>();
  for (const p of merged) {
    if (!dedupMap.has(p.name)) dedupMap.set(p.name, p);
  }
  return { patterns: [...dedupMap.values()], cautions };
}

/**
 * 恒共现格局：安星法上严格版必然同时命中宽松版（同盘 100% 共现），两张卡讲的是同一结构。
 * 键为被合并掉的严格版格名，值为保留的宽松版格名。参考判定逻辑不动，只在展示层合并。
 */
const CO_OCCURRING_COUNTERPART = new Map<string, string>([
  ['日月同临', '日月同宫'],
  ['科权禄拱', '三奇加会'],
  ['明禄暗禄', '双禄朝垣'],
  ['贪火相逢', '火贪格'],
]);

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
