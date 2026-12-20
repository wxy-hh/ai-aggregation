# QA Workflow v4 产物深度复盘、Code-Review 重构评估与 v4.1 优化方案（条件性采纳 · 发布待修订版）

> **文档状态**：**条件性采纳 · 发布待修订版**。本版由一轮 `/grilling` 全分支拷问（Q1–Q17）对 v3.3 逐条裁决后回退重写：v3.3 的「定稿（v3.3）/ 已消除已识别的模块间硬冲突 / 已具备 v4.1 发布资格」表述**全部作废**。两顶帽子严格分离：
> - **帽 A · 方案定稿（本版已达成）**：Q1–Q17 的文档级裁决已闭合，本方案**可作为 v4.1 标准车道 `/to-spec` 的输入源**；文档层不再自称「非定稿」。
> - **帽 B · v4.1 发布定稿 / 待发布验收（本版未达成）**：三项「定稿阻断项」的**实现**闭合且 Q16 三层验收全过之前，保持「待发布验收」，**不改称「定稿（v4.1）」、不回写配套 `adversarial-review.md`、不构成交付授权**。按 `docs/agents/qa-workflow.md:176` 「未完成前保持『待发布验收』、不得写成完成态」。
>
> 本版仅完成文档级裁决，**未改动任何生产或工具源码、未跑 dogfood、未运行 `qa-check`**。
> **回退依据**：架构审查认定 v3.3 仍有 1 处治理红线冲突、3 处解析/渲染管道不通、若干事实口径与配套文档状态未闭合；「发布定稿」按 `docs/agents/qa-workflow.md:176` 须保持「待发布验收」语义。
> **复盘基准**：`docs/agents/qa-workflow.md`（v4 正本）、`docs/reports/qa-workflow-evolution-report.md`（45 次演进记录）、两份最新 v4 标准车道实跑完整产物（`.scratch/faq-scene-eligibility/`、`.scratch/mock-seam-fix-1/`）、`code-review` 技能全套规范及检查器/安装器源码（`tooling/scripts/qa-check/*`、`tooling/scripts/review-package/*`、`tooling/scripts/qa-run.mjs`、`tooling/scripts/qa-spec-review.mjs`、`tooling/scripts/qa-preflight.mjs`、`tooling/scripts/qa-browser-helper.mjs`、`.claude/skills/setup-qa-workflow/*`）
> **重写日期**：2026-12-04 　|　**前版**：v3.3（2026-12-04，本文件就地覆写，变更索引见附 E）

---

## 一、执行摘要：主矛盾转移与 v4.1 架构收口原则

经过 16 个阶段、45 次提交与 21 份 ADR 的演进，`qa-workflow` 的阶段 6 `code-review` 已跨过机械稳定性拐点：在两份最新 v4 实跑中，6 次独立子代理审查实现 **封存首次成功率 100%（6/6 `sealAttempts: 1`）**、**0 次续传**、**0 次快照漂移**，`requiredAxes` 精准单轴复审全部生效，单轴墙钟稳定在 **1.45–10.53 分钟**。同时必须客观标明：**`sealAttempts: 1` 仅证明机械封存稳定，不构成交付授权**——两特性最终交付门禁分别为 `BLOCKED`（`faq`：`ASSERTION_BLOCKED`）与 `FAIL`（`mock-seam`：`ASSERTION_BLOCKED` + `VERIFICATION_FAILED`，经人工裁决跳过门禁提交）。

两份实跑产物与源码核查揭示：**当前主矛盾已从「阶段 6 审查失控」转移至「多会话并发工作树互踩 + 阶段 5 浏览器黑盒排障损耗（占 42% 活跃时间）+ 少量高危机检/规则漏洞」**。其中「并发互踩」的具体机制由人工裁决确认：两会话共用同一工作树时，先完成的一方在跑全量 ESLint / tsc 交付校验时，另一方的在途改动仍摊在树里，导致校验看到的不是最终代码、全量过不了、交付卡死；此为源码工作树层互踩，Worktree 物理隔离对症。

**v4.1 坚持三大架构原则**：
1. **反膨胀**：不新增重型状态机、Hooks 或新子模块；表述收紧为「`tooling/scripts/` 生产脚本净增**预计 ~200–250 行**，不含 `templates/` 逐字节同步副本、单测/契约测试与文档改动，作复杂度控制预算、**不作硬门禁**」。§四另列完整改动面清单，避免低估测试与文档同步工作量。
2. **第一性原理治本**：允许破坏性收紧默认值（标准/慢车道默认 Worktree-First、`build` 默认必含、`init`/`add` 自动过滤当前特性 `.scratch/<feature>/`），删除易致竞态与冗余的条件分支，同时保留受限环境的文档化降级出口。
3. **100% 通用仓可移植**：不引入任何本仓业务私货（清理残留的业务特定探针与 Next.js 硬编码路径），同步纳入 `setup-qa-workflow` 分发清单。

---

## 二、Code-Review 阶段历次重构量化复盘与残留瑕疵

### 1. 跨版本量化演进全景表（pre-v2.1 → v4 实跑）

> **量纲说明**：严格区分「阶段 6 日历跨度」「子代理墙钟合计」「单轴墙钟」与「全流程活跃时长」，不做跨量纲相除。

| 版本与阶段 | 代表样本 | 阶段 6 / 全流程耗时（标注口径） | 单轴子代理墙钟 | 工具调用 / `seal` 重试 | 发现质量、召回与最终门禁 | 上下文包 / 混杂变量 |
| --- | --- | --- | --- | --- | --- | --- |
| **pre-v2.1**<br>（v2.0 基线） | `agent-hitl-action`；`QA-WF-02` 4 特性 | `hitl` 验收+3 轮约 **2.5h**；`mcp` 阶段 6 **47.2m** | `mcp` r1 Spec **70.0m**（抄 106 行五列表后半段幻觉） | `mcp` Spec **282 次**；4 特性 `SPEC_REVIEW_SOURCE_INVALID` **170 次** | `eval` r4 Spec **40 处全填 `:1`** 且 **0 子代理**自签 `PASS`；`closure` 漏过 `check(true)` | 大特性 + 无预检、无继承 |
| **v2.1**<br>（ADR-0065） | `tools-workbench-ia-migration`（事故） | 阶段 6 总耗时 **239.6m** | 未单列 | Spec 三轮 `seal` **100% 失败**；工作区 3 轮踩脏 | 577 KB 搬家 Diff 膨胀；`P-M5` 跨轮撞号；40/40 全必审 | 18 对搬家文件 + 闭包 Bug |
| **v2.2**<br>（ADR-0066 Phase 3） | 对照 A（原题复验）；对照 B（4 变异盲测） | 全流程活跃 **32.0m**（A）/ **21.85m**（B） | 对照 A r1 关键路径 **5.12m**（3.25m / 5.12m） | A：46/60 次，`seal` 1/2 次；B：4 次 `seal` **全部 1 次过** | Rename 压缩 **91.13%**；对照 B 变异 **`4/4`（100%）**检出；`gate-review` PASS | 干净独立会话 |
| **v2.2 后期**<br>（ADR-0068 前） | `stream-event-applier`（4 源码文件） | 阶段 6 约 **5.1h**（6 子代理累计 **7.3h**） | 600 万字思维链 | **556 次**工具调用 | 旧双轴 **7 组重复编号** + **9 条 `S-J` 流水账**；误读 1.38 MB PNG；继承率 **0%** | 超长思维链 + 闭包退化 |
| **v3**<br>（ADR-0069） | `eval-dashboard-honesty`（首秀） | 阶段 6 约 **5h 17m** | 未单列 | 含未落盘早停作废重派、单轴抢跑改码 | 26 条发现来回；原位零改动假修复穿透 | 另一台锁定 **`EFFORT_LEVEL=max`** 的宿主 |
| **v3.1**<br>（ADR-0070） | `S1`（`agent-plan-dag-fix-1`）与 `M1`（`eval-ablation`） | 阶段 6 **96.8 – 168.9m**（累计 143.8–264.1m） | 单轴 **20–55m** | `seal --dry-run` 失败 **10 次**（7 次在 Verify 表） | 暴露 9 处确定性 Bug 与基线豁免 3 处 fail-open | 多轮复杂修复与工具 Bug |
| **v4 自身纠偏**<br>（ADR-0072） | v4 自身 4 轮双轴审查 | r1–r4 闭环 | 未单列 | 4 轮闭环，`qa-check review` **PASS** | 抓出 **9 条阻断**（**6 条**在自写测试恒真/收窄断言） | 离线 diff 仅占总包 3%–41% |
| **v4 实跑 1**<br>（12-03，实测 JSON） | `mock-seam-fix-1`（2 测试文件，0 生产改动，7 reviewUnits） | 子代理墙钟合计 **17.03m**（r1 关键路径 **10.53m**） | r1 Code **1.45m**（86.9s）；r1 Verify **10.53m**（631.9s）；r2 Verify **5.05m**（303.2s） | **3/3 次 `sealAttempts: 1`**（0 续传、0 漂移）；调用 10 / 63 / 47 次 | 3 份原文均「无发现」；最终门禁 **FAIL**（人工裁决跳过提交） | `diffBytes: 7.0 KB`；`code-packet`: 26.8 KB、`assertion-slices`: 20.8 KB、`verify-machine-facts`: 3.4 KB；`hy4flash-free:high` |
| **v4 实跑 2**<br>（12-03/04，实测 JSON） | `faq-scene-eligibility`（7 个 TDD 切片，12 reviewUnits） | 阶段 6 日历跨度 **16.0m**（r1 并行且 r2 窗口重叠，小于墙钟和 24.93m） | r1 Code **5.97m**（358.4s）；r1 Verify **8.76m**（525.4s）；r2 Verify **10.20m**（612.0s） | **3/3 次 `sealAttempts: 1`**（0 续传、0 漂移）；`gate-review` 重跑 3 次 | r1 Code 无发现；r1 Verify 抓出 **V1–V6**；r2 确认 V1–V5 已修、V6 转专项成立；最终门禁 **BLOCKED** | `diffBytes: 84.7 KB`；`code-packet`: 32.4 KB（远低于 90 KB 软预算）、`assertion-slices`: 45.3 KB、`verify-machine-facts`: 3.7 KB；`hy4flash-free:high` |

