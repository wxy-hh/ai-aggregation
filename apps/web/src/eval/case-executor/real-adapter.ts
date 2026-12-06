/**
 * 真实 Case Executor 适配器（工单 04，ADR-0067）：
 * 在 web 评测侧复用与线上同一 runAgent 与既有 collectChatEvents，
 * 把生产 SSE 事件投影为裁决轨迹，并从 onFinish 完成回调提取真实用量与耗时。
 *
 * 边界：编排级真实执行（OrchestrationLevelExecution），绕过 HTTP 入口、认证与配额结算；
 * 受控评测身份 + 显式空工具集合，不挂载私有 Webhook / MCP 工具，不自动审批，不放宽安全守卫；
 * 本轮不写任何评测数据库表。真实模型冒烟为人工可选验证，自动化用例只走受控流/完成回调。
 */
import type { ChatStreamEvent } from '@repo/shared';
import type { CaseExecutor, CaseExecution } from '../../../../../packages/shared/src/eval/case-executor';
import type { BenchmarkCase } from '../../../../../packages/shared/src/eval/types';
import {
  baselineAblationConfig,
  type AblationConfigSnapshot,
  type AblationVariable,
} from '../../../../../packages/shared/src/eval/ablation-contract';
import {
  projectChatEventsToTrace,
  type ProjectableChatEvent,
} from '../../../../../packages/shared/src/eval/fact-normalization';
import {
  extractFinishFacts,
  REAL_ADAPTER_CAPABILITIES,
} from '../../../../../packages/shared/src/eval/real-adapter-facts';
import { createToolRegistry } from '@/lib/agent/registry';
import { runAgent } from '../../app/api/chat/_lib/agent/agent-runner';
import { createAgentRuntimeScope } from '../../app/api/chat/_lib/agent/runtime-scope';
import { collectChatEvents } from '../artifact-patch/runner';
import {
  AGENT_MAX_STEPS,
  AGENT_MODEL,
  AGENT_PROVIDER,
  AGENT_STEP_OUTPUT_LIMIT,
  AGENT_SUMMARY_OUTPUT_LIMIT,
} from '../../app/api/chat/_lib/agent/agent-config';
import type { StreamCompletionFact } from '../../app/api/chat/_lib/types';

/** 受控评测身份：不复用任何真实用户身份 */
const CONTROLLED_EVAL_USER_ID = 'eval-case-executor-controlled';

/** 单次真实调用的墙钟超时，与线上整请求运行预算一致 */
const REAL_RUN_TIMEOUT_MS = 240_000;

/** 把生产 SSE 事件转换为可投影的结构化子集（字段形状归一层，不复制解析逻辑） */
function toProjectable(events: ChatStreamEvent[]): ProjectableChatEvent[] {
  return events.map((e) => {
    if (e.type === 'plan_created') {
      return {
        type: 'plan_created',
        plan: {
          id: e.plan.id,
          title: e.plan.title,
          checkpoints: e.plan.steps.map((s) => ({
            id: s.id,
            title: s.title,
            status: s.status as 'pending' | 'in_progress' | 'completed' | 'failed',
          })),
        },
      };
    }
    if (e.type === 'plan_step_update') {
      // 生产阶段更新事件必须进入折叠，否则规划题永远停在初始 pending（P-W1 / S-H5）
      return { type: 'plan_step_update', stepId: e.stepId, status: e.status };
    }
    if (e.type === 'tool_call') {
      return { type: 'tool_call', call: e.call };
    }
    if (e.type === 'tool_result') {
      return { type: 'tool_result', callId: e.callId, name: e.name, status: e.status, summary: e.summary };
    }
    if (e.type === 'tool_approval_request') {
      return { type: 'tool_approval_request', approval: e.approval };
    }
    if (e.type === 'text-delta') {
      return { type: 'text-delta', text: e.text };
    }
    // done / agent_note / warning / error / artifact_* / plan_step_update 等一律不投影为裁决事实
    return { type: e.type };
  });
}

