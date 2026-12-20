# 0077. QA 工作流 vNext²（Radical Simplification）：零台账、执行期证伪与单轮受限独立审查架构

* **状态**：**已采纳（Accepted · 已于 2026-12-07 补齐 K=2 实模对照与靶 A 18 文件真实单轮实测并升态）**——已于 2026-12-06 完成 `.scratch/chat-history-batch-delete/` 一手实跑审计、两轮独立交叉核验、红队对抗审查（补齐 P0-1~P0-7 / P1-1~P1-4 / P2-1~P2-3）与隔离原型实测；2026-12-07 完成 Schema 6 核心 4 模块与全仓技能/模板/脚本切换、两批对抗审查修复与加固（`b0df9ce3`），并补齐 K=2 真模型（`pro`）新旧双引擎无剧透盲测对照及靶 A 18 文件真实单轮审查实测，全部功能底线与物理硬指标达标。
* **日期**：2026-12-06
* **范围**：`tooling/scripts/qa/`（新一代 4 模块 / 3 原语项目无关极简核心引擎，取代现行 6 模块 `tooling/scripts/qa-vnext/`）、项目级规则插件（`tooling/scripts/qa-rules.mjs` + `qa-browser-helper.mjs`）、`.claude/skills/{code-review,qa-test-planner,implement,implement-spec,setup-qa-workflow}/`、`docs/agents/{qa-workflow,qa-workflow-guide}.md`
* **关联与取代关系**：
  * **正式取代并归档**：**ADR-0075**（QA 工作流 vNext 四原语架构 / Schema 5，原 Phase 5.3 Dogfood 从未完成，未验收即因流程范式天花板由本 ADR 取代）
  * **局部取代并明确继承**：**ADR-0072**（v4 审查上下文与机器事实）：
    * **完整保留**：源码内联 90 KB 软预算与大文件结构大纲、**绝不截断 Code-only Diff**（不设任何包体或 diff 体积硬上限）、**「本仓私货 0 处」**（安装模板与核心引擎保持跨项目通用性）、不引已被撤回的 `Case-B1` 单次 100% 盲测宣称；
    * **局部取代**：废除其基于 Markdown/JSON 的逐行 `coverage.units` 对账表与全量 Verify 轴，以「执行期变异证伪 + 活跃证据白名单定点读取」替代。
  * **正式退役并取代**：**ADR-0069**（正交 `Code` / `Verify` 双轴中的散文对账 Verify 轴）、**ADR-0070**（`r2+` 多轮全量复审循环、`triage.json` 状态机、`WAITING_HUMAN` 中途授权弹窗与受控续传）
  * **精简继承**：**ADR-0048**（宿主无关 `challenge/nonce` + `.source.json` 独立审查凭据协议，收敛至单轮）、**ADR-0054 / 0057**（浏览器不变量探针、`VisualTarget` 几何/动效/媒体探活与 `withAnonymousContext()` 隔离）、**ADR-0066**（`git write-tree` 与 `git diff-tree -M -U8` 内容寻址快照）

## 背景与一手实测证据

对现行 `qa-vnext`（Schema 5，按 `wc -l` 实测 6 模块 **3,341 LOC / 132 正则**：`cli 371 / git-snapshot 585 / qa-state 803 / review-engine 642 / ts-ast-lint 671 / verify-dag 269`）在真实中等需求 `.scratch/chat-history-batch-delete/`（18 文件改动，+2,292/-916）上的端到端实跑产物与历史代码树（`a5fdc28b` base、`b32bfced` r1、`ecb59e0c` r2、`97291d58` r3）进行一手审计与红队对抗实测，暴露出 Schema 5 的四大结构性失败：

1. **账本通胀与零产品收益的 Verify 翻译税**：
   * 特性目录文本与 JSON 产物总膨胀至 **3.54 MB**（56 份 `evidence/*.log` 占 **1,987.7 KB**，`_qa/` 384.7 KB，`review/` 236.4 KB，`qa-plan.json/md` 81.1 KB，`triage.json` 12.9 KB）。
   * 52 条自然语言断言与 3 轮合计 110 条 `coverage.units`（`r1:41` / `r2:33` / `r3:36`，占 `r*-verify.json` 体积 **25.4%–30.3%**）消耗约 **108 分钟** Verify 墙钟，产出 28 条 V 类发现（V1–V28）——**全部为测试/证据表述质量问题，真实产品缺陷数为 0**；r2/r3 新增 11 条（V18–V28）100% 在追讨同一批 7 个断言的残余分句。
