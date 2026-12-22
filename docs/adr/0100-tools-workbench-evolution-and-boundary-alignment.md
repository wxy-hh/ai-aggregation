# ADR-0100: `/tools` 工作台演进架构底座与跨阶段既有 ADR 边界对齐

- **状态**：已采纳（2026-12-22）
- **来源**：针对 `docs/plans/2026-12-22-tools-workbench-optimization-roadmap.md` 的 `/grill-with-docs` 10 轮需求拷问共识
- **范围**：`T1`–`T10` 跨任务架构底座（Webhook 协议与试运行、指标口径修订、飞书双模分流、MCP 治理边界、无状态产物分发、对话 `@工具` 升维、官方连接器底座、静态 MCP 目录、能力包与定时订阅合流）

---

## 关联与取代关系

### 局部取代

1. **局部取代 `ADR-0080 §2`**（证据：`docs/adr/0080-tool-metrics-single-fetch-and-contract-extension.md#L43-L49`、`apps/web/src/app/api/agent-tools/_lib/tool-metrics.ts`、`apps/web/src/app/tools/_components/tool-card.tsx#L224-L229`）：
   - 将 `skipped`（单轮达 3 次调用上限）移出失败率分子与故障告警判据（日志抽屉仍诚实展示灰色「已跳过」）；
   - 卡片红警由「无条件展示最近一条历史非成功记录」收紧为「当前故障」（仅当 `lastFailureAt > lastSuccessAt` 时告警）；
   - 以向后兼容增量字段补充 `settledCalls`、`pendingCount`、`lastSuccessAt`、`lastFailureAt`；
   - **保留** `ADR-0080` 的单次取数契约（`?includeStats=1`）、共享聚合实现与「指标不可得 ≠ 零调用」诚实呈现纪律。
2. **局部取代 `ADR-0088`**（证据：`docs/adr/0088-feishu-push-recipient-body.md`、`apps/web/src/app/api/chat/_lib/agent/agent-runner.ts#L534-L625`、`apps/web/src/app/api/chat/_lib/agent/tools/user-webhook.ts#L35-L44`）：
   - 将飞书 Webhook 正文策略从「一律丢弃模型参数、强制从 `feishuPushSource` 生成摘要」修订为「受控双模分流」；
   - 仅当模型传入非空短文本（`<= 500` 字）且通过 `SENDER_SIDE_TERMS`、悬空配图语与非极简占位符守卫时，允许保留精准原话直接进入审批预览（依托 `ADR-0092` 预览与发前就地编辑把关）；
   - 正文留空、超过 500 字或命中内部词且存在 `feishuPushSource` 时，继续走 `generateFeishuDigest` 生成固定骨架；两者均不满足时硬阻止、不签发凭证；同时兼容 `T1` 引入的 `bodyTemplate` 载体。
   - **效果声明纪律**：短消息跳过额外一次非流式 `generateText` 往返带来的延迟改善，目前仅按**机制描述**记入共识，不写成已证实收益；实际耗时与误拦截率留待 `T3` 实现期以对照用例验证。

### 严格沿用（不推翻）

- **`ADR-0012` & `ADR-0073`**：`@工具` 升维触发 `AgentAdmission` 失败时显式拒绝，禁止经 `x-agent-fallback` 静默降级为普通纯文本对话。
- **`ADR-0014`**：`T9` 高频场景合流扩展既有 `CapabilityPack`，不另造平行概念。
- **`ADR-0034`、`ADR-0046` & `ADR-0078`**：Web 端 `Artifact` 仅存浏览器 IndexedDB，服务端不新建 `Artifact` 持久化表；分发路由采用无状态提交并校验目标资源归属。
- **`ADR-0041` & `ADR-0092`**：审批预览与实际出站同源（`requiredKeyword` 不静默篡改正文）；弹窗确认即显式人审；定时任务触发外部写操作必经飞书远程审批。
- **`ADR-0064`**：MCP `readOnlyHint` 注解仅展示、不参与审批放行；全局启用上限保持 8 工具；不引入 Server 级或跨运行熔断；仅支持 Streamable HTTP 与静态鉴权头；旧版 HTTP+SSE 仅做错误识别提示；暂缓 OAuth 2.1。
- **`ADR-0095`**：`T10` 定时巡检合流扩展既有 `ChannelSubscription` 与 `channel-briefing` BullMQ 引擎，沿用结构化周期、单用户 5 条上限、3 连败自动暂停与飞书远程审批闭环。

---

## 背景

`docs/plans/2026-12-22-tools-workbench-optimization-roadmap.md` 规划了 `/tools` 工作台从 `T0` 到 `T10` 的三阶段演进。经对照代码库与既有 ADR 逐项核验，发现多处难以逆转且缺乏背景会令人意外的架构分叉点（无服务端 `Artifact` 表、飞书短消息与 `ADR-0088` 冲突、MCP 注解与健康态触及 `ADR-0064` 红线、`tenant_access_token` 无法直读个人私密飞书云文档、`T9`/`T10` 与 `CapabilityPack`/`ChannelSubscription` 重叠）。本 ADR 一次性记录 10 轮拷问形成的 9 项跨任务硬边界，避免后续分窗口开发各自假设而返工。

