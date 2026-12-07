# 0076. 批量删除的编排命令分治与服务端记忆清理分片 (Batch Deletion Command Split & Server Memory Purge Chunking)

- **状态**：已接受
- **日期**：2026-12-06
- **范围**：`apps/web/src/stores/conversation-orchestrator.ts`、`apps/web/src/lib/api/conversations.ts`、`apps/web/src/app/api/conversations/route.ts`、`apps/web/src/app/chat/chat-workspace.tsx`、`apps/web/src/app/history/history-workspace.tsx`
- **关联与取代关系**：
  - **细化（非取代）**：**ADR-0046** §4「统一删除传播矩阵」——传播规则不变，命令集由「单条会话 / 单条历史 / 批量历史」扩为「单条会话 / 批量会话 / 单条历史 / 批量历史」四支。
  - **细化（非取代）**：**ADR-0058** §6「删除传播」——四个本地删除入口仍都触发服务端记忆清理，本决策只规定**客户端侧的分片方式**，不改变服务端幂等删除接口的语义。
  - **沿用**：**ADR-0060** §5「零无效占位」——`/history` 顶栏无功能按钮的清理依据。
- **来源**：`docs/plans/2026-12-06-chat-and-history-batch-delete-prd.md` 经 `/grill-with-docs` 拷问后的第 1、2 项决策

---

## 背景 (Context)

`/chat` 侧边栏与 `/history` 页面各自需要批量删除能力，而两页删除的**实体域不同**：

- `/chat` 侧边栏列出的是**会话**（`conversationsStore`），删除对象是会话本身；
- `/history` 列出的是**历史记录**（`historyStore`），但其中「对话」类条目又分两种来源——已写入历史归档的记录，以及**只存在于 `conversationsStore`、由历史大厅投影出来的会话**（`projectConversation` / `mergeHistoryWithConversations`）。

核对 HEAD 后确认三处事实：

1. **既有 `deleteHistoryItems(ids)` 存在且实现完整**：已做「按删除前快照分类 → 一次性移除历史 → 停流 → 移除会话并重绑指针 → 清服务端记忆 → 并发删音频侧 → 标记接力失效」，符合 ADR-0046 §4 的传播矩阵；但它**只从 `useHistoryStore.items` 解析 id**，因此**投影会话不在其分类结果内**——这类会话不会被 `removeConversationsAndRebind` 移除，也不会触发 `purgeServerMemory`，即删除后服务端仍留有该会话的记忆正文。
2. **该命令此前没有任何 UI 调用者**，只有 `delete-matrix.test.ts` 覆盖；`/history` 页面至今调用的是单条 `deleteHistoryItem`。
3. **服务端记忆删除接口有单次数量硬上限**：`DELETE /api/conversations` 的 `MAX_IDS = 100`，超限直接 400「单次删除数量不能超过 100 个会话」。客户端 `lib/api/conversations.ts` 一次性把全部 id 拼进 URL 请求，**不做分片**。由于编排层的顺序是「本地删除即时完成 → 才清服务端」，一次删超过 100 条会话会得到「本地已全删、服务端记忆一条没清、用户只看到一条数量上限报错」的结果——这是 ADR-0058 §5 明令禁止的隐私缺口形态。

---

## 决策 (Decisions)

### 1. 会话域与历史域分治，两条批量命令共享一个传播内核

编排层提供**两条批量命令**，各自守住一个实体域：

| 命令 | 调用方 | id 语义 | 传播范围 |
| --- | --- | --- | --- |
| `deleteConversations(ids)` | `/chat` 侧边栏 | 会话 id | 停流 → 移除会话并重绑指针 → 移除同名历史归档 → 标记接力来源失效 → 清服务端记忆 |
| `deleteHistoryItems(ids)` | `/history` 页面 | 历史记录 id（**含投影会话 id**） | 按 id 解析出 chat / voice 分类 → 一次性移除历史 → chat 侧同 `deleteConversations` 的传播 → voice 侧删音频记录 → 标记接力来源失效 |