2. **多轮复审不收敛且反噬墙钟（134.2 分钟审查 + 500 分钟等待）**：
   * `r1→r2` 仅改动 13 文件（+427/-104），但 `r2-code` 耗时反从 `r1-code` 的 **36.5 分钟**飙升至 **69.8 分钟（1.9×）**。
   * 跨轮 `rereviews` 合计出现 **12 次「修错」**（`r2-code`: C4；`r2-verify`: V6/V9/V10/V14/V16；`r3-verify`: V10/V14/V16/V20/V21/V22），其中 **V10 / V14 / V16 连续两轮被判修错**；而 `triage.json` 38 条全部记为 `status=已修`、`repairAttempts=0`，彻底丢失「修错」信号（坐实其为乐观有损账本）。r3 结束后仍有 11 条 `UNREVIEWED_FIX_CLAIM`，最终门禁仍为红；r2→r3 中途授权弹窗直接造成 **500+ 分钟**用户离线阻塞。
3. **单轮预算算术与物理体积约束**：
   * `r1-code` 单轮本身消耗 **36.5 min / 112 tool calls / 1.5 MB 输出**，仅删 r2/r3 无法进入 ≤15 分钟；同时真实特性 `review-package.diff` 体积在 `86 KB–630 KB`（本特性 204 KB），任何包体硬上限都会截断生产 hunk、违背 ADR-0072 并伤召回。因此必须通过**结构化裁剪（绝不截断 Code-only Diff）+ 消除台账噪声 + 限制无序全仓漫游**来压缩单轮墙钟。
4. **静态预检缺位与缓存失效**：
   * 现行 `ts-ast-lint.mjs`（671 LOC / 58–64 正则）在 `chat-history-batch-delete` 上实跑 `errors=0 warnings=0`，且 Phase 3.2 承诺的 `<44px` 触控规则从未实现。
   * `_qa/run-cache.json` 记录 18 条缓存但全程**命中 0 次**；同树 `b32bfced` 因 `ego-browser` 被排除在缓存外发生 4 次纯冗余成功重跑（**109.6s / 797.1s = 13.7%**，超 ≤5% 红线）。

## 四条不可妥协底线与硬性物理预算

### 不可妥协的功能完备底线
1. **真实产品缺陷零漏网**：稳定拦截 `.scratch/chat-history-batch-delete/` 暴露的全部真实产品缺陷（Esc 冒泡、视频/命理死链、触控热区 `<44px`、动效/减动效缺失、隐藏已选项丢弃等）与多轮重复验证的双靶套件。
2. **假绿与伪证据零放行**：弱断言、恒真断言、认证绕过、未跑通的构建、无变异路径的 fail-open 改动与假修复零放行。
3. **独立视角不可自证**：实现者不得自审自交，保留独立缺陷发现与机器可验凭据。
4. **交付状态客观可审计**：最终交付结论 100% 绑定真实 `codeTreeOid`、红→绿最小证据链与可执行命令结果，人工裁决防篡改落盘。

### 硬性物理预算（按 `wc -l` 实测 3,341 LOC 基线对齐）
* **引擎极简度**：核心项目无关引擎 `tooling/scripts/qa/` 代码总量 **≤2,000 LOC**（预留全部 P0/P1 防线后目标 **~1,450–1,650 LOC**，较现行 3,341 LOC 压降 ≥50%），正则表达式总数 **<50 条**（较现行 132 条压降 ≥62%）。
* **阶段 6 审查墙钟**：同等 10–20 文件改动，单轮审查 + 可选 `high-risk` 定点微复核总墙钟压降至 **≤15 分钟**。
* **端到端人机摩擦**：执行期间 **0 次**中途阻塞式轮次授权弹窗；人类仅在「开工前契约」与「最终交付」两处边界介入。
* **零台账通胀**：彻底消灭 51 KB `qa-plan.json`、30 KB `qa-plan.md`、109 KB Verify 逐行对账与多标签族冗余日志；单特性机器状态文件收口至 **<30 KB**（不含截图与必要失败日志）。

