/**
 * parse-curl.test.ts —— cURL 粘贴导入解析器纯函数单元测试（T5 升级）
 *
 * 覆盖规格与安全红线：
 * 1. 输入上限 8KB、非 cURL 降级与不支持的方法拒绝；
 * 2. 取消硬编码垃圾名称与描述（name/description 默认空串）；
 * 3. Header 伪鉴权黑名单与 3 级优先级择优（X-Idempotency-Key 不抢占 Authorization）；
 * 4. 嵌套 JSON 自动生成合法 AST bodyTemplate 与叶子参数（重名拼父路径、数组保留原结构并记警告）；
 * 5. 支持 --json、-G/--get、--data-urlencode、等号粘连参数；
 * 6. 仅 GET 安全提取非凭证 Query 并保留凭证；POST 严禁剥离 URL query。
 */

import { describe, it, expect } from 'vitest';
import { parseCurl } from './parse-curl';
import { validateBodyTemplate } from '@/lib/webhook/body-template';

describe('parseCurl 纯函数 - 安全红线与降级', () => {
  it('输入超过 8KB（8192 字符）拒绝解析并返回中文提示', () => {
    const hugeInput = 'curl https://example.com/api -d "' + 'x'.repeat(8193) + '"';
    const result = parseCurl(hugeInput);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/8KB|超出上限/);
    }
  });

  it('普通文本与非 curl 起始命令降级提示手动填写，绝不返回半填表单', () => {
    const textResult = parseCurl('这是一段普通文字');
    expect(textResult.ok).toBe(false);
    if (!textResult.ok) {
      expect(textResult.reason).toContain('无法识别');
      expect(textResult.reason).toContain('请手动填写');
    }

    const wgetResult = parseCurl('wget https://example.com/api');
    expect(wgetResult.ok).toBe(false);
    if (!wgetResult.ok) {
      expect(wgetResult.reason).toContain('无法识别');
    }
  });

  it('显式 -X PUT / -X DELETE / --request=PATCH 返回「暂不支持」', () => {
    for (const cmd of [
      'curl -X PUT https://api.example.com/resource',
      'curl -X DELETE https://api.example.com/resource/1',
      'curl --request=PATCH https://api.example.com/resource',
      'curl -G -X DELETE https://api.example.com/resource/1',
    ]) {
      const result = parseCurl(cmd);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toContain('暂不支持');
      }
    }
  });

  it('取消硬编码垃圾默认值：name 与 description 默认返回空串', () => {
    const result = parseCurl('curl https://api.github.com/repos/octocat/hello-world');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.name).toBe('');
      expect(result.dto.description).toBe('');
    }
  });

  it('畸形百分号编码表单 body 不抛异常，整体降级无法识别', () => {
    const curl = "curl -X POST https://httpbin.org/post -d 'a=100%'";
    expect(() => parseCurl(curl)).not.toThrow();
    const result = parseCurl(curl);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('请手动填写');
    }
  });
});

describe('parseCurl 纯函数 - Header 黑名单与 3 级优先级', () => {
  it('提取 Authorization 头并忽略非鉴权头（含 User-Agent）', () => {
    const curl =
      'curl https://api.github.com/user/repos -H "Authorization: Bearer tok_xxx" -H "User-Agent: my-app"';
    const result = parseCurl(curl);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.method).toBe('GET');
      expect(result.dto.url).toBe('https://api.github.com/user/repos');
      expect(result.dto.authHeaderName).toBe('Authorization');
      expect(result.dto.authHeaderValue).toBe('Bearer tok_xxx');
      expect(result.warnings.some((w) => w.includes('已忽略 1 个非鉴权请求头'))).toBe(true);
    }
  });

  it('X-Idempotency-Key、Cookie 等伪鉴权头被排除，不抢占真实 Authorization', () => {
    const curl =
      'curl -X POST https://api.example.com/pay -H "X-Idempotency-Key: idem-1" -H "Sec-WebSocket-Key: ws-1" -H "Cookie: sid=1" -H "Authorization: Bearer real_tok"';
    const result = parseCurl(curl);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.authHeaderName).toBe('Authorization');
      expect(result.dto.authHeaderValue).toBe('Bearer real_tok');
      expect(result.warnings.some((w) => w.includes('已忽略 3 个非鉴权请求头'))).toBe(true);
    }
  });

  it('多个候选鉴权头按 3 级优先级择优（Authorization > X-API-Key > 自定义 token 头）并提示忽略项', () => {
    const curl =
      'curl https://api.example.com/v1 -H "X-Custom-Token: low_tok" -H "X-API-Key: mid_key" -H "Authorization: Bearer top_tok"';
    const result = parseCurl(curl);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.authHeaderName).toBe('Authorization');
      expect(result.dto.authHeaderValue).toBe('Bearer top_tok');
      expect(
        result.warnings.some(
          (w) =>
            w.includes('优先采用「Authorization」') &&
            w.includes('X-API-Key') &&
            w.includes('X-Custom-Token')
        )
      ).toBe(true);
    }
  });

  it('无 Authorization 时优先选择 X-API-Key 而非 Cookie 与通用头', () => {
    const curl =
      'curl https://api.example.com/v1 -H "X-API-Key: secret_123" -H "Cookie: session=abc; uid=10" -H "Accept: application/json"';
    const result = parseCurl(curl);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.authHeaderName).toBe('X-API-Key');
      expect(result.dto.authHeaderValue).toBe('secret_123');
      expect(result.warnings.some((w) => w.includes('已忽略 2 个非鉴权请求头'))).toBe(true);
    }
  });

  it('支持名称包含 token/key 的自定义鉴权头提取', () => {
    const curl = 'curl https://api.example.com/data --header="x-access-token: token_abc999"';
    const result = parseCurl(curl);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.authHeaderName).toBe('x-access-token');
      expect(result.dto.authHeaderValue).toBe('token_abc999');
      expect(result.warnings).toHaveLength(0);
    }
  });
});

