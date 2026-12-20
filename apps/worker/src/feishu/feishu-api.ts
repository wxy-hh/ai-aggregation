/**
 * 飞书 Bot 出站与资源拉取 HTTP 适配器（支持 fetchFn 依赖注入离线测试）
 */

import type { FeishuCardJson } from '@repo/shared';
import type { FeishuBotApi, FeishuMergedSubMessage } from './types';

const FEISHU_OPEN_API_BASE = 'https://open.feishu.cn/open-apis';

export interface CreateFeishuBotApiOptions {
  appId: string;
  appSecret: string;
  fetchFn?: typeof fetch;
}

interface CachedTenantToken {
  token: string;
  expiresAtMs: number;
}

/** 创建带自动 token 续期的飞书 Bot 操作适配器 */
export function createFeishuBotApi(options: CreateFeishuBotApiOptions): FeishuBotApi {
  const fetchFn = options.fetchFn ?? fetch;
  let tokenCache: CachedTenantToken | null = null;

  async function getTenantAccessToken(): Promise<string> {
    if (tokenCache && Date.now() < tokenCache.expiresAtMs) {
      return tokenCache.token;
    }

    const res = await fetchFn(`${FEISHU_OPEN_API_BASE}/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: options.appId,
        app_secret: options.appSecret,
      }),
    });

    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      tenant_access_token?: string;
      expire?: number;
    };

    if (!res.ok || json.code !== 0 || !json.tenant_access_token) {
      throw new Error(json.msg || `获取飞书 tenant_access_token 失败（code=${json.code ?? res.status}）`);
    }

    const ttlMs = Math.max(60, (json.expire ?? 7200) - 300) * 1000;
    tokenCache = {
      token: json.tenant_access_token,
      expiresAtMs: Date.now() + ttlMs,
    };
    return json.tenant_access_token;
  }

  async function callJsonApi<T = Record<string, unknown>>(
    path: string,
    init: { method: string; body?: unknown }
  ): Promise<T> {
    const token = await getTenantAccessToken();
    const res = await fetchFn(`${FEISHU_OPEN_API_BASE}${path}`, {
      method: init.method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });

    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      data?: T;
    };

    if (!res.ok || json.code !== 0) {
      const err = new Error(
        `飞书接口调用失败 ${path}：${json.msg || res.statusText}（code=${json.code ?? res.status}）`
      );
      throw err;
    }

    return (json.data ?? {}) as T;
  }

  return {
    async addReaction(messageId, emojiType = 'EYES') {
      await callJsonApi(`/im/v1/messages/${encodeURIComponent(messageId)}/reactions`, {
        method: 'POST',
        body: { reaction_type: { emoji_type: emojiType } },
      });
    },

    async replyCard(messageId, card) {
      const data = await callJsonApi<{ message_id?: string }>(
        `/im/v1/messages/${encodeURIComponent(messageId)}/reply`,
        {
          method: 'POST',
          body: {
            msg_type: 'interactive',
            content: JSON.stringify(card),
          },
        }
      );
      if (!data.message_id) {
        throw new Error('飞书回复卡片未返回 message_id');
      }
      return { messageId: data.message_id };
    },

    async sendCardToChat(chatId, card) {
      const data = await callJsonApi<{ message_id?: string }>(
        '/im/v1/messages?receive_id_type=chat_id',
        {
          method: 'POST',
          body: {
            receive_id: chatId,
            msg_type: 'interactive',
            content: JSON.stringify(card),
          },
        }
      );
      if (!data.message_id) {
        throw new Error('飞书发送卡片未返回 message_id');
      }
      return { messageId: data.message_id };
    },

    async sendCardToOpenId(openId, card) {
      const data = await callJsonApi<{ message_id?: string }>(
        '/im/v1/messages?receive_id_type=open_id',
        {
          method: 'POST',
          body: {
            receive_id: openId,
            msg_type: 'interactive',
            content: JSON.stringify(card),
          },
        }
      );
      if (!data.message_id) {
        throw new Error('飞书向用户发送卡片未返回 message_id');
      }
      return { messageId: data.message_id };
    },

    async patchCard(messageId, card) {
      await callJsonApi(`/im/v1/messages/${encodeURIComponent(messageId)}`, {
        method: 'PATCH',
        body: {
          content: JSON.stringify(card),
        },
      });
    },

    async sendText(receiveIdType, receiveId, text) {
      const data = await callJsonApi<{ message_id?: string }>(
        `/im/v1/messages?receive_id_type=${encodeURIComponent(receiveIdType)}`,
        {
          method: 'POST',
          body: {
            receive_id: receiveId,
            msg_type: 'text',
            content: JSON.stringify({ text }),
          },
        }
      );
      return { messageId: data.message_id || '' };
    },

    async replyText(messageId, text) {
      const data = await callJsonApi<{ message_id?: string }>(
        `/im/v1/messages/${encodeURIComponent(messageId)}/reply`,
        {
          method: 'POST',
          body: {
            msg_type: 'text',
            content: JSON.stringify({ text }),
          },
        }
      );
      return { messageId: data.message_id || '' };
    },

    async sendImage(receiveIdType, receiveId, imageKey) {
      const data = await callJsonApi<{ message_id?: string }>(
        `/im/v1/messages?receive_id_type=${encodeURIComponent(receiveIdType)}`,
        {
          method: 'POST',
          body: {
            receive_id: receiveId,
            msg_type: 'image',
            content: JSON.stringify({ image_key: imageKey }),
          },
        }
      );
      return { messageId: data.message_id || '' };
    },

    async downloadMessageResource(messageId, fileKey, type) {
      const token = await getTenantAccessToken();
      const url = `${FEISHU_OPEN_API_BASE}/im/v1/messages/${encodeURIComponent(
        messageId
      )}/resources/${encodeURIComponent(fileKey)}?type=${encodeURIComponent(type)}`;
      const res = await fetchFn(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        throw new Error(`下载飞书消息资源失败（HTTP ${res.status}）`);
      }
      const arrayBuf = await res.arrayBuffer();
      return {
        buffer: Buffer.from(arrayBuf),
        contentType: res.headers.get('content-type') || undefined,
      };
    },

    async uploadImage(buffer, fileName = 'generated.png', contentType = 'image/png') {
      const token = await getTenantAccessToken();
      const formData = new FormData();
      formData.append('image_type', 'message');
      const blob = new Blob([new Uint8Array(buffer)], { type: contentType });
      formData.append('image', blob, fileName);

      const res = await fetchFn(`${FEISHU_OPEN_API_BASE}/im/v1/images`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      const json = (await res.json().catch(() => ({}))) as {
        code?: number;
        msg?: string;
        data?: { image_key?: string };
      };
      if (!res.ok || json.code !== 0 || !json.data?.image_key) {
        throw new Error(json.msg || `上传图片到飞书失败（code=${json.code ?? res.status}）`);
      }
      return json.data.image_key;
    },

    async getMergeForwardChildren(messageId) {
      const data = await callJsonApi<{
        items?: Array<{
          message_id?: string;
          msg_type?: string;
          create_time?: string;
          sender?: { id?: string; sender_type?: string };
          body?: { content?: string };
        }>;
      }>(`/im/v1/messages/${encodeURIComponent(messageId)}`, { method: 'GET' });

      const items = data.items ?? [];
      return items
        .filter((item) => item.message_id !== messageId)
        .map((item) => ({
          id: item.message_id || '',
          senderName: item.sender?.id || undefined,
          msgType: item.msg_type || 'text',
          content: item.body?.content || '',
          createTime: item.create_time,
        }));
    },
  };
}
