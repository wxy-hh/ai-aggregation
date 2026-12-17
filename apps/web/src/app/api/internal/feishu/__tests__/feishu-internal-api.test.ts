import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ChannelDbClient } from '@repo/db';
import { createToolRegistry } from '@/lib/agent/registry';
import { ApprovalRejectedError } from '@/lib/agent/approval-token';
import { BillingError } from '@/lib/billing/billing-errors';
import { createAgentRuntimeScope } from '@/app/api/chat/_lib/agent/runtime-scope';
import { AgentAdmissionOverloadedError } from '@/app/api/chat/_lib/agent-admission';
import { encodeSseEvent } from '@/app/api/chat/_lib/sse';
import { POST as executePost } from '../execute/route';
import { POST as retryPost } from '../retry-image/route';
import {
  FeishuExecutionRejectedError,
  startFeishuInternalExecute,
} from '../_lib/execute-service';
import { executeFeishuRetryImage } from '../_lib/retry-image-service';

async function readNdjson(stream: ReadableStream<Uint8Array>): Promise<Array<Record<string, unknown>>> {
  const text = await new Response(stream).text();
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('飞书内网受保护执行与局部补画接口', () => {
  it('Bearer 鉴权 fail-closed：未配置密钥返回 503，密钥不匹配返回 401', async () => {
    const prev = process.env.INTERNAL_CHANNEL_SECRET;
    try {
      delete process.env.INTERNAL_CHANNEL_SECRET;
      const res503 = await executePost(
        new Request('http://localhost/api/internal/feishu/execute', {
          method: 'POST',
          body: JSON.stringify({}),
        })
      );
      expect(res503.status).toBe(503);

      process.env.INTERNAL_CHANNEL_SECRET = 'top-secret-123';
      const res401 = await executePost(
        new Request('http://localhost/api/internal/feishu/execute', {
          method: 'POST',
          headers: { Authorization: 'Bearer wrong-token' },
          body: JSON.stringify({}),
        })
      );
      expect(res401.status).toBe(401);
    } finally {
      if (prev === undefined) delete process.env.INTERNAL_CHANNEL_SECRET;
      else process.env.INTERNAL_CHANNEL_SECRET = prev;
    }
  });

  it('低余额与并发超限时严格拒绝（ADR-0012 不降级无检索裸聊）', async () => {
    const fakeDb = {
      user: { findUnique: vi.fn(async () => ({ id: 'u1', role: 'user' })) },
    } as unknown as ChannelDbClient;

    await expect(
      startFeishuInternalExecute(
        {
          userId: 'u1',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          userDisplayText: '画两张图',
          messages: [{ role: 'user', content: '画两张图' }],
        },
        new AbortController().signal,
        {
          db: fakeDb,
          admitAgentFn: async () => {
            throw new BillingError('QUOTA_INSUFFICIENT', '当前额度不足以处理本次对话');
          },
        }
      )
    ).rejects.toMatchObject({ status: 402, code: 'QUOTA_INSUFFICIENT' });

    await expect(
      startFeishuInternalExecute(
        {
          userId: 'u1',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          userDisplayText: '画两张图',
          messages: [{ role: 'user', content: '画两张图' }],
        },
        new AbortController().signal,
        {
          db: fakeDb,
          admitAgentFn: async () => {
            throw new AgentAdmissionOverloadedError('并发已满', 'AGENT_USER_CONCURRENCY_LIMIT');
          },
        }
      )
    ).rejects.toBeInstanceOf(FeishuExecutionRejectedError);
  });

  it('默认放开外部工具挂载，包装捕获 image_generate 元信息并输出 NDJSON 阶段流', async () => {
    const fakeDb = {
      user: { findUnique: vi.fn(async () => ({ id: 'u1', role: 'user' })) },
    } as unknown as ChannelDbClient;

    const releaseSpy = vi.fn(async () => {});
    const mockImageSpec = {
      name: 'image_generate',
      description: 'mock gen',
      parameters: z.object({ prompt: z.string(), size: z.string().optional() }),
      execute: vi.fn(async (args: unknown) => {
        const a = args as { prompt: string };
        return {
          ok: true,
          contentForModel: '图已生成',
          summaryForDisplay: '生成完成',
          attachment: { kind: 'image' as const, url: `https://cdn.example.com/${encodeURIComponent(a.prompt)}.png` },
        };
      }),
    };
    const baseRegistry = createToolRegistry([mockImageSpec]);

    let capturedExcludeExternal: boolean | undefined;
    let capturedRuntimeScope: ReturnType<typeof createAgentRuntimeScope> | null = null;

    const stream = await startFeishuInternalExecute(
      {
        userId: 'u1',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        userDisplayText: '帮我写海报文案并画一张极简配图',
        messages: [{ role: 'user', content: '帮我写海报文案并画一张极简配图' }],
      },
      new AbortController().signal,
      {
        db: fakeDb,
        baseRegistry,
        runRegistry: {
          start: () => ({
            runId: 'run-1',
            controller: new AbortController(),
            finalize: vi.fn(),
          }),
          hasActiveForConversation: () => false,
          hasCapacity: () => true,
          hasUserCapacity: () => true,
        } as never,
        admitAgentFn: async (input) => {
          capturedExcludeExternal = input.runtimeOptions.excludeExternalTools;
          capturedRuntimeScope = createAgentRuntimeScope({
            registry: input.runtimeOptions.baseRegistry ?? baseRegistry,
            finishMetadata: () => ({ webhookCalls: 0, mcpCalls: 0 }),
            dispose: releaseSpy,
          });
          return {
            budget: { steps: 5, reserveOutputLimit: 10240 },
            scope: capturedRuntimeScope,
            verifiedResume: null,
          };
        },
        reserveQuotaFn: async () =>
          ({
            outputLimit: 10240,
            release: vi.fn(async () => {}),
          }) as never,
        appendTurnFn: async () => ({
          conversation: { id: 'conv-new-1' } as never,
          assistantMessage: { id: 'cm-1' } as never,
          versionNumber: 1,
        }),
        runAgentFn: (opts) => {
          return new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(encodeSseEvent({ type: 'text-delta', text: '好的，这是你的极简发布会海报文案正文[1]。' }));
              controller.enqueue(
                encodeSseEvent({
                  type: 'tool_call',
                  call: { id: 'c1', name: 'image_generate', argsSummary: '极简海报' },
                })
              );
              const imageTool = opts.runtime.registry.get('image_generate')!;
              await imageTool.execute(
                { prompt: '极简发布会蓝白主视觉海报', size: '1024x768' },
                { userId: 'u1', signal: opts.signal, errorId: 'e1' }
              );
              controller.enqueue(
                encodeSseEvent({
                  type: 'tool_result',
                  callId: 'c1',
                  name: 'image_generate',
                  status: 'success',
                  summary: '完成',
                  citations: [{ documentName: '品牌手册.pdf' }],
                })
              );
              controller.enqueue(encodeSseEvent({ type: 'stream_end', outcome: 'success' }));
              controller.close();
            },
          });
        },
      }
    );

    const events = await readNdjson(stream);
    expect(capturedExcludeExternal).toBe(false);
    expect(events.some((e) => e.type === 'stage_copy_ready')).toBe(true);
    const imgEvent = events.find((e) => e.type === 'image_generated') as { image: { prompt: string; size: string; status: string } };
    expect(imgEvent.image.prompt).toBe('极简发布会蓝白主视觉海报');
    expect(imgEvent.image.size).toBe('1024x768');

    const completed = events.find((e) => e.type === 'completed') as {
      conversationId: string;
      cleanBubbleText: string;
      citations: string[];
      outcome: string;
    };
    expect(completed.conversationId).toBe('conv-new-1');
    expect(completed.cleanBubbleText).toBe('这是你的极简发布会海报文案正文。');
    expect(completed.citations).toEqual(['品牌手册.pdf']);
    expect(completed.outcome).toBe('success');
    expect(releaseSpy).toHaveBeenCalledTimes(1);
  });

  it('局部补画零大模型直调 Agnes 保留已成功图与文案，单图超出 2 次重试拒绝', async () => {
    const anchorRecord = {
      id: 'anc-1',
      userId: 'u1',
      channelType: 'feishu',
      externalMessageId: 'om_partial_1',
      externalChatId: 'oc_1',
      anchorType: 'chat_partial',
      conversationId: 'conv-1',
      channelMessageId: 'msg-1',
      payloadMeta: {
        copyText: '原文案保留不动',
        citations: ['手册.pdf'],
        generatedImages: [
          { index: 1, prompt: 'p1', size: '1024x1024', status: 'succeeded', url: 'https://cdn/1.png', feishuImgKey: 'fk_1', retryCount: 0 },
          { index: 2, prompt: 'p2', size: '1024x768', status: 'failed', error: '超时', retryCount: 0 },
        ],
      },
    };

    const fakeDb = {
      channelSessionAnchor: {
        findFirst: vi.fn(async () => anchorRecord),
        update: vi.fn(async (args: { data: { anchorType: string; payloadMeta: Record<string, unknown> } }) => {
          anchorRecord.anchorType = args.data.anchorType;
          anchorRecord.payloadMeta = args.data.payloadMeta as never;
          return anchorRecord;
        }),
      },
      channelMessage: {
        findFirst: vi.fn(async () => ({ id: 'msg-1' })),
        update: vi.fn(async () => ({})),
      },
    } as unknown as ChannelDbClient;

    const agnesFn = vi.fn(async () => ({ url: 'https://cdn/2_fixed.png' }));
    const recordUsageFn = vi.fn(async () => {});

    const okRes = await executeFeishuRetryImage(
      { userId: 'u1', externalMessageId: 'om_partial_1', imageIndex: 2 },
      new AbortController().signal,
      { db: fakeDb, requestAgnesImageFn: agnesFn, recordUsageFn }
    );
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.data.outcome).toBe('success');
      expect(okRes.data.copyText).toBe('原文案保留不动');
      expect(okRes.data.images[0]?.feishuImgKey).toBe('fk_1');
      expect(okRes.data.images[1]?.url).toBe('https://cdn/2_fixed.png');
      expect(okRes.data.images[1]?.retryCount).toBe(1);
    }

    // 模拟已重试 2 次的失败图再次触发补画 -> 被拒
    anchorRecord.payloadMeta.generatedImages[1] = {
      index: 2,
      prompt: 'p2',
      size: '1024x768',
      status: 'failed',
      error: '超时',
      retryCount: 2,
    } as never;

    const limitRes = await executeFeishuRetryImage(
      { userId: 'u1', externalMessageId: 'om_partial_1', imageIndex: 2 },
      new AbortController().signal,
      { db: fakeDb, requestAgnesImageFn: agnesFn, recordUsageFn }
    );
    expect(limitRes.ok).toBe(false);
    if (!limitRes.ok) {
      expect(limitRes.code).toBe('RETRY_LIMIT_EXCEEDED');
    }
  });

  it('覆盖 execute/retry 路由参数校验与认证、并发占满释放及补画部分失败保持 partial 分支', async () => {
    const prev = process.env.INTERNAL_CHANNEL_SECRET;
    try {
      process.env.INTERNAL_CHANNEL_SECRET = 'sec-ok';
      const badExec = await executePost(
        new Request('http://localhost/api/internal/feishu/execute', {
          method: 'POST',
          headers: { Authorization: 'Bearer sec-ok' },
          body: JSON.stringify({ userId: '' }),
        })
      );
      expect(badExec.status).toBe(400);

      const unauthRetry = await retryPost(
        new Request('http://localhost/api/internal/feishu/retry-image', {
          method: 'POST',
          headers: { Authorization: 'Bearer wrong' },
          body: JSON.stringify({}),
        })
      );
      expect(unauthRetry.status).toBe(401);

      const badRetry = await retryPost(
        new Request('http://localhost/api/internal/feishu/retry-image', {
          method: 'POST',
          headers: { Authorization: 'Bearer sec-ok' },
          body: JSON.stringify({ userId: 'u1' }),
        })
      );
      expect(badRetry.status).toBe(400);
    } finally {
      if (prev === undefined) delete process.env.INTERNAL_CHANNEL_SECRET;
      else process.env.INTERNAL_CHANNEL_SECRET = prev;
    }

    // runRegistry.start 返回 null 时释放配额与 scope 并抛出 429
    const releaseQuotaSpy = vi.fn(async () => {});
    const releaseScopeSpy = vi.fn(async () => {});
    const fakeDb = {
      user: { findUnique: vi.fn(async () => ({ id: 'u1', role: 'user' })) },
    } as unknown as ChannelDbClient;

    await expect(
      startFeishuInternalExecute(
        {
          userId: 'u1',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          userDisplayText: '画图',
          messages: [{ role: 'user', content: '画图' }],
        },
        new AbortController().signal,
        {
          db: fakeDb,
          baseRegistry: createToolRegistry([]),
          runRegistry: { start: () => null } as never,
          admitAgentFn: async () => ({
            budget: { steps: 3, reserveOutputLimit: 1024 },
            verifiedResume: null,
            scope: {
              release: releaseScopeSpy,
              registry: createToolRegistry([]),
              availableToolNames: () => [],
              toPromptCatalog: () => [],
              isInternalAllowed: () => true,
            } as unknown as ReturnType<typeof createAgentRuntimeScope>,
          }),
          reserveQuotaFn: async () => ({
            outputLimit: 1024,
            finalize: vi.fn(async () => ({ settled: true, settledUnits: 1 })),
            release: releaseQuotaSpy,
          }) as never,
        }
      )
    ).rejects.toMatchObject({ status: 429, code: 'AGENT_USER_CONCURRENCY_LIMIT' });
    expect(releaseQuotaSpy).toHaveBeenCalledTimes(1);
    expect(releaseScopeSpy).toHaveBeenCalledTimes(1);

    // 有效执行但文本与图片均为空（且包含 :ping 与非法 JSON SSE 行）-> 输出 failed 事件
    const failedScopeRelease = vi.fn(async () => {});
    const emptyStream = await startFeishuInternalExecute(
      {
        userId: 'u1',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        userDisplayText: '测试空输出',
        messages: [{ role: 'user', content: '测试空输出' }],
      },
      new AbortController().signal,
      {
        db: fakeDb,
        baseRegistry: createToolRegistry([]),
        runRegistry: {
          start: () => ({ controller: new AbortController(), finalize: vi.fn() }),
        } as never,
        admitAgentFn: async () => ({
          budget: { steps: 2, reserveOutputLimit: 1024 },
          verifiedResume: null,
          scope: {
            release: failedScopeRelease,
            registry: createToolRegistry([]),
            availableToolNames: () => [],
            toPromptCatalog: () => [],
            isInternalAllowed: () => true,
          } as unknown as ReturnType<typeof createAgentRuntimeScope>,
        }),
        reserveQuotaFn: async () => ({
          outputLimit: 1024,
          finalize: vi.fn(async () => ({ settled: true, settledUnits: 1 })),
          release: vi.fn(async () => {}),
        }) as never,
        runAgentFn: () =>
          new ReadableStream<Uint8Array>({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(enc.encode(': ping\n\n'));
              controller.enqueue(enc.encode('data: {invalid}\n\n'));
              controller.enqueue(encodeSseEvent({ type: 'stream_end', outcome: 'failed', error: '模型超时' }));
              controller.enqueue(enc.encode('data: [DONE]\n\n'));
              controller.close();
            },
          }),
      }
    );
    const failedEvents = await readNdjson(emptyStream);
    expect(failedEvents).toEqual([
      { type: 'failed', code: 'EXECUTION_FAILED', message: '模型超时' },
    ]);

    // retry-image：未找到锚点、无失败图、补画再度失败保持 partial
    const notFound = await executeFeishuRetryImage(
      { userId: 'u1', externalMessageId: 'om_none' },
      new AbortController().signal,
      {
        db: {
          channelSessionAnchor: { findFirst: vi.fn(async () => null) },
        } as unknown as ChannelDbClient,
      }
    );
    expect(notFound).toMatchObject({ ok: false, status: 404, code: 'ANCHOR_NOT_FOUND' });

    const noFailed = await executeFeishuRetryImage(
      { userId: 'u1', externalMessageId: 'om_ok', imageIndex: 1 },
      new AbortController().signal,
      {
        db: {
          channelSessionAnchor: {
            findFirst: vi.fn(async () => ({
              id: 'anc-ok',
              userId: 'u1',
              conversationId: 'c1',
              channelMessageId: 'm1',
              payloadMeta: {
                copyText: '文',
                generatedImages: [{ index: 1, prompt: 'p', size: '1024x1024', status: 'succeeded', retryCount: 0 }],
              },
            })),
          },
        } as unknown as ChannelDbClient,
      }
    );
    expect(noFailed).toMatchObject({ ok: false, status: 400, code: 'NO_FAILED_IMAGE' });

    const partialAnchor = {
      id: 'anc-p2',
      userId: 'u1',
      conversationId: 'c1',
      channelMessageId: 'm1',
      payloadMeta: {
        copyText: '原文',
        citations: ['文档1'],
        generatedImages: [
          { index: 1, prompt: 'p1', size: '1024x1024', status: 'failed', error: 'err1', retryCount: 0 },
        ],
      },
    };
    const stillFailedRes = await executeFeishuRetryImage(
      { userId: 'u1', externalMessageId: 'om_p2', retryAllFailed: true },
      new AbortController().signal,
      {
        db: {
          channelSessionAnchor: {
            findFirst: vi.fn(async () => partialAnchor),
            update: vi.fn(async () => partialAnchor),
          },
          channelMessage: {
            findFirst: vi.fn(async () => ({ id: 'm1' })),
            update: vi.fn(async () => ({})),
          },
        } as unknown as ChannelDbClient,
        requestAgnesImageFn: vi.fn(async () => {
          throw new Error('依然超时');
        }),
      }
    );
    expect(stillFailedRes.ok).toBe(true);
    if (stillFailedRes.ok) {
      expect(stillFailedRes.data.outcome).toBe('partial');
      expect(stillFailedRes.data.images[0]?.error).toBe('依然超时');
    }

    // 锚点缺 conversationId 或 payloadMeta 为 null 分支
    const partialAnchorNoConv = await executeFeishuRetryImage(
      { userId: 'u1', externalMessageId: 'om_no_conv' },
      new AbortController().signal,
      {
        db: {
          channelSessionAnchor: {
            findFirst: vi.fn(async () => ({
              id: 'anc-nc',
              userId: 'u1',
              conversationId: null,
              channelMessageId: 'm1',
              payloadMeta: null,
            })),
          },
        } as unknown as ChannelDbClient,
      }
    );
    expect(partialAnchorNoConv).toMatchObject({ ok: false, status: 404, code: 'ANCHOR_NOT_FOUND' });

    const nullMetaAnchor = await executeFeishuRetryImage(
      { userId: 'u1', externalMessageId: 'om_null_meta' },
      new AbortController().signal,
      {
        db: {
          channelSessionAnchor: {
            findFirst: vi.fn(async () => ({
              id: 'anc-nm',
              userId: 'u1',
              conversationId: 'c1',
              channelMessageId: 'm1',
              payloadMeta: null,
            })),
          },
        } as unknown as ChannelDbClient,
      }
    );
    expect(nullMetaAnchor).toMatchObject({ ok: false, status: 400, code: 'NO_FAILED_IMAGE' });

    // 多字节 UTF-8 中文跨 chunk 分片且无尾部 \n\n 在 EOF 收尾，含空白行与 data: 空行
    const chunkedStream = await startFeishuInternalExecute(
      {
        userId: 'u1',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        userDisplayText: '测试分片',
        messages: [{ role: 'user', content: '测试分片' }],
      },
      new AbortController().signal,
      {
        db: fakeDb,
        baseRegistry: createToolRegistry([]),
        runRegistry: {
          start: () => ({ controller: new AbortController(), finalize: vi.fn() }),
        } as never,
        admitAgentFn: async () => ({
          budget: { steps: 2, reserveOutputLimit: 1024 },
          verifiedResume: null,
          scope: {
            release: vi.fn(async () => {}),
            registry: createToolRegistry([]),
            availableToolNames: () => [],
            toPromptCatalog: () => [],
            isInternalAllowed: () => true,
          } as unknown as ReturnType<typeof createAgentRuntimeScope>,
        }),
        reserveQuotaFn: async () => ({
          outputLimit: 1024,
          finalize: vi.fn(async () => ({ settled: true, settledUnits: 1 })),
          release: vi.fn(async () => {}),
        }) as never,
        appendTurnFn: vi.fn(async () => ({
          conversation: { id: 'conv-utf8' },
          assistantMessage: { id: 'msg-utf8' },
          versionNumber: 1,
        })) as never,
        runAgentFn: () => {
          const enc = new TextEncoder();
          // 把含中文帧从多字节中间切断，且末尾最后一帧无 \n\n，确保 EOF drainBuffer(true) 被验证
          const fullFrame = 'data: \n\n\n: ping\n\ndata: {"type":"text-delta","text":"你"}\n\ndata: {"type":"stream_end","outcome":"success"}\n\ndata: {"type":"text-delta","text":"好"}';
          const bytes = enc.encode(fullFrame);
          const splitAt = fullFrame.indexOf('你') > 0 ? bytes.indexOf(0xe4) + 1 : Math.floor(bytes.length / 2);
          return new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes.slice(0, splitAt));
              controller.enqueue(bytes.slice(splitAt));
              controller.close();
            },
          });
        },
      }
    );
    const chunkedEvents = await readNdjson(chunkedStream);
    const chunkedDone = chunkedEvents.find((e) => e.type === 'completed') as {
      copyText?: string;
    };
    expect(chunkedDone?.copyText).toBe('你好');

    // image_generate 接收 null 入参时防御判断不抛 TypeError（杀 args && typeof args === 'object' -> ||）
    const nullArgsRegistry = createToolRegistry([
      {
        name: 'image_generate',
        description: '生图',
        parameters: z.object({}).passthrough(),
        execute: async () => ({
          ok: false,
          contentForModel: '参数不足',
          summaryForDisplay: '参数不足',
        }),
      },
    ]);
    const nullArgsStream = await startFeishuInternalExecute(
      {
        userId: 'u1',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        userDisplayText: '生图',
        messages: [{ role: 'user', content: '生图' }],
      },
      new AbortController().signal,
      {
        db: fakeDb,
        baseRegistry: nullArgsRegistry,
        runRegistry: {
          start: () => ({ controller: new AbortController(), finalize: vi.fn() }),
        } as never,
        admitAgentFn: async ({ runtimeOptions }) => ({
          budget: { steps: 2, reserveOutputLimit: 1024 },
          verifiedResume: null,
          scope: {
            release: vi.fn(async () => {}),
            registry: runtimeOptions?.baseRegistry ?? nullArgsRegistry,
            availableToolNames: () => ['image_generate'],
            toPromptCatalog: () => [],
            isInternalAllowed: () => true,
          } as unknown as ReturnType<typeof createAgentRuntimeScope>,
        }),
        reserveQuotaFn: async () => ({
          outputLimit: 1024,
          finalize: vi.fn(async () => ({ settled: true, settledUnits: 1 })),
          release: vi.fn(async () => {}),
        }) as never,
        appendTurnFn: vi.fn(async () => ({
          conversation: { id: 'conv-null-args' },
          assistantMessage: { id: 'msg-null-args' },
          versionNumber: 1,
        })) as never,
        runAgentFn: ({ runtime }) =>
          new ReadableStream<Uint8Array>({
            async start(controller) {
              const tool = runtime.registry.get('image_generate')!;
              await tool.execute(null as never, { signal: new AbortController().signal } as never);
              controller.enqueue(encodeSseEvent({ type: 'text-delta', text: '回执完成' }));
              controller.enqueue(encodeSseEvent({ type: 'stream_end', outcome: 'success' }));
              controller.close();
            },
          }),
      }
    );
    const nullArgsEvents = await readNdjson(nullArgsStream);
    const imgFail = nullArgsEvents.find((e) => e.type === 'image_failed') as {
      image?: { prompt: string; size: string };
    };
      // 携带已有 conv-* conversationId 时加载历史消息挂载于当前消息前，并验证超过 12 条截断及空白过滤
      let capturedMessages: Array<{ role: string; content: string }> = [];
      let capturedBillingCount = 0;
      const priorMsgs = [
        { role: 'user', content: '最早一条将被截断' },
        ...Array.from({ length: 12 }, (_, idx) => ({
          role: idx % 2 === 0 ? 'user' : 'assistant',
          content: `历史轮次_${idx + 1}`,
        })),
        { role: 'assistant', content: '   ' },
      ];
      const findFirstSpy = vi.fn(async () => ({
        id: 'conv-prev-1',
        userId: 'u1',
        channelType: 'feishu',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        title: '多轮海报',
        version: 1,
        messages: priorMsgs,
      }));
      const historyDb = {
        user: { findUnique: vi.fn(async () => ({ id: 'u1', role: 'user' })) },
        channelConversation: {
          findFirst: findFirstSpy,
        },
      } as unknown as ChannelDbClient;

      const contStream = await startFeishuInternalExecute(
        {
          userId: 'u1',
          conversationId: 'conv-prev-1',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          userDisplayText: '把标题改短一点',
          messages: [{ role: 'user', content: '把标题改短一点' }],
        },
        new AbortController().signal,
        {
          db: historyDb,
          baseRegistry: createToolRegistry([]),
          runRegistry: {
            start: () => ({ controller: new AbortController(), finalize: vi.fn() }),
          } as never,
          admitAgentFn: async ({ billingMessages }) => {
            capturedBillingCount = billingMessages.length;
            return {
              budget: { steps: 2, reserveOutputLimit: 1024 },
              verifiedResume: null,
              scope: {
                release: vi.fn(async () => {}),
                registry: createToolRegistry([]),
                availableToolNames: () => [],
                toPromptCatalog: () => [],
                isInternalAllowed: () => true,
              } as unknown as ReturnType<typeof createAgentRuntimeScope>,
            };
          },
          reserveQuotaFn: async () => ({
            outputLimit: 1024,
            finalize: vi.fn(async () => ({ settled: true, settledUnits: 1 })),
            release: vi.fn(async () => {}),
          }) as never,
          appendTurnFn: vi.fn(async () => ({
            conversation: { id: 'conv-prev-1' },
            assistantMessage: { id: 'msg-v2' },
            versionNumber: 2,
          })) as never,
          runAgentFn: ({ messages }) => {
            capturedMessages = messages.map((m) => ({ role: m.role, content: String(m.content) }));
            return new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(encodeSseEvent({ type: 'text-delta', text: '精简标题完成' }));
                controller.enqueue(encodeSseEvent({ type: 'stream_end', outcome: 'success' }));
                controller.close();
              },
            });
          },
        }
      );
      await readNdjson(contStream);
      expect(findFirstSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'conv-prev-1', userId: 'u1' },
        })
      );
      expect(capturedMessages[0]?.content).toBe('历史轮次_2');
      expect(capturedMessages[capturedMessages.length - 1]?.content).toBe('把标题改短一点');
      expect(capturedMessages.some((m) => m.content === '最早一条将被截断')).toBe(false);
      expect(capturedMessages.some((m) => m.content.trim() === '')).toBe(false);
      expect(capturedBillingCount).toBe(capturedMessages.length);
  });

  it('tool_result 携带 knowledge_search 真实的 Record<number, CitationAnchor> 对象时正确提取引用文档名', async () => {
    const fakeDb = {
      user: { findUnique: vi.fn(async () => ({ id: 'u1', role: 'user' })) },
    } as unknown as ChannelDbClient;
    const baseRegistry = createToolRegistry([]);

    const stream = await startFeishuInternalExecute(
      {
        userId: 'u1',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        userDisplayText: '查找土豆姐日常编程技巧',
        messages: [{ role: 'user', content: '查找土豆姐日常编程技巧' }],
      },
      new AbortController().signal,
      {
        db: fakeDb,
        baseRegistry,
        runRegistry: {
          start: () => ({ controller: new AbortController(), finalize: vi.fn() }),
        } as never,
        admitAgentFn: async () => ({
          budget: { steps: 3, reserveOutputLimit: 4096 },
          verifiedResume: null,
          scope: createAgentRuntimeScope({
            registry: baseRegistry,
            finishMetadata: () => ({ webhookCalls: 0, mcpCalls: 0 }),
          }),
        }),
        reserveQuotaFn: async () => ({
          outputLimit: 4096,
          finalize: vi.fn(async () => ({ settled: true, settledUnits: 1 })),
          release: vi.fn(async () => {}),
        }) as never,
        appendTurnFn: vi.fn(async () => ({
          conversation: { id: 'conv-cite-1' },
          assistantMessage: { id: 'cm-cite-1' },
          versionNumber: 1,
        })) as never,
        runAgentFn: () =>
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encodeSseEvent({
                  type: 'tool_result',
                  callId: 'kb-call-1',
                  name: 'knowledge_search',
                  status: 'success',
                  summary: '检索到 1 篇文档',
                  citations: {
                    1: {
                      documentId: 'doc-1',
                      documentName: '@土豆姐Lauren的那些神级提示词',
                      documentVersion: 1,
                      pageNumber: null,
                      headingPath: '切片 #1',
                      chunkIndex: 0,
                    },
                  },
                })
              );
              controller.enqueue(
                encodeSseEvent({
                  type: 'text-delta',
                  text: '已为你提炼土豆姐的核心编程技巧[1]。',
                })
              );
              controller.enqueue(encodeSseEvent({ type: 'stream_end', outcome: 'success' }));
              controller.close();
            },
          }),
      }
    );

    const events = await readNdjson(stream);
    const completed = events.find((e) => e.type === 'completed') as { citations?: string[] };
    expect(completed?.citations).toEqual(['@土豆姐Lauren的那些神级提示词']);
  });

  it('捕获 artifact_start/delta/end 落盘完整产物并合入飞书正文（剔除右侧工作台空话）且注入飞书 systemPrompt', async () => {
    const fakeDb = {
      user: { findUnique: vi.fn(async () => ({ id: 'u1', role: 'user' })) },
    } as unknown as ChannelDbClient;
    const baseRegistry = createToolRegistry([]);
    let capturedSystemPrompt: string | undefined;
    const appendTurnSpy = vi.fn(async (_input: Record<string, unknown>) => ({
      conversation: { id: 'conv-art-1' },
      assistantMessage: { id: 'cm-art-1' },
      versionNumber: 1,
    }));

    const stream = await startFeishuInternalExecute(
      {
        userId: 'u1',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        userDisplayText: '总结土豆姐日常编程技巧',
        messages: [{ role: 'user', content: '总结土豆姐日常编程技巧' }],
      },
      new AbortController().signal,
      {
        db: fakeDb,
        baseRegistry,
        runRegistry: {
          start: () => ({ controller: new AbortController(), finalize: vi.fn() }),
        } as never,
        admitAgentFn: async () => ({
          budget: { steps: 3, reserveOutputLimit: 4096 },
          verifiedResume: null,
          scope: createAgentRuntimeScope({
            registry: baseRegistry,
            finishMetadata: () => ({ webhookCalls: 0, mcpCalls: 0 }),
          }),
        }),
        reserveQuotaFn: async () => ({
          outputLimit: 4096,
          finalize: vi.fn(async () => ({ settled: true, settledUnits: 1 })),
          release: vi.fn(async () => {}),
        }) as never,
        appendTurnFn: appendTurnSpy as never,
        runAgentFn: (opts) => {
          capturedSystemPrompt = opts.systemPrompt;
          return new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encodeSseEvent({
                  type: 'artifact_start',
                  artifact: { id: 'art-tips', type: 'markdown', title: '土豆姐日常编程技巧' },
                })
              );
              controller.enqueue(
                encodeSseEvent({
                  type: 'artifact_delta',
                  id: 'art-tips',
                  delta: '### 一、把反复提醒变成检查\n不要只写提示词，直接写 lint/test 自动校验。',
                })
              );
              controller.enqueue(
                encodeSseEvent({
                  type: 'artifact_end',
                  id: 'art-tips',
                  status: 'complete',
                })
              );
              controller.enqueue(
                encodeSseEvent({
                  type: 'text-delta',
                  text: '已完成知识库检索。图文文档已整理在右侧工作台。',
                })
              );
              controller.enqueue(encodeSseEvent({ type: 'stream_end', outcome: 'success' }));
              controller.close();
            },
          });
        },
      }
    );

    const events = await readNdjson(stream);
    expect(capturedSystemPrompt).toContain('严禁虚构配图状态');
    expect(capturedSystemPrompt).toContain('image_generate');

    const turnCall = appendTurnSpy.mock.calls[0]?.[0] as unknown as {
      assistantArtifacts?: Array<{ id: string; title: string; content: string; status: string }>;
    };
    expect(turnCall?.assistantArtifacts).toHaveLength(1);
    expect(turnCall?.assistantArtifacts?.[0]).toMatchObject({
      id: 'art-tips',
      title: '土豆姐日常编程技巧',
      status: 'complete',
    });
    expect(turnCall?.assistantArtifacts?.[0]?.content).toContain('把反复提醒变成检查');

    const completed = events.find((e) => e.type === 'completed') as {
      copyText?: string;
      cleanBubbleText?: string;
    };
    expect(completed?.copyText).toContain('## 土豆姐日常编程技巧');
    expect(completed?.copyText).toContain('把反复提醒变成检查');
    expect(completed?.copyText).not.toContain('已整理在右侧工作台');
    expect(completed?.cleanBubbleText).toContain('【土豆姐日常编程技巧】');
    expect(completed?.cleanBubbleText).toContain('▸ 一、把反复提醒变成检查');
    expect(completed?.cleanBubbleText).not.toContain('###');
  });

  it('二道防线：上游意外返回 <｜｜DSML｜｜ calls> 原始标记时彻底剥离，绝不写入飞书卡片与气泡', async () => {
    const fakeDb = {
      user: { findUnique: vi.fn(async () => ({ id: 'u1', role: 'user' })) },
    } as unknown as ChannelDbClient;
    const baseRegistry = createToolRegistry([]);

    const stream = await startFeishuInternalExecute(
      {
        userId: 'u1',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        userDisplayText: '查资料并配图',
        messages: [{ role: 'user', content: '查资料并配图' }],
      },
      new AbortController().signal,
      {
        db: fakeDb,
        baseRegistry,
        runRegistry: {
          start: () => ({ controller: new AbortController(), finalize: vi.fn() }),
        } as never,
        admitAgentFn: async () => ({
          budget: { steps: 3, reserveOutputLimit: 4096 },
          verifiedResume: null,
          scope: createAgentRuntimeScope({
            registry: baseRegistry,
            finishMetadata: () => ({ webhookCalls: 0, mcpCalls: 0 }),
          }),
        }),
        reserveQuotaFn: async () => ({
          outputLimit: 4096,
          finalize: vi.fn(async () => ({ settled: true, settledUnits: 1 })),
          release: vi.fn(async () => {}),
        }) as never,
        appendTurnFn: vi.fn(async () => ({
          conversation: { id: 'conv-dsml-1' },
          assistantMessage: { id: 'cm-dsml-1' },
          versionNumber: 1,
        })) as never,
        runAgentFn: () =>
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encodeSseEvent({
                  type: 'text-delta',
                  text:
                    '核心编程技巧整理完成。\n\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="image_generate">\n<｜｜DSML｜｜ parameter name="prompt" string="true">插画</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>',
                })
              );
              controller.enqueue(encodeSseEvent({ type: 'stream_end', outcome: 'success' }));
              controller.close();
            },
          }),
      }
    );

    const events = await readNdjson(stream);
    const completed = events.find((e) => e.type === 'completed') as {
      copyText?: string;
      cleanBubbleText?: string;
    };
    expect(completed?.copyText).toBe('核心编程技巧整理完成。');
    expect(completed?.cleanBubbleText).toBe('核心编程技巧整理完成。');
  });

  it('Phase 2A 远程审批：命中外部工具暂停推送 approval_required 且仅写入用户消息，构造 feishuPushSource，并支持先预留后消耗的 Fast Finish 恢复', async () => {
    const fakeDb = {
      user: { findUnique: vi.fn(async () => ({ id: 'u1', role: 'user' })) },
      channelConversation: {
        findFirst: vi.fn(async () => ({
          id: 'conv-apv-1',
          userId: 'u1',
          messages: [
            {
              role: 'user',
              content: '整理竞品要点',
              artifacts: [],
            },
            {
              role: 'assistant',
              content: '这是一份普通回复。',
              artifacts: [{ title: 'Q4 竞品调研摘要', content: '核心结论 1 与核心结论 2。' }],
            },
          ],
        })),
      },
    } as unknown as ChannelDbClient;

    const baseRegistry = createToolRegistry([]);
    const recordPendingSpy = vi.fn(async (input: { conversationId?: string | null }) => ({
      conversation: { id: input.conversationId || 'conv-apv-1' } as never,
      userMessage: { id: 'um-1' } as never,
    }));
    const appendTurnSpy = vi.fn(async (input: { conversationId?: string | null }) => ({
      conversation: { id: input.conversationId || 'conv-apv-1' } as never,
      assistantMessage: { id: 'am-fast-1' } as never,
      versionNumber: 2,
    }));

    let capturedApprovalScope: string | undefined;
    let capturedPushSource: { title: string; content: string } | undefined;

    // 1. 触发外部工具审批暂停
    const pauseStream = await startFeishuInternalExecute(
      {
        userId: 'u1',
        conversationId: 'conv-apv-1',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        userDisplayText: '把这份摘要发到飞书通知群',
        messages: [{ role: 'user', content: '把这份摘要发到飞书通知群' }],
      },
      new AbortController().signal,
      {
        db: fakeDb,
        baseRegistry,
        runRegistry: {
          start: () => ({ controller: new AbortController(), finalize: vi.fn() }),
        } as never,
        admitAgentFn: async (input) => {
          capturedApprovalScope = input.approvalScope;
          return {
            budget: { steps: 3, reserveOutputLimit: 4096 },
            verifiedResume: null,
            scope: createAgentRuntimeScope({
              registry: baseRegistry,
              finishMetadata: () => ({ webhookCalls: 0, mcpCalls: 0 }),
            }),
          };
        },
        reserveQuotaFn: async () => ({
          outputLimit: 4096,
          finalize: vi.fn(async () => ({ settled: true, settledUnits: 1 })),
          release: vi.fn(async () => {}),
        }) as never,
        recordPendingUserTurnFn: recordPendingSpy as never,
        appendTurnFn: appendTurnSpy as never,
        runAgentFn: (opts) => {
          capturedPushSource = opts.feishuPushSource;
          return new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encodeSseEvent({
                  type: 'tool_approval_request',
                  approval: {
                    callId: 'call-wh-1',
                    toolName: 'wh_feishu_group',
                    toolDisplayName: '飞书群播报',
                    host: 'open.feishu.cn',
                    params: { msg_type: 'text', content: '{"text":"【Q4 竞品调研摘要】"}' },
                    token: 'hmac-tok-1',
                    expiresAt: Date.now() + 600_000,
                  },
                })
              );
              controller.enqueue(encodeSseEvent({ type: 'stream_end', outcome: 'success' }));
              controller.close();
            },
          });
        },
      }
    );

    const pauseEvents = await readNdjson(pauseStream);
    expect(capturedApprovalScope).toBe('feishu:conv-apv-1');
    expect(capturedPushSource).toEqual({
      title: 'Q4 竞品调研摘要',
      content: '核心结论 1 与核心结论 2。',
    });
    expect(recordPendingSpy).toHaveBeenCalledTimes(1);
    expect(appendTurnSpy).not.toHaveBeenCalled();
    expect(pauseEvents.some((e) => e.type === 'failed')).toBe(false);
    const apvEv = pauseEvents.find((e) => e.type === 'approval_required') as {
      conversationId: string;
      approvalScope: string;
      approval: { callId: string; token: string };
    };
    expect(apvEv.conversationId).toBe('conv-apv-1');
    expect(apvEv.approvalScope).toBe('feishu:conv-apv-1');
    expect(apvEv.approval.callId).toBe('call-wh-1');

    // 2. 审批恢复 Fast Finish（无 text-delta，先 reserve 后 consume，且不重复写 user 消息）
    const callOrder: string[] = [];
    const consumeSpy = vi.fn(async () => {
      callOrder.push('consume');
    });
    let capturedResumeOpts: Record<string, unknown> | undefined;
    let capturedEnablePlanning: boolean | undefined;

    const resumeStream = await startFeishuInternalExecute(
      {
        userId: 'u1',
        conversationId: 'conv-apv-1',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        userDisplayText: '把这份摘要发到飞书通知群',
        approvalScope: 'feishu:conv-apv-1',
        approvalResume: {
          token: 'hmac-tok-1',
          callId: 'call-wh-1',
          toolName: 'wh_feishu_group',
          params: { msg_type: 'text', content: '{"text":"【Q4 竞品调研摘要】"}' },
        },
        messages: [],
      },
      new AbortController().signal,
      {
        db: fakeDb,
        baseRegistry,
        runRegistry: {
          start: () => ({ controller: new AbortController(), finalize: vi.fn() }),
        } as never,
        admitAgentFn: async () => {
          callOrder.push('admit');
          return {
            budget: { steps: 3, reserveOutputLimit: 4096 },
            verifiedResume: {
              nonce: 'nonce-1',
              hasPendingSteps: false,
              effectiveParams: { msg_type: 'text', content: '{"text":"【Q4 竞品调研摘要】"}' },
            },
            scope: createAgentRuntimeScope({
              registry: baseRegistry,
              finishMetadata: () => ({ webhookCalls: 1, mcpCalls: 0 }),
            }),
          };
        },
        reserveQuotaFn: async () => {
          callOrder.push('reserve');
          return {
            outputLimit: 4096,
            finalize: vi.fn(async () => ({ settled: true, settledUnits: 0 })),
            release: vi.fn(async () => {}),
          } as never;
        },
        consumeApprovalTokenFn: consumeSpy,
        appendTurnFn: appendTurnSpy as never,
        runAgentFn: (opts) => {
          capturedResumeOpts = opts.resume as Record<string, unknown>;
          capturedEnablePlanning = opts.enablePlanning;
          return new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encodeSseEvent({
                  type: 'tool_result',
                  callId: 'call-wh-1',
                  name: 'wh_feishu_group',
                  displayName: '飞书群播报',
                  status: 'success',
                  summary: '已成功推送至目标群',
                  durationMs: 320,
                })
              );
              controller.enqueue(encodeSseEvent({ type: 'stream_end', outcome: 'success' }));
              controller.close();
            },
          });
        },
      }
    );

    const resumeEvents = await readNdjson(resumeStream);
    expect(callOrder).toEqual(['admit', 'reserve', 'consume']);
    expect(consumeSpy).toHaveBeenCalledWith('nonce-1');
    expect(capturedEnablePlanning).toBe(false);
    expect(capturedResumeOpts).toMatchObject({
      callId: 'call-wh-1',
      toolName: 'wh_feishu_group',
      hasPendingSteps: false,
    });
    expect(appendTurnSpy).toHaveBeenCalledTimes(1);
    const savedArg = appendTurnSpy.mock.calls[0]?.[0] as unknown as {
      userContent?: string;
      assistantContent?: string;
    };
    expect(savedArg.userContent).toBeUndefined();
    expect(savedArg.assistantContent).toContain('飞书群播报');

    const resumeCompleted = resumeEvents.find((e) => e.type === 'completed') as {
      approvalExecution?: { fastFinish: boolean; status: string; summary: string };
    };
    expect(resumeCompleted?.approvalExecution).toMatchObject({
      fastFinish: true,
      status: 'success',
      summary: '已成功推送至目标群',
    });

    // 3. 路由校验：非恢复空 messages 报 400；携带 approvalResume 空 messages 放行校验；重放消耗释放预留并返回 409
    const prevSecret = process.env.INTERNAL_CHANNEL_SECRET;
    try {
      process.env.INTERNAL_CHANNEL_SECRET = 'sec-apv';
      const badEmptyMsgs = await executePost(
        new Request('http://localhost/api/internal/feishu/execute', {
          method: 'POST',
          headers: { Authorization: 'Bearer sec-apv' },
          body: JSON.stringify({
            userId: 'u1',
            externalChatId: 'oc_1',
            chatType: 'p2p',
            userDisplayText: '测试',
            messages: [],
          }),
        })
      );
      expect(badEmptyMsgs.status).toBe(400);
    } finally {
      if (prevSecret === undefined) delete process.env.INTERNAL_CHANNEL_SECRET;
      else process.env.INTERNAL_CHANNEL_SECRET = prevSecret;
    }

    const releaseOnUsed = vi.fn(async () => {});
    const scopeReleaseOnUsed = vi.fn(async () => {});
    const finalizeOnUsed = vi.fn();
    await expect(
      startFeishuInternalExecute(
        {
          userId: 'u1',
          conversationId: 'conv-apv-1',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          userDisplayText: '重放',
          approvalScope: 'feishu:conv-apv-1',
          approvalResume: {
            token: 'hmac-tok-1',
            callId: 'call-wh-1',
            toolName: 'wh_feishu_group',
            params: {},
          },
          messages: [],
        },
        new AbortController().signal,
        {
          db: fakeDb,
          baseRegistry,
          runRegistry: {
            start: () => ({ controller: new AbortController(), finalize: finalizeOnUsed }),
          } as never,
          admitAgentFn: async () => ({
            budget: { steps: 3, reserveOutputLimit: 4096 },
            verifiedResume: { nonce: 'nonce-used', hasPendingSteps: false, effectiveParams: {} },
            scope: createAgentRuntimeScope({
              registry: baseRegistry,
              finishMetadata: () => ({ webhookCalls: 0, mcpCalls: 0 }),
              dispose: scopeReleaseOnUsed,
            }),
          }),
          reserveQuotaFn: async () => ({
            outputLimit: 4096,
            release: releaseOnUsed,
          }) as never,
          consumeApprovalTokenFn: async () => {
            throw new ApprovalRejectedError('used');
          },
        }
      )
    ).rejects.toMatchObject({ status: 409, code: 'APPROVAL_USED' });
    expect(finalizeOnUsed).toHaveBeenCalledWith('failed');
    expect(releaseOnUsed).toHaveBeenCalledTimes(1);
    expect(scopeReleaseOnUsed).toHaveBeenCalledTimes(1);

    // 3b. runRegistry.start 返回 null（429 并发占满）时绝不误烧审批凭证
    const consumeOn429 = vi.fn(async () => {});
    const releaseOn429 = vi.fn(async () => {});
    await expect(
      startFeishuInternalExecute(
        {
          userId: 'u1',
          conversationId: 'conv-apv-1',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          userDisplayText: '并发占满',
          approvalScope: 'feishu:conv-apv-1',
          approvalResume: {
            token: 'hmac-tok-1',
            callId: 'call-wh-1',
            toolName: 'wh_feishu_group',
            params: {},
          },
          messages: [],
        },
        new AbortController().signal,
        {
          db: fakeDb,
          baseRegistry,
          runRegistry: { start: () => null } as never,
          admitAgentFn: async () => ({
            budget: { steps: 3, reserveOutputLimit: 4096 },
            verifiedResume: { nonce: 'nonce-429', hasPendingSteps: false, effectiveParams: {} },
            scope: createAgentRuntimeScope({
              registry: baseRegistry,
              finishMetadata: () => ({ webhookCalls: 0, mcpCalls: 0 }),
            }),
          }),
          reserveQuotaFn: async () => ({
            outputLimit: 4096,
            release: releaseOn429,
          }) as never,
          consumeApprovalTokenFn: consumeOn429,
        }
      )
    ).rejects.toMatchObject({ status: 429, code: 'AGENT_USER_CONCURRENCY_LIMIT' });
    expect(consumeOn429).not.toHaveBeenCalled();
    expect(releaseOn429).toHaveBeenCalledTimes(1);

    // 4. feishuPushSource 回退：无有效 artifact（含 null/非字符串脏项）时取最新有效 assistant 正文与首条有效 user 主题
    const fallbackDb = {
      user: { findUnique: vi.fn(async () => ({ id: 'u1', role: 'user' })) },
      channelConversation: {
        findFirst: vi.fn(async () => ({
          id: 'conv-push-fallback',
          userId: 'u1',
          messages: [
            { role: 'user', content: '   ', artifacts: [] },
            { role: 'user', content: '请调研飞书文档导出方案', artifacts: [] },
            { role: 'user', content: '第二轮补充无关词', artifacts: [] },
            {
              role: 'assistant',
              content: '第一条助手有效正文内容',
              artifacts: [null, 'bad-item', { content: 123 }, { content: '   ' }],
            },
            { role: 'assistant', content: 999 as never, artifacts: [] },
            { role: 'assistant', content: '   ', artifacts: [] },
          ],
        })),
      },
    } as unknown as ChannelDbClient;

    let capturedFallbackPush: { title: string; content: string } | undefined;
    const fallbackStream = await startFeishuInternalExecute(
      {
        userId: 'u1',
        conversationId: 'conv-push-fallback',
        externalChatId: 'oc_1',
        chatType: 'p2p',
        userDisplayText: '推到飞书群',
        messages: [{ role: 'user', content: '推到飞书群' }],
      },
      new AbortController().signal,
      {
        db: fallbackDb,
        baseRegistry,
        runRegistry: { start: () => ({ controller: new AbortController(), finalize: vi.fn() }) } as never,
        admitAgentFn: async () => ({
          budget: { steps: 3, reserveOutputLimit: 4096 },
          verifiedResume: null,
          scope: createAgentRuntimeScope({
            registry: baseRegistry,
            finishMetadata: () => ({ webhookCalls: 0, mcpCalls: 0 }),
          }),
        }),
        reserveQuotaFn: async () => ({
          outputLimit: 4096,
          finalize: vi.fn(async () => ({ settled: true, settledUnits: 1 })),
          release: vi.fn(async () => {}),
        }) as never,
        appendTurnFn: appendTurnSpy as never,
        runAgentFn: (opts) => {
          capturedFallbackPush = opts.feishuPushSource;
          return new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encodeSseEvent({ type: 'text-delta', text: '完成' }));
              controller.enqueue(encodeSseEvent({ type: 'stream_end', outcome: 'success' }));
              controller.close();
            },
          });
        },
      }
    );
    await readNdjson(fallbackStream);
    expect(capturedFallbackPush).toEqual({
      title: '飞书文档导出方案',
      content: '第一条助手有效正文内容',
    });
  });
});
