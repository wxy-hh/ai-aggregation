# 0081. QA 工作流 vNext² 加固与加速修订（零 fail-open 封堵、安全 CoW 并行变异与 Co-Mutator 审查瘦身）

* **状态**：**已采纳（Accepted · 2026-12-09，增量修订 ADR-0077）**
* **日期**：2026-12-09
* **范围**：`tooling/scripts/qa/{cli,core-git,falsify,review-once}.mjs`、`tooling/scripts/{qa-rules,qa-browser-helper}.mjs`、`apps/web/next.config.ts`、`turbo.json`、`.gitignore`、`infra/docker/deploy.sh`、`tooling/scripts/clean.sh`、`CLAUDE.md`、`docs/agents/qa-workflow*.md`、`.claude/skills/`
* **关联**：增量修订 **ADR-0077**（Schema 6 四模块核心引擎与项目级规则插件）；全部保留其 **≤2,000 LOC / <50 正则 / 4 模块严格无环 / 本仓私货 0 处 / 100% 宿主无关 / 绝不截断 `code-only.diff`** 物理红线。

## 背景与双报告一手审计裁决

基于 `tool-metrics-single-fetch`（`9ac22f7f`）与 `admin-user-batch-deletion`（`55db5738` / `c50ef903` / `cc9f05a`）两项真实特性的机器落盘产物与两份独立审计报告，回到一手源码与隔离原型实测后确认：

1. **8 处机制级 fail-open 与双触控盲区成立**：
   * 浏览器探针脚本未将 `failed` 传播到退出码导致含 `FAIL` 日志仍 `# exit: 0`；
   * `ship` 态 2 仅校验「任意一条当前树通过的浏览器探针」，未绑定对应 `finding.id`；
   * `sealMicroReview` 用封存时刻 `codeTreeOid` 覆盖派发时 OID，可认证未审阅的代码树；
   * 同 `cacheKey` 覆写 `firstFail` 日志、重复 `qa review` 覆写 `dispatchedAt`、`sh -c` 下 `scriptSha` 退化为 `'none'`；
   * `--fresh-browser` 透传击穿 `typecheck/lint/affected_tests` 全部缓存；
   * `codeTreeOid` 不含作用域外测试文件导致同一代码树因作用域外测试差异出现 `12/0 ↔ 9/3` 不可复现漂移；
   * `qa-rules.mjs` 与 `qa-browser-helper.mjs` 默认均漏检 `Checkbox` / `Switch` / `input[type="checkbox"]` `<44px` 触控热区。
2. **Symlink Overlay 假击杀证伪**：隔离对照实验证实，将测试文件符号链接回原仓在 Vitest 4 下会触发 `Cannot find module '/@fs/...'`，使未变异原代码即报 `exitCode=1`，将逃逸变异体误判为 100% 击杀（致命假击杀 fail-open）。同时 `fs.link` 硬链接会更新源文件 `ctime`，并发下会扰动 `.git/index` stat 缓存；改用 `fs.copyFile(..., COPYFILE_FICLONE)` 零拷贝 CoW 克隆（失败自动降级普通拷贝）+ 写变异前 `rm` 独立 inode，既保 `ctime` 不变又无假击杀。
3. **常驻 Daemon 延后决策**：最小 TS LS + ESLint Daemon 原型虽可压缩热查单文件耗时，但在 pnpm 虚拟存储软链下产生了与 `pnpm typecheck` 不一致的 6 条假报错，且生产级需 ~260–320 LOC，会击穿 `≤2,000 LOC` 核心预算而边际收益仅 ~0.5–1.0s（三路并发受 `affected_tests` 支配），故不纳入核心引擎。

## 采纳决策（对应用户最终拍板组合 `1C + 2B + 3D + 4B + 5A + 6A`）

