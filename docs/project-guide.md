# 项目参考手册（Project Guide）

> 本文档是命理工作台的**参考资料**，由 Agent 按需阅读，不常驻上下文。
> 行为规则（语言/注释/导入/UI/QA 流程红线）见根目录 `CLAUDE.md`（`AGENTS.md` 是其符号链接，单一事实源）。
> 2026-10-09 由 CLAUDE.md 与 AGENTS.md 合并瘦身产出，分化点已按代码现状核对。

---

## 快速开始

### 前置依赖

- **Node.js**：22.x
- **pnpm**：10.x
- **Docker**：本地 PostgreSQL / Redis / MinIO（可选，但推荐）

### 启动步骤

```bash
pnpm i                # 安装依赖
pnpm infra:up         # 启动本地基础设施（Redis / Postgres）
# 配置环境变量：apps/web/.env.local
pnpm db:generate && pnpm --filter @repo/db migrate:deploy && pnpm db:seed（⚠️ 禁用 pnpm db:migrate）
pnpm dev              # 启动开发环境
```

---

## 常用命令

```bash
pnpm dev           # 智能启动（自动加载共享环境、确保 Redis 可用、端口冲突自动漂移，不杀已有进程）
pnpm dev:docker    # 使用 Docker 基础设施启动 Web + Worker
pnpm dev:web       # 仅启动 Web（Next.js，首选端口 3030，被占时自动漂移并同步回调配置）
pnpm dev:worker    # 仅启动 BullMQ Worker

pnpm infra:up      # 启动 Redis / Postgres（Docker）
pnpm infra:down    # 停止基础设施
pnpm infra:logs    # 查看基础设施日志

pnpm qimen:check   # 奇门链路本地自检

pnpm build         # 构建所有包
pnpm lint          # 代码检查（turbo lint）
pnpm format        # 代码格式化（turbo format）
pnpm typecheck     # 类型检查（turbo typecheck）

pnpm test          # 运行测试（turbo test）
pnpm test:e2e      # 运行 E2E 测试

pnpm db:generate   # 生成 Prisma Client
pnpm db:migrate:deploy # 执行数据库迁移（prisma migrate deploy；严禁使用 pnpm db:migrate / migrate dev）
pnpm db:seed       # 填充初始数据

pnpm clean         # 清理构建产物 + node_modules
```

### `pnpm dev` 启动流程

`pnpm dev` 实际执行 `tooling/scripts/dev.mjs`，自动完成：

1. 从 `apps/web/.env.local` 和 `apps/worker/.env.local` 加载共享环境变量
2. 检测 Redis 是否可用（未运行时依次尝试本地 `redis-server` → Docker Redis；退出时仅清理本次自己拉起的临时 Redis）
3. 决议 Web 端口：默认 `3030` 起向后最多探测 30 个端口，被占用自动漂移（可用 `PORT`/`WEB_PORT` 指定起点）；**不杀任何已有进程**（如需清理其他实例请自行在对应终端 Ctrl+C）
4. 启动 `turbo dev` 运行 `@repo/web` 和 `@repo/worker`（纯命理产品只含这两个服务）

---

## Monorepo 目录结构

```text
ai-aggregation/
├── apps/
│   ├── web/                  # Next.js 15 命理主应用（UI + API Routes）
│   └── worker/               # BullMQ Worker（奇门队列与 RefreshToken 维护队列）
├── packages/
│   ├── shared/               # 命理排盘、模型客户端、SSE 流契约、配额类型
│   ├── db/                   # Prisma Schema（7 模型部分映射）与配额账本
│   ├── queue/                # BullMQ 奇门队列定义
│   ├── redis/                # Redis 连接、限流与奇门运行态存储
│   ├── logger/               # 结构化日志工具
│   ├── config-typescript/    # 共享 TypeScript 配置
│   └── config-eslint/        # 共享 ESLint 配置
├── infra/
│   └── docker/               # 本地开发 docker-compose（PostgreSQL + Redis）
├── tooling/
│   └── scripts/              # 初始化、端口决议与 QA 脚本
└── docs/                     # 命理、认证、配额与 QA 技术文档
```

## Web 应用结构（`apps/web/src/`）

### 页面路由（`app/`）

