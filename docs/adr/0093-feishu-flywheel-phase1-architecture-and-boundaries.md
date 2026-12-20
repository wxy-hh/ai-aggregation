# ADR-0093: 飞书高频闭环（Phase 1）架构边界、跨端载体与风控收敛

- **状态**：已采纳（2026-12-16）
- **来源**：针对 `docs/prd/06-prd-feishu-flywheel-closed-loop.md` 的 `/grill-with-docs` 8 轮需求拷问共识
- **范围**：`packages/db`（渠道绑定、渠道会话、卡片锚点与文档防重/迁移模型）、`packages/shared`（凭据加解密与多渠道共享契约）、`apps/worker`（多用户飞书长连接网关、3.5 秒聚合窗、视觉预处理与知识库入库）、`apps/web`（`/channels` 扫码管理页、`/api/internal/feishu/*` 受保护内网流式执行接口、`/chat?historyId=` 按需导入与显式推回、`/knowledge?kbId=&docId=` 深链定位）
- **关联与取代关系**：
  - **严格沿用（不推翻）**：**ADR-0012**（低额度不静默降级普通裸聊）、**ADR-0016**（Agent 默认底座 `deepseek-flash`）、**ADR-0041 / ADR-0064**（外部写工具需审批，Phase 1 不绕过）、**ADR-0046 / ADR-0078**（Web 普通会话本地 IndexedDB 优先）、**ADR-0058**（`ChatSession` / `Message` 严格作为可物理清除的 opt-in 记忆输入缓冲）、**ADR-0088**（外部群 Webhook 播报不输出私有工作台深链）、**ADR-0090**（知识库硬删除不可逆语义）。
  - **修订 PRD-06 Phase 1 原口径（4 处）**：
    1. 双端会话收敛为「独立 `ChannelConversation` + 深链按需导入 Web + 显式推回更新锚点」，不前置全量 Web 会话服务端化或双轨实时同步；
    2. 群聊收紧为 `OwnerOnlyGroupGuard`（仅绑定者本人触发），原脏样本 `#14 / #15` 的多人协作接力后移至 Phase 2；
    3. 入站图片明确为「VLM 视觉理解预处理 + 风格参考重绘」，不做像素级原图改字，原脏样本 `#4` 同步调整为风格参考重绘口径；
    4. 单次生图上限由 PRD 原写 `≤ 4 张` 收敛为 `≤ 3 张`，与全站既有 `AGENT_MAX_IMAGE_GENERATES = 3`、`AGENT_MAX_TOOL_CALLS_PER_ROUND = 3` 保持单一事实口径。

---

## 决策约束速览 (Decision Constraint Digest)

