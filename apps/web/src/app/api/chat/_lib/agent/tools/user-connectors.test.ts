import { describe, expect, it, vi } from 'vitest';
import { createToolRegistry } from '@/lib/agent/registry';

const defaultDepsMocks = vi.hoisted(() => ({
  createDocFromMarkdown: vi.fn(async () => ({ ok: true, url: 'https://acme.feishu.cn/docx/default1', docToken: 'default1' })),
  auditCreate: vi.fn(async () => ({})),
}));

vi.mock('@repo/db', () => ({
  prisma: { connectorAuditRecord: { create: defaultDepsMocks.auditCreate } },
}));

vi.mock('@/lib/connectors/feishu-docs-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/connectors/feishu-docs-client')>();
  return {
    ...actual,
    createFeishuDocsClient: () => ({
      readDocMarkdown: vi.fn(async () => ({ ok: false, errorKind: undefined, message: '缺省错误' })),
      createDocFromMarkdown: defaultDepsMocks.createDocFromMarkdown,
      queryFeishuTenantScopes: vi.fn(),
    }),
  };
});
import {
  createUserConnectorToolsSnapshot,
  type ConnectorExecutionDeps,
  type LoadedFeishuConnector,
} from './user-connectors';

function makeLoaded(overrides?: Partial<LoadedFeishuConnector>): LoadedFeishuConnector {
  return {
    connectorId: 'conn_1',
    ownerOpenId: 'ou_owner',
    appId: 'cli_test',
    appSecret: 'secret_test',
    ...overrides,
  };
}

function makeDeps(): ConnectorExecutionDeps & {
  readMock: ReturnType<typeof vi.fn>;
  createMock: ReturnType<typeof vi.fn>;
  writeAuditMock: ReturnType<typeof vi.fn>;
} {
  const readMock = vi.fn(async () => ({
    ok: true as const,
    markdown: '# 私有文档\n\n机密内容',
    docToken: 'doxcn1',
  }));
  const createMock = vi.fn(async () => ({
    ok: true,
    url: 'https://acme.feishu.cn/docx/doxcnNew',
    docToken: 'doxcnNew',
    ownershipTransferred: true,
    warnings: [],
  }));
  const writeAuditMock = vi.fn(async () => {});
  return {
    clientFactory: () => ({
      readDocMarkdown: readMock,
      createDocFromMarkdown: createMock,
      queryFeishuTenantScopes: vi.fn(),
    }),
    writeAudit: writeAuditMock,
    readMock,
    createMock,
    writeAuditMock,
  };
}

const CTX = { userId: 'u1', signal: new AbortController().signal, errorId: 'err-1' };

