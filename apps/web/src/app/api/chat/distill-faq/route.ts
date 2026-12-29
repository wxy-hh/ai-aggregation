/**
 * 对话消息智能提炼 FAQ API (ADR-0034 / ADR-0107 / 工单 24)
 *
 * 接口契约：
 * POST /api/chat/distill-faq
 * - 输入：{ userQuery, aiResponse, sourceDeliveryState?, evidenceGap?, missingTopics? }
 * - 鉴权：需要登录（未登录 401）
 * - 提炼：调用快速轻量模型生成标准独立问题、权威结论与相似问；
 *   部分有据时强制仅提炼有据部分并同步收窄主问、答案与相似问；
 *   中断回答时禁止脑补缺失后文。
 * - 容灾：施加超时防线；超时或异常平滑降级为原文仅供对照（isFallback: true，fallbackReferenceOnly: true，similarQuestions: []，绝不编造模板相似问）
 */

import { NextRequest } from 'next/server';
import { generateText } from 'ai';
import { createProvider } from '@repo/providers';
import {
  distillFaqDraftRequestSchema,
  distillFaqDraftResponseSchema,
  extractMissingTopics,
  sanitizeNarrowedSimilarQuestions,
  type DistillFaqDraftResponseData,
} from '@/lib/chat/deposit-draft';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';

const BASE_DISTILL_SYSTEM_PROMPT = `你是一个高精度知识库 FAQ 提炼专家。请将用户与 AI 的单轮对话，提炼为知识库的标准问答对与相似问。
提炼要求：
1. question: 将用户的口语化提问转化为独立、自包含的标准业务问题（去除“请问”、“那个”、“你能帮我”等前缀、上下文代词与口语助词）；
2. answer: 提纯 AI 回答的核心事实与权威结论（去除“好的”、“正如上文所述”等前置/后置寒暄客套话，保持客观准确）；
3. similarQuestions: 生成 2~3 个同义扩展问法，涵盖不同表达习惯或近义句式。
请必须以纯 JSON 格式输出，不要包含 markdown 代码块包裹，格式如下：
{
  "question": "标准问题",
  "answer": "提纯后的答案",
  "similarQuestions": ["相似问1", "相似问2"]
}`;

/** 根据消息完整性与缺证状态构造提炼系统提示词 */
function buildDistillSystemPrompt(options: {
  requiresCompletenessConfirmation: boolean;
  requiresScopeNarrowing: boolean;
  missingTopics: string[];
}): string {
  const extraRules: string[] = [];

  if (options.requiresScopeNarrowing) {
    const topicHint =
      options.missingTopics.length > 0
        ? `（缺失或未查到的子主题包括：${options.missingTopics.join('、')}）`
        : '';
    extraRules.push(
      `4. 证据缺口硬约束：当前回答仅部分有据${topicHint}，请仅提炼有据部分，同步收窄 question、answer 与所有 similarQuestions，严禁在标准问或任何相似问中包含未查到或缺失的子主题，也禁止把“未查到”“暂无资料”写成业务结论。`
    );
  }

  if (options.requiresCompletenessConfirmation) {
    extraRules.push(
      '5. 中断回答硬约束：当前回答尚未完成、曾中断或被主动停止，请仅依据已给出的正文进行提纯，禁止脑补缺失后文或自行补全未经证实的步骤与结论。'
    );
  }

  if (extraRules.length === 0) {
    return BASE_DISTILL_SYSTEM_PROMPT;
  }

  return `${BASE_DISTILL_SYSTEM_PROMPT}\n${extraRules.join('\n')}`;
}

/** 构造降级结果：原文仅供对照，严禁编造模板相似问 */
function buildFallbackResult(
  userQuery: string,
  aiResponse: string,
  flags: {
    requiresCompletenessConfirmation: boolean;
    requiresScopeNarrowing: boolean;
  }
): DistillFaqDraftResponseData {
  const cleanQ = userQuery.replace(/^(请问|请教下|想问下|帮我问下|请|问)[，,\s]*/g, '').trim();
  return {
    question: (cleanQ || userQuery).slice(0, 200),
    answer: aiResponse.trim().slice(0, 3000),
    similarQuestions: [],
    isFallback: true,
    fallbackReferenceOnly: true,
    referenceOriginalQuery: userQuery,
    referenceOriginalAnswer: aiResponse,
    requiresCompletenessConfirmation: flags.requiresCompletenessConfirmation,
    requiresScopeNarrowing: flags.requiresScopeNarrowing,
  };
}

