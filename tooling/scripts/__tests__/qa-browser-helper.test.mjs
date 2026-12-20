import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { readFile, mkdtemp, mkdir, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

// 仓库级薄浏览器辅助模块的公开接口测试：只验证通用机制，不绑定任何业务选择器
const HELPER = new URL('../qa-browser-helper.mjs', import.meta.url);

function geometry(target = '#target', overrides = {}) {
  return {
    target,
    rect: { x: 10, y: 20, width: 120, height: 80 },
    hit: target,
    ...overrides,
  };
}

test('TC05-1 仓库根解析不受 cwd 影响', async () => {
  const { resolveRepoRoot } = await import(HELPER.href);
  const previous = process.cwd();
  try {
    process.chdir('/');
    const root = resolveRepoRoot();
    assert.equal(
      path.resolve(root, 'tooling/scripts/qa-browser-helper.mjs'),
      fileURLToPath(HELPER),
    );
  } finally {
    process.chdir(previous);
  }
});

test('TC05-2 acquireQaPage 按 ownership 接管或新建页面', async () => {
  const { acquireQaPage } = await import(HELPER.href);
  const page = { label: 'p1' };
  const calls = [];
  const makeApi = (spaces) => ({
    listTaskSpaces: async () => spaces,
    taskSpace: async (id) => {
      calls.push(['taskSpace', id]);
      return { pages: async () => [], newPage: async () => page };
    },
    claimTaskSpace: async (id) => {
      calls.push(['claimTaskSpace', id]);
      return { pages: async () => [page], newPage: async () => page };
    },
    takeOverTaskSpace: async (id) => {
      calls.push(['takeOverTaskSpace', id]);
      return { pages: async () => [page], newPage: async () => page };
    },
  });

  const created = await acquireQaPage(makeApi([]), { spaceName: 'qa' });
  assert.deepEqual(calls.at(-1), ['taskSpace', 'qa']);
  assert.equal(created.page, page);

  calls.length = 0;
  await acquireQaPage(makeApi([{ id: 1, name: 'qa', ownership: 'user' }]), { spaceName: 'qa' });
  assert.deepEqual(calls, [['claimTaskSpace', 1]]);

  calls.length = 0;
  await acquireQaPage(makeApi([{ id: 2, name: 'qa', ownership: 'agentDelegatedToUser' }]), { spaceName: 'qa' });
  assert.deepEqual(calls, [['takeOverTaskSpace', 2]]);
});

test('TC03 显式目标在硬断言后按同一目标执行元素截图', async () => {
  const { captureTargetGeometry } = await import(HELPER.href);
  const calls = [];
  const page = {
    evaluate: async (probe, target) => {
      calls.push(['evaluate', target]);
      return probe(target);
    },
    locator: () => ({
      screenshot: async (options) => calls.push(['screenshot', options]),
    }),
  };
  const result = await captureTargetGeometry(page, {
    target: '#target',
    screenshotPath: 'shot.png',
    probe: (target) => geometry(target),
    assert: (value) => assert.equal(value.rect.width, 120),
  });
  assert.equal(result.target, '#target');
  assert.deepEqual(calls, [
    ['evaluate', '#target'],
    ['screenshot', { path: 'shot.png' }],
  ]);
});

test('TC03 目标不一致、矩形无效或硬断言失败均不截图', async () => {
  const { captureTargetGeometry } = await import(HELPER.href);
  for (const mode of ['mismatch', 'invalid', 'assert']) {
    const calls = [];
    const page = {
      evaluate: async () => mode === 'mismatch'
        ? geometry('#other')
        : geometry('#target', mode === 'invalid' ? { rect: { x: 0, y: 0, width: 0, height: 80 } } : {}),
      screenshot: async () => calls.push(['screenshot']),
    };
    await assert.rejects(captureTargetGeometry(page, {
      target: '#target',
      screenshotPath: 'shot.png',
      probe: () => {},
      assert: () => {
        if (mode === 'assert') throw new Error('几何未通过');
      },
    }));
    assert.deepEqual(calls, [], mode);
  }
});

test('TC03 缺少 target、probe 或 assert 时立即拒绝', async () => {
  const { captureTargetGeometry, captureMobileGeometry } = await import(HELPER.href);
  for (const options of [
    { screenshotPath: 'shot.png', probe: () => {}, assert: () => {} },
    { target: '#target', screenshotPath: 'shot.png', assert: () => {} },
    { target: '#target', screenshotPath: 'shot.png', probe: () => {} },
  ]) {
    await assert.rejects(captureTargetGeometry({}, options), /视觉目标|probe|几何硬断言/);
  }
  const calls = [];
  await assert.rejects(captureMobileGeometry({
    cdp: async () => calls.push(['cdp']),
  }, { screenshotPath: 'shot.png', probe: () => {}, assert: () => {} }), /视觉目标/);
  assert.deepEqual(calls, []);
});

test('TC05-3 移动视口复用显式目标截图并在失败后复位', async () => {
  const { captureMobileGeometry } = await import(HELPER.href);
  const log = [];
  const page = {
    cdp: async (method, params) => log.push(['cdp', method, params.width]),
    evaluate: async (probe, target) => {
      log.push(['evaluate', target]);
      return { ...geometry(target), scrollWidth: 375 };
    },
    locator: () => ({
      screenshot: async (options) => log.push(['screenshot', options]),
    }),
  };

  const result = await captureMobileGeometry(page, {
    target: '#target',
    screenshotPath: 'shot.png',
    probe: (target) => geometry(target),
    assert: (value) => assert.equal(value.scrollWidth, 375),
  });
  assert.equal(result.target, '#target');
  assert.deepEqual(log.map((item) => item[0]), ['cdp', 'evaluate', 'screenshot', 'cdp']);
  assert.equal(log[0][2], 375);
  assert.equal(log[1][1], '#target');
  assert.deepEqual(log[2][1], { path: 'shot.png' });
  assert.equal(log[3][2], 0);

  const failedLog = [];
  const failingPage = {
    cdp: async (method, params) => failedLog.push(['cdp', params.width]),
    evaluate: async () => {
      failedLog.push(['evaluate']);
      return { ...geometry(), scrollWidth: 500 };
    },
    screenshot: async () => failedLog.push(['screenshot']),
  };
  await assert.rejects(captureMobileGeometry(failingPage, {
    target: '#target',
    screenshotPath: 'shot.png',
    probe: (target) => geometry(target),
    assert: (value) => assert.equal(value.scrollWidth, 375),
  }));
  assert.deepEqual(failedLog.map((item) => item[0]), ['cdp', 'evaluate', 'cdp']);
  assert.equal(failedLog.at(-1)[1], 0);

  const screenshotFailureLog = [];
  const screenshotFailingPage = {
    cdp: async (method, params) => screenshotFailureLog.push(['cdp', params.width]),
    evaluate: async (probe, target) => {
      screenshotFailureLog.push(['evaluate']);
      return probe(target);
    },
    screenshot: async () => {
      screenshotFailureLog.push(['screenshot']);
      throw new Error('截图失败');
    },
  };
  await assert.rejects(captureMobileGeometry(screenshotFailingPage, {
    target: '#target',
    screenshotPath: 'shot.png',
    probe: (target) => geometry(target),
    assert: () => {},
  }), /截图失败/);
  assert.deepEqual(screenshotFailureLog.map((item) => item[0]), ['cdp', 'evaluate', 'screenshot', 'cdp']);
  assert.equal(screenshotFailureLog.at(-1)[1], 0);
});

test('TC09-1 QA 过程脚本可解析根级 Playwright 直接依赖', async () => {
  const { resolveRepoRoot } = await import(HELPER.href);
  const scriptRequire = createRequire(path.join(resolveRepoRoot(), '.scratch/feature/scripts/probe.mjs'));
  const { chromium } = scriptRequire('playwright');
  assert.equal(typeof chromium.launch, 'function');
});

// 注：ADR-0075 决策 3-A 已淘汰 templates/*.mjs 镜像，安装器直接单源复制 tooling/scripts/qa-browser-helper.mjs

test('TC09-3 几何断言必填且等待异步断言成功后才截图', async () => {
  const { captureMobileGeometry } = await import(HELPER.href);
  const asyncAssertLog = [];
  const asyncPage = {
    cdp: async (method, params) => asyncAssertLog.push(['cdp', params.width]),
    evaluate: async () => {
      asyncAssertLog.push(['evaluate']);
      return { ...geometry(), scrollWidth: 500 };
    },
    screenshot: async () => asyncAssertLog.push(['screenshot']),
  };
  await assert.rejects(captureMobileGeometry(asyncPage, {
    target: '#target',
    screenshotPath: 'shot.png',
    probe: (target) => geometry(target),
    assert: async (value) => {
      await Promise.resolve();
      assert.equal(value.scrollWidth, 375);
    },
  }));
  assert.deepEqual(asyncAssertLog.map((item) => item[0]), ['cdp', 'evaluate', 'cdp']);
});

test('P1-TC01-1 captureMobileGeometry 兼容仅提供 setViewportSize 的 Playwright Page 并在成功与异常时复位视口', async () => {
  const { captureMobileGeometry } = await import(HELPER.href);
  const events = [];
  let currentViewport = { width: 1280, height: 720 };
  const playwrightPage = {
    viewportSize: () => currentViewport,
    setViewportSize: async (size) => {
      events.push(['setViewportSize', size]);
      currentViewport = size;
    },
    evaluate: async (probe, target) => {
      events.push(['evaluate', target, currentViewport.width]);
      return probe(target);
    },
    locator: () => ({
      screenshot: async (options) => {
        events.push(['screenshot', options]);
      },
    }),
  };

  const result = await captureMobileGeometry(playwrightPage, {
    target: '#mobile-card',
    screenshotPath: 'mobile.png',
    probe: (target) => ({ ...geometry(target), scrollWidth: currentViewport.width }),
    assert: (value) => assert.equal(value.scrollWidth, 375),
  });
  assert.equal(result.target, '#mobile-card');
  assert.deepEqual(events[0], ['setViewportSize', { width: 375, height: 667 }]);
  assert.deepEqual(events[1], ['evaluate', '#mobile-card', 375]);
  assert.equal(events[2][0], 'screenshot');
  assert.deepEqual(events[3], ['setViewportSize', { width: 1280, height: 720 }]);
  assert.deepEqual(currentViewport, { width: 1280, height: 720 });

  // 断言失败时 finally 同样恢复原始视口且不截图
  const failEvents = [];
  let failViewport = { width: 1440, height: 900 };
  const failingPlaywrightPage = {
    viewportSize: () => failViewport,
    setViewportSize: async (size) => {
      failEvents.push(['setViewportSize', size]);
      failViewport = size;
    },
    evaluate: async () => {
      failEvents.push(['evaluate']);
      return { ...geometry('#mobile-card'), scrollWidth: 500 };
    },
    screenshot: async () => failEvents.push(['screenshot']),
  };
  await assert.rejects(captureMobileGeometry(failingPlaywrightPage, {
    target: '#mobile-card',
    screenshotPath: 'mobile.png',
    probe: (target) => geometry(target),
    assert: (value) => assert.equal(value.scrollWidth, 375),
  }));
  assert.deepEqual(failEvents.map((item) => item[0]), ['setViewportSize', 'evaluate', 'setViewportSize']);
  assert.deepEqual(failViewport, { width: 1440, height: 900 });

  // 截图抛错时 finally 同样恢复原始视口
  const shotFailEvents = [];
  let shotViewport = { width: 1366, height: 768 };
  const shotFailingPage = {
    viewportSize: () => shotViewport,
    setViewportSize: async (size) => {
      shotFailEvents.push(['setViewportSize', size]);
      shotViewport = size;
    },
    evaluate: async (probe, target) => {
      shotFailEvents.push(['evaluate']);
      return probe(target);
    },
    screenshot: async () => {
      shotFailEvents.push(['screenshot']);
      throw new Error('Playwright 截图失败');
    },
  };
  await assert.rejects(captureMobileGeometry(shotFailingPage, {
    target: '#mobile-card',
    screenshotPath: 'mobile.png',
    probe: (target) => geometry(target),
    assert: () => {},
  }), /Playwright 截图失败/);
  assert.deepEqual(shotFailEvents.map((item) => item[0]), ['setViewportSize', 'evaluate', 'screenshot', 'setViewportSize']);
  assert.deepEqual(shotViewport, { width: 1366, height: 768 });
});

test('P1-TC01-2 captureMobileGeometry 在缺少 cdp 与 setViewportSize 时抛 TypeError', async () => {
  const { captureMobileGeometry } = await import(HELPER.href);
  const unsupportedPage = {
    evaluate: async (probe, target) => probe(target),
    screenshot: async () => {},
  };
  await assert.rejects(
    captureMobileGeometry(unsupportedPage, {
      target: '#mobile-card',
      screenshotPath: 'mobile.png',
      probe: (target) => geometry(target),
      assert: () => {},
    }),
    (err) => err instanceof TypeError && /page\.cdp/.test(err.message) && /setViewportSize/.test(err.message),
  );
});

// ─────────── v4.1 · TC05 阶段 5 通用浏览器黑匣子诊断（US-5） ───────────

/** 可控 Playwright 替身：on/off/emit 驱动事件，url/viewportSize/evaluate/screenshot 可注入。 */
function fakePlaywrightPage(overrides = {}) {
  const handlers = new Map();
  return {
    on(event, fn) { (handlers.get(event) ?? handlers.set(event, []).get(event)).push(fn); },
    off(event, fn) {
      const list = handlers.get(event) ?? [];
      handlers.set(event, list.filter((x) => x !== fn));
    },
    emit(event, payload) { for (const fn of handlers.get(event) ?? []) fn(payload); },
    url: () => 'https://app.example/page?access_token=SECRET123456789012345678', // qa-lint-ignore CREDENTIAL_LEAK
    viewportSize: () => ({ width: 390, height: 844 }),
    evaluate: async () => [],
    screenshot: async ({ path: p }) => { await writeFile(p, 'fake-png'); },
    ...overrides,
  };
}

async function fakeFeature(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-diag-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'scripts'), { recursive: true });
  await mkdir(path.join(dir, 'screenshots'), { recursive: true });
  await writeFile(path.join(dir, 'spec.md'), '# 测试夹具\n## 交付命令\n构建豁免：单测\n```bash\npnpm test\n```\n');
  await writeFile(path.join(dir, 'scripts', 'tc01.mjs'), 'console.log("ok");\n');
  await writeFile(path.join(dir, 'screenshots', 'TC01.png'), 'png1');
  return dir;
}