### 1. 先止血（全量封堵 8 处 fail-open 与触控双盲区）
* **浏览器零 fail-open 守卫**：`kind === 'browser'` 时即使子进程 `exitCode === 0`，若输出为空、命中 `FAIL` / `失败项` 或 `x/y 通过` 分子 `<` 分母，一律强制置 `effectiveExit = 1`；`qa-browser-helper.mjs` 补齐 `Checkbox`/`Switch`/`input[type="checkbox"]` 选择器（兼容外层 `label` 扩区）并导出 `runBrowserProbe()`，`qa-rules.mjs` 同步补齐静态规则。
* **状态与凭据防覆写**：新增 `writeStateMerged` 防并发 RMW 竞态；同 `codeTreeOid` 重调 `qa review` 不覆写 `dispatchedAt`；`sealMicroReview` 强制校验 `currentOid === slot.codeTreeOid`（否则抛 `MICRO_TREE_DRIFTED`）；新 `codeTreeOid` 重跑 `qa ship` 前归档旧 `ship-receipt.json`；`firstFail` 日志路径受保护不可覆写。
* **`scriptSha` 与缓存精确化**：`computeCommandScriptSha` 穿透 `sh -c` 复合串提取全部脚本哈希；`--fresh-browser` 仅穿透 `kind === 'browser'` 缓存；`cli.mjs` 支持 `--and-run` 单次登记多探针。
* **拍板 `6A`（浏览器探针显式绑定 `finding.id`）**：`ship` 态 2 核验 `browser-probe` 时，要求通过的探针日志存在含对应 `finding.id` 的 `PASS` 行，否则报 `BROWSER_PROBE_FINDING_UNBOUND`。
* **拍板 `3D`（关联脏文件越界才红，无关并发改动放行）**：`qa check` 仅拦截本特性直接关联的测试、本地直接导入文件与交付命令引用脚本（未纳入 `scopes` 即红灯阻断）；同目录其他会话的无关脏文件绝不删除、绝不阻断，仅作只读记录；`--accept-dirty` 显式记录 `dirtyBaselineFiles` 到状态与审查包。

### 2. 安全确定性提速与拍板 `2B`（隔离构建 + 自动非运行时豁免）
* **安全 CoW 并行变异 + 含测试内容哈希缓存**：以 `COPYFILE_FICLONE` 安全沙箱复用 Worker 池（`min(6, cpus)` 并发）+ Tier-1 主测试优先 fail-fast，输出精确 `survivors[]`；`_qa/mutation-cache.json` 缓存键包含目标文件哈希、变更行与**全部关联测试文件内容哈希**，彻底消除 `12/0 ↔ 9/3` 漂移与同树冗余重跑。
* **跨阶段复用与 `2B` 隔离构建**：`qa ship` 复用当前 `finalCodeTreeOid` 下已在 `qa check` 通过的等价命令结果；`apps/web/next.config.ts` 支持 `NEXT_DIST_DIR`（由 `qa-rules.mjs` 注入 `.next-qa-build` 并联动 `turbo.json` / `.gitignore` / `deploy.sh` / `clean.sh`），彻底消除 `next dev` 重启税；全部变动仅含测试、`*.md` 或 `tooling/`/`docs/`/`.claude/` 非运行时文件时自动标记 `AUTO_NON_RUNTIME_ONLY` 免除构建。

### 3. Co-Mutator 审查包瘦身 + 拍板 `1C` / `4B` / `5A`
* **Co-Mutator Diff-Aware 兄弟切片与过程契约**：废除 90 KB 整文件源码重复内联，保留 100% 未截断 `code-only.diff`，改用 TS AST 提取 `-U8` 宿主函数共享 `useState` 状态对的未改动兄弟处理器与同文件类型契约，并注入 ≤12 次工具调用过程契约。
* **拍板 `1C`**：纯测试/文档/样式改动在 `ship` 时自动跳过独立 LLM 审查（`skipped-non-production-logic`）；触及任何生产逻辑代码一律强制同步单轮独立审查。
* **拍板 `4B`**：微复核封存仍严禁树漂移；但在后续 `ship` 时，若有效变更未触及该 finding 目标文件、一跳直接依赖文件及共享状态/契约目录，允许自动增量复用已封存的 `fixed` 结论。
* **拍板 `5A`**：正式废除全仓命中率为 0 的 `@spec(US-x)` 注释锚点要求，统一以「变异击杀率 + 浏览器探针 + 独立审查对照 `spec.md`」承担覆盖证据，并清理 `qa-test-planner` 全量基线跑习惯（严禁引入既有红灯豁免白名单）。

