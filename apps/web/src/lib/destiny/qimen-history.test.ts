import { beforeEach, describe, expect, it } from 'vitest';
import { useHistoryStore } from '@/stores/history-store';
import { saveQimenHistoryRecord } from './qimen-history';
import { createDefaultQimenFormData } from '@/app/destiny/_components/qimen-mappers';
import type { QimenAnalysisBaseResult, QimenAsyncSections } from '@/app/destiny/_components/qimen-types';

const MOCK_BASE_RESULT: QimenAnalysisBaseResult = {
  schemaVersion: 2,
  juMethod: 'chaibu',
  timeKongWang: '戌亥',
  dayKongWang: '午未',
  stance: { level: 'neutral', label: '中性', reasons: ['一', '二', '三'] },
  chartTitle: '立春 下元 阳遁2局',
  chartMeta: {
    dun: '阳遁',
    ju: '2局',
    horsePosition: '寅',
    valueSymbol: '天蓬',
    valueDoor: '休门',
    xunshou: '甲辰',
    riGan: '壬',
    shiGan: '庚',
  },
  board: [],
  disclaimer: '仅供参考',
};

const MOCK_SECTIONS: QimenAsyncSections = {
  strategyOverview: {
    overallAssessment: '稳健推进',
    actionSuggestions: ['谋定而后动', '先核实条件', '分批投入'],
    riskAlerts: ['防拖延', '防信息不实', '防冲动'],
  },
  timingWindows: [{ period: '午时', guidance: '宜洽谈' }],
  chartSummary: '盘面结构整体偏稳',
};

describe('qimen-history 新版档案落盘契约', () => {
  beforeEach(() => {
    useHistoryStore.setState({ items: [] });
  });

  it('写入 reportData.schemaVersion=2 且 model 为 local-corpus，不带 analysisId/sectionErrors', () => {
    const formData = { ...createDefaultQimenFormData(), description: '求测合作推进' };
    const item = saveQimenHistoryRecord(formData, MOCK_BASE_RESULT, MOCK_SECTIONS, { id: 'q-h1' });

    expect(item.subType).toBe('qimen');
    expect(item.model).toBe('local-corpus');
    const rd = item.reportData as Record<string, unknown>;
    expect(rd.schemaVersion).toBe(2);
    expect(rd.baseResult).toEqual(MOCK_BASE_RESULT);
    expect('analysisId' in rd).toBe(false);
    expect('sectionErrors' in rd).toBe(false);
    expect(rd.formData).toEqual(formData);
  });
});