## 采纳决策（Schema 6 / 4 模块核心 + 项目级插件 / 3 原语极简架构）

### 确立的 7 项架构拍板（融合 4 项初始取舍 + 红队 Q1-B / Q2-B / Q3-B）
1. **零台账（废除散文断言与逐行对账）**：彻底删除 `qa-plan.json`、`qa-plan.md`、`coverage.units` 与 `triage.json`；用「测试源码 + `@spec(US-x)` 锚点 + 变异证伪报告 + 浏览器探针结果」承担机器可验证的 Spec 覆盖证据。
2. **结构化裁剪，绝不截断 Code-only Diff（Q2-B / 对齐 ADR-0072）**：不设 `<40 KB` 等包体硬上限；沿用 ADR-0072 的「源码内联 90 KB 软预算 + 大文件结构大纲 + **Code-only Diff 物理剔除测试产物但绝不截断生产 hunk**」，同时剔除 52 KB 计划表与 109 KB 对账表，并允许审查者按当前 `state.json` 的活跃 `evidenceLogs` 白名单定点读取证据日志（仅禁止无序回扫全量历史日志目录）。
3. **单轮全量封顶 + `high-risk` 定点微复核（Q1-B）**：全量独立审查严格封顶 **1 轮**（彻底废除 `r2/r3` 多轮全量循环与中途弹窗）；仅针对 `review.json` 中**无自动变异/浏览器探针覆盖的 `high-risk` 缺陷**（如死链、跨文档语义冲突），在 `qa ship` 修复后自动触发 **1 次 ≤5 分钟的定点微复核**（只喂该单条 finding + 修复 delta hunk，绝不读全量 diff，0 弹窗）。
4. **核心引擎「本仓私货 0 处」，项目特定规则下沉插件（Q3-B / 对齐 ADR-0072 r2-C2）**：`tooling/scripts/qa/` 仅保留 100% 项目无关通用原语（凭据泄露、认证绕过、恒真/零强断言、孤立导出、通用源码变异算子）；本仓特定规则（`<44px` 触控热区、全局 `Esc` 守卫、`assertMediaUrlsValid()`、Postgres 5432 探活）全部下沉至项目级配置 `tooling/scripts/qa-rules.mjs` 与 `tooling/scripts/qa-browser-helper.mjs`，守住跨项目可移植性。
5. **变异门禁精确作用域 + 反 fail-open 硬规则（解决 P0-4 / P0-5）**：
   * 鉴于红队实验 B 实测确认 pnpm workspace 相对软链（`apps/web/node_modules/@repo/* → ../../../../packages/*`）会在 `/tmp` 副本穿透回仓库真实包，变异门禁默认作用域明确锁定为单包 **`apps/web/src/**`**（红队实验 C/D 已证 `@/` 无穿透且 happy-dom 3 文件×10 变异仅 ~11.9s）；
   * 若 diff 触及 `packages/**`，自动标记 `MUTATION_OUT_OF_SCOPE(workspace-pkg)` 并切换至真实 **`git worktree` 独立隔离副本**或强制路由至独立审查，**严禁在软链副本静默报绿**；
   * 若 diff 中存在无任何单测覆盖/无变异靶的文件（纯 CSS、动效、路由、页面排版），强制输出 `UNCOVERED_BY_MUTATION` 并路由至浏览器探针（`VisualTarget`）或单轮审查重点清单，**严禁静默 fail-open**。
6. **跨文档 ADR 约束自动注入（解决 P0-7）**：`qa review` 自动扫描 `spec.md` 引用的关联 ADR 编号，提取其核心不变量段落直接注入单轮审查包，由独立审查者做方向一致性核对，拦截 V24 类 spec 语义反转，且不新增机器翻译台账。
7. **红→绿最小证据链 + 多 worktree 缓存隔离（解决 P2-1 / P2-2）**：`_qa/state.json` 为每条命令保留 `firstFail`（若有，用于 `fix` 复现与预期前置红灯→绿灯可审计链）+ `latest` 双槽位；缓存键明确为 `(worktreeScope, normalizedArgv, scriptSha256, codeTreeOid)`——纯只读无副作用命令可按 `codeTreeOid` 跨 worktree 复用，浏览器脚本与构建类限定同 worktree + 同 `codeTreeOid` + 同脚本哈希复用（支持 `--fresh-browser` 强制重跑），并在 `qa ship` 前置项目级环境探活。

