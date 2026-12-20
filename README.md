# AI 聚合网站 Monorepo

基于 pnpm workspace + Turborepo 的 AI 聚合平台，包含 Web 前端、API 服务和异步 Worker。

## 技术栈

- **运行时**: Node.js 22.x LTS
- **包管理**: pnpm 10.x
- **构建编排**: Turborepo 2.x
- **前端**: Next.js 15.x + React 19.x + TypeScript 5.6+
- **后端**: Next.js Route Handlers + BullMQ Worker
- **任务队列**: BullMQ 5.x + Redis 7.x
- **数据库**: PostgreSQL 16.x + Prisma 6.x
- **AI 提供方**: 讯飞星火 Spark / 火山引擎豆包 Doubao / 深度求索 DeepSeek（对话）；Agnes（生图）；智谱 CogVideoX（视频）

## 项目结构

```
.
├── apps/
│   ├── web/          # Next.js 应用（UI、工作台、对话）
│   └── worker/       # 异步任务执行器（BullMQ 索引与调度）
├── packages/
│   ├── shared/       # 共享 types、错误码、schema
│   ├── providers/    # 模型提供方适配层
│   ├── db/           # Prisma schema、migrations
│   ├── redis/        # Redis 客户端与 Worker 心跳
│   ├── queue/        # 队列定义
│   ├── storage/      # 对象存储封装
│   ├── logger/       # 日志封装
│   ├── text/         # 分词与 Embedding 工具
│   └── config-*/     # 共享工程配置
├── infra/
│   ├── docker/       # 本地 docker-compose 与生产编排
│   └── worker-rtasr/ # 实时语音转写网关（Cloudflare Workers）
└── tooling/
    └── scripts/      # 常用脚本
```

## 快速开始

### 前置依赖

- Node.js 22.x LTS
- pnpm 10.x (`corepack enable`)
- Docker Desktop（可选，推荐）

### 方式 1: 使用 Docker（团队推荐）

```bash
# 一键初始化
bash tooling/scripts/init.sh

# 启动基础设施
pnpm infra:up

# 启动 Web + Worker 开发服务
pnpm dev:docker
```

### 方式 2: 不使用 Docker

```bash
# 安装依赖
bash tooling/scripts/init-no-docker.sh

# 配置数据库和 Redis（见下方说明）
# 编辑 apps/web/.env.local 和 apps/worker/.env

# 初始化数据库
pnpm db:generate
pnpm db:migrate

# 启动开发服务（会自动检查 Redis，并为 Web / Worker 注入共享环境）
pnpm dev
```

**无 Docker 环境配置**: 详见 [docs/SETUP_GUIDE.md](docs/SETUP_GUIDE.md)

推荐使用免费云服务：

- 数据库: [Supabase](https://supabase.com/) 或 [Neon](https://neon.tech/)
- Redis: [Upstash](https://upstash.com/)

## 配置环境变量

```bash
# 运行配置助手
bash tooling/scripts/setup-env.sh
```

详细步骤见 [docs/SETUP_GUIDE.md](docs/SETUP_GUIDE.md)；配置完成后执行 `pnpm db:generate && pnpm db:migrate && pnpm db:seed`，再 `pnpm dev`。

## 环境变量

关键配置项：

- `DATABASE_URL`: PostgreSQL 连接字符串
- `REDIS_HOST/PORT/PASSWORD`: Redis 连接信息
- `DEEPSEEK_API_KEY`: DeepSeek API Key（对话与 Agent 模型）
- `ARK_API_KEY`: 火山方舟豆包 API Key
- `XUNFEI_API_PASSWORD`: 讯飞星火 API Password（HTTP 鉴权）
- `ZHIPU_API_KEY`: 智谱 API Key（CogVideoX 视频生成）
- `AGNES_API_KEY`: Agnes API Key（图像生成服务）

## 常用命令

```bash
pnpm dev          # 智能启动开发服务（清理旧进程 + 共享环境注入）
pnpm dev:docker   # 使用 Docker 基础设施启动 Web + Worker
pnpm dev:web      # 仅启动 Web
pnpm dev:worker   # 仅启动 BullMQ Worker
pnpm dev:rtasr    # 仅启动实时语音网关
pnpm infra:up     # 启动 Redis / Postgres / MinIO
pnpm infra:down   # 停止基础设施
pnpm infra:logs   # 查看基础设施日志
pnpm build        # 构建所有应用
pnpm lint         # 代码检查
pnpm typecheck    # 类型检查
pnpm test         # 运行测试
pnpm test:e2e     # 运行 E2E 测试
```

## 文档

详细技术文档请参考 [docs/project-guide.md](docs/project-guide.md)

## 部署建议

**当前生产是腾讯云 Docker 自部署（https://www.chunfen.ink）**：日常发布按 [DEPLOYMENT.md](./DEPLOYMENT.md) §14 与 `.claude/skills/deploy-prod` 执行（推送 Gitee → 服务器拉代码 → 按需迁移 → 重建容器 → 验收）。DEPLOYMENT.md §3–§9 的 Vercel 方案是 2026-07-24 的验证记录，`apps/worker/DEPLOY.md` 的 Railway / Render 方案是历史参考；当前生产以 §14 的 Docker 编排为准。

- 本地个人开发：优先 `pnpm dev`，兼容本地 Redis、Homebrew Redis 和 Docker Redis
  - `pnpm dev` 会优先加载 `apps/web/.env.local` 作为共享环境
  - `pnpm dev` 会在启动前清理旧的 `turbo dev` / `worker` 进程，避免多套进程抢任务
  - 不建议并行手工执行多套 `pnpm dev:web` / `pnpm dev:worker`
- 团队协作：优先 `pnpm dev:docker`，保证 Redis / Postgres / MinIO 环境一致
- 生产环境：nginx + web + worker 同机容器编排（`infra/docker/docker-compose.prod.yml`）
  - 实时语音网关 → Cloudflare Workers（`infra/worker-rtasr`）
  - 不建议生产环境依赖某台机器上的本地 brew 服务