## 增量修订记录（独立对抗审查第一轮 `REQUEST CHANGES` 后的修复）

首轮独立对抗审查以隔离复现 + 变异测试取证，判定 `REQUEST CHANGES`：4 条 Blocking（`B1`–`B4`）与 6 条 High-Risk。本轮按「先封 fail-open、再收私货与可证伪性」的顺序修复 `B1`–`B4`、`H1`、`H3`、`H4`，`H2`/`H5`/`H6` 显式延后（均已于下文第二轮及第三轮收口）。

### 1. `B1` 多探针登记丢失浏览器零 fail-open 守卫（`cli.mjs` + `falsify.mjs`）
`--and-run <label> -- <cmd>` 此前不携带 `kind`，`falsify.mjs` 沿用缺省 `'check'`，使任何经 `--and-run` 登记的浏览器探针绕过 `BROWSER_SILENT_FAIL_OPEN` 强校验（`exit 0` 含 `FAIL` 仍放行）。修复：`cli.mjs` 解析 `--and-run <label> [--kind <check|browser|build>] -- <cmd>`，**缺省 `kind: 'browser'`（fail-closed）**，非浏览器命令必须显式 `--kind`；`falsify.mjs` 侧对 `extraRuns` 兜底 `kind: r.kind ?? 'browser'`。主 `--run` 的子串推断保持不变以兼容既有用法。

### 2. `B2` `ship` 凭陈旧 `lastCheck` 放行已逃逸变异（`falsify.mjs` + `review-once.mjs`）
`codeTreeOid` 只覆盖 `scopes`，`qa check` 之后被改弱或删除的作用域外关联测试不会改变 OID，`ship` 却直接信任 `lastCheck.passed`。修复：`runCheck` 在 `lastCheck.relatedFileHashes` 落关联测试、本地直接导入与交付脚本的内容摘要；`shipFeature` 在 `SHIP_BLOCKED_UNCHECKED` 之后重算比对并复核关联越界，漂移即抛 `SHIP_BLOCKED_STALE_CHECK`。采用「落摘要 + ship 重算」而非在 `ship` 重跑 `qa check`，避免重复执行变异门禁。

### 3. `B3` `1C` 免审被作用域外生产改动击穿（`review-once.mjs`）
`isNonProductionLogicOnly(changedFromBase)` 只看 `scopes` 内的变更，作用域外的生产逻辑改动可让整特性零独立审查交付。修复：新增 `prodOutside = unrelatedOutside.filter((f) => !isNonProductionLogicOnly([f]))` 并入免审判定；与拍板 `3D`「无关并发改动不阻断 `qa check`」共存——`check` 仍放行，`ship` 拒绝零审查交付。

### 4. `B4` `scriptSha` 退化 `'none'` 时复用旧 PASS（`falsify.mjs`）
`computeCommandScriptSha` 在「存在脚本路径 token 却全部解析失败」（如 `sh -c` 内含 `cd` 与变量）时与「纯内联 `node -e`」同样返回 `'none'`，前者改脚本后仍命中旧 PASS。修复：新增 `sawScriptToken` 区分两种情形——无脚本 token 返回 `'none'`（`argv` 已完整覆盖内容，可缓存），有脚本 token 却全部解析失败返回 `'unresolved'`；`runCommandCached` 以 `scriptKnown = scriptSha !== 'unresolved'` 并入缓存命中条件，对全部 `kind` 生效。

