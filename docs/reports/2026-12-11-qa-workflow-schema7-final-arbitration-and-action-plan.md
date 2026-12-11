# QA 工作流 Schema 7 最终止血与方向裁决方案

- **评估日期**：2026-12-11
- **裁决性质**：对存在直接冲突的两份复盘提案进行源码级、产物级与 `/tmp` 隔离原型实测仲裁（不做文字缝合或折中）
- **待仲裁提案**：
  - 基准提案：[2026-12-11-qa-workflow-gemini4NENO-schema7-postmortem-and-direction.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/reports/2026-12-11-qa-workflow-gemini4NENO-schema7-postmortem-and-direction.md)（含正文与文末「附录 A · 独立对抗审查复核结果」）
  - 对照提案：[2026-12-11-qa-workflow-hy4-schema7-postmortem-and-direction.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/reports/2026-12-11-qa-workflow-hy4-schema7-postmortem-and-direction.md)
- **唯一裁决权威**：
  - 一手源码：[cli.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/cli.mjs)、[core-git.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/core-git.mjs)、[falsify.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/falsify.mjs)、[review-once.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs)、[qa-worktree.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa-worktree.mjs)、[qa-rules.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa-rules.mjs)、[qa-browser-helper.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa-browser-helper.mjs)
  - 契约与测试：[qa-vnext2-contract.test.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/__tests__/qa-vnext2-contract.test.mjs)、[qa-vnext3-union.test.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/__tests__/qa-vnext3-union.test.mjs)、[qa-worktree.test.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/__tests__/qa-worktree.test.mjs)、[qa-vnext2-review-ship.test.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/__tests__/qa-vnext2-review-ship.test.mjs)
  - 历史 ADR 与协议：[0048-qa-review-source-receipt.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/adr/0048-qa-review-source-receipt.md)、[0077-qa-workflow-vnext2-radical-simplification.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/adr/0077-qa-workflow-vnext2-radical-simplification.md)、[0081-qa-workflow-vnext2-hardening-and-acceleration.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/adr/0081-qa-workflow-vnext2-hardening-and-acceleration.md)、[0089-qa-workflow-vnext3-unified-redesign.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/adr/0089-qa-workflow-vnext3-unified-redesign.md)、[qa-protocol.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.claude/skills/code-review/references/qa-protocol.md)、[code-axis.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.claude/skills/code-review/references/code-axis.md)、[qa-workflow.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/agents/qa-workflow.md)
  - 一手产物与隔离实测：`.scratch/{knowledge-base-deletion,feishu-webhook-push-quality,single-visual-system}/` 全部机器产物、宿主原始 JSONL 转录（T1/T2/T3）及 `/tmp/qa-final-arbitration/` 隔离实测输出。

---

## 执行总裁决

> **正式裁决：冻结 QA Schema 7 架构，不立项 Schema 8；执行唯一推荐的 Bundle A 引擎止血补丁（核心 4 模块精确 `+20 LOC / +0 正则`，`1,905 → 1,925 / 2,000 LOC`，余量 `75`）与零 LOC 文档/协议对齐；业务代码缺陷（R1–R5）与 2 个存量红灯测试严格剥离至独立小单，仅 4 项实验无法裁决的产品/投入偏好留待决策者拍板后落盘。**

1. **阿姆达尔定律终极锚定**：通过宿主原始 JSONL 转录中 `details.timing.commandTimerStartedAt` 直接实测，`.scratch/knowledge-base-deletion/` 全周期 20 次 `cli.mjs` 原语调用（T1 18 次 + T3 2 次 `--seal`）的 OS 真实执行合计仅 `126.73s`；扣除项目交付必跑的委派工作量并集 `91.91s`（`lint`/`typecheck`/`affected_tests`/`browser`/`build`）后，**QA 引擎自身的纯计算与 I/O 耗时仅 `34.83s`**，占 T1 主会话总跨度（`5,310.53s`）的 **`0.66%`**、占活跃交付窗（`5,726.02s`）的 **`0.61%`**。按阿姆达尔定律，即使将 QA 引擎开销压到绝对 `0` 秒，加速比上限也仅 **`1.0061×–1.0081×`**（全需求最多节省约半分钟）。相反，独立审查子代理 T3 独占 `1,432.03s`（占活跃窗 `25.01%` / T1 `26.97%`），已取代引擎成为绝对瓶颈。
2. **止血范围必须兼顾「真防线」与「零误伤」**：
   - Gemini 正文的 `+13 LOC` 方案中，**P0-2 未同步修改 `qa-worktree.mjs` 会继续让 worktree 绿灯复用失效，P1-1 仅用 `+` 行会漏检纯删除鉴权守卫行**，且漏掉了 `hy4` 指出的跨包提交态逃逸（N2）、`cacheHit` 落盘（N8）与 `category` 封存校验（N9）。
   - `hy4` 方案中的 **`--reseal` 直接违背 `ADR-0048 §9`** 且开出篡改后门；其 A8 `source.runtimeDepsOid === finalRuntimeDepsOid` 强判等会误杀一切合法修复与测试微调；其否决 P1-2（stdout 剥离）与 S9（`< file` 重定向）的前提均被 `/tmp` 实测证伪。
   - **Bundle A** 融合双方被实测验证成立的全部真补丁，在 `/tmp` 隔离副本中跑通 **78/78** 单元与契约测试及全部 **7 组红→绿攻防反例**，严格满足 `totalLoc <= 2000`（`1,925`，恰好 `ΔLOC = +20`）与 `totalRegex < 50`（`34`，`+0`）。

---

## 一、统一数字口径表（独立只读重算与废弃旧口径）

以下全部数据均在主仓零修改前提下通过只读脚本从一手源码、`.scratch/` 产物及宿主原始 JSONL 重新算得；凡带多维定义者均绑定唯一分母窗口。

### 1.1 唯一采纳的核心数字口径