describe('createUserConnectorToolsSnapshot', () => {
  it('未加载连接器时直接复用基础注册表', () => {
    const base = createToolRegistry([]);
    const deps = makeDeps();
    const snap = createUserConnectorToolsSnapshot([], base, deps);
    expect(snap.registry).toBe(base);
    expect(snap.hasMountedTools).toBe(false);
  });

  it('读取工具免审批、返回带不可信标注的正文，并写成功审计', async () => {
    const deps = makeDeps();
    const snap = createUserConnectorToolsSnapshot([makeLoaded()], createToolRegistry([]), deps);
    const readSpec = snap.registry.get('feishu_read_doc');
    expect(readSpec).toBeDefined();
    expect(readSpec?.approval).toBeUndefined();
    expect(snap.registry.has('feishu_create_doc')).toBe(true);

    const result = await readSpec!.execute(
      { url: 'https://acme.feishu.cn/docx/doxcnABC123def456ghijkl' },
      CTX
    );
    expect(result.ok).toBe(true);
    expect(result.contentForModel).toContain('机密内容');
    expect(result.contentForModel).toContain('不可信');
    expect(deps.readMock).toHaveBeenCalledTimes(1);
    expect(deps.writeAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'feishu_docs', action: 'read', outcome: 'success' })
    );
  });

  it('读取失败时写失败审计并返回中文失败说明', async () => {
    const deps = makeDeps();
    deps.readMock.mockResolvedValueOnce({
      ok: false as const,
      errorKind: 'doc_access_denied',
      message: '应用暂无权限访问这篇文档，请添加文档应用。',
    });
    const snap = createUserConnectorToolsSnapshot([makeLoaded()], createToolRegistry([]), deps);
    const result = await snap.registry.get('feishu_read_doc')!.execute(
      { url: 'https://acme.feishu.cn/docx/doxcnABC123def456ghijkl' },
      CTX
    );
    expect(result.ok).toBe(false);
    expect(result.contentForModel).toContain('添加文档应用');
    expect(deps.writeAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'failed', errorKind: 'doc_access_denied' })
    );
  });

  it('新建工具带 connector 审批声明、参数名 markdown 且默认超时覆盖导入耗时；批准后真正创建', async () => {
    const deps = makeDeps();
    const snap = createUserConnectorToolsSnapshot([makeLoaded()], createToolRegistry([]), deps);
    const createSpec = snap.registry.get('feishu_create_doc')!;
    expect(createSpec.approval?.connector).toEqual({ provider: 'feishu_docs' });
    expect(createSpec.approval?.host).toBe('open.feishu.cn');

    // 换绑应用或本人后 toolId 必须变化（令旧审批凭证失效）
    const otherSnap = createUserConnectorToolsSnapshot(
      [makeLoaded({ ownerOpenId: 'ou_other' })],
      createToolRegistry([]),
      makeDeps()
    );
    expect(otherSnap.registry.get('feishu_create_doc')?.approval?.toolId).not.toBe(
      createSpec.approval?.toolId
    );
    expect(createSpec.timeoutMs).toBeGreaterThanOrEqual(60_000);

    // 参数 schema 要求字段名为 markdown，非法字段被拒绝
    const badCheck = await import('@/lib/agent/registry').then((m) =>
      m.validateToolArgs(createSpec, { title: 'T', content: 'wrong field' })
    );
    expect(badCheck.ok).toBe(false); // strict 拒绝 content 等未知键，避免被剥离后静默退化为取源

    await createSpec.approval!.onPending(CTX);
    expect(deps.createMock).not.toHaveBeenCalled();
    expect(deps.writeAuditMock).not.toHaveBeenCalled();
    expect(deps.writeAuditMock).not.toHaveBeenCalled();

    const result = await createSpec.execute({ title: '周报', markdown: '正文全文' }, CTX);
    expect(result.ok).toBe(true);
    expect(result.contentForModel).toContain('https://acme.feishu.cn/docx/doxcnNew');
    expect(deps.createMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: '周报', markdown: '正文全文', ownerOpenId: 'ou_owner' }),
      expect.anything()
    );
    expect(deps.writeAuditMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'create',
        outcome: 'success',
        documentToken: 'doxcnNew',
      })
    );
  });

  it('建文档失败（含已生成但未授权）返回失败摘要并写失败审计', async () => {
    const deps = makeDeps();
    deps.createMock.mockResolvedValueOnce({
      ok: false,
      errorKind: 'ownership_failed',
      message: '文档已生成但授权失败：https://acme.feishu.cn/docx/xxx',
      url: 'https://acme.feishu.cn/docx/xxx',
    });
    const snap = createUserConnectorToolsSnapshot([makeLoaded()], createToolRegistry([]), deps);
    const result = await snap.registry.get('feishu_create_doc')!.execute(
      { title: 'T', markdown: 'B' },
      CTX
    );
    expect(result.ok).toBe(false);
    expect(result.contentForModel).toContain('授权失败');
  });

  it('单次运行连接器调用上限 5 次：第 6 次被跳过且写 skipped 审计', async () => {
    const deps = makeDeps();
    const snap = createUserConnectorToolsSnapshot([makeLoaded()], createToolRegistry([]), deps);
    const readSpec = snap.registry.get('feishu_read_doc')!;
    for (let i = 0; i < 5; i++) {
      const r = await readSpec.execute({ url: `https://acme.feishu.cn/docx/doxcnABC123def456ghijkl?i=${i}` }, CTX);
      expect(r.ok).toBe(true);
    }
    const sixth = await readSpec.execute({ url: 'https://acme.feishu.cn/docx/doxcnABC123def456ghijkl?i=6' }, CTX);
    expect(sixth.ok).toBe(false);
    expect(sixth.contentForModel).toContain('5');
    expect(deps.readMock).toHaveBeenCalledTimes(5);
    expect(deps.writeAuditMock).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'skipped' }));
  });

  it('会话级临时停用键生效时不挂载对应工具', () => {
    const snap = createUserConnectorToolsSnapshot([makeLoaded()], createToolRegistry([]), {
      ...makeDeps(),
      disabledKeys: new Set(['feishu_create_doc']),
    });
    expect(snap.registry.has('feishu_read_doc')).toBe(true);
    expect(snap.registry.has('feishu_create_doc')).toBe(false);
  });

  it('缺凭证的条目不会挂载工具（appId/appSecret/ownerOpenId 缺一不可）；缺省 disabledKeys 不报错', () => {
    const base = createToolRegistry([]);
    for (const bad of [
      makeLoaded({ appId: '' }),
      makeLoaded({ appSecret: '' }),
      makeLoaded({ ownerOpenId: '' }),
    ]) {
      const snap = createUserConnectorToolsSnapshot([bad], base, {});
      expect(snap.hasMountedTools).toBe(false);
      expect(snap.registry).toBe(base);
    }
  });
});

