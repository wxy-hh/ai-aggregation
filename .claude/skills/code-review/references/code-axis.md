# `Code` 独立审查准则（Schema 6）

本准则覆盖 QA Schema 6 单轮全量独立审查与手动/快车道审查，聚焦**生产实现、需求完备性、测试真实性与 ADR 一致性**。

## 审查输入与工具预算约束

- **QA 标准/慢车道**：优先读取 `_qa/review-package.md`（已包含 Co-Mutator Diff-Aware 兄弟符号切片、过程契约、自动注入的关联 ADR 约束、`qa check` 机器事实、`uncoveredUiFiles[]`、`outOfScopePackages[]` 与完整未截断 `_qa/code-only.diff`）。
- **活跃日志白名单**：仅允许按审查包中列出的活跃 `evidenceLogs` 白名单路径定点读取日志；**严禁**回扫无关历史日志目录或翻阅其他 `.scratch/` 特性目录。
- **成文规范**：按改动领域读取 `.claude/rules/`，UI 改动核对 `DESIGN.md` 与移动端 44px 热区红线，工作流改动核对 `docs/agents/qa-workflow.md`。
- **只读与预算红线**：不得重跑测试、`typecheck`、`lint` 或启动服务；严禁修改源码或执行任何 `git` 写操作；单轮工具调用上限 **≤ 12 次**，禁止重读已读文件，优先直读审查包与 Diff，避免无序全仓漫游。

## 审计维度（有真实证据才报告）

1. **Spec 实现与 ADR 方向一致性**：逐条核对审查包注入的关联 ADR 核心约束与 `spec.md` US 边界，严防语义反转、漏掉 US 或遗留半成品分支。
2. **漏洞、竞态与生命周期**：空指针、并发/流式状态竞态、异步清理缺失、异常吞错、安全/权限/隐私/计费越权。
3. **测试可证伪性与 `UNCOVERED_BY_MUTATION` 盲区**：核查关联测试与 `uncoveredUiFiles[]` / `outOfScopePackages[]` 是否存在弱断言、假覆盖（仅测试自造常量而非生产接线）、死链、动效缺失或未测行为分支。
4. **明显冗余与规范红线**：孤立导出、无用适配层、重复逻辑与成文工程规范违规。

## Schema 6 JSON 输出契约（`review.json`）

- 必填顶层字段：`schemaVersion: 6`、`codeTreeOid`、`checkedScope: string[]`、`adrChecks: string[]`、`findings: []`、`optionalSuggestions: []`（最多 3 条一句话）。
- **严禁出现已退役旧版审查字段**（如旧版覆盖率对账与多轮复审字段）。
- `findings[]` 每项必填：`id`（如 `F1`）、`severity`（二选一：`"blocking" | "high-risk"`）、`verificationMode`（三选一：`"mutation" | "browser-probe" | "targeted-micro-review"`）、`category`、`path`、`line?`、`invariant`、`evidence`。

## 完成标准

- 普通/快车道：输出核对范围与阻塞缺陷列表（或无发现）。
- QA 标准/慢车道：写出 `review.json` 并成功运行 `node tooling/scripts/qa/cli.mjs review .scratch/<feature> --seal --nonce <nonce> --host "<宿主名>" --file review.json` 返回 `QA_REVIEW_RECEIPT`。