| 指标类别 | 唯一采纳口径与定义 | 实测值 | 核验来源 |
| :--- | :--- | :--- | :--- |
| **QA 引擎纯自耗（OS 实测）** | 20 次 `cli.mjs` OS 执行（`commandTimerStartedAt` 实测 `126.733s`） − 委派命令并集（`91.906s`） | **`34.83s`**（占 T1 `5,310.53s` **`0.66%`** / 活跃窗 `5,726.02s` **`0.61%`** / 剔除人工等待纯代理窗 `4,358.6s` **`0.80%`**） | T1（701 行）+ T3（118 行）JSONL、`events.jsonl`、`ship-receipt.json` |
| **QA 引擎纯自耗阿姆达尔上限** | 以 `p = 0.61%–0.80%` 计的理论极速比 | **`1.0061× – 1.0081×`** | 同上 |
| **QA CLI 总 OS 执行（含委派）** | T1 18 次（`126.58s`）+ T3 2 次（`0.154s`），含必跑 `lint/typecheck/tests/browser/build` | **`126.73s`**（占 T1 **`2.39%`** / 活跃窗 **`2.21%`**） | 同上（`init`×4 `0.304s`、`check`×12 `97.181s`、`review`×1 `0.167s`、`ship`×1 `28.927s`、`--seal`×2 `0.154s`） |
| **QA 引擎父回合墙钟桶** | T1 18 次 `cli.mjs` 回合总跨度（含 `132.52s` 主模型生成/prefill + `91.91s` 委派 + `34.67s` 引擎） | **`259.09s`**（占 T1 **`4.88%`** / 活跃窗 **`4.525%`**，桶归零上限 `1.0474×–1.0513×`） | T1 JSONL（`init` `20.48s` + `check` `193.45s` + `review` `8.01s` + `ship` `37.16s`） |
| **委派命令时间窗并集** | `check` 26 条 `cmd` 事件 `[at - durationMs, at]` 并集 `64.205s`（check `39.756s` + browser `24.449s`） + `ship` 并行最大项 `pnpm build` `27.701s` | **`91.906s`** | `kb-delete/_qa/events.jsonl`、`ship-receipt.json` |
| **独立审查子代理 T3 耗时** | T3 阻塞等待（父会话视角） / T3 自身 45 轮 72 调用跨度 | **`1,432.03s`（`23.87 min`）** / **`1,398.92s`（`23.32 min`）**，占活跃窗 **`25.01%`**（T1 `26.97%`） | T1 `#662→#663`、T3 JSONL |
| **命令缓存槽位命中率** | 按 `qa-rules.mjs:128` 真实请求槽位：`check #1/#2`（仅改文档，0 Web 代码）各请求 2 槽，`#3–#12` 各 3 槽，共 34 个基础槽（实写 `22` 条 `cmd`）；`#9/#12` 另各 2 浏览器槽 | 基础槽 **`12 / 34 = 35.29%`**；全槽位 **`12 / 38 = 31.58%`**；同 `runtimeDepsOid` 重跑 **`100%`（12/12）** | `kb-delete/_qa/events.jsonl`（45 行）、`git diff-tree 5abe9f7f 33ce9e5d` |
| **`relatedFileHashes` 文件数** | 终态 `kb-delete/_qa/state.json` 记录的关联文件指纹键总数 | **`129` 个**（`apps/web/src` 58 + `packages/shared` 35 + `packages/db` 17 + `apps/worker/src` 6 + `packages/queue` 3 + `packages/text` 3 + `packages/storage` 2 + `packages/logger` 1 + `packages/providers` 1 + `tooling/scripts` 3） | `kb-delete/_qa/state.json:153-283` |
| **三特性审查包体与归一化** | 归档 `review-package.md`（+ `code-only.diff`）字节 / 审查树生产变更行（+增+删） | `kb-delete`: **`23,509 B`**（`501` 换行符/`502` `split('\n')` 行），按 339 行 = **`6.935 KB/百行`**<br>`feishu`: **`134,457 B`**（`85,870 + 48,587`），561 行 `23.97 KB/百行`（`kb` 压降 **`71.1%`**）/ 405 业务行 `33.20 KB/百行`（压降 **`79.1%`**）<br>`svs`: **`332,180 B`**（`180,482 + 151,698`），1,459 行 `22.77 KB/百行`（压降 **`69.5%`**） | 三特性 `_qa/{review-package.md,code-only.diff,state.json}`、`git diff-tree --numstat` |
| **核心 4 模块 LOC 与正则** | 严格对齐 [qa-vnext2-contract.test.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/__tests__/qa-vnext2-contract.test.mjs#L20-L43)（`src.split('\n').length - 1`；TS AST 正则 `< 50`） | Schema 6 快照（`781ad682`≡`a41641d4`）：**`2,011 LOC / 34 正则`**（红灯 `-11`）<br>Schema 7 当前基线（`542d9cdd`）：**`1,905 LOC / 34 正则`**（`cli 143 / core-git 392 / falsify 809 / review-once 561`，余量 `95 / 15`）<br>**Bundle A（推荐）**：**`1,925 LOC / 34 正则`**（`+20 / +0`，余量 **`75 / 15`**）<br>**Bundle B（+P1-4）**：**`1,949 LOC / 34 正则`**（`+44 / +0`，余量 **`51 / 15`**） | `node` AST 重算 + `/tmp/qa-final-arbitration/run-integrated.mjs` |
| **主仓 QA 测试基线** | `pnpm qa:test`（`qa-*.test.mjs` + `eval-blind-vnext2.test.mjs`） | **`80 / 80` 全绿**（78 + 2） | 本轮实跑 `pnpm qa:test` |

### 1.2 明确废弃的旧口径清单

| 被废弃旧口径 | 所在报告 | 失真原因与事实纠偏 |
| :--- | :--- | :--- |
| QA 引擎纯开销 **`114.3s (2.15%)`** / `147.3s (2.77%)` | Gemini 正文 | 用 `5,226 tokens / 150.7 tok/s = 34.7s` 推算主模型生成耗时，大幅低估了 T1 实测 `146.27s` 的生成/prefill 延迟，将模型侧时间错计入引擎耗时；同时纠正 `hy4` 称「2.15% 无分母可凑」的误判（其分母实为 T1 `5,310.5s`，只是分子失真）。 |
| QA 引擎自耗 **`167.4s (2.924%)`** | `hy4` 正文 | 直接用父回合墙钟 `259.09s` 减去委派 `91.91s`，把未在 `cli.mjs` 进程内运行的 `132.52s` 主模型生成/prefill 延迟误算作引擎自耗。 |
| 命令缓存命中率 **`16/36 = 44.4%`** 与 **`16/60 = 26.7%`** | Gemini 附录 A（B3） | 存在三重错误：① `36 - 22 = 14 ≠ 16`（基本减法错误）；② 误把仅改文档的 `check #1/#2` 计为 3 槽（源码实际仅请求 `lint`/`typecheck` 2 槽）；③ 误把 12 次 `check` 都计为带 2 个浏览器槽（共 24 次），而实际上仅 `#9` 与 `#12` 显式附带了浏览器探针（4 次）。 |
| `relatedFileHashes` 为 **`68` 个** | Gemini 正文 | 终态 `kb-delete/_qa/state.json` 实测为 **`129` 个**，正文低估 61 个。 |
| `svs` 审查包归一化压降 **`79.9%`** | Gemini 摘要 | 任何合理分母均得不出 `79.9%`（实算 `1 - 6.935/22.768 = 69.5%`，且正文 §1.2 表写的是 `79.1%`，该值对应的是 `feishu` 按 405 业务行口径）。 |
| `events.jsonl` 为 **`41` 行** / `P1-4` 增包 **`3,162 B (+13.5%)`** | `retro-evidence.md` / Gemini 附录 A | `events.jsonl` 实测 **`45` 行**；P1-4 在 `kb-delete` 的 `3,162` 仅约合 UTF-16 字符近似值（或只取 `it` 文本未含路径/UTF-8 编码），实测带路径与中文字符的真实 UTF-8 字节增量为 **`+5,909 B (+25.14%)`（无行号）** 至 **`+6,492 B (+27.61%)`（含 `L<行号>`）**。 |
| `88/88` 契约全绿 / `amdahl.md` `108.7s` 加法拆解 | `hy4` 正文 | `88/88` 混入了 `dev-port.test.mjs` 的 8 条测试，未注明分母范围；主仓 `pnpm qa:test` 为 **`80/80`**；`108.7s` 系并发重叠重复加和（窗口并集为 `64.205s`）。 |

---

## 二、七项技术分歧的 `/tmp` 隔离原型实测与唯一裁决

以下全部实验均于 `/tmp/qa-final-arbitration/run-experiments.mjs` 及 `/tmp/qa-final-arbitration/run-integrated.mjs` 在真实仓库源码副本与最小可证伪沙箱上实跑得出（主仓保持零写入）。

### 分歧 1：封存防覆盖机制（P0-1）

- **冲突提案**：Gemini/附录 A 主张「单次硬锁 + 磁盘双守卫」；`hy4` 主张「`cli.mjs --reseal` + `supersedes` 事件流链」。
- **`/tmp` 实测对照证据**：
  1. **首次校验失败场景**（向 `review.json` 注入非法旧字段 `coverage`）：`sealReview` 抛出 `SCHEMA7_FORBIDS_LEGACY_KEY`，此时 `state.review.sealedAt` 仍为 `null`、磁盘上无 `review.source.json`，后续修正 `review.json` 后重试 `--seal` 正常通过（`seal1Sha12: 2a6631105e79`）——**硬锁不会误锁首次格式/契约校验失败的合法重试**。
  2. **同 nonce 篡改覆盖攻击**：将含 1 条 `blocking` finding 的 `review.json` 删改为 `findings: []`，用同一 `nonce` 重调现行 `sealReview`——现行源码允许静默覆写 `review.source.json`（`2a6631105e79 → 1847809e3729`），随后 `shipFeature` 直接返回 **`READY`**。
  3. **磁盘状态回滚攻击**：将 `_qa/state.json` 中的 `review.sealedAt` 人工改回 `null` 而保留磁盘 `review.source.json`——仅检 `state.review.sealedAt` 的单守卫被绕过（`singleGuardCatchesStateRollback: false`），双守卫拦住（`true`）。
  4. **集成兼容边界发现**：若双守卫只判断 `review.source.json` 文件存在性，会在既有用例 `ReviewShip-4`（[qa-vnext2-review-ship.test.mjs:164-176](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/__tests__/qa-vnext2-review-ship.test.mjs#L164-L176) 在 `prepareReview` 前先写一份无 `sealedAt` 的伪造 `review.source.json`）中触发误报；改为判断 `prevSource?.sealedAt` 则既拦住回滚攻击又 100% 兼容 `ReviewShip-4`。
- **唯一推荐方案**：**单次硬锁 + 磁盘 `prevSource?.sealedAt` 双守卫 + `shipFeature` 核验 `source.sealedAt === state.review.sealedAt` + `events.jsonl` 追加 `reviewSha256`**（[review-once.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L250-L270)，**`+3 LOC / +0 正则`**）。
- **为何否决 `hy4` `--reseal`**：① 直接违反 [ADR-0048 §9](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/adr/0048-qa-review-source-receipt.md#L33)（新协议原文由子代理写，主代理不得改原文或重算凭据；需要修正按新轮次处理，而在 Schema 7 下已明文封顶单轮）；② 主代理天然持有 `_qa/state.json` 中的 `nonce`，`--reseal` 等于给主代理开放「合法删减 finding 并洗白凭据」的旁路后门；③ `hy4` 以「在 `kb-delete` 真实序列上硬锁会报 `REVIEW_INTEGRITY_FAILED`」为由否决单次锁定，恰恰搞反了因果——`kb-delete` T44 本就违规改写了已封存的 `review.json`，`ship` 拒绝放行正是防篡改机制按设计生效。

### 分歧 2：跨包运行时依赖逃逸（P0-3 / `hy4` N2）

- **冲突提案**：`hy4` N2 指出审查后修改并提交 `packages/` 下被依赖文件可绕过 `verifyPostReviewScope`（其 A8 验收标准要求 `source.runtimeDepsOid === finalRuntimeDepsOid`）；Gemini 正文及附录 A 未覆盖此漏洞。
- **`/tmp` 实测对照证据**：
  1. **逃逸复现成立**：对 `apps/web/src/a.ts`（import `@repo/shared`）以 `0-finding` 封存后，修改 `packages/shared/src/index.ts` 并 `git commit` → 重跑 `qa check`（`passed: true`，更新 `lastCheck.runtimeDepsOid: 7055b4fb → 16bac556` 与 `relatedFileHashes`）→ 现行 `shipFeature` 因 `codeTreeOid` 未变直接返回 **`READY`**（跨包后门成功逃逸）。
  2. **证伪 `hy4` 简单判等方案（A8）**：在另一隔离沙箱中仅修改测试文件 `a.test.ts`（`verifyPostReviewScope` 明确放行的行为），实测 `runtimeDepsOid` 立即改变（`testOnlyEditChangesRuntimeDepsOid: true`）。若按 `hy4` A8 强制要求 `source.runtimeDepsOid === finalRuntimeDepsOid`，会误杀一切合理的测试微调与合法的 finding 修复。
- **唯一推荐方案**：**双树全生命周期锚定 + 作用域感知的跨包 Post-Review 守卫**（[review-once.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L220-L309)，**`+11 LOC / +0 正则`**）：
  - `prepareReview` 与 `sealReview` 将 `runtimeDepsOid` 写入 `state.review` 与 `review.source.json`；
  - `shipFeature` 校验 `source.runtimeDepsOid` 一致性后，传入 `verifyPostReviewScope` 检查 `reviewRuntimeDepsOid → finalRuntimeDepsOid` 之间**落在 `scopes` 之外**的变更文件：
    - `status === 'M'`：仅当存在有效代码行变动（`rtEff.has(f.path)`）才纳入 `changed`；
    - `status === 'D'`：仅当磁盘文件真实内容不同于审查期版本（`hash-object !== rev-parse`）才纳入（避免在修复 finding 时移除某个未修改共享包的 import 导致被误拦）；
    - `status === 'A'`：仅当新进入闭包的文件相对 `state.baseCommit` 已有修改才纳入（避免修复 finding 时新增引入一个未修改的既有 `@repo/other` 包被误拦）。
  - `/tmp` 实测结果：提交态篡改 `packages/shared`（`M`）或新引入后篡改 `packages/other`（`A`）100% 阻断（`POST_REVIEW_UNREVIEWED_CODE` / `POST_REVIEW_UNREVIEWED_SCOPE`），而纯测试微调、合法修复 finding 与跨未修改包切换导入 100% 放行。

### 分歧 3：双树 OID 消歧与 `qa-worktree` 兼容性（P0-2）

- **冲突提案**：Gemini 正文提议仅将 `falsify.mjs:748` 日志头改名为 `# runtimeDepsOid:` 并微调包头；附录 A 指出单改 `falsify.mjs` 会打断 `qa-worktree.mjs` 且揭露后者绿灯复用当前已失效；`hy4` 仅将其列为文档事实订正。
- **`/tmp` 实测对照证据**：
  1. 在 `.scratch/knowledge-base-deletion/` 全部 30 份日志上实跑现行 [qa-worktree.mjs:168,183](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa-worktree.mjs#L168-L183) 匹配逻辑：按 `lastCheck.codeTreeOid`（`e59ab9d4`）精确命中 **`0` 份**，绿灯复用**在现行 Schema 7 下已彻底失效**；改按 `lastCheck.runtimeDepsOid`（`e9973998`）匹配立即恢复为 **`5` 份**精确命中。
  2. 只改 `falsify.mjs:748` 而不改 `qa-worktree.mjs` 与 6 份脚本镜像，必然破坏 `Contract-5` 与 `qa-worktree` 日志识别。
- **唯一推荐方案**：**三端同步消歧 + 向下兼容 Schema 6**（核心仅 **`+1 LOC / +0 正则`**）：
  1. [falsify.mjs:748](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/falsify.mjs#L748)：日志头 `# codeTreeOid:` 原地改名为 `# runtimeDepsOid:`（**`0` LOC**）；
  2. [review-once.mjs:224](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L224)：审查包头显式说明 `- codeTreeOid: \`...\`（仅 scopes 作用域快照树）` 并新增 `- runtimeDepsOid: \`...\`（作用域非文档文件 + 跨包依赖闭包；命令缓存与日志以此为准）`（**`+1` LOC**）；
  3. [qa-worktree.mjs:168,183](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa-worktree.mjs#L168-L183)（非核心 4 模块，**`0` 额外 LOC**）：`readReuseFingerprints` 优先读取 `data.lastCheck?.runtimeDepsOid || data.lastCheck?.codeTreeOid || ...`，日志头正则改为 `/^# (?:runtimeDepsOid|codeTreeOid):\s*(\S+)\s*$/m`——同时修复 Schema 7 绿灯复用（`0 → 5` 命中）并 100% 兼容 Schema 6 既有 [qa-worktree.test.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/__tests__/qa-worktree.test.mjs)；
  4. 同步 6 份 `.claude/skills/setup-qa-workflow/templates/scripts/` 镜像。

### 分歧 4：未覆盖调用点索引与审查包测试清单（P1-1 / P1-4 vs `hy4` N7）

- **P1-1 调用点索引 `/tmp` 实测**：在三特性真实树及合成「纯删除鉴权守卫行 + 删除邻近函数后注释」仓库上对比 4 种策略（`visibleSet` 统一为 `-U8` 上下文）：

| 实验靶点 | A 现行（`-U8` 上下文） | B Gemini 纯 `+` 行 | C `+` 行 + 仅 `newLn` 删除锚点 | C2 附录 A（`+` 行 + `newLn`/`newLn-1`） |
| :--- | :--- | :--- | :--- | :--- |
| `kb-delete` 真实树 | `3`（全为未改 `getDocumentFormatMeta` 误报） | `0` | **`0`** | `0` |
| `feishu` 真实树 | `18` | `9`（保留 `executeDecisionStep`） | **`9`（保留 `executeDecisionStep`）** | `9` |
| `svs` 真实树 | `7` | `0` | **`0`** | `0` |
| 合成纯删除仓库（删 `deleteKb` 内鉴权守卫 + 删 `safeHelper` 后独立注释） | `['safeHelper', 'deleteKb']`（含误报） | `[]`（**漏检安全删改！**） | **`['deleteKb']`（100% 精确召回、0 误报）** | `['safeHelper', 'deleteKb']`（`newLn-1` 误跨函数） |

  - **唯一推荐**：采纳**方案 C 精简版（`+` 行 + 仅 `newLn` 删除锚点）**（[review-once.mjs:25-107,206-211](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L25-L107)，**`+4 LOC / +0 正则`**）；否决 Gemini 纯 `+` 行方案，同时剔除附录 A `newLn-1` 跨函数误报。
- **P1-4（测试清单）vs `hy4` N7（跨包附录）`/tmp` 实测**：
  - 坚决否决 `hy4` N7（`+51 LOC / +2 正则`，无前瞻白名单生产者，0 即时收益，违背冻结红线）及内联测试 diff（`kb-delete` 审查包暴增 `+120.5%`）；
  - 实测附录 A 提出的 P1-4（TS AST 提取 `it`/`test` 用例名，0 正则）：`kb-delete` 5 份测试含 `86` 个 `it`/`test`（加 `16` 个 `describe` 共 `102`），真实 UTF-8 字节增量为 **`+5,909 B（+25.14%，无行号）`** / **`+6,492 B（+27.61%，含 `L<行号>`）`**（远大于附录 A 所写 `3,162 B / +13.5%`），`feishu` 为 `+7,783 B (+9.06%)`，`svs` 为 `+3,042 B (+1.69%)`；在 [review-once.mjs](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs) 完整实装需 **`+24 LOC`**（使总增量由 `+20` 升至 **`+44 LOC`**），且仅凭标题列表仍无法代替读源码识别 F2 类 `objectContaining` 假绿断言。
  - **推荐**：P1-4 **不纳入本轮 Bundle A 止血**，交由「第六章 · 决策 3」由决策者拍板是否放宽 `≤ +20 LOC` 阈值。

### 分歧 5：`qa check` stdout 剥离 `relatedFileHashes`（P1-2 vs `hy4` N6）

- **`/tmp` 实测**：真实 `kb-delete` `lastCheck` stdout 从 **`17,617 B / 205 行`** 压至 **`2,476 B / 75 行`**（字节 **`-85.95%`**、行数 **`-63.41%`**），保持 13 个顶层键的合法 JSON（`relatedFileHashes` → `relatedFileCount: 129`）；原 `tail -45` 全被 SHA-256 刷屏且无 `passed`/`mutationSummary`，瘦身后 `tail -45` 包含 `mutationSummary` 与 `relatedFileCount`；磁盘 `_qa/state.json` 与 `runCheck()` 返回值保留完整 129 项哈希，`78/78` 单测无一受损。
- **唯一推荐**：**采纳 P1-2**（[cli.mjs:102](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/cli.mjs#L102)，**`+1 LOC / +0 正则`**）；否决 `hy4` N6（`hy4` 用 `head -45` 截断不完整 JSON 当作反驳理由，而 T1 `#496` 的真实诱因是 130 行指纹挤爆输出视野，压至 2.48 KB 后无需截断即可完整阅读）。

### 分歧 6：`ego-browser` 探针传参写法（P4 vs S9）

- **`/tmp` 实测**（真实 [computeCommandScriptSha](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/falsify.mjs#L584-L610) 与 `kb-delete/_qa/state.json`）：
  - `ego-browser nodejs -e "$(cat tc-kb-delete.mjs)"` → `computeCommandScriptSha` 返回 **`'none'`**（脚本修改完全绕过缓存键），同时把整份 212 行脚本正文写入 `_qa/state.json`，使其膨胀至 **`37,045 B`**；
  - `sh -c "ego-browser nodejs < .scratch/knowledge-base-deletion/scripts/tc-kb-delete.mjs"` → 返回真实脚本哈希 **`2973af7f487558df`**，`_qa/state.json` 降至 **`21,808 B`（`-41.13%`）**；且 `feishu` 与 `svs` 归档 `state.json` 均实证该 `< file` 重定向写法已实战跑通。
- **唯一推荐**：**文档与模板统一规范为 `sh -c "ego-browser nodejs < .scratch/<feature>/scripts/<probe>.mjs"`（`0` 核心 LOC）**；否决 `hy4` S9（`hy4` 遗漏 `<` 重定向而直接传位置参数引发 `SyntaxError`，继而误荐回退 `-e "$(cat ...)"`）。

### 分歧 7：零散契约补齐（N8 `cacheHit` / N9 `findings[].category` / N1 `@spec(`）

| 编号 | 源码现状核查 | `/tmp` 实测结论与准确 ΔLOC | 唯一裁决 |
| :--- | :--- | :--- | :--- |
| **N8** | `runCommandCached` 返回 `{ ...slot, cacheHit }`，但 [falsify.mjs:786,794](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/falsify.mjs#L786-L794) 丢弃返回值，`lastCheck` 与 `events.jsonl` 均无缓存命中记录。 | 收集各命令槽命中态为 `commandCacheHits`（比单一布尔值更准确表达多槽部分命中）并写入 `lastCheck`，并在 `events.jsonl` `check` 事件记录 `cacheHits` 计数：**`+2 LOC`**（`falsify.mjs`）。 | **采纳** |
| **N9** | [code-axis.md:24](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.claude/skills/code-review/references/code-axis.md#L24) 规定 `findings[].category` 必填，[review-once.mjs:261](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L261) `FINDING_INVALID` 校验遗漏 `!f.category`。 | 补 `!f.category` 成本 **`+0 LOC`**；实测发现会拦截 [qa-vnext3-union.test.mjs:157,296,303](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/__tests__/qa-vnext3-union.test.mjs#L157-L303) 中 3 处遗漏 `category` 的既有夹具，须同批补齐测试夹具。 | **采纳** |
| **N1** | `.claude/skills/` 与 4 份工作流文档 `@spec(` 均为 `0` 命中，但 [qa-vnext2-contract.test.mjs:83-89,148-152](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/__tests__/qa-vnext2-contract.test.mjs#L83-L152) 的 `legacyTokens` 未锁定 `'@spec('`。 | 两处 `legacyTokens` 补 `'@spec('`（`0` 核心 LOC）；向技能注入 `// @spec(US-1)` 负向实测 `Contract-4` 立即失败拦截。 | **采纳** |

---

## 三、整包止血原型集成验证实测

在 `/tmp/qa-final-arbitration/integrated-repo`（完整复制主仓 `tooling/`、`.claude/skills/`、`docs/agents/` 与 `package.json`，软链 `node_modules` 与 `apps/web`）上，将全部推荐补丁一次性合入后实测结果如下：

### 3.1 核心 4 模块预算实测对照（`qa-vnext2-contract.test.mjs` 同口径）

| 模块 | 基线 LOC / 正则 | Bundle A（推荐止血） | Bundle A 净变化 | Bundle B（+P1-4） | Bundle B 净变化 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `tooling/scripts/qa/cli.mjs` | `143 / 0` | `144 / 0` | **`+1 / 0`** | `144 / 0` | `+1 / 0` |
| `tooling/scripts/qa/core-git.mjs` | `392 / 5` | `392 / 5` | **`0 / 0`** | `392 / 5` | `0 / 0` |
| `tooling/scripts/qa/falsify.mjs` | `809 / 21` | `811 / 21` | **`+2 / 0`** | `811 / 21` | `+2 / 0` |
| `tooling/scripts/qa/review-once.mjs` | `561 / 8` | `578 / 8` | **`+17 / 0`** | `602 / 8` | `+41 / 0` |
| **核心 4 模块合计** | **`1,905 / 34`** | **`1,925 / 34`** | **`+20 / 0`** | **`1,949 / 34`** | **`+44 / 0`** |
| **距物理红线余量（2,000 / 49）** | `95 / 15` | **`75 / 15`** | — | `51 / 15` | — |

> 注：`qa-worktree.mjs` 修改不占用核心 4 模块预算，自身由 `Contract-5` 锁定与模板镜像逐字节同步。

### 3.2 回归套件与 7 组红→绿反例实测结果

1. **回归测试全绿（`78 / 78 pass`, `0 fail`, `0 skipped`, `6.59s`）**：覆盖 `qa-vnext2-contract`（5/5，包含 `Contract-1..5`）、`qa-vnext2-core-git`（6/6）、`qa-vnext2-falsify`（22/22）、`qa-vnext2-review-ship`（14/14）、`qa-vnext2-cli-e2e`（3/3）、`qa-vnext3-union`（8/8，已同步补齐 3 处夹具 `category`）、`qa-worktree`（2/2）及 `qa-browser-helper`（18/18）；另在 Bundle B 形态下复跑 `qa-vnext2-contract` 亦 **5/5 通过**。
2. **7 组红→绿反例全部 `[PASS]`**：
   - `P0-1 + N9`：缺 `category` 抛 `FINDING_INVALID` 且不锁定；补全后首封成功；同 `nonce` 二次覆盖抛 `REVIEW_ALREADY_SEALED`；人工回滚 `state.review.sealedAt = null` 仍被 `prevSource?.sealedAt` 拦截；`events.jsonl` 精确记录 `reviewSha256`。
   - `N2`：0-finding 后纯改测试放行 `READY`；修改并提交 `packages/shared` 后重跑 `check` 再 `ship` 立即抛 `POST_REVIEW_UNREVIEWED_CODE` 拦截；finding 修复期间切换导入至未修改 `packages/other` 放行，随后提交篡改 `packages/other` 立即抛 `POST_REVIEW_UNREVIEWED_SCOPE` 拦截。
   - `P0-2 + N8`：`commandCacheHits` 首跑 `false`、重跑 `true`；包头含双 OID 口径说明；日志头输出 `# runtimeDepsOid:`；`qa-worktree finish --apply` 在 Schema 7 双树下成功命中并沿用既有绿灯日志放行。
   - `P1-2`：`cli.mjs check` stdout 无 `relatedFileHashes` 且为合法 JSON（含 `relatedFileCount`），磁盘 `_qa/state.json` 保留完整哈希。
   - `P1-1`：合成纯删除鉴权守卫行场景精确捕获 `deleteKb`，且不误报邻近未修改函数 `safeHelper`。
   - `N1`：向技能文件临时注入 `// @spec(US-1)` 后 `Contract-4` 立即转红阻断。

---

## 四、严格分轨落地方案（A / B / C / D 四轨隔离）

> 严格执行 [qa-workflow.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/agents/qa-workflow.md#L43) 的 `ENGINE_FEATURE_MIXED_COMMIT` 规则：轨道 A 必须作为纯净工具提交落盘，严禁与任何业务代码（轨道 D）混改。

### 轨道 A · Schema 7 引擎止血补丁（Bundle A：`+20 LOC / +0 正则`）

| 序号 | 目标文件与精确行号 | 精确修改内容 | 核心 ΔLOC |
| :--- | :--- | :--- | :---: |
| **A1** | [cli.mjs:102](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/cli.mjs#L102)（P1-2） | 打印前浅解构 `const { relatedFileHashes, ...stdoutResult } = result;`，输出 `{ ...stdoutResult, relatedFileCount: Object.keys(relatedFileHashes ?? {}).length }`（磁盘 `_qa/state.json` 与 `runCheck` 返回值不变）。 | **`+1`** |
| **A2** | [falsify.mjs:748](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/falsify.mjs#L748)（P0-2①） | 日志头 `# codeTreeOid: ${codeTreeOid}` 改名为 `# runtimeDepsOid: ${codeTreeOid}`。 | **`0`** |
| **A3** | [falsify.mjs:782-795,805-807](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/falsify.mjs#L782-L807)（N8） | 收集 `explicitRuns` 与 `pending` 的 `runCommandCached` 返回值构造 `commandCacheHits` 映射写入 `state.lastCheck`，并在 `check` 事件记 `cacheHits` 计数。 | **`+2`** |
| **A4** | [review-once.mjs:25-107,206-211](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L25-L107)（P1-1 方案 C） | `parseDiffCoveredLineMap` 同时返回 `{ covered, changed }`（`changed` 含 `+` 行与 `-` 删除锚点 `newLn`），`buildUncoveredCallsiteIndex` 用 `changedLines` 判被修改函数、用 `diffCoveredLines` 排除 `-U8` 已可见调用点。 | **`+4`** |
| **A5** | [review-once.mjs:220,224](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L220-L224)（P0-2③ + N2） | `state.review` 增存 `runtimeDepsOid: state.lastCheck.runtimeDepsOid`；包头标注 `codeTreeOid` 为作用域快照树并增列 `- runtimeDepsOid:` 说明。 | **`+1`** |
| **A6** | [review-once.mjs:250-270](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L250-L270)（P0-1 + N9 + N2） | 入口读磁盘 `review.source.json` 并判 `if (state.review.sealedAt \|\| prevSource?.sealedAt)` 抛 `REVIEW_ALREADY_SEALED`；`FINDING_INVALID` 校验补 `\|\| !f.category`；`sourceDoc` 写入 `runtimeDepsOid`；`review_seal` 事件追加 `reviewSha256`。 | **`+3`** |
| **A7** | [review-once.mjs:296-309,434-438](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa/review-once.mjs#L296-L309)（N2） | `shipFeature` 校验 `source.sealedAt` 与 `source.runtimeDepsOid` 一致性；`verifyPostReviewScope` 对 `reviewRuntimeDepsOid → finalRuntimeDepsOid` 中作用域外依赖文件按 `M/D/A` 精确校验，阻断提交态跨包逃逸而不误杀合法修复与测试调整。 | **`+9`** |
| **A8** | [qa-worktree.mjs:168,183](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa-worktree.mjs#L168-L183)（P0-2②） | `readReuseFingerprints` 优先匹配 `runtimeDepsOid`（向下兼容 Schema 6 `codeTreeOid`），日志头匹配 `/^# (?:runtimeDepsOid\|codeTreeOid):\s*(\S+)\s*$/m`。 | **`0`（非核心）** |
| **A9** | 镜像与测试文件（0 核心 LOC） | ① 复制同步 6 份 `.claude/skills/setup-qa-workflow/templates/scripts/` 镜像过 `Contract-5`；<br>② [qa-vnext2-contract.test.mjs:88,151](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/__tests__/qa-vnext2-contract.test.mjs#L88-L151) 两处 `legacyTokens` 补 `'@spec('`（N1）；<br>③ [qa-vnext3-union.test.mjs:157,296,303](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/__tests__/qa-vnext3-union.test.mjs#L157-L303) 补齐 `category` 字段；<br>④ 在 `qa-vnext3-union.test.mjs` / `qa-worktree.test.mjs` 补齐 P0-1（同 nonce + 回滚双守卫）、N2（跨包 M/A 提交逃逸 + 合法跨包切换放行）、P0-2（Schema 7 worktree 复用）、P1-1（纯删除鉴权守卫）、P1-2（stdout 瘦身）、N8（`commandCacheHits`）与 N9（缺 `category` 拦截）可证伪单测。 | **`0`** |

**轨道 A 一键验收命令**（主仓实施后执行）：

```bash
# 全量契约 + 引擎单测 + 盲测靶（须 80+/80+ 全绿，core 4 模块 <= 2,000 LOC，正则 < 50）
pnpm qa:test

# 负向校验 N1（确认注入 '@spec(' 后 Contract-4 必红，验证后立即 git checkout 复原）
# node --test tooling/scripts/__tests__/qa-vnext2-contract.test.mjs
```

### 轨道 B · 文档与协议对齐（`0` 核心 LOC）

| 目标文件 | 精确修改说明 |
| :--- | :--- |
| [qa-protocol.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.claude/skills/code-review/references/qa-protocol.md)（同步 `templates/code-review/references/qa-protocol.md`） | ① 第 2 节注明：若子代理运行环境无原生 `write` 工具，直接使用 `cat > .scratch/<feature>/review.json << 'EOF'` 写出；<br>② 明确 `codeTreeOid`（仅 `scopes` 快照树）vs `runtimeDepsOid`（含跨包依赖与测试，命令日志以此为准）区别，防止子代理误判漂移；<br>③ 明确 `--seal` 单次不可逆锁定，`review.source.json` 写出后严禁再次修改 `review.json`。 |
| [qa-workflow.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/agents/qa-workflow.md)（同步 `templates/qa-workflow.md`） | ① 阶段 4 注明 `qa check` 默认 stdout 即紧凑 JSON（`relatedFileCount` 替代 `relatedFileHashes` 明细，完整哈希见 `_qa/state.json`）；<br>② 阶段 5 给出标准可复制命令 `node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- sh -c "ego-browser nodejs < .scratch/<feature>/scripts/<probe>.mjs"`；<br>③ 阶段 7 注明 `reusedFromCheck: true` + `durationMs: 0` 表示交付阶段安全复用同 `runtimeDepsOid` 下的 `check` 结论。 |
| [qa-test-planner/SKILL.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.claude/skills/qa-test-planner/SKILL.md)、[to-spec/SKILL.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/.claude/skills/to-spec/SKILL.md)（同步 `templates/to-spec/SKILL.md`、`templates/skill-customizations.md`） | 增加明确禁用条款：「严禁从历史旧特性复制已废除的 `// @spec(US-x)` 注释锚点」；阶段 3B 明确作用域仍通过人工白名单传给 `qa init`。 |
| 可选历史归档清理（不影响引擎） | 若团队希望同步清理已归档特性 `.scratch/knowledge-base-deletion/`：修订 `spec.md`（I1 检索范围不可观测原因移入 Out of Scope、I3 纠正 `assertTouchTargets44` 为 `page.evaluate` 实现、I9 补记 30 条 `QA_PROBE`、N1 删 `@spec(` 锚点列、N4 删悬空「见下方 VisualTarget」）及 `scripts/tc-kb-delete-mobile.mjs:73` 注释（写明实际为 0.9× 坐标缩放而非事件未投递）。 |

### 轨道 C · 明确拒绝的规则膨胀与历史倒车项

| 拟议条目 | 拒绝依据（实测反例 / 历史 ADR 红线） |
| :--- | :--- |
| **`--reseal` 与事件流覆盖链（`hy4` S3）** | 违背 `ADR-0048 §9`「取消新协议同轮纠偏」；主代理持有 `nonce` 时等同合法覆写后门。 |
| **S1 单点缺失型 AST 规则（`prisma.*.delete` 必套 `try/catch`）** | 违背 `ADR-0089` 分歧轴 6；规则+测试约 `307 LOC`（若放核心直接爆到 `2,057 > 2,000`）；仅覆盖单点语法组合，对封装 helper（RB-A/RB-B）即刻失明，且历史上 `ADR-0068` 静态闭包以 `0/62` 失效退役；缺失型缺陷由正交的单轮独立审查兜底（本轮 F1/F3 100% 命中）。 |
| **S5 / S10 / I2（`@spec(US-x)` 扫描门禁与零台账例外）** | `@spec(US-x)` 已由 `ADR-0081 5A` 正式废除，对账台账已由 `ADR-0077` 废除；做进机器门禁将对现代用例产生 100% 误报。 |
| **S7（`ship` 内置 `git stash` 跑全量套件基线）** | `qa ship` 禁止对用户工作树执行 `git stash`/`checkout` 破坏性写操作（3D 并发危险）；且 `ADR-0081 5A` 禁止维护存量红灯豁免白名单，正解是直接清零 2 个存量红灯测试。 |
| **S8（`qa init` 解析 `spec.md` Markdown 表格推导作用域）** | 违背 `ADR-0077` 零耦合散文原则；真实接缝表含「同上」等自然语言行导致解析脆弱，且整周期 `qa init` 仅耗时 `0.304s` OS 执行。 |
| **S4（把 `ego-browser` 0.9× 触控缩放塞入核心 `probeContract`）** | 属外部宿主视口几何/坐标空间怪癖，[qa-browser-helper.mjs:15](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/tooling/scripts/qa-browser-helper.mjs#L15) 已明文规定精确 390px 真实点击优先原生 Playwright。 |
| **N7（跨包证据白名单附录，+51 LOC / +2 正则）** | 超出冻结预算且增加 2 条正则，目前无前瞻性白名单生产者，实际收益与是否降误漏均未实证。 |
| **审查包内联测试 diff（+28.3 KB / +120.5%）** | 包体翻倍将过早推高模型上下文思考膨胀区；仅在是否采纳轻量用例名清单（P1-4）上交由「决策 3」拍板。 |
| **N3（插件层 `qa-lint-ignore` 抑制通道）** | 当前语料 0 误报，延后至未来解冻窗口，不挤占本轮 `≤ +20 LOC` 止血预算。 |

### 轨道 D · 独立剥离的业务代码缺陷（R1–R5）与存量红灯测试

> 以下均属**已交付业务代码或存量业务测试债务**，与 QA 引擎本身无关，**严禁混入轨道 A 提交**。

1. **知识库硬删除（`1f9c8608`）抽检确认的 5 项业务缺陷（R1–R5）**：
   - **R1**（高危 · 不可逆数据丢失，代码路径推演）：[route.ts:245-262](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/api/knowledge-bases/%5Bid%5D/route.ts#L245-L262) 先物理删除对象存储再调用 `prisma.knowledgeBase.delete`；若存储删除成功而 DB 删除抛错，外层 catch 返回 500「删除知识库失败，请稍后重试」，但原件已被物理销毁且无任何补偿记录。
   - **R2**（中危 · 跨进程孤儿存储对象，时序推演）：`apps/worker/src/workers/rag-index/processor.ts:68-81,158,176-190` 仅在任务开头查一次文档存在性；若 `DELETE` 落入解析与回写窗口之间，Worker 随后仍会 `upload` 衍生正文或源资产，库行级联清除后留下永久孤儿对象。
   - **R3**（中危 · 在途请求回流并重启 404 轮询，代码路径推演）：[use-knowledge-lifecycle.ts:184](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/knowledge/_lib/use-knowledge-lifecycle.ts#L184) 的 `clearLocalDocuments` 分支清空文档列表时未递增 `docRequestIdRef`，导致与 `:88`/`:95` 竞态守卫耦合失效，旧库在途 `loadDocuments` 响应可回写已删库文档并重触发轮询。
   - **R4**（中危 · 确定性可复现，违背中文 UI 红线）：[knowledge-workspace.tsx:402,433](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/knowledge/knowledge-workspace.tsx#L402-L433) 两处 `await res.json()` 未加 `.catch(() => ({}))` 兜底（同文件 `:347` 已有此范式），上游返回 HTML 502/504 时会将原生英文 `SyntaxError` 直接渲染给用户。
   - **R5**（低-中危 · 确定性可复现，口径虚报一倍）：[route.ts:226,247,257](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/api/knowledge-bases/%5Bid%5D/route.ts#L226-L257) 返回的 `residualObjects` 统计存储键数（DOCX/XLSX/CSV 每篇占 2 键），[knowledge-workspace.tsx:445](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/knowledge/knowledge-workspace.tsx#L445) 却直接展示「有 N 个文件未能回收」。
2. **2 个存量 Web 红灯测试（本轮实跑复现 `2 failed / 13 passed`）**：
   - `apps/web/src/stores/hydration-recovery.test.ts`（水合回调约束失败 1 例）
   - `apps/web/src/stores/structural-constraints.test.ts:105`（聊天工作区调用 `switchProvider(` 约束失败 1 例）
3. **`DESIGN.md §8.4` 弹窗例外同步**：将「不可逆删除确认轻弹窗允许桌面/移动端统一居中 Dialog（而非底部抽屉）」明确写入 `DESIGN.md`（或按规范调整组件），消除长期文档分叉。

---

## 五、Schema 7 量化解冻触发条件

冻结期间**不立项 Schema 8**；仅当下列任一可机验条件成立时触发**重新评估**（不代表自动重建引擎）：

| 编号 | 机验触发条件 | 阈值 | 当前基线值 |
| :--- | :--- | :--- | :--- |
| **U1** | 同一模式缺陷跨真实特性复现且无法在扩展点修复、必须修改底层事实源 | `≥ 2` 个特性 | 未触发（P0-1/N2/P0-2 均在 Schema 7 现有原语内收敛） |
| **U2** | 同等规模单轮审查墙钟显著恶化且不可归因于模型自身输出生成 | `> 60 min` | `23.87 min`（T3 自身生成占 `99.8%`） |
| **U3** | `qa check` 基础命令槽缓存命中率持续低于阈值且同树重复跑 `> 3` 次 | 命中率 `< 25%` 且重跑 `> 3` | 基础槽 `35.29%` / 同树重跑命中 `100%` |
| **U4** | 引擎纯计算与 I/O（OS 实测扣委派）占活跃交付窗比重突破噪音地板 | `> 5%` | **`0.61%`（`34.83s / 5,726.02s`）** |
| **U5** | 核心 4 模块预算余量在止血后仍跌破警戒线（触发插件化拆出或压缩） | 余量 `< 30 LOC` 或 `< 5` 正则 | **余量 `75 LOC / 15 正则`**（Bundle A） |
| **U6** | Schema 7 在真实 Next.js + `ego-browser` + DB 全栈重跑历史完整特性暴露机制性失败 | `≥ 1` 个真实特性端到端失败 | 尚未做历史特性全栈回放（当前唯一验证缺口） |

---

## 六、仅留给决策者拍板的 4 项偏好与投入取舍

所有技术可证伪问题已全部通过 `/tmp` 实测裁决，仅以下 4 项涉及产品投入优先级、流程摩擦容忍度与 ADR 规范取舍的交由你拍板后再启动主仓修改：

### 决策 1：冻结 Schema 7 后，是否专项投入优化独立审查子代理（含模型/思考档位调整与 `ADR-0048 §4` 的张力）

| 选项 | 具体做法 | 量化收益与代价 | 建议 |
| :--- | :--- | :--- | :--- |
| **1A · 先落地轨道 A+B 止血，观察 2–3 个真实特性** | 保持当前审查子代理模型/思考档位不变，先吃掉双 OID 消歧、heredoc 兜底、禁二次封存的确定性红利（并可在 `code-axis.md` 加 1 句反外部库深挖边界约束）。 | **收益**：0 ADR 冲突，立即可消除 T3 中明确归因摩擦（双 OID 排查与重复封存/试错，预计可压减数分钟空耗与多轮上下文膨胀），同时观察 3/3 真阳性召回是否稳定。<br>**代价**：若深层推理链仍占 ~14–16 分钟，单轮审查仍需约 15–18 分钟。 | **推荐（首选）** |
| **1B · 同步立项专项优化审查子代理（修订 `ADR-0048 §4`）** | 宿主层为 `verifier` 补齐原生 `write` 工具，并立项对中/高思考档位做对照盲测（须同步修订 `ADR-0048 §4`「不记录模型」红线，否则无法在凭据上溯源对比）。 | **收益**：直击占活跃窗 `25.01%` 的头号瓶颈，有望将单轮压向 5–10 分钟级。<br>**代价**：须改 `ADR-0048 §4`；低一档思考存在让 F1/F3 类跨文件竞态召回率回退的风险（目前无实测样本证明召回不降）。 | 可在 1A 观察 2 特性后再决定 |
| **1C · 仅在 `code-axis.md` 增加反外部库深挖约束** | 在 `code-axis.md` 明确禁止深挖 `node_modules/` 源码，不动模型档位与 `ADR-0048`。 | 零成本、零 ADR 冲突，建议直接并入 **1A** 同步执行。 | 并入 1A |

### 决策 2：是否将 `spec.md` 主链路断言缺失（I1）在 `code-axis.md` 升级为默认 `high-risk`

| 选项 | 具体做法 | 量化收益与代价 | 建议 |
| :--- | :--- | :--- | :--- |
| **2A · 升级为默认 `high-risk`（`browser-probe`）** | 在 `code-axis.md` 维度 1 增加 1 句：「`spec.md` 主链路断言（VisualTarget）在 `evidenceLogs` 中无对应校验且未在 Out of Scope 登记豁免时，默认按 `high-risk`（`browser-probe`）写入 `findings[]` 而非 `optionalSuggestions[]`。」 | **收益**：`0` 核心 LOC 堵住 `spec` 承诺与实测脱节在 `ship` 时被静默放行（`kb-delete` 中审查者发现 I1 却放进 `optionalSuggestions` 导致直接 `READY`）。<br>**代价**：若确实故意放弃某条主链路断言，必须在 `Out of Scope` 诚实登记，否则阶段 7 被退回补跑探针（~1–2 分钟/次）。 | **推荐** |
| **2B · 维持审查者自由裁量** | 不写死升级规则，继续由审查者自行决定写进 `optionalSuggestions` 或 `findings`。 | **收益**：减少弱关联断言导致的阶段 7 阻断。<br>**代价**：类似「退出检索范围未实测」的承诺脱节将继续靠人工抽检发现。 | 不推荐 |

### 决策 3：是否硬守 `≤ +20 LOC` 冻结阈值（决定 P1-4 用例名清单是否纳入本轮）

| 选项 | 具体做法 | 量化收益与代价 | 建议 |
| :--- | :--- | :--- | :--- |
| **3A · 硬守 `≤ +20 LOC`，本轮仅合入 Bundle A（`1,925 / 2,000 LOC`）** | 仅合入轨道 A 的 7 项核心止血（`cli +1, falsify +2, review-once +17`，合计 `+20 LOC / +0 正则`，余量 `75`）。 | **收益**：全部 P0 漏洞（P0-1/N2/P0-2）与高确定性 P1（P1-1/P1-2/N8/N9/N1）全数闭合；保留 `75 LOC` 健康余量。<br>**代价**：审查包仍只列测试文件名，审查子代理核对用例详情时仍需自行按需 `read_file`。 | **推荐** |
| **3B · 放宽至 `+44 LOC`，同步合入 Bundle B（含 P1-4，`1,949 / 2,000 LOC`）** | 在 Bundle A 基础上于 `review-once.mjs` 增设 TS AST 提取 `it`/`test` 用例名清单段（额外 `+24 LOC / +0 正则`，余量 `51`）。 | **收益**：审查者可直接看到全部 86 条用例名称与行号，减少全量读测试文件诉求。<br>**代价**：突破 `+20 LOC` 冻结线；`kb-delete` 审查包体积净增 **`+6.49 KB（+27.61%）`**，且标题列表仍不能替代读源码识别 F2 类 `objectContaining` 假绿。 | 备选 |

### 决策 4：轨道 D（R1–R5 业务缺陷与 2 个存量红灯测试）的排期优先级

| 选项 | 具体做法 | 量化收益与代价 | 建议 |
| :--- | :--- | :--- | :--- |
| **4A · 分两笔独立小单推进（先清存量红灯，再独立修复 R1–R5）** | ① 立即快车道（~30 min）修复 `hydration-recovery.test.ts` 与 `structural-constraints.test.ts` 并同步 `DESIGN.md §8.4` 弹窗例外；<br>② 另开独立标准车道特性全量修复 R1–R5（优先解决 R1 存储/删库事务补偿与 R3 `docRequestIdRef` 竞态，同步修 R4 `.catch`、R5 键/文件文案、R2 Worker 联防）。 | **收益**：立刻解除全仓 `pnpm --filter @repo/web test` 长期带红运行对后续特性的制约（根治 S7 需求），并彻底消除 R1 不可逆数据损坏与 R3 轮询异常。<br>**代价**：需投入约 0.5–1 天；R2 跨 `apps/web` 与 `apps/worker` 须走一轮完整标准车道单轮审查（约 +15–25 min）。 | **推荐** |
| **4B · 只修 2 个存量红灯 + R4/R5，R1/R2/R3 登记延后** | 1 小时内仅修确定性纯 UI/文案与存量测试，R1/R2/R3 作为已知风险保留。 | **收益**：短期投入低，免跨 Worker 联审。<br>**代价**：线上保留「提示删除失败但数据已被物理毁掉（R1）」的高危数据损失窗口。 | 备选 |
| **4C · 全部登记不修** | 维持现状，不投入任何修复。 | **收益**：零即时投入。<br>**代价**：保留 R1 不可逆数据损失与全仓持续红灯。 | 不推荐 |

---

## 附：`/tmp` 隔离验证索引（可复跑）

- 7 项技术分歧独立实测脚本：`/tmp/qa-final-arbitration/run-experiments.mjs`
- Bundle A & Bundle B 整包合入与 78/78 + 7 组反例集成验证脚本：`/tmp/qa-final-arbitration/run-integrated.mjs`
- 主仓当前状态：`git diff` 为空，仅未跟踪 3 份报告（`docs/reports/2026-12-11-qa-workflow-*.md`），工作区零污染。
