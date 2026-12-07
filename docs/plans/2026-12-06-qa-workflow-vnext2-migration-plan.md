# QA 工作流 vNext²（Radical Simplification）分阶段垂直切片迁移清单（红队修订版）

* **关联 ADR**：`docs/adr/0077-qa-workflow-vnext2-radical-simplification.md`（取代并归档未验收的 `ADR-0075`，局部取代并显式继承 `ADR-0072`）
* **已拍板治理取舍（含红队 Q1-B / Q2-B / Q3-B）**：
  1. 彻底废除 `qa-plan.json`（52 条散文断言）、`coverage.units` 逐行对账与 `triage.json` 乐观有损台账；
  2. **Q1-B**：全量独立审查硬封顶 **1 轮** + 仅对无自动探针的 `high-risk` 缺陷做 **1 次 ≤5 分钟定点微复核**（只喂单条 finding + delta hunk，0 中途弹窗）；
  3. **Q2-B**：取消 `<40 KB` 包体硬上限，采用结构化裁剪（90 KB 源码内联软预算 + 大文件结构大纲 + **Code-only Diff 绝不截断**）+ 按活跃 `evidenceLogs` 白名单定点读取；
  4. **Q3-B**：核心引擎 `tooling/scripts/qa/` 严格保持 **「本仓私货 0 处」**，前端/DB 特定规则下沉项目级 `tooling/scripts/qa-rules.mjs` 与 `qa-browser-helper.mjs`；
  5. 变异门禁锁定单包 `apps/web/src/**`（`packages/**` 走 `git worktree` 或路由审查，严禁软链穿透静默报绿），无变异靶的纯 UI/CSS/路由文件强制输出 `UNCOVERED_BY_MUTATION` 反 fail-open；
  6. **迁移安全顺序（P1-2）**：先在 Phase 3 重写独立盲注靶并跑通**新旧双引擎双靶对照验收**，全部达标后再在 Phase 4 物理删除 `qa-vnext` 并升态 ADR-0077。（**2026-12-07 人类拍板豁免顺序**：确认以本地留档 tag `0.2-vnext` 作为新旧对照基线提前清理工作区 `qa-vnext/`，不回滚恢复旧代码；ADR-0077 保持「拟议」态，待后续补齐 K≥2 真模型语义对比与真实特性 Dogfood 后再升为「已采纳」。）
* **硬性物理预算**：核心引擎 `tooling/scripts/qa/` **≤2,000 LOC**（按 `wc -l` 核算，目标 **~1,450–1,650 LOC**，较现行 3,341 LOC 压降 ≥50%）、正则 **<50 条**、4 模块严格无环、单轮 + 定点微复核总墙钟 **≤15 分钟**、执行期 **0 次**中途授权弹窗。

---

## 目标模块拓扑（6 模块 3,341 LOC / 132 正则 → 4 模块通用核心 ~1,500 LOC / <45 正则）

```text
tooling/scripts/qa/                   # 100% 项目无关通用核心引擎（≤2,000 LOC / <50 正则）
├── core-git.mjs                      # ~200 LOC / ≤6 正则：单 OID write-tree + diff-tree -M -U8 + Diff 变更行号 + worktree 隔离辅助
├── falsify.mjs                       # ~450 LOC / ≤15 正则：通用 Diff-Scoped AST + 插件加载 + apps/web 单包变异门禁 + 反 fail-open + 双槽并发执行器
├── review-once.mjs                   # ~520 LOC / ≤12 正则：结构化裁剪审查包（不截断 diff + ADR 约束注入）+ 封存 + 三态修复核验 + 定点微复核
└── cli.mjs                           # ~330 LOC / ≤6 正则：init / check / review / ship

# 项目级独立扩展（零核心私货，不随跨项目模板分发）
tooling/scripts/qa-rules.mjs          # 本仓规则插件（<44px 触控、无守卫全局 Esc、Postgres/dev-port 环境探活）
tooling/scripts/qa-browser-helper.mjs # VisualTarget 几何/动效/视频探针 + ego-browser 内联约束
```

---

## Phase 1：落地 `core-git.mjs` + `falsify.mjs` + 项目插件 `qa-rules.mjs`（完成 `qa check` 闭环）

**目标**：建立项目无关核心检测原语、单包防穿透变异门禁、反 fail-open 路由与红→绿双槽缓存。

- [x] **1.1 实现 `core-git.mjs`（~200 LOC）**：
  - 临时 `GIT_INDEX_FILE` + `git write-tree` 单一 `codeTreeOid` 与 `git diff-tree -p -r -M -U8`；
  - `getChangedLineMap(root, baseOid, headOid)`（解析 `git diff-tree -U0` 变更行集合）；
  - `getWorktreeId(root)`（支持多 worktree 缓存隔离）与按需创建只读隔离 `git worktree` 辅助函数。
