# 对话历史三处分叉诊断报告

- 日期：2026-12-07
- 范围：`/chat` 侧边栏、`/history` 历史页、`/home` 最近创作三处的对话记录来源
- 性质：诊断分析（本报告不改任何代码）
- 触发问题：`/chat` 侧边栏与 `/history`、`/home` 显示的对话记录不一致，用户预期三处应一致

---

## 一句话结论

三处显示的"对话历史"**不是同一份数据**：`/chat` 侧边栏只读 **localStorage 里的会话库**（`ai-chat-conversations`），`/history` 与 `/home` 读的是 **IndexedDB 历史归档 ∪ 会话库**。两者后端不同、耐久度不同，且 `/chat` 没有任何回填通道——一旦会话库被覆盖或清空，三处就**永久分叉**。

本机实测复现：历史归档里有 **13 条 chat**，会话库只剩 **1 条今天新建的空会话（0 条有内容）**。因此 `/history` 与 `/home` 显示 13 条，`/chat` 侧边栏显示 0 条有效对话。

---

## 一、三处的数据来源（已核对代码）

| 位置 | 数据源 | 代码位置 |
|---|---|---|
| `/chat` 侧边栏 | 仅 `conversations-store`，**不合并历史** | `apps/web/src/app/chat/chat-workspace.tsx:583` `getGroupedConversations()` |
| `/history` | `mergeHistoryWithConversations(items, conversations)` | `apps/web/src/app/history/history-workspace.tsx:205` |
| `/home` 最近创作 | `mergeHistoryWithConversations(items, conversations)` | `apps/web/src/components/home/recent-creations-section.tsx:71`、`:373` |

合并函数（`apps/web/src/lib/history/project-conversations.ts:83-92`）行为已用 vitest 实测：

```ts
const seen = new Set(items.map((item) => item.id));
const projected = conversations
  .map(projectConversation)
  .filter((item): item is ChatHistoryItem => item !== null && !seen.has(item.id));
return [...items, ...projected];
```

实测结果（输入：1 条归档 + 同 id 运行时 + 仅运行时 + 空会话）：

- **按 id 去重，历史优先**：同 id 时保留归档版本，运行时会话被丢弃。
- **空会话被过滤**：`projectConversation` 内部调用 `conversationHasVisibleContent()`，0 条有效正文的会话不会投影，也不会占住"最近创作"。

结论：`/history` 与 `/home` 天然一致；`/chat` 是唯一的少数派。**这不是显示 bug，而是架构上就不同源。**

---

## 二、两个 store 的存储后端完全不同

| | 会话库 `conversations-store` | 历史库 `history-store` |
|---|---|---|
| 持久化键/库 | localStorage `ai-chat-conversations` | IndexedDB `ai-history-db` |
| 代码 | `conversations-store.ts:346-348` | `history-store.ts:280-281` |
| 容量上限 | 约 5 MB（localStorage 配额） | 数百 MB 起（浏览器配额） |
| 写方式 | zustand persist **每次 set 整键重写** | Dexie 按 key 增删 |
| 超配额行为 | 淘汰最旧产物版本后重试（ADR-0037） | 正常写入 |

**关键差异**：会话库整键重写 + 历史上限小，历史库按键写入 + 上限大。会话库是脆弱的那一侧。

---

## 三、`/chat` 为什么没有恢复通道

`/chat` 侧边栏只认 `conversations-store`。归档里的会话要回到 `/chat`，唯一路径是 URL 带 `?historyId=` 触发 `openHistorySession`（`conversation-orchestrator.ts:496`）。但：

1. **侧边栏不会自动回填**——没有任何代码把历史归档反向投影成会话。
2. **入口只从历史卡片点击进入**（`getHistoryItemHref` → `/chat?historyId=...`），且 `openHistorySession` 内部调用 `createConversation()` **生成全新 id**：

```ts
const newId = useConversationsStore.getState().createConversation(provider, model);
```

3. `enterChatFromUrl` 在消费入口时先查会话列表是否已有同 id 会话（`conversation-orchestrator.ts:540-547`），但这只能防住"同一份归档点两次且会话 id 未变"的情况——而回填出来的会话本身就是**新 id**，与归档 id 不同，第二次点击仍会再创建一份。

