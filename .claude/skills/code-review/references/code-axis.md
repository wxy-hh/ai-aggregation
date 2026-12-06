# `Code` 轴审查准则（`--axis code` · 编号 `C<n>` · Schema 5）

`Code` 轴专责审计**生产实现、需求完备性与明显冗余**，与 `Verify` 轴职责零重叠。

## 审查对象与信息隔离

- **QA 标准/慢车道**：优先读取 `_qa/code-only.diff`（已物理剔除测试文件）、`spec.md`、`docs/adr/*.md`、`GLOSSARY.md` 与按需读取的改动生产源码；`r2+` 聚焦 `_qa/review-package-delta.diff` 与 `pendingIds.code`，禁止回扫未变动全量基线 diff。
- **手动 / 快车道**：直读 `git diff`、`spec.md` 与改动源码。
- **成文规范**：按改动领域读取 `.claude/rules/`，UI 改动加 `DESIGN.md`，工作流改动加 `docs/agents/qa-workflow.md`。
- **信息隔离**：**不读取**测试文件谓词、QA 执行记录、`scripts/` 过程脚本、验收截图或 `triage.json` 中的 `repairAttempts`。

## 审计维度（有真实证据才报告）

1. **Spec 实现完整性与边界**：是否漏掉 US、错解状态转换、范围蔓延或遗留半成品分支。
2. **漏洞、竞态与生命周期**：空指针、并发/流式状态竞态、异步清理缺失、异常吞错、安全/权限/隐私/计费越权。
3. **明显冗余与死代码**：孤立导出、无用适配层、重复逻辑（同文件细碎问题可合并为一条 `C<n>`）。
4. **规范与 ADR 红线**：`DESIGN.md`（44px 热区、减动效、禁止非白名单硬编码色值等）与成文工程规范违规。

## Schema 5 JSON 输出契约（`review/r<n>-code.json`）

- 必填顶层字段：`schemaVersion: 5`、`round`、`axis: "code"`、`checkedScope: string[]`（无发现时必填非空）、`rereviews: []`、`findings: []`、`optionalSuggestions: []`（最多 3 条一句话，不编号）。
- `findings[]` 每项必填：`id`（接续 `nextIds.C`，禁止与 `reservedIds` 碰撞）、`title`、`category`（五选一：`Spec缺失 | 行为缺陷/竞态 | 安全/权限 | 明显冗余/死代码 | 规范/ADR红线`）、`location`（`{ kind: "line", path, line }` 或 `{ kind: "missing", path, reason? }`）、`invariant`、`evidence`。
- `r2+` 复审必须在 `rereviews[]` 逐条回应 `pendingIds.code`（`status` 五选一：`已修 | 未修 | 修错 | 改档成立 | 改档不成立`）；仅允许对 delta 新引入回归或 `source: "r1-missed"` 真阻断起新号，严禁将 r1 可选建议升格。

## 完成标准

- 普通/快车道：输出核对范围与 `C<n>` 列表（或无发现）。
- QA 标准/慢车道：写出 `review/r<n>-code.json` 并成功运行 `node tooling/scripts/qa-vnext/cli.mjs review seal .scratch/<feature> --axis code --round r<n> --nonce <nonce> --host "<宿主名>" --file review/r<n>-code.json` 返回 `QA_REVIEW_RECEIPT`。
