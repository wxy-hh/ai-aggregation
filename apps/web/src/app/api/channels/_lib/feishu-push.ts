/**
 * Web 端显式「推到飞书」与「完成后飞书通知我」后端投递服务 (PRD-06 / ADR-0093)
 */

import { randomUUID } from 'node:crypto';
import {
  appendChannelConversationTurn,
  getUserChannelBinding,
  prisma,
  updateUserChannelBindingConfig,
  upsertChannelSessionAnchor,
  type ChannelDbClient,
  type Prisma,
} from '@repo/db';
import {
  buildFeishuChatSuccessCard,
  FEISHU_AUTO_PLAIN_BUBBLE_MAX_CHARS,
  formatFeishuPlainCopyText,
  type FeishuCardImageItem,
  type FeishuImageMeta,
} from '@repo/shared';
import {
  decryptChannelSecret,
  guardedFetch,
  validateUrlLiteral,
} from '@repo/shared/server';
import { sendFeishuCardMessage, verifyFeishuAppCredentials } from './feishu-client';

export interface PushWebMessageToFeishuInput {
  userId: string;
  conversationId?: string | null;
  title?: string;
  userPrompt?: string;
  content: string;
  images?: Array<{ url: string; prompt?: string; size?: string }>;
  citations?: string[];
  artifacts?: unknown[];
}

export type DownloadPushImageFn = (
  url: string
) => Promise<{ buffer: Uint8Array; contentType?: string } | null>;

export interface PushWebMessageDeps {
  db?: ChannelDbClient;
  fetchFn?: typeof fetch;
  downloadImageFn?: DownloadPushImageFn;
  decryptSecretFn?: (encrypted: string) => string;
  publicBaseUrl?: string | null;
}

export type PushWebMessageResult =
  | {
      ok: true;
      conversationId: string;
      channelMessageId: string;
      feishuMessageId: string;
    }
  | {
      ok: false;
      code: 'FEISHU_NOT_BOUND' | 'FEISHU_OPEN_ID_MISSING' | 'FEISHU_SEND_FAILED';
      error: string;
    };

const FEISHU_OPEN_API_BASE = 'https://open.feishu.cn/open-apis';

/** 默认远程图片下载器：强制走 SSRF 防护客户端 guardedFetch */
export async function defaultDownloadImage(
  url: string
): Promise<{ buffer: Uint8Array; contentType?: string } | null> {
  const res = await guardedFetch(url);
  if (res.status < 200 || res.status >= 300) return null;
  return {
    buffer: new Uint8Array(res.buffer),
    contentType: res.contentType || 'image/png',
  };
}