**更严重的是**：归档写入时 `id: activeConversationId`（`apps/web/src/stores/chat-store.ts:1573`），即历史 id 与会话 id 本来就是同一个。回填会话用新 id 完成一轮后，会以这个**新 id 再写一条历史**（`chat-store.ts:1571-1586`），于是 `/history` 里同一段对话会出现两条（原 id + 新 id），且内容相同、标题相同。

**结论**：用户从历史点进 `/chat` 后，会话库里新增的是一条**复制品**，不是原会话；继续对话还会在历史库里再落一条重复记录。反复点击会累积副本。

---

## 四、会话库为什么丢失

### 已排除

- **浏览器清空站点数据**：实测该 origin 下其他 localStorage 键全部完好——`ai-app-auth`（274 B）、`ai-chat-comparison`（246 B）、`ai-app-settings`（104 B）、`ai-app-ui-storage`（73 B）、`ai-home-surface-intensity`（6 B）都还在，只有 `ai-chat-conversations` 变成 360 B 的单条空会话。`localStorage.clear()` 会同时抹掉这些键，因此**不是整体清空**。
- **代码显式清空**：全仓没有任何 `clear()` 清空会话库。
- **跨标签页同步**：全仓**没有** `storage` 事件监听，**没有** `BroadcastChannel`（零命中）——这不是"同步导致"，反而是"缺少同步保护"。
- **删除命令误删**：`deleteConversation` / `deleteHistoryItem` 都是历史与会话成对删除，不会造成"历史 13 条、会话 0 条"的非对称。

### 最合理的机制（与证据一致，未复现）

> **整键覆盖 + 无跨标签页保护**。zustand persist 每次 `set` 都把整个 `ai-chat-conversations` 字串重写一遍；其他 localStorage 键没被碰，说明正是一次针对该键的写入。全仓没有 `storage` 事件监听，于是任何持有旧/空内存态的页面（另一个标签页、恢复的后台标签页、或一次未水合完成的初始化）只要发生一次 `set`（`createConversation` / `ensureActiveConversation` 都会），就会用它那份小列表覆盖真实列表。历史库按 key 写 Dexie，不会被整键冲掉——这正好解释"历史 13 条完好、会话库只剩 1 条今天新建的空会话"。

次要候选（未证实）：配额错误导致某次大载荷写入失败、随后一次小载荷写入成功；或 `getItem` 解析失败回落初始态后再写入。

### 怎么验证

1. 开两个标签页 A/B，在 A 删除一条会话，在 B 刷新后观察会话库是否回退到旧列表（或反之）。
2. 在 DevTools 里对 `ai-chat-conversations` 的 `setItem` 打日志断点，记录每次写入的 `conversations.length`，定位是哪次写入把 13 条写成 1 条。

---

## 五、顺带发现的真实缺陷

1. **回填复制 id**：`openHistorySession` 每次生成新会话 id，同一张历史卡片可复制出多条会话（见第三节）。修复方向：回填时检查归档 id 是否已有对应会话，或让归档 id 与会话 id 对齐。
2. **空正文消息**：实测那条 30 条消息的记录里有 **7 条 `content` 为空**的 assistant 消息（部分仅有 `plan` 字段，无 `toolCalls`）。任何"从历史重建会话"的方案都必须保留计划的渲染语义，不能让空正文被过滤掉，否则计划卡片会消失。
3. **历史库迁移会无条件覆盖 IndexedDB**：`createDexieStorage.getItem` 只要发现 localStorage 里存在同名的 `ai-history-store` 键，就会**先 `put` 进 IndexedDB、再删键、并直接返回旧值**（`zustand-dexie-storage.ts:96-106`），不比较新旧、不判断库是否为空。E2E 播种正是利用这一点（`e2e/history.spec.ts:57-59`）。风险：任何残留的 `ai-history-store` 键都会在下一次页面加载时把 IndexedDB 历史**整体替换**成那份旧快照。这是当前发现的最危险的数据覆盖路径，虽未在本次现象中触发，但建议一并修复（迁移应只在 IndexedDB 无数据时执行）。

---

## 六、其他模块是否同构（已逐一核对）