export async function POST(req: NextRequest) {
  try {
    await getCurrentUser(req);

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return ApiError.badRequest('无效的 JSON 请求体');
    }

    const parseResult = distillFaqDraftRequestSchema.safeParse(body);
    if (!parseResult.success) {
      const firstError = parseResult.error.errors[0]?.message || '请求参数格式错误';
      return ApiError.badRequest(firstError);
    }

    const { userQuery, aiResponse, sourceDeliveryState, evidenceGap, missingTopics } =
      parseResult.data;

    const requiresCompletenessConfirmation =
      sourceDeliveryState === 'incomplete' ||
      sourceDeliveryState === 'stop_requested' ||
      sourceDeliveryState === 'stopped';

    const derivedTopics =
      missingTopics && missingTopics.length > 0
        ? missingTopics
        : evidenceGap?.partial
          ? extractMissingTopics(evidenceGap.missingSummary, aiResponse)
          : [];

    const requiresScopeNarrowing = Boolean(evidenceGap?.partial) || derivedTopics.length > 0;
    const flags = { requiresCompletenessConfirmation, requiresScopeNarrowing };

    // 施加统一超时限制与模型调用保护 (1.8s 体验 SLA 边界)
    const DISTILL_TIMEOUT_MS = 1800;
    let distillResult: DistillFaqDraftResponseData | null = null;
    let timerId: NodeJS.Timeout | null = null;

    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timerId = setTimeout(() => reject(new Error('LLM_TIMEOUT')), DISTILL_TIMEOUT_MS);
      });

      const systemPrompt = buildDistillSystemPrompt({
        requiresCompletenessConfirmation,
        requiresScopeNarrowing,
        missingTopics: derivedTopics,
      });

      const userPromptParts = [`用户提问：\n${userQuery}`, `AI 回复：\n${aiResponse}`];
      if (evidenceGap?.partial && evidenceGap.missingSummary) {
        userPromptParts.push(`已知缺证范围（请勿写入 FAQ）：\n${evidenceGap.missingSummary}`);
      }
      if (derivedTopics.length > 0) {
        userPromptParts.push(`缺失子主题关键词：\n${derivedTopics.join('、')}`);
      }

      const modelCallPromise = (async () => {
        const aiProvider = createProvider('doubao');
        const model = aiProvider('doubao-seed-evolving');

        const { text } = await generateText({
          model,
          system: systemPrompt,
          prompt: userPromptParts.join('\n\n'),
          temperature: 0.1,
        });

        const cleaned = text.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
        const json = JSON.parse(cleaned);

        const rawSimilar = Array.isArray(json.similarQuestions)
          ? json.similarQuestions.map((q: unknown) => String(q).trim()).filter(Boolean).slice(0, 5)
          : [];

        const narrowed =
          requiresScopeNarrowing && derivedTopics.length > 0
            ? sanitizeNarrowedSimilarQuestions(rawSimilar, derivedTopics)
            : { kept: rawSimilar, removed: [] as string[] };

        return {
          question: String(json.question || userQuery).slice(0, 200),
          answer: String(json.answer || aiResponse).slice(0, 3000),
          similarQuestions: narrowed.kept,
          isFallback: false,
          fallbackReferenceOnly: false,
          requiresCompletenessConfirmation,
          requiresScopeNarrowing,
          ...(narrowed.removed.length > 0
            ? { removedSimilarQuestions: narrowed.removed }
            : {}),
        };
      })();

      distillResult = await Promise.race([modelCallPromise, timeoutPromise]);
    } catch (llmErr) {
      console.warn('[distill-faq] 模型语义提炼异常或超时，平滑降级为原文截取:', llmErr);
      distillResult = buildFallbackResult(userQuery, aiResponse, flags);
    } finally {
      if (timerId) clearTimeout(timerId);
    }

    if (!distillResult) {
      distillResult = buildFallbackResult(userQuery, aiResponse, flags);
    }

    // 校验输出结构合规性
    const validated = distillFaqDraftResponseSchema.parse(distillResult);
    return createSuccessResponse(validated);
  } catch (err: unknown) {
    if (err instanceof AuthError || (err as { name?: string })?.name === 'AuthError') {
      return handleAuthError(err as AuthError);
    }
    console.error('[distill-faq] 接口未捕获异常:', err);
    return ApiError.internalError('提炼 FAQ 异常，请稍后重试');
  }
}
