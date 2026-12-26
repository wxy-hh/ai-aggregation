import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AgentPlanCard } from './agent-plan-card';
import type { AgentPlan } from '@repo/shared';
import { useChatStore } from '@/stores/chat-store';

// 模拟埋点追踪器
const trackerMock = vi.hoisted(() => ({ trackEvent: vi.fn() }));
const isMobileMock = vi.hoisted(() => ({ value: false }));
vi.mock('@/hooks/use-is-mobile', () => ({ useIsMobile: () => isMobileMock.value }));
vi.mock('@/lib/events/tracker', () => ({ trackEvent: trackerMock.trackEvent }));

describe('AgentPlanCard 组件与交互测试', () => {
  const samplePlan: AgentPlan = {
    id: 'plan-test-card',
    title: '行业竞品调研',
    steps: [
      { id: 's1', title: '全网检索', status: 'completed', summary: '已检索3款产品' },
      { id: 's2', title: '特性对比分析', status: 'running' },
      { id: 's3', title: '撰写输出报告', status: 'pending' },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    isMobileMock.value = false;
    useChatStore.getState().reset();
  });

  it('1. 胶囊条正确渲染当前步骤进度与标题 (TC06-1)', () => {
    render(<AgentPlanCard messageId="msg-1" plan={samplePlan} isStreaming={true} />);

    expect(screen.getByTestId('agent-plan-card')).toBeInTheDocument();
    expect(screen.getByTestId('plan-capsule')).toBeInTheDocument();
    expect(screen.getByText('[◉ 步骤 2/3]')).toBeInTheDocument();
    expect(screen.getByText('特性对比分析')).toBeInTheDocument();
  });

  it('2. 点击胶囊条平滑展开步骤清单，完整展示步骤项与摘要 (TC06-2)', () => {
    render(<AgentPlanCard messageId="msg-1" plan={samplePlan} />);

    // 默认折叠，不显示 step-list
    expect(screen.queryByTestId('plan-step-list')).not.toBeInTheDocument();

    // 点击胶囊条展开
    fireEvent.click(screen.getByTestId('plan-capsule'));

    expect(screen.getByTestId('plan-step-list')).toBeInTheDocument();
    expect(screen.getAllByTestId('plan-step-item').length).toBe(3);
    expect(screen.getByText('已检索3款产品')).toBeInTheDocument();

    // 验证派发展开埋点
    expect(trackerMock.trackEvent).toHaveBeenCalledWith(
      'plan.expand',
      expect.objectContaining({
        planId: 'plan-test-card',
        stepCount: 3,
        action: 'expand',
      })
    );

    // 再次点击折叠
    fireEvent.click(screen.getByTestId('plan-capsule'));
    expect(screen.queryByTestId('plan-step-list')).not.toBeInTheDocument();
  });

  it('3. 点击「调整」弹出干预弹窗，支持修改目标与跳过步骤 (TC06-3)', async () => {
    const interruptSpy = vi.spyOn(useChatStore.getState(), 'interruptAndResumeWithPlan').mockResolvedValue();

    render(<AgentPlanCard messageId="msg-1" plan={samplePlan} />);

    // 点击「调整」按钮
    const interveneBtn = screen.getByTestId('plan-intervene-button');
    fireEvent.click(interveneBtn);

    // 弹窗出现
    expect(screen.getByTestId('plan-intervention-dialog')).toBeInTheDocument();
    expect(screen.getByText('调整执行计划')).toBeInTheDocument();

    // 未开始步骤 s3 应有输入框
    const inputs = screen.getAllByTestId('plan-step-input');
    expect(inputs.length).toBeGreaterThan(0);
    fireEvent.change(inputs[0], { target: { value: '重点输出 PPT 结构' } });

    // 点击跳过按钮
    const skipBtn = screen.getByTestId('plan-step-skip-btn');
    fireEvent.click(skipBtn);
    expect(skipBtn).toHaveTextContent('恢复');

    // 再次点击恢复
    fireEvent.click(skipBtn);
    expect(skipBtn).toHaveTextContent('跳过');

    // 点击「应用并继续执行」
    const confirmBtn = screen.getByTestId('plan-intervention-confirm-btn');
    fireEvent.click(confirmBtn);

    expect(interruptSpy).toHaveBeenCalledTimes(1);
    const [msgId, modified] = interruptSpy.mock.calls[0];
    expect(msgId).toBe('msg-1');
    expect(modified.steps[2].title).toBe('重点输出 PPT 结构');
  });

  it('4. 点击「取消」关闭干预弹窗，不触发更新', () => {
    const interruptSpy = vi.spyOn(useChatStore.getState(), 'interruptAndResumeWithPlan').mockResolvedValue();

    render(<AgentPlanCard messageId="msg-1" plan={samplePlan} />);

    fireEvent.click(screen.getByTestId('plan-intervene-button'));
    expect(screen.getByTestId('plan-intervention-dialog')).toBeInTheDocument();

    const cancelBtn = screen.getByTestId('plan-intervention-cancel-btn');
    fireEvent.click(cancelBtn);

    expect(interruptSpy).not.toHaveBeenCalled();
  });

  it('5. 真实案例复现：当部分步骤 completed、剩余步骤 skipped 且执行结束时，胶囊应呈现最后实际执行步骤的精准位次而非虚标为总步数或回退到步骤 1/5，且不显示调整按钮', () => {
    const userPlanWithSkipped: AgentPlan = {
      id: 'plan-real-case',
      title: '主流厂商 Token/编码套餐对比',
      steps: [
        { id: 's1', title: '界定调研范围', status: 'completed', summary: '已搜索智谱 GLM Coding Plan' },
        { id: 's2', title: '采集官方定价', status: 'completed', summary: '已抓取 bigmodel.cn' },
        { id: 's3', title: '统一折算基准', status: 'completed', summary: '已抓取 docs.bigmodel.cn' },
        { id: 's4', title: '场景化测算', status: 'completed', summary: '任务交付完成' },
        { id: 's5', title: '输出对比结论', status: 'skipped', summary: '提前交付，步骤已略过' },
      ],
    };

    render(<AgentPlanCard messageId="msg-1" plan={userPlanWithSkipped} isStreaming={false} />);

    // 应该不再显示错误的 [◉ 步骤 1/5]
    expect(screen.queryByText('[◉ 步骤 1/5]')).not.toBeInTheDocument();
    // 应该显示最后实际执行步骤的精准位次 [◉ 步骤 4/5]
    expect(screen.getByText('[◉ 步骤 4/5]')).toBeInTheDocument();
    expect(screen.getByText('场景化测算')).toBeInTheDocument();
    // 应该不再显示调整按钮
    expect(screen.queryByTestId('plan-intervene-button')).not.toBeInTheDocument();
  });

  it('6. 当任务执行中遭遇失败并结束时，呈现发生故障的具体步骤索引与失败告警样式，不显示调整按钮', () => {
    const failedPlan: AgentPlan = {
      id: 'plan-failed-case',
      title: '失败中断任务',
      steps: [
        { id: 's1', title: '步骤1', status: 'completed' },
        { id: 's2', title: '步骤2', status: 'failed', summary: '前序故障中止执行' },
        { id: 's3', title: '步骤3', status: 'skipped', summary: '前序故障已跳过' },
      ],
    };

    render(<AgentPlanCard messageId="msg-1" plan={failedPlan} isStreaming={false} />);

    // 最后执行的是发生故障的第 2 步，应精准显示 [◉ 步骤 2/3]
    expect(screen.getByText('[◉ 步骤 2/3]')).toBeInTheDocument();
    expect(screen.getByText('步骤2')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-intervene-button')).not.toBeInTheDocument();
    const capsule = screen.getByTestId('plan-capsule-text');
    expect(capsule.className).toContain('text-rose-700');
  });

  it('7. 用户实际调研场景：5步计划执行完第3步提前交付（后2步略过），胶囊精准显示 [◉ 步骤 3/5] 与第3步标题', () => {
    const surveyPlan: AgentPlan = {
      id: 'plan-ev-survey',
      title: '新能源汽车深度调研',
      steps: [
        { id: 's1', title: '界定调研范围与报告框架', status: 'completed', summary: '已搜索 IEA' },
        { id: 's2', title: '多轮网络检索', status: 'completed', summary: '已搜索 2026年新能源' },
        { id: 's3', title: '精读核心网页，交叉验证销量', status: 'completed', summary: '任务交付完成' },
        { id: 's4', title: '提炼核心论点', status: 'skipped', summary: '提前交付，步骤已略过' },
        { id: 's5', title: '输出结构化调研报告', status: 'skipped', summary: '提前交付，步骤已略过' },
      ],
    };

    render(<AgentPlanCard messageId="msg-1" plan={surveyPlan} isStreaming={false} />);

    expect(screen.getByText('[◉ 步骤 3/5]')).toBeInTheDocument();
    expect(screen.getByText('精读核心网页，交叉验证销量')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-intervene-button')).not.toBeInTheDocument();
  });

  it('写操作成功送达后隐藏「调整」入口，即使计划仍有 pending 步骤（终态锁定 ADR-0083）', () => {
    useChatStore.setState({
      messages: [
        {
          id: 'msg-1',
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'c1',
              name: 'wh_feishu_bot',
              argsSummary: '',
              status: 'success',
              resultSummary: '已送达飞书群',
            },
          ],
        },
      ],
    } as never);
    render(<AgentPlanCard messageId="msg-1" plan={samplePlan} isStreaming={false} />);
    // samplePlan 仍有 pending 步骤 s3，但写操作已成功 → 调整入口隐藏
    expect(screen.queryByTestId('plan-intervene-button')).not.toBeInTheDocument();
  });

  it('feishu_create_doc 成功送达后同样触发终态锁定，隐藏「调整」入口', () => {
    useChatStore.setState({
      messages: [
        {
          id: 'msg-1',
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'c-doc',
              name: 'feishu_create_doc',
              argsSummary: '',
              status: 'success',
              resultSummary: '已创建飞书云文档',
            },
          ],
        },
      ],
    } as never);
    render(<AgentPlanCard messageId="msg-1" plan={samplePlan} isStreaming={false} />);
    expect(screen.queryByTestId('plan-intervene-button')).not.toBeInTheDocument();
  });

  it('feishu_create_doc 执行失败（failed）时不触发终态锁定，仍可调整计划', () => {
    useChatStore.setState({
      messages: [
        {
          id: 'msg-1',
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 'c-doc', name: 'feishu_create_doc', argsSummary: '', status: 'failed', resultSummary: '创建失败' },
          ],
        },
      ],
    } as never);
    render(<AgentPlanCard messageId="msg-1" plan={samplePlan} isStreaming={false} />);
    expect(screen.getByTestId('plan-intervene-button')).toBeInTheDocument();
  });
});

