import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MessageItem } from './message-item';
import type { Message } from '@/stores/chat-store';
import { useChatStore } from '@/stores/chat-store';
import { useSettingsStore } from '@/stores/settings-store';
import { verifyAnswerClaimGrounding } from '@/lib/chat/claim-grounding';
import type { CitationAnchor } from '@repo/shared';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const MOCK_CITATION: CitationAnchor = {
  knowledgeBaseId: 'kb-test-1',
  documentId: 'doc-100',
  documentName: '珀金协议规范',
  documentVersion: 1,
  pageNumber: 2,
  headingPath: '2.1 熔断条件',
  chunkIndex: 0,
  snippet: '连续失败 3 次触发熔断。',
};

describe('MessageItem Markdown 渲染', () => {
  it('行内代码（如工具名 `web_fetch`）渲染为行内 code 标签，不展示代码块的复制按钮与语言标', () => {
    const message: Message = {
      id: 'msg-1',
      role: 'assistant',
      content: '可调用的工具有：`web_fetch` 与 `image_generate`。',
      isStreaming: false,
    };

    render(<MessageItem message={message} />);

    // 行内代码应正常以 code 标签呈现
    const inlineCodes = screen.getAllByText(/web_fetch|image_generate/);
    expect(inlineCodes).toHaveLength(2);
    expect(inlineCodes[0].tagName.toLowerCase()).toBe('code');
    expect(inlineCodes[1].tagName.toLowerCase()).toBe('code');

    // 行内代码不应渲染独立代码块语言标识（如 text）
    expect(screen.queryByText('text')).not.toBeInTheDocument();
  });

  it('多行围栏代码块正常渲染为带复制按钮的 CodeBlock', () => {
    const message: Message = {
      id: 'msg-2',
      role: 'assistant',
      content: '```js\nconsole.log("hello");\n```',
      isStreaming: false,
    };

    render(<MessageItem message={message} />);

    // 块级代码应渲染出语言标识与一键复制按钮
    expect(screen.getByText('js')).toBeInTheDocument();
    expect(screen.getByText('console.log("hello");')).toBeInTheDocument();
    expect(screen.getByText('复制')).toBeInTheDocument();
  });
});

