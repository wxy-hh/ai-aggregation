'use client';

/**
 * astrology-workspace.tsx —— 星座寰宇工作区
 *
 * 视图状态机：
 * - step=form 且 entryView=home：入口首页（价值主张 + 示例星盘 + 唯一主按钮）
 * - step=form 且 entryView=form：两步出生资料表单（基本资料 → 时间校准台）
 * - step=form 且 entryView=loading：短仪式加载窗
 * - step=result：结果页
 *
 * 加载与结果由同一组件树承载（AstrologyRitualResult）：星盘轮以共享元素转场升入报告。
 * 首屏强制登录（接口 withAuth），结果落盘后自动写入统一历史；从全局历史卡片进入
 * （URL 带 historyId）时恢复该次结果并清理参数。匿名临时记录迁移链路已随 ADR-0095 移除。
 */

import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useHistoryStore } from '@/stores/history-store';
import { restoreAstrologyFromHistory } from '@/lib/astrology/history';
import { AstrologyEntryHome } from './astrology/astrology-entry-home';
import { AstrologyForm } from './astrology/astrology-form';
import { AstrologyRitualResult } from './astrology/astrology-ritual';

type AstrologyWorkspaceProps = {
  isActive: boolean;
};

export function AstrologyWorkspace({ isActive }: AstrologyWorkspaceProps) {
  const { step, entryView, setWorkspaceState } = useDestinyWorkspaceStore(
    useShallow((state) => ({
      step: state.astrology.step,
      entryView: state.astrology.entryView,
      setWorkspaceState: state.setWorkspaceState,
    }))
  );

  const isHistoryInitialized = useHistoryStore((state) => state.isInitialized);

  useEffect(() => {
    if (!isActive || !isHistoryInitialized) return;
    const params = new URLSearchParams(window.location.search);
    const historyId = params.get('historyId');
    if (!historyId) return;
    if (restoreAstrologyFromHistory(historyId)) {
      // 恢复完成后清理 URL 参数，避免刷新或切换模块时重复触发
      const url = new URL(window.location.href);
      url.searchParams.delete('historyId');
      window.history.replaceState({}, '', url.toString());
    }
  }, [isActive, isHistoryInitialized]);

  if (step === 'form' && entryView === 'home') {
    return (
      <AstrologyEntryHome
        onStart={() => setWorkspaceState('astrology', { entryView: 'form' })}
      />
    );
  }
  if (step === 'form' && entryView === 'form') {
    return <AstrologyForm />;
  }
  // 加载仪式（entryView=loading）与结果页（step=result）同树承载，星盘共享元素转场
  return <AstrologyRitualResult />;
}
