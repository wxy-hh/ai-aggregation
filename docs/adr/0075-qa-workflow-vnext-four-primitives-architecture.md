# 0075. QA 工作流 vNext：四原语极简架构（Git 内容寻址快照、JSON 事实源、AST 静态左移与验证 DAG）

* **状态**：**已取代 / 历史归档（Superseded by ADR-0077，未验收即取代）**——已完成 Schema 5 存储 JSON 化与 6 模块落地（`wc -l` 实测 3,341 LOC / 132 正则），但原 Phase 5.3 干净会话双对照 Dogfood 从未完成，本 ADR 从未进入「已采纳」态；`.scratch/chat-history-batch-delete/` 实跑证明其未突破流程范式天花板（阶段 6 墙钟 134.2 分钟、56 份日志缓存 0% 命中、51 KB `qa-plan.json` 与 109 KB Verify 对账通胀），经 2026-12-06 零基减法复盘与红队对抗审查，正式由 **`docs/adr/0077-qa-workflow-vnext2-radical-simplification.md`** 取代，不再回填旧 Phase 5.3 Dogfood
* **日期**：2026-12-06
* **范围**：`tooling/scripts/qa-vnext/`（新一代 6 模块核心引擎，取代现有 18 模块 `qa-check/`、`review-package/`、`qa-spec-review.mjs`、`qa-preflight.mjs`、`qa-run.mjs`）、`.claude/skills/{code-review,qa-test-planner,implement,implement-spec,setup-qa-workflow}/`、`docs/agents/{qa-workflow,qa-workflow-guide}.md`
* **关联与取代关系**：
  * **正式退役并取代**：**ADR-0068**（`reviewUnits` 静态导入闭包 Track B 继承，已由实测数据证伪）
  * **局部取代**：**ADR-0066**（以 `git write-tree` 取代目录拷贝 `round-snapshots/` 与手写 Jaccard Rename 折叠）、**ADR-0040 / 0057 / 0065 / 0070**（以 JSON 事实源 + 单向 Markdown 视图取代双向 Markdown 表格/标题正则解析；以单源安装取代 `templates/` 30 文件逐字节镜像）
  * **完整保留**：**ADR-0048**（宿主无关 `challenge nonce` + `.source.json` 凭据协议）、**ADR-0069**（正交 `Code` / `Verify` 双轴与 `requiredAxes` 单轴增量路由）、**ADR-0070**（双轴终态冻结屏障、`r2` 自动上限、`WAITING_HUMAN` 暂停终态与受控单次续传）、**ADR-0043**（车道只升不降）、**ADR-0054 / 0057**（`VisualTarget` 几何硬断言与 `withAnonymousContext()` 隔离）

## 背景与实测证据

对 `.scratch/` 下 9 次近期真实运行原始产物（`tools-workbench-ia-migration-v2-2`、`stream-event-applier`、`eval-dashboard-honesty`、`agent-plan-dag-fix-1`、`eval-ablation-single-variable-contract`、`mock-seam-fix-1`、`faq-scene-eligibility`、`qa-workflow-v4-correction`、`qa-workflow-v4-1`）、现行 **13,123 LOC** 核心工具代码（18 个脚本模块、**825 条正则表达式**）与 45+ 次 `git log --numstat` 演进历史的定量审计表明，现行体系已触及结构性天花板——继续叠加 v5 补丁只会放大返工成本：

1. **端到端 Pareto 瓶颈**：
   * **瓶颈 #1（阶段 6 审查-修复-复审长尾）**：中大型需求活跃墙钟的 50%–85% 耗在多轮来回与格式封存重试；`qa-workflow-v4-1` 单轮上下文包即达 445.9 KB + diff 332.2 KB。
   * **瓶颈 #2（阶段 5 真实浏览器脚本摩擦）**：9 次运行累计命令耗时 4,455.5s（74.3 分钟），其中 `browser_script` 独占 **2,790.8s（62.6%）** 且失败率高达 **39.8%（51/128 次）**；近期 v4/v4.1 业务特性上阶段 5 墙钟已反超阶段 6。
   * **瓶颈 #3（重复命令税与门禁返工）**：**87.2%（3,884.9s）**的命令执行为重复执行，其中 **540.5s** 为同树已绿后的纯冗余重跑；`gate-acceptance` 失败率 **54.2%（39/72）**、`gate-review` 失败率 **62.5%（10/16）**，高频阻断集中在指纹失步（`STALE_*` / `SUPERSEDED`）与 Markdown 格式解析失败。
