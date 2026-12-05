# QA 标准/慢车道审查协议（不可变快照、`seal` 与冻结屏障）

本参考仅在 **QA 标准车道或慢车道（阶段 6）**加载，定义子代理边界、不可变快照、`seal` 封存与主代理冻结闭环规则。

## 1. 审查输入与环境约束（必须写入派发 Prompt）

- **固定点与范围**：基线为 `_qa/scope.json` 的 `base`；提交列表用 `git log <base>..HEAD --oneline`。若 `_qa/review-package.json` 的 `changedFiles` 为空且 `unreviewed` 为空，可直接结束不派发。
- **权威读取入口**：优先遵循 `collect` 确定性生成的标准派发包 `_qa/review-dispatch/r<n>-{code,verify}.md` 与双轴骨架 `_qa/skeleton-{code,verify}.md`——其中 **`Code` 轴优先直读去重闭合单文件自包含审查包 `_qa/review-context/code-packet.md`**（集成 `review-brief.md`、`spec.md`、Code-only Diff、去重核心源码/大纲窗口、1 跳被调依赖、去测试化 Caller 微切片与输出骨架），**`Verify` 轴优先直读机器预核验账本 `_qa/review-context/verify-machine-facts.md`** 再核对 `_qa/review-context/assertion-slices.md` 与 `_qa/spec-review-checklist.json`。辅助入口包括 `_qa/review-brief.md`、唯一事实源快照 `_qa/round-snapshots/r<n>/feature/spec.md`（及 spec 引用的 `docs/adr/*.md` 与 `GLOSSARY.md`）、`_qa/review-package-delta.diff`（`r2+` 已首审轴严格增量聚焦 `delta.diff` 与待复核编号，不逐 hunk / 不逐文件通读未变代码且禁止回扫未变动全量基线 diff；仅从未完成有效首审的轴按 `_qa/review-package.diff` 全量首审）、只读快照 `_qa/round-snapshots/r<n>/`（含 `--executor` 驱动过程脚本；如存在根目录 `us-traceability.md` 一并按图索骥）。对 Out-of-Scope 条目与未改动层背景前提每条最多并查 1 次，**取消子代理自跑 `diff` / `shasum` 验快照**（快照完整性由 `collect` 与 `seal` 单源保证）。
- **只读与禁翻红线**：不得翻阅 `tooling/scripts/` 源码（非工作流改造任务）；不得联网检索或调用外部文档 MCP；不得重跑测试套件、`typecheck`、`lint` 或启动服务；不得修改源码或执行 `git add`/`git add -N`/commit/stash/reset/checkout；严禁读取同轮另一轴的 `review/` 原文；严禁跨特性读取其他 `.scratch/` 目录；规则读取保持宿主无关，按改动领域读取 `.claude/rules/` 与 `DESIGN.md`。
- **权限与宿主独立性**：
  - 派发审查子代理前先选定具备写文件与执行命令权限的 profile（如 `coder`），**只读探索型代理（如 `explore`）不得担任审查者**；派发前按轴运行 `node tooling/scripts/review-package.mjs record-dispatch .scratch/<feature> --axis <code|verify> --round r<n>` 记录 `attempts[]` 与真实 `effectiveWallClockMs`。
  - 无子代理能力或无内部上下文的宿主（如部分终端 CLI），由用户手动另开独立会话完成审查并传 `--reviewer-kind external-session` 运行 `seal`；主代理不得自动启动 `codex exec` 等无头审查者。
  - **每轴每轮只派发 1 个子代理**，不重派替代代理，不读取、比较或提示模型差异，也不自动换模型；遇 `quota`/配额耗尽、无效模型别名、语言服务不可用或用户取消时，按 **`INFRA_UNAVAILABLE`** 立即暂停并保留已落盘内容，保持「待独立审查」。

## 2. 绑定、`seal` 封存与三类错误路由

1. **派发包锁定**：直接发送 `_qa/review-dispatch/r<n>-{code,verify}.md`（内置 `QA_REVIEW_BINDING: .scratch/<feature>|r<n>|<axis>`、`QA_REVIEW_NONCE`、只读快照路径、10 行《seal 语法速查卡》、结构化枚举与收敛规则）；`r2+` 遇移位声明会在派发包强制生成 `## ⚠️ 锚点移位重点核对`。
2. **预检、`--dry-run` 与 `seal`**：
   - 子代理将最终审查原文直接写入 `.scratch/<feature>/review/r<n>-code.md` 或 `review/r<n>-verify.md`（不得在原文中加头注、还原转义或做任何加工，说明写进 `review-report.md`；主代理不转抄、不改写、不重算；封存前必须定稿，不再允许同轮原文纠偏，缺或损坏 `_qa/review-challenge.json` 时阻断为 `MISSING_REVIEW_CHALLENGE`，禁止封存后删除 `.source.json` 重封）。
   - 支持先运行毫秒级静态格式预检（不写 `.source.json`、不计入 `sealAttempts`）：
     ```bash
     node tooling/scripts/review-package.mjs seal .scratch/<feature> --round r<n> --axis <code|verify> --file review/r<n>-<code|verify>.md --reviewer-kind subagent --host "<宿主名>" --nonce <nonce> [--pending-ids "..."] --dry-run
     ```
   - 正式封存（**`--nonce <nonce>` 强制必填**，`r2+` 必加 `--pending-ids "<编号,...>"`），成功后返回 `QA_REVIEW_RECEIPT: <nonce>|<sha256>`：
     ```bash
     node tooling/scripts/review-package.mjs seal .scratch/<feature> --round r<n> --axis <code|verify> --file review/r<n>-<code|verify>.md --reviewer-kind subagent --host "<宿主名>" --nonce <nonce> [--pending-ids "..."]
     ```