> **注**：两特性 r2 生成的 `symbol-index.md` 均为 316 字节，经查 `review-package/context-bundle.mjs:448-465` 属无新增/修改导出生产符号时的**预期确定性行为**，非工具退化。

### 2. 通读 `code-review` 技能与审查原文后实锤的 2 处真实瑕疵（+ 1 处纪律加固）

`code-review` 主架构已稳定，**不做大改**，仅拧紧以下 2 处真实瑕疵与 1 处截图命名纪律：
1. **`verify-axis.md` 自身口径打架，导致信噪比倒挂**：`:14` 写存在 `BLOCKED` 时「只能写『无新增审查发现』**及具体核对结果**」（后半句不得删），`:24` 又要求未核实项形成 `[V<n>]`。实跑中 `faq` 为环境欠费 `BLOCKED` 起号 `[V6]` 触发了转专项复审循环；而 `faq`（`waitForAssistantDone` 放过助手报错态）与 `mock-seam`（`tc06:184` `catch-all` 把产品页面失败吞成 `BLOCKED + exit 0`）两条真假绿却被降级成了不阻断可选建议。
2. **`Code` 轴写「无发现」时可只交 3 个字**：`faq/r1-code.md` 面对 84.7 KB 核心路由改动全文仅 6 行、正文只有「无发现」3 字，违背 `code-review/references/code-axis.md:28` 已有规范「须简要列出实际核对文件/范围」，但 `qa-spec-review.mjs` 的 `validateReviewReportForSeal`（:916）未作机检直接放行。
3. **截图命名覆写纪律（修正原误判）**：`mock-seam/r1-verify.md` 曾提示 r10/r11 截图元数据分歧，经查 `r2-verify.md` 该分歧已在 r2 消解，根因是 `screenshots/TC05-desktop.png` 未带运行标签被覆写（违反正本 `:123`），非元数据同步 Bug；故按「强化截图命名带标签约定」收口，不虚构同步 Bug。

---

## 三、v4.1 改造清单（1 个标准车道迭代 · 生产脚本净增预计 ~200–250 行）

> **口径**：净增仅指 `tooling/scripts/` 下新增/修改的生产脚本行数，不含 `templates/` 逐字节同步副本、单测/契约测试与文档改动；作复杂度控制预算、**不作硬门禁**。完整改动面清单见 §四。
> **状态**：以下 6 模块经架构审查 + 一轮 `/grilling` 全分支拷问（Q1–Q17）逐条裁决锁定，属**文档级裁决**；实现与验收动作仍属「定稿阻断项」（见 §四之一），本版不宣称已闭合。

### 模块 1 · 安全底线：已有凭据禁令下沉为机检
- **落点**：仅改 `tooling/scripts/qa-check/script-scan.mjs`（~30 行），**不动 `qa-run.mjs`**（避免流式 chunk 行缓冲与跨模块耦合膨胀）。
- **扫描面（严格收窄，绝不自相矛盾）**：**只扫描运行时证据 `evidence/**/*.log`**。
  - **显式排除**：绝不扫描 `.auth/**`（`storageState` 按设计含 `refresh_token`，扫它必打死所有登录态复用特性）、`_qa/debug/**`（供模块 5 写诊断快照）、`_qa/round-snapshots/**`、`_qa/prechange/**` 与 `screenshots/**`（PNG 二进制）。
- **机制**：命中 `Set-Cookie:`、`refresh_token=`、`Authorization:\s*Bearer\s+[A-Za-z0-9._-]{20,}` 及高熵 `access_token`/`password` 明文赋值，报不可豁免 FAIL **`CREDENTIAL_LEAK_IN_EVIDENCE`**；放行脱敏占位符（`***`、`REDACTED`、`mock-token`），配齐正/负向单测。
- **正则与脱敏单源（Q11 裁决）**：凭据正则常量与 `redactSensitiveText(text)` 纯函数一并放 `tooling/scripts/qa-spec-review.mjs`（零副作用、已被多模块共用）并导出；`qa-check/script-scan.mjs` 用 `../qa-spec-review.mjs` import 且**只做检测**，`qa-browser-helper.mjs` 用 `./qa-spec-review.mjs` import 且**只调脱敏**；检测与脱敏口径锁死在同一份实现，严禁 helper 反向 import `qa-check/script-scan.mjs`（该模块带 git/workspace 副作用，`ego-browser nodejs` 的 cwd=/、不继承 env 会踩坑）。生产与模板逐字节同步；契约测试零外部依赖断言只禁非 `node:`/非 `.`，此相对导入合法。

### 模块 2 · 并发工作区隔离与 `build` 默认必含

#### 2.1 并发架构（方案 X · 文件系统与构建产物级物理隔离）
- **边界宣称（保留 G-06 裁决）**：Worktree 隔离的是**源码工作树、`git status` 与构建产物（`.next/`、`dist/` 等）**，**不隔离共享数据库、Redis、端口或外部账号**。因此：纯代码/单测/`typecheck`/`lint`/`build`/双轴审查可无锁并行；**凡触及共享 DB/Redis 的集成测试与阶段 5 真机验收须串行执行**。`qa-workflow.md:44` 原文只写「Worktree 不隔离 DB/Redis/端口/上游额度或测试账号，高耦合任务回退串行」；「不支持 `git worktree` 的沙箱/CI 可回退串行」为 **v4.1 新增解释**，不得标为「保留 `:44`」。
- **默认路径与降级出口**：主仓目录永远保持干净主干（只读基准 + 合入收口 + 快车道极小修改）；**标准/慢车道默认在独立 `git worktree` 中执行**（治本依据=Q2 人工裁决：两会话共用工作树时，先完成方跑全量 ESLint/tsc 会因另一方在途改动无法校验），同时保留受限环境的文档化串行降级路径。
- **通用辅助脚本 `tooling/scripts/qa-worktree.mjs`（~55 行，同步纳入 `.claude/skills/setup-qa-workflow/templates/` 与 `SKILL.md:46` 分发清单）**：
  - `create <feature>`：创建独立 worktree + **通用环境文件可选软链**（接受可选 `--link-env <relPath>` 或仅在常见本地 env 文件存在时软链、不存在直接跳过，不硬编码 Next.js `.env.local`）+ **不安装依赖**（Q3 裁决：离线装依赖从 create 拿掉，由人按既有 `init.sh` / `pnpm install --offline` 流程处理，规避 `qa-workflow.md:110`「一次明确确认」）+ **10ms 顺手跑 `git worktree list` & `git rev-list --count`** 只读提醒遗留 worktree（未合入 / 待清理）。
  - `finish <feature>`（唯一清理时机 · Q1/Q2/Q3/Q4 治理收口）：**默认只读预演（plan 段）**，只打印「将合入分支、ff 判定、影响面、`branch -d` 合法性、归档路径」，不执行任何 git 写操作；人工对话内二次确认后加显式 `--apply` 才执行。
    - **`--apply` 前置只读预检（零写操作）**：① `git merge-base --is-ancestor feat/<f> <主干>` 确认分支确已合入主干；② worktree 干净（无未提交改动）；③ 小写 `branch -d` 合法性。任一为假即**在零写状态停下**，打印只读 `git diff <主干>..feat/<f> --stat` 差异摘要 + 3 条人工收口命令（归档 `.scratch/` + `git worktree remove` + 人工核对无差异后 `git branch -D`），绝不出现「`.scratch/` 移走、worktree 删了、最后 `-d` 报错」的半成品态。
    - **`--apply` 只做零冲突确定性链**：`merge --ff-only <branch>`（或 PR 已合后主仓 `git fetch` + `git merge --ff-only origin/<主干>`）→ 归档 `<wt>/.scratch/<feature>/` 回主仓 `.scratch/`（不影响 `/retro`）→ `git worktree remove` → 小写 `git branch -d`。**绝不自动 `git rebase`**：一旦检测到主干领先无法 ff，只停下打印 rebase 指引，等人工显式完成 rebase 与集成复验后再跑一次 `finish --apply`。
    - **不造 `--confirm-word` 参数**：干净校验 + `-d` + 对话二次确认 + 显式 `--apply` 已 100% 满足 `.claude/rules/git-workflow.md:26-28`（默认不合并/删分支，高风险动作二次确认），不以「文档授权」架空红线。
    - **合入不重跑**：`ff-only` 零源码改动，以 `evidenceTree` + `qaArtifactsDigest` 双指纹未变 + 已有同 tree、`exit 0` 交付日志为放行（对齐 `qa-workflow.md:157`）；**不重跑全量交付命令、不重跑已封存的阶段 6**。方案 v3.3 原「rebase 无冲突/有冲突两分支 + 重跑全量交付命令」整段删除；`qa-workflow.md:159` 仅约束「因交付命令失败而改码」的情形。
  - **Commit 防呆与单工作树兜底**：worktree 内 `commit` 后 Agent 汇报必标明「已提交到独立分支 `feat/<feature>`，尚未合入主干」；`qa-check/review-triage.mjs`（~10 行）在 `VERIFICATION_FAILED` 且 `git status` 含范围外未提交改动时打印脏树诊断提示；阶段 3B 基线直接复用 `extractFailedTestsFromLog()`（真实函数，`qa-check/plan.mjs:453`）展示失败项集合。

