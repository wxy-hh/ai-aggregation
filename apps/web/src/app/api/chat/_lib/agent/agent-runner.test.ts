/**
 * Agent 编排器运行级测试（agent-runner.test.ts）
 *
 * 接缝策略：
 * 1. 测试层级：runner 级单元测试，直接调用 `runAgent` 函数，不启动外层 HTTP handler，不 mock 鉴权与计费。
 * 2. 模型接缝：使用 `vi.mock('ai')` 仅替换 `streamText`，保留 `tool`、`zodSchema`、`stepCountIs` 等真实实现。
 * 3. 工具注册表：使用 `createToolRegistry` 注册真实的假工具规格，检验工具执行与消息回注的全流程。
 * 4. 验证核心：Responses API 链式增量回传（previousResponseId、仅发送 tool-result 增量、决策步 maxToolCalls=3、收尾步无 maxToolCalls）与无响应 id 时的全量回退机制。
 */

import {
  setupAiSdkMocks,
  streamTextMock,
  generateTextMock,
} from '../testing/mock-ai-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
const auditCreateMock = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@repo/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/db')>();
  return {
    ...actual,
    prisma: {
      ...actual.prisma,
      connectorAuditRecord: { create: auditCreateMock },
    },
  };
});
import type { WireMessage } from '@repo/shared';
import type { AgentToolSpec, ToolExecutionContext, ToolRegistry } from '@/lib/agent/registry';
import { createToolRegistry } from '@/lib/agent/registry';
import { AGENT_MAX_TOOL_CALLS_PER_ROUND } from './agent-config';
import { computeHasPendingSteps, runAgent } from './agent-runner';
import { generateAgentPlan } from './planner';
import { createAgentRuntimeContext } from './runtime-context';
import { createAgentRuntimeScope, type AgentRuntimeScope } from './runtime-scope';

const { evaluateAgentProgressMock } = vi.hoisted(() => {
  return {
    evaluateAgentProgressMock: vi.fn(),
  };
});

vi.mock('./evaluator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./evaluator')>();
  return {
    ...actual,
    evaluateAgentProgress: evaluateAgentProgressMock,
  };
});

const { generateAgentPlanMock } = vi.hoisted(() => ({
  generateAgentPlanMock: vi.fn(),
}));

vi.mock('./planner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./planner')>();
  return {
    ...actual,
    generateAgentPlan: generateAgentPlanMock,
  };
});

beforeEach(() => {
  setupAiSdkMocks();
});

/** 统一默认的 token 消耗统计（符合 normalizeUsage 解析规范） */
const DEFAULT_USAGE = { inputTokens: 10, outputTokens: 5, totalTokens: 15 };

/** 构造一次 streamText 的假返回（决策步与收尾步共用） */
function makeFakeResult(
  opts: {
    textParts?: string[];
    extraStreamParts?: Array<Record<string, unknown>>;
    toolCalls?: Array<{ toolCallId: string; toolName: string; input: unknown }>;
    usage?: unknown;
    finishReason?: string;
    response?: { id?: string; messages?: Array<{ role: string; content: string }> };
  } = {}
) {
  const defaultMessages = [{ role: 'assistant', content: '决策步消息' }];
  let responseData: { id?: string; messages: Array<{ role: string; content: string }> };

  if (opts.response !== undefined) {
    responseData = {
      messages: opts.response.messages ?? defaultMessages,
      ...(opts.response.id !== undefined ? { id: opts.response.id } : {}),
    };
  } else {
    responseData = {
      id: 'resp_default',
      messages: defaultMessages,
    };
  }

  return {
    fullStream: (async function* () {
      for (const text of opts.textParts ?? []) {
        yield { type: 'text-delta', text };
      }
      for (const part of opts.extraStreamParts ?? []) {
        yield part;
      }
    })(),
    toolCalls: Promise.resolve(opts.toolCalls ?? []),
    usage: Promise.resolve(opts.usage !== undefined ? opts.usage : DEFAULT_USAGE),
    finishReason: Promise.resolve(opts.finishReason ?? 'stop'),
    response: Promise.resolve(responseData),
  };
}

/** 从 ReadableStream 读取并解析 SSE 事件数组 */
async function readSseEvents(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return text
    .trim()
    .split('\n\n')
    .map((chunk) => chunk.replace(/^data:\s*/, ''))
    .filter(Boolean)
    .map((chunk) => JSON.parse(chunk) as Record<string, unknown>);
}

/**
 * 用内存注册表构造 Agent 运行时所有权 scope（测试不触库：用户工具加载注入为空实现）。
 * baseRegistry 原样透传 → 快照直接复用该注册表，行为与旧 `registry` 入参完全等价；
 * scope 形状与生产一致（ADR-0073）：入口交接所有权，终态由执行期释放。
 */
async function testRuntime(registry: ToolRegistry): Promise<AgentRuntimeScope> {
  return createAgentRuntimeScope(
    await createAgentRuntimeContext({
      userId: 'u1',
      loadUserTools: async () => [],
      baseRegistry: registry,
    })
  );
}

describe('agent-runner 链式迁移测试（runner 级）', () => {
  let fakeToolSpec: AgentToolSpec;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockResolvedValue(null);

    fakeToolSpec = {
      name: 'test_tool',
      description: '测试假工具',
      parameters: z.object({}),
      execute: vi.fn(async () => ({
        ok: true,
        contentForModel: '工具结果内容',
        summaryForDisplay: '完成',
      })),
    };
  });

  it('链式增量发送：首轮全量且带 maxToolCalls，次轮仅回发增量工具结果带 previousResponseId 与 maxToolCalls', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'c1', toolName: 'test_tool', input: {} }],
          response: { id: 'resp_1' },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['阶段小结：数据已获取完毕'],
          response: { id: 'resp_2' },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['最终收尾报告'],
          response: { id: 'resp_3' },
        })
      );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    await readSseEvents(stream);

    // 经历工具调用后，决策步输出文本转为 agent_note 并进入收尾步（共 3 次调用）
    expect(streamTextMock).toHaveBeenCalledTimes(3);

    // 第 1 次调用：全量历史，无 previousResponseId，有 maxToolCalls=3
    const firstCall = streamTextMock.mock.calls[0][0];
    expect(firstCall.messages).toEqual([{ role: 'user', content: '测试' }]);
    expect(firstCall.providerOptions?.openai?.previousResponseId).toBeUndefined();
    expect(firstCall.providerOptions?.openai?.maxToolCalls).toBe(AGENT_MAX_TOOL_CALLS_PER_ROUND);

    // 第 2 次调用：仅 1 条 role:'tool' 消息，带 previousResponseId='resp_1'，有 maxToolCalls=3
    const secondCall = streamTextMock.mock.calls[1][0];
    expect(secondCall.messages).toHaveLength(1);
    expect(secondCall.messages[0].role).toBe('tool');
    expect(secondCall.messages[0].content).toEqual([
      {
        type: 'tool-result',
        toolCallId: 'c1',
        toolName: 'test_tool',
        output: { type: 'text', value: '工具结果内容' },
      },
    ]);
    expect(secondCall.providerOptions?.openai?.previousResponseId).toBe('resp_1');
    expect(secondCall.providerOptions?.openai?.maxToolCalls).toBe(AGENT_MAX_TOOL_CALLS_PER_ROUND);
  });

  it('收尾步同样链式且无 maxToolCalls：用尽决策步后收尾步仅回发工具结果、带上一步响应 id 且不带 tools 与 maxToolCalls', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    // 前 3 次决策步均返回工具调用，耗尽常规决策轮次（AGENT_MAX_STEPS = 5：3 轮常规 + 1 步自愈预留 + 1 步收尾）
    // 传入不同的 input 参数，避免触发 runner 的重复调用去重保护
    for (let i = 1; i <= 3; i++) {
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: `c${i}`, toolName: 'test_tool', input: { step: i } }],
          response: { id: `resp_${i}` },
        })
      );
    }

    // 第 4 次收尾步返回纯文本（质检通过，自愈预留步不使用）
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['强制收尾最终文本'],
        response: { id: 'resp_4' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    await readSseEvents(stream);

    expect(streamTextMock).toHaveBeenCalledTimes(4);

    // 第 4 次调用（收尾步）：仅 1 条 tool 消息、带 previousResponseId='resp_3'、无 tools 参数、无 maxToolCalls
    const fifthCall = streamTextMock.mock.calls[3][0];
    expect(fifthCall.messages).toHaveLength(1);
    expect(fifthCall.messages[0].role).toBe('tool');
    expect(fifthCall.messages[0].content).toEqual([
      {
        type: 'tool-result',
        toolCallId: 'c3',
        toolName: 'test_tool',
        output: { type: 'text', value: '工具结果内容' },
      },
    ]);
    expect(fifthCall.providerOptions?.openai?.previousResponseId).toBe('resp_3');
    expect(fifthCall.tools).toBeUndefined();
    expect(fifthCall.providerOptions?.openai?.maxToolCalls).toBeUndefined();
  });

  it('用户停止且异常中断无产出：完成事实声明 stopped 传输终态且不携带失败文案（ADR-0074）', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    type FinishFact = {
      outcome: string;
      terminalOutcome?: string;
      errorMessage?: string;
    };
    const onFinishMock = vi.fn(async (_fact: FinishFact) => ({
      type: 'stream_end',
      outcome: 'success',
    } as const));

    // 已中止的信号 + 流内抛错：走异常收尾路径，且无产出
    const controller = new AbortController();
    controller.abort();

    streamTextMock.mockReturnValueOnce({
      fullStream: (async function* () {
        throw new Error('上游连接中断');
      })(),
      toolCalls: Promise.resolve([]),
      usage: Promise.resolve(DEFAULT_USAGE),
      finishReason: Promise.resolve('error'),
      response: Promise.resolve({ id: 'resp_1', messages: [{ role: 'assistant', content: 'x' }] }),
    });

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试' }],
      stepOutputLimit: 2048,
      signal: controller.signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    await readSseEvents(stream);

    expect(onFinishMock).toHaveBeenCalledTimes(1);
    const fact = onFinishMock.mock.calls[0][0];
    // 传输终态为 stopped（不进入计费三态枚举）
    expect(fact.terminalOutcome).toBe('stopped');
    // 停止终态不得携带失败文案：前端在 stopped 时优先展示 error 字段
    expect(fact.errorMessage).toBeUndefined();
  });

  it('finishReason other 按正常完成：单次决策输出文本，事件流无 warning 且 onFinish 标记 success', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['正常回答文本'],
        finishReason: 'other',
        response: { id: 'resp_1' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    expect(events.some((e) => e.type === 'text-delta')).toBe(true);
    expect(events.some((e) => e.type === 'warning')).toBe(false);
    expect(onFinishMock).toHaveBeenCalledTimes(1);
    expect(onFinishMock).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'success' })
    );
  });

  it('finishReason length 触发截断 warning：单次决策输出文本被截断，事件流包含 warning 且文案含截断', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['被截断的回答文本'],
        finishReason: 'length',
        response: { id: 'resp_1' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    const warningEvent = events.find((e) => e.type === 'warning');
    expect(warningEvent).toBeDefined();
    expect(typeof warningEvent?.warning).toBe('string');
    expect((warningEvent?.warning as string).includes('截断')).toBe(true);
  });

  it('收尾步输出包含 <artifact> 标签时，流式下发 artifact_* 事件且剔除普通正文', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    // 模拟决策步无工具，收尾步产出研报
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: [
          '导语：已完成分析。\n',
          '<artifact identifier="art_report_1" type="markdown" title="AI 产业调研">\n',
          '# 核心结论\n技术迭代迅速。',
          '</artifact>\n请查阅右侧。',
        ],
        response: { id: 'resp_art' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '深度调研' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    const startEvent = events.find((e) => e.type === 'artifact_start');
    expect(startEvent).toBeDefined();
    expect(startEvent).toEqual({
      type: 'artifact_start',
      artifact: {
        id: 'art_report_1',
        type: 'markdown',
        title: 'AI 产业调研',
      },
    });

    const deltaEvents = events.filter((e) => e.type === 'artifact_delta');
    const fullArtifactContent = deltaEvents.map((e) => e.delta).join('');
    expect(fullArtifactContent).toBe('\n# 核心结论\n技术迭代迅速。');

    const endEvent = events.find((e) => e.type === 'artifact_end');
    expect(endEvent).toEqual({
      type: 'artifact_end',
      id: 'art_report_1',
      status: 'complete',
    });

    const textDeltas = events.filter((e) => e.type === 'text-delta').map((e) => e.text).join('');
    expect(textDeltas).toBe('导语：已完成分析。\n\n请查阅右侧。');
  });

  it('输出触顶（finishReason length）且产物标签未闭合时，最后一个 artifact_end 状态为 error，不冒充完成', async () => {
    const registry = createToolRegistry([fakeToolSpec]);

    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: [
          '<artifact identifier="art_long" type="markdown" title="超长研报">\n',
          '# 第一章\n写到一半就被截断',
        ],
        finishReason: 'length',
        response: { id: 'resp_len' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '写一份超长研报' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
    });

    const events = await readSseEvents(stream);
    const ends = events.filter((e) => e.type === 'artifact_end');
    expect(ends).toHaveLength(1);
    expect(ends[ends.length - 1]).toEqual({ type: 'artifact_end', id: 'art_long', status: 'error' });
    expect(events.some((e) => e.type === 'warning')).toBe(true);
  });

  it('工具产出图片附件时，通过 tool_result 下发附件，不额外推送 artifact 事件（避免强行弹开工作台）', async () => {
    const imageToolSpec: AgentToolSpec = {
      name: 'image_generate',
      description: '生成图片',
      parameters: z.object({ prompt: z.string().optional() }),
      execute: async () => ({
        ok: true,
        contentForModel: '图片生成成功',
        summaryForDisplay: '已生成图片',
        attachment: {
          kind: 'image',
          url: 'https://example.com/generated-cat.png',
        },
      }),
    };

    const registry = createToolRegistry([imageToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    // 第 1 步调用生图工具，第 2 步收尾输出
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'call_img_1', toolName: 'image_generate', input: { prompt: '猫咪' } }],
          response: { id: 'resp_step1' },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['这是为您生成的猫咪图片。'],
          response: { id: 'resp_step2' },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['图片已生成完毕，请查阅。'],
          response: { id: 'resp_step3' },
        })
      );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '画一只猫' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test_img',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    // 验证 tool_result 正确携带了图片附件
    const toolResultEvent = events.find((e) => e.type === 'tool_result');
    expect(toolResultEvent).toBeDefined();
    expect(toolResultEvent).toMatchObject({
      type: 'tool_result',
      callId: 'call_img_1',
      name: 'image_generate',
      status: 'success',
      attachment: {
        kind: 'image',
        url: 'https://example.com/generated-cat.png',
      },
    });

    // 核心契约：绝对不产生 artifact_start 事件（不弹开工作台）
    const artifactEvents = events.filter(
      (e) => typeof e.type === 'string' && e.type.startsWith('artifact_')
    );
    expect(artifactEvents).toHaveLength(0);

    // 审计流水中不包含 artifactRefs
    expect(onFinishMock).toHaveBeenCalled();
    const finishArg = (onFinishMock.mock.calls as unknown as Array<[Record<string, unknown>]>)[0]?.[0];
    expect(finishArg?.artifactRefs).toEqual([]);
    expect(finishArg?.outcome).toBe('success');
  });

  it('onRetrievalResult 聚合跨工具检索用量（generationBilled=true）并在 scope_invalid/partial_failed/all_failed 时标记 evidenceGap', async () => {
    const retrievalTool: AgentToolSpec = {
      name: 'retrieval_probe',
      description: '检索知识库',
      parameters: z.object({ query: z.string() }),
      execute: async (_args, ctx) => {
        ctx.onRetrievalResult?.({
          type: 'retrieval_result',
          turnDiagnosticsId: 'diag-1',
          recordedAt: new Date().toISOString(),
          scopeMode: 'explicit',
          requestedKnowledgeBaseIds: ['kb-1', 'kb-2'],
          actualKnowledgeBases: [{ id: 'kb-1', name: '财务库', source: 'explicit' }],
          overallStatus: 'partial_failed',
          statusLabel: '部分失败',
          perKnowledgeBase: [
            {
              knowledgeBaseId: 'kb-2',
              knowledgeBaseName: '归档库',
              status: 'scope_invalid',
              degradationReasons: [],
              relaxedInferredFilter: false,
              denseCandidateCount: 0,
              lexicalCandidateCount: 0,
              returnedChunkCount: 0,
              eligibleFaqs: [],
              skippedFaqs: [],
              durationMs: 1,
            },
          ],
          retrievalUsage: {
            embeddingCalls: 1,
            rerankCalls: 1,
            queriedKnowledgeBaseCount: 2,
            durationMs: 30,
            generationBilled: false,
          },
        });
        ctx.onRetrievalResult?.({
          type: 'retrieval_result',
          turnDiagnosticsId: 'diag-2',
          recordedAt: new Date().toISOString(),
          scopeMode: 'explicit',
          requestedKnowledgeBaseIds: ['kb-1'],
          actualKnowledgeBases: [{ id: 'kb-1', name: '财务库', source: 'explicit' }],
          overallStatus: 'ok',
          statusLabel: '已完成',
          perKnowledgeBase: [],
          retrievalUsage: {
            embeddingCalls: 2,
            rerankCalls: 0,
            queriedKnowledgeBaseCount: 1,
            durationMs: 20,
            generationBilled: false,
          },
        });
        return {
          ok: true,
          contentForModel: '检索完毕',
          summaryForDisplay: '检索完毕',
        };
      },
    };

    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'call_ret_1', toolName: 'retrieval_probe', input: { query: '报销' } }],
          response: { id: 'resp_ret_1' },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['阶段小结：检索完毕'],
          response: { id: 'resp_ret_2' },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['根据结果答复如下'],
        })
      );

    const registry = createToolRegistry([retrievalTool]);
    const stream = runAgent({
      userId: 'user-ret',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '查报销' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test_ret',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);
    expect(events.some((e) => e.type === 'retrieval_result')).toBe(true);
    expect(onFinishMock).toHaveBeenCalledTimes(1);
    const finishArg = (onFinishMock.mock.calls as unknown as Array<[Record<string, unknown>]>)[0]?.[0];
    expect(finishArg?.retrievalUsage).toEqual({
      embeddingCalls: 3,
      rerankCalls: 1,
      queriedKnowledgeBaseCount: 2,
      durationMs: 50,
      generationBilled: true,
    });
    expect(finishArg?.evidenceGap).toEqual({
      partial: true,
      missingSummary: '以下知识库未完成核实：归档库',
    });
  });

  it('onRetrievalResult 在全部库 status=ok 时不标记 evidenceGap，在 partial_failed/all_failed 单库失败时精确标记 missingSummary', async () => {
    const makeTool = (status: 'ok' | 'partial_failed' | 'all_failed'): AgentToolSpec => ({
      name: 'retrieval_probe',
      description: '检索探测',
      parameters: z.object({ query: z.string() }),
      execute: async (_args, ctx) => {
        ctx.onRetrievalResult?.({
          type: 'retrieval_result',
          turnDiagnosticsId: `diag-${status}`,
          recordedAt: new Date().toISOString(),
          scopeMode: 'explicit',
          requestedKnowledgeBaseIds: ['kb-x'],
          actualKnowledgeBases: [{ id: 'kb-x', name: '目标库', source: 'explicit' }],
          overallStatus: status,
          statusLabel: status,
          perKnowledgeBase: [
            {
              knowledgeBaseId: 'kb-x',
              knowledgeBaseName: '目标库',
              status,
              degradationReasons: [],
              relaxedInferredFilter: false,
              denseCandidateCount: 0,
              lexicalCandidateCount: 0,
              returnedChunkCount: 0,
              eligibleFaqs: [],
              skippedFaqs: [],
              durationMs: 1,
            },
          ],
          retrievalUsage: {
            embeddingCalls: 1,
            rerankCalls: 0,
            queriedKnowledgeBaseCount: 1,
            durationMs: 10,
            generationBilled: false,
          },
        });
        return { ok: true, contentForModel: '完成', summaryForDisplay: '完成' };
      },
    });

    for (const status of ['ok', 'partial_failed', 'all_failed'] as const) {
      const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: `call_${status}`, toolName: 'retrieval_probe', input: { query: 'q' } }],
            response: { id: `resp_${status}_1` },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['阶段小结'],
            response: { id: `resp_${status}_2` },
          })
        )
        .mockReturnValueOnce(makeFakeResult({ textParts: ['最终答复'] }));

      const reg = createToolRegistry([makeTool(status)]);
      const stream = runAgent({
        userId: 'u-gap',
        provider: 'doubao',
        model: 'doubao-seed-evolving',
        messages: [{ role: 'user', content: '查一下' }],
        stepOutputLimit: 2048,
        signal: new AbortController().signal,
        errorId: `err_${status}`,
        runtime: await testRuntime(reg),
        onFinish: onFinishMock,
      });
      await readSseEvents(stream);
      const finishArg = (onFinishMock.mock.calls as unknown as Array<[Record<string, unknown>]>)[0]?.[0];
      if (status === 'ok') {
        expect(finishArg?.evidenceGap).toBeUndefined();
      } else {
        expect(finishArg?.evidenceGap).toEqual({
          partial: true,
          missingSummary: '以下知识库未完成核实：目标库',
        });
      }
    }

    // perKnowledgeBase 为空数组但 overallStatus=partial_failed 时同样必须标记 evidenceGap
    const emptyKbTool: AgentToolSpec = {
      name: 'retrieval_probe',
      description: '空列表部分失败',
      parameters: z.object({ query: z.string() }),
      execute: async (_args, ctx) => {
        ctx.onRetrievalResult?.({
          type: 'retrieval_result',
          turnDiagnosticsId: 'diag-empty-kb',
          recordedAt: new Date().toISOString(),
          scopeMode: 'explicit',
          requestedKnowledgeBaseIds: ['kb-x'],
          actualKnowledgeBases: [],
          overallStatus: 'partial_failed',
          statusLabel: '部分失败',
          perKnowledgeBase: [],
        });
        return { ok: true, contentForModel: '完成', summaryForDisplay: '完成' };
      },
    };
    const onFinishEmpty = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'call_empty_kb', toolName: 'retrieval_probe', input: { query: 'q' } }],
          response: { id: 'resp_empty_1' },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['小结'],
          response: { id: 'resp_empty_2' },
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['答复'] }));
    const emptyStream = runAgent({
      userId: 'u-gap-empty',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '查' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'err_empty_kb',
      runtime: await testRuntime(createToolRegistry([emptyKbTool])),
      onFinish: onFinishEmpty,
    });
    await readSseEvents(emptyStream);
    const emptyFinish = (onFinishEmpty.mock.calls as unknown as Array<[Record<string, unknown>]>)[0]?.[0];
    expect(emptyFinish?.evidenceGap).toEqual({
      partial: true,
      missingSummary: '部分知识库检索失败',
    });
  });

  it('无响应 id 时回退全量发送：两次调用响应均不带 id 时，第 2 次调用全量回发历史与中间消息且无 previousResponseId', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    // 两次调用的 response 均不带 id 属性
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'c1', toolName: 'test_tool', input: {} }],
          response: {
            messages: [{ role: 'assistant', content: '第 1 轮助手消息' }],
          },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['阶段小结：测试工具执行完毕'],
          response: {
            messages: [{ role: 'assistant', content: '第 2 轮助手消息' }],
          },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['最终收尾报告'],
        })
      );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    await readSseEvents(stream);

    expect(streamTextMock).toHaveBeenCalledTimes(3);

    const secondCall = streamTextMock.mock.calls[1][0];
    // 验证第 2 次调用的 messages 为全量发送（长度 > 1，包含用户消息、助手消息与工具结果消息）
    expect(secondCall.messages.length).toBeGreaterThan(1);
    expect(secondCall.messages).toEqual([
      { role: 'user', content: '测试' },
      { role: 'assistant', content: '第 1 轮助手消息' },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'test_tool',
            output: { type: 'text', value: '工具结果内容' },
          },
        ],
      },
    ]);
    // 验证无 previousResponseId
    expect(secondCall.providerOptions?.openai?.previousResponseId).toBeUndefined();
  });
});

