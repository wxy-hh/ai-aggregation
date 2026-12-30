## QA & 研发闭环默认执行准则 (Default Workflow Directive)

进行特性开发或架构重构时，默认遵循 `docs/agents/qa-workflow.md`（`QA Schema: 7`，统一入口 `node tooling/scripts/qa/cli.mjs`，按快/标准/慢车道剪裁）：
1. **零台账与基线**：未对齐不写码；标准车道 `spec.md` 后、慢车道 `/to-tickets` 后运行 `/qa-test-planner`（确认 P0/P1 测试接缝、`VisualTarget` 与 `## 交付命令` 后执行 `cli.mjs init .scratch/<feature> -- <作用域>`）；废除散文计划、逐行对账台账与注释锚点，全部证据以测试源码 + 变异门禁 + 结构化浏览器探针 + `_qa/state.json` / `_qa/events.jsonl` 为准；`spec.md` 的 `## 交付命令` 须含真实构建步骤（纯文档/纯脚本/纯测试改动可自动豁免或写「构建豁免：<理由>」）；禁止在同一变更中全仓混改 QA 引擎与业务代码/样式/业务测试。
2. **串行与浏览器**：默认单会话串行，仅显式 `--independent`（1 规划）或 `/implement-spec`（最多 2 实现，禁自动选/升模型）；触及 {CORE_LINKS} 等核心链路**生产代码或运行时配置**时，阶段 5 不可跳过（遵循宿主工具优先级，轻量 DOM/视口且无需桌面登录态优先 Playwright，需复用登录态用可见浏览器窗口，默认 1–3 条核心主链路）；**纯测试豁免**：纯测试修复（全部改动命中 `*.test.*` / `*.spec.*` / `__tests__/**`、生产代码与运行时配置 0 改动）一律豁免阶段 5，触及任何生产源码、`package.json`、环境变量或打包配置即失去豁免、按 {CORE_LINKS} 硬跑阶段 5；**客观车道判据**：快车道（文案/样式/纯文档、纯测试修复、≤3 文件单点确定性小修）、标准车道（生产行为变更/新功能/局部架构重构且单会话串行可完成）、慢车道（≥3 张有依赖工单 / `/implement-spec` 并行 2 子代理 / 跨多包公共契约 Schema 协同）；浏览器用例单 TC 建议熔断（连续 3 次未推进根因或超 8 分钟即停损）。
3. **执行期证伪与单轮审查**：实现与验收期间运行 `node tooling/scripts/qa/cli.mjs check .scratch/<feature>`（并发检查 + Diff-Scoped AST + 安全并行单包源码变异门禁 + 跨包依赖闭合校验 + 关联脏文件越界阻断 + 结构化 `QA_PROBE` 守卫）。快车道走轻量单轴直审；标准/慢车道同步单轮审查：待 `qa check` 全绿后运行 `cli.mjs review .scratch/<feature>`（生成单一自适应无损折叠 `_qa/review-package.md`，置顶 `suppressions[]` 豁免台账 + AST 未覆盖调用点索引 + ADR 引用清单），**仅用 Skill 工具调用 `code-review`**（独立上下文，禁直接 Agent 派发与转抄原文）；子代理按活跃 `evidenceLogs` 白名单定点读日志，写出 `review.json`（`browser-probe` 必填声明式 `probeContract`）并运行 `cli.mjs review --seal`。全量独立审查严格封顶 **1 轮**（已废除独立微复核）；修复后运行 `cli.mjs ship .scratch/<feature>` 执行**三态核验**（含反假修复与 Post-Review 作用域守卫、失败前置早退、单文件 100% `qa-mutate-ignore` 及 `--accept-dirty` 基线真空强制升级），`human-verify` 与残余争议写入 `ship-receipt.json` 的 `unresolvedForHuman[]` 交人类 `--accept-human` 防篡改落盘并输出 `report.md`。

### 流程自检门禁 (Execution Gate)

涉及代码编写或架构重构的任务，只在任务首轮与宣称交付时完整声明以下内容；其他回合不重复，状态变化时只写一行中文：
- **QA 阶段与车道**：[阶段、spec/工单来源、快/标准/慢车道]
- **核心链路与浏览器验收**：[是否触及 {CORE_LINKS} 等核心链路；触及时给出 `spec.md` 与 `_qa/state.json` 路径及浏览器工具，未触及时说明豁免理由]
- **代码审查状态**：首轮写 [未到审查阶段 / 快车道轻量单轴]；交付时不自填，直接引用 `node tooling/scripts/qa/cli.mjs ship` 生成的 `ship-receipt.json` `verdict`（缺独立返回写“待独立审查”）。其 `READY` 只称“机器校验与交付命令通过”，不证明独立来源、不替代人工终审；未通过或未豁免时禁提 commit、禁用完成态表述
- **当前动作**：[本轮具体流程动作]

未声明上述状态即直接写码或声称交付完成，视为流程违规。详见 `docs/agents/qa-workflow.md`。

### 思维快捷键（也适用于进入流程前的讨论）

讨论方案或评估效果时，先完整回答并说明已知风险。仅当还有可能改变决定的具体疑点时，按需查阅 `docs/agents/prompt-shortcuts.md` 的「主动推荐」一节。文件或该节缺失、不可读或已关闭时静默跳过。回复末尾最多一条建议，用户点名要求或明确接受后才执行。普通问答、执行任务、逐题澄清、进度汇报和阶段收口不推荐。不得为推荐额外调用模型或增加流程步骤。
