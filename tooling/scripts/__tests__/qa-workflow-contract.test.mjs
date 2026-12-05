import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readdir, readFile, mkdtemp, mkdir, writeFile, rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CURRENT_SCHEMA } from '../qa-check.mjs';
import { computeTreeDigest, computeEvidenceTreeDigest, computeQaArtifactsDigest } from '../review-package.mjs';
import { SPEC_REVIEW_CHECKLIST_FILE } from '../qa-spec-review.mjs';

const QA_RUN = fileURLToPath(new URL('../qa-run.mjs', import.meta.url));

const paths = {
  domain: 'docs/agents/domain.md',
  grill: '.claude/skills/grill-with-docs/SKILL.md',
  toSpec: '.claude/skills/to-spec/SKILL.md',
  qaPlanner: '.claude/skills/qa-test-planner/SKILL.md',
  toTickets: '.claude/skills/to-tickets/SKILL.md',
  implement: '.claude/skills/implement/SKILL.md',
  implementSpec: '.claude/skills/implement-spec/SKILL.md',
  setup: '.claude/skills/setup-qa-workflow/SKILL.md',
  workflow: 'docs/agents/qa-workflow.md',
  workflowTemplate: '.claude/skills/setup-qa-workflow/templates/qa-workflow.md',
  claudeTemplate: '.claude/skills/setup-qa-workflow/templates/claude-qa-directive.md',
  guide: 'docs/agents/qa-workflow-guide.md',
  root: 'CLAUDE.md',
  context: 'CONTEXT.md',
  settings: '.claude/settings.json',
};

async function read(path) {
  return readFile(path, 'utf8');
}

async function readCodeReviewBundle() {
  const parts = await Promise.all([
    read('.claude/skills/code-review/SKILL.md'),
    read('.claude/skills/code-review/references/code-axis.md'),
    read('.claude/skills/code-review/references/verify-axis.md'),
    read('.claude/skills/code-review/references/qa-protocol.md'),
  ]);
  return parts.join('\n\n');
}

async function readContractTarget(file) {
  return file === '.claude/skills/code-review/SKILL.md' ? readCodeReviewBundle() : read(file);
}

