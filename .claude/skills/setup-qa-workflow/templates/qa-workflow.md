# 研发与真实浏览器验收闭环工作流（QA Schema 7）

> 模板说明：本文件由 `/setup-qa-workflow` 生成。`{DEV_COMMAND}`、`{WEB_PORT}`、`{E2E_COMMAND}`、`{E2E_DIR}`、`{CORE_LINKS}`、`{TEST_COMMAND}` 为安装时确认的项目参数；后续结构变化时直接编辑本文件，无需重跑技能。

## 一、核心闭环与统一 CLI

统一入口：`node tooling/scripts/qa/cli.mjs`，仅暴露 **4 个正交原语**：`init` / `check` / `review` / `ship`。

```text
[1. 需求对齐] /grill-with-docs → 领域词汇、边界与 ADR
[2. 规格确立] /to-spec → .scratch/<feature>/spec.md（含 ## 交付命令）
       ├─[3A. 慢车道拆票] /to-tickets → issues/*.md
       └─[3B. 接缝规划与基线] /qa-test-planner → 确认测试接缝/VisualTarget/精准基线 → qa init（40B baseTreeOid）
[4. 实现与自助证伪] /implement + TDD + qa check（并发测试与静态检查 + Diff AST + 单包变异 + 双树 OID + 双槽缓存）
[5. 浏览器实测] 触及核心链路时跑真实浏览器探针（qa check --run browser-<label> -- <cmd>）
[6. 单轮独立审查] qa review → /code-review 写 review.json（含 probeContract）→ qa review --seal（硬封顶 1 轮）
[7. 三态核验与交付] qa ship（三态核验 + 跨包漂移校验 + 环境探活 + 同目录构建互斥的并发交付命令）→ ship-receipt.json + report.md → 人工终审（--accept-human）
```

## 二、Schema 7 特性目录（零台账，核心 JSON 仅 3 份）

```text
.scratch/<feature>/
├── spec.md                   # 人类手写 Markdown（需求、边界、关联 ADR、## 交付命令）
├── review.json               # 单轮独立审查结果（Schema 7，含 probeContract）
├── review.source.json        # challenge/nonce + SHA-256 防伪凭据
├── ship-receipt.json         # 绑定 finalCodeTreeOid/finalRuntimeDepsOid 与 receiptSha256 的终审单
├── report.md                 # 1 页只读人类终审摘要
├── scripts/                  # 浏览器与 API 过程脚本（无外部 import）
├── screenshots/              # 浏览器验收截图
└── _qa/                      # state.json（双树 OID、双槽缓存、lastCheck、review）、logs/、events.jsonl、review-package.md
```

## 三、适用范围与剪裁

| 车道 | 判定 | 路线 |
| --- | --- | --- |
| 快车道 | 文案/样式/纯文档；纯测试修复（生产代码 0 改动，豁免阶段 5）；≤3 文件单点确定性小修 | `/implement`（轻量单轴 `Code` 收尾，直审 diff） |
| 标准车道 | 涉及生产行为变更、新功能或局部架构重构，单会话串行可完成 | `/grill-with-docs` → `/to-spec` → `/qa-test-planner` → `/implement` |
| 慢车道 | ≥3 张有依赖工单，或跨多包公共契约/Schema 协同变更 | `/grill-with-docs` → `/to-spec` → `/to-tickets` → `/qa-test-planner` → `/implement-spec` |

