# 研发与真实浏览器验收闭环工作流（QA Schema 6 · vNext²）

> 模板说明：本文件由 `/setup-qa-workflow` 生成。`{DEV_COMMAND}`、`{WEB_PORT}`、`{E2E_COMMAND}`、`{E2E_DIR}`、`{CORE_LINKS}`、`{TEST_COMMAND}` 为安装时确认的项目参数；后续结构变化时直接编辑本文件，无需重跑技能。

## 一、核心闭环与统一 CLI

统一入口：`node tooling/scripts/qa/cli.mjs`，仅暴露 **4 个正交原语**：`init` / `check` / `review` / `ship`。

```text
[1. 需求对齐] /grill-with-docs → 领域词汇、边界与 ADR
[2. 规格确立] /to-spec → .scratch/<feature>/spec.md（含 ## 交付命令）
       ├─[3A. 慢车道拆票] /to-tickets → issues/*.md
       └─[3B. 接缝规划与基线] /qa-test-planner → 确认测试接缝/@spec(US-x)/VisualTarget → qa init（40B baseTreeOid）
[4. 实现与自助证伪] /implement + TDD + qa check（并发测试与静态检查 + Diff AST + 单包变异 + 双槽缓存）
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

## 三、适用范围与剪裁

| 车道 | 判定 | 路线 |
| --- | --- | --- |
| 快车道 | 文案/样式/纯文档；纯测试修复（生产代码 0 改动，豁免阶段 5）；≤3 文件单点确定性小修 | `/implement`（轻量单轴 `Code` 收尾，直审 diff） |
| 标准车道 | 涉及生产行为变更、新功能或局部架构重构，单会话串行可完成 | `/grill-with-docs` → `/to-spec` → `/qa-test-planner` → `/implement` |
| 慢车道 | ≥3 张有依赖工单，或跨多包公共契约/Schema 协同变更 | `/grill-with-docs` → `/to-spec` → `/to-tickets` → `/qa-test-planner` → `/implement-spec` |

- **项目适配参数**：启动命令 `{DEV_COMMAND}`、首选端口 `{WEB_PORT}`、默认测试 `{TEST_COMMAND}`、存量 E2E `{E2E_COMMAND}`（目录 `{E2E_DIR}`）、核心链路 `{CORE_LINKS}`。
- **核心零私货与可选插件**：`tooling/scripts/qa/` 保持跨项目通用；项目特定规则可按需在 `tooling/scripts/qa-rules.mjs` 插件中扩展。
- **单包防穿透与反 fail-open**：单包源码在隔离副本运行 Diff-Scoped 源码变异（支持 `// qa-mutate-ignore: <reason>`）；工作区共享包严禁在软链副本静默变异报绿（须标记 `MUTATION_OUT_OF_SCOPE` 或 `--worktree-mutate`）；无单测覆盖的纯 UI/CSS/路由强制进入 `uncoveredUiFiles[]`（`UNCOVERED_BY_MUTATION`），路由至浏览器探针或单轮审查清单。
- **单轮全量封顶 + 三态核验 + 0 中途弹窗**：全量独立审查严格封顶 1 轮；`qa ship` 拦截纯注释/空行假修复（`FAKE_FIX_COMMENT_ONLY`），仅对无自动探针的 `high-risk` 发现触发 1 次 ≤5 分钟定点微复核（`--seal-micro`），残余争议写入 `unresolvedForHuman[]` 经 `--accept-human` 落盘防篡改 `receiptSha256`。

## 四、关键命令速查

```bash
node tooling/scripts/qa/cli.mjs init .scratch/<feature> -- <path...>
node tooling/scripts/qa/cli.mjs check .scratch/<feature>
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- <cmd...>
node tooling/scripts/qa/cli.mjs review .scratch/<feature>
node tooling/scripts/qa/cli.mjs review .scratch/<feature> --seal --nonce <uuid> --host "<host>" --file review.json
node tooling/scripts/qa/cli.mjs ship .scratch/<feature>
node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --seal-micro <id> --nonce <uuid> --host "<host>" --verdict <fixed|unresolved> --reason "<理由>"
node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --accept-human <id> --decision accept --reason "<裁决依据>"
```
