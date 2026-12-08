# 0078. 会话库迁 IndexedDB：写前合并、墓碑、跨标签页同步与历史回填 (Conversation Store on IndexedDB: Merge-on-Write, Tombstones, Cross-Tab Sync & History Recovery)

- **状态**：已接受
- **日期**：2026-12-07
- **范围**：`apps/web/src/lib/storage/synced-dexie-storage.ts`、`apps/web/src/lib/storage/conversation-storage.ts`、`apps/web/src/lib/storage/conversation-state-merge.ts`、`apps/web/src/lib/storage/quota.ts`、`apps/web/src/lib/storage/zustand-dexie-storage.ts`、`apps/web/src/stores/conversations-store.ts`、`apps/web/src/stores/conversation-orchestrator.ts`
- **关联与取代关系**：
  - **取代**：ADR-0037 中「会话库 localStorage 整键写入」的传输层部分；配额淘汰算法（产物版本淘汰后重试）原样沿用。
  - **沿用**：ADR-0046 / ADR-0076 的删除传播矩阵与命令分治；本决策只改会话库的**持久化与跨标签页一致性**，不改删除的业务语义。
  - **来源**：`docs/chat-history-sources-diagnosis.md` 的方案 B 与「回填复制 id」缺陷修复。

---

## 背景 (Context)

诊断报告确认了三处分叉与一个根因：

1. `/chat` 侧边栏只读 `conversationsStore`（原为 localStorage 整键），`/history` 与语音/图片历史读 `historyStore`（IndexedDB），两边后端不同、恢复通道不同。
2. 会话库对 localStorage 做**整键写入**：任一标签页或任一时刻的写入都是全量快照，后写者直接覆盖先写者；且容量受 ~5MB 限制，长会话 + 产物版本会触发 `QuotaExceededError`，写入失败即整份会话列表丢失。这正是「历史页有归档、侧边栏却空了」的机制。
3. 历史回填若直接把归档复制成新会话（新 id），会与历史条目形成两份互不相认的记录；再次从历史打开又会新建会话，越用越多。

仅做「把 localStorage 换成 IndexedDB」并不够：全量快照 + 多标签页仍会互相覆盖，删除也会被其他标签页的旧快照复活。

---

## 决策 (Decisions)

### 1. IndexedDB 是唯一写入后端，旧 localStorage 键降级为只读备份

- 会话库持久化改为 `SyncedDexieStorage`（数据库 `ai-conversations-db`，kv 表主键即 persist name `ai-chat-conversations`）。
- 旧 localStorage 键 `ai-chat-conversations` **不删除**，每次启动参与一次只读合并：旧标签页仍能读取，新库也能吸收迁移前的数据。合并受墓碑约束，已删除的会话不会被旧键复活。
- 不配置 persist 的 `version/migrate`：zustand 在 `migrated` 为真时会回写 `setItem`，与跨标签页广播叠加会形成回写环。

### 2. 写前重读 + 按 id 合并 + 墓碑

`setItem` 只把最新值放入单槽 `pending`，由串行 flush 落库；flush 每次**先重读库中最新载荷与墓碑**，再与本次写入合并：

- 同 id 冲突：`updatedAt` 新者胜；相同则消息更多者胜；仍相同保留库中既有。
- 删除判定：`lastWrittenIds`（本页上次写入的 id 集）有、本次没有的 id 记为墓碑；墓碑与载荷在**同一事务**提交。读取路径用载荷自身 id 集作为 `lastWrittenIds`，不产生新墓碑。
- 空库即权威空态：库为空时不得用本实例缓存兜底，避免其他标签页清库后被本页旧列表写回。
- 墓碑保留 30 天（`TOMBSTONE_TTL_MS`），过期在合并时清理。

### 3. 跨标签页：只广播 key，可见页防抖再水合

- 写入成功后经 `BroadcastChannel('ai-conversations-sync')` 广播 `{key, writerId}`，**不传数据**；每个实例有独立 `writerId`，忽略自己的消息。
- 接收页在**可见且无流式生成**时防抖 200ms 再水合；后台页与生成中的页挂起，等可见 / 生成结束再处理，避免覆盖正在流出的消息。
- 再水合前先 `flushPending()` 把本页待写数据落库；若读库失败则放弃本次再水合。
- 再水合合并时保留仍然有效的本地当前会话指针与活动模式，避免本页正在看的会话被其他标签页「传送」。

### 4. 读失败熔断

- `getItem` / 写前读取失败时置 `readFailed`，本次水合返回 `null`，且**拒绝后续载荷与元数据写入**，防止用不完整的内存态覆盖完整库；下次启动重试。
- 历史库适配器（`createDexieStorage`）此前「localStorage 有键就无条件覆盖 IndexedDB」的行为已移除：仅当 IndexedDB 无值时才做一次性迁移。

### 5. 配额降级沿用 ADR-0037

写库遇到配额错误时，按会话更新时间从旧到新淘汰一个产物版本后重试（上限 8 次），算法与 `dropOneVersion` 保持不变。

### 6. 一次性历史回填与 id 复用

- 启动后把 `historyStore` 中 `type === 'chat'` 的归档补进会话库；**单聊归档直接复用归档条目 id 作为会话 id**，比较归档使用其 `conversationId`（`historyConversationId`）。已存在的 id 不覆盖（`importConversations`）。
- 只恢复列表，不切换当前会话。
- 回填完成标记写入前先 `flushPending()`，保证「数据先落库、标记后落库」；历史库水合有 5s 上限，超时放弃本轮且**不写标记**（下次启动重试），避免把未加载的空历史误判为「无历史」。
- 回填标记是一次性的：用户之后删除会话不会再被回填复活。

---

## 影响与权衡 (Consequences & Trade-offs)

### 正向收益

1. **容量与整键覆盖根因消除**：IndexedDB 容量远高于 localStorage，写前合并让并发写入不再互相抹除。
2. **删除可跨标签页收敛**：墓碑使「A 页删除、B 页旧快照回写」不再复活会话。
3. **升级不丢历史**：旧 localStorage 数据参与合并，历史归档回填到侧边栏，且与历史条目共享 id，点历史不再复制会话。
4. **读失败不再扩大损坏**：熔断后保留内存态并等待下次启动，而不是用残缺数据覆盖完整库。

### 负向成本与边界

1. 旧 localStorage 键长期保留，占用一份额外空间；在确认无旧标签页后再考虑提供清理入口。
2. 墓碑最长保留 30 天，期间同 id 的「重新导入」会被视为删除而丢弃。
3. IndexedDB 被用户手动清空时，会话列表只能依赖仍存在的 localStorage 备份恢复；两者都清空则不可恢复（与历史库一致）。
4. 每次写入多一次读库 + 合并计算；流式期间 `setItem` 只更新单槽 `pending`，合并推迟到 flush，避免每帧全表合并。
