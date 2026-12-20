# ADR-0095: 飞书高频闭环（Phase 2B）订阅式定时简报、结构化调度与反馈收敛

- **状态**：已采纳（2026-12-17）
- **来源**：针对 `docs/prd/06-prd-feishu-flywheel-closed-loop.md` 场景 4 与用户对齐的克制边界
- **范围**：`packages/shared`（结构化排期模型与东八区排期计算、防误触发自然语言订阅命令解析、简报三按钮反馈/自动暂停卡片与兜底路由）、`packages/db`（`ChannelSubscription` 持久化模型与迁移、5 条限额守卫、多实例 CAS 到期抢占、3 次失败自动暂停与近期知识库/工作台上下文聚合）、`apps/web`（统一 `briefing-runner` 投递与 Phase 2A 审批联动、`/api/internal/feishu/run-briefing`、用户态订阅 REST API 与 `/channels` 轻量管理面板）、`apps/worker`（`channel-briefing` BullMQ 周期巡检 Worker、自然语言管理与 `card.action.trigger` 反馈回调收敛）
- **关联与沿用**：
  - **严格沿用**：**ADR-0012**（低余额不静默降级裸聊）、**ADR-0041 / 0094**（外部写操作走飞书远程审批闭环）、**ADR-0088**（群机器人推送正文契约）、**ADR-0093**（独立 `ChannelConversation`、生图上限 `≤ 3`、`OwnerOnlyGroupGuard`）。

---

## 决策详情 (Decisions)

### 1. 结构化周期模型代替自由 Cron，硬锁最小周期每天 1 次
- **选择**：`ChannelSubscription` 存储结构化 `(frequency: 'daily' | 'weekdays' | 'weekly', dayOfWeek: 0..6 | null, hour: 0..23, minute: 0..59, timezone: 'Asia/Shanghai')` 与单调推进的 `nextRunAt`，不暴露原始 5 段 Cron 表达式。
- **理由**：天然锁死「最小周期每天 1 次」，从数据结构层彻底杜绝分钟级/小时级高频轰炸；配合自然语言解析可对「每小时 / 每 N 分钟」直接给出清晰中文拦截理由，且无需引入额外 Cron 解析库。

### 2. Postgres `nextRunAt` 作为唯一调度事实源，Worker 每分钟巡检 CAS 抢占
- **选择**：`apps/worker` 启动单个独立 `channel-briefing` BullMQ 重复调度（`* * * * *`，`Asia/Shanghai`），每分钟扫描 `status = 'active' AND nextRunAt <= now` 的记录，通过 `updateMany({ where: { id, status: 'active', nextRunAt: prev }, data: { nextRunAt: next } })` 原子更新下一次触发时间后再投递至 Web 内网 `/api/internal/feishu/run-briefing`。
- **理由**：避免为每条用户订阅在 Redis 维护同步的 `JobScheduler` 造成双写漂移与清理遗漏；在多实例/重启场景下条件 CAS 确保同一调度周期最多执行 1 次；单用户切换状态/改周期/删除只需改写数据库，无需跨进程注销 Redis 定时器。

### 3. 单一事实源简报执行器：上下文自动注入 + 远程审批平滑联动
- **选择**：抽离 `apps/web/src/app/api/channels/_lib/briefing-runner.ts` 同时服务 Worker 定时触发与 Web `/channels`「立即试跑」。执行前自动查询用户近期（`weekly` 近 7 天，`daily`/`weekdays` 近 24 小时）入库文档与渠道会话产物标题拼接提示词，调用 `startFeishuInternalExecute`（开放外部工具、复用完整 `QuotaSession` 与并发保护）。
- **审批联动**：若简报任务触发了外部写操作（`approval_required`），直接下发 Phase 2A 待审批卡并落库 `approval_pending` 锚点，由用户手机点击「批准执行」收尾；若正常完成则下发自带 `👍 有帮助 / 👎 噪音 / ⏸️ 暂停订阅` 的简报卡并落库 `briefing_delivered` 锚点。

### 4. 克制上限与主动防打扰机制
- **选择**：
  - 单用户有效订阅上限严格限制为 **5 条**（事务内计数校验）；
  - 连续执行失败（含额度不足、渠道断连、模型超时）达 **3 次** 时自动置为 `paused` 并尝试发送橙色告警卡告知原因，需用户手动恢复；
  - 简报卡按钮回调（`kind: 'briefing'`）与引用简报卡回复文字兜底（有帮助 / 噪音 / 暂停订阅）共享 CAS 状态迁移 `briefing_delivered → briefing_feedback_done`，防止重复刷计数。
