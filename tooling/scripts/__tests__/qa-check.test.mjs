import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkFeature, formatReport } from '../qa-check.mjs';

// 本文件覆盖与 Schema 版本无关的通用结构检查、安装模板一致性与 CLI 参数兼容
const SCRIPT = fileURLToPath(new URL('../qa-check.mjs', import.meta.url));
const TEMPLATE = fileURLToPath(
  new URL('../../../.claude/skills/setup-qa-workflow/templates/qa-check.mjs', import.meta.url),
);
const SPEC = '## User Stories\n1. 第一条需求\n2. 第二条需求\n\n## 交付命令\n\n```bash\nnode --version\n```\n\n构建豁免：最小结构测试夹具无构建步骤\n';

function plan({ mode = 'inline', covers = '1, 2', rows = [
  '| TC01 | 1 | PASS | `evidence/run.log` | | |',
  '| TC01 | 2 | PASS | `evidence/run.log` | | |',
] } = {}) {
  return [
    'QA Schema: 4',
    `QA Mode: ${mode}`,
    '',
    '### TC01: 示例',
    '- Priority: P0',
    `- Covers: ${covers}`,
    '- Seam: static',
    '',
    '#### 验证断言',
    '1. 第一条断言',
    '2. 第二条断言',
    '',
    '## 执行记录',
    '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    '## 交付验证',
    '| 命令 | 证据 |',
    '| --- | --- |',
    '| `node --version` | 待执行 |',
    '',
    '## 计划变更',
    '- 无',
  ].join('\n');
}

const RUN_LOG = [
  '# qa-run v1',
  '# label: run',
  '# command: node --version',
  '# argv: ["node","--version"]',
  '# cwd: .',
  '# head: 0123456789abcdef',
  '# tree: none',
  '# started: 2026-01-02T00:00:00.000Z',
  '# ---',
  'v24.0.0',
  '# ---',
  '# finished: 2026-01-02T00:00:01.000Z',
  '# exit: 0',
  '',
].join('\n');

async function workspace(t, { spec = SPEC, planText = plan(), files = { 'evidence/run.log': RUN_LOG } } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'spec.md'), spec);
  await writeFile(path.join(dir, 'qa-plan.md'), planText);
  for (const [relative, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, relative)), { recursive: true });
    await writeFile(path.join(dir, relative), content);
  }
  return dir;
}

function codes(report) {
  return report.issues.map((item) => item.code);
}

test('合法计划与 exit 0 证据可以通过验收', async (t) => {
  const report = await checkFeature(await workspace(t), 'acceptance');
  assert.equal(report.status, 'PASS', formatReport(report));
});

test('证据缺失、为空或越出特性目录时分别报错', async (t) => {
  const cases = [
    ['`evidence/none.log`', {}, 'MISSING_EVIDENCE'],
    ['`evidence/empty.log`', { 'evidence/empty.log': '' }, 'EMPTY_EVIDENCE'],
    ['`../outside.log`', {}, 'EVIDENCE_OUT_OF_SCOPE'],
  ];
  for (const [evidence, files, code] of cases) {
    const dir = await workspace(t, {
      planText: plan({ rows: [`| TC01 | 1 | PASS | ${evidence} | | |`, '| TC01 | 2 | PASS | `evidence/run.log` | | |'] }),
      files: { 'evidence/run.log': RUN_LOG, ...files },
    });
    const report = await checkFeature(dir, 'acceptance');
    assert.equal(report.status, 'FAIL', code);
    assert.ok(codes(report).includes(code), `${code}: ${formatReport(report)}`);
  }
});

