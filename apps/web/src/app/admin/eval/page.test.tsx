/**
 * 评测看板页面的组件装配测试（规格：docs/agents/features/2026-12-01-eval-dashboard-honesty/spec.md）。
 *
 * 覆盖 TC07（页面三态渲染、空态与失实文案清除）。
 *
 * 断言一律采用「不存在的事实不得出现」的负向形式：看板的诚实性体现为某项数值或文案
 * 根本不存在，而非等于某个具体数字。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import AdminEvalPage from './page';
import { fetchWithAuth } from '@/lib/api/client';

// 鉴权 store：伪造管理员身份
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (state: unknown) => unknown) =>
    selector({
      user: { id: 'admin-1', role: 'admin', name: '管理员' },
      accessToken: 'test-token',
    }),
}));

// 取数通道：由用例控制响应
vi.mock('@/lib/api/client', () => ({
  fetchWithAuth: vi.fn(),
}));

// 布局组件：避免拉入无关依赖，保留包裹语义
vi.mock('@/components/layout/app-layout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const mockedFetch = vi.mocked(fetchWithAuth);

/**
 * 禁止值表：覆盖旧实现中全部独立造假分支（示例概览、示例横评三行、
 * 示例失败用例五条、预设消融矩阵三条、示例增益文案）。
 * 接口侧与页面侧**共用同一张表**，避免两侧覆盖面不一致（审查发现 V13）。
 */
const FORBIDDEN_VALUES = [
  '0.875', '2445', '0.1266', '87.5',
  'model-cmp-deepseek', 'model-cmp-doubao', 'model-cmp-spark',
  '3120', '4200', '0.1840', '0.1550', '0.825', '0.775',
  'c-fail-1', 'c-fail-2', 'c-fail-3', 'c-fail-4', 'c-fail-5',
  'suite-default-reference', 'ablation-1', 'ablation-2', 'ablation-3',
  '2265', '1795', '0.75', '0.126',
  '边际分析已更新', '综合质量最优', '端到端时延降低 180ms', '时延显著节省 650ms',
  '全量混合检索+Rerank+反思质检', '纯向量检索 HNSW', '未带反思节点',
];

/**
 * 带上下文的禁止值检查。
 *
 * 纯子串匹配会产生假失败：禁止值 '0.126' 是合法值 '0.1266' 的子串，
 * '0.75' 是 '0.875'/'0.775' 的子串。因此数值类禁止值一律按
 * 「后随非数字字符」的边界匹配；标识与文案类按纯子串匹配。
 */
const FORBIDDEN_NUMERIC_VALUES = new Set([
  '0.875', '2445', '0.1266', '87.5', '3120', '4200',
  '0.1840', '0.1550', '0.825', '0.775', '2265', '1795', '0.75', '0.126',
]);

/** 断言文本中不含任何禁止值（数值按边界匹配，标识与文案按子串匹配） */
function expectNoForbiddenValues(text: string) {
  FORBIDDEN_VALUES.forEach((forbidden) => {
    if (FORBIDDEN_NUMERIC_VALUES.has(forbidden)) {
      // 数值：后随非数字字符时才算命中（避免 0.126 命中 0.1266）
      const pattern = new RegExp(
        `${forbidden.replace('.', '\\.')}(?![0-9])`
      );
      expect(pattern.test(text)).toBe(false);
      return;
    }
    expect(text.split(forbidden).length - 1).toBe(0);
  });
}



/** 构造一个成功响应 */
function okResponse(data: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ success: true, data }),
  } as unknown as Response;
}

/**
 * 构造一个「服务端错误但响应体是合法 JSON 且结构正常」的响应。
 *
 * 关键：响应体的业务成功标记也为真，因此**只有响应状态检查能识别出这是失败**——
 * 该构造使断言可证伪：若实现不检查响应状态，页面会误入就绪态并展示数据。
 */
function errorResponseWithJsonBody(status = 500) {
  return {
    ok: false,
    status,
    json: async () => ({ success: true, data: FULL_DATA }),
  } as unknown as Response;
}

