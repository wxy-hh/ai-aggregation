# QA 工作流 100x 加速：一手机器审计与重构方案（vNext² → vNext³）

> **日期**：2026-12-08  
> **状态**：待人工审核（已初步对齐决策组合：`1B + 2A（条件免构建）+ 3B`）  
> **基线**：ADR-0077（Schema 6，`tooling/scripts/qa/` 1,587 LOC）  
> **审计样本**：`.scratch/tool-metrics-single-fetch/`（脏工作树 `9ac22f7f`，15 文件 +845/-188）与 `.scratch/admin-user-batch-deletion/`（已提交 `cc9f05a` / `c50ef903`，15 文件 +2,430/-77）  
> **核心目标**：在保证**功能完整可用、真实缺陷零漏网、零 fail-open**的前提下，冲击 **100x 加速**。

## 执行摘要

1. **Amdahl 定律的硬结论**：在两个真实需求的机器落盘产物中，**外部 LLM 独立审查 + 定点微复核占纯 QA 墙钟的 72%–92%**（`tool-metrics` 623s、`admin-batch-delete` 900.4s），确定性机器门禁占 8%–28%（单次闭环 ~56–67s，多轮迭代累计 ~220–350s，另叠加 `pnpm build` 覆盖 `.next` 引发的 ~210s dev 重启税）。仅优化确定性路径，端到端总加速上限仅 **1.38x**；而外部前沿模型单次深度推理本身存在 **15–45s 的不可突破物理下限**。
2. **隔离原型实测结论**：在零污染隔离环境（`/tmp/qa-100x-proto` 与独立 `git clone`）验证，**确定性引擎可实现 36x–143x 热迭代加速（冷跑 7.5x–13.4x）**：
   - 变异门禁（轻量 Symlink Overlay + 6 Worker 并行 + Tier-1 优先 fail-fast）：`tool-metrics` 13.80s → **1.03s（13.42x）**、`admin` 16.98s → **1.87s（9.09x）**、`Falsify-5` 4.24s → **0.56s（7.50x）**；叠加跨 OID 内容寻址增量缓存后压至 **0.36–0.38s（36.5x–46.7x）**，变异击杀率 **12/12、19/19、3/3 零逃逸**。
   - 常驻 Daemon（TS LanguageService + 进程内 ESLint + 内存 `resolveTests`/AST 索引）：热检 5 文件 TS **67.7 ms（49.2x）**、ESLint **13.5 ms（138x）**、`resolveTests` **3.55 ms（43.6x）**、单文件 AST **1.0 ms（143x）**。
   - 审查包 Diff-Aware 结构化瘦身（100% 不截断 `code-only.diff`）：`tool-metrics` 126.5 KB → **54.8 KB（-56.7%）**、`admin` 149.2 KB → **75.6 KB（-49.3%）**。
   - 全量回归：隔离克隆上 `qa-vnext2-*.test.mjs` **23/23 全绿**（耗时 5.56s → 2.70s），`eval-blind-vnext2.mjs --verify-static` **exit 0 / 340 ms**，静态盲测 100% 召回。
3. **零 fail-open 实锤修复**：一手取证抓出 3 处现行静默 fail-open（浏览器日志含 `FAIL=3`/`FAIL=1` 却 `exit 0`、`sh -c "< script.mjs"` 导致 `scriptSha='none'` 命旧缓存并覆写 `firstFail`、`qa check` 覆写已封存 `microReviews`），原型已实测 **100% 拦截**。
4. **已确认的产品/风险边界组合（`1B + 2A + 3B`）**：高危改动走同步 Single-Shot 独立审查（~30–45s，较现有 10–15 min 加速 ~20x），低危改动走确定性 Daemon 直接放行 + 异步后台审查（**3–8s，真 100x+**）；保留隔离目录 `NEXT_DIST_DIR=.next-qa-build` 同步构建并对纯测试/文档/脚本自动豁免；正式废除实际命中率为 0% 的 `@spec(US-x)` 注释锚点。

---

## 第一部分：一手取证与反粉饰对账