3. **封存错误三类路由**：
   - **`REVIEWER_EDITABLE`**（`阻断类别` 枚举非法、`定位` 缺锚点或裸行号、预锚行号/`:1`、`FINDING_ID_COLLISION` 或漏响应错误）：同轮子代理最多直接修正自己原文并重试 **`seal` 1 次**（鼓励先用 `--dry-run` 预检通过再正式封存）。
   - **`PACKAGE_INVALID`**（候选缺失、快照缺件或包失鲜）：子代理立即停止并交回主代理重建审查包。
   - **`INFRA_UNAVAILABLE` / `SUPERSEDED`**：前者停在 `WAITING_INFRA`；若审查期间 live 工作区相对当轮快照发生漂移，`seal` 写入 `liveDriftDetected: true` 并告警，交由 `qa-check review` 强制判定 **`REVIEW_SUPERSEDED`**（`BLOCKED` + `暂停终态: SUPERSEDED`）。

## 3. 主代理瞬时屏障、受控单次 Resume 与 `r2+` 收敛

- **双轴瞬时全齐备屏障（`OPT-1`）**：取消长超时阻塞轮询，并行等待完全依赖宿主原生机制。必审双轴均达终态前，主代理**冻结全部代码、测试、`spec.md`、`scope.json`、`qa-plan.md`、术语及脚本/截图**，禁止一方先回即抢跑动码；`scaffold-report` 之前必须由 `check-ready` 确认全部 `requiredAxes` 均已生成匹配 `nonce` 的 `.source.json`（未齐备立即 `AXES_NOT_READY` 拒放）。
- **受控单次 Resume 协议与真源认领（`OPT-6` · 显式修订 ADR-0040 / ADR-0054 禁止续传条款，完整保留 ADR-0065 429 否决）**：
  - 后台或子代理报超时/`no_final_message` 时，先核对同名 `.source.json` 与原文 SHA-256 哈希是否匹配当前 nonce，匹配即作为**唯一封存真源认领**（发现已有凭据时禁止重派、禁止重复续传、禁止手改 `_qa/`）。
  - **仅当正常结束但未完成有效封存**（无匹配 `nonce` 的 `.source.json`，涵盖“原文完全未落盘”与“已写出原文但未完成 `seal`”）且当前宿主支持原会话续接时，允许执行至多 **1 次**受控续传：**明确排除 `INFRA_UNAVAILABLE`**（遇 429 / 配额耗尽 / 服务不可用 / 用户取消一律立即停在 `WAITING_INFRA`，不得续传）。允许续传时主代理先调用 `node tooling/scripts/review-package.mjs record-resume .scratch/<feature> --axis <code|verify> --round r<n>`（硬上限 1 次，超限抛 `RESUME_LIMIT_EXCEEDED`），再原样发送 `collect` 生成的固定只读收尾模板 `_qa/review-dispatch/r<n>-{code,verify}-resume.md`（严禁夹带主代理观点或增补上下文）；`seal` 自动将 `resumedAt` 继承写入 `.source.json`，`qa-check` 在全宿主统一输出醒目 `NOTE`。
  - 超出 1 次续传上限、遇 `INFRA_UNAVAILABLE` 或宿主不支持原会话续接时，按原样保留已有内容并停在 **`WAITING_INFRA`**（保持「待独立审查」）交人工处理；仍严禁追问重写、丢弃上下文重派替代子代理，严禁主代理代写、转抄或改写原文。
- **结构化分流、旧侧 Hunk 防假修与 `r2` 自动上限**：
  - 全部必审轴齐备后，先运行 `node tooling/scripts/review-package.mjs scaffold-report .scratch/<feature>` 生成 **结构化 7 列分流表**（`编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由`），再补写 `审查方式：宿主=<宿主名>；...`、`## 范围说明`（如有），不改写 `review/` 原文。
  - 所有 `C<n>` / `V<n>` 默认 `本次修`；改档须填写实质依据（驳回须引 ADR 或契约）。`本次修` 修完后须真实改到原定位旧侧 `±20` 行区间内（`静态：<理由>` 不能绕过源码/测试 delta 核验），跨文件抽函数重构须在证据列写明 `移位：\`<新path:line>\`（原因）`（同时附修复后证据或静态理由），经 `delta-hunk` 核验后在派发包与 `qa-check` 强制高亮 `[移位核对]`；未改到原位一律在 `collect --round r2+` 报 **`FIX_NOT_IN_DELTA`** 拦截。
  - **`requiredAxes` 精准单轴/双轴复审**与 **自动上限 1 轮（`r2`）**：按轴跟踪首审是否已完成——任何此前从未完成有效首审的轴在后续轮次仍强制进入 `requiredAxes` 与全量基线首审模式；已完成首审的轴在 `r2+` 增量复审时仅允许对上轮待复核项与本轮 delta 直接引入的新回归/安全漏洞/假绿断言起新号，或对上轮漏检的真实阻断缺陷起新号并标明 `来源：r1 漏检`（统一进 `WAITING_HUMAN` 由人裁决），严禁将 r1 可选建议或非阻断品味建议升格；`r2` 后仍存未闭环项停在 **`WAITING_HUMAN`**，仅人工在理由列裁决或显式授权 `--allow-manual-round`。