test('缺少断言行、重复结果与计划外结果被分别指出', async (t) => {
  const missing = await checkFeature(await workspace(t, {
    planText: plan({ rows: ['| TC01 | 1 | PASS | `evidence/run.log` | | |'] }),
  }), 'acceptance');
  assert.ok(codes(missing).includes('MISSING_RESULT'), formatReport(missing));
  assert.notEqual(missing.status, 'PASS');

  const duplicate = await checkFeature(await workspace(t, {
    planText: plan({ rows: [
      '| TC01 | 1 | PASS | `evidence/run.log` | | |',
      '| TC01 | 1 | FAIL | `evidence/run.log` | | |',
      '| TC01 | 2 | PASS | `evidence/run.log` | | |',
    ] }),
  }), 'acceptance');
  assert.ok(codes(duplicate).includes('DUPLICATE_RESULT'), formatReport(duplicate));

  const unknown = await checkFeature(await workspace(t, {
    planText: plan({ rows: [
      '| TC01 | 1 | PASS | `evidence/run.log` | | |',
      '| TC01 | 2 | PASS | `evidence/run.log` | | |',
      '| TC09 | 1 | PASS | `evidence/run.log` | | |',
    ] }),
  }), 'acceptance');
  assert.ok(codes(unknown).includes('UNKNOWN_RESULT'), formatReport(unknown));
});

test('BLOCKED 存在时不通过，FAIL 与 BLOCKED 同时存在时为 FAIL', async (t) => {
  const blocked = await checkFeature(await workspace(t, {
    planText: plan({ rows: ['| TC01 | 1 | PASS | `evidence/run.log` | | |', '| TC01 | 2 | BLOCKED | 环境不可用 | | |'] }),
  }), 'acceptance');
  assert.equal(blocked.status, 'BLOCKED', formatReport(blocked));

  const failed = await checkFeature(await workspace(t, {
    planText: plan({ rows: ['| TC01 | 1 | FAIL | `evidence/run.log` | | |', '| TC01 | 2 | BLOCKED | 环境不可用 | | |'] }),
  }), 'acceptance');
  assert.equal(failed.status, 'FAIL', formatReport(failed));
});

test('规划阶段只校验结构；用户故事未覆盖或 QA Mode 非法时失败', async (t) => {
  const planned = await checkFeature(await workspace(t, {
    planText: plan({ rows: ['| TC01 | 1 | BLOCKED | 尚未执行 | | |', '| TC01 | 2 | BLOCKED | 尚未执行 | | |'] }),
    files: {},
  }), 'plan');
  assert.equal(planned.status, 'PASS', formatReport(planned));

  const uncovered = await checkFeature(await workspace(t, { planText: plan({ covers: '1' }) }), 'plan');
  assert.ok(codes(uncovered).includes('UNCOVERED_US'), formatReport(uncovered));

  const mode = await checkFeature(await workspace(t, { planText: plan({ mode: 'auto' }) }), 'plan');
  assert.ok(codes(mode).includes('INVALID_QA_MODE'), formatReport(mode));
});

test('缺少 review-report 时 review 不通过', async (t) => {
  const report = await checkFeature(await workspace(t), 'review');
  assert.notEqual(report.status, 'PASS');
  assert.ok(codes(report).includes('MISSING_REVIEW_REPORT'), formatReport(report));
});

test('安装模板与工具脚本（含 qa-check 子模块目录）保持逐字一致', async () => {
  const [script, template] = await Promise.all([readFile(SCRIPT, 'utf8'), readFile(TEMPLATE, 'utf8')]);
  assert.equal(template, script);
  const scriptDir = path.join(path.dirname(SCRIPT), 'qa-check');
  const templateDir = path.join(path.dirname(TEMPLATE), 'qa-check');
  const [scriptFiles, templateFiles] = await Promise.all([
    readdir(scriptDir).then((names) => names.filter((n) => n.endsWith('.mjs')).sort()),
    readdir(templateDir).then((names) => names.filter((n) => n.endsWith('.mjs')).sort()),
  ]);
  assert.deepEqual(templateFiles, scriptFiles);
  for (const name of scriptFiles) {
    const [srcText, tplText] = await Promise.all([
      readFile(path.join(scriptDir, name), 'utf8'),
      readFile(path.join(templateDir, name), 'utf8'),
    ]);
    assert.equal(tplText, srcText, `qa-check/${name} 与模板不一致`);
  }
});

test('CLI 兼容 pnpm 传入的字面量双横线分隔符', async (t) => {
  const dir = await workspace(t);
  const cli = spawnSync(process.execPath, [SCRIPT, '--', 'plan', dir], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /结果: PASS/);
});

