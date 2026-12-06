# 研发与真实浏览器验收闭环工作流（QA Schema 5 · vNext）

本规范基于 **ADR-0075** 四原语架构（`git-snapshot` 内容寻址快照、`qa-state` JSON 事实源 + 单向只读 Markdown 视图、`ts-ast-lint` 宿主 TS AST 自动探测静态左移、`verify-dag` 内容寻址并行验证执行器），组合规格、TDD、真实验收与正交双轴审查（`Code` + `Verify`）。旧 Schema 4（tag `0.1`）已物理退役，不再迁移历史产物。

## 一、核心闭环与统一 CLI

统一入口：`node tooling/scripts/qa-vnext/cli.mjs`（npm 快捷别名 `pnpm qa` / `pnpm qa:check`）。

```text
[1. 需求对齐] /grill-with-docs → 领域词汇、边界与 ADR
[2. 规格确立] /to-spec → .scratch/<feature>/spec.md（唯一手写 Markdown 叙事文档，含 ## 交付命令）
       ├─[3A. 慢车道拆票] /to-tickets → issues/*.md
       └─[3B. 测试规划] /qa-test-planner → qa-plan.json → cli plan freeze + cli init（40 字节 baseTreeOid）
[4. 实现] /implement + TDD + cli run（内容寻址缓存）+ cli lint（TS AST 左移防线）
[5. 真实验收] 按接缝执行 → 更新 qa-plan.json 执行记录（严守阶段 5→6 串行冻结屏障）
[6. 双轴审查] cli collect → cli dispatch → /code-review 写 review/r<n>-{code,verify}.json → cli review seal → cli check-ready → cli triage scaffold / decide → r2 增量复审（自动上限 r2，超限 WAITING_HUMAN）
[7. 交付收口] 最终交付验证（cli run）→ cli gate（机器校验 PASS）→ 人工终审
```

## 二、Schema 5 特性目录与单一事实源

```text
.scratch/<feature>/
├── spec.md                         # 人类手写 Markdown（需求、边界、## 交付命令）
├── qa-plan.json / qa-plan.md       # JSON 为唯一真源；.md 为自动渲染只读视图
├── triage.json / review-report.md  # JSON 为唯一真源；.md 为自动渲染只读视图（人工改裁决用 cli triage decide）
├── review/                         # r<n>-{code,verify}.json（真源）+ .source.json（凭据）+ 只读 .md
├── scripts/                        # browser/api 过程脚本（由 ts-ast-lint 扫描）
├── evidence/                       # # qa-run v5 不可覆盖日志（带 codeTreeOid + qaTreeOid）
├── screenshots/                    # 每个 browser TC 独立截图
└── _qa/                            # scope.json（40B baseTreeOid）、round-state.json（双 OID + nonce + axes）、run-cache.json、review-package.diff、code-only.diff、review-package-delta.diff
```

## 三、车道判定与核心红线

| 车道 | 判定 | 路线 |
| --- | --- | --- |
| 快车道 | 文案/样式/纯文档；纯测试修复（生产代码 0 改动，豁免阶段 5）；≤3 文件单点确定性小修 | `/implement`（轻量单轴 `Code` 收尾，直审 diff） |
| 标准车道 | 涉及生产行为变更、新功能或局部架构重构，单会话串行可完成 | `/grill-with-docs` → `/to-spec` → `/qa-test-planner` → `/implement` |
| 慢车道 | ≥3 张有依赖工单，或跨多包公共契约/Schema 协同变更 | `/grill-with-docs` → `/to-spec` → `/to-tickets` → `/qa-test-planner` → `/implement-spec` |

- **车道只升不降（ADR-0043）**：实现中事实不再符合当前车道标准时停下，用户确认后升级。
- **双正交 OID 指纹（ADR-0075）**：全链路仅维护 `codeTreeOid`（排除 `GLOSSARY.md`、`CONTEXT.md`、`README.md`、`docs/adr/**`、`docs/features/**`）与 `qaTreeOid`（`qa-plan.json` 解构剔除 `deliveries` + `scripts/` + `screenshots/`），彻底消除阶段 7 回填交付日志自触发过期与多指纹口径漂移。
- **阶段 4 TS AST 静态左移（决策 `1-B`）**：`cli lint` 自动探测宿主 `typescript` 编译器（无 TS 仓平滑降级至轻量凭据检查），ERROR 级拦截过程脚本认证绕过（`@repo/db` / 数据库驱动、`addCookies`、`localStorage` 认证键、登录接口、`document.cookie`）、恒真伪断言（`check(true)`/`expect(true).toBe(true)`）、无失败分支条件跳过与凭据泄露；WARN 级左移捕获弱断言（`WEAK_ASSERTION`）与孤立导出死代码（`DEAD_EXPORT`）。
- **严守阶段 5 → 阶段 6 串行冻结屏障（决策 `4-B`）**：`cli collect` 硬校验阶段 5 无 `FAIL` 且全部 `PASS` 证据日志匹配当前 `codeTreeOid`，禁止未过阶段 5 提前派发 `Code` 轴；双轴派发后至 `cli check-ready` 通过前严禁改码（漂移必报 `REVIEW_SUPERSEDED`）。
- **正交双轴与自动上限（ADR-0069 / 0070）**：`r1` 必审 `code` + `verify`；`r2+` 按 `delta.diff`、`pendingIds` 与 `verifySignature` 精确单轴或双轴路由，非必审轴派发/续传/封存一律 `AXIS_NOT_REQUIRED` 硬拦截；自动复审上限 `r2`，超限入 `WAITING_HUMAN`（追加轮次须传 `--allow-manual-round --human-approval "<授权摘要>"`）；受控续传 `cli resume` 单轴每轮硬上限 1 次，排除 `INFRA_UNAVAILABLE`。
- **零既有失败豁免（ADR-0072）**：阶段 7 交付命令非零退出一律 `VERIFICATION_FAILED` 阻断；`cli gate` 返回 `PASS` 仅代表机器校验通过，最终交付授权归人工终审。

## 四、关键命令速查

```bash
# 阶段 3B：冻结计划与建立 40 字节基线
node tooling/scripts/qa-vnext/cli.mjs plan freeze .scratch/<feature>
node tooling/scripts/qa-vnext/cli.mjs init .scratch/<feature> -- <path...>

# 阶段 4–5：内容寻址运行与 TS AST 左移预检
node tooling/scripts/qa-vnext/cli.mjs run .scratch/<feature> <label> -- <cmd...>
node tooling/scripts/qa-vnext/cli.mjs lint .scratch/<feature>

# 阶段 6–7：打包、派发、封存、终态检查、分流与终态门禁
node tooling/scripts/qa-vnext/cli.mjs collect .scratch/<feature>
node tooling/scripts/qa-vnext/cli.mjs dispatch .scratch/<feature> <code|verify>
node tooling/scripts/qa-vnext/cli.mjs review seal .scratch/<feature> --axis <code|verify> --round r<n> --nonce <nonce> --host <host> --file review/r<n>-<axis>.json
node tooling/scripts/qa-vnext/cli.mjs check-ready .scratch/<feature>
node tooling/scripts/qa-vnext/cli.mjs triage scaffold .scratch/<feature> --host <host>
node tooling/scripts/qa-vnext/cli.mjs triage decide .scratch/<feature> <id> --tier <档位> --status <状态> --reason "<理由>"
node tooling/scripts/qa-vnext/cli.mjs gate .scratch/<feature>
```