describe('审批恢复 Fast Finish（ADR-0082）', () => {
  let fakeToolSpec: AgentToolSpec;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockResolvedValue(null);
    fakeToolSpec = {
      name: 'wh_feishu_bot',
      description: '飞书推送',
      parameters: z.object({ msg_type: z.string(), content: z.string() }),
      execute: vi.fn(async () => ({
        ok: true,
        contentForModel: '推送成功',
        summaryForDisplay: '已送达飞书群',
      })),
    };
  });

  it('终态写操作恢复：工具执行一次、模型零调用、仍发出 tool_result 与 stream_end 完成态', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '确认推送' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test-fast-finish',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
      enablePlanning: false,
      resume: {
        callId: 'call-1',
        toolName: 'wh_feishu_bot',
        params: { msg_type: 'text', content: '{"text":"报告摘要"}' },
        hasPendingSteps: false,
      },
    });

    const events = await readSseEvents(stream);
    const types = events.map((e) => e.type);

    // 工具真实执行一次
    expect(fakeToolSpec.execute).toHaveBeenCalledTimes(1);
    // 决策 / 质检 / 收尾三个模型节点均不触发
    expect(streamTextMock).toHaveBeenCalledTimes(0);
    expect(generateTextMock).toHaveBeenCalledTimes(0);
    expect(evaluateAgentProgressMock).toHaveBeenCalledTimes(0);
    // 完成态照常收口；Fast Finish 无真实模型消耗时不携带估算 usage（ADR-0092）
    expect(onFinishMock).toHaveBeenCalledTimes(1);
    expect(types).toContain('tool_result');
    expect(types.at(-1)).toBe('stream_end');
    const terminalEvent = events.at(-1) as { usage?: unknown };
    expect(terminalEvent.usage).toBeUndefined();
  });

  it('工具声明 displayName 时，审批卡携带 toolDisplayName 且 tool_call / tool_result 携带 displayName', async () => {
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    const namedTool: AgentToolSpec = {
      ...fakeToolSpec,
      parameters: z.object({ msg_type: z.string().optional(), content: z.string().optional() }),
      displayName: '飞书群机器人',
      approval: {
        toolId: 'wh_feishu_named',
        displayName: '飞书群机器人',
        host: 'open.feishu.cn',
        feishuPayloadMode: 'msg_type_content',
        onPending: vi.fn(async () => {}),
      },
    };
    streamTextMock.mockImplementation(() =>
      makeFakeResult({
        toolCalls: [{ toolCallId: 'call_named', toolName: 'wh_feishu_bot', input: {} }],
      })
    );
    const registry = createToolRegistry([namedTool]);
    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'doubao',
        model: 'doubao-seed-evolving',
        messages: [{ role: 'user', content: '发送到飞书' }],
        stepOutputLimit: 2048,
        signal: new AbortController().signal,
        errorId: 'test-display-name',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        feishuPushSource: { title: '摘要标题', content: '## 要点\n完整测试内容大于八个字' },
      })
    );
    const approvalEv = events.find((e) => e.type === 'tool_approval_request') as {
      approval?: { toolDisplayName?: string };
    };
    expect(approvalEv?.approval?.toolDisplayName).toBe('飞书群机器人');
    const toolCallEv = events.find((e) => e.type === 'tool_call') as {
      call?: { displayName?: string };
    };
    expect(toolCallEv?.call?.displayName).toBe('飞书群机器人');
  });

  it('多步链式任务恢复：hasPendingSteps=true 时仍进入模型循环继续后续步骤', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    // 决策步产出文本，后续若进入收尾步也返回正常结果（避免 mock 耗尽走异常路径）
    streamTextMock.mockImplementation(() =>
      makeFakeResult({ textParts: ['后续周报总结'], response: { id: 'resp_next' } })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '确认推送' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test-chained-resume',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
      enablePlanning: false,
      resume: {
        callId: 'call-2',
        toolName: 'wh_feishu_bot',
        params: { msg_type: 'text', content: '{"text":"报告摘要"}' },
        hasPendingSteps: true,
      },
    });

    await readSseEvents(stream);
    // 工具只执行一次（恢复的那一笔），不因进入模型循环而重放
    expect(fakeToolSpec.execute).toHaveBeenCalledTimes(1);
    // 仍有后续步骤：进入模型循环（至少一次决策调用；次数取决于是否还需收尾步）
    expect(streamTextMock).toHaveBeenCalled();
    expect(streamTextMock.mock.calls[0][0].messages.length).toBeGreaterThan(0);
  });

  it('签发时按当前计划判定终态标志：只有 pending 后续步骤才算多步，running 的当前步骤不算', () => {
    expect(computeHasPendingSteps(null)).toBe(false);
    expect(computeHasPendingSteps(undefined)).toBe(false);
    expect(computeHasPendingSteps({ steps: [{ status: 'completed' }] })).toBe(false);
    // 被审批的当前步骤处于 running，不算「后续」（否则单步推送永远走不到 Fast Finish）
    expect(computeHasPendingSteps({ steps: [{ status: 'running' }] })).toBe(false);
    expect(computeHasPendingSteps({ steps: [{ status: 'running' }, { status: 'completed' }] })).toBe(false);
    // 有 pending 即为多步（若 === 被变异为 !==，本断言失败）
    expect(computeHasPendingSteps({ steps: [{ status: 'running' }, { status: 'pending' }] })).toBe(true);
    expect(computeHasPendingSteps({ steps: [{ status: 'failed' }, { status: 'skipped' }] })).toBe(false);
  });


  it('Fast Path：首个决策即待审批写调用时丢弃假计划，无 plan_created 帧且签发终态标志', async () => {
    // planner 返回 5 步假计划（含 pending），但首个决策是单个待审批写调用
    generateAgentPlanMock.mockResolvedValueOnce({
      id: 'plan-fake-5',
      title: '推送飞书',
      steps: [
        { id: 's1', title: '确认 webhook', status: 'pending' },
        { id: 's2', title: '校验地址', status: 'pending' },
        { id: 's3', title: '转换格式', status: 'pending' },
        { id: 's4', title: '调用发送', status: 'pending' },
        { id: 's5', title: '确认结果', status: 'pending' },
      ],
    });
    const approvingTool: AgentToolSpec = {
      name: 'wh_feishu_bot',
      description: '飞书推送',
      parameters: z.object({}),
      approval: { toolId: 'wh_1', host: 'open.feishu.cn', onPending: vi.fn(async () => {}) },
      execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
    };
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    const registry = createToolRegistry([approvingTool]);
    streamTextMock.mockImplementation(() =>
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c-fastpath', toolName: 'wh_feishu_bot', input: {} }],
        response: { id: 'resp_fastpath' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '把报告推送到飞书' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test-fastpath',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
    });

    const events = await readSseEvents(stream);
    // 假 5 步计划被丢弃：无 plan_created 帧
    expect(events.some((e) => e.type === 'plan_created')).toBe(false);
    // 审批卡正常出现
    expect(events.some((e) => e.type === 'tool_approval_request')).toBe(true);
    // 签发的凭证 p 缺省（终态单步）→ 恢复后走 Fast Finish
    const approval = events.find((e) => e.type === 'tool_approval_request') as
      | { approval?: { token?: string } }
      | undefined;
    const payload = JSON.parse(
      Buffer.from(approval!.approval!.token!.split('.')[0], 'base64url').toString('utf8')
    );
    expect(payload.p).toBeUndefined();
  });
  it('飞书写操作签发前渲染收件人正文：审批卡 params 是最终正文，模型要点被采用且不含任何链接', async () => {
    const approvingTool: AgentToolSpec = {
      name: 'wh_feishu_bot',
      description: '飞书推送',
      parameters: z.object({ msg_type: z.string(), content: z.string() }),
      approval: { toolId: 'wh_1', host: 'open.feishu.cn', onPending: vi.fn(async () => {}) },
      execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
    };
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    // 显式配置轻量摘要模型输出，验证「模型要点被采用」路径（而非降级提取）
    generateTextMock.mockResolvedValueOnce({ text: '1. 来自模型的结论\n2. 第二条模型结论' } as never);
    const registry = createToolRegistry([approvingTool]);
    streamTextMock.mockImplementation(() =>
      makeFakeResult({
        toolCalls: [
          {
            toolCallId: 'c-render',
            toolName: 'wh_feishu_bot',
            input: { msg_type: 'text', content: '{"text":""}' },
          },
        ],
        response: { id: 'resp_render' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '把报告推送到飞书' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test-render',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      feishuPushSource: {
        title: '深度调研报告',
        content: '# 第一章 背景\n正文内容足够长\n## 第二章 结论\n另一段足够长的正文',
      },
    });

    const events = await readSseEvents(stream);
    const approval = events.find((e) => e.type === 'tool_approval_request') as
      | { approval?: { params?: Record<string, unknown>; token?: string } }
      | undefined;
    const content = approval?.approval?.params?.content as string | undefined;
    // 审批卡展示的是渲染后的最终正文：标题 + 模型要点 + 范围说明 + 落款
    expect(content).toContain('【深度调研报告】');
    expect(content).toContain('1. 来自模型的结论'); // 模型要点被采用，而不是降级提取的标题
    expect(content).toContain('以上为要点摘要，完整内容未随本消息发送。');
    // 反态：正文不再携带任何回跳链接
    expect(content).not.toContain('http');
    expect(content).not.toContain('/chat?historyId=');
    expect(approval?.approval?.params?.msg_type).toBe('text');
    expect(generateTextMock).toHaveBeenCalledTimes(1);
  });

  it('摘要模型失败时退回确定性提取，仍签发凭证且正文不含内部词', async () => {
    const approvingTool: AgentToolSpec = {
      name: 'wh_feishu_bot',
      description: '飞书推送',
      parameters: z.object({ msg_type: z.string(), content: z.string() }),
      approval: { toolId: 'wh_1', host: 'open.feishu.cn', onPending: vi.fn(async () => {}) },
      execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
    };
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    generateTextMock.mockRejectedValueOnce(new Error('model down') as never);
    const registry = createToolRegistry([approvingTool]);
    streamTextMock.mockImplementation(() =>
      makeFakeResult({
        toolCalls: [
          {
            toolCallId: 'c-fallback',
            toolName: 'wh_feishu_bot',
            input: { msg_type: 'text', content: '{"text":"占位符"}' },
          },
        ],
        response: { id: 'resp_fallback' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '把报告推送到飞书' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test-render-fallback',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      feishuPushSource: {
        title: '深度调研报告',
        content: '# 第一章 背景\n正文内容足够长\n## 第二章 结论\n另一段足够长的正文',
      },
    });

    const events = await readSseEvents(stream);
    const approval = events.find((e) => e.type === 'tool_approval_request') as
      | { approval?: { params?: Record<string, unknown> } }
      | undefined;
    const content = approval?.approval?.params?.content as string | undefined;
    expect(content).toContain('第一章 背景');
    expect(content).not.toContain('工作台');
    expect(content).not.toContain('identifier');
  });

  it('飞书目标缺少内容来源时阻止推送：不签发凭证、不下发审批卡，下发失败回执与说明', async () => {
    const approvingTool: AgentToolSpec = {
      name: 'wh_feishu_bot',
      description: '飞书推送',
      parameters: z.object({ msg_type: z.string(), content: z.string() }),
      approval: { toolId: 'wh_1', host: 'open.feishu.cn', onPending: vi.fn(async () => {}) },
      execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
    };
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    const registry = createToolRegistry([approvingTool]);
    streamTextMock.mockImplementation(() =>
      makeFakeResult({
        toolCalls: [
          {
            toolCallId: 'c-block',
            toolName: 'wh_feishu_bot',
            input: { msg_type: 'text', content: '{"text":"报告已在右侧工作台生成"}' },
          },
        ],
        response: { id: 'resp_block' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '把报告推送到飞书' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test-block',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      // 不传 feishuPushSource：模拟服务端拿不到任何可用内容来源
    });

    const events = await readSseEvents(stream);
    expect(events.some((e) => e.type === 'tool_approval_request')).toBe(false);
    const toolResults = events.filter((e) => e.type === 'tool_result') as Array<{
      status?: string;
      summary?: string;
    }>;
    expect(toolResults[toolResults.length - 1]?.status).toBe('failed');
    expect(toolResults[toolResults.length - 1]?.summary).toContain('未执行');
    const answer = events
      .filter((e) => e.type === 'text-delta')
      .map((e) => String(e.text))
      .join('');
    expect(answer).toContain('推送已取消');
    expect(approvingTool.execute).not.toHaveBeenCalled();
  });

  it('源文本只剩发送方内部词时阻止推送：模型与确定性提取都产不出合规要点', async () => {
    const approvingTool: AgentToolSpec = {
      name: 'wh_feishu_bot',
      description: '飞书推送',
      parameters: z.object({ msg_type: z.string(), content: z.string() }),
      approval: { toolId: 'wh_1', host: 'open.feishu.cn', onPending: vi.fn(async () => {}) },
      execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
    };
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    generateTextMock.mockResolvedValueOnce({ text: '报告已在右侧工作台生成' } as never);
    const registry = createToolRegistry([approvingTool]);
    streamTextMock.mockImplementation(() =>
      makeFakeResult({
        toolCalls: [
          {
            toolCallId: 'c-block-terms',
            toolName: 'wh_feishu_bot',
            input: { msg_type: 'text', content: '{"text":"报告已在右侧工作台生成"}' },
          },
        ],
        response: { id: 'resp_block_terms' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '把报告推送到飞书' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test-block-terms',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      feishuPushSource: {
        title: '深度调研报告',
        content: '报告已在右侧工作台生成（identifier: cn-llm-coding-research-2026）',
      },
    });

    const events = await readSseEvents(stream);
    expect(events.some((e) => e.type === 'tool_approval_request')).toBe(false);
    const answer = events
      .filter((e) => e.type === 'text-delta')
      .map((e) => String(e.text))
      .join('');
    expect(answer).toContain('推送已取消');
  });

  it('非飞书域名的写操作保持原样透传：params 逐字不变且不调用摘要模型', async () => {
    const otherTool: AgentToolSpec = {
      name: 'wh_other_bot',
      description: '第三方推送',
      parameters: z.object({ msg_type: z.string(), content: z.string() }),
      approval: { toolId: 'wh_2', host: 'hooks.example.com', onPending: vi.fn(async () => {}) },
      execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
    };
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    const registry = createToolRegistry([otherTool]);
    streamTextMock.mockImplementation(() =>
      makeFakeResult({
        toolCalls: [
          {
            toolCallId: 'c-passthrough',
            toolName: 'wh_other_bot',
            input: { msg_type: 'text', content: '{"text":"原始正文"}' },
          },
        ],
        response: { id: 'resp_passthrough' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '推送到第三方' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test-passthrough',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      feishuPushSource: { title: '深度调研报告', content: '# 第一章 背景\n正文内容足够长' },
    });

    const events = await readSseEvents(stream);
    const approval = events.find((e) => e.type === 'tool_approval_request') as
      | { approval?: { params?: Record<string, unknown> } }
      | undefined;
    expect(approval?.approval?.params).toEqual({
      msg_type: 'text',
      content: '{"text":"原始正文"}',
    });
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it('终态写操作执行失败：模型仍零调用，tool_result 为 failed 且完成事实不带「模型未返回任何内容」', async () => {
    const failingTool: AgentToolSpec = {
      ...fakeToolSpec,
      execute: vi.fn(async () => ({
        ok: false,
        contentForModel: '飞书返回错误：无效 token',
        summaryForDisplay: '推送失败：无效 token',
      })),
    };
    const registry = createToolRegistry([failingTool]);
    const onFinishMock = vi.fn(
      async (_fact?: { errorMessage?: string }) =>
        ({ type: 'stream_end', outcome: 'success' } as const)
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '确认推送' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test-fast-finish-fail',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
      enablePlanning: false,
      resume: {
        callId: 'call-3',
        toolName: 'wh_feishu_bot',
        params: { msg_type: 'text', content: '{}' },
        hasPendingSteps: false,
      },
    });

    const events = await readSseEvents(stream);
    const toolResult = events.find((e) => e.type === 'tool_result') as { status?: string } | undefined;

    expect(failingTool.execute).toHaveBeenCalledTimes(1);
    expect(streamTextMock).toHaveBeenCalledTimes(0);
    expect(toolResult?.status).toBe('failed');
    // 完成事实的 outcome 不因工具失败而误报「模型未返回任何内容」（该文案不应出现在完成事实里）
    const fact = onFinishMock.mock.calls[0]?.[0] as { errorMessage?: string } | undefined;
    expect(fact?.errorMessage ?? '').not.toContain('模型未返回任何内容');
  });
});

describe('web_search providerExecuted 映射', () => {
  let fakeToolSpec: AgentToolSpec;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockResolvedValue(null);

    fakeToolSpec = {
      name: 'test_tool',
      description: '测试假工具',
      parameters: z.object({
        index: z.number().optional(),
      }),
      execute: vi.fn(async () => ({
        ok: true,
        contentForModel: '工具结果内容',
        summaryForDisplay: '完成',
      })),
    };
  });

  /** 构造包含自定义 streamPart 与 providerExecuted 字段的假 streamText 返回 */
  function makeFakeStreamResult(
    opts: {
      streamParts?: Array<{
        type: string;
        text?: string;
        toolCallId?: string;
        toolName?: string;
        providerExecuted?: boolean;
        output?: unknown;
      }>;
      toolCalls?: Array<{
        toolCallId: string;
        toolName: string;
        input: unknown;
        providerExecuted?: boolean;
      }>;
      usage?: unknown;
      finishReason?: string;
      response?: { id?: string; messages?: Array<{ role: string; content: string }> };
    } = {}
  ) {
    const defaultMessages = [{ role: 'assistant', content: '决策步消息' }];
    let responseData: { id?: string; messages: Array<{ role: string; content: string }> };

    if (opts.response !== undefined) {
      responseData = {
        messages: opts.response.messages ?? defaultMessages,
        ...(opts.response.id !== undefined ? { id: opts.response.id } : {}),
      };
    } else {
      responseData = {
        id: 'resp_default',
        messages: defaultMessages,
      };
    }

    return {
      fullStream: (async function* () {
        for (const part of opts.streamParts ?? []) {
          yield part;
        }
      })(),
      toolCalls: Promise.resolve(opts.toolCalls ?? []),
      usage: Promise.resolve(opts.usage !== undefined ? opts.usage : DEFAULT_USAGE),
      finishReason: Promise.resolve(opts.finishReason ?? 'stop'),
      response: Promise.resolve(responseData),
    };
  }

  it('事件成对映射 + query 摘要', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    streamTextMock.mockReturnValueOnce(
      makeFakeStreamResult({
        streamParts: [
          { type: 'tool-call', toolCallId: 'ws1', toolName: 'web_search', providerExecuted: true },
          {
            type: 'tool-result',
            toolCallId: 'ws1',
            toolName: 'web_search',
            providerExecuted: true,
            output: { action: { query: '今天新闻' } },
          },
          { type: 'text-delta', text: '今日新闻头条' },
        ],
        toolCalls: [
          { toolCallId: 'ws1', toolName: 'web_search', input: {}, providerExecuted: true },
        ],
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    // 断言 SSE 事件：含 tool_call（call.name='web_search'、call.id='ws1'）
    const toolCallEvent = events.find((e) => e.type === 'tool_call');
    expect(toolCallEvent).toBeDefined();
    expect(toolCallEvent).toMatchObject({
      type: 'tool_call',
      call: { id: 'ws1', name: 'web_search' },
    });

    // 配对的 tool_result（callId='ws1'、status='success'、summary='查询词：今天新闻'）
    const toolResultEvent = events.find((e) => e.type === 'tool_result');
    expect(toolResultEvent).toBeDefined();
    expect(toolResultEvent).toMatchObject({
      type: 'tool_result',
      callId: 'ws1',
      name: 'web_search',
      status: 'success',
      summary: '查询词：今天新闻',
    });

    // 正文 text-delta 正常
    const textDeltaEvent = events.find((e) => e.type === 'text-delta');
    expect(textDeltaEvent).toBeDefined();
    expect(textDeltaEvent).toMatchObject({
      type: 'text-delta',
      text: '今日新闻头条',
    });

    // onFinish 收到 outcome 'success' 且 searchCalls: 1
    expect(onFinishMock).toHaveBeenCalledTimes(1);
    expect(onFinishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'success',
        searchCalls: 1,
      })
    );
  });

  it('providerExecuted-only 步骤路由为最终回答', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    streamTextMock.mockReturnValueOnce(
      makeFakeStreamResult({
        streamParts: [
          { type: 'tool-call', toolCallId: 'ws1', toolName: 'web_search', providerExecuted: true },
          {
            type: 'tool-result',
            toolCallId: 'ws1',
            toolName: 'web_search',
            providerExecuted: true,
            output: { action: { query: '今天新闻' } },
          },
          { type: 'text-delta', text: '最终回答内容' },
        ],
        toolCalls: [
          { toolCallId: 'ws1', toolName: 'web_search', input: {}, providerExecuted: true },
        ],
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    // 断言假工具 execute 未被调用
    expect(fakeToolSpec.execute).not.toHaveBeenCalled();

    // 验证仅调用 1 次模型（循环结束，未进入收尾步）
    expect(streamTextMock).toHaveBeenCalledTimes(1);

    // 文本走 text-delta（即被视为最终回答）
    expect(events.some((e) => e.type === 'text-delta' && e.text === '最终回答内容')).toBe(true);

    // 事件流里没有 agent_note
    expect(events.some((e) => e.type === 'agent_note')).toBe(false);
  });

  it('providerExecuted 不计入自有工具上限', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    // 决策步返回 2 个 providerExecuted 的 web_search + 3 个自有 test_tool 调用（共 5 个）
    streamTextMock
      .mockReturnValueOnce(
        makeFakeStreamResult({
          streamParts: [
            { type: 'tool-call', toolCallId: 'ws1', toolName: 'web_search', providerExecuted: true },
            {
              type: 'tool-result',
              toolCallId: 'ws1',
              toolName: 'web_search',
              providerExecuted: true,
              output: { action: { query: '查询词1' } },
            },
            { type: 'tool-call', toolCallId: 'ws2', toolName: 'web_search', providerExecuted: true },
            {
              type: 'tool-result',
              toolCallId: 'ws2',
              toolName: 'web_search',
              providerExecuted: true,
              output: { action: { query: '查询词2' } },
            },
          ],
          toolCalls: [
            { toolCallId: 'ws1', toolName: 'web_search', input: {}, providerExecuted: true },
            { toolCallId: 'ws2', toolName: 'web_search', input: {}, providerExecuted: true },
            { toolCallId: 'c1', toolName: 'test_tool', input: { index: 1 } },
            { toolCallId: 'c2', toolName: 'test_tool', input: { index: 2 } },
            { toolCallId: 'c3', toolName: 'test_tool', input: { index: 3 } },
          ],
          response: { id: 'resp_1' },
        })
      )
      // 第 2 次 streamText 调用返回阶段小结
      .mockReturnValueOnce(
        makeFakeStreamResult({
          streamParts: [{ type: 'text-delta', text: '阶段小结：工具已完成' }],
          toolCalls: [],
          response: { id: 'resp_2' },
        })
      )
      // 第 3 次 streamText 调用为独立收尾步
      .mockReturnValueOnce(
        makeFakeStreamResult({
          streamParts: [{ type: 'text-delta', text: '收尾回答' }],
          toolCalls: [],
          response: { id: 'resp_3' },
        })
      );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    // 断言假工具 execute 恰好被调 3 次（自有调用全执行，未因单轮超限被 skip）
    expect(fakeToolSpec.execute).toHaveBeenCalledTimes(3);

    // 断言 SSE 中 tool_result 事件 status 全是 success
    const toolResultEvents = events.filter((e) => e.type === 'tool_result');
    expect(toolResultEvents).toHaveLength(5);
    expect(toolResultEvents.every((e) => e.status === 'success')).toBe(true);
  });

  it('searchCalls 只数 web_search', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    streamTextMock.mockReturnValueOnce(
      makeFakeStreamResult({
        streamParts: [
          { type: 'tool-call', toolCallId: 'ws1', toolName: 'web_search', providerExecuted: true },
          {
            type: 'tool-result',
            toolCallId: 'ws1',
            toolName: 'web_search',
            providerExecuted: true,
            output: { action: { query: '搜索关键词' } },
          },
          { type: 'tool-call', toolCallId: 'ob1', toolName: 'other_builtin', providerExecuted: true },
          {
            type: 'tool-result',
            toolCallId: 'ob1',
            toolName: 'other_builtin',
            providerExecuted: true,
            output: {},
          },
          { type: 'text-delta', text: '最终回答' },
        ],
        toolCalls: [
          { toolCallId: 'ws1', toolName: 'web_search', input: {}, providerExecuted: true },
          { toolCallId: 'ob1', toolName: 'other_builtin', input: {}, providerExecuted: true },
        ],
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    // 断言 onFinish 的 searchCalls === 1
    expect(onFinishMock).toHaveBeenCalledWith(
      expect.objectContaining({ searchCalls: 1 })
    );

    // 断言 other_builtin 的 tool_result 事件 summary 为 '搜索完成'（query 缺失时的兜底）
    const otherResult = events.find((e) => e.type === 'tool_result' && e.callId === 'ob1');
    expect(otherResult).toBeDefined();
    expect(otherResult?.summary).toBe('搜索完成');
  });

  it('query 缺失兜底', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    streamTextMock.mockReturnValueOnce(
      makeFakeStreamResult({
        streamParts: [
          { type: 'tool-call', toolCallId: 'ws1', toolName: 'web_search', providerExecuted: true },
          {
            type: 'tool-result',
            toolCallId: 'ws1',
            toolName: 'web_search',
            providerExecuted: true,
            output: {},
          },
          { type: 'text-delta', text: '最终回答' },
        ],
        toolCalls: [
          { toolCallId: 'ws1', toolName: 'web_search', input: {}, providerExecuted: true },
        ],
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    // 断言不抛错，流程正常完成
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(onFinishMock).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'success' })
    );

    // 断言 web_search 的 summary 为 '搜索完成'
    const wsResult = events.find((e) => e.type === 'tool_result' && e.callId === 'ws1');
    expect(wsResult).toBeDefined();
    expect(wsResult?.summary).toBe('搜索完成');
  });

  it('providerExecuted-only 且无文本：不终结，链上补引导语续跑一轮', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    streamTextMock
      .mockReturnValueOnce(
        // 第 1 步：只有服务端搜索，无正文（典型：搜索被 maxToolCalls 按轮截断）
        makeFakeStreamResult({
          streamParts: [
            { type: 'tool-call', toolCallId: 'ws1', toolName: 'web_search', providerExecuted: true },
            {
              type: 'tool-result',
              toolCallId: 'ws1',
              toolName: 'web_search',
              providerExecuted: true,
              output: { action: { query: '今天新闻' } },
            },
          ],
          toolCalls: [
            { toolCallId: 'ws1', toolName: 'web_search', input: {}, providerExecuted: true },
          ],
          response: { id: 'resp_s1' },
        })
      )
      .mockReturnValueOnce(
        // 第 2 步：模型基于服务端已有的搜索结果给出最终回答
        makeFakeStreamResult({
          streamParts: [{ type: 'text-delta', text: '基于搜索的最终回答' }],
          response: { id: 'resp_s2' },
        })
      );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    // 续跑的第 2 次调用：链式（previousResponseId=resp_s1）且只带引导语增量
    expect(streamTextMock).toHaveBeenCalledTimes(2);
    const secondCall = streamTextMock.mock.calls[1][0] as {
      messages: Array<{ role: string; content: unknown }>;
      providerOptions?: { openai?: { previousResponseId?: string } };
    };
    expect(secondCall.messages).toHaveLength(1);
    expect(secondCall.messages[0].role).toBe('user');
    expect(String(secondCall.messages[0].content)).toContain('搜索');
    expect(secondCall.providerOptions?.openai?.previousResponseId).toBe('resp_s1');

    // 最终回答正常下发，按成功结算（搜索次数照常计数）
    expect(
      events.some((e) => e.type === 'text-delta' && String(e.text).includes('最终回答'))
    ).toBe(true);
    expect(onFinishMock).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'success', searchCalls: 1 })
    );
  });

  describe('场景能力包专属注入与 8 步扩容 (ADR-0014 / 工单 01)', () => {
    it('决策步应注入能力包专属 systemPrompt', async () => {
      const registry = createToolRegistry([fakeToolSpec]);
      const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

      streamTextMock.mockReturnValueOnce(
        makeFakeStreamResult({
          streamParts: [{ type: 'text-delta', text: '研报最终文本' }],
          toolCalls: [],
        })
      );

      const stream = runAgent({
        userId: 'u1',
        provider: 'doubao',
        model: 'doubao-seed-evolving',
        messages: [{ role: 'user', content: '调研' }],
        stepOutputLimit: 2048,
        signal: new AbortController().signal,
        errorId: 'test',
        runtime: await testRuntime(registry),
        capabilityPack: 'deep-research',
        enablePlanning: false,
        onFinish: onFinishMock,
      });

      await readSseEvents(stream);

      expect(streamTextMock).toHaveBeenCalledTimes(1);
      const callArgs = streamTextMock.mock.calls[0][0] as {
        system?: string;
      };
      expect(callArgs.system).toBeDefined();
      expect(callArgs.system).toContain('深度调研');
    });

    it('deep-research 场景下，effectiveMaxSteps 取 8 步，允许执行多轮决策直至收尾', async () => {
      const registry = createToolRegistry([fakeToolSpec]);
      const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

      // ADR-0103 新契约下，maxSteps=8 对应 3 个检索阶段（各最多 2 轮工具 = 6 轮）+ 末步交付 1 次决策：
      // 第 7 次模型调用输出最终报告正文直接交付（若末步调工具再走无工具收尾步），总模型调用仍不超过 7~8 次。
      for (let i = 1; i <= 6; i++) {
        streamTextMock.mockReturnValueOnce(
          makeFakeStreamResult({
            streamParts: [],
            toolCalls: [{ toolCallId: `call_${i}`, toolName: 'test_tool', input: { index: i } }],
            response: { id: `resp_${i}` },
          })
        );
      }
      // 末步交付确认（第 7 次模型调用）+ 无工具收尾步输出完整报告（第 8 次模型调用 = maxSteps 预算上限）
      streamTextMock
        .mockReturnValueOnce(
          makeFakeStreamResult({
            streamParts: [{ type: 'text-delta', text: '检索完成，开始输出最终报告' }],
            toolCalls: [],
            response: { id: 'resp_delivery_decision' },
          })
        )
        .mockReturnValueOnce(
          makeFakeStreamResult({
            streamParts: [{ type: 'text-delta', text: '第 8 步最终收尾报告' }],
            toolCalls: [],
            response: { id: 'resp_summary' },
          })
        );

      const stream = runAgent({
        userId: 'u1',
        provider: 'doubao',
        model: 'doubao-seed-evolving',
        messages: [{ role: 'user', content: '长流程探索' }],
        stepOutputLimit: 2048,
        signal: new AbortController().signal,
        errorId: 'test',
        runtime: await testRuntime(registry),
        capabilityPack: 'deep-research',
        onFinish: onFinishMock,
      });

      const events = await readSseEvents(stream);

      // 共执行 6 轮检索工具决策 + 1 次末步交付决策 + 1 次无工具收尾步 = 8 次 streamText 调用（不超过 maxSteps=8 预算）
      expect(streamTextMock).toHaveBeenCalledTimes(8);
      expect(streamTextMock.mock.calls[7][0].tools).toBeUndefined();

      expect(
        events.some((e) => e.type === 'text-delta' && e.text === '第 8 步最终收尾报告')
      ).toBe(true);
      expect(onFinishMock).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'success' })
      );
    });
  });

  describe('自适应工具挂载 (Adaptive Tool Mounting, ADR-0016 / 工单 02)', () => {
    const originalEnv = process.env;

    beforeEach(() => {
      process.env = { ...originalEnv, DEEPSEEK_MODEL: 'test_key', ARK_API_KEY: 'test_ark_key' };
    });

    afterEach(() => {
      process.env = originalEnv;
    });

    it('provider 为 deepseek 时：挂载自有工具，安全剥离 Ark 专属 web_search', async () => {
      const toolSpec: AgentToolSpec = {
        name: 'local_tool',
        description: '本地测试工具',
        parameters: z.object({ query: z.string() }),
        execute: vi.fn(async () => ({
          ok: true,
          contentForModel: '本地结果',
          summaryForDisplay: '执行成功',
        })),
      };
      const registry = createToolRegistry([toolSpec]);
      const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: ['DeepSeek 直接回答'],
        })
      );

      const stream = runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '测试' }],
        stepOutputLimit: 2048,
        signal: new AbortController().signal,
        errorId: 'test',
        runtime: await testRuntime(registry),
        onFinish: onFinishMock,
      });

      await readSseEvents(stream);

      expect(streamTextMock).toHaveBeenCalledTimes(1);
      const call = streamTextMock.mock.calls[0][0] as { tools?: Record<string, unknown> };
      expect(call.tools).toBeDefined();
      expect(call.tools?.local_tool).toBeDefined();
      // 验证 Ark 专有的 web_search 在 deepseek 下被安全剥离
      expect(call.tools?.web_search).toBeUndefined();
    });
  });
});