describe('AgentPlanCard 增量补查入口（ADR-0104）', () => {
  const gapPlan: AgentPlan = {
    id: 'plan-gap-card',
    title: '深度调研',
    steps: [
      { id: 's1', title: '行业背景检索', status: 'completed' },
      { id: 's2', title: '竞品价格交叉验证', status: 'skipped', summary: '信息已充分，本阶段未执行检索' },
      { id: 's3', title: '多信源趋势核对', status: 'skipped', summary: '检索预算已达上限，未执行' },
      { id: 's4', title: '撰写报告', status: 'completed' },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useChatStore.getState().reset();
  });

  it('canFollowUpResearch=true 时展开区底部显示补查按钮、缺口小字（最多列 2 个标题）与目标提示，热区 ≥44px，点击触发回调且不折叠卡片', () => {
    const onFollowUp = vi.fn();
    render(
      <AgentPlanCard
        messageId="msg-1"
        plan={gapPlan}
        isStreaming={false}
        canFollowUpResearch={true}
        followUpGapTitles={['竞品价格交叉验证', '多信源趋势核对', '第三个缺口']}
        followUpTargetNotice="将更新右侧工作台原报告"
        onFollowUpResearch={onFollowUp}
      />
    );
    // 折叠时不显示
    expect(screen.queryByTestId('plan-follow-up-button')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('plan-capsule'));
    const btn = screen.getByTestId('plan-follow-up-button');
    expect(btn).toHaveTextContent('补充未完成的检索并更新报告');
    expect(btn.className).toContain('min-h-[44px]');

    const hint = screen.getByTestId('plan-follow-up-hint');
    expect(hint.textContent).toContain('竞品价格交叉验证');
    expect(hint.textContent).toContain('多信源趋势核对');
    expect(hint.textContent).toContain('等 3 个环节');
    expect(hint.textContent).not.toContain('第三个缺口');
    expect(hint.textContent).toContain('仅补充检索，不会重复执行推送等外部动作');
    expect(hint.textContent).toContain('将更新右侧工作台原报告');

    fireEvent.click(btn);
    expect(onFollowUp).toHaveBeenCalledWith('msg-1');
    // 点击补查按钮不引起胶囊折叠
    expect(screen.getByTestId('plan-step-list')).toBeInTheDocument();
  });

  it('不受 hasSuccessfulWrite 屏蔽（消息已成功推送飞书仍可补查只读检索）；未传 canFollowUpResearch 时不显示', () => {
    useChatStore.setState({
      messages: [
        {
          id: 'msg-1',
          role: 'assistant',
          content: 'ok',
          toolCalls: [
            { id: 'c1', name: 'wh_push', argsSummary: '', status: 'success', resultSummary: '已推送' },
          ],
        },
      ],
    } as never);
    render(
      <AgentPlanCard
        messageId="msg-1"
        plan={gapPlan}
        isStreaming={false}
        canFollowUpResearch={true}
        followUpGapTitles={['竞品价格交叉验证']}
        followUpTargetNotice="将生成一份整合补充后的新版报告"
        onFollowUpResearch={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId('plan-capsule'));
    expect(screen.getByTestId('plan-follow-up-button')).toBeInTheDocument();

    // 反态：未开启补查权限
    render(
      <AgentPlanCard messageId="msg-2" plan={gapPlan} isStreaming={false} canFollowUpResearch={false} />
    );
    expect(screen.queryAllByTestId('plan-follow-up-button')).toHaveLength(1);
  });
});

describe('AgentPlanCard 补查按钮边界与移动端抽屉（ADR-0104）', () => {
  const gapPlan: AgentPlan = {
    id: 'plan-gap-b',
    title: '深度调研',
    steps: [
      { id: 's1', title: '缺口一', status: 'skipped', summary: '信息已充分，本阶段未执行检索' },
      { id: 's2', title: '缺口二', status: 'completed' },
      { id: 's3', title: '撰写报告', status: 'completed' },
    ],
  };

  beforeEach(() => {
    isMobileMock.value = false;
    useChatStore.getState().reset();
  });

  it('只有 1 个缺口环节时不显示「等 N 个环节」后缀；followUpGapTitles 为空数组时不渲染「未覆盖环节」行', () => {
    const { rerender } = render(
      <AgentPlanCard
        messageId="msg-1"
        plan={gapPlan}
        canFollowUpResearch={true}
        followUpGapTitles={['缺口一']}
        onFollowUpResearch={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId('plan-capsule'));
    expect(screen.getByTestId('plan-follow-up-hint')).toHaveTextContent('未覆盖环节：缺口一');
    expect(screen.getByTestId('plan-follow-up-hint')).not.toHaveTextContent('等 1 个环节');

    rerender(
      <AgentPlanCard
        messageId="msg-1"
        plan={gapPlan}
        canFollowUpResearch={true}
        followUpGapTitles={[]}
        onFollowUpResearch={vi.fn()}
      />
    );
    expect(screen.getByTestId('plan-follow-up-hint')).not.toHaveTextContent('未覆盖环节');
    expect(screen.getByTestId('plan-follow-up-button')).toBeInTheDocument();
  });

  it('有 canFollowUpResearch 但未提供 onFollowUpResearch 回调时不渲染空壳补查按钮', () => {
    render(<AgentPlanCard messageId="msg-1" plan={gapPlan} canFollowUpResearch={true} />);
    fireEvent.click(screen.getByTestId('plan-capsule'));
    expect(screen.queryByTestId('plan-follow-up-button')).not.toBeInTheDocument();
  });

  it('恰有 2 个缺口标题时不显示「等 N 个环节」后缀（边界 count === 2）', () => {
    render(
      <AgentPlanCard
        messageId="msg-1"
        plan={gapPlan}
        canFollowUpResearch={true}
        followUpGapTitles={['缺口一', '缺口二']}
        onFollowUpResearch={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId('plan-capsule'));
    const hint = screen.getByTestId('plan-follow-up-hint');
    expect(hint).toHaveTextContent('未覆盖环节：缺口一、缺口二');
    expect(hint).not.toHaveTextContent('等 2 个环节');
  });
});

describe('AgentPlanCard 移动端底部抽屉补查入口（390px 移动端，ADR-0104）', () => {
  const gapPlanMobile: AgentPlan = {
    id: 'p-mob',
    title: '移动端深度调研',
    steps: [
      { id: 's1', title: '背景检索', status: 'completed' },
      { id: 's2', title: '交叉验证趋势核对', status: 'skipped', summary: '信息已充分，本阶段未执行检索' },
      { id: 's3', title: '输出报告', status: 'completed' },
    ],
  };

  beforeEach(() => {
    isMobileMock.value = true;
    useChatStore.getState().reset();
  });

  it('移动端点击胶囊打开底部抽屉，抽屉内渲染补查按钮（热区 ≥44px），点击后先关闭抽屉再触发补查回调', () => {
    const onFollowUp = vi.fn();
    render(
      <AgentPlanCard
        messageId="msg-mob-1"
        plan={gapPlanMobile}
        isStreaming={false}
        canFollowUpResearch={true}
        followUpGapTitles={['交叉验证趋势核对']}
        followUpTargetNotice="将更新右侧工作台原报告"
        onFollowUpResearch={onFollowUp}
      />
    );
    // 点击胶囊在移动端打开抽屉，不内联展开 plan-step-list
    fireEvent.click(screen.getByTestId('plan-capsule'));
    expect(screen.getByTestId('plan-mobile-drawer')).toBeInTheDocument();

    const btn = screen.getByTestId('plan-follow-up-button');
    expect(btn.className).toContain('min-h-[44px]');
    expect(screen.getByTestId('plan-follow-up-hint')).toHaveTextContent('交叉验证趋势核对');

    fireEvent.click(btn);
    expect(onFollowUp).toHaveBeenCalledWith('msg-mob-1');
    // 抽屉在点击后关闭
    expect(screen.queryByTestId('plan-mobile-drawer')).not.toBeInTheDocument();
  });
});