---

## 决策详情与取舍

### 1. `T1`：Webhook `bodyTemplate` 采用合法 JSON AST 模板，`requiredKeyword` 前置校验阻断
- **选择**：`bodyTemplate` 保存时必须通过 `JSON.parse` 校验为合法 JSON 对象；执行期递归遍历 AST，将字符串叶子中的 `{{param}}` 按类型安全替换（整串恰为 `"{{param}}"` 且值为 `number`/`boolean` 时保留原类型，否则经 `JSON.stringify` 转义），禁止裸拼字符串。配置 `requiredKeyword` 时，在本地出站前校验是否命中，未命中直接拦截并给出明确中文原因，同时在工具描述提示模型主动包含关键词。`bodyTemplate` 为空时兼容存量扁平发包与飞书双重序列化 `content` 解包。
- **代价**：不支持条件/循环模板语法；漏写关键词不会自动补齐，需补词重发。但从根源杜绝 JSON 注入，并严格守住 `ADR-0041` 预览与实发同源、不静默篡改内容。
- **否决备选**：`requiredKeyword` 自动拼接前缀（易破坏 Markdown 排版且属隐式改写）；仅做固定平台枚举 `providerPreset`（阻断 `T5` 嵌套 JSON cURL 导入与通用 Webhook 扩展）。

### 2. `T2`：Dry-Run 不落业务审计表 + 局部修订 `ADR-0080` 指标口径
- **选择**：`POST /api/agent-tools/dry-run` 沿用配置期测试纪律，不写 `WebhookToolCall`（`T2` 零 Migration、不污染业务指标），独立走 `agentToolsTest` 限流（10 次/分钟）与完整 SSRF/加签/业务错误守卫；支持未保存草稿，编辑已有工具传 `toolId` 时合并复用服务端密文凭证。同步按「局部取代 `ADR-0080 §2`」更新指标口径与卡片呈现。
- **代价**：Dry-Run 真实发出的外部消息不留历史日志（仅当次面板可见）；未保存草稿允许登录用户向公网 HTTPS 发 POST（由 SSRF + 10 次/分限流兜底）。
- **否决备选**：Dry-Run 写 `WebhookToolCall` 并加 `source` 字段隔离（增加 `T2` Migration 与全链路过滤负担，且健康工具触达上限仍误亮红标）；仅允许已保存工具 Dry-Run（破坏新建抽屉「眼见消息进群再保存」闭环）。

### 3. `T3`：飞书群机器人 Webhook 受控双模分流（局部取代 `ADR-0088`）
- **选择**：见「关联与取代关系 → 局部取代 2」。更新工具提示词引导模型在短通知/告警/精确待办时直填原话，在转发长报告或工作台产物时留空正文。
- **代价**：若模型在转发长报告时未留空而是自写一段不含内部词的短概述，系统会直接呈现进审批卡，需由用户在审批确认或就地编辑时把关。
- **否决备选**：注入虚拟枚举参数 `delivery_mode`（污染用户自定义参数 Schema 并与 `bodyTemplate` 耦合）；维持 `ADR-0088` 绝对不变（首轮精准短通知仍必败或被强改摘要）。

### 4. `T3`：MCP 治理严守 `ADR-0064` 双红线
- **选择**：展示 `readOnlyHint` / `destructiveHint` 徽章并标注「服务方声明」；「一键启用全部只读工具」仅批量加入白名单（`enabled = true`，严格受全局 8 工具上限约束，超限显式提示），绝不联动开启 `allowAutoExecute`。健康态聚合 `discoveryStatus` 与最近 `McpAuditRecord`，异常时在 `/tools` 卡片与 `/chat` `SessionToolsPanel` 诚实标红并提供一键重测与 `isActive` 开关，但 `decideMcpToolMount` 不做跨运行自动熔断。
- **代价**：批量启用只读工具后若需免审仍须逐个授权；离线服务须由用户手动关停 `isActive`。
- **否决备选**：二次确认弹窗后依据 `readOnlyHint` 批量放行 `allowAutoExecute`（把出站信任权交给不可信上游自述）；发现或调用失败即自动从 `mount.ts` 移除（上游短暂抖动导致工具静默消失）。

### 5. `T4`：无状态 `POST /api/artifacts/dispatch` 与 0 Token 确定性分发
- **选择**：不新建服务端 `Artifact` 表；路由采用无状态 `POST /api/artifacts/dispatch`，客户端提交 `{ artifactId, title, content, type, targetKind: 'webhook' | 'connector', targetId, overrides }`，服务端严格校验目标工具/连接器的用户归属、启用态、限流与载荷上限，并记目标审计。弹窗预览确认即等同显式人审，直接出站。文档类连接器（`T6` 语雀 / `T7` 飞书云文档）投递完整 Markdown；群机器人 Webhook 采用纯确定性规则（标题 + 章节/首段安全字节裁剪 + 发前可编辑）生成预览，超平台字节上限前硬拦截，坚守 0 LLM Token。
- **代价**：服务端无法凭 `artifactId` 反查产物原文；长报告发群需用户手动微调裁剪版或改存文档类连接器。
- **否决备选**：群机器人超长时调轻量模型提炼摘要（打破 0 Token 与确定性延迟定位并引入计费边界）；前置建设服务端 `Artifact` 持久化表（冲击 `ADR-0046`/`ADR-0078`，大幅膨胀 `T4` 范围）。