- `deleteHistoryItems` 的 id 解析从「只查 `historyStore.items`」改为「**先查历史记录，再补会话列表中命中的投影会话**」，两类 id 去重后合并为 chat 侧删除集合。
- 两条命令的 chat 侧传播步骤（停流 → 移除重绑 → 服务端清理 → 接力失效）**由同一个私有内核承载**，传播规则只有一份，不允许任何一条命令绕过内核自行拼装副作用。
- 命令命名的语义纪律：`deleteConversations` 删会话、`deleteHistoryItems` 删历史记录；**`/chat` 不得调用名为 `deleteHistoryItems` 的命令去删会话**，反之亦然。

### 2. 服务端记忆清理由客户端按 100 条分片并发执行

`purgeServerMemory(ids)` 不再把全部 id 一次性发给服务端，而是**按 100 条分片并发调用** `DELETE /api/conversations`。

- **本地删除仍即时完成**：分片发生在本地删除之后，不阻塞界面反馈。
- **任一片失败仍按 ADR-0058 §6 提示**「服务端记忆清理失败，请重试」，**不做静默吞错**；分片调度使用全量收敛语义（`Promise.allSettled`），单片失败不影响其余分片完成。
- **服务端接口契约不变**：`MAX_IDS = 100` 与 `ids` 查询参数格式均保持原样，删除仍是按 `userId` 过滤的幂等 `deleteMany`；分片与单次在服务端语义等价。

---

## 影响与权衡 (Consequences & Trade-offs)

### 正向收益

1. **投影会话不再漏删**：`/history` 批量删除命中投影会话时，会话本体、指针重绑、接力失效与服务端记忆全部同步清理，与 ADR-0046 §4 的传播矩阵对齐。
2. **服务端清理不再有数量天花板**：删除整个「更早」分组这类真实场景不再撞 100 条上限，隐私缺口闭合。
3. **传播规则单点维护**：两条批量命令共享内核，未来新增一类传播步骤（如清理产物索引）只需改一处。

### 负向代价

1. **多一个命令**：`deleteConversations` 是相对 PRD 的增项；接受它是为了让命令名与实体域一致，代价是编排层命令数从三支变四支。
2. **超 100 条时发多次请求**：批量删除的请求数随 id 数增长；服务端语义幂等，无正确性代价，仅有网络往返开销。
3. **`/history` 侧多一层 id 解析**：投影会话的识别要求 `deleteHistoryItems` 同时读取会话列表，比纯历史域解析多一次跨 store 读取。

### 明确否决的备选方案

| 备选 | 否决理由 |
| --- | --- |
| **只修 `deleteHistoryItems`，不新增命令**（减法最省） | `/chat` 将调用一个名为 `deleteHistoryItems` 的命令去删**会话**，命令名与实体域相反；且与单条 `deleteConversation` 失去对称。ADR-0046 的立项原因之一正是消除这类语义漂移。 |
| **合并为单一 `deleteRecords(ids)` 命令** | 改动面最大，触及 `delete-matrix.test.ts` 与 ADR-0046 已锁定的命令契约，本期收益不明显。 |
| **提高服务端 `MAX_IDS`** | 需评估 URL 长度上限（会话 id 约 28 字符，200 条已约 5.8KB），且上限迟早再撞；客户端分片不动已冻结的接口契约，对任意条数都成立。 |
| **前端限制单次选择 ≤100 条** | 直接否掉「一键清空所有测试会话」这一批量清理的原始诉求。 |
| **服务端清理失败时静默接受** | 违反 ADR-0058 §6「不做静默吞错」，且留下服务端明文正文残留。 |

---

## 关联实现约束（供 spec 引用，非本 ADR 的决策内容）

- **在途流的终止路径分两处**：单聊流由 `stopStreamIfGenerating` 中止（仅当 `chat.activeConversationId` 命中且 `isLoading` 为真）；**对比会话的模型流由 `removeConversationsAndRebind` 内部的 `comparison.startNewComparison()` 中止**（该调用会 abort 全部在途 controller 并清空 `activeComparisonId`）。因此「删除前先中止在途流」对单聊与对比走的是两条不同路径。
- **`deleteHistoryItems` 此前无 UI 调用者**，本决策落地时须同时补上 `/history` 页面的批量删除接线，避免只加命令不接线。
- **可见项作用域**：批量命令接收的 id 集合由调用方按「当前可见项」裁剪后传入，命令本身不做可见性判断（可见性是页面态，命令层不感知）。