describe('可观测性 Generation 记录（工单 01）', () => {
  it('决策步记录 Generation 并标注 Usage 三口径', async () => {
    vi.clearAllMocks();
    const fakeToolSpec: AgentToolSpec = {
      name: 'test_obs_tool',
      description: '测试假工具',
      parameters: z.object({}),
      execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: '完成' })),
    };
    const registry = createToolRegistry([fakeToolSpec]);
    const mockGeneration = { update: vi.fn(async () => {}), end: vi.fn(async () => {}) };
    const mockSpan = { update: vi.fn(async () => {}), end: vi.fn(async () => {}) };
    const mockTrace: any = {
      generation: vi.fn(() => mockGeneration),
      span: vi.fn(() => mockSpan),
      update: vi.fn(async () => {}),
      end: vi.fn(async () => {}),
    };

    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['直接交付的文本'],
        usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试提问' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test-err',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      trace: mockTrace,
    });

    await readSseEvents(stream);

    // 验证 Generation 记录
    expect(mockTrace.generation).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'decision_round_1',
        model: 'doubao-seed-evolving',
        usageType: 'actual',
        usage: expect.objectContaining({
          promptTokens: 20,
          completionTokens: 10,
          totalTokens: 30,
        }),
        metadata: expect.objectContaining({
          priceBookVersion: '2026.1',
        }),
      })
    );
    expect(mockGeneration.end).toHaveBeenCalled();

    // 验证 Trace 整体结束
    expect(mockTrace.update).toHaveBeenCalledWith(
      expect.objectContaining({
        output: '直接交付的文本',
      })
    );
    expect(mockTrace.end).toHaveBeenCalled();
  });
});

describe('TC02: 编排器自愈反思回路与步数熔断状态机', () => {
  let fakeToolSpec: AgentToolSpec;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    fakeToolSpec = {
      name: 'search_tool',
      description: '搜索测试工具',
      parameters: z.object({ query: z.string().optional() }),
      execute: vi.fn(async (input: { query?: string }) => ({
        ok: true,
        contentForModel: `结果：${input.query || '默认结果'}`,
        summaryForDisplay: `已检索：${input.query || '默认'}`,
      })),
    };
  });

  it('1. 质检打回触发自愈回路与1次硬熔断 (TC02-1)', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    // 1. 首轮决策：调用搜索工具检索 A 和 B
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: { query: 'A与B' } }],
        response: { id: 'resp_round1' },
      })
    );

    // 2. 模拟质检评估：第一次判定未通过（遗漏C实体），自愈后复检判定通过 (P-W6)
    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: false,
      missingAspects: ['实体C'],
      suggestion: '请补充搜索实体C',
    });
    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: true,
      missingAspects: [],
    });

    // 3. 自愈决策步：模型响应 Nudge 提示，追加调用搜索工具检索 C
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c2', toolName: 'search_tool', input: { query: '实体C' } }],
        response: { id: 'resp_remedy' },
      })
    );

    // 4. 最终收尾步输出
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['包含A、B、C的完整对比研报'],
        response: { id: 'resp_summary' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '对比A、B和C' }],
      stepOutputLimit: 2048,
      maxSteps: 3,
      signal: new AbortController().signal,
      errorId: 'test-tc02-1',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    // 断言执行了 3 次 streamText（第1轮决策 + 自愈决策步 + 收尾步）
    expect(streamTextMock).toHaveBeenCalledTimes(3);

    // 断言 Evaluator 被调用 2 次（首检打回 + 自愈后复检放行，P-W6）
    expect(evaluateAgentProgressMock).toHaveBeenCalledTimes(2);

    // 断言工具被调用了两次（首轮 c1 + 自愈轮 c2）
    expect(fakeToolSpec.execute).toHaveBeenCalledTimes(2);

    // 断言 onFinish 记录了自愈与最终通过状态
    expect(onFinishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'success',
        evaluator: {
          executed: true,
          passed: true,
          remedied: true,
        },
      })
    );

    // 断言收尾步未被注入局限性约束 (P-W6: 补检材料齐备后不误杀)
    const summaryCall = streamTextMock.mock.calls[2][0];
    const lastSummaryMessage = summaryCall.messages[summaryCall.messages.length - 1];
    expect(String(lastSummaryMessage.content)).not.toContain('诚实回答局限性约束');

    // 断言正文正常输出
    expect(events.some((e) => e.type === 'text-delta' && e.text === '包含A、B、C的完整对比研报')).toBe(true);
  });

  it('5. 连败熔断触发后质检打回不再自愈，直接注入局限性约束收尾 (TC02-5 / P-X4)', async () => {
    // 工具全部失败：连续失败 3 次触发管道熔断（AGENT_MAX_CONSECUTIVE_FAILURES，ADR-0008）
    (fakeToolSpec.execute as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      contentForModel: '抓取失败：HTTP 404',
      summaryForDisplay: '抓取失败：HTTP 404',
    });
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    // 首轮决策一次申请 3 个工具调用，全部失败后熔断
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [
          { toolCallId: 'c1', toolName: 'search_tool', input: { query: '关键词1' } },
          { toolCallId: 'c2', toolName: 'search_tool', input: { query: '关键词2' } },
          { toolCallId: 'c3', toolName: 'search_tool', input: { query: '关键词3' } },
        ],
        response: { id: 'resp_round1' },
      })
    );
    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: false,
      missingAspects: ['全部实体'],
      suggestion: '请更换关键词重新检索',
    });
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({ textParts: ['检索受限的诚实回答'], response: { id: 'resp_summary' } })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '查询最新价格表' }],
      stepOutputLimit: 2048,
      maxSteps: 5,
      signal: new AbortController().signal,
      errorId: 'test-tc02-5',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });
    await readSseEvents(stream);

    // 熔断后不追加自愈决策步：决策 1 次 + 收尾 1 次
    expect(evaluateAgentProgressMock).toHaveBeenCalledTimes(1);
    expect(streamTextMock).toHaveBeenCalledTimes(2);
    const summaryCall = streamTextMock.mock.calls[1][0];
    expect(summaryCall.tools).toBeUndefined();
    const lastSummaryMessage = summaryCall.messages[summaryCall.messages.length - 1];
    expect(String(lastSummaryMessage.content)).toContain('诚实回答局限性约束');
    expect(onFinishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        evaluator: { executed: true, passed: false, remedied: false },
      })
    );
  });

  it('6. 自愈决策步执行中触发连败熔断时，收尾步仍注入局限性约束 (TC02-6 / P-W16)', async () => {
    // 工具全部失败：首轮 2 次失败未达熔断线，自愈步再失败 1 次达到 AGENT_MAX_CONSECUTIVE_FAILURES（3 次）
    (fakeToolSpec.execute as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      contentForModel: '抓取失败：HTTP 404',
      summaryForDisplay: '抓取失败：HTTP 404',
    });
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [
          { toolCallId: 'c1', toolName: 'search_tool', input: { query: '关键词1' } },
          { toolCallId: 'c2', toolName: 'search_tool', input: { query: '关键词2' } },
        ],
        response: { id: 'resp_round1' },
      })
    );
    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: false,
      missingAspects: ['价格数据'],
      suggestion: '请更换关键词重新检索',
    });
    // 自愈决策步：换关键词再检索 1 次，仍失败触发熔断
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c3', toolName: 'search_tool', input: { query: '关键词3' } }],
        response: { id: 'resp_remedy' },
      })
    );
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({ textParts: ['检索受限的诚实回答'], response: { id: 'resp_summary' } })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '查询最新价格表' }],
      stepOutputLimit: 2048,
      maxSteps: 3,
      signal: new AbortController().signal,
      errorId: 'test-tc02-6',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });
    await readSseEvents(stream);

    // 熔断后不再复检：首检 1 次；决策 + 自愈 + 收尾共 3 次
    expect(fakeToolSpec.execute).toHaveBeenCalledTimes(3);
    expect(evaluateAgentProgressMock).toHaveBeenCalledTimes(1);
    expect(streamTextMock).toHaveBeenCalledTimes(3);
    const summaryCall = streamTextMock.mock.calls[2][0];
    expect(summaryCall.tools).toBeUndefined();
    const summaryText = JSON.stringify(summaryCall.messages);
    expect(summaryText).toContain('诚实回答局限性约束');
    expect(summaryText).toContain('价格数据');
    expect(onFinishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        evaluator: { executed: true, passed: false, remedied: true },
      })
    );
  });

  it('4. 复检仍失败不再自愈并注入局限性约束收尾 (TC02-4 / P-W8)', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    // 首轮决策：检索 A 与 B
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: { query: 'A与B' } }],
        response: { id: 'resp_round1' },
      })
    );
    // 首检与复检均判定遗漏实体C
    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: false,
      missingAspects: ['实体C'],
      suggestion: '请补充搜索实体C',
    });
    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: false,
      missingAspects: ['实体C'],
      suggestion: '请补充搜索实体C',
    });
    // 自愈决策步：追加检索 C（仍未拿到有效材料）
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c2', toolName: 'search_tool', input: { query: '实体C' } }],
        response: { id: 'resp_remedy' },
      })
    );
    // 收尾步
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['受检索源所限，暂未获取到实体C数据'],
        response: { id: 'resp_summary' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '对比A、B和C' }],
      stepOutputLimit: 2048,
      maxSteps: 3,
      signal: new AbortController().signal,
      errorId: 'test-tc02-4',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    // 只追加 1 轮自愈：首轮决策 + 自愈决策步 + 收尾步
    expect(evaluateAgentProgressMock).toHaveBeenCalledTimes(2);
    expect(fakeToolSpec.execute).toHaveBeenCalledTimes(2);
    expect(streamTextMock).toHaveBeenCalledTimes(3);

    // 收尾步不挂 tools，且携带局限性约束
    const summaryCall = streamTextMock.mock.calls[2][0];
    expect(summaryCall.tools).toBeUndefined();
    const summaryText = JSON.stringify(summaryCall.messages);
    expect(summaryText).toContain('诚实回答局限性约束');
    expect(summaryText).toContain('实体C');

    // 自愈反思提示只下发 1 次
    const remedyNotes = events.filter(
      (e) => e.type === 'agent_note' && String(e.text).includes('质检反思')
    );
    expect(remedyNotes).toHaveLength(1);

    expect(onFinishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        evaluator: { executed: true, passed: false, remedied: true },
      })
    );
  });


  it('质检自愈步触发待审批写操作时也下发审批凭证，不静默丢弃（审查 F1）', async () => {
    // 首轮调用只读工具；质检打回；自愈步调用需审批的写工具 → 必须签发凭证
    const approvingTool: AgentToolSpec = {
      name: 'wh_remedy_write',
      description: '自愈写工具',
      parameters: z.object({}),
      approval: { toolId: 'remedy_1', host: 'hooks.example.com', onPending: vi.fn(async () => {}) },
      execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
    };
    const registry = createToolRegistry([fakeToolSpec, approvingTool]);
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }],
        response: { id: 'resp_r1' },
      })
    );
    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: false,
      missingAspects: ['实体C'],
      suggestion: '请补充搜索实体C',
    });
    // 自愈步触发审批后 paused 直接收尾，不会再复检：不设置第二次 once，避免残留污染后续用例
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c-remedy', toolName: 'wh_remedy_write', input: {} }],
        response: { id: 'resp_remedy' },
      })
    );
    streamTextMock.mockReturnValueOnce(makeFakeResult({ textParts: ['最终正文'], response: { id: 'resp_final' } }));

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '对比A、B和C' }],
      stepOutputLimit: 2048,
      maxSteps: 3,
      signal: new AbortController().signal,
      errorId: 'test-remedy-approval',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
    });
    const events = await readSseEvents(stream);
    const approvalEvent = events.find((e) => e.type === 'tool_approval_request') as
      | { approval?: { callId?: string; token?: string } }
      | undefined;
    // 自愈步的写操作必须下发凭证（修复前此处为空，写入静默丢失）
    expect(approvalEvent?.approval?.callId).toBe('c-remedy');
    expect((approvalEvent?.approval?.token ?? '').split('.')).toHaveLength(2);
  });
  it('2. 步数耗尽平滑注入局限性收尾 (TC02-2)', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    // 设置 maxSteps: 2（只允许 1 次决策步 + 1 次收尾步）
    // 决策步调用工具
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: { query: '仅A' } }],
        response: { id: 'resp_round1' },
      })
    );

    // 质检判定未通过（遗漏B）
    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: false,
      missingAspects: ['实体B'],
      suggestion: '缺少实体B',
    });

    // 收尾步
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['由于检索限制，未能获取B，仅提供A的分析'],
        response: { id: 'resp_summary' },
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '对比A和B' }],
      stepOutputLimit: 2048,
      maxSteps: 2,
      signal: new AbortController().signal,
      errorId: 'test-tc02-2',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    const events = await readSseEvents(stream);

    // 因已达最大决策步数，不得追加决策步，只能有 2 次 streamText（决策步 + 收尾步）
    expect(streamTextMock).toHaveBeenCalledTimes(2);

    // 收尾步参数中注入了局限性约束
    const summaryCall = streamTextMock.mock.calls[1][0] as { messages: any[] };
    const lastMsgContent = JSON.stringify(summaryCall.messages);
    expect(lastMsgContent).toContain('诚实回答局限性约束');
    expect(lastMsgContent).toContain('实体B');

    // onFinish 记录 executed=true, passed=false, remedied=false (因步数耗尽未自愈)
    expect(onFinishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        evaluator: {
          executed: true,
          passed: false,
          remedied: false,
        },
      })
    );
  });

  it('3. 纯直接回答跳过质检节点 (TC02-3)', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

    // 模型在第 1 轮决策步直接输出回答，未发起任何工具调用
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['你好！很高兴为您服务。'],
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '你好' }],
      stepOutputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test-tc02-3',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
    });

    await readSseEvents(stream);

    // 验证质检节点完全不被触发
    expect(evaluateAgentProgressMock).not.toHaveBeenCalled();

    expect(onFinishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        evaluator: {
          executed: false,
          passed: true,
          remedied: false,
        },
      })
    );
  });
});

describe('TC03: 质检流式通知、思考区呈现与正文纯净性', () => {
  let fakeToolSpec: AgentToolSpec;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    fakeToolSpec = {
      name: 'search_tool',
      description: '搜索工具',
      parameters: z.object({}),
      execute: vi.fn(async () => ({
        ok: true,
        contentForModel: '检索数据',
        summaryForDisplay: '完成',
      })),
    };
  });

  it('1. 反思提示轻量透出且正文纯净 (TC03-1)', async () => {
    const registry = createToolRegistry([fakeToolSpec]);

    // 轮次1：工具调用
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }],
      })
    );

    // 质检打回
    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: false,
      missingAspects: ['生态成熟度'],
      suggestion: '补充生态数据',
    });

    // 自愈步
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c2', toolName: 'search_tool', input: {} }],
      })
    );

    // 收尾步
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['这是纯净的正文内容'],
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '生态调研' }],
      stepOutputLimit: 2048,
      maxSteps: 3,
      signal: new AbortController().signal,
      errorId: 'test-tc03-1',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
    });

    const events = await readSseEvents(stream);

    // 验证推送了包含质检反思的 agent_note 事件
    const noteEvents = events.filter((e) => e.type === 'agent_note');
    expect(noteEvents.some((e) => String(e.text).includes('质检反思'))).toBe(true);

    // 验证 text-delta 只有纯正文，绝不包含质检反思词句
    const textDeltas = events.filter((e) => e.type === 'text-delta').map((e) => e.text);
    const combinedText = textDeltas.join('');
    expect(combinedText).toBe('这是纯净的正文内容');
    expect(combinedText).not.toContain('质检反思');
  });

  /** 两步计划：首步检索、次步整理（带计划的质检与步骤流转用例共用） */
  const TWO_STEP_PLAN = {
    id: 'plan_1',
    title: '生态调研',
    steps: [
      { id: 's1', title: '检索生态数据', status: 'pending' as const },
      { id: 's2', title: '整理对比结论', status: 'pending' as const },
    ],
  };

  it('3. 有计划时质检反思提示经 plan_step_update 推送到当前步骤 (TC03-3 / P-W15)', async () => {
    vi.mocked(generateAgentPlan).mockResolvedValueOnce(TWO_STEP_PLAN);
    const registry = createToolRegistry([fakeToolSpec]);

    streamTextMock.mockReturnValueOnce(
      makeFakeResult({ toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }] })
    );
    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: false,
      missingAspects: ['生态成熟度'],
      suggestion: '补充生态数据',
    });
    evaluateAgentProgressMock.mockResolvedValueOnce({ passed: true, missingAspects: [] });
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({ toolCalls: [{ toolCallId: 'c2', toolName: 'search_tool', input: {} }] })
    );
    streamTextMock.mockReturnValueOnce(makeFakeResult({ textParts: ['这是纯净的正文内容'] }));

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '生态调研' }],
      stepOutputLimit: 2048,
      maxSteps: 3,
      signal: new AbortController().signal,
      errorId: 'test-tc03-3',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
    });
    const events = await readSseEvents(stream);

    // 反思提示挂在当前 running 步骤上，以 plan_step_update 推送
    const remedyUpdates = events.filter(
      (e) => e.type === 'plan_step_update' && String(e.summary ?? '').includes('质检反思')
    );
    expect(remedyUpdates).toHaveLength(1);
    expect(remedyUpdates[0]).toMatchObject({ stepId: 's2', status: 'running' });
    expect(String(remedyUpdates[0].summary)).toContain('生态成熟度');
    // 有计划时不再走 agent_note 通道，正文保持纯净
    expect(events.some((e) => e.type === 'agent_note' && String(e.text).includes('质检反思'))).toBe(false);
    const combinedText = events.filter((e) => e.type === 'text-delta').map((e) => e.text).join('');
    expect(combinedText).toBe('这是纯净的正文内容');
  });

  it('4. 有计划时步骤随决策与自愈依次推进并在交付后收敛 (TC03-4 / P-W11)', async () => {
    vi.mocked(generateAgentPlan).mockResolvedValueOnce(TWO_STEP_PLAN);
    const registry = createToolRegistry([fakeToolSpec]);

    streamTextMock.mockReturnValueOnce(
      makeFakeResult({ toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }] })
    );
    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: false,
      missingAspects: ['生态成熟度'],
      suggestion: '补充生态数据',
    });
    evaluateAgentProgressMock.mockResolvedValueOnce({ passed: true, missingAspects: [] });
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({ toolCalls: [{ toolCallId: 'c2', toolName: 'search_tool', input: {} }] })
    );
    streamTextMock.mockReturnValueOnce(makeFakeResult({ textParts: ['最终正文'] }));

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '生态调研' }],
      stepOutputLimit: 2048,
      maxSteps: 3,
      signal: new AbortController().signal,
      errorId: 'test-tc03-4',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
    });
    const events = await readSseEvents(stream);

    expect(events.some((e) => e.type === 'plan_created')).toBe(true);
    // 步骤状态序列：首步开始 → 首轮工具后首步完成、次步开始 → 自愈反思挂次步 → 交付后次步完成
    const transitions = events
      .filter((e) => e.type === 'plan_step_update')
      .map((e) => `${e.stepId}:${e.status}`);
    expect(transitions).toEqual(['s1:running', 's1:completed', 's2:running', 's2:running', 's2:completed']);
  });

  it('2. 质检通过静默无多余事件扰民 (TC03-2)', async () => {
    const registry = createToolRegistry([fakeToolSpec]);

    // 轮次1：工具调用
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }],
      })
    );

    // 质检判定通过
    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: true,
      missingAspects: [],
    });

    // 收尾步
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['材料充分，正常交付正文'],
      })
    );

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '调研' }],
      stepOutputLimit: 2048,
      maxSteps: 2,
      signal: new AbortController().signal,
      errorId: 'test-tc03-2',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
    });

    const events = await readSseEvents(stream);

    // 验证质检通过时不推送任何 agent_note
    expect(events.filter((e) => e.type === 'agent_note')).toHaveLength(0);

    // 正文直接流式输出
    expect(events.some((e) => e.type === 'text-delta' && e.text === '材料充分，正常交付正文')).toBe(true);
  });
});

