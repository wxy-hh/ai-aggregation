# 工具脚本

## init.sh

初始化项目，包括：
- 检查环境依赖
- 安装 npm 包
- 启动 Docker 服务
- 初始化数据库
- 创建环境变量文件

```bash
bash tooling/scripts/init.sh
```

## clean.sh

清理项目，删除所有 node_modules、构建产物等。

```bash
bash tooling/scripts/clean.sh
```

## dev.mjs

本地开发启动脚本，包括：
- 加载 `apps/web/.env.local` 作为 Web 与 Worker 共享环境
- 输出关键环境状态（仅显示 `SET/UNSET`，不打印真实密钥）
- 检查本机 `Redis` 是否可用
- 若检测到本地 `redis-server`，则尝试后台启动
- 若检测到 Homebrew 已安装 `redis`，则尝试 `brew services start redis`
- 若本机安装了 Docker，则可回退执行 `docker compose up -d redis`
- 启动前清理旧的 `turbo dev` / `worker tsx` 进程，避免多套进程抢任务
- 启动 `@repo/web` 与 `@repo/worker` 的开发进程

```bash
pnpm dev
```

推荐只使用根目录 `pnpm dev` 启动本地联调，不要并行手工执行 `pnpm dev:web` 与 `pnpm dev:worker`。

## qimen-check.mjs

奇门链路本地自检脚本：
- 先请求 `/api/destiny/qimen/analyze/start`
- 再轮询 `/api/destiny/qimen/analyze/sections/baseResult`
- 若失败，直接输出状态与错误信息

```bash
pnpm qimen:check
```

## seed-docs-corpus.mts (RAG 首发语料导入种子脚本)

将本仓库 `docs/` 目录下的核心技术 Markdown 文档（roadmap、19 份 ADR、project-guide、qa-workflow 系列等）通过正常上传管道（同用户界面上传同一入口）批量入库为一个「工程文档」知识库并索引至全部就绪：
- 严格遵循鉴权、格式校验与单库 50 篇限额
- 支持幂等重跑与 `--reindex` 单调版本更新
- 内置自动化抽查验证（ADR-0008、ADR-0014、连败熔断等词法全文检索命中校验）

```bash
# 默认模式：幂等复用已就绪文档
pnpm rag:seed

# 强制重传模式：递增版本 (version+1) 并原子替换切片
pnpm rag:seed --reindex
```

## 基础设施命令

```bash
pnpm infra:up
pnpm infra:down
pnpm infra:logs
```

适合团队协作、联调和更贴近生产的本地环境。

## QA 工作流脚本

### qa-check.mjs