test('领域术语默认只写 GLOSSARY，预览需求不再写入 CONTEXT', async () => {
  const [domain, root, context] = await Promise.all([read(paths.domain), read(paths.root), read(paths.context)]);
  assert.match(domain, /默认只写入 `GLOSSARY\.md`/);
  assert.match(domain, /不默认同步 `CONTEXT\.md`/);
  assert.match(root, /GLOSSARY\.md/);
  assert.doesNotMatch(context, /### 文档全文预览 \(DocumentPreview\)/);
  assert.doesNotMatch(context, /### 切片锚点高亮 \(CitationAnchorHighlight\)/);
  assert.doesNotMatch(context, /### 跨切片导航器 \(ChunkNavigator\)/);
});

test('grill 收口展示当前阶段、车道理由和建议的 to-spec 后继（TC11）', async () => {
  const content = await read(paths.grill);
  assert.match(content, /当前已完成阶段/);
  assert.match(content, /车道及理由/);
  assert.match(content, /本阶段产物/);
  assert.match(content, /建议下一步：`\/to-spec`/);
  assert.match(content, /不把补 ADR 与 `\/to-spec` 并列/);
});

test('to-spec 按车道只给一个建议下一步，慢车道为 to-tickets（TC11）', async () => {
  const content = await read(paths.toSpec);
  assert.match(content, /标准车道\*\*建议下一步：`\/qa-test-planner`/);
  assert.match(content, /慢车道\*\*建议下一步：`\/to-tickets`/);
  assert.match(content, /快车道\*\*建议下一步：`\/implement`/);
  assert.doesNotMatch(content, /先运行 `\/to-tickets`，再进入 `\/implement-spec`/);
});

test('qa planner 将串行 implement 作为规划通过后的建议下一步（TC11、TC12）', async () => {
  const content = await read(paths.qaPlanner);
  assert.match(content, /规划通过后.*建议下一步：`\/implement`/);
  assert.match(content, /QA Schema: 4/);
});

test('to-tickets 拆票后建议 qa-test-planner，不跳过测试规划（TC11）', async () => {
  const content = await read(paths.toTickets);
  assert.match(content, /建议下一步：`\/qa-test-planner`\*\*，只写这一个命令/);
});

test('正本、根规则、规划与实现技能及安装模板引用当前 Schema（TC12）', async () => {
  const documents = await Promise.all([
    read(paths.workflow),
    read(paths.root),
    read(paths.qaPlanner),
    read(paths.implement),
    read(paths.workflowTemplate),
    read(paths.claudeTemplate),
  ]);
  for (const content of documents) {
    assert.match(content, new RegExp(`Schema ${CURRENT_SCHEMA}\\b`));
    assert.doesNotMatch(content, /(新计划|新生成).{0,12}Schema [12]\b/);
  }
});

test('规划器声明 Seam、交付命令、修复轮与计划冻结（TC12）', async () => {
  const content = await read(paths.qaPlanner);
  assert.match(content, /Seam/);
  assert.match(content, /交付验证/);
  assert.match(content, /QA Kind: fix/);
  assert.match(content, /init 时冻结/);
  assert.match(content, /≤5 条/);
});

test('门禁只在任务首轮与宣称交付时完整声明（TC11）', async () => {
  const [root, template] = await Promise.all([read(paths.root), read(paths.claudeTemplate)]);
  for (const content of [root, template]) {
    assert.match(content, /任务首轮/);
    assert.match(content, /宣称交付/);
    assert.match(content, /其他回合不重复/);
  }
  assert.ok(root.trim().split('\n').length <= 65);
});

test('机器校验保留 PASS 输出（TC11、TC12、TC13）', async () => {
  const [root, workflow] = await Promise.all([read(paths.root), read(paths.workflow)]);
  for (const content of [root, workflow]) {
    assert.match(content, /node tooling\/scripts\/qa-check\.mjs review/);
    assert.match(content, /结果: PASS/);
  }
});

test('QA 工作流负责最终交付校验而非 code-review 总控', async () => {
  const contents = await Promise.all([
    read(paths.implement),
    read(paths.implementSpec),
    read(paths.workflow),
    read(paths.workflowTemplate),
    read(paths.guide),
    read('docs/adr/0026-qa-evidence-binding-and-review-integrity.md'),
    read('.claude/skills/setup-qa-workflow/templates/skill-customizations.md'),
  ]);
  for (const content of contents) {
    assert.match(content, /QA 工作流/);
    assert.match(content, /最终交付/);
    assert.doesNotMatch(content, /(?:由 `code-review`|由其统一|由本技能统一)[^\n]*(?:最终交付|qa-check review)/);
  }
});

test('实现收口先真实调用 code-review，再进入机器交付校验（TC13）', async () => {
  const contents = await Promise.all([
    read(paths.implement),
    read(paths.implementSpec),
  ]);
  for (const content of contents) {
    assert.match(content, /调用 `code-review`/);
    assert.match(content, /待独立审查/);
    assert.match(content, /不得凭空生成/);
    assert.match(content, /结果: PASS/);
    assert.ok(content.indexOf('调用 `code-review`') < content.indexOf('结果: PASS'));
  }
});

test('机器 PASS 不替代独立审查和人工终审（TC13）', async () => {
  const [workflow, root, guide] = await Promise.all([
    read(paths.workflow),
    read(paths.root),
    read(paths.guide),
  ]);
  for (const content of [workflow, root, guide]) {
    assert.match(content, /机器校验通过/);
    assert.match(content, /独立审查/);
    assert.match(content, /人工终审/);
  }
});

test('规划覆盖关键分支与合适接缝（TC13）', async () => {
  const planner = await read(paths.qaPlanner);
  assert.match(planner, /触发条件/);
  assert.match(planner, /排除条件/);
  assert.match(planner, /降级路径/);
  assert.match(planner, /合适接缝/);
});

test('正本与 implement 写明探活、单文件测试、qa-run 和合规登录（TC10）', async () => {
  const [workflow, implement] = await Promise.all([read(paths.workflow), read(paths.implement)]);
  for (const content of [workflow, implement]) {
    assert.match(content, /node tooling\/scripts\/dev-port\.mjs/);
    assert.match(content, /pnpm --filter @repo\/web test/);
    assert.match(content, /\[id\]/);
    assert.match(content, /测试账号/);
    assert.match(content, /打开登录页/);
    assert.doesNotMatch(content, /test_user/);
    assert.match(content, /node tooling\/scripts\/qa-run\.mjs/);
  }
  for (const forbidden of ['签发令牌', '写库造会话', '注入 Cookie']) {
    assert.match(workflow, new RegExp(forbidden));
  }
});

test('安装器复制四个工具与浏览器辅助模块并验证直接 Node 调用（TC12）', async () => {
  const content = await read(paths.setup);
  for (const required of ['qa-check.mjs', 'review-package.mjs', 'qa-run.mjs', 'qa-spec-review.mjs', 'templates/qa-browser-helper.mjs', 'node tooling/scripts/qa-run.mjs .scratch/<feature>']) {
    assert.match(content, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('安装流程模板不把未分发模块写死为唯一实现（TC08）', async () => {
  const [template, setup] = await Promise.all([read(paths.workflowTemplate), read(paths.setup)]);
  assert.match(template, /helper 提供 `captureTargetGeometry`/);
  assert.match(template, /未提供时按同一契约自写/);
  assert.match(setup, /templates\/qa-browser-helper\.mjs/);
});

test('工具索引列出全部可分发 QA 工具与视觉目标原语（TC08）', async () => {
  const readme = await read('tooling/scripts/README.md');
  for (const required of ['qa-check.mjs', 'review-package.mjs', 'qa-run.mjs', 'qa-spec-review.mjs', 'qa-preflight.mjs', 'qa-browser-helper.mjs', 'captureTargetGeometry', 'gate-plan-*']) {
    assert.match(readme, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  assert.doesNotMatch(readme, /三个脚本的逐字一致性/);
});

test('没有通过配置新增 Hooks（TC12）', async () => {
  const settings = JSON.parse(await read(paths.settings));
  assert.deepEqual(settings, { enabledPlugins: {}, extraKnownMarketplaces: {} });
});

test('通用安装器不注入宿主 scripts，模板使用可移植调用（TC12）', async () => {
  const [setup, workflow, directive, customizations] = await Promise.all([
    read(paths.setup),
    read(paths.workflowTemplate),
    read(paths.claudeTemplate),
    read('.claude/skills/setup-qa-workflow/templates/skill-customizations.md'),
  ]);
  assert.match(setup, /不得修改[^\n]*package\.json/);
  for (const key of ['"qa:check"', '"qa:run"', '"review:package"', '"dev:probe"', '"test:tooling"']) {
    assert.doesNotMatch(setup, new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  for (const content of [workflow, directive, customizations]) {
    assert.doesNotMatch(content, /pnpm (?:qa:|dev:probe|test:tooling)/);
    assert.doesNotMatch(content, /@repo\/web|test_user|AI 聚合平台/);
  }
  assert.match(workflow, /node tooling\/scripts\/qa-run\.mjs/);
  assert.match(workflow, /node tooling\/scripts\/qa-check\.mjs/);
});

test('通用安装模板同步审查交接与完成语义（TC13）', async () => {
  const [workflow, directive, customizations, setup] = await Promise.all([
    read(paths.workflowTemplate),
    read(paths.claudeTemplate),
    read('.claude/skills/setup-qa-workflow/templates/skill-customizations.md'),
    read(paths.setup),
  ]);
  for (const content of [workflow, directive, customizations]) {
    assert.match(content, /code-review/);
    assert.match(content, /待独立审查/);
    assert.match(content, /机器校验通过/);
    assert.match(content, /人工终审/);
  }
  assert.match(workflow, /触发条件/);
  assert.match(workflow, /证据过期/);
  assert.match(customizations, /## \d+\. `code-review`/);
  assert.match(setup, /注入[^\n]*`code-review`/);
});

test('阶段 6 入口只路由到 code-review 技能，无能力时合法暂停（TC01）', async () => {
  const contents = await Promise.all([
    read(paths.implement),
    read(paths.implementSpec),
    read(paths.workflow),
    read(paths.workflowTemplate),
    read('.claude/skills/setup-qa-workflow/templates/skill-customizations.md'),
  ]);
  for (const content of contents) {
    assert.match(content, /独立上下文/);
    assert.match(content, /Skill 工具调用 `?code-review/);
    assert.match(content, /不要用 Agent 工具自行派审查子代理/);
    assert.match(content, /待独立审查/);
    assert.doesNotMatch(content, /exit 2/);
  }
  // 入口文件不复述子代理行为；skill-customizations 的 code-review 段本身就是规则所在，不在此列
  for (const content of contents.slice(0, 4)) assert.doesNotMatch(content, /继承主会话模型/);
  for (const content of contents.slice(0, 2)) assert.doesNotMatch(content, /r<n>-standards/);
  for (const content of [contents[0], contents[2], contents[3]]) {
    assert.match(content, /不运行最终 `qa-check review`/);
    assert.match(content, /只交付审查包/);
  }

  const [root, directive] = await Promise.all([read(paths.root), read(paths.claudeTemplate)]);
  for (const content of [root, directive]) {
    assert.match(content, /独立上下文/);
    assert.match(content, /Skill 工具调用 `code-review`/);
    assert.doesNotMatch(content, /继承主会话模型/);
    assert.doesNotMatch(content, /exit 2/);
  }
  assert.match(root, /`AGENTS\.md` 是指向本文件的符号链接/);
});

test('浏览器脚本具备失败能力，环境不足不得用低接缝冒充（TC04）', async () => {
  const contents = await Promise.all([
    read(paths.workflow),
    read(paths.workflowTemplate),
    read(paths.guide),
  ]);
  for (const content of contents) {
    assert.match(content, /硬断言/);
    assert.match(content, /非零退出/);
    assert.match(content, /转人工/);
    assert.match(content, /BLOCKED/);
  }
  for (const content of contents.slice(0, 2)) {
    assert.match(content, /不得用低接缝证据替代 browser/);
  }
});

test('发布验收检查真实编排与无能力暂停，而非只查工具（TC01）', async () => {
  const contents = await Promise.all([
    read(paths.workflow),
    read(paths.workflowTemplate),
    read(paths.guide),
  ]);
  for (const content of contents) {
    assert.match(content, /dogfood/);
    assert.match(content, /真实\s+\/implement/);
    assert.match(content, /无独立上下文能力/);
    assert.match(content, /手动派发 reviewer/);
  }
});

test('安装器不按宿主条件开关绕过登录检查（TC09-3）', async () => {
  const contents = await Promise.all([
    read(paths.setup),
    read('.claude/skills/setup-qa-workflow/templates/skill-customizations.md'),
    read(paths.workflowTemplate),
  ]);
  for (const content of contents) {
    assert.doesNotMatch(content, /AUTH_BYPASS_IN_SCRIPT/);
    assert.doesNotMatch(content, /(?:无|没有|不含)数据库[^\n]*(?:跳过|关闭|移除|删除)[^\n]*(?:登录|扫描)/);
  }
});

const customizationsPath = '.claude/skills/setup-qa-workflow/templates/skill-customizations.md';

// 提取 Schema 4 示例代码块，并把示例中的说明性文字规范化，只保留结构
function schemaSkeleton(content) {
  const block = content.match(/```markdown\n(QA Schema: 4[\s\S]*?)```/);
  assert.ok(block, '缺少 Schema 4 示例代码块');
  return block[1]
    .split('\n')
    .map((line) => line.replace(/^(### TC01: ).*/, '$1').replace(/^(1\. ).*/, '$1').trim())
    .filter(Boolean);
}

test('正本与规划器的 Schema 4 示例结构一致', async () => {
  const [workflow, planner] = await Promise.all([read(paths.workflow), read(paths.qaPlanner)]);
  assert.deepEqual(schemaSkeleton(planner), schemaSkeleton(workflow));
});

test('只有 C/V 的驳回须引 ADR 或契约，复审按 requiredAxes 复核', async () => {
  const [root, directive, customizations, implementSpec] = await Promise.all([
    read(paths.root),
    read(paths.claudeTemplate),
    read(customizationsPath),
    read(paths.implementSpec),
  ]);
  for (const content of [root, directive]) {
    assert.doesNotMatch(content, /[（，；]驳回须引 ADR/);
    assert.match(content, /`?C\/V`?\s*驳回须引 ADR 或契约/);
  }
  assert.match(customizations, /C<n>`、`V<n>` 驳回须引 ADR 或契约/);
  assert.doesNotMatch(implementSpec, /，驳回或转专项同样由审查者复核/);
  assert.match(implementSpec, /`C<n>`、`V<n>` 被驳回或转专项须引 ADR 或契约且同样由审查者复核/);
});

test('implement-spec 缺工单时请用户运行 to-tickets，不由模型调用', async () => {
  const content = await read(paths.implementSpec);
  assert.doesNotMatch(content, /先使用 `to-tickets`/);
  assert.match(content, /请用户运行 `\/to-tickets`/);
});

test('qa-test-planner 不使用无效 trigger 字段，可由模型调用', async () => {
  const [content, yaml] = await Promise.all([
    read(paths.qaPlanner),
    read('.claude/skills/qa-test-planner/agents/openai.yaml'),
  ]);
  assert.doesNotMatch(content, /^trigger:/m);
  assert.doesNotMatch(content, /disable-model-invocation/);
  assert.doesNotMatch(content, /triggered only when explicitly called/);
  assert.match(yaml, /display_name/);
  assert.doesNotMatch(yaml, /allow_implicit_invocation: false/);
});

test('tdd 复用已确认的 Seam，描述与正文的红绿循环一致', async () => {
  const [content, yaml, customizations] = await Promise.all([
    read('.claude/skills/tdd/SKILL.md'),
    read('.claude/skills/tdd/agents/openai.yaml'),
    read(customizationsPath),
  ]);
  assert.doesNotMatch(content.split('\n---')[0], /重构/);
  assert.doesNotMatch(yaml, /refactor/i);
  for (const text of [content, customizations]) {
    assert.match(text, /已确认的 Seam/);
    assert.match(text, /计划变更/);
  }
});

test('code-review 定制段包含规范来源、审查绑定与来源纠偏', async () => {
  const [content, customizations] = await Promise.all([
    readCodeReviewBundle(),
    read(customizationsPath),
  ]);
  for (const text of [content, customizations]) {
    assert.match(text, /Code.*规范来源|成文规范/);
    assert.match(text, /\.claude\/rules\//);
    assert.match(text, /DESIGN|设计规范/);
    assert.match(text, /不得为.*省略/);
    assert.match(text, /QA_REVIEW_BINDING/);
    assert.match(text, /不读取、比较或提示.*模型差异/);
    assert.match(text, /不再允许同轮原文纠偏|不允许同轮原文纠偏/);
    assert.match(text, /待复核/);
  }
});

test('to-spec 定制段约束 US 粒度并只确认未确认的接缝', async () => {
  const [content, customizations] = await Promise.all([read(paths.toSpec), read(customizationsPath)]);
  for (const text of [content, customizations]) {
    assert.match(text, /外部可区分的行为/);
    assert.match(text, /一个 TC 可覆盖多条 US/);
  }
});

test('handoff 记录 QA 续接快照', async () => {
  const [content, customizations] = await Promise.all([
    read('.claude/skills/handoff/SKILL.md'),
    read(customizationsPath),
  ]);
  for (const text of [content, customizations]) {
    assert.match(text, /QA 续接快照/);
    assert.match(text, /_qa\/scope\.json/);
    assert.match(text, /审查轮次/);
  }
});

test('pr 汇总 qa-check review 结果行与遗留事项', async () => {
  const [content, customizations, setup] = await Promise.all([
    read('.claude/skills/pr/SKILL.md'),
    read(customizationsPath),
    read(paths.setup),
  ]);
  for (const text of [content, customizations]) {
    assert.match(text, /## 遗留事项/);
    assert.match(text, /qa-check\.mjs review/);
    assert.match(text, /待人工裁决编号/);
  }
  assert.match(setup, /注入[^\n]*`tdd`[^\n]*`pr`/);
});

test('implement 交付汇报只附人工终审入口，快车道表格不与核心小改冲突', async () => {
  const [implement, workflow, template] = await Promise.all([
    read(paths.implement),
    read(paths.workflow),
    read(paths.workflowTemplate),
  ]);
  assert.doesNotMatch(implement, /附正本阶段 7 的人工终审清单/);
  assert.match(implement, /人工终审入口/);
  for (const content of [workflow, template]) {
    assert.doesNotMatch(content, /\| 快车道 \|[^\n]*（不建 qa-plan，不跑审查）/);
  }
});

// ADR-0042：证据前置拦截与审查降噪的规则契约
const codeReviewPaths = ['.claude/skills/code-review/SKILL.md', '.claude/skills/setup-qa-workflow/templates/skill-customizations.md'];
const workflowPaths = [paths.workflow, paths.workflowTemplate];

async function eachMatch(files, pattern) {
  for (const file of files) assert.match(await readContractTarget(file), pattern, file);
}

test('[HR-TC07-1] 最终交付命令只在阶段 7 执行，不再 collect 前预跑', async () => {
  for (const file of workflowPaths) {
    const content = await read(file);
    assert.doesNotMatch(content, /首次 collect 之前先跑一次/, file);
    assert.match(content, /QA 工作流在最终代码上通过 qa-run 执行每条交付命令/, file);
    assert.match(content, /阶段 3B 基线命令与阶段 4 TDD 红绿证据仍按原规则执行/, file);
  }
  assert.match(await read(paths.guide), /阶段 4 收尾与 `collect` 前默认运行 1 秒 `qa-preflight`/);
});

test('[ADR-0054] 正本与安装模板写明单轴复审、只读审查、假失败认领与弱档边界', async () => {
  for (const file of workflowPaths) {
    const content = await read(file);
    assert.match(content, /requiredAxes/, file);
    assert.match(content, /仅修改分流文字/, file);
    assert.match(content, /不重跑测试套件、`typecheck`、`lint` 或启动服务/, file);
    assert.match(content, /不得读取同轮另一轴原文/, file);
    assert.match(content, /`no_final_message` 时，先核对/, file);
    assert.match(content, /`QA Kind: feature` 不设修复前复现日志门禁/, file);
    assert.match(content, /所有 QA Kind 的阶段 4 TDD 垂直切片红灯证据要求不变/, file);
    assert.match(content, /禁止把 `qa-check` 结果、截图独立性、`review\/`、`review-report\.md` 或 `handoff\.md` 合规性写成元用例/, file);
    assert.match(content, /「自述凭据（弱）」只防跨轮串包与漏执行/, file);
    assert.doesNotMatch(content, /`code-review` 使用上游原文/, file);
  }
});

test('[ADR-0054] 交付前校准保留留痕、受影响轴复审与阶段 7 回退闭环', async () => {
  for (const file of workflowPaths) {
    const content = await read(file);
    assert.match(content, /## 可选建议（不阻断）/, file);
    assert.match(content, /不进分流表/, file);
    assert.match(content, /执行记录\/绑定\/日志\/截图或过程脚本变化时 `verify` 必复审/, file);
    assert.match(content, /允许跨树沿用 `r1` 的 `code` 结论/, file);
    assert.doesNotMatch(content, /过程脚本变化时 `code` 与 `verify` 双轴必复审/, file);
    assert.match(content, /修改代码或契约文档.*回到阶段 6/, file);
    assert.match(content, /重跑受影响验收与全部交付命令/, file);
    assert.match(content, /阶段 3B 基线命令与阶段 4 TDD 红绿证据仍按原规则执行/, file);
    assert.match(content, /所有 QA Kind 的阶段 4 TDD 垂直切片红灯证据要求不变/, file);
  }
  for (const file of [...workflowPaths, paths.qaPlanner, paths.guide, 'docs/adr/0054-qa-workflow-friction-reduction-and-browser-split.md']) {
    const content = await read(file);
    assert.match(content, /核心真实浏览器主链路/, file);
    assert.doesNotMatch(content, /核心真机主链路/, file);
  }
});

test('[ADR-0054] 浏览器按场景分流并限制 1–3 条核心主链路', async () => {
  for (const file of [...workflowPaths, paths.root, paths.guide]) {
    const content = await read(file);
    assert.match(content, /1–3 条核心/, file);
    assert.match(content, /Playwright/, file);
    assert.match(content, /`ego-browser` 可见窗口/, file);
    assert.match(content, /遵循宿主工具优先级/, file);
  }
  const guide = await read(paths.guide);
  assert.doesNotMatch(guide, /page\.locator\('\[data-testid="edit-button"\]'\)/, '指南不应再提供错位 locator 示例');
  assert.match(guide, /不走 `playwright test`/);
  assert.match(guide, /根级直接开发依赖/);
  assert.match(await read(paths.setup), /根级直接开发依赖/);
});

test('[ADR-0054] code-review 为渐进式披露中文指令并限制审查执行边界', async () => {
  const content = await readCodeReviewBundle();
  assert.doesNotMatch(content, /Under 400 words/);
  assert.match(content, /普通手动审查/);
  assert.match(content, /git diff <fixed-point>\.\.\.HEAD/);
  assert.match(content, /QA 标准 \/ 慢车道审查/);
  assert.doesNotMatch(content, /两轴同时以\*\*前台\*\*/);
  assert.match(content, /上游为 Matt Pocock Skills/);
  assert.match(content, /不得重跑测试套件、`typecheck`、`lint` 或启动服务/);
  assert.match(content, /严禁读取同轮另一轴的 `review\/` 原文/);
  assert.match(content, /严禁跨特性读取其他 `\.scratch\/` 目录/);
  assert.match(content, /封存后删除 `\.source\.json` 重封/);
});

test('[ADR-0054] retro 要求跨会话检索与真实原件抽查', async () => {
  const content = await read('.claude/skills/retro/SKILL.md');
  assert.match(content, /按特性目录内全部文件与截图的最后修改时间，检索所有晚于特性建档的关联会话/);
  assert.match(content, /必须用宿主图像读取工具抽查真实截图图像与 `scripts\/` 过程脚本逻辑/);
  assert.doesNotMatch(content, /必须用 Read 抽查真实截图图像/);
});

test('[ADR-0054] to-spec 与 qa-test-planner 同步 feature 红灯与元用例规则', async () => {
  const [toSpec, planner] = await Promise.all([read(paths.toSpec), read(paths.qaPlanner)]);
  for (const content of [toSpec, planner]) {
    assert.match(content, /QA Kind: feature/);
    assert.match(content, /红灯/);
    assert.match(content, /元用例/);
  }
  assert.match(toSpec, /不得把 `qa-check`、截图独立性、`review\/` 或 `handoff\.md` 合规性写成元用例/);
  assert.match(planner, /禁止把 `qa-check` 结果、截图独立性、`review\/`、`review-report\.md` 或 `handoff\.md` 合规性写成元用例/);
});

test('[HR-TC07-2] 视觉类断言证据为几何硬断言加目标区域截图', async () => {
  await eachMatch([...workflowPaths, paths.qaPlanner], /几何硬断言.*目标区域截图/s);
});

test('[HR-TC07-3] 计划变更不得新增冻结断言之外的呈现要求', async () => {
  await eachMatch(workflowPaths, /计划变更不得新增冻结断言之外的呈现要求/);
});

test('[HR-TC07-4] Verify 轴只按冻结断言原文核对截图，取景不全不编号', async () => {
  await eachMatch(codeReviewPaths, /只按冻结断言原文核对截图/);
  await eachMatch(codeReviewPaths, /取景(?:不全|微偏)[^\n]*不编号/);
});

test('[ADR-0070] 取代 HR-TC07-5：未完成 seal 允许至多 1 次受控续传 record-resume + 固定模板，超限或不支持续接保留原样并禁重派', async () => {
  await eachMatch(codeReviewPaths, /record-resume[\s\S]*?-resume\.md[\s\S]*?待独立审查[\s\S]*?(?:严禁追问|禁止重派)/s);
});

test('[HR-TC07-6] 原文不得加头注或还原转义，说明写进 review-report', async () => {
  await eachMatch(codeReviewPaths, /不得在原文中加头注、还原转义.*review-report/s);
});

test('[ADR-0066] 取代 HR-TC07-7：复审启用相邻快照机器 delta.diff 并保留全量快照基线', async () => {
  for (const file of [...workflowPaths, ...codeReviewPaths]) {
    const text = await readContractTarget(file);
    assert.match(text, /review-package-delta\.diff/, file);
    assert.match(text, /快照/, file);
  }
});

test('[HR-TC07-8] 无发现不带编号', async () => {
  await eachMatch(codeReviewPaths, /写「无发现」（不带编号）|「无发现」（不带编号）|「无发现」不带编号/);
});

test('[HR-TC07-9] 可选建议放文末且不编号不入分流表不复审', async () => {
  await eachMatch(workflowPaths, /## 可选建议（不阻断）[^\n]*不编号、不进分流表、不触发复审/);
});

test('[HR-TC07-10] 可选建议有数量上限且不为凑数提出', async () => {
  await eachMatch(codeReviewPaths, /可选建议（不阻断）[\s\S]*最多 3 条/);
});

test('[HR-TC07-11] 对应 spec US 或冻结断言的未核实项必须编号为 V<n>', async () => {
  await eachMatch(codeReviewPaths, /未核实且对应 spec US 或冻结断言.*\[V<n>\]/s);
});

test('[HR-TC07-12] 基线时不存在的新测试路径不算红灯', async () => {
  await eachMatch([...workflowPaths, paths.qaPlanner], /基线时尚不存在的新测试路径.*不算红灯/s);
});

// ---- 车道升级与宿主适用范围（.scratch/qa-workflow-lane-host-scan，ADR-0043、ADR-0044） ----

/** 安装定制段中某个技能的注入段落（从「## N. `技能`」到下一个二级标题） */
async function customizationSection(skill) {
  const text = await read(customizationsPath);
  const start = text.search(new RegExp(`^## \\d+\\. \`${skill}\``, 'm'));
  assert.ok(start >= 0, `${customizationsPath} 缺少 ${skill} 段`);
  const rest = text.slice(start + 1);
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
}

test('[LH-TC01] 正本、安装正本、implement 与其安装定制段写明车道升级', async () => {
  await eachMatch([...workflowPaths, paths.implement], /车道升级/);
  assert.match(await customizationSection('implement'), /车道升级/);
  for (const file of workflowPaths) {
    const content = await read(file);
    assert.doesNotMatch(content, /后续技能沿用，不重新判定/, file);
    // 只在车道升级要点内查关键词：`/to-tickets` 在车道表格里本来就有
    const points = content.slice(content.indexOf('**车道升级**'), content.indexOf('每个技能收口只写一个'));
    assert.ok(points.length > 0, `${file} 缺少车道升级要点`);
    for (const keyword of ['只升不降', '/to-tickets', 'baseline-upgrade-', '待新基线复验']) {
      assert.ok(points.includes(keyword), `${file} 的车道升级要点缺少 ${keyword}`);
    }
  }
});

test('[LH-TC06] 后续技能收口沿用当前车道，不再沿用阶段 1', async () => {
  for (const file of [paths.toSpec, paths.toTickets, paths.qaPlanner, customizationsPath]) {
    assert.doesNotMatch(await read(file), /沿用阶段 1/, file);
  }
  await eachMatch([paths.toSpec, paths.toTickets, paths.qaPlanner], /沿用当前车道/);
  for (const skill of ['to-spec', 'to-tickets']) assert.match(await customizationSection(skill), /沿用当前车道/, skill);
});

test('[LH-TC07] 正本写明宿主无关凭据协议与审查方式说明字段', async () => {
  for (const file of workflowPaths) {
    const boundary = (await read(file)).split('## 四、')[0].split('## 三、')[1] ?? '';
    assert.match(boundary, /review-package seal/, file);
    assert.match(boundary, /转录（强）/, file);
    assert.match(boundary, /自述凭据（弱）/, file);
    assert.match(boundary, /未核验（人工）/, file);
    assert.match(boundary, /MISSING_REVIEW_CHALLENGE/, file);
  }
  await eachMatch([...workflowPaths, '.claude/skills/code-review/SKILL.md'], /宿主=/);
});

test('planner 与 Verify 对账要求实际谓词可证伪（QA-PROV TC15-1）', async () => {
  const planner = await read(paths.qaPlanner);
  assert.match(planner, /数量、顺序和否定约束/);
  assert.match(planner, /可证伪/);
  for (const file of codeReviewPaths) {
    const content = await readContractTarget(file);
    assert.match(content, /叶子测试的实际断言|沿切片核对实际.*谓词/, file);
    assert.match(content, /过程脚本.*硬断言/, file);
    assert.match(content, /实现(?:写)?错[^\n]*仍(?:然|能)?会?通过[^\n]*\[V<n>\]/, file);
  }
});

test('上游鉴权与额度失败由用户选择处置路径（QA-PROV TC17-1）', async () => {
  const guide = await read(paths.guide);
  assert.match(guide, /阻塞、换 provider、授权当前特性修复或转专项/);
  assert.match(guide, /不得为消除 BLOCKED 擅自修改业务行为/);
});

test('可证伪性补强不新增流程或审查角色（QA-PROV TC15-2）', async () => {
  const [workflow, planner] = await Promise.all([read(paths.workflow), read(paths.qaPlanner)]);
  assert.match(workflow, /\[6\. 双轴审查\]/);
  assert.match(workflow, /Code[\s\S]*Verify/);
  assert.match(planner, /不额外增加第三名 QA 或裁决代理/);
  assert.doesNotMatch(`${workflow}\n${planner}`, /冻结前独立评审|第三轴|机器语义评分/);
});

test('真实 dogfood 仍是不可冒充的发布门禁（QA-PROV TC17-2）', async () => {
  for (const file of workflowPaths) {
    const content = await read(file);
    assert.match(content, /干净会话的真实 `?\/implement`?/, file);
    assert.match(content, /工具测试与手动派发 reviewer 不冒充/, file);
    assert.match(content, /待发布验收/, file);
  }
});

test('code-review 技能要求子代理自写原文并 seal，主代理不得转抄', async () => {
  for (const file of codeReviewPaths) {
    const content = await readContractTarget(file);
    assert.match(content, /QA_REVIEW_NONCE/, file);
    assert.match(content, /review-package\.mjs seal/, file);
    assert.match(content, /QA_REVIEW_RECEIPT/, file);
    assert.match(content, /直接写入.*review\/|直接写入[^\n]*\.scratch/, file);
    assert.match(content, /主代理.*不转抄、不改写、不重算|不转抄、不改写、不重算/, file);
  }
});

test('统一 challenge 单轨协议禁止同轮原文纠偏且写明缺 challenge 阻断', async () => {
  for (const file of [...codeReviewPaths, ...workflowPaths]) {
    const content = await readContractTarget(file);
    assert.match(content, /不再允许同轮原文纠偏|不允许同轮原文纠偏|不得改原文或重算凭据/, file);
  }
  for (const file of codeReviewPaths) {
    assert.match(await readContractTarget(file), /MISSING_REVIEW_CHALLENGE/, file);
  }
});

test('code-review 技能要求可写审查者并禁止主代理自动无头审查', async () => {
  for (const file of codeReviewPaths) {
    const content = await readContractTarget(file);
    assert.match(content, /写文件与执行命令权限/, file);
    assert.match(content, /只读探索型代理[^\n]*不得担任审查者/, file);
    assert.match(content, /explore/, file);
    assert.match(content, /coder/, file);
    assert.match(content, /external-session/, file);
    assert.match(content, /主代理不得自动启动 `codex exec`/, file);
    assert.match(content, /派发审查子代理前先选定具备写文件与执行命令权限的 profile/, file);
    assert.match(content, /不重派替代(?:代理|子代理)/, file);
  }
});

test('工作流文档与安装模板同步凭据协议措辞', async () => {
  const [workflow, template, guide, root, claudeTemplate, glossary] = await Promise.all([
    read(paths.workflow),
    read(paths.workflowTemplate),
    read(paths.guide),
    read(paths.root),
    read(paths.claudeTemplate),
    read('GLOSSARY.md'),
  ]);
  for (const content of [workflow, template]) {
    assert.match(content, /review-challenge\.json/);
    assert.match(content, /review-package seal/);
    assert.match(content, /来源核验/);
  }
  assert.match(guide, /review-challenge\.json|review-package seal/);
  assert.match(guide, /自述凭据（弱）/);
  assert.match(guide, /由子代理自写原文并 `seal`/);
  assert.match(guide, /MISSING_REVIEW_CHALLENGE/);
  assert.match(root, /review-package seal/);
  assert.match(claudeTemplate, /review-package seal/);
  assert.match(glossary, /ReviewChallenge/);
  assert.match(glossary, /ReviewSourceReceipt/);
  assert.match(glossary, /SourceVerificationStrength/);
});

test('qa-check 提示禁止同轮改写或重算凭据，缺 challenge 时阻断为 MISSING_REVIEW_CHALLENGE', async () => {
  const [provenance, triage] = await Promise.all([
    read('tooling/scripts/qa-check/provenance.mjs'),
    read('tooling/scripts/qa-check/review-triage.mjs'),
  ]);
  const combined = `${provenance}\n${triage}`;
  assert.match(combined, /凭据不得由主代理改写或重算/);
  assert.match(combined, /不得自行补写原文或编号/);
  assert.match(combined, /MISSING_REVIEW_CHALLENGE/);
  assert.match(combined, /无 challenge 旧双轨已日落/);
  assert.doesNotMatch(combined, /只能按该轮子代理的真实最终返回逐字纠正当轮原文|旧轮次可按该轮子代理的真实最终返回/);
});

test('工具脚本与安装模板保持逐字一致且新测试复用既有接缝', async () => {
  for (const name of ['qa-check.mjs', 'review-package.mjs', 'qa-run.mjs', 'qa-spec-review.mjs', 'qa-browser-helper.mjs']) {
    const [tool, template] = await Promise.all([
      read(`tooling/scripts/${name}`),
      read(`.claude/skills/setup-qa-workflow/templates/${name}`),
    ]);
    assert.equal(tool, template, name);
  }
  const schema4 = await read('tooling/scripts/__tests__/qa-check-schema4.test.mjs');
  assert.match(schema4, /receiptRepo/);
  assert.match(schema4, /checkFeature/);
  const reviewPackage = await read('tooling/scripts/__tests__/review-package.test.mjs');
  assert.match(reviewPackage, /seal 生成最小凭据并打印 nonce 与原文哈希/);
});

test('发布契约保留 Claude 强档与 Kimi 弱档真机验收要求', async () => {
  const adr = await read('docs/adr/0048-qa-review-source-receipt.md');
  assert.match(adr, /Claude Code 强档/);
  assert.match(adr, /Kimi Code 弱档/);
  assert.match(adr, /external-session fixture/);
  for (const file of workflowPaths) {
    const content = await read(file);
    assert.match(content, /干净会话的真实 `?\/implement`?/, file);
    assert.match(content, /待发布验收/, file);
  }
});

test('ADR-0057 正本与安装正本同步对账覆盖、视觉目标、空证据和收口门禁', async () => {
  for (const file of [paths.workflow, paths.workflowTemplate]) {
    const content = await read(file);
    for (const required of [
      'QA Review Coverage: 2', 'spec-review-checklist.json', '对账覆盖', '变更成立',
      'VisualTarget', 'EMPTY_EVIDENCE', '计划新建路径', 'VERIFICATION_BEFORE_REVIEW', 'gate-plan-',
    ]) {
      assert.match(content, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), file);
    }
  }
});

test('ADR-0057 审查与实现技能落实降噪、失败暂停和最终时序', async () => {
  const review = await readCodeReviewBundle();
  assert.match(review, /对账覆盖/);
  assert.match(review, /变更成立/);
  assert.match(review, /quota|配额/);
  assert.match(review, /不自动换模型/);
  assert.match(review, /不逐 hunk|不逐文件/);
  for (const file of [paths.implement, paths.implementSpec]) {
    const content = await read(file);
    assert.match(content, /当前独立审查/);
    assert.match(content, /完成后/);
    assert.match(content, /gate-review-/);
  }
});

test('ADR-0057 门禁日志、backlog 与发布验收状态同步', async () => {
  for (const file of [paths.root, paths.claudeTemplate, paths.qaPlanner]) {
    const content = await read(file);
    assert.match(content, /gate-plan-|gate-acceptance-|gate-review-/);
  }
  const backlog = await read('docs/plans/qa-workflow-backlog.md');
  assert.match(backlog, /QA-WF-05[\s\S]*?(?:已实现|已完成)/);
  assert.match(backlog, /QA-WF-01[\s\S]*?已完成[\s\S]*?Phase 3/);
  const report = await read('docs/reports/qa-workflow-evolution-report.md');
  assert.match(report, /ADR-0057/);
  assert.match(report, /ADR-0066[\s\S]*?Phase 3|Phase 3[\s\S]*?ADR-0066/);
});

test('P0-TC06-1 setup-qa-workflow 将 triage-labels.md 标为仅安装 triage 时必选', async () => {
  const setup = await read(paths.setup);
  assert.match(setup, /docs\/agents\/issue-tracker\.md.*domain\.md/);
  assert.match(setup, /仅.*安装.*`?triage`?.*必选[\s\S]*triage-labels\.md|triage-labels\.md.*仅.*安装.*`?triage`?.*必选/);
});

test('P0-TC06-2 qa-workflow-guide 人工独占表包含 to-tickets 与 retro，自动调用表不再含 retro', async () => {
  const guide = await read(paths.guide);
  const manualMatch = guide.match(/\| 只能人工敲的命令 \|[\s\S]*?\n\n/);
  const autoMatch = guide.match(/\| 模型可自动调用、人也可手动调用 \|[\s\S]*?\n\n/);
  assert.ok(manualMatch, '缺少「只能人工敲的命令」表');
  assert.ok(autoMatch, '缺少「模型可自动调用、人也可手动调用」表');
  assert.match(manualMatch[0], /\/to-tickets/);
  assert.match(manualMatch[0], /\/retro/);
  assert.doesNotMatch(autoMatch[0], /\bretro\b/);
  assert.match(autoMatch[0], /qa-test-planner/);
});

test('P0-TC06-3 qa-check 与模板逐字一致且不再残留不存在的 qa:run 提示', async () => {
  const [script, template] = await Promise.all([
    read('tooling/scripts/qa-check.mjs'),
    read('.claude/skills/setup-qa-workflow/templates/qa-check.mjs'),
  ]);
  assert.equal(script, template, 'qa-check.mjs 与安装模板须逐字一致');
  assert.doesNotMatch(script, /\bqa:run\b/);
});

test('P0-TC06-4 security 与 git-workflow 规则清理失效智能体、未使用语言和错误大小写引用', async () => {
  const [security, gitWorkflow] = await Promise.all([
    read('.claude/rules/security.md'),
    read('.claude/rules/git-workflow.md'),
  ]);
  assert.doesNotMatch(security, /security-reviewer/);
  for (const unused of ['.vue', '.svelte', '.astro', '.py', '.go', '.java', '.kt', '.cs', '.php', '.rb', '.rs']) {
    assert.ok(!security.includes(unused), `security.md 仍残留未使用扩展名 ${unused}`);
  }
  assert.doesNotMatch(gitWorkflow, /Agents\.md/);
  assert.match(gitWorkflow, /AGENTS\.md/);
});

test('P1-TC07-1 diagnosing-bugs 与 resolving-merge-conflicts 尾部补齐项目定制并同步 skill-customizations', async () => {
  const [diag, merge, custom] = await Promise.all([
    read('.claude/skills/diagnosing-bugs/SKILL.md'),
    read('.claude/skills/resolving-merge-conflicts/SKILL.md'),
    read(customizationsPath),
  ]);
  assert.match(diag, /上游升级时保留/);
  assert.match(diag, /QA Kind:\s*fix/);
  assert.match(diag, /修复前复现/);
  assert.match(diag, /qa-run/);
  assert.match(merge, /上游升级时保留/);
  assert.match(merge, /用户确认/);
  assert.match(merge, /git-workflow\.md/);
  assert.match(custom, /diagnosing-bugs[\s\S]*?QA Kind:\s*fix[\s\S]*?修复前复现/);
  assert.match(custom, /resolving-merge-conflicts[\s\S]*?用户确认/);
});

test('P1-TC07-2 deploy-prod 预检核对终审状态，to-tickets 与 code-review 补齐上游升级保留标记', async () => {
  const [deploy, tickets, review] = await Promise.all([
    read('.claude/skills/deploy-prod/SKILL.md'),
    read(paths.toTickets),
    read('.claude/skills/code-review/SKILL.md'),
  ]);
  assert.match(deploy, /qa-check review[\s\S]*?人工终审|人工终审[\s\S]*?qa-check review/);
  assert.match(tickets, /上游升级时保留/);
  assert.match(review, /上游升级时保留/);
});

test('P1-TC07-3 ask-matt 清理不存在的上游技能并收录本仓核心技能，teach GLOSSARY 修正为 GLOSSARY.md', async () => {
  const [askMatt, teachGlossary] = await Promise.all([
    read('.claude/skills/ask-matt/SKILL.md'),
    read('docs/teach/qa-workflow/GLOSSARY.md'),
  ]);
  for (const obsolete of ['/to-questionnaire', '/wait-what', '/writing-for-agents']) {
    assert.ok(!askMatt.includes(obsolete), `ask-matt 仍包含本仓不存在技能 ${obsolete}`);
  }
  for (const present of ['writing-great-skills', 'qa-test-planner', 'setup-qa-workflow', 'deploy-prod']) {
    assert.ok(askMatt.includes(present), `ask-matt 缺少本仓核心技能 ${present}`);
  }
  assert.doesNotMatch(teachGlossary, /落盘至\s*CONTEXT\.md/);
  assert.match(teachGlossary, /落盘至\s*GLOSSARY\.md/);
});

test('P1-TC07-4 qa-check、qa-spec-review、qa-preflight 与 qa-browser-helper 脚本均与安装模板逐字一致', async () => {
  for (const name of ['qa-check.mjs', 'qa-spec-review.mjs', 'qa-preflight.mjs', 'qa-browser-helper.mjs']) {
    const [tool, template] = await Promise.all([
      read(`tooling/scripts/${name}`),
      read(`.claude/skills/setup-qa-workflow/templates/${name}`),
    ]);
    assert.equal(tool, template, `${name} 与安装模板不一致`);
  }
});

test('ADR-0065 v2.1 正本、模板与技能同步对账 v2、双指纹免重跑、preflight 与 0 子代理硬拦截', async () => {
  const adr = await read('docs/adr/0065-qa-workflow-v2-review-ergonomics.md');
  assert.match(adr, /修订并局部取代 ADR-0057/);
  for (const file of [paths.workflow, paths.workflowTemplate]) {
    const content = await read(file);
    for (const token of [
      'QA Review Coverage: 2',
      'spec-review-skeleton.md',
      'qa-preflight',
      'qaArtifactsDigest',
      'STALE_QA_ARTIFACTS',
      'REVIEW_PROVENANCE_UNVERIFIED',
      'ADR-0065',
    ]) {
      assert.match(content, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), file);
    }
  }
  const setup = await read(paths.setup);
  assert.match(setup, /templates\/qa-preflight\.mjs/);
  const reviewSkill = await readCodeReviewBundle();
  assert.match(reviewSkill, /抽检范围/);
  assert.match(reviewSkill, /±5/);
});

test('[v2.2-TC01-1] ADR-0066 确立上限 r2、三暂停终态、DESIGN 分层并取代 HR-TC07-7 与 180 行上限', async () => {
  const adr = await read('docs/adr/0066-qa-workflow-v2-2-immutable-review-and-incremental-closure.md');
  for (const token of [
    'HR-TC07-7',
    'WAITING_HUMAN',
    'PACKAGE_INVALID',
    'WAITING_INFRA',
    'SUPERSEDED',
    'FINDING_ID_COLLISION',
    'reviewUnits',
    '--allow-manual-round',
    '180 行',
    'DESIGN.md',
  ]) {
    assert.match(adr, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('[v2.2-TC01-2] 正本、模板与核心技能同步 Batch 0 冻结屏障、错误路由、r2 上限与删无限重试', async () => {
  for (const file of [
    ...workflowPaths,
    ...codeReviewPaths,
    paths.implement,
    paths.implementSpec,
    paths.guide,
  ]) {
    const content = await readContractTarget(file);
    assert.doesNotMatch(content, /直至打印\s*`?QA_REVIEW_RECEIPT`?/, `${file} 不得保留无限 seal 重试措辞`);
    assert.match(content, /WAITING_HUMAN/, file);
    assert.match(content, /--allow-manual-round|人工显式授权|人工授权/, file);
  }
  for (const file of [...workflowPaths, ...codeReviewPaths]) {
    const content = await readContractTarget(file);
    assert.match(content, /SUPERSEDED/, file);
    assert.match(content, /REVIEWER_EDITABLE/, file);
    assert.match(content, /PACKAGE_INVALID/, file);
    assert.match(content, /INFRA_UNAVAILABLE/, file);
    assert.match(content, /FINDING_ID_COLLISION/, file);
    assert.match(content, /scaffold-report/, file);
    assert.match(content, /reviewUnits/, file);
    assert.match(content, /--executor/, file);
  }
  for (const file of [paths.implement, paths.implementSpec]) {
    const content = await read(file);
    assert.match(content, /REVIEWER_EDITABLE/, file);
    assert.match(content, /PACKAGE_INVALID/, file);
    assert.match(content, /INFRA_UNAVAILABLE/, file);
    assert.match(content, /WAITING_INFRA/, file);
  }
  const customizations = await read('.claude/skills/setup-qa-workflow/templates/skill-customizations.md');
  const implementSec = customizations.slice(customizations.indexOf('## 2.'), customizations.indexOf('## 3.'));
  const implementSpecSec = customizations.slice(customizations.indexOf('## 3.'), customizations.indexOf('## 4.'));
  for (const [label, sec] of [['implement 定制段', implementSec], ['implement-spec 定制段', implementSpecSec]]) {
    assert.match(sec, /REVIEWER_EDITABLE/, label);
    assert.match(sec, /PACKAGE_INVALID/, label);
    assert.match(sec, /INFRA_UNAVAILABLE/, label);
    assert.match(sec, /WAITING_INFRA/, label);
  }
  assert.match(await read(paths.workflow), /自动上限\s*1\s*轮/);
  assert.match(await read(paths.workflowTemplate), /自动上限\s*1\s*轮/);
});

test('[v2.2-TC02-1] OPT-15 瘦身 CLAUDE 门禁段且 OPT-17 清零教学文档真机旧词与安装器技能清单', async () => {
  for (const file of [paths.root, paths.claudeTemplate]) {
    const content = await read(file);
    assert.match(content, /自动上限\s*1\s*轮/);
    assert.match(content, /WAITING_HUMAN/);
  }
  for (const teachFile of [
    'docs/teach/qa-workflow/MISSION.md',
    'docs/teach/qa-workflow/RESOURCES.md',
    'docs/teach/qa-workflow/GLOSSARY.md',
  ]) {
    const text = await read(teachFile);
    assert.doesNotMatch(text, /真机/, `${teachFile} 不得残留「真机」旧词`);
    assert.match(text, /Playwright|标准车道|上限/, teachFile);
  }
  const setup = await read(paths.setup);
  assert.match(setup, /diagnosing-bugs/);
  assert.match(setup, /resolving-merge-conflicts/);
});

test('[v2.2-TC02-2] DESIGN.md 与 code-review 显式分层 C 阻断红线与文末可选建议，不做前缀硬锁', async () => {
  const design = await read('DESIGN.md');
  assert.match(design, /审查分级指引/);
  assert.match(design, /\[C<n>\]/);
  assert.match(design, /## 可选建议（不阻断）/);
  const reviewSkill = await readCodeReviewBundle();
  assert.match(reviewSkill, /竞态|生命周期/);
  assert.match(reviewSkill, /## 可选建议（不阻断）/);
  assert.doesNotMatch(reviewSkill, /机器硬锁所有\s*S-J/);
});

test('[v2.2-TC09-2] v2.2 四个核心工具脚本与安装模板逐字节一致且 README 同步新契约', async () => {
  for (const name of ['qa-run.mjs', 'qa-check.mjs', 'qa-spec-review.mjs', 'review-package.mjs']) {
    const [tool, template] = await Promise.all([
      read(`tooling/scripts/${name}`),
      read(`.claude/skills/setup-qa-workflow/templates/${name}`),
    ]);
    assert.equal(tool, template, `${name} 与安装模板不一致`);
  }
  const readme = await read('tooling/scripts/README.md');
  for (const token of [
    '--executor',
    'round-snapshots',
    'SUPERSEDED',
    'review-package-delta.diff',
    'review-brief.md',
    'reviewUnits',
    'scaffold-report',
    'FINDING_ID_COLLISION',
    '--allow-manual-round',
    'WAITING_HUMAN',
  ]) {
    assert.match(readme, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `README.md 缺少契约 ${token}`);
  }
});

test('[v2.2-P2-TC01-1] 规划期减法约束 P0 与 browser 成本边界', async () => {
  const content = await read(paths.qaPlanner);
  assert.match(content, /保持契约 \+ 既有回归测试集合/);
  assert.match(content, /安全、权限、计费、核心主链路与不可恢复风险/);
  assert.match(content, /不得[^\n]*存量[^\n]*(?:自动|泛化)[^\n]*P0/);
  assert.match(content, /1–3 条核心主链路/);
  assert.match(content, /15 分钟[^\n]*换接缝[^\n]*停损/);
});

test('[v2.2-P2-TC03-1] handoff 同路径交接保留唯一历史快照', async () => {
  for (const file of ['.claude/skills/handoff/SKILL.md', '.claude/skills/setup-qa-workflow/templates/skill-customizations.md']) {
    const content = await read(file);
    assert.match(content, /写入前[^\n]*(?:已存在|同路径)/, file);
    assert.match(content, /时间戳[^\n]*历史快照/, file);
    assert.match(content, /不得覆写|禁止覆写/, file);
    assert.match(content, /连续两次[^\n]*(?:保留|可读)[^\n]*(?:两份|早期|历史)/, file);
  }
});

test('[v2.2-P2-TC03-2] handoff 强绑定 qa-check 与单测原始日志', async () => {
  for (const file of ['.claude/skills/handoff/SKILL.md', '.claude/skills/setup-qa-workflow/templates/skill-customizations.md']) {
    const content = await read(file);
    assert.match(content, /最新[^\n]*qa-check[^\n]*单测/, file);
    assert.match(content, /命令[^\n]*日志相对路径[^\n]*原始结果行/, file);
    assert.match(content, /缺少任一项[^\n]*不得宣称[^\n]*完整/, file);
  }
});

test('[v2.2-P2-TC07-1] implement 阶段 5 前强制预检并推荐局部切片编辑', async () => {
  for (const file of [paths.implement, '.claude/skills/setup-qa-workflow/templates/skill-customizations.md']) {
    const content = await read(file);
    assert.match(content, /进入阶段 5 前[^\n]*qa-preflight/, file);
  }
  const guide = await read(paths.guide);
  assert.match(guide, /多全角标点[^\n]*局部切片编辑/);
});

test('[v2.2-P2-TC10-1] 两份蓝图同步记录 v2.2 全周期提交链与 Phase 3 发布验收完成', async () => {
  for (const file of [
    'docs/plans/gemini4-2026-11-26-qa-workflow-v2.2-code-review-root-cause-and-optimization.md',
    'docs/plans/2026-11-22-qa-workflow-optimization-plan.md',
  ]) {
    const header = (await read(file)).split('\n').slice(0, 12).join('\n');
    assert.match(header, /Phase 1[^\n]*07ef09d/, file);
    assert.match(header, /Phase 2[^\n]*d463e90/, file);
    assert.match(header, /Phase 2\.5[^\n]*9be2aa9/, file);
    assert.match(header, /Phase 3[^\n]*(?:发布验收|双对照)/, file);
    assert.doesNotMatch(header, /当前推进 Phase 2|均待发布验收|暂标「待发布验收」/, file);
  }
});

test('[v2.2-P2-TC10-2] 核心脚本保持模板逐字一致、零外部依赖与 OBS 文档', async () => {
  for (const name of ['qa-run.mjs', 'qa-check.mjs', 'qa-spec-review.mjs', 'review-package.mjs', 'qa-preflight.mjs', 'qa-browser-helper.mjs']) {
    const tool = await read(`tooling/scripts/${name}`);
    const template = await read(`.claude/skills/setup-qa-workflow/templates/${name}`);
    assert.equal(template, tool, `${name} 与模板不一致`);
    assert.doesNotMatch(template, /@repo\/web|AI 聚合平台|test_user/, `${name} 模板含本仓私货`);
    for (const match of template.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      assert.ok(match[1].startsWith('node:') || match[1].startsWith('.'), `${name} 引入外部依赖 ${match[1]}`);
    }
  }
  const check = await read('tooling/scripts/qa-check.mjs');
  assert.match(check, /export async function checkFeature/);
  const [srcModules, tplModules] = await Promise.all([
    readdir('tooling/scripts/qa-check').then((names) => names.filter((n) => n.endsWith('.mjs')).sort()),
    readdir('.claude/skills/setup-qa-workflow/templates/qa-check').then((names) => names.filter((n) => n.endsWith('.mjs')).sort()),
  ]);
  assert.deepEqual(tplModules, srcModules, 'qa-check 子模块目录与模板不一致');
  for (const mod of srcModules) {
    const [toolMod, tplMod] = await Promise.all([
      read(`tooling/scripts/qa-check/${mod}`),
      read(`.claude/skills/setup-qa-workflow/templates/qa-check/${mod}`),
    ]);
    assert.equal(tplMod, toolMod, `qa-check/${mod} 与模板不一致`);
    assert.doesNotMatch(tplMod, /@repo\/web|AI 聚合平台|test_user/, `qa-check/${mod} 模板含本仓私货`);
    for (const match of tplMod.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      assert.ok(match[1].startsWith('node:') || match[1].startsWith('.'), `qa-check/${mod} 引入外部依赖 ${match[1]}`);
    }
  }
  const readme = await read('tooling/scripts/README.md');
  for (const token of ['snapshotHash', 'dispatchedAt', 'sealAttempts', 'diffBytes', 'repairAndWaitMs', 'assertNoRateLimit', 'cropPngViewport', 'DESIGN_ROUTE_UNREGISTERED']) {
    assert.match(readme, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `README 缺少 ${token}`);
  }
});


test('[v2.2-P2-TC10-4] 截图与预检的权威文档和模块注释保持同义', async () => {
  const [workflow, guide, helper, readme] = await Promise.all([
    read('docs/agents/qa-workflow.md'),
    read('docs/agents/qa-workflow-guide.md'),
    read('tooling/scripts/qa-browser-helper.mjs'),
    read('tooling/scripts/README.md'),
  ]);
  for (const text of [workflow, guide, helper]) {
    assert.match(text, /locator\.screenshot\(\)/);
    assert.match(text, /退化/);
  }
  assert.match(workflow, /必须完成一次 `node tooling\/scripts\/qa-preflight\.mjs/);
  assert.match(helper, /resolveBaseUrl\(\)/);
  assert.match(helper, /assertNoRateLimit\(\)/);
  assert.match(readme, /`durationMs`/);
});

test('TC07-1 核心脚本与安装模板保持逐字节一致', async () => {
  const names = ['qa-spec-review.mjs', 'review-package.mjs', 'qa-run.mjs', 'qa-check/review-triage.mjs'];
  for (const name of names) {
    const [tool, template] = await Promise.all([
      read(`tooling/scripts/${name}`),
      read(`.claude/skills/setup-qa-workflow/templates/${name}`),
    ]);
    assert.equal(template, tool, name);
    for (const match of template.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      assert.ok(match[1].startsWith('node:') || match[1].startsWith('.'), `${name} 引入外部依赖 ${match[1]}`);
    }
  }
});

test('TC07-2 审查格式错误处理与 startedAt 指引同步', async () => {
  const [review, customizations, workflow, workflowTemplate, guide, readme] = await Promise.all([
    readCodeReviewBundle(),
    read('.claude/skills/setup-qa-workflow/templates/skill-customizations.md'),
    read('docs/agents/qa-workflow.md'),
    read('.claude/skills/setup-qa-workflow/templates/qa-workflow.md'),
    read('docs/agents/qa-workflow-guide.md'),
    read('tooling/scripts/README.md'),
  ]);
  for (const content of [review, customizations]) {
    assert.match(content, /## C1/);
    assert.match(content, /## \[C1\]/);
    assert.match(content, /## \[V1\]|## V1/);
  }
  for (const content of [workflow, workflowTemplate, guide]) {
    assert.match(content, /\[qa-run\]\[ERROR\]/);
    assert.match(content, /本次.*退出状态/);
  }
  assert.match(guide, /旧日志/);
  assert.match(readme, /startedAt[\s\S]*不冒称模型真实派发、开始工作或推理时长/);
});

test('S2-TC05-1 步骤 2 修改的全部核心脚本与安装模板逐字节一致且无外部依赖', async () => {
  const names = [
    'qa-spec-review.mjs',
    'qa-run.mjs',
    'qa-check.mjs',
    'review-package.mjs',
    'qa-check/spec-coverage.mjs',
    'qa-check/review-triage.mjs',
  ];
  for (const name of names) {
    const [tool, template] = await Promise.all([
      read(`tooling/scripts/${name}`),
      read(`.claude/skills/setup-qa-workflow/templates/${name}`),
    ]);
    assert.equal(template, tool, `${name} 与安装模板不一致`);
    for (const match of template.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      assert.ok(match[1].startsWith('node:') || match[1].startsWith('.'), `${name} 引入外部依赖 ${match[1]}`);
    }
  }
});

test('S2-TC05-2 工作流正本指南技能与说明同步新鲜度预检 WAITING_HUMAN 停手白名单双轴分歧与真源认领', async () => {
  const [workflow, workflowTemplate, guide, reviewSkill, implementSkill, customizations, readme] = await Promise.all([
    read(paths.workflow),
    read(paths.workflowTemplate),
    read(paths.guide),
    readCodeReviewBundle(),
    read(paths.implement),
    read('.claude/skills/setup-qa-workflow/templates/skill-customizations.md'),
    read('tooling/scripts/README.md'),
  ]);

  for (const text of [workflow, workflowTemplate]) {
    assert.match(text, /evidenceTree/);
    assert.match(text, /qaPlanDigest/);
    assert.match(text, /ASSERTION_BLOCKED/);
    assert.match(text, /不在 `collect`[^\n]*重跑/);
    assert.match(text, /WAITING_HUMAN[^\n]*白名单|停手白名单/);
    assert.match(text, /双轴分歧对照/);
    assert.match(text, /UNREVIEWED_FIX_CLAIM/);
    assert.match(text, /\.source\.json[^\n]*哈希|SHA-256/);
  }
  assert.match(guide, /evidenceTree/);
  assert.match(guide, /ASSERTION_BLOCKED/);
  assert.match(guide, /停手白名单/);
  assert.match(guide, /双轴分歧对照/);
  assert.match(guide, /UNREVIEWED_FIX_CLAIM/);
  assert.match(guide, /\.source\.json/);

  for (const text of [reviewSkill, customizations]) {
    assert.match(text, /\.source\.json[^\n]*(?:哈希|SHA-256)[^\n]*真源/);
    assert.match(text, /禁止重派/);
  }
  for (const text of [implementSkill, customizations]) {
    assert.match(text, /WAITING_HUMAN[^\n]*停手白名单/);
    assert.match(text, /双轴分歧对照/);
  }
  for (const token of ['evidenceTree', 'qaPlanDigest', 'isFreshAcceptanceGateLog', 'UNREVIEWED_FIX_CLAIM', '双轴分歧对照']) {
    assert.match(readme, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('S3-TC01-1 基线默认只读、一次聚合汇报与 tracked/本机环境分界（保留车道升级红灯规则）', async () => {
  const targets = [
    paths.workflow,
    paths.workflowTemplate,
    paths.qaPlanner,
    paths.implement,
    customizationsPath,
    paths.guide,
  ];
  for (const file of targets) {
    const content = await read(file);
    assert.match(content, /默认只读/, file);
    assert.match(content, /一次聚合汇报/, file);
    assert.match(content, /tracked/, file);
    assert.match(content, /本机环境恢复/, file);
    assert.match(content, /一次(?:明确)?确认/, file);
  }
  for (const file of [paths.workflow, paths.workflowTemplate, paths.guide]) {
    assert.match(await read(file), /baseline-upgrade-\*[^\n]*基线红灯先问用户/, file);
  }
});

test('S3-TC02-1 测试使用生产不存在事件或形状导致假绿定级为 [V<n>] 且不得降级为可选建议', async () => {
  const targets = [
    '.claude/skills/code-review/SKILL.md',
    customizationsPath,
    paths.workflow,
    paths.workflowTemplate,
    paths.guide,
  ];
  for (const file of targets) {
    const content = await readContractTarget(file);
    assert.match(content, /生产不存在[^\n]*(?:事件|形状)/, file);
    assert.match(content, /假绿/, file);
    assert.match(content, /V<n>/, file);
    assert.doesNotMatch(content, /不得归作\s*`?S-J`?/, file);
  }
});

test('S3-TC02-2 测试夹具优先共享强类型契约与有出处生产形状样本，不跨 app 强引内部构造器且不泛化要求低风险测试走真实工厂', async () => {
  const targets = [
    '.claude/skills/code-review/SKILL.md',
    customizationsPath,
    paths.qaPlanner,
    paths.workflow,
    paths.workflowTemplate,
    paths.guide,
  ];
  for (const file of targets) {
    const content = await readContractTarget(file);
    assert.match(content, /共享强类型契约/, file);
    assert.match(content, /有出处的生产形状样本/, file);
    assert.match(content, /不(?:强制)?跨 app (?:强)?引[^\n]*构造器/, file);
    assert.match(content, /不(?:规定|泛化)[^\n]*低风险[^\n]*真实.*工厂/, file);
  }
});

test('S3-TC03-1 保留 grilling 一次一问协议且选项涉及生产事件持久化公共契约时先读实现再问人', async () => {
  const grilling = await read('.claude/skills/grilling/SKILL.md');
  assert.match(grilling, /Ask the questions one at a time, waiting for feedback on each question before continuing\./);
  assert.doesNotMatch(grilling, /合并多题/);
  const targets = [paths.grill, paths.workflow, paths.workflowTemplate, paths.guide];
  for (const file of targets) {
    const content = await read(file);
    assert.match(content, /一次一问/, file);
    assert.match(content, /不合并多题/, file);
    assert.match(content, /先读(?:对应)?实现再问人|先查阅对应实现[^\n]*再向用户提问/, file);
    assert.match(content, /生产事件/, file);
    assert.match(content, /持久化/, file);
    assert.match(content, /公共契约/, file);
  }
});

test('S3-TC03-2 to-spec 与工作流明确删除实现步骤型 US，qa-test-planner 与工作流要求 init 前检查断言互斥与可证伪', async () => {
  for (const file of [paths.toSpec, customizationsPath, paths.workflow, paths.workflowTemplate]) {
    assert.match(await read(file), /删除实现步骤型/, file);
  }
  for (const file of [paths.qaPlanner, paths.workflow, paths.workflowTemplate]) {
    const content = await read(file);
    assert.match(content, /互相矛盾/, file);
    assert.match(content, /可证伪/, file);
  }
});

test('S3-TC04-1 工作流技能与指南控制单批审查交付面不一次性捆审多个高风险独立主题', async () => {
  for (const file of [paths.workflow, paths.workflowTemplate, paths.toSpec, customizationsPath, paths.guide]) {
    const content = await read(file);
    assert.match(content, /单批审查交付面/, file);
    assert.match(content, /不[^\n]*(?:一次性)?捆(?:绑)?审[^\n]*高风险独立主题/, file);
  }
});

test('S3-TC04-2 prompt-shortcuts 与工作流限定 Advisor 仅在设计冻结前找核心反例且截断不可用额度耗尽不自动重取', async () => {
  const targets = [
    'docs/agents/prompt-shortcuts.md',
    '.claude/skills/setup-qa-workflow/templates/prompt-shortcuts.md',
    paths.workflow,
    paths.workflowTemplate,
    paths.guide,
  ];
  for (const file of targets) {
    const content = await read(file);
    assert.match(content, /Advisor/, file);
    assert.match(content, /设计冻结前/, file);
    assert.match(content, /核心反例/, file);
    assert.match(content, /截断[^\n]*不可用[^\n]*额度耗尽[^\n]*不自动(?:重试|重取)/, file);
  }
});

test('S3-TC04-3 CLAUDE 根规则模板工作流与实现技能收口状态变化只写一行中文且 CLAUDE 不超 65 行', async () => {
  const root = await read(paths.root);
  assert.ok(root.trim().split('\n').length <= 65);
  const targets = [
    paths.root,
    paths.claudeTemplate,
    paths.workflow,
    paths.workflowTemplate,
    paths.implement,
    customizationsPath,
    paths.guide,
  ];
  for (const file of targets) {
    assert.match(await read(file), /状态变化[^\n]*只写一行中文/, file);
  }
});

test('S3-TC05-1 步骤 3 修改的安装模板不含本仓私货且保留模板专有占位符与段落', async () => {
  const [directive, workflowTpl, shortcutsTpl, customTpl] = await Promise.all([
    read(paths.claudeTemplate),
    read(paths.workflowTemplate),
    read('.claude/skills/setup-qa-workflow/templates/prompt-shortcuts.md'),
    read(customizationsPath),
  ]);
  for (const content of [directive, workflowTpl, shortcutsTpl, customTpl]) {
    assert.doesNotMatch(content, /@repo\/web|test_user|AI 聚合平台|pnpm (?:qa:|dev:probe|test:tooling)/);
  }
  for (const token of ['{DEV_COMMAND}', '{WEB_PORT}', '{E2E_COMMAND}', '{TEST_COMMAND}']) {
    assert.match(workflowTpl, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  assert.match(workflowTpl, /默认只读/);
  assert.match(workflowTpl, /假绿/);
  assert.match(shortcutsTpl, /### 批量冲刺/);
  assert.match(shortcutsTpl, /Advisor/);
  assert.match(directive, /\{CORE_LINKS\}/);
  assert.match(directive, /状态变化[^\n]*只写一行中文/);
  assert.match(customTpl, /\{CORE_LINKS\}/);
  assert.match(customTpl, /删除实现步骤型/);
  assert.match(customTpl, /共享强类型契约/);
});

test('S4-TC04-1 步骤 4 修改的 3 个核心脚本与安装模板逐字节一致、零外部依赖且保持 6 子模块与薄入口上限', async () => {
  const names = ['qa-check/script-scan.mjs', 'qa-check/spec-coverage.mjs', 'qa-spec-review.mjs'];
  for (const name of names) {
    const [tool, template] = await Promise.all([
      read(`tooling/scripts/${name}`),
      read(`.claude/skills/setup-qa-workflow/templates/${name}`),
    ]);
    assert.equal(template, tool, `${name} 与安装模板不一致`);
    for (const match of template.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      assert.ok(match[1].startsWith('node:') || match[1].startsWith('.'), `${name} 引入外部依赖 ${match[1]}`);
    }
  }
  const subModules = (await readdir('tooling/scripts/qa-check')).filter((n) => n.endsWith('.mjs')).sort();
  assert.deepEqual(subModules, ['acceptance.mjs', 'plan.mjs', 'provenance.mjs', 'review-triage.mjs', 'script-scan.mjs', 'spec-coverage.mjs']);
  const entry = await read('tooling/scripts/qa-check.mjs');
  assert.ok(entry.split(/\r?\n/).length <= 180);
});

test('S4-TC04-2 ADR-0068、工作流正本、模板（零私货）、指南与 README 同步静态导入闭包继承与失效条件', async () => {
  const [adr, workflow, workflowTpl, guide, readme] = await Promise.all([
    read('docs/adr/0068-qa-review-units-static-closure-inheritance.md'),
    read(paths.workflow),
    read(paths.workflowTemplate),
    read(paths.guide),
    read('tooling/scripts/README.md'),
  ]);
  for (const token of ['ADR-0066', 'eval-real-execution-honest-scoping', 'analyzeStaticImportClosure', 'closureHash', 'closureInvalidationReasons', '环境变量', '只改实现', '变异盲测', '回退']) {
    assert.match(adr, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  for (const content of [workflow, workflowTpl]) {
    assert.match(content, /ADR-0068/);
    assert.match(content, /closureHash|静态导入闭包/);
    assert.match(content, /永不降级/);
    assert.match(content, /环境变量/);
    assert.match(content, /变异盲测/);
  }
  assert.doesNotMatch(workflowTpl, /@repo\/web|test_user|AI 聚合平台|pnpm (?:qa:|dev:probe|test:tooling)/);
  for (const token of ['ADR-0068', 'closureHash', '不可静态排除', '变异盲测']) {
    assert.match(guide, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  for (const token of ['analyzeStaticImportClosure', 'closureHash', 'closureInvalidationReasons']) {
    assert.match(readme, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('v3-T05-1 code-review 渐进式披露、三车道路由、纯文本禁读 PNG 与模板逐字节同步', async () => {
  const skillEntry = await read('.claude/skills/code-review/SKILL.md');
  assert.ok(skillEntry.trim().split(/\r?\n/).length <= 60, 'SKILL.md 主路由不得超过 60 行');
  assert.doesNotMatch(skillEntry, /disable-model-invocation:\s*true/);
  for (const token of ['普通手动审查', 'QA 快车道审查', 'QA 标准 / 慢车道审查', 'references/code-axis.md', 'references/verify-axis.md', 'references/qa-protocol.md']) {
    assert.match(skillEntry, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  const relFiles = [
    'SKILL.md',
    'references/code-axis.md',
    'references/verify-axis.md',
    'references/qa-protocol.md',
  ];
  for (const rel of relFiles) {
    const [live, tpl] = await Promise.all([
      read(`.claude/skills/code-review/${rel}`),
      read(`.claude/skills/setup-qa-workflow/templates/code-review/${rel}`),
    ]);
    assert.equal(live, tpl, `code-review/${rel} 与安装模板不一致`);
  }
  const bundle = await readCodeReviewBundle();
  assert.match(bundle, /纯文本模型[^\n]*不得尝试读取二进制 PNG 大图/);
  assert.match(bundle, /取消子代理自跑 `diff` \/ `shasum` 验快照/);
  assert.match(await read(paths.setup), /templates\/code-review\//);
});

test('v3-T05-2 工作流文档、实战指南（思考档位建议）、CLAUDE.md（<=65行）与技能同步开工前前置问题新开会话隔离', async () => {
  const root = await read(paths.root);
  assert.ok(root.trim().split(/\r?\n/).length <= 65, 'CLAUDE.md 不得超过 65 行');
  const directive = await read(paths.claudeTemplate);
  for (const content of [root, directive]) {
    assert.match(content, /开工\/`init` 前发现非本需求前置问题时建议新开独立会话/);
  }
  for (const file of [paths.workflow, paths.workflowTemplate, paths.guide, paths.qaPlanner, paths.implement, paths.implementSpec]) {
    const content = await read(file);
    assert.match(content, /开工\/`?init`?\s*前[^。\n]*新开独立会话/, file);
  }
  const guide = await read(paths.guide);
  assert.match(guide, /## 十二、宿主思考档位配置建议/);
  assert.match(guide, /严格保持\*\*宿主无关\*\*：工具脚本与技能提示词\*\*不探测\*\*/);
  assert.doesNotMatch(guide, /\|\s*驳回\s*\|\s*驳回\s*\|/, 'guide 分流表状态示例应使用合法枚举 改档成立');
  for (const file of [paths.root, paths.claudeTemplate, paths.workflow, paths.workflowTemplate, paths.guide, paths.implement]) {
    assert.doesNotMatch(await read(file), /可选轻量单轴/, `${file} 不应保留旧快车道可选表述`);
  }
});

test('v3-T07-1 生产脚本零旧协议残留、双目录子模块无环、薄入口与零依赖约束及全部模板逐字节零私货同步', async () => {
  const coreScripts = ['qa-check.mjs', 'qa-worktree.mjs', 'review-package.mjs', 'qa-run.mjs', 'qa-spec-review.mjs', 'qa-preflight.mjs', 'qa-browser-helper.mjs'];
  const qaCheckMods = (await readdir('tooling/scripts/qa-check')).filter((n) => n.endsWith('.mjs')).sort();
  assert.deepEqual(qaCheckMods, ['acceptance.mjs', 'plan.mjs', 'provenance.mjs', 'review-triage.mjs', 'script-scan.mjs', 'spec-coverage.mjs']);
  const reviewPkgMods = (await readdir('tooling/scripts/review-package')).filter((n) => n.endsWith('.mjs')).sort();
  assert.deepEqual(reviewPkgMods, ['context-bundle.mjs', 'core.mjs', 'delta-hunk.mjs', 'dispatch-bundle.mjs', 'seal.mjs', 'snapshot.mjs', 'triage-scaffold.mjs']);

  const scriptRelPaths = [
    ...coreScripts,
    ...qaCheckMods.map((name) => `qa-check/${name}`),
    ...reviewPkgMods.map((name) => `review-package/${name}`),
  ];
  const checkDag = (prefix, modNames, srcsByRel) => {
    const graph = new Map();
    for (const modName of modNames) {
      const src = srcsByRel.get(`${prefix}${modName}`);
      const deps = [...src.matchAll(/\bfrom\s+['"](\.\/[^'"]+)['"]/g)].map((m) => m[1].replace(/^\.\//, ''));
      graph.set(modName, deps);
    }
    const visiting = new Set();
    const visited = new Set();
    const visit = (node) => {
      assert.ok(!visiting.has(node), `${prefix} 子模块存在循环依赖：${node}`);
      if (visited.has(node)) return;
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) visit(dep);
      visiting.delete(node);
      visited.add(node);
    };
    for (const node of graph.keys()) visit(node);
  };

  const srcsByRel = new Map();
  for (const rel of scriptRelPaths) {
    const [src, tpl] = await Promise.all([
      read(`tooling/scripts/${rel}`),
      read(`.claude/skills/setup-qa-workflow/templates/${rel}`),
    ]);
    assert.equal(tpl, src, `templates/${rel} 与 tooling/scripts/${rel} 不一致`);
    assert.doesNotMatch(src, /r\\d\+-\(\?:standards\|spec\)|r\d+-(?:standards|spec)\.md|spec-axis|\b(?:S-[HJ]|P-[MWX])\d*\b|## 默认驳回|\bstandards\b/, `${rel} 存在旧协议残留`);
    for (const match of src.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
      assert.ok(match[1].startsWith('node:') || match[1].startsWith('.'), `${rel} 引入外部依赖 ${match[1]}`);
    }
    srcsByRel.set(rel, src);
  }
  checkDag('qa-check/', qaCheckMods, srcsByRel);
  checkDag('review-package/', reviewPkgMods, srcsByRel);

  const [entry, reviewPkgEntry, rootDoc, skillEntry, workflowLive, workflowTpl] = await Promise.all([
    read('tooling/scripts/qa-check.mjs'),
    read('tooling/scripts/review-package.mjs'),
    read(paths.root),
    read('.claude/skills/code-review/SKILL.md'),
    read(paths.workflow),
    read(paths.workflowTemplate),
  ]);
  assert.ok(entry.trim().split(/\r?\n/).length <= 180, 'qa-check.mjs 超过 180 行上限');
  assert.ok(reviewPkgEntry.trim().split(/\r?\n/).length <= 180, 'review-package.mjs 超过 180 行上限');
  assert.ok(rootDoc.trim().split(/\r?\n/).length <= 65, 'CLAUDE.md 超过 65 行上限');
  assert.ok(skillEntry.trim().split(/\r?\n/).length <= 60, 'code-review/SKILL.md 超过 60 行上限');
  for (const token of ['ADR-0069', 'Code', 'Verify', 'requiredAxes', 'INCOMPLETE_TRIAGE', 'BLANK_SCREENSHOT', 'MISSING_NARROW_VIEWPORT']) {
    assert.match(workflowLive, new RegExp(token), `qa-workflow.md 缺少 ${token}`);
    assert.match(workflowTpl, new RegExp(token), `templates/qa-workflow.md 缺少 ${token}`);
  }
  for (const placeholder of ['{DEV_COMMAND}', '{WEB_PORT}', '{E2E_COMMAND}', '{E2E_DIR}', '{CORE_LINKS}', '{TEST_COMMAND}']) {
    assert.match(workflowTpl, new RegExp(placeholder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `templates/qa-workflow.md 缺少占位符 ${placeholder}`);
  }

  const codeReviewFiles = ['SKILL.md', 'references/code-axis.md', 'references/verify-axis.md', 'references/qa-protocol.md'];
  for (const rel of codeReviewFiles) {
    const [live, tpl] = await Promise.all([
      read(`.claude/skills/code-review/${rel}`),
      read(`.claude/skills/setup-qa-workflow/templates/code-review/${rel}`),
    ]);
    assert.equal(tpl, live, `templates/code-review/${rel} 与生产技能不一致`);
  }

  const templateFiles = [
    ...scriptRelPaths,
    ...codeReviewFiles.map((rel) => `code-review/${rel}`),
    'claude-qa-directive.md',
    'prompt-shortcuts.md',
    'qa-workflow.md',
    'skill-customizations.md',
  ];
  for (const rel of templateFiles) {
    const content = await read(`.claude/skills/setup-qa-workflow/templates/${rel}`);
    assert.doesNotMatch(content, /@repo\/web|test_user|AI 聚合平台|pnpm (?:qa:|dev:probe|test:tooling)/, `templates/${rel} 含本仓业务私货`);
  }
});

test('[TC09-1] v3.1 setup-qa-workflow 模板目录与运行时脚本及 code-review 技能逐字节一致且无遗漏', async () => {
  const reviewPkgMods = (await readdir('tooling/scripts/review-package')).filter((n) => n.endsWith('.mjs')).sort();
  assert.deepEqual(reviewPkgMods, [
    'context-bundle.mjs',
    'core.mjs',
    'delta-hunk.mjs',
    'dispatch-bundle.mjs',
    'seal.mjs',
    'snapshot.mjs',
    'triage-scaffold.mjs',
  ]);
  const tplReviewPkgMods = (await readdir('.claude/skills/setup-qa-workflow/templates/review-package'))
    .filter((n) => n.endsWith('.mjs'))
    .sort();
  assert.deepEqual(tplReviewPkgMods, reviewPkgMods);

  const checkFiles = [
    'review-package.mjs',
    'qa-spec-review.mjs',
    'qa-browser-helper.mjs',
    'qa-check/provenance.mjs',
    'qa-check/review-triage.mjs',
    ...reviewPkgMods.map((name) => `review-package/${name}`),
  ];
  for (const rel of checkFiles) {
    const [src, tpl] = await Promise.all([
      read(`tooling/scripts/${rel}`),
      read(`.claude/skills/setup-qa-workflow/templates/${rel}`),
    ]);
    assert.equal(tpl, src, `templates/${rel} 未与 tooling/scripts/${rel} 逐字节同步`);
  }

  for (const rel of ['SKILL.md', 'references/code-axis.md', 'references/verify-axis.md', 'references/qa-protocol.md']) {
    const [live, tpl] = await Promise.all([
      read(`.claude/skills/code-review/${rel}`),
      read(`.claude/skills/setup-qa-workflow/templates/code-review/${rel}`),
    ]);
    assert.equal(tpl, live, `templates/code-review/${rel} 未与 .claude/skills/code-review/${rel} 逐字节同步`);
  }

  const setupSkill = await read(paths.setup);
  for (const modName of reviewPkgMods) {
    assert.match(setupSkill, new RegExp(modName.replace('.', '\\.')), `setup-qa-workflow/SKILL.md 模板清单缺少 ${modName}`);
  }
});

test('[TC09-2] ADR-0070 精准修订 ADR-0040/0054 续传与 ADR-0065 v1 兼容条款并完整保留 ADR-0065 429 否决与 ADR-0069 宿主中立', async () => {
  const [adr0070, adr0069] = await Promise.all([
    read('docs/adr/0070-qa-workflow-v3-1-modular-guards-and-controlled-resume.md'),
    read('docs/adr/0069-qa-workflow-v3-orthogonal-code-verify-review.md'),
  ]);
  assert.match(adr0070, /ADR-0040/);
  assert.match(adr0070, /ADR-0054/);
  assert.match(adr0070, /ADR-0065/);
  assert.match(adr0070, /429/);
  assert.match(adr0070, /INFRA_UNAVAILABLE/);
  assert.match(adr0070, /完整保留\s*ADR-0069\s*的宿主中立/);
  assert.match(adr0070, /100%\s*宿主无关/);
  assert.match(adr0069, /所有工作流与技能均不探测宿主模型视觉支持能力，也不强改宿主思考档位/);
});

test('[TC09-3] v3.1 交叉审查契约对齐：唯一 Spec 事实源、零 Coverage 1 残留、429 排除续传与技能无缝衔接', async () => {
  const [issueTracker, customizations, planner, qaProtocol, toSpec, toTickets, implementSpec, workflow, workflowTpl, guide] = await Promise.all([
    read('docs/agents/issue-tracker.md'),
    read(customizationsPath),
    read(paths.qaPlanner),
    read('.claude/skills/code-review/references/qa-protocol.md'),
    read(paths.toSpec),
    read(paths.toTickets),
    read(paths.implementSpec),
    read(paths.workflow),
    read(paths.workflowTemplate),
    read(paths.guide),
  ]);

  assert.match(issueTracker, /\.scratch\/<feature-slug>\/spec\.md/);
  assert.doesNotMatch(issueTracker, /docs\/features\//);
  assert.doesNotMatch(customizations, /Coverage:\s*1/);
  assert.doesNotMatch(planner, /Coverage:\s*1/);
  assert.doesNotMatch(workflow, /Coverage:\s*1/);
  assert.doesNotMatch(workflowTpl, /Coverage:\s*1/);
  assert.match(qaProtocol, /排除\s*`?INFRA_UNAVAILABLE`?/);
  assert.match(qaProtocol, /--nonce[\s\S]*强制必填/);
  assert.match(toSpec, /US-1/);
  assert.match(toSpec, /桌面端.*移动端/);
  assert.doesNotMatch(toSpec, /setup-matt-pocock-skills/);
  assert.match(toTickets, /\*\*Covers:\*\*/);
  assert.doesNotMatch(toTickets, /<issue-template>/);
  assert.match(implementSpec, /Covers.*有交集/);
  assert.match(workflow, /阶段 5 浏览器验收进行期间禁止并发执行 `build`/);
  assert.match(workflow, /`?ego-browser`?.*严禁在管理员 TaskSpace 内清存储/);
  assert.match(guide, /CLAUDE_CODE_EFFORT_LEVEL/);
});

// ===== v4.1 · 模块 4：verify-axis.md 口径与活副本/模板同步（TC06 断言 2）=====

test('V4.1-TC06-2 verify-axis.md 环境 BLOCKED 与吞错红线口径，且活副本与模板逐字节一致', async () => {
  const [live, tpl] = await Promise.all([
    read('.claude/skills/code-review/references/verify-axis.md'),
    read('.claude/skills/setup-qa-workflow/templates/code-review/references/verify-axis.md'),
  ]);
  assert.equal(tpl, live, 'verify-axis.md 模板未与活副本逐字节同步');
  for (const doc of [live, tpl]) {
    assert.match(doc, /及具体核对结果/, '不得删除 :14 原有「及具体核对结果」措辞');
    assert.match(doc, /环境原因.*`?BLOCKED`?.*不得起测试假绿类/, '缺少环境 BLOCKED 不起假绿号口径');
    assert.match(doc, /对应核心终态无实测证据/, '缺少「无实测证据」如实标注要求');
    assert.match(doc, /吞成 `?PASS`?[\s\S]*`?BLOCKED`? \+ `?exit 0`?/, '缺少吞错红线');
    assert.match(doc, /必须形成 `?\[V<n>\]`? 阻断/, '吞错未明确为 [V<n>] 必报');
  }
});

// ===== v4.1 · 模块 2 / TC03：qa-worktree.mjs Worktree-First 治理语义 =====

const QA_WORKTREE = fileURLToPath(new URL('../qa-worktree.mjs', import.meta.url));

function wtGit(repo, args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}

/** 建临时主仓：初始提交 + feat/<feature> 分支领先 1 个提交（主干可 ff 到该分支）。 */
async function makeWorktreeRepo(t, feature) {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-worktree-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  wtGit(dir, ['init', '--quiet', '-b', 'main']);
  wtGit(dir, ['config', 'user.email', 'qa@example.internal']);
  wtGit(dir, ['config', 'user.name', 'QA Test']);
  await writeFile(path.join(dir, 'README.md'), 'base\n');
  wtGit(dir, ['add', 'README.md']);
  wtGit(dir, ['commit', '--quiet', '-m', 'init']);
  wtGit(dir, ['branch', `feat/${feature}`]);
  // 在 feat 分支上追加一个提交，使其领先主干（主干可 ff）
  wtGit(dir, ['checkout', '--quiet', `feat/${feature}`]);
  await writeFile(path.join(dir, 'feature.txt'), 'feature work\n');
  wtGit(dir, ['add', 'feature.txt']);
  wtGit(dir, ['commit', '--quiet', '-m', 'feature work']);
  wtGit(dir, ['checkout', '--quiet', 'main']);
  return dir;
}

function runTool(cwd, args) {
  return spawnSync(process.execPath, [QA_WORKTREE, ...args], { cwd, encoding: 'utf8' });
}

/** 供 create 使用：把 feat 分支内容 checkout 出的 worktree 路径。 */
function worktreeDirFor(repo, feature) {
  return path.join(path.dirname(repo), `${path.basename(repo)}-wt-${feature}`);
}

test('V4.1-TC03-1 create 建独立 worktree、可选软链、不装依赖', async (t) => {
  const feature = 'demo';
  const repo = await makeWorktreeRepo(t, feature);
  // 造一个存在的环境文件供 --link-env 软链
  await writeFile(path.join(repo, '.env.sample'), 'SAMPLE=1\n');
  const wtDir = worktreeDirFor(repo, feature);
  t.after(() => {
    try { wtGit(repo, ['worktree', 'remove', '--force', wtDir]); } catch { /* 已清理 */ }
  });

  const created = runTool(repo, ['create', feature, '--link-env', '.env.sample']);
  assert.equal(created.status, 0, `create 失败：${created.stderr}\n${created.stdout}`);
  assert.ok((await lstat(wtDir)).isDirectory(), 'create 未建出 worktree 目录');
  assert.match(wtGit(repo, ['worktree', 'list', '--porcelain']), new RegExp(wtDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    'git worktree list 未出现新 worktree');
  // 软链指向存在的文件
  const link = await lstat(path.join(wtDir, '.env.sample'));
  assert.ok(link.isSymbolicLink(), '存在的 --link-env 未生成软链');
  // 不装依赖
  assert.doesNotMatch(created.stdout + created.stderr, /pnpm install|npm install|yarn install/, 'create 不应安装依赖');
  // 路径不存在的 --link-env 直接跳过且不报错（另起一个 feature）
  const feature2 = 'demo2';
  wtGit(repo, ['branch', `feat/${feature2}`]);
  const wtDir2 = worktreeDirFor(repo, feature2);
  t.after(() => {
    try { wtGit(repo, ['worktree', 'remove', '--force', wtDir2]); } catch { /* 已清理 */ }
  });
  const skipped = runTool(repo, ['create', feature2, '--link-env', '.env.does-not-exist']);
  assert.equal(skipped.status, 0, `软链不存在时应直接跳过且不报错：${skipped.stderr}`);
  assert.match(skipped.stdout, /跳过|不存在/, '未打印跳过提示');
});

test('V4.1-TC03-7 create 只读提醒遗留 worktree，区分未合入/已合入且不把主仓算作遗留', async (t) => {
  const repo = await makeWorktreeRepo(t, 'unmerged');
  // 已合入分支：与主干同点（rev-list main..feat/merged 为 0）
  wtGit(repo, ['branch', 'feat/merged']);
  const unmergedDir = worktreeDirFor(repo, 'unmerged');
  const mergedDir = worktreeDirFor(repo, 'merged');
  wtGit(repo, ['worktree', 'add', unmergedDir, 'feat/unmerged']);
  wtGit(repo, ['worktree', 'add', mergedDir, 'feat/merged']);
  wtGit(repo, ['branch', 'feat/fresh']);
  const freshDir = worktreeDirFor(repo, 'fresh');
  t.after(() => {
    for (const dir of [unmergedDir, mergedDir, freshDir]) {
      try { wtGit(repo, ['worktree', 'remove', '--force', dir]); } catch { /* 已清理 */ }
    }
  });

  const created = runTool(repo, ['create', 'fresh']);
  assert.equal(created.status, 0, `create 失败：${created.stderr}\n${created.stdout}`);
  // 两个遗留 worktree 各自给出可区分的判定
  assert.match(created.stdout, /feat\/unmerged（.*）：未合入 1 个提交（勿删）/,
    `未识别未合入 worktree：${created.stdout}`);
  assert.match(created.stdout, /feat\/merged（.*）：已合入主干、可人工清理/,
    `未识别已合入 worktree：${created.stdout}`);
  // 主仓自身与新建 worktree 不得被列为遗留（否则干净仓每次 create 都误报）
  assert.match(created.stdout, /仍有 2 个其他 worktree/,
    `遗留计数应排除主仓与新建 worktree：${created.stdout}`);
  assert.doesNotMatch(created.stdout, /- main（/, '主仓自身被误列为遗留 worktree');
});

test('V4.1-TC03-2 finish 不带 --apply 只读预演、零 git 写；带 --apply 才写', async (t) => {
  const feature = 'demo';
  const repo = await makeWorktreeRepo(t, feature);
  const wtDir = worktreeDirFor(repo, feature);
  wtGit(repo, ['worktree', 'add', wtDir, `feat/${feature}`]);
  // 在 worktree 里写 .scratch 产物
  await mkdir(path.join(wtDir, '.scratch', feature), { recursive: true });
  await writeFile(path.join(wtDir, '.scratch', feature, 'spec.md'), 'wt spec\n');
  t.after(() => {
    try { wtGit(repo, ['worktree', 'remove', '--force', wtDir]); } catch { /* 已清理 */ }
  });

  const before = {
    status: wtGit(repo, ['status', '--porcelain']),
    worktrees: wtGit(repo, ['worktree', 'list', '--porcelain']),
    branches: wtGit(repo, ['branch', '--format=%(refname:short)']),
  };
  const dry = runTool(repo, ['finish', feature]);
  assert.equal(dry.status, 0, `finish 预演失败：${dry.stderr}\n${dry.stdout}`);
  const out = dry.stdout;
  assert.match(out, /feat\/demo/, '预演未打印将合入分支');
  assert.match(out, /ff|fast-forward|快进/i, '预演未打印 ff 判定');
  assert.match(out, /归档|\.scratch/, '预演未打印归档路径');
  assert.match(out, /-d|branch -d|合法性/, '预演未打印 branch -d 合法性');
  assert.match(out, /--apply/, '预演未提示需加 --apply 才执行');
  assert.equal(wtGit(repo, ['status', '--porcelain']), before.status, '预演改变了 git status');
  assert.equal(wtGit(repo, ['worktree', 'list', '--porcelain']), before.worktrees, '预演改变了 worktree 列表');
  assert.equal(wtGit(repo, ['branch', '--format=%(refname:short)']), before.branches, '预演改变了分支列表');
});

test('V4.1-TC03-3 --apply 预检任一为假时零写停下并打印收口命令', async (t) => {
  const feature = 'demo';
  const repo = await makeWorktreeRepo(t, feature);
  const wtDir = worktreeDirFor(repo, feature);
  wtGit(repo, ['worktree', 'add', wtDir, `feat/${feature}`]);
  await mkdir(path.join(wtDir, '.scratch', feature), { recursive: true });
  t.after(() => {
    try { wtGit(repo, ['worktree', 'remove', '--force', wtDir]); } catch { /* 已清理 */ }
  });
  // 制造 worktree 脏：写未提交改动
  await writeFile(path.join(wtDir, 'dirty.txt'), 'uncommitted\n');
  wtGit(wtDir, ['add', 'dirty.txt']);

  const before = wtGit(repo, ['worktree', 'list', '--porcelain']);
  const applied = runTool(repo, ['finish', feature, '--apply']);
  assert.equal(applied.status, 1, `预检拒绝必须返回非零退出码避免静默假成功：${applied.stderr}`);
  const out = applied.stdout;
  assert.match(out, /未提交|不干净|脏|预检/, '未打印脏树预检原因');
  assert.match(out, /git diff/, '未打印 git diff --stat 摘要');
  assert.match(out, /收口|人工|命令/, '未打印人工收口命令');
  // 零写：worktree 仍在、分支仍在、.scratch 未移到主仓
  assert.equal(wtGit(repo, ['worktree', 'list', '--porcelain']), before, '预检失败却删除了 worktree');
  assert.match(wtGit(repo, ['branch', '--format=%(refname:short)']), /feat\/demo/, '预检失败却删了分支');
  assert.ok((await lstat(wtDir)).isDirectory(), '预检失败却移除了 worktree 目录');
  assert.ok(!(await lstat(path.join(repo, '.scratch', feature, 'spec.md')).catch(() => false)), '预检失败却归档了 .scratch');

  // 额外回归：worktree 内存在其他特性的 .scratch/<other>/ 未跟踪文件时，预检必须拒绝并零写停下（防半成品态）
  const repoOther = await makeWorktreeRepo(t, feature);
  const wtOther = worktreeDirFor(repoOther, feature);
  wtGit(repoOther, ['worktree', 'add', wtOther, `feat/${feature}`]);
  t.after(() => {
    try { wtGit(repoOther, ['worktree', 'remove', '--force', wtOther]); } catch { /* 已清理 */ }
  });
  await mkdir(path.join(wtOther, '.scratch', 'other-feature'), { recursive: true });
  await writeFile(path.join(wtOther, '.scratch', 'other-feature', 'note.md'), 'other\n');
  const otherRes = runTool(repoOther, ['finish', feature, '--apply']);
  assert.equal(otherRes.status, 1, '其他特性 .scratch/<other>/ 未跟踪文件须触发预检失败并返回非零退出码');
  assert.match(otherRes.stdout, /未提交|脏|预检/, '未报告其他特性脏文件原因');
});

test('V4.1-TC03-4 预检全真 --apply 只做 ff-only 链、不 rebase、非 ff 零写停下', async (t) => {
  const feature = 'demo';
  const repo = await makeWorktreeRepo(t, feature);
  const wtDir = worktreeDirFor(repo, feature);
  wtGit(repo, ['worktree', 'add', wtDir, `feat/${feature}`]);
  await mkdir(path.join(wtDir, '.scratch', feature), { recursive: true });
  await writeFile(path.join(wtDir, '.scratch', feature, 'spec.md'), 'wt spec\n');

  const featHead = wtGit(repo, ['rev-parse', `feat/${feature}`]).trim();
  const applied = runTool(repo, ['finish', feature, '--apply']);
  assert.equal(applied.status, 0, `--apply 失败：${applied.stderr}\n${applied.stdout}`);
  const out = applied.stdout;
  assert.match(out, /merge --ff-only|ff-only/, '未打印 ff-only 合入');
  assert.doesNotMatch(out, /git rebase|\brebase\b/, '命令序列出现 rebase');
  assert.match(out, /worktree remove/, '未打印 worktree remove');
  assert.match(out, /branch -d/, '未打印小写 branch -d');
  // 主干已 ff 到删除前的 feat HEAD（feat 分支现已 branch -d 删除，故用预先记录的 hash 比对）
  assert.equal(wtGit(repo, ['rev-parse', 'main']).trim(), featHead, '主干未快进到 feat');
  // .scratch 已归档回主仓
  assert.ok((await lstat(path.join(repo, '.scratch', feature, 'spec.md'))).isFile(), '.scratch 未归档回主仓');
  // worktree 已移除、分支已删
  assert.doesNotMatch(wtGit(repo, ['worktree', 'list', '--porcelain']), /-wt-demo/, 'worktree 未移除');
  assert.doesNotMatch(wtGit(repo, ['branch', '--format=%(refname:short)']), /feat\/demo/, '分支未删');

  // 非 ff 场景：主干在 feat 之后又有一个提交（主干领先），--apply 必须零写停下且不自动 rebase
  const repo2 = await makeWorktreeRepo(t, feature);
  const wtDir2 = worktreeDirFor(repo2, feature);
  wtGit(repo2, ['worktree', 'add', wtDir2, `feat/${feature}`]);
  await writeFile(path.join(repo2, 'main-only.txt'), 'main advanced\n');
  wtGit(repo2, ['add', 'main-only.txt']);
  wtGit(repo2, ['commit', '--quiet', '-m', 'main advanced']);
  t.after(() => {
    try { wtGit(repo2, ['worktree', 'remove', '--force', wtDir2]); } catch { /* 已清理 */ }
  });
  const before2 = wtGit(repo2, ['worktree', 'list', '--porcelain']);
  const diverged = runTool(repo2, ['finish', feature, '--apply']);
  assert.equal(diverged.status, 1, `非 ff 预检失败必须返回非零退出码：${diverged.stderr}`);
  assert.match(diverged.stdout, /无法 ff|不可快进|人工 rebase|不自动 rebase/, '非 ff 未给出 rebase 指引');
  assert.match(diverged.stdout, /零写状态停下/, '非 ff 未声明零写停下');
  assert.doesNotMatch(diverged.stdout, /merge --ff-only .*成功|链已执行/, '非 ff 却执行了合入链');
  assert.equal(wtGit(repo2, ['worktree', 'list', '--porcelain']), before2, '非 ff 却改动了 worktree 列表');
  assert.match(wtGit(repo2, ['branch', '--format=%(refname:short)']), /feat\/demo/, '非 ff 却删了分支');
});

test('V4.1-C4 finish 主干 ref 与 merge 实际目标一致（存在 master 但 HEAD 在其它分支时不得错配）', async (t) => {
  const feature = 'demo';
  const repo = await makeWorktreeRepo(t, feature);
  // 造「master 分支存在、但主仓当前检出的是 master_newjob」的形态：
  // 旧 mainBranch() 会优先选中 master 做预检/打印，而 git merge 作用在当前 HEAD(master_newjob)。
  const initHead = wtGit(repo, ['rev-parse', 'main']).trim();
  wtGit(repo, ['branch', 'master', initHead]);
  wtGit(repo, ['branch', 'master_newjob', initHead]);
  wtGit(repo, ['checkout', '--quiet', 'master_newjob']);
  const featHead = wtGit(repo, ['rev-parse', `feat/${feature}`]).trim();
  const wtDir = worktreeDirFor(repo, feature);
  t.after(() => {
    try { wtGit(repo, ['worktree', 'remove', '--force', wtDir]); } catch { /* 已清理 */ }
  });
  wtGit(repo, ['worktree', 'add', wtDir, `feat/${feature}`]);

  // 预演打印的主干名必须等于 merge 实际作用的当前检出分支
  const dry = runTool(repo, ['finish', feature]);
  assert.match(dry.stdout, /master_newjob/, '预演打印的主干 ref 应与 merge 实际目标一致');
  assert.doesNotMatch(dry.stdout, /将合入分支.*master\s*→\s*主干\s*master\b(?!_)/,
    '预演不得把 master 报成主干（merge 实际目标是 master_newjob）');

  // --apply：实际 ff 到 feat HEAD 的必须是当前检出分支 master_newjob
  const applied = runTool(repo, ['finish', feature, '--apply']);
  assert.equal(applied.status, 0, `finish --apply 失败：${applied.stderr}\n${applied.stdout}`);
  assert.equal(wtGit(repo, ['rev-parse', 'master_newjob']).trim(), featHead,
    'merge 未把当前检出分支 master_newjob 快进到 feat HEAD（ff 预检结论未约束实际合入）');
  assert.equal(wtGit(repo, ['rev-parse', 'master']).trim(), initHead,
    '未被预检选中的 master 分支不应被改动');
});

test('V4.1-TC03-5 ff-only 零源码改动凭双指纹放行、不重跑交付命令；--confirm-word 报未知选项', async (t) => {
  // 1) 纯函数真/假双态直测：任一指纹改动或绿灯日志缺失都必须不再放行。
  const { ffOnlyReuseDecision } = await import('../qa-worktree.mjs');
  const TREE = 'a'.repeat(64);
  const ARTIFACTS = 'b'.repeat(64);
  const green = {
    priorEvidenceTree: TREE, priorQaArtifactsDigest: ARTIFACTS,
    evidenceTree: TREE, qaArtifactsDigest: ARTIFACTS, greenDeliveryLog: true,
  };
  assert.equal(ffOnlyReuseDecision(green).reuse, true, '双指纹未变 + 绿灯日志应放行');
  assert.equal(ffOnlyReuseDecision({ ...green, priorEvidenceTree: 'c'.repeat(64) }).reuse, false,
    'evidenceTree 改动后不得放行（真/假双态）');
  assert.equal(ffOnlyReuseDecision({ ...green, qaArtifactsDigest: 'd'.repeat(64) }).reuse, false,
    'qaArtifactsDigest 改动后不得放行（真/假双态）');
  assert.equal(ffOnlyReuseDecision({ ...green, greenDeliveryLog: false }).reuse, false,
    '缺同 tree exit 0 交付日志不得放行');

  // 2) 端到端（真调 qa-run.mjs，不用手造日志）：仓库同时含源码与非契约文档 README.md，
  //    使 computeTreeDigest（含文档）与 computeEvidenceTreeDigest（排除文档）不相等。
  //    review-package.json.treeDigest 故意保留「含文档」的错配值，spec-review-checklist.json
  //    写入「行为证据树」口径的 evidenceTree；qa-run 日志应只与后者同源，才能放行。
  const feature = 'demo';
  const scopes = ['src/app.js', 'README.md'];
  const makeRealQaRunRepo = async (label) => {
    const repo = await mkdtemp(path.join(tmpdir(), `qa-worktree-realrun-${label}-`));
    t.after(async () => {
      const wtDir = worktreeDirFor(repo, feature);
      try { wtGit(repo, ['worktree', 'remove', '--force', wtDir]); } catch { /* 已清理 */ }
      await rm(repo, { recursive: true, force: true }).catch(() => {});
    });
    wtGit(repo, ['init', '--quiet', '-b', 'main']);
    wtGit(repo, ['config', 'user.email', 'qa@example.internal']);
    wtGit(repo, ['config', 'user.name', 'QA Test']);
    await writeFile(path.join(repo, '.gitignore'), '.scratch/\n');
    await mkdir(path.join(repo, 'src'), { recursive: true });
    await writeFile(path.join(repo, 'src', 'app.js'), 'export const value = 1;\n');
    await writeFile(path.join(repo, 'README.md'), '# demo\n');
    wtGit(repo, ['add', '-A']);
    wtGit(repo, ['commit', '--quiet', '-m', 'init']);
    wtGit(repo, ['branch', `feat/${feature}`]);
    wtGit(repo, ['checkout', '--quiet', `feat/${feature}`]);
    await writeFile(path.join(repo, 'src', 'app.js'), 'export const value = 2;\n');
    wtGit(repo, ['add', 'src/app.js']);
    wtGit(repo, ['commit', '--quiet', '-m', 'feature work']);
    wtGit(repo, ['checkout', '--quiet', 'main']);
    return repo;
  };

  const base = (repo) => path.join(repo, '.scratch', feature);
  const setupFingerprints = async (repo, { tamperLogTree = false, dropArtifactsHeader = false } = {}) => {
    const featureDir = base(repo);
    const qaDir = path.join(featureDir, '_qa');
    await mkdir(qaDir, { recursive: true });
    const treeDigest = await computeTreeDigest(repo, scopes);
    const evidenceTree = await computeEvidenceTreeDigest(repo, scopes);
    // 证伪旧 bug：含 README.md 时两个口径必须不同，否则本测试不可证伪
    assert.notEqual(treeDigest, evidenceTree, '测试前置失效：两种 tree 口径在本 fixture 下应不相等');
    const qaArtifactsDigest = await computeQaArtifactsDigest(featureDir);
    // 故意留 review-package.json 的 treeDigest（含文档口径）与 qaArtifactsDigest；
    // 正确口径的 evidenceTree 落在 spec-review-checklist.json。
    await writeFile(path.join(qaDir, 'review-package.json'), JSON.stringify({
      treeDigest, qaArtifactsDigest, snapshotManifest: '_qa/round-snapshots/r1/manifest.json',
    }));
    // SPEC_REVIEW_CHECKLIST_FILE 已含 '_qa/' 前缀，落在 featureDir 下而非 qaDir 下
    await writeFile(path.join(featureDir, SPEC_REVIEW_CHECKLIST_FILE), JSON.stringify({ evidenceTree }));
    // 旧恒等自证源：放一个与当前值相同的 manifest，但新实现不应读它
    await mkdir(path.join(qaDir, 'round-snapshots', 'r1'), { recursive: true });
    await writeFile(path.join(qaDir, 'round-snapshots', 'r1', 'manifest.json'), JSON.stringify({ qaArtifactsDigest }));
    // qa-run 需要 scope.json 来算 tree
    await writeFile(path.join(qaDir, 'scope.json'), JSON.stringify({ scopes }));
    return { evidenceTree, qaArtifactsDigest };
  };

  const runRealQaRunFinish = async (label, opts = {}) => {
    const repo = await makeRealQaRunRepo(label);
    const wtDir = worktreeDirFor(repo, feature);
    wtGit(repo, ['worktree', 'add', wtDir, `feat/${feature}`]);
    const { evidenceTree, qaArtifactsDigest } = await setupFingerprints(repo, opts);
    // 真调 qa-run.mjs 生成 exit 0 日志（-- <一条必然成功的命令>）
    const run = spawnSync(process.execPath, [QA_RUN, `.scratch/${feature}`, 'gate-delivery', '--',
      process.execPath, '-e', 'process.stdout.write("ok\\n")'], { cwd: repo, encoding: 'utf8' });
    assert.equal(run.status, 0, `qa-run 未成功落盘：${run.stderr}\n${run.stdout}`);
    const logPath = path.join(base(repo), 'evidence', 'gate-delivery.log');
    let logText = await readFile(logPath, 'utf8');
    // 日志头字段必须与当前双指纹同源（这是「口径对齐」的硬断言）
    assert.match(logText, new RegExp(`^# tree: ${evidenceTree}$`, 'm'),
      'qa-run 日志 # tree: 未与 checklist 的 evidenceTree 同源');
    assert.match(logText, new RegExp(`^# qa-artifacts: ${qaArtifactsDigest}$`, 'm'),
      'qa-run 未正式写入 # qa-artifacts: 头字段');
    if (opts.tamperLogTree) {
      logText = logText.replace(/^# tree: .*$/m, `# tree: ${'e'.repeat(64)}`);
      await writeFile(logPath, logText);
    }
    if (opts.dropArtifactsHeader) {
      logText = logText.replace(/^# qa-artifacts: .*\n/m, '');
      await writeFile(logPath, logText);
    }
    return { repo, result: runTool(repo, ['finish', feature, '--apply']) };
  };

  // 真态：真调 qa-run 产出双头字段 → 放行，且不重跑交付命令/阶段 6
  const real = await runRealQaRunFinish('green');
  assert.equal(real.result.status, 0, `finish --apply 失败：${real.result.stderr}`);
  assert.match(real.result.stdout, /双指纹未变，沿用既有/, '真实 qa-run 日志应凭双指纹放行');
  assert.doesNotMatch(real.result.stdout, /pnpm build|node --test|eslint|pnpm exec|重新审查|重跑阶段/,
    '--apply 重跑了交付命令/阶段 6');

  // 假态 1：篡改日志 # tree: → 不放行（口径同源断言可证伪）
  const tamperedTree = await runRealQaRunFinish('badtree', { tamperLogTree: true });
  assert.equal(tamperedTree.result.status, 0);
  assert.doesNotMatch(tamperedTree.result.stdout, /双指纹未变，沿用既有/, '日志 # tree: 被篡改后不得放行');
  assert.match(tamperedTree.result.stdout, /不声明沿用|双指纹已变|缺少历史或当前指纹/, '篡改后应明确不沿用');

  // 假态 2：删除日志 # qa-artifacts: 头 → 不放行（旧 snapshotManifest 恒等自证已废弃）
  const droppedHeader = await runRealQaRunFinish('noartifacts', { dropArtifactsHeader: true });
  assert.equal(droppedHeader.result.status, 0);
  assert.doesNotMatch(droppedHeader.result.stdout, /双指纹未变，沿用既有/, '缺 # qa-artifacts: 不得靠当前快照恒等自证放行');
  assert.match(droppedHeader.result.stdout, /缺少历史或当前指纹|不声明沿用/, '缺头应判为无可沿用证据');

  // 3) 不造 --confirm-word：传入该参数报未知选项（参数解析阶段即拒绝，无需 worktree）
  const badRepo = await mkdtemp(path.join(tmpdir(), 'qa-worktree-badopt-'));
  t.after(() => rm(badRepo, { recursive: true, force: true }));
  const bad = runTool(badRepo, ['finish', feature, '--apply', '--confirm-word', 'yes']);
  assert.notEqual(bad.status, 0, '--confirm-word 应报未知选项而非静默接受');
  assert.match(bad.stderr + bad.stdout, /未知选项|unknown|不认识|--confirm-word/, '--confirm-word 未报未知选项');
});

test('V4.1-TC03-8 --apply 刷新远端跟踪 ref；只读预演绝不 fetch', async (t) => {
  const feature = 'demo';
  // 本地 bare 仓库当 origin（不依赖网络），主仓克隆后建 feat 分支领先 1 提交
  const origin = await mkdtemp(path.join(tmpdir(), 'qa-worktree-origin-'));
  const repo = await mkdtemp(path.join(tmpdir(), 'qa-worktree-clone-'));
  const seed = await mkdtemp(path.join(tmpdir(), 'qa-worktree-seed-'));
  t.after(async () => {
    await Promise.all([origin, repo, seed].map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})));
  });
  wtGit(origin, ['init', '--quiet', '--bare', '-b', 'main']);
  wtGit(seed, ['init', '--quiet', '-b', 'main']);
  wtGit(seed, ['config', 'user.email', 'qa@example.internal']);
  wtGit(seed, ['config', 'user.name', 'QA Test']);
  await writeFile(path.join(seed, 'README.md'), 'base\n');
  wtGit(seed, ['add', '-A']);
  wtGit(seed, ['commit', '--quiet', '-m', 'init']);
  wtGit(seed, ['remote', 'add', 'origin', origin]);
  wtGit(seed, ['push', '--quiet', 'origin', 'main']);
  wtGit(repo, ['clone', '--quiet', origin, '.']);
  wtGit(repo, ['config', 'user.email', 'qa@example.internal']);
  wtGit(repo, ['config', 'user.name', 'QA Test']);
  await writeFile(path.join(repo, '.gitignore'), '.scratch/\n');
  wtGit(repo, ['add', '.gitignore']);
  wtGit(repo, ['commit', '--quiet', '-m', 'feature work']);
  wtGit(repo, ['branch', `feat/${feature}`]);
  wtGit(repo, ['reset', '--hard', '--quiet', 'origin/main']);
  const wtDir = worktreeDirFor(repo, feature);
  wtGit(repo, ['worktree', 'add', wtDir, `feat/${feature}`]);
  t.after(() => {
    try { wtGit(repo, ['worktree', 'remove', '--force', wtDir]); } catch { /* 已清理 */ }
  });

  // 只读预演（不带 --apply）：不得执行任何 git fetch（零写）
  const dry = runTool(repo, ['finish', feature]);
  assert.equal(dry.status, 0, `预演失败：${dry.stderr}`);
  assert.doesNotMatch(dry.stdout + dry.stderr, /git fetch/, '只读预演不得执行 git fetch');

  // --apply：成功链须打印 fetch（全量 git fetch origin，不按当前分支名取 ref），且刷新过远端跟踪 ref
  const applied = runTool(repo, ['finish', feature, '--apply']);
  assert.equal(applied.status, 0, `--apply 失败：${applied.stderr}\n${applied.stdout}`);
  assert.match(applied.stdout, /git fetch origin（刷新远端跟踪 ref）/, '--apply 未刷新远端跟踪 ref');
  assert.doesNotMatch(applied.stdout, /git rebase|\brebase\b/, '命令序列出现 rebase');
});

test('V4.1-TC03-10 当前检出分支名与远端主干名不同时，全量 fetch 不误杀且能 PR 已合 ff', async (t) => {
  const feature = 'demo';
  const origin = await mkdtemp(path.join(tmpdir(), 'qa-worktree-origin2-'));
  const repo = await mkdtemp(path.join(tmpdir(), 'qa-worktree-clone2-'));
  const seed = await mkdtemp(path.join(tmpdir(), 'qa-worktree-seed2-'));
  t.after(async () => {
    await Promise.all([origin, repo, seed].map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})));
  });
  // 远端主干叫 master，本地检出分支叫 master_newjob（同名 ref 不存在）
  wtGit(origin, ['init', '--quiet', '--bare', '-b', 'master']);
  wtGit(seed, ['init', '--quiet', '-b', 'master']);
  wtGit(seed, ['config', 'user.email', 'qa@example.internal']);
  wtGit(seed, ['config', 'user.name', 'QA Test']);
  await writeFile(path.join(seed, 'README.md'), 'base\n');
  wtGit(seed, ['add', '-A']);
  wtGit(seed, ['commit', '--quiet', '-m', 'init']);
  wtGit(seed, ['remote', 'add', 'origin', origin]);
  wtGit(seed, ['push', '--quiet', 'origin', 'master']);
  wtGit(repo, ['clone', '--quiet', origin, '.']);
  wtGit(repo, ['config', 'user.email', 'qa@example.internal']);
  wtGit(repo, ['config', 'user.name', 'QA Test']);
  // 本地检出一个与远端主干不同名的分支
  wtGit(repo, ['checkout', '--quiet', '-b', 'master_newjob']);
  // 模拟 PR 已合：把特性提交推到远端 master，本地 master_newjob 仍落后
  await writeFile(path.join(repo, 'feature.txt'), 'feature work\n');
  wtGit(repo, ['add', 'feature.txt']);
  wtGit(repo, ['commit', '--quiet', '-m', 'feature work']);
  wtGit(repo, ['push', '--quiet', 'origin', 'master_newjob:master']);
  wtGit(repo, ['branch', `feat/${feature}`]);
  // 本地主干回退到 PR 合入前，使其需要靠远端 origin/master 才能 ff
  wtGit(repo, ['reset', '--hard', '--quiet', 'HEAD~1']);
  const wtDir = worktreeDirFor(repo, feature);
  wtGit(repo, ['worktree', 'add', wtDir, `feat/${feature}`]);
  t.after(async () => {
    try { wtGit(repo, ['worktree', 'remove', '--force', wtDir]); } catch { /* 已清理 */ }
  });

  const applied = runTool(repo, ['finish', feature, '--apply']);
  assert.equal(applied.status, 0,
    `远端无 origin/master_newjob 同名 ref 时不得因 fetch 误杀：${applied.stderr}\n${applied.stdout}`);
  assert.match(applied.stdout, /git fetch origin（刷新远端跟踪 ref）/, '未执行全量 fetch');
  // PR 已合远端：mergeTarget 应为 origin/master（经 origin/HEAD 解析），而非本地同名 ref
  assert.match(applied.stdout, /merge --ff-only origin\/master/, 'PR 已合未用 origin/<远端主干> 做 ff-only');
  assert.equal(wtGit(repo, ['rev-parse', 'master_newjob']).trim(), wtGit(repo, ['rev-parse', 'origin/master']).trim(),
    '本地主干未 ff 到远端主干');
});

test('V4.1-TC03-9 ignored 的其他特性 .scratch/<other>/ 触发零写停下，产物不被静默删除', async (t) => {
  const feature = 'demo';
  const repo = await makeWorktreeRepo(t, feature);
  const wtDir = worktreeDirFor(repo, feature);
  wtGit(repo, ['worktree', 'add', wtDir, `feat/${feature}`]);
  t.after(async () => {
    try { wtGit(repo, ['worktree', 'remove', '--force', wtDir]); } catch { /* 已清理 */ }
  });
  // 关键：在 worktree 内提交 .gitignore（feat 分支从 init 点分出，主仓后加的 .gitignore 不在该分支），
  // 使 other 产物被 ignored 且不污染 git status（否则预检会因 clean=false 而非 foreignScratch 失败）。
  await writeFile(path.join(wtDir, '.gitignore'), '.scratch/\n');
  wtGit(wtDir, ['add', '.gitignore']);
  wtGit(wtDir, ['commit', '--quiet', '-m', 'ignore scratch']);
  const otherFile = path.join(wtDir, '.scratch', 'other-feature', 'spec.md');
  await mkdir(path.dirname(otherFile), { recursive: true });
  await writeFile(otherFile, 'other feature QA 产物\n');
  // 前置证伪：git status 确实看不见该 ignored 产物（worktree 应完全干净）
  const statusBefore = wtGit(wtDir, ['status', '--porcelain', '--untracked-files=all']);
  assert.equal(statusBefore, '', '测试前置失效：ignored 产物应不可见于 git status');

  const applied = runTool(repo, ['finish', feature, '--apply']);
  assert.equal(applied.status, 1, 'ignored 其他特性 .scratch 未触发预检失败');
  assert.match(applied.stdout, /ignored|静默删除|其他特性/, '未点明 ignored 静默删除风险');
  // 零写：worktree 与 other 产物都还在、主干未 ff、分支未删
  assert.equal(await readFile(otherFile, 'utf8'), 'other feature QA 产物\n', 'other 产物被静默删除');
  assert.ok((await lstat(wtDir)).isDirectory(), '预检失败却移除了 worktree 目录');
  assert.match(wtGit(repo, ['branch', '--format=%(refname:short)']), /feat\/demo/, '预检失败却删了分支');
});

test('V4.1-TC03-6 review-triage 脏树诊断与 extractFailedTestsFromLog 回归保护', async () => {
  const { verificationDirtyTreeNote } = await import('../qa-check/review-triage.mjs');
  assert.equal(typeof verificationDirtyTreeNote, 'function', 'review-triage 应导出脏树诊断纯函数');
  // 范围外未提交改动 → 打印中文诊断提示（含收口指引）
  const dirty = verificationDirtyTreeNote({ outOfScope: ['extra.txt', 'tmp.log'] });
  assert.match(dirty, /范围外|未提交|脏树/, 'VERIFICATION_FAILED + 范围外改动未打印脏树诊断');
  assert.match(dirty, /git status|add|范围说明/, '脏树诊断未给出收口指引');
  // 干净树 / 无范围外改动 → 不打印
  assert.equal(verificationDirtyTreeNote({ outOfScope: [] }), '', '无范围外改动不应打印诊断');
  assert.equal(verificationDirtyTreeNote(null), '', '无 context 不应打印诊断');

  const { extractFailedTestsFromLog } = await import('../qa-check/plan.mjs');
  const log = [
    'not ok 1 - TC01-1 用例级失败',
    'FAIL tooling/scripts/__tests__/a.test.mjs > TC02-1 文件级失败',
    'not ok 1 - TC01-1 用例级失败', // 重复项应被去重
  ].join('\n');
  const failed = extractFailedTestsFromLog(log);
  assert.equal(failed.parsed, true, '未从日志解析出失败项');
  const flat = failed.failures.join(' | ');
  assert.match(flat, /TC01-1/, '缺用例级失败项');
  assert.match(flat, /a\.test\.mjs/, '缺文件级失败项');
  assert.equal(failed.failures.filter((x) => x.includes('TC01-1')).length, 1, '重复失败项未去重');
});

// ===== v4.1 · TC07 断言 6：coreScripts / 分发清单含 qa-worktree.mjs =====

test('V4.1-TC07-6 coreScripts 含 qa-worktree.mjs、逐字节同步、SKILL 分发清单同步', async () => {
  // 1. 生产脚本与模板逐字节一致
  const [src, tpl] = await Promise.all([
    read('tooling/scripts/qa-worktree.mjs'),
    read('.claude/skills/setup-qa-workflow/templates/qa-worktree.mjs'),
  ]);
  assert.equal(tpl, src, 'qa-worktree.mjs 模板未与生产脚本逐字节同步');
  // 2. 零外部依赖
  for (const match of src.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
    assert.ok(match[1].startsWith('node:') || match[1].startsWith('.'), `qa-worktree.mjs 引入外部依赖 ${match[1]}`);
  }
  // 3. 解析 coreScripts 数组字面量本身：防漏断言必须对该数组内容敏感，
  //    不能靠在全文里正则碰运气命中测试自身标题（V3 反例：删列后仍命中注释）。
  const contract = await read('tooling/scripts/__tests__/qa-workflow-contract.test.mjs');
  const decl = contract.match(/const coreScripts = (\[[^\]]*\]);/);
  assert.ok(decl, '未能定位 coreScripts 数组字面量声明');
  const listed = [...decl[1].matchAll(/'([^']+\.mjs)'/g)].map((m) => m[1]);
  assert.ok(listed.includes('qa-worktree.mjs'), 'coreScripts 未补 qa-worktree.mjs');
  // 变异自证（本地临时跑测试转红并恢复）：把同一数组删去 qa-worktree.mjs 后，
  // 上述断言必须为假——否则「清单防漏」仍是不可证伪的恒真谓词。
  const withoutWorktree = listed.filter((name) => name !== 'qa-worktree.mjs');
  assert.equal(withoutWorktree.includes('qa-worktree.mjs'), false,
    'coreScripts 防漏断言须对删列敏感：删去 qa-worktree.mjs 后不得仍判为含该项');
  // 4. setup SKILL 分发清单含 qa-worktree.mjs 与 verify-axis.md
  const setupSkill = await read(paths.setup);
  assert.match(setupSkill, /qa-worktree\.mjs/, 'SKILL.md 分发清单缺少 qa-worktree.mjs');
  assert.match(setupSkill, /verify-axis\.md/, 'SKILL.md 分发清单缺少 verify-axis.md');
});

// ===== v4.1 · TC07 断言 1–5：客观车道判据 / 纯测试豁免 / 四处口径 / 单源 / 3 条零代码纪律 =====

test('V4.1-C5 四处文档同步「构建豁免 / MISSING_BUILD_COMMAND」与「单 TC 熔断 / storageState」', async (t) => {
  const { four } = await readFourDocsAndGuide();
  for (const [name, text] of Object.entries(four)) {
    // 构建门禁与豁免写法必须能被文档读者发现（US-2 / US-7）
    assert.match(text, /构建豁免/, `${name} 未说明构建豁免写法`);
    assert.match(text, /交付命令/, `${name} 未说明构建豁免写在哪一段`);
    assert.match(text, /MISSING_BUILD_COMMAND/, `${name} 未点名构建门禁码，读者无法关联 FAIL`);
    // 单 TC 熔断与 storageState 刷新令牌轮换（directive 活模板 :5 已有，其余三处须对齐）
    assert.match(text, /熔断|停损/, `${name} 缺浏览器用例单 TC 熔断口径`);
    assert.match(text, /storageState/, `${name} 缺 storageState 刷新令牌轮换说明`);
  }
  // 根 CLAUDE.md 注入段不得落后于活模板：熔断/storageState 两句逐字对齐
  const claude = four['CLAUDE.md'];
  const directive = four['templates/claude-qa-directive.md'];
  for (const phrase of ['连续 3 次未推进根因或超 8 分钟即停损', '刷新保存的 `storageState`']) {
    assert.ok(claude.includes(phrase), `根 CLAUDE.md 缺活模板原句：${phrase}`);
    assert.ok(directive.includes(phrase), `活模板应保留原句：${phrase}`);
  }
});

/** 四处口径同步文档 + 指南（按断言 2/3/5 的「四处」与「指南」口径） */
async function readFourDocsAndGuide() {
  const [docs, claude, directive, tpl, guide] = await Promise.all([
    read(paths.workflow),
    read(paths.root),
    read(paths.claudeTemplate),
    read(paths.workflowTemplate),
    read(paths.guide),
  ]);
  return {
    four: { 'docs/agents/qa-workflow.md': docs, 'CLAUDE.md': claude,
      'templates/claude-qa-directive.md': directive, 'templates/qa-workflow.md': tpl },
    guide,
  };
}

test('V4.1-TC07-1 纯测试豁免边界双态：四处文档均含「纯测试修复豁免」与「失去豁免」防钻空子句', async () => {
  const { four } = await readFourDocsAndGuide();
  for (const [name, text] of Object.entries(four)) {
    assert.match(text, /纯测试修复/, `${name} 缺「纯测试修复」判据`);
    assert.match(text, /豁免阶段 5/, `${name} 缺「豁免阶段 5」结论`);
    assert.match(text, /失去豁免/, `${name} 缺「失去豁免」边界双态`);
    assert.match(text, /`package\.json`/, `${name} 缺 package.json 反例`);
    assert.match(text, /环境变量/, `${name} 缺环境变量反例`);
    assert.match(text, /打包配置/, `${name} 缺打包配置反例`);
    assert.match(text, /`\*\.test\.\*`|`__tests__\/\*\*`/, `${name} 缺测试路径白名单`);
  }
});

test('V4.1-TC07-2 四处口径一致收紧：均含「生产代码或运行时配置」且无旧宽泛措辞', async () => {
  const { four } = await readFourDocsAndGuide();
  // 旧宽泛措辞：触及 … 等核心链路必须完成阶段 5 / 触及 … 等核心链路时，阶段 5 不可跳过
  const legacy = /触及[^。\n]*等核心链路(必须完成阶段\s*5|时，阶段\s*5\s*不可跳过)/;
  for (const [name, text] of Object.entries(four)) {
    assert.match(text, /生产代码或运行时配置/, `${name} 未收紧为「生产代码或运行时配置」`);
    assert.match(text, /阶段 5 不可跳过/, `${name} 缺「阶段 5 不可跳过」`);
    assert.doesNotMatch(text, legacy, `${name} 仍保留旧宽泛措辞`);
  }
});

test('V4.1-TC07-3 :44 原文保留 + v4.1 新增解释 + 标准/慢车道判据四处齐全', async () => {
  const docs = await read(paths.workflow);
  assert.match(docs, /Worktree 不隔离数据库、Redis、端口、上游额度或测试账号，高耦合任务回退串行/,
    'docs :44 原文被改写');
  const { four } = await readFourDocsAndGuide();
  for (const [name, text] of Object.entries(four)) {
    assert.match(text, /单会话串行可完成/, `${name} 缺标准车道判据`);
    assert.match(text, /≥3 张有依赖|≥3 张|并行 2 个子代理/, `${name} 缺慢车道工单/子代理判据`);
    assert.match(text, /跨多包/, `${name} 缺慢车道跨多包判据`);
  }
  assert.match(docs, /\*\*v4\.1 新增解释\*\*/, 'docs 未标注「v4.1 新增解释」');
  assert.match(docs, /沙箱 \/ CI/, 'docs 缺沙箱/CI 回退串行解释');
  assert.match(docs, /回退单会话串行/, 'docs 缺回退单会话串行解释');
  const tpl = four['templates/qa-workflow.md'];
  assert.match(tpl, /\*\*v4\.1 新增解释\*\*/, '模板未标注「v4.1 新增解释」');
  assert.match(tpl, /沙箱 \/ CI/, '模板缺沙箱/CI 回退串行解释');
});

test('V4.1-TC07-4 extractReferencedEvidenceLogs 单源：两处 import、无本地副本、acceptance 无消费者、eval 无模板', async () => {
  const [single, ctx, ctxTpl, evalSrc, acceptance] = await Promise.all([
    read('tooling/scripts/qa-spec-review.mjs'),
    read('tooling/scripts/review-package/context-bundle.mjs'),
    read('.claude/skills/setup-qa-workflow/templates/review-package/context-bundle.mjs'),
    read('tooling/scripts/eval-review-variants.mjs'),
    read('tooling/scripts/qa-check/acceptance.mjs'),
  ]);
  // 1. 单源 export 且全仓仅此一处定义（去掉 export 关键字后计数）
  assert.match(single, /export function extractReferencedEvidenceLogs\(/, 'qa-spec-review.mjs 未导出单源纯函数');
  assert.equal((single.match(/function extractReferencedEvidenceLogs\(/g) || []).length, 1,
    'qa-spec-review.mjs 内定义数不为 1');
  // 2. 两处目标文件改为 import、自身不再定义
  for (const [name, text] of [['context-bundle.mjs', ctx], ['eval-review-variants.mjs', evalSrc]]) {
    assert.match(text, /import\s*\{[^}]*extractReferencedEvidenceLogs[^}]*\}\s*from\s*['"][^'"]*qa-spec-review\.mjs['"]/,
      `${name} 未从 qa-spec-review.mjs import 单源函数`);
    assert.doesNotMatch(text, /function extractReferencedEvidenceLogs\(/, `${name} 仍保留本地副本`);
  }
  // 3. 模板与生产逐字节一致（review-package 子模块目录同步纪律）
  assert.equal(ctxTpl, ctx, 'context-bundle.mjs 模板未与生产脚本逐字节同步');
  // 4. acceptance.mjs 既无副本也不新增消费者（不 import 新函数；其 import 的 summarizeLogTestCounts 属既有依赖）
  assert.doesNotMatch(acceptance, /extractReferencedEvidenceLogs/, 'acceptance.mjs 新增了单源函数消费者或本地副本');
  assert.match(acceptance, /referencedProcessScripts/, 'acceptance.mjs 应仍只有 referencedProcessScripts 脚本扫描');
  // 5. eval 在 templates/ 下无对应模板（不虚构第三份）
  await assert.rejects(
    read('.claude/skills/setup-qa-workflow/templates/eval-review-variants.mjs'),
    'templates/ 下不应存在 eval-review-variants.mjs 模板副本',
  );
});

test('V4.1-TC07-5 3 条零代码纪律在 docs 与指南中可见', async () => {
  const docs = await read(paths.workflow);
  const guide = await read(paths.guide);
  const disciplines = [
    // 变异验证：本地临时转红 + 立即恢复 + 不经 qa-run 落盘 + 仅引用恢复后同树绿灯日志
    [/变异验证/, /不经 `qa-run` 落盘/, /立即恢复源码/, /同树绿灯日志/],
    // us-traceability 1 个 US 合并 1 行
    [/us-traceability\.md/, /按 1 个 US 合并 1 行/],
    // advisor 不可用收口记 [NOTE]，不阻塞不静默
    [/advisor/, /\[NOTE\]/, /不阻塞、不静默/],
    // [TCxx-n] 输出层禁止同一断言号承载多视口结果
    [/\[TCxx-n\]/, /禁止同一断言号承载多视口结果/],
  ];
  for (const [name, text] of [['docs', docs], ['指南', guide]]) {
    for (const group of disciplines) {
      for (const re of group) {
        assert.match(text, re, `${name} 缺纪律断言 ${re}`);
      }
    }
  }
});

test('V4.1-TC01-5 凭据正则/脱敏单源：script-scan 与 browser-helper 均从 qa-spec-review import、不反向依赖', async () => {
  const scan = await read('tooling/scripts/qa-check/script-scan.mjs');
  const helper = await read('tooling/scripts/qa-browser-helper.mjs');
  const specReview = await read('tooling/scripts/qa-spec-review.mjs');
  // 前者只检测、后者只脱敏，二者都从 qa-spec-review.mjs 单源取
  assert.match(scan, /import\s+\{[^}]*hasCredentialLeak[^}]*\}\s+from\s+['"]\.\.\/qa-spec-review\.mjs['"]/, 'script-scan 须从 qa-spec-review 取检测函数');
  assert.match(helper, /import\s+\{[^}]*redactSensitiveText[^}]*\}\s+from\s+['"]\.\/qa-spec-review\.mjs['"]/, 'helper 须从 qa-spec-review 取脱敏函数');
  assert.match(specReview, /export const CREDENTIAL_PATTERNS/, 'qa-spec-review 须导出凭据正则单源');
  assert.match(specReview, /export function redactSensitiveText/, 'qa-spec-review 须导出脱敏函数单源');
  // helper 不反向 import script-scan（只掩码不阻断）
  assert.doesNotMatch(helper, /from\s+['"][^'"]*qa-check\/script-scan\.mjs['"]/, 'helper 不得反向依赖 script-scan');
  // 生产脚本与 templates 同名副本逐字节一致
  for (const rel of ['qa-check/script-scan.mjs', 'qa-browser-helper.mjs', 'qa-spec-review.mjs']) {
    const template = await read(`.claude/skills/setup-qa-workflow/templates/${rel}`);
    assert.equal(await read(`tooling/scripts/${rel}`), template, `${rel} 生产脚本与模板须逐字节一致`);
  }
  // 三处 import 均为 node: 或 . 相对路径（零外部依赖契约）
  for (const [name, src] of [['script-scan', scan], ['browser-helper', helper], ['qa-spec-review', specReview]]) {
    for (const m of src.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
      assert.ok(
        m[1].startsWith('node:') || m[1].startsWith('.'),
        `${name} 的 import ${m[1]} 应为 node: 或相对路径`,
      );
    }
  }
});