async function diagFiles(feature) {
  const debug = path.join(feature, '_qa', 'debug');
  return (await readdir(debug).catch(() => [])).filter((f) => f.startsWith('diagnostic-'));
}

test('V4.1-TC05-1 失败态落盘诊断、成功态不落盘（双态）；含 URL/视口/响应/报错/元素/截图路径', async (t) => {
  const { withFailureDiagnostics } = await import(HELPER.href);
  const feature = await fakeFeature(t);
  const page = fakePlaywrightPage({
    evaluate: async (fn) => {
      // DOM 摘要回调在替身里以字符串形态出现，直接返回可控元素列表
      return String(fn).includes('querySelectorAll')
        ? [{ role: 'button', ariaLabel: '提交', placeholder: '', visible: true }]
        : 'https://app.example/page';
    },
  });
  let thrown = null;
  try {
    await withFailureDiagnostics(page, () => {
      // 事件必须在 fn 内触发：监听器在包装器内部挂载，挂之前 emit 会丢事件
      page.emit('response', { status: () => 500, url: () => 'https://api.example/fail', text: () => 'internal error' });
      page.emit('console', { type: () => 'error', text: () => 'Uncaught TypeError: boom' });
      page.emit('pageerror', { stack: 'Error: crash\n at foo (/app/x.js:1:1)' });
      throw new Error('assert failed');
    }, { featureDir: feature });
  } catch (e) { thrown = e; }
  assert.match(String(thrown?.message), /assert failed/, '包装器必须重抛原错误');

  const files = await diagFiles(feature);
  assert.equal(files.length, 1, '失败态未落盘唯一诊断文件');
  const text = await readFile(path.join(feature, '_qa', 'debug', files[0]), 'utf8');
  assert.match(text, /当前 URL/, '缺当前 URL');
  assert.match(text, /390x844/, '缺视口');
  assert.match(text, /500/, '缺失败状态码');
  assert.match(text, /api\.example\/fail/, '缺失败 URL');
  assert.match(text, /Uncaught TypeError|crash/, '缺 console/pageerror 报错');
  assert.match(text, /role=button|aria-label=提交/, '缺可见交互元素摘要');
  assert.match(text, /failure-.*\.png/, '缺失败截图路径');

  // 成功态：fn 正常返回，不得落盘任何诊断
  const feature2 = await fakeFeature(t);
  const page2 = fakePlaywrightPage();
  const result = await withFailureDiagnostics(page2, async () => 'PASS', { featureDir: feature2 });
  assert.equal(result, 'PASS', '成功态应原样返回 fn 结果');
  assert.equal((await diagFiles(feature2)).length, 0, '成功态不应落盘诊断');
});

