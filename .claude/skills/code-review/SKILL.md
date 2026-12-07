---
name: code-review
description: "对分支/提交执行独立 Code 审查（规格实现、生产漏洞、明显冗余、测试可证伪性与 ADR 红线），并支撑 QA Schema 6 单轮独立审查与 high-risk 定点微复核。"
---

对 `HEAD` 与固定点之间的改动执行独立审查（QA 专有条款在升级时保留）：

- **审查范围**：Spec 需求完成度、生产代码漏洞/竞态、明显冗余与死代码、测试与浏览器探针可证伪性、成文规范与 ADR 方向一致性。详见 [`references/code-axis.md`](references/code-axis.md)。

## 路由与执行分支

1. **普通手动审查（非 QA 场景）**：
   - 验证固定点（未提供时向用户确认）并取 `git diff <fixed-point>...HEAD`；diff 为空则结束。
   - 派发 1 个独立审查子代理直读 diff、相关测试与成文规范；不加载 QA 凭据协议。

2. **QA 快车道审查**：
   - 派发 **1 个独立审查子代理**直审基线 `git diff`（规范、漏洞、测试真实性与回归风险）。
   - 不建审查包或 `review.json` 封存；完成后汇报发现供主对话闭环。

3. **QA 标准 / 慢车道审查（`QA Schema: 6`，ADR-0077）**：
   - 完整遵循 [`references/qa-protocol.md`](references/qa-protocol.md) 的不可变 `codeTreeOid` 快照、不截断 `_qa/code-only.diff`、ADR 约束注入与工具预算上限。
   - **单轮全量封顶**：主代理运行 `node tooling/scripts/qa/cli.mjs review .scratch/<feature>` 生成审查包后，派发 1 个独立子代理写出 `review.json` 并调用 `node tooling/scripts/qa/cli.mjs review .scratch/<feature> --seal --nonce <nonce> --host "<宿主名>" --file review.json`。严禁开启多轮全量复审。
   - **`high-risk` 定点微复核**：当 `qa ship` 对无自动探针的 `high-risk` 缺陷生成 `_qa/micro-reviews/<id>.md` 时，派发 1 个独立子代理仅读该单条任务单（严禁读取全量 diff），随后执行 `node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --seal-micro <id> --nonce <nonce> --host "<宿主名>" --verdict <fixed|unresolved> --reason "<依据>"`。

## 汇总准则

- 仅阻断交付或高风险缺陷写入 `findings[]`；可选偏好建议写入 `optionalSuggestions[]`（最多 3 条一句话），不编号。
- 标准/慢车道完成标准：已落盘 `review.json` 与匹配 `nonce` 的 `review.source.json`（微复核则落盘 `_qa/micro-reviews/<id>.source.json`）。
