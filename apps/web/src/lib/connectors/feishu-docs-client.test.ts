import { describe, expect, it, vi } from 'vitest';
import {
  FEISHU_DOCS_REQUIRED_SCOPES,
  createFeishuDocsClient,
  parseFeishuDocUrl,
} from './feishu-docs-client';

interface RecordedRequest {
  url: string;
  method: string;
  body: unknown;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeClient(
  handler: (url: string, init: RequestInit, bodyJson: unknown) => Response | Promise<Response>,
  overrides?: Partial<Parameters<typeof createFeishuDocsClient>[0]>
) {
  const requests: RecordedRequest[] = [];
  const fetchFn = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    let bodyJson: unknown = null;
    if (typeof init?.body === 'string') {
      bodyJson = JSON.parse(init.body);
    }
    requests.push({ url, method: init?.method ?? 'GET', body: bodyJson });
    return handler(url, init ?? {}, bodyJson);
  });
  const client = createFeishuDocsClient({
    appId: 'cli_test',
    appSecret: 'secret_test',
    fetchFn: fetchFn as unknown as typeof fetch,
    sleep: async () => {},
    ...overrides,
  });
  return { client, requests, fetchFn };
}



describe('parseFeishuDocUrl', () => {
  it('解析 docx 与 wiki 链接并提取 token', () => {
    expect(parseFeishuDocUrl('https://acme.feishu.cn/docx/doxcnT10?from=space')).toEqual({
      ok: true,
      kind: 'docx',
      token: 'doxcnT10',
    });
    expect(parseFeishuDocUrl('https://acme.feishu.cn/wiki/wikcnT10')).toEqual({
      ok: true,
      kind: 'wiki',
      token: 'wikcnT10',
    });
  });

  it('空链接与缺少文档标识段时返回 ok:false 及中文原因', () => {
    const empty = parseFeishuDocUrl('   ');
    expect(empty.ok).toBe(false);
    expect(parseFeishuDocUrl('https://acme.feishu.cn/docx/').ok).toBe(false);
  });

  it('拒绝非飞书域名、非文档路径、非 HTTPS 与裸 token', () => {
    for (const url of [
      'https://evil.example.com/docx/doxcnABC123def456ghijkl',
      'https://feishu.cn.evil.com/docx/doxcnABC123def456ghijkl',
      'https://open.feishu.cn/open-apis/docx/v1/documents/x',
      'https://acme.feishu.cn/sheets/shABC1234567890def',
      'https://acme.feishu.cn/docs/doccnABC123456789def',
      'http://acme.feishu.cn/docx/doxcnABC123def456ghijkl',
      'doxcnABC123def456ghijkl',
    ]) {
      expect(parseFeishuDocUrl(url).ok).toBe(false);
    }
  });
});

describe('createFeishuDocsClient.readDocMarkdown', () => {
  it('读取 docx 链接时直连固定基址读正文，绝不请求用户给的链接', async () => {
    const userUrl = 'https://acme.feishu.cn/docx/doxcnABC123def456ghijkl';
    const { client, requests } = makeClient((url) => {
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      if (url.startsWith('https://open.feishu.cn/open-apis/docs/v1/content')) {
        return jsonResponse({ code: 0, data: { content: '# 标题\n\n正文' } });
      }
      throw new Error(`未预期的请求：${url}`);
    });
    const result = await client.readDocMarkdown(userUrl);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.markdown).toBe('# 标题\n\n正文');
      expect(result.docToken).toBe('doxcnABC123def456ghijkl');
    }
    expect(requests.some((r) => r.url.includes('acme.feishu.cn'))).toBe(false);
  });

  it('读取 wiki 链接时先换取 obj_token 再读正文', async () => {
    const { client, requests } = makeClient((url) => {
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      if (url.includes('/wiki/v2/spaces/get_node')) {
        return jsonResponse({
          code: 0,
          data: { node: { obj_token: 'test_doxcnResolved111222333', obj_type: 'docx' } },
        });
      }
      if (url.includes('/docs/v1/content')) {
        return jsonResponse({ code: 0, data: { content: 'wiki 正文' } });
      }
      throw new Error(`未预期的请求：${url}`);
    });
    const result = await client.readDocMarkdown('https://acme.feishu.cn/wiki/wikcnT10');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.markdown).toBe('wiki 正文');
    const getNode = requests.find((r) => r.url.includes('get_node'));
    expect(getNode?.url).toContain('token=wikcnT10');
  });

  it('wiki 节点指向电子表格时明确拒绝且不请求正文', async () => {
    const { client, requests } = makeClient((url) => {
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      if (url.includes('get_node')) {
        return jsonResponse({
          code: 0,
          data: { node: { obj_token: 'shtcnXXXX', obj_type: 'sheet' } },
        });
      }
      throw new Error(`未预期的请求：${url}`);
    });
    const result = await client.readDocMarkdown('https://acme.feishu.cn/wiki/wikcnT10');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorKind).toBe('unsupported_doc_type');
      expect(result.message).toContain('电子表格');
    }
    expect(requests.some((r) => r.url.includes('/docs/v1/content'))).toBe(false);
  });

  it('应用未被授权访问文档（1770032）时返回添加应用指引', async () => {
    const { client } = makeClient((url) => {
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      return jsonResponse({ code: 1770032, msg: 'forbidden' }, 403);
    });
    const result = await client.readDocMarkdown('https://acme.feishu.cn/docx/doxcnABC123def456ghijkl');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorKind).toBe('doc_access_denied');
      expect(result.message).toContain('添加文档应用');
    }
  });

  it('缺少权限范围（99991672）时不归为待审批，而归为 missing_scope', async () => {
    const { client } = makeClient((url) => {
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      return jsonResponse({ code: 99991672, msg: 'no scope permission' }, 403);
    });
    const result = await client.readDocMarkdown('https://acme.feishu.cn/docx/doxcnABC123def456ghijkl');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errorKind).toBe('missing_scope');
  });
});