// ===== v4.1 · 模块 1：凭据证据日志机检（TC01）=====

test('V4.1-TC01-1 evidence 日志含凭据时报 CREDENTIAL_LEAK_IN_EVIDENCE（FAIL 不可豁免）', async (t) => {
  // 凭据行插进合法 qa-run 日志正文，保证日志头合法、凭据为唯一变量
  const leak = RUN_LOG.replace('v24.0.0',
    'v24.0.0\nSet-Cookie: sid=abc123def456\nAuthorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload');
  const report = await checkFeature(await workspace(t, {
    files: { 'evidence/run.log': leak },
  }), 'acceptance');
  assert.ok(report.issues.some((i) => i.code === 'CREDENTIAL_LEAK_IN_EVIDENCE' && i.severity === 'FAIL'),
    `未报 CREDENTIAL_LEAK_IN_EVIDENCE：${JSON.stringify(report.issues.map((i) => i.code))}`);
  // 脱敏占位符放行（正/反双态）
  const redacted = RUN_LOG.replace('v24.0.0',
    'v24.0.0\nSet-Cookie: REDACTED\nAuthorization: Bearer mock-token\npassword: ***');
  const clean = await checkFeature(await workspace(t, {
    files: { 'evidence/run.log': redacted },
  }), 'acceptance');
  assert.ok(!clean.issues.some((i) => i.code === 'CREDENTIAL_LEAK_IN_EVIDENCE'),
    '脱敏占位符日志不应报凭据泄露');
});

test('V4.1-TC01-2 扫描面严格收窄：仅 evidence/**/*.log，排除 .auth/_qa/screenshots', async (t) => {
  const leak = 'refresh_token=rt_ABCDEFGHIJKLMNOP\naccess_token=abcdefghijklmnopqrstuvwxyz012345\n';
  const report = await checkFeature(await workspace(t, {
    files: {
      'evidence/run.log': RUN_LOG,
      '.auth/state.json': leak,
      '_qa/debug/diag.txt': leak,
      '_qa/round-snapshots/r1/manifest.json': leak,
      '_qa/prechange/status.txt': leak,
      'screenshots/x.png': leak,
    },
  }), 'acceptance');
  assert.ok(!report.issues.some((i) => i.code === 'CREDENTIAL_LEAK_IN_EVIDENCE'),
    '扫描面外文件不应触发 CREDENTIAL_LEAK_IN_EVIDENCE');
  // 同一日志同时含占位符与真实凭据时仍须报泄露（防「见占位符即整体放行」恒真）
  const mixed = RUN_LOG.replace('v24.0.0',
    'v24.0.0\nAuthorization: Bearer mock-token\nrefresh_token=rt_ABCDEFGHIJKLMNOP');
  const mixedReport = await checkFeature(await workspace(t, {
    files: { 'evidence/run.log': mixed },
  }), 'acceptance');
  assert.ok(mixedReport.issues.some((i) => i.code === 'CREDENTIAL_LEAK_IN_EVIDENCE'),
    '含占位符但仍有真实凭据的日志不得整体放行');
  // 证伪：Set-Cookie 行含 REDACTED 字样但带真实 cookie 值时仍须报泄露（防「见占位符即整行放行」恒真）
  const cookieMixed = RUN_LOG.replace('v24.0.0',
    'v24.0.0\nSet-Cookie: session=REAL_SESSION_VALUE_1234567890; note=REDACTED');
  const cookieReport = await checkFeature(await workspace(t, {
    files: { 'evidence/run.log': cookieMixed },
  }), 'acceptance');
  assert.ok(cookieReport.issues.some((i) => i.code === 'CREDENTIAL_LEAK_IN_EVIDENCE'),
    'Set-Cookie 行含占位符字样但带真实值时不得漏报');
  // 冻结断言 TC01-2：高熵 access_token / password 明文赋值在扫描面内同样命中。
  // 样本值须 ≥20 字符（正则阈值 {20,}；18 字符的 hunter2supersecret 落在阈值下，不能用作正向样本）。
  for (const [label, line] of [
    ['access_token', 'access_token=abcdefghijklmnopqrstuvwxyz012345'],
    ['password', "password: 'Abcdefghijklmnopqrstuvwxyz012345'"],
  ]) {
    const highEntropy = RUN_LOG.replace('v24.0.0', `v24.0.0\n${line}`);
    const report = await checkFeature(await workspace(t, {
      files: { 'evidence/run.log': highEntropy },
    }), 'acceptance');
    assert.ok(report.issues.some((i) => i.code === 'CREDENTIAL_LEAK_IN_EVIDENCE'),
      `evidence/**/*.log 内高熵 ${label} 明文赋值应命中（边界可证伪）`);
  }
  // 负向边界：短字面量 password: 'x' 不满足高熵条件，不得命中（防「凡含 password 即报」恒真）。
  const shortLiteral = RUN_LOG.replace('v24.0.0', "v24.0.0\npassword: 'x'");
  const shortReport = await checkFeature(await workspace(t, {
    files: { 'evidence/run.log': shortLiteral },
  }), 'acceptance');
  assert.ok(!shortReport.issues.some((i) => i.code === 'CREDENTIAL_LEAK_IN_EVIDENCE'),
    "短字面量 password: 'x' 不满足高熵条件不应命中");
});

