import { describe, it, expect } from 'vitest';
import type { Message, Attachment } from './chat-store';
import type { Artifact, ArtifactMeta, AgentPlan, PlanStepStatus } from '@repo/shared';
import {
  projectReasoningStart,
  projectCalculateReasoningDuration,
  projectStreamFrame,
  projectStreamContentDelta,
  projectReasoningContentDelta,
  projectFreezeReasoningDuration,
  projectFinalizeStreamingMessage,
  projectToolCall,
  projectToolResult,
  projectRetrievalResult,
  projectAppendRetrievalRetry,
  syncPlanStepOnToolSuccess,
  projectAgentNote,
  projectArtifactStart,
  projectAssociateArtifact,
  projectArtifactDelta,
  projectArtifactEnd,
  projectFinalizeArtifacts,
  projectPlanCreated,
  projectPlanStepUpdate,
  projectToolApprovalRequest,
  projectExpireApprovals,
  projectRejectApproval,
} from './chat-projectors';

describe('apps/web/src/stores/chat-projectors.test.ts', () => {
  const createBaseAssistantMessage = (id = 'asst-1'): Message => ({
    id,
    role: 'assistant',
    content: '',
    isStreaming: true,
  });

  describe('TC01: 正文与深度思考流纯函数投影', () => {
    it('首个 text delta 到达时若有思考内容自动计算并冻结推理时长', () => {
      const msg: Message = {
        ...createBaseAssistantMessage(),
        reasoningContent: '深度思考步骤...',
      };
      // 场景 1：有思考内容，起始时间戳为 1000，到达时间为 2250，自动计算时长 1250ms 并冻结
      const timing = { startedAt: 1000 };
      const calcResult = projectCalculateReasoningDuration(timing, 2250);
      expect(calcResult.durationMs).toBe(1250);

      const frozenMsg = projectFreezeReasoningDuration(msg, calcResult.durationMs);
      expect(frozenMsg.reasoningDurationMs).toBe(1250);

      // 幂等：若已冻结则不覆盖
      const secondCall = projectFreezeReasoningDuration(frozenMsg, 3000);
      expect(secondCall.reasoningDurationMs).toBe(1250);

      // 场景 2：无思考内容（无 startedAt），返回 undefined，消息不写入时长
      const noThinkingCalc = projectCalculateReasoningDuration(undefined, 2250);
      expect(noThinkingCalc.durationMs).toBeUndefined();
      const plainMsg = createBaseAssistantMessage();
      const unfrozen = projectFreezeReasoningDuration(plainMsg, noThinkingCalc.durationMs);
      expect(unfrozen.reasoningDurationMs).toBeUndefined();
    });

    it('delta 内容正确累加', () => {
      const msg = createBaseAssistantMessage();
      const s1 = projectStreamContentDelta(msg, 'Hello');
      expect(s1.content).toBe('Hello');
      const s2 = projectStreamContentDelta(s1, ' World');
      expect(s2.content).toBe('Hello World');
    });

    it('首个 reasoning delta 到达记录起始时间戳且增量正确累加', () => {
      // 1. 首个 reasoning delta 到达时记录起始时间戳
      const initialTiming = undefined;
      const startedTiming = projectReasoningStart(initialTiming, 1500);
      expect(startedTiming.startedAt).toBe(1500);

      // 重复到达保持幂等，不覆盖起始时间戳
      const secondTiming = projectReasoningStart(startedTiming, 2000);
      expect(secondTiming.startedAt).toBe(1500);

      // 2. 增量累加到 reasoningContent
      const msg = createBaseAssistantMessage();
      const s1 = projectReasoningContentDelta(msg, 'Think step 1\n');
      expect(s1.reasoningContent).toBe('Think step 1\n');
      const s2 = projectReasoningContentDelta(s1, 'Think step 2');
      expect(s2.reasoningContent).toBe('Think step 1\nThink step 2');
    });

    it('收尾流式消息时合并最新正文与推理状态并结束 isStreaming', () => {
      const msg = createBaseAssistantMessage();
      const finalized = projectFinalizeStreamingMessage(msg, {
        latestText: 'Final text',
        latestReasoning: 'Final reasoning',
        reasoningDurationMs: 1500,
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30, estimated: false },
      });
      expect(finalized.content).toBe('Final text');
      expect(finalized.reasoningContent).toBe('Final reasoning');
      expect(finalized.reasoningDurationMs).toBe(1500);
      expect(finalized.isStreaming).toBe(false);
      expect(finalized.usage?.totalTokens).toBe(30);
    });

    it('收尾流式消息时保留可选 evidenceGap 限制字段（工单 12）', () => {
      const msg = createBaseAssistantMessage();
      const finalized = projectFinalizeStreamingMessage(msg, {
        latestText: '已回答部分',
        deliveryState: 'complete',
        evidenceGap: { partial: true, missingSummary: '缺少 2026 年 Q4 数据' },
      });
      expect(finalized.deliveryState).toBe('complete');
      expect(finalized.evidenceGap).toEqual({
        partial: true,
        missingSummary: '缺少 2026 年 Q4 数据',
      });
    });
  });

  describe('TC02: 工具调用与结果纯函数投影', () => {
    it('工具调用 running 状态追加与幂等', () => {
      const messages = [createBaseAssistantMessage('asst-1')];
      const call = { id: 'call-1', name: 'web_search', argsSummary: 'query: AI' };

      const { messages: nextMessages, changed } = projectToolCall(messages, 'asst-1', call);
      expect(changed).toBe(true);
      expect(nextMessages[0]?.toolCalls).toHaveLength(1);
      expect(nextMessages[0]?.toolCalls?.[0]).toEqual({
        id: 'call-1',
        name: 'web_search',
        argsSummary: 'query: AI',
        status: 'running',
        resultSummary: '',
      });

      // 幂等：重复同 callId 调用不重复追加
      const idempotent = projectToolCall(nextMessages, 'asst-1', call);
      expect(idempotent.changed).toBe(false);
      expect(idempotent.messages[0]?.toolCalls).toHaveLength(1);
    });

    it('工具结果终态更新', () => {
      const initialMessage: Message = {
        ...createBaseAssistantMessage('asst-1'),
        toolCalls: [
          {
            id: 'call-1',
            name: 'web_search',
            argsSummary: 'query: AI',
            status: 'running',
            resultSummary: '',
          },
        ],
      };

      const result = {
        callId: 'call-1',
        name: 'web_search',
        status: 'success' as const,
        summary: 'found 3 results',
        durationMs: 450,
      };

      const { messages: nextMessages, changed } = projectToolResult([initialMessage], 'asst-1', result);
      expect(changed).toBe(true);
      const targetCall = nextMessages[0]?.toolCalls?.[0];
      expect(targetCall?.status).toBe('success');
      expect(targetCall?.resultSummary).toBe('found 3 results');
      expect(targetCall?.durationMs).toBe(450);
    });

    it('工具产出图片并入消息附件', () => {
      const initialMessage = createBaseAssistantMessage('asst-1');
      const result = {
        callId: 'gen-img-1',
        name: 'generate_image',
        status: 'success' as const,
        summary: 'Image generated',
        attachment: {
          kind: 'image' as const,
          url: 'https://example.com/generated.png',
        },
      };

      const { messages: nextMessages } = projectToolResult([initialMessage], 'asst-1', result);
      const attachments = nextMessages[0]?.attachments;
      expect(attachments).toBeDefined();
      expect(attachments).toHaveLength(1);
      expect(attachments?.[0]?.id).toBe('tool-gen-img-1');
      expect(attachments?.[0]?.imageUrl).toBe('https://example.com/generated.png');
      expect(attachments?.[0]?.status).toBe('ready');
    });
  });

  describe('TC03: 过程旁白纯函数投影', () => {
    it('旁白增量切片与定位', () => {
      const initialMessage: Message = {
        ...createBaseAssistantMessage('asst-1'),
        toolCalls: [
          { id: 'c1', name: 't1', status: 'success', resultSummary: '', argsSummary: '' },
          { id: 'c2', name: 't2', status: 'running', resultSummary: '', argsSummary: '' },
        ],
      };

      const { messages, changed } = projectAgentNote([initialMessage], 'asst-1', 'Analyzing data...');
      expect(changed).toBe(true);
      expect(messages[0]?.agentNotes).toHaveLength(1);
      expect(messages[0]?.agentNotes?.[0]).toEqual({
        beforeCallIndex: 2,
        text: 'Analyzing data...',
      });
    });
  });

  describe('TC04: 产物协同生命周期纯函数投影', () => {
    const sampleArtifact: ArtifactMeta = {
      id: 'art-1',
      type: 'markdown',
      title: 'Quarterly Report',
    };

    it('产物 start 关联与新增', () => {
      const messages = [createBaseAssistantMessage('asst-1')];
      const now = Date.now();
      const artifacts = projectArtifactStart([], sampleArtifact, now);
      const associateRes = projectAssociateArtifact(messages, 'asst-1', 'art-1');

      expect(artifacts).toHaveLength(1);
      expect(artifacts[0]?.id).toBe('art-1');
      expect(associateRes.changed).toBe(true);
      expect(associateRes.messages[0]?.artifactIds).toContain('art-1');
    });

    it('产物 delta 更新', () => {
      const now = Date.now();
      const artifacts = projectArtifactStart([], sampleArtifact, now);
      const nextArtifacts = projectArtifactDelta(artifacts, 'art-1', 'New section', now + 10);

      expect(nextArtifacts[0]?.content).toBe('New section');
    });

    it('产物收尾与草稿标记', () => {
      const streamingArtifact: Artifact = {
        id: 'art-draft',
        type: 'code',
        title: 'Draft Code',
        content: 'const x = 1;',
        status: 'streaming',
      };
      const res = projectFinalizeArtifacts([streamingArtifact]);
      expect(res.changed).toBe(true);
      expect(res.artifacts[0]?.status).toBe('error');
    });
  });

  describe('TC05: 计划推进与审批卡片纯函数投影', () => {
    const samplePlan: AgentPlan = {
      id: 'plan-1',
      title: 'Conduct research',
      steps: [
        { id: 'step-1', title: 'Search papers', status: 'pending' },
        { id: 'step-2', title: 'Synthesize findings', status: 'pending' },
      ],
    };

    it('计划创建与检查点状态流式推进', () => {
      const messages = [createBaseAssistantMessage('asst-1')];
      const created = projectPlanCreated(messages, 'asst-1', samplePlan);
      expect(created.changed).toBe(true);
      expect(created.messages[0]?.plan?.title).toBe('Conduct research');

      const updated = projectPlanStepUpdate(created.messages, 'asst-1', 'step-1', 'completed', 'Read 5 papers');
      expect(updated.changed).toBe(true);
      expect(updated.messages[0]?.plan?.steps[0]?.status).toBe('completed');
      expect(updated.messages[0]?.plan?.steps[0]?.summary).toBe('Read 5 papers');
    });

    it('审批卡片生成与凭证绑定', () => {
      const messages = [createBaseAssistantMessage('asst-1')];
      const approvalData = {
        callId: 'call-wh-1',
        toolName: 'send_webhook',
        host: 'api.example.com',
        params: { message: 'alert' },
        token: 'hmac-token-123',
        expiresAt: Date.now() + 600000,
      };

      const res = projectToolApprovalRequest(messages, 'asst-1', approvalData);
      expect(res.changed).toBe(true);
      expect(res.messages[0]?.approval).toEqual({
        ...approvalData,
        status: 'pending',
      });
    });

    it('新消息追加自动失效未决审批', () => {
      const messagesWithPendingApproval: Message[] = [
        {
          id: 'asst-1',
          role: 'assistant',
          content: 'Need approval',
          approval: {
            callId: 'call-wh-1',
            toolName: 'send_webhook',
            host: 'api.example.com',
            params: {},
            token: 'tok-1',
            expiresAt: Date.now() + 600000,
            status: 'pending',
          },
        },
        {
          id: 'user-2',
          role: 'user',
          content: 'Next question',
        },
      ];

      const expired = projectExpireApprovals(messagesWithPendingApproval);
      expect(expired[0]?.approval?.status).toBe('expired');
    });

    it('用户拒绝审批置为 rejected', () => {
      const messagesWithPendingApproval: Message[] = [
        {
          id: 'asst-1',
          role: 'assistant',
          content: 'Need approval',
          approval: {
            callId: 'call-wh-1',
            toolName: 'send_webhook',
            host: 'api.example.com',
            params: {},
            token: 'tok-1',
            expiresAt: Date.now() + 600000,
            status: 'pending',
          },
        },
      ];

      const rejected = projectRejectApproval(messagesWithPendingApproval, 'asst-1');
      expect(rejected[0]?.approval?.status).toBe('rejected');
    });
  });

  describe('终态锁定：syncPlanStepOnToolSuccess（ADR-0083）', () => {
    const planWithRunning = (id: string): AgentPlan => ({
      id: `plan-${id}`,
      title: '推送计划',
      steps: [
        { id: 's1', title: '确认范围', status: 'completed' },
        { id: 's2', title: '推送飞书', status: 'running' },
      ],
    });
    const success = { callId: 'c1', name: 'wh_feishu_bot', status: 'success' as const, summary: '已送达' };
    const failed = { callId: 'c1', name: 'wh_feishu_bot', status: 'failed' as const, summary: '推送失败' };

    it(' assistantId 消息无 plan 时回溯最近含 running 步骤的消息并更新它', () => {
      const current = { id: 'asst-resume', role: 'assistant' as const, content: '' };
      const original = { id: 'asst-original', role: 'assistant' as const, content: '', plan: planWithRunning('orig') };
      const r = syncPlanStepOnToolSuccess([original, current], 'asst-resume', success);
      expect(r.changed).toBe(true);
      expect(r.messages.find((m) => m.id === 'asst-original')?.plan?.steps[1].status).toBe('completed');
      expect(r.messages.find((m) => m.id === 'asst-original')?.plan?.steps[1].summary).toBe('已完成：已送达');
    });

    it('当前消息自带 running plan 时优先更新当前消息（即使另一条也有 running plan）', () => {
      const current = { id: 'asst-a', role: 'assistant' as const, content: '', plan: planWithRunning('a') };
      const other = { id: 'asst-b', role: 'assistant' as const, content: '', plan: planWithRunning('b') };
      const r = syncPlanStepOnToolSuccess([current, other], 'asst-a', success);
      expect(r.messages.find((m) => m.id === 'asst-a')?.plan?.id).toBe('plan-a');
      expect(r.messages.find((m) => m.id === 'asst-a')?.plan?.steps[1].status).toBe('completed');
      expect(r.messages.find((m) => m.id === 'asst-b')?.plan?.steps[1].status).toBe('running');
    });

    it('工具失败时不更新任何 plan 步骤（changed=false）', () => {
      const current = { id: 'asst-a', role: 'assistant' as const, content: '', plan: planWithRunning('a') };
      const r = syncPlanStepOnToolSuccess([current], 'asst-a', failed);
      expect(r.changed).toBe(false);
      expect(r.messages[0].plan?.steps[1].status).toBe('running');
    });

    it('无任何 running 步骤时不更新（changed=false）', () => {
      const noRunning: Message = {
        id: 'asst-a', role: 'assistant', content: '',
        plan: { id: 'p', title: 't', steps: [{ id: 's1', title: 'x', status: 'completed' }] },
      };
      const r = syncPlanStepOnToolSuccess([noRunning], 'asst-a', success);
      expect(r.changed).toBe(false);
      expect(r.messages[0].plan?.steps[0].status).toBe('completed');
    });

    it('assistantId 不存在且无其他 plan 消息时不崩溃、changed=false', () => {
      const plain: Message = { id: 'asst-a', role: 'assistant', content: '' };
      const r = syncPlanStepOnToolSuccess([plain], 'missing-id', success);
      expect(r.changed).toBe(false);
      expect(r.messages).toHaveLength(1);
    });
  });

  describe('工具展示名透传 (displayName / ADR-0092)', () => {
    it('projectToolResult 在缺失 displayName 时补全，已有时保留原值', () => {
      const base = projectToolCall([createBaseAssistantMessage('a1')], 'a1', {
        id: 'c1',
        name: 'wh_feishu_bot',
        argsSummary: '{}',
      }).messages;
      const filled = projectToolResult(base, 'a1', {
        callId: 'c1',
        name: 'wh_feishu_bot',
        displayName: '飞书群机器人',
        status: 'success',
        summary: '成功',
      }).messages;
      expect(filled[0].toolCalls?.[0].displayName).toBe('飞书群机器人');

      // 已有 displayName 时不被覆盖
      const preserved = projectToolResult(filled, 'a1', {
        callId: 'c1',
        name: 'wh_feishu_bot',
        displayName: '不应覆盖',
        status: 'success',
        summary: '成功',
      }).messages;
      expect(preserved[0].toolCalls?.[0].displayName).toBe('飞书群机器人');
    });
  });

  describe('交付终态与引用最小定位投影（工单 02 / 工单 04）', () => {
    it('projectFinalizeStreamingMessage 支持写入 deliveryState', () => {
      const msg = createBaseAssistantMessage('asst-delivery');
      const finalized = projectFinalizeStreamingMessage(msg, {
        latestText: '部分内容',
        deliveryState: 'incomplete',
      });
      expect(finalized.isStreaming).toBe(false);
      expect(finalized.deliveryState).toBe('incomplete');
    });

    it('projectToolResult 自动剥离 citations 中的原文副本仅保留最小定位字段', () => {
      const base = [createBaseAssistantMessage('asst-cite')];
      const res = projectToolResult(base, 'asst-cite', {
        callId: 'c-kb',
        name: 'knowledge_search',
        status: 'success',
        summary: '命中 1 条',
        citations: {
          1: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-1',
            documentName: '规范.md',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: '第一章',
            snippet: '不得保留的原文片段',
          },
        },
      });
      const anchor = res.messages[0]?.citations?.[1];
      expect(anchor).toEqual({
        knowledgeBaseId: 'kb-1',
        documentId: 'doc-1',
        documentName: '规范.md',
        documentVersion: 1,
        chunkIndex: 0,
        pageNumber: 1,
        headingPath: '第一章',
        locatorStatus: 'verifiable',
      });
      expect(anchor).not.toHaveProperty('snippet');
    });

    it('projectRetrievalResult 合并无原文副本的 citations 并保留既有 deliveryState（工单 17）', () => {
      const base: Message[] = [
        {
          ...createBaseAssistantMessage('asst-ret'),
          isStreaming: false,
          deliveryState: 'complete',
        },
      ];
      const res = projectRetrievalResult(base, 'asst-ret', {
        type: 'retrieval_result',
        scopeMode: 'explicit',
        requestedKnowledgeBaseIds: ['kb-1'],
        actualKnowledgeBases: [{ id: 'kb-1', name: '制度库', source: 'explicit' }],
        overallStatus: 'partial_failed',
        statusLabel: '部分知识库检索失败',
        perKnowledgeBase: [],
        citations: {
          1: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-1',
            documentName: '规范.md',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: '第一章',
            snippet: '不得保留',
          },
        },
        retrievalUsage: {
          embeddingCalls: 1,
          rerankCalls: 0,
          queriedKnowledgeBaseCount: 1,
          durationMs: 40,
          generationBilled: true,
        },
      });
      expect(res.changed).toBe(true);
      expect(res.messages[0]?.deliveryState).toBe('complete');
      expect(res.messages[0]?.citations?.[1]).not.toHaveProperty('snippet');
      expect(res.messages[0]?.retrievalResult?.overallStatus).toBe('partial_failed');
      expect(res.messages[0]?.retrievalUsage?.queriedKnowledgeBaseCount).toBe(1);
    });

    it('projectAppendRetrievalRetry 单列追加补查记录且严格保持原 content、usage、deliveryState 与 retrievalResult 一字不改（工单 19）', () => {
      const originalResult = {
        type: 'retrieval_result' as const,
        turnDiagnosticsId: 'diag-orig-1',
        recordedAt: '2026-12-29T01:00:00.000Z',
        scopeMode: 'explicit' as const,
        requestedKnowledgeBaseIds: ['kb-1', 'kb-2'],
        actualKnowledgeBases: [{ id: 'kb-1', name: '财务库', source: 'explicit' as const }],
        overallStatus: 'partial_failed' as const,
        statusLabel: '部分知识库检索失败',
        perKnowledgeBase: [],
      };
      const originalUsage = {
        inputTokens: 10,
        outputTokens: 20,
        totalTokens: 30,
        estimated: false,
      };
      const base: Message[] = [
        {
          id: 'asst-orig',
          role: 'assistant',
          content: '原回答正文一字不变',
          isStreaming: false,
          deliveryState: 'complete',
          usage: originalUsage,
          retrievalResult: originalResult,
        },
      ];
      const retryRecord = {
        retryId: 'retry-1',
        createdAt: '2026-12-29T01:05:00.000Z',
        retriedKnowledgeBaseIds: ['kb-2'],
        retryMode: 'failed_kbs' as const,
        priorEvidenceStatus: 'valid' as const,
        autoRegenerated: false as const,
        result: {
          type: 'retrieval_result' as const,
          turnDiagnosticsId: 'retry-1',
          recordedAt: '2026-12-29T01:05:00.000Z',
          scopeMode: 'explicit' as const,
          requestedKnowledgeBaseIds: ['kb-2'],
          actualKnowledgeBases: [{ id: 'kb-2', name: '人事库', source: 'explicit' as const }],
          overallStatus: 'ok' as const,
          statusLabel: '已完成检索',
          perKnowledgeBase: [],
          citations: {
            1: {
              knowledgeBaseId: 'kb-2',
              documentId: 'doc-2',
              documentName: '人事制度.md',
              documentVersion: 2,
              chunkIndex: 0,
              pageNumber: 1,
              headingPath: null,
              snippet: '必须剥离的补查快照',
            },
          },
        },
      };

      const res = projectAppendRetrievalRetry(base, 'asst-orig', retryRecord);
      expect(res.changed).toBe(true);
      const updated = res.messages[0]!;
      expect(updated.content).toBe('原回答正文一字不变');
      expect(updated.usage).toBe(originalUsage);
      expect(updated.deliveryState).toBe('complete');
      expect(updated.retrievalResult).toBe(originalResult);
      expect(updated.retrievalRetries).toHaveLength(1);
      expect(updated.retrievalRetries?.[0]?.retryId).toBe('retry-1');
      expect(updated.retrievalRetries?.[0]?.result.citations?.[1]).not.toHaveProperty('snippet');
      expect(updated.retrievalRetries?.[0]?.autoRegenerated).toBe(false);

      // 即使入参错误传入 autoRegenerated=true，投影仍强制置为 false
      const forcedFalse = projectAppendRetrievalRetry(base, 'asst-orig', {
        ...retryRecord,
        retryId: 'retry-2',
        autoRegenerated: true as unknown as false,
      });
      expect(forcedFalse.changed).toBe(true);
      expect(forcedFalse.messages[0]?.retrievalRetries?.[0]?.autoRegenerated).toBe(false);

      // 重复追加相同 retryId 应幂等跳过且 changed 为 false
      const dupRetry = projectAppendRetrievalRetry(res.messages, 'asst-orig', retryRecord);
      expect(dupRetry.changed).toBe(false);
      expect(dupRetry.messages[0]?.retrievalRetries).toHaveLength(1);

      // 未命中目标 assistantId 时 changed 为 false
      expect(
        projectRetrievalResult(base, 'missing-id', originalResult).changed
      ).toBe(false);
      expect(
        projectAppendRetrievalRetry(base, 'missing-id', retryRecord).changed
      ).toBe(false);
    });
  });
});