/**
 * 真实适配器声明的消融变量可达性（ADR-0071 决策 3）。
 * 可达性由适配器声明：它是唯一知道当前执行环境下哪些开关真正参与执行的一方。
 * - enablePlanning：前置规划节点独立于工具执行，真实可达且效应可判。
 * - disableRerank：精排只挂在 knowledge_search 工具链上，而本适配器挂空工具注册表，
 *   检索与精排根本不参与执行，开关没有生效路径。
 * - disableEvaluator：质检进入条件要求「尚未交付最终答案」且「存在工具调用或计划」，
 *   空工具集下首轮即交付答案，质检条件恒不成立，开关没有生效路径。
 */
const REAL_ADAPTER_VARIABLE_REACHABILITY = {
  supportedVariables: new Set<AblationVariable>(['enablePlanning']),
  unsupportedReasons: {
    disableRerank: '未挂载 knowledge_search，精排不参与执行，开关无生效路径',
    disableEvaluator: '空工具集下首轮即交付答案，质检进入条件恒不成立，开关无生效路径',
  } as Partial<Record<AblationVariable, string>>,
};

/** 构造真实执行适配器；声明的能力集合来自生产 SSE 的真实观测面 */
export function createRealAgentAdapter(config?: AblationConfigSnapshot): CaseExecutor {
  // 配置固定在实例闭包内：同一实例的全部用例共享同一组开关，避免逐题漂移
  const appliedConfig: AblationConfigSnapshot = config
    ? { ...config }
    : baselineAblationConfig();

  return {
    kind: 'real',
    provenance: 'real-execution',
    declaredCapabilities: REAL_ADAPTER_CAPABILITIES,
    variableReachability: REAL_ADAPTER_VARIABLE_REACHABILITY,
    async executeCase(testCase: BenchmarkCase): Promise<CaseExecution> {
      const controller = new AbortController();
      let localTimedOut = false;
      const timer = setTimeout(() => { localTimedOut = true; controller.abort(); }, REAL_RUN_TIMEOUT_MS);
      // 完成事实经持有器回传：直接用 let 变量会被 TypeScript 按闭包外赋值收窄为 null
      const finishHolder: { value: StreamCompletionFact | null } = { value: null };

      try {
        const stream = runAgent({
          userId: CONTROLLED_EVAL_USER_ID,
          provider: AGENT_PROVIDER,
          model: AGENT_MODEL,
          messages: [{ role: 'user', content: testCase.prompt }],
          stepOutputLimit: AGENT_STEP_OUTPUT_LIMIT,
          summaryOutputLimit: AGENT_SUMMARY_OUTPUT_LIMIT,
          maxSteps: AGENT_MAX_STEPS,
          signal: controller.signal,
          errorId: `eval-case-${testCase.id}`,
          // 显式空工具集合：不挂载任何私有 Webhook / MCP 工具，不自动审批、不放宽守卫
          // 运行时替身同样走 scope 形状（ADR-0073）：入口交接所有权，无 dispose 即天然无连接可释放
          runtime: createAgentRuntimeScope({
            registry: createToolRegistry([]),
            finishMetadata: () => ({ webhookCalls: 0 }),
          }),
          // 开关透传到编排器；不可达变量不在本适配器的支持集合内，故不映射
          enablePlanning: appliedConfig.enablePlanning,
          onFinish: async (f) => {
            finishHolder.value = f;
            return { type: 'stream_end', outcome: f.outcome };
          },
        });

        const events = await collectChatEvents(stream);
        const traceEvents = projectChatEventsToTrace(toProjectable(events));
        const finish = finishHolder.value;
        const facts = extractFinishFacts({
          ...(finish ?? {}),
          localTimedOut,
        });

        return {
          traceEvents,
          // 真实观测缺口由能力矩阵在编排层判定；此处只记录本次流里确实缺失的事实类型
          missingFacts: [],
          // facts 已含 extractFinishFacts 透出的 evaluatorExecuted（生产未上报时不产出该字段）；
          // 此处不重复写入，避免产出值为 undefined 的键
          ...facts,
          // 开关注入探针：执行端实际收到的配置，供断言「透传了」
          appliedConfig: { ...appliedConfig },
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
