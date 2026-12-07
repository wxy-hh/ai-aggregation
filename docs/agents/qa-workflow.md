# 研发与真实浏览器验收闭环工作流（QA Schema 6 · vNext²）

本规范基于 **ADR-0077** 激进简化架构（`core-git` 单 OID 快照、`falsify` 执行期变异证伪与双槽并发缓存、`review-once` 不截断审查包与三态核验、`cli` 四原语）以及项目级插件 `tooling/scripts/qa-rules.mjs` 与 `tooling/scripts/qa-browser-helper.mjs`。前代旧版架构（tag `0.1` 与 tag `0.2-vnext`）已物理退役。

## 一、核心闭环与统一 CLI

统一入口：`node tooling/scripts/qa/cli.mjs`（npm 快捷别名 `pnpm qa` / `pnpm qa:check`），仅暴露 **4 个正交原语**：`init` / `check` / `review` / `ship`。

```text
[1. 需求对齐] /grill-with-docs → 领域词汇、边界与 ADR
[2. 规格确立] /to-spec → .scratch/<feature>/spec.md（含 ## 交付命令）
       ├─[3A. 慢车道拆票] /to-tickets → issues/*.md
       └─[3B. 接缝规划与基线] /qa-test-planner → 确认测试接缝/@spec(US-x)/VisualTarget → qa init（40B baseTreeOid）
[4. 实现与自助证伪] /implement + TDD + qa check（并发 typecheck/lint/affected_tests + Diff AST + 单包变异 + 双槽缓存）
[5. 浏览器实测] 触及核心链路时跑真实浏览器探针（qa check --run browser-<label> -- <cmd>）
[6. 单轮独立审查] qa review → /code-review 写 review.json → qa review --seal（硬封顶 1 轮，0 中途弹窗）
[7. 三态核验与交付] qa ship（三态核验 + high-risk 定点微复核 --seal-micro + 环境探活 + 并发交付命令）→ ship-receipt.json + report.md → 人工终审（--accept-human）
```

## 二、Schema 6 特性目录（零台账，核心 JSON 仅 3 份）

```text
.scratch/<feature>/
├── spec.md                   # 人类手写 Markdown（需求、边界、关联 ADR、## 交付命令）
├── review.json               # 单轮独立审查结果（Schema 6）
├── review.source.json        # challenge/nonce + SHA-256 防伪凭据
├── ship-receipt.json         # 绑定 finalCodeTreeOid 的三态核验与防篡改终审单（receiptSha256）
├── report.md                 # 1 页只读人类终审摘要
├── scripts/                  # 浏览器与 API 过程脚本（无外部 import）
├── screenshots/              # 浏览器验收截图
└── _qa/                      # state.json（单 OID、双槽命令缓存、lastCheck、review）、logs/、code-only.diff、review-package.md、micro-reviews/
```

## 三、车道判定与核心红线

| 车道 | 判定 | 路线 |
| --- | --- | --- |
| 快车道 | 文案/样式/纯文档；纯测试修复（生产代码 0 改动，豁免阶段 5）；≤3 文件单点确定性小修 | `/implement`（轻量单轴 `Code` 收尾，直审 diff） |
| 标准车道 | 涉及生产行为变更、新功能或局部架构重构，单会话串行可完成 | `/grill-with-docs` → `/to-spec` → `/qa-test-planner` → `/implement` |
| 慢车道 | ≥3 张有依赖工单，或跨多包公共契约/Schema 协同变更 | `/grill-with-docs` → `/to-spec` → `/to-tickets` → `/qa-test-planner` → `/implement-spec` |

- **核心零私货与项目规则插件**：`tooling/scripts/qa/` 保持跨项目通用；本仓规则（`apps/web/src/**` 单包变异作用域、`packages/**` `MUTATION_OUT_OF_SCOPE` 隔离、`TOUCH_TARGET_LT_44`、`UNGUARDED_GLOBAL_ESC`、`postgres:5432` 与 `dev-port` 探活）集中在 `tooling/scripts/qa-rules.mjs`。
- **单包防穿透与反 fail-open**：`apps/web/src/**` 在 `/tmp` 单包副本运行 Diff-Scoped 源码变异（支持 `// qa-mutate-ignore: <reason>`）；`packages/**` 严禁在软链副本静默变异报绿（须标记 `MUTATION_OUT_OF_SCOPE` 或 `--worktree-mutate`）；无单测覆盖的纯 UI/CSS/路由强制进入 `uncoveredUiFiles[]`（`UNCOVERED_BY_MUTATION`），路由至浏览器探针或单轮审查清单。
- **不截断 Code-only Diff + ADR 约束注入**：`qa review` 绝不截断 `_qa/code-only.diff`，源码内联遵循 90 KB 软预算并自动降级大文件结构大纲，且自动从 `spec.md` 提取关联 ADR 核心约束段落注入审查包，按活跃 `evidenceLogs` 白名单定点读取。
- **单轮全量封顶 + 三态核验 + 0 中途弹窗**：全量独立审查严格封顶 1 轮；`qa ship` 拦截纯注释/空行假修复（`FAKE_FIX_COMMENT_ONLY`），仅对无自动探针的 `high-risk` 发现触发 1 次 ≤5 分钟定点微复核（`--seal-micro`），残余争议写入 `unresolvedForHuman[]` 经 `--accept-human` 落盘防篡改 `receiptSha256`。

## 四、关键命令速查

```bash
# 阶段 3B：建立或扩展作用域基线
node tooling/scripts/qa/cli.mjs init .scratch/<feature> -- <path...>
node tooling/scripts/qa/cli.mjs init .scratch/<feature> --add -- <extra-path...>

# 阶段 4–5：自助证伪与浏览器探针（双槽红→绿缓存）
node tooling/scripts/qa/cli.mjs check .scratch/<feature>
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- <cmd...>

# 阶段 6：单轮审查打包与封存
node tooling/scripts/qa/cli.mjs review .scratch/<feature>
node tooling/scripts/qa/cli.mjs review .scratch/<feature> --seal --nonce <uuid> --host "<host>" --file review.json

# 阶段 7：三态核验、定点微复核、人类裁决与最终交付
node tooling/scripts/qa/cli.mjs ship .scratch/<feature>
node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --seal-micro <id> --nonce <uuid> --host "<host>" --verdict <fixed|unresolved> --reason "<理由>"
node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --accept-human <id> --decision accept --reason "<裁决依据>"
```
