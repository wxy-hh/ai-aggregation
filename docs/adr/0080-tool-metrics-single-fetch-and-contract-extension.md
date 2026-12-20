# 0080. 工具观测指标单次取数与列表按需扩展契约 (Tool Metrics Single-Fetch & Opt-In List Extension)

- **状态**：已接受
- **日期**：2026-12-08
- **范围**：`apps/web/src/app/tools/page.tsx`、`apps/web/src/app/knowledge/page.tsx`、`apps/web/src/app/api/agent-tools/route.ts`、`apps/web/src/app/api/agent-tools/[id]/stats/route.ts`、`apps/web/src/app/api/agent-tools/_lib/`、`apps/web/src/lib/api/agent-tools.ts`、`apps/web/src/app/tools/_components/tools-section.tsx`、`apps/web/src/app/tools/_components/tool-card.tsx`、`apps/web/src/app/tools/_components/tool-logs-drawer.tsx`
- **来源**：本次 `/grill-with-docs` 拷问后的 6 项决策
- **关联**：**沿用**同功能区既有契约风格 —— `/api/mcp-servers?includeEnabledTools=1` 的「同一路由、按需附加数据」先例；**ADR-0041** 的 `pending_approval` 中间态语义；**ADR-0079** 的「区分真实故障与事实为零」诚实呈现纪律

---

## 背景 (Context)

用户报告两个现象：工具页的加载指示器出现在页面左侧中部且与全局加载态视觉冲突；页面刷新后显示「请求过于频繁，请稍后再试」。

两个现象经本地 dev 环境（`localhost:3030`，ego-browser 可见窗口）实测复现，根因均已确认：

**一、加载指示器偏左。** `tools/page.tsx` 与 `knowledge/page.tsx` 的 `dynamic()` 占位写作 `flex min-h-[60vh] items-center justify-center`，且 AppLayout 位于占位**外层**——占位因此渲染进 `AppLayout` 的 `<main className="relative flex min-h-screen flex-1 ...">` 之内。`main` 是 row 方向 flex，占位作为 flex item 宽度塌缩为内容宽（实测 32px），`justify-center` 在塌缩宽度内不产生位移，占位贴 `main` 左缘（即侧边栏右缘），高度被 stretch 至满屏而使 `items-center` 生效 → 呈现为「左边中间」。其余页面（chat / image / video / voice / history / home）把 `dynamic` 放在 AppLayout **之外**，占位自带全屏高度与页面底色，结构上不存在此问题。

**二、429 为结构性扇出，而非阈值偏小。** 限流桶 `agent-tools:crud`（30 次 / 60 秒，按 userId）被列表、每工具 stats、logs、draft 与全部写操作共用。工具页单次刷新发出 1 次列表 + N 次 stats（N = 工具数），开发态 React StrictMode 双跑 effect 再翻倍；实测 4 个工具时单次刷新 10 次，连刷 5 次后 Redis 计数达 34，列表请求自第 3 次刷新起返回 429。写操作与读操作因此互相挤占同一配额——写操作防线被读流量间接放宽，且工具越多单次刷新消耗越多（上限 10 个工具时生产环境单次刷新 11 次、约 2 次刷新即触限）。

**三、N+1 是接线缺失，不是设计意图。** `ToolCard` 与 `ToolLogsDrawer` 均已声明 `initialStats?: AgentToolStats | null` prop，且 `ToolCard` 的取数 effect 首行即 `if (initialStats !== undefined) return;`——「父级统一取数后下发、子组件不再自取」的接缝**已预留但从未接线**（`ToolsSection` 渲染 `<ToolCard>` 时未传该 prop）。

**四、聚合实现存在无上限加载。** 单工具 stats 端点对每个工具执行 `prisma.webhookToolCall.findMany`（**无 limit**，全量拉取该工具全部调用记录）后在内存聚合。工具数 N 即 N 次全量拉取。

---

## 决策 (Decisions)

### 1. 消除 N+1：工具指标随列表一次取回

工具列表响应按需携带聚合指标，卡片不再各自发起 stats 请求。

