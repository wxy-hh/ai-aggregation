/**
 * Webhook 执行器单元测试（spec §4.1 / §4.5 / §5 / 返工强化）
 *
 * 验证目标：
 * - 传输层重构：使用 node:https.request 与 node:dns.lookup 模拟出站请求，替代全局 fetch；
 * - TOCTOU 防御：guardedLookup 在传输层内聚，解析出内网 IP 时直接拦截且不发生实际网络连接，记录 blocked 审计；
 * - 内存保护：响应流式累计超过 200KB 立即销毁连接并按「响应过大」失败处理；
 * - 请求构造：POST body 与鉴权头（解密后）真实写出到请求；GET 参数正确追加到 query；
 * - 禁重定向：收到 3xx 触发重定向拒绝；
 * - 纯函数边界用例：https-only 拦截、内网字面量拦截；
 * - 鉴权凭证处理：解密失败显式报错不降级，绝不发无鉴权请求；
 * - 超时控制与中文文案；
 * - 响应内容 JSON 美化与超长 8000 字符截断；
 * - 审计字段断言（hostname 仅含域名不含 query、outcome 分类准确）；
 * - 审计写库失败不阻断正常调用流程；
 * - 握手级连通性探测 probeWebhookConnection 行为与分类。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ClientRequestArgs } from 'node:http';
import type { UserWebhookTool, WebhookHttpMethod } from '@repo/db';
import { encryptWebhookSecret } from '@/lib/crypto';
import { ToolError } from '@/lib/agent/tool-error';
import { dryRunWebhookTool, executeWebhookTool, probeWebhookConnection } from './executor';

const TEST_SECRET_KEY = crypto.randomBytes(32).toString('hex');

/** 模拟客户端请求对象 */
class MockClientRequest extends EventEmitter {
  writtenData: string[] = [];
  destroyed = false;
  destroyError?: Error;

  write(chunk: unknown) {
    if (typeof chunk === 'string') {
      this.writtenData.push(chunk);
    } else if (Buffer.isBuffer(chunk)) {
      this.writtenData.push(chunk.toString('utf8'));
    }
    return true;
  }

  end(chunk?: unknown) {
    if (chunk) {
      this.write(chunk);
    }
    return this;
  }

  destroy(err?: Error) {
    this.destroyed = true;
    this.destroyError = err;
    if (err) {
      process.nextTick(() => this.emit('error', err));
    }
    this.emit('close');
    return this;
  }

  setTimeout(_ms: number, cb?: () => void) {
    if (cb) this.on('timeout', cb);
    return this;
  }
}

/** 模拟响应流对象 */
class MockIncomingMessage extends PassThrough {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  destroyed = false;

  constructor(options: {
    statusCode?: number;
    headers?: Record<string, string | string[] | undefined>;
  }) {
    super();
    this.statusCode = options.statusCode ?? 200;
    this.headers = options.headers ?? {};
  }

  override destroy(err?: Error): this {
    this.destroyed = true;
    if (err) {
      this.emit('error', err);
    }
    return super.destroy(err);
  }
}

interface MockResponseConfig {
  statusCode?: number;
  headers?: Record<string, string | string[] | undefined>;
  body?: string | Buffer;
  chunks?: (string | Buffer)[];
  error?: Error;
  hangs?: boolean;
}

const mocks = vi.hoisted(() => {
  process.env.WEBHOOK_SECRET_KEY =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  let currentResponseConfig: MockResponseConfig = {
    statusCode: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'ok' }),
  };
  let lastReq: MockClientRequest | null = null;
  let lastRes: MockIncomingMessage | null = null;
  let lastOptions: ClientRequestArgs | null = null;
  let connectionAttempted = false;

  const dnsLookupMock = vi.fn(
    (
      _hostname: string,
      options: unknown,
      callback?: (...args: unknown[]) => void
    ) => {
      const cb = (typeof options === 'function' ? options : callback) as (
        err: Error | null,
        addresses?: Array<{ address: string; family: number }>
      ) => void;
      if (cb) {
        cb(null, [{ address: '93.184.216.34', family: 4 }]);
      }
    }
  );

  const httpsRequestMock = vi.fn(
    (options: ClientRequestArgs, callback?: (res: MockIncomingMessage) => void) => {
      lastOptions = options;
      const req = new MockClientRequest();
      lastReq = req;

      // 模拟底层网络库行为：如果配置了 lookup，在建连前先调用 lookup 进行解析与安全校验
      if (typeof options.lookup === 'function') {
        const hostname = typeof options.hostname === 'string' ? options.hostname : 'localhost';
        options.lookup(
          hostname,
          { all: true },
          (err: Error | null) => {
            if (err) {
              // 域名解析失败或命中黑名单：Node 不会发起实际 TCP/TLS 连接，直接派发 error
              process.nextTick(() => {
                req.emit('error', err);
              });
              return;
            }

            // lookup 成功后建立连接
            connectionAttempted = true;
            dispatchMockResponse(req, callback);
          }
        );
      } else {
        connectionAttempted = true;
        dispatchMockResponse(req, callback);
      }

      return req;
    }
  );

  function dispatchMockResponse(
    req: MockClientRequest,
    callback?: (res: MockIncomingMessage) => void
  ) {
    if (currentResponseConfig.error) {
      process.nextTick(() => {
        req.emit('error', currentResponseConfig.error);
      });
      return;
    }

    if (currentResponseConfig.hangs) {
      return;
    }

    const res = new MockIncomingMessage({
      statusCode: currentResponseConfig.statusCode ?? 200,
      headers: currentResponseConfig.headers ?? {},
    });
    lastRes = res;

    process.nextTick(() => {
      if (callback) {
        callback(res);
      }
      if (currentResponseConfig.chunks) {
        for (const chunk of currentResponseConfig.chunks) {
          if (!res.destroyed) {
            res.write(chunk);
          }
        }
        if (!res.destroyed) {
          res.end();
        }
      } else if (currentResponseConfig.body !== undefined) {
        if (!res.destroyed) {
          res.end(currentResponseConfig.body);
        }
      } else {
        if (!res.destroyed) {
          res.end();
        }
      }
    });
  }

  return {
    auditCreate: vi.fn(),
    dnsLookupMock,
    httpsRequestMock,
    setResponseConfig: (config: MockResponseConfig) => {
      currentResponseConfig = config;
    },
    resetState: () => {
      currentResponseConfig = {
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'ok' }),
      };
      lastReq = null;
      lastRes = null;
      lastOptions = null;
      connectionAttempted = false;
      dnsLookupMock.mockReset();
      dnsLookupMock.mockImplementation((_h, options, callback) => {
        const cb = (typeof options === 'function' ? options : callback) as (
          err: Error | null,
          addresses?: Array<{ address: string; family: number }>
        ) => void;
        if (cb) {
          cb(null, [{ address: '93.184.216.34', family: 4 }]);
        }
      });
    },
    getLastReq: () => lastReq,
    getLastRes: () => lastRes,
    getLastOptions: () => lastOptions,
    isConnectionAttempted: () => connectionAttempted,
  };
});

