# QA 工作流实战指南 (QA Workflow Guide)

> **历史版本提示（v4 / Schema 4）**：本指南撰写于 Schema 4 时期，文中的 `qa-check.mjs`、`review-package.mjs`、`qa-run.mjs` 等旧脚本已在 `ADR-0075`（QA Schema 5）物理切换中退役（可从 Git tag `0.1` 查阅旧版）。**现行规则与命令一律以 `docs/agents/qa-workflow.md`（Schema 5 正本）和 `tooling/scripts/qa-vnext/cli.mjs` 为准，本文件不约束 Agent。**

> 本文件是给组员看的说明书：讲设计动机、产物长什么样、常见坑和 FAQ。**规则以 `docs/agents/qa-workflow.md`（正本）为准，本文件不约束 Agent**；两者不一致时改本文件。

## 目录

1. 为什么要这套工作流
2. 一张图看懂七个阶段
3. 谁来触发：人工命令与模型技能
4. 特性目录长什么样（Schema 4）
5. 产物示例：qa-plan、过程脚本、几何证据、审查原文、分流表
6. 检查器输出怎么读：FAIL、BLOCKED 与 NOTE
7. 人工终审怎么做
8. 快慢车道
9. 跨会话与跨人交接
10. 避坑指南
11. FAQ
12. 宿主思考档位配置建议

---

## 一、为什么要这套工作流

AI 辅助编码最常见的三类返工：

1. **需求理解偏差**：一句话需求，AI 改了十几个文件，方向却是错的。
2. **单测绿、浏览器坏**：内存测试全绿，真实页面按钮点不动、弹层遮挡、水合报错。
3. **环境故障当成代码缺陷**：端口没起、上游欠费或 TLS 阻断，AI 去改本来正常的业务代码。

工作流的回答是：动手前先对齐规格，开发时 TDD，交付前做真实浏览器验收，再做独立正交双轴审查（`Code` + `Verify`）。

### 这一版（Schema 4）解决了什么

上一版在一次真实需求（knowledge-metadata-filter）中三道检查全部 PASS，复盘却发现：

- 审查原文被主代理转述失真：Spec 轴真实返回 7 条，报告只剩 3 条，还有一条“驳回”是审查者从未提出的。
- 执行记录的 PASS 由 Agent 自填：多条冻结断言在脚本里根本没断言，或测的是另一个元素。
- 过程脚本直连数据库签发令牌、改了本地真实用户的密码并注入 Cookie。
- 关键点击被换成页面内 `dispatchEvent`，计划变更仍写“无”。

问题的共同点是**检查器只核对“写了没有”，Agent 自述就能过关**。Schema 4 把自述换成机器可对账的产物：

| 以前靠自述 | 现在靠产物 |
| --- | --- |
| 报告里粘贴的审查原文 | `collect` 发放 challenge 后由子代理自写原文并 `seal` 生成凭据到 `review/` + 编号对账 |
| 执行记录写 PASS | 日志里的 `[TC01-1] PASS 实测：…` 标记、unit 的「文件 › 标题」绑定 |
| “我用的是真实输入” | `scripts/` 静态扫描：绕过登录与脚本内登录硬失败，模拟输入标注 |
| “已修” | 分流表「验证证据」列指向修复后产生的证据 |
| 人工逐行对照 spec | 一张对账表：状态 + 冻结／当前断言 ↔ 实测值、失败原因或用例标题 |

设计取舍：**只对机械可修的缺口硬失败**（漏编号、漏标记、绑定写错），语义判断（实测值是否真的证明断言）交给人工看对账表。硬性检查不追求覆盖一切，否则流程会卡死在审查阶段。

### 和 Matt Pocock 技能体系的关系

