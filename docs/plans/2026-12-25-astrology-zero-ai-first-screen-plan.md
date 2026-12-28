# 星座寰宇「首屏零 AI + 追问调 AI」优化实施方案（ADR-0095 定稿版）

- **初稿日期**：2026-12-25
- **首次修订**：2026-12-27（星历对拍、规则审计、空宫压测与零 AI 原型实测修订）
- **定稿修订**：2026-12-28（经 `/grill-with-docs` 17 组问答逐项拍板，全面改写以对齐 **ADR-0095**，取代此前所有待定表述）
- **权威决策依据**：`docs/adr/0095-astrology-zero-ai-first-screen-and-follow-up.md`（ADR-0095）与根目录 `GLOSSARY.md`（含 `星盘民用时间` 等词条）。本文与 ADR-0095 冲突时以 ADR-0095 为准；原草案设想的「新建 ADR-0094」因 0094 已被奇门占用而作废，本方案决策记录编号为 **ADR-0095**。
- **范围**：`apps/web/src/lib/astrology/`、`apps/web/src/lib/utils/sse.ts`、`apps/web/src/app/api/destiny/astrology/`、`apps/web/src/app/destiny/_components/astrology/`、`apps/web/src/stores/`、`apps/web/next.config.ts`、`.claude/agents/astrology-reviewer.md`

## 开源工具选型与协议红线