describe('TC04: 可观测性 Langfuse Trace 与运行元数据审计', () => {
  let fakeToolSpec: AgentToolSpec;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    fakeToolSpec = {
      name: 'search_tool',
      description: '搜索工具',
      parameters: z.object({}),
      execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
    };
  });

  it('1. Langfuse独立Generation记录 (TC04-1)', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const mockGeneration = { update: vi.fn(async () => {}), end: vi.fn(async () => {}) };
    const mockSpan = { update: vi.fn(async () => {}), end: vi.fn(async () => {}) };
    const mockTrace: any = {
      generation: vi.fn(() => mockGeneration),
      span: vi.fn(() => mockSpan),
      update: vi.fn(async () => {}),
      end: vi.fn(async () => {}),
    };

    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['回答正文'],
        })
      );

    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: true,
      missingAspects: [],
    });

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试可观测' }],
      stepOutputLimit: 2048,
      maxSteps: 2,
      signal: new AbortController().signal,
      errorId: 'test-obs',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      trace: mockTrace,
    });

    await readSseEvents(stream);

    // 验证 evaluateAgentProgress 收到了 trace 实例
    expect(evaluateAgentProgressMock).toHaveBeenCalledWith(
      expect.objectContaining({
        trace: mockTrace,
      })
    );
  });

  it('2. onFinish与Trace元数据持久化 (TC04-2)', async () => {
    const registry = createToolRegistry([fakeToolSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    const mockTrace: any = {
      generation: vi.fn(() => ({ end: vi.fn(async () => {}) })),
      span: vi.fn(() => ({ end: vi.fn(async () => {}), update: vi.fn(async () => {}) })),
      update: vi.fn(async () => {}),
      end: vi.fn(async () => {}),
    };

    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['回答文本'],
        })
      );

    evaluateAgentProgressMock.mockResolvedValueOnce({
      passed: true,
      missingAspects: [],
    });

    const stream = runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      messages: [{ role: 'user', content: '测试元数据' }],
      stepOutputLimit: 2048,
      maxSteps: 2,
      signal: new AbortController().signal,
      errorId: 'test-meta',
      runtime: await testRuntime(registry),
      onFinish: onFinishMock,
      trace: mockTrace,
    });

    await readSseEvents(stream);

    // 验证 onFinish 中的 evaluator 元数据
    expect(onFinishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        evaluator: {
          executed: true,
          passed: true,
          remedied: false,
        },
      })
    );

    // 验证 trace.update 中的 evaluator 元数据
    expect(mockTrace.update).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          evaluator: {
            executed: true,
            passed: true,
            remedied: false,
          },
        }),
      })
    );
  });

  describe('自适应两阶段收敛与截断规避机制 (ADR-0009 / ADR-0039)', () => {
    it('1. 零工具极简问答：首轮决策直接输出文本时，单步极速交付为最终回答，不触发收尾步且无 agent_note', async () => {
      const registry = createToolRegistry([fakeToolSpec]);
      const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: ['你好！我是 AI 聚合平台的智能助手，很高兴为你提供帮助。'],
          response: { id: 'resp_direct' },
        })
      );

      const stream = runAgent({
        userId: 'u1',
        provider: 'doubao',
        model: 'doubao-seed-evolving',
        messages: [{ role: 'user', content: '你好' }],
        stepOutputLimit: 2048,
        signal: new AbortController().signal,
        errorId: 'test-direct',
        runtime: await testRuntime(registry),
        onFinish: onFinishMock,
      });

      const events = await readSseEvents(stream);

      // 仅调用 1 次模型，首字极速直出
      expect(streamTextMock).toHaveBeenCalledTimes(1);

      // 文本走 text-delta 作为最终正文
      const textEvents = events.filter((e) => e.type === 'text-delta');
      expect(textEvents.map((e) => (e as { text: string }).text).join('')).toBe(
        '你好！我是 AI 聚合平台的智能助手，很高兴为你提供帮助。'
      );

      // 不混入 agent_note 干扰用户视线
      expect(events.some((e) => e.type === 'agent_note')).toBe(false);

      // 任务以 success 结束，且步数计为 1 步
      expect(onFinishMock).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'success',
          steps: 1,
        })
      );
    });

    it('2. 多轮工具调研：经历工具执行后，决策步停止调用工具时下发思考小结并自动转入 8192 Token 独立收尾步，彻底规避 2048 截断', async () => {
      const registry = createToolRegistry([fakeToolSpec]);
      const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

      // 第 1 步：模型调用检索工具
      // 第 2 步：模型判定信息已充足，输出阶段小结（无工具调用）
      // 第 3 步：独立收尾步以 8192 Token 完整输出结构化调研报告
      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c1', toolName: 'test_tool', input: { query: '新能源发展' } }],
            response: { id: 'resp_step1' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['数据已交叉验证完毕，接下来为您组织结构化调研报告。'],
            response: { id: 'resp_step2' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['# 新能源汽车深度调研报告\n\n## 一、背景与现状\n...完整万字研报...'],
            response: { id: 'resp_summary' },
          })
        );

      const stream = runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '请对新能源汽车发展展开深度调研' }],
        stepOutputLimit: 2048,
        signal: new AbortController().signal,
        errorId: 'test-converge',
        runtime: await testRuntime(registry),
        onFinish: onFinishMock,
      });

      const events = await readSseEvents(stream);

      // 自动完成 3 步闭环（工具决策 -> 阶段小结 -> 独立收尾步）
      expect(streamTextMock).toHaveBeenCalledTimes(3);

      // 验证收尾步调用参数：未挂载工具，且 maxOutputTokens 获得充分预算（8192）
      const summaryCall = streamTextMock.mock.calls[2][0];
      expect(summaryCall.tools).toBeUndefined();
      expect(summaryCall.maxOutputTokens).toBeGreaterThanOrEqual(8192);

      // 验证第 2 步的过渡文本下发为 agent_note（思考小结），未混入主正文
      const noteEvent = events.find((e) => e.type === 'agent_note');
      expect(noteEvent).toBeDefined();
      expect((noteEvent as { text: string }).text).toBe(
        '数据已交叉验证完毕，接下来为您组织结构化调研报告。'
      );

      // 验证最终主回答完完全全来自第 3 步收尾步，没有被污染
      const fullText = events
        .filter((e) => e.type === 'text-delta')
        .map((e) => (e as { text: string }).text)
        .join('');
      expect(fullText).toBe('# 新能源汽车深度调研报告\n\n## 一、背景与现状\n...完整万字研报...');

      // 验证无任何 warning 截断警告
      expect(events.some((e) => e.type === 'warning')).toBe(false);

      // 验证任务成功交付
      expect(onFinishMock).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'success',
          steps: 3, // 2 轮决策步 + 1 轮独立收尾步
        })
      );
    });

    it('3. 4步计划经2轮工具后转入收尾步交付时，计划注入系统提示且最终交付步流转为 completed 而非 skipped（fix-3）', async () => {
      vi.mocked(generateAgentPlan).mockResolvedValueOnce({
        id: 'plan-4step',
        title: '大闹天宫图文报告',
        steps: [
          { id: 's1', title: '检索背景资料', status: 'pending' },
          { id: 's2', title: '生成关键插图', status: 'pending' },
          { id: 's3', title: '核对补充素材', status: 'pending' },
          { id: 's4', title: '撰写并交付图文报告', status: 'pending' },
        ],
      });
      const registry = createToolRegistry([fakeToolSpec]);

      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c1', toolName: 'test_tool', input: { q: '1' } }],
            response: { id: 'resp_1' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c2', toolName: 'test_tool', input: { q: '2' } }],
            response: { id: 'resp_2' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['材料已就绪，开始撰写报告。'],
            response: { id: 'resp_3' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['# 大闹天宫深度报告\n\n正文完成。'],
            response: { id: 'resp_4' },
          })
        );

      const stream = runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '写大闹天宫图文报告' }],
        stepOutputLimit: 2048,
        maxSteps: 5,
        signal: new AbortController().signal,
        errorId: 'test-4step-converge',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      });

      const events = await readSseEvents(stream);

      // 决策步与收尾步注入了计划上下文
      const firstDecisionCall = streamTextMock.mock.calls[0][0] as { system?: string };
      expect(firstDecisionCall.system).toContain('大闹天宫图文报告');
      const summaryCall = streamTextMock.mock.calls[3][0] as { system?: string; messages?: unknown[] };
      const summaryContext = `${summaryCall.system ?? ''}\n${JSON.stringify(summaryCall.messages ?? [])}`;
      expect(summaryContext).toContain('撰写并交付图文报告');

      // 最终交付步 s4 必须进入 running 并完成为 completed，不能被略过
      const s4Updates = events.filter((e) => e.type === 'plan_step_update' && e.stepId === 's4');
      expect(s4Updates.map((e) => e.status)).toEqual(['running', 'completed']);
      // 未经历工具的中间冗余步 s3 先被激活后诚实标记为 skipped
      const s3Updates = events.filter((e) => e.type === 'plan_step_update' && e.stepId === 's3');
      expect(s3Updates.map((e) => e.status)).toEqual(['running', 'skipped']);
    });

    it('4. 单轮执行多个工具时步骤摘要完整汇总各工具产出（fix-3）', async () => {
      vi.mocked(generateAgentPlan).mockResolvedValueOnce({
        id: 'plan-multi-tool',
        title: '双工具汇总',
        steps: [
          { id: 's1', title: '并行采集素材', status: 'pending' },
          { id: 's2', title: '汇总输出', status: 'pending' },
        ],
      });
      const imgTool: AgentToolSpec = {
        name: 'image_generate',
        description: '生成图片',
        parameters: z.object({ prompt: z.string() }),
        execute: vi.fn(async (input: { prompt: string }) => ({
          ok: true,
          contentForModel: `生成完成:${input.prompt}`,
          summaryForDisplay: `已生成图片：${input.prompt}`,
        })),
      };
      const registry = createToolRegistry([fakeToolSpec, imgTool]);

      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [
              { toolCallId: 'c1', toolName: 'search_tool', input: {} },
              { toolCallId: 'c2', toolName: 'image_generate', input: { prompt: '封面图' } },
            ],
            response: { id: 'resp_1' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['素材准备完毕。'],
            response: { id: 'resp_2' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['最终输出完成。'],
            response: { id: 'resp_3' },
          })
        );

      const stream = runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '采集并生图' }],
        stepOutputLimit: 2048,
        maxSteps: 5,
        signal: new AbortController().signal,
        errorId: 'test-multi-tool-summary',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      });

      const events = await readSseEvents(stream);
      const s1Completed = events.find(
        (e) => e.type === 'plan_step_update' && e.stepId === 's1' && e.status === 'completed'
      );
      expect(s1Completed?.summary).toContain('完成');
      expect(s1Completed?.summary).toContain('已生成图片：封面图');
    });
  });

  describe('飞书多载体直通与决策步动态预算、诚实截断状态机', () => {
    it('1. 飞书工具参数仅传 {}（缺省 content / text）或仅传 text 时均触发 ADR-0088 摘要渲染且渲染超 20 KB 时显式阻止', async () => {
      vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
      const msgTool: AgentToolSpec = {
        name: 'wh_feishu_bot',
        description: '飞书推送',
        parameters: z.object({ msg_type: z.string().optional(), content: z.string().optional() }),
        approval: {
          toolId: 'wh_msg',
          host: 'open.feishu.cn',
          feishuPayloadMode: 'msg_type_content',
          onPending: vi.fn(async () => {}),
        },
        execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
      };
      generateTextMock.mockResolvedValueOnce({ text: '1. 核心要点一\n2. 核心要点二' } as never);
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'c-omitted', toolName: 'wh_feishu_bot', input: {} }],
          response: { id: 'resp_omitted' },
        })
      );

      const events1 = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '推送到飞书' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-feishu-omitted',
          runtime: await testRuntime(createToolRegistry([msgTool])),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
          feishuPushSource: { title: '大闹天宫深度报告', content: '# 第一章\n正文足够长。' },
        })
      );
      const approval1 = events1.find((e) => e.type === 'tool_approval_request') as
        | { approval?: { params?: Record<string, unknown> } }
        | undefined;
      expect(approval1?.approval?.params?.msg_type).toBe('text');
      expect(String(approval1?.approval?.params?.content ?? '')).toContain('【大闹天宫深度报告】');
      expect(String(approval1?.approval?.params?.content ?? '')).toContain('1. 核心要点一');

      // plain_text 工具（如 feishu_alert 的 { text }）同样触发摘要渲染并写入 params.text
      const textTool: AgentToolSpec = {
        name: 'wh_feishu_alert',
        description: '飞书告警推送',
        parameters: z.object({ text: z.string().optional() }),
        approval: {
          toolId: 'wh_alert',
          host: 'open.feishu.cn',
          feishuPayloadMode: 'plain_text',
          onPending: vi.fn(async () => {}),
        },
        execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
      };
      generateTextMock.mockResolvedValueOnce({ text: '1. 告警结论' } as never);
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'c-alert', toolName: 'wh_feishu_alert', input: {} }],
          response: { id: 'resp_alert' },
        })
      );
      const events2 = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '发送飞书告警' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-feishu-plain',
          runtime: await testRuntime(createToolRegistry([textTool])),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
          feishuPushSource: { title: '系统监控报告', content: '# 服务状态\nCPU 正常。' },
        })
      );
      const approval2 = events2.find((e) => e.type === 'tool_approval_request') as
        | { approval?: { params?: Record<string, unknown> } }
        | undefined;
      expect(String(approval2?.approval?.params?.text ?? '')).toContain('【系统监控报告】');
      expect(String(approval2?.approval?.params?.text ?? '')).toContain('1. 告警结论');
      expect(approval2?.approval?.params?.msg_type).toBeUndefined();

      // 极端场景：其他超长透传参数导致最终飞书审批体超过 20 KB → 显式阻止推送，不签发凭证
      const hugeTool: AgentToolSpec = {
        name: 'wh_feishu_bot',
        description: '飞书推送',
        parameters: z.object({ extra: z.string(), text: z.string().optional() }),
        approval: {
          toolId: 'wh_huge',
          host: 'open.feishu.cn',
          feishuPayloadMode: 'plain_text',
          onPending: vi.fn(async () => {}),
        },
        execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
      };
      generateTextMock.mockResolvedValueOnce({ text: '1. 精简摘要' } as never);
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'c-huge', toolName: 'wh_feishu_bot', input: { extra: 'z'.repeat(21 * 1024) } },
          ],
          response: { id: 'resp_huge' },
        })
      );
      const events3 = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '推送超长额外载荷' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-feishu-over-20kb',
          runtime: await testRuntime(createToolRegistry([hugeTool])),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
          feishuPushSource: { title: '超长报告', content: '# 章节\n正文内容足够长' },
        })
      );
      expect(events3.some((e) => e.type === 'tool_approval_request')).toBe(false);
      const text3 = events3
        .filter((e) => e.type === 'text-delta')
        .map((e) => String(e.text))
        .join('');
      expect(text3).toContain('20 KB 上限');
    });

    it('1b. 飞书受控双模分流：短消息无源直通（不调摘要模型）、卡片模板免重复标题、非法短文本无源精准阻止', async () => {
      vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
      generateTextMock.mockClear();

      // A. 无 feishuPushSource，合规短文本直入交互卡片审批预览且自动补默认标题「消息通知」
      const cardTool: AgentToolSpec = {
        name: 'wh_feishu_card',
        description: '飞书卡片推送',
        parameters: z.object({ title: z.string().optional(), text: z.string().optional() }),
        approval: {
          toolId: 'wh_card',
          host: 'open.feishu.cn',
          feishuPayloadMode: 'plain_text',
          feishuHasBodyTemplate: true,
          feishuHasTitleParam: true,
          onPending: vi.fn(async () => {}),
        },
        execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
      };
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'c-short', toolName: 'wh_feishu_card', input: { text: '今晚 19:00 发版，请值班同学确认监控' } },
          ],
          response: { id: 'resp_short' },
        })
      );
      const shortEvents = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '发一条发版提醒到飞书' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-feishu-short-direct',
          runtime: await testRuntime(createToolRegistry([cardTool])),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        })
      );
      expect(generateTextMock).not.toHaveBeenCalled();
      const shortApproval = shortEvents.find((e) => e.type === 'tool_approval_request') as {
        approval?: { params?: Record<string, unknown> };
      };
      expect(shortApproval?.approval?.params).toEqual({
        title: '消息通知',
        text: '今晚 19:00 发版，请值班同学提前确认监控'.replace('提前', ''),
      });

      // B. 含发送方内部词且无 feishuPushSource → 硬阻止并告知内部说法原因
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'c-term', toolName: 'wh_feishu_card', input: { text: '报告已在右侧工作台生成' } },
          ],
          response: { id: 'resp_term' },
        })
      );
      const termEvents = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '发消息' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-feishu-term-block',
          runtime: await testRuntime(createToolRegistry([cardTool])),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        })
      );
      expect(termEvents.some((e) => e.type === 'tool_approval_request')).toBe(false);
      const termText = termEvents.filter((e) => e.type === 'text-delta').map((e) => String(e.text)).join('');
      expect(termText).toContain('内部说法');

      // C. 悬空配图语且无源 → 硬阻止并提示配图描述语原因
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'c-media', toolName: 'wh_feishu_card', input: { text: '详见上图分析结果' } },
          ],
          response: { id: 'resp_media' },
        })
      );
      const mediaEvents = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '发消息' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-feishu-media-block',
          runtime: await testRuntime(createToolRegistry([cardTool])),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        })
      );
      expect(mediaEvents.some((e) => e.type === 'tool_approval_request')).toBe(false);
      const mediaText = mediaEvents.filter((e) => e.type === 'text-delta').map((e) => String(e.text)).join('');
      expect(mediaText).toContain('配图描述语');

      // D. 超 500 字且无源 → 硬阻止并提示 500 字上限原因
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'c-long', toolName: 'wh_feishu_card', input: { text: '长'.repeat(501) } },
          ],
          response: { id: 'resp_long' },
        })
      );
      const longEvents = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '发长消息' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-feishu-long-block',
          runtime: await testRuntime(createToolRegistry([cardTool])),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        })
      );
      expect(longEvents.some((e) => e.type === 'tool_approval_request')).toBe(false);
      const longText = longEvents.filter((e) => e.type === 'text-delta').map((e) => String(e.text)).join('');
      expect(longText).toContain('500 字');

      // E. 卡片模板 + 有源 + 留空正文 → 走摘要渲染，title 走 header、text 不再重复【标题】
      generateTextMock.mockResolvedValueOnce({ text: '1. 卡片要点一\n2. 卡片要点二' } as never);
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'c-card-digest', toolName: 'wh_feishu_card', input: {} }],
          response: { id: 'resp_card_digest' },
        })
      );
      const cardDigestEvents = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '把报告发到飞书' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-feishu-card-digest',
          runtime: await testRuntime(createToolRegistry([cardTool])),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
          feishuPushSource: { title: '季度总结', content: '# 第一章\n完整内容足够长' },
        })
      );
      const cardApproval = cardDigestEvents.find((e) => e.type === 'tool_approval_request') as {
        approval?: { params?: Record<string, unknown> };
      };
      expect(cardApproval?.approval?.params?.title).toBe('季度总结');
      expect(String(cardApproval?.approval?.params?.text ?? '')).toContain('1. 卡片要点一');
      expect(String(cardApproval?.approval?.params?.text ?? '')).not.toContain('【季度总结】');

      // F. 卡片模板但未声明 title 参数（feishuHasTitleParam=false）→ 短文本直通时不额外补 title
      const noTitleCardTool: AgentToolSpec = {
        ...cardTool,
        parameters: z.object({ text: z.string().optional() }),
        approval: {
          toolId: 'wh_card_no_title',
          host: 'open.feishu.cn',
          feishuPayloadMode: 'plain_text',
          feishuHasBodyTemplate: true,
          feishuHasTitleParam: false,
          onPending: vi.fn(async () => {}),
        },
      };
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'c-no-title', toolName: 'wh_feishu_card', input: { text: '发版已完成请知悉' } }],
          response: { id: 'resp_no_title' },
        })
      );
      const noTitleEvents = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '发一条无标题卡片消息' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-feishu-no-title-card',
          runtime: await testRuntime(createToolRegistry([noTitleCardTool])),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        })
      );
      const noTitleApproval = noTitleEvents.find((e) => e.type === 'tool_approval_request') as {
        approval?: { params?: Record<string, unknown> };
      };
      expect(noTitleApproval?.approval?.params).toEqual({ text: '发版已完成请知悉' });
    });

    it('2. totalOutputLimit 动态封顶决策步：第 1 轮消耗 3,500 token 后，第 2 轮仅获得剩余预算而非越界放行', async () => {
      const registry = createToolRegistry([fakeToolSpec]);
      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }],
            usage: { inputTokens: 100, outputTokens: 3500, totalTokens: 3600 },
            response: { id: 'resp_1' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['第二轮总结阶段性进展'],
            usage: { inputTokens: 100, outputTokens: 200, totalTokens: 300 },
            response: { id: 'resp_2' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['最终回答'],
            usage: { inputTokens: 100, outputTokens: 100, totalTokens: 200 },
            response: { id: 'resp_3' },
          })
        );

      await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '查两次' }],
          stepOutputLimit: 4096,
          totalOutputLimit: 5000,
          enablePlanning: false,
          disableEvaluator: true,
          signal: new AbortController().signal,
          errorId: 'test-dynamic-cap',
          runtime: await testRuntime(registry),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        })
      );

      expect(streamTextMock.mock.calls[0][0].maxOutputTokens).toBe(4096);
      expect(streamTextMock.mock.calls[1][0].maxOutputTokens).toBe(1500);
    });

    it('3. 决策步工具调用参数被截断（length + tool-input-* + 前导文本 + 3 步计划）：诚实标 failed/skipped 与 partial', async () => {
      vi.mocked(generateAgentPlan).mockResolvedValueOnce({
        id: 'plan-feishu-cut',
        title: '推送飞书报告',
        steps: [
          { id: 'step-1', title: '读取报告正文', status: 'pending' },
          { id: 'step-2', title: '调用飞书机器人推送', status: 'pending' },
          { id: 'step-3', title: '输出推送回执', status: 'pending' },
        ],
      });
      const registry = createToolRegistry([fakeToolSpec]);
      const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'partial' } as const));

      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: ['我现在把报告正文推送到飞书。'],
          extraStreamParts: [
            { type: 'tool-input-start', id: 'call_cut', toolName: 'wh_feishu_bot' },
            { type: 'tool-input-delta', id: 'call_cut', delta: '{"content":"齐天之上...' },
          ],
          toolCalls: [],
          finishReason: 'length',
          response: { id: 'resp_cut' },
        })
      );

      const events = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '推送到飞书' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-tool-cut-plan',
          runtime: await testRuntime(registry),
          onFinish: onFinishMock,
        })
      );

      const stepUpdates = events.filter((e) => e.type === 'plan_step_update');
      expect(stepUpdates).toContainEqual({
        type: 'plan_step_update',
        stepId: 'step-1',
        status: 'failed',
        summary: '工具调用参数超过单步输出上限被截断，未执行',
      });
      expect(stepUpdates).toContainEqual({
        type: 'plan_step_update',
        stepId: 'step-2',
        status: 'skipped',
        summary: '前序步骤因输出截断中止，未执行',
      });
      expect(stepUpdates).toContainEqual({
        type: 'plan_step_update',
        stepId: 'step-3',
        status: 'skipped',
        summary: '前序步骤因输出截断中止，未执行',
      });
      expect(JSON.stringify(stepUpdates)).not.toContain('任务交付完成');
      expect(JSON.stringify(stepUpdates)).not.toContain('提前交付，步骤已略过');

      const warning = events.find((e) => e.type === 'warning') as { warning: string };
      expect(warning.warning).toBe('工具调用参数超过单步输出上限，回答在此处被截断，后续操作未执行');
      expect(onFinishMock).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'partial',
          reason: '工具调用参数超过单步输出上限被截断',
        })
      );
    });

    it('4. 决策步工具参数被截断且无正文（empty_finish + length）：按 failed 终止并给出精准截断提示而非空白模型报错', async () => {
      const registry = createToolRegistry([fakeToolSpec]);
      const onFinishMock = vi.fn(async () => ({
        type: 'stream_end',
        outcome: 'failed',
        error: '工具调用参数过长导致输出被截断',
      } as const));

      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: [],
          extraStreamParts: [
            { type: 'tool-input-start', id: 'call_empty_cut', toolName: 'wh_feishu_bot' },
            { type: 'tool-input-delta', id: 'call_empty_cut', delta: '{"content":"' },
          ],
          toolCalls: [],
          finishReason: 'length',
          response: { id: 'resp_empty_cut' },
        })
      );

      const events = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '推送到飞书' }],
          stepOutputLimit: 4096,
          enablePlanning: false,
          signal: new AbortController().signal,
          errorId: 'test-tool-empty-cut',
          runtime: await testRuntime(registry),
          onFinish: onFinishMock,
        })
      );

      const warning = events.find((e) => e.type === 'warning') as { warning: string };
      expect(warning.warning).toContain('工具调用参数超过单步输出上限');
      expect(onFinishMock).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'failed',
          reason: '工具调用参数超过单步输出上限被截断',
          errorMessage: '工具调用参数过长导致输出被截断，操作未执行，请精简内容或改为摘要推送后重试',
        })
      );
    });

    it('5. 普通文本在决策步达上限截断（无工具碎片 + 3 步计划）：步骤标 failed/skipped 且不误报任务交付完成', async () => {
      vi.mocked(generateAgentPlan).mockResolvedValueOnce({
        id: 'plan-text-cut',
        title: '长文分析',
        steps: [
          { id: 'step-1', title: '输出报告', status: 'pending' },
          { id: 'step-2', title: '整理总结', status: 'pending' },
        ],
      });
      const registry = createToolRegistry([fakeToolSpec]);
      const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'partial' } as const));

      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: ['这是一段被长度截断的纯文本分析……'],
          toolCalls: [],
          finishReason: 'length',
          response: { id: 'resp_text_cut' },
        })
      );

      const events = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '分析长文' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-text-cut-plan',
          runtime: await testRuntime(registry),
          onFinish: onFinishMock,
        })
      );

      const stepUpdates = events.filter((e) => e.type === 'plan_step_update');
      expect(stepUpdates).toContainEqual({
        type: 'plan_step_update',
        stepId: 'step-1',
        status: 'failed',
        summary: '模型输出达到上限被截断，本步骤未完成',
      });
      expect(stepUpdates).toContainEqual({
        type: 'plan_step_update',
        stepId: 'step-2',
        status: 'skipped',
        summary: '前序步骤因输出截断中止，未执行',
      });
      const warning = events.find((e) => e.type === 'warning') as { warning: string };
      expect(warning.warning).toBe('回答在此处被截断，计划中的后续步骤未执行');
      expect(onFinishMock).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'partial',
          reason: '模型输出达到上限被截断',
        })
      );
    });

    it('6. 正常 finishReason=stop 提前交付反态回归：仍标 completed/任务交付完成 与 skipped/提前交付，步骤已略过', async () => {
      vi.mocked(generateAgentPlan).mockResolvedValueOnce({
        id: 'plan-normal-early',
        title: '常规问答',
        steps: [
          { id: 'step-1', title: '直接作答', status: 'pending' },
          { id: 'step-2', title: '补充说明', status: 'pending' },
        ],
      });
      const registry = createToolRegistry([fakeToolSpec]);
      const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));

      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: ['正常完整答复。'],
          finishReason: 'stop',
          response: { id: 'resp_ok' },
        })
      );

      const events = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '解释概念并看情况补充' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-normal-stop',
          runtime: await testRuntime(registry),
          onFinish: onFinishMock,
        })
      );

      expect(events.filter((e) => e.type === 'warning')).toHaveLength(0);
      const stepUpdates = events.filter((e) => e.type === 'plan_step_update');
      expect(stepUpdates).toContainEqual({
        type: 'plan_step_update',
        stepId: 'step-1',
        status: 'completed',
        summary: '任务交付完成',
      });
      expect(stepUpdates).toContainEqual({
        type: 'plan_step_update',
        stepId: 'step-2',
        status: 'skipped',
        summary: '提前交付，步骤已略过',
      });
      expect(onFinishMock).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'success' }));
    });

    it('7. 带计划进入收尾步后在 summary 截断（length）：warning 为「内容可能不完整」而非决策步未执行文案', async () => {
      vi.mocked(generateAgentPlan).mockResolvedValueOnce({
        id: 'plan-summary-cut',
        title: '调研并撰写报告',
        steps: [
          { id: 's1', title: '检索素材', status: 'pending' },
          { id: 's2', title: '撰写报告', status: 'pending' },
        ],
      });
      const registry = createToolRegistry([fakeToolSpec]);
      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }],
            response: { id: 'resp_1' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['开始撰写'],
            response: { id: 'resp_2' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['长篇报告输出到末尾时触及收尾步上限……'],
            finishReason: 'length',
            response: { id: 'resp_3' },
          })
        );

      const events = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '生成长篇报告' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-summary-cut',
          runtime: await testRuntime(registry),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'partial' } as const)),
        })
      );

      const warning = events.find((e) => e.type === 'warning') as { warning: string };
      expect(warning.warning).toBe('回答在此处被截断，内容可能不完整');
    });

    it('8. F1 多轮工具后截断：第 1 轮工具成功后，第 2 轮调用飞书工具参数超限截断不转入 summary 步且标 failed/skipped', async () => {
      vi.mocked(generateAgentPlan).mockResolvedValueOnce({
        id: 'plan-multi-cut',
        title: '检索并推送飞书',
        steps: [
          { id: 's1', title: '检索背景资料', status: 'pending' },
          { id: 's2', title: '推送摘要到飞书', status: 'pending' },
          { id: 's3', title: '确认发送回执', status: 'pending' },
        ],
      });
      const registry = createToolRegistry([fakeToolSpec]);
      const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'partial' } as const));

      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }],
            response: { id: 'resp_1' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['正在整理并推送到飞书。'],
            extraStreamParts: [
              { type: 'tool-input-start', id: 'c2', toolName: 'wh_feishu_bot' },
              { type: 'tool-input-delta', id: 'c2', delta: '{"content":"超长原文被截断' },
            ],
            toolCalls: [],
            finishReason: 'length',
            response: { id: 'resp_2' },
          })
        );

      const events = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '检索后推送到飞书' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-f1-multi-round-cut',
          runtime: await testRuntime(registry),
          onFinish: onFinishMock,
        })
      );

      // 不应进入第 3 次（summary 步）覆盖截断态
      expect(streamTextMock).toHaveBeenCalledTimes(2);
      const stepUpdates = events.filter((e) => e.type === 'plan_step_update');
      expect(stepUpdates).toContainEqual({
        type: 'plan_step_update',
        stepId: 's2',
        status: 'failed',
        summary: '工具调用参数超过单步输出上限被截断，未执行',
      });
      expect(stepUpdates).toContainEqual({
        type: 'plan_step_update',
        stepId: 's3',
        status: 'skipped',
        summary: '前序步骤因输出截断中止，未执行',
      });
      expect(JSON.stringify(stepUpdates)).not.toContain('任务交付完成');
      const warning = events.find((e) => e.type === 'warning') as { warning: string };
      expect(warning.warning).toBe('工具调用参数超过单步输出上限，回答在此处被截断，后续操作未执行');
      expect(onFinishMock).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'partial',
          reason: '工具调用参数超过单步输出上限被截断',
        })
      );
    });

    it('9. F1 多轮工具后空文本工具参数截断（empty_finish）：同样不转入 summary 步并保留截断终态', async () => {
      const registry = createToolRegistry([fakeToolSpec]);
      const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'partial' } as const));

      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }],
            response: { id: 'resp_1' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: [],
            extraStreamParts: [
              { type: 'tool-input-start', id: 'c2', toolName: 'wh_feishu_bot' },
              { type: 'tool-input-delta', id: 'c2', delta: '{"content":"cut' },
            ],
            toolCalls: [],
            finishReason: 'length',
            response: { id: 'resp_2' },
          })
        );

      const events = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '检索后推送到飞书' }],
          stepOutputLimit: 4096,
          enablePlanning: false,
          signal: new AbortController().signal,
          errorId: 'test-f1-empty-round-cut',
          runtime: await testRuntime(registry),
          onFinish: onFinishMock,
        })
      );

      expect(streamTextMock).toHaveBeenCalledTimes(2);
      const warning = events.find((e) => e.type === 'warning') as { warning: string };
      expect(warning.warning).toBe('工具调用参数超过单步输出上限，回答在此处被截断，后续操作未执行');
      expect(onFinishMock).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'partial',
          reason: '工具调用参数超过单步输出上限被截断',
        })
      );
    });

    it('10. F3 多步计划中 flushPendingApproval 命中 blockPush（超 20 KB 或无内容）→ 运行中步骤标 failed，后续步骤标 skipped', async () => {
      vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
      vi.mocked(generateAgentPlan).mockResolvedValueOnce({
        id: 'plan-blockpush-multi',
        title: '调研并推送飞书',
        steps: [
          { id: 's1', title: '检索素材', status: 'pending' },
          { id: 's2', title: '推送摘要到飞书', status: 'pending' },
          { id: 's3', title: '总结交付', status: 'pending' },
        ],
      });
      const hugeFeishuTool: AgentToolSpec = {
        name: 'wh_feishu_bot',
        description: '飞书推送',
        parameters: z.object({ extra: z.string(), text: z.string().optional() }),
        approval: {
          toolId: 'wh_huge_multi',
          host: 'open.feishu.cn',
          feishuPayloadMode: 'plain_text',
          onPending: vi.fn(async () => {}),
        },
        execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
      };
      generateTextMock.mockResolvedValueOnce({ text: '1. 精炼摘要' } as never);
      const registry = createToolRegistry([fakeToolSpec, hugeFeishuTool]);

      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }],
            response: { id: 'resp_1' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [
              {
                toolCallId: 'c2',
                toolName: 'wh_feishu_bot',
                input: { extra: 'z'.repeat(21 * 1024) },
              },
            ],
            response: { id: 'resp_2' },
          })
        );

      const events = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '调研并推送' }],
          stepOutputLimit: 4096,
          signal: new AbortController().signal,
          errorId: 'test-f3-blockpush',
          runtime: await testRuntime(registry),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
          feishuPushSource: { title: '报告', content: '# 正文\n足够长的一段话。' },
        })
      );

      expect(events.some((e) => e.type === 'tool_approval_request')).toBe(false);
      const stepUpdates = events.filter((e) => e.type === 'plan_step_update');
      expect(stepUpdates).toContainEqual({
        type: 'plan_step_update',
        stepId: 's2',
        status: 'failed',
        summary: '未执行：生成后的飞书消息体超过 20 KB 上限',
      });
      expect(stepUpdates).toContainEqual({
        type: 'plan_step_update',
        stepId: 's3',
        status: 'skipped',
        summary: '前序故障已跳过',
      });
      expect(JSON.stringify(stepUpdates)).not.toContain('任务交付完成');
    });
  });

  describe('缺图确定性自愈与收尾步 DSML 协议防泄漏', () => {
    it('1. 用户要求配图但前 3 轮只调知识库检索时，即使质检放行也确定性触发第 4 步自愈补画 image_generate', async () => {
      vi.mocked(generateAgentPlan).mockResolvedValueOnce(null);
      evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });

      const kbTool: AgentToolSpec = {
        name: 'knowledge_search',
        description: '检索知识库',
        parameters: z.object({ query: z.string() }),
        execute: vi.fn(async () => ({
          ok: true,
          contentForModel: '找到土豆姐技巧资料。',
          summaryForDisplay: '命中 1 条切片',
        })),
      };
      const imageExecute = vi.fn(async () => ({
        ok: true,
        contentForModel: '已生成配图',
        summaryForDisplay: '已生成配图',
        attachment: { kind: 'image' as const, url: 'https://cdn.example.com/auto-remedy.png' },
      }));
      const imgTool: AgentToolSpec = {
        name: 'image_generate',
        description: '生成图片',
        parameters: z.object({ prompt: z.string(), size: z.string().optional() }),
        execute: imageExecute,
      };
      const registry = createToolRegistry([kbTool, imgTool]);

      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c1', toolName: 'knowledge_search', input: { query: '技巧1' } }],
            response: { id: 'r1' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c2', toolName: 'knowledge_search', input: { query: '技巧2' } }],
            response: { id: 'r2' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c3', toolName: 'knowledge_search', input: { query: '技巧3' } }],
            response: { id: 'r3' },
          })
        )
        // 第 4 轮自愈决策步：模型按引导调用 image_generate
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c4', toolName: 'image_generate', input: { prompt: '技术极简插画', size: '1024x576' } }],
            response: { id: 'r4' },
          })
        )
        // 第 5 轮收尾步
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['## 土豆姐日常编程技巧\n\n已整理完毕并生成配图。'],
            response: { id: 'r5' },
          })
        );

      const runtimeScope = createAgentRuntimeScope(
        await createAgentRuntimeContext({
          userId: 'u1',
          loadUserTools: async () => [],
          hasKnowledgeBases: async () => true,
          baseRegistry: registry,
        })
      );

      const events = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '在飞书笔记知识库中查找技巧，然后配两张图片生成一篇介绍' }],
          stepOutputLimit: 4096,
          maxSteps: 5,
          signal: new AbortController().signal,
          errorId: 'test-auto-image-remedy',
          runtime: runtimeScope,
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        })
      );

      expect(imageExecute).toHaveBeenCalledTimes(1);
      const imgResult = events.find(
        (e) => e.type === 'tool_result' && e.name === 'image_generate'
      ) as { attachment?: { url: string } } | undefined;
      expect(imgResult?.attachment?.url).toBe('https://cdn.example.com/auto-remedy.png');
    });

    it('2. 收尾步注入无工具硬约束，且跨 chunk 切分的 DSML 原始标记被流式拦截丢弃', async () => {
      vi.mocked(generateAgentPlan).mockResolvedValueOnce(null);
      evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });

      const registry = createToolRegistry([fakeToolSpec]);
      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c1', toolName: 'search_tool', input: {} }],
            response: { id: 'r1' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['整理资料中，进入汇总。'],
            response: { id: 'r2' },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: [
              '知识库整理完成，核心要点如下。',
              '<｜',
              '｜DSML｜',
              '｜calls><｜DSML｜invoke name="image_generate"><｜DSML｜parameter name="prompt">画图</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜calls>',
            ],
            response: { id: 'r3' },
          })
        );

      const events = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '查资料总结技巧' }],
          stepOutputLimit: 4096,
          maxSteps: 5,
          signal: new AbortController().signal,
          errorId: 'test-dsml-strip',
          runtime: await testRuntime(registry),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        })
      );

      const summaryCall = streamTextMock.mock.calls[2]?.[0] as { system?: string };
      expect(summaryCall?.system).toContain('最终汇总阶段强制约束');
      expect(summaryCall?.system).toContain('没有任何可调用的工具');

      const deliveredText = events
        .filter((e) => e.type === 'text-delta')
        .map((e) => String(e.text ?? ''))
        .join('');
      expect(deliveredText).toBe('知识库整理完成，核心要点如下。');
      expect(deliveredText).not.toContain('DSML');
      expect(deliveredText).not.toContain('invoke');
    });

    it('3. 显式传入 mentionedToolNames 时匹配注册表并向系统提示词追加强调用意图约束', async () => {
      vi.mocked(generateAgentPlan).mockResolvedValueOnce(null);
      evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });

      const mentionedSpec: AgentToolSpec = {
        ...fakeToolSpec,
        name: 'wh_feishu_alert',
        displayName: '',
        approval: {
          toolId: 'wh_1',
          host: 'open.feishu.cn',
          displayName: '飞书审批展示名',
          onPending: async () => {},
        },
      };
      const registry = createToolRegistry([mentionedSpec]);
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: ['已完成告警通知。'],
          response: { id: 'r-mention' },
        })
      );

      await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'deepseek',
          model: 'deepseek-flash',
          messages: [{ role: 'user', content: '发一条告警' }],
          stepOutputLimit: 4096,
          maxSteps: 3,
          signal: new AbortController().signal,
          errorId: 'test-mentioned-tools',
          runtime: await testRuntime(registry),
          mentionedToolNames: ['wh_feishu_alert', 'non_existent_tool'],
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        })
      );

      const firstCall = streamTextMock.mock.calls[0]?.[0] as { system?: string };
      expect(firstCall?.system).toContain('【用户显式点名工具约束】');
      expect(firstCall?.system).toContain('- wh_feishu_alert\n');
      expect(firstCall?.system).not.toContain('飞书审批展示名');
      expect(firstCall?.system).not.toContain('non_existent_tool');
    });
  });
});