1. **双端会话载体**：服务端新建独立 `ChannelConversation`（与 ADR-0058 `ChatSession` 物理隔离，不受关闭记忆清除影响）；飞书卡片深链 `/chat?historyId=` 触发 Web 按需导入本地 `conversationsStore`，Web 精修后点击「推到飞书」显式回写服务端作为新续聊锚点。
2. **群聊安全门禁**：Phase 1 实行 `OwnerOnlyGroupGuard`，入站强制校验 `sender_open_id === binding.externalUserId`；非绑定者 `@机器人` 不查私有库、不扣费，直接以一句轻量提示拒绝；多人协作群后移至 Phase 2。
3. **视觉理解与改图边界**：新增独立 `VisionPreprocessingLayer`（环境变量可配，默认复用已有 VLM 通道）将入站图提纯为结构化描述、风格标签与 OCR 文本，同时服务 R3/R7 文本检索入库与 R4 上下文注入；Phase 1 仅做文生图风格参考重绘，不做像素级原图局部改字。
4. **长连接宿主与跨 App 通信**：`apps/worker` 托管多用户飞书 `WSClient` 长连接池、Redis 幂等去重、3.5 秒聚合窗与入库；Agent 检索/生图任务经 Docker 内网受保护流式接口 `/api/internal/feishu/*` 调用 `ai-web`（复用既有 `agent-admission`、`QuotaSession`、`RunRegistry` 与 `agent-runner`）；凭据加解密下沉 `packages/`；跨容器文件入库须保证 S3 或共享存储卷一致。
5. **Phase 1 外部工具屏蔽**：因 Phase 1 禁用飞书卡片回调（`card.action.trigger`），飞书入站 Agent 仅挂载内置闭环白名单（`knowledge_search`、`knowledge_outline`、`memory_search`、`web_search`、`web_fetch`、`image_generate`），整体屏蔽用户自定义 Webhook 与 MCP 工具；外部工具与远程审批留 Phase 2。
6. **生图上限统一**：单次生图上限严格收敛为 `≤ 3 张`，卡片 3 图采用主次/1 横 + 2 列排版，不放宽全站成本风控常量。
7. **配额、VLM 频控与低余额策略**：入库（含 R3/R7）延续不扣 `QuotaAccount`，对 VLM 视觉提取加独立日频控（30 张/用户/天）；Agent 任务严格扣 `QuotaAccount` 且遵循 ADR-0012，余额不足或并发满直接原位红卡阻断，绝不降级为无检索纯文本裸聊；阶段 3B「补画第 N 张」直调 `requestAgnesImage` 复用原 prompt（零 LLM 消耗、记 `AIUsageRecord` 审计），单张失败图限重试 2 次。
8. **默认库自愈与懒创建**：`user_channel_bindings.defaultKbId` 使用 `ON DELETE SET NULL` 兼容 ADR-0090 删库；运行期 `defaultKbId` 为空时，名下有其他活跃库则自动回退并更新至最近活跃库，名下 0 库则首次入库自动懒创建「飞书收件箱」默认库（计入 5 库限额）。

---

## 背景 (Context)

PRD-06 旨在用 2 周 Phase 1 验证「飞书随手投递入库 → 对话 × 知识库 × 生图图文卡片交付 → 飞书轻改与回流 Web 精修」高频飞轮。对照代码库与既有 ADR 核查后，发现 8 处无法靠实现细节自行消化的真实冲突：

- Web 会话以浏览器 IndexedDB 为唯一事实源（ADR-0046 / ADR-0078），`/api/history` 为占位空实现，服务端 `ChatSession` 则是关闭记忆即物理清除的 opt-in 缓冲（ADR-0058），与 PRD-06 假设的「共享服务端 `Conversation`」直接冲突；
- 扫码一键创建应用是「1 用户 = 1 独立应用」，而平台知识库与配额严格单用户隔离，PRD-06 脏样本 `#14 / #15` 允许群内非绑定成员 `@机器人` 与引用续接会造成严重的私有知识库越权泄漏与额度盗刷；
- Agent 默认模型 `deepseek-flash`（ADR-0016）与 `ChainedMessageSession` 均不传递图片附件，`agnes-image-2.1-flash` 仅支持纯文生图、不支持像素级原图改字（与脏样本 `#4` 冲突），且全站生图与单轮工具上限均为 `3`（与 PRD `≤ 4` 冲突）；
- `apps/web` 与 `apps/worker` 为独立 Docker 容器且禁止跨 App 直接引用，Agent 运行栈与内存 `RunRegistry` 全在 `apps/web`，而多用户长连接不适合常驻 Next.js；
- Phase 1 禁用卡片回调（`card.action.trigger`），但用户 Webhook / MCP 写工具依赖审批暂停流（ADR-0041 / ADR-0064）；
- 新用户默认 0 知识库且随时可按 ADR-0090 硬删除默认库，入库默认目标存在空指针边界。

---

## 决策详情与代价 (Decisions & Trade-offs)

### 1. 双端会话：独立 `ChannelConversation` + 按需导入 Web + 显式推回
- **选择**：保持 Web 普通会话本地优先不变；服务端新建独立于 `ChatSession` 的渠道会话与锚点表。飞书卡片深链 `/chat?historyId={{id}}` 进入 Web 时，前端按需拉取并导入本地 `conversationsStore`；用户在 Web 精修定稿后点击「推到飞书」，再把最新上下文快照回写服务端并绑定新卡片锚点。
- **代价**：用户在 Web 改了一半但未点击「推到飞书」时，直接回飞书引用旧卡只会基于旧卡状态续改；未点过深链的飞书会话默认不自动出现在 Web 侧边栏。
- **接受理由**：零破坏保住 ADR-0046 / 0058 / 0078 边界，彻底杜绝用户关闭会话记忆误删飞书会话，把 Phase 1 锁定在 2 周可验证范围内。

