# QA 工作流实战指南 (QA Workflow Guide · Schema 7)

> 本指南面向组员介绍 `ADR-0089`（QA Schema 7 / vNext³）的设计动机、目录结构与常用排查方式。**权威规则以 [qa-workflow.md](qa-workflow.md)（正本）和 `tooling/scripts/qa/cli.mjs` 为准，本文件不约束 Agent。**

## 一、为什么升级到 vNext³（Schema 7）

在 `ADR-0077` 与 `ADR-0081` 基础上，实证回放暴露出五大结构性摩擦：文本关键字守卫易被自由文本绕过且误报散文、作用域外跨包 `@repo/*` 篡改不被感知、独立微复核空转、`qa-mutate-ignore` 缺乏升级兜底、以及重复内联导致审查包臃肿。

Schema 7 用「**双树 OID + 结构化 `QA_PROBE`/`probeContract` + 单一自适应审查包 + 强制人工升级兜底**」完成彻底减负与加固：
- 用 `emitQaProbe` / `createMarker` 结构化 `QA_PROBE` JSON 与声明式 `probeContract` 取代脆弱文本正则。
- 彻底废除独立微复核，`high-risk` 无自动探针项（`human-verify`）与单文件 100% `qa-mutate-ignore` 豁免项（`MUTATION_SUPPRESSED`）均直入 `unresolvedForHuman[]` 交人类 `--accept-human` 签章。
- `qa review` 收敛为单一 `_qa/review-package.md`（无损折叠上下文 + AST 未覆盖调用点索引 + 置顶豁免台账 + ADR 引用清单）。
- 用 `runtimeDepsOid` 覆盖跨包 `@repo/*` 与测试 3 跳闭包，同时对无关文档与 3D 并发脏文件保持 0 误杀。

## 二、4 个原语命令一目了然

| 命令 | 时机 | 做什么 |
| :--- | :--- | :--- |
| `pnpm qa init <dir> -- <scope...>` | 写第一行代码前 | 固化 `baseCommit` 与 `baseTreeOid`（零污染 `.git/index`）；`--add` 默认按 `baseCommit` 合并 |
| `pnpm qa check <dir>` | 实现与浏览器验收期 | 并发 `typecheck/lint/affected_tests`（引擎改动自动跑 `qa_engine_tests`）+ Diff AST + TS AST 单包变异 + 结构化 `QA_PROBE` 守卫 + 双树计算 |
| `pnpm qa review <dir>` | `qa check` 全绿后 | 生成单一无损折叠 `_qa/review-package.md`，由独立审查者写含 `probeContract` 的 `review.json` 并 `--seal` |
| `pnpm qa ship <dir>` | 修复后准备交付 | 三态核验（反假修复/Post-Review 守卫/契约校验/全文件豁免升级）、环境探活与交付命令（非构建并发、同目录构建互斥串行），产出 `ship-receipt.json` 与 `report.md`（退出码 `READY=0` / `NEEDS_HUMAN_DECISION=2` / `BLOCKED=1`） |

## 三、谁来触发：人工命令与模型技能

| 人工触发的边界命令 | 说明 |
| :--- | :--- |
| `/grill-with-docs`、`/grill-me` | 对齐领域词汇、业务边界与关联 ADR |
| `/to-spec` | 产出 `.scratch/<feature>/spec.md`（含 `## 交付命令`） |
| `/to-tickets` | 慢车道拆票与依赖排序 |
| `/implement` / `/implement-spec` | 按车道实现与推动闭环 |
| `/handoff` / `/retro` | 跨会话交接或复盘流程改进 |

| 可协同触发的工具与技能 | 说明 |
| :--- | :--- |
| `qa-test-planner` | 在写码前确定接缝、精准基线检查范围与浏览器 `VisualTarget`，并执行 `qa init` |
| `tdd` | 实现期垂直切片红绿循环 |
| `diagnosing-bugs` | 复现与排查红灯缺陷（保留同参数红→绿日志链与失败签名去重） |
| `ego-browser` / Playwright | 阶段 5 真实浏览器验收（复用桌面登录态用 `ego-browser`，精确视口/无登录优先 Playwright） |
| `code-review` | 阶段 6 单轮独立审查（写含 `probeContract` 的 `review.json` 并 `--seal`） |
| `pr` | 阶段 7 生成最小化交付说明 |

## 四、特性目录结构（Schema 7）

```text
.scratch/<feature>/
├── spec.md               ← 人读：需求契约与 ## 交付命令
├── report.md             ← 人读：1 页只读终审摘要
├── review.json           ← 单轮独立审查发现（及 review.source.json 凭据）
├── ship-receipt.json     ← 防篡改终审单（绑定 finalCodeTreeOid/finalRuntimeDepsOid 与 receiptSha256）
├── scripts/              ← 浏览器/API 探针脚本
├── screenshots/          ← 浏览器验收截图
└── _qa/                  ← 机器状态（state.json、logs/、events.jsonl、review-package.md）
```

## 五、常见问题速查

- **为什么 `qa check` 报 `MUTATION_OUT_OF_SCOPE(workspace-pkg)`？**
  修改涉及共享工作区包时，为防止软链穿透造成虚假全绿，引擎不在临时副本静默变异报绿，而是路由给独立审查重点检查，并自动将其纳入 `runtimeDepsOid` 依赖闭合校验。
- **为什么 `qa check` 报 `ENGINE_FEATURE_MIXED_COMMIT`？**
  QA 引擎核心改动禁止与业务生产代码混在同一特性中修改验证；独立演进工具请拆开提交或显式传 `--allow-engine-mix`。
- **为什么浏览器探针 `exit 0` 却被判失败（`BROWSER_NO_STRUCTURED_PROBE`）？**
  Schema 7 要求探针脚本必须调用 `createMarker().pass(...)` 或 `emitQaProbe(...)` 输出合法 `QA_PROBE` JSON 行且全部 `ok: true`。
- **遇到 `NEEDS_HUMAN_DECISION` 怎么办？**
  当存在 `human-verify` 发现或某文件 100% 变更行被 `qa-mutate-ignore` 豁免时，查看 `report.md` 与 `ship-receipt.json` 中的 `unresolvedForHuman[]`，人工确认后运行 `node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --accept-human <id> --decision accept --reason "<理由>"` 落盘防篡改签章；存在多项待签时未签完仍返回退出码 `2`（待人工），全部签完且机器交付已通过才返回 `0`（`READY`），若交付命令已失败或执行 `reject` 则直接返回 `1`（`BLOCKED`）。