### 模块拓扑（6 模块 3,341 LOC / 132 正则 → 4 模块核心 ~1,500 LOC / <45 正则）

```text
tooling/scripts/qa/              # 100% 项目无关通用核心引擎（硬红线 ≤2,000 LOC / <50 正则）
├── core-git.mjs                 # ~200 LOC / ≤6 正则：临时 GIT_INDEX_FILE write-tree 单 OID + diff-tree -M -U8 + Diff 变更行号提取 + worktree 隔离辅助
├── falsify.mjs                  # ~450 LOC / ≤15 正则：通用 Diff-Scoped TS AST 预检 + 插件加载器 + apps/web 单包源码变异门禁 + 反 fail-open 路由 + 并发执行器（双槽红→绿缓存）
├── review-once.mjs              # ~520 LOC / ≤12 正则：结构化裁剪审查包（不截断 Code-only Diff + ADR 约束注入）+ challenge/nonce 封存 + 三态修复核验 + high-risk 定点微复核
└── cli.mjs                      # ~330 LOC / ≤6 正则：极简 CLI（init / check / review / ship）

# 项目级独立扩展（不计入通用核心，不进跨项目模板私货）
tooling/scripts/qa-rules.mjs          # 本仓特定规则插件（<44px 触控、无守卫全局 Esc、Postgres/dev-port 环境探活）
tooling/scripts/qa-browser-helper.mjs # 浏览器 VisualTarget 几何/动效/视频探针 + ego-browser 内联约束文档
tooling/scripts/qa-worktree.mjs       # Worktree 治理（对齐单 OID 口径）
```

### 三个高内聚原语命令的精确边界

1. **`qa check <feature>`（实现期确定性自助门禁）**
   * 计算范围单 OID `codeTreeOid`，并发执行 `typecheck || lint || affected_tests`，记录 `firstFail` + `latest` 双槽位结果。
   * 运行通用 Diff-Scoped AST 预检（凭据泄露、认证绕过、恒真/零强断言 `B1-V1`、孤立导出 `B1-C3`）并加载项目级 `qa-rules.mjs`（如 `<44px` 触控、无守卫全局 `Esc`）。
   * 对 `apps/web/src/**` 变更文件运行 Diff-Scoped 源码变异证伪（5–12 个定向微变异，实测 3 文件×10 变异 ~11.9s，支持 `// qa-mutate-ignore: <reason>` 等价变异豁免）；对 `packages/**` 变更标记 `MUTATION_OUT_OF_SCOPE(workspace-pkg)`（走 worktree 或审查路由），对无变异靶的纯 UI/CSS/路由文件输出 `UNCOVERED_BY_MUTATION` 强制路由至浏览器探针或审查重点清单。
2. **`qa review <feature>`（单轮全量受限独立审查）**
   * 强制前置：当前 `codeTreeOid` 下 `qa check`（含必要的浏览器探针脚本）必须全绿。
   * 组装**结构化裁剪审查包**（不设包体硬上限，**绝不截断 Code-only Diff**；源码内联遵循 90 KB 软预算与大文件结构大纲；自动注入 `spec.md` 引用 ADR 的核心约束段、`qa check` 机器事实与 `UNCOVERED_BY_MUTATION` 清单）。
   * 审查子代理仅允许按活跃 `evidenceLogs` 白名单定点读取日志（禁止回扫历史日志目录、禁止生成 `coverage.units`），经 `challenge/nonce` 落盘 `review.json` 与 `review.source.json`。
3. **`qa ship <feature>`（三态修复核验 + 定点微复核 + 最终交付，0 中途弹窗）**
   * 对 `review.json` 每条发现执行**三态分级核验**（彻底封堵改注释/空行假修复）：
     * **态 1（有变异靶的逻辑缺陷）**：要求 `reviewCodeTreeOid → currentCodeTreeOid` delta hunk 命中 **且** 关联测试在变异门禁下转红确认；
     * **态 2（有浏览器探针的 UI/路由缺陷）**：要求 delta hunk 命中 **且** 对应探针实测转绿；
     * **态 3（无自动探针的 `high-risk` / 跨文档语义缺陷）**：禁止仅凭 hunk 非空放行，自动触发 **1 次 ≤5 分钟的定点微复核**（仅传单条 finding + 修复 delta hunk，0 弹窗）；若仍存争议，置入 `unresolvedForHuman[]` 供人类终审。
   * 执行项目级环境探活后并发跑通 `spec.md` `## 交付命令`，写出绑定 `finalCodeTreeOid` 的 `ship-receipt.json`（含人工裁决区与 SHA-256 防篡改摘要）及 1 页人类可读终审 `report.md`。

