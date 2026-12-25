/**
 * Webhook 工具配置期带参试运行路由（T2 / ADR-0100 决策 2）
 *
 * 接口契约：
 * - POST /api/agent-tools/dry-run：使用未保存草稿或已保存工具（传 toolId）发起一次性带参真实出站验证
 * - 鉴权要求：必须登录（401）；传 toolId 时校验归属权（不存在或越权返回 404）
 * - 限流控制：独立走 FEATURE_RATE_LIMITS.agentToolsTest（每用户每分钟 10 次，fail-closed 429）
 * - 同 Origin 密文复用守卫：编辑已有工具且未提供新明文/未显式清除时，若草稿 URL 与已保存工具不同 Origin，
 *   拒绝复用旧密文并返回 400（CREDENTIAL_ORIGIN_MISMATCH），阻断改域名试跑泄密风险
 * - 纪律：绝不写入 WebhookToolCall 审计表，绝不修改数据库工具配置
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@repo/db';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { FEATURE_RATE_LIMITS, enforceFeatureRateLimit } from '@/lib/rate-limit/feature-rate-limit';
import { dryRunAgentToolSchema } from '@/schemas/agent-tool.schema';
import { dryRunWebhookTool } from '@/lib/webhook/executor';

/** 判断两个 URL 是否完全同源（protocol + hostname + port） */
function isSameOrigin(draftUrl: string, savedUrl: string): boolean {
  try {
    return new URL(draftUrl).origin === new URL(savedUrl).origin;
  } catch {
    return false; // qa-mutate-ignore: 入参已过 webhookUrlSchema 校验，catch 仅作不可达防御兜底
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);

    // 用户级限流（fail-closed：限流设施故障拒绝访问）
    const limited = await enforceFeatureRateLimit(req, FEATURE_RATE_LIMITS.agentToolsTest, user.id);
    if (limited) {
      return limited;
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return ApiError.badRequest('请求体格式不正确');
    }

    const parsed = dryRunAgentToolSchema.safeParse(body);
    if (!parsed.success) {
      return ApiError.badRequest('请求参数错误', 'INVALID_REQUEST', {
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const draft = parsed.data;
    const rawAuthName = draft.authHeaderName;
    const isClearingAuthName =
      rawAuthName !== undefined && (rawAuthName === null || rawAuthName.trim() === '');
    const draftAuthValueTrimmed =
      typeof draft.authHeaderValue === 'string' ? draft.authHeaderValue.trim() : '';
    const hasPlainAuthValue = draftAuthValueTrimmed !== '';
    const draftSigningSecretTrimmed =
      typeof draft.signingSecret === 'string' ? draft.signingSecret.trim() : '';
    const hasPlainSigningSecret = draftSigningSecretTrimmed !== '';

    let effectiveAuthHeaderName: string | null = rawAuthName?.trim() || null;
    let authHeaderValuePlain: string | null = hasPlainAuthValue ? draft.authHeaderValue ?? null : null;
    let authHeaderValueEnc: string | null = null;
    let signingSecretPlain: string | null = hasPlainSigningSecret ? draftSigningSecretTrimmed : null;
    let signingSecretEnc: string | null = null;

    if (draft.toolId) {
      // 校验工具存在性与归属权：不存在或越权访问他人工具一律返回 404
      const savedTool = await prisma.userWebhookTool.findUnique({
        where: { id: draft.toolId },
      });
      if (!savedTool || savedTool.userId !== user.id) {
        return ApiError.notFound('工具不存在');
      }

      // 鉴权头名称合并语义与 PATCH /api/agent-tools/[id] 对齐
      effectiveAuthHeaderName =
        rawAuthName !== undefined
          ? rawAuthName?.trim() || null
          : savedTool.authHeaderName?.trim() || null;

      if (hasPlainAuthValue && !effectiveAuthHeaderName) {
        return ApiError.badRequest('设置鉴权密钥前请先填写鉴权头名称', 'INVALID_REQUEST', {
          errors: { authHeaderName: ['设置鉴权密钥前请先填写鉴权头名称'] },
        });
      }

      // 判断本次是否需要复用已存鉴权密文（显式清空名称或传空串/null/新明文均不复用）
      const willReuseAuthEnc =
        !isClearingAuthName &&
        effectiveAuthHeaderName !== null &&
        draft.authHeaderValue === undefined &&
        Boolean(savedTool.authHeaderValueEnc);

      // 判断本次是否需要复用已存加签密文
      const willReuseSigningEnc =
        draft.method === 'POST' &&
        draft.signingMode !== 'none' &&
        draft.signingSecret === undefined &&
        Boolean(savedTool.signingSecretEnc);

      // 同 Origin 密文复用守卫（ADR-0100 决策 2）：跨域名试跑禁止自动携带库中旧凭证
      if ((willReuseAuthEnc || willReuseSigningEnc) && !isSameOrigin(draft.url, savedTool.url)) {
        return NextResponse.json(
          {
            success: false as const,
            error:
              '草稿地址与已保存工具不同源，出于安全策略拒绝复用旧凭证，请重新填写或显式清除后再试',
            errorCode: 'CREDENTIAL_ORIGIN_MISMATCH',
            details: {
              errors: {
                url: ['草稿地址域名与已保存工具不一致，拒绝复用旧凭证'],
              },
            },
          },
          { status: 400 }
        );
      }

      if (willReuseAuthEnc) {
        authHeaderValueEnc = savedTool.authHeaderValueEnc;
      }
      if (willReuseSigningEnc) {
        signingSecretEnc = savedTool.signingSecretEnc;
      }
    }

    // 合并后启用平台加签却无任何可用密钥时返回 400
    if (
      draft.method === 'POST' &&
      draft.signingMode !== 'none' &&
      !signingSecretPlain &&
      !signingSecretEnc
    ) {
      return ApiError.badRequest('启用平台加签时必须填写加签密钥', 'INVALID_REQUEST', {
        errors: { signingSecret: ['启用平台加签时必须填写加签密钥'] },
      });
    }

    const result = await dryRunWebhookTool(
      {
        url: draft.url,
        method: draft.method,
        authHeaderName: effectiveAuthHeaderName,
        authHeaderValuePlain,
        authHeaderValueEnc,
        bodyTemplate: draft.method === 'POST' ? draft.bodyTemplate ?? null : null,
        signingMode: draft.method === 'POST' ? draft.signingMode : 'none',
        signingSecretPlain,
        signingSecretEnc,
        requiredKeyword: draft.requiredKeyword ?? null,
      },
      draft.sampleArgs,
      { userId: user.id }
    );

    return createSuccessResponse(result);
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[agent-tools/dry-run] 带参试运行失败:', error);
    return ApiError.internalError('试运行失败，请稍后重试');
  }
}