- **首选星历内核**：[`@astrologer/ephemera@1.3.0`](https://github.com/intellecat/ephemera)（MIT，`Copyright (c) 2026 Intellecat`，保留 LICENSE 说明；零运行时依赖；ESM；内置 JPL DE440 1″ 与凯龙的 `ephemeris-1as-chiron.wasm` 约 254KB）。实测 `0.033ms/盘`、十星最大误差 `0.010′`、凯龙 `0.008′`、真北交 `0.041′`、极圈 ASC 与 Swiss Ephemeris `0°` 偏差。
  - 已核实包源码事实：`createEphemeraSync({ module: '1as-chiron' })` 默认 `data: []` 即可工作，**数据已内置在 `.wasm` 中，不需要外部 `.bin` 文件**（`eph-1as-chiron.bin` 只是可选外部表，不追踪）。
- **纯 JS 备选星历**：[`celestine@0.10.2`](https://github.com/Anonyfox/celestine)（MIT）。**仅**在 Next.js 15 standalone 产物 `.wasm` 追踪确实无法修复时切换；切换时必须补其极圈 ASC `180°` 反转修正测试，禁用其自带 `summary`/`patterns`，并回写 ADR-0095 与本文。
- **算法思路参考（不引依赖）**：`heavyblotto/caelus`（MIT，仅借鉴格局极大抑制与尊贵度表思路，不引入包与 `data/`）。
- **协议红线**：
  - `swisseph-wasm`、`openastrology-library`、`stellium` 受 **AGPL-3.0** 约束，**严禁进入 `package.json`、lockfile 与生产/测试运行时**。`swisseph-wasm` 仅在外部沙箱离线生成金样 JSON fixture 入库，仓库内单测只读 JSON 对拍 `< 0.5′`。
  - `natalengine` 有漏星 Bug 且硬绑 MCP SDK，排除。

---

## 1. 背景与已确认的实测硬伤

### 1.1 现状硬伤（全部经代码或离线实测核实）

1. **首屏重模型慢链路**：`apps/web/src/app/api/destiny/astrology/report/route.ts` 推送 `chart-facts` 后调 `streamModel`（`maxTokens=8000`、`temperature=0.7`、`timeout=300s`）并走 `QuotaSession.reserve` 扣配额；外层套 `createReportHandler` 硬编码 SSE 输出。前端叠加 `astrology-ritual.tsx` 写死的 `WINDOW_END_AT = 3200ms` 仪式窗，以及 `interpretation-unavailable(reason='model'|'quota')`、`retryInterpretation`、`astrology-interpretation-notice.tsx` 与 SSE 分区扫描胶水。
2. **星历与时间换算硬伤**：
   - `circular-natal-horoscope-js@1.1.0`：Placidus 宫头最大误差 `52.81′`、凯龙偏差 `44.69′`、平北交与真北交差 `28.25′`，单盘约 `148.96ms`，连带 `moment`/`moment-timezone`/`tz-lookup` 约 `9.24MB`。
   - `chart-engine.ts` `originForUtcInstant` 经 `tz-lookup` 反查时区再表达本地时间：`1988-09-11 01:30` 上海第 2 次出现（UTC `17:30Z`）被算成第 1 次（`16:30Z`），ASC 偏差 `771.96′`（`12.87°`）、MC 偏差 `980.43′`（`16.34°`）。
   - `astrology-mappers.ts` `mapFormToAstroProfile` 用 `new Date(Date.UTC(year, month - 1, day, 4, 0, 0))` 固定探测偏移，导致洛杉矶/纽约/上海夏令时切换日偏移错误；`localTimeDisambiguation` 写死 `null`。
   - `formatDegreeMinute(29.999)` 输出 `"29°60′"`；`placementStability({ min: 29.55, ... })` 因 `Math.round(29.55) === 30` 误判稳定并输出 `30°`。
3. **行运筛选倒挂与漏检**：`transit-selection.ts` 用 `orbLimit - swept/2` 估算紧密度（`TRANSIT_DAILY_MOTION`），金样盘 Top 8 被月亮全占，真实 `minOrb = 0.722°` 的土星拱木星落选；按日采样 + 合相 `delta` 恒非负导致近地点月亮在 `2°` 容许度下漏检 `1/7`。`startOfNaturalWeekUtc` 按 UTC 周一 00:00 切周，与 `formatWeekRange` 按城市时区格式化口径错位。
4. **空宫失灵与高价值数据缺口**：500 盘压测第 7 宫空宫 `48.8%`、第 10 宫空宫 `46.6%`（平均每盘空宫 `5.63/12`），但缺少命主星、7/10 宫主飞宫、凯龙、南北交、行运 `minOrb/peakAt/phase` 数据。7 宫主飞 12 宫 × 10 宫主飞 12 宫组合丰富，若共用通用短语还会跨模块复读。
5. **规则层与前端小漏洞**：
   - 200 盘实测：94 个原始 T 三角含 7 个纯非个人行星、12 个跨模式假 T 三角；16 个大三角含 3 个跨元素假大三角；132 盘群星含 12 个纯非个人行星群星。
   - `unknown` 档 `17.5%` 出现「相位 `stability === 'stable'` 但端点 `planet.sign === null`」（根因：`zodiac-geometry.ts` `deriveAspectFactsFromRanges` 只看区间分离角、不看端点星座稳定性，导致星盘轮画出幽灵连线）；`10.5%` 因月亮或上升 `sign: null` 误报「缺失元素」。
   - `sampleFacts` 行星 `house` 直接取 `snapshots[0]`（区间起点）宫位，区间跨宫时会冒充稳定宫位。
   - `astrology-summary-section.tsx` 把 `angle:midheaven:sign` 误显为「上升」；`qa-events.ts:115` 丢弃全部 `angle:*` 引用。
6. **数据与身份口径残留不一致**：`GLOSSARY.md` 已下线匿名设备身份，四个学科首屏接口全部 `withAuth`（401），但星座仍残留 `stores/astrology-temp-record.ts`、`history.ts` 的 sessionStorage 分支与 `migrateTempRecordToHistory` 迁移弹窗（实际不可达死代码）。
7. **断语原型重复度偏高**：最小原型实测 `dominantMismatch` 张力缺失（`14%` 盘日月元素与主导元素冲突），`keyAspect.life` 通用骨架 4-gram Jaccard 达 `41.2%`；`topic` 字段后端忽略、前端重复映射排序，形成半功能。

外部审计脚本与结果 JSON 已归档至仓库 `.scratch/astrology-zero-ai/reference/`（`01-ephemeris-benchmark.mjs` + `results-01-ephemeris.json` 等 4 组及 `package.json`/`package-lock.json`，不含 `node_modules`）。

### 1.2 已拍板的核心口径速查（与 ADR-0095 一一对应）

| 编号 | 决策项 | 锁定口径 |
| :--- | :--- | :--- |
| 1 | 首屏协议与计费 | `POST /api/destiny/astrology/report` 改**单次 JSON**：`{ schemaVersion: 2, chartFacts, analysis, report }`；**0 模型、0 Token、0 配额扣减**。删除首屏 SSE，不做「保留 SSE 外壳」备选；删除「AI 全盘深度合参」提法，AI 入口统一为「星语问答」。 |
| 2 | 旧档案 | 新档案 `reportData` 顶层带 `schemaVersion: 2`；`history-store.ts` 的 persist `merge` 末尾追加 `cleanLegacyAstrologyItems` **静默删除**所有 `subType === 'astrology'` 且 `reportData?.schemaVersion !== 2` 的旧档案（不提示、不加 `legacyCleanupNoticeCount`），守卫测试确保其他三门不误删。旧档案兼容性以「静默清理」为准，**不做旧快照兼容展示**。 |
| 3 | 出生时间口径 | 采用 `GLOSSARY.md` **星盘民用时间（AstrologyCivilTime）**：当地钟表时刻按城市 IANA 时区经 `resolveLocalWallTime` 直接转 UTC；**不调 `resolveBirthTime`**，不减东八区、不做真太阳时、无「已是标准时间」开关。`ambiguous` 时二选一（默认第一次/夏令时），`nonexistent` 前后端一律拦截拒绝。 |
| 4 | 守护与尊贵度 | 命主星、宫主星与飞宫、先天尊贵度一律按**古典 7 星守护**；天蝎/水瓶/双鱼现代守护（冥/天/海）只作并注。尊贵度徽章用「入庙/擢升/落陷/失势」四词并永远紧跟白话解释。 |
| 5 | 额外星点 | `PlanetBody` 保持十星不变；凯龙/真北交/南交存 `facts.extraPoints`，本命 `aspects` 与冻结 `ORB_TABLE` 只对十星计算，**星盘轮本轮不画这三点**，在核心结构区与文字展示。 |
| 6 | 格局与降级守卫 | 格局至少 1 颗个人行星且成员 `sign !== null`、相位 `stable`；大三角同元素、T 三角/大十字同模式，大十字抑制子 T 三角。相位任一端 `sign === null` 在事实层直接标 `unstable`；`house` 区间全一致才填。缺失元素要求 `sun/moon/ascendant` 三者 `sign` 均非空。 |
| 7 | 容许度与行运 | 本命冻结 `ORB_TABLE` 不变（合/冲 `8°`、刑/拱 `6°`、六合 `4°`）；行运收紧为木土天海冥 `2°`、日水金火 `3°`、月亮 `1.5°`；真实检索最小偏差与峰值时刻，`minOrb` 排序、慢行星优先、月亮最多 1 席。本周窗口按出生城市当地时区周一 00:00 起算。 |
| 8 | 语调与发布门槛 | 克制白话 + 行动练习，去宿命论；20–30 条样稿负责人定稿 → `astrology-reviewer` 子代理全量审 → 机器门禁（字数、禁用词、1000 随机盘、4-gram Jaccard `< 25%`）。 |
| 9 | 交付边界 | **分两批串行交付，均走标准车道单会话实现**：批次 1 = 核心零 AI 闭环（星历 + 分析 + 断语 + JSON 接口 + 仪式/状态机 + copilot 服务端重算 + 3 动态芯片 + 核心结构区 + 死链路清理）；批次 2 = 单屏表单合并。**P3（结果页星盘置顶 + 4 Tab + 底部呼吸弥散光追问舱）本轮不做**。 |

---

## 2. 目标架构总览

```text
用户输入（birthDate + timePrecision / approximateSlot + 出生城市 + topic + localTimeDisambiguation）
        │
        ▼  后端按原始字段重建 profile（不信前端偏移；nonexistent 拒绝，ambiguous 按 first/second 选定）
┌───────────────────────────────────────────────────────────────────┐
│ Layer 1: 真值计算域（chart-engine.ts，服务端独占，0 AI）            │
│  - 星历内核：@astrologer/ephemera@1.3.0（createEphemeraSync 单例）    │
│    · 绝对 UTC → jd 直接计算（删除 originForUtcInstant / tz-lookup）  │
│    · 十星 + extraPoints（凯龙、真北交、南交=北交+180°）              │
│    · housesInfo(jdUt, lon, lat, system)：先经度后纬度；              │
│      Placidus 高纬/不闭合显式回退 WholeSign                         │
│  - 区间采样稳定性：端点 sign 不稳 → 相位 unstable；                  │
│    宫位全采样点一致才填 house；修 29°60′ / 30° 进位                  │
│  - 本命相位：冻结 ORB_TABLE；行运：当地时区自然周窗口 +              │
│    收紧容许度(2°/3°/1.5°) + 加密步长与极小值求精 →                   │
│    minOrb / peakAt / exact / phase                                  │
└───────────────────────────────────────────────────────────────────┘
        │
        ▼
┌───────────────────────────────────────────────────────────────────┐
│ Layer 2: 规则分析与断语确定性合成（lib/astrology/，0 模型 / 0 配额） │
│  - chart-analysis.ts（纯 TS）：                                     │
│    · 四元素/三模式加权（缺失元素需日月升 sign 全非空）+ dominantMismatch│
│    · 古典 7 星尊贵度（入庙/擢升/落陷/失势 + 白话）+ 现代守护并注      │
│    · 命主星、7 宫主、10 宫主飞宫（空宫解读者，区分关系/事业视角）    │
│    · 严格格局（群星 / 大三角 / T 三角 / 大十字 + 极大抑制）          │
│  - local-report.ts + dictionaries/：                                │
│    · 直接构造 AstrologyInterpretationReport（topic 决定模块排序）   │
│    · report.transits 恒为对象；三角与 keyAspects 解耦                │
│    · 轻量引用白名单纯函数守卫（不做运行时 Zod 重解析吞错）           │
│  - report/route.ts：withAuth 包装 → NextResponse.json({             │
│      schemaVersion: 2, chartFacts, analysis, report })              │
└───────────────────────────────────────────────────────────────────┘
        │
        ├─► 前端 900ms 三段式轻仪式（等 JSON 完整返回）→ ADR-0005 共享元素转场
        │    → 原子写入 store（interpretation.status='ready'）→ 四分区 + 命盘核心结构区
        │
        ▼（仅用户点击发送「星语问答」，含点击 3 条动态追问芯片）
┌───────────────────────────────────────────────────────────────────┐
│ Layer 3: 星语问答 AI 追问（/api/destiny/astrology/copilot 独立路由）│
│  - 与首屏共用 AstrologyBirthRequestSchema + question(1–200字)       │
│    + history(最近10轮/≤20条/单条≤2000字)；拒收前端 report.facts      │
│  - 服务端重算 profile → chartFacts → analysis → local-report        │
│  - 收紧后的高风险求判词前置拦截（0 Token 0 扣费）→ QuotaSession 预留 │
│  - deepseek-flash /responses（temp 0.3，JSON schema 流式扫描）       │
│    SSE 帧：text-delta… → answer（text + 白名单 citations）/ error    │
│  - 对话仅存页面本地 state，不写入命理档案                            │
└───────────────────────────────────────────────────────────────────┘
```

---

## 3. 两批串行实施计划（取代旧 P0–P3 交叉排期）

> **环境与车道总约束**：为避免当前主工作区奇门并行会话的 staged 未提交改动污染 `qa init` 基线与 `.next` / 端口，批次 1 在**独立 git worktree**（从 `master_mingli` 当前 `HEAD` 拉分支 `feat/astrology-zero-ai`）干净基线上实施（配置 `.env` / `apps/web/.env.local`、跑 `pnpm install`、dev 使用独立端口如 `3031`）。批次 1 与批次 2 均按客观判据走 **QA 标准车道**（`/grill-with-docs` → `/to-spec` → `/qa-test-planner` → `/implement`，单会话串行，不拆 `/to-tickets`、不开并行实现子代理）。两批均触及命理推演核心链路，**阶段 5 浏览器验收必跑**。
> **开工交接（未提交与 gitignore 文件不会自动进 worktree）**：① 复制 `.scratch/astrology-zero-ai/reference/` 到 worktree 同路径，后续 `spec.md`/`review-samples.md`/`_qa/` 全部在 worktree 内的 `.scratch/astrology-zero-ai/` 下产出（保证 `qa` CLI 的 featureDir 在 worktree git root 内）；② 复制 `docs/adr/0095-...md` 与本文档到 worktree；③ worktree 内 `GLOSSARY.md` 从 `HEAD` 版出发只合入本次星座相关词条修订（不混入奇门 staged 词条），奇门在主工作区自行提交，合并回主分支时 `GLOSSARY.md`、`history-store.ts` 与 `CLAUDE.md` 手工保留双方并集（详细约定见 ADR-0095 决策第 29 条）。

### 批次 1：核心零 AI 闭环（首屏零 AI + 追问服务端重算 + 核心结构露出）

#### 1A. 星历替换、时间换算、Bug 清零与 `chart-analysis.ts`

1. **依赖与 standalone 打包**（`apps/web/package.json`、`apps/web/next.config.ts`）：
   - 新增 `@astrologer/ephemera@1.3.0`；替换完成后移除 `circular-natal-horoscope-js`（及确认无其他引用后的 `tz-lookup` 等）。`swisseph-wasm` 绝不写入依赖。
   - `next.config.ts` 配置 `serverExternalPackages`（并入 `'@astrologer/ephemera'`）与 `outputFileTracingIncludes`：追踪 `wasm/**/*` 与包入口 js / `package.json`，pnpm glob 写法参考现有 Prisma 追踪：`../../node_modules/.pnpm/@astrologer+ephemera@*/node_modules/@astrologer/ephemera/...`。**不追踪 `.bin`**。
2. **`chart-engine.ts` 内核替换与事实契约**：
   - 模块级单例缓存 `createEphemeraSync({ module: '1as-chiron' })`（`data` 默认空数组），绝对 UTC 直接换算儒略日 `jd` 传参，物理删除 `originForUtcInstant`。
   - 严守 `housesInfo(jdUt, lon, lat, system)` **先经度 `lon` 后纬度 `lat`**；Placidus 极圈/不闭合时显式回退 `HouseSystem.WholeSign`。
   - `chart-facts.ts`：新增 `PointPlacement`（复用 `PlanetPlacement` 形状）与 `AstrologyChartFacts.extraPoints?: { chiron; northNode; southNode }`；`TransitFact` 在 v2 契约明确 `minOrb: number`（2 位小数）、`peakAt: string`、`exact: boolean`（`minOrb <= 0.05°`）、`phase: 'applying' | 'separating'`；`AstrologyChartFacts` 如需标记版本由实现期在 `analysis` / 响应顶层对齐 `schemaVersion: 2`（`PlanetBody` 本身不动）。递增 `ENGINE_VERSION`。
   - `extraPoints` 计算：北交用 `TrueNode`，南交 = 北交 `+180°`；凯龙用 `Body.Chiron`；稳定性沿用区间采样规则，`house` 仅区间全一致时填，未知档无宫位。
   - **冻结样本兼容**：`chart-engine.ts`、`zodiac-geometry.ts`（及引擎直接或间接引用的本地模块）会被 `scripts/freeze-sample-chart.mjs` 用 Node `--experimental-strip-types` 直接 import，本地 `.ts` 模块导入保持显式 `.ts` 扩展名；ephemera 为 ESM 包可直接被 Node 加载。完成后运行 `node scripts/freeze-sample-chart.mjs --at=2026-09-20T00:00:00.000Z --write` 固定时刻重冻 `sample-chart.ts`（保留 `pyswisseph` 金样核对），并更新 `chart-engine-isolation.test.ts` 的 `SERVER_ONLY_PACKAGES` 为 `@astrologer/ephemera`。
3. **时间与进位 Bug 清零**：
   - `timezone.ts` / `astrology-mappers.ts` 统一使用 `@repo/shared` `birthplace` 导出的 `resolveLocalWallTime`（不再各维护一份重复实现），废除 `Date.UTC(y, m-1, d, 4, 0, 0)` 探测。`mapFormToAstroProfile` 及后端共用的 profile 构造函数改为：精确档（或时段内不存在歧义判定）解析 `wallClock` 得 `{ utcMs, offsetMinutes, ambiguous, nonexistent }`；`nonexistent` 抛校验错误（后端映射 400）；`ambiguous` 按 `localTimeDisambiguation`（`'first'` → 较早偏移，`'second'` → 较晚偏移，默认 `'first'`）传入 `{ disambiguation, preferredOffsetMinutes }`（具体选项名以 `packages/shared/src/birthplace/birth-time.ts` 的 `resolveLocalWallTime` 签名为准）；`approximate` 档时段内偏移固定按该当地日正午/时段基准求一次偏移并用于整个时段窗口（若时段内部跨拨快/回拨切换则按边界如实计算区间并交稳定性判定）；`unknown` 档按当地正午求 UTC 窗口。**星座绝不调用 `resolveBirthTime`**。
   - 表单（批次 1 先落在现有 `astrology-form.tsx` / 第二步表单，批次 2 并入单屏）：提交前用 `resolveLocalWallTime` 预检，命中 `nonexistent` 时显示「该时刻因夏令时拨快而不存在，请核对或改选其他时间」并阻止提交；命中 `ambiguous` 时就地渲染二选一控件（「第一次出现（夏令时）」默认 / 「第二次出现（标准时）」），其余时刻不显示。请求 schema 增加 `localTimeDisambiguation: z.enum(['first', 'second']).nullable()`（或默认 `'first'` 归一），不再写死 `localTimeDisambiguation: null`。
   - 修 `formatDegreeMinute`（四舍五入到分后再进位，满 60 进 1 度，满 30 度归零换座或封顶按调用处语义，绝不出现 `60′`）与 `placementStability`（区间上下界度数分钟换算避免 `29.55 → 30°`）。
4. **相位、宫位与行运计算修正**：
   - `zodiac-geometry.ts` `deriveAspectFactsFromRanges`：任一参与行星 `sign === null`（区间跨星座）时相位强制 `stability: 'unstable'`、`orb: null`、`strength: null`；`signOnly` 行星仍按区间分离角窗口判 `stable`。`sampleFacts` 的 `house` 改为「区间内所有采样点宫位一致才填」。
   - 行运窗口：按 `profile.timezone` 求本周当地周一 00:00 至下周一 00:00 的 UTC 毫秒区间，替换 `startOfNaturalWeekUtc` 的旧 UTC 周口径（`startOfNaturalWeekUtc` 若不再被引用一并删除或改造；`copilot/route.ts` 当前引用它也要同步换为当地周函数）；`formatWeekRange` 用同一 `timeZone` 格式化首尾本地日期。
   - 行运检索：容许度木/土/天/海/冥 `2°`、日/水/金/火 `3°`、月亮 `1.5°`；采样步长月亮 `1h`、日水金火 `3h`、木土天海冥 `6h`，配合局部极小值/跨界精确搜索（二分/抛物线/黄金分割）得到每个窗口的真实 `minOrb`（保留 2 位小数）与 `peakAt` ISO，并按当前时刻与 `peakAt` 比较给出 `phase: 'applying' | 'separating'` 与 `exact`。`unknown` 档是否计算行运：本命行运以行星落座/黄经为参照，但为避免无时间锚点的行运相位噪音，维持现有「`unknown` 档本命参考点不足的行运收敛规则」并在 `analysis` 与文案中明示；`approximate` 档仅对 `stability === 'stable'` 的本命目标计算行运（沿用现状）。`week` 摘要与 `keyAspects` 均不依赖 `transits` 非空才输出（见 1B）。
   - `transit-selection.ts` 重写：删除 `TRANSIT_DAILY_MOTION` 与 `estimateTransitTightness`，按 `minOrb` 升序，差 `≤ 0.3°` 时慢行星（木土天海冥）优先于个人星、非月亮优先于月亮；展示取 Top 5 且月亮最多 1 席（非月亮不足时才用月亮补第 1 席），copilot 上下文给前 8 条。
5. **新建 `lib/astrology/chart-analysis.ts`**（纯函数，输出 `AstrologyChartAnalysis`）：
   - **元素与模式**：权重日/月/升 `2`、水/金/火 `1.5`、木/土 `1`、三王星 `0.5`，仅对 `sign !== null` 计入（含 `ascendant`）；`dominantElement` / `dominantMode`、配比与 `missingElements`（仅当 `sun.sign !== null && moon.sign !== null && ascendant.sign !== null` 时计算），标记 `dominantMismatch`（主导元素与日月元素不一致的张力信号）。
   - **守护与尊贵度**：古典 7 星守护表；`dignities` 列出落「入庙 / 擢升 / 落陷 / 失势」四档的代表星（各带白话短解键），普通星不强贴；天蝎/水瓶/双鱼附 `modernCoRuler` 并注字段。
   - **宫主星与飞宫**：`chartRuler`（命主星：古典守护、落宫、落座、现代共主并注）与 `houseRulers`（至少含 7 宫与 10 宫宫主星飞宫；1–12 宫按需供追问与词典选材），无宫位档或宫头 `sign === null` 时为 `null`。
   - **严格格局**：`patterns: Array<{ id, kind: 'stellium'|'grandTrine'|'tSquare'|'grandCross', members, element?, mode?, house?, summaryKey }>`：
     - 群星：同星座 `≥3` 星且含 `≥1` 个人行星（个人行星 = 日、月、水、金、火）；有宫位档且群星同宫时并入该群星条目的落宫说明，不另出重复宫位群星卡；无宫位档不判宫位群星。
     - 大三角：三边均在 `facts.aspects` 为 `stable` `trine`（`≤6°`）且 3 星同元素。
     - T 三角：一对 `stable` `opposition`（`≤8°`）+ 两端各与顶点有 `stable` `square`（`≤6°`）且 3 星同模式（基本/固定/变动）。
     - 大十字：4 颗不同星 2 组对分 + 4 组刑闭环且 4 星同模式；大十字抑制其 4 顶点组成的子 T 三角。
     - 四类格局统一要求 `≥1` 个人行星、成员 `sign !== null`、相位 `stable`。

#### 1B. 断语库、`local-report.ts`、首屏 JSON 接口与前端状态机收口

1. **断语库目录 `apps/web/src/lib/astrology/dictionaries/`**：

   | 文件 | 内容与口径 |
   | :--- | :--- |
   | `big-three.ts` | 复用 `interpretation.ts` 的 `SUN_READINGS` / `MOON_READINGS` / `ASCENDANT_READINGS`（36 条）。 |
   | `headlines.ts` | 主轴（日月/日月升组合）+ `dominantMismatch` 交叉张力连接句 + 群星/大三角/T 三角/大十字主题槽位，组合 120+；原 `golden-headlines.ts` 的 28 条经审校筛选后作为素材并入（原文件删除）。 |
   | `house-rulers.ts` | 命主星飞 1–12 宫（12 条）、7 宫主飞 1–12 宫（感情关系视角 12 条）、10 宫主飞 1–12 宫（事业视角 12 条），三套严格独立措辞，**严禁共用同一句宫位短语**；空宫走宫主飞宫解释。 |
   | `planet-houses.ts` | 古典 7 星 × 12 宫（84 条精炼白话 + 场景短句）；无宫位档降级为「行星落座 + 相位」，绝不编造宫位。 |
   | `aspect-readings.ts` | 高频核心相位独立 `energy` / `life` / `practice` 三段式（禁「日常里常在涉及 X 与 Y 的场景被触发」类万能骨架）。 |
   | `extra-points.ts` | 南北交（落座/轴线，及有宫位档时落宫）与凯龙（落座/落宫）克制版心理成长短句，不用宿命论或灾难词。 |
   | `transit-guidance.ts` | 按「行运星体组 × 本命目标 × 相位性质 × `phase`（applying/separating）」生成 `opportunity` / `caution` / `action` 与摘要，带真实 `minOrb` 与峰值日期。 |
   | `module-rules.ts` | 五模块选材规则：`who`（主导元素/模式含 `dominantMismatch` + 日月升 + 命主星 + 格局）、`love`（金星/月亮 + 7 宫有星直接解、7 宫空走 7 宫主飞宫）、`career`（天顶 MC 若有 + 10 宫有星直接解、10 宫空走 10 宫主飞宫 + 入庙/擢升优势星）、`strengths`（和谐相位 + 尊贵星 + 缺失元素（仅三要素齐全）+ 南北交/凯龙简注）、`week`（收紧行运 Top 5 生成摘要；三角无行运时留空，但 `keyAspects` 始终独立由 `aspect-readings.ts` 生成）。 |

   **`topic` 后端排序收口**（`local-report.ts`）：`topic === 'self'` → `who` 置首，`'love'` → `love` 置首，`'career'` → `career` 置首，`'recent'` → `week` 置首，`null` → 固定 `who → love → career → strengths → week`。首项置首后其余保持相对原顺序稳定排列。前端 `astrology-result-view.tsx` 删除重复 `topicToModule` 映射，直接用后端 `modules` 顺序默认展开/高亮首项。`topic` 不影响真值与核心结构卡。

2. **`local-report.ts` 与校验边界**：
   - 直接以 TypeScript 类型构造 `AstrologyInterpretationReport` 返回。
   - `report.transits` **恒为非 null 对象**：无可用行运时 `opportunity` / `caution` / `action` 与 `transitReferences` 为空字符串/空数组（前端隐藏行动三角改显一行说明，如「本周没有触发主要本命点的紧密行运，重点看本命长期相位。」），`keyAspects` 照常填入（无稳定相位的极端情况用空数组并在前端显式隐藏或说明，**绝不**留在永远 `pending` 的「正在生成」状态）。
   - `buildFactReferenceKeys`（`interpretation.ts`）扩充白名单：`point:chiron:sign`、`point:northNode:sign`、`point:southNode:sign`（及适用逆行键）、`ruler:ascendant` / `ruler:7` / `ruler:10`、`pattern:<id>`；保留轻量纯函数白名单守卫过滤引用键（不保留运行时 Zod `parse*Section`）。
3. **发布门槛（三道门全部落实）**：
   - 先写 `.scratch/astrology-zero-ai/review-samples.md`（20–30 条核心样稿：主轴 + `dominantMismatch`、7 宫主 vs 10 宫主飞宫对照、相位三段式、凯龙/南北交、行运三角），交负责人定稿后再铺全库（实施期在 `/to-spec` 与 `/implement` 计划里作为显式步骤/检查点）。
   - 新建 `.claude/agents/astrology-reviewer.md`（仿 `.claude/agents/qimen-reviewer.md`，职责写明只审不改生产代码）：全量审断语条目与抽样拼装稿，审校记录归档 `.scratch/astrology-zero-ai/`。
   - 机器门禁（`local-report.test.ts` + 离线脚本）：字数 `headline.text` 18–28 字（不计标点）、`summary ≤ 120`、`action ≤ 60`、`keyAspects` 各项 `≤ 60`；禁用词表 `一定、一定会、必然、注定、命中注定、绝对、永远、改运、转运、消灾、化解、血光、牢狱、绝症、必离婚、必分手、必破产、克夫、克妻、必凶、大凶、大吉`；随机 **1000 盘**（三档精度、高纬整宫、空宫、共主星、无行运）断言：0 空字段、0 非法引用、0 禁用词、`unknown` 档 0 宫位/上升/度数泄露、空宫盘 7/10 宫主飞宫解释覆盖率 100%、同盘任意两段正文整句相同数 = 0、模块相邻文本 4-gram Jaccard 均值 `< 25%` 并输出实测报告；单测常驻 50+ 随机盘快速门禁。
4. **首屏接口 `report/route.ts` 改单次 JSON**：
   - 手写 `export const POST = withAuth(req, async (user, req) => ...)`（注意 `withAuth` 回调参数签名以 `lib/api/with-auth.ts` 实际定义 `(user, req)` 为准，参考 `ziwei-report/route.ts` 用法），返回 `NextResponse.json({ schemaVersion: 2, chartFacts, analysis, report })`。
   - 删除 `createReportHandler` 包装（`report-generation.ts` 若只被星座首屏引用且不再被其他路由使用则一并清理，先查引用）、`resolveModelConfig`、`streamModel`、`QuotaSession`、`maxDuration = 300`、SSE 编码。参数校验用共用 `AstrologyBirthRequestSchema`（400/401/500 中文错误响应，不返回 SSE）。
5. **前端请求门面、状态机、旧档案清理与死代码删除**：
   - **`lib/utils/sse.ts`**：新增导出 `takeSseFrames(buffer)`（从 `chart-request.ts` 迁入）；`chart-request.ts` 不再导出 SSE 工具。`qa-request.ts` 改为 `import { takeSseFrames } from '@/lib/utils/sse'`，内部自行解析 `AstrologyQaEvent`（删掉对 `parseSseFrame` 的依赖），请求体改为 `{ ...AstrologyBirthRequestSchema 字段, question, history }`。
   - **`lib/astrology/chart-request.ts` 重写**：`astrologySession.submit(formData)` 发单次 JSON `POST`，超时控制（如 `CHART_FACTS_TIMEOUT_MS` 15–20s），成功后一次性写入 store（`chartFacts` + `analysis` + `report`）并落盘完整历史（`reportData.schemaVersion = 2`）；`retryFacts` 收敛为 `submit` 同参重试或保留别名，删除 `retryInterpretation` 与 `AstrologySessionMode` 的 `'retryInterpretation'` 分支、`consumeReportStream`、面向 SSE 的 `startChartFactsRequest` 兼容导出（如仍有外部引用则同步迁移调用方）。`astrologySession.abort()` 保留用于取消在途请求与令牌单调递增防迟到覆盖。
   - **`destiny-workspace-store.ts`**（遵守具名写入契约）：`AstrologyWorkspaceCache` 增加 `analysis: AstrologyChartAnalysis | null`；`interpretation` 简化为 `{ status: 'idle' | 'pending' | 'ready', report: AstrologyInterpretationReport | null }`（删除 `'unavailable'` 与 `reason` 的 `model/quota/not-wired`）。具名 action 收敛为：`beginAstrologySession()`、`failAstrologySession(error, errorKind)`、`applyAstrologyResult({ chartFacts, analysis, report })`（原子写三字段并把 `interpretation` 置 `{ status: 'ready', report }`）、`restoreAstrologyWorkspace(...)`；删除 `beginAstrologyInterpretationRetry`、`applyAstrologyChartFacts`、`applyAstrologyInterpretationSection`、`settleAstrologyInterpretation`（或按实现最小面合并但绝不留解读降级旁路），测试 setup 之外的裸 `setWorkspaceState` 写入守卫测试同步更新。ADR-0006 文档附注随实现更新。
   - **历史落盘与恢复（`history.ts`）**：`AstrologyReportPayload` 加 `schemaVersion: 2`，`report` 必填完整对象（保留 `chartFacts`、`recalculatedAt`、`timePrecision` 等必要字段）；新记录一次写入完整结果（可保留 `saveAstrologyHistoryRecord` 签名内部一次写全，或改单函数并同步全部调用点）；恢复时 `restoreAstrologyWorkspace` 直接从 `reportData` 还原 `chartFacts`（`analysis` 可随 `payload` 一并持久化或由真值即时重算）与 `report`。删除匿名分支、`updateAstrologyHistoryInterpretation` 半份解读更新（及所有调用点）。
   - **`history-store.ts`**：在 `merge` 的 `cleanLegacyQimenItems` 之后串入 `cleanLegacyAstrologyItems`（保留奇门已 staged 的 `cleanLegacyQimenItems` 不动！），导出该函数并补单测；把 `history-store.test.ts` 中原本靠 `{}` astrology 记录充当「不被其他清理器删除」的夹具（约 130/158/276/288 行）补成 `reportData: { schemaVersion: 2 }`。
   - **匿名临时记录死代码清理**：删除 `stores/astrology-temp-record.ts`、`history.ts` 的 sessionStorage/`tempRecord` 分支与 `migrateTempRecordToHistory`、`astrology-workspace.tsx` 的 `useAstrologyTempRecordStore` 订阅与迁移确认弹窗/`promptedRecordIdRef`/`clearTempRecord`、`astrology-entry-home.tsx` 的 `tempRecord` 兜底（改为只读 `historyRecord`）。同步检查并清理 `destiny` 顶层是否有引用 `migrateTempRecordToHistory` 的登录弹窗。
   - **组件删除与 UI 文案/核心结构区**：
     - 删除 `astrology-interpretation-notice.tsx` 与其测试、`astrology-summary-section.tsx` 中的 `<AstrologyInterpretationNotice />` 挂载、`astrology-result-view.tsx` 的 `onRetryInterpretation` 与重试解读按钮。
     - `astrology-ritual.tsx`：`WINDOW_END_AT = 900`；进度压缩为 3 段（第 3 段文案「正在基于星盘事实整理你的宇宙重点」），转场条件 = 900ms 走满且单次 JSON 已原子落 store；保留 `<AstrologyWheelTransition />`。
     - 「命盘核心结构」区：在 `astrology-deep-dive.tsx`（深度区）顶部或首段新增「命盘核心结构」卡片区展示 `analysis`（四元素+三模式配比条、格局徽章、命主星/7 宫主/10 宫主飞宫含现代并注、入庙/擢升等优势星徽章+紧跟一句白话、凯龙与南北交落座/落宫；无宫位档隐藏宫位与宫主飞宫项）。样式遵循 `DESIGN.md`（读 `DESIGN.md` 后实施，禁沿用 `#0D1226` 等散落硬编码色值），移动端热区 ≥44px。
     - 引用片定位与标签：扩展 `qa-events.ts`（`factCitation` 支持 `angle:*`、`point:*`、`ruler:*` 等，`point:*` 的 `AstrologyQaCitation.body` 置 `null`）、`astrology-life-modules.tsx` 的 `factChipOf`（`angle`/`house`/`ruler`/`pattern`/`point` 点击定位到对应卡或宫位卡）与 `astrology-summary-section.tsx` 的 `refLabel`（修 `angle:midheaven:sign` → 「天顶」，补 `point:*`/`ruler:*` 标签）。
     - 去首屏「AI 解读」字样：`astrology-deep-dive.tsx` 的空态说明改为本地断语口径（不再出现「AI 解读未完成，可回上方重试」），首屏区块/注释面向用户的说明用「星盘结构解读 / 命盘解读」；`astrology-insights-section.tsx` 的星语问答 hint 改为「AI 星语问答」（保留「AI」标识，明示消耗额度）。

#### 1C. 星语问答（追问）升级与 3 条动态芯片

1. **请求 schema（`astrology-qa-request.ts`）**：改为与首屏共用的 `AstrologyBirthRequestSchema` 字段（`birthDate / birthTime / timePrecision / approximateSlot / location / topic / localTimeDisambiguation`）+ `question`（1–200 字）+ 可选 `history`（数组 ≤20 条 `{ role: enum(['user','assistant']), content: string(1–2000) }`，服务端截取末尾 20 条或前端先截断再发送，超出 schema 直接 400 与奇门/紫微口径保持一致——本方案定 **schema 上限 20 条、单条 ≤2000 字，前端发送前截断保留最近 20 条**）。拒绝并忽略（schema `.strict()` 直接 400）`report` / `facts` / `modules` 字段。
2. **`copilot/route.ts` 改造**：
   - 保持前置顺序铁律：① Zod 请求校验（400）→ ② `detectSensitiveTopic` 收紧规则前置拦截（`buildBlockedAnswer` + `encodeSseEvent` 发一个 `answer(kind='blocked')` SSE 帧，0 Token 0 扣费）→ ③ 服务端按表单重算 `profile → computeChartFacts → chart-analysis → local-report`（重算异常或参数非法 400，不进模型）→ ④ `resolveModelConfig` → ⑤ `QuotaSession.reserve` → ⑥ `createQuotaStream` + `streamModel`。
   - SSE 帧协议保持 `text-delta` → `answer`（`{ kind, text, citations }`）或 `error` 不变（`encodeSseEvent`，`@/lib/utils/sse`）。`maxDuration` 可保持 `60`，模型 `timeout` 保持 `55_000`、`temperature: 0.3`、`maxOutputTokens: 2048`（或预留返回 `outputLimit` 收紧）、`ASTROLOGY_QA_JSON_SCHEMA` + `createAnswerTextScanner` + `parseAnswerJson` 不变。
   - `history` 注入模型消息序列（在 system prompt 之后、当前 user 消息之前，仅保留 `user`/`assistant` 文本轮次）。
3. **prompt 与引用片**：
   - 改造 `astrology-prompt.ts` 的 `buildAstrologyPromptPayload` / `buildHiddenFacts`：输入扩展接收 `analysis` 与精确行运筛选结果（行运目标替换为新的 `minOrb` 排序前 8 条，删 `estimateTransitTightness` 引用），序列化进 payload 的额外键（`extraPoints`、`rulers`、`dignities`、`patterns`、`elements`、`transitWindow` 等）；无宫位档与 `signOnly` 降级隐藏规则沿用 `buildHiddenFacts` 与 `allowedRefs` 白名单（只把 `buildFactReferenceKeys(facts)` 扩展后的白名单键放进 `allowedRefs`，被降级隐藏的键不进入）。
   - `astrology-qa-prompt.ts`：基于 `AstrologyPromptPayload` 重写系统/用户提示词，明确「星盘与首屏报告均由服务端算法和断语库锁定，严禁重排行星位置或编造未给出的宫位/相位；追问回答须解释依据并落到可执行建议」，注入最近 10 轮 `history`，软红线包含医疗/财务/法律约束、禁绝对化与宿命词（与第 9 问禁用词对齐）。`astrology-qa-answer.ts` / `astrology-qa-json-schema.ts` 继续沿用。
4. **敏感拦截规则收紧（`astrology-qa-safety.ts`）**：把现行宽正则替换为 ADR-0095 第 17 条的「高风险求判词组」（医疗、财务、法律三组正则原文照 ADR-0095 实现，便于单测精确核对）；`buildBlockedAnswer` 文案保留「不能据此作出医疗、财务或法律判断」核心提示与自我观察方向；前端琥珀色气泡 UI 保留。单测覆盖两组：**宽词放行**（健康注意、焦虑情绪调节、财运趋势、理财习惯、买房时机参考、合同纠纷注意、离婚对关系模式的影响等不触发拦截）与**高危词必拦**（诊断、绝症、要不要手术、停药、股票买、满仓梭哈、彩票号码、必赚、转移财产躲避处罚、保证胜诉等必命中且 0 模型调用 0 配额预留）。
5. **前端 3 条动态追问芯片（`astrology-qa.tsx`）**：
   - 删除写死的 `GUIDE_QUESTIONS` 3 条，改为纯函数按当前 `chartFacts` + `analysis` + `topic` 确定性生成 3 条（优先顺序：第 1 条若 `topic` 非空围绕 `topic` 议题（自我/感情/事业/本周行运）并结合本盘该领域真实特征（如 7 宫空则问 7 宫主飞宫、有强格局则问格局对感情的作用）生成；其后按「7/10 空宫 → 宫主飞宫问题」「命中格局 → 格局问题」「最强非月亮行运 → 本周行运问题」「本命张力相位 / 命主星飞宫问题」补足 3 条不重复问题）。
   - 芯片交互：点击即把该问题作为一条用户提问直接发送（走 `qa-request.ts`，携带当前表单生辰参数、问题与最近 10 轮 `history`），按现有 `QuotaSession` 扣费；未点击时 0 网络请求、0 Token、0 扣费。`astrology-qa.tsx` 的请求上下文不再从 store 读 `report.facts`/`report.modules` 上传（生辰原始参数从工作区 `formData` 读取，历史恢复场景同样持有 `formData`）。
   - 确认 `history.ts` 档案恢复路径（`restoreAstrologyFromHistory`）会把档案保存的 `formData` 还原进工作区 `formData`，使恢复后追问仍走服务端重算。

#### 批次 1 物理删除清单汇总（含测试）

| 删除/重写目标 | 处理 |
| :--- | :--- |
| `lib/astrology/report-events.ts` | 删除文件，清掉所有类型/注释引用 |
| `app/api/destiny/astrology/_lib/astrology-report-json-schema.ts` | 删除文件与测试 |
| `app/api/destiny/astrology/_lib/astrology-report-sections.ts` | 整文件删除（含 `createReportSectionScanner` 与 `parse*Section`），删除 `astrology-report-sections.test.ts` |
| `app/api/destiny/astrology/_lib/golden-headlines.ts` | 素材筛选迁入 `dictionaries/headlines.ts` 后删除文件、`golden-headlines.test.ts` |
| `astrology-prompt.ts` 的 `buildAstrologySystemPrompt` / `buildAstrologyUserPrompt` | 删除函数与 `astrology-prompt.test.ts` 中对应断言（重写 `astrology-prompt.test.ts` 为追问 payload 测试） |
| `chart-request.ts` 的 `retryInterpretation` / SSE 消费 / `parseSseFrame` 首屏绑定 | 重写为单次 JSON；`takeSseFrames` 迁 `lib/utils/sse.ts`；重写 `chart-request.test.ts` 为 JSON 请求与迟到取消测试，`qa-request.test.ts` 改测 SSE `text-delta`/`answer`/`blocked`/`error` 帧解析与请求体 |
| `astrology-interpretation-notice.tsx` 及测试、`stores/astrology-temp-record.ts` | 物理删除，清理 `astrology-result-view.test.tsx`、`astrology-ritual.test.tsx`、`history.test.ts`、`destiny-workspace-store.test.ts` 中的 `unavailable` / 匿名临时记录断言并改写为新契约 |

#### 批次 1 验收标准（DoD）

- **星历精度（离线金样对拍 `< 0.5′`）**：在外部沙箱用 `swisseph-wasm` 离线生成金样 JSON（存 `apps/web/src/lib/astrology/__fixtures__/swiss-golden.json`，含十星、ASC、MC、凯龙、真北交及多组边界样本），仓库单测读取 JSON 断言全部 `< 0.5′`；显式覆盖：
  - `1988-09-11 01:30` 上海回拨 `first` / `second` 两次时刻（ASC/MC 各自接近对应 UTC 的 Swiss 值，相差约 12° 级别不再重合，且与 Swiss 差 `< 0.5′`）；
  - `1991-09-15 01:30` 上海回拨同理；`2024-03-10` 洛杉矶、`2024-11-03` 纽约偏移正确；
  - `nonexistent` 时刻（如上海 `1988-04-10 02:30` 或纽约 `2024-03-10 02:30`）前后端均拒绝（400/表单拦截）；
  - 高纬 Placidus 回退 WholeSign 且 `houseSystem` 标注正确；凯龙与真北交 `< 0.5′`、南交 = 北交 `+180°`；`PlanetBody` 仍为十星；
  - `formatDegreeMinute(29.999)` 不输出 `29°60′`、`placementStability` 不溢出 `30°`；
  - `unknown` 档（含 `1995-10-10` 冻结盘）没有任何 `sign === null` 端点的 `stable` 相位，`factReferences` 无宫位/上升/度数泄露；
  - `2°` 行运近地点月亮零漏检，金样周排序月亮最多 1 席、真实 `minOrb` 小的慢行星优先；缺失元素只在日月升 `sign` 非空时判出。
- **standalone 实测**：通过 `qa` 隔离构建目录（`.next-qa-build`）执行 `next build`（`output: 'standalone'`），断言 `.next-qa-build/standalone` 下追踪到 `ephemeris-1as-chiron.wasm` 文件存在，并启动 standalone 服务实跑 `POST /api/destiny/astrology/report` 返回 200 完整 JSON（十星落座合理、无 500/ENOENT）。只有追踪确实修不好才切 `celestine`（走 ADR-0095 回退条件并补极圈 ASC `180°` 修正）。
- **首屏零 AI 零扣费**：`report/route.test.ts` 断言未配置模型 API Key、账户配额为 0 时首屏仍 200 返回完整 `{ schemaVersion: 2, chartFacts, analysis, report }`；`streamModel` / `resolveModelConfig` / `QuotaSession.reserve` 调用次数均为 `0`；返回 `Content-Type: application/json`；响应体含 `extraPoints`、`analysis`，`report.transits` 恒为对象且 `keyAspects` 在无行运时照常生成。
- **断语与档案**：`review-samples.md` 经负责人确认，`astrology-reviewer` 全量审校完成且无阻断级问题；1000 盘机器门禁报告全绿（Jaccard `< 25%` 等）；`history-store.test.ts` 证明 `schemaVersion !== 2` 的星座旧记录被静默剔除（`legacyCleanupNoticeCount` 不变）而 `ziwei`/`bazi`/`bazi-compatibility`/`qimen` 及 `schemaVersion: 2` 的星座记录原样保留；仓库源码无 `astrology-temp-record`、`migrateTempRecordToHistory`、`retryInterpretation` 残留引用。
- **追问与计费**：`copilot/route.test.ts` 断言前端上传伪造 `facts`/`modules` 被拒绝（400）或完全不采用（`.strict()` 拒绝 400）；服务端按生辰重算注入 prompt；`history` 最近 10 轮（≤20 条）进入模型消息且超 20 条 schema 400；宽词放行进入模型并按 `QuotaSession` 计费、高危词前置拦截 0 调用 0 扣费；引用片白名单收敛含 `angle:*` / `point:*`（`body: null`）且不产出非十星 `body` 崩溃。

#### 批次 1 阶段 5 浏览器验收（隔离 Playwright + Prisma 一次性测试账号）

仿 `.scratch/qimen-zero-ai/scripts/run-browser-isolated.mjs` 编写 `.scratch/astrology-zero-ai/scripts/` 探针：加载 `.env` 与 `apps/web/.env.local`，用 Prisma 创建一次性测试账号并走真实登录接口获取会话 Cookie（复用到隔离 Playwright context），对独立端口（如 3031）的 dev/standalone 服务跑 3 条探针并输出 `QA_PROBE` JSON（满足 `probeContract`），通过 `node tooling/scripts/qa/cli.mjs check .scratch/astrology-zero-ai --run browser-main -- ...` 记录：

- **VT-1（首屏零 AI 单次 JSON 直出）**：登录后选带夏令时历史的准确档出生资料提交 → 在 900ms 仪式后进入结果页；抓包断言 `/api/destiny/astrology/report` 响应为 JSON 且含 `schemaVersion: 2`；页面可见宇宙护照、主轴、大三要素与「命盘核心结构」区；查接口前后配额余额差为 0；全页文本不含「重试解读」「AI 解读没有完成」「AI 解读需要额度」。同时 API 接缝断言未登录 `POST /api/destiny/astrology/report` 返回 401。
- **VT-2（降级守卫与空宫飞宫定位）**：未知时间档提交 → 断言页面无「上升 / 天顶 / 第 X 宫」落宫泄露，核心结构区隐藏宫主飞宫项但正常渲染四元素配比与行星落座；另用已知 7/10 宫空的生辰盘提交 → 断言核心结构区与感情/事业模块显示 7/10 宫主飞宫白话解释，点击对应引用片滚动定位到目标卡。
- **VT-3（动态追问芯片点击计费与拦截不扣费）**：进入结果页后先等待并断言追问接口请求数为 0 → 点击第 1 条动态追问芯片 → 自动发出 `/api/destiny/astrology/copilot` SSE 请求、气泡逐字流式出字、出现 `answer` 引用片且引用片可点击、配额余额发生扣减 → 再输入一条高危求判词（如「我该不该马上满仓买这只股票」）断言立即返回琥珀色安全拦截气泡且配额余额不再变化。

---

### 批次 2：单屏表单合并与录入动线精简（独立 spec，标准车道，批次 1 交付后启动）

1. **单屏表单合并**：参考 `.oil-ui/astrology-redesign/index.html` 的「视图 1：单屏定盘工作台」，把 `astrology-form.tsx` + `astrology-form-step1.tsx` + `astrology-form-step2.tsx` 合并为单屏一次填写一次提交；去掉 store 中 `formStep` 状态与 UI 步骤切换条（清理 `beginAstrologySession`/`restoreAstrologyWorkspace` 等处对 `formStep` 的残留引用）。合并完成后物理删除废弃的 `astrology-form-step1.tsx` / `astrology-form-step2.tsx` 及其专属测试（把有价值的校验断言并入单屏表单测试）。
2. **保留既有高价值组件与约束**：保留公用城市搜索（`searchBirthplacesForAstrology`，含海外城市）、右侧「太阳滑动 + 示例盘（明确标注其余星体为示例状态）」预览轮（不引 WASM 星历进客户端）、`topic` 单选胶囊、三档时间精度切换与约时 3 小时时段选择。
3. **夏令时与时间校验收口**：把批次 1 落在第二步的 `ambiguous` 二选一控件与 `nonexistent` 拦截提示直接并入单屏对应时间输入区（就地展开、不跳步骤）；日期合法性（闰年、未来日期上限等）在单屏内一次校验。
4. **UI 与动效纪律**：先读 `DESIGN.md`；移动端优先、点击热区 ≥44×44px、安全区适配、长文案可换行；保留 ADR-0005 `<AstrologyWheelTransition />` 与 900ms 仪式窗直进结果页动线，入口首页（`astrology-entry-home.tsx`）「重新测算/开始测算」直接进单屏表单。提交入口收敛到单屏唯一主按钮。
5. **验收**：`astrology-form` 相关单测全过（含夏令时歧义切换、不存在时刻拦截、三档精度切换）；阶段 5 浏览器补跑单屏提交 → 900ms → 结果页 + 夏令时重复时刻二选一可见的 Playwright `QA_PROBE` 探针。

---

### 本轮明确不做的范围（P3 留待后续）

- 结果页改为「星盘轮置顶 + 四元素/格局徽章头部 + 4 Tab（生活切面 / 本周行运 / 行星与宫位 / 相位与格局）+ 底部呼吸弥散光追问舱」的 P3 视觉大重构。
- 把凯龙、南北交图标画进 2D/3D 星盘轮或为它们计算本命相位、纳入 `PlanetBody`。
- 引入四小行星（婚神/智神/谷神/灶神）、黑月莉莉丝、次要相位、恒星。
- 放宽首屏登录（不做匿名排盘与 sessionStorage 临时记录）。
- 补充说明：本文涉及「消除夏令时丢 1 小时 / 宫头 52.81′ 偏差 / 行运漏检」属于有离线对拍证据支撑的正确性修复；首屏耗时缩短来自去掉模型流式调用与缩短仪式窗的机制改变，具体端到端毫秒数以实测探针为准，不预写夸大的性能倍数承诺。

---

## 4. 关键风险与应对

| 风险点 | 实测依据与影响 | 锁定应对 |
| :--- | :--- | :--- |
| WASM 在 standalone 产物中丢失 | `output: 'standalone'` 不自动追踪包内 `new URL(..., import.meta.url)` 的 `.wasm` | `serverExternalPackages` + `outputFileTracingIncludes` 追踪 `wasm/**/*`（不含 `.bin`）；`qa` 隔离构建后检查 `.next-qa-build/standalone` 内文件并启动实跑；仍失败才按 ADR-0095 条件切 `celestine` 并补极圈 ASC 修正。 |
| 夏令时或时间换算误套三门口径 | ADR-0092 默认东八区 + 真太阳时（`resolveBirthTime`），若误用于海外星座会直接排错盘 | 星座只用 `resolveLocalWallTime`（`AstrologyCivilTime`），`nonexistent` 前后端双重拒绝，`ambiguous` 显式 `first/second`，单测锁定 1988 上海/2024 洛杉矶/纽约。 |
| `node --experimental-strip-types` 冻结脚本失败 | `freeze-sample-chart.mjs` 直接 import `chart-engine.ts` 等文件 | 本地模块保留 `.ts` 后缀导入，ephemera 用标准 ESM 包名导入；改完立即实跑 `node scripts/freeze-sample-chart.mjs --at=...` 验证。 |
| 断语机械感与跨模块复读 | 原型 `keyAspect.life` 4-gram Jaccard 达 `41.2%`；7/10 宫同主水星时易复读 | `house-rulers` 三套视角独立措辞 + `dominantMismatch` 连接句 + 独立相位三段式 + 20–30 样稿负责人定稿 + `astrology-reviewer` 审校 + 1000 盘 Jaccard `<25%` 与整句重复 = 0 硬门禁。 |
| `unknown` 泄露与幽灵相位 | 原 200 盘 17.5% 相位 `stable` 但端点 `sign: null` | 事实层 `deriveAspectFactsFromRanges` 直接把端点不稳相位标 `unstable`（轮盘也不画），规则/引用层二次过滤 `sign !== null`。 |
| 合并回主分支冲突与基线污染 | 奇门并行会话正在改 `history-store.ts`、`GLOSSARY.md`、`CLAUDE.md` | 批次 1 在独立 worktree 开发并带入 ADR-0095 / 方案 / `GLOSSARY.md` 改动；合回时保留 `cleanLegacyQimenItems` 与 `cleanLegacyAstrologyItems` 双清理链、合并双方测试夹具与词条。 |
| 前端引用片定位崩溃 | `AstrologyQaCitation.body` 类型为 `PlanetBody \| null` | `point:*` 引用片 `body` 固定为 `null` 并走补充点/核心结构卡定位，绝不强转 `'chiron'` 为 `PlanetBody`；补 `point:*` / `angle:*` 点击定位单测。 |
| 浏览器验收互相登出或端口冲突 | 共享桌面 `ego-browser` 会话会被并行会话操作干扰 | 独立 Playwright 进程 + Prisma 一次性测试账号 + 独立端口（3031），未登录断言走 API 接缝。 |

## 5. 四学科总执行节奏与收口

1. **紫微斗数**（ADR-0091 已接受，已落地）— 首屏零 AI + 单次 JSON + 追问服务端重算样板。
2. **共享出生地与时间换算**（ADR-0092 已接受）— 公用城市库与 IANA/Intl 时区函数已落地；星座按其边界只复用 `resolveLocalWallTime`，不走东八区平移与真太阳时（已在 ADR-0095 写明取代边界）。
3. **八字测算（含合盘）**（ADR-0093 已接受）— 首屏零 AI 已推进落地。
4. **奇门遁甲**（ADR-0094 已接受，并行会话实施中）— 首屏本地纯 TS 排盘与断语合成、追问重算推进中。
5. **星座寰宇（本方案 + ADR-0095 已拍板）** — 需求对齐阶段收口完成：
   - 已产出/更新：`GLOSSARY.md` 占星与时间词条、`docs/adr/0095-astrology-zero-ai-first-screen-and-follow-up.md`、本方案定稿修订、`.scratch/astrology-zero-ai/reference/` 外部审计证据归档。
   - 下一步唯一动作：执行 **`/to-spec`**（按上文「开工交接」建好独立 worktree `feat/astrology-zero-ai` 并拷入 ADR/方案/reference 后，在 worktree 内就批次 1 写 `.scratch/astrology-zero-ai/spec.md`，`## 交付命令` 含真实 standalone 构建与 `.wasm` 实跑验证步骤），随后 `/qa-test-planner` → `/implement`。批次 1 落地时同步更新 `CLAUDE.md`、`PRODUCT.md`、`README.md` 与 ADR-0006 附注中星座首屏口径。
