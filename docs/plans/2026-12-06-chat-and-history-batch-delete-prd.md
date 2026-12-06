# `/chat` 侧边栏批量删除 & `/history` 布局升级与批量删除需求文档

- **文档日期**：2026-12-06
- **涉及页面**：`/chat`（智能对话工作台）、`/history`（生成历史中心）
- **设计语言与工程基准**：对齐 `/chat` Mist Blue 悬浮玻璃工作台、`/knowledge` 统一确认弹窗体系，以及 Emil Kowalski Design Engineering 动效与交互规范。

---

## 1. 背景与核心痛点

### 1.1 `/chat` 侧边栏现状与问题
- 左侧会话栏宽度固定为 `264px`，目前仅支持单条会话「长按 650ms 垃圾桶」删除（`HoldToDeleteButton`）。
- 连续调试或多轮测试后会产生大量同名/冗余会话（如「昨天」分组下 8+ 条重复对话），逐条长按清理成本极高。
- 窄栏空间宝贵，不能直接常驻勾选框，否则会永久挤占本就截断的会话标题。

### 1.2 `/history` 页面现状与问题
- **视觉代差与无效占位**：仍沿用旧版平铺白顶栏 + 高饱和 `bg-blue-600` 胶囊 + 4 个无事件占位按钮（`文档`、`社区`、铃铛、问号）及无事件 `筛选` 按钮，三层顶栏占据约 180px 首屏高度。
- **瀑布流错配**：绝大多数历史记录为等高文本对话卡（如 79 条中 70 条为对话），但 `HistoryMasonryGrid` 全量使用 JS 绝对定位 + `ResizeObserver` 瀑布流，导致底部参差不齐，且批量删除时会触发剩余卡片跨列跳动。
- **缺少批量清理能力**：目前仅支持单卡删除，且底层 `conversationOrchestrator.deleteHistoryItems(ids)` 遗漏了对「仅存在于 `conversationsStore`、由 `mergeHistoryWithConversations` 投影到历史页的会话」的识别。

---

## 2. 总体目标与非目标

### 目标
1. **`/chat` 侧边栏批量删除**：零侵入日常单聊体验，通过显式「管理」态实现原位勾选、按天分组全选与批量删除，并与当前会话切换、服务端记忆清理、跨模态接力失效保持强一致。
2. **`/history` 布局升级**：清理无功能占位元素，收敛为紧凑两层顶栏；文本/混合类 Tab 切换为原生 CSS 等高网格 + 可选列表视图，仅 `图片`/`视频` 保留瀑布流；修复动效与触屏 hover 细节。
3. **`/history` 批量删除**：提供桌面 hover 轻勾选 + 全端「批量管理」入口，搭配底部悬浮操作药丸（Floating Dock）与统一二次确认弹窗。
4. **编排层一致性补齐**：新增 `conversationOrchestrator.deleteConversations(ids)`，修复 `deleteHistoryItems(ids)` 遗漏投影会话的边界缺陷。

### 非目标
- 不涉及 `智能体` Tab（`AgentRunHistoryView`）服务端审计运行记录的批量删除。
- 不新增回收站或「撤销删除」恢复接口（删除仍为即时不可逆，通过二次确认防误删）。

---

## 3. 需求一：`/chat` 侧边栏批量删除

### 3.1 入口与模式切换
- **触发入口**：将桌面端侧边栏（及移动端会话抽屉）底部右侧的纯装饰文字 `Mist Blue` 替换为轻量操作按钮 **`管理`**（带 subtle hover 态与 `active:scale-[0.97]`）。
- **日常态零侵入**：未进入管理态时，保持现有单条 `HoldToDeleteButton`（650ms `clip-path` 长按删除）不变，不常驻勾选框。
- **退出方式**：
  - 点击底部批量栏 `取消` 按钮；
  - 按 `Esc` 键立即退出（**0ms 无动画**，遵循键盘触发不加延迟动画原则）；
  - 移动端关闭会话抽屉时自动退出并清空已选。