// ===== v4.1 · 模块 2.2：build 默认必含门禁（TC02）=====

const PLAN_SPEC = (commands, extra = '') => [
  '## User Stories', '1. 第一条需求', '',
  '## 交付命令', '', '```bash', ...commands, '```', extra,
].join('\n');

test('V4.1-TC02-1 缺构建命令时 qa-check plan 报 MISSING_BUILD_COMMAND（FAIL）', async (t) => {
  const noBuild = await checkFeature(await workspace(t, {
    spec: PLAN_SPEC(['pnpm test', 'vitest run']),
  }), 'plan');
  assert.ok(noBuild.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND' && i.severity === 'FAIL'),
    `缺构建未报 MISSING_BUILD_COMMAND：${JSON.stringify(noBuild.issues.map((i) => i.code))}`);
  // 命中通用构建器时放行（正/反双态）；`tsc --build` 是 `tsc -b` 的同义长写法
  for (const cmd of ['next build', 'vite build', 'tsc -b', 'tsc --build', 'make', 'cargo build', 'go build']) {
    const withBuild = await checkFeature(await workspace(t, {
      spec: PLAN_SPEC([cmd, 'pnpm test']),
    }), 'plan');
    assert.ok(!withBuild.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
      `${cmd} 被误判为无构建`);
  }
  // 包管理器调用构建脚本走 ①「package.json 声明的 build 脚本名」路径，不靠硬编码清单
  const pkgBuild = await checkFeature(await workspace(t, {
    spec: PLAN_SPEC(['pnpm build', 'pnpm test']),
    files: { 'package.json': '{"name":"x","scripts":{"build":"turbo build"}}\n' },
  }), 'plan');
  assert.ok(!pkgBuild.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
    'package.json 声明 build 脚本时 pnpm build 应放行');
  // 测试运行器不视为构建
  const onlyTests = await checkFeature(await workspace(t, {
    spec: PLAN_SPEC(['jest --test', 'pnpm test']),
  }), 'plan');
  assert.ok(onlyTests.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
    '纯测试命令不应被识别为含构建');
  // 证伪：命令含 build/make 子串或 make test 但不是构建器时不得假放行（词边界，非 includes）
  for (const cmd of ['pnpm run make-docs', 'npm run build-helper', 'pnpm test tooling/make-check', 'make test']) {
    const notBuild = await checkFeature(await workspace(t, {
      spec: PLAN_SPEC([cmd]),
    }), 'plan');
    assert.ok(notBuild.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
      `${cmd} 不应被误判为含构建`);
  }
  // 证伪：typecheck 与「只 configure 不编译」不得冒充构建（方案 :85 清单不含 tsc -p / 裸 cmake）
  for (const cmd of ['tsc -p tsconfig.json --noEmit', 'tsc -p . --noEmit', 'cmake -S . -B build']) {
    const notBuild = await checkFeature(await workspace(t, {
      spec: PLAN_SPEC([cmd]),
    }), 'plan');
    assert.ok(notBuild.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
      `${cmd} 是 typecheck/配置而非构建，不应放行`);
  }
  // C1 回归：链式交付命令中「测试运行器在前、构建在后」时，构建段不得被一并剥离误报
  for (const cmd of [
    'pnpm test && pnpm build',
    'node --test && next build',
    'pnpm vitest run && pnpm build',
    'pnpm test; tsc -b',
    'pnpm build && pnpm test', // 反向顺序本就通过，保持不变式
  ]) {
    const chained = await checkFeature(await workspace(t, {
      spec: PLAN_SPEC([cmd]),
      // 包管理器调用走 ①「package.json 声明的 build 脚本名」路径
      files: { 'package.json': '{"name":"x","scripts":{"build":"turbo build"}}\n' },
    }), 'plan');
    assert.ok(!chained.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
      `链式命令 ${cmd} 的构建段被误剥离，合法 spec 被误报 MISSING_BUILD_COMMAND`);
  }
});