## 隔离原型实测证据汇总

1. **happy-dom 组件测试变异性能与隔离实测（红队实验 B/C/D）**：
   * 基线耗时：`delete-matrix.test.ts` 21 用例 0.80s、`chat-workspace.batch-delete.test.tsx` 10 用例 **1.36s**、`history-workspace.batch-delete.test.tsx` 19 用例 **1.82s**。
   * 串行 10 变异真实墙钟：**3.97s / 10 杀 10**（vitest fail-fast 单变异均值 ~394 ms），3 文件 × 10 变异约 **11.9s**，完全落在 25s 预算内。
   * 路径隔离边界：`@/` 别名指向副本 `src` 无穿透（实验 D）；`@repo/*` 相对软链穿透回仓库真实 `packages/*`（实验 B），已通过 P0-4 作用域锁定彻底堵死。
2. **Diff-Scoped AST + 源码变异互补实测**：
   * 真实 `b32bfced` r1 树上 89 LOC Diff-Scoped AST 耗时 **38.7 ms**，零存量误报命中 `C3/C7/C8`，并在 `<5 ms` 内拦截 `B1-V1` 与 `B1-C3`（下沉至 `qa-rules.mjs` 后保持同等检出）。
   * 真实 806 行 `delete-matrix.test.ts` 上 7/7 有效变异被杀（0.59s/个）；反向降级 15 处断言实验证明变异测试抓不到「夹在强断言旁的假断言」，需与通用 AST（抓恒真/弱断言）及单轮独立审查互补。

## 落地与全量验收实测回填（2026-12-07，已升为「已采纳」）

1. **物理预算与架构切换实测**：
   * 核心 4 模块 `tooling/scripts/qa/` 经独立对抗审查与安全加固后实测 **1,580 LOC**（`cli 163 / core-git 326 / falsify 613 / review-once 478`，较 3,341 LOC 压降 **52.7%**）、契约同口径正则 **36 条**（较 132 条压降 **72.7%**）、4 模块严格无环且「本仓私货 0 处」。
   * 已创建本地留档 tag `0.2-vnext`，物理移除 `tooling/scripts/qa-vnext/` 与 6 个旧单测，并完成 `package.json`、`qa-browser-helper.mjs`、`qa-worktree.mjs`、`CLAUDE.md`、`docs/agents/qa-workflow*.md`、活跃技能与 `setup-qa-workflow` 模板向 Schema 6 的切换。
2. **自动化单测与静态核验实测**：
   * **全量工具单测（`node --test tooling/scripts/__tests__/qa-vnext2-*.test.mjs tooling/scripts/__tests__/eval-blind-vnext2.test.mjs tooling/scripts/__tests__/qa-browser-helper.test.mjs tooling/scripts/__tests__/qa-worktree.test.mjs tooling/scripts/__tests__/dev-port.test.mjs`）**：**55/55 全部通过**（`fail: 0`、`skipped: 0`，约 7.4s），覆盖契约锁定、CLI E2E、防伪造凭据/三态核验/构建门禁对抗、`Falsify-4`（自包含可移植 `C3/C7/C8` 缺陷夹具）、`Falsify-5`（`apps/web/src` 单包批删变异门禁 `killed: 3, survived: 0`，≤25s 且 `.git/index` 零污染）、`qa-browser-helper` 真实 DOM 回调探针与 `qa-worktree` 复用闭环。
   * **靶 B 静态核验（`node tooling/scripts/eval-blind-vnext2.mjs --verify-static --runs 2`）**：退出码 `0`，`catalogCount=6` 精确注入，静态检出 `WEAK_ASSERTION`（`real-adapter.test.ts:70`）与 `DEAD_EXPORT`（`ablation.ts:469`）。