/** 有完整数据的视图模型 */
const FULL_DATA = {
  summary: {
    runId: 'run-1',
    totalCases: 40,
    passedCases: 35,
    passRate: 0.875,
    avgLatencyMs: 2445,
    estimatedCostRmb: 0.1266,
    datasetVersion: 'agent-benchmark-v1',
    modelProvider: 'deepseek',
    modelId: 'deepseek-flash',
    createdAt: '2026-12-01T00:00:00.000Z',
    judgeModel: null,
    provenance: {
      traceable: true,
      commitHash: 'abc1234567890',
      isDirty: false,
      usageEstimated: false,
    },
  },
  modelComparison: [
    {
      id: 'run-1',
      modelProvider: 'deepseek',
      modelId: 'deepseek-flash',
      modelName: 'deepseek / deepseek-flash',
      passRate: 0.875,
      toolPrecisionRate: null,
      securityGuardRate: null,
      avgLatencyMs: 2445,
      estimatedCostRmb: 0.1266,
      createdAt: '2026-12-01T00:00:00.000Z',
      datasetVersion: 'agent-benchmark-v1',
      crossBatch: false,
    },
  ],
  ablationMatrix: null,
  failedCases: [],
  provenance: {
    traceable: true,
    commitHash: 'abc1234567890',
    isDirty: false,
    usageEstimated: false,
  },
  empty: false,
};

/** 空数据的视图模型 */
const EMPTY_DATA = {
  summary: null,
  modelComparison: [],
  ablationMatrix: null,
  failedCases: [],
  provenance: null,
  empty: true,
};