通过 `node tooling/scripts/qa-check.mjs <plan|acceptance|review> .scratch/<feature>`（或项目已有 `pnpm qa:check -- ...` 快捷方式）显式检查计划、验收或审查；`gate-plan-*` 与 `gate-acceptance-*` 门禁日志必须经 `qa-run` 直接调用 `node .../qa-check.mjs` 生成，快捷方式生成的 argv 不会被门禁识别。实现按 `OPT-14` 与 `ADR-0069` / `ADR-0072` 拆分为 `tooling/scripts/qa-check/` 下 6 个无环子模块（`plan.mjs`、`script-scan.mjs`、`provenance.mjs`、`spec-coverage.mjs`、`acceptance.mjs`、`review-triage.mjs`）+ 薄入口 `qa-check.mjs`。只接受 Schema 4：核对断言标记、用例绑定、全状态对账、截图字节与 PNG 元数据校验（空白图报 `BLANK_SCREENSHOT`、响应式/移动断点缺少窄视口证据报 `MISSING_NARROW_VIEWPORT`，允许 DPR=2 竖屏裁剪与小元素裁切）、确定性过程脚本引用闭包（含 `# script:` 头字段与 `SCRIPT_DIR`/变量赋值闭包）、正交双轴（`Code` / `Verify`，`[C<n>]` / `[V<n>]`）审查来源与 Claude Code 0 子代理硬拦截（`REVIEW_PROVENANCE_UNVERIFIED`）、交付验证事件时间（非零退出即 `VERIFICATION_FAILED` 阻断，不设既有失败豁免；`extractFailedTestsFromLog()` 仅用于失败项集合解析与展示）；统一实行 challenge 单轨协议，缺失或损坏 `_qa/review-challenge.json` 时阻断为 `MISSING_REVIEW_CHALLENGE`，有效 challenge 下校验 `.source.json` 并输出「来源核验」强度行（转录（强）／自述凭据（弱）／未核验（人工））；核对 `_qa/round-snapshots/r<n>/manifest.json`（审查途中修改代码/术语/`spec.md` 即报 `SUPERSEDED`）；仅支持 `QA Review Coverage: 2`（v2 在 `acceptance` 阶段生成按过程脚本/测试聚合的 `reviewUnits`、写入 `evidenceTree` 与剔除 `## 交付验证` 的 `qaPlanDigest` 并为每个 unit 预锚精确 `path:line`，未改动存量非高风险回归标 `sampled`；`r2+` 支持精确三哈希继承及修正版 `ADR-0068` 静态导入闭包继承（由 `analyzeStaticImportClosure()` 计算 `closureHash`）：支持多级 `export *` 递归 barrel 导出与多行字符串字面量还原，覆盖静态绑定与非测试源码扩展，命中环境变量/动态加载/运行时注入/外部 I/O/未解析模块等不可静态排除条件时 fail-closed 置 `null` 并写入 `closureInvalidationReasons`，已核实单元自动标 `inherited` 且支持回查全量快照基线）；全版本要求源码引用命中目标行前后 `±5` 行真实测试或断言谓词（封堵 `:1` 敷衍）；支持 `r2+` 按 `requiredAxes` 与 `scanCompletedInitialAxes` 首审状态路由及跨树轴复用（漏首审报 `INITIAL_REVIEW_MISSING`）；核对 7 列结构化分流表（`编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由`）；检测跨轮重复起号冲突（`FINDING_ID_COLLISION`）与最新轮未复审发现错标「已修」（`UNREVIEWED_FIX_CLAIM`）；默认自动上限收紧为 `r2`（超过或达上限未闭环时输出 `暂停终态: WAITING_HUMAN` / `PACKAGE_INVALID` / `WAITING_INFRA` 与含 `## 双轴分歧对照` 的人工决策包）；其他 Schema 报 `UNSUPPORTED_SCHEMA`。

### review-package.mjs