#### 2.2 `build` 默认必含门禁（路径 B · plan-only + 通用构建识别）
- **落点（Q5 裁决 · 零破坏签名）**：`tooling/scripts/qa-spec-review.mjs` 新增 `parseBuildExemption(specText)` 纯函数（只解析 `## 交付命令` 围栏块**外**正文行的 `构建豁免：<理由>`，零干扰既有 `parseSpecCommands()`）；`tooling/scripts/qa-check/plan.mjs` 新增**独立** `buildCommandIssues(featureDir, specCommands, specText)`，直接挂进 `qa-check.mjs:51` 现成的 `if (phase === 'plan')` 分支（该文件 :46 已读好 `specText`）。**不改 `specCommandIssues(plan, commands, phase)`（plan.mjs:554）既有签名与导出契约**、不波及现有单测。`qa-preflight.mjs:279-288` 当前只做「spec 与 qa-plan 交付命令一致性」、不查 build，故**删除 v3.3「供 plan 与 qa-preflight 共用」的不实表述**。
- **适用范围与时机（Q6 裁决）**：`buildCommandIssues` **仅在特性目录存在 `qa-plan.md` 时生效**（有无 qa-plan 即唯一开关，不解析车道标签），天然 `plan-only`（`acceptance`/`review` 绝不重复报错）。快车道非核心小修本不建 `qa-plan`，不经过此门禁；快车道核心小改建了精简 qa-plan 则同样受管。
- **构建命令识别（摒弃裸 `\bbuild\b`）**：先剔除测试运行器（`test`/`vitest`/`jest`/`--test`）后的路径参数，再匹配以下任一条件即视为含构建：① 命中 `package.json` `scripts` 中声明的构建脚本名（如 `build` / `build:*`）；② 命中通用构建器（`next build`、`vite build`、`tsc -b`、`make`、`cargo build`、`go build`）。缺失时报 **FAIL `MISSING_BUILD_COMMAND`**；仅无构建步骤的纯文档/纯脚本项目允许在 `spec.md` 的 `## 交付命令` 代码块**外正文行**显式写明 **`构建豁免：<理由>`** 放行（不放入围栏块，避免干扰 `parseSpecCommands()` 与 `qa-preflight`），命中豁免时返回 1 条 `[NOTE] 构建已豁免：<理由>` 给人工终审可见。构建豁免口径同步写入 `docs/agents/qa-workflow.md`、`.claude/skills/setup-qa-workflow/templates/qa-workflow.md` 与 `templates/claude-qa-directive.md`。

### 模块 3 · 白名单净界：`init` 与 `add` 三态过滤 `.scratch/`（Q7/Q8 裁决）
- **落点**：`tooling/scripts/review-package/snapshot.mjs` 的 **`initReviewBase`（:168，v3.3 误写 `:183`，后者实为 `UNKNOWN_SCOPE_PATH` 的 throw 行）与 `addReviewScopes`（:227）两处**（~20 行）。
- **机制（三态护栏）**：
  - 收到「当前特性 `.scratch/<feature>` 本身或其任意子路径」→ **自动过滤并打印 1 行提示**（特性目录产物由 `qaArtifactsDigest` 与快照原生托管，不进 `scope.json`）；
  - 收到「其他特性 `.scratch/<other>/...`」→ **不静默过滤，直接报错拒绝**（守住 `qa-workflow.md:146`「不得跨特性读取其他 `.scratch/`」红线）；
  - 过滤后若剩余白名单为空 → 报清晰中文错误「白名单须至少包含一个特性目录之外的源码/文档路径」，**不抛 `normalizeScopes`（core.mjs:114-126）原生异常**；
  - `initReviewBase` 对真正缺失的源码新建路径改为一次性聚合报出全部 `UNKNOWN_SCOPE_PATH`。
- **事实底座（消除指纹顾虑）**：`.scratch/` 在 `.gitignore`，`listFiles()` 走 `git ls-files --cached --others --exclude-standard`（core.mjs:129-141），这些路径对 `computeEvidenceTreeDigest`（core.mjs:218）贡献**本就是 0**（`faq-scene-eligibility/_qa/scope.json` 未放任何 `.scratch/` 项仍正常）；`createRoundSnapshot`（snapshot.mjs:661-673）与 `computeQaArtifactsDigest`（core.mjs:223-239）直收 `scripts/`/`screenshots/`/`qa-plan.md`，`directFeatureFiles` 直收 `spec.md`/`us-traceability.md`。故过滤不制造「证据不可见」。
- **验证（Q8 裁决 · 降为实施期核对项，不作定稿阻断）**：**不得对真实 `.scratch/` 跑 `collect`**（会刷新历史 nonce 与快照目录）；改为在 `review-package.test.mjs` 写一条隔离临时 fixture 回归单测——同一 fixture 下对比「传入 `.scratch/<feature>/*`（过滤后）」与「仅传源码路径」生成的 `treeDigest`、`evidenceTree`、`qaArtifactsDigest` 三指纹逐字相等。零污染历史产物、永久防回归。

### 模块 4 · `code-review` 精准微调与 US 全阻塞轻量兜底
- **不新增状态码、不向 `code-packet.md` 灌输环境阻塞诱导 Code 轴钻牛角尖**，精准落 3 项：
  1. **`verify-axis.md` 统一 `BLOCKED` 与吞错红线**：明确环境原因的 `BLOCKED` **不得起测试假绿类阻断号**（避免 `faq` V6 类无谓转专项复审循环），但在正文与对账表须如实标注「对应核心终态无实测证据」；`:14` 原有「及具体核对结果」措辞**完整保留**；同时将「**脚本/断言把产品错误态吞成 PASS 或 `BLOCKED + exit 0`**」明确划为 `[V<n>]` 必报红线（禁止降级进可选建议）。
  2. **已有规范下沉机检**：在 `tooling/scripts/qa-spec-review.mjs` 的 `validateReviewReportForSeal`（:916，~10 行）中，仅针对 **`code` 轴**（`verify` 轴已有强制对账表）落地 `code-axis.md:28` 已有规范——当 `hasNoFinding(markdown)` 为真时，去除标题与可选建议后的正文须包含至少 1 个反引号路径或非空核对范围说明，禁止只交「无发现」3 个字。
  3. **人工终审轻量兜底（Q12 裁决 · 落点订正）**：将 US 阻塞摘要内置进 `tooling/scripts/qa-check/spec-coverage.mjs` 的 **`reconciliationDocument(table)`（:1069）确定性渲染输出**——作为独立 1 行插在 `# 对账表` 说明句之后、`reconciliationLines(table)`（:1061）之前，**不进 `reconciliationTable()` 返回数组、不改对账表行结构**；实现上在 `reconciliationTable()`（:57-88）行对象加 1 个 `covers: testCase.covers` 字段（`reconciliationLines` 与清单文档各挑各字段、零结构破坏），由 `reconciliationDocument(table)` 直接聚合出「任一 US 含 `>= 1` 条 `BLOCKED` 断言」即输出 `US 覆盖阻塞：US-n（x/y PASS，z BLOCKED）`（覆盖部分阻塞如 US-3 双端缺移动端与全阻塞如 US-4）。`writeAcceptanceArtifacts()` 实存于 `:1157`（前一轮审查误判「不存在」，已收回），它与 `reconciliationIssues()`（:1081）共同调用 `reconciliationDocument(table)` 做写入与逐字比对，**三处签名全不改、天然确定性一致、绝不触发 `RECONCILIATION_STALE`**；绝不写盘后外部追加。摘要**不喂给 Code 轴、不增阻断码**；保留 `:123` 截图文件名带运行标签/时间戳以防覆写。

