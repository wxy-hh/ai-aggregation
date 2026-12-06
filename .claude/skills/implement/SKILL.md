---
name: implement
description: "依据技术规格或任务工单串行实现功能，在代码接缝处驱动 TDD，并完成验收与审查（QA Schema 5）。"
disable-model-invocation: true
---

依据用户提供的 spec 或工单实现功能，默认在单会话中连续串行推进，不默认派发实现子代理。所有 QA 工具统一经 `node tooling/scripts/qa-vnext/cli.mjs` 执行。

## 1. 固化范围、基线与冻结计划

- 阅读 `spec.md`、`qa-plan.json`、工单依赖和 `docs/agents/qa-workflow.md`，先查看 `git status`，区分既有改动与本任务改动；开工/`init` 前若发现非本需求前置问题（如既有核心基线大面积失败或阻塞性环境/构建故障），停止推进并明确建议用户新开独立会话解决提交后再回本会话继续；推进过程中状态变化只写一行中文。
- 已有 `_qa/scope.json`（规划收口时已 init）时不再 init；没有时在改第一行代码前执行 `node tooling/scripts/qa-vnext/cli.mjs plan freeze .scratch/<feature>` 与 `node tooling/scripts/qa-vnext/cli.mjs init .scratch/<feature> -- <路径白名单>`，固化 `baseCommit` 与 40 字节 `baseTreeOid`。禁止重复 init 或手改 `_qa/`。
- 阶段 1–2 产物和流程工具修复需要纳入时，执行 `node tooling/scripts/qa-vnext/cli.mjs add .scratch/<feature> -- <路径...>`，以 `baseCommit` 为前值扩大范围，零污染 Git index。
- 禁止为实现自动切换分支或提交代码。

## 2. 串行实现与测试

- 在预先确认的公共接缝调用 `tdd`，遵循一次一个失败测试、一个最小实现的红绿循环；优先使用结构化编辑工具，严禁无断言批量文本替换脚本。对「不出现 / 禁止 / 假绿修复」类单元测试，在测试内补齐**正/反双态反例用例**永久自证。
- 实现中发现改动已不符合当前车道判定标准时停下，报告依据与建议车道，用户确认后只升不降。
- 单文件测试使用 `pnpm --filter @repo/web test "<相对 apps/web 的路径>"`；含 `[id]` 的路径必须加引号。阶段 5 浏览器验收期间严禁并发执行 `build` 破坏 `.next`；最终交付 `build` 留待阶段 7 执行。
- 修复已交付特性时使用独立修复目录和 `kind: "fix"`；先用同一命令保存修复前红日志，再实现并保存绿日志。
- 命令证据统一经 `node tooling/scripts/qa-vnext/cli.mjs run .scratch/<feature> <标签> -- <命令>` 生成不可覆盖的 `# qa-run v5` 日志（自动按 `(argv, codeTreeOid)` 命中同树绿灯缓存；需强制重跑加 `--no-cache`）。进入阶段 5 前必须运行 `node tooling/scripts/qa-vnext/cli.mjs lint .scratch/<feature>` 并清除全部 ERROR（认证绕过、恒真伪断言、条件跳过、凭据泄露），逐项核对 WARN（`WEAK_ASSERTION`、`DEAD_EXPORT`）。
- unit/integration 的 PASS 行在 `qa-plan.json` 的 `executions[]` 写入结构化 `binding: { file, title }` 与 `evidenceLogs`，并运行 `node tooling/scripts/qa-vnext/cli.mjs plan verify .scratch/<feature>` 同步渲染只读 `qa-plan.md`。

## 3. 验收（阶段 5）

- 先用 `node tooling/scripts/dev-port.mjs --probe --wait 90` 探活；未就绪时后台运行 `pnpm dev:web`，不得关闭标题不匹配的其他进程。
- 触及核心链路时按 `docs/agents/qa-workflow.md` 完成真实浏览器验收，遵守真实入口、真实输入事件、独立截图和 `VisualTarget` 数值严格断言规则；未登录用例在 Playwright 下使用 `qa-browser-helper.mjs` 的 `withAnonymousContext()`，过程脚本放在 `scripts/` 并每条硬断言后输出 `[TC01-1] PASS 实测：<观察值>`（失败输出 `FAIL` 并非零退出）。
- 登录在脚本外完成，脚本内禁止任何登录行为、写库造会话或注入 Cookie；未执行或证据不足只能记 `BLOCKED`，不得宣称 `PASS`。
- 更新全部 `qa-plan.json` 执行记录后运行 `node tooling/scripts/qa-vnext/cli.mjs plan verify .scratch/<feature>` 校验并渲染只读 `qa-plan.md`。

## 4. 审查与交付（阶段 6–7）

- **严守阶段 5 → 阶段 6 串行冻结屏障（ADR-0075 决策 4-B）**：阶段 5 全部落盘后再运行 `node tooling/scripts/qa-vnext/cli.mjs collect .scratch/<feature>`（内置阶段 5 门禁、`lint` 预检、双 OID 计算与 `Code-only Diff` 生成），再用 Skill 工具调用 `code-review`（技能内执行 `cli.mjs dispatch` → 子代理写 `review/r<n>-{code,verify}.json` 并 `cli.mjs review seal` → `cli.mjs check-ready` → `cli.mjs triage scaffold`）；不要用 Agent 工具自行派审查子代理。
- 必审轴全部封存达终态前冻结全部代码、测试与 QA 产物，禁止一方先回即抢跑动码（漂移必报 `REVIEW_SUPERSEDED`）；正常结束但未封存且宿主支持原会话续接时至多调 1 次 `cli.mjs resume`（排除 `INFRA_UNAVAILABLE`）。
- `triage.json` 与只读 `review-report.md` 由 `cli.mjs triage scaffold` 生成，所有修改档位/状态/证据/理由统一经 `cli.mjs triage decide .scratch/<feature> <id> ...` 写入（不手改只读 `.md`）。本次修修复并重跑验证后 `cli.mjs collect --round r2` 进入精确按轴增量复审；**自动上限 `r2`**，超限停在 **`WAITING_HUMAN`**（追加须 `--allow-manual-round --human-approval "<授权摘要>"`）。
- 阶段 6 收敛（`REVIEW_CONVERGED`）后，在最终代码上经 `cli.mjs run` 执行 `spec.md` 的全部交付命令并回填 `qa-plan.json` 的 `deliveries[]`，最后运行 `node tooling/scripts/qa-vnext/cli.mjs gate .scratch/<feature>` 验证终态门禁（`PASS` 仅称机器校验通过，不替代独立审查与人工终审）。不自动 commit、push 或合并。