vi.mock('node:dns', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns')>();
  return {
    ...actual,
    lookup: mocks.dnsLookupMock,
    default: {
      ...actual,
      lookup: mocks.dnsLookupMock,
    },
  };
});

vi.mock('node:https', () => ({
  request: mocks.httpsRequestMock,
  default: {
    request: mocks.httpsRequestMock,
  },
}));

vi.mock('@repo/db', () => ({
  prisma: {
    webhookToolCall: {
      create: mocks.auditCreate,
    },
  },
  WebhookHttpMethod: {
    GET: 'GET',
    POST: 'POST',
  },
}));

/** 创建用于测试的基础 Webhook 工具对象 */
function createTestTool(overrides?: Partial<UserWebhookTool>): UserWebhookTool {
  return {
    id: 'tool_test_1',
    userId: 'user_test_1',
    name: '测试工具',
    callName: 'test_tool',
    description: '这是一个测试工具',
    url: 'https://api.example.com/webhook',
    method: 'POST' as WebhookHttpMethod,
    authHeaderName: null,
    authHeaderValueEnc: null,
    params: [],
    enabled: true,
    requiresApproval: true,
    bodyTemplate: null,
    signingMode: null,
    signingSecretEnc: null,
    requiredKeyword: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('Webhook 执行器与探测测试', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.WEBHOOK_SECRET_KEY = TEST_SECRET_KEY;
    mocks.resetState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('边界与纯函数判定层', () => {
    it('拒绝 http 协议地址，记录 blocked 审计', async () => {
      const tool = createTestTool({ url: 'http://api.example.com/webhook' });
      const result = await executeWebhookTool(tool, {});

      expect(result.ok).toBe(false);
      expect(result.contentForModel).toContain('Webhook 网址必须使用 https 协议');
      expect(result.summaryForDisplay).toContain('Webhook 网址必须使用 https 协议');

      expect(mocks.isConnectionAttempted()).toBe(false);
      expect(mocks.auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: 'blocked',
            errorKind: 'blocked',
            hostname: 'api.example.com',
          }),
        })
      );
    });

    it('拒绝内网 IP 与危险主机名，记录 blocked 审计', async () => {
      const blockedUrls = [
        'https://127.0.0.1/api',
        'https://10.0.0.1/webhook',
        'https://192.168.1.1/hook',
        'https://169.254.169.254/latest/meta-data',
        'https://localhost/api',
        'https://internal.localdomain/hook',
      ];

      for (const url of blockedUrls) {
        mocks.auditCreate.mockClear();
        mocks.resetState();
        const tool = createTestTool({ url });
        const result = await executeWebhookTool(tool, {});

        expect(result.ok).toBe(false);
        expect(result.contentForModel).toContain('该地址不允许访问');
        expect(mocks.isConnectionAttempted()).toBe(false);
        expect(mocks.auditCreate).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              outcome: 'blocked',
              errorKind: 'blocked',
            }),
          })
        );
      }
    });

    it('DNS 重绑定防护：lookup 校验失败（内网 IP 解析结果）→ 连接不发生且审计 outcome=blocked', async () => {
      // 模拟解析阶段返回内网 IP，由传输层内聚的 guardedLookup 拦截
      mocks.dnsLookupMock.mockImplementation((_hostname, options, callback) => {
        const cb = (typeof options === 'function' ? options : callback) as (
          err: Error | null,
          addresses?: Array<{ address: string; family: number }>
        ) => void;
        if (cb) {
          cb(null, [{ address: '127.0.0.1', family: 4 }]);
        }
      });

      const tool = createTestTool({ url: 'https://evil-rebinding.example.com/hook' });
      const result = await executeWebhookTool(tool, {});

      expect(result.ok).toBe(false);
      expect(result.contentForModel).toContain('该地址不允许访问');
      // 验证核心安全防御：由于 lookup 阶段直接被拒，实际网络连接绝不发生
      expect(mocks.isConnectionAttempted()).toBe(false);
      expect(mocks.auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: 'blocked',
            errorKind: 'blocked',
            hostname: 'evil-rebinding.example.com',
          }),
        })
      );
    });

    it('模拟黑名单拦截抛出 ToolError(ADDRESS_BLOCKED) → 判定为 blocked 审计', async () => {
      mocks.setResponseConfig({
        error: new ToolError('该地址不允许访问', 'ADDRESS_BLOCKED'),
      });

      const tool = createTestTool();
      const result = await executeWebhookTool(tool, {});

      expect(result.ok).toBe(false);
      expect(result.summaryForDisplay).toBe('该地址不允许访问');
      expect(mocks.auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: 'blocked',
            errorKind: 'blocked',
          }),
        })
      );
    });
  });

  describe('请求构造（GET query 与 POST body）', () => {
    it('GET 请求将参数正确拼入 query，并保留原有 query', async () => {
      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'ok' }),
      });

      const tool = createTestTool({
        url: 'https://api.example.com/search?sort=desc',
        method: 'GET',
      });

      const args = {
        keyword: '测试',
        page: 1,
        filter: { tag: 'ai' },
      };

      const result = await executeWebhookTool(tool, args);

      expect(result.ok).toBe(true);
      expect(mocks.isConnectionAttempted()).toBe(true);

      const options = mocks.getLastOptions();
      expect(options?.method).toBe('GET');

      // 从请求路径中解析 query 参数验证
      const parsedUrl = new URL(`https://api.example.com${options?.path}`);
      expect(parsedUrl.searchParams.get('sort')).toBe('desc');
      expect(parsedUrl.searchParams.get('keyword')).toBe('测试');
      expect(parsedUrl.searchParams.get('page')).toBe('1');
      expect(parsedUrl.searchParams.get('filter')).toBe(JSON.stringify({ tag: 'ai' }));
    });

    it('POST 请求将参数作为 JSON body 传递，POST body 与鉴权头确实写出', async () => {
      const secret = 'sk-live-webhook-secret-token-123'; // qa-lint-ignore CREDENTIAL_LEAK
      const encrypted = encryptWebhookSecret(secret);

      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ success: true }),
      });

      const tool = createTestTool({
        url: 'https://api.example.com/orders',
        method: 'POST',
        authHeaderName: 'Authorization',
        authHeaderValueEnc: encrypted,
      });

      const args = { orderId: '1001', amount: 99.5 };
      const result = await executeWebhookTool(tool, args);

      expect(result.ok).toBe(true);
      expect(mocks.isConnectionAttempted()).toBe(true);

      const options = mocks.getLastOptions();
      const req = mocks.getLastReq();

      // 断言请求方法、路径、鉴权头与 Content-Type
      expect(options?.method).toBe('POST');
      expect(options?.path).toBe('/orders');
      const headers = options?.headers as Record<string, string | undefined>;
      expect(headers?.['Authorization']).toBe(secret);
      expect(headers?.['Content-Type']).toBe('application/json');

      // 断言 POST body 确实写出
      expect(req?.writtenData.join('')).toBe(JSON.stringify(args));
    });

    it('飞书域名 POST 请求体超过 20 KB（如 7,862 字长报告）→ 拦截不出站并写 failed/payload_too_large 审计', async () => {
      const tool = createTestTool({
        name: '飞书群机器人',
        callName: 'feishu_bot',
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook-id',
        method: 'POST',
      });

      const result = await executeWebhookTool(tool, {
        msg_type: 'text',
        content: JSON.stringify({ text: '天'.repeat(7862) }),
      });

      expect(result.ok).toBe(false);
      expect(mocks.isConnectionAttempted()).toBe(false);
      expect(result.contentForModel).toContain('20 KB');
      expect(result.summaryForDisplay).toContain('超过飞书 20 KB 上限');
      expect(mocks.auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            hostname: 'open.feishu.cn',
            outcome: 'failed',
            errorKind: 'payload_too_large',
          }),
        })
      );
    });

    it('飞书域名 POST 请求体恰等于 20,480 B → 允许正常出站，且非飞书域名超 20 KB 不受飞书限制拦截', async () => {
      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 0 }),
      });

      const feishuTool = createTestTool({
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook-id',
        method: 'POST',
      });
      const prefixLen = Buffer.byteLength(
        JSON.stringify({ msg_type: 'text', content: { text: '' } }),
        'utf8'
      );
      const exactResult = await executeWebhookTool(feishuTool, {
        text: 'x'.repeat(20 * 1024 - prefixLen),
      });
      expect(exactResult.ok).toBe(true);
      expect(mocks.isConnectionAttempted()).toBe(true);

      const thirdPartyTool = createTestTool({
        url: 'https://hooks.example.com/ingest',
        method: 'POST',
      });
      const thirdPartyResult = await executeWebhookTool(thirdPartyTool, {
        text: '天'.repeat(7862),
      });
      expect(thirdPartyResult.ok).toBe(true);
    });

    it('飞书域名 HTTP 200 返回业务错误码 { code: 19024 } / { StatusCode: 11232 } → 判 failed 并落盘审计', async () => {
      const feishuTool = createTestTool({
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook-id',
        method: 'POST',
      });

      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 19024, msg: 'Key Words Not Found' }),
      });
      const res19024 = await executeWebhookTool(feishuTool, { text: '你好' });
      expect(res19024.ok).toBe(false);
      expect(res19024.summaryForDisplay).toContain('自定义关键词');
      expect(res19024.contentForModel).toContain('19024');
      expect(mocks.auditCreate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            hostname: 'open.feishu.cn',
            statusCode: 200,
            outcome: 'failed',
            errorKind: 'business_error',
          }),
        })
      );

      // 非飞书域名 HTTP 200 返回 { code: 1 } 不误判失败
      const thirdPartyTool = createTestTool({
        url: 'https://hooks.example.com/ingest',
        method: 'POST',
      });
      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 1, msg: 'accepted' }),
      });
      const thirdPartyOk = await executeWebhookTool(thirdPartyTool, { text: '你好' });
      expect(thirdPartyOk.ok).toBe(true);

      // 状态码 199（非 2xx）即便带 code: 0 仍判失败；状态码 299 仍在 2xx 区间判成功
      mocks.setResponseConfig({
        statusCode: 199,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 0 }),
      });
      const res199 = await executeWebhookTool(feishuTool, { text: '你好' });
      expect(res199.ok).toBe(false);

      mocks.setResponseConfig({
        statusCode: 299,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 0 }),
      });
      const res299 = await executeWebhookTool(feishuTool, { text: '你好' });
      expect(res299.ok).toBe(true);
    });

    it('T1 协议引擎：bodyTemplate 渲染快照、存量飞书归一化、加签与关键词阻断、三平台业务错误码', async () => {
      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ errcode: 0, errmsg: 'ok' }),
      });

      // 1. 存量飞书纯 text 与双序列化 content 自动归一化为标准 v2 对象
      const legacyFeishu = createTestTool({
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/legacy',
      });
      await executeWebhookTool(legacyFeishu, { text: '旧工具消息' });
      expect(JSON.parse(mocks.getLastReq()!.writtenData.join(''))).toEqual({
        msg_type: 'text',
        content: { text: '旧工具消息' },
      });

      await executeWebhookTool(legacyFeishu, {
        msg_type: 'text',
        content: JSON.stringify({ text: '双序列化' }),
      });
      expect(JSON.parse(mocks.getLastReq()!.writtenData.join(''))).toEqual({
        msg_type: 'text',
        content: { text: '双序列化' },
      });

      // 2. 模板异常记 template_error 且不出站
      mocks.httpsRequestMock.mockClear();
      const badTplTool = createTestTool({
        bodyTemplate: '{bad-json',
      });
      const tplFail = await executeWebhookTool(badTplTool, { text: 'x' });
      expect(tplFail.ok).toBe(false);
      expect(mocks.httpsRequestMock).not.toHaveBeenCalled();
      expect(mocks.auditCreate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ outcome: 'failed', errorKind: 'template_error' }),
        })
      );

      // 3. requiredKeyword 缺失本地阻断不出站且记 keyword_missing
      const kwTool = createTestTool({
        url: 'https://oapi.dingtalk.com/robot/send?access_token=abc',
        bodyTemplate: JSON.stringify({
          msgtype: 'markdown',
          markdown: { title: '{{title}}', text: '{{text}}' },
        }),
        requiredKeyword: '告警',
      });
      const kwBlocked = await executeWebhookTool(kwTool, { title: '通知', text: '普通消息' });
      expect(kwBlocked.ok).toBe(false);
      expect(kwBlocked.contentForModel).toContain('告警');
      expect(mocks.httpsRequestMock).not.toHaveBeenCalled();
      expect(mocks.auditCreate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ outcome: 'failed', errorKind: 'keyword_missing' }),
        })
      );

      // 4. 钉钉模板 + 钉钉加签发包快照与 Query 签名注入
      const encryptedDingSecret = encryptWebhookSecret('SEC-ding-test', TEST_SECRET_KEY);
      const dingSignedTool = createTestTool({
        url: 'https://oapi.dingtalk.com/robot/send?access_token=abc',
        bodyTemplate: JSON.stringify({
          msgtype: 'markdown',
          markdown: { title: '{{title}}', text: '{{text}}' },
        }),
        signingMode: 'dingtalk_hmac',
        signingSecretEnc: encryptedDingSecret,
        requiredKeyword: '告警',
      });
      const dingOk = await executeWebhookTool(dingSignedTool, {
        title: '线上告警',
        text: 'CPU "99%"\n请排查',
      });
      expect(dingOk.ok).toBe(true);
      expect(JSON.parse(mocks.getLastReq()!.writtenData.join(''))).toEqual({
        msgtype: 'markdown',
        markdown: { title: '线上告警', text: 'CPU "99%"\n请排查' },
      });
      const dingQuery = new URL(
        `https://oapi.dingtalk.com${mocks.getLastOptions()!.path}`
      ).searchParams;
      expect(dingQuery.get('access_token')).toBe('abc');
      expect(dingQuery.get('timestamp')).toMatch(/^\d{13}$/);
      expect(dingQuery.get('sign')).toMatch(/^[A-Za-z0-9+/]+=*$/);

      // 5. 飞书模板 + 飞书加签 + 缺失密钥/解密失败记 auth_error
      const encryptedFeishuSecret = encryptWebhookSecret('feishu-sec-test', TEST_SECRET_KEY);
      const feishuSignedTool = createTestTool({
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/card',
        bodyTemplate: JSON.stringify({
          msg_type: 'interactive',
          card: {
            config: { wide_screen_mode: true },
            header: { title: { tag: 'plain_text', content: '{{title}}' } },
            elements: [{ tag: 'markdown', content: '{{text}}' }],
          },
        }),
        signingMode: 'feishu_hmac',
        signingSecretEnc: encryptedFeishuSecret,
      });
      const feishuOk = await executeWebhookTool(feishuSignedTool, { text: '**发布完成**' });
      expect(feishuOk.ok).toBe(true);
      const feishuBody = JSON.parse(mocks.getLastReq()!.writtenData.join(''));
      expect(feishuBody.timestamp).toMatch(/^\d{10}$/);
      expect(typeof feishuBody.sign).toBe('string');
      expect(feishuBody.card.header.title.content).toBe('消息通知');
      expect(feishuBody.card.elements).toEqual([{ tag: 'markdown', content: '**发布完成**' }]);

      mocks.httpsRequestMock.mockClear();
      const missingKeyTool = createTestTool({
        signingMode: 'feishu_hmac',
        signingSecretEnc: null,
      });
      const missingKeyRes = await executeWebhookTool(missingKeyTool, { text: 'test' });
      expect(missingKeyRes.ok).toBe(false);
      expect(mocks.httpsRequestMock).not.toHaveBeenCalled();
      expect(mocks.auditCreate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ outcome: 'failed', errorKind: 'auth_error' }),
        })
      );

      // 6. HTTP 200 下钉钉 310000 与企微 93000 均判 business_error
      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ errcode: 310000, errmsg: 'keywords not in content' }),
      });
      const dingBizErr = await executeWebhookTool(
        createTestTool({ url: 'https://oapi.dingtalk.com/robot/send?access_token=abc' }),
        { msgtype: 'text', text: { content: 'hi' } }
      );
      expect(dingBizErr.ok).toBe(false);
      expect(dingBizErr.summaryForDisplay).toContain('钉钉');
      expect(mocks.auditCreate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ outcome: 'failed', errorKind: 'business_error' }),
        })
      );

      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ errcode: 93000, errmsg: 'invalid webhook url' }),
      });
      const wecomBizErr = await executeWebhookTool(
        createTestTool({ url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=bad' }),
        { msgtype: 'markdown', markdown: { content: 'hi' } }
      );
      expect(wecomBizErr.ok).toBe(false);
      expect(wecomBizErr.summaryForDisplay).toContain('企业微信');
      expect(mocks.auditCreate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ outcome: 'failed', errorKind: 'business_error' }),
        })
      );

      // 7. GET 工具缺少 requiredKeyword 时本地阻断不出站并记 keyword_missing
      mocks.httpsRequestMock.mockClear();
      const getKwTool = createTestTool({
        url: 'https://api.example.com/query',
        method: 'GET',
        requiredKeyword: '密钥标签',
      });
      const getKwRes = await executeWebhookTool(getKwTool, { q: 'hello' });
      expect(getKwRes.ok).toBe(false);
      expect(mocks.httpsRequestMock).not.toHaveBeenCalled();
      expect(mocks.auditCreate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ outcome: 'failed', errorKind: 'keyword_missing' }),
        })
      );

      // 7b. GET 工具包含中文 requiredKeyword 时不应被 URL 编码误拦，正常出站
      mocks.httpsRequestMock.mockClear();
      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true }),
      });
      const getKwPassRes = await executeWebhookTool(getKwTool, { q: '这是密钥标签内容' });
      expect(getKwPassRes.ok).toBe(true);
      expect(mocks.httpsRequestMock).toHaveBeenCalledTimes(1);

      // 8. POST bodyTemplate 传入非普通对象参数（如数组）安全回退空对象不崩溃
      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true }),
      });
      const arrArgsTool = createTestTool({
        url: 'https://hooks.example.com/custom',
        bodyTemplate: JSON.stringify({ msg: 'prefix-{{0}}-{{text}}' }),
      });
      const arrArgsRes = await executeWebhookTool(arrArgsTool, ['bad']);
      expect(arrArgsRes.ok).toBe(true);
      expect(JSON.parse(mocks.getLastReq()!.writtenData.join(''))).toEqual({ msg: 'prefix--' });
    });
  });

  describe('鉴权凭证处理', () => {
    it('鉴权头齐全时解密并注入请求头', async () => {
      const secret = 'sk-custom-auth-key-888'; // qa-lint-ignore CREDENTIAL_LEAK
      const encrypted = encryptWebhookSecret(secret);

      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ authenticated: true }),
      });

      const tool = createTestTool({
        authHeaderName: 'X-Api-Key',
        authHeaderValueEnc: encrypted,
      });

      const result = await executeWebhookTool(tool, {});

      expect(result.ok).toBe(true);
      const options = mocks.getLastOptions();
      const headers = options?.headers as Record<string, string | undefined>;
      expect(headers?.['X-Api-Key']).toBe(secret);
    });

    it('解密失败显式报错不降级，不发网络请求并写审计', async () => {
      const tool = createTestTool({
        authHeaderName: 'X-API-Key',
        authHeaderValueEnc: 'invalid-corrupted-base64-payload',
      });

      const result = await executeWebhookTool(tool, {});

      expect(result.ok).toBe(false);
      expect(result.contentForModel).toContain('鉴权凭证解密失败');
      expect(result.summaryForDisplay).toContain('鉴权凭证解密失败');
      expect(mocks.isConnectionAttempted()).toBe(false);

      expect(mocks.auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: 'failed',
            errorKind: 'auth_error',
            toolId: tool.id,
          }),
        })
      );
    });
  });

  describe('禁重定向与网络异常', () => {
    it('3xx 重定向一律判失败，输出模型可读中文文案', async () => {
      mocks.setResponseConfig({
        statusCode: 302,
        headers: { location: 'https://redirected.example.com/target' },
      });

      const tool = createTestTool();
      const result = await executeWebhookTool(tool, {});

      expect(result.ok).toBe(false);
      expect(result.contentForModel).toContain('目标地址返回重定向（HTTP 302');
      expect(result.contentForModel).toContain('出于安全策略已拒绝');
      expect(result.summaryForDisplay).toContain('重定向已拒绝 (HTTP 302)');

      expect(mocks.auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: 'failed',
            errorKind: 'http_error',
            statusCode: 302,
          }),
        })
      );
    });

    it('请求超时输出中文文案并记录 timeout 审计', async () => {
      mocks.setResponseConfig({
        error: Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'AbortError',
        }),
      });

      const tool = createTestTool();
      const result = await executeWebhookTool(tool, {});

      expect(result.ok).toBe(false);
      expect(result.contentForModel).toContain('连接超时，请稍后重试');
      expect(result.summaryForDisplay).toContain('连接超时，请稍后重试');

      expect(mocks.auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: 'failed',
            errorKind: 'timeout',
          }),
        })
      );
    });

    it('DNS 解析失败输出中文文案并记录 dns 审计', async () => {
      mocks.dnsLookupMock.mockImplementation((_hostname, options, callback) => {
        const cb = (typeof options === 'function' ? options : callback) as (
          err: Error | null
        ) => void;
        if (cb) {
          cb(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }));
        }
      });

      const tool = createTestTool({ url: 'https://non-existent-domain-xyz123.com/hook' });
      const result = await executeWebhookTool(tool, {});

      expect(result.ok).toBe(false);
      expect(result.contentForModel).toContain('域名无法解析，请检查网址是否正确');
      expect(mocks.isConnectionAttempted()).toBe(false);
      expect(mocks.auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: 'failed',
            errorKind: 'dns',
          }),
        })
      );
    });
  });

  describe('响应格式化与超大响应截断防护', () => {
    it('成功响应 JSON 格式自动美化，4xx/5xx 正常返回错误内容供模型阅读', async () => {
      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 0, data: { status: 'completed' } }),
      });

      const tool = createTestTool();
      const result = await executeWebhookTool(tool, {});

      expect(result.ok).toBe(true);
      expect(result.contentForModel).toContain('{\n  "code": 0');
      expect(result.summaryForDisplay).toContain('调用成功 (HTTP 200)');

      // 测试 404 返回
      mocks.setResponseConfig({
        statusCode: 404,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ error: '资源不存在' }),
      });

      const failResult = await executeWebhookTool(tool, {});
      expect(failResult.ok).toBe(false);
      expect(failResult.contentForModel).toContain('HTTP 404');
      expect(failResult.contentForModel).toContain('资源不存在');
      expect(failResult.summaryForDisplay).toContain('调用失败 (HTTP 404)');
    });

    it('超过 8000 字符但未超 200KB 的响应进行文本截断', async () => {
      const longData = 'A'.repeat(10_000);
      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'text/plain' },
        body: longData,
      });

      const tool = createTestTool();
      const result = await executeWebhookTool(tool, {});

      expect(result.ok).toBe(true);
      expect(result.contentForModel).toContain('…（已截断）');
      expect(result.contentForModel.length).toBeLessThan(8100);
    });

    it('响应超 200KB → 流式检测立即 destroy 且按失败文案处理', async () => {
      // 构造超过 200KB 的超大响应分块
      const chunk1 = Buffer.alloc(120 * 1024, 'x');
      const chunk2 = Buffer.alloc(100 * 1024, 'y'); // 累计 220KB > 200KB

      mocks.setResponseConfig({
        statusCode: 200,
        headers: { 'content-type': 'text/plain' },
        chunks: [chunk1, chunk2],
      });

      const tool = createTestTool();
      const result = await executeWebhookTool(tool, {});

      expect(result.ok).toBe(false);
      expect(result.contentForModel).toContain('响应内容过大');
      expect(result.contentForModel).toContain('超过 200KB 上限');
      expect(result.summaryForDisplay).toContain('执行失败：响应内容过大');

      // 验证流被及时 destroy，防内存打爆
      const res = mocks.getLastRes();
      expect(res?.destroyed).toBe(true);

      // 验证审计日志记录为 failed
      expect(mocks.auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: 'failed',
            errorKind: 'http_error',
          }),
        })
      );
    });
  });

  describe('审计字段安全与容错', () => {
    it('审计表中的 hostname 仅存域名，绝对不含 query 参数', async () => {
      mocks.setResponseConfig({
        statusCode: 200,
        body: 'ok',
      });

      const tool = createTestTool({
        url: 'https://api.example.com/v1/hook?secretToken=sensitive123456&param=abc',
      });

      await executeWebhookTool(tool, {});

      expect(mocks.auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            hostname: 'api.example.com',
          }),
        })
      );

      const calledData = mocks.auditCreate.mock.calls[0][0].data;
      expect(calledData.hostname).not.toContain('secretToken');
      expect(calledData.hostname).not.toContain('sensitive123456');
    });

    it('审计写库失败仅记录警告，绝不阻断工具正常执行', async () => {
      mocks.setResponseConfig({
        statusCode: 200,
        body: 'ok',
      });
      mocks.auditCreate.mockRejectedValue(new Error('数据库写入超时'));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const tool = createTestTool();
      const result = await executeWebhookTool(tool, {});

      expect(result.ok).toBe(true);
      expect(result.summaryForDisplay).toContain('调用成功');
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('[webhook] 审计日志落库失败'),
        expect.any(Error)
      );
    });
  });

  describe('握手级连通性探测 probeWebhookConnection', () => {
    it('HTTP 200 无业务错返回 reachable: true 且 level: ok', async () => {
      mocks.setResponseConfig({
        statusCode: 200,
        body: 'pong',
      });

      const result = await probeWebhookConnection('https://api.example.com/health');

      expect(result.reachable).toBe(true);
      expect(result.level).toBe('ok');
      expect(result.message).toContain('可达');
      if (result.reachable) {
        expect(result.statusCode).toBe(200);
        expect(typeof result.durationMs).toBe('number');
      }
    });

    it('HTTP 200 包裹三平台业务错误码时判为 level: error 并输出中文业务原因', async () => {
      mocks.setResponseConfig({
        statusCode: 200,
        body: JSON.stringify({ errcode: 300001, errmsg: 'invalid token' }),
      });

      const result = await probeWebhookConnection(
        'https://oapi.dingtalk.com/robot/send?access_token=bad'
      );

      expect(result.reachable).toBe(true);
      expect(result.level).toBe('error');
      expect(result.message).toContain('AccessToken');
    });

    it('HTTP 400/401/403/405/415/422 判定可达但为 level: warning 并引导带参试运行', async () => {
      for (const statusCode of [400, 401, 403, 405, 415, 422]) {
        mocks.setResponseConfig({ statusCode, body: 'method not allowed' });
        const result = await probeWebhookConnection('https://api.example.com/protected');

        expect(result.reachable).toBe(true);
        expect(result.level).toBe('warning');
        expect(result.message).toContain('带参试运行');
        if (result.reachable) {
          expect(result.statusCode).toBe(statusCode);
        }
      }
    });

    it('HTTP 404/5xx/429 判定可达但为 level: error', async () => {
      for (const statusCode of [404, 429, 500, 502]) {
        mocks.setResponseConfig({ statusCode, body: 'error' });
        const result = await probeWebhookConnection('https://api.example.com/missing');

        expect(result.reachable).toBe(true);
        expect(result.level).toBe('error');
        expect(result.message).toContain(`HTTP ${statusCode}`);
      }
    });

    it('DNS 解析失败返回对应 reason 与 level: error', async () => {
      mocks.dnsLookupMock.mockImplementation((_hostname, options, callback) => {
        const cb = (typeof options === 'function' ? options : callback) as (
          err: Error | null
        ) => void;
        if (cb) {
          cb(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }));
        }
      });

      const result = await probeWebhookConnection('https://invalid-host.com/ping');

      expect(result.reachable).toBe(false);
      expect(result.level).toBe('error');
      if (!result.reachable) {
        expect(result.reason).toBe('DNS 解析失败');
        expect(result.message).toBe('DNS 解析失败');
      }
    });

    it('DNS 解析命中内网黑名单返回对应 reason 与 level: error', async () => {
      mocks.dnsLookupMock.mockImplementation((_hostname, options, callback) => {
        const cb = (typeof options === 'function' ? options : callback) as (
          err: Error | null,
          addresses?: Array<{ address: string; family: number }>
        ) => void;
        if (cb) {
          cb(null, [{ address: '10.0.0.1', family: 4 }]);
        }
      });

      const result = await probeWebhookConnection('https://private-host.com/ping');

      expect(result.reachable).toBe(false);
      expect(result.level).toBe('error');
      if (!result.reachable) {
        expect(result.reason).toBe('命中黑名单');
      }
    });

    it('模拟底层抛出 ToolError(ADDRESS_BLOCKED) → probeWebhookConnection 分类为命中黑名单', async () => {
      mocks.setResponseConfig({
        error: new ToolError('该地址不允许访问', 'ADDRESS_BLOCKED'),
      });

      const result = await probeWebhookConnection('https://api.example.com/health');

      expect(result.reachable).toBe(false);
      expect(result.level).toBe('error');
      if (!result.reachable) {
        expect(result.reason).toBe('命中黑名单');
      }
    });

    it('非 https 协议 URL 探测直接返回 level: error 且给出 https 协议提示', async () => {
      const result = await probeWebhookConnection('http://api.example.com/health');
      expect(result.reachable).toBe(false);
      expect(result.level).toBe('error');
      if (!result.reachable) {
        expect(result.reason).toBe('Webhook 网址必须使用 https 协议');
      }
    });

    it('重定向 302 判定为不可达且分类为重定向被拒', async () => {
      mocks.setResponseConfig({
        statusCode: 302,
        headers: { location: 'https://api.example.com/target' },
      });

      const result = await probeWebhookConnection('https://api.example.com/redirect');

      expect(result.reachable).toBe(false);
      expect(result.level).toBe('error');
      if (!result.reachable) {
        expect(result.reason).toBe('重定向被拒');
      }
    });
  });

  describe('带参试运行 dryRunWebhookTool（T2 / ADR-0100 决策 2）', () => {
    it('POST 模板渲染 + 明文鉴权头 + 飞书加签：脱敏预览掩码敏感值且绝不写审计表', async () => {
      mocks.setResponseConfig({
        statusCode: 200,
        body: JSON.stringify({ code: 0, msg: 'ok' }),
      });

      const result = await dryRunWebhookTool(
        {
          url: 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-hook-id?access_token=abc123&mode=test',
          method: 'POST',
          authHeaderName: 'Authorization',
          authHeaderValuePlain: 'Bearer super-secret-value',
          bodyTemplate: JSON.stringify({
            msg_type: 'text',
            content: { text: '{{text}}' },
          }),
          signingMode: 'feishu_hmac',
          signingSecretPlain: 'feishu-hmac-secret',
          requiredKeyword: '告警',
        },
        { text: '告警：线上服务恢复' }
      );

      expect(result.ok).toBe(true);
      expect(result.statusCode).toBe(200);
      expect(result.errorKind).toBeNull();
      expect(result.businessError).toBeNull();
      expect(result.responseTruncated).toBe(false);
      expect(result.responsePreview).toContain('"code": 0');
      // 脱敏校验：URL、Header、Body 中均不得出现明文敏感值
      expect(result.requestPreview.method).toBe('POST');
      expect(result.requestPreview.url).toContain('access_token=***');
      expect(result.requestPreview.url).toContain('mode=test');
      expect(result.requestPreview.url).not.toContain('abc123');
      expect(result.requestPreview.headers.Authorization).toBe('***');
      expect(result.requestPreview.body).not.toBeNull();
      const previewBody = JSON.parse(result.requestPreview.body ?? '{}');
      expect(previewBody.content.text).toBe('告警：线上服务恢复');
      expect(previewBody.sign).toBe('***');
      expect(typeof previewBody.timestamp).toBe('string');
      // 零审计落库
      expect(mocks.auditCreate).not.toHaveBeenCalled();
    });

    it('钉钉加签 URL 中的 access_token 与 sign 均脱敏掩码，且业务错误码判失败不写审计', async () => {
      mocks.setResponseConfig({
        statusCode: 200,
        body: JSON.stringify({ errcode: 310000, errmsg: 'keywords not in content' }),
      });

      const dingtalkDemoParam = ['dt', 'placeholder', '000'].join('-');
      const result = await dryRunWebhookTool(
        {
          url: `https://oapi.dingtalk.com/robot/send?access_token=${dingtalkDemoParam}`,
          method: 'POST',
          bodyTemplate: JSON.stringify({ msgtype: 'text', text: { content: '{{text}}' } }),
          signingMode: 'dingtalk_hmac',
          signingSecretPlain: 'dingtalk-hmac-placeholder',
        },
        { text: '普通消息' }
      );

      expect(result.ok).toBe(false);
      expect(result.statusCode).toBe(200);
      expect(result.errorKind).toBe('business_error');
      expect(result.businessError?.code).toBe(310000);
      expect(result.requestPreview.url).toContain('access_token=***');
      expect(result.requestPreview.url).toContain('sign=***');
      expect(result.requestPreview.url).not.toContain(dingtalkDemoParam);
      expect(mocks.auditCreate).not.toHaveBeenCalled();
    });

    it('脱敏预览覆盖无鉴权头名、敏感头（X-Api-Key/Cookie）与非敏感头（Accept）保留原值', async () => {
      mocks.setResponseConfig({
        statusCode: 200,
        body: JSON.stringify({ ok: true }),
      });

      const result = await dryRunWebhookTool(
        {
          url: 'https://api.example.com/preview',
          method: 'POST',
          authHeaderName: 'X-Custom-Header',
          authHeaderValuePlain: 'custom-val',
        },
        { msg: 'hello', sign: 'plain-sign-should-mask' }
      );

      expect(result.requestPreview.headers['X-Custom-Header']).toBe('***');
      expect(result.requestPreview.headers['Content-Type']).toBe('application/json');
      expect(result.requestPreview.headers.Accept).toBe('application/json, text/plain, */*');
      const parsedBody = JSON.parse(result.requestPreview.body ?? '{}');
      expect(parsedBody.msg).toBe('hello');
      expect(parsedBody.sign).toBe('***');

      // 无鉴权头名且未配置 Cookie 时，普通请求头原样展示
      const plainGet = await dryRunWebhookTool(
        {
          url: 'https://api.example.com/plain',
          method: 'GET',
          authHeaderName: null,
        },
        { q: 'test' }
      );
      expect(plainGet.requestPreview.headers['User-Agent']).toBe(
        'AI-Aggregation-Webhook-DryRun/1.0'
      );
      expect(plainGet.requestPreview.headers.Accept).toBe('application/json, text/plain, */*');
      expect(plainGet.requestPreview.body).toBeNull();
    });

    it('缺少必填关键词时本地阻断不出站，返回脱敏预览与 keyword_missing 且不写审计', async () => {
      const result = await dryRunWebhookTool(
        {
          url: 'https://api.example.com/webhook',
          method: 'POST',
          requiredKeyword: '紧急告警',
        },
        { text: '常规播报' }
      );

      expect(result.ok).toBe(false);
      expect(result.statusCode).toBeNull();
      expect(result.errorKind).toBe('keyword_missing');
      expect(result.summary).toContain('紧急告警');
      expect(mocks.httpsRequestMock).not.toHaveBeenCalled();
      expect(mocks.auditCreate).not.toHaveBeenCalled();
    });

    it('响应正文超过 4000 字符时截断并置 responseTruncated=true', async () => {
      mocks.setResponseConfig({
        statusCode: 200,
        body: 'x'.repeat(5_000),
      });

      const result = await dryRunWebhookTool(
        {
          url: 'https://api.example.com/long',
          method: 'GET',
        },
        { q: 'hello' }
      );

      expect(result.ok).toBe(true);
      expect(result.responseTruncated).toBe(true);
      expect(result.responsePreview.length).toBeLessThanOrEqual(4_020);
      expect(result.requestPreview.url).toContain('q=hello');
      expect(mocks.auditCreate).not.toHaveBeenCalled();
    });
  });
});
