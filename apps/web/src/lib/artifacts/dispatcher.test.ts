import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  toolFindUnique: vi.fn(),
  executeWebhookTool: vi.fn(),
  connectorFindUnique: vi.fn(),
  bindingFindUnique: vi.fn(),
  auditCreate: vi.fn(async () => ({})),
  decryptChannelSecret: vi.fn(() => 'decrypted-secret'),
  createDocFromMarkdown: vi.fn(),
}));

vi.mock('@repo/db', () => ({
  prisma: {
    userWebhookTool: { findUnique: mocks.toolFindUnique },
    userConnector: { findUnique: mocks.connectorFindUnique },
    userChannelBinding: { findUnique: mocks.bindingFindUnique },
    connectorAuditRecord: { create: mocks.auditCreate },
  },
}));

vi.mock('@repo/shared/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared/server')>();
  return { ...actual, decryptChannelSecret: mocks.decryptChannelSecret };
});

vi.mock('@/lib/connectors/feishu-docs-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/connectors/feishu-docs-client')>();
  return {
    ...actual,
    createFeishuDocsClient: () => ({
      createDocFromMarkdown: mocks.createDocFromMarkdown,
      readDocMarkdown: vi.fn(),
      queryFeishuTenantScopes: vi.fn(),
    }),
  };
});

vi.mock('@/lib/webhook/executor', () => ({
  executeWebhookTool: mocks.executeWebhookTool,
}));

import {
  ARTIFACT_TRUNCATION_SUFFIX,
  buildDeterministicArtifactPreview,
  buildWebhookDispatchArgs,
  getWebhookArtifactMaxBytes,
  getWebhookPlatformHardBytes,
  measureUtf8Bytes,
  resolveWebhookArtifactMapping,
} from './dispatch-preview';
import {
  dispatchArtifact,
  registerDefaultArtifactDispatchers,
  getArtifactDispatcher,
  registerArtifactDispatcher,
} from './dispatcher';

