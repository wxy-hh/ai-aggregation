# 拷问结论纪要：`/chat` 与 `/history` 批量删除及布局升级

- **日期**：2026-12-06
- **输入文档**：`docs/plans/2026-12-06-chat-and-history-batch-delete-prd.md`
- **方式**：`/grill-with-docs`（`grilling` 一次一问 → `domain-modeling` 落盘）
- **决策数**：12 项已收敛，0 项悬空
- **优先级声明**：本文件是 PRD 的**决策上位层**。PRD 与本文件冲突处，一律以本文件为准；PRD 未覆盖处，补充以本文件与 `DESIGN.md` §8.6/§8.7 为准。

---

## 一、已确认的 12 项决策

| # | 决策点 | 结论 | 主要代价 |
| --- | --- | --- | --- |
| 1 | 编排层批量删除的命令形状 | **新增 `deleteConversations(ids)`（会话域）**，同时**修 `deleteHistoryItems(ids)`**（历史域，补上投影会话 id），两条命令**共享一个 chat 侧传播内核** | 命令数从三支变四支 |
| 2 | 服务端记忆清理撞上 `MAX_IDS=100` | **客户端按 100 条分片并发调用**，不动服务端契约；任一片失败仍提示「服务端记忆清理失败，请重试」 | 超 100 条时发多次请求 |
| 3 | `/chat` 管理入口位置 | **替换底栏右侧 `Mist Blue` 文字**为「管理」按钮；`Mist Blue` 在空状态标题仍保留 | 底栏不再显示主题名 |
| 4 | 分组级「全选本组」形态 | **分组标题行升级为 checkbox**（原生 `indeterminate` 半选、行高 ≥44px、整行可点、右侧「已选 k/m」计数） | 管理态下分组行变高，偏离 PRD 文字按钮描述 |
| 5 | `/history` 列表视图本轮是否交付 | **交付** | 本期同时交付五件事，评审焦点变宽 |
| 6 | 列表视图的行组件 | **一套通用行**（类型图标 + 标题 + 摘要 + 模型 + 时间 + 单删），不为单类型另立专用行 | 语音时长、命理核心断语不进列表 |
| 7 | `/history` 多选进入方式 | **显式模式切换**：顶栏「批量管理」进入，进入后勾选常驻、按钮变「完成」；**取消 hover 浮现勾选框** | 比常驻勾选多一次点击，与 `/knowledge` 范式不同 |
| 8 | 批量操作条形态 | **底部悬浮药丸**，但层级修正为 `z-50`、`<lg` 底部偏移取 `var(--app-mobile-chrome-bottom)` | 与 `/knowledge` 的顶部操作栏不统一 |
| 9 | 多选态下卡片单删按钮 | **保留**（`stopPropagation` 阻止切换选中，多选态与已选集合不变） | 一张卡片两种点击结果 |
| 10 | 分类 Tab 激活指示器 | **白卡抬升 + 左侧 3px 竖条 + 品牌色文字**，纯 CSS `160ms var(--ease-out)`，**不使用 `layoutId`** | 失去滑动胶囊连贯感 |
| 11 | 筛选/搜索变化时的已选集合 | **保留集合，批量操作只作用于当前可见项**（`/knowledge` 的真实行为），全选与全选本组作用域同为可见项 | 计数需区分「已选 N / 可见 M」 |
| 12 | `全部` 视图混排媒体卡的等高网格 | **媒体卡在网格内改用固定预览高度 + `object-cover`**（瀑布流视图仍用 `aspect-*`） | 网格内媒体预览比例不再是正方形/16:9 |

决策 1、2 已落 `docs/adr/0076-batch-deletion-command-split-and-server-purge-chunking.md`；决策 3–12 的规范化表述已落 `DESIGN.md` §8.6 / §8.7；新增术语已落 `GLOSSARY.md`（「删除与批量选择」章节 + 「投影会话」）。

---

## 二、对 PRD 的事实纠正（查证结果，非决策）

这些是核对 HEAD 后确认的 PRD 与实现不符处，`/to-spec` 必须按纠正后的口径写：

1. **时间分组标题实际为 `今天 / 昨天 / 最近7天 / 最近30天 / 更早`**（`conversations-store.ts:78`）。PRD §3.2 举例的「近 7 天」在代码中不存在。
2. **PRD §5.2 给 Floating Dock 写的 `z-30` 会被移动端底部导航直接盖住**——`MobileBottomNav` 是 `fixed bottom-0 z-40` 且 `<lg` 可见（`mobile-bottom-nav.tsx:141`、`app-layout.tsx:57`）。`--app-mobile-chrome-bottom` 只约束文档流内容，约束不了 `fixed` 元素。已按决策 8 修正为 `z-50` + 底部偏移。
3. **PRD §3.2 / §5.1 声称「清空已选，与 `/knowledge` 行为一致」是错的**——`/knowledge` 实际是「保留 `selectedDocIds` + 另算 `selectedVisibleDocs`，批量删除只作用于可见项」（`knowledge-workspace.tsx:256-259`）。已按决策 11 按真实行为定。
4. **分类 Tab 改用纯 CSS 的硬依据不是「掉帧」，而是 `DESIGN.md` §6.4 的 framer-motion 白名单不含本域**——`motion.div layoutId="activeHistoryTab"`（`history-workspace.tsx:237-241`）本身就是越界使用。
5. **`Mist Blue` 不是 `DESIGN.md` 里的设计令牌**，全仓仅 2 处（`chat-workspace.tsx:788` 底栏、`:1261` 空状态标题）。替换底栏那一处不构成设计系统变更。

