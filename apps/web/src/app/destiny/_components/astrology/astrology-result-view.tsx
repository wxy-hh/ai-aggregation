'use client';

/**
 * astrology-result-view.tsx —— 星盘结果页薄编排壳（章节组装、状态桥接与深度区下发）
 *
 * 编排结构（首屏双栏 + 全宽章节带）：
 * 1. SummarySection：主栏（8 栏：护照头 + 主轴金句 + 大三要素 + 移动端本周行动入口）
 * 2. WheelSection：交互星盘轮章节（全宽渐变舞台：3D 轮盘 + 白话清单 + 事实解构台 + 移动端抽屉）
 * 3. LifeModulesSection：五大生活模块与本周行动三角
 * 4. InsightsSection：洞察轨（校准状态卡 + 分享海报入口 + AI 星语问答入口）
 * 5. AstrologyDeepDive：命盘核心结构 + 深度区（星盘轮完整清单 / 关键相位）
 *
 * 状态管辖（ADR-0095 D8：单次 JSON 原子落盘 chartFacts/analysis/report）：
 * - 生活模块顺序与本周三角已由服务端本地报告合成好（关注主题已排第 0 位），前端不再重排或二次拼装；
 * - 壳负责：工作区 store 订阅、跨段落共享状态（selectedBody、openModuleId，默认展开首项模块）、
 *   深度区关键相位本地数据合并与滚动定位。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import type { PlanetBody } from '@repo/destiny-engine/astrology';
import { analyzeChartFacts } from '@repo/destiny-engine/astrology';
import { resolveKeyAspectList, type ModuleId } from '@repo/destiny-engine/astrology';
import { AstrologyDeepDive } from './astrology-deep-dive';
import { resetAstrologyScroll } from './astrology-scroll';
import { precisionBadge } from '@/lib/astrology/presentation';
import { AstrologySummarySection } from './astrology-summary-section';
import { AstrologyWheelSection } from './astrology-wheel-section';
import { AstrologyLifeModulesSection } from './astrology-life-modules-section';
import { AstrologyInsightsSection } from './astrology-insights-section';

export function AstrologyResultView() {
  const reduceMotion = useReducedMotion();
  const {
    formData,
    chartFacts,
    analysis: storedAnalysis,
    interpretation: interpretationState,
    setWorkspaceState,
  } = useDestinyWorkspaceStore(
    useShallow((s) => ({
      formData: s.astrology.formData,
      chartFacts: s.astrology.chartFacts,
      analysis: s.astrology.analysis,
      interpretation: s.astrology.interpretation,
      setWorkspaceState: s.setWorkspaceState,
    }))
  );

  const interpretation = interpretationState.report;

  /** 结构分析：优先 store 内原子写入的 analysis，防御性兜底本地同步重算 */
  const analysis = useMemo(() => {
    if (storedAnalysis) return storedAnalysis;
    return chartFacts ? analyzeChartFacts(chartFacts) : null;
  }, [storedAnalysis, chartFacts]);

  /** 五大生活模块：直接消费后端本地报告顺序（不重复 topic 排序或 attachWeeklyGuidance） */
  const modules = useMemo(() => interpretation?.modules ?? [], [interpretation]); // qa-mutate-ignore: modules 为数组或 null/undefined，?? 与 || 均回退空数组
  const modulesArrived = modules.length > 0;

  /** 默认展开第 0 个模块（关注主题模块已由服务端排第 0 位）；用户手动收起后不强行重开 */
  const firstModuleId = modules[0]?.id ?? null; // qa-mutate-ignore: 模块 id 为非空字符串枚举或 undefined，?? 与 || 等价
  const [openModuleId, setOpenModuleId] = useState<ModuleId | null>(firstModuleId);
  const prevFirstRef = useRef<ModuleId | null>(firstModuleId);
  useEffect(() => {
    if (firstModuleId !== prevFirstRef.current) {
      const prevFirst = prevFirstRef.current;
      prevFirstRef.current = firstModuleId;
      setOpenModuleId((cur) => (cur === prevFirst ? firstModuleId : cur));
    }
  }, [firstModuleId]);

  /** 跨段落点选共享星体（事实卡、轮盘、要素卡与问答联动） */
  const [selectedBody, setSelectedBody] = useState<PlanetBody | null>(null);

  /** 结果页首次呈现时复位局部与文档滚动位置，保证护照头与主轴处于视口核心 */
  useEffect(() => {
    resetAstrologyScroll();
  }, []);

  /** 关键相位：本地报告 transits.keyAspects 与真值相位合并，独立完整呈现不卡在「正在生成」 */
  const keyAspects = useMemo(() => {
    if (!chartFacts || !interpretation?.transits) {
      return { status: 'ready' as const, top: [], rest: [] };
    }
    const { top, rest } = resolveKeyAspectList(chartFacts, interpretation.transits.keyAspects);
    return { status: 'ready' as const, top, rest };
  }, [chartFacts, interpretation]);

  const headlineReading = interpretation?.headline ?? null;
  const fullHeadline = headlineReading?.text ?? '';

  if (!chartFacts) return null;

  const badge = precisionBadge(formData, chartFacts);
  const sunPlacement = chartFacts.planets.find((p) => p.body === 'sun');
  const name = formData.name.trim() || '星盘主人';

  /** 重新测算：回表单并保留已填资料（step 一并回到 form） */
  const recalculate = () =>
    setWorkspaceState('astrology', {
      step: 'form',
      entryView: 'form',
      error: null,
      errorKind: null,
    });

  /** 模块事实片定位：选中星体并平滑滚回星盘轮区（上升等 angle/house 类引用仅滚动不选星体） */
  const withHouses = chartFacts.dataCompleteness === 'with-houses';

  const handleLocateBody = (body: PlanetBody | null) => {
    if (body) setSelectedBody(body);
    document.getElementById('astrology-wheel-section')?.scrollIntoView({
      behavior: reduceMotion ? 'auto' : 'smooth',
      block: 'center',
    });
  };

  /** 反向定位：展开对应生活模块并平滑滚动到该卡 */
  const handleLocateModule = (id: ModuleId) => {
    setOpenModuleId(id);
    const delay = reduceMotion ? 50 : 320;
    window.setTimeout(() => {
      document.getElementById(`astrology-module-${id}`)?.scrollIntoView({
        behavior: reduceMotion ? 'auto' : 'smooth',
        block: 'center',
      });
    }, delay);
  };

  return (
    <div
      className="mx-auto w-full max-w-6xl px-5 pb-[calc(7rem+env(safe-area-inset-bottom))] pt-6 sm:px-8 xl:max-w-7xl xl:pt-8"
      data-testid="astrology-result"
    >
      <div className="grid gap-12 xl:grid-cols-12">
        {/* ═══ 主栏 8 栏（与洞察轨同行构成首屏）：护照头 → 主轴 → （无宫位档：星盘前置）→ 核心要素 ═══ */}
        {withHouses ? (
          <>
            <AstrologySummarySection
              formData={formData}
              chartFacts={chartFacts}
              interpretation={interpretation}
              modules={modules}
              reduceMotion={reduceMotion}
              onLocateBody={handleLocateBody}
              onLocateModule={handleLocateModule}
            />
            <AstrologyWheelSection
              chartFacts={chartFacts}
              modules={modules}
              selectedBody={selectedBody}
              onSelectBody={setSelectedBody}
              onLocateModule={handleLocateModule}
              reduceMotion={reduceMotion}
            />
          </>
        ) : (
          <AstrologySummarySection
            formData={formData}
            chartFacts={chartFacts}
            interpretation={interpretation}
            modules={modules}
            reduceMotion={reduceMotion}
            onLocateBody={handleLocateBody}
            onLocateModule={handleLocateModule}
            afterHeadline={
              <div data-testid="astrology-wheel-promoted-slot">
                <AstrologyWheelSection
                  promoteToMainColumn
                  chartFacts={chartFacts}
                  modules={modules}
                  selectedBody={selectedBody}
                  onSelectBody={setSelectedBody}
                  onLocateModule={handleLocateModule}
                  reduceMotion={reduceMotion}
                />
              </div>
            }
          />
        )}

        {/* ── 5. 五大生活模块与本周行动三角 ── */}
        <AstrologyLifeModulesSection
          chartFacts={chartFacts}
          modules={modules}
          modulesArrived={modulesArrived}
          openModuleId={openModuleId}
          onOpenChange={setOpenModuleId}
          onLocateBody={handleLocateBody}
        />

        {/* ═══ 右侧 4 栏洞察轨（校准状态卡 + 分享海报入口 + AI 星语问答入口） ═══ */}
        <AstrologyInsightsSection
          chartFacts={chartFacts}
          analysis={analysis}
          formData={formData}
          headlineReading={headlineReading}
          fullHeadline={fullHeadline}
          modulesArrived={modulesArrived}
          modules={modules}
          onRecalculate={recalculate}
          onLocateBody={handleLocateBody}
          onLocateModule={handleLocateModule}
        />
      </div>

      {/* ═══ 6. P0 深度区（命盘核心结构 + 星盘轮完整清单 / 关键相位） ═══ */}
      {analysis && (
        <AstrologyDeepDive
          facts={chartFacts}
          analysis={analysis}
          keyAspects={keyAspects}
          passport={{
            name,
            sunSign: sunPlacement?.sign ?? null,
            badgeText: badge.text,
            badgeClassName: badge.className,
          }}
          onLocateBody={handleLocateBody}
        />
      )}
    </div>
  );
}