describe('parseCurl 纯函数 - Body 解析与嵌套 JSON AST 模板', () => {
  it('纯扁平 JSON 保持不生成 bodyTemplate，直接提取顶层字段', () => {
    const curl =
      'curl -X POST https://httpbin.org/post -d \'{"msg":"hi","count":3,"ok":true}\'';
    const result = parseCurl(curl);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.bodyTemplate).toBeUndefined();
      expect(result.dto.params).toEqual([
        { name: 'msg', type: 'string', required: true, description: '' },
        { name: 'count', type: 'number', required: true, description: '' },
        { name: 'ok', type: 'boolean', required: true, description: '' },
      ]);
    }
  });

  it('嵌套 JSON 自动生成合法 AST bodyTemplate 并提取叶子参数，重名叶子拼父路径', () => {
    const curl =
      'curl -X POST https://httpbin.org/post -d \'{"a":{"name":"alice","nested":1},"b":{"name":"bob","active":true},"note":null}\'';
    const result = parseCurl(curl);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.method).toBe('POST');
      const tplCheck = validateBodyTemplate(result.dto.bodyTemplate ?? '');
      expect(tplCheck.ok).toBe(true);

      const paramNames = result.dto.params.map((p) => p.name);
      expect(paramNames).toEqual(['name', 'nested', 'b_name', 'active']);
      expect(result.dto.params.find((p) => p.name === 'nested')?.type).toBe('number');
      expect(result.dto.params.find((p) => p.name === 'active')?.type).toBe('boolean');

      const parsedTpl = JSON.parse(result.dto.bodyTemplate!);
      expect(parsedTpl).toEqual({
        a: { name: '{{name}}', nested: '{{nested}}' },
        b: { name: '{{b_name}}', active: '{{active}}' },
        note: null,
      });
      expect(result.warnings.some((w) => w.includes('嵌套') && w.includes('请求体模板'))).toBe(true);
    }
  });

  it('嵌套数组字段在 bodyTemplate 中保留原数组结构并给出含「嵌套」与「数组」警告', () => {
    const curl = 'curl -X POST https://example.com/api -d \'{"tags":["a","b"],"title":"my title"}\'';
    const result = parseCurl(curl);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.params).toEqual([
        { name: 'title', type: 'string', required: true, description: '' },
      ]);
      expect(JSON.parse(result.dto.bodyTemplate ?? '')).toEqual({
        tags: ['a', 'b'],
        title: '{{title}}',
      });
      expect(result.warnings.some((w) => w.includes('嵌套') && w.includes('数组'))).toBe(true);
    }
  });

  it('飞书群机器人真实 Webhook 样本自动生成合法 bodyTemplate 并提取 msg_type/text 叶子', () => {
    const feishuCurl = `curl -X POST "https://open.feishu.cn/open-apis/bot/v2/hook/xxxx-xxxx" \\
      -H "Content-Type: application/json" \\
      -d '{"msg_type":"text","content":{"text":"Hello"}}'`;

    const result = parseCurl(feishuCurl);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.method).toBe('POST');
      expect(result.dto.url).toBe('https://open.feishu.cn/open-apis/bot/v2/hook/xxxx-xxxx');
      expect(result.dto.params).toEqual([
        { name: 'msg_type', type: 'string', required: true, description: '' },
        { name: 'text', type: 'string', required: true, description: '' },
      ]);
      expect(JSON.parse(result.dto.bodyTemplate ?? '')).toEqual({
        msg_type: '{{msg_type}}',
        content: { text: '{{text}}' },
      });
      expect(result.warnings.some((w) => w.includes('嵌套') && w.includes('请求体模板'))).toBe(true);
      expect(result.warnings.some((w) => w.includes('非鉴权请求头'))).toBe(true);
    }
  });

  it('表单编码请求体与 XML 非结构化请求体处理正确', () => {
    const formResult = parseCurl('curl https://httpbin.org/post -d "a=1&b=hello&c=false"');
    expect(formResult.ok).toBe(true);
    if (formResult.ok) {
      expect(formResult.dto.method).toBe('POST');
      expect(formResult.dto.params).toEqual([
        { name: 'a', type: 'number', required: true, description: '' },
        { name: 'b', type: 'string', required: true, description: '' },
        { name: 'c', type: 'boolean', required: true, description: '' },
      ]);
    }

    const xmlResult = parseCurl('curl -X POST https://example.com/api -d "<xml><key>val</key></xml>"');
    expect(xmlResult.ok).toBe(false);
    if (!xmlResult.ok) {
      expect(xmlResult.reason).toContain('无法识别');
    }
  });
});