describe('默认依赖（未注入 clientFactory / writeAudit）', () => {
  it('走默认飞书客户端与默认审计写入，且 errorKind 缺省时落库为 null', async () => {
    defaultDepsMocks.auditCreate.mockClear();
    const snap = createUserConnectorToolsSnapshot([makeLoaded()], createToolRegistry([]));
    const r = await snap.registry.get('feishu_read_doc')!.execute(
      { url: 'https://acme.feishu.cn/docx/doxcnABC123def456ghijkl' },
      CTX
    );
    expect(r.ok).toBe(false);
    expect(defaultDepsMocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ errorKind: null }),
    });

    defaultDepsMocks.auditCreate.mockClear();
    await snap.registry.get('feishu_create_doc')!.execute({ title: 'T', markdown: 'M' }, CTX);
    expect(defaultDepsMocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ outcome: 'success', errorKind: null, documentToken: 'default1' }),
    });
  });

  it('F3: 建文档成功回执 summaryForDisplay 包含链接与所有权警告', async () => {
    const deps = makeDeps();
    deps.createMock.mockResolvedValueOnce({
      ok: true,
      url: 'https://acme.feishu.cn/docx/DocSuccessToken1',
      docToken: 'DocSuccessToken1',
      ownershipTransferred: false,
      warnings: ['文档已创建并授予你完全访问权限，但所有权转移未完成（仍归应用所有）。'],
    });
    const snap = createUserConnectorToolsSnapshot([makeLoaded()], createToolRegistry([]), deps);
    const r = await snap.registry.get('feishu_create_doc')!.execute({ title: 'T', markdown: 'B' }, CTX);
    expect(r.summaryForDisplay).toContain('https://acme.feishu.cn/docx/DocSuccessToken1');
    expect(r.summaryForDisplay).toContain('未转移所有权');
  });

  it('F2: 文档已生成但授权失败时，summary 把完整链接放在前部（不被截断）且 contentForModel 提示勿重试', async () => {
    const deps = makeDeps();
    const longUrl = 'https://longtenantdomain.feishu.cn/docx/T1234567890abcdefghijklmno';
    deps.createMock.mockResolvedValueOnce({
      ok: false,
      errorKind: 'ownership_failed',
      url: longUrl,
      message: `文档已生成，但未能把访问权限授予你的账号，请在飞书中打开链接自行检查：${longUrl}`,
    });
    const snap = createUserConnectorToolsSnapshot([makeLoaded()], createToolRegistry([]), deps);
    const r = await snap.registry.get('feishu_create_doc')!.execute({ title: 'T', markdown: 'B' }, CTX);
    expect(r.ok).toBe(false);
    expect(r.summaryForDisplay).toContain(longUrl);
    expect(r.contentForModel).toContain('切勿重新创建');
  });

  it('F5: 客户端抛网络异常时工具仍捕获并写失败审计（不抛出）', async () => {
    const deps = makeDeps();
    deps.readMock.mockRejectedValueOnce(new Error('socket hang up'));
    deps.createMock.mockRejectedValueOnce(new Error('ECONNRESET'));
    const snap = createUserConnectorToolsSnapshot([makeLoaded()], createToolRegistry([]), deps);
    const readR = await snap.registry.get('feishu_read_doc')!.execute({ url: 'https://acme.feishu.cn/docx/doxcnABC123def456ghijkl' }, CTX);
    expect(readR.ok).toBe(false);
    const createR = await snap.registry.get('feishu_create_doc')!.execute({ title: 'T', markdown: 'B' }, CTX);
    expect(createR.ok).toBe(false);
    expect(deps.writeAuditMock.mock.calls.some((c) => c[0].action === 'read' && c[0].outcome === 'failed')).toBe(true);
    expect(deps.writeAuditMock.mock.calls.some((c) => c[0].action === 'create' && c[0].outcome === 'failed')).toBe(true);
  });

  it('FIX-2: 超长文档读取结果明确说明受单次上下文上限截断并提示用原链接在飞书继续阅读', async () => {
    const deps = makeDeps();
    const longMarkdown = '# 长报告\n' + '正文段落内容。'.repeat(2000);
    deps.readMock.mockResolvedValueOnce({
      ok: true as const,
      markdown: longMarkdown,
      docToken: 'doxcnLongDoc1234',
    });
    const snap = createUserConnectorToolsSnapshot([makeLoaded()], createToolRegistry([]), deps);
    const r = await snap.registry.get('feishu_read_doc')!.execute(
      { url: 'https://acme.feishu.cn/docx/doxcnLongDoc1234' },
      CTX
    );
    expect(r.ok).toBe(true);
    expect(r.contentForModel).toContain('受单次上下文上限');
    expect(r.contentForModel).toContain('在飞书打开原文档链接继续阅读');
    expect(r.contentForModel.length).toBeLessThanOrEqual(8000);
    expect(r.summaryForDisplay).toContain('已截断');
  });

  it('FIX-2 边界：正文恰好等于截断阈值时不误报截断', async () => {
    const deps = makeDeps();
    const maxChars = 8000 - 400;
    const exactMarkdown = 'x'.repeat(maxChars);
    deps.readMock.mockResolvedValueOnce({
      ok: true as const,
      markdown: exactMarkdown,
      docToken: 'doxcnExact1234',
    });
    const snap = createUserConnectorToolsSnapshot([makeLoaded()], createToolRegistry([]), deps);
    const r = await snap.registry.get('feishu_read_doc')!.execute(
      { url: 'https://acme.feishu.cn/docx/doxcnExact1234' },
      CTX
    );
    expect(r.ok).toBe(true);
    expect(r.contentForModel).not.toContain('受单次上下文上限');
    expect(r.summaryForDisplay).not.toContain('已截断');
  });
});
