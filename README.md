# 命理工作台 Monorepo

基于 pnpm Workspace + Turborepo 的**命理工作台**，专注**八字（含合盘）、紫微斗数、奇门遁甲、星座寰宇**四学科的排盘、命理解读报告与命理顾问追问。个人八字、八字合盘（四视角一次给全）、紫微与星座寰宇首屏均采用本地排盘 + 断语库确定性合成（0 AI、0 配额，见 ADR-0091/0093/0095）；星座首屏本地确定性生成（不调用模型、不扣配额），星语问答追问调用 DeepSeek 并按配额计费。模型上游 **DeepSeek Flash** 用于各学科命理顾问追问。

> 本仓库 `master_mingli` 分支已收敛为纯命理产品（见 `docs/adr/0060-mingli-only-product-convergence.md`），通用对话、Agent、知识库、语音、图像与视频业务已下线。

## 技术栈

- **运行时**：Node.js 22.x LTS、pnpm 10.x、Turborepo 2.x
- **前端**：Next.js 15 + React 19 + TypeScript 5.6+ + Tailwind CSS + Zustand + Dexie（IndexedDB）
- **排盘算法**：`lunar-javascript` / `tyme4ts`（八字与干支历法）、`iztro`（紫微）、`qimen-dunjia`（奇门）、`@astrologer/ephemera`（西方星盘星历 WASM 内核）+ `three` / `@react-three/*`（星座 3D 星盘）
- **后端**：Next.js Route Handlers（BFF + SSE）+ BullMQ 5.x + Redis 7.x
- **数据库**：PostgreSQL 16 + Prisma 6（**Schema 部分映射**，只声明 7 个认证与配额模型）
- **模型上游**：DeepSeek Flash（Responses API，密钥 `DEEPSEEK_MODEL`，默认模型名 `deepseek-flash`）

## 项目结构

```
.
├── apps/
│   ├── web/          # Next.js 应用（命理工作区 /destiny、档案库 /history、个人中心 /profile、后台 /admin/users、认证）
│   └── worker/       # BullMQ Worker（奇门分块分析 + RefreshToken 清理维护队列）
├── packages/
│   ├── shared/       # 命理算法、模型客户端、SSE 流契约、配额类型
│   ├── db/           # Prisma schema（7 模型部分映射）、migrations 与配额账本
│   ├── queue/        # BullMQ 奇门队列定义
│   ├── redis/        # Redis 连接、限流、心跳与奇门分析存储
│   ├── logger/       # 日志封装
│   └── config-*/     # 共享工程配置
├── infra/
│   └── docker/       # 本地 docker-compose（PostgreSQL + Redis）
└── tooling/
    └── scripts/      # 启动、端口探活、奇门自检与 QA 脚本
```

## 快速开始

### 前置依赖

- Node.js 22.x LTS（注意：若本机通过 `n` 等多版本工具切换了默认 Node 版本，请确保终端 `node -v` ≥ 22）
- pnpm 10.x
- Docker Desktop（可选，推荐用于本地 Postgres 和 Redis）

### 启动步骤

```bash
pnpm install
pnpm infra:up          # 启动本地 PostgreSQL + Redis（docker compose 只含这两个服务）
# 配置 apps/web/.env.local（见下方环境变量）
pnpm db:generate       # 生成 Prisma Client
# 首次部署空库用 pnpm --filter @repo/db migrate:deploy 执行全部既有迁移；
# 后续增量迁移请手写 SQL 到 migrations/<时间戳>_<名称>/migration.sql 后用 migrate:deploy 执行。
# ⚠️ 禁止执行 pnpm db:migrate（prisma migrate dev），部分映射模式下会报 drift！
pnpm db:seed
pnpm dev               # 启动 Web（默认 3030，冲突自动避让）与 Worker
```

## 环境变量（`apps/web/.env.local`）

- `DATABASE_URL`：PostgreSQL 连接串
- `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD`：Redis 连接配置
- `AUTH_SECRET`：JWT 签名密钥（至少 32 字节强随机字符串）
- `DEEPSEEK_MODEL`：DeepSeek API Key（承载密钥）
- `DEEPSEEK_DESTINY_MODEL`（可选）：模型名覆盖，默认 `deepseek-flash`
- `DEEPSEEK_BASE_URL`（可选）：网关地址，默认 `https://api.deepseek.com`
- `DEEPSEEK_MODEL`：DeepSeek API Key（代码中该环境变量名承载 DeepSeek 密钥）
- `BILLING_RECONCILE_SECRET`：受保护配额对账接口 `/api/internal/billing/reconcile` 的 Bearer 密钥
- OAuth 登录、邮件找回密码等可选配置参照 `apps/web/.env.example`

## 常用命令

```bash
pnpm dev              # 启动 Web + Worker（端口自动避让、不杀已有进程）
pnpm dev:web          # 仅启动 Web
pnpm dev:worker       # 仅启动 BullMQ Worker
pnpm qimen:check      # 奇门链路本地自检
pnpm infra:up         # 启动本地 Redis 与 PostgreSQL
pnpm build            # 构建 Web（Next.js）与 Worker
pnpm typecheck        # 全包类型检查
pnpm test             # 运行单元测试
```

## 生产部署

腾讯云 Docker 部署流程见 `DEPLOYMENT.md` 与 `.claude/skills/deploy-prod/SKILL.md`；生产迁移只使用 `prisma migrate deploy`。