### 模块 5 · 阶段 5 通用浏览器黑匣子诊断（Q9/Q10/Q11 裁决）
- **落点**：`tooling/scripts/qa-browser-helper.mjs`（**~70–80 行**）+ 逐字节同步 `.claude/skills/setup-qa-workflow/templates/qa-browser-helper.mjs` + 三处文档同步。
- **机制**：新增通用薄封装 `withFailureDiagnostics(page, fn)`，按双栈能力探测实现：
  - **Playwright 分支**：挂 `page.on('response'/'console'/'pageerror')` 采集最近 5 条 `HTTP >= 400` 响应与最近 5 条控制台/页面报错；
  - **`ego-browser` 分支（Q9 裁决 · 降为 best-effort、删「确保」宣称）**：现有 `qa-browser-helper.mjs:390-415` 的 `page.cdp` **只有一次性 `Emulation.setDeviceMetricsOverride`、无 Network 事件订阅、拿不到 requestId、`page.snapshot?.()` 未定义**，故不得宣称「确保抓到 4xx/5xx 响应体」。降级链：`page.cdp` 试探 `Network.enable` → 能订阅则采响应体；不能则在 `catch` 里 `page.evaluate` 读标准浏览器 API `performance.getEntriesByType('resource')` 中 `responseStatus >= 400` 的条目（Chromium 原生、纯只读、不劫持 `window.fetch`、不触发 `RESPONSE_INJECTION_IN_SCRIPT`），**保证给出失败 URL/状态码 + DOM 可见交互元素，不保证拿到响应体**；「ego 栈能否抓到 4xx 响应体」列入 §四 dogfood 观察项；
  - **防凭据泄露（堵死后门）**：绝不打印请求/响应头，响应体只截前 250 字；写入 **`_qa/debug/`** 前，对**整段诊断文本（含 URL、响应体、console/pageerror 堆栈）统一执行一次与模块 1 同口径的 `redactSensitiveText()` 原地掩码**（替换为 `[REDACTED]`，只掩码不阻断）。诊断内容含当前 URL/视口、最近 5 条 4xx/5xx、最近 5 条报错、可见交互元素摘要（`role`/`aria-label`/`placeholder`/可见性）+ 失败截图；
  - **`_qa/debug/` 边界（Q10 裁决）**：复用既有约定（`qa-check/acceptance.mjs:399` 与 `qa-workflow-guide.md` 已规定调试截图放 `_qa/debug/`、不参与验收证据与唯一性检查）；该目录不在 `computeQaArtifactsDigest` 三目录内、不在 `createRoundSnapshot` 的 `featureFiles` 内，**不参与任何指纹、快照与对账**，其余 `_qa/` 机器文件仍禁止手改。实施期补 1 条单测断言「写入 `_qa/debug/` 前后 `computeQaArtifactsDigest` 不变」，零生产代码膨胀；
  - **三处文档同步（补齐 G-10 / H-02）**：
    - **仅删除末尾探针子句（绝不整行删除）**：在 `docs/agents/qa-workflow.md`「脚本与截图隔离」条（当前 `:123`）与 `.claude/skills/setup-qa-workflow/templates/qa-workflow.md` 同名条（当前 `:124`，行号会随删改漂移，实施时一律按章节标题定位而非锁行号）中，仅移除「触及模型、Embedding 或计费链路前，先做 1 次最小余额/端点探针」及其连带的「并」字，**完整保留同条前半段的响应注入隔离、截图带运行标签/时间戳禁止覆写**；原句尾部「确认后台 `node -v >= 18` 且关闭短超时」须改写为独立分句（如 `脚本运行前确认后台 node -v >= 18 且关闭短超时`），避免删后残留悬空连词；
    - 在 `docs/agents/qa-workflow.md`、`.claude/skills/setup-qa-workflow/templates/qa-workflow.md`（原 `:38` 段，按章节标题定位不锁旧行号）与 `templates/claude-qa-directive.md` 三处同步写入「单 TC 建议熔断（连续 3 次未推进根因或超 8 分钟即停损，优先于 15 分钟整体时间盒）」与 `storageState` / 刷新令牌轮换通用说明。
- **收益边界声明**：该机制预期可消灭因黑盒盲猜引发的临时探针耗时（对照 `mock-seam-fix-1` 事后归因：浏览器脚本排障约 26 分钟占 Agent 活跃 42%，其中 TC05 约 12 分钟、TC06 约 5 分钟含探针定位），但**不能**缩短工具底层硬限制、产品真 Bug 修复或登录态准备耗时；具体节省幅度无实测依据，须以后续业务实跑为准。

### 模块 6 · 客观车道判据升级与 3 项低成本收尾
- **客观车道判据（纯文档，复用既有 `{CORE_LINKS}`，不新增 `setup-qa-workflow` 参数）**：
  - **快车道**：满足其一且不改公共契约 / 数据模型 / `{CORE_LINKS}` 生产行为：① 文案、样式、纯文档；② **纯测试修复（生产代码 0 改动）**；③ ≤3 文件的单点确定性小修。**Q14 裁决**：**纯测试修复一律豁免阶段 5 浏览器验收**——第一性原理是「生产代码与运行时配置 0 改动时，编译产物逐字节相同，真实浏览器不可能测出新回归」（治本对象即 `mock-seam-fix-1`：只改 2 个 `route.test.ts` 却因文件名带视频/语音白烧 26 分钟）。同步把 `qa-workflow.md:37` 与根 `CLAUDE.md` 已注入的对应段**精确收紧**为「触及 `{CORE_LINKS}` **生产代码或运行时配置**时，阶段 5 不可跳过」（修正措辞宽泛，非放水），并同步 `.claude/skills/setup-qa-workflow/templates/claude-qa-directive.md` 与 `templates/qa-workflow.md` 两处模板（活副本与模板四处口径一致，不能只改其一）。**防钻空子边界**：豁免成立须满足**全部改动文件均命中测试路径**（`*.test.*` / `*.spec.*` / `__tests__/**`）；一旦触及任何生产源码、`package.json`、环境变量或打包配置，**立刻失去豁免、按 `{CORE_LINKS}` 硬跑阶段 5**；
  - **标准车道**：涉及生产行为变更、新功能或局部架构重构，**单会话串行可完成**（无需拆依赖工单图）；
  - **慢车道**：需拆为 **≥3 张有依赖关系的独立工单**（跨多会话推进），或需 `/implement-spec` 并行 2 个子代理，或跨多包公共契约/Schema 协同变更。
- **3 项低成本收尾**：
  1. **活跃/未引用日志统计两份副本抽单源（Q13 裁决 · 订正 G-03 / H-04）**：真实分布为 **两份** `extractReferencedEvidenceLogs()`——`review-package/context-bundle.mjs:1421` 与 `tooling/scripts/eval-review-variants.mjs:1035`；`qa-check/acceptance.mjs` **既无该副本、也未 import `qa-spec-review.mjs`**（只有 `referencedProcessScripts`，:524）。故将纯函数抽至 `qa-spec-review.mjs`（~20 行，零新增模块、不破 6 模块契约测试），仅由上述**两处**改为 import；**`acceptance.mjs` 不新增消费者**。删除 v3.3「三处共同 import / 消除第三份副本」与附 D H-04 的不实措辞；绝不自动搬移文件，保护 `evidenceTree`/`qaArtifactsDigest` 与 `qa-run` 不可覆盖性；
  2. **纯文档 3 条零代码纪律（补齐 G-13 防冻结冲突）**：阶段 6 `本次修` 负向/边界断言补 1 行变异验证，**明文规定「变异验证仅本地临时跑测试确认转红并立即恢复源码，不经 `qa-run` 落盘、不引用变异期间日志；分流表仅引用恢复后的同树绿灯日志并附 1 句变异说明」**，避免产生异树日志触发 `STALE_EVIDENCE` / `SUPERSEDED`；`us-traceability.md` 按 1 个 US 合并 1 行；`advisor` 不可用时在阶段收口记一行 `[NOTE]`（不阻塞不静默）；
  3. 过程脚本 `[TCxx-n]` 标记输出层明示禁止同一断言号承载多视口结果（杜绝两条 `[TC05-4]`）。

