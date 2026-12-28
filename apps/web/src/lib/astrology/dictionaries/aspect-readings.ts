/**
 * dictionaries/aspect-readings.ts —— 核心相位独立三段式断语库（ADR-0095 D5 第 13 条）
 *
 * 对高频核心星体对（个人行星两两及与日木土天海冥主要组合）提供独立三段式；
 * 未列出的组合用多套不同句式骨架组合器补全。键统一为 `${字典序小}:${字典序大}:${相位}`。
 * 每段 `energy` / `life` / `practice` 净字数控制在 ≤60 字以内。
 */

import type { AspectType, PlanetBody } from '../chart-facts';
import { ASPECT_CN, PLANET_CN } from '../zh-names';

export interface AspectTriple {
  energy: string;
  life: string;
  practice: string;
}

export const SPECIFIC: Record<string, AspectTriple> = {
  'moon:sun:conjunction': {
    energy: '自我意志与情绪需要同频，你很难长期装出另一个样子。',
    life: '想做和安心常是同一件事，决断快，但也容易只认自己的理。',
    practice: '做一次重要决定前，先问这是真心想做，还是只想被安慰。',
  },
  'moon:sun:opposition': {
    energy: '外在目标与内在安全感像两端砝码，拉扯中也互相成全。',
    life: '忙事业时亏欠生活，顾生活时又焦虑进度，容易周期性摇摆。',
    practice: '把一周分成两半，一天追结果，一天专门照顾睡眠和吃饭。',
  },
  'moon:sun:square': {
    energy: '理智想抵达的方向，常撞上情绪尚未准备好的门槛。',
    life: '你常在「应该做」和「想休息」之间内耗，逼太紧反而拖延。',
    practice: '状态卡住时先离开工位走十分钟，回来只切最小的一步。',
  },
  'moon:sun:trine': {
    energy: '心里想要什么，行动上就愿意去追，内在协调是底盘。',
    life: '适应力强，遇事先稳住自己再推进，身边人跟你相处觉得省心。',
    practice: '把这份顺畅用在带动身边人上，主动推一次合作或邀约。',
  },
  'moon:sun:sextile': {
    energy: '感性与理性有温和的连接口，愿意给彼此调整留空间。',
    life: '遇到摩擦你懂得找台阶下，日常小事不容易升级成大矛盾。',
    practice: '每周写三行小复盘，记下「把情绪说清楚」带来的好结果。',
  },
  'saturn:sun:conjunction': {
    energy: '自我要求与责任意识压得很实，习惯用成果证明分量。',
    life: '别人觉得你可靠能扛事，你自己却常觉得还不够好、不敢停。',
    practice: '把「必须做到一百分」改成「先交一版七十分的草稿」。',
  },
  'saturn:sun:square': {
    energy: '权威期待与自我意志较劲，总在等一个被认可的时刻。',
    life: '面对严苛标准或强势上级容易紧绷，怕被否定而不敢试错。',
    practice: '挑出一件你做得不错的小事写下来，认真认可自己一次。',
  },
  'saturn:sun:opposition': {
    energy: '想成为的样子与外界规则正面相对，需要长期磨合。',
    life: '合作或职场里常感觉被约束，容易把责任全揽到自己身上。',
    practice: '写下「我选择承担的部分」，把本属于别人的责任还回去。',
  },
  'jupiter:sun:conjunction': {
    energy: '信念与自我扩张拧成一股劲，对未来天然抱有信心。',
    life: '机会和贵人容易靠近你，但有时摊子铺太大、答应得太满。',
    practice: '每次新接机会时先写下要放弃什么，确保精力留有余量。',
  },
  'jupiter:sun:trine': {
    energy: '乐观与行动力相互滋养，顺境里很容易滚起雪球。',
    life: '遇到坎儿恢复得快，别人也愿意把好消息第一个告诉你。',
    practice: '趁手顺推进那件一直想做的大计划，把第一步写进日历。',
  },
  'moon:saturn:conjunction': {
    energy: '情绪被责任包裹得很严实，习惯先处理问题再处理感受。',
    life: '难过时不爱麻烦别人，常被夸成熟，夜深人静却容易孤单。',
    practice: '找一位信得过的朋友，把「我没事」换成「我今天有点累」。',
  },
  'moon:saturn:square': {
    energy: '情绪安全感与现实压力交锋，放松对你像一门功课。',
    life: '遇到压力先自责或先干活，很难心安理得地休息。',
    practice: '给放松设一个具体闹钟，到点允许自己名正言顺地停下来。',
  },
  'moon:venus:conjunction': {
    energy: '情绪与审美绑得很紧，感受力细腻，天然亲近美与温柔。',
    life: '既能照顾别人心情也很懂情调，但容易为和谐咽下委屈。',
    practice: '下一次心里不舒服时，先说出自己的需要再顾及气氛。',
  },
  'mars:venus:conjunction': {
    energy: '爱与行动贴得很近，喜欢一个人就会想靠近、想行动。',
    life: '感情里既有吸引力也有热度，节奏快，急起来偶尔呛人。',
    practice: '想脱口而出指责时停三秒，换成一句「我有点着急」。',
  },
  'mars:venus:square': {
    energy: '想要的亲密感与自由激情较劲，吸引与摩擦同源。',
    life: '容易被有张力的人吸引，真亲近了又烦被管，节奏忽冷忽热。',
    practice: '和伴侣约定每周一次不谈压力的「轻约会」，只做开心的事。',
  },
  'mars:venus:trine': {
    energy: '审美与行动力配合默契，你的喜欢自然而不拧巴。',
    life: '人际里坦荡有魅力，追热爱的事不拖沓，桃花与创意都顺。',
    practice: '把这份热度用在手作、穿搭或一次主动邀约上。',
  },
  'jupiter:venus:conjunction': {
    energy: '爱与慷慨叠加在一起，对生活和喜欢的人出手大方。',
    life: '容易收获善意与馈赠，人缘好，有时也高估彼此的承受力。',
    practice: '请客或送礼前先看一眼本月预算，让温柔也有分寸。',
  },
  'jupiter:venus:trine': {
    energy: '愉悦感与开阔度自然流动，身上有一种让人放松的气场。',
    life: '对美和艺术有敏锐直觉，社交场合容易遇到谈得来的人。',
    practice: '安排一次看展、听现场或去一家收藏很久的小店。',
  },
  'mars:saturn:conjunction': {
    energy: '油门与刹车踩在同一处，既有狠劲又极度谨慎。',
    life: '做事前反复评估风险，一旦启动就很能坚持，启动却很费劲。',
    practice: '把新项目切出十分钟「允许粗糙」的试用版，先跑起来。',
  },
  'mars:saturn:square': {
    energy: '行动力撞上现实阻力，想快时总被规则或细节拖住。',
    life: '容易在关键时刻憋着一股火，觉得付出多却被卡住。',
    practice: '把阻力拆成三个具体环节，逐条去找对应的人对齐。',
  },
  'mars:saturn:opposition': {
    energy: '冲劲与外部限制两端拔河，在「冲出去」与「被按住」间切换。',
    life: '容易碰到节奏不合的合作方，硬顶容易两败俱伤。',
    practice: '先用书面列出事实分歧，再约一次只谈解决方案的沟通。',
  },
  'mercury:venus:conjunction': {
    energy: '思考与审美融为一体，你的话自带分寸和画面感。',
    life: '写东西、聊天或谈合作都很有说服力，别人爱听你的想法。',
    practice: '把最近攒的一个好想法写成短文案发出去，让它被看见。',
  },
  'mars:mercury:conjunction': {
    energy: '思维跑得像刀锋一样快，想到就立刻想争辩或推进。',
    life: '抓重点极准、反应敏捷，但累了的时候说话容易带刺。',
    practice: '发重要消息前重读第一句，把质问句改成陈述句。',
  },
  'mars:mercury:trine': {
    energy: '脑子与手脚配合利落，判断一做出来就能执行。',
    life: '处理突发状况很拿手，谈判或临场应变常能占得上风。',
    practice: '用这份利落清理一件拖了很久的沟通或合同尾款。',
  },
  'saturn:venus:conjunction': {
    energy: '深情与克制叠在一起，不轻易动心，动心了就想负责。',
    life: '挑选朋友与伴侣门槛高，宁缺毋滥，熟悉后才发现很深情。',
    practice: '给在意的人多一个口头肯定，别让好心只藏在行动里。',
  },
  'saturn:venus:square': {
    energy: '渴望亲密的心被现实顾虑拉住，总担心自己不够好。',
    life: '在喜欢的人面前容易收着，或习惯用过度付出来换安全感。',
    practice: '把一次「替对方做事」换成一次「一起轻松做点什么」。',
  },
  'jupiter:mercury:trine': {
    energy: '细节思考与大方向视野相得益彰，讲得清逻辑也画得出蓝图。',
    life: '学新东西快，做方案或讲课时别人很容易跟上你的思路。',
    practice: '把大想法整理成三页提纲，约个同频的人碰撞一下。',
  },
  'jupiter:mars:conjunction': {
    energy: '行动与信念互相点火，认准方向就敢往前冲。',
    life: '开拓能力强、魄力足，有时太乐观而低估了成本。',
    practice: '全速推进前留半小时写一份「最坏情况预案」。',
  },
  'jupiter:mars:trine': {
    energy: '勇气与机遇配合顺畅，敢闯的同时也容易踩准节拍。',
    life: '行动力旺、抗压恢复快，适合开拓新领域或启动新项目。',
    practice: '主动迈出一步犹豫很久的跨界尝试，好运喜欢接勇敢的人。',
  },
  'moon:pluto:conjunction': {
    energy: '情绪感受带有强穿透力，爱恨都很深，很难真正敷衍。',
    life: '能敏锐察觉别人没说出口的情绪，也容易因小事想得很深。',
    practice: '察觉自己反复揣测时，直接问一个具体问题，别靠脑补。',
  },
  'pluto:venus:conjunction': {
    energy: '爱不是淡淡的喜欢，而是深度投入与灵魂级吸引。',
    life: '感情里全情投入、占有欲也强，很难接受半途而废的暧昧。',
    practice: '把掌控欲换成一次坦诚对话，聊聊彼此最害怕什么。',
  },
  'mars:sun:conjunction': {
    energy: '自我方向与行动力贴得很紧，想到就干是你的标志。',
    life: '推进事情雷厉风行，不喜欢等人，但累了容易硬冲。',
    practice: '每天开工前选出唯一一件最重要的事先做完。',
  },
  'mars:sun:trine': {
    energy: '意志与体能配合默契，你的热情很容易感染别人。',
    life: '做事有冲劲也有耐力，遇到什么新任务都敢第一个上。',
    practice: '用这股顺劲开启一项新运动或推进搁置的健身计划。',
  },
  'mars:sun:square': {
    energy: '自我意志与行动冲动互相顶牛，越急越想证明自己。',
    life: '容易因为一句话不服气就硬碰硬，事后又觉得没必要。',
    practice: '想争输赢时先离开现场五分钟，问自己是争事还是争气。',
  },
  'neptune:sun:conjunction': {
    energy: '自我边界像水一样柔软，想象力与共情力是你的天赋底色。',
    life: '艺术感受力很强，也容易受周围人影响而忘了自己要什么。',
    practice: '每天留十分钟独处不碰手机，只听自己心里真正的念头。',
  },
  'neptune:sun:square': {
    energy: '理想化的画面与现实轨道有落差，容易在迷雾里找方向。',
    life: '有时把某个人或机会想得过于美好，落地后略感失落。',
    practice: '做判断前找一位现实派朋友聊聊，让直觉多一个校准点。',
  },
  'sun:uranus:conjunction': {
    energy: '独立与求变的电流藏在核心里，你很早就知道自己跟别人不一样。',
    life: '讨厌被按部就班地管着，灵光一闪时效率惊人，腻了就想推翻。',
    practice: '把最反常的那个想法记下来，给它找一小块试验田。',
  },
  'sun:uranus:trine': {
    energy: '创新与自我节奏天然同频，你的独特不需要刻意反叛。',
    life: '看问题角度清奇，常能想到别人没想到的巧办法。',
    practice: '把一个日常流程换一种做法，看看能不能省下一半力气。',
  },
  'moon:neptune:conjunction': {
    energy: '感受像海绵吸水，情绪与直觉细腻到能听见空气的变化。',
    life: '看展听歌容易被深深打动，人多嘈杂时也更容易觉得累。',
    practice: '从热闹场合抽身十分钟，给情绪找个安静排水的出口。',
  },
  'moon:neptune:trine': {
    energy: '共情与想象温柔共振，你有一种抚慰人心的柔软力量。',
    life: '朋友有心事总爱找你聊，你懂怎么让人慢慢放松下来。',
    practice: '把这份感受力写进日记、画成涂鸦，给自己留一份创作记录。',
  },
  'moon:pluto:square': {
    energy: '情绪深处有股翻涌的力量，安全感常常经历破旧立新。',
    life: '对在意的人或事很执着，越怕失去越容易抓得紧。',
    practice: '感到不安时先做三次深呼吸，把注意力拉回当下身体的感受。',
  },
  'pluto:sun:conjunction': {
    energy: '意志深沉而有韧性，你经历过内在蜕变就不容易被表象吓倒。',
    life: '看人看事很透，专注时爆发力惊人，不轻易亮底牌。',
    practice: '把这份专注投入一件值得长期深耕的核心技能上。',
  },
  'jupiter:moon:trine': {
    energy: '情绪恢复力与乐观底色相连，天塌下来你先信会有出路。',
    life: '你天生会哄自己开心，也容易因为心大而忘记细枝末节。',
    practice: '用这份好心情主动安慰一位最近状态低迷的朋友。',
  },
  'jupiter:moon:conjunction': {
    energy: '情绪能量丰沛而慷慨，你很容易在热闹和分享里感到幸福。',
    life: '开心时想把好东西分给所有人，情绪高涨时也容易吃多买多。',
    practice: '情绪上头想买大件时先放进购物车晾一晚再决定。',
  },
  'jupiter:saturn:trine': {
    energy: '扩张与收敛配合得宜，你能在理想与预算之间找到支点。',
    life: '做事既有远见又懂得算账，长期规划落地能力让人放心。',
    practice: '为一个半年目标写下「投入上限」与「里程碑」，稳稳推进。',
  },
  'mercury:saturn:conjunction': {
    energy: '思维沉稳严谨，每句话出口前都习惯先在脑里过一遍逻辑。',
    life: '做研究、写方案很扎实，但发表观点前容易想太多怕出错。',
    practice: '在群里先发一条简短想法，不等它打磨到十全十美。',
  },
  'mercury:neptune:conjunction': {
    energy: '思维自带诗意与画面感，直觉常常跑在逻辑前面。',
    life: '讲故事、做视觉或写文案很有感染力，处理枯燥数字需多核对。',
    practice: '重要数字与日期写下来核对两遍，让灵感落得更稳。',
  },
  'mercury:uranus:trine': {
    energy: '脑子像接上了天线，跨界联想与创新点子来得又快又准。',
    life: '对新工具新技术上手快，别人卡住的死结你常能换个角度解开。',
    practice: '把最近反复做的一件重复工作试着用新工具简化一下。',
  },
};