以下三张账本全部直接从 `_qa/state.json`、`_qa/logs/*`、`_qa/review-package.md`、`review.json`、`ship-receipt.json`、`evidence/*` 及 Git 树对象提取，再与两份 `retro-evidence.md` 交叉比对。

### 1.1 自审偏差表（`retro-evidence.md` 宣称 vs 机器落盘事实）

| 核验维度 | `retro-evidence.md` 宣称 | 机器落盘一手事实与证据路径 | 偏差定性 |
| --- | --- | --- | --- |
| 浏览器探针静默 fail-open | `admin` §4 I-2 称 `mobile-c6c24c9c.log` 为「通过日志但只有 5 条 PASS」；`tool-metrics` §7 建议 6 称 `cd51a230.log` 为 6/8 失败但 exit 0 | `admin/_qa/logs/browser-admin-batch-delete-ddf0904f.log` 与 `mobile-c6c24c9c.log` 均记 `# exit: 0`，但正文含 **`FAIL=3`**（11/14）与 **`FAIL=1`**（5/6，16×16 勾选框违规）；`tool-metrics/_qa/logs/browser-tools-loading-and-refresh-cd51a230.log` 实为 14/14，早期失败日志已被同 `cacheKey` 原地覆写 | **静默 fail-open + 粉饰口径 + 历史失败证据擦除** |
| 日志总数与 `firstFail` 链 | `tool-metrics` §1.1 称 `_qa/logs/*` 共 36 个；`admin` §1.3 称 68 个 | `tool-metrics/_qa/logs/` 实为 **38 个**（211.5 KB）；`admin/_qa/logs/` 实为 **62 个**（194.0 KB）；`admin/_qa/state.json` 中 `browser-admin-batch-delete-mobile.firstFail` 记 `exitCode: 1`，但其指向的 `mobile-c6c24c9c.log` 已被 `# exit: 0` 日志覆盖 | **统计失真 + 缓存键碰撞破坏红→绿证据链** |
| 交付重跑与 `ship` 后返工 | `admin` §5 U-8 称 `pnpm build` 阶段 4/7 各跑 1 次；`tool-metrics` 称 `ship` 后即 READY | `admin/_qa/logs/delivery-{1..6}-5a449091.log` 与 `delivery-{1..6}-c50ef903.log` 证明阶段 7 跑了 **2 轮完整交付（含 2 次 `pnpm build`）**；`tool-metrics/_qa/state.json` 末次 `qa check` 为 `10:03:53Z`，晚于 `ship-receipt.json`（`09:58:46Z`）5 分钟且工作区至今未 commit | **漏记阶段 7 二次全量构建与 ship 后返工** |
| AST 告警与 `@spec(US-x)` 锚点 | `admin` 附录 B 称「AST findings: 0」，桌面/移动探针引用旧日志 `1a0cbbce`/`16631dea` | `admin/_qa/state.json` 实际保留 1 条 `astWarnings`（`WEAK_ASSERTION_MIXED` at `route.test.ts:344`），且 `latest` 日志实为 `587e4463`/`cb51abbd`；两特性最终树 11 个测试文件 **`@spec(` 命中 0 次** | **选择性省略告警 + 契约锚点零落地** |
| 静态规则与通用浏览器探针盲区 | `admin` §6.2 仅称浏览器探针抓到 16×16 勾选框 | `tooling/scripts/qa-rules.mjs:11` `INTERACTIVE_TAGS` 仅含 `button/a/Button` 且 `qa-browser-helper.mjs:403` `assertTouchTargets44` 默认选择器不含 `input`/`[role="checkbox"]`/`[role="switch"]`，导致 `mobile-c6c24c9c.log` 中 `PASS TC-M3b: assertTouchTargets44` 与 `FAIL TC-M2` 16×16 勾选框并存 | **静态与浏览器双盲区** |
| 缓存粒度与重复重跑 | `admin` §2.2 称 13+ 次重跑属设计要求 | `tool-metrics` 产生 9 个 OID，重跑 `lint×9 / typecheck×9 / affected_tests×8 / browser×4`；`admin` 产生 13 个 OID，重跑 `lint×13 / typecheck×13 / affected_tests×11 / browser×13`；全树 OID 级缓存导致改 1 行即击穿全部文件测试与 12–19 个串行变异 | **缓存粒度过粗，复用率近零** |

