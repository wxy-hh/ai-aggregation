/**
 * 官方连接器服务层（T7 / ADR-0101）
 *
 * 负责读取用户启用记录、飞书绑定与实时权限核对，并派生对外状态。
 * 响应绝不包含 App Secret、密文或完整 Token。
 */

import { prisma } from '@repo/db';
import {
  FEISHU_DOCS_REQUIRED_SCOPES,
  createFeishuDocsClient,
} from '@/lib/connectors/feishu-docs-client';
import {
  deriveFeishuDocsConnectorStatus,
  type FeishuDocsConnectorStatusView,
  type ScopeCheckResult,
} from './connector-state';
import type { ConnectorProviderKey, EnabledConnectorToolItem } from '@/schemas/connector.schema';

const FEISHU_DOCS_TOOL_META = [
  {
    modelToolName: 'feishu_read_doc',
    displayName: '读取飞书文档',
    description: '读取已授权给应用的飞书云文档或知识库文档正文',
    requiresApproval: false,
  },
  {
    modelToolName: 'feishu_create_doc',
    displayName: '新建飞书云文档',
    description: '新建一篇飞书云文档（所有权归你本人），需审批确认',
    requiresApproval: true,
  },
] as const;

export interface FeishuDocsConnectorDto extends FeishuDocsConnectorStatusView {
  displayName: string;
  scopes: string[];
  tools: Array<{ name: string; displayName: string; requiresApproval: boolean }>;
}

export function listEnabledFeishuDocTools(): EnabledConnectorToolItem[] {
  return FEISHU_DOCS_TOOL_META.map((t) => ({
    provider: 'feishu_docs',
    modelToolName: t.modelToolName,
    displayName: t.displayName,
    description: t.description,
    requiresApproval: t.requiresApproval,
    serverName: '飞书云文档',
  }));
}

async function queryBindingScopes(
  binding: { appId: string; encryptedAppSecret: string } | null
): Promise<ScopeCheckResult> {
  if (!binding) return { kind: 'unavailable' };
  try {
    const { decryptChannelSecret } = await import('@repo/shared/server');
    const appSecret = decryptChannelSecret(binding.encryptedAppSecret);
    return await createFeishuDocsClient({ appId: binding.appId, appSecret }).queryFeishuTenantScopes();
  } catch {
    return { kind: 'unavailable' };
  }
}

export async function getFeishuDocsConnectorDto(
  userId: string,
  options: { checkScopes?: boolean } = {}
): Promise<FeishuDocsConnectorDto> {
  const [connector, binding] = await Promise.all([
    prisma.userConnector.findUnique({
      where: { userId_provider: { userId, provider: 'feishu_docs' } },
    }),
    prisma.userChannelBinding.findUnique({
      where: { userId_channelType: { userId, channelType: 'feishu' } },
    }),
  ]);

  const scopeCheck =
    options.checkScopes !== true
      ? null
      : await queryBindingScopes(binding ? { appId: binding.appId, encryptedAppSecret: binding.encryptedAppSecret } : null);

  const view = deriveFeishuDocsConnectorStatus({
    connector: connector ? { enabled: connector.enabled } : null,
    binding: binding ? { status: binding.status, externalUserId: binding.externalUserId } : null,
    scopeCheck,
  });

  // 启用口径与 runtime-context.ts 挂载条件完全一致：启用行 enabled=true 且飞书绑定 connected 且有本人标识
  const effectiveEnabled =
    connector?.enabled === true &&
    binding?.status === 'connected' &&
    Boolean(binding?.externalUserId);

  const effectiveMessage =
    view.status === 'missing_scopes' && effectiveEnabled
      ? `连接器当前已启用（Agent 可调用），但应用缺少 ${view.missingScopes.length} 项权限，调用可能失败，请尽快补齐。`
      : view.message;

  return {
    ...view,
    message: effectiveMessage,
    enabled: effectiveEnabled,
    displayName: '飞书云文档',
    scopes: [...FEISHU_DOCS_REQUIRED_SCOPES],
    tools: FEISHU_DOCS_TOOL_META.map((t) => ({
      name: t.modelToolName,
      displayName: t.displayName,
      requiresApproval: t.requiresApproval,
    })),
  };
}

/** 供接口路由返回：启用、停用或重新检查 */
export async function applyFeishuDocsConnectorAction(
  userId: string,
  action: 'enable' | 'disable' | 'recheck'
): Promise<{ ok: true; data: FeishuDocsConnectorDto } | { ok: false; status: 400; data: FeishuDocsConnectorDto; error: string }> {
  if (action === 'disable') {
    await prisma.userConnector.upsert({
      where: { userId_provider: { userId, provider: 'feishu_docs' } },
      create: { userId, provider: 'feishu_docs', enabled: false },
      update: { enabled: false },
    });
    const data = await getFeishuDocsConnectorDto(userId);
    return { ok: true, data };
  }

  // enable 与 recheck 显式执行一次远程权限核对；普通 GET 列表不调用飞书
  const dto = await getFeishuDocsConnectorDto(userId, { checkScopes: true });
  if (action === 'recheck') {
    // 重新检查后若运行条件已不满足（解绑/权限缺失），同步关闭启用标记
    if (dto.status !== 'enabled') {
      await prisma.userConnector.updateMany({
        where: { userId, provider: 'feishu_docs', enabled: true },
        data: { enabled: false },
      });
    }
    return { ok: true, data: dto };
  }

  // enable：必须满足所有前置条件
  if (!dto.canEnable) {
    return { ok: false, status: 400, data: dto, error: dto.message };
  }

  await prisma.userConnector.upsert({
    where: { userId_provider: { userId, provider: 'feishu_docs' } },
    create: { userId, provider: 'feishu_docs', enabled: true },
    update: { enabled: true },
  });

  const after = await getFeishuDocsConnectorDto(userId, { checkScopes: false });
  return {
    ok: true,
    data: { ...after, scopeVerified: dto.scopeVerified },
  };
}