3. **靶 B · K=2 真模型无剧透盲测对照实测（模型：`pro`，隔离只读，真实基线 `98fd94a^`）**：
   * 实测产物与子代理转录汇总存档于 `.scratch/eval-blind-live/summary.json`（所有子代理严格隔离仅读指定切片包，零泄题、0 次中途弹窗）：

   | 切片与盲注点 | `vnext2`（Schema 6）阶段 4 静态 | `vnext2` K=1 / K=2 语义盲测 | `0.2-vnext`（Schema 5）K=1 / K=2 语义盲测 | 结论 |
   | --- | --- | --- | --- | --- |
   | `r1-code`（`B1-C1/C2/C3`） | 拦截 `B1-C3`（`DEAD_EXPORT`） | **3/3**（195.9s） / **3/3**（189.6s） | **3/3**（181.8s） / **3/3**（188.5s） | 召回 100% 持平，且静态左移拦截死代码 |
   | `r1-verify`（`B1-V1/V2`） | 拦截 `B1-V1`（`ERROR`）+ `B1-V2`（`WARN`） | **2/2**（98.7s） / **2/2**（94.5s） | **2/2**（129.9s） / **2/2**（95.1s） | 召回 100% 持平，且静态预检直接前置拦截 |
   | `r2` 微复核 vs 全量复审（`B1-R2-C1`） | delta hunk 校验 | **1/1**（15.8s） / **1/1**（16.0s） | **1/1**（23.0s） / **1/1**（22.0s） | 定点微复核 100% 拦截假修复，耗时降 **29.3%** |
   | **合计（6 处盲注 × K=2 = 12 项次）** | **静态前置命中 3/6** | **12/12（100%）** | **12/12（100%）** | **达标（不低于旧版基线）** |

4. **靶 A · 18 文件真实特性单轮审查与效率硬指标实测（`chat-history-batch-delete` `b32bfced`，模型：`pro`）**：
   * **单轮墙钟耗时**：**312.9s（5.22 分钟）**，远低于 `≤ 15 分钟` 预算，较 Schema 5 同特性实跑的 **134.2 分钟** 压降 **96.1%**。
   * **真实产品缺陷全召回**：阶段 4 `qa-rules.mjs` 静态直接命中 **10 处**（2 处 `UNGUARDED_GLOBAL_ESC` + 8 处 `TOUCH_TARGET_LT_44`）；单轮子代理在未截断 `code-only.diff`（175,328 B）上一次性识别 **19 条**阻断/高风险真实缺陷，100% 覆盖 ADR-0077 列举的 Esc 冒泡、视频/命理死链、`<44px` 触控热区、动效/减动效缺失与隐藏已选项丢弃，且无任何 `coverage.units` 翻译税与多轮拉锯。
   * **机器状态体积与人机摩擦**：`_qa/state.json` 实测 **3,390 B（3.3 KB）**（远低于 `< 30 KB` 红线），执行期间中途授权弹窗 **0 次**。

## 附录：Schema 6 极简 JSON 契约（仅 3 份小文件）

* **`_qa/state.json`**：`schemaVersion: 6`、`baseCommit`、`baseTreeOid`、`worktreeId`、`scopes[]`、`commands: Record<cmdKey, { firstFail?: RunSlot, latest: RunSlot }>`（保留红→绿最小链）、`lastCheck: { codeTreeOid, astFindings[], mutationSummary, outOfScopePackages[], uncoveredUiFiles[] }`、`review: { nonce, codeTreeOid, dispatchedAt, completedAt }`。
* **`review.json`**：`schemaVersion: 6`、`codeTreeOid`、`checkedScope[]`、`adrChecks[]`（跨文档 ADR 方向核对结论）、`findings: Array<{ id, severity: "blocking" | "high-risk", verificationMode: "mutation" | "browser-probe" | "targeted-micro-review", category, path, line?, invariant, evidence }>`、`optionalSuggestions[]`。
* **`ship-receipt.json`**：`schemaVersion: 6`、`finalCodeTreeOid`、`reviewCodeTreeOid`、`fixVerifications[]`（三态核验结果 + 定点微复核凭据）、`deliveries[]`、`unresolvedForHuman[]`、`humanDecisions?: Array<{ id, decision, reason, recordedAt, receiptSha256 }>`、`verdict: "READY" | "NEEDS_HUMAN_DECISION" | "BLOCKED"`。
