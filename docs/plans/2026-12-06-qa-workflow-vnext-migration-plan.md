# QA 工作流 vNext 分阶段迁移实施清单

* **关联 ADR**：`docs/adr/0075-qa-workflow-vnext-four-primitives-architecture.md`
* **确认取舍**：`1-B`（自动探测宿主 `typescript` AST + 轻量降级）、`2-A`（`spec.md` 手写 MD + 全量 QA 状态 JSON SOT 单向渲染）、`3-A`（删除 30 个模板镜像、Schema 5 破坏式单源升级）、`4-B`（严守阶段 5→6 冻结屏障）
* **迁移原则**：按原语垂直切片分 6 个 Phase 串行推进；每个 Phase 独立可测、先红后绿、不保留旧新双轨回退开关；历史 `.scratch/` 目录只读归档不迁移。

---

## 目标模块拓扑（18 模块 / 13,123 LOC → 6 模块 / ≤5,500 LOC）

```text
tooling/scripts/qa-vnext/
├── cli.mjs           # 薄 CLI 入口（init/add/plan/run/accept/collect/seal/triage/review/worktree）
├── git-snapshot.mjs  # 原语 1：临时 GIT_INDEX_FILE + git write-tree + git diff-tree -M -U8 + 双 OID
├── qa-state.mjs      # 原语 2：qa-plan.json / review/*.json / triage.json 校验器 + 单向 MD 渲染器
├── ts-ast-lint.mjs   # 原语 3：自动探测宿主 TS 5.x AST 静态预检（认证绕过/响应注入/弱断言/孤立导出）+ 非 TS 降级
├── verify-dag.mjs    # 原语 4：(argv, codeTreeOid) 内容寻址缓存 + 并发只读检查 + qa-run 日志落盘
└── review-engine.mjs # 正交双轴编排（challenge/nonce、requiredAxes、冻结屏障、受控单次续传、code-packet/slices）
```

保留独立辅助：`tooling/scripts/qa-browser-helper.mjs`（浏览器 `VisualTarget` 与 `withAnonymousContext()`）、`tooling/scripts/qa-worktree.mjs`（Worktree 治理，接入双 OID 口径）、`tooling/scripts/dev-port.mjs`。

---

## Phase 0：单源分发解耦与基线锁定（决策 `3-A` 前置）

**目标**：先切断 30,951 行模板镜像税，避免后续每个 Phase 改两份文件。

- [ ] **0.1** 审盘 `.claude/skills/setup-qa-workflow/SKILL.md` 与契约测试 `qa-workflow-contract.test.mjs` 中的模板逐字节比对用例，明确改为「单源安装器直接从 `tooling/scripts/qa-vnext/` 读取（模板目录仅保留项目无关的占位文档如 `qa-workflow.md`）」。
- [ ] **0.2** 新建 `tooling/scripts/qa-vnext/` 目录与 `package.json` 快捷入口（`node tooling/scripts/qa-vnext/cli.mjs`）。
- [ ] **0.3** 暂缓物理删除旧 `.claude/skills/setup-qa-workflow/templates/*.mjs` 直到 Phase 4 切换完成，但从 Phase 0 起**冻结旧模板不再同步改动**，避免过渡期双倍工作量。
- [ ] **Phase 0 门禁**：既有 608 项旧工具单测保持全绿，新 `qa-vnext` 测试套件启动。

---

## Phase 1：落地原语 1 `git-snapshot.mjs`（替代目录拷贝与 5 重指纹）

**目标**：用 40 字节 `treeOid` 与单次 `git diff-tree` 取代 `snapshot.mjs` 目录拷贝与多处指纹同步。

- [ ] **1.1** 实现 `captureTreeOid(repoRoot, filePaths)`：使用 `os.tmpdir()` 下的独立临时 `GIT_INDEX_FILE`，通过 `git hash-object -w --stdin-paths` + `git update-index --index-info` + `git write-tree` 返回 40 字节 OID，并在 `finally` 中删除临时索引文件。
- [ ] **1.2** 实现双 OID 计算：`computeCodeTreeOid(root, scopes)`（排除 `isNonContractDoc`）与 `computeQaTreeOid(featureDir)`（`qa-plan.json` 剔除 `deliveries` 后 + `scripts/` + `screenshots/`）。
- [ ] **1.3** 实现 `diffTreeOids(root, leftOid, rightOid)`：单次 `git diff-tree -p -r -M -U8`，并解析变更文件列表与原生 Rename 列表。
- [ ] **1.4** 实现 `init` / `add` 基线状态写入 `_qa/scope.json`（仅存 `baseCommit`、`baseTreeOid`、`scopes`、`dirtyAtInit`，不再复制 `prechange/files/`）。
- [ ] **1.5** 回归测试覆盖：
  - 主仓 `.git/index` 前后 `git status --porcelain=v1` 与 `git diff --cached` 严格逐字节一致；
  - 含 50 个文件（含二进制/符号链接/敏感 `.env` 跳过）的快照耗时 `<100 ms`，`.scratch/` 增量占用 `<10 KB`；
  - 18 对 Rename 迁移文件正确折叠且 diff 完整。