实现按 `ADR-0070` 与 `ADR-0072` 拆分为 `tooling/scripts/review-package/` 下 7 个无环子模块（`core.mjs`、`snapshot.mjs`、`context-bundle.mjs`、`dispatch-bundle.mjs`、`delta-hunk.mjs`、`seal.mjs`、`triage-scaffold.mjs`）+ 薄入口 `review-package.mjs`（`<= 180` 行），并日落 v1 五列清单、`axis === 'spec'` 与裸行首 `[C1]` 定义兼容。改代码前用 `node tooling/scripts/review-package.mjs init .scratch/<feature> -- <路径...>` 建立基线并冻结计划，需要扩大范围时用 `add`，审查时默认先执行 `qa-preflight` 静态预检（可用 `--skip-preflight` 应急跳过）与 2 秒只读可封存性预检（核对 `_qa/spec-review-checklist.json` 的 `evidenceTree`、`qaPlanDigest` 与同树 `gate-acceptance-*.log`，`r1` 轻校验 `.scratch/<feature>/us-traceability.md`，`r2+` 经 `delta-hunk.mjs` 拦截 `本次修` 旧侧 `±20` 窗口未改动或缺少历史定位锚点之 `FIX_NOT_IN_DELTA` 与未交证据的 `INCOMPLETE_TRIAGE`，支持 `移位：<新path:line>（原因）` 透传；放行合法 `ASSERTION_BLOCKED`，旧验收、失鲜清单或必审行缺谓词候选均按 `PACKAGE_INVALID` 阻断；不在 `collect` 内重跑 acceptance），再由 `collect`（默认拒绝 `r3+`，人工授权追加须显式传 `--allow-manual-round --human-approval "<授权摘要>"`）生成含 Rename 折叠与 `-U8` 上下文窗口的 `review-package.diff`、`_qa/round-snapshots/r<n>/` 轻量不可变快照、`r2+` 相邻快照 `-U8` 机器差量 `_qa/review-package-delta.diff`、`< 3 KB` 结构化 `_qa/review-brief.md`（带链接指针与快照 `spec.md`/ADR/`GLOSSARY.md` 入口；`V5` 在 `r2+` 已首审轴移除去全量基线引导）、标准化派发包 `_qa/review-dispatch/r<n>-{code,verify}{,-resume}.md`（`Code` 直指向 `code-packet.md`，`Verify` 第 0 步指向 `verify-machine-facts.md`）与双轴骨架 `_qa/skeleton-{code,verify}.md`、四件套上下文包：`_qa/review-context/assertion-slices.md`（提取全部命中区间，既有单段 120/单文件 240 行上限，`r1` 新测试紧凑锚点表）、`_qa/review-context/symbol-index.md`（16 KB 封顶且支持 `--untracked` 与 `deltaChangedFiles` 导出符号兜底）、`_qa/review-context/verify-machine-facts.md`（`V2` 确定性活跃日志计数/树新鲜度/绑定精准谓词行与分层隔离账本）与 `_qa/review-context/code-packet.md`（`V1_Balanced` Code-only 去重闭合包：物理剔除测试 diff/命中、大清单仅 TOC、低密度大代码给大纲+变动窗口、1 跳被调依赖定义、Caller 微切片及防循环护栏）、含 `renames`/`snapshotDir`/`initialReviewAxes` 的 `review-package.json` 及带全历史编号登记（`reservedIds`/`nextIds`、`requiredAxes`、`initialReviewAxes`）的 `_qa/review-challenge.json`。派发前运行 `record-dispatch` 记录 `attempts[]`，仅正常结束未封存（明确排除 `INFRA_UNAVAILABLE`）时可经 `record-resume` 执行每轮每轴硬上限 1 次的固定模板受控续传（局部修订 ADR-0040/0054，保留 ADR-0065 429 否决）；两轴封存后可运行 `check-ready` 检测（零未决阻断直接输出 `REVIEW_CONVERGED`），未齐轴时 `scaffold-report` 同等阻断 `AXES_NOT_READY`。审查子代理写完原文后可用 `seal --dry-run` 毫秒级预检或正式 `seal`（**`--nonce` 强制必填校验匹配**，可选建议 >3 条给 `[WARN]`）基于当轮不可变快照同步校验编号（含按历史编号集合 `knownIds` 区分新发现与复审回应并防撞号）、结构化 `阻断类别`/`定位`、`--pending-ids` 与 `Verify` 对账覆盖（剥离文末 `## 可选建议（不阻断）` 与容错解析带括号备注的对账结论），并在 `seal` 时检测 live 工作区 `treeDigest` 漂移（`liveDriftDetected` 触发 `SUPERSEDED`）；已有凭据时重复 seal 继续失败且不改写原文、凭据或轴状态。`scaffold-report` 自动生成 7 列结构化分流骨架（跨双轴时附 `## 双轴分歧对照` 引导块）；`digest` 输出当前范围 tree；这些命令均不改变 Git index，机器状态写入特性目录的 `_qa/`，禁止手改。

`OBS-1` 在 challenge、manifest 与 `.source.json` 记录轻量字段：`nonce`、`round`、`axis`（必审双轴或单轴集合存于 `axes` / `requiredAxes`）、`snapshotHash`（快照 manifest 字节的 SHA-256）、`diffBytes`（实际 Diff 字节数）、`sealAttempts`（每轴 seal 尝试数）、`terminalState`/`errorClass`、`wallClockMs`（单轴 `completedAt - dispatchedAt` 总跨度）、`effectiveWallClockMs`（末次有效派发至封存耗时）、`resumedAt`/`resumeCount` 与 `reviewUnits{total,inherited,verified}`（`total` 为单元总数，`inherited` 为合法继承数，`verified` 为合法继承或本轮明确核实数；collect 时未核实单元不计入 `verified`，sampled 单元不计入明确核实）。`dispatchedAt` 是 collect 发放 challenge 的代理时间，`startedAt`/`completedAt` 是该轴首次 seal 尝试与最终 seal 的事件时间，均不冒称模型真实派发、开始工作或推理时长；审查关键路径墙钟按 collect 的 `packagedAt` 到必审轴最晚 `completedAt` 计算并注明该口径，不用首次 seal 到最后 seal 的差值冒称审查耗时。`repairAndWaitMs` 是本轮 `packagedAt` 距上一轮各轴最晚 `completedAt` 的毫秒数，首轮为 0。旧包缺少这些可选字段时仍按原契约读取，不重写历史快照。