| 模块 | 数据源 | 结论 |
|---|---|---|
| `/image` | `useHistoryStore` 写入 | 只走历史库，单源 |
| `/video` | `useHistoryStore` 写入 | 只走历史库，单源 |
| `/voice` | `useHistoryStore` + `audio-history-store` | **双库**（音频详情 + 历史摘要），与对话同构 |
| `/destiny` | `useHistoryStore` | 只走历史库，单源 |
| `/agent` | 未见独立 store 引用 | 未核对 |

**只有对话**同时存在"会话库 + 历史库"两套，所以只有对话会分叉。`/voice` 是同类风险，但两边都会写，暂未观察到丢失。

---

## 七、修复方向（按代价从小到大）

### 方案 A：`/chat` 侧边栏也合并历史归档

- **改动**：`chat-workspace.tsx` 的侧边栏数据源改为 `mergeHistoryWithConversations(history.items, conversations)`。
- **代价**：改动最小，三处立即一致；实测合并逻辑已具备"按 id 去重、历史优先、过滤空会话"的正确语义，可直接复用。但归档消息是**裁剪版**（不保存引用与产物关联），从侧边栏点开与刷新前看到的内容不完全一致；且必须同时修第五节"回填复制 id"，否则复制出的新会话会以新 id 在侧边栏多出一条重复项（id 不同，去重不掉）。
- **风险**：中。需处理历史库（IndexedDB）与历史页的水合时序，否则侧边栏首屏可能短暂为空。

### 方案 B：会话库迁到 IndexedDB，与历史同后端

- **改动**：`conversations-store` 的 `storage` 从 localStorage 换成 `createDexieStorage`；补一次性迁移（读旧 localStorage 写入新库后删旧键）。
- **代价**：治本，消除容量上限与整键覆盖风险；但需要迁移脚本、回退方案，且要处理迁移失败的降级路径。
- **风险**：低（迁移有回退）。工作量中等。

### 方案 C：以服务端 `ChatSession` 为准

- **改动**：新增服务端 GET 接口，前端以服务端会话列表为主数据源。
- **代价**：范围最大，能跨设备一致；但当前服务端只有 DELETE（ADR-0058），需要新增查询与分页，且匿名用户没有服务端会话。
- **风险**：高。工作量大，涉及隐私边界（ADR-0058 规定服务端只存 opt-in 用户的记忆数据）。

---

## 八、建议

先做**方案 B**（治本，消除"整键覆盖 + 容量上限"这个根因），同时修掉"回填复制 id"。方案 A 可作为短期缓解，但不应作为最终方案——它只是让三处显示一致，没有解决会话库本身会丢的问题。

---

## 附一：本轮未验证项

- 多标签页覆盖假设未做复现实验（当前只有"其他 localStorage 键完好"这一强旁证）。
- `/agent` 历史数据源未核对。
- 本轮观测数据来自 E2E 测试用户 `e2e_kb_loop_user` 的浏览器 profile，不是用户日常浏览器的数据；但两套存储的代码路径与真机一致。

## 附二：环境与工作区副作用（如实记录）

- 排查期间重启过两次 dev 栈；中途一度只启动 web，导致 `worker` / `worker-rtasr` 被 turbo 连带停掉。
- 额外启动了本机 `redis-server`（排查前未运行）。如不再需要，可用 `redis-cli shutdown nosave` 或 `pkill -f redis-server` 停止。
- 使用过 `pkill -f "next dev"` 这类宽匹配命令，存在误杀同机其他 next 进程的风险。
- 工作区有 3 个**未提交**的 CSS 修复（均为 `space-y-3 py-1` → `min-w-0 space-y-3 py-1`）：`chat-batch-delete-dialog.tsx`、`knowledge-workspace.tsx`、`history-delete-dialog.tsx`。该修复只在 `/history` 卡片视图 + 桌面宽度做过真机验证，`?view=list`、窄屏、`/chat` 与 `/knowledge` 两处同款弹窗未做浏览器验证。

## 附三：流程自检门禁

- **QA 阶段与车道**：纯诊断，未进入代码编写/重构，不适用 spec 与车道。
- **核心链路与浏览器验收**：只读排查，未改动核心链路。
- **代码审查状态**：未到审查阶段（本轮无代码改动）。
- **当前动作**：输出诊断报告，等待用户选择修复方向。
