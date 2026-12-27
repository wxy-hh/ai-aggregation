import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/client', () => ({ authFetch: vi.fn() }));
import { authFetch } from '@/lib/api/client';
import { ziweiSession, _resetZiweiSessionForTest } from './ziwei-session';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useHistoryStore } from '@/stores/history-store';
import { createDefaultBaziFormData } from '@/app/destiny/_components/bazi-mappers';
import type { ZiweiReport } from '@repo/shared';

function mockReport(name: string): ZiweiReport {
  return {
    schemaVersion: 2,
    profile: { name, genderLabel: '男', birthText: '', locationText: '' },
    chartData: { palaces: [] } as unknown as ZiweiReport['chartData'],
    patterns: [],
    overviewModules: {
      personality: { title: 'a', summary: 'b' }, career: { title: 'a', summary: 'b' }, wealth: { title: 'a', summary: 'b' },
      love: { title: 'a', summary: 'b' }, health: { title: 'a', summary: 'b' },
    },
    palaceAnalysis: [{ key: 'soul', label: '命宫', summary: 's', suggestions: [], cautions: [] }],
    timeline: [],
    relations: { summary: '', opportunities: [], risks: [], actions: [] },
  };
}

describe('ziweiSession（JSON 直出会话）', () => {
  beforeEach(() => {
    vi.mocked(authFetch).mockReset();
    useDestinyWorkspaceStore.getState().resetAllWorkspaces();
    useHistoryStore.setState({ items: [], isInitialized: true });
    _resetZiweiSessionForTest();
  });
  afterEach(() => _resetZiweiSessionForTest());

  it('成功：单次请求直接拿到报告进入结果页并落盘档案', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(
      new Response(JSON.stringify(mockReport('王五')), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    await ziweiSession.start({ ...createDefaultBaziFormData(), name: '王五' });
    const z = useDestinyWorkspaceStore.getState().ziwei;
    expect(z.step).toBe('result');
    expect(z.report?.profile.name).toBe('王五');
    const items = useHistoryStore.getState().items;
    expect(items).toHaveLength(1);
    expect(items[0].model).toBe('local-corpus');
  });

  it('400 参数错误：进入表单并展示服务端中文错误', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: '2024 年没有闰月（2 月），请检查生辰' }), { status: 400 })
    );
    await ziweiSession.start({ ...createDefaultBaziFormData(), name: '测试' });
    const z = useDestinyWorkspaceStore.getState().ziwei;
    expect(z.step).toBe('form');
    expect(z.error).toContain('请检查生辰');
    expect(z.blockingLoading).toBe(false);
  });

  it('恢复：新版 schemaVersion:2 成功；旧版记录拒绝恢复并回表单、清理 URL historyId', () => {
    window.history.replaceState({}, '', '/destiny?tab=ziwei&historyId=old-1');
    useHistoryStore.setState({
      items: [{
        id: 'old-1', type: 'destiny', subType: 'ziwei', title: '旧', date: '', createdAt: '', updatedAt: '',
        preview: '', model: 'deepseek-flash', formData: {}, reportData: { report: {} }, coreTone: '',
      }],
      isInitialized: true,
    });
    expect(ziweiSession.restoreFromHistory('old-1')).toBe(false);
    expect(new URL(window.location.href).searchParams.has('historyId')).toBe(false);

    useHistoryStore.getState().addItem({
      id: 'new-1', type: 'destiny', subType: 'ziwei', title: '新', date: '', createdAt: '', updatedAt: '',
      preview: '', model: 'local-corpus', formData: { ...createDefaultBaziFormData(), name: '新版' },
      reportData: { schemaVersion: 2, report: mockReport('新版') }, coreTone: '',
    });
    expect(ziweiSession.restoreFromHistory('new-1')).toBe(true);
    expect(useDestinyWorkspaceStore.getState().ziwei.report?.profile.name).toBe('新版');
  });
});