describe('TC07: 页面三态渲染、空态与失实文案清除', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('TC07-1: 取数尚未完成时，页面不出现示例数值与示例用例标识', async () => {
    // 永不 resolve：模拟取数进行中
    mockedFetch.mockReturnValue(new Promise<Response>(() => {}) as unknown as ReturnType<
      typeof mockedFetch
    >);

    const { container } = render(<AdminEvalPage />);
    await waitFor(() => {
      expect(mockedFetch).toHaveBeenCalled();
    });

    const text = container.textContent ?? '';
    expectNoForbiddenValues(text);
  });

  it('TC07-2: 接口返回空投影时，四个区域均呈现空态且不出现示例数值', async () => {
    mockedFetch.mockResolvedValue(okResponse(EMPTY_DATA));

    const { container } = render(<AdminEvalPage />);

    await waitFor(() => {
      expect(screen.getByTestId('eval-empty-overview')).toBeInTheDocument();
    });
    expect(screen.getByTestId('eval-empty-model-comparison')).toBeInTheDocument();
    expect(screen.getByTestId('eval-empty-ablation')).toBeInTheDocument();
    expect(screen.getByTestId('eval-empty-failed-cases')).toBeInTheDocument();

    const text = container.textContent ?? '';
    expectNoForbiddenValues(text);
  });

  it('TC07-3: 接口返回空投影时，呈现可复制的评测运行命令且含 dry-run 与 confirm-real-run', async () => {
    mockedFetch.mockResolvedValue(okResponse(EMPTY_DATA));

    render(<AdminEvalPage />);

    await waitFor(() => {
      expect(screen.getAllByTestId('eval-run-command').length).toBeGreaterThan(0);
    });

    const commands = screen.getAllByTestId('eval-run-command').map((el) => (el.textContent ?? '').trim());
    // 断言命令**集合**恰为 CLI 真实支持的两条：子串包含无法防止死命令被加回
    // （审查发现 V14）。--full 在 CLI 中无分支消费，加回即为死命令。
    expect(commands.slice().sort()).toEqual(
      ['pnpm eval:agent --dry-run', 'pnpm eval:agent --smoke --confirm-real-run'].sort()
    );
    expect(commands.join('\n')).not.toContain('--full');
  });

  it('TC07-12: 无基准数据与「有基准零失败」下，失败下钻区的 data-empty-kind 分别为 no-data 与 empty-dimension', async () => {
    // 前置 1：无任何基准运行记录
    mockedFetch.mockResolvedValue(okResponse(EMPTY_DATA));
    const { unmount } = render(<AdminEvalPage />);

    await waitFor(() => {
      expect(screen.getByTestId('eval-empty-failed-cases')).toBeInTheDocument();
    });
    expect(screen.getByTestId('eval-empty-failed-cases').getAttribute('data-empty-kind')).toBe(
      'no-data'
    );
    unmount();

    // 前置 2：有基准且零条失败
    mockedFetch.mockResolvedValue(okResponse(FULL_DATA));
    render(<AdminEvalPage />);

    await waitFor(() => {
      expect(screen.getByTestId('eval-empty-failed-cases')).toBeInTheDocument();
    });
    expect(screen.getByTestId('eval-empty-failed-cases').getAttribute('data-empty-kind')).toBe(
      'empty-dimension'
    );
  });

  it('TC07-4: 接口返回有基准且零条失败时呈现「本次基准全部通过（0 条失败）」，无基准数据时呈现「暂无评测数据」，两者文案不同', async () => {
    // 前置 1：有基准且零条失败
    mockedFetch.mockResolvedValue(okResponse(FULL_DATA));
    const { unmount } = render(<AdminEvalPage />);

    await waitFor(() => {
      expect(screen.getByTestId('eval-empty-failed-cases')).toBeInTheDocument();
    });
    const allPassedText = screen.getByTestId('eval-empty-failed-cases').textContent ?? '';
    expect(allPassedText).toContain('本次基准全部通过（0 条失败）');
    unmount();

    // 前置 2：无任何基准运行记录——「尚未跑过」不得与「全部通过」混为同一文案
    mockedFetch.mockResolvedValue(okResponse(EMPTY_DATA));
    render(<AdminEvalPage />);

    await waitFor(() => {
      expect(screen.getByTestId('eval-empty-failed-cases')).toBeInTheDocument();
    });
    const noDataText = screen.getByTestId('eval-empty-failed-cases').textContent ?? '';
    expect(noDataText).toContain('暂无评测数据');
    expect(noDataText).not.toContain('本次基准全部通过');
    expect(noDataText).not.toBe(allPassedText);
  });

  it('TC07-5: 接口返回非成功状态且响应体为合法 JSON 时，进入错误态并呈现重试入口', async () => {
    mockedFetch.mockResolvedValue(errorResponseWithJsonBody());

    render(<AdminEvalPage />);

    await waitFor(() => {
      expect(screen.getByTestId('eval-error-banner')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /重试/ })).toBeInTheDocument();
  });

  it('TC07-6: 接口返回非成功状态时，不出现示例失败用例标识', async () => {
    mockedFetch.mockResolvedValue(errorResponseWithJsonBody());

    const { container } = render(<AdminEvalPage />);

    await waitFor(() => {
      expect(screen.getByTestId('eval-error-banner')).toBeInTheDocument();
    });
    expectNoForbiddenValues(container.textContent ?? '');
  });

  it('TC07-7: 接口返回空投影时，导出按钮处于禁用状态', async () => {
    mockedFetch.mockResolvedValue(okResponse(EMPTY_DATA));

    render(<AdminEvalPage />);

    await waitFor(() => {
      expect(screen.getByTestId('export-markdown-btn')).toBeDisabled();
    });
  });

  it('TC07-8: 接口返回有数据且溯源完整时，导出按钮可用且概览呈现提交版本与用量估算标识', async () => {
    mockedFetch.mockResolvedValue(okResponse(FULL_DATA));

    render(<AdminEvalPage />);

    await waitFor(() => {
      expect(screen.getByTestId('export-markdown-btn')).not.toBeDisabled();
    });
    const provenance = screen.getByTestId('eval-provenance');
    expect(provenance.textContent).toContain('abc1234567890');
    expect(provenance.textContent).toContain('用量估算');
  });

  it('TC07-9: 页面文本中不出现失实表述', async () => {
    mockedFetch.mockResolvedValue(okResponse(FULL_DATA));

    const { container } = render(<AdminEvalPage />);

    await waitFor(() => {
      expect(screen.getByTestId('eval-provenance')).toBeInTheDocument();
    });

    const text = container.textContent ?? '';
    ['真实模型执行流', '双重裁决', '含 5 道预设缺陷', '官方千 Token', '规10'].forEach(
      (forbidden) => {
        expect(text.split(forbidden).length - 1).toBe(0);
      }
    );
  });

  it('TC07-10: 展开一条没有执行轨迹记录的失败用例时，呈现「无记录」而非合成轨迹对象', async () => {
    mockedFetch.mockResolvedValue(
      okResponse({
        ...FULL_DATA,
        failedCases: [
          {
            id: 'case-1',
            caseId: 'plan-001',
            category: 'planning',
            passed: false,
            score: 0,
            latencyMs: 1000,
            tokensUsed: 100,
            errorDetail: '断言未通过',
            traceData: null,
          },
        ],
      })
    );

    render(<AdminEvalPage />);

    const expandButton = await screen.findByTestId('expand-case-plan-001');
    expandButton.click();

    await waitFor(() => {
      expect(screen.getByText('无记录')).toBeInTheDocument();
    });
    // 禁止串须与生产 JSON.stringify 的实际输出一致（双引号），
    // 否则命中恒为 0、断言不可证伪（审查发现 V4）
    expect((document.body.textContent ?? '').split('"status": "FAIL"').length - 1).toBe(0);
  });

  it('TC07-11: 含缺类基准运行时，横评单元格呈现「—」而不呈现 100.0% 或 100%', async () => {
    mockedFetch.mockResolvedValue(okResponse(FULL_DATA));

    const { container } = render(<AdminEvalPage />);

    await waitFor(() => {
      expect(screen.getByTestId('eval-provenance')).toBeInTheDocument();
    });

    const text = container.textContent ?? '';
    expect(text.split('—').length - 1).toBeGreaterThan(0);
    expect(text.split('100.0%').length - 1).toBe(0);
    expect(text.split('100%').length - 1).toBe(0);
  });
});