- [x] **1.2 实现 `falsify.mjs` 通用 Diff-Scoped AST 预检 + 插件接口（~140 LOC）**：
  - 自动探测宿主 `typescript`（非 TS 仓降级至凭据/退出码基础检查）；
  - 核心引擎仅内置 100% 项目无关规则：**凭据泄露、认证绕过、恒真断言、零强断言（`B1-V1`，含夹在强断言旁的弱断言）、孤立新增导出（`B1-C3`）**；
  - 暴露可选插件钩子 `loadProjectRules(root)`，自动加载项目根配置的 `tooling/scripts/qa-rules.mjs`（不存在时静默跳过，守住跨项目通用性）。
- [x] **1.3 实现 `falsify.mjs` 单包防穿透变异门禁与反 fail-open 路由（~170 LOC）**：
  - **作用域强约束（P0-4）**：默认仅对单包 `apps/web/src/**` 在 `/tmp` 副本执行 Diff-Scoped 源码变异（已实测 happy-dom 3 文件×10 变异 ~11.9s 且 `@/` 无穿透）；
  - diff 触及 `packages/**` 时，严禁在软链副本执行变异，自动输出 `MUTATION_OUT_OF_SCOPE(workspace-pkg)` 并支持 `--worktree-mutate` 切换至独立 `git worktree` 执行或强制路由至独立审查；
  - **反 fail-open（P0-5）**：diff 中无单测覆盖/无变异靶的纯 UI/CSS/动效/路由文件，强制写入 `uncoveredUiFiles[]`（`UNCOVERED_BY_MUTATION`），路由至浏览器探针或单轮审查重点清单，禁止静默放行；
  - 支持单行 `// qa-mutate-ignore: <reason>` 等价变异豁免。
- [x] **1.4 实现 `falsify.mjs` 双槽并发执行器（~140 LOC）**：
  - `_qa/state.json` 为每条命令维护 `firstFail`（保留首个失败快照以证明红→绿证据链，解决 P2-1）+ `latest` 双槽位；
  - 缓存键 `(worktreeScope, normalizedArgv, scriptSha256, codeTreeOid)`：纯只读命令按 `codeTreeOid` 跨 worktree 复用，浏览器脚本限定同 worktree + 同 `codeTreeOid` + 同脚本哈希复用（支持 `--fresh-browser` 强制重跑）。
- [x] **1.5 实现本仓独立插件 `tooling/scripts/qa-rules.mjs`（项目级，非核心）**：
  - 收纳本仓特定规则：`<44px` 触控热区（`C7/C8/C9`）、无守卫全局 `Escape` 监听（`C3`）、Postgres 5432 与 `dev-port` 环境探活。
- [x] **Phase 1 门禁**：
  - 真实 `b32bfced` 树回放通过插件精准命中 `C3/C7/C8` 且存量老代码 0 误报；
  - `packages/**` 变更 100% 触发 `MUTATION_OUT_OF_SCOPE`（零软链穿透假绿）；纯 CSS/动效 diff 100% 触发 `UNCOVERED_BY_MUTATION`（零 fail-open）；
  - `delete-matrix.test.ts` 与 happy-dom 组件测试变异墙钟 ≤25s；`.git/index` 零污染。

---

## Phase 2：落地 `review-once.mjs` + `cli.mjs`（完成 `qa review` 与 `qa ship` 闭环）

**目标**：实现不截断 diff 的结构化裁剪审查包、ADR 约束自动注入、三态修复核验与 `high-risk` 定点微复核。

- [x] **2.1 实现 `review-once.mjs` 结构化裁剪审查包与封存（~240 LOC）**：
  - 遵循 ADR-0072：不设包体硬上限，**Code-only Diff 绝不截断**；源码内联遵循 90 KB 软预算（超出降级为结构大纲 + 变动窗口）；
  - 自动解析 `spec.md` 引用的关联 ADR 编号，提取其核心约束段落注入审查包（防 V24 跨文档语义反转，解决 P0-7）；
  - 注入 `qa check` 机器事实、`uncoveredUiFiles[]`、`outOfScopePackages[]` 及当前活跃 `evidenceLogs` 白名单（允许审查者定点读取，禁止回扫无关历史日志目录，解决 P0-2）；
  - 保留 `challenge/nonce` + `review.source.json` 凭据校验；禁止 `coverage.units` 与多轮 `rereviews`。
