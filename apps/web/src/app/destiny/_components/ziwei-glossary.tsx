'use client';

import React, { useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useIsMobile } from '@/hooks/use-is-mobile';
import { cn } from '@/lib/utils';
import type { ZiweiChartData } from './types';

// ─── 专业词汇解释映射表 ───

const GLOSSARY: Record<string, string> = {
  // 十四主星 — 北斗
  紫微: '北斗主星，帝星。代表权威、领导力、高贵气质和自尊心。紫微坐命者通常有领导才能，但也可能显得孤高。',
  天机: '北斗星，谋星。代表智慧、策划、变动和机敏。天机坐命者思维敏捷，善于谋划，但有时会思虑过多。',
  太阳: '北斗星，中天主星。代表光明、热情、博爱和领导力。太阳坐命者热情奔放，适合从事公众事务。',
  武曲: '北斗星，财星。代表财富、刚毅、决断和执行。武曲坐命者性格刚强果断，善于理财但需注意人际柔和。',
  天同: '北斗星，福星。代表享乐、温和、协调和满足。天同坐命者性格温顺，知足常乐，但需防止过于安逸。',
  廉贞: '北斗星，囚星。代表才华、执着、敏感和变幻。廉贞坐命者才华横溢但情绪多变，需注意自我调节。',

  // 十四主星 — 南斗
  天府: '南斗主星，库星。代表包容、稳重、保守和财富积累。天府坐命者性格稳重可靠，善于管理和储蓄。',
  太阴: '南斗星，中天主星。代表温柔、内敛、情感和审美。太阴坐命者性格温和细腻，富有艺术气质。',
  贪狼: '南斗星，桃花星。代表欲望、交际、多才多艺和魅力。贪狼坐命者人缘好，多才艺，但需避免过度享乐。',
  巨门: '南斗星，暗星。代表口才、思辨、是非和深度。巨门坐命者口才好，善于分析判断，但需注意口舌是非。',
  天相: '南斗星，印星。代表辅佐、公正、礼仪和协调。天相坐命者做事公正有条理，适合从事管理协调类工作。',
  天梁: '南斗星，寿星。代表长寿、庇佑、正义和稳重。天梁坐命者有长者风范，乐于助人，但有时显得固执。',
  七杀: '南斗星，将星。代表威权、勇敢、竞争和挑战。七杀坐命者勇敢果断，有开拓精神，但需注意刚柔并济。',
  破军: '南斗星，先锋星。代表破旧立新、冲动、破坏与重建。破军坐命者敢作敢为，善于开创新局面。',

  // 六吉星
  文昌: '六吉星之一，文曲星。主文学、考试、文书和才华。文昌坐命者文笔好，适合从事学术、写作。',
  文曲: '六吉星之一，文星。主才艺、口才、艺术和表达能力。文曲坐命者口才佳，有艺术天赋。',
  左辅: '六吉星之一，辅佐星。主贵人、帮助、支持和辅助。左辅坐命者容易得到贵人相助。',
  右弼: '六吉星之一，辅佐星。主辅助、支持、转化和助力。右弼坐命者善于借助他人力量成事。',
  天魁: '六吉星之一，魁星。主贵人、机遇、提升和荣耀。天魁坐命者容易遇到好机会、贵人提携。',
  天钺: '六吉星之一，钺星。主贵人、权威、提升和地位。天钺坐命者有权威气度，易得上级赏识。',

  // 六煞星
  擎羊: '六煞星之一，刑星。主冲突、竞争、伤害和挑战。需注意官非、纠纷。',
  陀罗: '六煞星之一，忌星。主拖延、纠结、障碍和反复。需注意决策迟缓、是非纠缠。',
  火星: '六煞星之一，火煞。主突发、冲动、火爆和意外。需注意情绪爆发、突发状况。',
  铃星: '六煞星之一，火煞。主暗中的烦恼、隐忧和精神压力。需注意心理健康。',
  地空: '六煞星之一，空亡星。主虚空、幻想、波动和不安定。需注意理想与现实差距。',
  地劫: '六煞星之一，劫煞星。主波折、损失、变动和不稳定。需注意财务风险。',

  // 其他重要星曜
  禄存: '财星，主财富积累和稳定收入。禄存所在的宫位代表财富来源的方向。',
  天马: '动星，主变动、旅行、奔波和迁移。天马所在的宫位代表一个人活跃变动的领域。',

  // 四化
  化禄: '四化之一。代表财富、机会、顺利和增加的能量。化禄所在宫位表示该领域易有收获和机遇。',
  化权: '四化之一。代表权力、掌控、能力和主导力。化权所在宫位表示该领域需要主动把握。',
  化科: '四化之一。代表名声、才华展现、考试和贵人。化科所在宫位表示该领域容易获得认可。',
  化忌: '四化之一。代表阻碍、收敛、执着和需要注意之处。化忌所在宫位是人生需要特别留意的领域。',

  // 亮度
  庙: '星曜亮度最高等级。星曜处于庙旺之地，力量完全发挥，为吉。',
  旺: '星曜亮度很高。星曜处于旺地，力量基本发挥，为吉。',
  得: '星曜亮度较高。星曜获得一些力量，有一定的正面作用。',
  平: '星曜亮度中等。力量不旺不弱，中庸状态。',
  利: '星曜亮度偏低。力量有所不足，需结合其他星曜判断。',
  陷: '星曜亮度最低。星曜处于陷地，力量最弱，需特别注意。',
  不: '星曜亮度很低。力量发挥受阻，可能产生负面作用。',

  // 十二宫
  命宫: '十二宫之首。代表一个人的个性、命运核心、整体格局和一生运势基调。',
  兄弟宫: '代表兄弟姐妹关系、同辈缘分、合作伙伴关系。',
  夫妻宫: '代表婚姻感情、配偶特征、情感模式和两性关系。',
  子女宫: '代表子女关系、下属缘分、创造力、享乐和投资投机。',
  财帛宫: '代表财运状况、收入来源、理财方式和物质生活水平。',
  疾厄宫: '代表健康状况、体质强弱、易患疾病和意外伤害。',
  迁移宫: '代表外出运势、变动发展、人际关系和对外表现。',
  交友宫: '代表朋友关系、社交圈子、下属和合作伙伴。也称奴仆宫。',
  仆役: '代表朋友关系、社交圈子、下属和合作伙伴。也称交友宫、奴仆宫。',
  官禄宫: '代表事业发展、职业方向、社会地位和工作成就。也称事业宫。',
  田宅宫: '代表不动产、家庭环境、居住条件和家族根基。',
  福德宫: '代表精神享受、福分厚薄、内心世界和晚年运势。',
  父母宫: '代表父母关系、长辈缘分、上级关系和外在形象。',

  // 核心概念
  命主: '由命宫地支决定的星曜，代表一个人的本质和性格核心。每种地支对应固定的命主星。',
  身主: '由出生年地支决定的星曜，代表一个人的后天发展和身体运势。每种年支对应固定的身主星。',
  五行局:
    '由命宫的天干地支推算出的五行属性，决定大限的起始年龄。分为水二局、木三局、金四局、土五局、火六局。',
  四柱: '年柱、月柱、日柱、时柱的合称，以天干地支表示出生年月日时，共八个字。',
  天干: '甲、乙、丙、丁、戊、己、庚、辛、壬、癸，共十个。与地支配合组成六十甲子纪年。',
  地支: '子、丑、寅、卯、辰、巳、午、未、申、酉、戌、亥，共十二个。用于纪年和划分宫位。',
  生年四化:
    '由出生年的天干决定四化星的分布，是紫微斗数中最重要的动态能量，决定一生运势变化的主要线索。',
  三方四正:
    '紫微斗数中重要的宫位关系。每个宫位有其三方（每隔四个宫位的另外两个宫位）和对宫（正对的宫位），用于综合分析。',
  空宫: '某个宫位没有主星落入。空宫需要借对宫的星曜来参考解读，并不意味着该领域完全空白。',
  身宫: '十二宫中同时作为"身宫"的那个宫位，代表后天运势的重心所在，影响中年以后的人生走向。',
  来因宫: '与出生年天干相同的宫位。代表一个人前世的业力和今生的起点，是命盘的核心枢轴。',
  大限: '每十年为一个大限，每个宫位依次主管十年运势。大限宫位的星曜配置影响该阶段的整体运势。',
  小限: '每年一个小限，按年龄依次对应不同宫位。用于分析每年的运势细节。',
};