2. **四大底层抽象债**：
   * **Markdown 兼作关系型数据库**：`qa-spec-review.mjs`（1,195 LOC / 145 正则）、`plan.mjs`（794 LOC / 78 正则）、`review-triage.mjs`（896 LOC / 39 正则）反复在加粗标记、中文分号、未转义管道符 `|` 与中文否定变体上滋生 Bug。
   * **手写正则替代编译器语义且收益归零**：4,129 LOC 手写 JS/TS 词法与闭包分析在 9 次真实运行中实现 **0 / 62（0.0%）** 单元继承（因真实 monorepo 中 `logger` / `rag-config` / `db/client` 触发 115 次 `process.env` 与 42 次 `fs/child_process` 失效）。
   * **目录拷贝快照 + 5 重重叠指纹**：`round-snapshots/` 单特性占用 1.2–6.5 MB，5 套排除规则微殊的指纹（`treeDigest` / `evidenceTree` / `qaArtifactsDigest` / `qaPlanDigest` / `snapshotHash`）反复引发口径漂移（如 12-05 v4.1 接缝 4 项修复）。
   * **双份模板镜像税**：`.claude/skills/setup-qa-workflow/templates/` 下 30 个逐字节镜像文件累计产生 **223 次提交触碰与 30,951 行变更**。

## 采纳决策

以 **4 个正交底层原语**重构工具链，目标代码量从 13,123 LOC（825 正则）压降至 **≤5,500 LOC（<120 正则）**，并确立四项核心工程边界（`1-B`、`2-A`、`3-A`、`4-B`）：

### 原语一：`git-snapshot`（Git 内容寻址快照 + 双 OID 正交指纹）

1. **临时索引树快照**：`init` 与每轮 `collect` 通过隔离的临时 `GIT_INDEX_FILE` 执行 `git hash-object -w --stdin-paths` + `git update-index --index-info` + `git write-tree`，产出 **40 字节的不可变 `treeOid`** 替代 `_qa/round-snapshots/r<n>/` 与 `_qa/prechange/files/` 目录整份拷贝；全程零接触主仓 `.git/index` 与工作区。
2. **原生 Diff 与 Rename 折叠**：基线 diff 与 `r2+` 相邻轮 delta diff 统一由单次 `git diff-tree -p -r -M -U8 <treeA> <treeB>` 生成，删除 `snapshot.mjs` 中的 N 次 `git diff --no-index` 循环与手写 Jaccard `lineSimilarity`。
3. **两套正交指纹取代五套重叠摘要**：
   * `codeTreeOid`：排除非契约说明文档（`GLOSSARY.md`/`README.md`/`docs/adr/` 等）后的范围树 OID，作为 `qa-run` 证据与代码新鲜度的唯一锚点；
   * `qaTreeOid`：特性目录受审 QA 产物（`qa-plan.json` 剔除交付验证记录后 + `scripts/` + `screenshots/`）的树 OID。
   * 彻底取消 `treeDigest` 与 `evidenceTree` 的口径分裂。

### 原语二：`qa-state`（决策 `2-A`：`spec.md` 手写 Markdown + 全量 QA 状态 JSON SOT 与单向只读渲染）

4. **人机职责硬切分**：
   * **人类叙事文档（保留手写 Markdown）**：`.scratch/<feature>/spec.md`（需求、边界、ADR、`## 交付命令` 单围栏代码块）继续由人类与规划代理以 Markdown 编写。
   * **机器状态机（全面 JSON SOT）**：`qa-plan.json`、`review/r<n>-{code,verify}.json`、`triage.json` 为唯一事实源；`seal` 退化为 `JSON.parse` + ~80 行声明式 Schema 校验（枚举、锚点、防撞号、待复核完整性、对账覆盖完备性）。
