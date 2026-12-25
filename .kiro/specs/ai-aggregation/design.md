# AI 聚合平台 — 设计文档

## 架构概览

```
apps/web (Next.js 15)
  ├── app/<功能>/page.tsx          页面入口
  ├── app/<功能>/_components/      页面私有组件
  ├── app/api/<功能>/route.ts      Route Handlers
  └── components/<分类>/           复用组件
        │
        ├── packages/providers     模型提供方适配层
        ├── packages/shared        types / 错误码 / schema
        ├── packages/db            Prisma schema / migrations
        ├── packages/queue         队列定义
        └── packages/storage       对象存储封装
                │
        apps/worker (BullMQ)  ←  Redis
                │
        PostgreSQL / 对象存储
```

## 关键设计决策

### 统一 Provider 适配层

所有模型调用经过 `packages/providers`，屏蔽厂商差异。业务层只依赖统一的输入/输出契约，新增提供方只需实现适配器并注册。

**理由**：对话、图像、视频、语音的厂商 API 形态差异大，若散落在页面代码中，扩展成本会线性增长。

### Artifact 接力机制

来源内容以单引用形式传递到目标页，只预填不自动发送。目标页保留来源摘要及查看/替换/移除操作。

**理由**：跨模态接力是产品核心，但自动触发会带来失控的费用和不可预期的输出；用户最终确认是设计红线。

### Web 与 Worker 解耦

耗时任务（索引、视频生成、实时语音转写）通过队列交给 Worker，Web 层只负责发起与状态查询。

**理由**：Next.js Route Handler 有执行时长限制，长任务必须异步化。

### 配置单一事实源

`.claude/` 与 `.kiro/` 并存，规则内容保持一致；根目录 `CLAUDE.md` 是 Agent 行为的单一事实源，`DESIGN.md` 是视觉与交互的唯一标准。

**理由**：同一套项目规则要能被不同编码助手读取，避免规则分叉。

## 非目标

- 不做节点画布或连线编排的工作流引擎。
- 不做永久素材管理系统，首版只保留单引用和短链路。
- 不用不透明的自动路由替用户选择命理方法。