---

## 四、发布验收硬门槛与状态纪律

按 `docs/agents/qa-workflow.md:176` 与 `tooling/scripts/__tests__/qa-workflow-contract.test.mjs:1431/:1512`，本批 `v4.1` 改造合并为一个标准车道迭代后，必须满足以下两项硬门槛方可摘除「待发布验收」标注：
1. **契约测试与安装模板全同步**：同步更新 `qa-workflow-contract.test.mjs`（含 6 个 `qa-check/` 子模块、7 个 `review-package/` 子模块、新增 `qa-worktree.mjs` 导出/分发契约，以及 `coreScripts` 清单 `:1510` 补 `qa-worktree.mjs`）、模块 4 改动的 `.claude/skills/code-review/references/verify-axis.md` 活副本与其 `.claude/skills/setup-qa-workflow/templates/code-review/references/verify-axis.md` 逐字节副本（契约测试 `:1577-1584` / `:1632-1638` 两处逐字节比对，只改活副本不改模板必挂）、`.claude/skills/setup-qa-workflow/SKILL.md:46` 与 `.claude/skills/setup-qa-workflow/templates/` 逐字节同步，全量工具单测与 ESLint 0 错误；
2. **干净会话 Dogfood 发布验收**：合入后另开一场全新干净会话执行真实 `/implement` 业务需求，验收断言须覆盖两组、彼此独立以便失败时定位归因：① **工作流基线**（正本 `:176` 原项）——独立上下文审查真实发生、无独立能力时合法暂停；② **v4.1 新增机制**——`MISSING_BUILD_COMMAND` 缺构建命令时 FAIL、`init`/`add` 三态过滤 `.scratch/`、凭据扫描命中 `CREDENTIAL_LEAK_IN_EVIDENCE`、浏览器黑匣子产出 `_qa/debug/` 现场且已脱敏、单 TC 熔断文档生效。Worktree-First 流程本身作为**单独一项验收对象**（`create`/`finish --apply` 的只读预演→二次确认→ff-only 链、`merge-base` 预检、非 ff 零写停下），不与上述两组混跑，避免把未验证的新变量混入 v4.1 归因。未完成前保持「待发布验收」，不得写成完成态。

### 四之一 · 定稿阻断项（三项）与摘帽条件（Q1/Q16/Q17 裁决）

> 本版为**条件性采纳 · 发布待修订版**，两顶帽子分离：**帽 A（方案定稿）已达成**，本方案可作为 `/to-spec` 输入源，读者可直接据其进入标准车道；**帽 B（v4.1 发布定稿）未达成**。以下三项在 v3.3 被漏判或写歪，本版只完成**文档级裁决**；只有其**实现闭合 + Q16 三层验收全过**才摘「待发布验收」、改称「定稿（v4.1）」并回写配套审查文件（§四之二）。**模块 3 dry-run 已按 Q8 降为实施期 fixture 单测，不作定稿阻断**；三项阻断项**不阻塞进入 `/to-spec`**，阻塞的是发布定稿。

| # | 阻断项 | 本版已完成的文档级裁决 | 仍待实现 / 验收的动作 |
| :---: | --- | --- | --- |
| ① | **P0 治理**：`finish` 撞 `git-workflow.md:26-28` | 默认只读预演；`--apply` 只做零冲突 ff-only 链 + `merge-base` 前置预检 + 非 ff 零写停下；不自动 rebase、不造 `--confirm-word`；`create` 不装依赖 | 实现 `qa-worktree.mjs` 的 plan/apply 两段；③ 层收口实演验证二次确认语义与零半成品态 |
| ② | **构建豁免管道**：纯文档项目会被误杀 | `parseBuildExemption(specText)` 单源 + 独立 `buildCommandIssues(...)` 挂 `qa-check.mjs:51`；不改 `specCommandIssues` 签名；只认 `qa-plan.md` 存在 | 实现两个新函数 + 正/负向单测（含豁免命中 `[NOTE]`）；① 层契约测试验证签名未变 |
| ③ | **配套一致性**：两文件状态矛盾 | 定回写规则（见 §四之二）；本版**暂不回写**（保持历史只读原貌） | 帽 B（发布定稿）达成时随定稿一次性回写；`SKILL.md:46` / `coreScripts` / `templates/` 清单同步 |

**摘帽条件（帽 B · 全部满足才摘「待发布验收」、改称「定稿（v4.1）」；帽 A 不受此约束、已可作为 `/to-spec` 输入）**：三项实现闭合 **且** Q16 三层验收全过：
- **① 契约/单测层（毫秒级，作为进入 ②③ 的前置门槛）**：模块 3 三指纹 fixture 单测、`redactSensitiveText` 单测、`_qa/debug/` 不进指纹单测、`MISSING_BUILD_COMMAND` 正/负向单测、`buildCommandIssues` 与 `specCommandIssues` 签名不动的契约测试，全绿；
- **② 干净会话 `/implement` dogfood**：工作流基线 + v4.1 机制两组，ego `performance` API 列为**观察项**（不保证响应体）；
- **③ Worktree-First 收口实演**：**直接复用 ② 那次真实业务 dogfood 跑完后的特性分支**做 `create`/`finish --apply` 验收（无需凭空另造假业务需求），仅在断言清单里把「工作流与审查断言」和「Git create/finish `--apply` 断言」分开列项归因。

### 四之二 · 配套对抗审查回写规则（Q17 裁决 · 本版不执行）

`docs/plans/qa-workflow-v4-analysis-and-optimization-plan.adversarial-review.md` 自身销项表仍为 `17 ⬜ / 2 ❓`，AR-15 写「模板预填」、AR-20/21 标「未确认」，与 v3.3 自称「定稿、已消除硬冲突」矛盾。**回写随帽 B（发布定稿）一次性进行**（本版帽 A 已达成、帽 B 未达成，暂不动配套文件；这与「可作为 `/to-spec` 输入」不冲突），严格只更新三处：
- **状态列**：全部 `⬜` / `❓` → `✅`（合计 `21 ✅ / 0 ⬜ / 0 ❓`），AR-20 / AR-21 `❓ → ✅`；
- **销项记录列**：写日期 + 对应裁决动作（如 AR-15 记「已按 Q7 改为当前特性三态过滤，非模板预填」）；
- **销项进度汇总表**：同步为全 ✅。

**绝不改写**原审查的「一句话结论」「证据」正文与「六、销项操作说明 / 附：本审查的自限说明」——既保留历史对抗审查原貌，又消除两份文档状态矛盾，避免「本文件是只读对抗审查产物 / 未改动任何文件」失真。若之后明确要求现在回写，再严格按上述三列执行。

### 四之三 · 完整改动面清单（Q15/Q17 裁决）

`tooling/scripts/` 生产脚本净增 ~200–250 行之外，实际改动面还包括：
- `.claude/skills/setup-qa-workflow/templates/` 逐字节同步副本（含 `qa-browser-helper.mjs`、`qa-spec-review.mjs`、`qa-check/plan.mjs`、`qa-check/script-scan.mjs`、`qa-check/spec-coverage.mjs`、`review-package/snapshot.mjs`、`review-package/context-bundle.mjs`、`qa-worktree.mjs` 新增模板）；`eval-review-variants.mjs` 仅存在于 `tooling/scripts/`、无分发模板，Q13 抽单源只改其自身 import；
- 模块 4 的 `code-review` 技能文件：`.claude/skills/code-review/references/verify-axis.md` 活副本 + `.claude/skills/setup-qa-workflow/templates/code-review/references/verify-axis.md` 逐字节副本（`setup-qa-workflow/SKILL.md:46` 第 5 步已列为分发项，契约测试 `:1583` / `:1637` 逐字节比对，二者必须同改）；
- `tooling/scripts/__tests__/qa-workflow-contract.test.mjs`（`coreScripts` :1510 补 `qa-worktree.mjs`、6/7 子模块清单、逐字节比对）、`review-package.test.mjs`（三指纹 fixture）与各新函数单测；
- `.claude/skills/setup-qa-workflow/SKILL.md:46` 分发清单；
- 四处口径同步：`docs/agents/qa-workflow.md`、根 `CLAUDE.md` 已注入活副本、`templates/qa-workflow.md`、`templates/claude-qa-directive.md`（Q14 的 `{CORE_LINKS}` 生产代码/运行时配置收紧 + `:123/:124` 探针子句删除 + 单 TC 熔断 + 构建豁免口径）；
- `docs/agents/qa-workflow.md:37` 与 `:44` 边界措辞（后者「沙箱/CI 回退串行」标为 v4.1 新增解释）。

