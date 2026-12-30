# CLAUDE.md — 命理工作台 (Mingli Workbench)

> 本文件是 Agent 行为规则的**单一事实源**；`AGENTS.md` 是指向本文件的符号链接（Claude Code 读 CLAUDE.md，Kimi Code 读 AGENTS.md），修改只动本文件。
> 参考资料（快速开始、常用命令、目录结构、技术栈、环境变量明细、FAQ、移动端细则、CodeGraph）见 `docs/project-guide.md`，按需阅读，不要凭记忆引用。

基于 pnpm Workspace + Turborepo 的 Monorepo **命理工作台**（八字含合盘、紫微斗数、奇门遁甲、星座寰宇四学科，内嵌命理顾问追问）。模型上游仅接入 **DeepSeek Flash**（`deepseek-flash`，走 `/responses`，见 ADR-0090）。紫微（ADR-0091）、个人八字与八字合盘（ADR-0093）、奇门（ADR-0094）、星座寰宇（ADR-0095）首屏均为本地排盘 + 断语库确定性生成（不调用模型、不扣配额），追问才调用 DeepSeek。通用对话、Agent、RAG 知识库、语音、图像与视频业务已于 2026-12-25 物理下线（见 `docs/adr/0060-mingli-only-product-convergence.md`）。结构：`apps/web`（Next.js 15 主应用）+ `apps/worker`（BullMQ 奇门与令牌维护队列）+ `packages/*`（shared/db/redis/logger/config-*）。

## 数据库迁移纪律（强制，ADR-0060）

- 本分支采用 **Prisma Schema 部分映射**：`packages/db/prisma/schema.prisma` 只声明认证与配额所需的 7 个模型（`User`、`OAuthAccount`、`RefreshToken`、`AIUsageRecord`、`QuotaAccount`、`QuotaReservation`、`QuotaLedgerEntry`），数据库中非命理旧表与列物理保留、不 DROP。
- **禁止执行 `pnpm db:migrate`（`prisma migrate dev`）**——会因数据库存在未声明的旧表触发 drift 并诱导 reset。
- 新增表结构变更必须**手写增量 SQL** 放入 `packages/db/prisma/migrations/<YYYYMMDDHHMMSS>_<name>/migration.sql`，通过 `prisma migrate deploy`（`pnpm --filter @repo/db migrate:deploy`）执行；校验 schema 只用 `prisma validate` 与 `pnpm db:generate`。

---

## 语言与注释（强制）

- 全局提问和回答必须使用中文；所有 UI 文本、提示、错误消息必须使用中文
- 所有代码注释必须使用中文；修改文件时同步翻译文件中已有的英文注释
- 仅在必要的技术术语或 API 调用时使用英文
- 做最小的正确改动，不重构无关代码

## 代码规范

- **组件结构**：页面 `app/<功能>/page.tsx`；复杂子组件 `app/<功能>/_components/`；复用组件 `components/<功能分类>/`
- **状态管理**：Zustand + `useShallow`；Store 用直接路径导入（如 `@/stores/auth-store`），不走 `@/stores` barrel
- **导入规范**：直接路径导入，避免 barrel 文件（如 `@/components/ui/button`）；路径别名 `@/` → `apps/web/src/`
- **包引用**：跨 app 共享代码必须经 `packages/`（`@repo/shared`、`@repo/db` 等）；禁止 apps 之间直接引用
- **性能**：独立异步操作用 `Promise.all()` 并发；重量级组件用 `next/dynamic`；用 `React.cache()` 做请求级去重

## UI 设计规范（默认强制）

- 新增或修改 `apps/web` 下任何 UI 前，必须先读根目录 `DESIGN.md`——全局视觉与交互设计系统的唯一标准
- 仅当用户明确要求「自由发挥」或指定具体效果时才可偏离，偏离点需在交付时显式说明
- Tailwind/shadcn 工程纪律见 `.claude/rules/ui.md`；与 `DESIGN.md` 冲突时以 `DESIGN.md` 为准
- `DESIGN.md` 与代码冲突时不得长期分叉：改代码对齐文档，或改文档记录新决策

## 移动端红线（摘要）

- 默认移动端优先：先手机端布局，再增强到平板/桌面；高频操作放拇指易触达区域，底部区域优先于侧边栏
- 点击热区 ≥ `44x44`；安全区适配完整；文案短且可换行；不依赖 hover 暴露关键信息
- 改动 `AppLayout`、底部输入区、消息列表、历史列表、媒体预览、弹层抽屉时，必须同时评估窄屏表现
- 完整细则见 `docs/project-guide.md`「移动端设计细则」

## Agent skills

- **Issue tracker**：`.scratch/<feature>/` 本地 markdown tracker（仓库托管 Gitee，无 `gh` CLI）。详见 `docs/agents/issue-tracker.md`
- **Triage labels**：默认五态 `needs-triage` / `needs-info` / `ready-for-agent` / `ready-for-human` / `wontfix`。详见 `docs/agents/triage-labels.md`
- **Domain docs**：领域术语默认只写 `GLOSSARY.md`；`CONTEXT.md` 仅用于跨特性稳定架构背景，按需更新；决策记录见 `docs/adr/`。详见 `docs/agents/domain.md`
- **技能目录**：`.agents/skills` 是指向 `.claude/skills` 的符号链接，技能的安装与修改一律在 `.claude/skills` 中进行（单一事实源），不要直接写入 `.agents/skills`。技能与规则（`.claude/skills/`、`.claude/rules/`）已随 git 入库分发，组员 clone 后无需额外安装；本地配置（`settings.local.json`、`tmp-arch/`、`worktrees/`）仍保持忽略不入库

## QA & 研发闭环默认执行准则 (Default Workflow Directive)