### 5. `H1` 核心模块出现本仓宿主私货（`falsify.mjs` + `review-once.mjs` → `qa-rules.mjs`）
核心 4 模块出现 `pnpm` / `.turbo` / `.next` 硬编码，破坏「100% 宿主无关」。修复：变异沙箱跳过名单改由项目插件 `mutationConfig.sandboxSkip` 提供，`qa check` 复用命令别名改由 `reuseCommandAliases` 提供；核心模块相关 token 归零，并收紧 `vNext2-Contract-1` 私货黑名单（仅 Contract-1 使用含宿主 token 的数组，Contract-3 沿用原数组，因 `qa-rules.template.mjs` 作为项目插件模板合法含 `.next`）。

### 6. `H3` `writeStateMerged` 零覆盖且 `shipFeature` 仍裸 `writeState`（`core-git.mjs` + `review-once.mjs`）
微复核签发路径裸调 `writeState`，会覆盖并发封存的 `review` 与其它 `microReviews` 槽位。修复：改用 `writeStateMerged` 字段级合并写回；同时修正 `writeStateMerged` 自身的语义缺陷——原回补条件 `!draft.microReviews[id]?.sealedAt` 会把「树漂移后故意重签」的未封存槽位误判为「意外丢失」而回滚旧封存槽位，改为仅在草稿**完全丢失该 key** 时回补。新增 `CoreGit-6` 覆盖正向保全与反向故意重签双态。

### 7. `H4` `Falsify-13` 恒真断言（测试侧）
原断言在调用前后读取同一份已被覆写的状态，恒为真，无法证伪 `--fresh-browser` 是否越界穿透非浏览器缓存。修复：改为调用前快照 `unitAtBefore` / `browserAtBefore`，并新增 `browser-ui` 必须被穿透的显式断言。

### 8. 本轮未修复项（显式延后，非回归）
* **`H2`** 变异缓存键遗漏测试传递依赖：仍以「关联测试文件内容哈希」为准，未递归纳入测试自身的传递依赖。
* **`H5`** `deliveryEnv` 注入正则过窄：仅覆盖常见构建命令形态。
* **`H6`** `evaluateBrowserOutput` 关键字覆盖不足：中文失败关键字集合仍有限。
* **`B2` 残留窗口**：`qa ship` 只复核 `lastCheck.relatedFileHashes` 的已记录键集，`qa check` 之后**新增**的作用域外关联测试文件不在复核范围内；新增测试无法把已通过的 `check` 变成假绿（方向上非 fail-open），故本轮不扩大改动。

### 9. 附带修复：引擎自身被误判为过程脚本（`CONDITIONAL_SKIP_IN_SCRIPT`）
本轮实跑 `qa check` 首次暴露 ADR-0081 改动集**无法通过自身门禁**：11 条 `CONDITIONAL_SKIP_IN_SCRIPT`（`falsify.mjs:412/434`、`review-once.mjs:393/399/401`、`qa-rules.mjs:220` 及模板镜像 5 条），且 `prepareReview` 硬门禁（`review-once.mjs:164-166`）拒绝在 `qa check` 非全绿时生成审查包，直接阻塞重新提审。根因是 `isScriptPath` 只按路径含 `scripts/` 判定，把 `tooling/scripts/qa/*.mjs` 引擎自身的正常卫语句误判为「过程脚本静默跳过」；规则本意是拦截验证与探针脚本用条件跳过验证步骤，引擎模块的控制流不属于验证步骤（其中 `review-once.mjs:393/399/401` 是 fail-closed 守卫，返回 `false` 恰恰是拒绝微复核复用）。此前 implementer 与首轮审查均未跑过 `qa check`，故该问题一直未浮现。