---

## 附 A：7 轮 `@grilling` 拍板决策索引（v3.3 原表，供历史留痕）

| 题号 | 议题 | 最终锁定决策 | 核心依据 |
| :---: | --- | --- | --- |
| **Q1** | 凭据泄露防线落点 | 仅在 `qa-check/script-scan.mjs`（`acceptance` **只扫 `evidence/**/*.log`**，不扫 `.auth/**`/`_qa/**`/PNG），不动 `qa-run.mjs` | `qa-run` 流式写盘不宜引入行缓冲；只扫 `evidence/**/*.log` 避免与 `.auth/state.json` 及 `_qa/debug/` 自相矛盾 |
| **Q2** | `build` 交付命令门禁 | `qa-check plan`（plan-only）默认必含构建命令（剔除测试参数后按 `package.json` scripts 或通用构建器识别），无构建步骤允许正文行 `构建豁免：<理由>` | `plan` 无 `scope.json`；摆脱裸 `\bbuild\b` 误伤且无需新增 `setup` 参数，同步 `qa-spec-review.mjs` 与 `qa-preflight` |
| **并发** | 多会话并发编辑冲突 | 选方案 X：主仓永远干净，**标准/慢车道默认 Worktree-First**（文件系统与构建产物级隔离）+ 共享 DB 测试与阶段 5 轻串行 + 保留受限环境串行降级 + `finish` 默认只读预演、`--apply` 仅零冲突 ff-only 链（**不自动 rebase**，见 §三模块 2.1） | 两会话共用工作树时，先完成方跑全量 ESLint/tsc 会因另一方在途改动无法校验；守住交付命令零豁免且诚实界定隔离边界（本行经 Q2/Q3/Q4 就地订正） |
| **Q3** | `UNKNOWN_SCOPE_PATH` 根治 | `snapshot.mjs` 的 `initReviewBase` 与 `addReviewScopes` 两处均自动过滤 `.scratch/` 并提示，`init` 聚合报源码新建路径 | `.scratch/` 由 `qaArtifactsDigest` 原生托管，本不该进 `scope.json` |
| **Q4** | `code-review` 瑕疵收口 | 砍掉原过度设计的占位回填；落 3 项（`verify-axis` 禁环境 `BLOCKED` 起假绿号并严抓吞错、`qa-spec-review.mjs` 机检 Code 轴无发现须带范围、对账表顶部 1 行 `US 覆盖阻塞` 摘要交人工） | 直击审查原文实锤瑕疵，既防钻牛角尖又不丢人工终审可见性 |
| **Q5** | 阶段 5 浏览器排障降耗 | 移走业务特定探针（正本与模板同删）；`qa-browser-helper.mjs` 新增 ~70–80 行双栈黑匣子（Playwright 事件 + `ego-browser` `page.cdp` 抓响应体，落 `_qa/debug/` 并脱敏 URL）+ 三处文档同步单 TC 熔断 | 100% 业务无关、可移植通用仓，确保 `ego-browser` 栈也能抓到 4xx/5xx 响应体 |
| **Q6** | 收尾项与发布节奏 | 带上 3 项低成本收尾（共享纯函数抽至 `qa-spec-review.mjs`、变异验证不经 `qa-run` 落盘等），合并为 **1 个 `v4.1` 标准车道迭代**（总增量 ~220–240 行）+ 1 次干净会话 dogfood | 避免拆两批把审查与发布验收成本翻倍 |
| **车道** | 快/标准/慢车道判据 | 升级为客观结构判据，复用 `{CORE_LINKS}`（不增安装参数）；**生产代码 0 改动的纯测试修复走快车道并豁免阶段 5** | 避免 `mock-seam-fix-1` 类 2 个测试文件改动被迫走 2 小时标准车道与 26 分钟浏览器验收 |

> **注**：本表为 v3.3 历史留痕，其中「rebase 集成口径」「确保 ego 抓响应体」「~220–240 行」「三处共用」等表述已被本轮 Q1–Q17 覆盖，以 §三、§四正文为准。

---

## 附 B：第一轮对抗审查（AR-01 ~ AR-21）销项汇总（v3.3 原表）

| 编号 | 状态 | 最终处置 |
| :---: | :---: | --- |
| AR-01 | ✅ | 删除重复造轮子的冻结断言比对项（`frozenPlanIssues` 早已存在） |
| AR-02 / AR-20 / AR-21 | ✅ | 源码证实 `core.mjs` 不哈希 `review-report.md`，且经 Q4 直接砍掉占位回填 |
| AR-03 | ✅ | 修正归因，并在 G-08 折中补回 `reconciliation.md` 顶部 1 行人工终审摘要 |
| AR-04 | ✅ | `symbol-index.md` 316 字节确认为预期确定性输出，删除排查项 |
| AR-05 | ✅ | 升级为 Worktree-First + 脏树提示 + 复用 `extractFailedTestsFromLog()`，否掉基线豁免 |
| AR-06 | ✅ | 否掉自动搬移归档，改为经 `qa-spec-review.mjs` 单源共享活跃日志过滤口径 |
| AR-07 | ✅ | 升级为 `qa-check plan` 默认必含构建命令（缺失 FAIL）+ 显式 `构建豁免` |
| AR-08 | ✅ | 彻底移除业务特定端点探针，升级为通用 `qa-browser-helper.mjs` 黑匣子 |
| AR-09 ~ AR-14 | ✅ | 全部口径收紧（封存≠交付授权、去跨量纲百分比、补并行重叠与脚本标记层落点） |
| AR-15 | ✅ | 升级为 `initReviewBase` + `addReviewScopes` 两处自动过滤 `.scratch/` 并聚合报源码缺失 |
| AR-16 | ✅ | 专设第四节锁定契约测试同步、分发清单同步与干净会话 dogfood 硬门槛 |
| AR-17 ~ AR-19 | ✅ | 明确已有禁令机检化、双时间盒优先级、`advisor` `[NOTE]` 与已核实数字防误伤 |

---

## 附 C：第二轮落地前对抗审查（G-01 ~ G-16）逐条销项汇总（v3.3 原表）