- **项目适配参数**：启动命令 `{DEV_COMMAND}`、首选端口 `{WEB_PORT}`、默认测试 `{TEST_COMMAND}`、存量 E2E `{E2E_COMMAND}`（目录 `{E2E_DIR}`）、核心链路 `{CORE_LINKS}`。
- **核心零私货与可选插件**：`tooling/scripts/qa/` 保持跨项目通用；项目特定规则可按需在 `tooling/scripts/qa-rules.mjs` 插件中扩展。
- **单包防穿透与全文件豁免升级**：单包源码在隔离副本运行 Diff-Scoped AST 源码变异（支持 `// qa-mutate-ignore: <reason>`，全部豁免列表置顶注入审查包）；单文件 100% 变更行被豁免（`MUTATION_SUPPRESSED(N)`）时在 `qa ship` 自动升级 `unresolvedForHuman[]` 强制人工签章；工作区共享包标记 `MUTATION_OUT_OF_SCOPE` 并强制纳入 `runtimeDepsOid` 跨包依赖闭合校验；无单测覆盖的纯 UI/CSS/路由进入 `uncoveredUiFiles[]`（`UNCOVERED_BY_MUTATION`），路由至浏览器探针或单轮审查。
- **单一自适应审查包 + 单轮封顶 + 强守卫**：`qa review` 产出单一 `_qa/review-package.md`（无损折叠上下文、AST 未覆盖调用点索引、置顶豁免台账与 ADR 引用清单）；全量独立审查严格封顶 1 轮，已废除中途独立微复核；`qa ship` 拦截纯注释假修复（`FAKE_FIX_COMMENT_ONLY`）、`0-finding` 后偷改生产代码（`POST_REVIEW_UNREVIEWED_CODE`）与 findings 外越界修改（`POST_REVIEW_UNREVIEWED_SCOPE`），`human-verify` 发现直入 `unresolvedForHuman[]` 交 `--accept-human` 防篡改签章；交付命令中非构建命令全并发、构建命令按目录互斥 key 串行（`--filter` 由项目插件可选钩子 `readWorkspacePackageMap` 注入包名→目录映射，未命中或无目录保守归入 `@all` 互斥）；普通 `ship` 与 `--accept-human` 退出码统一为 `READY=0` / `NEEDS_HUMAN_DECISION=2` / `BLOCKED=1`（部分签章未完返回 `2`，交付失败或 `reject` 返回 `1`）。
- **结构化探针契约与跨包闭合**：浏览器探针 `exit 0` 必须输出合法 `QA_PROBE` JSON（`ok: true`），`browser-probe` 修复核验必须满足 `finding.probeContract` 声明式字段约束；`qa check` / `qa ship` 同步计算双树 `codeTreeOid` + `runtimeDepsOid`（含测试 3 跳本地与跨包依赖闭包，排除无关文档与并发脏文件）；禁止全仓混改引擎源码与任意业务代码/样式/业务测试（`ENGINE_FEATURE_MIXED_COMMIT`，放行引擎伴随技能/单测/文档）；`init --add` 默认按 `baseCommit` 合并（显式 `--absorb-dirty-add` 才吸收工作区脏态）；`init --accept-dirty` 吸收未提交代码基线且后续无代码 delta 时，`qa ship` 自动升入 `ACCEPT_DIRTY_BASELINE` 强制人工签章。

## 四、关键命令速查

```bash
node tooling/scripts/qa/cli.mjs init .scratch/<feature> -- <path...>
node tooling/scripts/qa/cli.mjs init .scratch/<feature> --add -- <extra-path...>
# 阶段 4–5：check 默认 stdout 即紧凑 JSON（含 relatedFileCount，完整哈希见 _qa/state.json）；浏览器脚本用 < 重定向传入以计算真实脚本哈希
node tooling/scripts/qa/cli.mjs check .scratch/<feature>
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- sh -c "<browser-runner> < .scratch/<feature>/scripts/<probe>.mjs"
# 多探针：--and-run 缺省按 browser 严格校验（fail-closed），非浏览器命令必须显式 --kind check|build
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- <cmd...> --and-run browser-detail -- <cmd...>
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- <cmd...> --and-run repro --kind check -- <cmd...>
node tooling/scripts/qa/cli.mjs review .scratch/<feature>
node tooling/scripts/qa/cli.mjs review .scratch/<feature> --seal --nonce <uuid> --host "<host>" --file review.json
# 阶段 7：退出码 READY=0 / NEEDS_HUMAN_DECISION=2 / BLOCKED=1；deliveries 中 reusedFromCheck=true 且 durationMs=0 表示安全复用同 runtimeDepsOid 下的 check 绿灯结论
node tooling/scripts/qa/cli.mjs ship .scratch/<feature>
node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --accept-human <id> --decision accept --reason "<裁决依据>"
```