test('V4.1-C2 Playwright 响应体为 Promise 时落盘真实文本、rejected Promise 不崩溃不掩盖原失败', async (t) => {
  const { withFailureDiagnostics } = await import(HELPER.href);
  const feature = await fakeFeature(t);
  const page = fakePlaywrightPage();
  let thrown = null;
  try {
    await withFailureDiagnostics(page, () => {
      // 真实 Playwright Response.text() 返回 Promise（resolve 成字符串）
      page.emit('response', {
        status: () => 500, url: () => 'https://api.example/promise-body',
        text: async () => 'PROMISE_BODY_TEXT_12345',
      });
      // 响应体不可读时 Playwright 抛 rejected promise：不得形成未处理拒绝、不得替换原断言失败
      page.emit('response', {
        status: () => 502, url: () => 'https://api.example/rejected-body',
        text: async () => { throw new Error('body not available'); },
      });
      throw new Error('ORIGINAL_ASSERT_FAILURE');
    }, { featureDir: feature });
  } catch (e) { thrown = e; }
  assert.match(String(thrown?.message), /ORIGINAL_ASSERT_FAILURE/, '必须重抛原始断言失败，不得被响应体异常替换');
  const text = await readFile(path.join(feature, '_qa', 'debug', (await diagFiles(feature))[0]), 'utf8');
  assert.doesNotMatch(text, /\[object Promise\]/, '响应体 Promise 未 await，落盘成了 [object Promise]');
  assert.match(text, /PROMISE_BODY_TEXT_12345/, 'Promise 形态的响应体真实文本未进入诊断');
  assert.match(text, /rejected-body/, 'rejected 响应体对应的状态码/URL 仍应保留');
});

