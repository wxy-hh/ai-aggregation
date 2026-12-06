# QA 标准/慢车道审查协议（Schema 5 · Git OID 快照、`seal` 与冻结屏障）

本参考仅在 **QA 标准车道或慢车道（阶段 6）**加载，所有命令统一经 `node tooling/scripts/qa-vnext/cli.mjs` 执行。

## 1. 审查输入与环境约束

- **权威输入**：`_qa/scope.json`（40 字节 `baseTreeOid`）、`_qa/round-state.json`（双 OID `codeTreeOid` / `qaTreeOid`、`nonce`、`requiredAxes`、`pendingIds`、`reservedIds`、`nextIds`）、`_qa/code-only.diff`（`Code` 轴专用，物理剔除测试）、`_qa/review-package.diff`（全量基线）、`_qa/review-package-delta.diff`（`r2+` 增量）、`spec.md`、`qa-plan.json`（仅 `Verify` 轴）。
- **只读与隔离红线**：不得重跑测试套件、`typecheck`、`lint` 或启动服务；不得修改源码或执行任何 `git` 写操作；严禁读取同轮另一轴的 `review/` 文件；严禁跨特性读取其他 `.scratch/` 目录；严禁读取 `triage.json` 中的 `repairAttempts`。
- **派发与权限**：主代理派发前对每个必审轴运行 `node tooling/scripts/qa-vnext/cli.mjs dispatch .scratch/<feature> <code|verify>`（非必审轴会被 `AXIS_NOT_REQUIRED` 硬拦截）；只读探索型代理不得担任审查者；每轴每轮只派发 1 个子代理，不换模型、不重派。

## 2. 结构化 JSON 产出与 `seal` 封存

1. 子代理直接写出符合 ADR-0075 Schema 5 契约的 JSON 文件：`review/r<n>-code.json` 或 `review/r<n>-verify.json`（主代理不得代写、改写或删 `.source.json` 重封）。
2. 子代理执行正式封存（强制校验 `nonce`、枚举、防撞号、待复核完整性及 `Verify` 轴 AST 谓词行窗，封存通过后自动写出 `.source.json` 并单向渲染只读 `.md`），返回 `QA_REVIEW_RECEIPT: <nonce>|<sha256>`：
   ```bash
   node tooling/scripts/qa-vnext/cli.mjs review seal .scratch/<feature> \
     --axis <code|verify> --round r<n> --nonce <nonce> \
     --host "<宿主名>" --reviewer-kind subagent --file review/r<n>-<code|verify>.json
   ```
3. **三类错误路由**：
   - **`REVIEWER_EDITABLE`**：JSON 字段/枚举/锚点/`:1` AST 谓词或漏复核错，同轮最多修正一次并重试 `seal`。
   - **`PACKAGE_INVALID`**：交回主代理重建审查包。
   - **`INFRA_UNAVAILABLE` / `REVIEW_SUPERSEDED`**：前者停在 `WAITING_INFRA`；审查期间工作区或 QA 产物漂移由 `check-ready` 强制判 `REVIEW_SUPERSEDED`。

## 3. 主代理终态屏障、受控单次续传与 `r2` 收敛

- **双轴终态屏障**：必审轴全达终态前严禁编辑任何代码、测试、文档或 QA 产物；全部返回后运行 `node tooling/scripts/qa-vnext/cli.mjs check-ready .scratch/<feature>` 确认全齐备与无漂移（零未决发现时输出 `REVIEW_CONVERGED`，直进阶段 7）。
- **受控单次续传（ADR-0070）**：仅正常结束但未封存且宿主支持原会话续接时（排除 `INFRA_UNAVAILABLE`），主代理可调用至多 **1 次** `node tooling/scripts/qa-vnext/cli.mjs resume .scratch/<feature> <code|verify>`（超限抛 `RESUME_LIMIT_EXCEEDED`）。
- **结构化分流与 `r2` 上限**：`check-ready` 通过后运行 `node tooling/scripts/qa-vnext/cli.mjs triage scaffold .scratch/<feature> --host "<宿主名>"` 生成 `triage.json` 与只读 `review-report.md`，全部档位/状态/证据/理由更新经 `cli.mjs triage decide` 写入。修复并重跑验证后 `cli.mjs collect --round r2` 按 `requiredAxes` 增量复审；**自动上限 `r2`**，超限停在 **`WAITING_HUMAN`**（人工授权追加须传 `--allow-manual-round --human-approval "<授权摘要>"`）。
