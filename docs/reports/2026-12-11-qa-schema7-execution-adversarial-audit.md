# Schema 7 止血与配套修复独立对抗性代码与实测审查报告

- **审查日期**：2026-12-11
- **对照方案**：[2026-12-11-qa-workflow-schema7-final-arbitration-and-action-plan.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/reports/2026-12-11-qa-workflow-schema7-final-arbitration-and-action-plan.md)
- **被审查提交**：
  1. `ac0e9538` — 轨道 A + B（QA 引擎止血补丁、模板镜像、协议文档与单测）
  2. `25333d2d` — 轨道 D-1（清零 2 个存量 Web 红灯测试 + `DESIGN.md` 弹窗例外）
  3. `c8344c29` — 轨道 D-2（知识库硬删除 R1–R5 业务缺陷修复，跨 `apps/web` 与 `apps/worker`）
- **隔离边界**：本轮审查全程保持主仓已跟踪文件零修改（`git diff --stat` 为空），所有攻防脚本、修复原型与变异沙箱均落地在 `/tmp/qa-exec-audit/`。

---

## 一、总体裁决（分提交定级）

| 提交 | 范围 | 裁决 | 核心依据 |
| :--- | :--- | :---: | :--- |
| **`ac0e9538`** | 轨道 A + B（QA 引擎止血、镜像、协议与单测） | **`PASS WITH MINOR FIXES`** | 精确兑现 `1,925 LOC (+20) / 34 正则 (+0)`、6 份脚本镜像逐字节一致、轨道 B 文档/模板全对齐、P0-1/P0-2/P1-2/N8/N1 主防线有效；但红队实测击穿 **N2 跨包重命名状态 `R` 绕过（`0-finding` 直通 `READY`）**，并检出 `category` 纯空白放行、P0-1 `source.sealedAt` 缺失短接与 P1-1 删注释误报紧邻下函数。实测 **`+2 LOC / +0 正则`** 可全部闭合。 |
| **`25333d2d`** | 轨道 D-1（清零 2 个存量 Web 红灯 + `DESIGN.md`） | **`PASS`** | 零放水、无副作用。[chat-workspace.tsx:496](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/chat/chat-workspace.tsx#L496) 改为 `conversationOrchestrator.updateSessionModel` 实为修复 `2ae4a99a` 遗漏会话持久化同步的真根因；[hydration-recovery.test.ts:116-148](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/stores/hydration-recovery.test.ts#L116-L148) 对齐 `f24e3cbf` 的 `setState({ isLoaded: true })` 并**增强**了动态水合 spy 校验。 |
| **`c8344c29`** | 轨道 D-2（知识库硬删除 R1–R5 修复，跨 Web/Worker） | **`PASS WITH MINOR FIXES`** | R1/R3/R4/R5 主目标均已闭合且 6/6 撤行必红；流程上留存了完整 Schema 7 产物与真实桌面/390px 浏览器探针日志（未跳过流程）。但 R2 [processor.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/worker/src/workers/rag-index/processor.ts) 存在 **1 项高危致命解析路径漏回收+抛未捕获 P2025**、**3 项中危二阶边界缺陷**，且 7 处新增守卫有 **4 处变异存活**（其中 L232-244 为与外层 `catch` 重复的死守卫）。实测 **`+10 LOC`** 最小修法可全部转绿。 |

---

## 二、必须修复的高优 / 中优问题（附实测复现与唯一推荐修法）

### A. `ac0e9538`（QA 引擎）

#### 1. [高危 · 实测击穿] N2 跨包 Post-Review 守卫遗漏 `git diff-tree -M` 的 `R` 重命名状态，`0-finding` 可直通 `READY`

- **精确位置**：[review-once.mjs:308-313](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L308-L313)、[core-git.mjs:213](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/core-git.mjs#L213)
- **根因**：`diffTreeOids` 开启 `-M` 重命名检测；当审查后将跨包依赖重命名并注入后门（保持 `≥50%` 相似度），再在允许修改的测试文件（`0-finding` 场景）或 finding 文件（`1-finding` 场景）中切入新路径，提交并重跑 `qa check`，`diffTreeOids(reviewRuntimeDepsOid, finalRuntimeDepsOid)` 产出 `{ status: 'R', oldPath, path }`。而 `verifyPostReviewScope` 仅处理 `M`/`D`/`A`，直接跳过 `R`（以及 `C`/`T`）。
- **可复跑实测命令与结果**：
  ```bash
  pnpm exec node /tmp/qa-exec-audit/proto-ac0e9538-fixes.mjs
  ```
  - 现行 `ac0e9538`（RED）：`zeroFindingRenameBackdoor: "BYPASSED (READY)"`；1-finding 场景在 `/tmp/qa-exec-audit/redteam-ac0e9538.mjs` 中同为 `BYPASSED_SCOPE (NEEDS_HUMAN_DECISION)`。
  - 修复原型（GREEN）：`zeroFindingRenameBackdoor: "BLOCKED (POST_REVIEW_UNREVIEWED_CODE)"`，且**合法切换两个 85% 相似的未修改既有跨包文件（`sim1.ts → sim2.ts`）仍为 `ALLOWED`（0 误杀）**。
- **唯一推荐修法（`+1 LOC / +0 正则`）**：在 [review-once.mjs:308-313](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L308-L313) 对 `R` 拆解复用到 `oldPath` 的 `D` 校验与 `path` 的 `A` 校验（并顺带覆盖 `C`/`T`）：
  ```js
  for (const f of diffTreeOids(root, reviewRuntimeDepsOid, finalRuntimeDepsOid, { unified: 0 }).files) {
    if (f.status === 'R' && f.oldPath && (!scopes || !isPathInScopes(f.oldPath, scopes)) && oidOf(['hash-object', '--', f.oldPath]) !== oidOf(['rev-parse', '--verify', `${reviewRuntimeDepsOid}:${f.oldPath}`])) changed.add(f.oldPath);
    if (scopes && isPathInScopes(f.path, scopes)) continue;
    if ((f.status === 'M' || f.status === 'T') && rtEff.has(f.path)) changed.add(f.path);
    else if (f.status === 'D' && oidOf(['hash-object', '--', f.path]) !== oidOf(['rev-parse', '--verify', `${reviewRuntimeDepsOid}:${f.path}`])) changed.add(f.path);
    else if ((f.status === 'A' || f.status === 'C' || f.status === 'R') && baseCommit && oidOf(['hash-object', '--', f.path]) !== oidOf(['rev-parse', '--verify', `${baseCommit}:${f.path}`])) changed.add(f.path);
  }
  ```

#### 2. [低-中危 · 实测确认] N9 纯空白 `category` 放行 + P0-1 `source.sealedAt` 真值短接 + P1-1 删注释误报紧邻下函数

- **精确位置与实测结果**（均已由 `/tmp/qa-exec-audit/proto-ac0e9538-fixes.mjs` 红→绿实证）：
  1. [review-once.mjs:268](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L268)：`!f.category` 对 `category: "   "` 放行封存 → 改为 `typeof f.category !== 'string' || !f.category.trim()`（**`+0 LOC`**）。
  2. [review-once.mjs:451](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L451)：`(source.sealedAt && source.sealedAt !== state.review.sealedAt)` 在 `review.source.json` 缺失 `sealedAt` 键时短接放行 `READY` → 改为严格判等 `source.sealedAt !== state.review.sealedAt`（**`+0 LOC`**；隔离回归 `qa-*.test.mjs` 通过）。另注 `prepareReview`（[review-once.mjs:191](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L191)）仅检 `state.review?.sealedAt`，清空该字段后虽允许重跑 `prepareReview`，但后续 `sealReview` 仍会被磁盘 `prevSource?.sealedAt` 拦住。
  3. [review-once.mjs:25-41,67-85](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L25-L85)：删除紧邻在未修改函数 `untouchedNext()` 正上方的独立注释时，`newLn` 落在该函数声明行（`sLn`）触发误报（`untouchedNextFP: true`，原单测因注释恰好在被修改函数 `deleteKb` 上方而未暴露）→ 将纯删除锚点分装为 `deleted`，仅在 `l > sLn` 时匹配（**`+1 LOC`**，实测 `deleteKb`/`deleteLast`/`oneLiner` 100% 召回且 `safeHelper`/`untouchedNext` 0 误报）。
- **合并 ΔLOC 影响**：以上问题 1 + 2 合计仅使 [review-once.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs) 由 `578 → 580`（**`+2 LOC / +0 正则`**，核心 4 模块合计 **`1,927 / 2,000 LOC`**、余量 `73`，同步 1 份模板镜像即可）。

---

### B. `c8344c29`（知识库硬删除 R1–R5 业务修复）

#### 3. [高危 · 实测复现] R2 `processor.ts` 在 URL 上传后遭遇 `DocumentParseError(isFatal=true)` 且并发硬删时，抛未捕获 P2025 并永久泄漏 `storageKey`

- **精确位置**：[processor.ts:278-309](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/worker/src/workers/rag-index/processor.ts#L278-L309)
- **根因**：URL 源资产于 L228 上传并记入 `uploadedKeys` 后，若解析阶段抛出致命 `DocumentParseError`（如提取正文为空白），外层 `catch` 中 L279 `if (error instanceof DocumentParseError && error.isFatal)` 排在 L305 `!(await isDocumentAlive)` **之前**。此时若文档已被并发硬删，L286 `db.document.update({ status: 'failed' })` 直接抛出未捕获 Prisma `P2025`，跳过 `reclaimUploadedKeys` 导致对象永久孤儿化，且引发 BullMQ 无效重试。
- **可复跑复现与修复验证**：
  ```bash
  pnpm exec node /tmp/qa-exec-audit/run-c8344c29-audit.mjs   # Repro-1 红灯: Error: Record to update not found.
  pnpm exec node /tmp/qa-exec-audit/proto-c8344c29-fix.mjs   # 修复原型转绿: 12 files / 74 tests 全绿
  ```

#### 4. [中危 · 实测复现] R2 `processor.ts` 其余 3 处二阶缺陷与 4/7 处未测死/存活守卫

- **精确位置**：[processor.ts:49-58,232-244,305-309,338-342,390-394,423-427](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/worker/src/workers/rag-index/processor.ts#L49-L58)
- **实测问题清单**：
  1. **`catch` 块内 `isDocumentAlive` 无 DB 故障兜底（`Repro-2` 红灯）**：当向量化/解析/落库报错且 DB 复查同时瞬断时，L305/L338/L423 的 `isDocumentAlive` 在 `logger.error` 之前直接抛出 `ECONNREFUSED postgres`，掩盖原始 `Embedding 503` 错误日志与异常上下文。
  2. **软删与硬删未区分，双侧越界（`Repro-3`、`Repro-4` 均红灯）**：
     - URL 文档中途被**文档级软删**（`deletedAt !== null`）时，L390 调用 `reclaimUploadedKeys` 物理删除了原件 `storageKey`，直接违背 [ADR-0090](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/adr/0090-knowledge-base-hard-deletion-and-storage-asset-reclaim.md#L60)「文档级删除是软删除，保留原件是合理的」；
     - MD/TXT/PDF 文档（`uploadedKeys.length === 0`）中途被软删时，L390 因 `uploadedKeys.length > 0 &&` 短路跳过存活检查，直接进入 `replaceChunks`（[chunk-store.ts:252](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/packages/db/src/rag/chunk-store.ts#L252) 无 `deletedAt: null` 条件）将已软删文档错误回写为 `status: 'ready'` 并写入新切片。
  3. **冗余代码与测试盲区（13 变异撤行必红实测）**：
     - `M03`（L238-242 URL 标题更新内层 `catch`）与 `M05`（L305-309 外层解析 `catch`）互为重复兜底，单独撤除任一分支测试均存活；
     - `M06`（L338-342 向量化异常 `catch`）与 `M08`（L423-427 切片落库异常 `catch`）在 [processor.test.ts:1030-1208](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/worker/src/workers/rag-index/__tests__/processor.test.ts#L1030-L1208) 中**零测试覆盖**（`SURVIVED`）；`reclaimUploadedKeys` 清理失败路径同样无单测（虽实测 `Repro-5` 逻辑行为安全）。
- **唯一推荐修法（`+10 LOC` 净增，已由 `/tmp/qa-exec-audit/proto-c8344c29-fix.mjs` 实测 `12 文件 / 74 用例` 全绿）**：
  - 将 `isDocumentAlive` 升级为 `checkDocumentLiveness`（返回 `'alive' | 'soft_deleted' | 'hard_deleted' | 'unknown'`，`catch` 路径传 `swallowDbError: true` 不掩盖原错）+ 统一封装 `abortIfDocumentDeleted`（仅 `'hard_deleted'` 回收 `uploadedKeys`，`'soft_deleted'` 中止索引但保留原件）；
  - 删除冗余的 L232-244 内层 `try/catch`；
  - 将外层解析 `catch` 的删除检查前置到 `DocumentParseError(isFatal)` 之前；
  - L390 取消 `uploadedKeys.length > 0` 前置限制；
  - 在 [processor.test.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/worker/src/workers/rag-index/__tests__/processor.test.ts) 补齐上述 5 条可证伪用例（外加向量化/落库异常并发删库用例）。

---

## 三、四层已验证通过项与实测明细

### 1. 基础真跑与契约指标复算

| 检查层 | 实跑命令 / 脚本 | 真实结果 |
| :--- | :--- | :--- |
| **工作区与混改隔离** | `git status --short --untracked-files=all` + `git show --stat` | 主仓零修改、零漏提交；3 笔提交严格按引擎 / 存量红灯 / 业务三轨隔离，无 `ENGINE_FEATURE_MIXED_COMMIT` 混改 |
| **全仓真跑单测与静态检查** | `pnpm qa:test`<br>`pnpm --filter @repo/web test`<br>`pnpm --filter @repo/worker test`<br>`pnpm --filter @repo/web typecheck && pnpm --filter @repo/worker typecheck`<br>`pnpm --filter @repo/web lint` | `exit 0`：`82/82` 全绿<br>`exit 0`：`239 文件 / 2,633 用例` 全绿<br>`exit 0`：`11 文件 / 69 用例` 全绿<br>`exit 0`：双端 `tsc --noEmit` 0 错误<br>`exit 0`：0 errors（4 条存量无关 warning；Worker 无 lint 脚本） |
| **核心 4 模块预算与 6 镜像** | 独立 TS AST 重算脚本（同 [qa-vnext2-contract.test.mjs:20-43](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/__tests__/qa-vnext2-contract.test.mjs#L20-L43) 口径） | [cli.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/cli.mjs) `144/0`、[core-git.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/core-git.mjs) `392/5`、[falsify.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/falsify.mjs) `811/21`、[review-once.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs) `578/8` → 精确 **`1,925 LOC / 34 正则`**；6 份模板脚本镜像全部 `EXACT_MATCH` |
| **轨道 B 文档与模板对齐** | `diff -u` 活跃技能 vs `.claude/skills/setup-qa-workflow/templates/` | [qa-protocol.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.claude/skills/code-review/references/qa-protocol.md)、[to-spec/SKILL.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.claude/skills/to-spec/SKILL.md) 0 字节差异；[code-axis.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.claude/skills/code-review/references/code-axis.md) 仅 1 处宿主中性词差（含决策 1A/1C 反 `node_modules` 与决策 2A `VisualTarget` 升级条款）；[qa-workflow.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/agents/qa-workflow.md) / [qa-test-planner/SKILL.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.claude/skills/qa-test-planner/SKILL.md) 含 `< file` 重定向与禁用 `@spec(` |

### 2. `ac0e9538` 红队攻防已验证通过项

- **P0-1 + N9**：缺 `category` 抛 `FINDING_INVALID` 且不误锁后续正常封存；同 nonce 二次封存与人工清空 `state.review.sealedAt` 均抛 `REVIEW_ALREADY_SEALED`；`sealedAt` 不一致触发 `REVIEW_INTEGRITY_FAILED`。
- **N2（除 `R` 重命名外）**：传递依赖 `hop 2/3` 及未提交态 `M`、提交态 `M/D/A` 均阻断（`POST_REVIEW_UNREVIEWED_CODE` / `POST_REVIEW_UNREVIEWED_SCOPE` / `SHIP_BLOCKED_UNCHECKED`），同时合法切换/移除未改包 0 误杀（注：`hop 4` 属既定 `maxHops=3` 边界）。
- **P0-2（`qa-worktree` 兼容性）**：在真实 `.scratch/knowledge-base-deletion/` 30 份日志上验证，旧 `codeTreeOid` 命中 `0`，新 `runtimeDepsOid` 恢复 **`5` 份**命中；`.scratch/knowledge-base-deletion-hardening/` 命中 **`0 → 5`**；`.scratch/feishu-webhook-push-quality/`（Schema 6）保持 **`4/4`** 兼容。
- **P1-2 / N8 / N1**：`cli check` stdout 剥离 `relatedFileHashes` 后为合法紧凑 JSON（含 `relatedFileCount`）且不损磁盘 `_qa/state.json`；向隔离副本 `.claude/skills/qa-test-planner/SKILL.md` 注入 `@spec(US-1)` 后 `Contract-4` 立即转红（`exit 1`）。

### 3. `25333d2d` 反放水审计

- 逐行核对 [chat-workspace.tsx:496](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/chat/chat-workspace.tsx#L496)、[conversation-orchestrator.ts:631-644](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/stores/conversation-orchestrator.ts#L631-L644)、[structural-constraints.test.ts:99-107](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/stores/structural-constraints.test.ts#L99-L107)：`2ae4a99a` 在切入 Agent 模式时误调原子 `useChatStore.getState().switchProvider`，遗漏了持久化到 `conversationsStore`；改为 `conversationOrchestrator.updateSessionModel` 后同步更新双端，无副作用且不违背架构约束。
- 逐行核对 [hydration-recovery.test.ts:116-148](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/stores/hydration-recovery.test.ts#L116-L148)、[conversations-store.ts:396-406](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/stores/conversations-store.ts#L396-L406)：`f24e3cbf` 已将 `onRehydrateStorage` 改为直接 `useConversationsStore.setState({ isLoaded: true })`，测试未删任何负向断言并额外增加了动态触发持久化水合与 `loadConversation`/`loadComparison` spy 校验；[DESIGN.md:276](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/DESIGN.md#L276) 删除弹窗例外已同步。

### 4. `c8344c29` 流程核查与 13 项撤行必红实测

- **流程核查**：`.scratch/knowledge-base-deletion-hardening/` 留存完整 [spec.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.scratch/knowledge-base-deletion-hardening/spec.md)、[review.source.json](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.scratch/knowledge-base-deletion-hardening/review.source.json)、桌面 + 390px 移动真浏览器探针日志及 `verdict: READY` 的 [ship-receipt.json](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.scratch/knowledge-base-deletion-hardening/ship-receipt.json)（`ship #1` 因 `pnpm --filter @repo/worker test` 与并发 `worker build` 冲突 `BLOCKED`，随后细化交付命令为 `pnpm --filter @repo/worker exec vitest run src` 重跑转 `READY`，覆盖数仍为 11 文件 69 用例未缩水）。
- **13 项撤行必红变异测试（`/tmp/qa-exec-audit/run-c8344c29-audit.mjs`）**：

| 变异 ID | 靶点描述 | 实测结果 |
| :--- | :--- | :---: |
| `M01-R1-order` | 撤回删库顺序（[route.ts:229-231](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/api/knowledge-bases/%5Bid%5D/route.ts#L229-L231) 移回存储删除之后） | **`KILLED (RED)`** |
| `M02-R2-url-preupload` | 撤掉 URL 上传前存活复查（[processor.ts:222-225](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/worker/src/workers/rag-index/processor.ts#L222-L225)） | **`KILLED (RED)`** |
| `M03-R2-url-title-catch` | 撤掉 URL 上传后更新标题内层 `catch`（[processor.ts:238-242](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/worker/src/workers/rag-index/processor.ts#L238-L242)） | `SURVIVED (UNTESTED)` |
| `M04-R2-derived-preupload` | 撤掉衍生正文上传前存活复查（[processor.ts:258-262](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/worker/src/workers/rag-index/processor.ts#L258-L262)） | **`KILLED (RED)`** |
| `M05-R2-parse-catch` | 撤掉外层解析 `catch` 回收分支（[processor.ts:305-309](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/worker/src/workers/rag-index/processor.ts#L305-L309)） | `SURVIVED (UNTESTED)` |
| `M06-R2-embed-catch` | 撤掉向量化 `catch` 回收分支（[processor.ts:338-342](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/worker/src/workers/rag-index/processor.ts#L338-L342)） | `SURVIVED (UNTESTED)` |
| `M07-R2-pre-replace` | 撤掉落库前存活复查与回收（[processor.ts:390-394](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/worker/src/workers/rag-index/processor.ts#L390-L394)） | **`KILLED (RED)`** |
| `M08-R2-replace-catch` | 撤掉切片落库 `catch` 回收分支（[processor.ts:423-427](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/worker/src/workers/rag-index/processor.ts#L423-L427)） | `SURVIVED (UNTESTED)` |
| `M09-R3-reqId` | 撤掉 `docRequestIdRef.current += 1`（[use-knowledge-lifecycle.ts:189](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/knowledge/_lib/use-knowledge-lifecycle.ts#L189)） | **`KILLED (RED)`** |
| `M10-R3-docsLoading` | 撤掉 `setDocsLoading(false)`（[use-knowledge-lifecycle.ts:191](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/knowledge/_lib/use-knowledge-lifecycle.ts#L191)） | **`KILLED (RED)`** |
| `M11-R4-impact-json` | 撤掉影响面查询 `.catch(() => ({}))`（[knowledge-workspace.tsx:402](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/knowledge/knowledge-workspace.tsx#L402)） | **`KILLED (RED)`** |
| `M12-R4-delete-json` | 撤掉确认删除 `.catch(() => ({}))`（[knowledge-workspace.tsx:433](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/knowledge/knowledge-workspace.tsx#L433)） | **`KILLED (RED)`** |
| `M13-R5-wording` | 撤掉「个存储对象未能回收」改回「个文件未能回收」（[knowledge-workspace.tsx:445](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/knowledge/knowledge-workspace.tsx#L445)） | **`KILLED (RED)`** |

---

## 四、仅留给决策者拍板的 3 项产品 / 风险取舍

以下 3 项涉及极端故障容忍度、产品语义边界或流程投入偏好，实验无法替代决策，请拍板后再决定是否修改主仓：

### 决策 1：R1（`DELETE /api/knowledge-bases/[id]`）剩余的两类并发/崩溃窗口处理深度

目前 [route.ts:215-264](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/api/knowledge-bases/%5Bid%5D/route.ts#L215-L264) 已消除「DB 删除失败却毁原件」的高危故障，但仍留存三处残余边界：① `document.findMany` 与 `knowledgeBase.delete` 间无事务，若恰好有新文档上传落库会被级联删掉且不在内存 `keys` 中形成孤儿；② 删库成功提交后、调用 `storage.delete` 前若进程 OOM/崩溃，对象存储残留孤儿（无用户可见数据损坏）；③ 并发重复 `DELETE` 会因 `P2025` 返回 500 而非 404。

| 选项 | 做法 | 代价与收益 |
| :--- | :--- | :--- |
| **1A · 仅补轻量 DB 事务锁 + `P2025` 转 404，接受进程崩溃孤儿窗口（推荐）** | 用 `prisma.$transaction` 将 `SELECT ... FOR UPDATE`（锁库行）+ `document.findMany` + `knowledgeBase.delete` 合并为原子步，`P2025` 映射为 404；不新建持久化清理表。 | **代价**：~15 行代码 + 2 条单测，0 表结构变更。<br>**收益**：堵死并发上传孤儿与重复删 500，将唯一残余风险收敛到极低概率的「删库毫秒内进程崩溃仅留不可见存储孤儿」。 |
| **1B · 接受 `route.ts` 现状不动** | 仅修上面的 R2 `processor.ts` 缺陷，不动 `route.ts`。 | **代价**：0 投入。<br>**收益**：保留极低频并发上传孤儿与重复删 500 的已知边界。 |
| **1C · 引入持久化 `StorageReclaimOutbox` 表 + Worker 异步巡检** | 在删库同一事务中把待删键写入 outbox 表，由后台任务幂等重试直至清除。 | **代价**：需 Prisma schema 迁移 + 新 Worker 定时任务 + 跨包联调（约 0.5–1 天）。<br>**收益**：彻底消除进程崩溃孤儿窗口。 |

### 决策 2：R2 中文档级软删除（`deletedAt !== null`）在索引中途的对象处置语义

[ADR-0090](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/adr/0090-knowledge-base-hard-deletion-and-storage-asset-reclaim.md#L60) 明确规定「文档级软删除保留原件，供用户后续找回」，但 `c8344c29` 当前实现用同一 `isDocumentAlive` 布尔值把软删与硬删合并处理，导致 URL 文档软删时误删原件、MD/TXT/PDF 软删时又被错误回写 `ready`。

| 选项 | 做法 | 代价与收益 |
| :--- | :--- | :--- |
| **2A · 严格区分硬删与软删（推荐，与 `/tmp` 原型一致）** | 硬删（行不存在）→ 回收 `uploadedKeys` 并中止；软删（`deletedAt !== null`）→ 无条件中止索引（不调 `replaceChunks`）但**不删除**对象存储原件。 | **代价**：`processor.ts` 净增 `+10 LOC` + 5 条单测，0 ADR 冲突。<br>**收益**：同时闭合 R2-Bug-1/2/3 与死守卫，100% 忠于 `ADR-0090`。 |
| **2B · 软删时也回收本次刚上传的衍生 `content.md`，仅保留 URL 源资产 `storageKey`** | 把 `uploadedKeys` 拆为源资产键与衍生缓存键，软删仅清衍生缓存、硬删全清。 | **代价**：比 2A 多 ~10 行状态区分逻辑。<br>**收益**：软删期节省一份衍生 Markdown 缓存空间（若恢复文档需重新解析）。 |

### 决策 3：本轮检出的补丁如何落盘与是否补走独立审查

本次审查已独立复查全部 3 笔提交，需拍板后续两笔小修补丁（`ac0e9538` 引擎 `+2 LOC` 补丁、`c8344c29` Worker `+10 LOC` 补丁）的流程策略（严守 `ENGINE_FEATURE_MIXED_COMMIT`，两者须分两笔独立提交）：

| 选项 | 做法 | 代价与收益 |
| :--- | :--- | :--- |
| **3A · 引擎与业务分两笔快车道补丁直接落地并真跑全量测试（推荐）** | ① 独立提交引擎补丁（`review-once.mjs` `+2 LOC` + 模板镜像 + 回归单测），跑 `pnpm qa:test` 全绿；<br>② 独立提交 R2（+按决策 1 可选 R1）补丁及 5+ 条回归单测，跑 `web/worker` 全量测试、typecheck、lint 与 build；复用本次独立对抗审查结论，不重跑耗时 15–25 分钟的独立审查子代理。 | **代价**：~10–15 分钟。<br>**收益**：即时封堵 `0-finding` 跨包 `R` 绕过与 R2 致命解析孤儿泄漏，无过度流程开销。 |
| **3B · 业务补丁再按标准车道补走一轮独立 `code-review` 子代理与 `qa ship`** | 引擎走快车道；业务补丁新开 `.scratch/knowledge-base-deletion-hardening-fix-1` 跑完整 `init → check → 独立 review --seal → ship`。 | **代价**：多消耗 ~20–30 分钟（含新审查子代理与浏览器探针重跑）。<br>**收益**：在 `.scratch/` 留下最新一版 `ship-receipt.json` 与独立 `review.source.json`。 |
| **3C · 暂不修改主仓，仅将本次审查发现登记待办** | 保持当前 3 笔提交不动，主仓零改动。 | **代价**：0 投入。<br>**收益**：主仓保留 N2 跨包 `R` 绕过与 R2 致命解析 P2025/孤儿漏洞。 |

---

## 附：`/tmp/qa-exec-audit/` 可复跑脚本索引

| 脚本路径 | 用途 | 复跑命令 |
| :--- | :--- | :--- |
| `/tmp/qa-exec-audit/redteam-ac0e9538.mjs` | `ac0e9538` 全项红队攻防（P0-1/N9、N2 `M/D/A/R` 与传递依赖、P0-2、P1-1、P1-2、N1） | `pnpm exec node /tmp/qa-exec-audit/redteam-ac0e9538.mjs` |
| `/tmp/qa-exec-audit/proto-ac0e9538-fixes.mjs` | `0-finding` 跨包 `R` 击穿复现 + 候选 `+2 LOC` 最小修法红→绿与孤立回归验证 | `pnpm exec node /tmp/qa-exec-audit/proto-ac0e9538-fixes.mjs` |
| `/tmp/qa-exec-audit/run-c8344c29-audit.mjs` | `c8344c29` R2 二阶缺陷复现（`Repro-1..5`）+ R1–R5 13 处核心修复行撤行必红实测 | `pnpm exec node /tmp/qa-exec-audit/run-c8344c29-audit.mjs` |
| `/tmp/qa-exec-audit/proto-c8344c29-fix.mjs` | `processor.ts` `+10 LOC` 最小修法原型验证（`12 文件 / 74 用例` 全绿） | `pnpm exec node /tmp/qa-exec-audit/proto-c8344c29-fix.mjs` |