### 1.2 ADR-0077 预期对照表（4 底线 + 4 预算 + 7 拍板）

| ADR-0077 条目 | 达标状态 | 一手机器证据与二阶退化诊断 |
| --- | --- | --- |
| **底线 1**：真实产品缺陷零漏网 | 部分达标（靠 LLM 兜底） | `admin` F1（弹窗遮挡续删按钮）与 `tool-metrics` F1（新建工具零调用冒充不可得）均在变异全杀 + 浏览器全绿下漏网，靠独立审查拦截 |
| **底线 2**：假绿与伪证据零放行 | **未达标** | 存在 3 处静默 fail-open：浏览器日志含 `FAIL` 仍 `exit 0` 放行；`sh -c` 下 `scriptSha='none'` 改脚本命旧缓存；`@spec(US-x)` 0 命中却全绿 |
| **底线 3**：独立视角不可自证 | 达标 | 两特性均经 `challenge/nonce` + `review.source.json` 封存，真阳性率 100%（`tool-metrics` 4/4，`admin` 2/2） |
| **底线 4**：交付状态客观可审计 | 部分达标 | `admin` `finalCodeTreeOid` (`c50ef903`) 与 commit `cc9f05a` 18/18 文件零差异；`tool-metrics` 出现 `qa check` 覆写 `microReviews` 及 `ship` 后重跑未重封 |
| **预算 1**：核心 ≤2,000 LOC / <50 正则 | 达标 | `tooling/scripts/qa/` 实测 **1,587 LOC**（`cli 163 / core-git 326 / falsify 620 / review-once 478`），合同测试 `vNext2-Contract-1` 通过 |
| **预算 2**：阶段 6 审查 ≤15 分钟 | 达标（踩红线） | `tool-metrics` 9.7 + 0.7 = **10.4 min**；`admin` 10.2 + 4.8 = **15.0 min** |
| **预算 3**：中途授权弹窗 0 次 | 达标（阻塞转移） | 审查期 0 次轮次弹窗；但 `admin` 阶段 3B 因全量基线既有红灯触发提问，造成 **56.0 min** 用户阻塞（占用户等待 91.5%） |
| **预算 4**：单特性状态 <30 KB | **表面达标，二阶膨胀转移** | `_qa/state.json` 仅 6.6 KB / 7.2 KB；但目录总计膨胀至 **494.9 KB**（`tool-metrics`）与 **1,422.7 KB**（`admin`，其中 `evidence/baseline-full-web-tests.log` 占 **921.9 KB / 63.3%**，含 140 KB 纯 ANSI 色码），`_qa/review-package.md` 达 **126.5 KB / 149.2 KB** |
| **拍板 1**：零台账 + `@spec(US-x)` 锚点 | 半落地 | `qa-plan` 与 `coverage.units` 已彻底消灭，但 `@spec(US-x)` 锚点 0 落地且无 AST 门禁 |
| **拍板 2**：结构化裁剪不截断 Diff | **体积转移退化** | `code-only.diff` 仅 36.7 KB / 60.8 KB，但 90 KB 软预算把全部源码全文（78.3 KB / 77.6 KB）再贴一遍，与 `-U8` Diff 双重重复 |
| **拍板 3**：单轮封顶 + 定点微复核 | 达标（OID 抖动返工） | 全量严格 1 轮；`admin` 因微复核后补代码导致 `codeTreeOid` 变化，重做第 2 轮微复核（+2.8 min） |
| **拍板 4**：核心零私货 + 规则下沉插件 | 达标 | 核心 0 私货；本仓 `qa-rules.mjs` 漏掉 Checkbox/Switch 触控规则 |
| **拍板 5**：单包变异门禁 + 反 fail-open | **性能与体验退化** | 串行跑 12–19 个变异耗时 **13.0–17.0s**（每次冷起 `vitest` + `cp -r`），且不输出存活行号导致人工写 4 个 `/tmp` 排查脚本 |
| **拍板 6**：ADR 约束自动注入 | 达标 | 两特性均自动注入关联 ADR（8.7 KB / 8.9 KB），成功支撑 F1 方向性拦截 |
| **拍板 7**：红→绿双槽 + 多 worktree 缓存 | 存在实现缺陷 | `sh -c` 导致 `scriptSha='none'` 覆写 `firstFail`；`qa ship` 未复用 `qa check` 同树证据；`pnpm build` 写坏 `.next` 造成 ~210s dev 重启税 |