### 3.2 管理态交互规范
- **原位图标变形（零横向位移）**：
  - 进入管理态后，每条会话左侧的 `MessageSquare` / `GitCompareArrows` 图标**原位替换**为勾选框（固定宽度与原图标一致，标题 0px 抖动）。
  - 管理态下隐藏右侧 `HoldToDeleteButton`，避免两种删除心智冲突。
  - 点击整行直接切换选中态，不触发 `switchConversation`。
- **分组级「全选本组」**：
  - 每个时间分组标题（如 `今天`、`昨天`、`近 7 天`）右侧在管理态下展示轻量按钮 **`全选本组`** / **`取消本组`**，便于一键清理整天测试对话。
- **搜索联动**：
  - 搜索框输入变化时，自动清空已选或仅保留当前可见项，避免误删被过滤隐藏的会话（推荐：**清空已选**，与 `/knowledge` 行为一致）。
- **底栏变形为批量操作条**：
  - 底部 `长按垃圾桶确认删除 | 管理` 切换为：`已选 N 条` + `取消` + 红色 `删除`（`N === 0` 时禁用）。

### 3.3 确认弹窗与状态收敛
- 点击 `删除` 后弹出统一圆角 `Dialog`（与 `/knowledge` 删除确认弹窗风格一致）：
  - 标题：`确认删除 N 条对话`
  - 正文：展示前 3 条会话标题预览（超出显示「等共 N 条对话」），提示「删除后将同步移除对应历史记录与服务端记忆，且无法恢复」。
  - 确认按钮带 `active:scale-[0.97]` 与 `删除中...` 防重入状态。
- **边界处理**：
  - 若被删集合包含当前正在流式生成的会话，先调用 `stopStreamIfGenerating` 中止在途流。
  - 若被删集合包含 `currentConversationId`，由编排器一次性切至同模式下一条剩余会话；若已无剩余，自动新建空白草稿会话（不出现空白异常态）。
  - 成功后弹出 `sonner` Toast（`已删除 N 条对话`）并自动退出管理态。

---

## 4. 需求二：`/history` 布局升级与动效治理

### 4.1 布局重构方案
1. **顶栏去噪与合并**：
   - 移除无功能的 `文档`、`社区`、铃铛、问号按钮及无功能的 `筛选` 按钮。
   - 收敛为**两层紧凑结构**（视觉材质对齐 `/chat` 与 `/knowledge` 的轻玻璃/克制色系）：
     - **第一层（页头）**：左「生成历史 + 总数徽章」，右「视图切换（卡片 / 列表）」+「批量管理」按钮（`智能体` Tab 下隐藏）。
     - **第二层（工具条）**：左「分类 Tab 胶囊（全部 / 对话 / 语音 / 图片 / 视频 / 命理 / 智能体）」，右「搜索输入框（带一键清空按钮）」。
2. **网格策略分流**：
   - **默认 / 文本 / 混合类 Tab**（`全部`、`对话`、`语音`、`命理`）：
     - **卡片视图**：改用原生 CSS 等高网格（`grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-stretch`），卡片内容区 `line-clamp-3` 等高对齐，消除底部锯齿与批量删除时的跨列跳动。
     - **列表视图（新增）**：单行紧凑条目（类型图标 + 标题 + 摘要片段 + 模型 + 时间 + 单删按钮），便于快速扫读 70+ 条文本记录。
   - **`图片` / `视频` Tab**：保留 `HistoryMasonryGrid` 瀑布流以适配多比例媒体，但优化其重排曲线。

### 4.2 Emil Design Engineering 细节改造清单