5. **单向只读 Markdown 渲染与人工微 CLI**：
   * 任何状态写入（`qa plan record`、`qa review seal`、`qa triage scaffold`、`qa triage decide`）自动确定性渲染只读的 `qa-plan.md`、`review/r<n>-{code,verify}.md`、`review-report.md` 供人类终审阅读；文件头标注 `<!-- GENERATED VIEW: DO NOT EDIT; SOT = *.json -->`。
   * 人工终审改裁决通过 1 行 CLI 完成（例如 `node tooling/scripts/qa.mjs triage decide <feature> C1 --tier 驳回 --reason "ADR-00xx"`），无需手改 JSON，也不再维护任何反向解析 Markdown 表格的正则代码。

### 原语三：`ts-ast-lint`（决策 `1-B`：自动探测宿主 `typescript` AST 引擎 + 轻量降级，退役 ADR-0068 Track B）

6. **正式退役 ADR-0068 静态导入闭包继承（Track B）**：删除 `spec-coverage.mjs` 中约 500 LOC 的 `analyzeStaticImportClosure` 及 653 行专项测试；`reviewUnits` 仅保留极简 Track A（三哈希完全一致精确继承），跨轮增量收口完全交给 `requiredAxes` + `delta.diff`。
7. **自动探测 `typescript` 编译器 AST**：
   * 运行时通过 `createRequire(rootPkg)('typescript')` 探测宿主 `typescript`（本仓已内置 TS 5.9.3，零新增安装依赖）；探测成功时启用基于 `ts.createSourceFile` 的 ~150 LOC AST 分析器，统一替代 `script-scan.mjs` 与 `qa-preflight.mjs` 中 ~1,100 LOC 手写 JS/TS 词法器；
   * **确定性左移高价值防线**：在阶段 4 末尾 1 秒内拦截认证绕过、响应注入、恒真/弱断言（如 `B1-V1` 仅含 `toBeDefined()`/`Array.isArray()` 而 `strongExpects === 0` 的假绿测试）与明显孤立导出（`B1-C3` 类死代码告警）；
   * **跨语言轻量回退**：在未安装 `typescript` 的非 TS/JS 仓库中，自动回退至 ~50 行文件级基础扫描（凭据泄露、非零退出、文件存在性），不再维护任何手写 JS 词法正则。

### 原语四：`verify-dag`（内容寻址并行验证执行器 + 决策 `4-B` 严守阶段 5→6 冻结屏障）

8. **内容寻址缓存与并行调度**：升级 `qa-run` 为支持 DAG 批执行与 `(normalizedArgv, codeTreeOid)` 记忆化复用；同一 `codeTreeOid` 下已 `exit 0` 的无副作用命令（`typecheck`、`lint`、`unit_test`）默认命中缓存或并发执行，消除 25%–80% 重复命令税与 `STALE_*` 门禁摩擦。
9. **严守阶段 5 → 阶段 6 串行冻结屏障（决策 `4-B`）**：不开放阶段 5 浏览器验收与阶段 6 `Code` 轴投机并行；继续以阶段 5 完整落盘作为进入阶段 6 的硬前置，通过 `verify-dag` 缓存与阶段 4 `ts-ast-lint` 左移压降阶段 5 耗时，防止 39.8% 浏览器失败率击穿冻结屏障引发 `SUPERSEDED` 与无谓消耗 `r2` 轮次。

### 分发与升级边界（决策 `3-A`：单源无镜像破坏式升级）

10. **删除仓库内 30 个模板脚本镜像**：移除 `.claude/skills/setup-qa-workflow/templates/` 下全部与 `tooling/scripts/` 逐字节重复的 `.mjs` 文件，改由 `setup-qa-workflow` 直接以 `tooling/scripts/qa-vnext/`（或独立轻量发布包）作为单一事实源复制安装。
11. **Schema 5 破坏式收口**：`qa-vnext` 启用 `QA Schema: 5`，不提供 Schema 4 历史 `.scratch/` 迁移器或 legacy 双轨回退开关；历史 `.scratch/` 目录保持只读归档。

## 明确否决的备选方案与实证依据