- **`GET /api/agent-tools` 增加 `?includeStats=1` 开关**，携带时返回 `data: { tools: [...], stats: { [toolId]: AgentToolStats } }`；不带该参数时响应与现状完全一致。
- 指标以**独立 map** 承载而非内联进工具对象：工具对象形状不变，`SanitizedAgentTool`（`schemas/agent-tool.schema.ts`）不增字段，chat 页 `chat-input.tsx` / `session-tools-panel.tsx` 两个调用点及其测试零改动。
- `ToolsSection` 建立 `statsById` 索引，经**已预留**的 `initialStats` prop 下发给卡片与调用记录抽屉。
- **单次刷新 /tools 的请求数由 `1 + N` 降为 1**（开发态 StrictMode 下由 `2 + 2N` 降为 2）。同一限流桶下的刷新余量由约 3 次提升至约 30 次，**限流阈值与桶划分一律不动**——写操作防线未被放宽一分。

### 2. 指标口径逐字段一致，且由单一实现保证

列表与单工具两条路径的指标必须逐字段一致，一致性由代码结构保证而非约定或测试断言。

- 抽取**共享聚合模块**（置于 `app/api/agent-tools/_lib/`），`GET /api/agent-tools/[id]/stats` 与列表端点**均调用它**；单工具端点因此不再自行实现聚合。
- 口径原样继承既有实现（`[id]/stats/route.ts`），逐条锁定：
  - `totalCalls`：**含** `pending_approval`；
  - `successRate`：分母为**已结算**计数（**排除** `pending_approval`，**计入** `skipped` 与 `blocked`），分子为 `outcome === 'success'`；
  - `avgDurationMs`：仅对**已结算**记录取均值；
  - `lastCalledAt`：全部记录的 `createdAt` 最大值（**含** `pending_approval`）；
  - `lastErrorSummary`：**最近一条「已结算且非 success」**记录（`skipped` / `blocked` 亦为候选，展示为「最近失败」）。
- `pending_approval` 的排除规则源自 **ADR-0041**：等待用户确认的中间态不是调用结果，不计入成功率与平均耗时的分母。

### 3. 聚合下沉到数据库层，`lastErrorSummary` 用 `DISTINCT ON`

- 五个字段中的四个由**一次** `prisma.groupBy([toolId, outcome], _count, _avg(durationMs), _max(createdAt))` 得出：`totalCalls` 为各 outcome 计数之和，`successRate` 为 success 计数除以已结算计数，`avgDurationMs` 为各已结算 outcome 的**加权**平均，`lastCalledAt` 为各 outcome `_max` 的最大值。
- `lastErrorSummary` 需「每个工具最近一条已结算且非 success 记录」，`groupBy` 无法表达组内明细，采用 Postgres `DISTINCT ON (tool_id) ... ORDER BY tool_id, created_at DESC` 原始 SQL（结果行数恰为工具数）。
- 顺带消除单工具 stats 端点既有的**无 limit 全量加载**：改为聚合查询后，调用记录不再整体载入内存。

### 4. 「指标不可得」与「零调用」是两种不同事实

- 聚合失败时，**工具列表照常返回**（配置管理这一主功能不受观测附属功能故障影响），指标载荷整体标记为不可得；卡片显示**「指标暂不可用」**。
- 某工具确实无调用记录时显示**「暂无调用数据」**（沿用既有文案与既有测试断言）。
- 该区分沿用项目在评测域已确立的同口径纪律（GLOSSARY `UnmeasurableMetric`：不可计算不得以任何数值替代），并修正既有实现的缺陷——原先卡片将 stats 取数失败静默吞掉（`tool-card.tsx` 空 `catch`），使「取不到」与「真的没调用过」在界面上不可区分。
- 卡片级「加载指标中…」中间态随内联取数成为死代码，一并清除。

### 5. 加载占位留在 AppLayout 内层，仅修正占位自身

- 保持 AppLayout 位于外层（侧边栏在加载期间仍可见），占位补足宽度使其撑满 `main` 内容盒并水平居中；同时按全局规格统一尺寸、配色与「加载中...」文案。
- `knowledge/page.tsx` 的占位与 `tools/page.tsx` **逐字相同**，属同一缺陷，一并修正。

### 6. 范围封闭在两处占位与观测取数重构之内

- 触及文件：两个页面的占位、列表路由、共享聚合模块、单工具 stats 路由、前端 API 层的取指标入口、三个工具组件、相应测试。
- **chat 页零改动**（`fetchAgentTools()` 签名不变）、MCP 侧不动、限流阈值与桶划分不动。
- 对话页 `chat-input.tsx` 与 `session-tools-panel.tsx` 各调一次 `fetchAgentTools()`（同桶 2 次/开面板）**不在本次范围**：与本次 429 无关（触发点为 /tools 刷新），收敛需将 agent 模式下的工具列表提升为跨组件共享来源，属独立重构。
- 只读路径拆独立限流桶**不在本次范围**：决策 1 完成后读路径仅占 1 次额度，拆桶收益已大幅缩水，而它是新增配置而非做减法。

