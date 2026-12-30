'use client';

/**
 * astrology-life-modules-section.tsx —— 结果页五大生活模块与行动三角容器段
 *
 * 承接五大生活模块章节：
 * 1. 模块未到达（理论上单次 JSON 已就绪，仅作防御性骨架）：同构骨架占位
 * 2. 模块到达：真实卡栅格直接替换（手风琴受控于壳，支持反向展开）
 */

import type { AstrologyChartFacts, PlanetBody } from '@repo/destiny-engine/astrology';
import type { ModuleId, ModuleReading } from '@repo/destiny-engine/astrology';
import { AstrologyLifeModules } from './astrology-life-modules';
import { LifeModulesSkeleton } from './astrology-skeletons';

export type AstrologyLifeModulesSectionProps = {
  chartFacts: AstrologyChartFacts;
  modules: ModuleReading[];
  modulesArrived: boolean;
  openModuleId: ModuleId | null;
  onOpenChange: (id: ModuleId | null) => void;
  onLocateBody: (body: PlanetBody | null) => void;
};

export function AstrologyLifeModulesSection({
  chartFacts,
  modules,
  modulesArrived,
  openModuleId,
  onOpenChange,
  onLocateBody,
}: AstrologyLifeModulesSectionProps) {
  return (
    <div className="order-3 min-w-0 xl:order-4 xl:col-span-12">
      {!modulesArrived ? (
        <LifeModulesSkeleton />
      ) : (
        <AstrologyLifeModules
          facts={chartFacts}
          modules={modules}
          openId={openModuleId}
          onOpenChange={onOpenChange}
          onLocateBody={onLocateBody}
        />
      )}
    </div>
  );
}
