# `Code` 独立审查准则（Schema 7）

本准则覆盖 QA Schema 7 单轮全量独立审查与手动/快车道审查，聚焦**生产实现、需求完备性、测试真实性与 ADR 一致性**。

## 审查输入与聚焦范围

- **QA 标准/慢车道**：优先直读唯一审查包 `_qa/review-package.md`（已包含置顶 `suppressions[]` 豁免台账、AST 未覆盖调用点索引、无损折叠上下文的 Code-only Diff、`qa check` 机器事实、`uncoveredUiFiles[]`、`outOfScopePackages[]` 与关联 ADR 引用清单）。
- **活跃日志与 ADR 白名单**：仅允许按审查包中列出的活跃 `evidenceLogs` 白名单路径定点读取日志，并按 `adrRefs` 按需读取对应 `docs/adr/` 文档；**严禁**回扫无关历史日志目录或翻阅其他 `.scratch/` 特性目录。
- **成文规范**：按改动领域读取 `.claude/rules/`，UI 改动核对 `DESIGN.md` 与移动端触控热区红线，工作流改动核对 `docs/agents/qa-workflow.md`。
- **只读红线**：不得重跑测试、`typecheck`、`lint` 或启动服务；严禁修改源码或执行任何 `git` 写操作；严禁翻阅 `node_modules/` 等第三方外部依赖源码（仅基于项目内代码与契约判断）。

## 审计维度（有真实证据才报告）

1. **Spec 实现与 ADR 方向一致性**：逐条核对 `adrRefs` 对应 ADR 核心约束与 `spec.md` US 边界，严防语义反转、漏掉 US 或遗留半成品分支；`spec.md` 主链路断言（`VisualTarget`）在 `evidenceLogs` 中无对应校验且未在 `Out of Scope` 登记豁免时，默认按 `high-risk`（`browser-probe`）记入 `findings[]` 而非 `optionalSuggestions[]`。
2. **AST 豁免与未覆盖调用点核查**：重点审查顶部 `suppressions[]`（`qa-mutate-ignore` / `qa-lint-ignore` 理由是否等价且合理）及未在 Diff 内的修改函数调用点是否遗漏状态同步或边界检查。
3. **漏洞、竞态与生命周期**：空指针、并发/流式状态竞态、异步清理缺失、异常吞错、安全/权限/隐私/计费越权。
4. **测试可证伪性与 `UNCOVERED_BY_MUTATION` 盲区**：核查关联测试与 `uncoveredUiFiles[]` / `outOfScopePackages[]` 是否存在弱断言、假覆盖、死链、动效缺失或未测行为分支。
5. **明显冗余与规范红线**：孤立导出、无用适配层、重复逻辑与成文工程规范违规。

## Schema 7 JSON 输出契约（`review.json`）

- 必填顶层字段：`schemaVersion: 7`、`codeTreeOid`、`checkedScope: string[]`、`adrChecks: string[]`、`findings: []`、`optionalSuggestions: []`（最多 3 条一句话）。
- **严禁出现已退役旧版审查字段**（如覆盖率对账与多轮复审字段）。
- `findings[]` 每项必填：`id`（如 `F1`）、`severity`（二选一：`"blocking" | "high-risk"`）、`verificationMode`（三选一：`"mutation" | "browser-probe" | "human-verify"`）、`category`、`path`、`line?`、`invariant`、`evidence`。
- 当 `verificationMode` 为 `"browser-probe"` 时，**必须**提供 `probeContract` 对象：`{ requiredKeys: string[], equals?: object, notEquals?: Record<string, any[]>, sameAs?: Record<string, string>, range?: Record<string, [number, number]> }`。

## 完成标准

- 普通/快车道：输出核对范围与阻塞缺陷列表（或无发现）。
- QA 标准/慢车道：写出 `review.json` 并成功运行 `node tooling/scripts/qa/cli.mjs review .scratch/<feature> --seal --nonce <nonce> --host "<宿主名>" --file review.json` 返回 `QA_REVIEW_RECEIPT`。