修复取**治本方案**：`falsify.mjs` 新增插件字段 `nonProcessScriptPaths`，**仅豁免 `CONDITIONAL_SKIP_IN_SCRIPT` 一条判定**，`AUTH_BYPASS_IN_SCRIPT`、DEAD_EXPORT 与变异门禁对 `isScriptPath` 的其余三处用途保持不变；`qa-rules.mjs` 与 `qa-rules.template.mjs` 声明 `tooling/scripts/qa` 前缀。豁免前缀精确到 qa 家族，`tooling/scripts/` 下 `dev-port.mjs`、`eval-*.mts`、`verify-*.mts` 等真正的过程脚本仍受规则约束；被覆盖的 `qa-browser-helper.mjs` 与 `qa-worktree.mjs` 同属 Contract-5 的 6 脚本镜像集，是引擎模块而非探针脚本。新增 `Falsify-18` 正/反双态用例：回退修复即转红，豁免越界恒真时 `Falsify-18` 与既有 `Falsify-8` 同时转红。

### 10. 红线复核
核心 4 模块 **2,000 LOC**（`cli` 183 / `core-git` 393 / `falsify` 779 / `review-once` 645），`≤ 2,000` 成立但**余量已归零**，后续任何核心改动必须同步压缩；粗口径正则计数 **45**（`< 50`），无环，本仓私货 0 处，6 个脚本与 `setup-qa-workflow` 模板镜像逐字节一致。全量回归 `node --test tooling/scripts/__tests__/qa-vnext2-*.test.mjs tooling/scripts/__tests__/eval-blind-vnext2.test.mjs tooling/scripts/__tests__/qa-browser-helper.test.mjs tooling/scripts/__tests__/qa-worktree.test.mjs` 为 **70/70 通过、0 失败**（连续 3 轮稳定；`.git/index` 摘要在真实构建期间由 `a9d0637c…` 变为 `7bb618a0…`，但同期 `git diff --cached --name-only` 为空，判定为 git 刷新 stat 缓存而非内容变更，故不构成污染）；`eval-blind-vnext2.mjs --verify-static --runs 2` 为 exit 0。

## 第二轮增量修复（首轮审查遗留项全部收口）

首轮报告除 B1–B4 / H1–H6 外还留有 3 条 Optional 与 2 处验证缺口。本轮按授权把**全部遗留项**修完，**不走 qa-workflow 门禁**，以 `node --test` 直接验证。

### 1. H6 浏览器零 fail-open 关键字覆盖不足（`falsify.mjs`）

原 `/(?:^|\n)\s*(?:\[[^\]]+\]\s*)?FAIL\b/` 只认行首或方括号前缀，`FAILED:`（`\b` 在 `FAIL` 与 `E` 之间不成立）、时间戳前缀 `2026-12-09 12:00 FAIL`、`✗ FAIL`、大小写变体 `fAIL` 全部放行。

**先误后纠**：本轮第一版改为 `/(?:^|[^\w])fail(?:ed|ure|s)?\b/i`（大小写不敏感、不要求行首），实跑后证实**过宽会误红真实通过态探针**——仓内 `.scratch/agent-eval-benchmark-dashboard/scripts/tc02-trace-inspector.mjs:29` 无条件打印 `Clicking on failed case item to expand trace...`、`Tests  70 passed | 0 failed` 汇总行、以及 `上游限流 → failed、无附件` 这类中文断言里的 ASCII `failed`，全部会被判为 `BROWSER_SILENT_FAIL_OPEN`。