| 被否决方案 | 否决依据（一手实测 / 原型对照） |
| --- | --- |
| **将 ADR-0068 闭包继承从正则升级为 TS AST + `vi.mock` 剪枝** | 原型 B 在 7 个真实特性的 39 个真实测试文件上实测：正则可解析 8/39（20.5%，4,604 ms），TS AST + `vi.mock` 剪枝仅升至 13/39（33.3%，5,040 ms），仍有 **26/39（66.7%）** 因 `chat-store`/`auth-store`/`logger`/`rag-config` 的 `process.env` 或 `dynamic_import` 失败；且 9 次真实运行继承数为 **0/62（0.0%）**，ROI 为负。 |
| **死守 100% 零外部依赖（拒绝探测宿主 `typescript`）** | 45 次演进已证明 4,129 LOC 手写正则无法可靠覆盖 TS 语法且漏检 `B1-V1` 弱断言；自动探测宿主 `typescript` + 非 TS 仓轻量降级兼得精度与跨语言可移植性。 |
| **保留 `qa-plan.md` 双向解析，仅阶段 6 用 JSON SOT** | 保留 `qa-plan.md` 双向解析会导致 `plan.mjs`（794 LOC / 78 正则）与 `stripDeliverySection` / `qaPlanDigest` 胶水全部存活，留下一半 Bug 制造机；人类真正手写的是 `spec.md` 而非 6 列执行记录表。 |
| **保留 `templates/` 并靠 `pnpm qa:sync-templates` 自动同步** | Git 中仍存双份源码，PR diff 噪声翻倍、合并冲突双倍，无法根治 30,951 行模板同步税。 |
| **阶段 5 浏览器验收与阶段 6 `Code` 轴投机并行** | 实测 `browser_script` 失败率高达 **39.8%（51/128）**，跨 40% 失败率屏障抢跑 `Code` 轴会高频触发 `SUPERSEDED` 与消耗 `r2` 预算，违背 ADR-0070 冻结屏障。 |

## 原型实测证据与发布验收门槛

### 已完成的隔离原型证据（复现入口：`/Users/weixiaoyu/.gemini/tasks/c_f60c153daacf306f/workspace/qa-vnext-bench/run-all.sh`）

* **原型 A（JSON SOT vs Markdown 正则）**：37 份真实历史 `review/*.md` × 200 轮（7,400 ops）解析校验从 **459.89 ms → 18.28 ms（25.2× 提速）**；6 项历史边界对抗用例 JSON **6/6 PASS**（现行 MD 5/6，未转义 `|` 触发四列解析报错）。
* **原型 B（TS AST 静态检测 + 误继承红线）**：M1–M9 + M11 变异套 **0/10（0.0%）误继承**；对 `eval-blind-mutations.mjs` 的 `B1-V1` 盲注静态检出率 **100%（<1 ms，干净对照 0 误报）**。
* **原型 C（`git write-tree` + 并行验证 DAG）**：快照磁盘占用从 **253–1,868 KB/轮 → 40 B（-99.99%+）**，单次 `git diff-tree -p -r -M -U8` 较 N× `git diff --no-index` 快 **4.0×–4.7×**，主仓 `.git/index` 零污染；9 次真实运行回放累计节省 **1,099.4s（-24.7%，最高 `mock-seam-fix-1` 省 81.1%）** 并消除 **27 次 `STALE_*` 门禁失败**。

### 待完成的发布验收门槛（干净会话双对照 Dogfood）

本 ADR 实施完成后，必须另开干净顶级会话执行双对照 Dogfood 才可摘除「拟议/待发布验收」标注：

1. **效率轨**：中等改动（10–20 文件）端到端活跃耗时较 v4 基线压降 **≥35%**；阶段 6 `seal` 一次通过率 **≥95%**（格式重试为 0）；同树重复命令税 **≤5%**；特性快照占用 **<50 KB**。
2. **质量防线轨**：`eval-blind-mutations.mjs` 6 处盲注（`B1-C1~C3`、`B1-V1~V2`、`B1-R2-C1`）静态预检 + 独立双轴总检出 **6/6（100%）**，其中 `B1-V1` 在阶段 4 静态预检即提前拦截；误继承率 **0.0%**；`.git/index` 零污染。
3. **复杂度轨**：核心运行脚本总量 **≤5,500 LOC**，正则表达式总数较现行 825 条下降 **≥80%**，全量工具单测与 ESLint 0 错误。