### 1.3 端到端关键路径瀑布与 Amdahl 100x 物理下限测算

| 阶段 | 单次冷跑实测墙钟 | 全流程累计墙钟（9–13 轮迭代） | 典型体积 | 100x 架构处置 |
| --- | --- | --- | --- | --- |
| 基线全量 Web 测试 | 22.51 s（`admin`） | 22.51 s（因既有红灯被排除） | 921.9 KB（63.3%） | **彻底消灭**：改为增量 affected + 既有红灯清单 |
| `qa check` Git/AST/选测 | 0.44 s（OID 42ms + AST 215ms + resolveTests 155ms） | ~4–6 s | — | **常驻化**：Daemon 内存索引压至 **< 10 ms** |
| `qa check` lint + typecheck + affected_tests | 3.3–3.9 s（并行受 `pnpm typecheck` 支配） | ~35–50 s | 125–175 KB | **常驻化 + 增量**：TS LS + ESLint API 压至 **< 120 ms** |
| `qa check` 变异门禁 | **13.05–16.98 s**（串行 + `cp -r`） | **~100–200 s** | — | **换架构 + 增量缓存**：轻量 Overlay + 6w 并行 + 内容哈希缓存压至 **0.36–1.87 s** |
| `qa check` 浏览器探针 | **6.6–25.1 s**（桌面+移动） | ~55–100 s | 6–16 KB | **常驻浏览器会话 + 按需触发**：仅 UI/路由改动触发 |
| `qa ship` 交付命令 | **25.6 s**（受 `pnpm build` 支配） | 25.6–48.6 s + **~210 s** dev 重启税 | 36–57 KB | **跨阶段复用 + 隔离构建**：复用同树 check 证据，`.next-qa-build` 零 dev 破坏 |
| 审查包生成 | < 0.1 s | < 0.2 s | **126.5–149.2 KB** | **结构化瘦身**：Diff-Aware 符号切片压降 50%–57% |
| **外部 LLM 独立审查 + 微复核** | **623 s / 900.4 s**（10.4–15.0 min） | **623–900.4 s**（占纯 QA **72%–92%**） | 5–12 KB | **物理下限所在**：压成 Single-Shot 仍有 **15–45 s** 下限，须借 `1B` 分级路由突破 |

**Amdahl 算术证明**：
- 以 `admin-user-batch-deletion` 全流程纯 QA 墙钟 $T_{\text{total}} = T_{\text{det}}(350\text{s}) + T_{\text{llm}}(900.4\text{s}) = 1,250.4\text{s}$ 为基线，100x 目标为 **≤ 12.5s**。
- 仅压缩 $T_{\text{det}}$ 到极限（3.5s），总加速比上限被锁死在 $1,250.4 / (3.5 + 900.4) = \mathbf{1.38\times}$。
- 将独立审查从 **26–39 轮串行 Agentic Tool-Call Loop**（~600s）重构为 **1–2 轮 Single-Shot 结构化审查**，可将 $T_{\text{llm}}$ 压至 **~20–45s**（端到端 ~20x–35x），但仍卡在外部大模型单次深度推理的 **15–45s 不可突破物理下限**。
- 引入 **`1B` 高危同步 + 低危异步分级路由**后：占日常迭代主体的低危改动本地交付仅需 **3–8s（真 100x+）**，高危改动在 **30–60s（~20x–30x）** 内完成同步独立审查，兼顾极限速度与零漏网底线。