### qa-run.mjs

使用 `node tooling/scripts/qa-run.mjs .scratch/<feature> <标签> -- <命令>`（或 `--script <path>` / `--executor <ego-browser|node|sh> --script <path>` 通过 stdin 驱动 `ego-browser nodejs` 并写入 `# executor:` 与 `# script:` 头字段）真实执行并记录 argv、HEAD、tree、时间和退出码；Node.js `<22` 在目标命令启动前失败，头部记录真实 `# node:` 版本。头部另记录 challenge 的 `nonce`、`round`、`snapshotHash`，无对应上下文时写 `none`；普通命令没有审查轴语义，`axis` 与 `dispatchedAt` 不伪造。尾部记录 `terminalState`、`errorClass`、`durationMs`（本命令从 started 到 finished 的实际墙钟毫秒数）与 `repairAndWaitMs`（继承 challenge 中本轮修复与审查等待毫秒数，无该上下文时为 0，不与命令耗时混算），新旧日志均可由 `parseRunLog()` 读取。日志位于特性 `evidence/` 且不可覆盖，失败或旧证据需换新标签。qa-run 自身错误统一以 `[qa-run][ERROR]` 写入 stderr，被测命令输出不加此前缀；调用方必须检查本次命令退出状态，不得用旧日志末尾代替本次结果。日志里的 `tree` 是**行为证据树**：只忽略根 `GLOSSARY.md`、`CONTEXT.md`、各目录 `README.md`、`docs/adr/` 与 `docs/features/` 中的 Markdown；其他 Markdown 默认计入，尤其保留源码旁由业务、构建或测试运行时读取的内容。豁免路径不得作为运行时内容源，且仍进入审查包 diff。

### dev-port.mjs 探活

使用 `node tooling/scripts/dev-port.mjs --probe --wait 90` 按端口决议范围寻找标题为 AI 聚合平台的服务；标题匹配后再校验首页引用的首个 `/_next/static/` JS chunk 返回 200，拦截 HTML 200 但前端资源全 404 的半死 Next 服务。标题不匹配时不要关闭其他进程；未找到时按输出启动 `pnpm dev:web` 后重试。

### qa-spec-review.mjs

Schema 4 的正交审查覆盖清单与原文校验共享纯函数模块（`ADR-0069` / `ADR-0070` / `ADR-0072`，仅保留 v2 四列清单单轨）：`specReviewChecklistDocument()` 序列化与解析 `_qa/spec-review-checklist.json`（记录 `evidenceTree`、`qaPlanDigest` 与截图元数据），`computeQaPlanDigest()` 计算剔除 `## 交付验证` 后的计划摘要，`parseRunLog()`、`summarizeLogTestCounts()` 与 `isFreshAcceptanceGateLog()` 提供无循环的日志解析、Node/Vitest 测试计数汇总与同树验收门禁判定（PASS 或仅含合法 `ASSERTION_BLOCKED`），`specReviewSkeletonDocument()` 生成带预锚 `path:line` 的骨架 `_qa/spec-review-skeleton.md`（同一单元按 changed 拆行），`parseSpecReviewCoverage()` 解析 `## 对账覆盖` 表格并经 `normalizeCoverageVerdict()` 容错归一结论，`stripOptionalSuggestionsSection()` 在编号解析前剥离文末 `## 可选建议（不阻断）`，`parseFindingDefinitions()` 只登记 Markdown 标题主编号，`parseFindingResponses()` 另兼容只用于复审的方括号编号引用，`CODE_BLOCKING_CATEGORIES`（5 项）、`VERIFY_BLOCKING_CATEGORIES`（3 项）、`parsePrimaryLocationAnchor()`、`parseStructuredFindings()` 与 `validateStructuredFindings()`（零自由文本正则）执行结构化 `阻断类别` 与 `定位` 校验，`citationIsValid()` 与 `validateReviewReportForSeal()` 统一承载 `±5` 行谓词引用（含 `:1` 敷衍校验，兼容 `未核实` + `V<n>` 与反引号/括号格式）及封存前同步校验，由 `qa-check.mjs` 与 `review-package.mjs` 直接导入。

