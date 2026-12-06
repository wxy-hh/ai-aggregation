# QA Workflow vNext (`QA Schema: 5`)

基于 [ADR-0075](../../../docs/adr/0075-qa-workflow-vnext-four-primitives-architecture.md) 的四原语极简引擎，将原 18 模块 / 13,123 LOC / 825 条正则收敛为 6 个严格无环模块（~2,950 LOC / ~105 条正则）。

## 模块结构

| 模块 | 原语职责 |
| --- | --- |
| `git-snapshot.mjs` | 临时 `GIT_INDEX_FILE` + `git write-tree`（40 字节 `treeOid`）、双正交指纹（`codeTreeOid` / `qaTreeOid`）、单次 `git diff-tree -M -U8` |
| `qa-state.mjs` | `qa-plan.json` / `review/*.json` / `triage.json` 声明式校验器 + 单向只读 Markdown 渲染器 |
| `ts-ast-lint.mjs` | 自动探测宿主 `typescript` AST 静态预检（认证绕过、恒真伪断言、弱断言 `B1-V1`、孤立导出 `B1-C3`、AST 谓词行窗）+ 非 TS 仓轻量降级 |
| `verify-dag.mjs` | `(argv, codeTreeOid)` 内容寻址缓存 + 无副作用并行批执行 + `# qa-run v5` 不可覆盖日志 |
| `review-engine.mjs` | 阶段 5→6 串行冻结屏障、`Code-only Diff`、`r2+` 按轴增量路由、受控单次续传、`sealRoundAxis` 与阶段 7 终态门禁 |
| `cli.mjs` | 薄 CLI 统一入口 |

## 常用命令

```bash
# 阶段 3B：冻结计划与建立 40 字节基线
node tooling/scripts/qa-vnext/cli.mjs plan freeze .scratch/<feature>
node tooling/scripts/qa-vnext/cli.mjs init .scratch/<feature> -- <path...>

# 阶段 4–5：内容寻址运行证据与 TS AST 静态预检
node tooling/scripts/qa-vnext/cli.mjs run .scratch/<feature> unit-1 -- pnpm test
node tooling/scripts/qa-vnext/cli.mjs lint .scratch/<feature>

# 阶段 6：双轴打包、派发、封存、终态检查与分流
node tooling/scripts/qa-vnext/cli.mjs collect .scratch/<feature>
node tooling/scripts/qa-vnext/cli.mjs dispatch .scratch/<feature> code
node tooling/scripts/qa-vnext/cli.mjs review seal .scratch/<feature> --axis code --round r1 --nonce <nonce> --host claude-code --file review/r1-code.json
node tooling/scripts/qa-vnext/cli.mjs check-ready .scratch/<feature>
node tooling/scripts/qa-vnext/cli.mjs triage scaffold .scratch/<feature> --host claude-code
node tooling/scripts/qa-vnext/cli.mjs triage decide .scratch/<feature> C1 --tier 本次修 --status 已修 --evidence evidence/fix-1.log

# 阶段 7：最终交付门禁
node tooling/scripts/qa-vnext/cli.mjs gate .scratch/<feature>
```