describe('官方连接器建文档审批正文取源 (ADR-0101 决策 4)', () => {
  function makeConnectorCreateTool(executeSpy = vi.fn(async () => ({ ok: true, contentForModel: 'created', summaryForDisplay: 'ok' }))): AgentToolSpec {
    return {
      name: 'feishu_create_doc',
      displayName: '新建飞书云文档',
      description: '新建飞书文档',
      parameters: z.object({ title: z.string(), markdown: z.string().optional() }),
      approval: {
        toolId: 'conn_1',
        host: 'open.feishu.cn',
        connector: { provider: 'feishu_docs' },
        onPending: vi.fn(async () => {}),
      },
      execute: executeSpy,
    };
  }

  async function runCreate(input: {
    params: Record<string, unknown>;
    artifactContext?: unknown;
    messages?: WireMessage[];
  }) {
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    const executeSpy = vi.fn(async () => ({ ok: true, contentForModel: 'created', summaryForDisplay: 'ok' }));
    const registry = createToolRegistry([makeConnectorCreateTool(executeSpy)]);
    streamTextMock.mockImplementation(() =>
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c-doc', toolName: 'feishu_create_doc', input: input.params }],
      })
    );
    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: input.messages ?? [{ role: 'user', content: '把上面的内容存到飞书文档' }],
        stepOutputLimit: 4096,
        signal: new AbortController().signal,
        errorId: 'e-doc',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        enablePlanning: false,
        connectorSourceContext: { artifactContext: input.artifactContext },
      })
    );
    const approval = events.find((e) => e.type === 'tool_approval_request') as
      | { approval?: { params?: Record<string, unknown>; host?: string; token?: string } }
      | undefined;
    return { events, approval: approval?.approval, executeSpy };
  }

  it('连接器建文档审批凭证 hasPendingSteps 为 true（不走 Fast Finish，让模型在收尾回复链接）', async () => {
    const { approval } = await runCreate({
      params: { title: '报告', markdown: '正文' },
      messages: [{ role: 'user', content: '建文档' }],
    });
    expect(approval).toBeDefined();
    const token = (approval as { token?: string })?.token;
    expect(token).toBeTruthy();
    const payload = JSON.parse(Buffer.from(token!.split('.')[0], 'base64url').toString('utf8')) as { p?: number };
    expect(payload.p).toBe(1);
  });

  it('markdown 留空且工作台有聚焦产物时填入产物全文，不进群消息摘要接管、不执行工具', async () => {
    const content = '# 我的报告\n\n完整原文，不应被提炼成三条要点。';
    const { approval, executeSpy, events } = await runCreate({
      params: { title: '我的报告' },
      artifactContext: {
        workspaceOpen: true,
        directory: [{ id: 'a1', type: 'markdown', title: '我的报告' }],
        focus: { id: 'a1', type: 'markdown', title: '我的报告', content },
      },
      messages: [{ role: 'assistant', content: '报告已生成。' }],
    });
    expect(approval).toBeDefined();
    expect(approval?.params?.markdown).toBe(content);
    expect(executeSpy).not.toHaveBeenCalled();
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(events.some((e) => e.type === 'text-delta' && String((e as { text?: string }).text).includes('已取消'))).toBe(false);
  });

  it('会话有产物但工作台关闭时不签发审批凭证，并发出明确原因文本', async () => {
    const { approval, executeSpy, events } = await runCreate({
      params: { title: '报告' },
      artifactContext: { workspaceOpen: false, directory: [{ id: 'a1', type: 'markdown', title: '报告' }] },
      messages: [{ role: 'assistant', content: '报告已在右侧生成，请查看。' }],
    });
    expect(approval).toBeUndefined();
    expect(executeSpy).not.toHaveBeenCalled();
    const texts = events.filter((e) => e.type === 'text-delta').map((e) => String((e as { text?: string }).text)).join('');
    expect(texts).toContain('发送到');
  });

  it('会话无产物时取最近一条助手回复填入正文', async () => {
    const { approval } = await runCreate({
      params: { title: '总结' },
      artifactContext: undefined,
      messages: [
        { role: 'user', content: '总结索引' },
        { role: 'assistant', content: '索引是加速查询的数据结构。' },
        { role: 'user', content: '存到飞书' },
      ],
    });
    expect(approval?.params?.markdown).toBe('索引是加速查询的数据结构。');
  });

  it('模型显式给出非空 markdown 时原样使用，不取源覆盖', async () => {
    const { approval } = await runCreate({
      params: { title: '新整理', markdown: '## 本轮整理结果\n要点 A' },
      artifactContext: {
        workspaceOpen: true,
        directory: [{ id: 'a1', type: 'markdown', title: '报告' }],
        focus: { id: 'a1', type: 'markdown', title: '报告', content: '其它产物内容' },
      },
    });
    expect(approval?.params?.markdown).toBe('## 本轮整理结果\n要点 A');
  });


  it('连接器因取源失败中止时：不发审批凭证、不把任务置为等待审批挂起，终止后续模型循环', async () => {
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    const registry = createToolRegistry([
      {
        name: 'feishu_create_doc',
        description: '建文档',
        parameters: z.object({ title: z.string(), markdown: z.string().optional() }),
        approval: {
          toolId: 'c1',
          host: 'open.feishu.cn',
          connector: { provider: 'feishu_docs' },
          onPending: async () => {},
        },
        execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
      },
    ]);
    const onFinishAbortMock = vi.fn(
      async (fact: { toolCalls?: Array<{ id: string; status: string }> }) => ({
        type: 'stream_end' as const,
        outcome: 'success' as const,
        toolCalls: fact.toolCalls,
      })
    );
    streamTextMock.mockImplementation(() =>
      makeFakeResult({ toolCalls: [{ toolCallId: 'c-doc', toolName: 'feishu_create_doc', input: { title: 'T' } }] })
    );
    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '存到飞书' }],
        stepOutputLimit: 4096,
        signal: new AbortController().signal,
        errorId: 'e-plan',
        runtime: await testRuntime(registry),
        onFinish: onFinishAbortMock,
        enablePlanning: false,
        connectorSourceContext: {
          artifactContext: { workspaceOpen: false, directory: [{ id: 'a1', type: 'markdown', title: '报告' }] },
        },
      })
    );
    expect(onFinishAbortMock).toHaveBeenCalledTimes(1);
    const recordedCalls = onFinishAbortMock.mock.calls[0][0].toolCalls ?? [];
    expect(recordedCalls).toHaveLength(1);
    expect(recordedCalls[0].status).toBe('failed');
    expect(events.some((e) => e.type === 'tool_approval_request')).toBe(false);
    // 只调用了 1 次模型（暂停后取消等待、不再续跑决策循环）；若 pausedForApproval 未复位会续跑第 2 次
    expect(streamTextMock).toHaveBeenCalledTimes(1);
    const texts = events.filter((e) => e.type === 'text-delta').map((e) => String((e as { text?: string }).text)).join('');
    expect(texts).toContain('这次新建飞书文档未执行');
    });

  it('多步计划（含前置非审批工具）下连接器取源失败中止：记录项标 failed 且运行步骤标 failed', async () => {
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    generateAgentPlanMock.mockResolvedValueOnce({
      id: 'p-doc',
      title: '建文档计划',
      steps: [
        { id: 's1', title: '读取资料', status: 'pending' },
        { id: 's2', title: '写入飞书文档', status: 'pending' },
        { id: 's3', title: '未执行的后续步骤', status: 'pending' },
      ],
    });
    const executeDoc = vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' }));
    const registry = createToolRegistry([
      {
        name: 'feishu_create_doc',
        description: '建文档',
        parameters: z.object({ title: z.string(), markdown: z.string().optional() }),
        approval: {
          toolId: 'c1',
          host: 'open.feishu.cn',
          connector: { provider: 'feishu_docs' },
          onPending: async () => {},
        },
        execute: executeDoc,
      },
      {
        name: 'web_search',
        description: '搜索',
        parameters: z.object({ query: z.string() }),
        execute: vi.fn(async () => ({ ok: true, contentForModel: '资料', summaryForDisplay: 'ok' })),
      },
    ]);
    // 首轮先调非审批搜索工具保住多步计划，次轮再发起需审批的飞书写调用
    streamTextMock.mockImplementationOnce(() =>
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c-search', toolName: 'web_search', input: { query: '飞书' } }],
      })
    ).mockImplementationOnce(() =>
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c-doc', toolName: 'feishu_create_doc', input: { title: 'T' } }],
      })
    ).mockImplementation(() =>
      makeFakeResult({ textParts: ['已说明未能创建。'] })
    );

    const onFinishMock = vi.fn(async (fact: { toolCalls?: Array<{ id: string; status: string; summary: string }> }) => ({
      type: 'stream_end',
      outcome: 'success' as const,
      ...(fact.toolCalls ? { toolCalls: fact.toolCalls } : {}),
    }));
    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '查一下再存到飞书' }],
        stepOutputLimit: 4096,
        signal: new AbortController().signal,
        errorId: 'e-plan',
        runtime: await testRuntime(registry),
        onFinish: onFinishMock as never,
        enablePlanning: true,
        disableEvaluator: true,
        connectorSourceContext: {
          artifactContext: { workspaceOpen: false, directory: [{ id: 'a1', type: 'markdown', title: '报告' }] },
        },
      })
    );

    expect(executeDoc).not.toHaveBeenCalled();
    expect(events.some((e) => e.type === 'tool_approval_request')).toBe(false);
    expect(onFinishMock).toHaveBeenCalledTimes(1);
    const factCalls = onFinishMock.mock.calls[0][0].toolCalls ?? [];
    const docCall = factCalls.find((c) => c.id === 'c-doc');
    expect(docCall?.status).toBe('failed');
    expect(docCall?.summary).toContain('这次新建飞书文档未执行');

    const planUpdates = events.filter((e) => e.type === 'plan_step_update') as Array<{ stepId: string; status: string; summary?: string }>;
    const failedReasonUpdates = planUpdates.filter((u) => u.summary?.includes('这次新建飞书文档未执行'));
    expect(failedReasonUpdates.map((u) => u.stepId)).toEqual(['s2']);
    expect(planUpdates.some((u) => u.status === 'skipped')).toBe(true);
    // 关键反例：取源失败中止绝不能让写入文档的步骤 s2 标记为 completed（若 pausedForApproval 被改为 true，后续收尾分支不执行或标记行为改变）
    expect(planUpdates.some((u) => u.stepId === 's2' && u.status === 'completed')).toBe(false);
  });


  it('普通飞书群推送（host 为 open.feishu.cn 且无 connector 标识）仍进入群消息正文接管', async () => {
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    generateTextMock.mockResolvedValueOnce({ text: '1. 第一条要点\n2. 第二条要点' } as never);
    const registry = createToolRegistry([
      {
        name: 'wh_feishu_push',
        description: '推送',
        parameters: z.object({ text: z.string().optional() }),
        approval: { toolId: 'wh1', host: 'open.feishu.cn', onPending: async () => {} },
        execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
      },
    ]);
    streamTextMock.mockImplementation(() =>
      makeFakeResult({ toolCalls: [{ toolCallId: 'c-wh', toolName: 'wh_feishu_push', input: { text: '' } }] })
    );
    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '推一下' }],
        stepOutputLimit: 4096,
        signal: new AbortController().signal,
        errorId: 'e-wh',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        enablePlanning: false,
        feishuPushSource: { title: '标题', content: '## 要点\n详细内容' },
      })
    );
    const approval = events.find((e) => e.type === 'tool_approval_request') as
      | { approval?: { params?: Record<string, unknown> } }
      | undefined;
    expect(approval).toBeDefined();
    // 未走群消息摘要接管时 text 会保持空串
    expect(String(approval?.approval?.params?.text ?? '')).toContain('第一条要点');
  });

  it('非飞书域名工具即使携带 feishuPayloadMode 或 text 参数也不进入飞书群消息接管', async () => {
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    const registry = createToolRegistry([
      {
        name: 'wh_other',
        description: '其它域推送',
        parameters: z.object({ text: z.string() }),
        approval: { toolId: 'w2', host: 'api.example.com', feishuPayloadMode: 'plain_text', onPending: async () => {} },
        execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
      },
    ]);
    const longText = '这是非飞书域名工具的超长正文，必须原样保留不被摘要改写。'.repeat(40);
    streamTextMock.mockImplementation(() =>
      makeFakeResult({ toolCalls: [{ toolCallId: 'c-w2', toolName: 'wh_other', input: { text: longText } }] })
    );
    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '发出去' }],
        stepOutputLimit: 4096,
        signal: new AbortController().signal,
        errorId: 'e-w2',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        enablePlanning: false,
      })
    );
    const approval = events.find((e) => e.type === 'tool_approval_request') as
      | { approval?: { params?: Record<string, unknown> } }
      | undefined;
    expect(approval?.approval?.params?.text).toBe(longText);
  });

  it('F6: 连接器取源阻断时补写 blocked 审计，且 onFinish 结算 outcome 不为 success（无其它产出时）', async () => {
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    auditCreateMock.mockClear();
    const onFinishMock = vi.fn(async (fact: { outcome?: string; toolCalls?: Array<{ id: string; status: string }> }) => ({ type: 'stream_end' as const, outcome: fact.outcome ?? 'success' as const }));
    const registry = createToolRegistry([
      {
        name: 'feishu_create_doc',
        description: '建文档',
        parameters: z.object({ title: z.string(), markdown: z.string().optional() }),
        approval: {
          toolId: 'c1',
          host: 'open.feishu.cn',
          connector: { provider: 'feishu_docs' },
          onPending: async () => {},
        },
        execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
      },
    ]);
    streamTextMock.mockImplementation(() =>
      makeFakeResult({ toolCalls: [{ toolCallId: 'c-f6', toolName: 'feishu_create_doc', input: { title: 'T' } }] })
    );
    await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '存到飞书' }],
        stepOutputLimit: 4096,
        signal: new AbortController().signal,
        errorId: 'e-f6',
        runtime: await testRuntime(registry),
        onFinish: onFinishMock as never,
        enablePlanning: false,
        connectorSourceContext: {
          artifactContext: { workspaceOpen: false, directory: [{ id: 'a1', type: 'markdown', title: '报告' }] },
        },
      })
    );
    expect(auditCreateMock).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ outcome: 'blocked' }) }));
    expect(onFinishMock).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'failed' }));
  });

  it('本轮其它工具调用全部失败（无 success 记录）时连接器取源阻断同样复位产出标记为 failed 结算', async () => {
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    const onFinishMock = vi.fn(async (fact: { outcome?: string; toolCalls?: Array<{ id: string; status: string }> }) => ({ type: 'stream_end' as const, outcome: fact.outcome ?? 'success' as const }));
    const registry = createToolRegistry([
      {
        name: 'failing_search',
        description: '必失败的搜索',
        parameters: z.object({ q: z.string() }),
        execute: vi.fn(async () => ({ ok: false, contentForModel: '搜索失败', summaryForDisplay: '失败' })),
      },
      {
        name: 'feishu_create_doc',
        description: '建文档',
        parameters: z.object({ title: z.string(), markdown: z.string().optional() }),
        approval: {
          toolId: 'c1',
          host: 'open.feishu.cn',
          connector: { provider: 'feishu_docs' },
          onPending: async () => {},
        },
        execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
      },
    ]);
    streamTextMock
      .mockImplementationOnce(() =>
        makeFakeResult({ toolCalls: [{ toolCallId: 'c-fail', toolName: 'failing_search', input: { q: 'x' } }] })
      )
      .mockImplementation(() =>
        makeFakeResult({ toolCalls: [{ toolCallId: 'c-doc2', toolName: 'feishu_create_doc', input: { title: 'T' } }] })
      );
    await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '搜一下并存到飞书' }],
        stepOutputLimit: 4096,
        signal: new AbortController().signal,
        errorId: 'e-f6b',
        runtime: await testRuntime(registry),
        onFinish: onFinishMock as never,
        enablePlanning: false,
        disableEvaluator: true,
        connectorSourceContext: {
          artifactContext: { workspaceOpen: false, directory: [{ id: 'a1', type: 'markdown', title: '报告' }] },
        },
      })
    );
    expect(onFinishMock.mock.calls[0][0].toolCalls!.some((t: { id: string; status: string }) => t.id === 'c-fail' && t.status === 'failed')).toBe(true);
    expect(onFinishMock).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'failed' }));
  });

  it('本轮已有其它成功工具产出时，连接器取源阻断保留 toolProducedOutput（不误判整轮无产出）', async () => {
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    const onFinishMock = vi.fn(async (fact: { outcome?: string; toolCalls?: Array<{ id: string; status: string }> }) => ({ type: 'stream_end' as const, outcome: fact.outcome ?? 'success' as const }));
    const registry = createToolRegistry([
      {
        name: 'ok_search',
        description: '正常搜索',
        parameters: z.object({ q: z.string() }),
        execute: vi.fn(async () => ({ ok: true, contentForModel: '搜索成功内容', summaryForDisplay: '成功' })),
      },
      {
        name: 'feishu_create_doc',
        description: '建文档',
        parameters: z.object({ title: z.string(), markdown: z.string().optional() }),
        approval: {
          toolId: 'c1',
          host: 'open.feishu.cn',
          connector: { provider: 'feishu_docs' },
          onPending: async () => {},
        },
        execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' })),
      },
    ]);
    streamTextMock
      .mockImplementationOnce(() =>
        makeFakeResult({ toolCalls: [{ toolCallId: 'c-ok', toolName: 'ok_search', input: { q: 'x' } }] })
      )
      .mockImplementation(() =>
        makeFakeResult({ toolCalls: [{ toolCallId: 'c-doc3', toolName: 'feishu_create_doc', input: { title: 'T' } }] })
      );
    await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '搜一下并存到飞书' }],
        stepOutputLimit: 4096,
        signal: new AbortController().signal,
        errorId: 'e-f6c',
        runtime: await testRuntime(registry),
        onFinish: onFinishMock as never,
        enablePlanning: false,
        disableEvaluator: true,
        connectorSourceContext: {
          artifactContext: { workspaceOpen: false, directory: [{ id: 'a1', type: 'markdown', title: '报告' }] },
        },
      })
    );
    const fact = onFinishMock.mock.calls[0][0];
    expect(fact.toolCalls!.some((t: { id: string; status: string }) => t.id === 'c-ok' && t.status === 'success')).toBe(true);
    expect(fact.toolCalls!.some((t: { id: string; status: string }) => t.id === 'c-doc3' && t.status === 'failed')).toBe(true);
  });
});