---

## Phase 2：落地原语 2 `qa-state.mjs`（决策 `2-A`：JSON SOT + 单向 MD 渲染）

**目标**：消灭 2,300+ LOC 双向 Markdown 正则解析，将 `seal` 格式失败率压至 0%。

- [ ] **2.1** 定义 Schema 5 的三份核心 JSON 契约与 ~80 行零依赖声明式校验器：
  - `qa-plan.json`：`schemaVersion: 5`、`kind`（`feature`/`fix`）、`cases[]`（含冻结断言与 `plannedChanges[]`）、`executions[]`（TC 执行状态、绑定、日志路径、截图路径）、`deliveries[]`（交付命令与日志路径）；
  - `review/r<n>-{code,verify}.json`：`round`、`axis`、`checkedScope[]`、`findings[]`（`id`/`category`/`location:{kind,path,line?}`/`invariant`/`evidence`）、`rereviews[]`（`id`/`status`/`note`）、`coverage[]`（仅 `verify` 轴：`ids`/`verdict`/`citation`/`summary`/`changeReview`/`linkedFindingId?`）、`optionalSuggestions[]`；
  - `triage.json`：结构化分流数组（`id`/`axis`/`foundRound`/`tier`/`status`/`reviewRound`/`evidenceOrReason`/`relocation?`）与 `axisDivergences[]`。
- [ ] **2.2** 实现单向只读 Markdown 渲染器：`renderQaPlanMd()`、`renderReviewMd()`、`renderTriageReportMd()`，顶部统一输出只读声明，确保人类终审阅读体验不低于 Schema 4。
- [ ] **2.3** 实现极简写入 CLI 子命令（Agent 与人工共用，禁止手改 JSON 破坏格式）：
  - `qa plan init / record / verify`
  - `qa review seal --axis <code|verify> --round r<n> --nonce <uuid> --file review/r<n>-<axis>.json`（校验通过后自动渲染 `.md` 并生成 `.source.json`）
  - `qa triage scaffold / decide <id> --tier ... --status ... --reason ...`
- [ ] **2.4** 迁移 `spec.md` 的 `## 交付命令` 解析器（唯一保留的轻量 Markdown 读操作，仅读单个围栏代码块 + 代码块外 `构建豁免：` 行）。
- [ ] **2.5** 回归测试覆盖：
  - 6 项历史对抗边界（加粗、括号内中文分号、未转义 `|`、正文提 `[C1]`、嵌套括号、`r2` 无新发现）100% PASS；
  - 编号碰撞、非法枚举、漏复核、未核实无关联 `V<n>`、`:1` 敷衍定位 100% 拦截。

---

## Phase 3：落地原语 3 `ts-ast-lint.mjs` 并退役 ADR-0068 Track B（决策 `1-B`）

**目标**：删除 0% 真实继承率的 Track B 闭包代码，用自动探测宿主 `typescript` AST 替代手写词法并左移 `B1-V1`/`B1-C3`。

- [ ] **3.1** 实现宿主 `typescript` 自动探测封装 `loadHostTypeScript(repoRoot)`：成功加载时走 `ts.createSourceFile`；未安装时返回 `null` 并走 ~50 行文件级基础降级器（仅做凭据泄露、非零退出、文件存在性扫描）。
- [ ] **3.2** 基于 `ts.createSourceFile` 实现统一静态检查器（取代 `qa-preflight.mjs` + `qa-check/script-scan.mjs` 的 JS/TS 词法部分）：
  - **ERROR 级（阻断 `collect`）**：过程脚本认证绕过（Cookie/存储键/数据库驱动导入/密码与登录接口）、恒真伪断言（`check(true)`/`expect(true).toBe(true)`）、条件跳过无失败分支、`spec.md` 与 `qa-plan.json` 交付命令不一致；
  - **WARN 级（左移高信号提示）**：**弱断言检测**（`it()`/`test()` 内仅含 `toBeDefined`/`toBeTruthy`/`Array.isArray` 而 `strongExpects === 0`，直接覆盖 `B1-V1`）、**孤立新增导出检测**（新增 `export function/const` 在变更范围及全仓零引用，覆盖 `B1-C3`）、响应注入标注、非设计令牌硬编码色值与 `<44px` 触控目标。
