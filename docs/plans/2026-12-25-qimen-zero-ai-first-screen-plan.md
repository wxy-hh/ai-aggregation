# 奇门遁甲「首屏零 AI + 追问调 AI」优化实施方案

- **日期**：2026-12-25
- **范围**：`packages/shared`、`apps/web/src/app/api/destiny/qimen/`、`apps/web/src/app/api/destiny/copilot/`、`apps/web/src/lib/destiny/`、`apps/web/src/app/destiny/`
- **参考开源项目**：
  - [`perfhelf/bigfishmarquis-qimen`](https://github.com/perfhelf/bigfishmarquis-qimen)（纯 TypeScript · MIT · 零依赖：四层排盘、拆补/茅山/置闰三法、81 格局与古籍断语、十干克应、用神体系、值符克应、入墓/击刑/门迫）
  - [`arc119226/qimen_dunjia`](https://github.com/arc119226/qimen_dunjia)（纯函数式 `patterns.js` 判定层架构参考）
  - [`oceanjustinlin/qimen`](https://github.com/oceanjustinlin/qimen)（「正本不动、一局一解、按局流式追问」交互范式参考）

---

## 1. 背景与核心目标

### 1.1 现状盘点与痛点
1. **排盘层要素偏薄、存在硬编码**：
   - `packages/shared/src/qimen-chart.ts` 依赖无类型声明的第三方库 `qimen-dunjia` + `lunar-javascript`（文件顶部带 `// @ts-nocheck`），仅支持基础时家拆补法。
   - **缺失核心断局要素**：未计算**地八神、暗干支、寄宫（天禽寄天芮）、入墓、击刑、门迫**；`pattern` 仅拼接 `"天盘干+地盘干"` 字符串，未识别十干克应与 81 格局；未按问事分类（`question.category`）自动取用神；局势评分 `score: 75` 为写死常量。
2. **首屏链路最重、既耗 Worker 又耗 Token**：
   - `apps/web/src/app/api/destiny/qimen/analyze/start/route.ts` 每次起局强制校验 `apps-worker` 心跳，并将 `strategyOverview`（8192 tokens）、`timingWindows`（4096 tokens）、`chartSummary`（4096 tokens）三个任务塞入 BullMQ（`qimenSectionQueue`），由 Worker 发起 **3 路大模型调用**写回 Redis，前端 `qimen-session.ts` 轮询拉取，单次等待 30–60 秒且依赖后台队列可用性。
3. **奇门专属追问链路尚未建立**：
   - 目前 `/api/destiny/copilot/route.ts` 仅支持八字，用户起完局后无法针对自己的具体事件背景继续追问，只能靠首屏一次性大而全地调用 3 路 AI。

### 1.1.1 定局错误（2026-12-27 核实，重构时必须修）

以下问题在 `packages/shared/src/qimen-chart.ts` 现有代码中。替换排盘内核不会自动解决前两项，因为它们出在传给定局的时间上。

1. **节气比较用了真太阳时**：`calculateJu` 拿修正后的出生地真太阳时与节气时刻（北京时间）比较。应按北京时间（已扣夏令时、未做真太阳时修正）判节气；时干支仍按真太阳时。
2. **取节气前丢掉了分钟**：`Solar.fromYmdHms(..., correctedHour, 0, 0)` 把起局时间截到整点。
3. **标称拆补法，实现是按天数切三元**：`yuan = min(floor(daysSinceJieQi / 5), 2)` 从交节起每 5 天一元，更接近茅山法。拆补法按符头（甲、己日）的地支定元：子午卯酉上元，寅申巳亥中元，辰戌丑未下元（[说明](https://mingge.org/compendium/qimen/method)）。例：2000-02-04 是壬辰日，符头己丑，属下元，交立春后按拆补法应为阳遁 2 局，现有代码给出 8 局。该例按通行口诀推算，未对拍参考实现；超神接气的处理各家不同，重构时须先定口径，不要直接当作验收期望值。

前两项实测（2000 年立春，北京时间 20:40:24）。交节后应按立春定局；仍给出大寒的 6 局即为节气取错，记「错」。表中「对」只表示节气取对，元是否正确见第 3 项：

| 起局时刻 | 不带经度 | 上海 | 成都 | 乌鲁木齐 |
| :--- | :--- | :--- | :--- | :--- |
| 交节后 5、15 分钟 | 错 | 错 | 错 | 错 |
| 交节后 30、90 分钟 | 对 | 对 | 错 | 错 |
| 交节后 150 分钟 | 对 | 对 | 对 | 错 |

P0 验收须增加：交节前后分钟级边界用例（含偏离东经 120° 较远的城市）；拆补法与茅山法各自的定元用例。

另：上文提到的真太阳时与夏令时接入已由 ADR-0092 完成（`resolveBirthTime`）。八字侧的同类修复见 ADR-0093。

### 1.2 奇门与紫微/八字的产品差异与切分原则
- 紫微与八字是**定盘（看一生格局）**，奇门是**问事局（一事一局）**，用户通常带着分类与具体事件（如“这个合作能签吗”）。
- 因此奇门的「首屏零 AI + 追问调 AI」切分原则为：
  - **首屏零 AI（0 Token、毫秒级出局、不依赖 Worker）**：用 `bigfishmarquis-qimen` 算出完备九宫 + 81 格局 + 十干克应 + 入墓/击刑/门迫 + **按 `question.category` 自动取用神与日干/时干主客生克**，确定性生成动态评分、`strategyOverview`、`timingWindows`、`chartSummary` 全部首屏内容。
  - **追问按需调 AI（针对具体事件文本做“一事一断”）**：当用户需要结合自己写的具体现实背景（如“甲方压价 20% 要不要接”）做深度权衡或连续追问时，才调用 `/api/destiny/copilot`（奇门分支），把确定性算出的用神宫、主客生克、81 格局、十干克应与入墓/击刑/门迫作为唯一事实源喂给大模型。

---

## 2. 目标架构总览

```text
用户输入（起局时间 + 经纬度 + 问事分类 + 具体问题）
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 1: 鲲侯奇门排盘与全要素引擎（纯 TS，MIT，零依赖）      │
│  - 统一真太阳时（复用 shared 的 NOAA + 1986–1991 夏令时）  │
│  - 支持时家拆补 / 茅山 / 置闰（默认拆补），移除 @ts-nocheck │
│  - 九宫天地盘干 + 九星 + 八门 + 八神 + 地八神 + 暗干支     │
│  - 天禽寄宫 + 空亡 + 驿马 + 入墓 / 击刑 / 门迫标记         │
│  - 81 格局自动识别 + 十干克应 + 值符克应 + 用神体系        │
└──────────────────────────────────────────────────────────┘
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 2: 奇门确定性断局与三分区合成器（0 AI / 0 Token）     │
│  - 按 question.category 锁定用神宫位 + 日干(主)/时干(客)关系│
│  - 动态评分模型（替换写死的 score=75）                     │
│  - 同步合成：strategyOverview / timingWindows / chartSummary│
│  - 直接落 Redis（或同请求返回），彻底摆脱首屏 Worker 依赖   │
└──────────────────────────────────────────────────────────┘
        │
        ├─► 首屏毫秒级渲染完整九宫盘面与三分区解读（不扣配额）
        │
        ▼（仅用户针对具体事件背景点击追问 / 深度合参）
┌──────────────────────────────────────────────────────────┐
│ Layer 3: 按需 AI 追问（/api/destiny/copilot 奇门分支）     │
│  - 注入九宫全要素 + 用神宫 + 主客生克 + 81格局 + 十干克应  │
│  - 支持 focusPalace（追问某宫）/ 具体问事背景深度推演      │
│  - 复用 QuotaSession 计费 + SSE 流式输出                  │
└──────────────────────────────────────────────────────────┘
```

---

## 3. 分优先级实施计划

### P0：替换奇门排盘内核与全要素升级（最高优先级 · 预计 1–2 天）

> **目标**：彻底替换无类型声明的 `qimen-dunjia`，引入纯 TS 零依赖的 `bigfishmarquis-qimen`（MIT）核心引擎，补齐入墓/击刑/门迫/暗干/81 格局/十干克应，移除 `// @ts-nocheck` 和写死的 `score: 75`。

#### 要做什么
1. 移植 `perfhelf/bigfishmarquis-qimen` 的时家排盘（拆补/茅山/置闰）、九宫全要素与 81 格局/十干克应/用神判定模块。
2. 统一接入 `packages/shared` 的真太阳时 + 中国 1986–1991 历史夏令时校准。
3. 扩展 `QimenAnalysisBaseResult` / `QimenBoardCell` 共享类型，保持向后兼容。

#### 怎么做
| 改动项 | 目标文件 | 具体实现 |
| :--- | :--- | :--- |
| **移植排盘内核** | 新增 `packages/shared/src/qimen/`（`chaibu.ts`、`maoshan.ts`、`zhirun.ts`、`shijia.ts`、`patterns.ts`、`yongshen.ts`） | 移植 `bigfishmarquis-qimen` 核心源码（保留 MIT 版权注释），替换 `qimen-chart.ts` 中对 `qimen-dunjia` 的调用并删除 `// @ts-nocheck`。 |
| **补齐九宫全要素** | `packages/shared/src/qimen-types.ts`、`qimen-chart.ts` | 在 `QimenBoardCell` 追加可选字段：`earthGod?`（地八神）、`hiddenStem?`（暗干）、`isTomb?`（入墓）、`isPunishment?`（击刑）、`isDoorPressure?`（门迫）、`tenStemPattern?`（十干克应名称/吉凶/断语）、`patterns?`（命中的 81 格局列表）。 |
| **按分类取用神 + 动态评分** | 新增 `packages/shared/src/qimen/yongshen.ts`、`scoring.ts` | 1. 映射 `question.category` → 核心用神（如事业→开门、求财→生门/戊、感情→六合/乙庚、合作→日干与时干/值符值使、出行→景门/马星、健康→天芮/乙奇）。<br>2. 计算日干宫（求测人）与时干宫（所问之事）、用神宫的五行生克比和 + 门迫/击刑/入墓/空亡加减分，输出 0–100 动态 `score`（替换硬编码 `75`）。 |
| **真太阳时对齐** | `packages/shared/src/qimen-chart.ts` | 复用与八字/紫微统一的真太阳时 + 夏令时函数，确保跨日边界时 `datetime` 的日期与时辰同步推进。 |

#### 验收标准（DoD）
- `packages/shared` 全量通过 `tsc --noEmit`，不再存在 `// @ts-nocheck`。
- 新增 `qimen-chart.test.ts`：覆盖拆补/茅山/置闰三法、入墓/击刑/门迫标注、81 格局与十干克应命中、不同 `question.category` 的用神定位与动态评分差异。

---

### P1：首屏零 AI 三分区合成器与去 Worker 化改造（核心目标 · 预计 1.5–2 天）

> **目标**：首屏三分区（`strategyOverview`、`timingWindows`、`chartSummary`）全部改为本地确定性合成，**砍掉首屏 3 路大模型调用与 BullMQ Worker 强依赖**，实现 0 Token、毫秒级完整出局。

#### 要做什么
1. 新建奇门本地三分区确定性合成引擎（严格满足现有 `qimenStrategyOverviewSchema`、`qimenTimingWindowsSchema`、`chartSummary` 契约）。
2. 改造 `/api/destiny/qimen/analyze/start/route.ts`：同步计算 `baseResult` + 三分区并一次性写入 `QimenAnalysisStore`（不再入队 `qimenSectionQueue`，不再阻断于 `workerHealthy` 503 检查）。
3. 前端 `qimen-session.ts` 零破坏兼容（首次拉取 `sections/*` 直接 200 返回，无需 1500ms 反复轮询）。

#### 怎么做
1. **新建 `packages/shared/src/qimen/local-report.ts`**：
   - **`buildLocalStrategyOverview(chart, input)`**：
     - 结合用神宫位、日干/时干生克比和（比和/生扶主顺、克泄/门迫/击刑/入墓/空亡主阻）、81 格局与十干克应断语，输出结构化 `strategyOverview`（核心判断、优势有利面、风险阻力面、运筹行动建议）。
   - **`buildLocalTimingWindows(chart, input)`**：
     - 基于奇门应期规则（用神宫地支/对冲/填实/冲空/马星动/值使门落宫）生成 2–4 个确定性时间/方位窗口（贴合 `input.question.outputLength` 的 `brief=2 / detailed=4` 契约）。
   - **`buildLocalChartSummary(chart, input)`**：
     - 浓缩局数、值符值使、主客生克、核心格局、用神状态为 120–240 字精炼总评。

2. **改造 `apps/web/src/app/api/destiny/qimen/analyze/start/route.ts`**：
   - 移除首屏强依赖的 `workerHealthy` 503 拦截与 `qimenBaseQueue` / `qimenSectionQueue` 3 路入队，同时移除首屏强制的 `billingRequestId` 扣费校验（首屏免费零 AI）。
   - 在 `start` 请求内同步执行：
     ```ts
     const chart = computeQimenChart({ datetime, longitude, chartMethod, category });
     const localSections = buildLocalQimenSections(chart, parsed.data);
     await store.saveBaseResult(analysisId, chart);
     await store.saveAllSectionResults(analysisId, localSections);
     ```
   - 保持返回 `{ success: true, analysisId }`（并可选附带 `instant: true` 或直接内联返回数据以进一步省去 4 次 GET 往返），老的 `sections/[sectionKey]` 接口仍从 Redis 直接返回 `200 completed`，前端 `qimen-session.ts` 零破坏兼容。

3. **前端盘面增强**：
   - 在九宫格单元格上直观展示**入墓 / 击刑 / 门迫**微型警示徽章，点击某宫展示该宫的**十干克应断语、命中的 81 格局、暗干与地八神**。

#### 验收标准（DoD）
- 关闭 `apps/worker` 后仍可正常完成奇门起局与全部分区展示，端到端耗时 **< 300ms**，0 LLM 调用、0 Token 消耗。
- 三个分区的输出 100% 通过 `qimenStrategyOverviewSchema` 与 `qimenTimingWindowsSchema` 校验；`qimen-session.test.ts` 与 `qimen-history.test.ts` 全绿。

---

### P2：打通奇门「追问调 AI」一事一断闭环（核心闭环 · 预计 1.5 天）

> **目标**：把大模型用在奇门真正不可替代的场景——结合用户的**具体现实问题描述**（如具体谈判条件、人际细节、多方案抉择），基于确定性盘局做流式深度决策推演。

#### 要做什么
1. 扩展 `/api/destiny/copilot/route.ts` 支持 `discipline: 'qimen'`。
2. 前端奇门结果页接入追问面板 + 「针对当前问题做 AI 深度一断」一键入口。

#### 怎么做
1. **后端接口升级**（`apps/web/src/app/api/destiny/copilot/route.ts`）：
   - `RequestSchema` 扩展：
     ```ts
     discipline: z.enum(['bazi', 'ziwei', 'qimen']).default('bazi'),
     qimenChart: z.any().optional(),      // 含九宫全要素、81格局、十干克应、用神、主客生克
     qimenQuestion: z.object({
       category: z.string(),
       text: z.string(),
     }).optional(),
     focusPalace: z.string().optional(),  // 追问特定宫位（如「巽四宫」）
     ```
   - 新增 `buildQimenCopilotMessages`：
     - **System Prompt（奇门专用）**：声明盘局、用神、81 格局、十干克应与入墓/击刑/门迫已由本地算法确定，**严禁重排盘或更改门星神位置**；要求紧扣用户的具体问事背景，以主客生克与用神状态为主线，给出清晰、克制、可落地的决策参考与风险提示（禁止迷信与绝对化承诺）。
     - 复用现有 `QuotaSession` 计费与 SSE 流式输出。

2. **前端追问交互**（参考 `oceanjustinlin/qimen`「正本不动、按局追问」）：
   - 在奇门结果页顶部显著位置提供一键按钮：**「结合我的具体问题，让 AI 深度解局」**（自动把用户表单里填写的 `question.text` 作为首条追问发送，按需扣费）。
   - 右侧/底部提供连续追问对话区 + 高频追问芯片（如「如果我主动推进 vs 观望等待，哪边更有利？」、「这个局里最需要避开的人或时间点是什么？」、「点击某宫：重点解读该宫克应」）。

#### 验收标准（DoD）
- 未点击 AI 解局/追问时，整次奇门起局 0 Token 消耗；点击追问后，AI 回答准确引用用神宫、十干克应、81 格局与门迫/击刑/入墓，不与首屏结论冲突。
- 计费日志 `action: 'destiny-copilot'` 正常记录与释放。

---

### P3：高阶起局法与运维清理（可选 · 预计 1 天）

1. **表单开放起局流派选择**：在奇门高级设置中开放 `拆补法（默认）/ 茅山法 / 置闰法` 切换，直接透传给 `bigfishmarquis-qimen`。
2. **清理冗余异步设施**：确认零 AI 首屏稳定运行后，评估下线不再使用的 `qimenBaseQueue`、`qimenSectionQueue` 及 `apps/worker` 中对应的奇门消费逻辑，降低部署与运维复杂度。
3. **跨学科共享收口**：至此，紫微、八字、奇门三学科全部统一为「`packages/shared` 共享真太阳时/夏令时 + 本地确定性引擎秒出首屏 + `/api/destiny/copilot` 统一按需追问」。

---

## 4. 关键风险与应对

| 风险点 | 影响 | 应对方案 |
| :--- | :--- | :--- |
| **用户写了详细问事文本，但首屏规则未逐字回应** | 用户可能感觉首屏没有直接回答他的个性化细节 | 首屏明确展示「盘局格局 + 分类用神定调」，并在结果页顶部高亮「结合您的具体问题做 AI 深度一断」主 CTA，一键把 `question.text` 送入流式追问，预期清晰且转化自然。 |
| **旧前端依赖 4 次 GET 轮询接口** | 直接删掉 `sections/*` 接口会导致前后端联调成本升高 | P1 阶段保留 `start` + `sections/*` 路由契约，只是在 `start` 里同步写完 Redis，前端零改动即变毫秒秒出；后续再视需要合并为单次 POST 响应。 |
| **老历史记录字段缺失** | 回放旧奇门历史记录时无 `earthGod` / `isTomb` / `patterns` | 所有新增字段均为可选（`?`），UI 做空态兼容；对旧记录追问时服务端可按 `datetime` 即时重算全要素盘面补齐上下文。 |
| **开源协议合规** | 引入第三方代码需遵循许可证 | `perfhelf/bigfishmarquis-qimen` 为 **MIT** 协议，移植时保留原版权与许可声明即可。 |

---

## 5. 推荐执行顺序（三学科总节奏）

1. **第一站：紫微斗数**（已启动）— 跑通「零 AI 首屏 + `copilot` 追问」完整样板，顺手把 `dst-cn.ts` 与真太阳时校准沉淀到 `packages/shared`。
2. **第二站：八字测算** — 复用共享真太阳时与 `copilot` 追问交互范式，补齐身强弱/格局/喜用神并切零 AI 首屏。
3. **第三站：奇门遁甲** — 接入 `bigfishmarquis-qimen`（MIT）替换 `qimen-dunjia`，首屏同步化摆脱 Worker 强依赖，并接入统一的 `/api/destiny/copilot` 奇门分支。