| 改造项 | Before（现状） | After（目标） | 设计理由 |
| --- | --- | --- | --- |
| 分类 Tab 指示器 | `motion.div layoutId="activeHistoryTab"` 弹簧动画 | 纯 CSS 过渡（`transition: background-color, color 160ms var(--ease-out)`）或合成层 `translateX` | 避免 Framer Motion 布局动画在主线程繁忙时掉帧 |
| 瀑布流重排曲线 | `duration-300 ease-out` | `duration-[200ms] ease-[var(--ease-out)]`（`cubic-bezier(0.23, 1, 0.32, 1)`） | 强缓出曲线更干脆，严格控制在 300ms 以内 |
| 卡片删除按钮 hover | `md:opacity-0 md:group-hover:opacity-100` | 包裹在 `[@media(hover:hover)_and_(pointer:fine)]` 内，触屏端默认常显或走批量态 | 防止平板/触屏设备点击误触发 hover |
| 按钮按压反馈 | 删除按钮 `active:scale-90`；确认按钮无 `:active` | 统一收敛为 `active:scale-[0.97]`（卡片 `active:scale-[0.985]`） | `0.90` 过度弹跳显得轻浮，`0.95–0.98` 克制且有确认感 |
| 图片预览关闭按钮 | `group-hover:rotate-90 duration-300` | 移除旋转，仅保留背景色与 `active:scale-[0.97]`（`160ms`） | 高频关闭操作不做装饰性动画 |

---

## 5. 需求三：`/history` 批量删除交互

### 5.1 多选进入与操作
- **桌面端快捷进入**：卡片左上角在 `hover`（`@media (hover: hover) and (pointer: fine)`）时浮现勾选框；点击勾选任意 1 张卡片即进入多选态。
- **全端显式进入**：点击顶栏「批量管理」按钮进入多选态，所有可见卡片/列表行显式展示勾选框（移动端触控热区 ≥44×44px）。
- **多选态整卡可点**：处于多选态或 `selectedIds.size > 0` 时，点击卡片任意区域直接切换选中态（阻止跳转 `/chat` 或打开图片预览）；卡片呈现高亮描边与轻底色。
- **安全清空边界**：切换 Tab、变更搜索词或离开页面时，自动清空已选集合，避免误删隐藏项。

### 5.2 底部悬浮操作药丸（Floating Action Dock）
- 当 `selectedIds.size > 0` 时，从视口底部居中滑出悬浮药丸（`z-30`）：
  - 入场：`transform: translateY(100%) -> translateY(0)` + `opacity: 0 -> 1`，`200ms var(--ease-out)`；
  - 退场：`150ms var(--ease-out)`（退场快于入场）；
  - `prefers-reduced-motion: reduce` 下仅保留淡入淡出，移除位移。
- 药丸内容：`已选 N 条` · `全选当前 (M)` / `取消全选` · `取消` · 红色 `批量删除 (N)`。
- 键盘 `Esc` 立即退出多选态（0ms 无动画）。

### 5.3 统一二次确认弹窗
- 单删与批量删共用同一个圆角 `Dialog`（与 `/knowledge` 统一）：
  - 单删展示记录标题；批量删展示数量、涉及类型摘要（如「含 5 条对话、2 条语音」）与前 3 条标题预览。
  - 明确提示：「删除后将同步移除关联的对话会话/音频记录与服务端记忆，且无法恢复」。
  - 确认按钮带 `删除中...` 加载态，删除完成后弹出 `sonner` Toast 并退出多选态。

---

## 6. 技术架构与数据层改动

### 6.1 编排器补齐（`apps/web/src/stores/conversation-orchestrator.ts`）
1. **新增 `deleteConversations(ids: string[]): Promise<void>`**（供 `/chat` 侧边栏批量删除）：
   - 去重空值校验；
   - 批量 `stopStreamIfGenerating`；
   - 在移除前统一 `collectRelaySourceIds(ids)`；
   - 一次调用 `removeConversationsAndRebind(ids)`（保证当前会话被删时只切一次会话/建一次草稿）；
   - 一次调用 `useHistoryStore.getState().deleteItems(ids)`；
   - 标记跨模态接力来源失效 `markSourcesInvalidBySourceIds(sourceIds)`；
   - 一次调用 `await purgeServerMemory(ids)` 清理服务端记忆。