---

## 第二部分：隔离原型实测结果汇总

所有实验均在 `/tmp/qa-100x-proto` 与独立 `git clone` 副本上完成，主工作树零修改。

| 实验项 | 基线实测 | 隔离原型实测 | 实测加速倍数 | 缺陷召回与回归验证 |
| --- | --- | --- | --- | --- |
| **变异门禁（冷跑）** | `tool-metrics` 13,800.8 ms / `admin` 16,979.0 ms / `Falsify-5` 4,236.2 ms | `tool-metrics` **1,028.3 ms** / `admin` **1,868.7 ms** / `Falsify-5` **564.9 ms** | **7.50x–13.42x** | 击杀率 **12/12、19/19、3/3**，0 逃逸，输出 `survivors[]` |
| **变异门禁（热迭代，改 1 文件）** | `tool-metrics` 13,800.8 ms / `admin` 16,979.0 ms | `tool-metrics` **377.9 ms** / `admin` **363.4 ms** | **36.52x–46.72x** | 4/5 未改动文件 0ms 内容哈希命中，击杀率 100% 持平 |
| **TS LanguageService Daemon** | `pnpm typecheck` 3,327 ms | 热查 5 变更文件 **67.7 ms**（单文件 106.3 ms） | **49.2x** | 进程内增量语义检查，零子进程冷启动 |
| **ESLint 进程内 Daemon** | `pnpm lint` 1,868 ms（冷跑） | 内存热查单文件 **13.5 ms** | **138.4x** | 规则与配置与项目完全一致 |
| **`resolveTests` + Diff AST** | `resolveTests` 154.8 ms + `AST` 143.0 ms | `resolveTests` **3.55 ms** + 单文件 `AST` **1.0 ms** | **43.6x–143x** | 内存反向索引 + 增量文件解析 |
| **Diff-Aware 审查包瘦身** | `tool-metrics` 126,510 B / `admin` 149,225 B | `tool-metrics` **54,812 B（-56.7%）** / `admin` **75,623 B（-49.3%）** | **1.97x–2.31x 瘦身** | `code-only.diff` **100% 未截断**；`admin` 缺陷关键符号 4/4，`tool-metrics` 3/4（补入跨 hook 状态关联后达 4/4） |
| **零 fail-open 守卫** | `ddf0904f`/`c6c24c9c` 含 FAIL 但 `exit 0`；`sh -c` `scriptSha='none'` | 两份历史日志均强制判 `effectiveExit=1`；`scriptSha` 精确产出 `aed30179978ee9e1` | 100% 拦截 | 彻底封堵浏览器假绿与改脚本命旧缓存 |
| **隔离克隆全量单测 + 静态盲测** | `qa-vnext2-*.test.mjs` 5,556 ms / `eval-blind-vnext2` 439 ms | **23/23 全通过（0 fail）** 耗时 **2,696 ms** / `eval-blind-vnext2` **exit 0 / 340 ms** | **2.06x** | 静态精准检出 `WEAK_ASSERTION` + `DEAD_EXPORT`（100% 召回）；同时暴露原 `Falsify-5` 硬编码 `.git/index` 不兼容 worktree |

---

## 第三部分：正式架构落地方案（已对齐 `1B + 2A + 3B`）

继续严守 ADR-0077 物理红线：**核心项目无关引擎 `tooling/scripts/qa/` 总量 ≤ 2,000 LOC、正则 < 50 条、本仓私货 0 处、模块严格无环。**

### 3.1 模块拓扑与职责变更

