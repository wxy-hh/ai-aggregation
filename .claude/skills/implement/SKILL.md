---
name: implement
description: "依据技术规格或任务工单串行实现功能，在代码接缝处驱动 TDD，并完成执行期证伪与单轮审查交付（QA Schema 7）。"
disable-model-invocation: true
---

依据用户提供的 spec 或工单实现功能，默认在单会话中连续串行推进，不默认派发实现子代理。所有 QA 工具统一经 `node tooling/scripts/qa/cli.mjs` 执行。

## 1. 固化范围与基线

- 阅读 `spec.md`、工单依赖和 `docs/agents/qa-workflow.md`，先查看 `git status`，区分既有改动与本任务改动；开工/`init` 前若发现非本需求前置问题（如既有核心基线大面积失败或阻塞性环境/构建故障），停止推进并明确建议用户新开独立会话解决提交后再回本会话继续；推进过程中状态变化只写一行中文。
- 已有 `_qa/state.json`（规划收口时已 init）时不再 init；没有时在改第一行代码前执行 `node tooling/scripts/qa/cli.mjs init .scratch/<feature> -- <路径白名单>`，固化 `baseCommit` 与 40 字节 `baseTreeOid`。禁止手改 `_qa/state.json`。
- 需要将阶段产物纳入时，执行 `node tooling/scripts/qa/cli.mjs init .scratch/<feature> --add -- <路径...>`，默认以 `baseCommit` 为前值扩大范围（不会吞噬工作区新增改动；仅需显式吸收既有脏改动时传 `--absorb-dirty-add`），零污染 Git index。
- 禁止为实现自动切换分支或提交代码；禁止在同一次特性变更中混改 QA 引擎源码与业务生产代码（独立改动需显式 `--allow-engine-mix`）。

## 2. 串行实现与自助证伪（阶段 4）

- 在预先确认的公共接缝调用 `tdd`，遵循一次一个失败测试、一个最小实现的红绿循环；优先使用结构化编辑工具，严禁无断言批量文本替换脚本。对「不出现 / 禁止 / 假绿修复」类单元测试，在测试内补齐**正/反双态反例用例**永久自证。
- 实现中发现改动已不符合当前车道判定标准时停下，报告依据与建议车道，用户确认后只升不降。
- 阶段 5 浏览器验收期间严禁并发执行未隔离的 `build` 破坏开发构建目录；最终交付 `build` 留待 `qa ship` 阶段 7 自动隔离执行（纯测试/文档/脚本改动自动豁免）。
- 修复已交付特性时使用独立修复目录；先经 `node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run repro -- <命令>` 记录 `firstFail` 红灯快照，再实现并重跑记录 `latest` 绿灯快照。
- 运行 `node tooling/scripts/qa/cli.mjs check .scratch/<feature>` 完成并发静态/测试检查、Diff-Scoped AST、`qa-rules.mjs` 与单包变异门禁，并清除全部 AST 违规及逃逸变异（等价变异可标注 `// qa-mutate-ignore: <reason>`，全部豁免列表将置顶注入审查包；单文件 100% 变异被豁免时在 `ship` 时强制升级人工签章）。

## 3. 浏览器验收（阶段 5）

- 先探测本地开发服务；未就绪时后台启动开发服务，不得关闭标题不匹配的其他进程。
- 触及核心链路生产代码或运行时配置（或 `qa check` 报告 `UNCOVERED_BY_MUTATION` 的交互 UI/路由）时，按 `docs/agents/qa-workflow.md` 完成真实浏览器验收，遵守真实入口、真实输入事件与 `qa-browser-helper.mjs` 探针规则：
  - 探针必须通过 `createMarker().pass(assertion, observedObj, { finding })` 或 `emitQaProbe(...)` 输出结构化 `QA_PROBE` JSON 行（含 `ok: true` 与实测字段对象），纯文本日志不予放行；
  - 脚本放在 `scripts/` 并经 `node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run browser-<标签> -- <命令>`（多探针可接 `--and-run <标签> -- <命令>`，缺省按 `kind: 'browser'` 严格校验；非浏览器命令必须显式 `--kind check|build`）执行以登记证据日志（同 `runtimeDepsOid` + 同 `worktreeId` + 同脚本联合哈希自动复用缓存，需强制重跑加 `--fresh-browser`）。
- 登录在脚本外完成，脚本内禁止任何登录行为、写库造会话或注入 Cookie。

## 4. 单轮独立审查与交付收口（阶段 6–7）

- **严格单轮封顶与 `qa check` 前置门禁**：确认当前 `codeTreeOid` 下 `qa check` 全绿后，运行 `node tooling/scripts/qa/cli.mjs review .scratch/<feature>` 生成单一自适应 `_qa/review-package.md`，再用 Skill 工具调用 `code-review`（子代理仅可按活跃 `evidenceLogs` 白名单定点读日志，写出 `review.json` 并运行 `cli.mjs review --seal`）；不要用 Agent 工具自行派审查子代理。
- 独立审查完成后根据 `review.json` 真实修复缺陷（禁止改注释/空行假修复、禁止 `0-finding` 后偷改生产代码），重跑 `qa check`（及所需浏览器探针），然后运行 `node tooling/scripts/qa/cli.mjs ship .scratch/<feature>`：
  - `ship` 自动执行**三态修复核验**（验证 `mutation` 击杀、`browser-probe` 的结构化 `probeContract` 匹配，以及将 `human-verify` 项与全文件 `MUTATION_SUPPRESSED` 项升级为 `unresolvedForHuman[]`）；
  - 修复核验失败立即早退不空跑构建；全部通过后自动完成环境探活与 `spec.md` `## 交付命令` 并发执行（非构建命令并发，同目录构建命令互斥串行），产出 `ship-receipt.json` 与 1 页只读 `report.md`；若存在 `NEEDS_HUMAN_DECISION`（退出码 `2`），由用户运行 `--accept-human` 落盘防篡改裁决（未签完返回 `2`，全签完且无失败返回 `0`）。
- `ship` 返回 `READY` 只称机器校验与交付命令通过，不替代人工终审；不自动 commit、push 或合并。
