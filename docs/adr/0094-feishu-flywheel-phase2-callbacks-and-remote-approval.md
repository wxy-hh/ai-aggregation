# ADR-0094: 飞书高频闭环（Phase 2A）卡片回调底座、外部工具开放与远程审批协议

- **状态**：已采纳（2026-12-17）
- **来源**：针对 `docs/prd/06-prd-feishu-flywheel-closed-loop.md` 场景 5 与 Phase 2 推进边界的需求对齐共识
- **范围**：`packages/shared`（卡片回调 2.0 响应/载荷契约、审批五态卡片模板、文本兜底路由）、`packages/db`（`ChannelSessionAnchor` 审批态语义扩展、待审批用户轮次原子记录与 CAS 状态迁移）、`apps/web`（扫码一键注册增量 `card.action.trigger` 回调、内网流式执行开放外部 Webhook/MCP 工具并透传审批暂停/恢复、`/channels` 远程审批指引与移动端拖拽头部防触控穿透）、`apps/worker`（`WSClient` 接收 `card.action.trigger`、同步 3 秒内响应 + 异步执行、文字回复兜底与分布式防重）
- **关联与取代关系**：
  - **严格沿用（不推翻）**：**ADR-0012**（低余额不降级无检索裸聊）、**ADR-0016**（Agent 默认底座 `deepseek-flash`）、**ADR-0041**（受控写操作与 HMAC 一次性审批凭证）、**ADR-0064**（个人远程 MCP 治理边界与完整参数展示）、**ADR-0082**（单步写操作 `Fast Finish` 终态零模型直出）、**ADR-0088**（飞书群机器人推送收件人正文渲染与 20 KB 硬校验）、**ADR-0092**（飞书文本载体只读/发前安全 boundary）、**ADR-0093**（独立 `ChannelConversation`、`OwnerOnlyGroupGuard`、生图上限 `≤ 3` 与视觉理解预处理边界）。
  - **修订 ADR-0093 决策 5**：Phase 1 因未接入飞书卡片回调而整体屏蔽外部 Webhook/MCP 工具；Phase 2A 正式开启 `card.action.trigger` 长连接回调，同步放开用户在 `/tools` 配置并启用的自定义 Webhook 与远程 MCP 工具挂载（仍受 `excludeExternalTools: true` 显式调试开关与每用户既有白名单/审批策略约束）。

---

## 决策详情 (Decisions)

### 1. 卡片回调承载模式：长连接接收 + 3 秒内同步回卡 + 异步执行原位刷新
- **选择**：沿用 `apps/worker` 内多用户 `WSClient` 长连接，在 `lark.EventDispatcher` 注册 `'card.action.trigger'`；扫码一键注册在 `addons.callbacks.items` 增量申请 `'card.action.trigger'`。
- **响应策略**：长连接回调必须在 3 秒内同步返回 `{ toast, card: { type: 'raw', data } }`（Interactive Card JSON 2.0）；拒绝动作（零模型、零额度）在同步期内完成 CAS 落库并直接返回灰卡；批准动作先 CAS 迁移为 `approval_executing` 并同步返回蓝色「正在执行」卡，实际内网请求 `/api/internal/feishu/execute` 异步运行并在完成后通过 `patchCard` 原位更新为绿/红卡或图文交付卡。
- **理由**：免去公网 Webhook URL、加密解密验签和 NAT 穿透依赖，符合用户一键扫码零配置心智，且规避了飞书 3 秒回调超时报错。

### 2. 审批凭证存储边界：Token 绝不上卡，终态立即擦除
- **选择**：`approval.token`（HMAC-SHA256 签名凭证）与完整调用上下文仅保存在服务端 `ChannelSessionAnchor.payloadMeta` 中；下发给飞书卡片按钮 `behaviors[].value` 的载荷严格限制为 `{ v: 1, kind: 'approval', decision: 'approve' | 'reject', callId }`，严禁将 `token` 或密钥放进前端/飞书卡片 JSON。
- **擦除机制**：当审批流进入终态（`approval_executed`、`approval_rejected`、`approval_expired` 或多步图文交付）时，数据库锚点写入必须同步擦除 `payloadMeta.approval.token`（置空/移除），仅保留非敏感审计展示字段。
- **完整参数合规（ADR-0064 §3）**：待审批卡完整展示模型拟发送的参数 JSON（> 600 字放入折叠面板仍保持完整），若包含完整参数后的卡片超出飞书 26 KB 安全字节上限，直接拒绝发起审批并提示用户精简请求，**严禁静默截断参数后允许批准**。