### qa-preflight.mjs

1 秒本地确定性静态预检 CLI（`node tooling/scripts/qa-preflight.mjs <feature-dir> [--strict]`），默认挂载在 `review-package collect` 前执行：ERROR 级拦截 `scripts/` 泛化伪断言（`PSEUDO_ASSERTION`）、去注释与掩码后过程脚本条件跳过标记（`CONDITIONAL_MARKER_SKIP`）、`spec.md`/`qa-plan.md` 交付命令不一致或空操作占位、7 列三档分流非法枚举与缺列；WARN 级提示 Diff 增量纯英文注释、非白名单十六进制色值、交互按钮 `<44px`、新 `font-[var(--font-` 任意值类、与 `@/lib/constants/surface-styles` 重名常量及未登记新路由（`DESIGN_ROUTE_UNREGISTERED`，`--strict` 将 WARN 升级为阻断）。共享常量源不存在但新增大写常量时以 `SURFACE_CONSTANTS_UNAVAILABLE` 明示无法检查；路由登记可来自功能面表格或 §10 后续公开示例的 `app/<route>/` 路径。`qa-check plan` 另对测试命令中的零测试目录报 `EMPTY_TEST_DIRECTORY`，`parseBinding` 对整段反引号误写给出准确行号与单行修正。明确仅清除静态违规，不替代 `Verify` 语义核对与人工终审。

### qa-browser-helper.mjs

阶段 5 浏览器验收的仓库级薄辅助模块：`resolveRepoRoot()` 从模块位置解析仓库根，`resolveBaseUrl()` 优先读取 `QA_WEB_URL`、否则调用 `dev-port.mjs --probe`，`acquireQaPage()` 按 TaskSpace ownership 接管或新建页面，`withAnonymousContext()` 在 `try/finally` 中创建并回收 Playwright 隔离匿名浏览器上下文（使用 `ego-browser` 时严禁在管理员 TaskSpace 清存储，纯未登录重定向优先走 `api` 接缝或单写 Playwright 脚本），`createMarker().assertNoRateLimit()` 默认拦截 HTTP 429 与「请求过于频繁」页面。`captureTargetGeometry()` 在弹层预清理和几何硬断言后优先对同一 target 使用元素 `locator.screenshot()`；退化路径通过 `cropPngViewport()` 以纯 `node:zlib` 按 DPR 裁剪完整视口 PNG，支持 Chromium 常见的 8 位 RGB/RGBA，不依赖 `sips` 或错误 `clip`。`assertValidTargetPng()` 校验尺寸、非透明像素方差与目标像素哈希，`captureMobileGeometry()` 增加移动视口设置并在 `finally` 复位。精确 `390px` 且含真实点击时优先原生 Playwright，仅复用桌面登录态时使用 `ego-browser`；只封装通用机制，不绑定业务选择器。

### 工具测试

运行 `node --test 'tooling/scripts/__tests__/*.test.mjs'` 执行全部 Node 原生工具测试，运行 `pnpm exec eslint tooling/scripts` 检查脚本规范。修改工具或安装模板后同时对五个核心工具、`qa-browser-helper.mjs`、`tooling/scripts/qa-check/` 与 `tooling/scripts/review-package/` 双子模块目录以及 `.claude/skills/code-review/` 进行递归逐字节一致性校验。

## 使用前

确保脚本有执行权限：

```bash
chmod +x tooling/scripts/*.sh
```