```text
tooling/scripts/qa/              # 100% 项目无关通用核心（目标 ~1,750–1,900 LOC，严格 ≤2,000 LOC）
├── core-git.mjs                 # 单 OID 快照、diff-tree、worktree 隔离 + 文件级 blobOid 提取 + state 字段级深合并
├── daemon.mjs (新增或内聚于 falsify) # 本地按需拉起、闲置自动退出的 Unix Socket 常驻 Worker（TS LS / ESLint / 测试依赖图 / DEAD_EXPORT 反向索引）
├── falsify.mjs                  # Diff-Scoped AST + 轻量 Symlink Overlay 并行变异 + 跨 OID 内容寻址缓存 + survivors[] + 浏览器日志零 fail-open 守卫 + sh -c scriptSha 穿透
├── review-once.mjs              # Diff-Aware 审查包瘦身 + 1B 高危路由判定 + 异步审查派发/回执校验 + 增量微复核（仅目标文件受触及才重跑）+ 跨阶段同 OID 证据复用 + 2A 条件免构建
└── cli.mjs                      # init / check / review / ship + daemon 生命周期管理（透明降级：Daemon 不可用自动回退冷执行）

# 项目级扩展（本仓私货集中于此）
tooling/scripts/qa-rules.mjs          # 补齐 Checkbox/Switch 触控规则 + 高危路径触发器插件 + 条件免构建判定 + NEXT_DIST_DIR 隔离构建注入
tooling/scripts/qa-browser-helper.mjs # assertTouchTargets44 默认选择器扩展至 input[type="checkbox"], [role="checkbox"], [role="switch"]
apps/web/next.config.ts               # 支持 process.env.NEXT_DIST_DIR（默认 .next，QA 构建走 .next-qa-build）
```

### 3.2 六项核心重构设计细节

#### 1. 常驻 QA Daemon（透明加速 + 零入侵降级）
- **通信与生命周期**：按仓库路径哈希监听 `/tmp/qa-daemon-<repoHash>.sock`，首次 `qa check` 自动后台拉起，闲置 10 分钟自动退出；若连接失败透明降级为进程内执行，绝不阻塞 CLI。
- **内存驻留能力**：
  - `ts.createLanguageService` 维护文件版本号缓存，收到 `check` 时只对变更文件及直接引用方增量跑 `getSyntacticDiagnostics` / `getSemanticDiagnostics`（~68 ms）。
  - 进程内 `ESLint` 实例常驻，仅 lint 本次 `changedFiles`（~13.5 ms/文件）。
  - 内存维护 `testContentCache`（`resolveTests` ~3.55 ms）与 `repoIdentIndex`（`DEAD_EXPORT` 仅增量更新变更文件，彻底消灭每次全仓读盘 400+ 文件）。

#### 2. 变异门禁重构（轻量 Symlink Overlay + 并行 Worker + 跨 OID 内容缓存）
- **零整包拷贝**：以 `makeLightOverlay(relInPkg)` 取代 `cp -r apps/web`，仅沿目标文件路径逐层创建目录，其余兄弟目录/文件全部符号链接，创建成本 < 2 ms。
- **并行 + Tier-1 优先 fail-fast**：所有待测变异打平为作业队列，由 `min(6, cpus)` 并发 Worker 消费；每个变异先跑 Tier-1 主测试文件，击杀即止，仅存活时补跑其余关联测试。
- **跨 OID 内容寻址增量缓存**：落盘于 `_qa/mutation-cache.json`（或 Daemon 内存 + 持久化），缓存键为 `sha256(fileBlobOid, sortedTestFilesBlobOids, changedLinesHash)`；开发期改 1 个文件时，其余未改动文件 0 ms 直接复用。
- **精准存活体定位**：`mutationSummary.details[]` 必含 `survivors: Array<{ line, from, to }>`，并去除 ANSI 色码，彻底消灭人工写临时脚本排查。

