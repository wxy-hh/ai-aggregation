/**
 * 第 3 组阶段 5 浏览器验收探针（VT-1 重新生成范围与原轮 turnId、VT-2 补查只重试正文）
 *
 * 约束：
 * - 登录态来自脚本外生成的 storageState（应用自身 /api/auth/refresh 恢复会话），本脚本不登录、不写库、不注入 Cookie；
 * - 所有 /api/chat 与 /api/chat/retrieval-retry 均走 mock SSE / JSON，不调用付费模型；
 * - 知识库列表拦截为两个模拟活跃库（KB_A、KB_B），用真实选库面板勾选。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createMarker } from '../../tooling/scripts/qa-browser-helper.mjs';

const ROOT = '/Users/weixiaoyu/Desktop/practice/AI-aggregation';
const require = createRequire(path.join(ROOT, 'package.json'));
const { chromium } = require('playwright');

const BASE_URL = process.env.QA_WEB_URL || 'http://localhost:3032';
const STATE_FILE = path.join(ROOT, '.scratch/chat-retrieval-scope-retry/_qa/browser-storage-state.json');
const SHOT_DIR = path.join(ROOT, '.scratch/chat-retrieval-scope-retry/screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const marker = createMarker('G3-RETRIEVAL-SCOPE-RETRY');

const KB_A = { id: 'kb-alpha-scope', name: '差旅制度库A', status: 'active' };
const KB_B = { id: 'kb-beta-scope', name: '财务报销库B', status: 'active' };

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
];

function sse(frames) {
  return frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('');
}

function okStream(text) {
  return [
    { type: 'text-delta', text },
    { type: 'stream_end', outcome: 'success' },
  ];
}

function makeChunkFact(kb, extra = {}) {
  return {
    knowledgeBaseId: kb.id,
    knowledgeBaseName: kb.name,
    status: 'partial_failed',
    degradationReasons: [],
    relaxedInferredFilter: false,
    denseCandidateCount: 5,
    lexicalCandidateCount: 3,
    returnedChunkCount: 2,
    durationMs: 120,
    ...extra,
  };
}

async function setupRoutes(context, scriptQueue, retryBodies) {
  await context.route('**/api/knowledge-bases', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { knowledgeBases: [KB_A, KB_B] } }),
    });
  });

  await context.route('**/api/chat/retrieval-retry', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    retryBodies.push(body);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        retry: {
          retryId: `retry-${retryBodies.length}`,
          createdAt: new Date().toISOString(),
          retriedKnowledgeBaseIds: body.failedKnowledgeBaseIds || [],
          retryMode: body.retryMode,
          priorEvidenceStatus: 'valid',
          autoRegenerated: false,
          result: {
            type: 'retrieval_result',
            scopeMode: 'explicit',
            requestedKnowledgeBaseIds: body.failedKnowledgeBaseIds || [],
            actualKnowledgeBases: [{ id: KB_A.id, name: KB_A.name, source: 'explicit' }],
            overallStatus: 'ok',
            statusLabel: '补查正文成功',
            perKnowledgeBase: [
              makeChunkFact(KB_A, { status: 'ok', chunkErrorReason: undefined, returnedChunkCount: 4 }),
            ],
            retrievalUsage: {
              queriedKnowledgeBaseCount: 1,
              embeddingCalls: 1,
              rerankCalls: 0,
              durationMs: 88,
            },
          },
        },
      }),
    });
  });

  await context.route('**/api/chat', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const url = new URL(route.request().url());
    if (url.pathname !== '/api/chat') return route.continue();
    const body = JSON.parse(route.request().postData() || '{}');
    const script = scriptQueue.shift();
    if (!script) {
      throw new Error(`收到未编排的 /api/chat 请求: turnId=${body.turnId}`);
    }
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' },
      body: sse(script(body)),
    });
  });
}

async function pickScope(page, kb, uncheckKbs = []) {
  await page.click('[data-testid="knowledge-scope-picker-btn"]');
  await page.waitForSelector('[data-testid="knowledge-scope-picker-dialog"]', { timeout: 15_000 });
  for (const other of uncheckKbs) {
    const otherBox = page.locator(`input[aria-label="选择知识库 ${other.name}"]`);
    if (await otherBox.isChecked()) await otherBox.uncheck();
  }
  const checkbox = page.locator(`input[aria-label="选择知识库 ${kb.name}"]`);
  await checkbox.waitFor({ state: 'visible', timeout: 15_000 });
  if (!(await checkbox.isChecked())) await checkbox.check();
  await page.getByRole('button', { name: '应用范围' }).click();
  await page.waitForSelector('[data-testid="knowledge-scope-picker-dialog"]', { state: 'detached', timeout: 10_000 });
}