test('V4.1-TC02-2 构建豁免只认交付命令段块外正文行，且给 1 条 NOTE', async (t) => {
  const exempt = await checkFeature(await workspace(t, {
    spec: PLAN_SPEC(['pnpm test'], '构建豁免：本项目为纯文档项目，无构建步骤'),
  }), 'plan');
  assert.ok(!exempt.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
    '块外豁免行应放行');
  assert.ok(exempt.notes.some((n) => typeof n === 'string' && n.includes('构建已豁免')),
    '豁免命中应给 1 条 [NOTE] 供人工终审可见');
  // 豁免行写进代码块内（成为命令）→ 不触发豁免、仍报缺失
  const inFence = await checkFeature(await workspace(t, {
    spec: PLAN_SPEC(['pnpm test', '构建豁免：写进代码块内']),
  }), 'plan');
  assert.ok(inFence.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
    '代码块内的豁免文本不得触发豁免');
  // 豁免行写在其他段落 → 不触发
  const otherSection = await checkFeature(await workspace(t, {
    spec: PLAN_SPEC(['pnpm test']) + '\n\n## Further Notes\n构建豁免：其他段落示例文本',
  }), 'plan');
  assert.ok(otherSection.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
    '其他段落的解释性文本不得触发豁免（防 spec 自污染）');
});

test('V4.1-TC02-3 buildCommandIssues 仅 plan 阶段生效、只在有 qa-plan.md 时生效', async (t) => {
  // acceptance / review 阶段不重复报
  const acc = await checkFeature(await workspace(t, {
    spec: PLAN_SPEC(['pnpm test']),
  }), 'acceptance');
  assert.ok(!acc.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
    'acceptance 阶段不应重复报 MISSING_BUILD_COMMAND');
  const rev = await checkFeature(await workspace(t, {
    spec: PLAN_SPEC(['pnpm test']),
  }), 'review');
  assert.ok(!rev.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
    'review 阶段不应重复报 MISSING_BUILD_COMMAND');
  // specCommandIssues 既有签名与导出契约不变（回归保护）
  const { specCommandIssues } = await import('../qa-check/plan.mjs');
  assert.equal(typeof specCommandIssues, 'function');
  assert.equal(specCommandIssues.length, 3);

  // 冻结断言 TC02-5：直接调用 buildCommandIssues 验证「唯一开关 = 特性目录存在 qa-plan.md」。
  const { buildCommandIssues } = await import('../qa-check/plan.mjs');
  const specText = PLAN_SPEC(['pnpm test']);
  const bareDir = await mkdtemp(path.join(tmpdir(), 'qa-check-no-plan-'));
  t.after(() => rm(bareDir, { recursive: true, force: true }));
  await writeFile(path.join(bareDir, 'spec.md'), specText);
  // 无 qa-plan.md：同一 spec、同一命令，返回空问题数组
  const bare = await buildCommandIssues(bareDir, ['pnpm test'], specText);
  assert.deepEqual(bare.issues, [], '无 qa-plan.md 的目录应返回空问题数组');
  assert.deepEqual(bare.notes, [], '无 qa-plan.md 的目录不应产生豁免 NOTE');
  // 对照双态：补上 qa-plan.md 后必须报 MISSING_BUILD_COMMAND（证明不是恒空的假绿）
  await writeFile(path.join(bareDir, 'qa-plan.md'), plan());
  const withPlan = await buildCommandIssues(bareDir, ['pnpm test'], specText);
  assert.ok(withPlan.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
    '有 qa-plan.md 且命令无构建时应报 MISSING_BUILD_COMMAND');
});