#### 3. 零 fail-open 硬防线（封堵全部 3 处实测漏洞）
- **浏览器日志内容强校验**：`runCommandCached` 在 `kind === 'browser'` 时，即使子进程 `exitCode === 0`，若输出命中 `(?:^|\n)\s*(?:\[[^\]]+\]\s*)?FAIL\b` 或未命中任何 `PASS\b`，一律强制将 `effectiveExit` 置为 `1` 并记入 `BROWSER_SILENT_FAIL_OPEN`，阻断 `qa check` 与 `qa ship`。
- **`scriptSha` 穿透 `sh -c`**：对 `argv.join(' ')` 扫描所有可读 `.mjs/.cjs/.ts/.js` 路径计算联合哈希；同时日志文件命名纳入 `firstFail` 保护（不覆写既有 `firstFail` 指向的历史日志文件）。
- **`writeState` 字段级深合并**：`review`、`microReviews` 按槽位合并，已落盘的 `sealedAt`/`verdict` 绝不被后续 `qa check` 覆盖。
- **触控规则补齐**：`qa-rules.mjs` 的 `INTERACTIVE_TAGS` 补齐 `Checkbox`、`Switch`、`input`（`type="checkbox"|"radio"`）及 `role="checkbox"|"switch"`；`qa-browser-helper.mjs` 的 `assertTouchTargets44` 默认选择器同步补齐。

#### 4. Diff-Aware 审查包瘦身 + Single-Shot 审查协议
- **彻底消除全文重复**：保留 **100% 完整未截断的 `code-only.diff`**（守住 ADR-0072），废除 90 KB 整文件源码全文重复内联；改为由 AST 提取 **未在 Diff hunk 内但与变更行共享 state/setter/hook/helper 的同文件兄弟处理器**（确保 `handleToolSaved`、`handleBatchDelete`/`handleContinueDelete` 等 100% 可见），并将审查包体积压降至 ~50–75 KB。
- **审查期 Tree-Freeze 与增量微复核**：`qa review` 封存前若工作树 `codeTreeOid` 漂移立即提示，避免子代理白跑；`qa ship` 校验微复核时，若 `microSlot.codeTreeOid → finalCodeTreeOid` 的有效代码 delta **未触及该 finding 的目标文件及直接导入方**，允许复用已封存的 `verdict: "fixed"`，消除 `admin` 式整轮重做。

#### 5. 拍板 `1B`：独立 LLM 审查的高危同步 / 低危异步分级路由
由机器在 `qa review` / `qa ship` 自动判定，**0 主观裁量**：

- **强制同步 Single-Shot 独立审查（满足任一条即触发，目标 ~30–45s）**：
  1. `lastCheck.uncoveredUiFiles.length > 0` 或 `lastCheck.outOfScopePackages.length > 0`（存在无变异覆盖的 UI/路由/跨包代码）；
  2. 变更文件触及 API 路由（`src/app/api/**`）、鉴权/中间件/安全配置、或数据库写操作/Schema（`prisma/`、`packages/db/**`）；
  3. 变更文件触及弹窗/浮层/全局状态机（`Dialog`/`Modal`/`Drawer`/`Sheet`/`stores/` 或全局 `addEventListener`）；
  4. `spec.md` 引用了任何 `ADR-xxxx`（需要跨文档方向一致性核对）。
- **低危快速通道（上述 4 条全部未命中 → 确定性门禁通过后直接放行，本地闭环 3–8s，达成 100x+）**：
  - `qa ship` 写入 `reviewMode: "async-low-risk"` 与 `verdict: "READY_PENDING_ASYNC_REVIEW"`，同时后台派发异步 Single-Shot 审查；
  - 若异步审查检出 `blocking` / `high-risk`，写入 `_qa/async-review-alert.json` 并阻止最终合并/发布；若 0 阻断则自动升格为 `READY`。

#### 6. 拍板 `2A`（条件免构建）与 `3B`（废除 `@spec(US-x)`）
- **隔离构建 + 跨阶段复用（`2A`）**：
  - `apps/web/next.config.ts` 增加 `distDir: process.env.NEXT_DIST_DIR || '.next'`（先核验 `output: 'standalone'` 与 Dockerfile 路径仅在生产未设该环境变量时走默认 `.next`，零部署影响）。
  - `qa ship` 对当前 `finalCodeTreeOid` 上已在 `qa check` 通过的 `typecheck`、`lint`、`affected_tests`（及其子集 vitest 交付命令）直接复用证据，零重复执行。
  - `qa ship` 执行 `pnpm build` 时自动注入 `NEXT_DIST_DIR=.next-qa-build`，彻底消灭 ~210s dev 重启税；若本次 `changedFiles` **全部为测试文件、文档（`*.md`）或 `tooling/` 脚本**（不触及 `apps/` 与 `packages/` 运行时源码），自动标记 `buildExemption: "AUTO_NON_RUNTIME_ONLY"` 免除 build。