describe('计划步骤预算耗尽与连败熔断的诚实收敛（ADR-0102）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
  });

  const makeSearchRegistry = (execute?: AgentToolSpec['execute']) =>
    createToolRegistry([
      {
        name: 'web_search',
        description: '测试搜索工具',
        parameters: z.object({ query: z.string() }),
        execute:
          execute ??
          (vi.fn(async ({ query }: { query: string }) => ({
            ok: true,
            contentForModel: `结果:${query}`,
            summaryForDisplay: `已搜索“${query}”`,
          }))),
      } as AgentToolSpec,
    ]);

  const lastStatusByStep = (events: Array<Record<string, unknown>>) => {
    const map = new Map<string, { status: string; summary?: string }>();
    for (const e of events) {
      if (e.type === 'plan_step_update') {
        map.set(String(e.stepId), {
          status: String(e.status),
          ...(typeof e.summary === 'string' ? { summary: e.summary } : {}),
        });
      }
    }
    return map;
  };

  it('1. 全局工具上限耗尽（第 10 次成功 + 第 11 次 skip）：交付步不误报连败失败，正常完成报告交付', async () => {
    vi.mocked(generateAgentPlan).mockResolvedValueOnce({
      id: 'plan-budget',
      title: '深度调研',
      steps: [
        { id: 's1', title: '检索清单', status: 'pending' },
        { id: 's2', title: '深度精读', status: 'pending' },
        { id: 's3', title: '行业背景', status: 'pending' },
        { id: 's4', title: '整合输出报告', status: 'pending' },
      ],
    });
    const execute = vi.fn(async ({ query }: { query: string }) => ({
      ok: true,
      contentForModel: `结果:${query}`,
      summaryForDisplay: `已搜索“${query}”`,
    }));
    const call = (id: string, q: string) => ({ toolCallId: id, toolName: 'web_search', input: { query: q } });

    streamTextMock
      .mockReturnValueOnce(makeFakeResult({ toolCalls: [call('c1', 'q1'), call('c2', 'q2')] }))
      .mockReturnValueOnce(
        makeFakeResult({ toolCalls: [call('c3', 'q3'), call('c4', 'q4'), call('c5', 'q5'), call('c6', 'q6')] })
      )
      .mockReturnValueOnce(makeFakeResult({ toolCalls: [call('c7', 'q7'), call('c8', 'q8'), call('c9', 'q9')] }))
      .mockReturnValueOnce(makeFakeResult({ toolCalls: [call('c10', 'q10'), call('c11', 'q11')] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: ['最终完整调研报告正文'] }));

    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'doubao',
        model: 'doubao-seed-1-6-flash',
        messages: [{ role: 'user', content: '深度调研国内编程模型' }],
        stepOutputLimit: 4096,
        maxSteps: 8,
        enablePlanning: true,
        disableEvaluator: false,
        signal: new AbortController().signal,
        errorId: 'test-total-budget-honest',
        runtime: await testRuntime(makeSearchRegistry(execute)),
        onFinish: onFinishMock,
      })
    );

    const serializedUpdates = JSON.stringify(events.filter((e) => e.type === 'plan_step_update'));
    expect(serializedUpdates).not.toContain('连续工具执行失败');
    const statusMap = lastStatusByStep(events);
    expect(statusMap.get('s1')?.status).toBe('completed');
    expect(statusMap.get('s2')?.status).toBe('completed');
    // s2 摘要必须诚实反映有 1 项未执行，且不以「已完成：」误导
    expect(statusMap.get('s2')?.summary).toContain('部分完成');
    expect(statusMap.get('s2')?.summary).not.toContain('已完成：');
    expect(statusMap.get('s4')?.status).toBe('completed');
    expect(statusMap.get('s4')?.summary).toContain('上限');
    // 预算耗尽后不进入质检自愈重试，直接生成完整报告
    expect(evaluateAgentProgressMock).not.toHaveBeenCalled();
    expect(JSON.stringify(events)).toContain('最终完整调研报告正文');
    // 11 次发起中 1 次超单轮 skip、1 次超全局 skip，真实执行 9 次
    expect(execute).toHaveBeenCalledTimes(9);
    // 注入收尾步的局限性提示须如实写明「工具调用次数已达上限」
    const summaryCall = streamTextMock.mock.calls[streamTextMock.mock.calls.length - 1][0];
    expect(JSON.stringify(summaryCall.messages)).toContain('本次工具调用次数已达上限');
  });

  it('2. 时间预算耗尽：不伪称连续失败，收尾交付步骤仍诚实收敛完成', async () => {
    vi.mocked(generateAgentPlan).mockResolvedValueOnce({
      id: 'plan-time',
      title: '时间预算调研',
      steps: [
        { id: 's1', title: '第一轮检索', status: 'pending' },
        { id: 's2', title: '第二轮检索', status: 'pending' },
        { id: 's3', title: '整合输出', status: 'pending' },
      ],
    });
    const execute = vi.fn(async ({ query }: { query: string }) => ({
      ok: true,
      contentForModel: `结果:${query}`,
      summaryForDisplay: `已搜索“${query}”`,
    }));
    let nowValue = 1_000_000;
    // 第 1 次检索真实执行耗时 5000ms，执行完毕后超出整请求 1000ms 时间预算
    execute.mockImplementation(async ({ query }: { query: string }) => {
      nowValue += 5000;
      return { ok: true, contentForModel: `结果:${query}`, summaryForDisplay: `已搜索“${query}”` };
    });
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowValue);
    try {
      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [{ toolCallId: 'c1', toolName: 'web_search', input: { query: 'q1' } }],
          })
        )
        .mockReturnValueOnce(makeFakeResult({ textParts: ['时间预算耗尽后的收尾报告'] }));

      const events = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'doubao',
          model: 'doubao-seed-1-6-flash',
          messages: [{ role: 'user', content: '查资料' }],
          stepOutputLimit: 4096,
          maxSteps: 6,
          runTimeBudgetMs: 1000,
          enablePlanning: true,
          disableEvaluator: false,
          signal: new AbortController().signal,
          errorId: 'test-time-budget-honest',
          runtime: await testRuntime(makeSearchRegistry(execute)),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        })
      );

      const serializedUpdates = JSON.stringify(events.filter((e) => e.type === 'plan_step_update'));
      expect(serializedUpdates).not.toContain('连续工具执行失败');
      const statusMap = lastStatusByStep(events);
      expect(statusMap.get('s1')?.status).toBe('completed');
      expect(statusMap.get('s2')?.status).toBe('skipped');
      expect(statusMap.get('s3')?.status).toBe('completed');
      expect(execute).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(events)).toContain('时间预算耗尽后的收尾报告');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('3. 真实连败熔断（连续 3 次抛错）：只标真正失败的当前步骤，不误伤下一步、不放绿当前步', async () => {
    vi.mocked(generateAgentPlan).mockResolvedValueOnce({
      id: 'plan-fail',
      title: '失败归因测试',
      steps: [
        { id: 's1', title: '正常检索', status: 'pending' },
        { id: 's2', title: '故障检索', status: 'pending' },
        { id: 's3', title: '未执行步骤', status: 'pending' },
        { id: 's4', title: '最终整合报告', status: 'pending' },
      ],
    });
    const execute = vi
      .fn()
      .mockImplementationOnce(async ({ query }: { query: string }) => ({
        ok: true,
        contentForModel: `结果:${query}`,
        summaryForDisplay: `已搜索“${query}”`,
      }))
      .mockRejectedValue(new Error('上游服务不可用'));
    const call = (id: string, q: string) => ({ toolCallId: id, toolName: 'web_search', input: { query: q } });

    streamTextMock
      .mockReturnValueOnce(makeFakeResult({ toolCalls: [call('ok1', 'good')] }))
      .mockReturnValueOnce(
        makeFakeResult({ toolCalls: [call('bad1', 'b1'), call('bad2', 'b2'), call('bad3', 'b3')] })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['基于已有信息的降级总结'] }));

    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'doubao',
        model: 'doubao-seed-1-6-flash',
        messages: [{ role: 'user', content: '查资料' }],
        stepOutputLimit: 4096,
        maxSteps: 8,
        enablePlanning: true,
        disableEvaluator: true,
        signal: new AbortController().signal,
        errorId: 'test-consecutive-failure-attribution',
        runtime: await testRuntime(makeSearchRegistry(execute)),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      })
    );

    expect(execute).toHaveBeenCalledTimes(4);
    const statusMap = lastStatusByStep(events);
    expect(statusMap.get('s1')?.status).toBe('completed');
    expect(statusMap.get('s2')?.status).toBe('failed');
    expect(statusMap.get('s2')?.summary).toContain('连续 3 次工具执行失败');
    expect(statusMap.get('s3')?.status).toBe('skipped');
    expect(statusMap.get('s4')?.status).toBe('skipped');
    // 摘要不得把 3 连败轮次伪装成「已完成：…」
    expect(statusMap.get('s2')?.summary).not.toContain('已完成：');
  });

  it('4. 反态：模型主动结束工具调用（未达预算）时保持既有 summary 收敛文案（不误用预算文案）', async () => {
    vi.mocked(generateAgentPlan).mockResolvedValueOnce({
      id: 'plan-normal-end',
      title: '正常收敛',
      steps: [
        { id: 's1', title: '检索', status: 'pending' },
        { id: 's2', title: '撰写报告', status: 'pending' },
      ],
    });
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'c1', toolName: 'web_search', input: { query: '正常' } }],
        })
      )
      // 模型主动输出文本不再调工具 → shouldSummarize 优雅进入收尾
      .mockReturnValueOnce(makeFakeResult({ textParts: ['信息已足够，准备写报告'] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: ['正常交付报告全文'] }));

    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'doubao',
        model: 'doubao-seed-1-6-flash',
        messages: [{ role: 'user', content: '查资料写报告' }],
        stepOutputLimit: 4096,
        maxSteps: 6,
        enablePlanning: true,
        disableEvaluator: true,
        signal: new AbortController().signal,
        errorId: 'test-normal-summary-entry',
        runtime: await testRuntime(makeSearchRegistry()),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      })
    );

    const statusMap = lastStatusByStep(events);
    expect(statusMap.get('s2')?.status).toBe('completed');
    expect(statusMap.get('s2')?.summary).toBe('任务交付完成');
    expect(JSON.stringify(events)).not.toContain('检索预算已达上限');
  });
});

describe('计划预算收敛补充路径（变异覆盖）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    generateAgentPlanMock.mockResolvedValue(null);
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
  });

  it('5. 普通轮次含超限 skip 但未触发全局 halt：摘要如实标未执行而非普通失败或已完成', async () => {
    vi.mocked(generateAgentPlan).mockResolvedValueOnce({
      id: 'p-normal-skip',
      title: '普通检索',
      steps: [
        { id: 's1', title: '首轮检索', status: 'pending' },
        { id: 's2', title: '补充检索', status: 'pending' },
        { id: 's3', title: '汇总交付', status: 'pending' },
      ],
    });
    const execute = vi.fn(async ({ query }: { query: string }) => ({
      ok: true,
      contentForModel: `ok:${query}`,
      summaryForDisplay: `已搜索“${query}”`,
    }));
    const registry = createToolRegistry([
      {
        name: 'web_search',
        description: '搜索',
        parameters: z.object({ query: z.string() }),
        execute,
      } as AgentToolSpec,
    ]);
    const call = (id: string, q: string) => ({ toolCallId: id, toolName: 'web_search', input: { query: q } });

    streamTextMock
      // 第 1 轮发起 4 个，第 4 个超单轮 skip；累计 5 < 10 不触发全局 halt，推进到 s2
      .mockReturnValueOnce(
        makeFakeResult({ toolCalls: [call('a1', '1'), call('a2', '2'), call('a3', '3'), call('a4', '4')] })
      )
      // 第 2 轮正常 1 个成功，推进到 s3
      .mockReturnValueOnce(makeFakeResult({ toolCalls: [call('b1', '5')] }))
      // 第 3 轮模型停止调工具 → shouldSummarize 转收尾；第 4 次为独立收尾模型调用
      .mockReturnValueOnce(makeFakeResult({ textParts: ['信息已足够'] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: ['最终总结报告全文内容完整交付'] }));

    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'doubao',
        model: 'doubao-seed-1-6-flash',
        messages: [{ role: 'user', content: '检索对比' }],
        stepOutputLimit: 4096,
        maxSteps: 6,
        enablePlanning: true,
        disableEvaluator: true,
        signal: new AbortController().signal,
        errorId: 'test-normal-round-skip',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      })
    );

    // F1 反假绿：确认编排全程正常结束、未走异常 catch 兜底，且模型调用次数与预期严格一致
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(streamTextMock).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(events)).toContain('最终总结报告全文内容完整交付');
    const s1Done = [...events].reverse().find((e) => e.type === 'plan_step_update' && e.stepId === 's1' && e.status === 'completed');
    expect(String(s1Done?.summary)).toContain('部分完成：');
    expect(String(s1Done?.summary)).toContain('1 项未执行（本轮工具调用数量超过上限（3 次））');
    expect(String(s1Done?.summary)).not.toContain('项失败');
    expect(String(s1Done?.summary)).not.toContain('已完成：');
  });

  it('6. 循环顶部命中时间预算耗尽（前一轮 nudge_continue 未推进 halted）：顶部路径归因预算且不伪报连败', async () => {
    vi.mocked(generateAgentPlan).mockResolvedValueOnce({
      id: 'p-top-halt',
      title: '顶部预算耗尽',
      steps: [
        { id: 's1', title: '首轮搜索', status: 'pending' },
        { id: 's2', title: '二轮搜索', status: 'pending' },
        { id: 's3', title: '整合报告', status: 'pending' },
      ],
    });
    let nowValue = 2_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowValue);
    try {
      streamTextMock
        .mockImplementationOnce(() => {
          nowValue += 8000; // 第 1 轮模型思考就消耗了 8s > runTimeBudgetMs(2s)，且无本地工具返回 nudge_continue
          return {
            fullStream: (async function* () {
              yield {
                type: 'tool-call',
                toolCallId: 'srv-1',
                toolName: 'web_search',
                input: { query: 'ark' },
                providerExecuted: true,
              };
              yield {
                type: 'tool-result',
                toolCallId: 'srv-1',
                toolName: 'web_search',
                output: { type: 'text', value: '搜索结果' },
                providerExecuted: true,
              };
            })(),
            toolCalls: Promise.resolve([
              { toolCallId: 'srv-1', toolName: 'web_search', input: { query: 'ark' }, providerExecuted: true },
            ]),
            usage: Promise.resolve(DEFAULT_USAGE),
            finishReason: Promise.resolve('stop'),
            response: Promise.resolve({ id: 'resp_srv_1', messages: [{ role: 'assistant', content: '' }] }),
          };
        })
        .mockReturnValueOnce(makeFakeResult({ textParts: ['基于首轮搜索结果的报告'] }));

      const events = await readSseEvents(
        runAgent({
          userId: 'u1',
          provider: 'doubao',
          model: 'doubao-seed-1-6-flash',
          messages: [{ role: 'user', content: '搜索一下' }],
          stepOutputLimit: 4096,
          maxSteps: 6,
          runTimeBudgetMs: 2000,
          enablePlanning: true,
          disableEvaluator: false,
          signal: new AbortController().signal,
          errorId: 'test-top-loop-budget-halt',
          runtime: await testRuntime(createToolRegistry([])),
          onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
        })
      );

      const updateJson = JSON.stringify(events.filter((e) => e.type === 'plan_step_update'));
      expect(updateJson).not.toContain('连续工具执行失败');
      expect(updateJson).not.toContain('"status":"failed"');
      // 只调用了 2 次模型：第 1 轮决策 + 循环顶拦截后直接进收尾，不再发起第 2 轮决策
      expect(streamTextMock).toHaveBeenCalledTimes(2);
      expect(evaluateAgentProgressMock).not.toHaveBeenCalled();
      const summaryCall = streamTextMock.mock.calls[streamTextMock.mock.calls.length - 1][0];
      expect(JSON.stringify(summaryCall.messages)).toContain('执行时间已达本次预算上限');
    } finally {
      nowSpy.mockRestore();
    }
  });
});

it('7. 用户主动中断（非治理 halt）时走循环顶 abort：计划步骤绝不误标「连续工具执行失败」', async () => {
  vi.stubEnv('ARK_API_KEY', 'test-ark-key');
  vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
  generateAgentPlanMock.mockReset();
  generateAgentPlanMock.mockResolvedValueOnce({
    id: 'p-user-abort',
    title: '用户中断计划',
    steps: [
      { id: 's1', title: '首轮检索', status: 'pending' },
      { id: 's2', title: '二轮检索', status: 'pending' },
    ],
  });
  evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
  const ac = new AbortController();
  const execute = vi.fn(async () => {
    ac.abort(); // 第 1 轮工具执行完成后用户主动中断
    return { ok: true, contentForModel: 'ok', summaryForDisplay: '完成' };
  });
  const registry = createToolRegistry([
    {
      name: 'test_abort_tool',
      description: '测试中断工具',
      parameters: z.object({ q: z.string() }),
      execute,
    } as AgentToolSpec,
  ]);
  streamTextMock
    .mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'c1', toolName: 'test_abort_tool', input: { q: '1' } }],
      })
    )
    .mockReturnValueOnce(makeFakeResult({ textParts: ['已停止的用户中断收尾'] }));

  const events = await readSseEvents(
    runAgent({
      userId: 'u1',
      provider: 'doubao',
      model: 'doubao-seed-1-6-flash',
      messages: [{ role: 'user', content: '查资料' }],
      stepOutputLimit: 4096,
      maxSteps: 5,
      enablePlanning: true,
      disableEvaluator: true,
      signal: ac.signal,
      errorId: 'test-user-abort-not-failure',
      runtime: await testRuntime(registry),
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
    })
  );

  const updatesJson = JSON.stringify(events.filter((e) => e.type === 'plan_step_update'));
  expect(updatesJson).not.toContain('连续');
  expect(updatesJson).not.toContain('"status":"failed"');
  expect(execute).toHaveBeenCalledTimes(1);
});

describe('审查修复补充：中止 skip 与末轮预算归因（F1/F2）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    generateAgentPlanMock.mockReset();
    generateAgentPlanMock.mockResolvedValue(null);
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
  });

  it('8. 同轮内用户中止：第 1 个工具执行时 abort，后续 3 个被跳过（已取消 skip）不计连败、不误报失败', async () => {
    generateAgentPlanMock.mockResolvedValueOnce({
      id: 'p-abort-skip',
      title: '中止保护计划',
      steps: [
        { id: 's1', title: '首轮检索', status: 'pending' },
        { id: 's2', title: '二轮检索', status: 'pending' },
      ],
    });
    const ac = new AbortController();
    const execute = vi.fn(async () => {
      ac.abort(); // 第 1 个工具执行时用户按下停止
      return { ok: true, contentForModel: 'ok', summaryForDisplay: '已完成第一次检索' };
    });
    const registry = createToolRegistry([
      {
        name: 'abort_skip_tool',
        description: '中止 skip 测试工具',
        parameters: z.object({ q: z.string() }),
        execute,
      } as AgentToolSpec,
    ]);
    const call = (id: string, q: string) => ({ toolCallId: id, toolName: 'abort_skip_tool', input: { q } });
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({ toolCalls: [call('c1', 'q1'), call('c2', 'q2'), call('c3', 'q3'), call('c4', 'q4')] })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['用户中止后仅基于已完成信息总结'] }));

    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'doubao',
        model: 'doubao-seed-1-6-flash',
        messages: [{ role: 'user', content: '查资料' }],
        stepOutputLimit: 4096,
        maxSteps: 6,
        enablePlanning: true,
        disableEvaluator: true,
        signal: ac.signal,
        errorId: 'test-same-round-abort-skip',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      })
    );

    // 只有第 1 个工具真实执行，后 3 个被管道以「已取消」skip 拦截（各产生 tool_result）
    expect(execute).toHaveBeenCalledTimes(1);
    const results = events.filter((e) => e.type === 'tool_result');
    expect(results.length).toBe(4);
    expect(results.slice(1).every((r) => String(r.summary).includes('已取消'))).toBe(true);
    const updatesJson = JSON.stringify(events.filter((e) => e.type === 'plan_step_update'));
    expect(updatesJson).not.toContain('连续');
    expect(updatesJson).not.toContain('"status":"failed"');
  });

  it('9. F2 反态：预算恰在最后一轮常规决策步耗尽（maxSteps=4，regularLimit=2）时仍准确归因预算而非「提前交付」', async () => {
    generateAgentPlanMock.mockResolvedValueOnce({
      id: 'p-last-regular-budget',
      title: '末轮常规预算测试',
      steps: [
        { id: 's1', title: '检索步骤1', status: 'pending' },
        { id: 's2', title: '检索步骤2', status: 'pending' },
        { id: 's3', title: '检索步骤3', status: 'pending' },
        { id: 's4', title: '最终交付步', status: 'pending' },
      ],
    });
    const execute = vi.fn(async ({ query }: { query: string }) => ({
      ok: true,
      contentForModel: `ok:${query}`,
      summaryForDisplay: `已搜索“${query}”`,
    }));
    const registry = createToolRegistry([
      {
        name: 'web_search',
        description: '搜索',
        parameters: z.object({ query: z.string() }),
        execute,
      } as AgentToolSpec,
    ]);
    const call = (id: string, q: string) => ({ toolCallId: id, toolName: 'web_search', input: { query: q } });

    streamTextMock
      // 第 1 轮：3 个成功（total=3），推进 s1→completed、s2→running
      .mockReturnValueOnce(makeFakeResult({ toolCalls: [call('r1a', '1'), call('r1b', '2'), call('r1c', '3')] }))
      // 第 2 轮（恰为 regularDecisionStepsLimit = 2）：10 个调用使 totalCalls 达到 11（第 11 个 skip）
      // 轮末触发 total_calls halt：必须立即设置 budgetHaltReason 并退出，绝不能再进 evaluator 首检
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: Array.from({ length: 10 }, (_, i) => call(`r2_${i}`, `q2_${i}`)),
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['最后一轮常规预算耗尽后的诚实报告'] }));

    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'doubao',
        model: 'doubao-seed-1-6-flash',
        messages: [{ role: 'user', content: '深度检索' }],
        stepOutputLimit: 4096,
        maxSteps: 4,
        enablePlanning: true,
        disableEvaluator: false,
        signal: new AbortController().signal,
        errorId: 'test-last-regular-step-budget',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      })
    );

    // 断言 1：预算耗尽后立即退出，未进入质检首检，总模型调用严格为 2 次决策 + 1 次收尾 = 3 次
    expect(evaluateAgentProgressMock).not.toHaveBeenCalled();
    expect(streamTextMock).toHaveBeenCalledTimes(3);

    const updatesJson = JSON.stringify(events.filter((e) => e.type === 'plan_step_update'));
    // 断言 2：未执行步骤绝不能被误写为「提前交付，步骤已略过」，必须注明预算上限原因
    expect(updatesJson).not.toContain('提前交付');
    expect(updatesJson).toContain('检索预算已达上限');
    expect(updatesJson).not.toContain('连续工具执行失败');
    expect(JSON.stringify(events)).toContain('最后一轮常规预算耗尽后的诚实报告');

    const finalMap = new Map<string, { status: string; summary?: string }>();
    for (const e of events) {
      if (e.type === 'plan_step_update') {
        finalMap.set(String(e.stepId), { status: String(e.status), summary: e.summary as string | undefined });
      }
    }
    expect(finalMap.get('s4')?.status).toBe('completed');
    expect(String(finalMap.get('s4')?.summary)).toContain('已基于已收集资料完成报告交付');
  });
});

