---
inclusion: always
---

# 项目结构

## 目录布局

```
apps/
├── web/          # Next.js 应用（UI、工作台、对话）
└── worker/       # 异步任务执行器（BullMQ 索引与调度）
packages/
├── shared/       # 共享 types、错误码、schema
├── providers/    # 模型提供方适配层
├── db/           # Prisma schema、migrations
├── queue/        # 队列定义
├── storage/      # 对象存储封装
├── logger/       # 日志封装
└── config-*/     # 共享工程配置
infra/            # docker-compose 与云基础设施
tooling/scripts/  # 常用脚本
docs/             # 领域文档、ADR、PRD
```

## 代码约定

- 页面放在 `app/<功能>/page.tsx`；复杂子组件放 `app/<功能>/_components/`；复用组件放 `components/<功能分类>/`。
- 状态管理用 Zustand + `useShallow`；Store 用直接路径导入（如 `@/stores/auth-store`），不走 barrel。
- 导入一律用直接路径，避免 barrel 文件；路径别名 `@/` 指向 `apps/web/src/`。
- 跨 app 共享代码必须经 `packages/`，禁止 apps 之间直接引用。
- 独立异步操作用 `Promise.all()` 并发；重量级组件用 `next/dynamic`；请求级去重用 `React.cache()`。
- 所有代码注释、UI 文案、提示与错误消息使用中文；仅技术术语和 API 调用保留英文。

## AI 配置目录

- `.kiro/steering/`：项目级持久上下文，由 `.claude/rules/` 迁移并适配。
- `.kiro/skills/`：Agent Skills，与 `.claude/skills/` 内容一致（同属开放 Agent Skills 标准）。
- `.claude/`：Claude Code 配置，仍是部分工作流的单一事实源；两边规则冲突时以根目录 `CLAUDE.md` 与 `DESIGN.md` 为准。

更完整的 Agent 行为规则见根目录 `CLAUDE.md`。
