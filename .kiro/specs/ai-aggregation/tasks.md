# AI 聚合平台 — 任务清单

## 已完成

- [x] 1. 搭建 pnpm workspace + Turborepo monorepo 骨架
- [x] 2. 建立 Next.js 15 Web 应用与 Route Handlers
- [x] 3. 实现 `packages/providers` 多模型适配层（星火 / 豆包 / DeepSeek / Agnes / CogVideoX）
- [x] 4. 接入 PostgreSQL + Prisma，建立数据层
- [x] 5. 接入 Redis + BullMQ Worker，异步任务解耦
- [x] 6. 实现对话、图像、视频、语音与命理模块
- [x] 7. 实现 Artifact 跨模态接力（来源可见 + 用户确认）
- [x] 8. 建立移动端适配规范与 `DESIGN.md` 视觉标准
- [x] 9. 建立 QA 工作流与 ADR 决策记录
- [x] 10. 从 `.claude/rules` 迁移并适配 `.kiro/steering`

## 待办

- [ ] 11. 为 Provider 适配层补充契约测试与失败重试策略
- [ ] 12. 完善任务状态查询与前端进度展示
- [ ] 13. 补充视频生成链路的端到端测试
- [ ] 14. 按 `DESIGN.md` 复核剩余页面的移动端热区与安全区
