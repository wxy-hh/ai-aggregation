/**
 * 消息渠道前端 API 客户端
 */

import type {
  ChannelsOverviewResponse,
  FeishuChannelSummary,
  FeishuQrSessionCreated,
  FeishuQrSessionPollResult,
  ManualFeishuBindingInput,
  UpdateFeishuChannelConfigInput,
} from '@repo/shared';
import { authFetch } from './client';

export class ChannelApiError extends Error {
  statusCode: number;
  code?: string;

  constructor(message: string, statusCode: number, code?: string) {
    super(message);
    this.name = 'ChannelApiError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

async function parseChannelResponse<T>(res: Response, fallbackMsg: string): Promise<T> {
  const json = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    data?: T;
    error?: string;
    message?: string;
    code?: string;
    details?: { code?: string };
  };
  if (!res.ok || json.success === false) {
    throw new ChannelApiError(
      json.error || json.message || fallbackMsg,
      res.status,
      json.code || json.details?.code
    );
  }
  return json.data as T;
}

/** 获取当前用户的消息渠道概览与知识库列表 */
export async function fetchChannelsOverview(): Promise<ChannelsOverviewResponse> {
  const res = await authFetch('/api/channels');
  return parseChannelResponse<ChannelsOverviewResponse>(res, '加载消息渠道配置失败');
}

/** 发起飞书扫码一键建应用会话 */
export async function createFeishuQrSession(): Promise<FeishuQrSessionCreated> {
  const res = await authFetch('/api/channels/feishu/qr-session', {
    method: 'POST',
  });
  return parseChannelResponse<FeishuQrSessionCreated>(res, '获取飞书授权二维码失败');
}

/** 轮询飞书扫码授权会话状态 */
export async function pollFeishuQrSession(sessionId: string): Promise<FeishuQrSessionPollResult> {
  const res = await authFetch(`/api/channels/feishu/qr-session/${encodeURIComponent(sessionId)}`);
  return parseChannelResponse<FeishuQrSessionPollResult>(res, '查询飞书扫码状态失败');
}

/** 手动填写 App ID / Secret 接入飞书 */
export async function bindFeishuManual(
  input: ManualFeishuBindingInput
): Promise<{ feishu: FeishuChannelSummary }> {
  const res = await authFetch('/api/channels/feishu/manual', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseChannelResponse<{ feishu: FeishuChannelSummary }>(res, '接入飞书应用失败');
}

/** 实时更新飞书渠道默认知识库或私聊气泡开关 */
export async function updateFeishuChannelConfig(
  patch: UpdateFeishuChannelConfigInput
): Promise<{ feishu: FeishuChannelSummary }> {
  const res = await authFetch('/api/channels/feishu', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return parseChannelResponse<{ feishu: FeishuChannelSummary }>(res, '保存飞书配置失败');
}

/** 发送飞书测试消息 */
export async function sendFeishuTestMessage(): Promise<{ messageId: string }> {
  const res = await authFetch('/api/channels/feishu/test', {
    method: 'POST',
  });
  return parseChannelResponse<{ messageId: string }>(res, '发送测试消息失败');
}

/** 解绑飞书渠道 */
export async function unbindFeishuChannel(): Promise<{ unbound: boolean }> {
  const res = await authFetch('/api/channels/feishu', {
    method: 'DELETE',
  });
  return parseChannelResponse<{ unbound: boolean }>(res, '解绑飞书渠道失败');
}

export interface ChannelConversationSummaryDto {
  id: string;
  channelType: string;
  externalChatId: string | null;
  chatType: string;
  title: string;
  version: number;
  lastCompletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelConversationDetailDto {
  conversation: ChannelConversationSummaryDto;
  messages: Array<{
    id: string;
    role: string;
    content: string;
    versionNumber: number | null;
    attachments: Array<{ url?: string; prompt?: string; status?: string }>;
    artifacts: unknown[];
    citations: string[];
    createdAt: string;
  }>;
}

/** 获取当前用户最近飞书/渠道会话列表，供 Web `/chat` 侧边栏同步 */
export async function fetchChannelConversations(): Promise<{
  conversations: ChannelConversationSummaryDto[];
}> {
  const res = await authFetch('/api/channel-conversations');
  return parseChannelResponse<{ conversations: ChannelConversationSummaryDto[] }>(
    res,
    '加载飞书会话列表失败'
  );
}

/** 从服务端按需拉取飞书/渠道会话用于导入本地工作台 */
export async function fetchChannelConversation(
  id: string
): Promise<ChannelConversationDetailDto> {
  const res = await authFetch(`/api/channel-conversations/${encodeURIComponent(id)}`);
  return parseChannelResponse<ChannelConversationDetailDto>(res, '加载飞书会话失败');
}

export interface PushMessageToFeishuInput {
  conversationId?: string | null;
  title?: string;
  userPrompt?: string;
  content: string;
  images?: Array<{ url: string; prompt?: string; size?: string }>;
  citations?: string[];
  artifacts?: unknown[];
}

/** 显式将 Web 对话结果推送至用户本人飞书私聊 */
export async function pushMessageToFeishu(
  input: PushMessageToFeishuInput
): Promise<{ conversationId: string; channelMessageId: string; feishuMessageId: string }> {
  const res = await authFetch('/api/channels/feishu/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseChannelResponse<{
    conversationId: string;
    channelMessageId: string;
    feishuMessageId: string;
  }>(res, '推送到飞书失败');
}
