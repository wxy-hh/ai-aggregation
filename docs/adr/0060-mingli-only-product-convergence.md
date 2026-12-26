# 0060. 分支产品形态收敛为纯命理工作台（Mingli Workbench）

* **编号**：ADR-0060
* **状态**：已接受（第 1 条与第 8 条中的模型上游约定已被 ADR-0090 取代）
* **日期**：2026-12-25
* **决策者**：位笑雨（产品负责人）与 AI 结对收敛（经 grill-with-docs 十一轮逐项问答确认）
* **范围**：`master_mingli` 分支的产品边界、信息架构、代码与依赖裁剪、Prisma schema 部分映射、历史与文档治理、部署形态

## 背景

`master_mingli` 从 AI 聚合母本（`master`）演进而来，包含通用对话、Agent 编排、RAG 知识库、语音转写、文生图、文生视频、简历工具、反馈工单以及命理四学科。产品决定让本分支此后**只保留命理、专注命理开发**，产品标题定为「命理工作台」。原有「产品做减法」PRD（`docs/prd/01-prd-product-decluttering-convergence.md`）方向正好相反——它要把 `/chat` Agent 与知识库立为主线、把命理降级到 `/labs`，若继续保留该规划会严重误导后续开发与 AI 编码助手。

经十一轮 grilling 逐项确认的取舍如下。

## 决策

1. **保留的命理范围 = `/destiny` 全部四学科**：八字（含合盘）、紫微斗数、奇门遁甲、星座寰宇（西方星盘，含 Three.js 星盘轮）全部保留。同时**保留命理内的 AI 顾问/追问**（`/api/destiny/copilot`、`/api/destiny/astrology/copilot`，统一 `feature: 'destiny'` 计费、不写 `chat_sessions`）。模型上游收敛为豆包（火山方舟）与 DeepSeek（`packages/shared/src/destiny-model-client.ts`）。
2. **非命理业务物理删除整条代码链路**：删除 `/chat`、`/image`、`/video`、`/voice`、`/knowledge` 及其 API、stores、组件、Agent/RAG/eval 代码；删除 Worker 中 `stt`、`ppt`、`image`、`rag-index`、`memory-index` 队列与处理逻辑。删除纯无关周边：`/home`（根路径未登录跳 `/login`、已登录直达 `/destiny`）、`/resume`（含 API）、`/feedback`（唯一使用对象存储的业务）、`debug-history`、`/api/events`、`/api/agent-runs`、`/api/agent-tools`、`/api/files`、语音 `rtasr` 接口（含 `infra/worker-rtasr`）、`/api/internal/connectivity` 与 `/api/internal/billing/rtasr`。保留认证全家桶（登录/注册/找回密码/OAuth，`withAuth` 为 `/api/destiny/*` 硬依赖）、剥离 Webhook/会话记忆卡片后的 `/profile`（账号资料 + 配额用量）、`/admin/users` 和 `/api/internal/billing/reconcile`。
3. **彻底废弃跨模态接力（Relay）**：连根删除 `relay-store`、`components/relay`、`lib/relay`、命理页面上的 `ReferenceBar`/`RelayMethodPicker`/`RelayAction`、历史派生来源徽标，以及四个学科 session 中的 `prepareExecution`/`commitExecution`/`commitAdvisorRelay` 与相关契约测试。不做「命理内部互参」保留。命理档案落盘不再携带 `DerivationMetadata`（历史存量字段读取保持宽容忽略）。
4. **历史入口纯化为「命理档案库」**：保留 `/history` 路由与侧边栏入口，移除对话/语音/图片/视频/AgentRun 卡片、tab、`mergeHistoryWithConversations`、`conversations-store`、`/api/history`、`/api/conversations` 与 `components/conversations`；`HistoryType` 收敛为 `'destiny'`，按四学科及合盘子类型筛选。命理档案继续存于浏览器 Dexie，不新增服务端档案表。
5. **Prisma schema 采用「部分映射」而非物理删表**：`schema.prisma` 只保留 7 个 model：`User`、`OAuthAccount`、`RefreshToken`、`AIUsageRecord`、`QuotaAccount`、`QuotaReservation`、`QuotaLedgerEntry`（无 Prisma enum，枚举 5 个均属 Feedback/Webhook，一并从 schema 移除），同时去掉 `User.memorySearchEnabled` 字段声明和 `User` 上指向已删模型的关系字段。删除 `packages/db/src/chat`、`packages/db/src/rag`、`media-tasks.ts` 及对应导出与测试。**保留全部既有 `migrations/` 目录，不新增任何 `DROP TABLE` / `ALTER TABLE DROP COLUMN` 迁移**——数据库中既有的非命理表、旧 `memory_search_enabled` 列和历史数据原样保留，避免不可逆数据丢失。
   - **运维约定**：生产与部署只跑 `prisma migrate deploy`（只按目录执行 SQL，不校验 schema 漂移），可正常上线。本地与后续新增表结构变更**禁止直接跑 `pnpm db:migrate`（`prisma migrate dev`）自动生成迁移**（会因库中存在未声明的旧表而报 drift 并诱导 reset），必须手写增量 SQL 放进新的 `YYYYMMDDHHMMSS_<name>/migration.sql` 目录后执行 `migrate deploy`。此约定须写入 `CLAUDE.md` / `docs/project-guide.md`。