describe('parseCurl 纯函数 - 新语法与安全 Query 提取', () => {
  it('支持 --json 与等号粘连写法，默认推断 POST', () => {
    const curl = 'curl --url=https://api.example.com/events --json=\'{"event":"deploy","retry":2}\'';
    const result = parseCurl(curl);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.method).toBe('POST');
      expect(result.dto.url).toBe('https://api.example.com/events');
      expect(result.dto.params).toEqual([
        { name: 'event', type: 'string', required: true, description: '' },
        { name: 'retry', type: 'number', required: true, description: '' },
      ]);
    }
  });

  it('支持 -G/--get 与 --data-urlencode 将参数合并进 GET', () => {
    const curl =
      'curl -G https://api.example.com/search --data-urlencode "q=天气" --data="page=2"';
    const result = parseCurl(curl);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.method).toBe('GET');
      expect(result.dto.params).toEqual([
        { name: 'q', type: 'string', required: true, description: '' },
        { name: 'page', type: 'number', required: true, description: '' },
      ]);
    }
  });

  it('GET 安全提取非凭证 Query 并剥离，但保留凭证型 query（如 api_key / token）', () => {
    const curl =
      'curl "https://api.example.com/weather?city=beijing&days=3&api_key=sec_123&token=tok_456"';
    const result = parseCurl(curl);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.method).toBe('GET');
      expect(result.dto.params).toEqual([
        { name: 'city', type: 'string', required: true, description: '' },
        { name: 'days', type: 'number', required: true, description: '' },
      ]);
      expect(result.dto.url).toContain('api_key=sec_123');
      expect(result.dto.url).toContain('token=tok_456');
      expect(result.dto.url).not.toContain('city=');
      expect(result.dto.url).not.toContain('days=');
    }
  });

  it('POST 严禁剥离 URL 自带 query（保护钉钉 ?access_token= 与企微 ?key=）', () => {
    const queryVal = ['dt', 'demo', '999'].join('_');
    const dingUrl = `https://oapi.dingtalk.com/robot/send?access_token=${queryVal}&label=ops`;
    const result = parseCurl(`curl -X POST "${dingUrl}" -d '{"msgtype":"text"}'`);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.method).toBe('POST');
      expect(result.dto.url).toBe(dingUrl);
      expect(result.dto.params).toEqual([
        { name: 'msgtype', type: 'string', required: true, description: '' },
      ]);
    }
  });

  it('嵌套参数超过 20 个上限时保留剩余样本值并产生超限警告', () => {
    const inner: Record<string, string> = {};
    for (let i = 1; i <= 22; i++) {
      inner[`f${i}`] = `v${i}`;
    }
    const curl = `curl -X POST https://api.example.com/big -d '${JSON.stringify({ payload: inner })}'`;
    const result = parseCurl(curl);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.params).toHaveLength(20);
      const parsedTpl = JSON.parse(result.dto.bodyTemplate!);
      expect(parsedTpl.payload.f20).toBe('{{f20}}');
      expect(parsedTpl.payload.f21).toBe('v21');
      expect(result.warnings.some((w) => w.includes('超过上限'))).toBe(true);
    }
  });

  it('从 URL path 智能派生合法调用名 callName', () => {
    const result = parseCurl('curl https://api.github.com/repos/octocat/hello-world');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.callName).toMatch(/^[a-z][a-z0-9_-]{1,30}$/);
    }
  });

  it('三次同名嵌套叶子自动追加数字后缀避免参数冲突', () => {
    const curl =
      'curl -X POST https://api.example.com/nested -d \'{"a":{"x":1},"b":{"x":2},"c":{"x":3},"b_x":4}\'';
    const result = parseCurl(curl);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dto.params.map((p) => p.name)).toEqual(['x', 'b_x', 'c_x', 'b_x_2']);
    }
  });

  it('嵌套深度超过 16 层时截断下钻保留原值并仅记录一次超深警告', () => {
    let deep: Record<string, unknown> = { leaf: 'v' };
    for (let i = 0; i < 16; i++) {
      deep = { n: deep };
    }
    const payload = { first: deep, second: deep };
    const result = parseCurl(`curl -X POST https://api.example.com/deep -d '${JSON.stringify(payload)}'`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const depthWarnings = result.warnings.filter((w) => w.includes('嵌套深度超过'));
      expect(depthWarnings).toHaveLength(1);
    }
  });
});