- [ ] **3.3** 在 `review-engine.mjs` 中仅保留 `reviewUnits` 的 **Track A（三哈希精确继承）**，彻底移除 `analyzeStaticImportClosure` 与 `closureInvalidationReasons`。
- [ ] **3.4** 回归测试覆盖：
  - `eval-blind-mutations.mjs` 的 `B1-V1` 100% 静态检出、原版真断言 0 误报；
  - 模拟无 `typescript` 的临时非 TS 仓库，确认降级路径 0 异常且基础凭据/退出码门禁生效；
  - Track A 误继承率 0.0%。

---

## Phase 4：落地原语 4 `verify-dag.mjs` 与 `review-engine.mjs`（决策 `4-B`）

**目标**：消除 25%–80% 重复命令税，严守阶段 5 → 阶段 6 串行冻结屏障。

- [ ] **4.1** 实现 `verify-dag.mjs`（升级 `qa-run.mjs`）：
  - 每次运行绑定 `codeTreeOid` 与 `qaTreeOid` 写入日志头；
  - 维护 `.scratch/<feature>/_qa/run-cache.json`，对相同 `(normalizedArgv, codeTreeOid)` 且历史 `exit === 0` 的只读命令默认秒级命中缓存（支持 `--no-cache` 强制重跑）；
  - 新增 `qa run-batch` 并发调度器，对阶段 3B 基线与阶段 7 交付命令中的独立无副作用任务（`typecheck` || `lint` || `unit_test`）使用 `Promise.all` 并发运行，有副作用任务（`build`、浏览器脚本）自动串行排队。
- [ ] **4.2** 整合 `review-engine.mjs`：
  - 接入 `git-snapshot` 的双 OID 冻结屏障（`check-ready`、`liveDriftDetected` → `SUPERSEDED`）；
  - 保留 `Code-only Diff` 物理剔除测试、`verify-machine-facts` 活跃日志摘要、`requiredAxes` 单轴增量路由、`r2` 自动上限 + `--human-approval`、`WAITING_HUMAN` 停手白名单与受控单次 `record-resume`；
  - **严守阶段 5→6 串行门禁**：`collect` 强制校验最新同 `codeTreeOid` 的 `acceptance` 结果为 PASS（或仅含合法 `ASSERTION_BLOCKED`），禁止未过阶段 5 提前派发 `Code` 轴。
- [ ] **4.3** 对齐 `qa-worktree.mjs` 的 `finish --apply` 复用双 OID 口径（彻底消除 `treeDigest` vs `evidenceTree` 分叉）。

---

## Phase 5：技能与文档收口、旧代码物理清理与干净会话 Dogfood

**目标**：完成破坏式切换、清理遗留债，并用独立干净会话实证验收。

- [ ] **5.1** 更新技能指令与正本规范：
  - `.claude/skills/code-review/{SKILL.md,references/*.md}`：子代理输出改为 `review/r<n>-{code,verify}.json` 并调用 `qa review seal`；
  - `.claude/skills/{qa-test-planner,implement,implement-spec,to-spec}/SKILL.md`：规划与执行写入改为 `qa-plan.json` 与 `qa run-batch`；
  - `docs/agents/qa-workflow.md` 升级至 `QA Schema: 5`。
- [ ] **5.2** 物理删除旧代码与双份模板镜像：
  - 删除旧 `tooling/scripts/qa-check/`（6 子模块）、`tooling/scripts/review-package/`（7 子模块）、`qa-spec-review.mjs`、`qa-preflight.mjs`、`qa-run.mjs`（或保留 15 行 deprecation shim 指向 `qa-vnext/cli.mjs` 过渡 1 个迭代后删除）；
  - 删除 `.claude/skills/setup-qa-workflow/templates/` 下 30 个 `.mjs` 镜像脚本，改由安装器直接打包复制 `tooling/scripts/qa-vnext/`；
  - 删除 `qa-review-unit-inheritance.test.mjs` 中的 Track B 过时用例，重写全套契约测试锁定 `LOC ≤ 5,500` 与 `regex < 165`。
- [ ] **5.3** **干净会话双对照 Dogfood 发布验收**（新开独立顶级会话，不使用本规划会话自证）：
  - **对照 A（效率轨）**：选取一个 10–20 文件的真实业务需求完整跑通标准车道，验证端到端活跃耗时较 v4 压降 **≥35%**、`seal` 一次通过率 **≥95%**、同树重复命令税 **≤5%**、快照体积 **<50 KB**；
  - **对照 B（质量防线轨）**：用 `eval-blind-mutations.mjs` 跑 6 处盲注，验证静态预检 + 独立双轴总检出 **6/6（100%）**、`B1-V1` 在阶段 4 静态预检即提前告警、误继承率 **0.0%**、`.git/index` 零污染。
- [ ] **5.4** 验收全部通过后，将 `docs/adr/0075-qa-workflow-vnext-four-primitives-architecture.md` 状态由「拟议」更新为「已采纳」，并回填 Dogfood 实测数据。