| 编号 | 状态 | 原审查核心意见 | 最终修正动作（2026-12-04） |
| :---: | :---: | --- | --- |
| G-01 / G-02 | ✅ | 模块 1 扫 `_qa/**` 与 `.auth/**` 会打死模块 5 `_qa/debug/` 和 `storageState` | 模块 1 扫描面严格收窄为**仅扫 `evidence/**/*.log`**，显式排除 `.auth/**` 与 `_qa/**`；模块 5 写 `_qa/debug/` 前脱敏 URL 敏感参数且不打 headers |
| G-03 | ✅ | `verify-machine-facts.md` 阶段 6 生成，阶段 5 `acceptance` 读不到 | 抽离活跃日志统计纯函数至两处早已共用的 `qa-spec-review.mjs`（零新增子模块，不破契约测试） |
| G-04 | ✅ | `specCommandIssues` 全阶段调用、`qa-preflight` 需同步、快车道不走 `plan` | 明确 `MISSING_BUILD_COMMAND` 仅 `phase === 'plan'` 生效且适用建有 `qa-plan` 的特性；`构建豁免：` 放代码块外正文行并由 `qa-spec-review.mjs` 单源解析；同步三处文档 |
| G-05 | ✅ | 裸 `\bbuild\b` 既过宽又过窄，伤通用仓可移植性 | 先剔除测试运行器参数段，再按 `package.json` build scripts 或常见构建器识别；无构建步骤走 `构建豁免：<理由>` |
| G-06 | ✅ | Worktree 不隔离 DB/Redis/端口，不能宣称「彻底免疫互踩 / 零降级」 | 收窄为「文件系统与构建产物级隔离」；连库测试与阶段 5 串行；保留 `:44` 受限环境串行降级出口 |
| G-07 | ✅ | PR 已合缺 fetch+ff 会致 `branch -d` 失败；rebase 会改 `HEAD` 影响门禁 | 补明 PR 已合先 `fetch + ff-only`；`--apply` **不自动 rebase**，主干领先/非 ff 在零写状态停下交人工（Q4 裁决，原「无冲突纯 rebase 仅重跑交付命令」已删）；ff-only 零改动以双指纹 + 同 tree 绿日志放行、不重跑阶段 6 |
| G-08 | ✅ | 砍掉 OPT-V4.1-3 后 US 承诺与全 BLOCKED 落差无人兜底 | 折中补回：`reconciliation.md` 顶部加 1 行 `US 覆盖阻塞` 摘要交人工终审（不喂 Code 轴、不增阻断码）；`verify-axis.md` 禁起假绿号但须正文/对账表标注 |
| G-09 | ✅ | `ego-browser` 降级路径拿不到 402 响应体，而 helper 已有 `page.cdp` | 明确 `ego-browser` 复用 `page.cdp` 抓 4xx/5xx 响应体（过滤 headers），代码预算调为 ~70–80 行 |
| G-10 | ✅ | 正本 `:123` 与模板（实际 `:124`）均有业务探针；单 TC 熔断需列齐三处文档 | 明确两处同删末尾探针子句（按章节标题定位）；单 TC 熔断明确同步正本、模板、`claude-qa-directive.md` 三处 |
| G-11 | ✅ | `validateReviewReportForSeal` 在 `qa-spec-review.mjs:931` 而非 `seal.mjs`；`code-axis` 为 `:28` | 修正落点、行号与「已有规范下沉机检」定性；明确仅针对 `code` 轴且给出清晰判据 |
| G-12 | ✅ | r10/r11 截图分歧已在 `r2-verify.md` 消解，根因是截图未带标签被覆写 | 删除虚构的同步 Bug，改为重申 `:123` 截图文件名带运行标签/时间戳纪律 |
| G-13 | ✅ | 变异验证若经 `qa-run` 落盘会产生异树日志触发 `STALE_EVIDENCE` | 明确变异验证仅本地临时跑测试并立即恢复源码，不经 `qa-run` 落盘，分流表只引恢复后同树绿灯日志 |
| G-14 | ✅ | `snapshot.mjs` 的 `initReviewBase` 与 `addReviewScopes` 分属两处 | 明确两处同时加 `.scratch/` 自动过滤与提示 |
| G-15 | ✅ | 新增 `qa-worktree.mjs` 未进 `setup-qa-workflow/SKILL.md:46` 分发清单 | 纳入 `templates/`、`SKILL.md:46` 分发清单与契约测试；`构建豁免` 同步 `claude-qa-directive.md` |
| G-16 | ✅ | 软链 `.env.local` 属 Next.js 私货 | 改为可选 `--link-env <relPath>` 或通用探测存在才软链、不存在跳过 |
| G-17 | ✅ | 「9/26 分钟 ~35%」为无出处新造数字 | v3.3 删除该数字，改为引用 retro 的 26 分钟 / 42% 与 TC05 ~12 分钟、TC06 ~5 分钟分段，并声明节省幅度无实测依据 |
| G-18 | ✅ | 过程脚本重复 `[TC05-4]` 标记只能作纯文档约束 | 保留为纯文档约束（`assertionMarkerIssues` 不拦重复 tag），不写成门禁 |
| G-19 | ✅ | `verify-axis.md` 引用行号实为 `:14` / `:24`，非 `:19` / `:33` | v3.3 订正 §二第 1 条行号；附 C G-11 不再声称「已订正全部行号」 |
| G-20 | ✅ | dogfood 只验两项且混用未验证的 Worktree-First 流程 | v3.3 补 5 项 v4.1 机制断言，并把 Worktree-First 单列为独立验收对象 |

> **实施细节提示**：G-17 / G-19 / G-20 已于 v3.3 订正完毕（见上表），属文本口径项、不阻塞落地。落地实施时仍需逐项核对三处**执行细节**：按 `:96` 的章节标题定位（模板探针子句当前 `:124`）、`node -v` 改写为独立分句、dogfood 验收断言补齐并单列 Worktree-First 变量。这些是执行核对项，非未修复的方案缺陷。
> **本轮订正**：G-06 的「保留 `:44` 受限环境串行降级出口」应标注为 **v4.1 新增解释**（`:44` 原文只有「Worktree 不隔离 DB/Redis/端口/上游额度或测试账号，高耦合任务回退串行」）；G-07 的「rebase 集成口径」按 Q4 裁决删除；G-04 的「`qa-preflight` 需同步」按 Q5 裁决删除（preflight 不查 build）；G-11 的 `validateReviewReportForSeal` 实际在 `:916`，v3.3 写 `:931` 亦已在本版订正。

---

## 附 D：第三轮回归审查（H-01 ~ H-05）逐条销项汇总（v3.3 原表）

| 编号 | 状态 | 回归审查核心意见 | 最终修正动作（2026-12-04） |
| :---: | :---: | --- | --- |
| H-01 | ✅ | 「全 BLOCKED」条件漏掉 US-3（2/4 PASS + 2/4 BLOCKED 移动端全阻塞） | 条件改为「任一 US 含 `>= 1` 条 `BLOCKED` 即输出 `US-n（x/y PASS，z BLOCKED）`」 |
| H-02 | ✅ | 正本 `:123` 同行含 4 件事，整行删除会连带删掉截图命名与响应注入纪律；模板探针子句实际在 `:124` 而非 `:122`；删探针会留下悬空「并」 | 改为仅删末尾探针子句（按章节标题定位，模板当前 `:124`），完整保留前半段 3 条纪律；把 `node -v` 改写为独立分句消除悬空连词 |
| H-03 | ✅ | 排除 `_qa/debug/**` 且只脱敏 URL 会使响应体与堆栈成为凭据后门 | 写 `_qa/debug/` 前对整段诊断文本（URL + 响应体 + 堆栈）执行同口径凭据正则原地掩码（`[REDACTED]`，不阻断） |
| H-04 | ✅ | `eval-review-variants.mjs:1035` 还有第三份 `extractReferencedEvidenceLogs()` 副本 | 同步改为三处（`acceptance.mjs`、`context-bundle.mjs`、`eval-review-variants.mjs`）统一从 `qa-spec-review.mjs` import |
| H-05 | ✅ | 写盘后外部追加 `reconciliation.md` 会触发 `RECONCILIATION_STALE` | 明确将 US 阻塞摘要内置进 `reconciliationTable()` / `writeAcceptanceArtifacts()` 同一次确定性计算输出 |

> **本轮订正（Q12 / Q13 裁决）**：H-04 的「三处共同 import / 第三份副本」不成立，真实为 `context-bundle.mjs:1421` 与 `eval-review-variants.mjs:1035` **两份**副本抽单源，`acceptance.mjs` 不新增消费者；H-05 的落点应为 `reconciliationDocument(table)`（:1069）头部，`writeAcceptanceArtifacts()` 实存 :1157（前一轮审查误判「不存在」，已收回），三处签名全不改。

---

## 附 E：v3.3 → 待修订版变更索引（本轮 `/grilling` Q1–Q17 裁决留痕）