### 6. `T5`：`/chat` 普通单聊 `@工具` 懒加载与显式会话升维
- **选择**：普通单聊未敲 `@` 不预拉工具列表（保护 `ADR-0080` 限流余量）；首次键入 `@` 懒加载已全局启用的 Webhook / MCP / 官方连接器工具。选中 `@工具` 后显式将当前会话切换至 `agentModeEnabled = true` 并附加强调用意图提示（仅可恢复会话内临时关闭的工具，绝不绕过全局停用、MCP 白名单或审批策略）。准入失败时显式报错，禁止经 `x-agent-fallback` 静默降级普通对话。
- **代价**：会话切换为 Agent 后会保持开启直至用户手动关闭；不硬锁模型 `tool_choice`，复合指令仍可先检索后调用。
- **否决备选**：单轮临时升维发完切回（在审批暂停与追问微调时导致界面状态反复跳变）；仅限已开 Agent 模式使用 `@` 并硬锁 `tool_choice`（无法改善默认单聊工具发现率且破坏复合指令）。

### 7. `T6`–`T7`：确立 `OfficialConnector` 第三分区与飞书 `tenant_access_token` 协作授权边界
- **选择**：升级 `/tools` 为三分区（官方连接器 / Webhook / MCP）；`OfficialConnector` 底层统一采用 `UserConnector` 加密存储与元数据审计，默认只读免审、写入须审，独立于 MCP 8 工具白名单上限，直接挂载 `ArtifactDispatcher`。`T7` 飞书云文档复用 `UserChannelBinding` 的 `tenant_access_token`，不自建用户态 OAuth 刷新子系统，并诚实锁定权限边界：读取私密文档需用户先将文档/空间共享给机器人；创建/导入 `docx` 后由服务端自动给用户本人 `open_id` 授予 `full_access` 权限（或写入指定共享文件夹）；界面明确指引回飞书开放平台补勾 Scope（`docx:document`、`drive:drive`、`bitable:app`）并重新发布版本。
- **代价**：用户不能贴任意私密飞书文档链接零配置直读，首次开通需补 Scope 发版。
- **否决备选**：`T7` 自建飞书用户态 OAuth 2.0 与 `refresh_token` 轮换（引入独立认证子系统与回调运维成本）；将官方连接器伪装为内置虚拟 MCP Server（引发抽象泄漏并撞上 `ADR-0064` 8 工具上限与全员默认审批限制）。

### 8. `T8`：精选远程 MCP 目录定性为静态配置预设模板，暂缓 SSE 桥接与 OAuth 2.1
- **选择**：目录实现为与 `tool-templates.ts` 同构的客户端静态预设卡片（不含共享密钥、不做在线运营市场），仅收录支持 Streamable HTTP + 静态鉴权头的服务，完整走既有 SSRF、手动刷新快照、8 工具白名单与默认审批门禁。手填旧版 HTTP+SSE 端点握手失败时仅做精准中文协议不兼容识别提示，不引入 SSE 传输桥接层，也不建设 OAuth 2.1。
- **代价**：仅支持交互式 OAuth 2.1 或老旧 SSE 的外部 MCP 在 Phase 2 仍无法直连。
- **否决备选**：`T8` 增加旧版 HTTP+SSE 兼容（渐退协议维护与双通道 SSRF/回收成本高）；同步建设 MCP OAuth 2.1（实质是独立身份子系统，挤压研发连接器交付）。

### 9. `T9`–`T10`：彻底合流既有 `CapabilityPack` 与 `ChannelSubscription`，定时外写严守远程审批
- **选择**：`T9` 不另造 `ToolRecipe` 平行概念，改为扩展既有 `CapabilityPack`（支持声明推荐连接器前置状态引导与产物推荐 `ArtifactDispatcher` 出口）。`T10` 不另建第二套定时表，改为扩展既有 `ChannelSubscription` 与 `channel-briefing` BullMQ 引擎（`ADR-0095`），允许挂载能力包与只读连接器；凡涉及外部写操作（归档语雀/飞书文档/发外部群），继续严守 `ADR-0041` 与 `ADR-0095`，定时产出后下发飞书远程审批卡，由用户在手机点「批准执行」收尾，不做无人值守静默外写。
- **代价**：定时任务强依赖绑定 `/channels` 飞书通道承接通知与审批，无法做到无人点击在凌晨自动写入文档库或推群。
- **否决备选**：对个人文档库归档开放定时预授权（在 `ADR-0041` 开例外口子，承担模型幻觉无人过目入库风险）；独立新建 `ToolRecipe` / `ScheduledRecipe` 平行体系（违背 `ProductDecluttering`，维护两套调度引擎）。
