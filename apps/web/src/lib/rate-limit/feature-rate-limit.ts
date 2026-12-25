import type { NextRequest } from 'next/server';
import { enforceRateLimit, type RateLimitRuleConfig } from '@/lib/rate-limit/enforce';

/**
 * 业务功能接口限流阈值表（与认证限流彻底解耦）。
 */
export const FEATURE_RATE_LIMITS = {
  /** 用户自定义 Webhook 工具 CRUD 限流（每用户每分钟 30 次） */
  agentToolsCrud: { prefix: 'agent-tools:crud', window: 60, limit: 30 },
  /** Webhook 工具握手级连通性测试限流（每用户每分钟 10 次） */
  agentToolsTest: { prefix: 'agent-tools:test', window: 60, limit: 10 },
  /** MCP 服务器配置 CRUD 限流（每用户每分钟 30 次；ADR-0064） */
  mcpServersCrud: { prefix: 'mcp-servers:crud', window: 60, limit: 30 },
  /** MCP 单工具受控试运行限流（每用户每分钟 10 次；零落库独立配额） */
  mcpServersTest: { prefix: 'mcp-servers:test', window: 60, limit: 10 },
  /** Artifact 一键直发限流（每用户每分钟 20 次；ADR-0100 决策 5） */
  artifactsDispatch: { prefix: 'artifacts:dispatch', window: 60, limit: 20 },
  /** 官方连接器读取与启停限流（每用户每分钟 30 次；ADR-0101） */
  connectorsManage: { prefix: 'connectors:manage', window: 60, limit: 30 },
  /** 前端产品埋点事件上报限流（每用户每分钟 60 次；ADR-0013） */
  productEvents: { prefix: 'events:track', window: 60, limit: 60 },
} as const satisfies Record<string, RateLimitRuleConfig>;

/**
 * 执行业务功能接口限流检查（按 userId 或回退客户端 IP）。
 */
export async function enforceFeatureRateLimit(
  req: NextRequest,
  config: RateLimitRuleConfig,
  keyOverride?: string
): Promise<Response | null> {
  return enforceRateLimit(req, config, {
    keyOverride,
    failureMode: 'closed',
    logLabel: 'feature-rate-limit',
  });
}