## 附录：Schema 5 正式 JSON 契约定义

设计原则：**单一事实源、零派生冗余、判别联合（Discriminated Union）取代自由文本前缀解析**。以下 4 组 JSON 构成 `.scratch/<feature>/` 的全部机器真源（`spec.md` 保持手写 Markdown）；其余 `.md` 均为只读单向渲染视图。

### 1. `qa-plan.json`（测试规划、执行记录与交付验证真源）

```ts
interface QaPlanV5 {
  schemaVersion: 5;
  feature: string; // 如 ".scratch/faq-scene-eligibility"
  mode: "inline" | "independent";
  kind: "feature" | "fix";
  plannedNewPaths: string[]; // 取代 ## 计划新建路径 正则，init 前声明尚未存在的新路径

  cases: Array<{
    id: string; // ^TC\d{2,}$
    title: string;
    priority: "P0" | "P1" | "P2";
    covers: number[]; // US 编号列表，每条 US 至少被一个 TC 覆盖
    seam: "browser" | "api" | "integration" | "unit" | "static";
    visualTarget?: {
      region: string; // 语义区域描述
      locator: string; // 稳定定位器
      viewports?: string[]; // 如 ["1440x900", "390x844"]
    };
    reproductionLog?: string; // 仅 kind === "fix" 时必填，指向修复前同 argv 红日志
    assertions: Array<{
      num: number; // 从 1 递增
      text: string; // 当前断言正文
      frozenText?: string; // init 冻结时自动写入；此后 text !== frozenText 必须填 changeReason
      changeReason?: string; // 取代 ## 计划变更 散文解析
    }>;
  }>;

  executions: Array<{
    id: string; // ^TC\d{2,}-\d+$，与 cases/assertions 1-to-1 对应
    status: "PASS" | "FAIL" | "BLOCKED";
    evidenceLogs: string[]; // 相对特性目录，严格限 evidence/*.log
    screenshots?: string[]; // 相对特性目录，严格限 screenshots/*.png
    binding?: {
      file: string; // 相对仓库根路径，取代 `file` › title 正则解析
      title: string; // 源码叶子用例字面标题
    };
    script?: string; // browser/api 过程脚本，严格限 scripts/*.mjs
    observed?: string; // browser/api 实测值或 FAIL/BLOCKED 原因
    noRerunReason?: string; // 非空时放行非行为文档变更，取代备注列「不重跑：」正则
    flags?: Array<"response-injection" | "synthetic-input">;
  }>;

  // 计算 qaTreeOid 时通过对象解构 `const { deliveries, ...forHash } = plan` 物理剔除，
  // 彻底消灭 stripDeliverySection() Markdown 切段正则与阶段 7 回填自触发过期。
  deliveries: Array<{
    command: string; // 必须与 spec.md ## 交付命令 逐项对齐
    log: string | null; // evidence/*.log，非零退出一律 VERIFICATION_FAILED
  }>;
}
```

**核心校验不变量**：
- `kind === "fix"` 时每个 `cases[]` 必须提供有效 `reproductionLog`（更早、`exit !== 0` 且 `codeTreeOid` 不同于当前树）。
- `seam` 为 `unit` / `integration` 且 `status === "PASS"` 时必填 `binding`；`seam` 为 `browser` / `api` 且 `status === "PASS"` 时必填 `script` 与 `observed`。
- `frozenText` 一经 `init` 写入禁止删除；任何 `text !== frozenText` 且缺少 `changeReason` 直接报 `UNDECLARED_PLAN_CHANGE`。

### 2. `review/r<n>-{code,verify}.json`（独立审查子代理输出真源）