describe('MessageItem 引用角标与来源', () => {
  it('知识库问题命中检索后：回答正文含 [^1] 样式引用编号，气泡元信息行展示来源计数 (QA-004)', () => {
    const message: Message = {
      id: 'msg-rag-1',
      role: 'assistant',
      content: '根据珀金协议 [^1] 的规定，连续失败 3 次将触发熔断 [^2]。',
      isStreaming: false,
      citations: {
        1: MOCK_CITATION,
        2: {
          ...MOCK_CITATION,
          documentId: 'doc-2',
          documentName: '熔断补充规范',
          documentVersion: 2,
          chunkIndex: 1,
        },
      },
      toolCalls: [
        {
          id: 'call-1',
          name: 'knowledge_search',
          args: { query: '连败熔断触发条件' },
          status: 'success',
          resultSummary: '命中 2 条切片',
        },
      ],
    };

    render(<MessageItem message={message} />);

    // 1. 正文中存在 [^1] 和 [^2] 的引用徽标按钮
    const cite1 = screen.getByTestId('citation-badge-1');
    const cite2 = screen.getByTestId('citation-badge-2');
    expect(cite1).toBeInTheDocument();
    expect(cite2).toBeInTheDocument();
    expect(cite1).toHaveTextContent('[^1]');
    expect(cite2).toHaveTextContent('[^2]');

    // 2. 气泡元信息行展示实际引用的有效文档数与引用数（QA-004 / 工单 10）
    const metaRow = screen.getByTestId('retrieval-source-meta');
    expect(metaRow).toBeInTheDocument();
    expect(metaRow).toHaveTextContent('已参考知识库来源 · 实际引用 2 篇文档（2 处引用）');
  });

  it('点击引用角标或参考来源折叠卡片触发 onOpenCitation 回调 (TC01/TC04 / ADR-0025)', async () => {
    const onOpenCitation = vi.fn();

    const message: Message = {
      id: 'msg-cite-test',
      role: 'assistant',
      content: '根据珀金协议 [^1] 规定，满足条件将熔断。',
      isStreaming: false,
      citations: {
        1: MOCK_CITATION,
      },
    };

    render(<MessageItem message={message} onOpenCitation={onOpenCitation} />);

    // 1. 验证底部渲染参考来源卡片 (CitationReferenceCard，首层展示实际引用文档数及版本)
    const refCard = screen.getByTestId('citation-reference-card');
    expect(refCard).toBeInTheDocument();
    expect(refCard).toHaveTextContent('实际引用 1 篇文档');
    expect(refCard).toHaveTextContent('1 处引用');
    expect(refCard).toHaveTextContent(`《${MOCK_CITATION.documentName}》(v${MOCK_CITATION.documentVersion})`);

    // 2. 展开参考来源列表
    const toggleBtn = screen.getByTestId('citation-reference-card-toggle');
    fireEvent.click(toggleBtn);
    const itemBtn = screen.getByTestId('citation-ref-item-1');
    expect(itemBtn).toHaveTextContent(MOCK_CITATION.documentName);

    // 3. 点击折叠列表中的条目，触发 onOpenCitation
    fireEvent.click(itemBtn);
    expect(onOpenCitation).toHaveBeenCalledWith(MOCK_CITATION);

    // 4. 点击正文行内角标 [^1]，同样直接触发 onOpenCitation (TC01)
    onOpenCitation.mockClear();
    const citeBadge = screen.getByTestId('citation-badge-1');
    fireEvent.click(citeBadge);
    expect(onOpenCitation).toHaveBeenCalledWith(MOCK_CITATION);
  });

  it('user-event 真实 pointer 点击行内角标直接打开全文抽屉且不弹 Popover (ADR-0025)', async () => {
    const user = userEvent.setup();
    const onOpenCitation = vi.fn();

    const message: Message = {
      id: 'msg-cite-pointer',
      role: 'assistant',
      content: '根据珀金协议 [^1] 规定，满足条件将熔断。',
      isStreaming: false,
      citations: {
        1: MOCK_CITATION,
      },
    };

    render(<MessageItem message={message} onOpenCitation={onOpenCitation} />);

    const badge = screen.getByTestId('citation-badge-1');
    await user.click(badge);

    expect(onOpenCitation).toHaveBeenCalledWith(MOCK_CITATION);
    // 有全文抽屉回调时不得再依赖旧 Popover 交互
    expect(badge).not.toHaveAttribute('aria-haspopup');
    expect(screen.queryByText('引用来源 [^1]')).not.toBeInTheDocument();
  });

  it('提供 onOpenCitation 但引用无锚点时仍弹出 Popover 并提示未匹配物理切片锚点 (Spec P-X1)', async () => {
    const user = userEvent.setup();
    const onOpenCitation = vi.fn();

    const message: Message = {
      id: 'msg-cite-no-anchor',
      role: 'assistant',
      content: '根据珀金协议 [^1] 规定，满足条件将熔断。',
      isStreaming: false,
    };

    render(<MessageItem message={message} onOpenCitation={onOpenCitation} />);

    // 无锚点时角标仍是 Popover 触发器，而非直达全文抽屉的裸按钮
    const badge = screen.getByTestId('citation-badge-1');
    expect(badge).toHaveAttribute('aria-haspopup', 'dialog');

    await user.click(badge);

    expect(await screen.findByText('引用来源 [^1]')).toBeInTheDocument();
    expect(screen.getByText(/该条引用未匹配到物理切片锚点/)).toBeInTheDocument();
    expect(onOpenCitation).not.toHaveBeenCalled();
  });

  it('未提供 onOpenCitation 时点击行内角标仍展示 Popover 来源详情', async () => {
    const user = userEvent.setup();

    const message: Message = {
      id: 'msg-cite-popover',
      role: 'assistant',
      content: '根据珀金协议 [^1] 规定，满足条件将熔断。',
      isStreaming: false,
      citations: {
        1: MOCK_CITATION,
      },
    };

    render(<MessageItem message={message} />);

    await user.click(screen.getByTestId('citation-badge-1'));

    expect(await screen.findByText('引用来源 [^1]')).toBeInTheDocument();
    expect(screen.getByText('《珀金协议规范》')).toBeInTheDocument();
  });

  it('用户消息正确渲染角色标识、两级降级头像（无头像时兜底剪影）与气泡内容', () => {
    const message: Message = {
      id: 'msg-user-1',
      role: 'user',
      content: '调研一下各个厂商的 token plan 的套餐用量',
    };

    const { container } = render(<MessageItem message={message} />);

    // 1. 用户标识文本正常呈现
    expect(screen.getByText('用户')).toBeInTheDocument();

    // 2. 消息气泡正文正常呈现
    expect(screen.getByText('调研一下各个厂商的 token plan 的套餐用量')).toBeInTheDocument();

    // 3. 无 avatar 时展示浅雾蓝双色剪影兜底头像（38×38 rounded-[13px]）
    const userAvatar = screen.getByTestId('user-avatar');
    expect(userAvatar).toHaveAttribute('data-user-mode', 'fallback');
    const silhouetteSvg = container.querySelector('[data-testid="user-avatar"] svg[viewBox="0 0 24 24"]');
    expect(silhouetteSvg).toBeInTheDocument();
  });

  it('AI 头像在流式/等待首字节期间激活 .is-busy 流光环，收敛态自动移除；思考块支持 CSS Grid 可打断折叠', () => {
    const streamingMsg: Message = {
      id: 'msg-ai-busy',
      role: 'assistant',
      content: '',
      isStreaming: true,
    };
    const { rerender } = render(<MessageItem message={streamingMsg} />);
    expect(screen.getByTestId('ai-avatar')).toHaveClass('is-busy');
    expect(screen.getByTestId('thought-skeleton')).toBeInTheDocument();

    const settledMsg: Message = {
      id: 'msg-ai-busy',
      role: 'assistant',
      content: '已完成分析。',
      reasoningContent: '第一步：整理要点',
      reasoningDurationMs: 2000,
      isStreaming: false,
    };
    rerender(<MessageItem message={settledMsg} />);
    expect(screen.getByTestId('ai-avatar')).not.toHaveClass('is-busy');

    const thinkingBtn = screen.getByRole('button', { name: '展开思考过程' });
    expect(thinkingBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(thinkingBtn);
    expect(screen.getByRole('button', { name: '收起思考过程' })).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('运行时状态入口（ADR-0061 / 工单 03-04）', () => {
  it('任务不可用提示旁提供重新执行入口，点击后需确认可能产生新用量才调用 onRegenerate', () => {
    const message: Message = {
      id: 'msg-unavailable',
      role: 'assistant',
      content: '半截内容',
      isStreaming: false,
      runUnavailable: true,
    };
    const onRegenerate = vi.fn();

    render(<MessageItem message={message} onRegenerate={onRegenerate} />);

    expect(screen.getByText('原任务不可恢复')).toBeInTheDocument();
    expect(screen.getByText('回答未完成')).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: '重新生成' });
    expect(retry).toBeInTheDocument();
    fireEvent.click(retry);
    expect(onRegenerate).not.toHaveBeenCalled();

    const confirmBtn = screen.getByRole('button', { name: '确认重新生成' });
    fireEvent.click(confirmBtn);
    expect(onRegenerate).toHaveBeenCalledWith('msg-unavailable');
  });

  it('重连放弃后提供重新连接与停止入口', () => {
    const message: Message = {
      id: 'msg-reconnect-failed',
      role: 'assistant',
      content: '半截内容',
      isStreaming: false,
      runId: 'run-reconnect',
      runPending: true,
      runReconnectFailed: true,
      failed: true,
    };

    render(<MessageItem message={message} />);

    expect(screen.getByText('连接中断，任务可能仍在后台执行')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新连接' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument();
  });

  it('流式重连期间显示正在重新连接文案', () => {
    const message: Message = {
      id: 'msg-reconnecting',
      role: 'assistant',
      content: '半截内容',
      isStreaming: true,
      runId: 'run-reconnecting',
      runPending: true,
      reconnectingAttempt: 2,
    };

    render(<MessageItem message={message} />);

    // 文案必须在流式期间可见（P-W01：不得挪回非流式分支）
    expect(screen.getByText('正在重新连接（第 2 次）…')).toBeInTheDocument();
  });

  it('重连文案不依赖重连放弃态', () => {
    const message: Message = {
      id: 'msg-reconnecting-active',
      role: 'assistant',
      content: '半截内容',
      isStreaming: true,
      runId: 'run-reconnecting-active',
      runPending: true,
      runReconnectFailed: false,
      reconnectingAttempt: 3,
    };

    render(<MessageItem message={message} />);

    // runReconnectFailed 为 false 时仍应显示，证明文案绑定 reconnectingAttempt 而非放弃态
    expect(message.isStreaming).toBe(true);
    expect(message.runReconnectFailed).toBe(false);
    expect(screen.getByText('正在重新连接（第 3 次）…')).toBeInTheDocument();
  });

  it('无 reconnectingAttempt 时不显示重连文案', () => {
    const message: Message = {
      id: 'msg-streaming-normal',
      role: 'assistant',
      content: '正常流式内容',
      isStreaming: true,
      runId: 'run-streaming-normal',
    };

    render(<MessageItem message={message} />);

    expect(screen.queryByText(/正在重新连接（第/)).not.toBeInTheDocument();
  });
});


describe('审批卡片与运行态入口（ADR-0041 / ADR-0061）', () => {
  it('审批卡片显示且凭证随消息保留', () => {
    const approval = {
      callId: 'c1',
      toolName: 'wh_notify',
      host: 'hooks.example.com',
      params: { message: '你好' },
      token: 'tok-123',
      expiresAt: Date.now() + 60_000,
      status: 'pending' as const,
    };
    const message: Message = {
      id: 'msg-approval',
      role: 'assistant',
      content: '',
      isStreaming: false,
      approval,
    };

    render(<MessageItem message={message} />);

    expect(screen.getAllByTestId('approval-card')).toHaveLength(1);
    expect(screen.getByText('wh_notify')).toBeInTheDocument();
    expect(message.approval?.token).toHaveLength('tok-123'.length);
  });

  it('过滤同 callId 的冗余占位工具条，保留前置其他工具过程条，并复制飞书审批正文', () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const message: Message = {
      id: 'msg-feishu-closure',
      role: 'assistant',
      content: '',
      isStreaming: false,
      toolCalls: [
        {
          id: 'call-search',
          name: 'web_search',
          argsSummary: '{"q":"大闹天宫"}',
          status: 'success',
          resultSummary: '找到 3 条来源',
          durationMs: 300,
        },
        {
          id: 'call-feishu',
          name: 'wh_feishu_bot',
          displayName: '飞书群机器人',
          argsSummary: '{}',
          status: 'success',
          resultSummary: '等待用户确认',
        },
      ],
      approval: {
        callId: 'call-feishu',
        toolName: 'wh_feishu_bot',
        toolDisplayName: '飞书群机器人',
        host: 'open.feishu.cn',
        params: { msg_type: 'text', content: JSON.stringify({ text: '已整理摘要正文' }) },
        token: 'tok-feishu',
        expiresAt: Date.now() + 60_000,
        status: 'confirmed',
        execution: {
          state: 'succeeded',
          summary: '调用成功 (HTTP 200)',
          durationMs: 400,
          completedAt: Date.now(),
          sentText: '已整理摘要正文',
        },
      },
    };

    render(<MessageItem message={message} />);

    // 同 callId 的 wh_feishu_bot 占位条被过滤，过程条仅统计前置 web_search
    const trace = screen.getByTestId('agent-trace');
    expect(trace.textContent).toContain('检索 1 次');
    expect(trace.textContent).not.toContain('外部工具');

    // 若消息仅有同 callId 的工具调用而无前置其他工具，过程条完全隐藏
    render(
      <MessageItem
        message={{
          ...message,
          id: 'msg-feishu-single',
          toolCalls: [message.toolCalls![1]],
        }}
      />
    );
    expect(screen.getAllByTestId('agent-trace')).toHaveLength(1);

    // 复制纯审批回执气泡时复制实际发送的飞书正文，而不是空字符串
    fireEvent.click(screen.getAllByRole('button', { name: '复制消息内容' })[0]);
    expect(writeText).toHaveBeenCalledWith('已整理摘要正文');

    // 若同 callId 被过滤后可见工具数为 0、但仍有 agentNotes 旁白，过程卡片仍保留渲染
    render(
      <MessageItem
        message={{
          ...message,
          id: 'msg-feishu-notes-only',
          toolCalls: [message.toolCalls![1]],
          agentNotes: [{ beforeCallIndex: 0, text: '正在准备飞书推送摘要…' }],
        }}
      />
    );
    expect(screen.getAllByTestId('agent-trace')).toHaveLength(2);

    // 点击已确认审批卡的重发入口应按 toolDisplayName 写入 store.pendingDraft
    render(
      <MessageItem
        message={{
          ...message,
          id: 'msg-feishu-confirmed-resend',
          approval: {
            callId: 'call-gen-1',
            toolName: 'wh_notify',
            toolDisplayName: '告警机器人',
            host: 'hooks.example.com',
            params: { msg: 'hi' },
            token: 'tok-g',
            expiresAt: Date.now() + 60_000,
            status: 'confirmed',
          },
        }}
      />
    );
    const resendBtns = screen.getAllByTestId('approval-edit-resend');
    fireEvent.click(resendBtns[resendBtns.length - 1]);
    expect(useChatStore.getState().pendingDraft?.text).toContain('告警机器人');
  });
});

describe('模型品牌头像对齐回归（fix-1）', () => {
  it('Agent 模式下即使 chatStore 仍为默认 xunfei，无显式 provider 的助手消息头像也应显示 DeepSeek', () => {
    const prevProvider = useChatStore.getState().provider;
    const prevModel = useChatStore.getState().model;
    const prevAgent = useSettingsStore.getState().agentModeEnabled;

    try {
      useSettingsStore.setState({ agentModeEnabled: true });
      useChatStore.setState({ provider: 'xunfei', model: undefined });

      const message: Message = {
        id: 'msg-agent-legacy',
        role: 'assistant',
        content: '已完成深度报告。',
        isStreaming: false,
      };

      render(<MessageItem message={message} />);

      const avatar = screen.getByTestId('ai-avatar');
      const brandEl = avatar.querySelector('[data-lobe-id], [data-model-brand-fallback]');
      expect(brandEl).toHaveAttribute('data-lobe-id', 'deepseek');
      expect(avatar).toHaveAttribute('aria-label', 'DeepSeek Flash');
    } finally {
      useChatStore.setState({ provider: prevProvider, model: prevModel });
      useSettingsStore.setState({ agentModeEnabled: prevAgent });
    }
  });

  it('单聊切换当前模型后，已记录产出模型的历史消息保持原品牌头像不漂移', () => {
    const prevProvider = useChatStore.getState().provider;
    const prevModel = useChatStore.getState().model;
    const prevAgent = useSettingsStore.getState().agentModeEnabled;

    try {
      useSettingsStore.setState({ agentModeEnabled: false });
      useChatStore.setState({ provider: 'xunfei', model: 'lite' });

      const deepseekMsg: Message = {
        id: 'msg-ds-saved',
        role: 'assistant',
        content: '这是 DeepSeek 生成的历史回复。',
        isStreaming: false,
        provider: 'deepseek',
        model: 'deepseek-flash',
      } as Message & { provider?: string; model?: string };

      render(<MessageItem message={deepseekMsg} />);

      const avatar = screen.getByTestId('ai-avatar');
      const brandEl = avatar.querySelector('[data-lobe-id], [data-model-brand-fallback]');
      expect(brandEl).toHaveAttribute('data-lobe-id', 'deepseek');
      expect(avatar).toHaveAttribute('aria-label', 'DeepSeek Flash');
    } finally {
      useChatStore.setState({ provider: prevProvider, model: prevModel });
      useSettingsStore.setState({ agentModeEnabled: prevAgent });
    }
  });

  it('助手消息展示「推到飞书」按钮并响应点击回调（用户消息不显示）', () => {
    const onPush = vi.fn();
    render(
      <MessageItem
        message={{
          id: 'msg-ai-push',
          role: 'assistant',
          content: '可推送的成品方案。',
          isStreaming: false,
        }}
        onPushToFeishu={onPush}
      />
    );

    const pushBtn = screen.getByTestId('message-push-feishu-btn');
    fireEvent.click(pushBtn);
    expect(onPush).toHaveBeenCalledTimes(1);

    // 用户消息不显示推到飞书按钮
    const userView = render(
      <MessageItem
        message={{ id: 'msg-u-push', role: 'user', content: '用户提问' }}
        onPushToFeishu={onPush}
      />
    );
    expect(userView.container.querySelector('[data-testid="message-push-feishu-btn"]')).toBeNull();
    userView.unmount();

    // 空白内容助手消息不显示推到飞书按钮
    const blankAiView = render(
      <MessageItem
        message={{ id: 'msg-ai-blank', role: 'assistant', content: '   ', isStreaming: false }}
        onPushToFeishu={onPush}
      />
    );
    expect(blankAiView.container.querySelector('[data-testid="message-push-feishu-btn"]')).toBeNull();
  });
});

describe('AgentTrace 撰写报告状态结构化推导 (ADR-0103)', () => {
  const basePlan = {
    id: 'p-compose',
    title: '深度调研计划',
    steps: [
      { id: 's1', title: '检索背景', status: 'completed' as const },
      { id: 's2', title: '交叉验证', status: 'completed' as const },
      { id: 's3', title: '撰写调研报告', status: 'running' as const },
    ],
  };

  it('末步 running 且前序均已完成/跳过时显示「正在撰写报告…」', () => {
    render(
      <MessageItem
        message={{
          id: 'm-compose-1',
          role: 'assistant',
          content: '',
          isStreaming: true,
          toolCalls: [{ id: 'c1', name: 'web_search', argsSummary: '', status: 'success', summary: '已搜索' }],
          plan: {
            ...basePlan,
            steps: [
              { id: 's1', title: '检索背景', status: 'completed' },
              { id: 's2', title: '交叉验证', status: 'skipped' },
              { id: 's3', title: '撰写调研报告', status: 'running' },
            ],
          },
        }}
      />
    );
    expect(screen.getByText('正在撰写报告…')).toBeInTheDocument();
    expect(screen.queryByText('正在思考下一步…')).not.toBeInTheDocument();
  });

  it('中间检索阶段仍为 running 且正文为空时仍显示「正在思考下一步…」（反态）', () => {
    render(
      <MessageItem
        message={{
          id: 'm-compose-2',
          role: 'assistant',
          content: '',
          isStreaming: true,
          toolCalls: [{ id: 'c1', name: 'web_search', argsSummary: '', status: 'success', summary: '已搜索' }],
          plan: {
            ...basePlan,
            steps: [
              { id: 's1', title: '检索背景', status: 'completed' },
              { id: 's2', title: '交叉验证', status: 'running' },
              { id: 's3', title: '撰写调研报告', status: 'pending' },
            ],
          },
        }}
      />
    );
    expect(screen.getByText('正在思考下一步…')).toBeInTheDocument();
    expect(screen.queryByText('正在撰写报告…')).not.toBeInTheDocument();
  });

  it('正文已开始流式输出且无运行中工具时显示「正在撰写报告…」（普通 Agent 无计划同样生效）', () => {
    render(
      <MessageItem
        message={{
          id: 'm-compose-3',
          role: 'assistant',
          content: '# 调研报告\n正在生成正文…',
          isStreaming: true,
          toolCalls: [{ id: 'c1', name: 'web_search', argsSummary: '', status: 'success', summary: '已搜索' }],
        }}
      />
    );
    expect(screen.getByText('正在撰写报告…')).toBeInTheDocument();
  });

  it('末步 running 但有工具正在执行时优先显示工具动作（反态）', () => {
    render(
      <MessageItem
        message={{
          id: 'm-compose-4',
          role: 'assistant',
          content: '',
          isStreaming: true,
          toolCalls: [{ id: 'c1', name: 'web_search', argsSummary: '', status: 'running', summary: '' }],
          plan: basePlan,
        }}
      />
    );
    expect(screen.getByText('正在联网搜索…')).toBeInTheDocument();
  });
});

describe('AgentTrace isComposingReport 非流式与空计划边界 (ADR-0103)', () => {
  it('非流式（isStreaming=false）时即便末步 running 或正文非空也不显示「正在撰写报告…」', () => {
    render(
      <MessageItem
        message={{
          id: 'm-nc-1',
          role: 'assistant',
          content: '部分报告内容',
          isStreaming: false,
          toolCalls: [{ id: 'c1', name: 'web_search', argsSummary: '', status: 'success', summary: '已搜索' }],
          plan: {
            id: 'p1',
            title: 't',
            steps: [
              { id: 's1', title: '检索', status: 'completed' },
              { id: 's2', title: '输出', status: 'running' },
            ],
          },
        }}
      />
    );
    expect(screen.queryByText('正在撰写报告…')).not.toBeInTheDocument();
    expect(screen.getByText(/检索 1 次/)).toBeInTheDocument();
  });

  it('无计划且正文为空、仅有已完成工具记录时显示「正在思考下一步…」（非撰写态）', () => {
    render(
      <MessageItem
        message={{
          id: 'm-nc-2',
          role: 'assistant',
          content: '',
          isStreaming: true,
          toolCalls: [{ id: 'c1', name: 'web_search', argsSummary: '', status: 'success', summary: '已搜索' }],
        }}
      />
    );
    expect(screen.getByText('正在思考下一步…')).toBeInTheDocument();
    expect(screen.queryByText('正在撰写报告…')).not.toBeInTheDocument();
  });

  it('计划 steps 为空数组且正文为空时不进入撰写态', () => {
    render(
      <MessageItem
        message={{
          id: 'm-nc-3',
          role: 'assistant',
          content: '',
          isStreaming: true,
          toolCalls: [{ id: 'c1', name: 'web_search', argsSummary: '', status: 'success', summary: '已搜索' }],
          plan: { id: 'p-empty', title: '空计划', steps: [] },
        }}
      />
    );
    expect(screen.getByText('正在思考下一步…')).toBeInTheDocument();
  });
});

describe('MessageItem 增量补查入口与撰写态信号（ADR-0104）', () => {
  it('末条有证据缺口报告在 Agent 模式下显示补查入口并调用 store.startResearchFollowUp；非末条或无缺口不显示', async () => {
    const startFollowUp = vi.fn(async () => 'sent' as const);
    useSettingsStore.getState().setAgentMode(true);
    const gapMsg: Message = {
      id: 'asst-last-gap',
      role: 'assistant',
      content: '报告已生成，但部分检索被跳过。',
      isStreaming: false,
      plan: {
        id: 'p-gap',
        title: '深度调研',
        steps: [
          { id: 's1', title: '行业背景检索', status: 'completed' },
          { id: 's2', title: '交叉验证趋势', status: 'skipped', summary: '信息已充分，本阶段未执行检索' },
          { id: 's3', title: '撰写报告', status: 'completed' },
        ],
      },
    };
    useChatStore.setState({
      messages: [{ id: 'u1', role: 'user', content: '调研行业' }, gapMsg],
      artifacts: [],
      isLoading: false,
      startResearchFollowUp: startFollowUp,
    });

    render(<MessageItem message={gapMsg} />);
    fireEvent.click(screen.getByTestId('plan-capsule'));
    const btn = screen.getByTestId('plan-follow-up-button');
    expect(btn).toHaveTextContent('补充未完成的检索并更新报告');
    fireEvent.click(btn);
    expect(startFollowUp).toHaveBeenCalledWith('asst-last-gap');

    // 会话继续追加新对话后，原报告变成非最后一条：已展开的卡片上补查按钮响应式消失
    act(() => {
      useChatStore.setState({
        messages: [
          ...useChatStore.getState().messages,
          { id: 'u2', role: 'user', content: '继续聊别的' },
          { id: 'asst-new', role: 'assistant', content: '新回答' },
        ],
      });
    });
    expect(screen.queryByTestId('plan-follow-up-button')).not.toBeInTheDocument();

    // 单独渲染非末条缺口消息同样不显示
    render(<MessageItem message={gapMsg} />);
    expect(screen.queryByTestId('plan-follow-up-button')).not.toBeInTheDocument();
  });

  it('补查无计划模式下收到固定撰写旁白且无运行中工具时，流式过程条显示「正在撰写报告…」而非「正在思考下一步…」', () => {
    render(
      <MessageItem
        message={{
          id: 'asst-followup',
          role: 'assistant',
          content: '',
          isStreaming: true,
          toolCalls: [
            { id: 'c1', name: 'web_search', argsSummary: '', status: 'success', resultSummary: '已搜索' },
          ],
          agentNotes: [{ beforeCallIndex: 1, text: '补查检索完成，正在撰写更新后的报告' }],
        }}
      />
    );
    expect(screen.getByText('正在撰写报告…')).toBeInTheDocument();
    expect(screen.queryByText('正在思考下一步…')).not.toBeInTheDocument();
  });
});

describe('MessageItem 补查入口非 Agent 反态（ADR-0104）', () => {
  it('当会话未开 Agent 开关且未绑定深度调研能力包时，即便消息带缺口 plan 也不显示补查按钮', () => {
    useSettingsStore.getState().setAgentMode(false);
    const gapMsg: Message = {
      id: 'asst-non-agent',
      role: 'assistant',
      content: '普通消息',
      isStreaming: false,
      plan: {
        id: 'p1',
        title: 'p',
        steps: [
          { id: 's1', title: '步骤1', status: 'skipped', summary: '用户中途中止执行' },
          { id: 's2', title: '步骤2', status: 'completed' },
        ],
      },
    };
    act(() => {
      useChatStore.setState({
        messages: [{ id: 'u1', role: 'user', content: 'hi' }, gapMsg],
        isLoading: false,
        activeCapabilityPackKey: null,
      });
    });
    render(<MessageItem message={gapMsg} />);
    fireEvent.click(screen.getByTestId('plan-capsule'));
    expect(screen.queryByTestId('plan-follow-up-button')).not.toBeInTheDocument();
    useSettingsStore.getState().setAgentMode(true);
  });
});

describe('普通回答交付终态与重新生成用量确认（工单 02）', () => {
  it('deliveryState=incomplete 保留已收正文并显示「回答未完成」', () => {
    render(
      <MessageItem
        message={{
          id: 'msg-incomplete',
          role: 'assistant',
          content: '已收到的前半段正文',
          isStreaming: false,
          deliveryState: 'incomplete',
        }}
      />
    );

    expect(screen.getByText('已收到的前半段正文')).toBeInTheDocument();
    expect(screen.getByText('回答未完成')).toBeInTheDocument();
  });

  it('deliveryState=stop_requested 明确提示后台可能仍在继续且费用以实际用量为准', () => {
    render(
      <MessageItem
        message={{
          id: 'msg-stop-req',
          role: 'assistant',
          content: '部分内容',
          isStreaming: false,
          stopped: true,
          deliveryState: 'stop_requested',
        }}
      />
    );

    expect(
      screen.getByText('已请求停止 · 后台可能仍在继续，费用以实际用量为准')
    ).toBeInTheDocument();
  });

  it('deliveryState=stopped 显示「已停止」', () => {
    render(
      <MessageItem
        message={{
          id: 'msg-stopped-confirmed',
          role: 'assistant',
          content: '部分内容',
          isStreaming: false,
          stopped: true,
          deliveryState: 'stopped',
        }}
      />
    );

    expect(screen.getByText('已停止')).toBeInTheDocument();
    expect(
      screen.queryByText(/后台可能仍在继续/)
    ).not.toBeInTheDocument();
  });

  it('点击「重新生成回答」先弹出用量确认提示，取消不触发，确认后才调用 onRegenerate', () => {
    const onRegenerate = vi.fn();
    render(
      <MessageItem
        message={{
          id: 'msg-regen-confirm',
          role: 'assistant',
          content: '已完成的历史回答',
          isStreaming: false,
          deliveryState: 'complete',
        }}
        onRegenerate={onRegenerate}
      />
    );

    const regenBtn = screen.getByRole('button', { name: '重新生成回答' });
    fireEvent.click(regenBtn);

    expect(onRegenerate).not.toHaveBeenCalled();
    expect(screen.getByText(/可能产生新的用量费用/)).toBeInTheDocument();

    const cancelBtn = screen.getByRole('button', { name: '取消' });
    expect(cancelBtn).toHaveClass('min-h-[44px]');
    fireEvent.click(cancelBtn);
    expect(onRegenerate).not.toHaveBeenCalled();
    expect(screen.queryByText(/可能产生新的用量费用/)).not.toBeInTheDocument();

    fireEvent.click(regenBtn);
    const confirmBtn = screen.getByRole('button', { name: '确认重新生成' });
    expect(confirmBtn).toHaveClass('min-h-[44px]');
    fireEvent.click(confirmBtn);
    expect(onRegenerate).toHaveBeenCalledTimes(1);
    expect(onRegenerate).toHaveBeenCalledWith('msg-regen-confirm');
  });
});

describe('MessageItem 工单 17：首层检索状态条、独立检索用量与 memory_search 排除', () => {
  it('仅调用 memory_search 时不显示知识库检索来源元信息行', () => {
    render(
      <MessageItem
        message={{
          id: 'msg-memory-only',
          role: 'assistant',
          content: '根据您的历史偏好回答。',
          isStreaming: false,
          toolCalls: [
            {
              id: 'call-mem-1',
              name: 'memory_search',
              args: { query: '偏好' },
              status: 'success',
              resultSummary: '命中 1 条记忆',
            },
          ],
        }}
      />
    );

    expect(screen.queryByTestId('retrieval-source-meta')).not.toBeInTheDocument();
  });

  it('普通单聊无 toolCalls 也能渲染 retrieval-source-meta、状态条（含失败库与 FAQ 单列）及独立免生成用量', () => {
    render(
      <MessageItem
        message={{
          id: 'msg-ordinary-ret',
          role: 'assistant',
          content: '基于规范 [^1] 解答。',
          isStreaming: false,
          deliveryState: 'complete',
          citations: {
            1: MOCK_CITATION,
          },
          retrievalResult: {
            type: 'retrieval_result',
            scopeMode: 'explicit',
            requestedKnowledgeBaseIds: ['kb-1', 'kb-2'],
            actualKnowledgeBases: [
              { id: 'kb-1', name: '财务库', source: 'explicit' },
              { id: 'kb-2', name: '人事库', source: 'explicit' },
            ],
            overallStatus: 'partial_failed',
            statusLabel: '部分知识库检索失败',
            perKnowledgeBase: [
              {
                knowledgeBaseId: 'kb-2',
                knowledgeBaseName: '人事库',
                status: 'all_failed',
                errorReason: '检索超时',
                degradationReasons: [],
                relaxedInferredFilter: false,
                denseCandidateCount: 0,
                lexicalCandidateCount: 0,
                returnedChunkCount: 0,
                eligibleFaqs: [],
                skippedFaqs: [],
                durationMs: 30,
              },
            ],
            adoptedFaqs: [
              {
                faqId: 'faq-1',
                knowledgeBaseId: 'kb-1',
                question: '住宿标准？',
                similarity: 0.95,
                adopted: true,
              },
            ],
            retrievalUsage: {
              embeddingCalls: 2,
              rerankCalls: 1,
              queriedKnowledgeBaseCount: 2,
              durationMs: 88,
              generationBilled: false,
            },
          },
        }}
      />
    );

    expect(screen.getByTestId('retrieval-source-meta')).toHaveTextContent(
      '已参考知识库来源 · 实际引用 1 篇文档（1 处引用）'
    );
    const summary = screen.getByTestId('retrieval-result-summary');
    expect(summary).toHaveAttribute('data-status', 'partial_failed');
    expect(summary).toHaveTextContent('部分知识库检索失败');
    expect(summary).toHaveTextContent('财务库、人事库');
    expect(summary).toHaveTextContent('未完成核实：人事库（检索超时）');
    expect(summary).toHaveTextContent('标准问答（不计入引用文档数）');
    expect(summary).toHaveTextContent('住宿标准？');

    const usageMeta = screen.getByTestId('retrieval-usage-meta');
    expect(usageMeta).toHaveTextContent('检索用量：查 2 个库');
    expect(usageMeta).toHaveTextContent('免生成直出 · 未计模型生成费');
  });

  it('核验未完成、无正文佐证、FAQ 通道故障、未决冲突与通用建议模式首层展示（工单 18/19）', () => {
    const { rerender } = render(
      <MessageItem
        message={{
          id: 'msg-verif-inc',
          role: 'assistant',
          content: '标准答复',
          isStreaming: false,
          retrievalResult: {
            type: 'retrieval_result',
            scopeMode: 'explicit',
            requestedKnowledgeBaseIds: ['kb-1'],
            actualKnowledgeBases: [{ id: 'kb-1', name: '财务库', source: 'explicit' }],
            overallStatus: 'partial_failed',
            statusLabel: '部分知识库检索失败',
            perKnowledgeBase: [],
            faqVerificationStatus: 'verification_incomplete',
            faqVerificationReason: '正文向量库超时',
            faqFailureReason: 'FAQ 向量超时',
          },
        }}
      />
    );
    expect(screen.getByText(/核验未完成/)).toBeInTheDocument();
    expect(screen.getByText(/正文向量库超时/)).toBeInTheDocument();
    expect(screen.getByText(/标准问答通道故障：FAQ 向量超时/)).toBeInTheDocument();
    expect(screen.queryByText(/已核验/)).not.toBeInTheDocument();

    rerender(
      <MessageItem
        message={{
          id: 'msg-no-doc',
          role: 'assistant',
          content: '标准答复',
          isStreaming: false,
          retrievalResult: {
            type: 'retrieval_result',
            scopeMode: 'explicit',
            requestedKnowledgeBaseIds: ['kb-1'],
            actualKnowledgeBases: [{ id: 'kb-1', name: '财务库', source: 'explicit' }],
            overallStatus: 'ok',
            statusLabel: '已完成检索',
            perKnowledgeBase: [],
            faqVerificationStatus: 'no_doc_corroboration',
          },
        }}
      />
    );
    expect(screen.getByText('本轮未找到文档正文佐证')).toBeInTheDocument();
    expect(screen.queryByText(/已核验/)).not.toBeInTheDocument();

    rerender(
      <MessageItem
        message={{
          id: 'msg-conflict',
          role: 'assistant',
          content: '已并列说明',
          isStreaming: false,
          retrievalResult: {
            type: 'retrieval_result',
            scopeMode: 'explicit',
            requestedKnowledgeBaseIds: ['kb-1'],
            actualKnowledgeBases: [{ id: 'kb-1', name: '财务库', source: 'explicit' }],
            overallStatus: 'ok',
            statusLabel: '已完成检索',
            perKnowledgeBase: [],
            conflictSummary: {
              status: 'unresolved',
              kind: 'faq_vs_doc',
              reason: '标准问答与最新文档金额不一致',
              candidates: [
                { sourceType: 'faq', label: '标准问答A', summary: '差旅 500 元' },
                { sourceType: 'document', label: '制度文档B', summary: '差旅 600 元' },
              ],
              followUpQuestions: ['请问是哪一年执行的标准？'],
            },
          },
        }}
      />
    );
    const conflict = screen.getByTestId('retrieval-conflict-notice');
    expect(conflict).toHaveTextContent('标准问答A');
    expect(conflict).toHaveTextContent('制度文档B');
    expect(conflict).toHaveTextContent('请问是哪一年执行的标准？');
    expect(conflict).toHaveTextContent('已暂停本问题自动直出，未修改或停用任何标准问答条目');

    rerender(
      <MessageItem
        message={{
          id: 'msg-generic',
          role: 'assistant',
          content: '通用建议内容',
          isStreaming: false,
          citations: { 1: MOCK_CITATION },
          retrievalResult: {
            type: 'retrieval_result',
            scopeMode: 'skipped',
            requestedKnowledgeBaseIds: [],
            actualKnowledgeBases: [],
            overallStatus: 'not_queried',
            statusLabel: '本轮未检索',
            perKnowledgeBase: [],
            genericAdviceOnly: true,
          },
        }}
      />
    );
    expect(screen.getByText('通用建议（未引用私有知识库）')).toBeInTheDocument();
    expect(screen.queryByTestId('citation-reference-card')).not.toBeInTheDocument();
  });

  it('点击提炼为 FAQ 时透传 sourceMessage，保存与取消不改变原消息状态及会话 knowledgeScope（工单 24）', async () => {
    const initialScope = { mode: 'explicit' as const, knowledgeBaseIds: ['kb-scope-1'] };
    useChatStore.setState({ knowledgeScope: initialScope });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/knowledge-bases') && !url.includes('/faqs')) {
        return new Response(
          JSON.stringify({ success: true, data: [{ id: 'kb-1', name: '财务知识库' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/chat/distill-faq')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              question: '2025 年差旅标准是多少？',
              answer: '500 元/天。',
              similarQuestions: [],
              isFallback: false,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ success: true, data: { id: 'faq-1' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const restrictedMsg: Message = {
      id: 'msg-restricted-distill',
      role: 'assistant',
      content: '2025 年差旅标准为 500 元/天。',
      isStreaming: false,
      deliveryState: 'stopped',
      stopped: true,
      evidenceGap: { partial: true, missingSummary: '缺少 2026 Q4 数据' },
      citations: { 1: MOCK_CITATION },
    };

    render(<MessageItem message={restrictedMsg} />);

    // 未主动打开时不预请求提炼或知识库接口
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('distill-faq-btn'));

    expect(await screen.findByTestId('draft-incomplete-warning')).toBeInTheDocument();
    expect(screen.getByTestId('draft-partial-evidence-warning')).toBeInTheDocument();
    expect(screen.getByTestId('draft-review-summary')).toHaveTextContent('msg-restricted-distill');

    // 取消后原消息状态与会话范围均未变化，且未调用写入接口
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(restrictedMsg.deliveryState).toBe('stopped');
    expect(useChatStore.getState().knowledgeScope).toEqual(initialScope);
    expect(fetchSpy.mock.calls.some((call) => String(call[0]).includes('/faqs'))).toBe(false);

    fetchSpy.mockRestore();
  });

  it('工单 25: 多次独立保存后在原消息下方各自挂载 DepositResultPanel', async () => {
    let saveCount = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/knowledge-bases') {
        return new Response(
          JSON.stringify({ success: true, data: [{ id: 'kb-1', name: '财务库' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/chat/distill-faq') {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              question: '退款期限是多少？',
              answer: '7 天内可退款。',
              similarQuestions: [],
              isFallback: false,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/faqs')) {
        saveCount += 1;
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              faq: { id: `faq-${saveCount}` },
              depositIntent: {
                id: `int-${saveCount}`,
                knowledgeBaseId: 'kb-1',
                targetFaqId: `faq-${saveCount}`,
                status: 'saved',
                verificationStatus: 'pending_verification',
              },
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/verify')) {
        const match = url.match(/deposits\/([^/]+)\/verify/);
        const intentId = match?.[1] ?? 'int-1';
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              intentId,
              knowledgeBaseId: 'kb-1',
              assetKind: 'faq',
              status: 'saved',
              revoked: false,
              verificationStatus: 'verified',
              verificationLabel: '已可检索',
              reasonCode: 'verified',
              reason: `核验通过 ${intentId}`,
              queryUsed: '退款期限是多少？',
              verificationDurationMs: 12,
              discardedStale: false,
              targetFaqId: 'faq-1',
              targetDocumentId: null,
              targetUrl: `/knowledge?kbId=kb-1&tab=faqs&faqId=faq-1&fromChat=1`,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ success: false }), { status: 404 });
    });

    const msg: Message = {
      id: 'msg-multi-deposit',
      role: 'assistant',
      content: '退款期限为 7 天。',
      isStreaming: false,
      deliveryState: 'complete',
    };

    render(<MessageItem message={msg} />);

    // 第一次保存
    fireEvent.click(screen.getByTestId('distill-faq-btn'));
    fireEvent.click(await screen.findByTestId('confirm-distill-faq-btn'));
    expect(await screen.findByText('完成')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '完成' }));

    // 第二次独立保存
    fireEvent.click(screen.getByTestId('distill-faq-btn'));
    fireEvent.click(await screen.findByTestId('confirm-distill-faq-btn'));
    expect(await screen.findByText('完成')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '完成' }));

    const list = await screen.findByTestId('message-deposit-results');
    expect(list.querySelectorAll('[data-testid="deposit-result-panel"]')).toHaveLength(2);

    fetchSpy.mockRestore();
  });
});

describe('MessageItem 透传 claimGrounding 至 CitationReferenceCard', () => {
  it('渲染已核验或存在硬错误告警的逐项核验状态', () => {
    const answerText = '特价票可全额退款 [^1]。';
    const claimGrounding = verifyAnswerClaimGrounding({
      answerText,
      visibleEvidenceMap: {
        1: {
          citationIndex: 1,
          documentId: 'doc-100',
          documentName: '珀金协议规范',
          documentVersion: 1,
          content: '特价票不可退款。',
        },
      },
      citations: { 1: MOCK_CITATION },
    });

    const msg: Message = {
      id: 'msg-claim-grounding-1',
      role: 'assistant',
      content: answerText,
      isStreaming: false,
      citations: { 1: MOCK_CITATION },
      claimGrounding,
    };

    render(<MessageItem message={msg} />);

    expect(screen.queryByTestId('claim-grounding-verified-badge')).not.toBeInTheDocument();
    expect(screen.getByTestId('claim-grounding-warning')).toBeInTheDocument();
  });
});