### 2. 群聊安全：Phase 1 严格 `OwnerOnlyGroupGuard`
- **选择**：入站强校验 `sender_open_id === binding.externalUserId`。仅绑定者本人在群内 `@机器人` 或引用卡片时响应；其他群成员触发一律不查库、不扣费，回复一句轻量提示「该助手为个人专属工作流，仅支持绑定者本人使用」。原脏样本 `#14 / #15` 调整为验证本人群内多话题隔离、引用续接与非本人拦截。
- **代价**：Phase 1 不支持同事 B 在群里直接接力修改 A 的稿件，团队群协同延至 Phase 2。
- **接受理由**：单用户私库 ACL 与个人专属应用模式下，放开非本人调用必然带来私库泄漏或配额敞口，先守住零越权底线。

### 3. 视觉能力：独立 `VisionPreprocessingLayer` + 仅风格参考重绘
- **选择**：新增可配置的独立视觉理解预处理层（默认复用已有 VLM 供应商通道），将图片提纯为结构化描述、风格标签与 OCR 文本：R3/R7 保存原图对象引用并将提纯 Markdown 走既有文本 RAG 索引；R4 将提纯结果注入 `deepseek-flash` 上下文支撑看图问答与风格参考重绘。明确不做像素级原图改字，将脏样本 `#4` 修订为风格参考重绘场景。
- **代价**：新增单次 VLM 推理耗时（约 2～5 秒）与上游费用；「图 → 文 → 图」存在视觉信息折损，无法保留原图只改文字。
- **接受理由**：不侵入 DeepSeek Agent 主循环、不改动现有 RAG 文本索引契约、不新增高不确定性的图像编辑供应商，诚实匹配 `agnes-image-2.1-flash` 现有能力。

### 4. 长连接宿主与跨 App 调用：`apps/worker` 托管长连接 + 内网流式调 `ai-web`
- **选择**：`apps/worker` 运行多用户飞书 `WSClient` 管理器（经 Redis Pub/Sub 动态同步绑定变更、写 Redis 心跳供 `/channels` 展示四态）、Redis 去重、3.5 秒聚合窗与文档/视觉入库；需要 Agent 执行时经 Docker 内网 `ai-net` 请求 `ai-web` 的受保护流式接口 `/api/internal/feishu/execute`（Bearer 内网密钥鉴权，流式回传阶段状态供 Worker 原位 PATCH 卡片）。仅把凭据加解密模块下沉至 `packages/`；跨容器文件存取统一要求 S3 或共享卷一致。
- **代价**：新增一条内部 HTTP 协议与共享密钥配置，本地开发需同时运行 `web` 与 `worker`；`ai-web` 重启瞬间在途飞书 Agent 任务会中止并回落红卡引导重试（长连接本身不断）。
- **接受理由**：避免把几十个核心 Agent 文件大搬迁至 `packages/` 带来的回归风险，保持内存 `RunRegistry` 单用户 3 并发限流单一事实源，同时避免前端发版或 `next dev` 热重载反复打断 WebSocket 长连接。

### 5. Phase 1 外部工具：内置闭环白名单，屏蔽全部用户 Webhook / MCP 工具
- **选择**：飞书入站 Agent 仅挂载 `knowledge_search`、`knowledge_outline`、`memory_search`、`web_search`、`web_fetch`、`image_generate`，不挂载用户自定义 Webhook 与个人 MCP 工具。
- **代价**：已在 `/tools` 配好的只读 Webhook 或自动执行 MCP 工具在 Phase 1 飞书端暂不可用。
- **接受理由**：Phase 1 禁用 `card.action.trigger` 回调，整体屏蔽可彻底避免审批暂停卡死、静默误写风险与第三方不可信 MCP 故障干扰核心图文闭环；外部工具与远程审批留 Phase 2（场景 5）完整交付。