进行特性开发或架构重构时，默认遵循 [qa-workflow.md](docs/agents/qa-workflow.md)（`QA Schema: 7`，统一入口 `node tooling/scripts/qa/cli.mjs` 或 `pnpm qa`，按快/标准/慢车道剪裁）：
1. **零台账与基线**：未对齐不写码；标准车道 `spec.md` 后、慢车道 `/to-tickets` 后运行 `/qa-test-planner`（确认 P0/P1 测试接缝、核心用户链路 `VisualTarget` 与 `## 交付命令` 后执行 `cli.mjs init .scratch/<feature> -- <作用域>`）；废除散文计划、逐行对账台账与注释锚点，全部证据以测试源码 + 变异门禁 + 结构化浏览器探针 + `_qa/state.json` / `_qa/events.jsonl` 为准；`spec.md` 的 `## 交付命令` 须含真实构建步骤（纯文档/纯脚本/纯测试改动可自动豁免或写「构建豁免：<理由>」）；禁止在同一变更中混改 QA 引擎与业务生产代码。
2. **串行与浏览器**：默认单会话串行，仅显式 `--independent`（1 规划）或 `/implement-spec`（最多 2 实现，禁自动选/升模型）；触及 认证、对话（含命理顾问追问）、历史（命理档案库）、计费、命理推演 等核心链路**生产代码或运行时配置**时，阶段 5 不可跳过（遵循宿主工具优先级，轻量 DOM/视口且无需桌面登录态优先 Playwright，需复用登录态用 `ego-browser` 可见窗口，默认 1–3 条核心主链路）；**纯测试豁免**：纯测试修复（全部改动命中 `*.test.*` / `*.spec.*` / `__tests__/**`、生产代码与运行时配置 0 改动）一律豁免阶段 5，触及任何生产源码、`package.json`、环境变量或打包配置即失去豁免、按 认证、对话（含命理顾问追问）、历史（命理档案库）、计费、命理推演 硬跑阶段 5；**客观车道判据**：快车道（文案/样式/纯文档、纯测试修复、≤3 文件单点确定性小修）、标准车道（生产行为变更/新功能/局部架构重构且单会话串行可完成）、慢车道（≥3 张有依赖工单 / `/implement-spec` 并行 2 子代理 / 跨多包公共契约 Schema 协同）；浏览器用例单 TC 建议熔断（连续 3 次未推进根因或超 8 分钟即停损）。
3. **执行期证伪与单轮受限审查**：实现与验收期间运行 `node tooling/scripts/qa/cli.mjs check .scratch/<feature>`（并发 `typecheck/lint/affected_tests` + 引擎自检路由 `qa_engine_tests` + Diff-Scoped AST + `qa-rules.mjs` + 安全并行单包变异门禁 + 双树 `runtimeDepsOid` 跨包闭合校验 + 关联脏文件越界阻断 + 结构化 `QA_PROBE` 守卫）。快车道走轻量单轴直审；标准/慢车道同步独立审查：待 `qa check` 全绿后运行 `cli.mjs review .scratch/<feature>`（生成单一自适应无损折叠 `_qa/review-package.md`，置顶 `suppressions[]` 豁免台账 + AST 未覆盖调用点索引 + 关联 ADR 引用清单），**仅用 Skill 工具调用 `code-review`**（独立上下文，禁直接 Agent 派发与转抄原文）；子代理仅可按活跃 `evidenceLogs` 白名单定点读日志，写出 `review.json`（`browser-probe` 必填声明式 `probeContract`）并运行 `cli.mjs review --seal`。全量独立审查严格封顶 **1 轮**（已废除独立微复核）；修复后运行 `cli.mjs ship .scratch/<feature>` 执行**三态核验**（含反假修复与 Post-Review 作用域守卫、失败前置早退、单文件 100% `qa-mutate-ignore` 强制升级、`browser-probe` 须满足 `probeContract` 契约约束；构建自动隔离至 `.next-qa-build`），`human-verify` 与残余争议写入 `ship-receipt.json` 的 `unresolvedForHuman[]` 交人类 `--accept-human` 防篡改落盘并输出 `report.md`。

### 流程自检门禁 (Execution Gate)

涉及代码编写或架构重构的任务，只在任务首轮与宣称交付时完整声明以下内容；其他回合不重复，状态变化时只写一行中文：
- **QA 阶段与车道**：[阶段、spec/工单来源、快/标准/慢车道]
- **核心链路与浏览器验收**：[是否触及 认证、对话（含命理顾问追问）、历史（命理档案库）、计费、命理推演 等核心链路；触及时给出 `spec.md` 与 `_qa/state.json` 路径及浏览器工具，未触及时说明豁免理由]
- **代码审查状态**：首轮写 [未到审查阶段 / 快车道轻量单轴]；交付时不自填，直接引用 `node tooling/scripts/qa/cli.mjs ship` 生成的 `ship-receipt.json` `verdict`（缺独立返回写“待独立审查”）。其 `READY` 只称“机器校验与交付命令通过”，不证明独立来源、不替代人工终审；未通过或未豁免时禁提 commit、禁用完成态表述
- **当前动作**：[本轮具体流程动作]

未声明上述状态即直接写码或声称交付完成，视为流程违规。详见 `docs/agents/qa-workflow.md`。

### 思维快捷键（也适用于进入流程前的讨论）

讨论方案或评估效果时，先完整回答并说明已知风险。仅当还有可能改变决定的具体疑点时，按需查阅 `docs/agents/prompt-shortcuts.md` 的「主动推荐」一节。文件或该节缺失、不可读或已关闭时静默跳过。回复末尾最多一条建议，用户点名要求或明确接受后才执行。普通问答、执行任务、逐题澄清、进度汇报和阶段收口不推荐。不得为推荐额外调用模型或增加流程步骤。