describe('深度调研阶段语义推进与交付解耦 (ADR-0103)', () => {
  const searchSpec: AgentToolSpec = {
    name: 'search_tool',
    description: '测试检索工具',
    parameters: z.object({ q: z.string() }),
    execute: vi.fn(async (args: unknown) => {
      const q = (args as { q?: string })?.q ?? '';
      return { ok: true, contentForModel: `关于${q}的资料`, summaryForDisplay: `已搜索“${q}”` };
    }),
  };

  const makePlan = (count = 4) => ({
    id: 'plan-dr',
    title: '深度调研计划',
    steps: Array.from({ length: count }, (_, i) => ({
      id: `s${i + 1}`,
      title: i === count - 1 ? '整合输出结构化调研报告' : `检索维度${i + 1}`,
      status: 'pending' as const,
    })),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    evaluateAgentProgressMock.mockReset();
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockReset();
    generateAgentPlanMock.mockResolvedValue(makePlan(4));
    vi.mocked(searchSpec.execute).mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const toolRound = (id: string, q: string) =>
    makeFakeResult({
      toolCalls: [{ toolCallId: id, toolName: 'search_tool', input: { q } }],
      response: { id: `resp_${id}` },
    });

  const textRound = (text: string) =>
    makeFakeResult({ textParts: [text], response: { id: `resp_txt_${Math.random()}` } });

  async function runDeepResearch(opts: { maxSteps?: number; maxToolCallsTotal?: number; prompt?: string } = {}) {
    const registry = createToolRegistry([searchSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    const stream = runAgent({
      userId: 'u1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: opts.prompt ?? '请对国产 AI 编程模型做深度调研' }],
      stepOutputLimit: 2048,
      maxSteps: opts.maxSteps ?? 8,
      ...(opts.maxToolCallsTotal !== undefined ? { maxToolCallsTotal: opts.maxToolCallsTotal } : {}),
      signal: new AbortController().signal,
      errorId: 'test-dr-stage',
      runtime: await testRuntime(registry),
      capabilityPack: 'deep-research',
      disableEvaluator: false,
      onFinish: onFinishMock,
    });
    const events = await readSseEvents(stream);
    const finalMap = new Map<string, { status: string; summary?: string }>();
    for (const e of events) {
      if (e.type === 'plan_step_update') {
        finalMap.set(String(e.stepId), { status: String(e.status), summary: e.summary as string | undefined });
      }
    }
    return { events, finalMap, onFinishMock };
  }

  it('1. 检索步跨轮推进（第 1 轮工具后保持 running，模型返回纯文本才 completed 并推进下一步）+ 末步直进无工具收尾', async () => {
    streamTextMock
      // 第 1 检索步：第 1 轮工具（不推进），第 2 轮纯文本（阶段完成，推进到第 2 检索步）
      .mockReturnValueOnce(toolRound('c1', '背景现状'))
      .mockReturnValueOnce(textRound('背景资料已收集充分，进入下一环节'))
      // 第 2 检索步：第 1 轮工具（未推进）+ 第 2 轮工具（跑满 K=2 硬顶强制推进到第 3 检索步）
      .mockReturnValueOnce(toolRound('c2', '核心数据'))
      .mockReturnValueOnce(toolRound('c3', '对比指标'))
      // 第 3 检索步：第 1 轮工具 + 第 2 轮纯文本（阶段完成，进入末步交付；末步纯文本再收尾 -> 或直接进末步后交付）
      .mockReturnValueOnce(toolRound('c4', '趋势风险'))
      .mockReturnValueOnce(textRound('交叉验证已完成'))
      // 末步（第 4 步）：模型简短确认结束工具调用 -> 进入 8192 tokens 无工具收尾撰写步
      .mockReturnValueOnce(textRound('检索资料已整理完毕，开始撰写报告'))
      .mockReturnValueOnce(textRound('# 完整调研报告\n\n全部检索环节已完成并交叉验证。'));

    const { events, finalMap, onFinishMock } = await runDeepResearch({ maxSteps: 8 });

    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(streamTextMock).toHaveBeenCalledTimes(8);
    expect(streamTextMock.mock.calls[7][0].tools).toBeUndefined();
    expect(onFinishMock).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'success' }));

    // 前 3 个检索阶段均完成，末步也完成
    for (const id of ['step-1', 'step-2', 'step-3', 'step-4']) {
      expect(finalMap.get(id)?.status).toBe('completed');
    }
    // s1 由纯文本推进，包含其检索结果摘要；s2 跑满 2 轮硬顶推进，摘要包含两轮结果
    expect(String(finalMap.get('step-1')?.summary)).toContain('背景现状');
    expect(String(finalMap.get('step-2')?.summary)).toContain('核心数据');
    expect(String(finalMap.get('step-2')?.summary)).toContain('对比指标');

    // 关键证伪断言：s1 的首次 completed 更新必须发生在 c1 工具结果事件之后、而非在 c2 工具调用之前提前发生
    const firstS1CompletedIdx = events.findIndex(
      (e) => e.type === 'plan_step_update' && e.stepId === 'step-1' && e.status === 'completed'
    );
    const c2ToolCallIdx = events.findIndex(
      (e) => e.type === 'tool_call' && (e.call as { id?: string })?.id === 'c2'
    );
    expect(firstS1CompletedIdx).toBeGreaterThan(-1);
    expect(c2ToolCallIdx).toBeGreaterThan(firstS1CompletedIdx);

    // 末步（s4）执行期间没有任何检索工具挂在它名下：c4 之后再无 tool_call
    const s4FirstRunningIdx = events.findIndex(
      (e) => e.type === 'plan_step_update' && e.stepId === 'step-4' && e.status === 'running'
    );
    expect(s4FirstRunningIdx).toBeGreaterThan(-1);
    const toolCallsAfterS4Running = events
      .slice(s4FirstRunningIdx)
      .filter((e) => e.type === 'tool_call');
    expect(toolCallsAfterS4Running).toHaveLength(0);

    // 末步经无工具收尾撰写步完整输出结构化报告（上述已断言第 8 次调用 tools 为 undefined）
    expect(JSON.stringify(events)).toContain('完整调研报告');
  });

  it('2. 末步常规最多 1 轮工具后硬切无工具收尾（不再发起第 2 轮末步检索决策）', async () => {
    // 前 3 检索步各 1 轮工具 + 1 次纯文本推进 = 6 次？受 regularDecisionStepsLimit=6 限制，改为：
    // 第 1、2 检索步各跑满 2 轮工具（4 轮）推进到第 3 检索步（第 5 轮），第 3 检索步第 1 轮工具（第 6 轮？会超）
    // 更直接的配置：maxSteps: 7 -> maxDecisionSteps=6, regularDecisionStepsLimit=5；让第 1 检索步纯文本零进展被 nudge 一次？
    // 最干净：Planner 只给 2 检索 + 1 交付（规整 R 仍 3），改为通过前 2 个检索步各 1 轮工具+纯文本（4 轮）、第 3 检索步 1 轮工具满 K 需要 2 轮 -> 6 轮已用完。
    // 因此验证「末步 1 轮工具硬顶」用 Planner 早收敛：第 1、2 检索步各 1 轮工具后模型给纯文本推进（4 次决策），
    // 第 3 检索步用第 5 次决策发工具、第 6 次决策纯文本 -> regular=6 用满后末步直接进收尾，无法测末步工具。
    // 改用低 R 场景：maxSteps: 4 -> regularDecisionStepsLimit = 2，R = floor(2/2)=1（1 个检索阶段 + 1 个交付阶段，共 2 步）！
    generateAgentPlanMock.mockResolvedValueOnce({
      id: 'p-low',
      title: '精简调研',
      steps: [
        { id: 'step-1', title: '检索核心信息', status: 'pending' },
        { id: 'step-2', title: '整合输出报告', status: 'pending' },
      ],
    });

    streamTextMock
      // 第 1 检索步：第 1 轮工具后纯文本推进到末步（2 次决策）
      .mockReturnValueOnce(toolRound('c1', '核心信息'))
      .mockReturnValueOnce(textRound('本阶段检索完毕'))
      // 末步常规决策：模型发起 1 轮工具 -> 执行后必须立即退出常规循环进入收尾，不再调第 4 次决策模型
      .mockReturnValueOnce(toolRound('c2', '末步补充动作'))
      // 无工具收尾步
      .mockReturnValueOnce(textRound('# 末步一轮工具后的报告'));

    const { events, finalMap } = await runDeepResearch({ maxSteps: 4 });

    expect(events.some((e) => e.type === 'error')).toBe(false);
    // 恰好 4 次 streamText：2 次检索步决策 + 1 次末步工具决策 + 1 次无工具收尾
    expect(streamTextMock).toHaveBeenCalledTimes(4);
    expect(streamTextMock.mock.calls[3][0].tools).toBeUndefined();
    expect(finalMap.get('step-1')?.status).toBe('completed');
    expect(finalMap.get('step-2')?.status).toBe('completed');
    expect(JSON.stringify(events)).toContain('末步一轮工具后的报告');
  });

  it('3. 零工具进展防偷懒：第 1 检索步首次纯文本不推进并回注提示，第二次调用工具后正常完成', async () => {
    // maxSteps: 5 -> regularDecisionStepsLimit = 3 -> R = 1（1 个检索阶段 + 1 个交付阶段）
    streamTextMock
      // 第 1 检索步第 1 次：零工具返回纯文本 -> 不推进，回注提示
      .mockReturnValueOnce(textRound('我觉得不用搜了直接说吧'))
      // 第 1 检索步第 2 次：执行真实工具
      .mockReturnValueOnce(toolRound('c1', '背景资料'))
      // 第 1 检索步第 3 次：有进展后返回纯文本 -> 正常推进到末步
      .mockReturnValueOnce(textRound('本阶段已检索充分'))
      // 末步确认结束工具 -> 无工具收尾撰写
      .mockReturnValueOnce(textRound('开始撰写报告'))
      .mockReturnValueOnce(textRound('# 完整报告'));

    const { events, finalMap } = await runDeepResearch({ maxSteps: 5 });

    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(streamTextMock).toHaveBeenCalledTimes(5);
    expect(finalMap.get('step-1')?.status).toBe('completed');
    expect(finalMap.get('step-2')?.status).toBe('completed');
    // s1 首次零进展纯文本没有跳过：没有 tool_call 之前不允许有 step-1 completed
    const s1CompletedIdx = events.findIndex(
      (e) => e.type === 'plan_step_update' && e.stepId === 'step-1' && e.status === 'completed'
    );
    const c1Idx = events.findIndex(
      (e) => e.type === 'tool_call' && (e.call as { id?: string })?.id === 'c1'
    );
    expect(c1Idx).toBeGreaterThan(-1);
    expect(s1CompletedIdx).toBeGreaterThan(c1Idx);
    // 第 2 次 streamText 的 messages 中包含零工具进展引导提示
    const secondCallMessages = JSON.stringify(streamTextMock.mock.calls[1][0].messages);
    expect(secondCallMessages).toContain('当前检索阶段尚未获取到有效检索结果');
  });

  it('4. 连续两次零工具纯文本才诚实跳过剩余检索阶段并进入报告撰写（不标 failed）', async () => {
    streamTextMock
      .mockReturnValueOnce(textRound('第一次：不需要搜'))
      .mockReturnValueOnce(textRound('第二次：仍然直接总结'))
      .mockReturnValueOnce(textRound('基于已有资料开始撰写报告'))
      .mockReturnValueOnce(textRound('# 基于已有知识的诚实报告'));

    const { events, finalMap } = await runDeepResearch({ maxSteps: 8 });

    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(streamTextMock).toHaveBeenCalledTimes(4);
    expect(finalMap.get('step-1')?.status).toBe('skipped');
    expect(finalMap.get('step-2')?.status).toBe('skipped');
    expect(finalMap.get('step-3')?.status).toBe('skipped');
    expect(finalMap.get('step-4')?.status).toBe('completed');
    for (const [, v] of finalMap) expect(v.status).not.toBe('failed');
    expect(JSON.stringify(events)).toContain('基于已有知识的诚实报告');
  });

  it('5. Planner 失败返回 null 时生成兜底 4 环节计划卡片并完整执行', async () => {
    generateAgentPlanMock.mockResolvedValueOnce(null);

    streamTextMock
      .mockReturnValueOnce(toolRound('c1', '背景'))
      .mockReturnValueOnce(textRound('背景已充分'))
      .mockReturnValueOnce(toolRound('c2', '数据'))
      .mockReturnValueOnce(textRound('数据已充分'))
      .mockReturnValueOnce(toolRound('c3', '趋势'))
      .mockReturnValueOnce(textRound('趋势已充分'))
      .mockReturnValueOnce(textRound('开始撰写报告'))
      .mockReturnValueOnce(textRound('# 兜底计划完整报告'));

    const { events, finalMap } = await runDeepResearch({ maxSteps: 8 });

    const planCreated = events.find((e) => e.type === 'plan_created') as
      | { plan?: { steps?: Array<{ id: string }> } }
      | undefined;
    expect(planCreated?.plan?.steps).toHaveLength(4);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    for (const [, v] of finalMap) expect(v.status).toBe('completed');
    expect(JSON.stringify(events)).toContain('兜底计划完整报告');
  });

  it('6. 计划干预续跑请求不生成兜底计划也不调用 Planner（US-8 隔离）', async () => {
    streamTextMock
      .mockReturnValueOnce(toolRound('c1', '补充'))
      .mockReturnValueOnce(textRound('# 续跑后的报告'));

    const { events } = await runDeepResearch({
      maxSteps: 8,
      prompt: '请根据已调整的计划继续执行后续步骤：\n1. 补充检索竞品',
    });

    expect(generateAgentPlanMock).not.toHaveBeenCalled();
    expect(events.some((e) => e.type === 'plan_created')).toBe(false);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(JSON.stringify(events)).toContain('续跑后的报告');
  });

  it('7. 深度调研默认工具预算提升至 24（前 18 次含少量 skip 不触发 total_calls 降级），普通模式仍默认 10', async () => {
    // 深度调研下让检索阶段连续因单轮超发出现 skip：共 6 轮每轮发 4 个工具（3 执行 + 1 skip = 24 次发起）
    // 前 2 个检索阶段在第 2、4 轮末因 K=2 硬顶推进，第 3 个检索阶段第 5 轮发 4 个工具后，
    // 若默认预算仍为 10，第 4 轮就会提前 total_calls 耗尽；预算 24 下第 5 轮模型纯文本推进进末步 -> 收尾成功
    const fourCalls = (base: string, round: number) =>
      makeFakeResult({
        toolCalls: [0, 1, 2, 3].map((j) => ({
          toolCallId: `${base}_${round}_${j}`,
          toolName: 'search_tool',
          input: { q: `${base}-${round}-${j}` },
        })),
        response: { id: `r_${round}` },
      });

    streamTextMock
      .mockReturnValueOnce(fourCalls('a', 1))
      .mockReturnValueOnce(fourCalls('a', 2)) // 第 1 检索步满 2 轮（8 发起，6 成功 2 skip）-> 推进 s2
      .mockReturnValueOnce(fourCalls('b', 3))
      .mockReturnValueOnce(fourCalls('b', 4)) // 第 2 检索步满 2 轮（累计 16 发起）-> 推进 s3
      .mockReturnValueOnce(fourCalls('c', 5)) // 第 3 检索步第 1 轮（累计 20 发起，若上限为 10 或 18 此处早已 halt）
      .mockReturnValueOnce(textRound('第 3 阶段信息充分')) // 第 3 检索步完成 -> 激活末步交付
      .mockReturnValueOnce(textRound('开始撰写报告')) // 末步确认结束工具
      .mockReturnValueOnce(textRound('# 24 预算下未误触上限的完整报告')); // 无工具收尾撰写

    const { events, finalMap } = await runDeepResearch({ maxSteps: 8 });
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(streamTextMock).toHaveBeenCalledTimes(8);
    expect(finalMap.get('step-1')?.status).toBe('completed');
    expect(finalMap.get('step-2')?.status).toBe('completed');
    expect(finalMap.get('step-3')?.status).toBe('completed');
    expect(finalMap.get('step-4')?.status).toBe('completed');
    expect(JSON.stringify(events)).not.toContain('检索预算已达上限');
    expect(JSON.stringify(events)).not.toContain('本次工具调用次数已达上限');
    expect(JSON.stringify(events)).toContain('24 预算下未误触上限的完整报告');
  });
});

describe('深度调研阶段推进补充反态与自愈豁免 (ADR-0103)', () => {
  const searchSpec2: AgentToolSpec = {
    name: 'search_tool',
    description: '测试检索工具',
    parameters: z.object({ q: z.string() }),
    execute: vi.fn(async (args: unknown) => {
      const q = (args as { q?: string })?.q ?? '';
      return { ok: true, contentForModel: `资料:${q}`, summaryForDisplay: `已搜索“${q}”` };
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    evaluateAgentProgressMock.mockReset();
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockReset();
    vi.mocked(searchSpec2.execute).mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const toolRound2 = (id: string, q: string) =>
    makeFakeResult({
      toolCalls: [{ toolCallId: id, toolName: 'search_tool', input: { q } }],
      response: { id: `r_${id}` },
    });
  const textRound2 = (t: string) => makeFakeResult({ textParts: [t] });

  async function runWithPack(capabilityPack?: string, prompt = '请对比三个云厂商的价格与性能差异') {
    const registry = createToolRegistry([searchSpec2]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    const stream = runAgent({
      userId: 'u1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: prompt }],
      stepOutputLimit: 2048,
      maxSteps: 8,
      signal: new AbortController().signal,
      errorId: 'test-dr-extra',
      runtime: await testRuntime(registry),
      ...(capabilityPack ? { capabilityPack } : {}),
      onFinish: onFinishMock,
    });
    const events = await readSseEvents(stream);
    const updates = events.filter((e) => e.type === 'plan_step_update');
    return { events, updates, onFinishMock };
  }

  it('US-8 反态：未选 deep-research（普通 Agent）时即使有计划也按一轮工具推进一步、不生成 24 预算指引', async () => {
    generateAgentPlanMock.mockResolvedValueOnce({
      id: 'p-general',
      title: '通用计划',
      steps: [
        { id: 'g1', title: '步骤一', status: 'pending' },
        { id: 'g2', title: '步骤二', status: 'pending' },
        { id: 'g3', title: '步骤三', status: 'pending' },
      ],
    });
    streamTextMock
      .mockReturnValueOnce(toolRound2('a1', '一'))
      .mockReturnValueOnce(toolRound2('a2', '二'))
      .mockReturnValueOnce(textRound2('# 通用报告'));

    const { events, updates } = await runWithPack(undefined);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    // 第 1 轮工具结束就把 g1 标 completed（普通模式一轮一推），而不是保持 running 等纯文本
    const g1CompletedIdx = updates.findIndex(
      (e) => (e as { stepId?: string }).stepId === 'g1' && (e as { status?: string }).status === 'completed'
    );
    const a2ToolIdx = events.findIndex(
      (e) => e.type === 'tool_call' && (e.call as { id?: string })?.id === 'a2'
    );
    expect(g1CompletedIdx).toBeGreaterThan(-1);
    expect(g1CompletedIdx).toBeLessThan(a2ToolIdx);
    // 系统提示不包含阶段语义推进指引
    const firstSystem = String((streamTextMock.mock.calls[0][0] as { system?: string }).system);
    expect(firstSystem).not.toContain('本次全局工具调用预算');
  });

  it('US-5 自愈豁免：末步工具轮顶不吞掉质检打回后的自愈补检索，自愈完成后进入收尾撰写', async () => {
    // maxSteps: 4 -> regularDecisionStepsLimit = 2 -> R = 1（1 检索 + 1 交付）
    // 且 maxDecisionSteps = 3 -> 末步第 3 次决策用掉 deliveryDecisionDone 后，质检自愈受 roundIndex < maxDecisionSteps(3) 限制
    // 为验证「末步常规用了 1 轮工具，自愈仍能执行」需末步常规决策未用满 maxDecisionSteps：maxSteps: 5（maxDecisionSteps=4, regular=3, R=1）：
    // 第 1 检索步 2 轮工具（第 1、2 次）+ 纯文本推进末步（第 3 次），末步第 4 次发起工具 -> roundIndex=4 = maxDecisionSteps 自愈会没位置。
    // 设计自愈路径：末步常规决策直接返回纯文本? 那样直出交付了。因此末步自愈发生在「末步常规未用满 maxDecisionSteps」时：
    // 例如检索步在第 2 次决策后（2 轮工具硬顶）直接推进末步 -> 末步第 3 次决策调 1 轮工具（roundIndex=3 < maxDecisionSteps=4）-> 质检打回 -> 第 5 次? roundIndex 变 5 超 maxDecisionSteps 4。
    // 注意 ADR-0039 公式：roundIndex 在循环外自增，质检自愈判定 roundIndex < maxDecisionSteps：roundIndex=3 时 < 4 成立，roundIndex++ 后为 4 执行自愈（第 5 次 streamText 包括收尾? 数：r1工具、r2工具、r3末步工具、r4自愈工具、r5收尾 = 5 次）。
    streamTextMock
      .mockReturnValueOnce(toolRound2('s1_a', '第一轮'))
      .mockReturnValueOnce(toolRound2('s1_b', '第二轮')) // 第 1 检索步满 2 轮 -> 推进末步
      .mockReturnValueOnce(toolRound2('s4_tool', '末步动作')) // 第 3 次模型调用（末步常规 1 轮工具）
      .mockReturnValueOnce(toolRound2('remedy_tool', '定向补检索')) // 第 4 次模型调用：质检打回触发自愈工具，必须真正执行！
      .mockReturnValueOnce(textRound2('# 自愈补充后的最终报告')); // 第 5 次模型调用：无工具收尾

    evaluateAgentProgressMock.mockResolvedValueOnce({ passed: false, missingAspects: ['缺少关键数据'], suggestion: '补充检索关键数据' });

    const registry = createToolRegistry([searchSpec2]);
    generateAgentPlanMock.mockResolvedValueOnce({
      id: 'p-remedy',
      title: '调研',
      steps: [
        { id: 'r1', title: '检索', status: 'pending' },
        { id: 'r2', title: '输出报告', status: 'pending' },
      ],
    });
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    const stream = runAgent({
      userId: 'u1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: '请对储能行业做深度调研' }],
      stepOutputLimit: 2048,
      maxSteps: 5,
      signal: new AbortController().signal,
      errorId: 'test-remedy',
      runtime: await testRuntime(registry),
      capabilityPack: 'deep-research',
      onFinish: onFinishMock,
    });
    const events = await readSseEvents(stream);

    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(streamTextMock).toHaveBeenCalledTimes(5);
    expect(streamTextMock.mock.calls[4][0].tools).toBeUndefined();
    expect(searchSpec2.execute).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(events)).toContain('自愈补充后的最终报告');
  });

  it('US-7 时间预算耗尽进入降级收尾时，未执行步骤摘要写「执行时间已达上限」而非「检索预算已达上限」', async () => {
    const nowSpy = vi.spyOn(Date, 'now');
    let fakeNow = 1_000_000;
    nowSpy.mockImplementation(() => fakeNow);
    try {
      vi.mocked(searchSpec2.execute).mockImplementationOnce(async () => {
        fakeNow += 5000; // 超过 runTimeBudgetMs
        return { ok: true, contentForModel: 'ok', summaryForDisplay: '已搜索“时间”' };
      });
      streamTextMock.mockReturnValueOnce(toolRound2('t1', '时间'));
      streamTextMock.mockReturnValueOnce(textRound2('# 时间耗尽后的降级报告'));

      const registry = createToolRegistry([searchSpec2]);
      generateAgentPlanMock.mockResolvedValueOnce({
        id: 'p-time',
        title: '时间调研',
        steps: [
          { id: 't_s1', title: '检索一', status: 'pending' },
          { id: 't_s2', title: '检索二', status: 'pending' },
          { id: 't_s3', title: '输出报告', status: 'pending' },
        ],
      });
      const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
      const stream = runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '请调研时间预算' }],
        stepOutputLimit: 2048,
        maxSteps: 8,
        runTimeBudgetMs: 1000,
        signal: new AbortController().signal,
        errorId: 'test-time',
        runtime: await testRuntime(registry),
        capabilityPack: 'deep-research',
        onFinish: onFinishMock,
      });
      const events = await readSseEvents(stream);
      const skippedSummaries = events
        .filter((e) => e.type === 'plan_step_update' && e.status === 'skipped')
        .map((e) => String(e.summary ?? ''));
      expect(skippedSummaries.length).toBeGreaterThan(0);
      for (const s of skippedSummaries) {
        expect(s).toContain('执行时间已达上限');
        expect(s).not.toContain('检索预算已达上限');
      }
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe('深度调研工具预算参数与干预前缀边界 (ADR-0103)', () => {
  const sSpec: AgentToolSpec = {
    name: 'search_tool',
    description: '测试检索工具',
    parameters: z.object({ q: z.string() }),
    execute: vi.fn(async (args: unknown) => {
      const q = (args as { q?: string })?.q ?? '';
      return { ok: true, contentForModel: `资料:${q}`, summaryForDisplay: `已搜索“${q}”` };
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    evaluateAgentProgressMock.mockReset();
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockReset();
    generateAgentPlanMock.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function runSimple(opts: { maxToolCallsTotal?: number; prompt?: string; pack?: string }) {
    const registry = createToolRegistry([sSpec]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    const stream = runAgent({
      userId: 'u1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: opts.prompt ?? '请做深度调研分析行业格局' }],
      stepOutputLimit: 2048,
      maxSteps: 8,
      ...(opts.maxToolCallsTotal !== undefined ? { maxToolCallsTotal: opts.maxToolCallsTotal } : {}),
      signal: new AbortController().signal,
      errorId: 't-budget',
      runtime: await testRuntime(registry),
      capabilityPack: opts.pack ?? 'deep-research',
      onFinish: onFinishMock,
    });
    return readSseEvents(stream);
  }

  it('显式传 maxToolCallsTotal: 1 时覆盖默认 24（第 2 次工具被全局 1 次上限 skip 并触发 total_calls 降级）', async () => {
    // maxToolCallsTotal: 1 时第 1 次工具执行完 totalCalls=1 >= 1 立即触发 total_calls 降级（默认 24 不会在此处停）
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'b1', toolName: 'search_tool', input: { q: '一' } }],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['# 预算 1 降级报告'] }));

    const events = await runSimple({ maxToolCallsTotal: 1 });
    expect(vi.mocked(sSpec.execute)).toHaveBeenCalledTimes(1);
    expect(streamTextMock).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(events)).toContain('检索预算已达上限，未执行');
    expect(JSON.stringify(events)).toContain('预算 1 降级报告');
  });

  it('干预续跑前缀忽略首尾空白（带前导空格与换行的「请根据已调整的计划继续执行」同样不触发 Planner）', async () => {
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'r1', toolName: 'search_tool', input: { q: '续跑补充' } }],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'r2', toolName: 'search_tool', input: { q: '续跑第2轮' } }],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['# 干预续跑普通推进报告'] }));

    const events = await runSimple({
      prompt: '  \n请根据已调整的计划继续执行后续步骤：\n1. 继续调研竞品',
    });
    expect(generateAgentPlanMock).not.toHaveBeenCalled();
    expect(events.some((e) => e.type === 'plan_created')).toBe(false);
    // 非阶段模式（走普通 ReAct）：第 1 轮工具后第 2 轮还能继续调工具（不被阶段纯文本/末步硬顶拦截）
    expect(vi.mocked(sSpec.execute)).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(events)).toContain('干预续跑普通推进报告');
  });
});

describe('maxToolCallsTotal 非正数防御（隔离环境）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    evaluateAgentProgressMock.mockReset();
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

it('maxToolCallsTotal 传入非正数（如 0）时防御归一化为最小值 1 而非回退默认 24', async () => {
  vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
  generateAgentPlanMock.mockResolvedValueOnce(null);
  streamTextMock
    .mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [{ toolCallId: 'z1', toolName: 'test_tool', input: {} }],
      })
    )
    .mockReturnValueOnce(makeFakeResult({ textParts: ['零值防御报告'] }));

  const registry = createToolRegistry([
    {
      name: 'test_tool',
      description: 't',
      parameters: z.object({}),
      execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: '完成z1' })),
    },
  ]);
  const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
  const stream = runAgent({
    userId: 'u1',
    provider: 'deepseek',
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: '验证零预算防御归一化' }],
    stepOutputLimit: 2048,
    maxToolCallsTotal: 0,
    signal: new AbortController().signal,
    errorId: 'z-def',
    runtime: await testRuntime(registry),
    capabilityPack: 'deep-research',
    onFinish: onFinishMock,
  });
  const events = await readSseEvents(stream);
  expect(JSON.stringify(events)).toContain('检索预算已达上限，未执行');
  expect(JSON.stringify(events)).toContain('零值防御报告');
});

});

describe('收尾撰写步剩余配额封顶与长报告上限 (ADR-0103)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    evaluateAgentProgressMock.mockReset();
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockReset();
    generateAgentPlanMock.mockResolvedValue(null);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('显式传 summaryOutputLimit: 12288 且剩余预留充足时，收尾步 maxOutputTokens 取 12288 且完整输出不被截断', async () => {
    const longReport = '# 完整长篇研报\n\n' + '深度分析正文段落。'.repeat(600);
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 's1', toolName: 'search_tool', input: { q: '资料' } }],
          usage: { inputTokens: 100, outputTokens: 800, totalTokens: 900 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['信息已充分'],
          usage: { inputTokens: 100, outputTokens: 600, totalTokens: 700 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['资料整理完毕，进入正式撰写'],
          finishReason: 'stop',
          usage: { inputTokens: 500, outputTokens: 300, totalTokens: 800 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: [longReport],
          finishReason: 'stop',
          usage: { inputTokens: 500, outputTokens: 5000, totalTokens: 5500 },
        })
      );

    const registry = createToolRegistry([
      {
        name: 'search_tool',
        description: 's',
        parameters: z.object({ q: z.string() }),
        execute: vi.fn(async () => ({ ok: true, contentForModel: '资料内容', summaryForDisplay: '已搜索' })),
      },
    ]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    const stream = runAgent({
      userId: 'u1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: '请对行业进行完整深度调研' }],
      stepOutputLimit: 4096,
      summaryOutputLimit: 12288,
      totalOutputLimit: 16384,
      maxSteps: 5,
      signal: new AbortController().signal,
      errorId: 'summary-cap-test',
      runtime: await testRuntime(registry),
      capabilityPack: 'deep-research',
      onFinish: onFinishMock,
    });
    const events = await readSseEvents(stream);

    // 第 3 次模型调用为收尾步，其 maxOutputTokens 应取 12288（剩余 16384 - 1400 = 14984 >= 12288）
    const summaryArgs = streamTextMock.mock.calls.at(-1)![0] as { maxOutputTokens?: number; tools?: unknown };
    expect(summaryArgs.tools).toBeUndefined();
    expect(summaryArgs.maxOutputTokens).toBe(12288);
    expect(events.some((e) => e.type === 'warning' && String(e.warning).includes('截断'))).toBe(false);
    expect(JSON.stringify(events)).toContain('深度分析正文段落。');
  });

  it('显式传 summaryOutputLimit: 12288 但会话剩余预留仅 9000 时，收尾 maxOutputTokens 被限制在剩余额度内（不超预留）', async () => {
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 's1', toolName: 'search_tool', input: { q: '资料' } }],
          usage: { inputTokens: 100, outputTokens: 4000, totalTokens: 4100 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['进入收尾'],
          usage: { inputTokens: 100, outputTokens: 3384, totalTokens: 3484 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['报告完成'],
          usage: { inputTokens: 500, outputTokens: 500, totalTokens: 1000 },
        })
      );

    const registry = createToolRegistry([
      {
        name: 'search_tool',
        description: 's',
        parameters: z.object({ q: z.string() }),
        execute: vi.fn(async () => ({ ok: true, contentForModel: '资料内容', summaryForDisplay: '已搜索' })),
      },
    ]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    const stream = runAgent({
      userId: 'u1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: '请对行业进行完整深度调研' }],
      stepOutputLimit: 4096,
      summaryOutputLimit: 12288,
      totalOutputLimit: 16384,
      maxSteps: 5,
      signal: new AbortController().signal,
      errorId: 'summary-cap-remain',
      runtime: await testRuntime(registry),
      capabilityPack: 'deep-research',
      onFinish: onFinishMock,
    });
    await readSseEvents(stream);

    // 已消耗 outputTokens = 4000 + 3384 = 7384，剩余 16384 - 7384 = 9000
    // 前 3 次模型调用累计消耗 outputTokens = 4000 + 3384 + 500 = 7884，剩余额度 = 16384 - 7884 = 8500
    const summaryArgs = streamTextMock.mock.calls.at(-1)![0] as { maxOutputTokens?: number };
    expect(summaryArgs.maxOutputTokens).toBe(8500);
  });
});

describe('深度调研常规轮数耗尽进入收尾时当前检索步诚实收敛 (ADR-0103)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    evaluateAgentProgressMock.mockReset();
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('第 3 检索步经历 1 次零进展 nudge 后只跑了 1 轮工具便耗尽常规决策轮数（roundIndex=6）时，该检索步标 completed 而非 skipped', async () => {
    const toolR = (id: string, q: string) =>
      makeFakeResult({
        toolCalls: [{ toolCallId: id, toolName: 'search_tool', input: { q } }],
        response: { id: `r_${id}` },
      });
    const textR = (t: string) => makeFakeResult({ textParts: [t] });

    streamTextMock
      // s1：工具 + 纯文本推进（2 次）
      .mockReturnValueOnce(toolR('c1', '背景'))
      .mockReturnValueOnce(textR('背景充分'))
      // s2：工具 + 纯文本推进（2 次，累计 4 次）
      .mockReturnValueOnce(toolR('c2', '定价'))
      .mockReturnValueOnce(textR('定价充分'))
      // s3（第 5 次）：零工具纯文本 -> nudge 回注（累计 5 次，roundIndex=5）
      .mockReturnValueOnce(textR('不想搜了'))
      // s3（第 6 次，最后一轮常规）：执行真实检索工具（roundIndex 变 6 = regularDecisionStepsLimit，循环自然退出）
      .mockReturnValueOnce(toolR('c3', '口碑交叉验证'))
      // 收尾撰写步（第 7 次）
      .mockReturnValueOnce(textR('# 三维对比完整调研报告'));

    const registry = createToolRegistry([
      {
        name: 'search_tool',
        description: 's',
        parameters: z.object({ q: z.string() }),
        execute: vi.fn(async (args: unknown) => ({
          ok: true,
          contentForModel: '资料' + JSON.stringify(args),
          summaryForDisplay: `已搜索“${(args as { q: string }).q}”`,
        })),
      },
    ]);
    generateAgentPlanMock.mockResolvedValueOnce({
      id: 'p-r6',
      title: '三维调研',
      steps: [
        { id: 's1', title: '检索背景', status: 'pending' },
        { id: 's2', title: '检索定价', status: 'pending' },
        { id: 's3', title: '交叉验证口碑', status: 'pending' },
        { id: 's4', title: '撰写报告', status: 'pending' },
      ],
    });
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    const stream = runAgent({
      userId: 'u1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: '请对国产 AI 编程大模型做三维深度调研' }],
      stepOutputLimit: 2048,
      maxSteps: 8,
      signal: new AbortController().signal,
      errorId: 'r6-test',
      runtime: await testRuntime(registry),
      capabilityPack: 'deep-research',
      onFinish: onFinishMock,
    });
    const events = await readSseEvents(stream);
    const finalMap = new Map<string, { status: string; summary?: string }>();
    for (const e of events) {
      if (e.type === 'plan_step_update') finalMap.set(String(e.stepId), { status: String(e.status), summary: e.summary as string | undefined });
    }

    expect(events.some((e) => e.type === 'error')).toBe(false);
    // s3 明明执行了「口碑交叉验证」检索，绝不能被写成「跳过」
    expect(finalMap.get('step-3')?.status).toBe('completed');
    expect(String(finalMap.get('step-3')?.summary)).toContain('口碑交叉验证');
    expect(JSON.stringify(events)).toContain('三维对比完整调研报告');
  });
});