本工作流继承 [Matt Pocock Skills](https://github.com/mattpocock/skills) 的需求盘问、领域建模、Seam、垂直切片和双轴审查。`code-review` 已按渐进式披露拆分为主路由 `SKILL.md`（<=60 行）与三份参考文档（`code-axis.md`、`verify-axis.md`、`qa-protocol.md`），取消子代理自跑 `diff`/`shasum` 验快照，由 `collect` 发放 challenge 并预组装上下文包，子代理自写原文并 `seal` 封存。本项目额外加了：spec 后的 qa-plan、核心链路的可见浏览器验收、`_qa/` 基线与审查包、结构化分流与 `requiredAxes` 增量复审。

---

## 二、一张图看懂七个阶段

```text
[1] /grill-with-docs   需求盘问 → 领域术语、ADR
[2] /to-spec           spec.md（含 ## 交付命令）
[3A] /to-tickets       慢车道拆票
[3B] /qa-test-planner  qa-plan.md → qa-check plan → review-package init（冻结计划）
[4] /implement         TDD + qa-run 生成证据
[5] 真实验收           browser/api 过程脚本 → qa-check acceptance（对账表）
[6] 正交双轴审查       collect（含上下文包）→ code-review → review/r<n>-{code,verify}.md → 7 列分流 → requiredAxes 增量复审（≤1 轮，r2 超限入 WAITING_HUMAN）
[7] 交付收口           交付命令 → qa-check review → 人工终审
```

各阶段的具体规则见正本第五节，这里只说为什么这样排：

- **计划在 init 时冻结**：先写断言再看实现，防止“观察实现再反向固化预期”。之后删改断言必须写进 `## 计划变更`。
- **交付命令放在全部浏览器验收之后**：构建命令会改写 dev server 产物，曾经打断正在进行的验收。
- **复审是增量的、有上限**：全量重审每轮都可能冒出新发现，修—审循环没有终点（`ADR-0066`、`ADR-0069`）。现在审查期间冻结全部输入、以轻量快照 + `-U8` 机器 `delta.diff`（保留全量快照按需回查）+ 分组 `reviewUnits` 哈希继承核对，`r2+` 按 `requiredAxes` 精准路由（仅改生产源码且无待复核 `V<n>` 时跨树沿用 `r1` `verify`，仅改测试/QA 产物且无待复核 `C<n>` 时跨树沿用 `r1` `code`）；自动复审收紧为最多 **1 轮（`r2`）**，用尽后停在 **`WAITING_HUMAN`** 交人工决策包（或显式 `--allow-manual-round --human-approval "<授权摘要>"` 授权），流程照常走完交付验证。

### 阶段收口的关键命令

```bash
# 阶段 3B：计划通过后先跑交付命令基线，再建基线并冻结计划
node tooling/scripts/qa-run.mjs .scratch/<feature> gate-plan-initial -- node tooling/scripts/qa-check.mjs plan .scratch/<feature>
node tooling/scripts/qa-run.mjs .scratch/<feature> baseline-delivery -- <交付命令>
node tooling/scripts/review-package.mjs init .scratch/<feature> -- <路径白名单>

# 阶段 4：阶段 1–2 产物需要纳入时扩大范围
node tooling/scripts/review-package.mjs add .scratch/<feature> -- <路径...>

# 阶段 5：证据与对账表
node tooling/scripts/qa-run.mjs .scratch/<feature> gate-acceptance-initial -- node tooling/scripts/qa-check.mjs acceptance .scratch/<feature>

# 阶段 6：审查包，再用 Skill 工具调用 code-review
node tooling/scripts/review-package.mjs collect .scratch/<feature> -- <路径白名单>

# 阶段 6：子代理写原文后按轴封存（每轴一次，宿主名与 --nonce 按实际填写）
node tooling/scripts/review-package.mjs seal .scratch/<feature> --round r1 --axis code --nonce "<nonce>" --file review/r1-code.md --reviewer-kind subagent --host "<宿主名>"
# r2 复审按 requiredAxes 执行并追加 --pending-ids；无子代理宿主由用户另开会话或终端审查后用 external-session
node tooling/scripts/review-package.mjs seal .scratch/<feature> --round r2 --axis verify --nonce "<nonce>" --file review/r2-verify.md --reviewer-kind subagent --host "<宿主名>" --pending-ids "C1,V1"

# 阶段 7：最终机器校验
node tooling/scripts/qa-run.mjs .scratch/<feature> gate-review-final -- node tooling/scripts/qa-check.mjs review .scratch/<feature>
```

qa-run 自身错误统一以 `[qa-run][ERROR]` 开头；调用方必须检查本次命令退出状态，不能用管道过滤后的输出或旧日志末尾的 `exit 0` 代替本次结果。重名日志失败时换新标签，不覆盖旧证据。

`init` 前执行记录不得有 PASS 行；开工/`init` 前若发现非本需求的前置问题（如既有核心基线大面积失败或阻塞性环境/构建故障），停止继续在本会话推进并明确建议用户新开独立会话解决提交后再回本会话继续；阶段 3B 基线默认只读、一次聚合汇报：无关既有红灯标注为既有失败后继续，确需修改 git tracked 文件时离开本特性另起任务，不改变 tracked 文件的本机环境恢复（如 `pnpm install --offline`）经一次明确确认后可就地执行。`tooling/`、`docs/`、`.claude/` 等与工作流共用的目录，路径白名单写到具体文件。

---

## 三、谁来触发：人工命令与模型技能

### 宿主与同名技能

流程统一采用宿主无关的审查来源 challenge 单轨凭据协议（ADR-0048、OPT-14）：`collect` 发放 challenge，审查子代理自写 `review/` 原文并运行 `review-package seal` 生成 `.source.json`，`qa-check` 按证据分级——同 nonce 的 Claude Code 转录为「转录（强）」，只有凭据为「自述凭据（弱）」，都没有为「未核验（人工）」。只读探索型子代理不能担任审查者；Codex 等无子代理宿主由用户手动另开独立会话或终端审查，用同一 nonce seal，主代理不得自动启动无头审查者；缺少或损坏 `_qa/review-challenge.json` 时阻断为 `MISSING_REVIEW_CHALLENGE`。个人级同名技能检测仍在 `plan` 与 `review` 阶段执行（在其他宿主运行时同样检查），流程技能同名且内容不同时判 BLOCKED。

### 成本边界

默认 inline 规划、单会话串行实现，不自动增加规划或实现代理、不指定或升级模型；显式独立规划最多 1 个，显式并行实现最多 2 个。Worktree 只隔离文件和分支，不隔离数据库、Redis、端口、上游额度或测试账号，高耦合任务回退串行；**v4.1 新增解释**：不支持 `git worktree` 的沙箱 / CI 环境可回退单会话串行（非放宽车道判据，仅执行形态回退；`create` / `finish --apply` 治理语义仍以 `qa-worktree.mjs` 为准）。不新增 Hooks 或自动重试，`qa-check` 只在阶段边界显式运行并聚合问题。保留 `grilling` 一次一问（不合并多题），选项涉及生产事件、持久化 schema 或公共契约时先读实现再问人；控制单批审查交付面，不一次性捆审多个高风险独立主题；Advisor 只在设计冻结前寻找核心反例，截断、不可用或额度耗尽时不自动重取；**v4.1 零代码纪律**：`advisor` 不可用时阶段收口记一行 `[NOTE]`（不阻塞、不静默），不改写门禁结论；状态变化只写一行中文。

| 只能人工敲的命令 | 为什么 |
| --- | --- |
| `/grill-with-docs`、`/grill-me` | 业务边界必须由人回答，防止模型自问自答 |
| `/to-spec` | spec 是契约，生成要经人确认 |
| `/to-tickets` | 慢车道拆票粒度与切片顺序要经人确认 |
| `/implement`、`/implement-spec` | 开工产生代码变更，人是把关人 |
| `/handoff` | 何时交接、下一步目标是人的决策 |
| `/retro` | 复盘环境与流程改进要由人显式发起 |

| 模型可自动调用、人也可手动调用 | 典型时机 |
| --- | --- |
| `qa-test-planner` | spec 之后 |
| `tdd` | `/implement` 内的红绿循环 |
| `diagnosing-bugs` | 验收 FAIL 需要定位根因 |
| `ego-browser` | 阶段 5 需复用已登录桌面会话或人工接管登录时的可见窗口验收 |
| `code-review` | 阶段 6 正交双轴审查（`Code` + `Verify`）；快车道非核心小修走轻量单轴 `Code` |
| `pr` | 阶段 7 交付呈现 |

---

## 四、特性目录长什么样（Schema 4）

按“谁来读”分层：

```text
.scratch/<feature>/
├── spec.md              ← 人读：需求契约
├── qa-plan.md           ← 人读：冻结断言 + 执行记录 + 交付验证
├── review-report.md     ← 人读：审查方式、三档分流、范围说明
├── issues/              ← 拆票时才有
├── review/              ← 审查原文与同名 .source.json（r1-code.md、r1-verify.md、r1-code.source.json…）；子代理自写，新协议不得改原文或重算凭据
├── scripts/             ← browser/api 过程脚本与 helper
├── evidence/            ← qa-run 日志，不可覆盖
├── screenshots/         ← 每个 TC 一张验收截图
└── _qa/                 ← 机器状态：scope.json、prechange/、review-package.*、reconciliation.md、spec-review-checklist.json、spec-review-skeleton.md、review-context/（assertion-slices.md、symbol-index.md）、debug/
```

打开目录时，**先看顶层三份文档**；要核对证据再进子目录；`_qa/` 一般不用看，也不要手改。调试截图放 `_qa/debug/`，不会被当成验收截图。

旧的 Schema 1/2/3 计划不再兼容，检查器报 `UNSUPPORTED_SCHEMA`。历史目录不迁移；需要重做时按上面结构新建。

---

## 五、产物示例

### 1. qa-plan 执行记录

```markdown
## 执行记录
| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |
| --- | --- | --- | --- | --- | --- |
| TC01 | 1 | PASS | `screenshots/TC01.png`、`evidence/tc01.log` | | |
| TC02 | 1 | PASS | `evidence/unit.log` | `apps/web/src/lib/rag/hybrid-retrieval.test.ts` › 传入过滤条件时两路均收到 | |
| TC03 | 1 | BLOCKED | 无 GUI 环境 | | 转人工 |
```

- browser/api 行的证据是截图（browser）和日志；绑定列留空，靠日志里的标记证明。
- unit/integration 行写绑定：反引号里是相对仓库根的测试文件，`›` 后是源码里的叶子标题（不用写 describe 路径；参数化测试照抄源码里的 `%s` 写法）。
- 绑定写错只改这一列，重跑 `qa-check acceptance` 即可，不用重跑测试。
- 修复已交付特性时，计划头写 `QA Kind: fix`，每个 TC 在 `## 修复前复现` 引用同 argv、更早且 tree 不同的红日志；不改写原特性的执行记录。
- 新计划声明 `QA Review Coverage: 2`（旧版五列清单兼容已退役；历史旧计划可省略字段）：acceptance 同步生成带 `required` 分级与 PNG 元数据的 SpecReviewChecklist 及预锚精确 `path:line` 的 4 列骨架 `spec-review-skeleton.md`，`Verify` 原文以 4 列表极简一句话反证响应必审项并补充 `## 抽检范围`，全版本须在目标行前后 ±5 行命中真实测试或断言谓词（封堵 `:1` 敷衍，`seal` 宽容放行带括号备注结论）；`seal` 写凭据前会同步拦下格式/对账错漏。依 `ADR-0068` 修正版，低风险 `unit`/`integration` 单元在测试文件、静态导入闭包（支持 `import type` 跳过、`.exec(` 修复、多级 `export *` 递归 barrel 裁剪与入口静态 `vi.mock` 放行）实现源码 `closureHash` 与断言未变且当前树覆盖通过时允许继承；安全/权限/隐私/计费（含闭包路径）、`changed`、`browser`/`api`、非 `PASS` 与「不重跑」永不降级，命中环境变量/动态加载/运行时注入/外部文件或子进程等不可静态排除条件时强制 fail-closed 失效，并由「只改实现、未改测试」变异盲测保障零误继承。计划删改断言、Seam、Covers 或交付命令须写进 `## 计划变更`，变化断言由 `Verify` 轴判 `变更成立/变更不成立`。当前/base 均不存在的白名单新路径须列入 `## 计划新建路径`。
- 交付验证原样复制 spec 的 `## 交付命令`，可追加不可删减；阶段 4 收尾与 `collect` 前默认运行 1 秒 `qa-preflight` 清理泛化伪断言（`PSEUDO_ASSERTION`）、过程脚本条件跳过标记（`CONDITIONAL_MARKER_SKIP`）、命令不一致、7 列分流缺漏、英文注释及色值/热区警告。新版审查包以 `evidenceTree` 与 `qaArtifactsDigest` 双指纹判断新鲜度：双指纹均未变时既有同 tree 绿日志免除 `VERIFICATION_BEFORE_REVIEW` 重跑，仅 QA 产物变化报 `STALE_QA_ARTIFACTS`；阶段 7 修码必须回阶段 6，未改代码的环境重试不触发复审。
- 阶段 5 默认只规划 1–3 条核心真实浏览器主链路与关键视口；组件测试能覆盖的故障注入与分支矩阵不下放到浏览器。

### 2. 过程脚本的断言标记

```js
// scripts/tc01-filter.mjs —— 从已登录状态开始
const width = await page.evaluate(() => document.documentElement.scrollWidth);
if (width > 375) {
  console.log(`[TC01-1] FAIL scrollWidth=${width}`);
  process.exit(1);
}
console.log(`[TC01-1] PASS 实测：scrollWidth=${width}`);
```

要点：先硬断言，失败非零退出；PASS 标记必须带实测值。只打印“通过”不算断言。**v4.1 零代码纪律**：`[TCxx-n]` 标记输出层明示禁止同一断言号承载多视口结果（多视口须拆成独立断言号分别输出，或单断言内先聚合再只输出一次），避免执行记录对账时一号多义。编辑包含多全角标点的 Markdown、规格或审查文档时，优先使用局部切片编辑并给出唯一上下文，避免整段重写造成标点漂移。脚本经 qa-run 以脚本路径运行：

```bash
node tooling/scripts/qa-run.mjs .scratch/<feature> tc01 -- node .scratch/<feature>/scripts/tc01-filter.mjs
```

### 3. 视觉类断言：几何硬断言加目标区域截图

```js
// scripts/tc05-overlay.mjs —— 轻量几何断言用 Playwright，由 Node 直接执行（不走 playwright test）
import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
await page.goto(`${process.env.QA_BASE_URL ?? 'http://localhost:3030'}/knowledge`);
await page.getByTestId('edit-button').scrollIntoViewIfNeeded();
const box = await page.getByTestId('edit-button').boundingBox();
const viewport = page.viewportSize();
const visible = !!box && box.y + box.height > 0 && box.y < viewport.height;
const covered = visible && await page.evaluate(({ x, y }) => {
  const el = document.elementFromPoint(x, y);
  return !el || !el.closest('[data-testid="edit-button"]');
}, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
if (!visible || covered) {
  console.log(`[TC05-1] FAIL visible=${visible} covered=${covered}`);
  await browser.close();
  process.exit(1);
}
await page.getByTestId('edit-button').screenshot({ path: `.scratch/<feature>/screenshots/TC05-<label>.png` });
console.log(`[TC05-1] PASS 实测：visible=${visible} covered=${covered}`);
await browser.close();
```

遵循宿主工具优先级；轻量脚本由 Node 直接执行，不走 `playwright test`；原生 Node 驱动要求根级直接开发依赖 `playwright`。需要精确 `390px` 视口且含真实点击交互时，优先原生 Playwright 并调用 `page.setViewportSize({ width: 390, height: 844 })`；仅在需要复用桌面登录态或人工接管登录时使用 `ego-browser` 可见窗口。视觉断言先冻结 **VisualTarget**（语义区域 + 稳定定位器），几何与截图不得替换成标题、状态卡或整页。`qa-browser-helper.mjs` 提供 `captureTargetGeometry` 时，它要求 probe 返回同一 target 与有效矩形，硬断言后优先调用该元素的 `locator.screenshot()`；元素截图失败才退化为完整视口 PNG 按实际 DPR 裁剪。未提供 helper 时按同一契约自写，移动视口同样负责设置和 finally 复位。`resolveBaseUrl()` 优先读取 `QA_WEB_URL`，否则调用 `dev-port.mjs --probe`，过程脚本不得硬编码漂移端口。安装器会随五个核心工具分发该辅助模块模板。

每次导航或提交后调用 `createMarker()` 返回的 `assertNoRateLimit(page, { response })`，默认识别 HTTP 429 与「请求过于频繁」页面并失败。通过串行执行、减少整页重载与固定可清理本地 QA 夹具降低限流概率；夹具使用固定前缀并在用例后清理。绝不为验收关闭生产限流，绝不为验收注入假响应；命中限流时保留证据并停止，不靠 `sleep` 循环硬闯。

截图不能证明数值，也不能单独证明可见：先让目标处于无遮挡位置，脚本硬断言目标与视口相交且代表点未被其他元素遮挡，再截取目标区域；断言未溢出时另断言边界与滚动尺寸。`Verify` 轴审查仍会按冻结断言原文与机器 PNG 元数据复核截图。

**真实链路冒烟**：触及核心链路时至少一条 browser 用例走真实登录、真实输入与真实后端，只断言本次新产生的用户可见终态（如流式结束、无错误态、控制台无报错），不断言模型非确定性分支。响应注入只在本次改了对应渲染代码时补充构造前端前置或故障态，备注写明「响应注入」，不得替代真实链路冒烟。页面内 `dispatchEvent`、`.click()`、`.focus()`、`.value` 赋值只用于读取状态或构造前置条件，并在备注写明。

### 4. 审查原文（`collect` 发放 challenge，子代理自写并 `seal`）

```markdown
## [C1] spec US 12 要求保留修复尝试记录，diff 中未见对应处理。
## [V1] 假绿：US 18 要求 FAIL 标记与 PASS 记录冲突时失败，实现只检查了缺失。

## 可选建议（不阻断）
- `formatSummary` 嵌套三元表达式可读性偏弱，后续可按需拆小。
```

上述原文由独立审查子代理直接写入 `review/r1-code.md` 与 `review/r1-verify.md` 并立即执行 `seal` 封存（取消子代理自跑 `diff`/`shasum` 验快照；禁止主代理转抄、改写或同轮补写；文末最多 3 条不编号可选建议不入分流表、不复审）。

**审查来源凭据与上下文包怎么用**：

1. **collect 预检与上下文包**：`collect` 在 `checkSealability` 中核对 `_qa/spec-review-checklist.json` 的 `evidenceTree` 与剔除 `## 交付验证` 后的 `qaPlanDigest`，并要求存在同 `evidenceTree` 的完整 `gate-acceptance-*.log`（`r2+` 同步核对 `本次修` 是否已填有效 `证据与理由`，缺漏直接报 `INCOMPLETE_TRIAGE`）；仅含合法 `ASSERTION_BLOCKED` 且新鲜的阻塞计划正常放行，不在 `collect` 内重跑 acceptance 覆写 `_qa/`。同时生成 `-U8` diff、`_qa/review-context/assertion-slices.md`（必审单元冻结断言+精确源码切片+PNG 机器元数据）与 `symbol-index.md`。
2. **封存、wallClockMs 与真源认领**：`collect` 把轮次、nonce、treeDigest、`requiredAxes` 与打包时间写入 `_qa/review-challenge.json`；`seal` 在 `.source.json` 同步记录 `wallClockMs`（`completedAt - dispatchedAt`）。需要显式开新一轮时用 `--round r<n>`；再次 collect 会换 nonce，旧凭据不能用于新轮次。后台或子代理超时时以 `.source.json` 与原文 SHA-256 哈希匹配当前 nonce 作为唯一封存真源认领，发现已有凭据时禁止重派和手改 `_qa/`。
3. 主代理把 `QA_REVIEW_BINDING` 与 `QA_REVIEW_NONCE` 两行写进子代理 prompt，并附上可复制执行的 seal 命令与宿主名。审查子代理必须能写文件、能执行命令；只读探索型代理（如 Kimi Code 的 `explore` profile）不能担任审查者。
4. 子代理把最终审查内容直接写入原文文件，再按轴 seal：r1 用 `--axis code|verify --file review/r1-… --reviewer-kind subagent --host "<宿主名>"`；r2 起按 `requiredAxes` 派发并追加 `--pending-ids "<编号,...>"`，把收到的待复核编号原样带入凭据。无子代理宿主由用户手动另开独立会话或终端审查，用同一 nonce 运行 `--reviewer-kind external-session`；主代理不得自动启动 `codex exec` 等无头审查者。
5. `seal` 校验轮次、轴、路径、challenge 与当前审查包一致，拒绝覆盖已有凭据，成功时打印 `QA_REVIEW_RECEIPT: <nonce>|<sha256>`，子代理把这一行放进最终返回。**宿主无关 PNG 核查**：原生视觉模型按需目检关键截图；纯文本模型**不得尝试读取二进制 PNG 大图**，直接依据 `assertion-slices.md` 与 `spec-review-checklist.json` 中的机器 PNG 元数据核验并声明「纯文本模型未目检原图，已依据机器元数据核验」。主代理只检查原文与 `.source.json` 是否存在，不转抄、不改写、不重算。
6. `qa-check review` 输出「来源核验」强度行：找到同 nonce 的 Claude Code 子代理转录且哈希行一致为「转录（强）」；只有自述凭据且内部一致为「自述凭据（弱）」；两者都没有为「未核验（人工）」。凭据缺失、格式错误或自述时间早于 collect 只给 NOTE，哈希矛盾 FAIL，nonce 不符 BLOCKED。强度行不改变 PASS / BLOCKED 语义，弱档不能称来源已核验。
7. 「自述凭据（弱）」只防跨轮串包与漏执行，不能防恶意主代理自写自封；弱档下人工终审需重点对照 `review/` 原文与结构化 7 列分流表，或按需用 `/retro` 抽查宿主原生会话。

seal 拒绝覆盖已有凭据，是为了防止主代理「修一下原文再重封」。原文有问题时按真实返回保留并保持待独立审查，或按新轮次重新审查；不要手改 challenge、凭据或原文。

编号含义：`[C<n>]` 为 `Code` 轴阻断发现（规格缺失/错误/范围蔓延、硬性安全/可用性/UI 红线、真实行为与架构坏味道），`[V<n>]` 为 `Verify` 轴阻断发现（测试使用生产不存在事件或形状导致假绿、条件跳过、过程脚本与截图/VisualTarget 违规）。测试夹具优先使用共享强类型契约和有出处的生产形状样本，不强制跨 app 引入内部构造器，也不泛化要求低风险测试走真实工厂。非阻断的代码风格、命名或测试组织偏好统一放入文末 `## 可选建议（不阻断）`（最多 3 条一句话），不编号、不入分流表、不触发复审；无发现写「无发现」，不带编号。

### 5. 结构化 7 列三档分流表（`review-report.md`）

```markdown
审查方式：宿主=Claude Code；code-review 的 Code 与 Verify 两个独立子代理

## 三档分流
| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |
| --- | --- | --- | --- | --- | --- | --- |
| C1 | code | r1 | 本次修 | 已修 | r2 | `evidence/fix-c1.log` |
| C2 | code | r1 | 驳回 | 改档成立 | r2 | ADR-0069 豁免该测试辅助脚本场景 |
| V1 | verify | r1 | 本次修 | 修错 | r2 | |
| C3 | code | r1 | 本次修 | 已修 | r2 | 静态：撤回 spec 未要求的 --verbose 参数 |

## 修复尝试记录
- V1 r2：只补了冲突分支判断，复审指出标记解析仍取第一条，仍漏了空值场景。

## 范围说明
GLOSSARY.md 的改动开工前已存在，与本特性无关。
```

结构化 7 列分流表是唯一流程状态源，也是交付时的已修 / 未修 / 修错清单：必审轴落盘后可用 `review-package.mjs scaffold-report` 预生成无漏项 7 列骨架，再由主代理按审校结果逐条确认；文末 `## 可选建议（不阻断）` 不进分流表。当前状态与档位写当前事实，`r2+` 前 `collect` 强制检查全部 `本次修` 是否已填 `证据与理由`，缺漏直接报 `INCOMPLETE_TRIAGE` 阻塞。`C<n>`、`V<n>` 驳回须引 ADR 或契约，且同样进入对应轴增量复审。`修复尝试记录` 只给下一次修复参考，不提供给审查者，保持审查独立。**负向/边界断言的变异验证（v4.1 零代码纪律）**：`本次修` 涉及负向/边界断言时，`证据与理由` 补 1 行变异验证说明（临时反转条件确认测试转红）；明文规定变异验证仅本地临时跑测试确认转红并立即恢复源码，不经 `qa-run` 落盘、不引用变异期间日志，分流表仅引用恢复后的同树绿灯日志并附 1 句变异说明。

---

## 六、检查器输出怎么读

`qa-check` 三个阶段：`plan`（规划结构）、`acceptance`（证据与对账表）、`review`（交付日志、审查包、原文与分流）。结果只有三种：

- **PASS**：机器校验通过。只说明产物齐全、可对账，不证明独立来源、不判断语义、不构成交付授权，人工终审另行认定。
- **FAIL**：机械可修的缺口，按 hint 改产物即可。
- **BLOCKED**：缺材料或等人裁决，例如原文没落盘、复审用尽仍有未修。

非 PASS 时结果行下有一行「阻塞原因：」列出本次的问题码，用来区分待人工裁决与验证失败。

常见问题码：

| 问题码 | 含义 | 怎么修 |
| --- | --- | --- |
| `UNSUPPORTED_SCHEMA` | 计划不是 Schema 4 | 按 Schema 4 重建计划 |
| `MISSING_BINDING_COLUMN` | 执行记录缺「绑定」列 | 表头补列 |
| `PROCESS_SCRIPT_OUTSIDE_SCRIPTS` | browser/api 日志没有引用 `scripts/` 下存在的脚本 | 脚本移进 `scripts/`，换新标签重跑 |
| `ASSERTION_MARKER_MISSING` | 日志里没有该断言的 PASS 标记或实测值为空 | 脚本补标记后换新标签重跑 |
| `ASSERTION_MARKER_CONFLICT` | 日志有 FAIL 标记，记录却写 PASS | 如实改为 FAIL 或修复后重跑 |
| `TEST_BINDING_MISSING` | 绑定为空、文件不存在或找不到标题 | 改绑定列 |
| `TEST_BINDING_OUT_OF_RUN` | 证据命令没跑到绑定的测试文件 | 改绑定，或用覆盖该文件的命令重跑 |
| `AUTH_BYPASS_IN_SCRIPT` | `scripts/` 里有注入 Cookie、写令牌、引入数据库驱动（含工作区里直接依赖驱动的包，如本仓库 `@repo/db`）、密码字面量、登录或注册接口、`window.__*` 上的登录方法等 | 删掉，脚本从已登录状态开始；**不可豁免** |
| `REVIEW_RAW_MISSING` | 最新一轮缺某轴原文 | 用 Skill 工具重新调用 code-review |
| `REVIEW_SOURCE_MISMATCH` / `REVIEW_SOURCE_STALE` | 已定位来源的原文与最终返回不同，或最终返回时间早于当前 collect | 禁止同轮改写原文或重算凭据；须基于最新审查包按新轮次重新审查 |
| `MISSING_REVIEW_CHALLENGE` | 审查阶段缺少或损坏 `_qa/review-challenge.json` | 重新运行 `review-package collect` 生成 challenge 后走双轴审查并 `seal` |
| `REVIEW_REINPUT_MISSING` | 复审子代理实际输入缺待复核编号 | 把编号与理由真正交给对应轴复审 |
| `BLANK_SCREENSHOT` | `screenshots/` 下截图为空白、纯单色或全透明 PNG | 确认页面完成水合与渲染目标非空后重跑截图 |
| `MISSING_NARROW_VIEWPORT` | 用例声明了 `390px`/移动/窄屏断言却缺少窄视口截图（仅提交宽屏大图） | 按 390px 或移动视口重跑（支持 DPR=2 竖屏裁剪与小元素裁切） |
| `CONDITIONAL_MARKER_SKIP` | 过程脚本中 `[TCxx-n]` PASS 标记被包裹在无 FAIL/exit 退出的条件分支内（WARN） | 补齐 else/失败非零退出分支或确保必达硬断言 |
| `INCOMPLETE_TRIAGE` | `r2+` 执行 `collect` 时上轮 `本次修` 仍缺有效 `证据与理由`，或 `驳回`/`转专项` 缺理由 | 先修齐并填入 `evidence/...`、`screenshots/...` 或 `静态：<理由>` 再 collect |
| `REVIEW_RAW_UNNUMBERED` | 最新一轮原文没有规范编号（`[C<n>]`/`[V<n>]`）也没写「无发现」 | 多半是绕过了 code-review 技能；用 Skill 工具调用它重新审查 |
| `RECONCILIATION_STALE` | `_qa/reconciliation.md` 缺失或与当前执行记录不一致 | 重跑 acceptance，重新 collect 并复审 |
| `STALE_EVIDENCE` | acceptance 时证据日志 tree 与当前代码不一致 | 换新标签重跑；仅非行为文档变化时在该行备注写「不重跑：<理由>」 |
| `REVIEW_TRIAGE_UNKNOWN` | 分流表编号在任何原文中都不存在 | 删除无依据的分流行，不制造复审 |
| `DEFAULT_FIX_WITHOUT_REASON` | `C<n>`/`V<n>` 没本次修又没写理由 | 写理由（须引 ADR 或契约）或改为本次修 |
| `FIX_UNVERIFIED` | 「已修」行缺验证证据与理由、可靠 `started` 早于缺陷审查返回、日志 exit 非 0 | 针对修复点生成新证据，或写 `静态：<理由>` |
| `INVALID_DISPOSITION` | 状态不在允许值内（如「基本修好」） | 改为已修、未修、修错、改档成立、改档不成立、驳回、转专项之一 |
| `FINDING_NOT_REREVIEWED` | 对应轴其后一轮原文未出现上轮本次修或 `C`/`V` 改档编号 | 按 `requiredAxes` 增量复审时把这些编号交给对应轴；不要改原文 |
| `UNRESOLVED_FINDINGS` | 分流表自报未修、修错、改档不成立，或本次修未填 | 已达 `r2` 上限时停在 `WAITING_HUMAN` 停手白名单（仅改 `## 交付验证` 与分流状态/裁决/范围说明/`## 双轴分歧对照`），交人工裁决（或授权 `--allow-manual-round --human-approval "<授权摘要>"`） |
| `UNREVIEWED_FIX_CLAIM` | 最新轮首次提出且未经后续独立复审的发现被错标「已修」 | 在 `WAITING_HUMAN` 保持未修并交人工裁决，或按授权开启新轮次复核后再标已修 |
| `SUPERSEDED` | 审查中 live 工作区偏移当轮快照 | 重新 collect 并在双轴全部达终态前冻结输入 |
| `FINDING_ID_COLLISION` | 跨轮同编号复用不同语义或撞号保留区 | 按 challenge 的 `nextIds` 分配新编号 |

另有一类预检：`qa-check` 在 `plan` 与 `review` 阶段检测 Claude Code 个人级同名技能，流程技能同名且内容不同时判 BLOCKED；审查统一按凭据与转录证据判定来源，宿主声明只作说明。示例编号（演示用的 `[C1]`/`[V1]` 等）不建档复审，真实缺陷漏复审与时间倒挂证据仍会被拦截。

NOTE 不改变结果，但值得看：

- `SYNTHETIC_INPUT_IN_SCRIPT`：页面内用了 `dispatchEvent`、`.click()`、`.focus()`、`.value` 赋值、`.setState(` 或访问 `window.__*`。合法用途是读状态或构造前置条件；仅保存原始 `fetch` 引用不算，对账表会标「非真实输入」。
- `RESPONSE_INJECTION_IN_SCRIPT`：脚本替换或拦截了网络响应（`window.fetch` 赋值、路由拦截与 fulfill、`cy.intercept`、MSW 处理器）。合法用途是构造前端前置或故障态；对账表会标「响应注入」，这些行的断言只能写端侧结果，核心链路另需真实链路冒烟。
- 来源核验：统一按 challenge 与两轴 `.source.json`（nonce、哈希、轮次、轴、时间）校验，再用同 nonce 的 Claude Code 转录核对哈希行；缺或损坏 challenge 报 `MISSING_REVIEW_CHALLENGE`，凭据缺失、格式错误或自述时间早于 collect 只给 NOTE，哈希或结构矛盾 FAIL，nonce 不符 BLOCKED；自述凭据缺复审编号只给 NOTE，Claude 转录实际输入缺编号仍 FAIL；没有 Skill 调用记录也只提示；模型差异不读取、不比较、不提示。

---

## 七、人工终审怎么做

不需要逐行对照 spec。两张表就是入口：

1. **对账表**（`qa-check acceptance` 输出）：每行是“状态 | 冻结原文／当前断言 | 实测值、失败原因或用例标题 | 标注”，PASS、FAIL、BLOCKED 都在同一张表。先看状态，再核对实测值和实际谓词能不能证伪，例如断言要求“编辑按钮热区 ≥44px”，实测写的却是调试台输入框，就是问题。带「非真实输入」「响应注入」的行重点看：响应注入的断言写了“调用工具”“完成质检”之类服务端行为就是越界。
2. **分流表**：先对照 `qa-check review` 输出的「原文核对」段，确认每个编号的处置状态与审查原文最后一次说法一致；再看驳回、转专项理由是否成立；未修、修错条目做裁决：改档并写理由、接受现状，或授权追加修复轮（不计入自动上限）。
3. 抽查截图与 NOTE 指向的转录。

**拿不到独立审查时**：未实际调用或拿不到两份真实独立返回时保持「待独立审查」；宿主无独立上下文能力时，collect 后只交付审查包，不运行最终 `qa-check review`，由独立会话或人工接续；外部会话必须由用户启动，主代理不得自动启动无头审查者。不得自动重试、代写原文、代 seal 或提出 commit。

完整清单见正本第五节第 7 小节。

---

## 八、快慢车道

| 车道 | 判定 | 路线 |
| --- | --- | --- |
| 快车道 | 文案、样式、纯文档；纯测试修复（生产代码 0 改动）；≤3 文件的单点确定性小修 | `/implement`（走轻量单轴 `Code` 收尾，免审查包与封存） |
| 标准车道 | 涉及生产行为变更、新功能或局部架构重构，单会话串行可完成 | grill → spec → qa-test-planner → implement |
| 慢车道 | 需拆 ≥3 张有依赖关系的独立工单，或需 `/implement-spec` 并行 2 个子代理，或跨多包公共契约/Schema 协同变更 | grill → spec → to-tickets → qa-test-planner → implement-spec |

车道在阶段 1 定，实现中发现判错时按正本「车道升级」停下报告、经你确认后只升不降，每个技能结束只建议当前车道路线上的下一步。触及认证、对话、图像、视频、语音、历史、计费等核心链路**生产代码或运行时配置**时，阶段 5 不可跳过。**客观车道判据（v4.1）**：快车道满足其一且不改公共契约/数据模型/核心链路生产行为（① 文案/样式/纯文档、② 纯测试修复、③ ≤3 文件单点确定性小修）；标准车道为生产行为变更/新功能/局部架构重构且单会话串行可完成；慢车道为 ≥3 张有依赖工单 / `/implement-spec` 并行 2 子代理 / 跨多包公共契约 Schema 协同。**Q14 纯测试豁免（v4.1）**：纯测试修复（全部改动命中 `*.test.*` / `*.spec.*` / `__tests__/**`、生产代码与运行时配置 0 改动）一律豁免阶段 5——编译产物逐字节相同，真实浏览器不可能测出新回归；触及任何生产源码、`package.json`、环境变量或打包配置即失去豁免、按核心链路硬跑阶段 5。implement-spec 按工单依赖图调度，只有互不阻塞的工单才并行，其余仍串行。交接用 `/handoff`，见下一节。

**车道升级细则**（ADR-0043）：升级沿用当前特性目录。

- 快车道 → 标准车道：由用户依次运行 `/grill-with-docs`（只问未决事项）、`/to-spec`、`/qa-test-planner`。
- 标准车道 → 慢车道：必须补 `/to-tickets`，即使仍串行实现。
- 升级前的 qa-run 日志只作历史，init 前执行记录不得有 PASS 行；基线标签用 `baseline-upgrade-*`，`## 范围说明` 写明「含在途改动，非原始开工前基线」，基线红灯先问用户，不得记为既有失败。
- 未提交的在途改动在 init 后立即对同一批路径 add；已提交的改动在 `## 范围说明` 记下起始提交，把 `<起点>..HEAD` 的 diff 作为补充材料交双轴审查；起点不明时停下请用户指定。
- 升级前已实现的工单保持 `ready-for-agent`，正文注明「升级前已实现，待新基线复验」。

---

## 九、跨会话与跨人交接

所有状态都在磁盘上：spec、qa-plan、`_qa/`、证据、`review/`。

- 同机续接：`/handoff` 写入 `.scratch/<feature>/handoff.md`，新会话一句话唤起：「请阅读 `.scratch/<feature>/handoff.md`，按其中建议的技能继续。」
- 跨人或跨机器：`.scratch/` 不入库，交接写入 `docs/handoff/<日期>-<slug>.md` 并提交。
- 交接文档只引用路径，不复制大段正文；不写 API Key、Token、Cookie 或测试账号密码。

---

## 十、避坑指南

### 坑 1：未探活就开浏览器

`ERR_CONNECTION_REFUSED` 不是业务 Bug。先运行 `node tooling/scripts/dev-port.mjs --probe --wait 90`，未就绪再后台启动 `pnpm dev:web`。

### 坑 2：等 `networkidle`

SSR/HMR/SSE 页面永远等不到网络空闲，或者 HTML 出来了但还没水合，点击无效。等待水合后才出现的可操作元素。

### 坑 3：上游故障改业务代码

接口 500/403/超时，按三层探针定界，排查清楚前不改业务代码：

1. 裸 curl 直连上游官方端点：失败就是网络、防火墙或欠费。
2. 单文件官方 SDK 最简示例：失败就是依赖版本或签名问题。
3. 只接入项目适配器层：这时才是内部数据映射缺陷。

上游鉴权或额度错误确认后，停止盲目枚举，由用户选择阻塞、换 provider、授权当前特性修复或转专项；不得为消除 BLOCKED 擅自修改业务行为。

探针脚本写在特性目录里，不要写系统 `/tmp`。

### 坑 4：强杀端口

`kill -9 $(lsof -t -i:3030)` 可能误杀同事或其他窗口的进程。用 `dev-port.mjs` 在 3031–3059 找可用端口。

### 坑 5：为了过登录走捷径

直连数据库签发令牌、改真实用户密码、注入 Cookie、在脚本里调注册接口造账号或把密码写成常量，都会产生验收范围外的副作用或泄露凭据，现在会被 `AUTH_BYPASS_IN_SCRIPT` 拦下。正确做法：登录在脚本外完成，过程脚本从已登录状态开始。用已有会话；或你在可见窗口自己登录；或在对话里给 Agent 一个**专用测试账号**，它在真实登录页登录一次。

### 坑 6：证据与断言脱节

- 文件存在不证明交互发生：命令输出曾被当成浏览器证据。现在 browser 断言要截图 + 带标记的日志。
- 数值四舍五入：热区实测 43.994px 被写成 44px。数值在脚本内严格断言，标记里写原始实测值。
- 脚本只打印成功：没有硬断言的脚本永远 exit 0，必须失败非零退出。

### 坑 7：环境不足时降级冒充

无 GUI、无法验证 DOM 或移动几何时，记 BLOCKED 或经计划变更转人工，不要用单元测试或命令输出冒充 browser 证据。

### 坑 8：用截图代替几何断言

截图看起来“按钮在”，不代表热区达标、未被遮挡或没有溢出。视觉类断言先在脚本里硬断言目标与视口相交、代表点未被其他元素遮挡，再截目标区域；数值在脚本内严格断言，截图只作佐证。计划变更也不能新增冻结断言之外的呈现要求（如「某几项同屏」），确需新要求时追加断言。

---

## 十一、FAQ

**Q1：改个文案也要走七个阶段吗？**
不用，走快车道。触及核心链路时补 P0 浏览器验收。

**Q2：`ego-browser` 弹出窗口后能手动操作吗？**
可以。验证码、短信登录等可人工接管后交还 Agent。轻量 DOM/视口验证或无需复用桌面登录态时优先用 Playwright；只有需要复用已登录会话或人工接管登录时才用 `ego-browser` 可见窗口。

**Q3：为什么 AI 不能自己 commit？**
提交与推送需要明确责任边界。用户明确要求提交时，Agent 展示文件列表、验证结果和提交信息后执行；push、merge 等需二次确认。

**Q4：测试失败了能改弱断言让它变绿吗？**
不能。计划在 init 时冻结；换入口、换操作方式、改写断言都要在 `## 计划变更` 写明原因并接受审查。

**Q5：复审一轮（r2）还没修好怎么办？流程会卡死吗？**
不会卡死。自动修复立刻停止并进入正式暂停终态 `WAITING_HUMAN`，交付验证照常执行，`qa-check review` 输出 BLOCKED 并生成人工决策包；人工可在理由列裁决，或显式传入 `--allow-manual-round --human-approval "<授权摘要>"` 授权追加修复轮。

**Q6：审查子代理用什么模型？**
你或宿主配置了子代理模型就照用，没有配置时按宿主机制继承主会话模型。独立审查只看独立上下文、实际输入与真实返回，`qa-check review` 不读取、比较或提示模型差异。

**Q7：检查器能证明 Agent 没作弊吗？**
不能。它能证明产物齐全、编号对得上、日志里有标记、绑定的测试存在且被运行、脚本里没有绕过登录的代码；不能判断实测值是否真的证明断言、截图是否对应、日志是否伪造。这些交给对账表、独立审查和人工终审。所以 `结果: PASS` 只称“机器校验通过”。

**Q8：`/retro` 会让模型记住教训吗？**
不会改变模型。复盘的价值是沉淀为 ADR、规则、回归测试和检查器。复盘时以 `review/` 原文与子代理转录为准，不以 review-report 为准。

**Q9：每次对话都会加载这本指南吗？**
不会。根规则只给入口，正本和技能按阶段读取，本指南按需查阅。

**Q10：QA 工作流自身怎么发布验收？**
工具测试不够。另以干净会话做一次真实 /implement dogfood，确认独立上下文审查真实发生、无独立上下文能力时能合法暂停；手动派发 reviewer 不冒充这项发布验收，未完成时保持“待发布验收”，不得写成完成态。QA 工作流负责最终交付，code-review 只返回两轴发现。

**Q11：非 Claude Code 宿主怎么核对审查来源？**
子代理转录格式不是公开契约，所以不逐宿主适配。`collect` 发放一次性 challenge，子代理自写原文并 seal 出带 nonce、sha256 与事件时间的凭据；`qa-check` 只认产物：Claude Code 有同 nonce 转录时做哈希行强核验，其他宿主按「自述凭据（弱）」处理，两者都没有时交人工。Codex 等无子代理宿主由用户手动另开独立会话审查，并用同一 nonce seal。

**Q12：修复已交付特性的缺陷怎么走？**
新建 `.scratch/<feature>-fix-<n>/`，spec 只列本轮缺陷并引用原 US，计划头写 `QA Kind: fix`；每个 TC 在 `## 修复前复现` 引用同 argv、更早且 tree 不同的红日志，不改写原特性的执行记录。

**Q13：视觉类断言只截图不够吗？**
不够。截图不能证明数值，也不能单独证明可见：先让目标处于无遮挡位置，脚本硬断言目标与视口相交且代表点未被其他元素遮挡，再截取目标区域；`Verify` 轴仍按冻结断言原文与机器 PNG 元数据复核截图。

---

> 相关文件：正本 `docs/agents/qa-workflow.md`；根规则 `CLAUDE.md`；决策记录 `docs/adr/`（Schema 4 见 ADR-0033，审查来源核验见 ADR-0048，v3 正交双轴见 ADR-0069，v3.1 模块化护栏与受控续传见 ADR-0070）；思维快捷键 `docs/agents/prompt-shortcuts.md`。

---

## 十二、宿主思考档位配置建议

本工作流严格保持**宿主无关**：工具脚本与技能提示词**不探测**当前宿主的推理档位或模型能力，也**不越权替宿主强制切换设置**。下表是**建议档位、非工作流强制**——思考档位与模型路由的所有权始终在你与宿主一侧，工作流只优化自己能控制的轮数与复审轮次。若你使用的宿主客户端支持手动切换推理（Thinking / Reasoning）档位，可参考下列实践建议以平衡质量与耗时：

| 阶段 | 推荐思考档位 | 原因 |
| --- | --- | --- |
| 阶段 1–3B（`grill` / `to-spec` / `to-tickets` / `qa-test-planner`） | 高（High / Extra High） | 规格边界与可证伪断言是上游杠杆，前期想透可避免后期返工 |
| 阶段 4–5（`implement` / TDD / 浏览器过程脚本） | 中（Medium） | 按已冻结 spec 与工单稳步推进红绿循环，中档足以兼顾速度与准确性 |
| 阶段 6：`Code` 轴独立审查（v4 `code-packet.md`） | 低或中（Low / Medium） | `collect` 已通过 `V1_Balanced` 闭合组装简报、Spec、Code-only Diff、去重核心源码、1 跳被调依赖与 Caller 微切片，审查者不必逐轮串联拉取上下文 |
| 阶段 6：`Verify` 轴独立审查（v4 `verify-machine-facts.md`） | 低或中（Low / Medium） | `verify-machine-facts.md` 已完成日志计数/树新鲜度摘要与单元分层，`assertion-slices.md` 给出冻结断言区间；档位越高越容易产生冗余扩散 |

**图像与纯文本模型提醒**：原生多模态宿主审查 `Verify` 轴时按需查看关键截图；纯文本模型不要试图直接读取二进制 PNG 文件，直接依据 `_qa/review-context/assertion-slices.md` 与 `spec-review-checklist.json` 中的机器 PNG 元数据（宽高、非透明像素方差、`blank` 判定与哈希）完成核验。

**环境变量优先级提醒（Claude Code 示例）**：若本机 `~/.claude/settings.json` 中设置了环境变量 `CLAUDE_CODE_EFFORT_LEVEL=max`，它会作为最高优先级**硬覆盖**会话内 `/effort` 手动切换与子代理思考档位；建议改用顶层 `"effortLevel"` 默认值并在会话内用 `/effort` 按阶段切换（进入阶段 6 前按需降至 `low` 或 `medium`），避免审查子代理长期锁定最高思考档位。

**真实 `output_config.effort` 诊断与避坑（严禁污染全局配置）**：
- 模型别名后缀不可轻信：在部分宿主或中转配置中，模型名称后缀（如 `:medium`）与实际发往后端的 `api-request.params.output_config.effort` 可能不一致（例如名义 `:medium` 实发 `high` 或 `xhigh`）。
- 诊断方式：若审查耗时异常飙升，直接检索该子代理会话转录 JSONL 中 `type: "api-request"` 记录的 `params.output_config.effort` 与单轮思维字符数，勿仅凭墙钟归因模型算力。
- **隔离红线**：调试或排查过程中**严禁改写用户全局 `~/.claude/settings.json`**；需要临时验证不同档位时仅通过当前会话级命令/临时 CLI 参数切换，不给环境留持久副作用。

**证据目录卫生与存量失败处理（`ADR-0072`）**：
- **调试截图与正式截图严格隔离**：阶段 5 排障过程中的临时截图一律输出到 `_qa/debug/`，禁止放进 `screenshots/` 冒充或干扰唯一性校验；反证/红灯中间日志统一使用语义清晰前缀（如 `evidence/red-falsify-*.log`），最终只在 `qa-plan.md` 中保留活跃引用路径（`verify-machine-facts.md` 会自动屏蔽未引用的历史中间日志）。
- **交付命令非零退出不设任何豁免**：阶段 7 `qa-check review` 对交付命令非零退出**一律** `VERIFICATION_FAILED` 阻断，工作流不再提供「已知既有失败（基线锁定）」豁免口。若仓库存量存在与当前需求无关的单测红灯，按流程纪律**另开独立会话**先行修复，不要在本次需求的 `qa-plan.md` 里登记豁免。

**v4 协同实践速览（ADR-0070 / ADR-0072）**：
- `.scratch/<feature>/spec.md` 为全程唯一事实源（`to-spec` 按 `1. **US-1**：...` 显式编号并标明 UI 视口）；`r1` 在特性根目录维护 `us-traceability.md`（显式 `US-n` 时必填，数字列表建议补齐；`r2+` 免维护）。**v4.1 零代码纪律**：按 1 个 US 合并 1 行（同 US 的多个目标文件/符号/测试写同一行，不拆分多行）。
- 阶段 5 浏览器验收期间禁并发 `build` 破坏 `.next`（打包敏感改动可于阶段 4 收尾进阶段 5 前预跑 1 次并重启探活，终态交付 `build` 留阶段 7）；`withAnonymousContext()` 仅适用 Playwright，`ego-browser` 未登录校验走 `api` 接缝（`redirect: 'manual'`）或独立 Playwright 脚本。
- 阶段 6 派发前走 `record-dispatch`，派发包自动附带只读快照 `spec.md` 与引用 ADR/`GLOSSARY.md`，按轴独立追踪首审，`seal` 强制校验 `--nonce` 匹配；动码前确认 `check-ready`（`scaffold-report` 同屏拦截未齐轴）；仅正常结束未完成有效 `seal`（明确排除 `INFRA_UNAVAILABLE`）且宿主支持续接时允许走 `record-resume`（硬上限 1 次）+ 固定只读模板 `r<n>-{code,verify}-resume.md`。