describe('createFeishuDocsClient.createDocFromMarkdown', () => {
  function happyHandler(transferStatus: 'ok' | 'fail' = 'ok') {
    return (url: string): Response => {
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      if (url.endsWith('/drive/v1/medias/upload_all')) {
        return jsonResponse({ code: 0, data: { file_token: 'test_boxcnFileToken1234567' } });
      }
      if (url.endsWith('/drive/v1/import_tasks') && !url.includes('/import_tasks/')) {
        return jsonResponse({ code: 0, data: { ticket: 'ticket_1' } });
      }
      if (url.includes('/drive/v1/import_tasks/')) {
        return jsonResponse({
          code: 0,
          data: {
            result: {
              job_status: 0,
              token: 'testnewtokenone',
              url: 'https://acme.feishu.cn/docx/doxcnNew111222333444',
            },
          },
        });
      }
      if (url.includes('/members/transfer_owner')) {
        return transferStatus === 'ok'
          ? jsonResponse({ code: 0, data: {} })
          : jsonResponse({ code: 1063002, msg: 'transfer forbidden' }, 400);
      }
      if (url.includes('/members')) {
        return jsonResponse({ code: 0, data: {} });
      }
      throw new Error(`未预期的请求：${url}`);
    };
  }

  it('完整走上传素材→导入→轮询→转移所有权，接收人只取自配置', async () => {
    const { client, requests } = makeClient(happyHandler('ok'));
    const result = await client.createDocFromMarkdown({
      title: '周报',
      markdown: '# 本周进展\n\n一切正常',
      ownerOpenId: 'ou_owner',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.url).toBe('https://acme.feishu.cn/docx/doxcnNew111222333444');
      expect(result.ownershipTransferred).toBe(true);
      expect(result.warnings).toEqual([]);
    }

    const importCall = requests.find(
      (r) => r.url.endsWith('/drive/v1/import_tasks')
    );
    expect(importCall?.body).toMatchObject({
      file_extension: 'md',
      file_token: 'test_boxcnFileToken1234567',
      type: 'docx',
      file_name: '周报',
      point: { mount_type: 1, mount_key: '' },
    });

    const transfer = requests.find((r) => r.url.includes('transfer_owner'));
    expect(transfer?.url).toContain('type=docx');
    expect(transfer?.url).toContain('stay_put=false');
    expect(transfer?.body).toEqual({ member_type: 'openid', member_id: 'ou_owner' });
  });

  it('转移所有权失败时退回授予 full_access 并给出警告', async () => {
    const { client, requests } = makeClient(happyHandler('fail'));
    const result = await client.createDocFromMarkdown({
      title: '报告',
      markdown: '正文',
      ownerOpenId: 'ou_owner',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ownershipTransferred).toBe(false);
      expect((result.warnings ?? []).join(' ')).toContain('所有权');
    }
    const grant = requests.find(
      (r) => r.url.includes('/members') && !r.url.includes('transfer_owner')
    );
    expect(grant?.body).toMatchObject({
      member_type: 'openid',
      member_id: 'ou_owner',
      perm: 'full_access',
    });
  });

  it('转移与授权都失败时明确报错并保留链接，不谎称已交付', async () => {
    const { client } = makeClient((url) => {
      if (url.includes('/members')) {
        return jsonResponse({ code: 1063002, msg: 'forbidden' }, 403);
      }
      return happyHandler('ok')(url);
    });
    const result = await client.createDocFromMarkdown({
      title: '报告',
      markdown: '正文',
      ownerOpenId: 'ou_owner',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorKind).toBe('ownership_failed');
      expect(result.url).toContain('doxcnNew111222333444');
    }
  });

  it('导入任务失败时不重试创建，不产生重复文档', async () => {
    let importCreateCount = 0;
    const { client } = makeClient((url) => {
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      if (url.endsWith('/drive/v1/medias/upload_all')) {
        return jsonResponse({ code: 0, data: { file_token: 'test_boxcnFileToken1234567' } });
      }
      if (url.endsWith('/drive/v1/import_tasks')) {
        importCreateCount += 1;
        return jsonResponse({ code: 0, data: { ticket: 'ticket_1' } });
      }
      if (url.includes('/drive/v1/import_tasks/')) {
        return jsonResponse({
          code: 0,
          data: { result: { job_status: 115, job_error_msg: 'size limit', token: '' } },
        });
      }
      throw new Error(`未预期的请求：${url}`);
    });
    const result = await client.createDocFromMarkdown({
      title: '大文件',
      markdown: 'x'.repeat(1024),
      ownerOpenId: 'ou_owner',
    });
    expect(result.ok).toBe(false);
    expect(importCreateCount).toBe(1);
  });

  it('正文超过 512 KB 时本地直接拦截，零外部请求', async () => {
    const { client, requests } = makeClient(happyHandler('ok'));
    const result = await client.createDocFromMarkdown({
      title: '超长',
      markdown: '中'.repeat(200 * 1024),
      ownerOpenId: 'ou_owner',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errorKind).toBe('content_too_large');
    expect(requests.length).toBe(0);
  });
});

describe('queryFeishuTenantScopes', () => {
  it('按授权状态比对出缺失权限', async () => {
    const { client } = makeClient((url) => {
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      return jsonResponse({
        code: 0,
        data: {
          scopes: [
            { scope_name: 'drive:drive', grant_status: 1 },
            { scope_name: 'docs:document.content:read', grant_status: 2 },
          ],
        },
      });
    });
    const result = await client.queryFeishuTenantScopes();
    expect(result).toEqual({
      kind: 'checked',
      missing: FEISHU_DOCS_REQUIRED_SCOPES.filter((s) => s !== 'drive:drive'),
    });
  });

  it('接口报错时返回 unavailable 而不是把全部权限判为缺失', async () => {
    const { client } = makeClient((url) => {
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      return jsonResponse({ code: 212100, msg: 'app not installed' }, 400);
    });
    expect(await client.queryFeishuTenantScopes()).toEqual({ kind: 'unavailable' });
  });
});

describe('材料上传参数', () => {
  it('上传素材使用 multipart 且携带 ccm_import_open 与后缀一致扩展名', async () => {
    const capturedForms: FormData[] = [];
    const fetchFn = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      if (url.endsWith('/drive/v1/medias/upload_all')) {
        capturedForms.push(init?.body as FormData);
        return jsonResponse({ code: 0, data: { file_token: 'file_tok_1' } });
      }
      if (url.endsWith('/drive/v1/import_tasks')) {
        return jsonResponse({ code: 0, data: { ticket: 'tk' } });
      }
      if (url.includes('/import_tasks/')) {
        return jsonResponse({
          code: 0,
          data: { result: { job_status: 0, token: 'doxcnZ1', url: 'https://acme.feishu.cn/docx/doxcnZ1' } },
        });
      }
      if (url.includes('transfer_owner')) return jsonResponse({ code: 0 });
      throw new Error('unexpected ' + url);
    });
    const client = createFeishuDocsClient({
      appId: 'cli',
      appSecret: 'sec',
      fetchFn: fetchFn as unknown as typeof fetch,
      sleep: async () => {},
    });
    await client.createDocFromMarkdown({ title: 't', markdown: 'hello', ownerOpenId: 'ou_1' });
    const form = capturedForms[0]!;
    expect(form.get('parent_type')).toBe('ccm_import_open');
    expect(form.get('size')).toBe('5');
    expect(String(form.get('extra'))).toContain('docx');
    expect(String(form.get('extra'))).toContain('md');
  });

  it('F5: fetchFn 抛网络异常时 readDocMarkdown 与 createDocFromMarkdown 返回结构化失败而非抛异常', async () => {
    const fetchFn = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      throw new TypeError('fetch failed');
    });
    const client = createFeishuDocsClient({
      appId: 'cli',
      appSecret: 'sec',
      fetchFn: fetchFn as unknown as typeof fetch,
      sleep: async () => {},
    });
    const r = await client.readDocMarkdown('https://acme.feishu.cn/docx/doxcnABC123def456ghijkl');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errorKind).toBe('network_error');

    const c = await client.createDocFromMarkdown({ title: 'T', markdown: 'B', ownerOpenId: 'ou_1' });
    expect(c.ok).toBe(false);
    expect(c.errorKind).toBe('network_error');
  });

  it('F5: wiki get_node 返回普通服务端错误（5xx/业务码）时不误报为未授权文档', async () => {
    const { client } = makeClient((url) => {
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      return jsonResponse({ code: 131999, msg: 'internal server error' }, 500);
    });
    const result = await client.readDocMarkdown('https://acme.feishu.cn/wiki/wikcnXYZ987654321abcd');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorKind).toBe('network_error');
      expect(result.message).not.toContain('已共享给');
    }
  });

  it('FIX-1: 飞书真实未授权/文档不存在错误码 2889914 给出添加文档应用指引', async () => {
    const { client } = makeClient((url) => {
      if (url.endsWith('/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 'mock-token' });
      }
      return jsonResponse({ code: 2889914, msg: 'doc token not found' }, 400);
    });
    const result = await client.readDocMarkdown('https://acme.feishu.cn/docx/doxcnABC123def456ghijkl');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorKind).toBe('doc_access_denied');
      expect(result.message).toContain('添加文档应用');
    }
  });
});