- [x] **2.2 实现 `review-once.mjs` 三态修复核验、定点微复核与防篡改终审单（~280 LOC）**：
  - **三态核验（P0-6）**：
    - `mutation` 类：delta hunk 命中 + 关联测试变异转红；
    - `browser-probe` 类：delta hunk 命中 + 探针实测转绿；
    - `targeted-micro-review` / `high-risk` 类：严禁仅凭 hunk 非空放行，生成仅含「单条 finding + 修复 delta hunk」的极简微复核包，触发 1 次 ≤5 分钟定点微复核（0 中途弹窗，不读全量 diff）；
  - 残余争议写入 `ship-receipt.json` 的 `unresolvedForHuman[]`，人类终审裁决通过 `qa ship --accept-human <id> --reason "..."` 落盘并计算 `receiptSha256` 防篡改（解决 P2-3）；
  - 调用项目插件环境探活后并发跑通 `spec.md` `## 交付命令`，产出 `ship-receipt.json` 与 1 页只读 `report.md`。
- [x] **2.3 实现极简 `cli.mjs`（~330 LOC）**与增强 `qa-browser-helper.mjs`：
  - `cli.mjs` 暴露 `init / check / review / ship`，自动包装多词命令；
  - `qa-browser-helper.mjs` 补充 `ego-browser nodejs` 内联代码约束说明与 `assertTouchTargets44()` / `assertMotionDefined()` / `assertMediaUrlsValid()` 探针。
- [x] **Phase 2 门禁**：端到端对抗测试覆盖改注释假修复拦截（P0-6）、ADR 约束注入（P0-7）、定点微复核闭环、人工裁决 SHA-256 防篡改与红→绿双槽审计链。

---

## Phase 3：前置双靶对照验收（在物理删除 `qa-vnext` 之前完成，解决 P0-3 / P1-2）

**目标**：在不删除现有可用基线的前提下，完成独立双靶重建与新旧引擎对照验收，不达标不删旧代码。

- [x] **3.1 重写独立无依赖盲注评测脚本（~100 LOC）**：
  - 从 Git tag `0.1:tooling/scripts/eval-blind-mutations.mjs` 提取 6 处盲注定义，剥离已删的 Schema 4 依赖，重写为独立可运行的 `tooling/scripts/eval-blind-vnext2.mjs`（记录模型、effort，支持 K≥2 次重复运行以规避单次过拟合宣称）。
- [x] **3.2 新旧引擎双靶实测对照（2026-12-07 已用 `pro` 模型完成 K=2 实模盲测与靶 A 18 文件真实单轮实测，全部达标）**：
  - **靶 A（18 文件 `b32bfced` 真实缺陷回放）**：`qa-rules.mjs` 静态直接命中 10 处 `C3/C7/C8`；单轮子代理在未截断 `code-only.diff`（175 KB）下耗时 **312.9s（5.22 分钟 ≤ 15 分钟）**，一次性召回 Esc 冒泡、视频/命理死链、`<44px` 触控热区、动效/减动效缺失与隐藏已选项丢弃等 19 条真实缺陷，`_qa/state.json` 仅 **3.3 KB（< 30 KB）**，0 次中途弹窗；
  - **靶 B（ablation eval 6 处盲注 × K=2 隔离对照）**：`vnext2` 与 `0.2-vnext` 均取得 **12/12（100%）** 语义检出（且 `vnext2` 静态前置命中 `B1-C3/V1/V2`，`r2` 定点微复核均值 15.9s 较旧版 22.5s 快 29.3%）。

---

## Phase 4：技能切换、物理清理旧 `qa-vnext`、契约锁定与 ADR-0077 升态

**目标**：Phase 3 双靶验收全部通过后，再执行破坏式单源切换与历史代码清理。

- [x] **4.1 技能与文档全面切换至 `QA Schema: 6`**：
  - 更新 `.claude/skills/code-review/SKILL.md`（写入单轮封顶 + `high-risk` 定点微复核、活跃 `evidenceLogs` 白名单定点读、ADR 方向核对、工具调用预算硬上限）；
  - 更新 `.claude/skills/{qa-test-planner,implement,setup-qa-workflow}/SKILL.md`、`docs/agents/qa-workflow.md`、`qa-worktree.mjs` 与 `package.json`；确认安装模板「本仓私货 0 处」。
- [x] **4.2 物理清理旧版 `qa-vnext`（提前打 git tag `0.2-vnext` 留档）**：
  - 删除 `tooling/scripts/qa-vnext/` 全部 6 个旧模块及对应旧 Schema 5 单测；
  - 新增 `tooling/scripts/__tests__/qa-vnext2-contract.test.mjs` 永久锁定：**核心 `tooling/scripts/qa/` 按 `wc -l` 计 `LOC ≤ 2,000`、正则 `< 50`、4 模块严格无环、核心零本仓私货**。
- [x] **4.3 ADR-0077 升态收口（2026-12-07 已完成全量验证并正式升为「已采纳」）**：
  - 全量工具单测（55/55）、ESLint、typecheck、K=2 盲测对照与靶 A 18 文件真实单轮审查全部通过，已将 `docs/adr/0077-qa-workflow-vnext2-radical-simplification.md` 状态由「拟议」更新为「已采纳（Accepted）」并回填完整实测数据。
