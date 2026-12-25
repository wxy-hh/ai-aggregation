# 研发与真实浏览器验收闭环工作流（QA Schema 7 · vNext³）

本规范基于 **ADR-0077**、**ADR-0081** 与 **ADR-0089** 架构（`core-git` 双树 OID、事件流与关联越界门禁、`falsify` AST 精确变异/全文件豁免升级/结构化 `QA_PROBE` 守卫、`review-once` 单一自适应审查包与三态核验、`cli` 四原语）以及项目级插件 `tooling/scripts/qa-rules.mjs` 与 `tooling/scripts/qa-browser-helper.mjs`。

## 一、核心闭环与统一 CLI

统一入口：`node tooling/scripts/qa/cli.mjs`（npm 快捷别名 `pnpm qa` / `pnpm qa:check` / `pnpm qa:test`），仅暴露 **4 个正交原语**：`init` / `check` / `review` / `ship`。

```text
[1. 需求对齐] /grill-with-docs → 领域词汇、边界与 ADR
[2. 规格确立] /to-spec → .scratch/<feature>/spec.md（含 ## 交付命令）
       ├─[3A. 慢车道拆票] /to-tickets → issues/*.md
       └─[3B. 接缝规划与基线] /qa-test-planner → 确认测试接缝/VisualTarget/精准基线 → qa init（40B baseTreeOid）
[4. 实现与自助证伪] /implement + TDD + qa check（并发 typecheck/lint/affected_tests + Diff AST + 单包变异 + 双树 OID）
[5. 浏览器实测] 触及核心链路时跑真实浏览器探针（输出 QA_PROBE JSON，qa check --run browser-<label> -- <cmd>）
[6. 单轮独立审查] qa review → /code-review 写 review.json（含 probeContract）→ qa review --seal（硬封顶 1 轮）
[7. 三态核验与交付] qa ship（三态核验 + 全文件豁免强制升级 + 环境探活 + 同目录构建互斥的并发交付命令）→ ship-receipt.json + report.md → 人工终审（--accept-human）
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
└── _qa/                      # state.json（双树 OID、双槽命令缓存、lastCheck、review）、logs/、events.jsonl、review-package.md
```

## 三、车道判定与核心红线

| 车道 | 判定 | 路线 |
| --- | --- | --- |
| 快车道 | 文案/样式/纯文档；纯测试修复（生产代码 0 改动，豁免阶段 5）；≤3 文件单点确定性小修 | `/implement`（轻量单轴 `Code` 收尾，直审 diff） |
| 标准车道 | 涉及生产行为变更、新功能或局部架构重构，单会话串行可完成 | `/grill-with-docs` → `/to-spec` → `/qa-test-planner` → `/implement` |
| 慢车道 | ≥3 张有依赖工单，或跨多包公共契约/Schema 协同变更 | `/grill-with-docs` → `/to-spec` → `/to-tickets` → `/qa-test-planner` → `/implement-spec` |