| 路径 | 功能 |
| --- | --- |
| `app/page.tsx` | 根路径（重定向 `/destiny`） |
| `app/destiny/page.tsx` | 命理工作区（八字含合盘、紫微、奇门、星座四学科与命理顾问） |
| `app/history/page.tsx` | 命理档案库（本地 IndexedDB 命理档案） |
| `app/profile/page.tsx` | 个人中心（资料与配额用量） |
| `app/admin/users/page.tsx` | 系统用户管理（仅管理员） |
| `app/login/page.tsx` 等 | 登录、注册、找回密码与 OAuth |

### API 路由（`app/api/`）

仅保留 `api/destiny/*`（含奇门 `analyze` 鉴权归属校验与命理顾问 `copilot`）、`api/auth/*`、`api/profile/*`、`api/admin/users/*` 与 `api/internal/billing/reconcile`。

### 状态管理（`stores/`，Zustand 直接路径导入）

- `destiny-workspace-store.ts`：四学科工作区具名状态迁移（遵循 ADR-0052 / ADR-0006）
- `history-store.ts`：本地命理档案（Dexie 持久化，不发服务端请求）
- `auth-store.ts` / `settings-store.ts` / `ziwei-theme-store.ts` / `astrology-night-theme-store.ts`：认证、主题与模块偏好

## 技术栈

- **前端**：Next.js 15 + React 19 + TypeScript 5.6 + Tailwind CSS + Zustand + Dexie（IndexedDB）+ Three.js / `@react-three/*`（星座 3D 星盘）+ `iztro`（紫微）
- **排盘与模型**：`lunar-javascript` / `tyme4ts` / `qimen-dunjia` + `@repo/shared` 的 `destiny-model-client`（DeepSeek Responses API，`deepseek-flash`）
- **后端**：Next.js Route Handlers + BullMQ（奇门队列）+ PostgreSQL 16 / Prisma 6 + Redis 7

## 环境变量

关键配置在 `apps/web/.env.local`：

- `DATABASE_URL`：PostgreSQL 连接串
- `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD`：Redis 连接
- `AUTH_SECRET`：JWT 签名密钥
- `DEEPSEEK_MODEL`（必填）：DeepSeek 密钥（变量名承载密钥）
- `DEEPSEEK_DESTINY_MODEL`（可选）：默认 `deepseek-flash`
- `DEEPSEEK_BASE_URL`（可选）：默认 `https://api.deepseek.com`
- `DEEPSEEK_MODEL`：DeepSeek API Key（代码变量名原样如此）
- `BILLING_RECONCILE_SECRET`：配额对账接口密钥
- 邮件（阿里云 DirectMail）、QQ/微信 OAuth 等可选认证变量沿用 `.env.example` 说明

## 服务与职责说明

- **Web（`apps/web`）**：命理工作区 UI、`api/destiny/*` BFF 与 SSE 流式报告/顾问输出、认证与配额账本接口。
- **Worker（`apps/worker`）**：消费 `qimen-base` 与 `qimen-section` BullMQ 队列生成奇门解读分块（遵循 ADR-0049 一元配额生命周期），并执行 `maintenance` 定时清理过期 RefreshToken。

## 数据库迁移纪律（ADR-0060）

本仓库 `schema.prisma` 只映射认证与配额所需的 7 个模型，数据库中非命理旧表与旧列不删除。
- **禁止执行 `pnpm db:migrate`（`prisma migrate dev`）**；
- 增量变更手写 SQL 到 `packages/db/prisma/migrations/<YYYYMMDDHHMMSS>_<名称>/migration.sql`，用 `pnpm --filter @repo/db migrate:deploy` 应用。

## 基础设施（本地开发）

```bash
# 启动 PostgreSQL + Redis
pnpm infra:up
```

---

## 常见问题与排查

### 1) `pnpm dev` 启动后页面请求报 500

- 检查 `apps/web/.env.local` 是否配置完整
- 检查数据库与 Redis 是否可用（本地 docker 或云端）

### 2) 队列任务不消费/一直卡住

- 确认 Redis 连接信息正确
- 确认 Worker 是否已启动（如果你的任务由 Worker 处理）

### 3) 数据库迁移失败

- 确认 `DATABASE_URL` 指向可写数据库
- 若本地使用 docker，确认容器已启动且端口未被占用

### 4) 提示 Prisma migrate drift
- 本分支为 schema 部分映射，切勿运行 `pnpm db:migrate`（`migrate dev`）；只用手写 migration SQL + `migrate:deploy`