| # | 决策 | v3.3 原表述 | 本版裁决 |
| :---: | --- | --- | --- |
| Q1 | 文档状态 | 「定稿（v3.3）、已消除硬冲突、已具备 v4.1 发布资格」 | **回退「条件性采纳 · 发布待修订版」并双帽分离**：帽 A 方案定稿已达成、可作 `/to-spec` 输入；帽 B 发布定稿未达成，保持「待发布验收」、不回写配套、不构成交付授权 |
| Q2/Q3 | 并发默认与影响层 | 单列「主矛盾/消除 TOCTOU」 | 保留标准/慢车道默认 Worktree-First；治本依据明确为「两会话共用树致全量 ESLint/tsc 无法校验」；边界照 G-06 |
| Q1(组2) | `finish` 自动 merge/rebase/branch -d | 默认全自动 | 默认只读预演；`--apply` + 对话二次确认；`merge-base --is-ancestor` 前置、非 ff 零写停下；不自动 rebase、不造确认词 |
| Q3 | `create` 装依赖 | 「离线安装依赖」 | 从 create 拿掉，交既有流程 |
| Q4 | rebase 后集成复验 | 「无冲突仅重跑交付命令 / 有冲突回阶段 5–7」 | 整段删除；ff-only 零改动，以双指纹 + 同 tree 绿日志放行，不重跑 |
| Q5 | 构建豁免 | 「qa-spec-review 单源、供 plan 与 qa-preflight 共用」 | 新增 `parseBuildExemption` + 独立 `buildCommandIssues` 挂 `qa-check.mjs:51`；不改 `specCommandIssues` 签名；删 preflight 共用 |
| Q6 | 门禁范围 | 「建有 qa-plan 的标准/慢车道及核心小改」 | 只认「`qa-plan.md` 存在」单开关，不解析车道标签 |
| Q7 | `.scratch/` 过滤 | 「收到 .scratch/ 路径均自动过滤」 | 三态：当前特性过滤+提示 / 其他特性报错拒绝 / 空白名单报清晰中文错误 |
| Q8 | dry-run | （审查提为定稿阻断） | 降为实施期 `review-package.test.mjs` 隔离 fixture 三指纹单测，不污染真实产物、不作定稿阻断 |
| Q9 | ego 网络采集 | 「复用 page.cdp 确保抓 4xx/5xx 响应体」 | 降 best-effort；补 `performance.getEntriesByType('resource')` 只读兜底；删「确保」；dogfood 观察项 |
| Q10 | `_qa/debug/` | 「不进 qaArtifactsDigest」 | 复用既有约定、补 1 条不变单测、零生产代码膨胀 |
| Q11 | 凭据正则 | 「常量单源」 | 常量 + `redactSensitiveText()` 一起单源；`./` 与 `../` 相对路径订正；模板逐字节同步 |
| Q12 | US 摘要落点 | `reconciliationTable()` / `writeAcceptanceArtifacts()` | `reconciliationDocument(table)` 头部；行对象加 `covers`；三处签名不改 |
| Q13 | 活跃日志 | 「三处共同 import / 消除第三份副本」 | 两份副本抽单源，`acceptance` 不新增消费者；H-04 订正 |
| Q14 | 快车道豁免 | 「触及 {CORE_LINKS} 生产代码的小修仍补阶段 5」 | **纯测试修复一律豁免**；`qa-workflow.md:37` + 根 CLAUDE.md + 两模板收紧为「生产代码或运行时配置」；全部改动命中测试路径才成立 |
| Q15 | 行数 | 「~220–240 行」 | 「`tooling/scripts/` 净增预计 ~200–250 行，不含模板/单测/文档，作预算不作硬门禁」；§四之三列完整改动面 |
| Q16 | dogfood | 两组 + Worktree 单列 | 三层分开（① 单测为前置 → ② 干净会话 → ③ 复用 ② 特性分支的 `--apply` 收口实演），归因分离 |
| Q17 | 配套一致性 | 主方案自称定稿、配套仍 17⬜/2❓ | 回写规则入主方案、本版暂不回写；摘帽时只改状态/销项记录/汇总三列，保留结论与证据正文 |
| 事实 | 多处引用 | `initReviewBase:183`、`writeAcceptanceArtifacts() 不存在`、`templates/` 简写、`verify-axis:14` 收窄、G-06「保留 :44」 | 订正为 `:168`、实存 `:1157`、`.claude/skills/setup-qa-workflow/templates/` 全前缀、「及具体核对结果」保留、G-06 标 v4.1 新增解释 |

---

## 附 F：Worktree-First 双指纹接缝补记（2026-12-05 实施补记 · 帽 B 状态不变）

> **状态纪律**：本节仅为实施补记，**不改变** §四「待发布验收」与帽 B 结论；§四之二规定的配套 `adversarial-review.md` 回写仍按「摘帽时一次性进行」执行，本轮**不回写**（该文件仍为 24 行 ⬜/❓）。Q16 三层验收（干净会话 dogfood、Worktree 收口实演）**尚未执行**，本补记不构成交付授权、不改称「定稿（v4.1）」。

独立审查复核发现：模块 2.1 的 `finish --apply` 双指纹放行虽已落地，但与 `qa-run.mjs` 真实日志格式、口径与 `.gitignore` 边界存在 4 处未闭合接缝，单测曾因手工夹具掩盖（夹具把两种口径字段都填成同一个常量）。本轮已逐项修复并补端到端断言：

| # | 残留接缝 | 修复动作 | 证据 |
| :---: | --- | --- | --- |
| ① | `readReuseFingerprints` 用 `review-package.json.treeDigest`（`computeTreeDigest`，含非契约文档）冒充行为证据树，去比 qa-run 日志 `# tree:`（`computeEvidenceTreeDigest`，排除 `isNonContractDoc`）；含 `README.md`/`GLOSSARY.md` 等 scope 时二者**条件性不等**，`reuse` 恒 false | 当前 `evidenceTree` 改从 `_qa/spec-review-checklist.json`（acceptance 落盘、`computeEvidenceTreeDigest` 口径）读取；`qaArtifactsDigest` 仍取 `review-package.json`，与日志同源 | `qa-worktree.mjs` `readReuseFingerprints`；`spec-coverage.mjs` `writeAcceptanceArtifacts` |
| ② | 真实 qa-run 日志不写 `# qa-artifacts:`，旧实现从当前 `snapshotManifest` 反查历史 `qaArtifactsDigest`，与当前值同源 → **恒等自证**、缺历史维度 | `qa-run.mjs` 在日志头 `# tree:` 后正式补 `# qa-artifacts: ${computeQaArtifactsDigest(feature)}`（活脚本 + `templates/qa-run.mjs` 逐字节同步）；`readReuseFingerprints` 要求 exit-0 日志**同时**含两字段，缺任一即安全不放行；删除 `snapshotManifest` fallback | `qa-run.mjs` 日志头；`qa-worktree.mjs` `readReuseFingerprints` |
| ③ | 方案 §三 2.1 / 附 C G-07 要求「PR 已合后主仓 `git fetch` + `git merge --ff-only origin/<主干>`」，原实现只有 `rev-parse --verify refs/remotes/origin/<main>`，无 `fetch` → 远端 ref 可能过期 | fetch 放在**只读预检通过之后**（预演与预检失败时连 `refs/remotes` 都不动），且仅 `--apply && 未本地合入 && 远端已配置` 时执行**全量 `git fetch origin`**（不按当前检出分支名取 ref，避免 `master_newjob`/`master` 异名误杀），fetch 后重算预检定 `mergeTarget`；远端主干 ref 优先经 `origin/HEAD` 解析；fetch 失败返回 `code:1` | `qa-worktree.mjs` `finishWorktree` / `finishPreflight`；契约测试 `V4.1-TC03-8`（本地 bare origin，不依赖网络）、`V4.1-TC03-10`（异名主干 + PR 已合用 `origin/master` ff） |
| ④ | `.scratch/` 在 `.gitignore`，`git status --porcelain --untracked-files=all` 看不见 ignored 文件；`git worktree remove`（不带 `--force`）会**静默删除**其他特性 `.scratch/<other>/` 产物（真机实证），按 feature 收窄对 ignored 文件空转 | `finishPreflight` 新增 `foreignScratch`：直接 `readdirSync` 扫 `.scratch/` 下「目录名 !== 当前 feature」的目录项，纳入 `ok`/`branchDeletable` 并在预演与失败原因中点明「ignored、git status 不可见、remove 会静默删除」；预检拒绝即零写停下 | `qa-worktree.mjs` `foreignScratchDirs` / `finishPreflight` / `printPlan`；契约测试 `V4.1-TC03-9` |

**测试与验证**：
- 契约测试 `V4.1-TC03-5` 重写为**真调 `qa-run.mjs`** 的端到端回归（不再手造日志）：fixture 同时含 `src/app.js` + `README.md`，先断言 `computeTreeDigest !== computeEvidenceTreeDigest`（可证伪），再断言日志 `# tree:` == checklist.evidenceTree、`# qa-artifacts:` == 当前 `qaArtifactsDigest`，覆盖「真态放行 / 篡改 `# tree:` 不放行 / 删除 `# qa-artifacts:` 不放行（旧恒等自证已废）」三态。
- 新增 `V4.1-TC03-8`（fetch 与零写预演）、`V4.1-TC03-9`（ignored 产物零写保住）、`V4.1-TC03-10`（远端异名主干不误杀 + PR 已合用 `origin/master` ff）三条回归。
- 全量工具单测 **608/608 通过**；改动脚本 ESLint 0 错误；`git diff --check` 无空白错误；`qa-run.mjs` / `qa-worktree.mjs` 活脚本与安装模板逐字节一致；`parseRunLog` 对新头字段兼容（`complete: true`）、凭据扫描不误判 64 位 hex digest。
- **如实标注**：全量 `pnpm lint` 仍有 2 个范围外预存错误（`packages/db/src/rag/faq-store.ts:73` 的 `no-useless-escape`、`packages/shared/src/rag-chunk-metadata.ts:88` 的 `no-irregular-whitespace`），两文件本轮无改动，未顺手修（避免丢掉 Q14 纯测试豁免、把阶段 5 拖入本任务）。§四「全量 ESLint 0 错误」严格口径仍待人工单独处置。

**待人工处置（非本轮补记范围）**：P1-3 的「整行脱敏是否有意改写冻结断言原文」属设计取向分歧（`qa-check.test.mjs` TC01-6 已锁死断言列也脱敏），正则与 Markdown 格式缺陷已修，是否接受原文被 `[REDACTED]` 改写需人工裁决；裸 `make` 构建识别仍偏宽（`make lint/clean` 会被误放行，`make test` 已专杀）；§四 dogfood 与 Worktree 收口实演、配套文件回写均未执行，**帽 B 保持「待发布验收」**。