**终版取「大小写即语义」**：`/\b[fF]AIL(?:ED|URE)?\b|\b[1-9]\d*\s+failed\b/`。依据是仓内实测约定——`createMarker().fail()` 与 `assertNoRateLimit()` 以及全部探针脚本的失败分支一律输出**大写 `FAIL`** 并置非零退出码，而散文与计数一律用小写 `failed`。实测双向全对：`Falsify-20` 的 6 种失败形态（行首、`FAILED:`、时间戳前缀、符号前缀、`fAIL`、非零 `failed` 计数）全红；5 类真实通过态输出（`failed` 散文、`0 failed` 计数、中文断言内 `failed`、`Fail-open`、正常 PASS）全绿。仓内 `kind: browser` 且 `exit: 0` 的历史日志无一份含大写 `FAIL`；两份含 `FAIL` 的旧日志（`browser-admin-batch-delete-*.log`）恰是旧窄正则漏过的真实静默 fail-open（3 条 FAIL + `11/14 通过` + `失败项：`）。

**残留限制（有意接受）**：`ail` 为小写的散文形式（`fail` / `failed` / `Failed` / `Fail-open` 等）与 `0 failed` 计数不拦截，探针必须沿用大写 `FAIL` 标记约定（仓内实测零违规：`.scratch` 探针脚本无任何 `Fail` / `Failed` / `Failure` 标记，`Fail-open` 亦仅出现在 `kind: check` 的交付日志中）。`Falsify-20` 已扩为双向，并经双向变异验证——回退窄正则与回退过宽正则均使 `Falsify-20` 转红，干净基线全绿。

### 2. H5 `deliveryEnv` 注入正则过窄（`qa-rules.mjs`）
原正则只认 `pnpm build` / `pnpm turbo build` / `next build`，`npm run build`、`pnpm run build`、`turbo run build`、`pnpm --filter @repo/web build` 全部拿不到 `NEXT_DIST_DIR`，隔离构建失效并写坏开发服务器的 `.next`。改为 `/\b(?:npm|pnpm|yarn|bun)\b[^\n|;&]*\bbuild\b|\bnext\s+build\b|\bturbo\s+run\s+build\b/`，`[^\n|;&]*` 阻止跨 shell 分隔符误匹配。新增 `Falsify-22` 正反双态。

### 3. H2 变异缓存键遗漏测试传递依赖（`falsify.mjs`）
`fKey` 的 `testHashes` 只覆盖 `target.tests`（直接测试文件），改测试 import 的 helper 不改变键，仍命中旧缓存。修复为抽出共用解析器 `resolveLocalImports`（原 `collectDirectRelatedFiles` 的内联逻辑，抽出后核心净减 3 行），在 `runMutationGate` 内对测试文件做**最多 3 跳**的本地导入 BFS，把闭包内容哈希并入 `testHashes`。新增 `Falsify-21`：冷跑执行 → 同树命中缓存 → 只改 `src/fixture.ts` 必须真实重跑。

### 4. B2 残留：`ship` 未复核新增关联文件（`review-once.mjs`）
`shipFeature` 只复核 `lastCheck.relatedFileHashes` 的**已记录键集**，check 之后新增的作用域外关联测试不在其中。修复为在陈旧门禁前重算 `freshRelated = collectDirectRelatedFiles(root, featureDir, 未删除变更集, loadedPlugin)`，把 `added = freshRelated ∉ relatedHashes` 并入 `SHIP_BLOCKED_STALE_CHECK` 判定，并把 `freshRelated` 一并传给 `findRelatedDirtyOutsideScopes`。**注意**：`changedFromBase` 本身不过滤删除状态（`isNonProductionLogicOnly` 依赖删除项做 1C 判定），只有传给 `collectDirectRelatedFiles` 的参数过滤 `status !== 'D'`。新增 `ReviewShip-12`，并把新增测试**提交后再 ship**，确保只有 `added` 能拦下（未提交时会被 `relatedOutside` 兜住，无法隔离该缺陷）。

### 5. O1 变异沙箱复制 dotenv 且目录权限过宽（`falsify.mjs`）
`cloneDirSafe` 不过滤 dotenv，沙箱目录 mode 755、`.env.local` mode 644，Linux CI 的 `/tmp` 是真实暴露面。修复取 `mkdir(dst, { recursive: true, mode: 0o700 })`，实测沙箱目录 mode 为 **700**，同用户外的进程无法穿越。**未**采用「跳过 `.env*`」方案：本仓 `apps/web/.env.local` 真实存在，沙箱内的 vitest 依赖它，跳过会让变异结论失真。