---

## 约定与命名

- `apps/web/src/app/api/**`：对外 API 入口（BFF）
- `packages/shared/src/destiny-model-client.ts`：命理模型客户端（DeepSeek Flash）
- `packages/shared/**`：跨 app 共享类型/Schema/常量

---

## 移动端设计细则（完整版）

`AGENTS.md` 只保留移动端红线摘要，以下为完整细则（新增/修改移动端相关 UI 前必读）：

- **默认按移动端优先设计**：新增页面和组件时，先完成手机端布局，再逐步增强到平板和桌面端
- **优先保证核心链路单手可操作**：对话发送、模型切换、图片生成、语音录制、历史查看等高频操作必须放在拇指易触达区域
- **底部区域优先级高于侧边栏**：移动端优先使用底部导航、底部抽屉、底部操作栏，不要直接复用桌面端侧边栏交互
- **控制首屏信息密度**：移动端首屏只保留当前任务最关键的输入、结果和操作，弱化说明性内容，避免堆叠过多卡片
- **表单和配置面板分层展示**：图像/视频参数、语音设置、模型配置等复杂选项优先放入抽屉、弹层或分步区域，避免页面一次性展开过多控件
- **长内容场景必须考虑稳定滚动体验**：聊天消息流、历史记录、生成结果列表要避免嵌套滚动，输入框、操作栏和关键状态要在移动端保持稳定
- **安全区适配必须完整**：底部输入框、录音按钮、悬浮操作按钮、弹层操作区要兼容 iPhone 安全区，避免被系统手势区域遮挡
- **点击热区必须足够大**：按钮、分段控制器、列表操作项的可点击区域建议不小于 `44x44`，避免仅图标可点
- **文案必须短且可换行**：移动端按钮、标签、状态提示优先使用短中文；遇到长文案时必须允许换行或截断，不能挤压布局
- **反馈必须即时可见**：提交、上传、生成中、转写中、失败重试等状态在移动端必须有明确反馈，避免用户误以为点击无效
- **媒体内容优先自适应容器**：图片、视频、音频播放器在移动端要保持稳定比例和边界，不允许超出屏幕或导致横向滚动
- **历史和详情要分层进入**：移动端历史记录列表优先展示摘要，详情内容通过新页面、抽屉或全屏层进入，不要在列表页堆满完整内容
- **减少悬停依赖**：移动端不能依赖 hover 提示暴露关键信息，必要说明要通过常驻文案、点击展开或显式图标说明提供
- **空状态和异常状态要可操作**：无记录、生成失败、网络错误、权限拒绝等场景必须直接提供下一步操作，不要只展示说明文字
- **响应式实现要贴近项目栈**：优先使用 Tailwind 断点、`min-h`/`max-h`、`overflow`、`sticky`、`safe-area` 等方式解决布局问题，避免为移动端单独复制一套页面
- **改动前先检查真实移动端影响范围**：涉及 `AppLayout`、底部输入区、消息列表、历史列表、媒体预览、弹层抽屉的修改时，必须同时评估窄屏表现
- **移动端 UI 文本与提示保持中文一致**：包括按钮文案、占位符、空状态、报错提示、权限说明、上传状态等，不能出现中英文混杂的用户可见文本

---

## CodeGraph 代码图谱

本项目使用 [CodeGraph](https://github.com/colbymchenry/codegraph) 构建代码知识图谱：

- **文件监听自动同步**：CodeGraph MCP 服务器使用原生 OS 文件事件（FSEvents）监听文件变更，2 秒防抖后自动增量更新索引；启动时自动 catch-up 离线期间的变更
- **防抖窗口提示**：编辑后 2 秒内查询时，待同步文件会在 CodeGraph 响应中显示 ⚠️ 横幅，此时应直接 Read 取实时内容
- **不提交到 Git**：`.codegraph/` 已通过 `.gitignore` 排除

---

## 文件创建注意事项

在某些宿主中，`fsWrite` 类工具创建大文件（>500 行）或中文文件名时可能出现 `aborted` 错误（工具传输限制，非权限问题）。应对方式：

- 大文件优先使用 `cat` heredoc 分批写入：`cat > file.md << 'EOF' ... EOF` / `cat >> file.md << 'EOF' ... EOF`
- 文件名使用英文，避免中文字符
- 写入后用 `wc -l` 或 `head` 验证内容完整性