6. **包、基础设施与环境变量收敛**：
   - 整包删除 `@repo/providers`、`@repo/text`、`@repo/storage`，从 `pnpm-workspace.yaml` 移除 `infra/worker-rtasr` 并删除该目录；
   - `@repo/queue` 只留 `qimenBaseQueue`、`qimenSectionQueue` 与对应 JobData（`TaskType` 收敛为 `'qimen-base' | 'qimen-section'`）；`@repo/redis` 保留 `client`、`factories`、`qimen-analysis-store`、`worker-heartbeat`（奇门 start 用心跳判活）；`@repo/shared` 删除 Agent/Artifacts/RAG/chat-wire/capability-pack 等导出，仅保留命理、配额、模型流契约与工具模块；`AiUsageFeature` 收敛为 `'destiny'`；`MeterType` TS 联合类型保留全部字面量但注释标注非 `tokens` 已停用，兼容读取历史账本行；
   - `apps/worker` 保留 `qimen-base`、`qimen-section`、`maintenance`（RefreshToken 清理）；`apps/web` 与 `worker` 卸载无用依赖（`music-metadata`、`mammoth`、`pdf-parse`、`pptxgenjs`、`xlsx`、`jsdom`、`turndown`、`@langchain/textsplitters`、`@mozilla/readability`、`langfuse` 等；保留星座所需 `three`、`@react-three/*`、`circular-natal-horoscope-js`、`iztro` 等）；卸载 `apps/web` 的 `langfuse` 依赖并删除 `lib/observability/langfuse-*` 与 `eval/`；
   - 本地 `infra/docker/docker-compose.yml` 移除 `minio`、`clickhouse`、`langfuse-web`、`langfuse-worker`，只留 `postgres` 和 `redis`；生产 `docker-compose.prod.yml`（nginx/web/worker）结构不变；删除 `railway.toml`、`nixpacks.toml`（确认不用 Railway；Vercel 部署不再作为目标维护，相关过时脚本按需清理）；
   - 项目中文产品名/页面标题/README 标题改为「命理工作台」，仓库目录名与 `package.json` 的 `"name": "ai-aggregation-monorepo"` 保持不变（避免 workspace/包引用连锁变更），`description` 改为命理定位。
7. **顺手收口奇门接口越权遗留债**：关闭 ADR-0052 勘误中挂起的高优安全专项门禁——在 `start` 时为 `analysisId` 在 Redis 写入归属 `userId`；给 `/api/destiny/qimen/analyze/status` 与 `/api/destiny/qimen/analyze/sections/[sectionKey]` 加上 `withAuth` 并校验 `record.userId === currentUser.id`，无归属记录或不属本人一律拒绝（404，不泄露存在性）。补齐前后端与 Redis store 单测。
8. **分支演进与文档治理**：
   - `master_mingli` 作为独立主线演进，**不回合 `master`、不再合并 `master`**；`master` 留作 AI 聚合母本/素材库，必要时仅 cherry-pick 单文件或单提交的命理改进；本次删减不自动 commit/push；
   - `CLAUDE.md`、`PRODUCT.md`、`README.md`、`docs/project-guide.md`、`DESIGN.md`（若涉及已删模块）改写为命理专属表述（模型供应商只写豆包和 DeepSeek，明确删掉千问/智谱/Agnes/讯飞宣传）；
   - 历史 ADR 编号不重排、文件保留在 `docs/adr/`：非命理业务 ADR 状态改为 `已废弃（2026-12-25，见 ADR-0060）`；ADR-0052 仅将第 3、4 条中的 Relay / `commitAdvisorRelay` 契约标注为「被 ADR-0060 取代」，具名 action、Session 深模块、`cancel`/`reset` 语义、历史快照纪律仍然生效；ADR-0019 中 AgentRun 并入历史的约定废弃，历史大厅仅服务命理档案；QA 流程类 ADR 全部保留；
   - 删除 `docs/prd/` 下 4 篇 Agent 主线规划（尤其 `01-prd-product-decluttering-convergence.md`）、非命理 `docs/features/*`、`docs/handoff` 下 chat/agent 交接、`docs/plans` 下 agent/rag/relay 规划与语音/视频/求职调研文档；保留 `docs/agents/`、`docs/ziwei/`、`docs/bazi-principles-and-system-design.md`、`docs/share_bazi/`、命理架构审查与 `DESIGN.md`；
   - 删除命理内零引用的死文件 `knowledge-hub-drawer.tsx`（mock 知识抽屉）、`reports/mock.ts` 与 `components/history/mock-data.ts`（若核实仍无引用），清理 `tooling/scripts` 下 RAG/知识库专用评测与验证脚本及根 `package.json` 对应 script。