### 3. 双通道收敛与并发防重：原生回调 + 文字兜底共享同一状态机
- **选择**：考虑到 Phase 1 已扫码绑定的存量自建应用尚未重授权 `card.action.trigger`，本期提供双通道收敛至 `apps/worker/src/feishu/approval-service.ts`：
  1. **主通道**：飞书原生 `card.action.trigger` 卡片按钮（`✅ 批准执行` / `拒绝`）；
  2. **兜底通道**：用户引用待审批卡片直接回复「批准 / 确认 / 同意」或「拒绝 / 取消」，由路由器识别为 `approval_text_decision`。
- **安全与幂等三道门禁**：
  - 强属主校验：仅 `binding.externalUserId` 本人可操作；
  - 分布式防重锁：Redis `SET feishu:approval:lock:<bindingId>:<externalMessageId> 1 EX 60 NX`（无 Redis 退化进程内内存锁），阻止双击或连点穿透；
  - DB 条件 CAS：`transitionUserChannelSessionAnchor` 基于 `anchorType IN expectedAnchorTypes` 做条件 `updateMany`，原子确保同一审批最多触发一次执行。

### 4. 恢复执行与可重试故障回退：严格沿用 ADR-0041 / 0082 / 0088
- **选择**：
  - `apps/web` 内网接口 `/api/internal/feishu/execute` 放开外部工具挂载（默认 `excludeExternalTools: false`），基于 `ChannelConversation` 最近历史自动构造 `feishuPushSource` 以满足 ADR-0088 群推送安全校验。
  - 审批恢复沿用 `admitAgentRequest`（验签 + 参数哈希 + 过期与 MCP 快照指纹校验）→ `QuotaSession.reserve` → `consumeApprovalToken`（先预留后消耗，避免余额不足误烧凭证，严格沿用 ADR-0041 §4）。
  - 单步写操作不产出额外 LLM 正文时，按 ADR-0082 `Fast Finish` 规则由 `execute-service.ts` 基于真实 `tool_result` 生成确定性中文回执（`approvalExecution.fastFinish: true`），避免空文本误判为 `EXECUTION_FAILED`。
  - 异步执行若遇到可重试错误（HTTP `402` 余额不足、`429` 并发满、`503` 服务不可用或 `APPROVAL_STORE_UNAVAILABLE`）且仍在 10 分钟有效期内，将锚点退回 `approval_pending`（保留可用按钮与恢复凭证）并在卡片顶部展示具体中文原因；若为不可恢复失效码（重放、过期、工具停用/变更），迁至 `approval_expired` 并擦除凭证。

### 5. 零表迁移约束与 Phase 2B 扩展预留
- **选择**：本期不新增任何 Prisma 数据表或做 Schema 迁移，复用 `ChannelSessionAnchor`（`anchorType` 新增 `approval_pending | approval_executing | approval_executed | approval_rejected | approval_expired`）、`ChannelConversation` 与 `ChannelMessage`。
- **Phase 2B 蓝图预留（本期暂不实现，待 2A 验收后推进）**：
  - 场景 4（订阅式定时简报）：后续拟采用飞书自然语言订阅 + `/channels` 轻量列表（单用户上限 5 条、最小周期每天 1 次、连续失败 3 次自动暂停）；
  - `card.action.trigger` 按钮 `value` 从 Day 1 即携带 `{ v: 1, kind: 'approval', ... }` 判别键，为 Phase 2B 定时简报卡片「有帮助 / 噪音 / 暂停订阅」按钮预留正交分发扩展点，互不耦合。
