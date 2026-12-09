# 研发与真实浏览器验收闭环工作流（QA Schema 6 · vNext²）

本规范基于 **ADR-0077** 与 **ADR-0081** 加固加速架构（`core-git` 单 OID 快照与关联越界门禁、`falsify` 安全 CoW 并行变异/含测试哈希缓存/浏览器零 fail-open 守卫、`review-once` Co-Mutator 兄弟切片审查包与三态核验、`cli` 四原语）以及项目级插件 `tooling/scripts/qa-rules.mjs` 与 `tooling/scripts/qa-browser-helper.mjs`。前代旧版架构（tag `0.1` 与 tag `0.2-vnext`）已物理退役。

## 一、核心闭环与统一 CLI

统一入口：`node tooling/scripts/qa/cli.mjs`（npm 快捷别名 `pnpm qa` / `pnpm qa:check`），仅暴露 **4 个正交原语**：`init` / `check` / `review` / `ship`。

```text
[1. 需求对齐] /grill-with-docs → 领域词汇、边界与 ADR
[2. 规格确立] /to-spec → .scratch/<feature>/spec.md（含 ## 交付命令）
       ├─[3A. 慢车道拆票] /to-tickets → issues/*.md
       └─[3B. 接缝规划与基线] /qa-test-planner → 确认测试接缝/VisualTarget/精准基线 → qa init（40B baseTreeOid）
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
- **不截断 Code-only Diff + Co-Mutator 兄弟切片 + ADR 约束注入**：`qa review` 绝不截断 `_qa/code-only.diff`，废弃全文重复内联并改以 AST 提取与变更共享 `useState`/契约的同文件兄弟符号切片，注入 ≤12 次工具调用过程契约与关联 ADR 核心约束段落，按活跃 `evidenceLogs` 白名单定点读取。
- **单轮全量封顶 + 三态核验 + 隔离构建**：全量独立审查严格封顶 1 轮（纯测试/文档/样式改动在 `ship` 时自动跳过独立审查）；`qa ship` 拦截纯注释假修复（`FAKE_FIX_COMMENT_ONLY`）、要求 `browser-probe` 日志 `PASS` 行显式绑定 `finding.id`，仅对无自动探针的 `high-risk` 发现触发 1 次 ≤5 分钟定点微复核（`--seal-micro` 禁止封存树漂移，支持影响域增量复用）；构建自动隔离至 `.next-qa-build`（纯非运行时改动自动豁免），并复用同 OID 已通过的 `check` 命令结果，残余争议写入 `unresolvedForHuman[]` 经 `--accept-human` 落盘防篡改 `receiptSha256`。
- **交付前陈旧复核与免审收紧**：`qa check` 在 `lastCheck.relatedFileHashes` 落关联测试、本地直接导入与交付脚本的内容摘要（`codeTreeOid` 只覆盖 `scopes`，感知不到作用域外关联文件）；`qa ship` 重算比对并复核关联越界，漂移即 `SHIP_BLOCKED_STALE_CHECK` 强制重跑 `qa check`。`1C` 纯非生产逻辑免审必须同时满足「作用域外无任何生产逻辑改动」，否则仍报 `REVIEW_NOT_SEALED`。`--and-run` 多探针缺省按 `kind: 'browser'` 严格校验（fail-closed），非浏览器命令必须显式 `--kind check|build`；`scriptSha` 为 `unresolved`（存在脚本路径却全部解析失败）时禁止复用旧缓存。
- **反 fail-open 关键字与缓存口径**：浏览器探针 `exit 0` 的失败判定按**大小写区分「标记」与「散文」**——大写 `FAIL` / `FAILED` / `FAILURE`（含 `fAIL` 变体）不限行首与前缀一律转红，非零 `N failed` 计数同样转红；`ail` 为小写的散文形式（`fail` / `failed` / `Failed` / `Fail-open` 等）与 `0 failed` 计数**有意不拦**，以免误红 `Clicking on failed case…`、`上游限流 → failed` 这类真实通过态输出，因此**探针必须沿用大写 `FAIL` 标记约定**（`createMarker().fail()` 即如此）；变异缓存键纳入测试文件**最多 3 跳**的本地导入闭包哈希（`@repo/*` 跨包导入仍不解析）；`qa ship` 复核 `qa check` 之后**新增**的作用域外关联文件；微复核影响域遇到已删除或不可读文件一律拒绝复用；变异沙箱目录固定 `mode 0700`，避免 `.env.local` 在 `/tmp` 暴露。

## 四、关键命令速查

```bash
# 阶段 3B：建立或扩展作用域基线
node tooling/scripts/qa/cli.mjs init .scratch/<feature> -- <path...>
node tooling/scripts/qa/cli.mjs init .scratch/<feature> --add -- <extra-path...>

# 阶段 4–5：自助证伪与浏览器探针（双槽红→绿缓存）
node tooling/scripts/qa/cli.mjs check .scratch/<feature>
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- <cmd...>
# 多探针：--and-run 缺省按 browser 严格校验（fail-closed），非浏览器命令必须显式 --kind check|build
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- <cmd...> --and-run browser-detail -- <cmd...>
node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-main -- <cmd...> --and-run repro --kind check -- <cmd...>

# 阶段 6：单轮审查打包与封存
node tooling/scripts/qa/cli.mjs review .scratch/<feature>
node tooling/scripts/qa/cli.mjs review .scratch/<feature> --seal --nonce <uuid> --host "<host>" --file review.json

# 阶段 7：三态核验、定点微复核、人类裁决与最终交付
node tooling/scripts/qa/cli.mjs ship .scratch/<feature>
node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --seal-micro <id> --nonce <uuid> --host "<host>" --verdict <fixed|unresolved> --reason "<理由>"
node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --accept-human <id> --decision accept --reason "<裁决依据>"
```