// ─── 组件 ───

type GlossaryTooltipProps = {
  term: string;
  children: React.ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  /** 命盘数据，传入后会优先使用 personalizedGlossary 中的个性化解释 */
  chartData?: ZiweiChartData;
  /**
   * 触发器元素：默认 span（纯展示场景）；需要键盘可达时传 'button'。
   * 触发器外层若在可点击容器内（pointer-events-none 的内容层），用 triggerClassName 恢复点击。
   */
  trigger?: 'span' | 'button';
  triggerClassName?: string;
};

/** 查找词汇解释：优先 personalizedGlossary，其次本地基础词表 */
function lookupDescription(term: string, chartData?: ZiweiChartData): string | undefined {
  if (chartData?.personalizedGlossary && term in chartData.personalizedGlossary) {
    return chartData.personalizedGlossary[term];
  }
  return GLOSSARY[term] ?? (term.endsWith('宫') ? undefined : GLOSSARY[`${term}宫`]);
}

export function GlossaryTooltip({
  term,
  children,
  side = 'top',
  chartData,
  trigger = 'span',
  triggerClassName,
}: GlossaryTooltipProps) {
  const description = lookupDescription(term, chartData);
  const isMobile = useIsMobile();
  const [sheetOpen, setSheetOpen] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);

  if (!description) {
    return <>{children}</>;
  }

  const triggerClass = triggerClassName ? `zw-tooltip-trigger ${triggerClassName}` : 'zw-tooltip-trigger';

  // 移动端：320px 浮层会盖住相邻 2–3 个宫位，改为底部弹层，不挡盘面
  if (isMobile) {
    const openSheet = () => setSheetOpen(true);
    const triggerNode =
      trigger === 'button' ? (
        <button
          ref={(el) => { triggerRef.current = el; }}
          type="button"
          className={triggerClass}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          onClick={openSheet}
        >
          {children}
        </button>
      ) : (
        <span
          ref={(el) => { triggerRef.current = el; }}
          role="button"
          tabIndex={0}
          className={triggerClass}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          onClick={(e) => {
            // 触发器在可点击星卡内时，不冒泡触发外层选中
            e.stopPropagation();
            openSheet();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              openSheet();
            }
          }}
        >
          {children}
        </span>
      );

    return (
      <>
        {triggerNode}
        <Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
          <DialogContent
            contentAnimation="none"
            data-testid="ziwei-glossary-sheet"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              triggerRef.current?.focus();
            }}
            className={cn(
              'zw-dialog inset-x-0 bottom-0 top-auto left-0 mx-auto max-h-[70dvh] w-full max-w-none translate-x-0 translate-y-0 gap-0 overflow-y-auto rounded-b-none rounded-t-[28px]',
              'border border-[color:var(--zw-border-subtle)] p-0 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-[color:var(--zw-text-1)]',
              'data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom'
            )}
          >
            {/* 抓手 */}
            <div className="flex justify-center pt-2.5" aria-hidden>
              <span className="h-1.5 w-10 rounded-full bg-[color:var(--zw-border-20)]" />
            </div>
            <div className="px-5 pt-3">
              <span className="zw-gold-divider-soft" aria-hidden />
              <DialogTitle className="zw-text-gold font-song text-sm font-bold">
                {term}
              </DialogTitle>
              <DialogDescription className="mt-2 text-sm leading-relaxed text-[color:var(--zw-text-1b)]">
                {description}
              </DialogDescription>
            </div>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  // 桌面：沿用浮层
  return (
    <Popover>
      <PopoverTrigger asChild>
        {trigger === 'button' ? (
          <button type="button" className={triggerClass}>
            {children}
          </button>
        ) : (
          <span className={triggerClass}>
            {children}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent
        side={side}
        align="start"
        sideOffset={8}
        collisionPadding={16}
        className="zw-tooltip max-w-[320px]"
      >
        {/* 顶部鎏金切线,与大面板体系一致(双主题) */}
        <span className="zw-gold-divider-soft" aria-hidden />
        <div className="zw-text-gold mb-1 font-song text-[11px] font-bold">
          {term}
        </div>
        <div className="text-xs leading-relaxed">{description}</div>
      </PopoverContent>
    </Popover>
  );
}

/** 直接获取词汇解释（用于不需要交互的场景），支持传入命盘数据优先查个性化解释 */
export function getGlossary(term: string, chartData?: ZiweiChartData): string | undefined {
  return lookupDescription(term, chartData);
}

/** 检查是否有该词汇的解释（含个性化词表），支持传入命盘数据 */
export function hasGlossary(term: string, chartData?: ZiweiChartData): boolean {
  return lookupDescription(term, chartData) !== undefined;
}

/** 所有词汇列表（用于搜索/索引） */
export function getAllGlossaryTerms(): string[] {
  return Object.keys(GLOSSARY);
}
