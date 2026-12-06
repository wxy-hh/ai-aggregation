---
name: code-review
description: "沿职责零重叠的正交双轴 Code（规格实现、生产代码漏洞与明显冗余）与 Verify（测试与验收证据可证伪性）审查改动。用于手动审查分支/提交，以及 QA 工作流阶段 6 独立审查。"
---

对 `HEAD` 与固定点之间的改动执行正交审查（上游为 Matt Pocock Skills；QA 专有条款在上游升级时保留）：

- **`Code` 轴**：Spec 需求完成度、生产代码漏洞/竞态、明显冗余与死代码、成文规范与 ADR 红线。详见 [`references/code-axis.md`](references/code-axis.md)。
- **`Verify` 轴**：测试、过程脚本与验收证据的真实性与可证伪性。详见 [`references/verify-axis.md`](references/verify-axis.md)。

## 路由与执行分支

1. **普通手动审查（非 QA 场景）**：
   - 验证固定点（未提供时向用户确认）并取 `git diff <fixed-point>...HEAD` 与提交列表；diff 为空则结束。
   - **智能正交派发**：diff 包含测试文件时并行派发 `Code` + `Verify` 双轴子代理；仅含生产/文档改动时只派单轴 `Code` 子代理。
   - 不加载 QA 凭据协议；收集返回后按轴分列汇报发现与核对范围。

2. **QA 快车道审查**：
   - 派发 **1 个独立 `Code` 子代理**直审基线 `git diff`（规范、漏洞、回归风险；若附精简 P0 计划则一并核对 P0 断言）。
   - 不建审查包、challenge 凭据或分流报告；完成后汇报发现供主对话闭环。

3. **QA 标准 / 慢车道审查（`QA Schema: 5`，ADR-0075）**：
   - 完整遵循 [`references/qa-protocol.md`](references/qa-protocol.md) 的不可变 Git `treeOid` 快照、冻结屏障与双轴契约。
   - 派发前对每个必审轴运行 `node tooling/scripts/qa-vnext/cli.mjs dispatch .scratch/<feature> <code|verify>`；子代理直接写出结构化 JSON 事实源 `review/r<n>-{code,verify}.json` 并调用 `node tooling/scripts/qa-vnext/cli.mjs review seal .scratch/<feature> --axis <axis> --round r<n> --nonce <nonce> --host <host> --file review/r<n>-<axis>.json`（自动校验并单向渲染只读 `.md` 与 `.source.json`）。
   - 等待全部必审轴返还后，先跑 `node tooling/scripts/qa-vnext/cli.mjs check-ready .scratch/<feature>` 确认全 `requiredAxes` 封存齐备（未封存且支持原会话续接时至多调用 1 次 `cli.mjs resume`），再运行 `node tooling/scripts/qa-vnext/cli.mjs triage scaffold .scratch/<feature>` 生成 `triage.json` 与只读 `review-report.md`。

## 汇总准则

- 双轴返回按 `## Code` 与 `## Verify` 分列呈现，保留原貌、互不覆盖。
- 仅阻断交付的缺陷带编号（`C<n>` / `V<n>`）；可选偏好建议写入 JSON `optionalSuggestions`（最多 3 条一句话），不编号、不入分流表。
- 完成标准：所选分支路由的每一轴均已落盘独立 `review/r<n>-{code,verify}.json`、自动渲染只读 `.md` 与匹配 nonce 的 `.source.json`。