## 三、PRD 内部矛盾的处理

- **PRD §5.1 第一条整条作废**：「桌面端卡片左上角 hover 浮现勾选框 → 点击勾选任意 1 张卡片即进入多选态」。决策 7 选定显式模式切换后，该条与决策 7 直接冲突，**不是并存关系**。§5.1 第二条（全端显式进入）被采纳为主路径。
- **PRD §5.1 的「切换 Tab、变更搜索词或离开页面时自动清空已选集合」被决策 11 替换**：搜索词变化时清空选中会直接损伤 PRD 自己追求的批量清理效率；改为保留集合、只对可见项生效。离开页面时清空仍然成立（组件卸载）。
- **PRD §4.2 动效表仍然有效**，与决策 7 不冲突：卡片删除按钮的 hover 显形仍按 `@media (hover: hover) and (pointer: fine)` 包裹，触屏端默认常显。

---

## 四、实现期需确认的技术事实（不阻塞 spec）

1. **对比会话的在途流与单聊走两条不同路径**：单聊由 `stopStreamIfGenerating` 中止（仅当 `chat.activeConversationId` 命中且 `isLoading`）；**对比会话的模型流由 `removeConversationsAndRebind` 内部的 `comparison.startNewComparison()` 中止**（该调用 abort 全部在途 controller 并清空 `activeComparisonId`）。PRD §3.3 写的「先调用 `stopStreamIfGenerating` 中止在途流」对 compare 会话不成立，spec 须按事实分述。
2. **`deleteHistoryItems` 此前没有任何 UI 调用者**（只有 `delete-matrix.test.ts`），落地时须同时补 `/history` 的批量删除接线。
3. **媒体卡撑高可行性已核实**：`image-history-card.tsx` 与 `video-history-card.tsx` 的根节点**已有 `flex flex-col`**，网格变体下把预览容器改为固定高度并给 `flex-1` 即可填满行高。
4. **视图切换状态承载方式**：与既有搜索词 `?q=` 一致，以 URL 查询参数承载（`?view=list`）；切到图片 / 视频视图时强制瀑布流并隐藏切换按钮。
5. **删除确认弹窗的组件边界（减法结论）**：`/history` 内部单删与批量删**共用同一个 Dialog 组件**；`/chat` 另写一个。两页内容结构不同（会话标题预览 vs 类型摘要 + 标题预览），**不跨页抽公共组件**，只共用同一套 Dialog 原语与文案口径。

---

## 五、已被明确排除的选项（供审问时复核）

| 排除项 | 排除理由 |
| --- | --- |
| 只修 `deleteHistoryItems`、不新增命令 | `/chat` 要调一个名为 `deleteHistoryItems` 的命令去删会话，语义相反；与单条 `deleteConversation` 失去对称 |
| 合并为单一 `deleteRecords(ids)` | 触及 `delete-matrix.test.ts` 与 ADR-0046 已锁定的命令契约，本期收益不明显 |
| 提高服务端 `MAX_IDS` | URL 长度上限逼近（200 条已约 5.8KB），上限迟早再撞 |
| 前端限制单次选择 ≤100 条 | 否掉「一键清空所有测试会话」的原始诉求 |
| 服务端清理失败时静默接受 | 违反 ADR-0058 §6「不做静默吞错」，留下服务端明文正文残留 |
| 底栏三段（长按提示｜管理｜Mist Blue） | 264px 窄栏扣内边距后仅约 236px，11px 文字与按钮混排明显拥挤 |
| `/chat` 管理入口移到侧边栏顶部 | 低频操作占据高频区视觉注意力 |
| 分组全选用 11px 文字按钮 | 移动端热区约 46×16px，不到 44px 红线的三分之一；表达不了半选态 |
| 桌面文字按钮 + 移动端 checkbox 双实现 | 两套实现两套测试，维护成本翻倍 |
| `/history` 勾选框常驻、无多选态 | 卡片视图要挤进常驻勾选列；批量勾选需瞄准角落小控件 |
| 顶部浮出操作栏 | 长滚动网格页里会随页面滚走，勾选后往下翻找不到删除入口 |
| 多选态隐藏单删按钮 | 失去批量过程中的顺手单删，且与 `/knowledge`（勾选与单删并存）不一致 |
| 取消灰底分段槽 | 偏离 PRD §4.1 明写的「分类 Tab 胶囊」；7 个 Tab 失去视觉分组 |
| 清空已选（筛选变化时） | 损伤批量清理效率；PRD 引用的 `/knowledge` 依据本身是错的 |
| `全部` 视图改回瀑布流 | 违背 PRD §4.1；且 `全部` 是默认首屏，锯齿原样残留 |
| 本轮不做列表视图 | 用户已明确要求本轮交付（决策 5） |