## 取代与废弃（Supersedes）

- **取代 `docs/prd/01-prd-product-decluttering-convergence.md`（及 `docs/prd/02~04`）**：推翻「以 `/chat` Agent 与 `/knowledge` 为主线、命理降级至 `/labs`」的产品方向，确立「纯命理工作台」主线。依据：2026-12-25 产品负责人明确决策。
- **部分取代 ADR-0052 第 3、4 条与第 7 条中的 Relay 约定**：删除 `Relay` 两阶段提交、`commitAdvisorRelay` 和 session 中 Relay 派生逻辑；ADR-0052 其余内容（三分类字段、具名 action、Omit 收敛、Session 深模块职责、历史写入快照纪律）不变。同时 ADR-0052 勘误中的「奇门 `status`/`sections` 未鉴权、无 `userId` 归属」遗留风险由本 ADR 第 7 条正式关闭。
- **部分取代 ADR-0019**：废弃「`AgentRun` 并入统一历史大厅」；统一历史大厅（`/history`）纯化为命理档案库，Dexie 为唯一存储，服务端持久化不再以 `/api/history` 立项延续。
- **废弃的非命理业务 ADR**（状态改为 `已废弃`）：`0003`、`0004`、`0008-tool-execution-pipeline`、`0009`、`0010`、`0011`、`0012`、`0013`、`0014`、`0015`、`0016`、`0017`（仅保留联网抓取通用安全思想在 git 历史中，不再作为平台契约）、`0021`、`0022`、`0025`、`0027`、`0028`、`0029`、`0030`、`0032`、`0034`、`0035`、`0036`、`0037`、`0038`、`0039`、`0041`、`0045`、`0046`、`0050`、`0051`、`0053`、`0055`、`0056`、`0058`、`0059`。
- **继续生效的 ADR**：`0001`、`0002`（配额流/一元计费）、`0005`、`0006`（星座星盘与具名 action）、`0007`、`0008-oauth-popup-postmessage-flow`（认证）、`0018`（实名注册制）、`0049`（奇门 Worker 一元配额与 admin 免计费护栏）、全部 QA 工作流 ADR（`0023`、`0024`、`0026`、`0031`、`0033`、`0040`、`0042`、`0043`、`0044`、`0047`、`0048`、`0054`、`0057`），以及 ADR-0052 非 Relay 部分。

## 备选方案与代价（已评估并放弃）

- **只删导航入口、保留底层代码**：改动小但仓库仍充斥非命理代码，`typecheck`、测试和 AI 上下文持续被污染，达不到「专注命理开发」。放弃。
- **连数据库一起 DROP 非命理表 / 重写 migrations 为一个 init**：不可逆丢失线上历史数据，或使现有库 `_prisma_migrations` 记录与新历史冲突。放弃，改为 schema 部分映射 + 手写增量 SQL。
- **命理内 AI 顾问也一并删除**：产品退化为纯静态报告生成器，破坏现有命理解读体验。放弃。
- **删除 `/history`、把历史并入 `/destiny` 抽屉**：形态更单页，但需重做抽屉交互与移动端适配；先保留 `/history` 纯化为命理档案库成本最低。放弃（后续可独立演进）。

## 后果

- 仓库代码体量大幅缩减，业务页面收敛为 `/destiny`、`/history`、`/profile`、`/admin/users` 与认证页；`pnpm typecheck`、`test`、`build` 及 AI 检索上下文只面向命理。
- Prisma Client 不再暴露 `chatSession` 等模型，编译期防止误用；代价是数据库物理表多于 `schema.prisma`，开发者须遵守「手写 SQL migration + `migrate deploy`」纪律。
- 命理档案仍仅存于用户当前浏览器 IndexedDB，清理浏览器数据会丢失历史档案；这是现状的延续而非本次引入的回归。
- 本决策属于慢车道级大规模架构收敛（跨 apps/packages/schema/部署/文档多模块），但因以删除与边界收敛为主、保留模块契约清晰，后续 `/to-spec` 按阶段拆解工单串行或受控并行实施，并完成保留核心链路（命理推演、配额计费、认证、历史）的真实浏览器验收。