### 6. O2 微复核影响域删除场景无法失效（`review-once.mjs`）
`isMicroImpactUntouched` 用 `readFile(...).catch(() => '')`，被删除的文件读成空串使 `hasStemImport` 恒 false，失效只剩一条检测路径。修复为 `.catch(() => null)` + `if (targetTxt === null) return false` 与 `if (fTxt === null) return false`，删除或不可读一律 fail-closed。**未**改用 `git cat-file` 读 tree OID：`finalCodeTreeOid` 由 `computeCodeTreeOid(root, state.scopes)` 从工作树构建，作用域内路径的工作树内容与该 OID 等价，而作用域外路径在 tree 中不存在，改用 tree 读取会让 4B 增量复用被无条件拒绝。新增 `ReviewShip-13` 覆盖关联文件删除、目标文件删除、目标文件自始不存在三种情形。

### 7. O3a 测试口径与实现矛盾（测试侧）
`Falsify-15` 标题与断言消息仍写「安全硬链接并行变异」「硬链接沙箱」，实现早已改为 `COPYFILE_FICLONE`。已改为「安全 CoW 拷贝并行变异」「CoW 拷贝沙箱」。

### 8. M17 `firstFail` 日志保护零测试覆盖（测试侧）
首轮 M17 变异（`if (prev?.firstFail?.log === logRel)` → `if (false)`）不转红，原因是 `Falsify-12` 改脚本导致 `cacheKey` 变化、绕开了该分支。新增 `Falsify-19`：用**非脚本扩展名**的 `marker.txt`（不参与 `scriptSha`）在同 `cacheKey` 下制造不同输出，配合 `freshBrowser` 强制重跑，断言 `firstFail` 日志仍保留首轮现场且重跑日志落到独立文件。

### 9. ReviewShip-8 隔离构建未跑真实 `next build`（实测补齐）
原单测是手工写污染内容再调还原函数的自证式验证。本轮实跑真实构建：调 `deliveryEnv` 注入 `NEXT_DIST_DIR=.next-qa-build` → 调 `beforeDelivery` 取还原函数 → `pnpm --filter @repo/web build`（**exit 0，30.4s**）→ 调还原函数。实测结论：`apps/web/tsconfig.json` 与 `apps/web/next-env.d.ts` 摘要**零改动**、`.next` 目录签名与 mtime **零改动**、`.next-qa-build` 已生成且被 `.gitignore:12` 忽略、验证后已清理。

### 10. 本轮新增回归与变异证据
新增 6 条测试（`Falsify-19`–`Falsify-22`、`ReviewShip-12`、`ReviewShip-13`），全量回归由 64 升至 **70/70**。变异复核（干净基线 35/35 全绿，仅撤回生产侧）：H6 → `Falsify-20` 转红（**双向**：回退首轮窄正则与回退本轮过宽正则均转红）；H2 → `Falsify-21` 转红；O2 目标守卫 → `ReviewShip-13` 转红；O2 关联守卫 → `ReviewShip-13` 转红；B2 残留 `added` 门禁 → `ReviewShip-12` 转红；M17 → `Falsify-19` 转红；H5 因测试直读真实 `qa-rules.mjs`、副本变异无效，改用临时改真文件验证（`Falsify-22` 转红）后还原。