---

## 影响与权衡 (Consequences)

### 正向收益

1. **429 根除且防线未松**：刷新余量提升一个数量级，限流阈值与写操作配额完全未动。
2. **指标口径结构性统一**：共享模块使列表与单查不可能漂移；此前两处各自实现，漂移风险由测试断言承担。
3. **观测故障与主功能解耦**：聚合失败不再让工具配置页整体不可用，且「不可得」不再被呈现为「零调用」。
4. **数据库负载下降**：由 N 次无 limit 全量拉取改为一次聚合查询加一次 `DISTINCT ON`。
5. **加载指示器归位**：从「左侧中部」回到内容区居中，且与全局加载规格一致。

### 负向代价

1. **列表路由变重**：`?includeStats=1` 时需执行聚合查询与原始 SQL。
2. **引入 Postgres 专有原始 SQL**：`DISTINCT ON` 绕过 Prisma 类型系统，可移植性下降。
3. **契约扩展**：列表端点新增查询参数与响应字段，虽为 additive，仍需同步更新客户端类型与测试。
4. **卡片新增一态**：「指标暂不可用」需文案、样式与测试。
5. **`totalCalls` 语义含混**：计入待审批记录，与「实际执行次数」不等价，沿用既有实现而非修正。

### 明确否决的备选方案

| 备选 | 否决理由 |
| --- | --- |
| **只调限流阈值**（如 30 → 60） | 不碰结构，读路径扇出仍在、工具数增长后复发；且写操作防线被一起放宽。仅把问题推后。 |
| **给只读路径拆独立限流桶** | 属新增配置而非做减法；决策 1 完成后读路径仅占 1 次额度，收益已大幅缩水。 |
| **新增批量端点 `GET /api/agent-tools/stats`** | 列表契约零变更，但多一次往返与一个新端点；与 `includeEnabledTools=1` 先例同构的 `includeStats=1` 已能达成同等效果。 |
| **列表端点无条件内联 stats** | chat 页两个调用点并不需要指标，却要白付聚合成本与响应体膨胀。 |
| **废弃单工具 `/stats` 端点** | 破坏性删除公共契约；抽屉的刷新能力退化为列表快照，口径变陈旧。 |
| **纯 Prisma 取 `lastErrorSummary`**（`findMany` 拉全部失败记录后 JS 去重） | 行数无界，正是本次要消除的无上限加载模式。 |
| **聚合失败即整体失败（列表 500）** | 把可观测性故障升级成主功能故障——今天 stats 挂了工具照样可用。 |
| **沿用现状静默降级** | 把「取不到」呈现成「没有」，沿用既有误导口径，与项目诚实呈现纪律相悖。 |
| **收敛对话页重复列表拉取** | 与本次 429 无关，需跨组件共享来源的独立重构，不在范围。 |

---

## 关联实现约束（供 spec 引用，非本 ADR 的决策内容）

- **限流机制细节**：`RateLimiter.check`（`packages/shared/src/rate-limit.ts`）**先 zadd 再判超限**，被拒的请求同样计入窗口并刷新 expire——点击「重试」会加剧超限；`AbortController` 取消请求**不减少**限流消耗（服务端已计数），只有真正少发请求才有效。
- **StrictMode 双跑**：仅开发态成立，生产环境单次刷新为 1 次列表请求。
- **既有接缝**：`ToolCard` 与 `ToolLogsDrawer` 的 `initialStats` prop 及 `ToolCard` 取数 effect 的 `if (initialStats !== undefined) return;` 守卫为本次接线所依赖的前置设计。
- **既有先例**：`/api/mcp-servers?includeEnabledTools=1` 的按需扩展载荷风格（`includeEnabledTools` 参数校验在路由内读取并分流返回体）。
- **`main` 的 flex 方向**：`AppLayout` 的 `main` 为 row 方向 flex，其直接子元素宽度塌缩为内容宽——任何置于其内的居中式占位都必须显式给宽度。
- **待 spec 阶段确认的事项**（不得以已定论形态流入实现）：`DISTINCT ON` 原始 SQL 的具体写法与索引效果；聚合模块在「单工具」与「批量」两种入参形态下的复用边界；`statsAvailable` 标志位在响应体中的确切字段名与缺省语义。