describe('Artifact 一键直发纯预览与注册表（dispatch-preview / dispatcher）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('平台字节上限与参数映射覆盖三平台与自定义 POST/GET 工具', () => {
    expect(getWebhookPlatformHardBytes('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x')).toBe(4096);
    expect(getWebhookArtifactMaxBytes('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x')).toBe(3800);
    expect(getWebhookArtifactMaxBytes('https://open.feishu.cn/open-apis/bot/v2/hook/x')).toBe(18 * 1024);
    expect(getWebhookArtifactMaxBytes('https://oapi.dingtalk.com/robot/send?access_token=x')).toBe(18 * 1024);
    expect(getWebhookArtifactMaxBytes('https://hooks.example.com/notify')).toBe(15 * 1024);
    expect(getWebhookPlatformHardBytes('https://open.feishu.cn/open-apis/bot/v2/hook/x')).toBe(20 * 1024);
    expect(getWebhookPlatformHardBytes('https://oapi.dingtalk.com/robot/send?access_token=x')).toBe(20 * 1024);
    expect(getWebhookPlatformHardBytes('https://hooks.example.com/notify')).toBe(16 * 1024);

    // 脏参数项（null / 非对象）被安全忽略，不阻塞后续合法参数识别
    expect(
      resolveWebhookArtifactMapping({
        url: 'https://hooks.example.com/notify',
        method: 'POST',
        params: [null, 'bad', { name: 'message', type: 'string' }],
      })
    ).toEqual({ supported: true, mode: 'generic_field', textParam: 'message' });

    expect(
      resolveWebhookArtifactMapping({
        url: 'https://hooks.example.com/get',
        method: 'GET',
        params: [{ name: 'text', type: 'string' }],
      }).supported
    ).toBe(false);

    expect(
      resolveWebhookArtifactMapping({
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/x',
        method: 'POST',
        params: [
          { name: 'title', type: 'string' },
          { name: 'text', type: 'string' },
        ],
      })
    ).toEqual({ supported: true, mode: 'title_text', textParam: 'text', titleParam: 'title' });

    expect(
      resolveWebhookArtifactMapping({
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/x',
        method: 'POST',
        params: [{ name: 'content', type: 'string' }],
      })
    ).toEqual({ supported: true, mode: 'feishu_legacy_content', textParam: 'content' });

    expect(
      resolveWebhookArtifactMapping({
        url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x',
        method: 'POST',
        params: [{ name: 'content', type: 'string' }],
        bodyTemplate: '{"msgtype":"markdown","markdown":{"content":"{{content}}"}}',
      })
    ).toEqual({ supported: true, mode: 'content_only', textParam: 'content' });

    expect(
      resolveWebhookArtifactMapping({
        url: 'https://hooks.example.com/notify',
        method: 'POST',
        params: [{ name: 'message', type: 'string' }],
      })
    ).toEqual({ supported: true, mode: 'generic_field', textParam: 'message' });

    // 飞书子域名与无 bodyTemplate 同样走 legacy_content
    expect(
      resolveWebhookArtifactMapping({
        url: 'https://sub.open.feishu.cn/open-apis/bot/v2/hook/x',
        method: 'POST',
        params: [{ name: 'content', type: 'string' }],
      })
    ).toEqual({ supported: true, mode: 'feishu_legacy_content', textParam: 'content' });

    expect(
      resolveWebhookArtifactMapping({
        url: 'https://hooks.example.com/notify',
        method: 'POST',
        params: [{ name: 'count', type: 'number' }],
      }).supported
    ).toBe(false);
  });

  it('0 Token 确定性裁剪在行边界安全截断且严格不超过 maxBytes', () => {
    const codePreview = buildDeterministicArtifactPreview({
      title: '示例代码',
      content: 'const a = 1;',
      type: 'code',
      maxBytes: 200,
    });
    expect(codePreview.truncated).toBe(false);
    expect(codePreview.body).toBe('```\nconst a = 1;\n```');

    const longMarkdown = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行中文测试内容`).join('\n');
    const clipped = buildDeterministicArtifactPreview({
      title: '长文档',
      content: longMarkdown,
      type: 'markdown',
      maxBytes: 300,
    });
    expect(clipped.truncated).toBe(true);
    expect(clipped.bytes).toBeLessThanOrEqual(300);
    expect(measureUtf8Bytes(clipped.body)).toBe(clipped.bytes);
    expect(clipped.body.endsWith(ARTIFACT_TRUNCATION_SUFFIX)).toBe(true);

    // 单行超长同样安全截断不越界
    const singleLong = buildDeterministicArtifactPreview({
      title: '单行',
      content: '汉'.repeat(200),
      type: 'markdown',
      maxBytes: 120,
    });
    expect(singleLong.truncated).toBe(true);
    expect(singleLong.bytes).toBeLessThanOrEqual(120);
  });

  it('buildWebhookDispatchArgs 兼容全部映射模式', () => {
    expect(
      buildWebhookDispatchArgs(
        {
          url: 'https://open.feishu.cn/open-apis/bot/v2/hook/x',
          method: 'POST',
          params: [{ name: 'content', type: 'string' }],
        },
        { title: '标题', body: '正文' }
      )
    ).toEqual({
      msg_type: 'text',
      content: JSON.stringify({ text: '【标题】\n\n正文' }),
    });

    expect(
      buildWebhookDispatchArgs(
        {
          url: 'https://oapi.dingtalk.com/robot/send?access_token=x',
          method: 'POST',
          params: [
            { name: 'title', type: 'string' },
            { name: 'text', type: 'string' },
          ],
        },
        { title: '周报', body: '内容' }
      )
    ).toEqual({ title: '周报', text: '内容' });
  });

  it('dispatchArtifact 校验越权 404、停用 400、超硬上限 400、成功直发并支持注册扩展 connector', async () => {
    const ctx = { userId: 'u1', signal: new AbortController().signal, errorId: 'err-1' };
    const baseInput = {
      artifactId: 'art-1',
      title: '周报',
      content: '本周完成核心功能交付',
      type: 'markdown' as const,
      targetKind: 'webhook' as const,
      targetId: 'wh-1',
    };

    // connector 已注册默认实现，但未启用时按归属校验返回 404
    expect(getArtifactDispatcher('connector')).toBeDefined();
    mocks.connectorFindUnique.mockResolvedValueOnce(null);
    const noConn = await dispatchArtifact({ ...baseInput, targetKind: 'connector' }, ctx);
    expect(noConn).toMatchObject({ ok: false, httpStatus: 404 });

    // 越权/不存在 404
    mocks.toolFindUnique.mockResolvedValueOnce({ id: 'wh-1', userId: 'other', enabled: true });
    expect(await dispatchArtifact(baseInput, ctx)).toMatchObject({ ok: false, httpStatus: 404 });

    // 已停用 400
    mocks.toolFindUnique.mockResolvedValueOnce({ id: 'wh-1', userId: 'u1', enabled: false });
    expect(await dispatchArtifact(baseInput, ctx)).toMatchObject({ ok: false, httpStatus: 400 });

    // 不支持的 GET 工具 400
    mocks.toolFindUnique.mockResolvedValueOnce({
      id: 'wh-get',
      userId: 'u1',
      enabled: true,
      url: 'https://hooks.example.com/get',
      method: 'GET',
      params: [{ name: 'text', type: 'string' }],
    });
    expect(await dispatchArtifact(baseInput, ctx)).toMatchObject({ ok: false, httpStatus: 400 });

    // 用户编辑后超平台硬上限 400（企微 4096）
    mocks.toolFindUnique.mockResolvedValueOnce({
      id: 'wh-1',
      userId: 'u1',
      name: '企微群',
      enabled: true,
      url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x',
      method: 'POST',
      params: [{ name: 'content', type: 'string' }],
      bodyTemplate: '{"msgtype":"markdown","markdown":{"content":"{{content}}"}}',
    });
    const overHard = await dispatchArtifact(
      { ...baseInput, overrides: { body: '字'.repeat(2000) } },
      ctx
    );
    expect(overHard).toMatchObject({ ok: false, httpStatus: 400 });
    expect(mocks.executeWebhookTool).not.toHaveBeenCalled();

    // 正常直发复用 executeWebhookTool
    mocks.toolFindUnique.mockResolvedValueOnce({
      id: 'wh-1',
      userId: 'u1',
      name: '钉钉群',
      enabled: true,
      url: 'https://oapi.dingtalk.com/robot/send?access_token=x',
      method: 'POST',
      params: [
        { name: 'title', type: 'string' },
        { name: 'text', type: 'string' },
      ],
      bodyTemplate: '{"msgtype":"markdown","markdown":{"title":"{{title}}","text":"{{text}}"}}',
    });
    mocks.executeWebhookTool.mockResolvedValueOnce({
      ok: true,
      statusCode: 200,
      contentForModel: 'ok',
      summaryForDisplay: '发送成功（HTTP 200）',
    });
    const okRes = await dispatchArtifact(baseInput, ctx);
    expect(okRes).toMatchObject({
      ok: true,
      targetKind: 'webhook',
      targetId: 'wh-1',
      targetName: '钉钉群',
      statusCode: 200,
      truncated: false,
    });
    expect(mocks.executeWebhookTool).toHaveBeenCalledTimes(1);

    // 无 overrides 且超平台净上限时，自动确定性裁剪并标记 truncated=true
    mocks.toolFindUnique.mockResolvedValueOnce({
      id: 'wh-1',
      userId: 'u1',
      name: '企微群',
      enabled: true,
      url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x',
      method: 'POST',
      params: [{ name: 'content', type: 'string' }],
      bodyTemplate: '{"msgtype":"markdown","markdown":{"content":"{{content}}"}}',
    });
    mocks.executeWebhookTool.mockResolvedValueOnce({
      ok: true,
      statusCode: 200,
      contentForModel: 'ok',
      summaryForDisplay: '发送成功（HTTP 200）',
    });
    const clippedRes = await dispatchArtifact(
      { ...baseInput, content: '长'.repeat(2000) },
      ctx
    );
    expect(clippedRes).toMatchObject({ ok: true, truncated: true });

    // 传入 overrides.body 时以用户已审文案直发，truncated=false
    mocks.toolFindUnique.mockResolvedValueOnce({
      id: 'wh-1',
      userId: 'u1',
      name: '企微群',
      enabled: true,
      url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x',
      method: 'POST',
      params: [{ name: 'content', type: 'string' }],
      bodyTemplate: '{"msgtype":"markdown","markdown":{"content":"{{content}}"}}',
    });
    mocks.executeWebhookTool.mockResolvedValueOnce({
      ok: true,
      statusCode: 200,
      contentForModel: 'ok',
      summaryForDisplay: '发送成功（HTTP 200）',
    });
    const overrideRes = await dispatchArtifact(
      { ...baseInput, content: '长'.repeat(2000), overrides: { body: '人工精简正文' } },
      ctx
    );
    expect(overrideRes).toMatchObject({ ok: true, truncated: false });

    // 验证扩展点 registerArtifactDispatcher 可注册自定义处理器
    registerArtifactDispatcher('connector', async () => ({
      ok: true,
      targetKind: 'connector',
      targetId: 'conn-1',
      targetName: '语雀',
      summary: '归档成功',
      statusCode: 200,
      truncated: false,
    }));
    const connOk = await dispatchArtifact({ ...baseInput, targetKind: 'connector' }, ctx);
    expect(connOk).toMatchObject({ ok: true, targetName: '语雀' });
    registerDefaultArtifactDispatchers();
  });
});

describe('connector 目标分发到飞书云文档 (T7 / ADR-0101)', () => {
  const input = {
    artifactId: 'art-1',
    title: '深度报告',
    content: '# 深度报告\n\n' + '正文段落'.repeat(4000),
    type: 'markdown' as const,
    targetKind: 'connector' as const,
    targetId: 'conn_feishu_docs',
  };

  beforeEach(() => {
    mocks.connectorFindUnique.mockReset();
    mocks.bindingFindUnique.mockReset();
    mocks.auditCreate.mockClear();
    mocks.createDocFromMarkdown.mockReset();
  });

  it('未启用连接器（记录不存在 404 / enabled=false 400）时不调用飞书', async () => {
    mocks.connectorFindUnique.mockResolvedValueOnce(null);
    const missing = await dispatchArtifact(input, { userId: 'u1', signal: new AbortController().signal, errorId: 'e1' });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.httpStatus).toBe(404);

    mocks.connectorFindUnique.mockResolvedValueOnce({ id: 'conn_feishu_docs', userId: 'u1', enabled: false });
    const disabled = await dispatchArtifact(input, { userId: 'u1', signal: new AbortController().signal, errorId: 'e1' });
    expect(disabled.ok).toBe(false);
    if (!disabled.ok) expect(disabled.httpStatus).toBe(400);
    expect(mocks.createDocFromMarkdown).not.toHaveBeenCalled();
  });

  it('归属校验失败（他人 connectorId）时返回 404', async () => {
    mocks.connectorFindUnique.mockResolvedValue({ id: 'conn_feishu_docs', userId: 'other', enabled: true });
    const res = await dispatchArtifact(input, { userId: 'u1', signal: new AbortController().signal, errorId: 'e1' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.httpStatus).toBe(404);
    expect(mocks.createDocFromMarkdown).not.toHaveBeenCalled();
  });

  it('投递完整正文（不做群消息裁剪）并返回链接与写入审计', async () => {
    mocks.connectorFindUnique.mockResolvedValue({ id: 'conn_feishu_docs', userId: 'u1', enabled: true });
    mocks.bindingFindUnique.mockResolvedValue({
      status: 'connected',
      appId: 'cli_1',
      encryptedAppSecret: 'enc',
      externalUserId: 'ou_owner',
    });
    mocks.createDocFromMarkdown.mockResolvedValue({
      ok: true,
      url: 'https://acme.feishu.cn/docx/doxcn123',
      docToken: 'doxcn123',
      ownershipTransferred: true,
      warnings: [],
    });
    const res = await dispatchArtifact(input, { userId: 'u1', signal: new AbortController().signal, errorId: 'e1' });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.url).toBe('https://acme.feishu.cn/docx/doxcn123');
      expect(res.targetKind).toBe('connector');
      expect(res.truncated).toBe(false);
    }
    expect(mocks.createDocFromMarkdown).toHaveBeenCalledWith(
      expect.objectContaining({ title: '深度报告', markdown: input.content, ownerOpenId: 'ou_owner' }),
      expect.anything()
    );
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: 'u1', provider: 'feishu_docs', action: 'create', outcome: 'success' }),
    });
  });

  it('飞书创建失败时返回可读错误并写失败审计，绝不写入成功审计', async () => {
    mocks.connectorFindUnique.mockResolvedValue({ id: 'conn_feishu_docs', userId: 'u1', enabled: true });
    mocks.bindingFindUnique.mockResolvedValue({
      status: 'connected',
      appId: 'cli_1',
      encryptedAppSecret: 'enc',
      externalUserId: 'ou_owner',
    });
    mocks.createDocFromMarkdown.mockResolvedValue({ ok: false, errorKind: 'import_failed', message: '导入失败原因' });
    const res = await dispatchArtifact(input, { userId: 'u1', signal: new AbortController().signal, errorId: 'e1' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('导入失败原因');
    expect(mocks.auditCreate).toHaveBeenCalledTimes(1);
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ outcome: 'failed' }),
    });
  });

  it('渠道绑定已断开或缺 open_id 时返回 ok:false（400）且不创建文档', async () => {
    mocks.connectorFindUnique.mockResolvedValue({ id: 'conn_feishu_docs', userId: 'u1', enabled: true });
    const cases: unknown[] = [
      null,
      { status: 'disconnected', appId: 'cli', externalUserId: 'ou_1' },
      { status: 'connected', appId: 'cli', externalUserId: null },
    ];
    for (const bad of cases) {
      mocks.bindingFindUnique.mockResolvedValueOnce(bad);
      const res = await dispatchArtifact(input, { userId: 'u1', signal: new AbortController().signal, errorId: 'e1' });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.httpStatus).toBe(400);
    }
    expect(mocks.createDocFromMarkdown).not.toHaveBeenCalled();
  });

  it('F2: 文档已生成但授权失败时，分发结果携带完整文档链接且前端可展示', async () => {
    mocks.connectorFindUnique.mockResolvedValue({ id: 'conn_feishu_docs', userId: 'u1', enabled: true });
    mocks.bindingFindUnique.mockResolvedValue({
      status: 'connected',
      appId: 'cli_1',
      encryptedAppSecret: 'enc',
      externalUserId: 'ou_owner',
    });
    mocks.createDocFromMarkdown.mockResolvedValue({
      ok: false,
      errorKind: 'ownership_failed',
      url: 'https://acme.feishu.cn/docx/GenButNoGrant1',
      message: '文档已生成，但未能把访问权限授予你的账号',
    });
    const res = await dispatchArtifact(
      {
        artifactId: 'a1',
        title: '报告',
        content: '正文',
        type: 'markdown',
        targetKind: 'connector',
        targetId: 'conn_feishu_docs',
      },
      { userId: 'u1', signal: new AbortController().signal, errorId: 'e1' }
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('https://acme.feishu.cn/docx/GenButNoGrant1');
      expect(res.error).toContain('访问权限');
    }
  });
});