2. **修复 `deleteHistoryItems(ids: string[]): Promise<void>`**（供 `/history` 批量删除）：
   - 现有实现仅从 `useHistoryStore.getState().items` 筛选 `type === 'chat'`，遗漏了仅存在于 `conversationsStore` 的投影会话；
   - 改为合并 `historyStore` 中 `type === 'chat'` 的 ID 与 `conversationsStore` 中命中的投影会话 ID（去重），确保全量传播停流、指针重绑与服务端记忆清理。

### 6.2 涉及文件清单
- `apps/web/src/stores/conversation-orchestrator.ts`（新增 `deleteConversations`、修复 `deleteHistoryItems` 投影会话遗漏）
- `apps/web/src/app/chat/chat-workspace.tsx`（侧边栏管理态、原位勾选、分组全选、底栏变形、统一确认弹窗、`Esc` 快捷键）
- `apps/web/src/app/history/history-workspace.tsx`（两层紧凑顶栏、卡片/列表视图切换、多选态、Floating Dock、统一确认弹窗）
- `apps/web/src/components/history/history-masonry-grid.tsx`（动效曲线收敛为 `200ms var(--ease-out)`）
- `apps/web/src/components/history/*-history-card.tsx`（接入 `selectionMode` / `selected` / `onToggleSelect`、修复触屏 hover 与 `active:scale-[0.97]`）

---

## 7. 验收标准（QA Checklist）

### `/chat` 侧边栏批量删除
- [ ] 非管理态下，侧边栏样式与单条长按 650ms 删除行为与改动前完全一致。
- [ ] 进入管理态后，左侧图标原位切换为勾选框，会话标题无横向位移；`HoldToDeleteButton` 隐藏。
- [ ] 点击分组右侧「全选本组」仅选中该分组内会话，再次点击可取消本组选中。
- [ ] 勾选包含当前激活会话并确认删除后，自动停止流式生成并无缝切到同模式下一条会话或新建空白草稿，不报错、不白屏。
- [ ] 按 `Esc` 立即退出管理态（无延迟动画）；搜索词变更自动清空已选。

### `/history` 布局升级与批量删除
- [ ] 无功能的顶栏占位按钮与无效筛选按钮已移除，首屏可见卡片面积显著提升。
- [ ] `全部` / `对话` / `语音` / `命理` Tab 使用等高 CSS 网格且支持切换列表视图；`图片` / `视频` Tab 保持瀑布流。
- [ ] 桌面端 hover 卡片可勾选进入多选态，移动端点击「批量管理」可进入多选态，所有触控热区 ≥44px。
- [ ] 多选态点击卡片任意区域只切换勾选、不跳转 `/chat` 或弹预览；底部悬浮药丸不引发页面内容跳动。
- [ ] 批量删除包含「仅在 `conversationsStore` 的投影对话」和「语音记录」时，两侧数据、服务端记忆与接力来源均同步清理。
- [ ] `智能体` Tab 下自动隐藏批量管理入口；切换 Tab 或搜索词时清空已选。
- [ ] 补齐编排器 `deleteConversations` / `deleteHistoryItems` 单测与前端组件交互测试，通过 `tsc --noEmit` 与 `vitest run`。

---

## 8. 建议实施排期

1. **Phase 1（编排层 + `/chat` 侧边栏批量删除）**：改动集中、风险可控，上线后可立即清理 `/chat` 中堆积的测试会话。
2. **Phase 2（`/history` 布局重构 + 动效治理 + 批量删除）**：在 Phase 1 编排器能力就绪后，统一完成 `/history` 的视图升级与悬浮批删。