```ts
type CodeCategory =
  | "Spec缺失"
  | "行为缺陷/竞态"
  | "安全/权限"
  | "明显冗余/死代码"
  | "规范/ADR红线";

type VerifyCategory =
  | "假绿/不可证伪"
  | "证据失真/跳过"
  | "缺失覆盖";

type FindingLocation =
  | { kind: "line"; path: string; line: number; endLine?: number }
  | { kind: "missing"; path: string; reason?: string };

interface ReviewAxisReportV5 {
  schemaVersion: 5;
  round: string; // ^r[1-9]\d*$
  axis: "code" | "verify";
  checkedScope: string[]; // 实际核对的文件/范围；code 轴 findings & rereviews 均为空时必填非空

  rereviews: Array<{
    id: string; // 必须属于本轴历史 pendingIds
    status: "已修" | "未修" | "修错" | "改档成立" | "改档不成立";
    note: string;
  }>;

  findings: Array<{
    id: string; // code 轴 ^C\d+$，verify 轴 ^V\d+$；严禁与 knownIds 碰撞
    title: string;
    category: CodeCategory | VerifyCategory; // 严格按 axis 校验合法子集
    location: FindingLocation; // 判别联合，取代 parsePrimaryLocationAnchor 括号分号正则
    source?: "r1-missed"; // 仅 r2+ 允许标明增量审时发现的 r1 漏检阻断
    invariant: string; // 违背的 Spec / ADR / 契约不变量
    evidence: string; // 具体静态证据或追踪路径
  }>;

  // 仅 axis === "verify" 必填；axis === "code" 禁止出现
  coverage?: {
    units: Array<{
      ids: string[]; // 对应必审/失效单元的 TCxx-n 列表
      verdict: "已核实" | "未核实";
      citation: { path: string; line: number }; // 校验存在且命中 AST 断言谓词，封堵 :1 敷衍
      summary: string; // 一句话反证摘要（支持任意字符包括 | 和括号，彻底免疫表格列数错误）
      changeReview: "不适用" | "变更成立" | "变更不成立";
      linkedFindingId?: string; // verdict === "未核实" 时必填，且必须存在于本文件 findings[].id
      note?: string;
    }>;
    sampled?: {
      files: string[]; // 实际抽检的 sampled 候选测试文件
      summary: string; // 非空且禁占位符；无异常写「无发现」
    };
  };

  optionalSuggestions: string[]; // 最多 3 条一句话，不编号、不进 triage、不触发复审
}
```

**核心校验不变量（`qa review seal` 毫秒级同步拦截）**：
- `pendingIds` 中属于本轴的每一条编号都必须出现在 `rereviews[]`，缺漏报 `FINDING_NOT_REREVIEWED`。
- `findings[].id` 禁止与 `_qa/round-state.json` 中 `reservedIds` 冲突（`FINDING_ID_COLLISION`），且必须严格按 `nextIds` 递增。
- `verify` 轴中，每个必审 `reviewUnit` 的 `rowIds` 必须 100% 被 `coverage.units` 覆盖且无重复；若 `verdict === "未核实"` 则 `linkedFindingId` 必指向本轮真实定义的 `V<n>`。
- 校验通过后，`seal` 才写出 `review/r<n>-<axis>.source.json` 并单向渲染只读 `review/r<n>-<axis>.md`。

### 3. `triage.json`（结构化分流与人工终审真源）

```ts
interface TriageV5 {
  schemaVersion: 5;
  host: string; // 如 "claude-code" | "antigravity" | "codex"
  mode: "subagent" | "external-session" | "manual";

  items: Array<{
    id: string; // ^[CV]\d+$
    axis: "code" | "verify";
    foundRound: string; // ^r\d+$
    tier: "本次修" | "转专项" | "驳回";
    status: "待修" | "已修" | "未修" | "修错" | "改档成立" | "改档不成立" | "人工接受";
    reviewRound: string | null;
    evidenceLogs: string[]; // evidence/*.log 或 screenshots/*.png
    staticReason?: string; // 仅纯文档/删除类修复允许；源码/测试改动不得借此绕过 delta hunk 检验
    relocation?: {
      path: string; // 跨文件重构移位目标，取代「移位：<path:line>（原因）」正则
      line: number;
      reason: string;
    };
    mutationCheck?: string; // 负向/边界断言本地变异转红确认的一句话说明
    reason?: string; // 转专项/驳回/人工接受必填（引用 ADR、契约或人工裁决）
  }>;

  divergences: Array<{
    topic: string;
    codePosition: string;
    verifyPosition: string;
    resolution?: string;
  }>;

  scopeNotes: string[]; // 范围外改动说明，取代 ## 范围说明

  // 仅主代理与人类可见，collect 生成派发包时物理隔离，严禁传入审查子代理
  repairAttempts: Array<{
    round: string;
    findingId: string;
    summary: string;
    outcome: "failed" | "succeeded";
  }>;
}
```