// ===== v4.1 · 模块 2.2：package.json 构建脚本名识别（fail-closed）=====

test('V4.1-TC02-4 命中 package.json 声明的构建脚本名才放行，无声明时 fail-closed', async (t) => {
  const spec = PLAN_SPEC(['npm run build:web']);
  // 有 package.json 且声明 build:web → 放行
  const declared = await checkFeature(await workspace(t, {
    spec,
    files: { 'package.json': '{"name":"x","scripts":{"build:web":"tsc -b"}}\n' },
  }), 'plan');
  assert.ok(!declared.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
    'package.json 声明的构建脚本名应被识别');
  // 无 package.json（临时目录）→ 仍报缺失，不靠裸前缀假放行
  const undeclared = await checkFeature(await workspace(t, { spec }), 'plan');
  assert.ok(undeclared.issues.some((i) => i.code === 'MISSING_BUILD_COMMAND'),
    '无 package.json 声明时不得靠 npm run build 前缀假放行');
});

// ===== v4.1 · 模块 4：US 覆盖阻塞摘要与 covers 字段（TC06 断言 3/4/5）=====

test('V4.1-TC06-3 reconciliationDocument 在任一 US 含 BLOCKED 时输出 US 覆盖阻塞摘要', async () => {
  const { reconciliationDocument, reconciliationTable } = await import('../qa-check/spec-coverage.mjs');
  const { specReviewChecklistDocument } = await import('../qa-spec-review.mjs');
  const frozenPlan = {
    cases: [{ id: 'TC01', assertions: [{ number: 1, text: '断言一' }, { number: 2, text: '断言二' }], covers: [3] }],
  };
  const rows = [
    { row: { caseId: 'TC01', assertion: 1, status: 'PASS', evidence: '', binding: '', detail: '' }, testCase: { seam: 'unit', priority: 'P1', covers: [3] } },
    { row: { caseId: 'TC01', assertion: 2, status: 'BLOCKED', evidence: '环境不足', binding: '', detail: '' }, testCase: { seam: 'browser', priority: 'P1', covers: [3] } },
  ];
  const table = reconciliationTable(rows, frozenPlan, frozenPlan, new Map(), new Map(), new Set(), new Set());
  // covers 字段注入对账表行对象（不改行结构）
  assert.deepEqual(table.map((r) => r.covers), [[3], [3]]);
  const doc = reconciliationDocument(table);
  assert.match(doc, /US 覆盖阻塞：US-3（1\/2 PASS，1 BLOCKED）/, '缺 US 覆盖阻塞摘要或格式不符');
  assert.ok(doc.indexOf('US 覆盖阻塞') < doc.indexOf('| 用例-断言 |'), '摘要须在 # 对账表 说明句之后、表头之前');
  // 无 BLOCKED 时不输出该行（正/反双态）
  const allPass = reconciliationTable([rows[0], { ...rows[1], row: { ...rows[1].row, status: 'PASS' } }], frozenPlan, frozenPlan, new Map(), new Map(), new Set(), new Set());
  assert.doesNotMatch(reconciliationDocument(allPass), /US 覆盖阻塞/);
  // specReviewChecklistDocument 的 rows 结构不含 covers（零结构破坏）
  const checklist = specReviewChecklistDocument(table, { version: 2, reviewUnits: [] });
  assert.ok(!('covers' in JSON.parse(checklist).rows[0]), 'covers 不得污染 v2 清单 rows');
});

