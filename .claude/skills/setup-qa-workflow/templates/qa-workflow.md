# 研发与真实浏览器验收闭环工作流（QA Schema 6）

> 模板说明：本文件由 `/setup-qa-workflow` 生成。`{DEV_COMMAND}`、`{WEB_PORT}`、`{E2E_COMMAND}`、`{E2E_DIR}`、`{CORE_LINKS}`、`{TEST_COMMAND}` 为安装时确认的项目参数；后续结构变化时直接编辑本文件，无需重跑技能。

## 一、核心闭环与统一 CLI

统一入口：`node tooling/scripts/qa/cli.mjs`，仅暴露 **4 个正交原语**：`init` / `check` / `review` / `ship`。

```text
[1. 需求对齐] /grill-with-docs → 领域词汇、边界与 ADR
[2. 规格确立] /to-spec → .scratch/<feature>/spec.md（含 ## 交付命令）
       ├─[3A. 慢车道拆票] /to-tickets → issues/*.md
       └─[3B. 接缝规划与基线] /qa-test-planner → 确认测试接缝/VisualTarget/精准基线 → qa init（40B baseTreeOid）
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
- **交付前陈旧复核与免审收紧**：`qa check` 在 `lastCheck.relatedFileHashes` 落关联测试、本地直接导入与交付脚本的内容摘要（`codeTreeOid` 只覆盖 `scopes`，感知不到作用域外关联文件）；`qa ship` 重算比对并复核关联越界，漂移即 `SHIP_BLOCKED_STALE_CHECK` 强制重跑 `qa check`。纯非生产逻辑免审必须同时满足「作用域外无任何生产逻辑改动」，否则仍报 `REVIEW_NOT_SEALED`。`--and-run` 多探针缺省按 `kind: 'browser'` 严格校验（fail-closed），非浏览器命令必须显式 `--kind check|build`；`scriptSha` 为 `unresolved`（存在脚本路径却全部解析失败）时禁止复用旧缓存。
- **反 fail-open 关键字与缓存口径**：浏览器探针 `exit 0` 的失败判定按**大小写区分「标记」与「散文」**——大写 `FAIL` / `FAILED` / `FAILURE`（含 `fAIL` 变体）不限行首与前缀一律转红，非零 `N failed` 计数同样转红；`ail` 为小写的散文形式（`fail` / `failed` / `Failed` / `Fail-open` 等）与 `0 failed` 计数**有意不拦**，以免误红 `Clicking on failed case…`、`上游限流 → failed` 这类真实通过态输出，因此**探针必须沿用大写 `FAIL` 标记约定**（`createMarker().fail()` 即如此）；变异缓存键纳入测试文件**最多 3 跳**的本地导入闭包哈希（跨包导入仍不解析）；`qa ship` 复核 `qa check` 之后**新增**的作用域外关联文件；微复核影响域遇到已删除或不可读文件一律拒绝复用；变异沙箱目录固定 `mode 0700`，避免 `.env.local` 在 `/tmp` 暴露。

## 四、关键命令速查

```bash
node tooling/scripts/qa/cli.mjs init .scratch/<feature> -- <path...>
node tooling/scripts/qa/cli.mjs check .scratch/<feature>
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- <cmd...>
# 多探针：--and-run 缺省按 browser 严格校验（fail-closed），非浏览器命令必须显式 --kind check|build
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- <cmd...> --and-run browser-detail -- <cmd...>
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- <cmd...> --and-run repro --kind check -- <cmd...>
node tooling/scripts/qa/cli.mjs review .scratch/<feature>
node tooling/scripts/qa/cli.mjs review .scratch/<feature> --seal --nonce <uuid> --host "<host>" --file review.json
node tooling/scripts/qa/cli.mjs ship .scratch/<feature>
node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --seal-micro <id> --nonce <uuid> --host "<host>" --verdict <fixed|unresolved> --reason "<理由>"
node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --accept-human <id> --decision accept --reason "<裁决依据>"
```