### 4. `_qa/scope.json` 与 `_qa/round-state.json`（机管不可变基线与单轨轮次状态）

合并原 `review-package.json` 与 `review-challenge.json` 的双写冗余，收口为「1 份不可变基线 + 1 份当轮状态」：

```ts
interface ScopeV5 {
  schemaVersion: 5;
  baseCommit: string; // 40 位 HEAD commit hash
  baseTreeOid: string; // init 时 git write-tree 生成的 40 字节树 OID（取代 prechange/files/ 拷贝）
  createdAt: string; // ISO-8601
  scopes: string[]; // 排序去重白名单（自动过滤当前特性 .scratch/<feature>，拒绝跨特性 .scratch）
  fromBase: string[]; // 经 add 从 base 扩入的路径
  skipped: Array<{ path: string; reason: string; sha256: string | null }>;
  dirtyAtInit: { inScope: string[]; outOfScope: Record<string, string | null> };
}

interface RoundStateV5 {
  schemaVersion: 5;
  feature: string;
  round: string; // ^r[1-9]\d*$
  nonce: string; // UUID v4
  codeTreeOid: string; // 本轮范围代码树 OID（与 qa-run 日志锚点 100% 同口径）
  qaTreeOid: string; // 本轮 QA 产物树 OID（qa-plan.json 去 deliveries + scripts + screenshots）
  prevCodeTreeOid: string | null; // r2+ 用于单次 git diff-tree 计算 delta.diff
  packagedAt: string;
  requiredAxes: Array<"code" | "verify">;
  initialReviewAxes: Array<"code" | "verify">;
  pendingIds: { code: string[]; verify: string[] };
  reservedIds: string[];
  nextIds: { C: string; V: string };
  manualRoundApproval?: { reason: string; recordedAt: string };
  axes: Partial<Record<"code" | "verify", {
    dispatchedAt: string;
    completedAt?: string;
    wallClockMs?: number;
    effectiveWallClockMs?: number;
    sealAttempts: number;
    resumeCount: number; // 硬上限 1
    terminalState: "dispatched" | "returned" | "failed";
    errorClass: "REVIEWER_EDITABLE" | "PACKAGE_INVALID" | "INFRA_UNAVAILABLE" | null;
    liveDriftDetected: boolean;
  }>>;
}
```

### Schema 4 → Schema 5 复杂性消除对照

| Schema 4 痛点 / 脆弱正则 | Schema 5 JSON 契约直接消除方式 |
| --- | --- |
| `splitMarkdownRow` 未转义 `\|`、加粗 `**已修**`、括号内中文分号截断 | 原生 JSON 字段 + 判别联合 `FindingLocation`，0 正则 |
| `stripDeliverySection` + `qaPlanDigest` 与 `qaArtifactsDigest` 双重切片 | `const { deliveries, ...forHash } = qaPlan` 直接算 `qaTreeOid` |
| `prechange/files/` + `round-snapshots/r<n>/` 兆字节目录拷贝 | 40 字节 `baseTreeOid` + `codeTreeOid` + `prevCodeTreeOid` |
| `treeDigest` vs `evidenceTree` 口径漂移 + `challenge` / `package` 双写 | 收口为单份 `_qa/round-state.json` 的双正交 OID |
| `移位：` / `不重跑：` / `` `file` › title `` 内嵌微语法解析 | 一等结构化字段 `relocation` / `noRerunReason` / `binding: { file, title }` |
| `review-challenge.json` 与 `review-package.json` 重复维护 `axes` 指标 | 仅存于 `_qa/round-state.json` 单一位置 |
