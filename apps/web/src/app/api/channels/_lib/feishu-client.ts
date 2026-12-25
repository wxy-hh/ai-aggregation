/**
 * 飞书 Open API 客户端封装（凭证校验、个人版租户 21001 拦截与测试卡片投递）
 *
 * 所有 HTTP 请求均通过可选 fetchFn 注入，保证单元测试离线确定性执行。
 */

import {
  FEISHU_PERSONAL_TENANT_ERROR_MESSAGE,
  isFeishuPendingApprovalError,
  isFeishuPersonalTenantError,
} from '@repo/shared';

const FEISHU_API_BASE = 'https://open.feishu.cn/open-apis';

export interface FeishuAppCredentials {
  appId: string;
  appSecret: string;
}

export type VerifyFeishuCredentialsResult =
  | {
      ok: true;
      tenantAccessToken: string;
      botName?: string;
    }
  | {
      ok: false;
      code: number;
      error: string;
      pendingApproval?: boolean;
    };

const FEISHU_PENDING_APPROVAL_MESSAGE =
  '应用已创建但正在等待企业管理员审批放行，审批通过后点击「刷新状态」即可自动激活连接。';

export type SendFeishuCardResult =
  | {
      ok: true;
      messageId: string;
    }
  | {
      ok: false;
      code: number;
      error: string;
    };

export interface FeishuClientDeps {
  fetchFn?: typeof fetch;
}

export type FeishuTenantTokenResult =
  | { ok: true; tenantAccessToken: string }
  | { ok: false; code: number; error: string; pendingApproval?: boolean };

/** 仅获取 tenant_access_token（带个人版 21001 与待审批判定，供连接器与凭证校验共用） */
export async function getFeishuTenantAccessToken(
  credentials: FeishuAppCredentials,
  { fetchFn = fetch }: FeishuClientDeps = {}
): Promise<FeishuTenantTokenResult> {
  try {
    const tokenRes = await fetchFn(
      `${FEISHU_API_BASE}/auth/v3/tenant_access_token/internal`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          app_id: credentials.appId,
          app_secret: credentials.appSecret,
        }),
      }
    );

    const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      tenant_access_token?: string;
    };

    if (isFeishuPersonalTenantError(tokenJson.code)) {
      return { ok: false, code: 21001, pendingApproval: false, error: FEISHU_PERSONAL_TENANT_ERROR_MESSAGE };
    }

    if (!tokenRes.ok || tokenJson.code !== 0 || !tokenJson.tenant_access_token) {
      const code = tokenJson.code ?? tokenRes.status;
      if (isFeishuPendingApprovalError(code, tokenJson.msg)) {
        return {
          ok: false,
          code,
          pendingApproval: true,
          error: FEISHU_PENDING_APPROVAL_MESSAGE,
        };
      }
      return {
        ok: false,
        code,
        pendingApproval: false,
        error: tokenJson.msg || '飞书应用凭证校验失败，请确认 App ID 与 App Secret 是否正确',
      };
    }

    return { ok: true, tenantAccessToken: tokenJson.tenant_access_token };
  } catch (error) {
    return {
      ok: false,
      code: -1,
      error: `连接飞书开放平台失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * 获取 tenant_access_token 并探测机器人身份：
 * 命中个人版租户拦截码 21001 时立即阻断并返回明确中文提示。
 */
export async function verifyFeishuAppCredentials(
  credentials: FeishuAppCredentials,
  { fetchFn = fetch }: FeishuClientDeps = {}
): Promise<VerifyFeishuCredentialsResult> {
  const tokenResult = await getFeishuTenantAccessToken(credentials, { fetchFn });
  if (!tokenResult.ok) return tokenResult;

  try {
    const botRes = await fetchFn(`${FEISHU_API_BASE}/bot/v3/info`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokenResult.tenantAccessToken}`,
      },
    });
    const botJson = (await botRes.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      bot?: { app_name?: string };
    };

    if (isFeishuPersonalTenantError(botJson.code)) {
      return {
        ok: false,
        code: 21001,
        pendingApproval: false,
        error: FEISHU_PERSONAL_TENANT_ERROR_MESSAGE,
      };
    }

    if (!botRes.ok || botJson.code !== 0) {
      const code = botJson.code ?? botRes.status;
      if (isFeishuPendingApprovalError(code, botJson.msg)) {
        return {
          ok: false,
          code,
          pendingApproval: true,
          error: FEISHU_PENDING_APPROVAL_MESSAGE,
        };
      }
      return {
        ok: false,
        code,
        pendingApproval: false,
        error: botJson.msg || '机器人尚未开启「机器人能力」或未发布应用版本',
      };
    }

    return {
      ok: true,
      tenantAccessToken: tokenResult.tenantAccessToken,
      botName: botJson.bot?.app_name,
    };
  } catch (error) {
    return {
      ok: false,
      code: -1,
      error: `连接飞书开放平台失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** 构造 Interactive Card JSON 2.0 连通性测试卡片 */
export function buildFeishuTestCard(sentAtLabel: string): Record<string, unknown> {
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      wide_screen_mode: true,
    },
    header: {
      template: 'green',
      title: {
        tag: 'plain_text',
        content: '✅ 飞书通道连接成功',
      },
    },
    body: {
      elements: [
        {
          tag: 'markdown',
          content: `你的 AI 工作台已成功与当前飞书机器人建立双向通道（验证时间：${sentAtLabel}）。\n\n接下来你可以直接在这里：\n- 转发文章链接、文档或截图存入知识库\n- 发送「帮助」或「知识库」查看快捷指令`,
        },
      ],
    },
  };
}

/** 向指定飞书接收方发送 Interactive Card JSON 2.0 卡片 */
export async function sendFeishuCardMessage(
  params: FeishuAppCredentials & {
    receiveId: string;
    receiveIdType: 'open_id' | 'chat_id';
    card: Record<string, unknown>;
  },
  { fetchFn = fetch }: FeishuClientDeps = {}
): Promise<SendFeishuCardResult> {
  const auth = await verifyFeishuAppCredentials(
    { appId: params.appId, appSecret: params.appSecret },
    { fetchFn }
  );

  if (!auth.ok) {
    return auth;
  }

  try {
    const res = await fetchFn(
      `${FEISHU_API_BASE}/im/v1/messages?receive_id_type=${params.receiveIdType}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.tenantAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          receive_id: params.receiveId,
          msg_type: 'interactive',
          content: JSON.stringify(params.card),
        }),
      }
    );

    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      data?: { message_id?: string };
    };

    if (isFeishuPersonalTenantError(json.code)) {
      return {
        ok: false,
        code: 21001,
        error: FEISHU_PERSONAL_TENANT_ERROR_MESSAGE,
      };
    }

    if (!res.ok || json.code !== 0 || !json.data?.message_id) {
      return {
        ok: false,
        code: json.code ?? res.status,
        error: json.msg || '飞书测试消息发送失败，请检查机器人是否具备发送消息权限',
      };
    }

    return {
      ok: true,
      messageId: json.data.message_id,
    };
  } catch (error) {
    return {
      ok: false,
      code: -1,
      error: `发送飞书测试消息网络异常：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
