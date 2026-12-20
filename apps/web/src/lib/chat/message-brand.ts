import {
  AGENT_DEFAULT_MODEL,
  AGENT_DEFAULT_PROVIDER,
  CHAT_MODEL_CATALOG,
} from '@/lib/constants/chat-models';
import type { Message, ProviderName } from '@/types/chat-message';

export interface MessageBrandInfo {
  provider: ProviderName;
  modelName: string | null;
  displayLabel: string;
  sourceModel: string;
}

export interface ResolveMessageBrandContext {
  agentModeEnabled: boolean;
  currentProvider: ProviderName;
  currentModel?: string;
}

function findCatalogLabel(provider: ProviderName, modelName?: string | null): string | null {
  if (!modelName) return null;
  const matched = CHAT_MODEL_CATALOG.find(
    (item) => item.provider === provider && item.model === modelName
  );
  return matched ? matched.label : null;
}

/**
 * 解析单条助手消息展示用的模型品牌与可读名称：
 * 1. 消息本身已记录产出模型时直接以消息为准，切换会话模型后历史头像不漂移；
 * 2. 历史旧消息缺少 provider 字段时，若处于 Agent 模式，或消息带有 Agent 执行轨迹
 *    且当前仍是初始默认讯飞，对齐为 DeepSeek Flash；
 * 3. 其余场景回退当前会话模型。
 */
export function resolveMessageBrand(
  message: Pick<Message, 'provider' | 'model' | 'plan' | 'runId' | 'approval' | 'toolCalls'>,
  context: ResolveMessageBrandContext
): MessageBrandInfo {
  let provider: ProviderName;
  let modelName: string | null;

  if (message.provider) {
    provider = message.provider;
    modelName = message.model ? message.model : null;
  } else {
    const isAgentMessage = Boolean(
      message.plan ||
        message.runId ||
        message.approval ||
        message.toolCalls?.length
    );
    const shouldAlignAgent =
      context.agentModeEnabled || (isAgentMessage && context.currentProvider === 'xunfei');
    if (shouldAlignAgent) {
      provider = AGENT_DEFAULT_PROVIDER;
      modelName = AGENT_DEFAULT_MODEL;
    } else {
      provider = context.currentProvider;
      modelName = context.currentModel ? context.currentModel : null;
    }
  }

  const displayLabel = findCatalogLabel(provider, modelName) || modelName || 'AI 助手';
  const sourceModel = modelName || provider;

  return {
    provider,
    modelName,
    displayLabel,
    sourceModel,
  };
}
