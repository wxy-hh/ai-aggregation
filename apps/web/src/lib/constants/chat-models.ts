/**
 * 共享模型目录（从 app/chat/page.tsx 抽出，供单聊与比较模式共同使用）
 *
 * 讯飞星火与豆包各自的 lite / pro / max 等变体都算作一个可独立对比的模型。
 */

import type { ModelCatalogItem } from '@/types/comparison';

// 并行对比允许的最少 / 最多模型数
export const MIN_COMPARE_MODELS = 2;
export const MAX_COMPARE_MODELS = 4;

// Agent 模式默认托管模型常量（与服务端 agent-config 保持一致）
export const AGENT_DEFAULT_PROVIDER = 'deepseek' as const;
export const AGENT_DEFAULT_MODEL = 'deepseek-flash' as const;

// 全部可选模型变体：讯飞星火 3 个 + 豆包 2 个
// supportsReasoning：豆包两项为推理模型（产出 reasoning-delta），讯飞三项缺省（无推理流）
export const CHAT_MODEL_CATALOG: ModelCatalogItem[] = [
  { provider: 'xunfei', providerLabel: '讯飞星火', model: 'lite', label: 'Spark Lite（免费）' },
  { provider: 'xunfei', providerLabel: '讯飞星火', model: 'generalv3.5', label: 'Spark Max' },
  { provider: 'xunfei', providerLabel: '讯飞星火', model: '4.0Ultra', label: 'Spark 4.0 Ultra' },
  {
    provider: 'doubao',
    providerLabel: '豆包',
    model: 'doubao-seed-evolving',
    label: 'Doubao Evolving（最新模型）',
    supportsReasoning: true,
  },
  {
    provider: 'doubao',
    providerLabel: '豆包',
    model: 'doubao-seed-2-0-pro-260215',
    label: 'Doubao Pro（专业级）',
    supportsReasoning: true,
  },
  {
    provider: 'deepseek',
    providerLabel: 'DeepSeek',
    model: 'deepseek-flash',
    label: 'DeepSeek Flash',
    supportsReasoning: true,
  },
];

// 默认比较组合：讯飞 lite + 豆包 lite（modelKey 形式）
export const DEFAULT_COMPARE_MODEL_KEYS = ['xunfei:lite', 'doubao:doubao-seed-evolving'];
