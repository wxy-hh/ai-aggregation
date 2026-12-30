import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import assert from 'node:assert/strict';
import { build } from '../../../node_modules/.pnpm/node_modules/esbuild';
import { createRunRegistry } from '../../../apps/web/src/app/api/chat/_lib/agent/run-registry';
import { createRunSubscriptionStream } from '../../../apps/web/src/app/api/chat/_lib/agent/run-stream';
import { createAgentResumeHandler } from '../../../apps/web/src/app/api/chat/_lib/agent-resume';
import { encodeSseEvent } from '../../../apps/web/src/app/api/chat/_lib/sse';
import { parseDocument } from '../../../apps/worker/src/workers/rag-index/parser';

const output = '.scratch/kb-reliability';
const userId = 'bench';
const first = encodeSseEvent({ type: 'text-delta', text: '上半段' });
const last = encodeSseEvent({ type: 'text-delta', text: '下半段' });
const end = encodeSseEvent({ type: 'stream_end', outcome: 'success' });
const fixtures = ['甲区正常数据', '乙区正常数据', '丙区正常数据'];

// 页面仅替代认证、存储和展示，重连、SSE 解码、终态和服务端运行日志直接复用仓库实现。
async function bundle() {
  const built = await build({
    stdin: {
      contents: readFileSync('tooling/eval/kb-audit/client.mts', 'utf8'),
      resolveDir: __dirname,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    plugins: [
      {
        name: '离线会话',
        setup(b) {
          b.onResolve({ filter: /^@\/lib\/api\/client$|^sonner$/ }, (args) => ({
            path: args.path,
            namespace: 'test',
          }));
          b.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
            contents:
              'export const authFetch=(...args)=>fetch(...args); export const toast=()=>{};',
          }));
        },
      },
    ],
  });
  return built.outputFiles[0].text;
}

async function main() {
  const client = await bundle();
  const browser = await chromium.launch({ headless: true });
  let registry = createRunRegistry();
  let active;
  let pipe;
  let starts = 0;
  let attaches = 0;
  let calls = 0;
  let currentVersion = 1;
  const records = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    res.setHeader('Cache-Control', 'no-store');
    const stream = (body) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const input = Readable.fromWeb(body);
      res.once('close', () => input.destroy());
      input.pipe(res);
    };
    if (url.pathname === '/start') {
      starts++;
      active = registry.start({ userId, conversationId: String(starts) });
      active.append(first);
      pipe = res;
      stream(
        createRunSubscriptionStream({ registry, runId: active.runId, userId, resumed: false })
      );
    } else if (url.pathname === '/api/chat/agent/resume') {
      attaches++;
      const response = await createAgentResumeHandler({
        runRegistry: registry,
        getUser: async () => ({ id: userId }),
      })(new Request(url));
      if (response.ok) stream(response.body);
      else {
        res.writeHead(response.status);
        res.end(await response.text());
      }
    } else if (url.pathname === '/plain') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(first);
      if (url.searchParams.has('partial'))
        res.write(encodeSseEvent({ type: 'stream_end', outcome: 'partial' }));
      res.end();
    } else if (url.pathname === '/parse') {
      if (Number(url.searchParams.get('v')) !== currentVersion) {
        res.writeHead(409);
        res.end();
        return;
      }
      const indexes = url.searchParams.has('one') ? [1] : [0, 1, 2];
      const failed = [];
      for (const i of indexes) {
        calls++;
        // 首轮第二分区模拟空响应，重试时上游恢复。
        const text = i === 1 && url.searchParams.has('fail') ? '' : fixtures[i];
        try {
          await parseDocument(Buffer.from(text), '分区.txt', 'txt');
        } catch {
          failed.push(i + 1);
        }
      }
      res.end(JSON.stringify({ failed }));
    } else if (url.pathname === '/app.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(client);
    } else {
      res.setHeader('Content-Type', 'text/html;charset=utf-8');
      res.end(
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:17px system-ui;max-width:38rem;margin:2rem auto;padding:1rem}button{min-height:44px;margin:6px;font:inherit}</style><main><h1>回答恢复与分区诊断</h1><p id="answer"></p><p role="status"></p><section></section></main><script src="/app.js"></script>'
      );
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    for (const scenario of ['断网', '刷新', '重启', '中断', '部分', '整篇', '局部', '过期']) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      page.setDefaultTimeout(6500);
      const status = page.getByRole('status');
      const wait = async (text) => page.getByText(text, { exact: true }).waitFor();
      const before = [starts, attaches, calls];
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(origin + '/?case=' + encodeURIComponent(scenario));
      const start = performance.now();
      if (['断网', '刷新', '重启'].includes(scenario)) {
        await wait('上半段');
        if (scenario === '断网') {
          await page.context().setOffline(true);
          pipe.destroy();
          await wait('等待重连');
        }
        if (scenario === '重启') {
          registry = createRunRegistry();
          await page.reload();
        } else {
          if (scenario === '刷新') {
            const attached = page.waitForRequest((req) => req.url().includes('/agent/resume'));
            await page.reload();
            await attached;
          }
          active.append(last);
          active.append(end);
          active.finalize('completed');
          if (scenario === '断网') await page.context().setOffline(false);
        }
        await wait(scenario === '重启' ? '任务已不可用' : '已重建');
        assert.equal(
          await page.locator('#answer').innerText(),
          scenario === '重启' ? '上半段' : '上半段下半段'
        );
        assert.equal(starts - before[0], 1);
      } else if (['中断', '部分'].includes(scenario)) {
        await wait(scenario === '部分' ? '正常收尾' : '收到中断错误');
      } else {
        await wait('第 2 区失败，共 3 区');
        if (scenario === '过期') currentVersion++;
        await page.getByRole('button').click();
        await wait(scenario === '过期' ? '版本已变更' : '3 区已就绪');
        assert.equal(calls - before[2], scenario === '过期' ? 3 : scenario === '整篇' ? 6 : 4);
      }
      assert.deepEqual(errors, []);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      assert.equal(overflow, false);
      records.push({
        scenario,
        status: await status.innerText(),
        text: await page.locator('#answer').innerText(),
        starts: starts - before[0],
        resumes: attaches - before[1],
        parserCalls: calls - before[2],
        ms: Math.round(performance.now() - start),
        overflow,
      });
      await page.close();
    }
    mkdirSync(output, { recursive: true });
    writeFileSync(output + '/browser.json', JSON.stringify(records, null, 2));
    console.log(JSON.stringify(records));
  } finally {
    server.closeAllConnections();
    server.close();
    await browser.close();
  }
}
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
