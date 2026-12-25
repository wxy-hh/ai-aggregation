---
inclusion: always
---

# 技术栈

## 运行时与工程

- Node.js 22.x LTS、pnpm 10.x、Turborepo 2.x（pnpm workspace monorepo）
- TypeScript 5.6+、ESLint 9、Prettier、Vitest、Playwright

## 应用与框架

- 前端：Next.js 15.x + React 19.x，App Router
- 后端：Next.js Route Handlers + BullMQ Worker
- 任务队列：BullMQ 5.x + Redis 7.x
- 数据库：PostgreSQL 16.x + Prisma 6.x
- 对象存储：MinIO（本地）/ 托管对象存储（生产）

## AI 提供方

- 对话：讯飞星火 Spark、火山引擎豆包 Doubao、DeepSeek
- 图像：Agnes
- 视频：智谱 CogVideoX
- 跨提供方调用统一走 `packages/providers` 适配层，不在业务代码里直接接厂商 SDK。

## 部署

- Web：Vercel
- Worker：Railway / Render
- 实时语音网关：Cloudflare Workers
- 生产环境使用托管 Redis 与托管 PostgreSQL，不依赖本机服务。

完整命令与环境变量见根目录 `README.md`、`DEPLOYMENT.md`。