describe('ziweiSession 边界分支（变异击杀）', () => {
  beforeEach(() => {
    vi.mocked(authFetch).mockReset();
    useDestinyWorkspaceStore.getState().resetAllWorkspaces();
    useHistoryStore.setState({ items: [], isInitialized: true });
    _resetZiweiSessionForTest();
  });

  it('500 无服务端文案时给出系统异常兜底，而非参数错误文案（kind=unknown）', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response('bad', { status: 500 }));
    await ziweiSession.start(createDefaultBaziFormData());
    const z = useDestinyWorkspaceStore.getState().ziwei;
    expect(z.error).toContain('系统异常');
    expect(z.errorKind).toBe('unknown');
  });

  it('400 且无服务端 message 时走 validation 文案「请检查」；旧历史 subType=ziwei 但 reportData 为 null 返回 false', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response('not json', { status: 400 }));
    await ziweiSession.start(createDefaultBaziFormData());
    expect(useDestinyWorkspaceStore.getState().ziwei.error).toContain('参数错误');

    useHistoryStore.setState({
      items: [{
        id: 'null-rd', type: 'destiny', subType: 'ziwei', title: 't', date: '', createdAt: '', updatedAt: '',
        preview: '', model: 'm', formData: {}, reportData: null, coreTone: '',
      }],
      isInitialized: true,
    });
    expect(ziweiSession.restoreFromHistory('null-rd')).toBe(false);
    expect(ziweiSession.restoreFromHistory('never-exists-id')).toBe(false);
  });

  it('恢复不存在的 subType（如 bazi 记录）返回 false 不改写当前报告', () => {
    useHistoryStore.setState({
      items: [{
        id: 'b1', type: 'destiny', subType: 'bazi', title: '八字', date: '', createdAt: '', updatedAt: '',
        preview: '', model: 'm', formData: {}, reportData: { schemaVersion: 2, report: mockReport('八字冒充') }, coreTone: '',
      }],
      isInitialized: true,
    });
    expect(ziweiSession.restoreFromHistory('b1')).toBe(false);
    expect(useDestinyWorkspaceStore.getState().ziwei.report).toBeNull();
  });
});

describe('并发请求的 finally 保护（latestAbortController 归属判断）', () => {
  beforeEach(() => {
    vi.mocked(authFetch).mockReset();
    useDestinyWorkspaceStore.getState().resetAllWorkspaces();
    useHistoryStore.setState({ items: [], isInitialized: true });
    _resetZiweiSessionForTest();
  });

  it('A 晚完成时其 finally 不会清掉 B 的 controller：随后 cancel 能真正 abort 掉在途的 B', async () => {
    let releaseA!: (r: Response) => void;
    let bSignal: AbortSignal | undefined;
    const pA = new Promise<Response>((resolve) => { releaseA = resolve; });
    const pB = new Promise<Response>((_resolve, reject) => {});
    void pB;
    vi.mocked(authFetch)
      .mockImplementationOnce(() => pA)
      .mockImplementationOnce((_url: string, init?: RequestInit) => {
        bSignal = init?.signal as AbortSignal | undefined;
        // 模拟真实 fetch 对 abort 信号的响应
        return new Promise<Response>((_resolve, reject) => {
          bSignal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      });

    const runA = ziweiSession.start(createDefaultBaziFormData());
    const runB = ziweiSession.start({ ...createDefaultBaziFormData(), name: 'B' });
    expect(bSignal?.aborted).toBe(false);

    // 让 A 先返回完成（此时 latestAbortController 是 B 的 controller）
    releaseA(new Response(JSON.stringify(mockReport('A')), { status: 200 }));
    await runA;
    expect(bSignal?.aborted).toBe(false); // B 还没被 cancel，不该被 A 的完成 abort

    // 若 A 的 finally 把 latestAbortController 错设成 null，则下面的 cancel 将不会调用 B.controller.abort()
    ziweiSession.cancel();
    expect(bSignal?.aborted).toBe(true);
    await runB;
  });
});