const THEME_SHORT: Record<PlanetBody, string> = {
  sun: '核心方向',
  moon: '情绪底色',
  mercury: '思维表达',
  venus: '审美偏好',
  mars: '行动冲劲',
  jupiter: '扩张信念',
  saturn: '规则责任',
  uranus: '改变冲动',
  neptune: '直觉想象',
  pluto: '深层意志',
};

/** 合相能量骨架：强调两股力量叠加共振 */
const ENERGY_CONJ: Array<(a: string, b: string, ta: string, tb: string, aspCn: string) => string> = [
  (a, b, ta, tb, aspCn) => `${a}的${ta}与${b}的${tb}因${aspCn}叠在一起，两股力量在互动里相互放大。`,
  (a, b, ta, tb, aspCn) => `${aspCn}把${a}与${b}绑得很紧，你的${ta}一出场就自带${tb}的底色。`,
  (a, b, _ta, tb, aspCn) => `${a}与${b}形成${aspCn}，${tb}被调动起来的频率非常高。`,
  (a, b, ta, tb, aspCn) => `${ta}与${tb}通过${aspCn}熔成一团，构成你性格里很鲜明的一组底色。`,
  (a, b, _ta, tb, aspCn) => `${a}带着${b}的能量共振（${aspCn}），让${tb}的表达变得更直接。`,
  (a, b, ta, tb, aspCn) => `${aspCn}让${a}的${ta}与${b}的${tb}同频发声，像两根拧在一起的弦。`,
];