async function resetScope(page) {
  await page.click('[data-testid="knowledge-scope-picker-btn"]');
  await page.waitForSelector('[data-testid="knowledge-scope-picker-dialog"]', { timeout: 15_000 });
  await page.locator('[data-testid="knowledge-scope-picker-dialog"]').getByRole('button', { name: '恢复自动' }).click();
  await page.waitForSelector('[data-testid="knowledge-scope-picker-dialog"]', { state: 'detached', timeout: 10_000 });
}

async function sendPrompt(page, text) {
  const box = page.locator('textarea[placeholder="输入消息…"]');
  await box.click();
  await box.fill(text);
  await page.click('button[aria-label="发送"]');
}

async function runViewport(vp) {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      storageState: STATE_FILE,
    });
    const page = await context.newPage();

    const bodies = [];
    const retryBodies = [];
    // 1: 首次选 A 发送；2: 改选 B 后重新生成（回确认卡）；3: 确认续发
    let confirmBodySeen = null;
    const scriptQueue = [
      (b) => { bodies.push(b); return okStream('首次回答：来自差旅制度库A。'); },
      (b) => {
        bodies.push(b);
        return [
          {
            type: 'scope_confirmation_required',
            confirmationId: 'conf-vt1-1',
            kind: 'replace_invalid_scope',
            title: '部分所选资料不可用',
            message: '所选范围包含失效资料，是否使用可用资料继续？',
            decisionToken: 'decision-token-vt1',
            options: [
              { id: 'opt-confirm', label: '使用可用资料继续', action: 'confirm', updatesSessionScope: true },
              { id: 'opt-cancel', label: '取消', action: 'cancel' },
            ],
          },
          { type: 'stream_end', outcome: 'stopped' },
        ];
      },
      (b) => { bodies.push(b); confirmBodySeen = b; return okStream('确认续发后的最终回答。'); },
    ];
    await setupRoutes(context, scriptQueue, retryBodies);

    await page.goto(`${BASE_URL}/chat`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="knowledge-scope-picker-btn"]', { timeout: 60_000 });
    // 确认会话认证已恢复（picker 按钮可点击且非登录页）
    assert.ok(!new URL(page.url()).pathname.startsWith('/login'), '必须已认证进入 /chat');

    // ---------- VT-1 ----------
    await pickScope(page, KB_A);
    await sendPrompt(page, '出差住宿标准是多少？');
    await page.waitForSelector('button[aria-label="重新生成回答"]', { state: 'visible', timeout: 30_000 });
    await page.waitForFunction(() => !document.querySelector('button[aria-label="停止生成"]'), { timeout: 30_000 });

    const firstTurnId = bodies[0]?.turnId;
    assert.ok(firstTurnId, '首次请求必须携带 turnId');
    assert.deepEqual(bodies[0]?.knowledgeScope, { mode: 'explicit', knowledgeBaseIds: [KB_A.id] });

    // 改选为 KB_B 后点击重新生成
    await pickScope(page, KB_B, [KB_A]);
    await page.click('button[aria-label="重新生成回答"]');
    await page.getByRole('button', { name: '确认重新生成' }).click();
    await page.waitForSelector('[data-testid="scope-confirmation-card"]', { timeout: 30_000 });

    assert.equal(bodies[1]?.turnId, firstTurnId, '重新生成必须复用原轮 turnId');
    assert.deepEqual(bodies[1]?.knowledgeScope, { mode: 'explicit', knowledgeBaseIds: [KB_B.id] }, '重新生成必须携带当前会话范围 B');

    // 点击确认续发
    await page.locator('[data-testid="scope-confirmation-card"] button', { hasText: '使用可用资料继续' }).click();
    await page.waitForFunction(
      () => document.body.innerText.includes('确认续发后的最终回答。'),
      { timeout: 30_000 }
    );
    assert.ok(confirmBodySeen, '确认续发必须发出第三次 /api/chat 请求');
    assert.equal(confirmBodySeen.turnId, firstTurnId, '确认续发仍须沿用原轮 turnId');
    assert.equal(confirmBodySeen.scopeConfirmation?.confirmationId, 'conf-vt1-1');
    await page.screenshot({ path: path.join(SHOT_DIR, `vt1-${vp.name}.png`) });

    marker.pass('vt1_scope_and_turnId_preserved', {
      viewport: vp.name,
      firstTurnId,
      regenTurnId: bodies[1].turnId,
      confirmTurnId: confirmBodySeen.turnId,
      firstScopeKb: bodies[0].knowledgeScope.knowledgeBaseIds,
      regenScopeKb: bodies[1].knowledgeScope.knowledgeBaseIds,
      confirmId: confirmBodySeen.scopeConfirmation?.confirmationId,
    });

    // ---------- VT-2 ----------
    // 另起干净页面上下文状态：清掉确认范围残留，改单库 A 发送得到 partial_failed（仅 chunkErrorReason）
    bodies.length = 0;
    scriptQueue.length = 0;
    scriptQueue.push(() => [
      {
        type: 'retrieval_result',
        turnDiagnosticsId: `diag-${vp.name}`,
        scopeMode: 'explicit',
        requestedKnowledgeBaseIds: [KB_A.id],
        actualKnowledgeBases: [{ id: KB_A.id, name: KB_A.name, source: 'explicit' }],
        overallStatus: 'partial_failed',
        statusLabel: '正文通道部分失败',
        perKnowledgeBase: [
          makeChunkFact(KB_A, {
            chunkErrorReason: 'pgvector 连接超时（模拟）',
            explicitFilterApplied: { year: 2026 },
          }),
        ],
        retrievalUsage: { queriedKnowledgeBaseCount: 1, embeddingCalls: 2, rerankCalls: 0, durationMs: 120 },
      },
      { type: 'text-delta', text: '原回答保持不变：基于现有片段的初步结论。' },
      { type: 'stream_end', outcome: 'partial' },
    ]);

    await resetScope(page);
    await pickScope(page, KB_A);
    await sendPrompt(page, '2026 年报销截止日是哪天？');
    await page.waitForFunction(
      () => document.body.innerText.includes('原回答保持不变：基于现有片段的初步结论。'),
      { timeout: 30_000 }
    );
    await page.waitForFunction(() => !document.querySelector('button[aria-label="停止生成"]'), { timeout: 30_000 });

    const retryBtn = page.locator('[data-testid="retry-failed-retrieval-btn"]');
    await retryBtn.waitFor({ state: 'visible', timeout: 15_000 });
    const label = (await retryBtn.innerText()).trim();
    assert.equal(label, '只重试正文', `补查按钮文案应为「只重试正文」，实际为「${label}」`);
    await retryBtn.click();

    await page.waitForSelector('[data-testid="retrieval-retry-list"]', { timeout: 15_000 });
    const retryText = await page.locator('[data-testid="retrieval-retry-list"]').innerText();
    assert.ok(retryText.includes('仅重试正文'), `补查列表应展示仅重试正文，实际：${retryText}`);
    assert.equal(retryBodies.length, 1, '只应发出一次补查请求');
    assert.equal(retryBodies[0].retryMode, 'chunks_only');
    assert.deepEqual(retryBodies[0].failedKnowledgeBaseIds, [KB_A.id]);
    assert.deepEqual(retryBodies[0].appliedExplicitFilter, { year: 2026 });
    assert.ok(
      (await page.locator('body').innerText()).includes('原回答保持不变：基于现有片段的初步结论。'),
      '补查后原回答文本必须保持不变'
    );
    await page.screenshot({ path: path.join(SHOT_DIR, `vt2-${vp.name}.png`) });

    marker.pass('vt2_retry_chunks_only_preserves_answer', {
      viewport: vp.name,
      buttonLabel: label,
      retryMode: retryBodies[0].retryMode,
      failedKnowledgeBaseIds: retryBodies[0].failedKnowledgeBaseIds,
      appliedExplicitFilter: retryBodies[0].appliedExplicitFilter,
      answerUnchanged: true,
    });

    await context.close();
  } finally {
    await browser.close();
  }
}

for (const vp of VIEWPORTS) {
  await runViewport(vp);
}
console.log('G3 浏览器探针全部通过');