### 6. 生图数量上限：全站统一 `≤ 3 张`
- **选择**：将 PRD-06 的「单次生图 ≤ 4 张」收敛为 `≤ 3 张`，沿用 `AGENT_MAX_IMAGE_GENERATES = 3` 与 `AGENT_MAX_TOOL_CALLS_PER_ROUND = 3`；卡片 3 图采用「1 张横铺 + 下排 2 列」排版。
- **代价**：单次请求无法生成 2×2 四宫格，需要第 4 张时须引用卡片轻改追加。
- **接受理由**：维持一口价 Agent 计费内的成本风控红线与单轮工具上限一致，并控制串行生图等待时长与部分超时风险。

### 7. 配额、VLM 防刷与低余额降级
- **选择**：知识库入库延续零 `QuotaAccount` 扣费，对 R3/R7 新增的 VLM 视觉提取施加每用户每日 30 张硬频控；飞书 Agent 任务复用 `QuotaSession` 预留结算与 3 并发限流，余额不足时严格按 ADR-0012 红卡阻断并附 `/profile` 跳转，不降级为无检索纯文本裸聊；阶段 3B「补画第 N 张」直调 `requestAgnesImage` 复用已存 prompt（零 LLM 消耗、记 `AIUsageRecord` 审计），每张失败图限重试 2 次。
- **代价**：VLM 日频控内与单图补画的上游费用由平台吸收；低余额用户在飞书发闲聊也会被红卡拦截。
- **接受理由**：保证飞轮第 1 步入库零扣费心理摩擦，同时守住「不输出未查库误导答案」的产品底线且不扩张计费账本 Schema。

### 8. 默认库冷启动与删库自愈：`DefaultKbSelfHealing`
- **选择**：`user_channel_bindings.defaultKbId` 设为 `ON DELETE SET NULL`。当 `defaultKbId` 为空时，名下存在活跃库则自动回退并更新至最近更新的活跃库；名下为 0 库则在首次入库自动懒创建名为「飞书收件箱」的默认库并完成入库。
- **代价**：会自动为 0 库用户占用 5 个知识库限额中的 1 个，且初始库名固定为「飞书收件箱」。
- **接受理由**：兼容 ADR-0090 不可逆硬删契约，确保新用户扫码后第一次随手转发零阻力跑通飞轮起点。

---

## 未采纳方案 (Rejected Options)

| 维度 | 未采纳方案 | 否决原因 |
| :--- | :--- | :--- |
| 双端会话 | 全量 Web 会话服务端化 / 局部双轨双向实时同步 | 推翻 ADR-0046/0078 或引入 IndexedDB ↔ Postgres 双轨冲突合并，超出 2 周最小闭环验证预算 |
| 群聊权限 | 群友去私库沙箱（耗主人额度）/ 同企业单应用多用户绑定 | 前者存在额度盗刷与原会话私库上下文间接外泄风险，后者与扫码 1 人 1 独立应用架构冲突 |
| 视觉与改图 | Phase 1 引入新图像编辑供应商 / 暂缓全部入站看图 | 前者拉长选型验收周期且中文改字不稳定；后者削弱竞品截图入库核心冷启动场景 |
| 长连接宿主 | 下沉整个 `agent-runner` 至 `packages/` / 挂在 `apps/web` 进程内 | 前者大重构风险高且分裂内存并发限流；后者热重载/前端发版会频繁断连并锁死多副本 |
| 外部工具 | 放行只读 Webhook/MCP / 触发审批发深链回 Web 确认 | 前者带来体感割裂与 MCP 超时噪音；后者 10 分钟一次性凭证跨 WebView 导入极易失效 |
| 生图上限 | 放宽全站或飞书单次上限至 4 张 | 推翻既有成本风控红线与单轮 3 工具上限，放大串行耗时与部分失败率 |
| 低余额与入库计费 | 低余额降级讯飞 Lite 裸聊 / VLM 入库走 `QuotaAccount` 扣费 | 前者违反 ADR-0012 易给用户未查库误导答案；后者制造入库心理摩擦并膨胀账本改造成本 |
| 默认库冷启动 | 0 库时红卡引导手动建库 / 扫码成功强制填表建库 | 打断首次转发体验，且无法单独解决日后按 ADR-0090 硬删全部库导致的运行期空指针 |