/** 尝试校验证明非内网后下载远程生图并上传至飞书换取 image_key */
export async function uploadRemoteImageToFeishu(
  url: string,
  tenantAccessToken: string,
  fetchFn: typeof fetch,
  downloadImageFn: DownloadPushImageFn
): Promise<string | null> {
  const guard = validateUrlLiteral(url);
  if (!guard.ok) {
    return null;
  }

  try {
    const downloaded = await downloadImageFn(guard.url.toString());
    if (!downloaded) return null;
    const formData = new FormData();
    formData.append('image_type', 'message');
    formData.append(
      'image',
      new Blob([new Uint8Array(downloaded.buffer)], {
        type: downloaded.contentType || 'image/png',
      }),
      'web-push.png'
    );
    const uploadRes = await fetchFn(`${FEISHU_OPEN_API_BASE}/im/v1/images`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenantAccessToken}` },
      body: formData,
    });
    const json = (await uploadRes.json().catch(() => ({}))) as {
      code?: number;
      data?: { image_key?: string };
    };
    return json.code === 0 && json.data?.image_key ? json.data.image_key : null;
  } catch {
    return null;
  }
}

/** 将 Web 端精修/生成成果显式推回用户本人飞书私聊并更新锚点 */
export async function pushWebMessageToFeishu(
  input: PushWebMessageToFeishuInput,
  {
    db = prisma,
    fetchFn = fetch,
    downloadImageFn = defaultDownloadImage,
    decryptSecretFn = decryptChannelSecret,
    publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL,
  }: PushWebMessageDeps = {}
): Promise<PushWebMessageResult> {
  const decryptFn = decryptSecretFn;

  const binding = await getUserChannelBinding(input.userId, 'feishu', db);
  if (!binding || binding.status !== 'connected') {
    return {
      ok: false,
      code: 'FEISHU_NOT_BOUND',
      error: '尚未绑定或连接飞书机器人，请先完成扫码绑定',
    };
  }

  if (!binding.externalUserId) {
    return {
      ok: false,
      code: 'FEISHU_OPEN_ID_MISSING',
      error: '当前绑定缺少你的飞书 Open ID，请前往「消息渠道」补充或在飞书发「帮助」激活',
    };
  }

  const appSecret = decryptFn(binding.encryptedAppSecret);
  const auth = await verifyFeishuAppCredentials(
    { appId: binding.appId, appSecret },
    { fetchFn }
  );
  if (!auth.ok) {
    return {
      ok: false,
      code: 'FEISHU_SEND_FAILED',
      error: auth.error,
    };
  }

  const imageMetas: FeishuImageMeta[] = [];
  const cardImages: FeishuCardImageItem[] = [];
  const rawImages = (input.images ?? []).slice(0, 3);
  for (let i = 0; i < rawImages.length; i++) {
    const img = rawImages[i]!;
    const feishuImgKey = await uploadRemoteImageToFeishu(
      img.url,
      auth.tenantAccessToken,
      fetchFn,
      downloadImageFn
    );
    imageMetas.push({
      index: i + 1,
      prompt: img.prompt || '',
      size: img.size || '1024x1024',
      status: 'succeeded',
      url: img.url,
      ...(feishuImgKey ? { feishuImgKey } : {}),
      retryCount: 0,
    });
    if (feishuImgKey) {
      cardImages.push({ feishuImgKey });
    }
  }

  // 先只读预判目标会话 ID 与版本号构造卡片；确认飞书投递成功后再落库，避免失败产生脏会话与虚增版本号
  const candidateDb = db as {
    channelConversation?: { findFirst?: (args: unknown) => Promise<{ id: string } | null> };
    channelMessage?: { count?: (args: unknown) => Promise<number> };
  };
  let targetConversationId = input.conversationId?.startsWith('conv-')
    ? input.conversationId
    : `conv-${randomUUID()}`;
  let previewVersionNumber = 1;

  if (
    input.conversationId?.startsWith('conv-') &&
    typeof candidateDb.channelConversation?.findFirst === 'function'
  ) {
    const existingConv = await candidateDb.channelConversation.findFirst({
      where: { id: input.conversationId, userId: input.userId },
      select: { id: true },
    });
    if (existingConv) {
      targetConversationId = existingConv.id;
      if (typeof candidateDb.channelMessage?.count === 'function') {
        const assistantCount = await candidateDb.channelMessage.count({
          where: { conversationId: existingConv.id, role: 'assistant' },
        });
        previewVersionNumber = assistantCount + 1;
      }
    }
  }

  const shortTitle =
    (input.title || input.content.replace(/\s+/g, ' ').trim()).slice(0, 18) || 'Web 工作台精修结果';

  const card = buildFeishuChatSuccessCard({
    shortTitle,
    copyText: input.content,
    images: cardImages,
    citations: input.citations,
    conversationId: targetConversationId,
    versionLabel: previewVersionNumber > 1 ? `v${previewVersionNumber}` : undefined,
    publicBaseUrl,
  });

  const sent = await sendFeishuCardMessage(
    {
      appId: binding.appId,
      appSecret,
      receiveId: binding.externalUserId,
      receiveIdType: 'open_id',
      card: card as unknown as Record<string, unknown>,
    },
    { fetchFn }
  );

  if (!sent.ok) {
    return {
      ok: false,
      code: 'FEISHU_SEND_FAILED',
      error: sent.error,
    };
  }

  const saved = await appendChannelConversationTurn(
    {
      userId: input.userId,
      channelType: 'feishu',
      conversationId: targetConversationId,
      externalChatId: binding.externalUserId,
      chatType: 'p2p',
      title: input.title || 'Web 工作台推送结果',
      userContent: input.userPrompt,
      assistantContent: input.content,
      assistantAttachments: imageMetas as unknown as Prisma.InputJsonValue,
      assistantArtifacts: (input.artifacts ?? []) as unknown as Prisma.InputJsonValue,
      assistantCitations: (input.citations ?? []) as unknown as Prisma.InputJsonValue,
    },
    db
  );

  await upsertChannelSessionAnchor(
    {
      userId: input.userId,
      channelType: 'feishu',
      externalMessageId: sent.messageId,
      externalChatId: binding.externalUserId,
      anchorType: 'chat_result',
      conversationId: saved.conversation.id,
      channelMessageId: saved.assistantMessage.id,
      payloadMeta: {
        shortTitle,
        copyText: input.content,
        citations: input.citations ?? [],
        generatedImages: imageMetas,
        versionNumber: saved.versionNumber,
      } as unknown as Prisma.InputJsonValue,
    },
    db
  );

  const pushCharCount = input.content.replace(/\s+/g, '').length;
  if (binding.p2pPlainTextBubble && pushCharCount <= FEISHU_AUTO_PLAIN_BUBBLE_MAX_CHARS) {
    const cleanText = formatFeishuPlainCopyText(input.content);
    if (cleanText) {
      await fetchFn(`${FEISHU_OPEN_API_BASE}/im/v1/messages?receive_id_type=open_id`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.tenantAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          receive_id: binding.externalUserId,
          msg_type: 'text',
          content: JSON.stringify({ text: cleanText }),
        }),
      }).catch(() => undefined);
    }
  }

  await updateUserChannelBindingConfig(
    input.userId,
    'feishu',
    { lastSyncAt: new Date() },
    db
  ).catch(() => undefined);

  return {
    ok: true,
    conversationId: saved.conversation.id,
    channelMessageId: saved.assistantMessage.id,
    feishuMessageId: sent.messageId,
  };
}