test('V4.1-TC05-2 Playwright 分支采满 5 条上限；注入 0 条为明确空说明', async (t) => {
  const { withFailureDiagnostics } = await import(HELPER.href);
  const feature = await fakeFeature(t);
  const page = fakePlaywrightPage();
  try {
    await withFailureDiagnostics(page, () => {
      for (let i = 0; i < 7; i += 1) {
        page.emit('response', { status: () => 400 + i, url: () => `https://api.example/r${i}`, text: () => `body${i}` });
        page.emit('console', { type: () => 'error', text: () => `err-${i}` });
      }
      throw new Error('x');
    }, { featureDir: feature });
  } catch { /* 预期 */ }
  const files = await diagFiles(feature);
  const text = await readFile(path.join(feature, '_qa', 'debug', files[0]), 'utf8');
  // 最近 5 条：保留 r2..r6，r0/r1 被淘汰（只针对响应 URL，避免误伤全文偶然字符）
  assert.doesNotMatch(text, /https:\/\/api\.example\/r[01]\b/, '诊断含超出最近 5 条的旧响应');
  assert.match(text, /r2/, '缺 r2');
  assert.match(text, /r6/, '缺 r6（最近一条）');
  const respLines = text.split('\n').filter((l) => l.startsWith('- ') && /api\.example\/r/.test(l));
  assert.equal(respLines.length, 5, `响应段应恰为 5 条，实际 ${respLines.length}`);
  const errLines = text.split('\n').filter((l) => l.startsWith('- err-'));
  assert.equal(errLines.length, 5, `报错段应恰为 5 条，实际 ${errLines.length}`);

  // 注入 0 条：相应段为明确空说明而非编造条目
  const feature2 = await fakeFeature(t);
  const page2 = fakePlaywrightPage();
  try { await withFailureDiagnostics(page2, () => { throw new Error('x'); }, { featureDir: feature2 }); } catch { /* 预期 */ }
  const text2 = await readFile(path.join(feature2, '_qa', 'debug', (await diagFiles(feature2))[0]), 'utf8');
  assert.match(text2, /## 最近 5 条 HTTP>=400 响应\n（无）/, '0 条响应未写明空说明');
  assert.match(text2, /## 最近 5 条 console\/pageerror 报错\n（无）/, '0 条报错未写明空说明');
});

test('V4.1-TC05-3 诊断文本统一 redactSensitiveText 掩码、不含请求/响应头、响应体只截 250 字', async (t) => {
  const { withFailureDiagnostics } = await import(HELPER.href);
  const { redactSensitiveText } = await import(new URL('../qa/falsify.mjs', import.meta.url).href);
  const feature = await fakeFeature(t);
  const longBody = 'A'.repeat(400);
  const page = fakePlaywrightPage({
    url: () => 'https://app.example/p?access_token=SECRET123456789012345678', // qa-lint-ignore CREDENTIAL_LEAK
    evaluate: async (fn) => (String(fn).includes('querySelectorAll')
      ? [{ role: 'link', ariaLabel: 'x', placeholder: '', visible: true }]
      : 'https://app.example/p'),
  });
  try {
    await withFailureDiagnostics(page, () => {
      page.emit('response', { status: () => 500, url: () => 'https://api.example/f?refresh_token=tok_abcdefghijklmnop', text: () => longBody }); // qa-lint-ignore CREDENTIAL_LEAK
      page.emit('console', { type: () => 'error', text: () => 'Set-Cookie: sid=abc; Authorization: Bearer sk-1234567890abcdefghijklmnop' }); // qa-lint-ignore CREDENTIAL_LEAK
      throw new Error('x');
    }, { featureDir: feature });
  } catch { /* 预期 */ }
  const text = await readFile(path.join(feature, '_qa', 'debug', (await diagFiles(feature))[0]), 'utf8');
  // URL 查询串与高熵令牌堆栈被掩码
  assert.match(text, /\[REDACTED\]/, '整段未执行 redactSensitiveText 掩码');
  assert.doesNotMatch(text, /SECRET123456789012345678/, 'URL 查询串令牌未掩码');
  assert.doesNotMatch(text, /tok_abcdefghijklmnop/, 'refresh_token 未掩码');
  // 与同口径函数结果一致（整段统一一次）
  assert.equal(text, redactSensitiveText(text), '落盘文本应是 redactSensitiveText 的不动点');
  // 绝不打印请求/响应头字面量（掩码后可能仍含 Set-Cookie: 前缀，但值必须被掩码）
  assert.doesNotMatch(text, /Bearer sk-1234567890abcdefghijklmnop/, 'Authorization Bearer 令牌未掩码');
  // 响应体只截前 250 字
  const bodySeg = text.match(/body\(250\): (A*)/);
  assert.ok(bodySeg, '缺响应体片段');
  assert.ok(bodySeg[1].length <= 250, `响应体超过 250 字：${bodySeg[1].length}`);
});

test('V4.1-TC05-4 ego 分支 Network.enable 失败降级 performance、不劫持 fetch；可订阅时采响应体', async (t) => {
  const { withFailureDiagnostics } = await import(HELPER.href);
  // 降级态：cdp 的 send 仅支持 Emulation.setDeviceMetricsOverride，Network.enable 抛错
  const feature = await fakeFeature(t);
  const page = {
    cdp: async () => ({ send: async (method) => { if (method === 'Network.enable') throw new Error('unsupported'); }, on: () => {} }),
    evaluate: async (fn) => {
      const s = String(fn);
      if (s.includes('performance')) return [{ url: 'https://api.example/ego-fail', status: 503 }];
      if (s.includes('querySelectorAll')) return [{ role: 'button', ariaLabel: '提交', placeholder: '', visible: true }];
      if (s.includes('location.href')) return 'https://app.example/ego';
      return { width: 390, height: 844 };
    },
    screenshot: async () => {},
  };
  try { await withFailureDiagnostics(page, () => { throw new Error('x'); }, { featureDir: feature }); } catch { /* 预期 */ }
  const text = await readFile(path.join(feature, '_qa', 'debug', (await diagFiles(feature))[0]), 'utf8');
  assert.match(text, /503/, '降级态缺失败状态码');
  assert.match(text, /ego-fail/, '降级态缺失败 URL');
  assert.match(text, /ego-browser/, '未标明 ego 分支');
  assert.match(text, /role=button/, '降级态缺 DOM 可见交互元素');
  assert.doesNotMatch(text, /window\.fetch|RESPONSE_INJECTION/, '诊断不应劫持 window.fetch');
  // 不劫持 fetch：源码中不出现改写 window.fetch 的赋值
  const helperSrc = await readFile(HELPER, 'utf8');
  assert.doesNotMatch(helperSrc, /window\.fetch\s*=/, '辅助模块不得劫持 window.fetch');

  // 可订阅态：Network.enable 成功 + 触发 responseReceived，采到响应体
  const feature2 = await fakeFeature(t);
  let received = null;
  const page2 = {
    cdp: async () => ({
      send: async (method, params) => (method === 'Network.getResponseBody' ? { body: 'ego-body' } : {}),
      on: (event, fn) => { if (event === 'Network.responseReceived') received = fn; },
    }),
    evaluate: async () => [],
  };
  try {
    await withFailureDiagnostics(page2, async () => {
      // cdp 监听在包装器挂好、fn 执行前已注册；须在 fn 内触发，诊断落盘才采得到
      if (typeof received === 'function') {
        await received({ response: { status: 502, url: 'https://api.example/ego-ok' }, requestId: '1' });
      }
      throw new Error('x');
    }, { featureDir: feature2 });
  } catch { /* 预期 */ }
  const text2 = await readFile(path.join(feature2, '_qa', 'debug', (await diagFiles(feature2))[0]), 'utf8');
  assert.match(text2, /502/, '可订阅态缺状态码');
  assert.match(text2, /ego-ok/, '可订阅态缺 URL');
  assert.match(text2, /ego-body/, '可订阅态未采到响应体');
});

test('V4.1-TC05-5 _qa/debug/ 写入前后代码作用域 computeCodeTreeOid 逐字不变，修改源码改变指纹', async (t) => {
  const { withFailureDiagnostics } = await import(HELPER.href);
  const { computeCodeTreeOid } = await import(new URL('../qa/core-git.mjs', import.meta.url).href);
  const { execFileSync } = await import('node:child_process');
  const osMod = await import('node:os');
  const tmpRepo = await mkdtemp(path.join(osMod.default.tmpdir(), 'qa-bh-oid-'));
  t.after(() => rm(tmpRepo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-b', 'main'], { cwd: tmpRepo });
  execFileSync('git', ['config', 'user.email', 'qa@example.com'], { cwd: tmpRepo });
  execFileSync('git', ['config', 'user.name', 'QA'], { cwd: tmpRepo });
  await mkdir(path.join(tmpRepo, 'src'), { recursive: true });
  await writeFile(path.join(tmpRepo, 'src', 'index.ts'), 'export const v = 1;\n');
  execFileSync('git', ['add', '.'], { cwd: tmpRepo });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpRepo });

  const feature = path.join(tmpRepo, '.scratch', 'demo');
  await mkdir(path.join(feature, '_qa', 'debug'), { recursive: true });
  const before = await computeCodeTreeOid(tmpRepo, ['src']);
  const page = fakePlaywrightPage();
  try { await withFailureDiagnostics(page, () => { throw new Error('x'); }, { featureDir: feature }); } catch { /* 预期 */ }
  assert.ok((await diagFiles(feature)).length > 0, '诊断未落盘');
  assert.equal(await computeCodeTreeOid(tmpRepo, ['src']), before, '_qa/debug/ 写入不应改变 codeTreeOid');

  // 边界正例：修改代码作用域内源码文件必须改变 codeTreeOid
  await writeFile(path.join(tmpRepo, 'src', 'index.ts'), 'export const v = 2;\n');
  assert.notEqual(await computeCodeTreeOid(tmpRepo, ['src']), before, '修改源码必须改变 codeTreeOid');
});

test('vNext2-Probes(P0-9 & P1-5): 在真实执行回调的 DOM 替身下验证探针逻辑与缺失 dev-port 兜底', async (t) => {
  const { assertTouchTargets44, assertMotionDefined, assertMediaUrlsValid, resolveBaseUrl } = await import(HELPER.href);
  const osMod = await import('node:os');

  async function withFakeDom(domImpl, fn) {
    const prev = {
      document: globalThis.document,
      getComputedStyle: globalThis.getComputedStyle,
      window: globalThis.window,
      location: globalThis.location,
    };
    Object.assign(globalThis, domImpl);
    try {
      return await fn({ evaluate: async (cb, arg) => cb(arg) });
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    }
  }

  const mkBtn = ({ w, h, afterW = null, afterH = null, testId = 'btn' }) => ({
    tagName: 'BUTTON',
    textContent: '操作',
    getAttribute: (k) => (k === 'data-testid' ? testId : null),
    getBoundingClientRect: () => ({ width: w, height: h }),
    _style: { visibility: 'visible', display: 'inline-flex' },
    _after: afterW ? { content: '""', position: 'absolute', width: `${afterW}px`, height: `${afterH}px` } : { content: 'none', position: 'static', width: '0px', height: '0px' },
  });

  // 1) assertTouchTargets44: 宽 44px 高 16px 的残缺伪元素必须被拦截（不能用 || 放行）
  await withFakeDom({
    document: { querySelectorAll: () => [mkBtn({ w: 24, h: 16, afterW: 44, afterH: 16, testId: 'bad-after' })] },
    getComputedStyle: (el, pseudo) => (pseudo === '::after' ? el._after : el._style),
  }, async (page) => {
    await assert.rejects(() => assertTouchTargets44(page), /TOUCH_TARGET_LT_44.*bad-after/);
  });

  await withFakeDom({
    document: { querySelectorAll: () => [mkBtn({ w: 28, h: 28, afterW: 44, afterH: 44 })] },
    getComputedStyle: (el, pseudo) => (pseudo === '::after' ? el._after : el._style),
  }, async (page) => {
    assert.deepEqual(await assertTouchTargets44(page), { ok: true, minPx: 44 });
  });

  // 2) assertMotionDefined: 空串/NaN 必须被拦截（不能 NaN 静默放行），200ms 与 reduced-motion 放行
  await withFakeDom({
    document: { querySelector: () => ({}) },
    getComputedStyle: () => ({ transitionDuration: '', animationDuration: 'invalid' }),
    window: { matchMedia: () => ({ matches: false }) },
  }, async (page) => {
    await assert.rejects(() => assertMotionDefined(page, { selector: '.bar' }), /MOTION_OUT_OF_BUDGET/);
  });

  await withFakeDom({
    document: { querySelector: () => ({}) },
    getComputedStyle: () => ({ transitionDuration: '200ms', animationDuration: '0s' }),
    window: { matchMedia: () => ({ matches: false }) },
  }, async (page) => {
    const ok = await assertMotionDefined(page, { selector: '.bar' });
    assert.equal(ok.effectiveMs, 200);
  });

  // 3) assertMediaUrlsValid: 真实检测 video readyState=0 & networkState=3、碎裂 img 与禁止前缀链接
  const mkEl = (tag, attrs, extra = {}) => ({
    tagName: tag.toUpperCase(),
    getAttribute: (k) => attrs[k] ?? null,
    querySelector: () => null,
    ...extra,
  });
  await withFakeDom({
    document: {
      querySelectorAll: () => [
        mkEl('video', { src: '/v.mp4' }, { readyState: 0, networkState: 3, error: null }),
        mkEl('a', { href: '/search?q=broken' }),
      ],
    },
    location: { origin: 'http://localhost:3000' },
  }, async (page) => {
    await assert.rejects(
      () => assertMediaUrlsValid(page, { forbiddenHrefPrefixes: ['/search'] }),
      /BROKEN_MEDIA_OR_LINK/,
    );
  });

  await withFakeDom({
    document: {
      querySelectorAll: () => [
        mkEl('img', { src: '/ok.png' }, { complete: true, naturalWidth: 120 }),
        mkEl('video', { src: '/v.mp4' }, { readyState: 4, networkState: 1, error: null }),
        mkEl('a', { href: '/history' }),
      ],
    },
    location: { origin: 'http://localhost:3000' },
  }, async (page) => {
    assert.deepEqual(await assertMediaUrlsValid(page, { forbiddenHrefPrefixes: ['/search'] }), { ok: true });
  });

  // 4) P1-5: 跨项目缺少 dev-port.mjs 时给出通用错误提示而非子进程 ENOENT
  const foreignRoot = await mkdtemp(path.join(osMod.default.tmpdir(), 'qa-bh-nodp-'));
  t.after(() => rm(foreignRoot, { recursive: true, force: true }));
  await assert.rejects(() => resolveBaseUrl({ root: foreignRoot, env: {} }), /未设置 QA_WEB_URL/);

  // 5) 扩展选择器覆盖 16x16 checkbox 与 switch，且识别外层 >=44px label 扩区
  const mkInput = ({ w, h, labelW = null, labelH = null, testId = 'chk' }) => ({
    tagName: 'INPUT',
    textContent: '',
    getAttribute: (k) => (k === 'data-testid' ? testId : k === 'type' ? 'checkbox' : null),
    getBoundingClientRect: () => ({ width: w, height: h }),
    closest: (sel) => (sel === 'label' && labelW ? { getBoundingClientRect: () => ({ width: labelW, height: labelH }) } : null),
    _style: { visibility: 'visible', display: 'inline-block' },
    _after: { content: 'none', position: 'static', width: '0px', height: '0px' },
  });
  let usedSelector = '';
  await withFakeDom({
    document: { querySelectorAll: (s) => { usedSelector = s; return [mkInput({ w: 16, h: 16, testId: 'tiny-chk' })]; } },
    getComputedStyle: (el, pseudo) => (pseudo === '::after' ? el._after : el._style),
  }, async (page) => {
    await assert.rejects(() => assertTouchTargets44(page), /TOUCH_TARGET_LT_44.*tiny-chk/);
    assert.match(usedSelector, /input\[type="checkbox"\]/);
    assert.match(usedSelector, /\[role="switch"\]/);
  });
  await withFakeDom({
    document: { querySelectorAll: () => [mkInput({ w: 16, h: 16, labelW: 44, labelH: 44 })] },
    getComputedStyle: (el, pseudo) => (pseudo === '::after' ? el._after : el._style),
  }, async (page) => {
    assert.deepEqual(await assertTouchTargets44(page), { ok: true, minPx: 44 });
  });
});

test('vNext3-QA-PROBE: createMarker 与 emitQaProbe 同步输出结构化 QA_PROBE JSON', async () => {
  const { createMarker, emitQaProbe } = await import(HELPER.href);
  const logs = [];
  const origLog = console.log;
  const origExit = process.exitCode;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    const marker = createMarker('TC-STRUCT');
    marker.pass('geom', { width: 120, height: 48 }, { finding: 'F1' });
    const probeLine = logs.find((l) => l.startsWith('QA_PROBE '));
    assert.ok(probeLine, 'createMarker.pass 必须输出 QA_PROBE JSON 行');
    const parsed = JSON.parse(probeLine.slice(9));
    assert.deepEqual(parsed, { tc: 'TC-STRUCT', assertion: 'geom', finding: 'F1', ok: true, observed: { width: 120, height: 48 } });
    assert.ok(logs.some((l) => l.includes('[TC-STRUCT-geom] PASS 实测：')), '必须保留可读 PASS 日志');

    logs.length = 0;
    assert.throws(() => marker.fail('geom', '高度不足', { finding: 'F1' }), /断言失败/);
    const failProbe = JSON.parse(logs.find((l) => l.startsWith('QA_PROBE ')).slice(9));
    assert.equal(failProbe.ok, false);
    assert.equal(failProbe.finding, 'F1');

    logs.length = 0;
    const direct = emitQaProbe({ finding: 'F2', ok: true, observed: { visible: true } });
    assert.equal(direct.ok, true);
    assert.ok(logs.some((l) => l.startsWith('QA_PROBE ') && l.includes('"finding":"F2"')));
  } finally {
    console.log = origLog;
    process.exitCode = origExit;
  }
});