/** 软相位（六合、拱）能量骨架：强调协同顺畅 */
const ENERGY_SOFT: Array<(a: string, b: string, ta: string, tb: string, aspCn: string) => string> = [
  (a, b, ta, tb, aspCn) => `${a}的${ta}与${b}的${tb}呈${aspCn}，两股力量配合起来省力又顺手。`,
  (a, b, ta, _tb, aspCn) => `${aspCn}连接起${a}与${b}，让${ta}多了一个自然的帮手。`,
  (a, b, ta, tb, aspCn) => `${ta}与${tb}借${aspCn}顺畅衔接，构成你性格里的一组内在助力。`,
  (a, b, _ta, tb, aspCn) => `${a}与${b}呈${aspCn}，${tb}总能在你需要时搭一把手。`,
  (a, b, ta, tb, aspCn) => `${aspCn}把${a}的${ta}与${b}的${tb}编在一起，像两根容易共鸣的弦。`,
  (a, b, ta, tb, aspCn) => `有了${aspCn}的桥接，${a}的${ta}与${b}的${tb}很少互相卡壳。`,
];

/** 硬相位（刑、冲）能量骨架：强调两端拉扯、较劲与张力触发，不美化弱化 */
const ENERGY_HARD: Array<(a: string, b: string, ta: string, tb: string, aspCn: string) => string> = [
  (a, b, ta, tb, aspCn) => `${a}的${ta}与${b}的${tb}因${aspCn}互相拉扯，两边都想占上风。`,
  (a, b, ta, _tb, aspCn) => `${aspCn}让${a}与${b}正面较劲，你的${ta}常被另一股力量拽住。`,
  (a, b, ta, tb, aspCn) => `${ta}与${tb}在${aspCn}里顶在一起，张力一上来两边都不肯先退。`,
  (a, b, _ta, tb, aspCn) => `${a}和${b}被${aspCn}拉向两端，${tb}越用力越容易触发反弹。`,
  (a, b, ta, tb, aspCn) => `${aspCn}让${a}的${ta}撞上${b}的${tb}，紧绷感往往先从细节冒出来。`,
  (a, b, ta, tb, aspCn) => `${a}与${b}隔着${aspCn}对峙，${ta}和${tb}很难同时被满足。`,
];