### 11. 仍未收口项
* **H6 的大小写约定依赖**：`ail` 为小写的散文形式与 `0 failed` 计数有意不拦截，探针必须沿用大写 `FAIL` 标记；新增探针若改用小写标记且 `exit 0`，该门禁拦不住。
* **H2 的跨包盲区**：`resolveLocalImports` 只解析相对路径与 `@/` 别名，`@repo/*` 跨包导入仍不解析，改跨包 helper 仍可能命中旧缓存。
* **O2 的影响域深度**：仍只查一跳 basename，未做传递解析（改严会让 4B 增量复用几乎永不成立，风险大于收益）。
* **B2 残留对 `spec.md` 敏感**：`collectDirectRelatedFiles` 会解析 `spec.md` token，check 与 ship 之间编辑 `spec.md` 会让 `added` 非空并触发 `SHIP_BLOCKED_STALE_CHECK`。属预期 fail-closed，但尚无测试钉住。
* **H2 BFS 成本未实测**：在 `targets` 循环内逐 target 执行、3 跳、文件数无上界，12–19 个 target 场景下未计时。
* **LOC 预算已用满**：核心 4 模块正好 2,000 行，任何后续核心改动必须同步压缩，否则 `vNext2-Contract-1` 立即转红。

## 第三轮交叉审查收口（R1–R7 全量补齐）

针对第二轮交叉独立审查（7 组隔离反例复现）定位到的 3 条 High-Risk 遗漏与 4 条边界缺口，一次性收口完毕：

1. **`R1`（`H6` 部分通过双向修复，`falsify.mjs`）**：废弃仅查首个「通过」位置的 `indexOf('通过')` + `lastIndexOf('/')` 手写切片，改为全局匹配 `(\d+)\s*\x2f\s*(\d+)\s*(?:项|条)?\s*通过` 与 `通过\s*[:：]?\s*(\d+)\s*\x2f\s*(\d+)`，同步封堵前置「通过」漏放及普通分数误杀正常 `PASS`，净省 2 LOC 与 1 条粗正则。
2. **`R2`（`nonProcessScriptPaths` 路径边界收紧，`falsify.mjs` + `qa-rules.mjs` + `qa-rules.template.mjs`）**：`relPath.startsWith(p)` 改为严格段边界匹配 `relPath === n || relPath.startsWith(n + '/')`，插件与模板清单显式列明 `tooling/scripts/qa` 与内置工具脚本，阻止 `qa-*.mjs` 自定义过程脚本被越界豁免。
3. **`R3`（`B2 + H2` 传递依赖深口径对齐，`falsify.mjs`）**：抽出共用 `expandLocalDeps(root, seeds, 3)`，`runMutationGate` 与 `collectDirectRelatedFiles` 统一展开测试文件 3 跳本地导入闭包（`collectDirectRelatedFiles` 过滤已在 `changedFiles` 内的源码本身），封堵「`check` 后改弱测试 helper 并提交，`ship` 仍放行逃逸变异」组合绕过。
4. **`R4`–`R7`（工程与边界收口）**：
   * `qa-rules.mjs` 的 `deliveryEnv` 补充 `turbo build` 直呼并排除 `vitest`/`jest` 测试命令误匹配；
   * `computeCommandScriptSha` 改为任一本地脚本 token 解析失败（如 `sh -c` 中部分 `cd`）即返 `'unresolved'` 禁复用缓存，同时放行 `http:`/`https:` URL 中的 `.js`；
   * `cli.mjs` 拦截 `--and-run <label> --` 空命令体并给出清晰提示；`resolveLocalImports` 支持 ESM `.js` → `.ts`/`.tsx`/`.mts`/`.cts` 映射；
   * 精简 `falsify.mjs` 末尾与 `writeStateMerged` 重复的状态合并判断，清理测试中 1 处残余混写英文注释。
5. **最新验收核查**：核心 4 模块 **1,999 LOC**（`cli` 184 / `core-git` 393 / `falsify` 777 / `review-once` 645）、粗正则 **44**（`< 50`）、无环、本仓私货 0 处、6 份脚本镜像逐字节一致；全量回归 **71/71 通过**，`eval-blind-vnext2.mjs --verify-static --runs 2` 为 exit 0。
