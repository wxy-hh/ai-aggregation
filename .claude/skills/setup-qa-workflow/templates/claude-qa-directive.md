## QA & 研发闭环默认执行准则 (Default Workflow Directive)

进行特性开发或架构重构时，默认遵循 `docs/agents/qa-workflow.md`（`QA Schema: 6`，统一入口 `node tooling/scripts/qa/cli.mjs`，按快/标准/慢车道剪裁）：
1. **零台账与基线**：未对齐不写码；标准车道 `spec.md` 后、慢车道 `/to-tickets` 后运行 `/qa-test-planner`（确认 P0/P1 测试接缝、`VisualTarget` 与 `## 交付命令` 后执行 `cli.mjs init .scratch/<feature> -- <作用域>`）；废除散文计划、逐行对账台账与注释锚点，全部证据以测试源码 + 变异门禁 + 浏览器探针 + `_qa/state.json` 双槽红绿记录为准；`spec.md` 的 `## 交付命令` 须含真实构建步骤（纯文档/纯脚本/纯测试改动可自动豁免或写「构建豁免：<理由>」）。
2. **串行与浏览器**：默认单会话串行，仅显式 `--independent`（1 规划）或 `/implement-spec`（最多 2 实现，禁自动选/升模型）；触及 {CORE_LINKS} 等核心链路**生产代码或运行时配置**时，阶段 5 不可跳过（遵循宿主工具优先级，轻量 DOM/视口且无需桌面登录态优先 Playwright，需复用登录态用可见浏览器窗口，默认 1–3 条核心主链路）；**纯测试豁免**：纯测试修复（全部改动命中 `*.test.*` / `*.spec.*` / `__tests__/**`、生产代码与运行时配置 0 改动）一律豁免阶段 5，触及任何生产源码、`package.json`、环境变量或打包配置即失去豁免、按 {CORE_LINKS} 硬跑阶段 5；**客观车道判据**：快车道（文案/样式/纯文档、纯测试修复、≤3 文件单点确定性小修）、标准车道（生产行为变更/新功能/局部架构重构且单会话串行可完成）、慢车道（≥3 张有依赖工单 / `/implement-spec` 并行 2 子代理 / 跨多包公共契约 Schema 协同）；浏览器用例单 TC 建议熔断（连续 3 次未推进根因或超 8 分钟即停损）。
3. **执行期证伪与单轮受限审查**：实现与验收期间运行 `node tooling/scripts/qa/cli.mjs check .scratch/<feature>`（并发检查 + Diff-Scoped AST + 安全并行单包变异门禁 + 关联脏文件越界阻断 + 浏览器零 fail-open 守卫）。快车道走轻量单轴直审；纯测试/文档/样式改动在 `ship` 时自动免去独立 LLM 审查（`skipped-non-production-logic`），触及生产逻辑源码一律须过标准/慢车道同步独立审查：待 `qa check` 全绿后运行 `cli.mjs review .scratch/<feature>`（生成不截断 `_qa/code-only.diff` + Co-Mutator 兄弟符号切片 + 自动注入关联 ADR 约束 + ≤12 次调用过程契约），**仅用 Skill 工具调用 `code-review`**（独立上下文，禁直接 Agent 派发与转抄原文）；子代理仅可按活跃 `evidenceLogs` 白名单定点读日志，写出 `review.json` 并运行 `cli.mjs review --seal`。全量独立审查严格封顶 **1 轮**；修复后运行 `cli.mjs ship .scratch/<feature>` 执行**三态核验**（`browser-probe` 须日志 `PASS` 行显式绑定 `finding.id`；仅对无自动探针的 `high-risk` 缺陷触发 **1 次 ≤5 分钟定点微复核**并 `--seal-micro`，支持影响域增量复用，0 中途授权弹窗），残余争议写入 `ship-receipt.json` 的 `unresolvedForHuman[]` 交人类 `--accept-human` 防篡改落盘并输出 `report.md`。

### 流程自检门禁 (Execution Gate)

涉及代码编写或架构重构的任务，只在任务首轮与宣称交付时完整声明以下内容；其他回合不重复，状态变化时只写一行中文：
- **QA 阶段与车道**：[阶段、spec/工单来源、快/标准/慢车道]
- **核心链路与浏览器验收**：[是否触及 {CORE_LINKS} 等核心链路；触及时给出 `spec.md` 与 `_qa/state.json` 路径及浏览器工具，未触及时说明豁免理由]
- **代码审查状态**：首轮写 [未到审查阶段 / 快车道轻量单轴]；交付时不自填，直接引用 `node tooling/scripts/qa/cli.mjs ship` 生成的 `ship-receipt.json` `verdict`（缺独立返回写“待独立审查”）。其 `READY` 只称“机器校验与交付命令通过”，不证明独立来源、不替代人工终审；未通过或未豁免时禁提 commit、禁用完成态表述
- **当前动作**：[本轮具体流程动作]

未声明上述状态即直接写码或声称交付完成，视为流程违规。详见 `docs/agents/qa-workflow.md`。
