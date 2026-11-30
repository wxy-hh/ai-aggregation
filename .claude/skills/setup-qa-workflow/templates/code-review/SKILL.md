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

3. **QA 标准 / 慢车道审查**：
   - 完整遵循 [`references/qa-protocol.md`](references/qa-protocol.md) 的不可变快照、绑定、`seal` 与冻结屏障协议。
   - 依据 `_qa/review-brief.md`、`scope.json` 与 `_qa/review-challenge.json` 中的 `requiredAxes` 并行派发可写执行子代理（`r1` 强制 `code` + `verify`；`r2+` 按 `requiredAxes` 精准单轴或双轴增量复审），只读探索型代理不担任审查者。
   - 确认派发轴全部到达终态（原文落盘且 `.source.json` 哈希与 nonce 匹配）后，运行 `scaffold-report` 生成结构化 7 列分流表再汇报汇总。

## 汇总准则

- 双轴返回按 `## Code` 与 `## Verify` 分列呈现，保留原貌、互不覆盖。
- 仅阻断交付的缺陷带编号（`[C<n>]` / `[V<n>]`）；可选偏好建议附各自原文末 `## 可选建议（不阻断）`（最多 3 条一句话），不入分流表。
- 完成标准：所选分支路由的每一轴均已输出实际核对范围与（有则列编号或写「无发现」），QA 标准/慢车道均已落盘独立 `review/` 原文与匹配 nonce 的 `.source.json`。
