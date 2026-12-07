# QA 工作流实战指南 (QA Workflow Guide · Schema 6)

> 本指南面向组员介绍 `ADR-0077`（QA Schema 6）的极简设计动机、目录结构与常用排查方式。**权威规则以 [qa-workflow.md](qa-workflow.md)（正本）和 `tooling/scripts/qa/cli.mjs` 为准，本文件不约束 Agent。**

## 一、为什么升级到 vNext²（Schema 6）

早期版本（tag `0.1` 与 tag `0.2-vnext`）通过人工翻译几十条散文断言、逐行填写对账表以及多轮复审循环来兜底质量，实测暴露出三大问题：
1. **零产品收益的翻译税**：大量时间花在修测试表述与对账表分句上，不直接拦截真实缺陷。
2. **多轮复审发散与中途阻塞**：跨轮反复修改导致越审越慢、频繁弹出中途人工授权门禁。
3. **静默假绿盲区**：软链穿透与无单测纯 UI 文件缺少路由机制。

Schema 6 用「**零台账 + 执行期变异证伪 + 单轮不截断审查 + 三态核验**」取代了上述繁文缛节：
- 废除复杂对账表与多轮复审状态机，特性核心状态文件收口为 3 份小 JSON（`_qa/state.json`、`review.json`、`ship-receipt.json`）。
- 把可机械判定的缺陷（凭据泄露、恒真/弱断言、孤立导出、`<44px` 触控热区、无守卫全局 `Escape`）左移到 `qa check` 秒级自动拦截。
- 全量独立审查严格封顶 1 轮，仅对无自动探针的 `high-risk` 缺陷在 `qa ship` 时触发 1 次 ≤5 分钟的定点微复核。

## 二、4 个原语命令一目了然

| 命令 | 时机 | 做什么 |
| :--- | :--- | :--- |
| `pnpm qa init <dir> -- <scope...>` | 写第一行代码前 | 固化 `baseCommit` 与 `baseTreeOid`（零污染 `.git/index`） |
| `pnpm qa check <dir>` | 实现与浏览器验收期 | 并发跑 `typecheck/lint/affected_tests` + Diff-Scoped AST + 单包源码变异 + 保留红→绿双槽日志 |
| `pnpm qa review <dir>` | `qa check` 全绿后 | 生成不截断 `_qa/code-only.diff`、注入关联 ADR 约束，由独立审查者写 `review.json` 并 `--seal` |
| `pnpm qa ship <dir>` | 修复后准备交付 | 执行三态核验（拦截改注释假修复）、按需触发单条微复核、环境探活与交付命令，产出 `ship-receipt.json` 与 1 页 `report.md` |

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
| `qa-test-planner` | 在写码前确定接缝、`@spec(US-x)` 锚点与浏览器 `VisualTarget`，并执行 `qa init` |
| `tdd` | 实现期垂直切片红绿循环 |
| `diagnosing-bugs` | 复现与排查红灯缺陷（保留同参数红→绿日志链） |
| `ego-browser` / Playwright | 阶段 5 真实浏览器验收（复用桌面登录态用 `ego-browser`，精确视口/无登录优先 Playwright） |
| `code-review` | 阶段 6 单轮独立审查与 `high-risk` 定点微复核 |
| `pr` | 阶段 7 生成最小化交付说明 |

## 四、特性目录结构（Schema 6）

```text
.scratch/<feature>/
├── spec.md               ← 人读：需求契约与 ## 交付命令
├── report.md             ← 人读：1 页只读终审摘要
├── review.json           ← 单轮独立审查发现（及 review.source.json 凭据）
├── ship-receipt.json     ← 防篡改终审单（绑定 finalCodeTreeOid 与 receiptSha256）
├── scripts/              ← 浏览器/API 探针脚本
├── screenshots/          ← 浏览器验收截图
└── _qa/                  ← 机器状态（state.json、logs/、code-only.diff、review-package.md、micro-reviews/）
```

## 五、常见问题速查

- **为什么 `qa check` 报 `MUTATION_OUT_OF_SCOPE(workspace-pkg)`？**
  修改涉及共享工作区包时，为防止软链穿透造成虚假全绿，引擎禁止在临时副本执行变异；可传 `--worktree-mutate` 在独立 worktree 执行，或自动路由给独立审查重点检查。
- **为什么纯样式改动出现了 `UNCOVERED_BY_MUTATION`？**
  无单测覆盖的纯 UI/CSS/路由文件不能静默通过，引擎会显式将其列入审查重点清单并要求浏览器探针覆盖。
- **遇到 `NEEDS_HUMAN_DECISION` 怎么办？**
  查看 `report.md` 与 `ship-receipt.json` 中的 `unresolvedForHuman[]`，人工确认后运行 `node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --accept-human <id> --decision accept --reason "<理由>"` 落盘防篡改签章。
