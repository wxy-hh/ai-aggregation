/**
 * tools-section.test.tsx ——「我的工具」工作台 Webhook 工具板块及抽屉表单交互测试
 *
 * 覆盖的规格与行为（spec §4.6 / 工单 04）：
 * 1. 列表渲染：渲染显示名、调用名、URL 域名、方法徽章、凭证状态标识；
 * 2. 空状态：列表为空时展示引导文案与一句话功能说明，点击可唤起新建抽屉；
 * 3. 启停开关：点击 Switch 即时调用 PATCH 接口并更新显示状态；
 * 4. 删除确认流程：点击删除弹出二次确认弹层，确认后调 DELETE 并从列表移除；
 * 5. 表单校验就地报错：前端基础校验拦截与后端 400 zod errors 字段级错误映射；
 * 6. 测试连接三态：成功（绿色+状态码+耗时）、失败（红色+原因）、429 限流友好提示；
 * 7. 上限禁用：当工具数量达到 10 个时，新建入口禁用并提示已达上限；
 * 8. 匿名/未登录：展示友好引导登录卡片，不产生异常报错。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { ToolsSection } from './tools-section';
import { TOOL_TEMPLATES } from './tool-templates';
import { useAuthStore } from '@/stores/auth-store';
import type { SanitizedAgentTool } from '@/lib/api/agent-tools';

const mockTool1: SanitizedAgentTool = {
  id: 'tool_1',
  userId: 'user_1',
  name: '天气查询助手',
  callName: 'query_weather',
  description: '查询指定城市的实时天气与空气质量信息',
  url: 'https://api.weather.com/v1/query',
  method: 'POST',
  authHeaderName: 'Authorization',
  hasAuthHeaderValue: true,
  params: [
    { name: 'city', type: 'string', required: true, description: '城市名' },
    { name: 'days', type: 'number', required: false, description: '预报天数' },
  ],
  enabled: true,
  requiresApproval: true,
  createdAt: '2026-10-01T12:00:00.000Z',
  updatedAt: '2026-10-01T12:00:00.000Z',
};

const mockTool2: SanitizedAgentTool = {
  id: 'tool_2',
  userId: 'user_1',
  name: '快递追踪接口',
  callName: 'track_express',
  description: '查询快递物流单号的最新流转状态',
  url: 'https://api.express.com/track',
  method: 'GET',
  authHeaderName: null,
  hasAuthHeaderValue: false,
  params: [],
  enabled: false,
  requiresApproval: false,
  createdAt: '2026-10-01T13:00:00.000Z',
  updatedAt: '2026-10-01T13:00:00.000Z',
};

describe('ToolsSection 我的工具板块', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    useAuthStore.setState({
      status: 'ready',
      accessToken: 'test-token',
      user: {
        id: 'user_1',
        username: 'test_user',
        name: null,
        email: 'test@example.com',
        emailVerified: null,
        avatar: null,
        role: 'user',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    });

    fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const urlStr = String(input);
      if (urlStr.includes('/stats')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              totalCalls: 0,
              successRate: null,
              avgDurationMs: null,
              lastCalledAt: null,
              lastErrorSummary: null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/logs')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { logs: [], total: 0, hasMore: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    cleanup();
  });

  it('单次加载只发一次列表请求，且不逐工具发起 stats 请求（ADR-0080）', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            tools: [mockTool1, mockTool2],
            stats: {
              tool_1: {
                totalCalls: 7,
                successRate: 80,
                avgDurationMs: 120,
                lastCalledAt: '2026-10-01T12:00:00.000Z',
                lastErrorSummary: null,
              },
              tool_2: {
                totalCalls: 0,
                successRate: null,
                avgDurationMs: null,
                lastCalledAt: null,
                lastErrorSummary: null,
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByText('天气查询助手')).toBeInTheDocument();
    });

    const requestedUrls = fetchSpy.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(requestedUrls.filter((url: string) => url.includes('/api/agent-tools'))).toHaveLength(1);
    expect(requestedUrls.some((url: string) => url.includes('/stats'))).toBe(false);
    expect(requestedUrls.some((url: string) => url.includes('/logs'))).toBe(false);
  });

  it('列表下发的指标渲染到卡片上（总调次与成功率）', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            tools: [mockTool1],
            stats: {
              tool_1: {
                totalCalls: 7,
                successRate: 80,
                avgDurationMs: 120,
                lastCalledAt: '2026-10-01T12:00:00.000Z',
                lastErrorSummary: '连接超时',
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByText(/7/)).toBeInTheDocument();
    });
    expect(screen.getByText(/80%/)).toBeInTheDocument();
    expect(screen.getByText(/连接超时/)).toBeInTheDocument();
  });

  it('指标不可得时卡片显示「指标暂不可用」而非「暂无调用数据」', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ success: true, data: { tools: [mockTool1], stats: null } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByTestId('tool-metrics-unavailable')).toBeInTheDocument();
    });
    expect(screen.getByText(/指标暂不可用/)).toBeInTheDocument();
    expect(screen.queryByText(/暂无调用数据/)).not.toBeInTheDocument();
  });

  it('map 中缺该 toolId 时按「指标不可得」处理，不得静默当作零调用', async () => {
    // 服务端保证每个工具必有一项；此夹具模拟契约被破坏时的表现
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: { tools: [mockTool1], stats: { tool_other: { totalCalls: 5, successRate: 80, avgDurationMs: 120, lastCalledAt: null, lastErrorSummary: null } } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByTestId('tool-metrics-unavailable')).toBeInTheDocument();
    });
    expect(screen.queryByText(/暂无调用数据/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('tool-metrics-badge')).not.toBeInTheDocument();
  });

  it('编辑已有工具后其调用指标不被重置为零值', async () => {
    // 列表响应：该工具已有 12 次调用
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            tools: [mockTool1],
            stats: {
              tool_1: {
                totalCalls: 12,
                successRate: 75,
                avgDurationMs: 130,
                lastCalledAt: '2026-10-01T12:00:00.000Z',
                lastErrorSummary: null,
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByTestId('tool-metrics-badge')).toHaveTextContent('12');
    });

    // 打开编辑抽屉并保存（编辑不改调用记录，指标必须沿用原快照）
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: { tool: { ...mockTool1, name: '天气查询助手（改名）' } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    fireEvent.click(screen.getByRole('button', { name: /编辑 天气查询助手/ }));
    fireEvent.click(await screen.findByRole('button', { name: '保存工具' }));

    await waitFor(() => {
      expect(screen.getByText('天气查询助手（改名）')).toBeInTheDocument();
    });

    // 指标仍是 12 次，不得被重置为「零调用」
    expect(screen.getByTestId('tool-metrics-badge')).toHaveTextContent('12');
    expect(screen.queryByText(/暂无调用数据/)).not.toBeInTheDocument();
  });

  it('零调用工具显示「暂无调用数据」，与「指标不可得」严格区分', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            tools: [mockTool1],
            stats: {
              tool_1: {
                totalCalls: 0,
                successRate: null,
                avgDurationMs: null,
                lastCalledAt: null,
                lastErrorSummary: null,
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByText(/暂无调用数据/)).toBeInTheDocument();
    });
    expect(screen.queryByTestId('tool-metrics-unavailable')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tool-metrics-badge')).not.toBeInTheDocument();
  });

  it('列表渲染：正常展示工具列表信息（显示名、调用名、URL 域名、方法徽章、凭证标识）', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tools: [mockTool1, mockTool2] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByText('天气查询助手')).toBeInTheDocument();
    });

    expect(screen.getByText('wh_query_weather')).toBeInTheDocument();
    expect(screen.getByText('api.weather.com')).toBeInTheDocument();
    expect(screen.getByText('POST')).toBeInTheDocument();
    expect(screen.getByText('已配置凭证')).toBeInTheDocument();
    expect(screen.getByText('2 个参数')).toBeInTheDocument();
    expect(screen.getByText('快递追踪接口')).toBeInTheDocument();
    expect(screen.getByText('wh_track_express')).toBeInTheDocument();
    expect(screen.getByText('api.express.com')).toBeInTheDocument();
    expect(screen.getByText('GET')).toBeInTheDocument();
    expect(screen.getByText('2 / 10')).toBeInTheDocument();
  });

  it('空状态：工具列表为空时显示引导文案与一句话说明，点击可打开新建抽屉', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tools: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '添加第一个工具' })).toBeInTheDocument();
    });

    expect(
      screen.getByText('配置您的私有 Webhook 接口，使 AI 智能体在对话中能调用您的专属服务与数据。')
    ).toBeInTheDocument();

    // 点击空状态中的添加按钮打开三入口弹层，选择手动填写打开抽屉
    const emptyAddBtn = screen.getByRole('button', { name: '添加第一个工具' });
    fireEvent.click(emptyAddBtn);

    expect(screen.getByText('从模板创建')).toBeInTheDocument();
    expect(screen.getByText('手动填写')).toBeInTheDocument();

    fireEvent.click(screen.getByText('手动填写'));
    expect(screen.getByText('添加自定义工具')).toBeInTheDocument();
  });

  it('启停开关：点击 Switch 即时调用 PATCH 接口并更新显示状态', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tools: [mockTool1] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByText('天气查询助手')).toBeInTheDocument();
    });

    expect(screen.getByText('已启用')).toBeInTheDocument();

    // mock PATCH 响应
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ success: true, data: { tool: { ...mockTool1, enabled: false } } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const switchBtn = screen.getByRole('switch', { name: '停用工具' });
    fireEvent.click(switchBtn);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/agent-tools/tool_1',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ enabled: false }),
        })
      );
    });

    expect(screen.getByText('已停用')).toBeInTheDocument();
  });

  it('删除确认流程：点击删除弹出二次确认弹层，确认后调用 DELETE 并从列表移除', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tools: [mockTool1] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByText('天气查询助手')).toBeInTheDocument();
    });

    const deleteBtn = screen.getByRole('button', { name: '删除 天气查询助手' });
    fireEvent.click(deleteBtn);

    // 确认弹层弹出
    expect(screen.getByText('确认删除工具「天气查询助手」？')).toBeInTheDocument();

    // mock DELETE 响应
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const confirmBtn = screen.getByRole('button', { name: '确认删除' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/agent-tools/tool_1',
        expect.objectContaining({ method: 'DELETE' })
      );
    });

    // 列表变为空状态
    await waitFor(() => {
      expect(screen.queryByText('天气查询助手')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: '添加第一个工具' })).toBeInTheDocument();
    });
  });

  it('表单校验就地报错：前端必填拦截与后端 400 fieldErrors 映射', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tools: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '添加第一个工具' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '添加第一个工具' }));

    // 点击三入口中的「手动填写」以展开空白表单抽屉
    fireEvent.click(screen.getByText('手动填写'));
    expect(screen.getByText('添加自定义工具')).toBeInTheDocument();

    // 直接点击保存触发本地拦截
    const submitBtn = screen.getByRole('button', { name: '保存工具' });
    fireEvent.click(submitBtn);

    expect(screen.getByText('请输入工具名称')).toBeInTheDocument();
    expect(screen.getByText('请输入调用名')).toBeInTheDocument();

    // 填写名称，测试调用名自动建议
    const nameInput = screen.getByPlaceholderText('例如：城市天气查询');
    fireEvent.change(nameInput, { target: { value: 'Query Order' } });

    // 检查调用名是否自动建议生成为小写英文格式
    const callNameInput = screen.getByPlaceholderText('例如：query_weather');
    expect((callNameInput as HTMLInputElement).value).toBe('query_order');

    // 输入不合法调用名触发就地报错
    fireEvent.change(callNameInput, { target: { value: '123_invalid' } });
    expect(screen.getByText('调用名必须以小写英文字母开头')).toBeInTheDocument();

    // 填写合法的表单字段，模拟提交后端返回 400
    fireEvent.change(nameInput, { target: { value: '订单查询' } });
    fireEvent.change(callNameInput, { target: { value: 'order_query' } });
    const descInput = screen.getByPlaceholderText(
      /告诉模型什么时候该用这个工具/
    );
    fireEvent.change(descInput, { target: { value: '查询用户在平台的历史订单记录' } });
    const urlInput = screen.getByPlaceholderText('https://api.example.com/webhook');
    fireEvent.change(urlInput, { target: { value: 'https://api.example.com/orders' } });

    // mock 后端 400 响应
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          error: '请求参数错误',
          errorCode: 'INVALID_REQUEST',
          details: {
            errors: {
              callName: ['该调用名已存在，请更换其他名称'],
            },
          },
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      )
    );

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(screen.getByText('该调用名已存在，请更换其他名称')).toBeInTheDocument();
    });
  });

  it('测试连接三态反馈：成功（绿色+状态码+耗时）、失败（红色原因）、429 限流', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tools: [mockTool1] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByText('天气查询助手')).toBeInTheDocument();
    });

    const testBtn = screen.getByRole('button', { name: '测试连接' });

    // 1. 成功态（ok）
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            reachable: true,
            statusCode: 200,
            durationMs: 42,
            level: 'ok',
            message: '地址可达且响应正常',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    fireEvent.click(testBtn);

    await waitFor(() => {
      expect(screen.getByText(/连通正常 · HTTP 200 · 耗时 42ms/)).toBeInTheDocument();
    });

    // 2. 琥珀态（405）：提供「去试运行」直达编辑抽屉并触发滚动定位；普通编辑与关闭复位均不误触发滚动
    const scrollSpy = vi.fn();
    const origScroll = Element.prototype.scrollIntoView;
    const origRaf = window.requestAnimationFrame;
    Element.prototype.scrollIntoView = scrollSpy;
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    };

    try {
      // 普通编辑不触发聚焦试运行滚动
      fireEvent.click(screen.getByRole('button', { name: /编辑 天气查询助手/ }));
      expect(await screen.findByTestId('tool-dry-run-panel')).toBeInTheDocument();
      expect(scrollSpy).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '取消' }));

      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              reachable: true,
              statusCode: 405,
              durationMs: 25,
              level: 'warning',
              message: '地址可达（HTTP 405），建议改用带参试运行验证',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

      fireEvent.click(testBtn);
      const goDryRunBtn = await screen.findByRole('button', { name: '去试运行' });
      fireEvent.click(goDryRunBtn);
      expect(await screen.findByTestId('tool-dry-run-panel')).toBeInTheDocument();
      await waitFor(() => expect(scrollSpy).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole('button', { name: '取消' }));

      // 关闭抽屉后再点普通编辑，聚焦标记必须已复位，不再滚动
      fireEvent.click(screen.getByRole('button', { name: /编辑 天气查询助手/ }));
      expect(await screen.findByTestId('tool-dry-run-panel')).toBeInTheDocument();
      expect(scrollSpy).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: '取消' }));
    } finally {
      Element.prototype.scrollIntoView = origScroll;
      window.requestAnimationFrame = origRaf;
    }

    // 3. 失败态
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            reachable: false,
            level: 'error',
            reason: '目标服务器连接超时',
            message: '目标服务器连接超时',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    fireEvent.click(testBtn);

    await waitFor(() => {
      expect(screen.getByText(/连通失败：目标服务器连接超时/)).toBeInTheDocument();
    });

    // 4. 429 限流态
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          error: '操作过于频繁，请稍后再试',
          errorCode: 'TOO_MANY_REQUESTS',
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      )
    );

    fireEvent.click(testBtn);

    await waitFor(() => {
      expect(screen.getByText(/连通失败：操作过于频繁，请稍后再试/)).toBeInTheDocument();
    });
  });

  it('上限禁用：当列表已有 10 个工具时，新建按钮为 disabled 且提示已达上限', async () => {
    const tenTools: SanitizedAgentTool[] = Array.from({ length: 10 }, (_, i) => ({
      id: `tool_${i}`,
      userId: 'user_1',
      name: `测试工具_${i}`,
      callName: `tool_${i}`,
      description: `描述信息_${i}`,
      url: `https://api${i}.example.com/wh`,
      method: 'POST',
      authHeaderName: null,
      hasAuthHeaderValue: false,
      params: [],
      enabled: true,
      requiresApproval: true,
      createdAt: '2026-10-01T12:00:00.000Z',
      updatedAt: '2026-10-01T12:00:00.000Z',
    }));

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tools: tenTools } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByText('10 / 10')).toBeInTheDocument();
    });

    const addBtn = screen.getByRole('button', { name: '已达上限（最多 10 个）' });
    expect(addBtn).toBeDisabled();
  });

  it('未登录访客：友好引导登录，不请求工具列表，不抛出异常', async () => {
    useAuthStore.setState({
      user: null,
      accessToken: null,
    });

    render(<ToolsSection />);

    expect(screen.getByText('登录后即可管理您的专属 Webhook 工具')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '前往登录' })).toHaveAttribute('href', '/login');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('工单05 / TC-P0-5（步骤 1-3）：从模板创建飞书群机器人 → 预填表单 → 仅填 URL 即可保存成功并出现在列表', async () => {
    // 1. 初始化空列表
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tools: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '添加第一个工具' })).toBeInTheDocument();
    });

    // 2. 点击添加，出现三入口
    fireEvent.click(screen.getByRole('button', { name: '添加第一个工具' }));
    expect(screen.getByText('从模板创建')).toBeInTheDocument();
    expect(screen.getByText('粘贴 cURL 导入')).toBeInTheDocument();
    expect(screen.getByText('手动填写')).toBeInTheDocument();

    // 3. 选择「从模板创建」→ 点击「飞书群机器人」
    fireEvent.click(screen.getByText('从模板创建'));
    expect(screen.getByText('飞书群机器人')).toBeInTheDocument();
    expect(screen.getByText('钉钉群机器人')).toBeInTheDocument();

    fireEvent.click(screen.getByText('飞书群机器人'));

    // 4. 进入抽屉表单，验证预填受控状态
    expect(screen.getByText(/从模板创建：飞书群机器人/)).toBeInTheDocument();
    const nameInput = screen.getByPlaceholderText('例如：城市天气查询') as HTMLInputElement;
    const callNameInput = screen.getByPlaceholderText('例如：query_weather') as HTMLInputElement;
    const descInput = screen.getByPlaceholderText(/告诉模型什么时候该用这个工具/) as HTMLTextAreaElement;
    const urlInput = screen.getByPlaceholderText('https://open.feishu.cn/open-apis/bot/v2/hook/...') as HTMLInputElement;

    expect(nameInput.value).toBe('飞书群机器人');
    expect(callNameInput.value).toBe('feishu_bot');
    expect(descInput.value).toContain(TOOL_TEMPLATES.feishu_bot.description);
    expect(urlInput.value).toBe('');
    // 模板已预置可选 title 与必填 text 参数
    expect(screen.getByDisplayValue('title')).toBeInTheDocument();
    expect(screen.getByDisplayValue('text')).toBeInTheDocument();

    // 5. 用户仅需填写真实 Webhook URL
    const feishuWebhookUrl = 'https://open.feishu.cn/open-apis/bot/v2/hook/test-p0a-token-feishu';
    fireEvent.change(urlInput, { target: { value: feishuWebhookUrl } });

    // mock 创建成功响应
    const createdFeishuTool: SanitizedAgentTool = {
      id: 'tool_feishu_1',
      userId: 'user_1',
      name: '飞书群机器人',
      callName: 'feishu_bot',
      description: TOOL_TEMPLATES.feishu_bot.description,
      url: feishuWebhookUrl,
      method: 'POST',
      authHeaderName: null,
      hasAuthHeaderValue: false,
      params: TOOL_TEMPLATES.feishu_bot.params,
      enabled: true,
      requiresApproval: true,
      bodyTemplate: TOOL_TEMPLATES.feishu_bot.bodyTemplate,
      signingMode: 'none',
      hasSigningSecret: false,
      requiredKeyword: null,
      createdAt: '2026-10-10T12:00:00.000Z',
      updatedAt: '2026-10-10T12:00:00.000Z',
    };

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tool: createdFeishuTool } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    // 6. 点击保存
    const saveBtn = screen.getByRole('button', { name: '保存工具' });
    fireEvent.click(saveBtn);

    // 7. 提交验证：走标准 createAgentToolSchema 契约与 POST /api/agent-tools
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/agent-tools',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            name: '飞书群机器人',
            callName: 'feishu_bot',
            description: TOOL_TEMPLATES.feishu_bot.description,
            url: feishuWebhookUrl,
            method: 'POST',
            authHeaderName: null,
            authHeaderValue: null,
            params: TOOL_TEMPLATES.feishu_bot.params,
            enabled: true,
            // POST 工具默认需要用户确认（AGENT-HITL-ACTION / ADR-0041）
            requiresApproval: true,
            bodyTemplate: TOOL_TEMPLATES.feishu_bot.bodyTemplate,
            signingMode: 'none',
            signingSecret: null,
            requiredKeyword: null,
          }),
        })
      );
    });

    // 8. 工具列表出现新卡片（名称含「飞书群机器人」、调用名 wh_feishu_bot）
    await waitFor(() => {
      expect(screen.getByText('飞书群机器人')).toBeInTheDocument();
      expect(screen.getByText('wh_feishu_bot')).toBeInTheDocument();
    });

    // 9. 新建工具必然零调用：卡片显示「暂无调用数据」而非「指标暂不可用」
    //    （创建接口不返回指标，若不补零值形态，列表快照缺该 toolId → 卡片拿到 undefined）
    await waitFor(() => {
      expect(screen.getByText(/暂无调用数据/)).toBeInTheDocument();
    });
    expect(screen.queryByTestId('tool-metrics-unavailable')).not.toBeInTheDocument();
  });

  it('工单05 / P1-9：从模板创建钉钉群机器人 → 预填表单 → 仅填 URL 即可保存成功', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tools: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '添加第一个工具' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '添加第一个工具' }));
    fireEvent.click(screen.getByText('从模板创建'));
    fireEvent.click(screen.getByText('钉钉群机器人'));

    expect(screen.getByText(/从模板创建：钉钉群机器人/)).toBeInTheDocument();
    const nameInput = screen.getByPlaceholderText('例如：城市天气查询') as HTMLInputElement;
    const callNameInput = screen.getByPlaceholderText('例如：query_weather') as HTMLInputElement;
    const urlInput = screen.getByPlaceholderText('https://oapi.dingtalk.com/robot/send?access_token=...') as HTMLInputElement;

    expect(nameInput.value).toBe('钉钉群机器人');
    expect(callNameInput.value).toBe('dingtalk_bot');

    const dingtalkWebhookUrl =
      'https://oapi.dingtalk.com/robot/send?access_token=test-p0a-token-dingtalk';
    fireEvent.change(urlInput, { target: { value: dingtalkWebhookUrl } });

    const createdDingtalkTool: SanitizedAgentTool = {
      id: 'tool_dingtalk_1',
      userId: 'user_1',
      name: '钉钉群机器人',
      callName: 'dingtalk_bot',
      description: '当需要把消息、通知或查询结果推送到钉钉群时调用此工具',
      url: dingtalkWebhookUrl,
      method: 'POST',
      authHeaderName: null,
      hasAuthHeaderValue: false,
      params: [{ name: 'text', type: 'string', required: true, description: '需要发送到钉钉群的消息文本内容' }],
      enabled: true,
      requiresApproval: true,
      createdAt: '2026-10-10T12:00:00.000Z',
      updatedAt: '2026-10-10T12:00:00.000Z',
    };

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tool: createdDingtalkTool } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    fireEvent.click(screen.getByRole('button', { name: '保存工具' }));

    await waitFor(() => {
      expect(screen.getByText('钉钉群机器人')).toBeInTheDocument();
      expect(screen.getByText('wh_dingtalk_bot')).toBeInTheDocument();
    });
  });

  it('工单06 / TC-P0-5（步骤 4-5）：通过三入口选择 cURL 导入 → 自动解析并即时校验 → 使用此配置进入抽屉预填并保存成功', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tools: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '添加第一个工具' })).toBeInTheDocument();
    });

    // 1. 点击添加打开三入口弹层
    fireEvent.click(screen.getByRole('button', { name: '添加第一个工具' }));
    expect(screen.getByText('粘贴 cURL 导入')).toBeInTheDocument();

    // 2. 点击「粘贴 cURL 导入」进入解析界面
    fireEvent.click(screen.getByText('粘贴 cURL 导入'));
    expect(screen.getByPlaceholderText(/curl -X POST/i)).toBeInTheDocument();

    // 3. 粘贴 cURL 命令行并点击解析
    const curlInput = screen.getByPlaceholderText(/curl -X POST/i);
    const curlCommand =
      'curl https://api.github.com/user/repos -H "Authorization: Bearer tok_p0a_github" -H "User-Agent: test-app"';
    fireEvent.change(curlInput, { target: { value: curlCommand } });

    fireEvent.click(screen.getByText('解析并导入'));

    // 4. 解析结果展示：状态成功、URL 正确、warnings 提示忽略了非鉴权头
    await waitFor(() => {
      expect(screen.getByText('解析成功')).toBeInTheDocument();
      expect(screen.getByText('https://api.github.com/user/repos')).toBeInTheDocument();
      expect(screen.getByText(/已忽略 1 个非鉴权请求头/)).toBeInTheDocument();
    });

    // 5. 预览区补填语义名称与描述后点击「使用此配置」进入抽屉表单预填
    fireEvent.change(screen.getByLabelText(/工具名称/), { target: { value: 'GitHub 仓库列表' } });
    fireEvent.change(screen.getByLabelText(/工具描述/), { target: { value: '读取当前用户的 GitHub 仓库列表' } });
    fireEvent.click(screen.getByText('使用此配置'));

    // 6. 验证表单抽屉已受控预填
    const nameInput = screen.getByPlaceholderText('例如：城市天气查询') as HTMLInputElement;
    const callNameInput = screen.getByPlaceholderText('例如：query_weather') as HTMLInputElement;
    const urlInput = screen.getByPlaceholderText('https://api.example.com/webhook') as HTMLInputElement;
    const authHeaderNameInput = screen.getByPlaceholderText('如：Authorization') as HTMLInputElement;
    const authHeaderValueInput = screen.getByPlaceholderText('如：Bearer my-token-123') as HTMLInputElement;

    expect(nameInput.value).toBe('GitHub 仓库列表');
    expect(callNameInput.value).toMatch(/^[a-z][a-z0-9_-]{1,30}$/);
    expect(urlInput.value).toBe('https://api.github.com/user/repos');
    expect(authHeaderNameInput.value).toBe('Authorization');
    expect(authHeaderValueInput.value).toBe('Bearer tok_p0a_github');

    // 7. mock 创建成功响应
    const createdCurlTool: SanitizedAgentTool = {
      id: 'tool_curl_1',
      userId: 'user_1',
      name: 'GitHub 仓库列表',
      callName: callNameInput.value,
      description: '读取当前用户的 GitHub 仓库列表',
      url: 'https://api.github.com/user/repos',
      method: 'GET',
      authHeaderName: 'Authorization',
      hasAuthHeaderValue: true,
      params: [],
      enabled: true,
      requiresApproval: false,
      createdAt: '2026-10-10T12:00:00.000Z',
      updatedAt: '2026-10-10T12:00:00.000Z',
    };

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { tool: createdCurlTool } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    // 8. 点击保存工具
    fireEvent.click(screen.getByRole('button', { name: '保存工具' }));

    // 9. 列表出现新卡片
    await waitFor(() => {
      expect(screen.getByText('GitHub 仓库列表')).toBeInTheDocument();
      expect(screen.getByText(`wh_${callNameInput.value}`)).toBeInTheDocument();
    });
  });

  it('点击工具卡片上的「调用记录」按钮，打开调用记录抽屉', async () => {
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const urlStr = String(input);
      if (urlStr.includes('/api/agent-tools') && !urlStr.includes('/stats') && !urlStr.includes('/logs')) {
        return new Response(
          JSON.stringify({ success: true, data: { tools: [mockTool1] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/stats')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              totalCalls: 5,
              successRate: 100,
              avgDurationMs: 120,
              lastCalledAt: '2026-10-10T12:00:00.000Z',
              lastErrorSummary: null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/logs')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              logs: [
                {
                  id: 'call_test_1',
                  method: 'POST',
                  statusCode: 200,
                  durationMs: 120,
                  outcome: 'success',
                  errorKind: null,
                  createdAt: '2026-10-10T12:00:00.000Z',
                },
              ],
              total: 1,
              hasMore: false,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByText('天气查询助手')).toBeInTheDocument();
    });

    // 点击该工具卡片的「调用记录」按钮
    const logsBtn = await screen.findByRole('button', { name: /调用记录/ });
    expect(logsBtn).toBeInTheDocument();
    fireEvent.click(logsBtn);

    // 抽屉展开且具备 data-testid="tool-logs-drawer"
    const drawer = await screen.findByTestId('tool-logs-drawer');
    expect(drawer).toBeInTheDocument();
    expect(screen.getByText('天气查询助手 · 调用记录')).toBeInTheDocument();
  });

  it('抽屉铺底用列表下发的指标，卡片与抽屉健康概览数值一致（US-5）', async () => {
    // /stats 与 /logs 一律悬而不决：只观察「自取返回前」的抽屉首屏，
    // 该首屏必须来自列表响应下发的同一份指标，与卡片徽章同源同值
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const urlStr = String(input);
      if (urlStr.includes('/stats') || urlStr.includes('/logs')) {
        return new Promise(() => {});
      }
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            tools: [mockTool1],
            stats: {
              tool_1: {
                totalCalls: 5,
                successRate: 80,
                avgDurationMs: 120,
                lastCalledAt: '2026-10-10T12:00:00.000Z',
                lastErrorSummary: '连接超时',
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    render(<ToolsSection />);

    await waitFor(() => {
      expect(screen.getByText('天气查询助手')).toBeInTheDocument();
    });

    // 卡片徽章展示列表下发的总调次
    expect(screen.getByTestId('tool-metrics-badge')).toHaveTextContent('5');

    fireEvent.click(screen.getByRole('button', { name: /调用记录/ }));

    const drawer = await screen.findByTestId('tool-logs-drawer');
    expect(drawer).toBeInTheDocument();

    // 抽屉健康概览与卡片徽章同值同源
    await waitFor(() => {
      expect(screen.getByTestId('tool-logs-health')).toHaveTextContent('5');
    });
    // 抽屉内也展示同一成功率（卡片与抽屉各一处 80%，用 getAllByText 限定两处）
    expect(screen.getAllByText('80%')).toHaveLength(2);
  });

  it('userId 缺失或 authStatus 尚未就绪时均不请求工具列表', async () => {
    useAuthStore.setState({
      status: 'bootstrapping',
      user: {
        id: 'user_1',
        username: 'test_user',
        name: null,
        email: 'test@example.com',
        emailVerified: null,
        avatar: null,
        role: 'user',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    });
    const { rerender } = render(<ToolsSection />);
    await Promise.resolve();
    expect(fetchSpy).not.toHaveBeenCalled();

    useAuthStore.setState({ status: 'ready', user: null });
    rerender(<ToolsSection />);
    await Promise.resolve();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('AI 草稿完整透传 headersGuide、fallbackNotice 与占位 URL 警告至 ToolDrawer', async () => {
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const urlStr = String(input);
      if (urlStr.includes('/api/agent-tools/draft')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              draft: {
                name: '天气查询工具',
                callName: 'query_weather',
                description: '查询城市天气',
                method: 'POST',
                url: 'https://api.example.com/weather',
                params: [],
                headersGuide: '需配置 OpenWeather Key',
                fallbackUsed: true,
                fallbackNotice: '已使用本地规则草稿兜底',
                isPlaceholderUrl: true,
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ success: true, data: { tools: [], stats: {} } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(<ToolsSection />);
    const addBtn = await screen.findByRole('button', { name: '添加第一个工具' });
    fireEvent.click(addBtn);
    fireEvent.click(screen.getByTestId('entry-ai-draft'));
    fireEvent.change(
      screen.getByPlaceholderText('描述您需要的工具功能，例如：输入快递单号查询物流轨迹...'),
      { target: { value: '查天气' } }
    );
    fireEvent.click(screen.getByRole('button', { name: '生成配置' }));

    expect(await screen.findByTestId('headers-guide-hint')).toHaveTextContent('需配置 OpenWeather Key');
    expect(screen.getByTestId('draft-fallback-notice')).toHaveTextContent('已使用本地规则草稿兜底');
    expect(screen.getByTestId('placeholder-url-warning')).toBeInTheDocument();
  });
});