/** 和谐相位与合相的 life 模板（不与 energy 共用编号） */
const LIFE_SOFT: Array<(a: string, b: string, aspCn: string) => string> = [
  (a, b, c) => `在${c}的作用下，${a}和${b}彼此搭台，状态好时效率翻倍，忙起来也记得互相留余地。`,
  (a, b, c) => `${a}与${b}因${c}彼此牵动，旁人看你某一面很突出，背后是这两股力量在轮流配合。`,
  (a, b, c) => `这组${c}让${a}和${b}接得上话，顺手时相得益彰，松懈时也容易惯性偷懒。`,
  (a, b, c) => `遇到新事情时，带着${c}节奏的${a}会先去拉${b}一起想办法，配合起来比单干省力。`,
  (a, b, c) => `${a}的节奏里融入了${b}的${c}频率，你很少只用一种单一方式去应对世界。`,
  (a, b, c) => `${c}让${a}与${b}成为一对好搭档：平日互相补短板，关键时候也能一起顶住事。`,
];

/** 硬相位（刑、冲）的 life 模板：写日常张力与触发场景，绝不写「一唱一和 / 浑然天成 / 配合默契」 */
const LIFE_HARD: Array<(a: string, b: string, aspCn: string) => string> = [
  (a, b, c) => `${a}与${b}被${c}拉成两股劲，压力大时最容易在两头兼顾之间来回较劲。`,
  (a, b, c) => `这组${c}让${a}和${b}时常闹别扭，越在意的事越容易因为着急而用力过猛。`,
  (a, b, c) => `带着${c}张力时，${a}往前推、${b}往后拽，做决定前你常要跟自己先谈一轮。`,
  (a, b, c) => `${a}一着急就容易撞上${b}的顾虑，${c}让你在紧绷之后需要刻意停下来缓一缓。`,
  (a, b, c) => `外头一有风吹草动，${c}里的${a}和${b}就会同时被触发，你的反应比旁人更强烈。`,
  (a, b, c) => `${a}和${b}在${c}里各不相让，疲惫的时候小事也容易顶成心里过不去的一道坎。`,
];