- **本分支项目参数与产品边界（ADR-0060）**：本仓库为纯命理工作台（八字含合盘、紫微斗数、奇门遁甲、星座寰宇四学科及内嵌命理顾问追问）；核心链路固定为 `认证、对话（含命理顾问追问）、历史（命理档案库）、计费、命理推演`（通用聊天编排、RAG 知识库、语音、图像与视频业务已按 ADR-0060 物理下线，不再作为核心链路）；启动命令 `pnpm dev`、首选端口 `3030`、默认测试 `pnpm test`；数据库采用 Prisma 部分映射，严禁执行 `pnpm db:migrate`，表结构变更必须手写 SQL 后用 `pnpm --filter @repo/db migrate:deploy` 执行。
- **核心零私货与项目规则插件**：`tooling/scripts/qa/` 保持跨项目通用；本仓规则（`apps/web/src/**` 单包变异作用域、`packages/**` `MUTATION_OUT_OF_SCOPE`、引擎自检自动路由 `qa_engine_tests`、`TOUCH_TARGET_LT_44`、`UNGUARDED_GLOBAL_ESC`、`postgres:5432` 与 `dev-port` 探活）集中在 `tooling/scripts/qa-rules.mjs`。
- **引擎混改隔离与单包精准变异**：禁止在同一次特性变更中全仓混改 QA 引擎与任意业务代码/样式/业务测试（`ENGINE_FEATURE_MIXED_COMMIT`，放行引擎伴随技能/单测/文档，独立变更传 `--allow-engine-mix`）；`apps/web/src/**` 在 `/tmp` 单包副本执行 TS AST 精准变异（绝不误伤 JSX `aria-hidden="true"` 与类型节点；支持 `// qa-mutate-ignore: <reason>`）。全部豁免列表置顶注入审查包；若单文件 100% 变更行被豁免（`MUTATION_SUPPRESSED(N)`），`qa ship` 自动升级 `unresolvedForHuman[]` 强制人工 `--accept-human` 签章（**Q1-A**）。
- **单一自适应审查包 + 废除微复核**：`qa review` 生成单一 `_qa/review-package.md`（去 ADR 正文仅保留引用清单、去测试/文档 diff、无损折叠上下文 `keep=1`、AST 未覆盖调用点索引、置顶豁免台账与活跃 `evidenceLogs` 白名单）；全量独立审查严格封顶 1 轮，已彻底废除独立微复核（**Q2-A**），`human-verify` 发现与残余争议直接记入 `unresolvedForHuman[]` 交人工签章。
- **结构化浏览器探针与声明式契约（Q3-A）**：彻底取代脆弱文本关键字正则，浏览器探针 `exit 0` 必须通过 `createMarker().pass()` / `emitQaProbe()` 输出合法 `QA_PROBE` JSON 且全部 `ok === true`；审查发现中的 `browser-probe` 条目**必填**声明式 `probeContract`（`requiredKeys` / `equals` / `notEquals` / `sameAs` / `range`），`qa ship` 逐字段机器验真。
- **双树 OID、跨包依赖闭合与 Post-Review 守卫**：`core-git` 同步计算 `codeTreeOid` 与 `runtimeDepsOid`（含本地与 `@repo/*` 跨包依赖 3 跳闭合、自动过滤无关文档与 3D 并发脏文件），跨包依赖或关联测试在 `check` 后漂移立即 `SHIP_BLOCKED_STALE_CHECK`；`0-finding` 封存后偷改生产/样式文件阻断 `POST_REVIEW_UNREVIEWED_CODE`；有发现时偷改 `findings[]` 之外的生产/样式文件阻断 `POST_REVIEW_UNREVIEWED_SCOPE`；`init --add` 默认按 `baseCommit` 合并，显式 `--absorb-dirty-add` 才吸收工作区脏态；`init --accept-dirty` 吸收未提交代码基线且后续无代码 delta 时自动升入 `ACCEPT_DIRTY_BASELINE` 强制人工签章；修复核验失败前置早退绝不空跑构建；构建自动隔离至 `.next-qa-build` 且支持同 `runtimeDepsOid` 复用 `check` 结论。
- **交付命令构建互斥与三态退出码**：`qa ship` 交付命令中，非构建/类型检查命令保持全并发；构建命令仅在互斥目录 key 冲突时串行（`--filter` 经插件 `readWorkspacePackageMap` 包名→目录映射解析，与 `--dir`/`-C`/`--cwd`/`cd` 收敛到同一目录 key；未指定子目录或未命中的 `--filter` 保守归入 `@all` 与全部目录互斥）。普通 `ship` 与 `ship --accept-human` 退出码统一为三态：`READY → 0`、`NEEDS_HUMAN_DECISION → 2`、`BLOCKED → 1`（部分签章未签完返回 `2` 而非 `1`；交付命令失败或 `--decision reject` 直接判 `BLOCKED` 返回 `1`）。

## 四、关键命令速查

```bash
# 阶段 3B：建立或扩展作用域基线
node tooling/scripts/qa/cli.mjs init .scratch/<feature> -- <path...>
node tooling/scripts/qa/cli.mjs init .scratch/<feature> --add -- <extra-path...>

# 阶段 4–5：自助证伪与结构化浏览器探针（双槽红→绿缓存；check 默认 stdout 即紧凑 JSON，含 relatedFileCount，完整哈希在 _qa/state.json）
node tooling/scripts/qa/cli.mjs check .scratch/<feature>
# 浏览器脚本用 < 重定向传入，确保 computeCommandScriptSha 计算真实脚本哈希且不膨胀 state.json
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- sh -c "ego-browser nodejs < .scratch/<feature>/scripts/<probe>.mjs"
# 多探针：--and-run 缺省按 browser 严格校验（fail-closed），非浏览器命令必须显式 --kind check|build
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- <cmd...> --and-run browser-detail -- <cmd...>
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- <cmd...> --and-run repro --kind check -- <cmd...>

# 阶段 6：单一审查包打包与封存
node tooling/scripts/qa/cli.mjs review .scratch/<feature>
node tooling/scripts/qa/cli.mjs review .scratch/<feature> --seal --nonce <uuid> --host "<host>" --file review.json

# 阶段 7：三态核验、人工裁决与最终交付（退出码 READY=0 / NEEDS_HUMAN_DECISION=2 / BLOCKED=1；--accept-human 部分签完仍为待人工=2；deliveries 中 reusedFromCheck=true 且 durationMs=0 表示安全复用同 runtimeDepsOid 下的 check 绿灯结论）
node tooling/scripts/qa/cli.mjs ship .scratch/<feature>
node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --accept-human <id> --decision accept --reason "<裁决依据>"
```
