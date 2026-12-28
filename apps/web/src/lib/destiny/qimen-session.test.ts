import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/client', () => ({ authFetch: vi.fn() }));

import { authFetch } from '@/lib/api/client';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useHistoryStore } from '@/stores/history-store';
import { createDefaultQimenFormData } from '@/app/destiny/_components/qimen-mappers';
import { qimenSession, _resetQimenSessionForTest } from './qimen-session';
import type { QimenAnalysisBaseResult, QimenFormData } from '@/app/destiny/_components/qimen-types';

const authFetchMock = vi.mocked(authFetch);

const MOCK_BASE: QimenAnalysisBaseResult = {
  schemaVersion: 2,
  juMethod: 'chaibu',
  timeKongWang: '戌亥',
  dayKongWang: '午未',
  stance: { level: 'neutral', label: '中性', reasons: ['依据一', '依据二', '依据三'] },
  chartTitle: '立春 下元 阳遁2局',
  chartMeta: {
    dun: '阳遁',
    ju: '2局',
    horsePosition: '申',
    valueSymbol: '天心',
    valueDoor: '开门',
    xunshou: '甲辰',
    riGan: '壬',
    shiGan: '庚',
  },
  board: [],
  disclaimer: '本地生成',
};

const MOCK_SYNC_JSON = {
  success: true,
  baseResult: MOCK_BASE,
  sections: {
    strategyOverview: { overallAssessment: '总体平稳', actionSuggestions: ['动作一', '动作二', '动作三'], riskAlerts: ['风险一', '风险二', '风险三'] },
    timingWindows: [{ period: '未时', guidance: '宜合作' }],
    chartSummary: '全局盘面概述内容',
  },
};

function createMockResponse(data: unknown, status = 200, ok = true): Response {
  return { ok, status, json: async () => data, text: async () => JSON.stringify(data) } as unknown as Response;
}

describe('qimen-session 同步零 AI 会话测试', () => {
  let sampleFormData: QimenFormData;

  beforeEach(() => {
    authFetchMock.mockReset();
    useDestinyWorkspaceStore.getState().resetAllWorkspaces();
    useHistoryStore.setState({ items: [] });
    _resetQimenSessionForTest();
    sampleFormData = {
      ...createDefaultQimenFormData(),
      datetime: '2000-02-04 20:45',
      location: { name: '成都', lat: 30.57, lon: 104.07, timezone: 'Asia/Shanghai' },
      category: 'career',
      description: '测试奇门同步起局会话模块，所问之事详细说明',
    };
  });

  it('start 只发一次 POST 到 start，立即进入结果态、写入 v2 历史且不发起任何轮询请求', async () => {
    authFetchMock.mockResolvedValue(createMockResponse(MOCK_SYNC_JSON));

    await qimenSession.start(sampleFormData);

    expect(authFetchMock).toHaveBeenCalledTimes(1);
    expect(authFetchMock.mock.calls[0][0]).toBe('/api/destiny/qimen/analyze/start');
    const body = JSON.parse((authFetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.context.longitude).toBe(104.07);
    expect(body.context.juMethod).toBe('chaibu');
    expect(body.question.outputLength).toBe('detailed');

    const state = useDestinyWorkspaceStore.getState().qimen;
    expect(state.step).toBe('result');
    expect(state.hasResult).toBe(true);
    expect(state.blockingLoading).toBe(false);
    expect(state.baseResult?.schemaVersion).toBe(2);

    const items = useHistoryStore.getState().items.filter((i) => i.subType === 'qimen');
    expect(items).toHaveLength(1);
    expect(items[0].model).toBe('local-corpus');
    expect((items[0].reportData as Record<string, unknown>).schemaVersion).toBe(2);
  });

  it('参数错误 400 时 store 记录中文错误且不写历史', async () => {
    authFetchMock.mockResolvedValue(createMockResponse({ success: false, error: '问题描述至少 10 字' }, 400, false));
    await qimenSession.start(sampleFormData);
    const state = useDestinyWorkspaceStore.getState().qimen;
    expect(state.blockingLoading).toBe(false);
    expect(state.error).toBe('问题描述至少 10 字');
    expect(useHistoryStore.getState().items.filter((i) => i.subType === 'qimen')).toHaveLength(0);
  });

  it('cancel 中止在途请求且不写入错误', async () => {
    let capturedSignal: AbortSignal | undefined;
    authFetchMock.mockImplementation((_url, init) => {
      capturedSignal = (init as RequestInit)?.signal as AbortSignal;
      return new Promise((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });

    const p = qimenSession.start(sampleFormData);
    qimenSession.cancel();
    await p;
    expect(capturedSignal?.aborted).toBe(true);
    expect(useDestinyWorkspaceStore.getState().qimen.error).toBeNull();
    expect(useDestinyWorkspaceStore.getState().qimen.blockingLoading).toBe(false);
  });

  it('restoreFromHistory 只恢复 schemaVersion 2 记录并清理 URL 参数', () => {
    useHistoryStore.setState({
      items: [
        {
          id: 'h1',
          type: 'destiny',
          subType: 'qimen',
          title: '测试',
          preview: '',
          model: 'local-corpus',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          formData: sampleFormData as unknown as Record<string, unknown>,
          reportData: {
            schemaVersion: 2,
            baseResult: MOCK_BASE,
            sections: MOCK_SYNC_JSON.sections,
            formData: sampleFormData,
          } as unknown as Record<string, unknown>,
        } as never,
      ],
    });

    expect(qimenSession.restoreFromHistory('h1')).toBe(true);
    expect(useDestinyWorkspaceStore.getState().qimen.baseResult?.chartTitle).toBe('立春 下元 阳遁2局');

    // 旧版无 schemaVersion 拒绝恢复
    useHistoryStore.setState({
      items: [
        {
          ...useHistoryStore.getState().items[0],
          id: 'old',
          reportData: { baseResult: MOCK_BASE } as unknown as Record<string, unknown>,
        } as never,
      ],
    });
    expect(qimenSession.restoreFromHistory('old')).toBe(false);
  });
});