/** 和谐相位（六合、拱）与合相的练习句：侧重协同放大，不写「顶撞」类硬相位措辞 */
const PRACTICE_SOFT: Array<(a: string, b: string, aspCn: string) => string> = [
  (a, b, c) => `顺着这组${c}的顺畅劲，每天给${a}十分钟、给${b}十分钟，把两件喜欢的事连起来做。`,
  (a, b, c) => `借着这组${c}的助力，本周找一件同时用上${a}和${b}的小事做一次，记下哪一步最省力。`,
  (a, b, c) => `趁着${a}与${b}呈${c}的顺手感，把你最拿手的那项本事主动教给一个新手朋友。`,
  (a, b, c) => `给${a}与${b}各留一段不被打扰的专属时间，让这份${c}的默契有地方生长。`,
  (a, b, c) => `顺着${c}的节奏留意本周${a}和${b}配合得好的瞬间，把做法记下来变成固定方法。`,
  (a, b, c) => `借${c}的顺畅劲邀请一位信任的人搭档做件小事，练习让${a}和${b}都不必独自硬撑。`,
];

/** 紧张相位（刑、冲）的练习句：侧重拆解张力与留出缓冲 */
const PRACTICE_HARD: Array<(a: string, b: string, aspCn: string) => string> = [
  (a, b, c) => `当${a}和${b}因这组${c}互相顶撞时，先做 3 分钟深呼吸，再回那条让你上头的消息。`,
  (a, b, c) => `面对${c}的拉扯写一张双栏便签，左边写${a}想要什么，右边写${b}在担心什么，找一处让步。`,
  (a, b, c) => `面对${c}的紧绷时给${b}留个不被打扰的出口，别让${a}一着急替它做所有决定。`,
  (a, b, c) => `把${c}里${a}和${b}拉扯最凶的那件事切成两半，今天只先做不用说服别人的那一半。`,
  (a, b, c) => `下次又卡在${c}的${a}与${b}之间时，设一个 10 分钟计时器，只做最小一步打破僵局。`,
  (a, b, c) => `找一位不在局里的朋友聊聊${c}中${a}与${b}的拉锯，听旁观者的角度帮你松开哪一点。`,
];

