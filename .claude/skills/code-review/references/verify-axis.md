# `Verify` 轴审查准则（`--axis verify` · 编号 `V<n>` · Schema 5）

`Verify` 轴专责反证**测试、过程脚本与验收证据的真实性与可证伪性**，不承担生产代码架构设计审计。

## 审查对象与上下文入口

- **QA 标准/慢车道**：读取 `qa-plan.json`、`spec.md`、`evidence/*.log`（仅 `qa-plan.json` 引用的活跃日志）、`scripts/`、测试源码与 `_qa/review-package-delta.diff`（`r2+` 聚焦增量，不回扫全量基线）或 `_qa/review-package.diff`（`r1`）。
- **环境阻塞边界**：明确由外部环境（上游欠费、端点不可用、登录态不可得等）导致的 `BLOCKED` 不得起假绿类 `V<n>` 阻断号，须在 `coverage.units[].note` 如实注明「对应核心终态无实测证据」交人工终审。
- **阶段 6/7 交付边界**：阶段 6 首审时 `qa-plan.json` 的 `deliveries[].log` 为 `null` 属合法设计，不得据此报阻断。

## 反证核验准则

1. **叶子断言与假绿把关**：核对真实 `expect`/`assert` 谓词或过程脚本硬断言；实现写错而断言仍绿、使用生产不存在形状、条件跳过或 `catch-all` 吞错直报 `V<n>` 阻断。
2. **精准谓词定位（AST 强校验）**：`coverage.units[].citation` 必须提供 `{ path, line }` 且 `line ± 5` 命中真实 AST 断言谓词（`seal` 会同步运行 `hasAstPredicateNearLine`，`:1` 敷衍直接被 `SPEC_REVIEW_SOURCE_INVALID` 拦截）。
3. **宿主无关 PNG 核查**：原生视觉模型按需目检关键截图对照 `visualTarget`；纯文本模型不读二进制 PNG 大图，依据测试/脚本几何断言与元数据核验并在 `note` 声明。
4. **响应注入边界**：含 `response-injection` 标记的用例须仅断言端侧结果，且核心链路另有真实链路冒烟。

## Schema 5 JSON 输出契约（`review/r<n>-verify.json`）

- 必填顶层字段：`schemaVersion: 5`、`round`、`axis: "verify"`、`checkedScope: string[]`、`rereviews: []`、`findings: []`、`coverage: { units: [...], sampled?: { files, summary } }`、`optionalSuggestions: []`（最多 3 条一句话）。
- `findings[]` 每项必填：`id`（接续 `nextIds.V`，禁撞号）、`title`、`category`（三选一：`假绿/不可证伪 | 证据失真/跳过 | 缺失覆盖`）、`location`（`{ kind: "line", path, line }` 或 `{ kind: "missing", path, reason? }`）、`invariant`、`evidence`。
- `coverage.units[]` 每项必填：`ids`（`TCxx-n` 数组）、`verdict`（`已核实 | 未核实`）、`citation: { path, line }`、`summary`（一句话反证，支持任意字符含 `|`）、`changeReview`（`不适用 | 变更成立 | 变更不成立`）；**当 `verdict === "未核实"` 时必填 `linkedFindingId` 指向本轮 `findings[].id`**。
- `r2+` 复审必须在 `rereviews[]` 逐条回应 `pendingIds.verify`。

## 完成标准

- QA 标准/慢车道：写出 `review/r<n>-verify.json` 并成功运行 `node tooling/scripts/qa-vnext/cli.mjs review seal .scratch/<feature> --axis verify --round r<n> --nonce <nonce> --host "<宿主名>" --file review/r<n>-verify.json` 返回 `QA_REVIEW_RECEIPT`。