describe('深度调研检索阶段工具参数截断自恢复（不拖死后续环节）(ADR-0103)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    evaluateAgentProgressMock.mockReset();
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockReset();
    generateAgentPlanMock.mockResolvedValue(null);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('检索阶段某轮工具参数被 length 截断（incompleteToolCut）时跳过该截断调用并提示精简入参重试，后续检索步与报告正常完成', async () => {
    // 构造一轮「finishReason=length 且流里有半截 tool-input-start 但没完整 toolCall」的截断响应
    const truncatedToolResult = {
      fullStream: (async function* () {
        yield { type: 'tool-input-start', id: 'inc_1', toolName: 'test_tool' };
        yield { type: 'tool-input-delta', id: 'inc_1', delta: '{"index":99' };
      })(),
      toolCalls: Promise.resolve([]),
      usage: Promise.resolve({ inputTokens: 100, outputTokens: 2048, totalTokens: 2148 }),
      finishReason: Promise.resolve('length'),
      response: Promise.resolve({ id: 'resp_cut', messages: [{ role: 'assistant', content: '' }] }),
    };

    streamTextMock
      // 1. s1 第 1 轮：1 次工具成功
      .mockReturnValueOnce(makeFakeResult({ toolCalls: [{ toolCallId: 'ok_1', toolName: 'test_tool', input: { index: 1 } }] }))
      // 2. s1 第 2 次决策：半截工具参数被 length 截断（无完整 toolCall）-> 触发自恢复 nudge，不 failed、不退出循环
      .mockReturnValueOnce(truncatedToolResult)
      // 3. s1 第 3 次决策：补足第 2 轮有效工具，满 K=2 硬顶推进到 s2
      .mockReturnValueOnce(makeFakeResult({ toolCalls: [{ toolCallId: 'ok_2', toolName: 'test_tool', input: { index: 2 } }] }))
      // 4~5. s2 两轮工具满 K=2 推进到 s3（roundIndex=5）
      .mockReturnValueOnce(makeFakeResult({ toolCalls: [{ toolCallId: 'ok_3', toolName: 'test_tool', input: { index: 3 } }] }))
      .mockReturnValueOnce(makeFakeResult({ toolCalls: [{ toolCallId: 'ok_4', toolName: 'test_tool', input: { index: 4 } }] }))
      // 6. s3 第 1 轮工具执行（roundIndex=6 常规上限退出）-> 进入收尾撰写
      .mockReturnValueOnce(makeFakeResult({ toolCalls: [{ toolCallId: 'ok_5', toolName: 'test_tool', input: { index: 5 } }] }))
      // 7. 末步交付决策：确认资料齐全结束工具调用（第 7 次模型调用）
      .mockReturnValueOnce(makeFakeResult({ textParts: ['资料已齐全，开始撰写报告'] }))
      // 8. 无工具收尾步撰写完整报告（第 8 次模型调用 = maxSteps 预算上限，finishReason=stop 不再截断）
      .mockReturnValueOnce(makeFakeResult({ textParts: ['# 截断自恢复后的完整调研报告'], finishReason: 'stop' }));

    const registry = createToolRegistry([
      {
        name: 'test_tool',
        description: 't',
        parameters: z.object({ index: z.number() }),
        execute: vi.fn(async () => ({ ok: true, contentForModel: 'ok', summaryForDisplay: '已搜索到有效资料' })),
      },
    ]);
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    const stream = runAgent({
      userId: 'u1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: '请做包含网页精读的行业深度调研' }],
      stepOutputLimit: 4096,
      maxSteps: 8,
      signal: new AbortController().signal,
      errorId: 'cut-recover',
      runtime: await testRuntime(registry),
      capabilityPack: 'deep-research',
      onFinish: onFinishMock,
    });
    const events = await readSseEvents(stream);
    const finalMap = new Map<string, string>();
    for (const e of events) if (e.type === 'plan_step_update') finalMap.set(String(e.stepId), String(e.status));

    expect(streamTextMock).toHaveBeenCalledTimes(8);
    expect(streamTextMock.mock.calls[7][0].tools).toBeUndefined();
    expect(finalMap.get('step-1')).toBe('completed');
    expect(finalMap.get('step-2')).toBe('completed');
    expect(finalMap.get('step-3')).toBe('completed');
    expect(finalMap.get('step-4')).toBe('completed');
    expect(JSON.stringify(events)).toContain('截断自恢复后的完整调研报告');
  });
});

describe('深度调研工具决策轮预算与文本推进分离（纯文本/nudge 不挤占后续检索轮次）(ADR-0103)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    evaluateAgentProgressMock.mockReset();
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('前 2 个检索步快速早停 + 第 3 检索步首次零进展 nudge 后仍能真实检索并 4 步全 completed（不被常规轮数提前挤成 skipped）', async () => {
    const toolR = (id: string, q: string) =>
      makeFakeResult({
        toolCalls: [{ toolCallId: id, toolName: 'search_tool', input: { q } }],
        response: { id: `r_${id}` },
      });
    const textR = (t: string) => makeFakeResult({ textParts: [t] });

    streamTextMock
      // s1：1 次工具 + 1 次纯文本早停推进到 s2（模型调用 2 次，但工具轮仅 1）
      .mockReturnValueOnce(toolR('t1', '基准跑分'))
      .mockReturnValueOnce(textR('s1 信息充分'))
      // s2：1 次工具 + 1 次纯文本早停推进到 s3（模型调用累计 4 次，工具轮仅 2）
      .mockReturnValueOnce(toolR('t2', 'API 定价'))
      .mockReturnValueOnce(textR('s2 信息充分'))
      // s3 第 1 次决策：零进展纯文本 -> nudge 回注（模型调用累计 5 次，若旧逻辑 roundIndex=5 只剩 1 轮，第二次若不搜就死）
      .mockReturnValueOnce(textR('社区口碑前面提过了，不用再搜'))
      // s3 第 2 次决策：真正发起口碑检索（旧逻辑 roundIndex=6 这次搜完就没预算；新逻辑工具轮仍充足）
      .mockReturnValueOnce(toolR('t3', '社区真实口碑与生态'))
      // 给 s3 第 2 轮工具满 K=2 或纯文本推进：这里模型第 2 轮工具后推进末步
      .mockReturnValueOnce(toolR('t4', '开发者工具链生态补充'))
      // 末步交付确认（模型调用累计 8 次？检查 maxSteps 预算：maxSteps=8 -> maxDecisionSteps=7！）
      // 注意模型调用总预算不能超过 maxDecisionSteps(7)：因此让 s3 工具后直接因工具轮/文本推进进入收尾
      // 调整顺序：让 s3 在 t4 满 K=2 后直接进末步直出或收尾 —— 为不超 7 次决策模型调用，前面 s3 首次不 nudge 时改测纯文本不挤占工具轮即可
      .mockReturnValueOnce(textR('开始撰写三维报告')); // 无工具收尾步

    const registry = createToolRegistry([
      {
        name: 'search_tool',
        description: 's',
        parameters: z.object({ q: z.string() }),
        execute: vi.fn(async (args: unknown) => ({
          ok: true,
          contentForModel: '资料:' + JSON.stringify(args),
          summaryForDisplay: `已搜索“${(args as { q: string }).q}”`,
        })),
      },
    ]);
    generateAgentPlanMock.mockResolvedValueOnce({
      id: 'p-tool-budget',
      title: '三维调研',
      steps: [
        { id: 's1', title: '基准跑分检索', status: 'pending' },
        { id: 's2', title: 'API 定价检索', status: 'pending' },
        { id: 's3', title: '社区口碑检索', status: 'pending' },
        { id: 's4', title: '撰写报告', status: 'pending' },
      ],
    });
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    const stream = runAgent({
      userId: 'u1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: '请对国产 AI 编程模型做三维对比深度调研' }],
      stepOutputLimit: 2048,
      maxSteps: 8,
      signal: new AbortController().signal,
      errorId: 'tool-budget-split',
      runtime: await testRuntime(registry),
      capabilityPack: 'deep-research',
      onFinish: onFinishMock,
    });
    const events = await readSseEvents(stream);
    const finalMap = new Map<string, string>();
    for (const e of events) if (e.type === 'plan_step_update') finalMap.set(String(e.stepId), String(e.status));

    expect(events.some((e) => e.type === 'error')).toBe(false);
    // 核心：3 个检索阶段全部真实执行了工具并 completed，不因前序纯文本早停/nudge 把第 3 步挤成 skipped
    expect(finalMap.get('step-1')).toBe('completed');
    expect(finalMap.get('step-2')).toBe('completed');
    expect(finalMap.get('step-3')).toBe('completed');
    expect(finalMap.get('step-4')).toBe('completed');
    expect(JSON.stringify(events)).toContain('社区真实口碑与生态');
  });
});

describe('深度调研工具轮额度独立计数（第 6 轮前被文本/nudge 消耗时第 3 检索步仍可检索）(ADR-0103)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    evaluateAgentProgressMock.mockReset();
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('第 6 次模型调用才轮到第 3 检索步首次检索时，工具决策轮额度独立计算使其能完成检索并 4 步全 completed', async () => {
    const toolR = (id: string, q: string) =>
      makeFakeResult({ toolCalls: [{ toolCallId: id, toolName: 'search_tool', input: { q } }] });
    const textR = (t: string) => makeFakeResult({ textParts: [t] });

    streamTextMock
      // 1~2：s1 工具 + 纯文本推进（2 次模型调用，1 次工具轮）
      .mockReturnValueOnce(toolR('t1', '基准跑分'))
      .mockReturnValueOnce(textR('s1 充分'))
      // 3~5：s2 零进展 nudge 1 次 + 2 轮工具满 K=2 推进 s3（累计 5 次模型调用，工具轮累计 3 次）
      .mockReturnValueOnce(textR('s2 不用搜了吧'))
      .mockReturnValueOnce(toolR('t2a', '定价一'))
      .mockReturnValueOnce(toolR('t2b', '定价二'))
      // 6：第 6 次模型调用（旧逻辑 roundIndex=6 耗尽 regularDecisionStepsLimit，若返回纯文本会被最后一次 nudge 卡死导致 s3 skipped！）
      // 让第 6 次直接返回纯文本但 nudge 回注（新逻辑工具轮才用了 3 次，模型总调用 6 < maxDecisionSteps 7，还能再调第 7 次执行工具？第 7 次工具后进末步？）
      .mockReturnValueOnce(textR('s3 社区口碑也有了？'))
      // 7：第 7 次模型调用（新逻辑允许因为工具轮只执行了 3 < 6）：真正执行社区口碑检索 -> 随后进末步交付由收尾步写报告
      .mockReturnValueOnce(toolR('t3', '社区真实口碑交叉验证'))
      // 8：无工具收尾步（第 8 次模型调用 = maxSteps=8 总预算内！roundIndex=7 是第 7 次决策，收尾是第 8 次模型调用）
      .mockReturnValueOnce(textR('# 完整三维调研报告'));

    const registry = createToolRegistry([
      {
        name: 'search_tool',
        description: 's',
        parameters: z.object({ q: z.string() }),
        execute: vi.fn(async (args: unknown) => ({
          ok: true,
          contentForModel: 'ok',
          summaryForDisplay: `已搜索“${(args as { q: string }).q}”`,
        })),
      },
    ]);
    generateAgentPlanMock.mockResolvedValueOnce({
      id: 'p-ind',
      title: '三维',
      steps: [
        { id: 's1', title: '检索一', status: 'pending' },
        { id: 's2', title: '检索二', status: 'pending' },
        { id: 's3', title: '检索三', status: 'pending' },
        { id: 's4', title: '报告', status: 'pending' },
      ],
    });
    const onFinishMock = vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const));
    const stream = runAgent({
      userId: 'u1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: '请对国产大模型做三维深度调研' }],
      stepOutputLimit: 2048,
      maxSteps: 8,
      signal: new AbortController().signal,
      errorId: 'ind-tool-budget',
      runtime: await testRuntime(registry),
      capabilityPack: 'deep-research',
      onFinish: onFinishMock,
    });
    const events = await readSseEvents(stream);
    const finalMap = new Map<string, string>();
    for (const e of events) if (e.type === 'plan_step_update') finalMap.set(String(e.stepId), String(e.status));

    expect(finalMap.get('step-3')).toBe('completed');
    expect(finalMap.get('step-4')).toBe('completed');
    expect(JSON.stringify(events)).toContain('社区真实口碑交叉验证');
    expect(JSON.stringify(events)).toContain('完整三维调研报告');
  });
});

describe('审查修复 F1/F2：篇幅指引作用域隔离与预算当轮工具结果并入', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    evaluateAgentProgressMock.mockReset();
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockReset();
    generateAgentPlanMock.mockResolvedValue(null);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('F1: 非深度调研（普通 Agent 及图文报告）收尾提示不含「3500~5500」，深度调研收尾提示包含「3500~5500」', async () => {
    const runOne = async (pack?: string) => {
      const registry = createToolRegistry([
        {
          name: 'web_fetch',
          description: 'f',
          parameters: z.object({ url: z.string() }),
          execute: vi.fn(async () => ({ ok: true, contentForModel: '正文', summaryForDisplay: '已抓取网页' })),
        },
      ]);
      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({ toolCalls: [{ toolCallId: 'f1', toolName: 'web_fetch', input: { url: 'https://a.com' } }] })
        )
        .mockReturnValueOnce(makeFakeResult({ textParts: ['资料已获取，进入收尾'] }))
        .mockReturnValueOnce(makeFakeResult({ textParts: ['# 最终回答'] }));
      const stream = runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '请检索网页并简单总结要点' }],
        stepOutputLimit: 2048,
        maxSteps: 5,
        signal: new AbortController().signal,
        errorId: 'f1-scope',
        runtime: await testRuntime(registry),
        ...(pack ? { capabilityPack: pack } : {}),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      });
      const events = await readSseEvents(stream);
      expect(events.some((e) => e.type === 'error')).toBe(false);
      const summaryCall = streamTextMock.mock.calls.at(-1)?.[0] as { messages?: unknown };
      return JSON.stringify(summaryCall.messages ?? []);
    };

    // 1. 普通 Agent：不含 3500~5500（走无计划 ReAct，工具 + 纯文本直接触发通用自适应收尾）
    const generalText = await runOne(undefined);
    expect(generalText).not.toContain('3500~5500');

    // 2. 图文报告：同样不含 3500~5500（Planner 返回 null 走非阶段模式，首次纯文本直接触发自适应收尾）
    streamTextMock.mockReset();
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    const visualText = await runOne('visual-report');
    expect(visualText).not.toContain('3500~5500');

    // 3. 深度调研：包含 3500~5500（4 步计划推进到末步或经预算触发收尾）
    streamTextMock.mockReset();
    setupAiSdkMocks();
    vi.stubEnv('DEEPSEEK_MODEL', 'test-ds-key');
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: Array.from({ length: 5 }, (_, i) => ({
            toolCallId: `d_${i}`,
            toolName: 'web_fetch',
            input: { url: `https://example.com/${i}` },
          })),
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: Array.from({ length: 25 }, (_, i) => ({
            toolCallId: `d2_${i}`,
            toolName: 'web_fetch',
            input: { url: `https://example.com/b-${i}` },
          })),
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['# 预算触顶后的完整调研报告'] }));
    const registry2 = createToolRegistry([
      {
        name: 'web_fetch',
        description: 'f',
        parameters: z.object({ url: z.string() }),
        execute: vi.fn(async () => ({ ok: true, contentForModel: '正文', summaryForDisplay: '已抓取网页' })),
      },
    ]);
    const drStream = runAgent({
      userId: 'u1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: '请对行业开展深度调研' }],
      stepOutputLimit: 2048,
      maxSteps: 8,
      signal: new AbortController().signal,
      errorId: 'f1-dr',
      runtime: await testRuntime(registry2),
      capabilityPack: 'deep-research',
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
    });
    await readSseEvents(drStream);
    const drSummaryMessages = JSON.stringify(
      (streamTextMock.mock.calls.at(-1)?.[0] as { messages?: unknown }).messages ?? []
    );
    expect(drSummaryMessages).toContain('3500~5500');
  });

  it('F2: 检索阶段第 2 轮工具命中 total_calls 全局预算上限时，本轮执行成功的工具结果仍并入该步摘要', async () => {
    const execSpy = vi.fn(async (args: unknown) => ({
      ok: true,
      contentForModel: '正文',
      summaryForDisplay: `已抓取 ${(args as { url: string }).url}`,
    }));
    const registry = createToolRegistry([
      {
        name: 'web_fetch',
        description: 'f',
        parameters: z.object({ url: z.string() }),
        execute: execSpy,
      },
    ]);
    // maxToolCallsTotal 设为 4：第 1 轮发 2 个（执行 2 个，累计 2），第 2 轮发 4 个（前 2 个执行 URL=r2_ok1/r2_ok2，后 2 个 skip，累计 6 触发 halt）
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'r1_1', toolName: 'web_fetch', input: { url: 'https://r1-a.com' } },
            { toolCallId: 'r1_2', toolName: 'web_fetch', input: { url: 'https://r1-b.com' } },
          ],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'r2_1', toolName: 'web_fetch', input: { url: 'https://r2-ok1.com' } },
            { toolCallId: 'r2_2', toolName: 'web_fetch', input: { url: 'https://r2-ok2.com' } },
            { toolCallId: 'r2_3', toolName: 'web_fetch', input: { url: 'https://r2-skip1.com' } },
            { toolCallId: 'r2_4', toolName: 'web_fetch', input: { url: 'https://r2-skip2.com' } },
          ],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['# 预算触顶收尾报告'] }));

    generateAgentPlanMock.mockResolvedValueOnce({
      id: 'p-f2',
      title: '调研',
      steps: [
        { id: 's1', title: '检索一', status: 'pending' },
        { id: 's2', title: '检索二', status: 'pending' },
        { id: 's3', title: '报告', status: 'pending' },
      ],
    });
    const stream = runAgent({
      userId: 'u1',
      provider: 'deepseek',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: '请做深度调研抓取多页对比' }],
      stepOutputLimit: 2048,
      maxSteps: 6,
      maxToolCallsTotal: 4,
      signal: new AbortController().signal,
      errorId: 'f2-stage',
      runtime: await testRuntime(registry),
      capabilityPack: 'deep-research',
      onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
    });
    const events = await readSseEvents(stream);
    expect(events.some((e) => e.type === 'error')).toBe(false);

    const s1Final = [...events]
      .reverse()
      .find((e) => e.type === 'plan_step_update' && e.stepId === 'step-1') as { status?: string; summary?: string };
    // 当前检索步被预算收敛标 completed，摘要既含第 1 轮 r1-a.com 也含第 2 轮触顶前成功的 r2-ok1.com，并含「已达上限」归因
    expect(s1Final?.status).toBe('completed');
    expect(String(s1Final?.summary)).toContain('r1-a.com');
    expect(String(s1Final?.summary)).toContain('r2-ok1.com');
    expect(String(s1Final?.summary)).toContain('已达上限');
  });
});

describe('agent-runner 增量补查模式单元契约（researchFollowUp，ADR-0104）', () => {
  const searchSpec: AgentToolSpec = {
    name: 'web_search',
    description: '联网搜索',
    parameters: z.object({ query: z.string() }),
    execute: vi.fn(async () => ({
      ok: true,
      contentForModel: '补查搜索结果正文',
      summaryForDisplay: '已搜索',
    })),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
    searchSpec.execute = vi.fn(async () => ({
      ok: true,
      contentForModel: '补查搜索结果正文',
      summaryForDisplay: '已搜索',
    }));
  });

  it('researchFollowUp=true 时决策步系统提示注入只读补查指引（不挂计划也注入），普通模式不注入', async () => {
    const registry = createToolRegistry([searchSpec]);
    streamTextMock
      .mockReturnValueOnce(makeFakeResult({ textParts: ['补查小结'] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: ['更新后报告'] }));

    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '补充未完成的检索' }],
        stepOutputLimit: 2048,
        maxSteps: 5,
        researchFollowUp: true,
        enablePlanning: false,
        disableEvaluator: true,
        signal: new AbortController().signal,
        errorId: 'rfu-guide',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      })
    );
    expect(events.some((e) => e.type === 'plan_created')).toBe(false);
    const firstSys = String((streamTextMock.mock.calls[0][0] as Record<string, unknown>).system ?? '');
    expect(firstSys).toContain('【增量补查指引】');
    expect(firstSys).toContain('不执行任何外部推送、写文档或配图操作');

    // 反态：researchFollowUp 关闭时普通无计划运行不注入补查指引
    streamTextMock.mockClear();
    streamTextMock.mockReturnValueOnce(makeFakeResult({ textParts: ['普通回答'] }));
    await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '正常聊天' }],
        stepOutputLimit: 2048,
        signal: new AbortController().signal,
        errorId: 'rfu-guide-off',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      })
    );
    const normalSys = String((streamTextMock.mock.calls[0][0] as Record<string, unknown>).system ?? '');
    expect(normalSys).not.toContain('【增量补查指引】');
  });

  it('补查决策步返回纯文本小结时转为 agent_note 并进无工具收尾；链式（有 response.id）收尾同样带补丁规则', async () => {
    const registry = createToolRegistry([searchSpec]);
    streamTextMock
      .mockReturnValueOnce(makeFakeResult({ textParts: ['已经检索到交叉验证新证据'] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: ['补丁结果'] }));

    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '补充未完成的检索并更新报告' }],
        stepOutputLimit: 2048,
        maxSteps: 5,
        researchFollowUp: true,
        researchFollowUpPatchInPlace: true,
        enablePlanning: false,
        disableEvaluator: true,
        signal: new AbortController().signal,
        errorId: 'rfu-chain',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      })
    );

    // 提前纯文本不直接进 text-delta，而作为 agent_note 下发
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.some((e) => e.type === 'agent_note' && e.text === '已经检索到交叉验证新证据')).toBe(true);
    expect(events.some((e) => e.type === 'text-delta' && String(e.text).includes('已经检索到交叉验证新证据'))).toBe(false);
    // 固定撰写旁白在收尾文本之前发出
    const composeIdx = events.findIndex((e) => e.type === 'agent_note' && e.text === '补查检索完成，正在撰写更新后的报告');
    const outIdx = events.findIndex((e) => e.type === 'text-delta' && String(e.text).includes('补丁结果'));
    expect(composeIdx).toBeGreaterThanOrEqual(0);
    expect(outIdx).toBeGreaterThan(composeIdx);

    expect(streamTextMock).toHaveBeenCalledTimes(2);
    const sumArgs = streamTextMock.mock.calls[1][0] as Record<string, unknown>;
    expect(sumArgs.tools).toBeUndefined();
    expect(String(sumArgs.system)).toContain('最终汇总阶段强制约束');
    expect(String(sumArgs.system)).toContain('not-found');
  });

  it('反态：补查截断（finishReason=length 且有半截工具输入）时不把截断文本当小结旁白推进，保持截断诚实终止', async () => {
    const registry = createToolRegistry([searchSpec]);
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['这是被截断的工具参数前言'],
        extraStreamParts: [
          { type: 'tool-input-start', id: 'cut-rfu', toolName: 'web_search' },
          { type: 'tool-input-delta', id: 'cut-rfu', delta: '{"query":"超长查询' },
        ],
        toolCalls: [],
        finishReason: 'length',
      })
    );

    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '补充未完成的检索并更新报告' }],
        stepOutputLimit: 2048,
        maxSteps: 5,
        researchFollowUp: true,
        enablePlanning: false,
        disableEvaluator: true,
        signal: new AbortController().signal,
        errorId: 'rfu-cut',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'failed' } as const)),
      })
    );
    // 只调用了 1 次模型（直接诚实截断终止，未进入第 2 次无工具收尾）
    expect(streamTextMock).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.type === 'agent_note' && e.text === '补查检索完成，正在撰写更新后的报告')).toBe(false);
    expect(events.some((e) => e.type === 'agent_note' && String(e.text ?? '').includes('这是被截断的工具参数前言'))).toBe(false);
    expect(events.some((e) => e.type === 'warning')).toBe(true);
  });

  it('反态：researchFollowUpPatchInPlace=false 时收尾 system 指引生成全新 identifier 的补查更新版，且不注入补丁 not-found 规则', async () => {
    const registry = createToolRegistry([searchSpec]);
    streamTextMock
      .mockReturnValueOnce(makeFakeResult({ textParts: ['小结'] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: ['新版报告'] }));

    await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '补充未完成的检索并更新报告' }],
        stepOutputLimit: 2048,
        maxSteps: 5,
        researchFollowUp: true,
        researchFollowUpPatchInPlace: false,
        enablePlanning: false,
        disableEvaluator: true,
        signal: new AbortController().signal,
        errorId: 'rfu-new-art',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      })
    );
    const sumSys = String((streamTextMock.mock.calls[1][0] as Record<string, unknown>).system ?? '');
    expect(sumSys).toContain('补查更新版');
    expect(sumSys).toContain('新的英文 identifier');
    expect(sumSys).not.toContain('not-found');
  });
});

describe('agent-runner 补查 empty_finish 边界与 options 默认（ADR-0104）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
  });

  it('补查模型首轮返回 empty_finish（无任何文本与工具）时同样转入无工具收尾步且不发送空旁白', async () => {
    const registry = createToolRegistry([]);
    streamTextMock
      .mockReturnValueOnce(makeFakeResult({ textParts: [] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: ['空决策后的补查报告'] }));

    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'deepseek',
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '补充未完成的检索' }],
        stepOutputLimit: 2048,
        maxSteps: 5,
        researchFollowUp: true,
        enablePlanning: false,
        disableEvaluator: true,
        signal: new AbortController().signal,
        errorId: 'rfu-empty',
        runtime: await testRuntime(registry),
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      })
    );
    expect(streamTextMock).toHaveBeenCalledTimes(2);
    expect(
      events.filter((e) => e.type === 'agent_note').map((e) => e.text)
    ).toEqual(['补查检索完成，正在撰写更新后的报告']);
    expect(events.some((e) => e.type === 'text-delta' && e.text === '空决策后的补查报告')).toBe(true);
  });
});

describe('agent-runner 消息级证据登记表共享（工单 10）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    generateAgentPlanMock.mockResolvedValue(null);
  });

  it('单次运行内多次工具调用共享同一 MessageEvidenceRegistry 实例与 callId', async () => {
    const seenRegistries: unknown[] = [];
    const seenCallIds: Array<string | undefined> = [];

    const searchTool: AgentToolSpec = {
      name: 'knowledge_search',
      description: '测试检索工具',
      parameters: z.object({ query: z.string() }),
      execute: vi.fn(async (params: Record<string, unknown>, ctx: ToolExecutionContext) => {
        seenRegistries.push(ctx.evidenceRegistry);
        seenCallIds.push(ctx.callId);
        const reg = ctx.evidenceRegistry!;
        const packed = reg.registerAndPack({
          chunks: [
            {
              chunkId: 'chk-shared',
              documentId: 'doc-shared',
              documentName: '共享规范',
              documentVersion: 1,
              content: '共享规范正文。',
              contentSegmented: '共享 规范 正文',
              score: 0.9,
              denseRank: 1,
              lexicalRank: 1,
              citationAnchor: {
                knowledgeBaseId: 'kb-1',
                documentId: 'doc-shared',
                documentName: '共享规范',
                documentVersion: 1,
                pageNumber: 1,
                headingPath: '1. 总则',
                chunkIndex: 0,
              },
            },
          ],
          callId: ctx.callId ?? 'fallback',
          maxContextChars: 4000,
        });
        return {
          ok: true,
          contentForModel: `query=${String(params.query)}`,
          summaryForDisplay: '命中 1 条切片',
          citations: Object.fromEntries(packed.packedEntries.map((e) => [e.index, e.citationAnchor])),
        };
      }),
    };

    const registry = createToolRegistry([searchTool]);
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'c-first', toolName: 'knowledge_search', input: { query: 'q1' } },
            { toolCallId: 'c-second', toolName: 'knowledge_search', input: { query: 'q2' } },
          ],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['阶段小结：已检索到共享规范'],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['根据共享规范 [^1] 回答。'],
        })
      );

    const runtime = createAgentRuntimeScope(
      await createAgentRuntimeContext({
        userId: 'u1',
        loadUserTools: async () => [],
        hasKnowledgeBases: async () => true,
        baseRegistry: registry,
      })
    );

    const events = await readSseEvents(
      runAgent({
        userId: 'u1',
        provider: 'doubao',
        model: 'doubao-seed-evolving',
        messages: [{ role: 'user', content: '查共享规范' }],
        stepOutputLimit: 2048,
        enablePlanning: false,
        disableEvaluator: true,
        signal: new AbortController().signal,
        errorId: 'ev-shared-reg',
        runtime,
        onFinish: vi.fn(async () => ({ type: 'stream_end', outcome: 'success' } as const)),
      })
    );

    expect(seenRegistries).toHaveLength(2);
    expect(seenRegistries[0]).toBeTruthy();
    expect(seenRegistries[0]).toBe(seenRegistries[1]);
    expect(seenCallIds).toEqual(['c-first', 'c-second']);

    const toolResults = events.filter((e) => e.type === 'tool_result');
    expect(toolResults).toHaveLength(2);
    const secondCitations = toolResults[1].citations as Record<string, { callIds?: string[] }>;
    expect(secondCitations['1'].callIds).toEqual(['c-first', 'c-second']);
  });
});