test('V4.1-TC01-6 对账表打印脱敏：冻结断言中的示例凭据不落入门禁日志（自指泄漏闭环）', async () => {
  const { reconciliationLines, reconciliationTable } = await import('../qa-check/spec-coverage.mjs');
  const { hasCredentialLeak } = await import('../qa-spec-review.mjs');
  const secretAssertion = 'evidence 日志含 `Set-Cookie: sid=abc` 或 Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9... 时报 FAIL；access_token=SECRET123456789012345678 同样命中';
  const frozenPlan = { cases: [{ id: 'TC01', assertions: [{ number: 1, text: secretAssertion }], covers: [] }] };
  const rows = [{ row: { caseId: 'TC01', assertion: 1, status: 'PASS', evidence: '', binding: '', detail: '' }, testCase: { seam: 'unit', priority: 'P1', covers: [] } }];
  const table = reconciliationTable(rows, frozenPlan, frozenPlan, new Map(), new Map(), new Set(), new Set());
  const lines = reconciliationLines(table);
  const body = lines.join('\n');
  // 正向：断言原文含凭据，但对账表输出已脱敏，整段不命中凭据检测
  assert.ok(hasCredentialLeak(secretAssertion), '前置：冻结断言原文确实含凭据示例');
  assert.equal(hasCredentialLeak(body), false, '对账表输出不得含凭据明文');
  assert.match(body, /`\[REDACTED\]`/, 'Set-Cookie 脱敏后须保留闭合 Markdown 反引号');
  assert.ok(body.includes('时报 FAIL；'), '脱敏不得吞掉 Set-Cookie 值之后的非敏感诊断文本');
  assert.ok(body.split('\n').every((line) => line.startsWith('|') === false || line.endsWith('|')), '脱敏不得截断对账表表格行');
  // 反向：断言不含凭据时输出逐字保留原文、无 [REDACTED] 注入（零结构破坏）
  const cleanPlan = { cases: [{ id: 'TC01', assertions: [{ number: 1, text: '普通断言文本' }], covers: [] }] };
  const cleanTable = reconciliationTable(rows, cleanPlan, cleanPlan, new Map(), new Map(), new Set(), new Set());
  const cleanBody = reconciliationLines(cleanTable).join('\n');
  assert.match(cleanBody, /普通断言文本/);
  assert.doesNotMatch(cleanBody, /\[REDACTED\]/);
});

test('V4.1-TC06-4 落盘对账表后 reconciliationIssues 不报 RECONCILIATION_STALE', async (t) => {
  const { reconciliationDocument, reconciliationTable, reconciliationIssues } = await import('../qa-check/spec-coverage.mjs');
  const frozenPlan = { cases: [{ id: 'TC01', assertions: [{ number: 1, text: '断言一' }], covers: [4] }] };
  const rows = [{ row: { caseId: 'TC01', assertion: 1, status: 'BLOCKED', evidence: '环境不足', binding: '', detail: '' }, testCase: { seam: 'browser', priority: 'P1', covers: [4] } }];
  const table = reconciliationTable(rows, frozenPlan, frozenPlan, new Map(), new Map(), new Set(), new Set());
  const dir = await mkdtemp(path.join(tmpdir(), 'recon-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, '_qa'), { recursive: true });
  await writeFile(path.join(dir, '_qa', 'reconciliation.md'), reconciliationDocument(table));
  const issues = await reconciliationIssues(dir, table, {});
  assert.ok(!issues.some((i) => i.code === 'RECONCILIATION_STALE'), '确定性渲染不一致会触发 RECONCILIATION_STALE');
  // 外部篡改后应报（可证伪）
  await writeFile(path.join(dir, '_qa', 'reconciliation.md'), reconciliationDocument(table) + '外部追加\n');
  const tampered = await reconciliationIssues(dir, table, {});
  assert.ok(tampered.some((i) => i.code === 'RECONCILIATION_STALE'), '篡改后未报 RECONCILIATION_STALE');
});