export function aspectTriple(source: PlanetBody, target: PlanetBody, type: AspectType): AspectTriple {
  const [s, t] = [source, target].sort() as [PlanetBody, PlanetBody];
  const specific = SPECIFIC[`${s}:${t}:${type}`];
  if (specific) return specific;
  const pairHashStr = `${s}:${t}`;
  let pairHash = 0;
  for (let i = 0; i < pairHashStr.length; i += 1) pairHash = (pairHash * 31 + pairHashStr.charCodeAt(i)) >>> 0;
  const hash = `${s}:${t}:${type}`;
  let h = 0;
  for (let i = 0; i < hash.length; i += 1) h = (h * 31 + hash.charCodeAt(i)) >>> 0;
  const isHard = type === 'square' || type === 'opposition';
  const energyPool = type === 'conjunction' ? ENERGY_CONJ : isHard ? ENERGY_HARD : ENERGY_SOFT;
  const lifePool = isHard ? LIFE_HARD : LIFE_SOFT;
  const energyText = energyPool[h % energyPool.length](PLANET_CN[s], PLANET_CN[t], THEME_SHORT[s], THEME_SHORT[t], ASPECT_CN[type]);
  const lifeCopy = lifePool[(h >>> 3) % lifePool.length](PLANET_CN[s], PLANET_CN[t], ASPECT_CN[type]);
  // 以星体对固定基准哈希加相位固定偏移（软相位偏移 0/1/2 mod 6 互不同余，硬相位偏移 0/1 互不同），保证 5 相位 practice 两两不同
  const typeOffset = type === 'conjunction' || type === 'square' ? 0 : type === 'sextile' || type === 'opposition' ? 1 : 2;
  const pool = isHard ? PRACTICE_HARD : PRACTICE_SOFT;
  const practiceCopy = pool[(pairHash + typeOffset) % pool.length](PLANET_CN[s], PLANET_CN[t], ASPECT_CN[type]);
  return { energy: energyText, life: lifeCopy, practice: practiceCopy };
}