- **彻底废除 `@spec(US-x)` 锚点（`3B`）**：
  - 修订 ADR-0077（或新增 ADR-0081 增量修订）、`docs/agents/qa-workflow*.md`、`.claude/skills/{qa-test-planner,implement,code-review,setup-qa-workflow}/`，删除 `@spec(US-x)` 注释锚点要求，统一以「变异击杀率 + 浏览器探针 + 高危 Single-Shot 独立审查对照 `spec.md`」作为唯一覆盖证据。
  - 同步清理 `qa-test-planner` 中跑全量 `pnpm --filter @repo/web test` 落盘 922 KB 基线日志的旧习惯，改为只跑受影响单测并引用已知既有红灯清单。

---

## 第四部分：分阶段实施顺序与验收标准

### 实施顺序（3 个原子批次，每批独立可回滚）
1. **Batch 1（零 fail-open + 并行增量变异 + 跨阶段复用）**：改造 `falsify.mjs`、`core-git.mjs`、`review-once.mjs`、`qa-rules.mjs`、`qa-browser-helper.mjs` 及 `apps/web/next.config.ts`；修复 `Falsify-5` 的 worktree 兼容性（用 `git rev-parse --git-path index` 替代硬编码 `.git/index`）；同步更新 `setup-qa-workflow` 镜像脚本。
2. **Batch 2（常驻 QA Daemon + Diff-Aware 审查包 + `1B` 分级路由）**：落地透明按需拉起的本地 QA Daemon（TS LS + ESLint + 内存索引）、Diff-Aware 兄弟符号切片审查包与 `1B` 高危同步 / 低危异步状态机。
3. **Batch 3（`3B` 文档与技能收口 + 全量验收）**：清理 `@spec(US-x)` 规范残留、修订 ADR、跑完所有单测与真实需求对照验收。

### 验收硬指标（全部必须实测达标）
1. **物理预算**：`tooling/scripts/qa/` 核心总量 **≤ 2,000 LOC**、正则 **< 50 条**、本仓私货 **0 处**、`vNext2-Contract-*` 全部通过。
2. **性能指标（本机实测）**：
   - 开发期热迭代 `qa check`（改 1 文件，含 TS + ESLint + AST + 增量变异）：**< 1.0 s**（较原 ~18s 压降 **> 18x**，较全流程多轮迭代压降 **> 40x**）；
   - 冷跑并行变异门禁：`tool-metrics` **< 2.0 s**、`admin` **< 3.0 s**（较原 13–17s 压降 **> 8x**）；
   - 低危改动端到端本地 `qa ship`：**≤ 8 s（较原 10–15 min 达成 100x+）**；
   - 高危改动同步 Single-Shot 审查包体积较原降 **≥ 45%** 且 `code-only.diff` **0 截断**；
   - `pnpm build` 交付后，运行中的 `next dev` 静态资源 **0 次 404**（重启税归零）。
3. **质量与零 fail-open 指标**：
   - 新增单测覆盖：浏览器 `exit 0` 含 `FAIL` 强制拦截、`sh -c` `scriptSha` 穿透、`writeState` 不覆写 `microReviews`、`survivors[]` 精确输出、Checkbox/Switch `<44px` 静态与浏览器双拦截、`1B` 高危触发器矩阵、隔离 build 与非运行时自动豁免；
   - `tooling/scripts/__tests__/qa-vnext2-*.test.mjs` 全量通过（0 fail / 0 skipped）；
   - `eval-blind-vnext2.mjs --verify-static` 100% 静态召回，且在 `tool-metrics` 与 `admin` 两需求树上变异击杀率保持 **12/12** 与 **19/19** 零下降。
