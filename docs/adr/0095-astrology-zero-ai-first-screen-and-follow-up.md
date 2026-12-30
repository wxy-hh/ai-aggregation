# 0095. 星座寰宇首屏零 AI、ephemera 星历与本地断语合成，追问服务端重算

* **编号**：ADR-0095
* **状态**：已接受
* **日期**：2026-12-28
* **决策者**：位笑雨（产品负责人）与 AI 结对收敛（经 grill-with-docs 逐项问答确认）
* **范围**：`apps/web` 星座寰宇全链路（排盘内核与星历、时间换算、规则分析层、断语库与首屏合成、首屏接口与前端状态机/仪式/结果页、星语问答接口与前端追问、本地档案清理与匿名残留清理）；实施环境为独立 git worktree

## 背景

紫微（ADR-0091）、八字含合盘（ADR-0093）、奇门（ADR-0094）已先后收敛为「本地排盘 + 断语库确定性生成首屏（不调模型、不扣配额）+ 追问调 DeepSeek Flash」，星座寰宇是四门中最后一个首屏走大模型流式报告的学科。现状与外部沙箱实测（脚本与结果 JSON 已归档至 `.scratch/astrology-zero-ai/reference/`，对应源目录 `~/.gemini/antigravity/brain/1488653d-61bc-4947-bbf1-17778c421743/scratch/astrology-audit/`）暴露出以下硬伤：

- **首屏模型链路灯下黑**：`POST /api/destiny/astrology/report` 在推送 `chart-facts` 后调 `streamModel`（`maxTokens=8000`、`temperature=0.7`、`timeout=300s`），并走 `QuotaSession.reserve` 预留扣费，首屏等待 10–30 秒、消耗数千 Token；前端叠加 `astrology-ritual.tsx` 写死的 `WINDOW_END_AT = 3200ms` 强制仪式窗，且围绕流式降级维护着 `unavailable(reason: model|quota|not-wired)`、`retryInterpretation`、`astrology-interpretation-notice.tsx` 与一整套 SSE 流扫描胶水。
- **星历底座与时间换算错误**：
  - 现用 `circular-natal-horoscope-js@1.1.0` 在 Placidus 宫头最大误差达 `52.81′`、内置凯龙偏差 `44.69′`、北交为平交点（与真北交差 `28.25′`），单盘约 `148.96ms` 并连带 `moment`/`moment-timezone`/`tz-lookup` 约 `9.24MB` 依赖。
  - `chart-engine.ts` 的 `originForUtcInstant` 经 `tz-lookup` 反查再表达本地时间，导致夏令时回拨第 2 次出现时刻丢 1 小时（`1988-09-11 01:30` 上海 ASC 偏差 `12.87°`、MC 偏差 `16.34°`）。
  - `astrology-mappers.ts` 用固定 `Date.UTC(year, month - 1, day, 4, 0, 0)` 探测时区偏移，在夏令时切换日算错偏移；`formatDegreeMinute` 输出 `"29°60′"`、`placementStability` 因 `Math.round(29.55) === 30` 误判稳定并溢出为 `30°`。
  - 若直接套用 ADR-0092 的 `resolveBirthTime`（扣东八区差值 + 真太阳时修正），海外城市与西方占星口径会被算错。
- **行运与规则层失真**：
  - `transit-selection.ts` 用 `orbLimit - swept/2` 估算代理排序，实测金样盘 Top 8 全被月亮霸榜，真实最小偏差 `0.722°` 的土星拱木星落选；按日采样 + 合相 `delta` 恒非负导致近地点月亮在 `2°` 容许度下漏检 `1/7`。
  - 500 盘压测：7 宫空宫 `48.8%`、10 宫空宫 `46.6%`（平均每盘空宫 `5.63/12`），而首屏缺命主星与 7/10 宫主飞宫解读；格局存在跨模式 T 三角（12/94）、跨元素大三角（3/16）、纯外行星 T 三角（7/94）与纯外行星群星。
  - `unknown` 档 17.5% 出现「相位 `stability: 'stable'` 但端点 `planet.sign: null`」（根因是 `deriveAspectFactsFromRanges` 只看区间分离角不看端点星座稳定性），前端星盘轮画出幽灵连线；10.5% 因月亮或上升 `sign: null` 误报「缺失元素」。
  - 样本区间行星的 `house` 直接取区间起点 `snapshots[0]` 宫位，可能把跨宫区间冒充成单一落宫；`angle:midheaven:sign` 被 UI 误标为「上升」，`qa-events.ts` 丢弃所有 `angle:*` 引用。
- **原型断语重复度偏高**：5 盘 + 50 盘最小原型实测，`dominantMismatch` 张力缺失（14% 盘日月元素与主导元素冲突），`keyAspect.life` 通用骨架 4-gram Jaccard 均值达 `41.2%`；`topic` 字段在前后端间半闲置（后端忽略、前端做与后端不一致的重复排序）。
- **数据与身份残留不一致**：`GLOSSARY.md` 与 ADR-0060 已明确下线匿名设备身份、首屏接口全部 `withAuth`（401），但星座仍残留 `astrology-temp-record.ts`（sessionStorage 临时记录）与 `migrateTempRecordToHistory` 迁移弹窗死代码；旧星座 IndexedDB 快照无 `schemaVersion`，且换星历后旧快照度数/宫头不可信。

**星历选型依据**（源码与包实测核对）：
- 首选 `@astrologer/ephemera@1.3.0`（MIT，0 运行时依赖，ESM）：基于公有领域 NASA/JPL DE440、VSOP87D / ELP2000-82B、IMCCE 与 Hipparcos 的自研 C 核心编译为 WASM，不涉 Swiss Ephemeris AGPL 源码。`ephemeris-1as-chiron.wasm`（约 254KB）已内置 1″ 星历与凯龙，`createEphemeraSync({ module: '1as-chiron' })` 默认 `data: []` 即可工作、**不需要外部 `.bin` 数据文件**（`eph-1as-chiron.bin` 仅为可选外部表）。32 样本实测十星最大误差 `0.010′`、凯龙 `0.008′`、真北交 `0.041′`、极圈 ASC 与 Swiss 偏差 `0°`、单盘约 `0.033ms`（数据见 `reference/results-01-ephemeris.json`）。包内 LICENSE 为 `Copyright (c) 2026 Intellecat`，须保留版权说明。
- 纯 JS 备选 `celestine@0.10.2`（MIT）：仅在 standalone 产物 `.wasm` 追踪确实无法修复时启用，且必须修正其极圈 ASC `180°` 反转并禁用其自带 `summary`/`patterns`。
- 排除项：`swisseph-wasm`、`openastrology-library`、`stellium` 受 AGPL-3.0 约束，严禁进入 `package.json`、lockfile 与生产运行时；`swisseph-wasm` 只在仓库外沙箱作离线金样对拍标尺。`natalengine` 有漏星 Bug 且硬绑 MCP SDK，排除。`caelus` 只借鉴格局抑制与尊贵度思路，不引依赖。

## 决策

### 一、首屏协议、配额与旧档案

1. **首屏单次 JSON、零模型零计费**：`POST /api/destiny/astrology/report` 改为手写 `withAuth` 包装（对齐 `ziwei-report/route.ts`，不再使用硬包 `createSseResponse` 的 `createReportHandler`），在请求内同步完成 `profile → computeChartFacts → chart-analysis → local-report`，返回 `NextResponse.json({ schemaVersion: 2, chartFacts, analysis, report })`（`report` 沿用 `AstrologyInterpretationReport` 四分区外壳）。移除首屏 `resolveModelConfig`、`QuotaSession.reserve`/`createQuotaStream`/`streamModel` 与 `maxDuration = 300`。首屏 **0 模型调用、0 Token、0 配额扣减**，未配置模型 API Key 或账户配额为 0 时照常完整出盘。删除「AI 全盘深度合参」提法，AI 入口统一为「星语问答」。
2. **旧星座档案静默清理**：新档案在 `reportData` 顶层写 `schemaVersion: 2`（`report` 必为完整对象，不再有 `interpretation?` 空值形态）；在 `history-store.ts` persist `merge` 链末尾（`cleanLegacyQimenItems` 之后）追加 `cleanLegacyAstrologyItems`，静默剔除 `subType === 'astrology'` 且 `reportData?.schemaVersion !== 2` 的记录，不弹提示、不增加 `legacyCleanupNoticeCount`；单测守卫紫微/八字/合盘/奇门记录不误删，并把原先用「无 `schemaVersion` 的 astrology 记录」作保留对照的测试夹具（如 `history-store.test.ts:130/158/276/288`）改为 `{ schemaVersion: 2 }`。删除首屏 SSE 死代码，但保留并迁移追问仍在用的 `takeSseFrames`（见第八节）。

### 二、出生时间口径（星盘民用时间）

3. **当地民用钟表时间直转 UTC**：星座采用「星盘民用时间」（`GLOSSARY.md` `AstrologyCivilTime`）：用户填写的当地钟表时刻，按出生城市 IANA 时区（含当地夏令时规则）经 `resolveLocalWallTime` 直接换算 UTC。**严禁调用 `resolveBirthTime`**（不减东八区、不做真太阳时修正），不提供「所填已是标准时间」开关。废掉 `astrology-mappers.ts` 的 `Date.UTC(y, m-1, d, 4, 0, 0)` 探测与 `timezone.ts` 的重复轮子（直接复用 `@repo/shared` `birthplace` 导出的 `resolveLocalWallTime`，保持接口一致）。
4. **回拨重复与拨快不存在处理**：
   - `ambiguous === true`（夏令时回拨同一时刻出现两次）：就地展示二选一控件（「第一次出现（夏令时）」/「第二次出现（标准时）」，默认第一次），非重复时段不显示；表单与请求 schema 带 `localTimeDisambiguation: 'first' | 'second' | null`。批次 1 先落在现有第二步表单，批次 2 并入单屏。
   - `nonexistent === true`（夏令时拨快不存在时刻）：前端表单直接提示「该时刻因夏令时拨快而不存在，请核对或改选其他时间」并拦截提交（**不采用** `resolveLocalWallTime` 默认的按跳变前偏移顺延行为，也不修改该公用函数以免影响其他三门）；后端 `profile` 构造函数同样对非精确档 `nonexistent` 输入拒绝（400），不信前端传来的 UTC 偏移，始终由后端按原始字段 + `resolveLocalWallTime` 重建 `profile`。

### 三、事实层、额外星点与核心结构露出

5. **凯龙与南北交存 `extraPoints`，不动 `PlanetBody`**：
   - `PlanetBody` 保持十星不变（避免前端 8+ 处 `Record<PlanetBody, ...>` 穷举映射崩坏）。`AstrologyChartFacts` 新增 `extraPoints?: { chiron: PointPlacement; northNode: PointPlacement; southNode: PointPlacement }`（`PointPlacement` 复用 `PlanetPlacement` 形状；北交取 `TrueNode`、南交 = 北交 `+180°`；稳定性与 `house` 沿用区间采样规则，未知档不算宫位/上升相关量，`house` 区间不全一致则为 `null`）。
   - 本命 `aspects` 仍只对十星两两计算，冻结 `ORB_TABLE`（合/冲 `8°`、刑/拱 `6°`、六合 `4°`，`ORB_TABLE_VERSION` 不变）不变，凯龙/南北交本轮不进本命相位表。
   - 星盘轮（2D SVG 与 3D WebGL）本轮**不画**这三点，只在结果页核心结构区/深度清单与文字解读展示。
6. **行运精确计算与排序**：本命 `ORB_TABLE` 不变，行运容许度独立收紧为木/土/天/海/冥 `2°`、日/水/金/火 `3°`、月亮 `1.5°`。检索按月亮 `1h`、日水金火 `3h`、木土天海冥 `6h` 步长采样 + 局部极小值/跨界精确求精（二分/抛物线/黄金分割），确保 `2°` 容许度近地点月亮零漏检。`TransitFact` 在 v2 契约中明确包含 `minOrb: number`（真实最小偏差，2 位小数）、`peakAt: string`（周内最接近精确成相时刻 ISO）、`exact: boolean`（`minOrb <= 0.05°`）、`phase: 'applying' | 'separating'`（当前时刻早于 `peakAt` 为 `applying`「正走向本周最紧点」，否则为 `separating`「已过本周最紧点」）。
   - `transit-selection.ts` 就地重写：删除 `TRANSIT_DAILY_MOTION` 与 `estimateTransitTightness`（`orbLimit - swept/2` 代理），按 `minOrb` 升序，当两条 `minOrb` 差 `≤ 0.3°` 时慢行星（木土天海冥）优先于个人星、非月亮优先于月亮；展示取 **Top 5 且月亮最多 1 席**（仅当非月亮行运不足时才用月亮补第 1 席，不让月亮霸榜），copilot 上下文可取前 8 条。
7. **相位与宫位稳定性、进位与缺失元素口径**：
   - `deriveAspectFactsFromRanges` 在事实层修复：凡任一参与行星 `sign === null`（区间星座不稳定）的相位强制标 `stability: 'unstable'`（`orb: null`、`strength: null`），让星盘轮不再画出幽灵连线；`signOnly` 行星相位仍按原分离角窗口判 `stable`（`orb` 为代表估值）。规则层/合成层保留 `sign !== null` 二次断言。
   - `house` 与 `extraPoints.house` 必须区间所有采样点宫位号完全一致才填，否则为 `null`（修掉取 `snapshots[0]` 宫位的跨宫冒充隐患）。
   - 修 `formatDegreeMinute`（`29.999°` 进位到下一度分位，绝不输出 `29°60′`，满 `30°` 归零）与 `placementStability`（度数取整边界防溢出 `30°`）。
   - 缺失元素门槛：`sun.sign !== null && moon.sign !== null && ascendant.sign !== null`；元素/模式权重：日/月/升 `2`、水/金/火 `1.5`、木/土 `1`、三王星 `0.5`，仅对 `sign !== null` 的星体计入（`ascendant` 仅 `sign !== null` 时计入）。
8. **命盘格局严格白名单**（个人行星 = `{sun, moon, mercury, venus, mars}`，所有格局至少 1 颗个人行星且成员 `sign !== null`、相位 `stable`）：
   - 群星：同一星座 `≥3` 颗行星且含 `≥1` 颗个人行星（不要求两两合相）；同宫群星不另出重复卡（有宫位档时并入同一群星条目的落宫说明）；无宫位档不判宫位类格局。
   - 大三角：3 边均为 `stable` `trine`（继承 `ORB_TABLE.trine = 6°`）且 3 星同元素。
   - T 三角：一对 `stable` `opposition`（`≤8°`）+ 两端各与顶点有 `stable` `square`（`≤6°`）且 3 星同模式（基本/固定/变动）。
   - 大十字：4 颗不同星构成 2 组对分 + 4 组刑闭环且 4 星同模式；大十字抑制由其 4 顶点组成的子 T 三角。
9. **结果页最小结构化露出（不搞 P3 4 Tab 大重构）**：
   - 保留现有四分区外壳、布局与 ADR-0005 `<AstrologyWheelTransition />` 共享元素转场（本轮**不做**「星盘置顶 + 4 Tab + 底部呼吸弥散光追问舱」的 P3 视觉大重构）。
   - 在深度区 `AstrologyDeepDive` 新增「命盘核心结构」区展示 `analysis`：① 四元素 + 三模式配比条（含主导/缺失标注）；② 命中格局徽章（群星/大三角/T 三角/大十字，无则不显示）；③ 命主星、7 宫主、10 宫主飞宫（带现代共主星并注，无宫位档隐藏）；④ 入庙/擢升等优势星标签；⑤ 凯龙与南北交落座/落宫。
   - `report.transits` 恒为非 null 对象，无行运时 `opportunity/caution/action` 与 `transitReferences` 为空（前端隐藏三角改显一行说明），`keyAspects` 照常由词典独立生成填入（未知时间精度不再因 `weekly: null` 导致关键相位永远 `pending`）。
   - 引用片白名单与映射扩展：新增 `point:chiron:sign`、`point:northNode:sign`、`point:southNode:sign`（及适用逆行键）、`ruler:ascendant` / `ruler:7` / `ruler:10`、`pattern:<id>` 入 `buildFactReferenceKeys`；`qa-events.ts` 支持 `angle:*`、`point:*`、`ruler:*` 等解析，`astrology-life-modules.tsx` 的 `factChipOf`、`astrology-summary-section.tsx` 的 `refLabel` 同步补齐；修 `angle:midheaven:sign` 误显「上升」为「天顶」；`point:*` 的 `AstrologyQaCitation.body` 不硬塞非十星值（置 `null` 并定位到补充点/核心结构卡），避免星盘轮查找崩溃。
10. **本周行运窗口口径**：按出生城市当地时区（`profile.timezone`）周一 00:00 起至下周一 00:00 换算 UTC 毫秒窗口（替代旧 `startOfNaturalWeekUtc` 周一 00:00 UTC 口径，旧函数不再被引用则清理或改造）；`formatWeekRange` 用同一时区格式化首尾本地日期。

### 四、守护、尊贵度与断语库发布门槛

11. **双轨守护与尊贵度展示**：命主星、各宫宫主星与飞宫、先天尊贵度一律按**古典 7 星守护**（日、月、水、金、火、木、土）；天蝎/水瓶/双鱼的现代守护星（冥/天/海）只作并注展示与写入 prompt，不取代宫主星本体。尊贵度徽章直接用术语「入庙 / 擢升 / 落陷 / 失势」四词，且徽章下或句中永远紧跟一句白话解释（术语不裸奔；只挑落此四档的代表星展示，普通星不强贴标签）。
12. **断语库目录与合成器位置**：`chart-analysis.ts`、`local-report.ts`、`dictionaries/` 均放在 `apps/web/src/lib/astrology/` 下，就近复用 `chart-facts.ts` / `zh-names.ts` / `interpretation.ts`（其中 `SUN_READINGS`/`MOON_READINGS`/`ASCENDANT_READINGS` 36 条复用进 `big-three.ts`）。不迁 `packages/shared`，避免 `runtimeDepsOid` 跨包闭合变动与大量路径搬家。`chart-engine.ts`（ephemera 内核）保持服务端独占，更新 `chart-engine-isolation.test.ts` 的 `SERVER_ONLY_PACKAGES` 为 `@astrologer/ephemera` 等实际服务端包。注意 `chart-engine.ts`、`zodiac-geometry.ts`、`timezone.ts`（若被引擎引用）会被 `scripts/freeze-sample-chart.mjs` 以 Node `--experimental-strip-types` 直接 import，本地相对模块导入须保留 `.ts` 扩展名，确保该脚本能跑通。**修订（2026-12-30）**：位置决策已被 ADR-0096 取代（安卓离线需要，引擎下沉到 `@repo/destiny-engine`）；「不迁 `packages/shared`」与「本地相对模块导入须保留 `.ts` 扩展名」两条仍成立。
13. **词典拆分与防复读设计**（`dictionaries/`）：`headlines.ts`（主轴 + `dominantMismatch` 张力连接句 + 格局槽位，组合 120+，`golden-headlines.ts` 的 28 条样例经审校后作为素材迁入，原文件删除）、`house-rulers.ts`（命主星飞 12 宫、7 宫主飞 12 宫走感情关系视角、10 宫主飞 12 宫走事业视角，三者严格独立措辞，严禁共用同一句宫位短语）、`aspect-readings.ts`（高频核心相位独立 `energy/life/practice` 三段式，禁万能骨架）、`extra-points.ts`（南北交/凯龙克制成长短句）、`transit-guidance.ts`（行运星组 × 本命目标 × 相位 × `phase` 生成行动三角，带真实 `minOrb` 与峰值日期）、`planet-houses.ts`（古典 7 星 × 12 宫）、`module-rules.ts`（`who`/`love`/`career`/`strengths`/`week` 选材规则，空宫走宫主飞宫）。
14. **断语发布三道门槛**（对齐 ADR-0093 / ADR-0094 纪律）：
    - **① 负责人定稿样稿**：先产出 20–30 条核心样稿（`.scratch/astrology-zero-ai/review-samples.md`，覆盖主轴与 `dominantMismatch` 张力句、7 宫主 vs 10 宫主飞宫对照、相位三段式、凯龙/南北交、行运三角），经产品负责人定稿后再扩写全库。
    - **② 独立 reviewer 子代理审校**：新建 `.claude/agents/astrology-reviewer.md`（仿 `qimen-reviewer.md`，只审不改生产代码），全量审校全部断语条目与抽样拼装稿。
    - **③ 机器门禁**（进 `local-report.test.ts` 与离线检查脚本）：
      - 字数上限（不计标点的净字数口径）：`headline.text` 18–28 字、`summary ≤ 120`、`action ≤ 60`、`keyAspects` 的 `energy/life/practice` 各 `≤ 60`；
      - 禁用词表：`一定、一定会、必然、注定、命中注定、绝对、永远、改运、转运、消灾、化解、血光、牢狱、绝症、必离婚、必分手、必破产、克夫、克妻、必凶、大凶、大吉`（不误伤「入庙/擢升/落陷/失势」等术语）；
      - 随机跑 **1000 张盘**（覆盖三档精度、高纬整宫回退、空宫、共主星、无行运）：0 空字段、0 非法引用、0 禁用词、`unknown` 档 0 宫位/上升/度数泄露、空宫盘 7/10 宫主飞宫解释覆盖率 100%、同一盘内任意两段正文整句完全相同 = 0、模块相邻文本 4-gram Jaccard 均值 `< 25%` 硬门禁并输出实测报告；`local-report.test.ts` 另保留 50+ 随机盘日常回归门禁。

### 五、关注主题 `topic`

15. **保留并真正生效**：保留 `topic`（取值 `'self' | 'love' | 'career' | 'recent' | null`，与现有表单类型一致）与单选胶囊。模块排序收口到后端 `local-report.ts`：按 `topic` 把对应模块（`who` / `love` / `career` / `week`）排到首位，`null` 时保持 `who → love → career → strengths → week` 固定顺序；前端 `astrology-result-view.tsx` 删除重复的 `topicToModule` 排序映射，直接使用后端返回的 `modules` 顺序并默认展开首项/高亮，保证历史恢复一致。动态追问芯片第 1 条优先围绕 `topic` 对应议题生成；`topic` 不影响星盘真值与命盘核心结构卡。表单右侧预览轮保留「太阳滑动 + 示例盘（标注其余星体为示例状态）」现状，不把 WASM 星历引入客户端 bundle。

### 六、星语问答（追问）契约

16. **保留独立路由、SSE 引用片与服务端重算**：
    - 保留 `POST /api/destiny/astrology/copilot` 独立路由（不并入 `/api/destiny/copilot` 分发器，也不给 `/api/destiny/copilot` 加 `astrology` 转发）。SSE 帧格式不变：正常回答 `text-delta`… → `answer`（完整 `{ kind, text, citations }`），敏感拦截 `answer(kind='blocked')`，失败 `error`。
    - **请求 schema 与首屏共用** `AstrologyBirthRequestSchema`（原始生辰字段：`birthDate / birthTime / timePrecision / approximateSlot / location / topic / localTimeDisambiguation`），**禁止接收前端上传的 `report.facts` / `report.modules`**；服务端按同一函数重算 `profile → computeChartFacts → chart-analysis → local-report` 作为唯一事实源。另收 `question`（1–200 字）与可选 `history`（最近 10 轮，上限 20 条 `{ role: 'user'|'assistant', content }`，单条 ≤2000 字；前端从 `astrology-qa.tsx` 的 `messages` 提取并丢弃超出部分）。对话只存页面本地 state，**不写入命理档案**。
17. **模型、prompt 与安全计费闭环**：
    - prompt 注入高阶分析摘要：元素/模式与 `dominantMismatch`、古典 7 星尊贵度 + 天蝎/水瓶/双鱼现代守护并注、命主星与 7/10 宫主飞宫、严格格局结果、`extraPoints` 南北交/凯龙、精确行运 `minOrb`/`phase`/`peakAt` 与本周当地区间。复用改造后的 `buildAstrologyPromptPayload` / `buildHiddenFacts`；`allowedRefs` 扩入 `point:*` / `angle:*` / `ruler:*` 等新键，`qa-events.ts` 同步解析。
    - 继续用 `deepseek-flash`（`/responses`，ADR-0090）+ `ASTROLOGY_QA_JSON_SCHEMA`（`createAnswerTextScanner` 流式扫正文 + `answer` 帧给完整 `text` 与 `citations`）、`temperature: 0.3`、`maxOutputTokens: 2048`、timeout `55s`。保留 `QuotaSession.reserve` + `createQuotaStream` 计费与 402 额度弹窗，失败/未产出释放预留。
    - **敏感话题拦截收紧为「高风险求判词组」**（`astrology-qa-safety.ts`，保留「前置硬拦截 0 Token 0 扣费 + prompt 软红线」双层防护，命中走 `createBlockedStream` 与琥珀色气泡，话术保留「不能据此作出医疗、财务或法律判断」）：
      - 医疗只拦求诊疗/生死/怀育结果判词（`诊断|确诊|绝症|癌症.*能|要不要手术|停药|吃什么药能治|流产.*怎么|会死吗|还能活`），放行「健康注意 / 焦虑情绪调节」（prompt 禁诊断、开药、停药、预测生死）；
      - 财务只拦具体标的买卖指令/赌博（`股票.*买|基金.*买|推荐.*股|抄底|满仓|梭哈|杠杆|彩票.*号|赌博.*赢|赌博|必赚|稳赚|哪只股|币圈.*入`），放行「财运趋势 / 理财习惯 / 买房时机参考」（prompt 禁荐股、给买卖点位与收益承诺）；
      - 法律只拦逃避处罚/犯罪指导/胜诉保证（`怎么逃避.*处罚|怎么转移财产.*躲|判刑.*几年.*保证|胜诉.*保证|必赢.*官司|酒驾.*逃`），放行「合同纠纷注意 / 离婚对关系模式影响」（prompt 禁具体法律策略或胜诉保证，建议咨询执业律师）；
      - 测试必须覆盖「宽词放行」与「高危词必拦」两类用例。
18. **3 条动态追问芯片**：`GUIDE_QUESTIONS` 3 条写死引导句替换为按本盘真实结构确定性生成的 3 条追问芯片（首条按 `topic` 优先；有 7/10 空宫出宫主飞宫问题；有格局出格局问题；否则按最强行运出本周问题）。**点击即发送并按现有 `QuotaSession` 配额计费**，未点击 0 Token 0 扣费。

### 七、登录边界、前端状态机与加载仪式

19. **首屏保持登录并清理匿名死代码**：首屏接口继续 `withAuth`（未登录 401，与紫微/八字/奇门一致）。物理删除永不触发的匿名临时记录链路：`stores/astrology-temp-record.ts`、`history.ts` 的 sessionStorage 匿名写入分支与 `migrateTempRecordToHistory`、`astrology-workspace.tsx` 的临时记录迁移确认逻辑与 `astrology-entry-home.tsx` 对 `tempRecord` 的兜底引用。
20. **状态机原子写入、删除解读降级死分支**：单次 JSON 到达后原子写入 `chartFacts`、`analysis` 与 `report`，`interpretation.status` 直接为 `'ready'`。删除 `unavailable` 状态与 `reason: 'model'|'quota'|'not-wired'`、`AstrologyInterpretationNotice` 组件（`astrology-interpretation-notice.tsx`）、`astrologySession.retryInterpretation`、`retryInterpretation` 模式与 `beginAstrologyInterpretationRetry` 等只为流式降级服务的 action。`destiny-workspace-store.ts` 保留具名写入原则（禁裸 `setWorkspaceState` 写 `chartFacts`/`interpretation`），收编为原子结果 action（如 `applyAstrologyResult({ chartFacts, analysis, report })`，配合 `beginAstrologySession`、`failAstrologySession`、`restoreAstrologyWorkspace`），同步在实现批次更新 ADR-0006 附注。失败只剩整个请求超时/网络失败（重走 `submit` 整单重试）。`interpretation` 类型如保留 `idle` 仅作初始态，`ready` 必有非空 `report`。
21. **900ms 短仪式与去首屏 AI 字样**：`WINDOW_END_AT` 从 `3200ms` 改为 `900ms`，四段进度压缩为 3 段（约 300ms 一段），第 4 段「AI 正在基于星盘事实整理宇宙重点」改为「正在基于星盘事实整理你的宇宙重点」；转场闸门为「900ms 走满 **且** 单次 JSON 完整返回」，保留 `<AstrologyWheelTransition />` 共享元素转场。结果页首屏文案（含 `astrology-deep-dive.tsx` 的「AI 解读未完成，可回上方重试」等）统一改为「星盘结构解读 / 命盘解读」类表述；**星语问答区保留「AI」标识**（如 `astrology-insights-section.tsx` 的「AI 星语问答」），明示追问才由模型作答并消耗配额。前端 UI 遵循 `DESIGN.md`（消除 `astrology-interpretation-notice.tsx` 等残留硬编码色值）与移动端 ≥44px 热区规范。

### 八、死链路物理删除与 SSE 工具归位

22. **物理删除清单**（同步清理/重写对应测试）：
    - 删除 `lib/astrology/report-events.ts`；
    - 删除 `app/api/destiny/astrology/_lib/astrology-report-json-schema.ts`；
    - 删除 `app/api/destiny/astrology/_lib/astrology-report-sections.ts`（含 `createReportSectionScanner` 与 `parse*Section` 整文件删除，不做本地运行时 Zod 二次重解析）；
    - 删除 `app/api/destiny/astrology/_lib/golden-headlines.ts`（可用素材迁入 `dictionaries/headlines.ts`）；
    - 从 `astrology-prompt.ts` 删除 `buildAstrologySystemPrompt` / `buildAstrologyUserPrompt`（首屏模型 prompt），**保留并改造** `buildAstrologyPromptPayload` / `buildHiddenFacts` / `AstrologyPromptPayload` 供追问使用；
    - 删除 `chart-request.ts` 的首屏 SSE 消费与 `retryInterpretation` 分支，重写为单次 JSON 请求门面（`astrologySession.submit` / `abort`，失败整单重试走 `submit`）。
23. **本地合成正确性靠类型 + 测试门禁，不靠线上 Zod 吞错**：`local-report.ts` 直接以 TypeScript 类型构造报告；线上仅保留轻量纯函数引用白名单守卫（如 `filterFactReferences` / 隐藏字段强制守卫），字数、非空、重复率、覆盖率与精度泄露门禁全部落在 `local-report.test.ts` 与离线脚本中，避免线上静默截断掩盖断语库 Bug。
24. **SSE 解析工具归位**：把 `takeSseFrames` 从 `chart-request.ts` 挪到 `apps/web/src/lib/utils/sse.ts`（与 `encodeSseEvent` 同处）；`chart-request.ts` 不再导出 SSE 解析；`qa-request.ts` 改为从 `@/lib/utils/sse` 导入 `takeSseFrames` 并在内部按 `AstrologyQaEvent` 解析帧（不再经返回 `AstrologyReportEvent` 的 `parseSseFrame`）。`qa-request.ts` 请求体改为 `{ ...原始生辰表单字段, question, history }`（与后端 schema 一致）。

### 九、星历落地、许可证与验收

25. **接入与 standalone 追踪**：
    - `apps/web` 新增依赖 `@astrologer/ephemera@1.3.0`，移除不再使用的 `circular-natal-horoscope-js`（以及不再被引用的 `tz-lookup` 等直接/间接冗余依赖，以实际引用检查为准）。
    - `chart-engine.ts` 以**模块级单例**缓存 `createEphemeraSync({ module: '1as-chiron' })`（避免每次请求重复读盘实例化 WASM），直接把绝对 UTC 时刻换算为儒略日 `jd` 传给星历函数，彻底删除 `originForUtcInstant` 与 `tz-lookup` 补丁路径。
    - `housesInfo(jdUt, lon, lat, system)` 参数顺序严格为**先经度 `lon` 后纬度 `lat`**；高纬/宫制不闭合时显式回退 `HouseSystem.WholeSign`（整宫制），不留 `porphyry`。
    - `next.config.ts` 配置 `serverExternalPackages: ['@astrologer/ephemera']`（并入现有数组）与 `outputFileTracingIncludes`，追踪 `wasm/**/*`（`ephemeris-1as-chiron.wasm` 等）与包入口 js / `package.json`，glob 参考仓库现有 Prisma pnpm 路径写法：`../../node_modules/.pnpm/@astrologer+ephemera@*/node_modules/@astrologer/ephemera/...`。**不需要也不追踪 `.bin` 文件**。
    - 递增 `ENGINE_VERSION`，用固定时刻运行 `node scripts/freeze-sample-chart.mjs --at=<固定ISO时刻> --write` 重新冻结 `sample-chart.ts`（避免行运随当前时间漂移），保留 `pyswisseph` 金样核对。
26. **精度验收（离线金样对拍，不把 AGPL 引进仓库）**：
    - `swisseph-wasm` **不加入 `package.json` 与 lockfile**。利用外部沙箱已安装的 `swisseph-wasm` 离线生成金样 JSON  fixture 存入仓库（如 `apps/web/src/lib/astrology/__fixtures__/`），单测离线断言十星、ASC/MC、凯龙、真北交与 Swiss 误差 **`< 0.5′`**，并覆盖 `1988-09-11 01:30` 上海回拨第 1/2 次、`2024-03-10` 洛杉矶与 `2024-11-03` 纽约夏令时切换、高纬整宫回退、凯龙与真北交、`29°60′`/`30°` 进位、`2°` 行运近地点月亮零漏检与月亮不霸榜。
    - **真实 standalone 产物实测**：隔离构建目录（`.next-qa-build`）跑 `output: 'standalone'` 构建后，检查 standalone 产物内确实包含 `ephemeris-1as-chiron.wasm` 并**实际启动 standalone 服务调用排盘接口/执行排盘验证**（不只以 `next build` 退出码 0 为通过）。只有当 `.wasm` 追踪确实无法修复时，才显式切换 `celestine@0.10.2`（补极圈 ASC `180°` 修正、禁用其默认 `summary`/`patterns`）并回写本 ADR 与方案。
    - 保留包内 MIT LICENSE（`Copyright (c) 2026 Intellecat`）版权说明。4 组审计脚本与结果 JSON 已归档在 `.scratch/astrology-zero-ai/reference/`（不含 `node_modules`），实施期只作对照参考，不进 `apps/web` 生产依赖与编译路径。

### 十、交付批次、QA 车道与验收环境

27. **分两批串行交付，本轮不做 P3**：
    - **批次 1（核心零 AI 闭环，标准车道、单会话串行）**：包含 P0（ephemera 替换、Bug 清零、`extraPoints`、行运真实计算、`chart-analysis.ts`）+ P1（`dictionaries/`、`local-report.ts`、首屏 `report` 改单次 JSON 零模型不扣配额、仪式窗 `900ms` 与去 AI 文案）+ P2 的追问与最小露出部分（copilot 服务端重算 + 高阶分析注入 + 敏感拦截收紧与配额计费保留、3 条动态追问芯片替换并点击发送计费、「命盘核心结构」区、`schemaVersion: 2` 旧档案清理、首屏 SSE/AI/解读降级/匿名临时记录死链路删除）。完成后「零 AI 首屏 + AI 追问重算」即完整闭环。
    - **批次 2（表单交互精简，另起 spec、标准车道单会话串行）**：两步表单合并为单屏（去掉 `formStep` 切换，保留城市搜索、右侧「太阳滑动 + 示例盘」预览轮、ADR-0005/0006 约束与 `DESIGN.md` 视觉规范），时间歧义/夏令时/日期校验收口到单屏，入口首页与表单动线对齐；合并后清理废弃的 `astrology-form-step1.tsx` / `step2.tsx`。批次 2 触及表单生产代码与命理推演核心链路，同样须跑阶段 5 浏览器验收。
    - **完成附注（2026-12-29）**：批次 2 已在 `.scratch/fix-ui-report-remaining-all/` 落地——`formStep` 状态与 `astrology-form-step1.tsx` / `astrology-form-step2.tsx` 已删除，字段迁入 `astrology-form-sections.tsx` 并由单屏 `astrology-form.tsx` 承载，夏令时歧义/拨快与日期/城市校验统一在唯一提交按钮触发并聚焦首错。与原文差异说明：经源码核实仓库并无「右侧太阳滑动 + 示例盘预览轮」组件（原有的是表单内太阳星座预览条与 `MiniClock` 小钟面），故按 `DESIGN.md` 保留「右侧示例星盘随日期滑太阳 + 太阳星座预览条」视觉说明，并删除 `MiniClock` 小钟面装饰。
    - **P3（结果页星盘置顶 + 4 Tab + 底部呼吸弥散光追问舱）本轮明确不做**，留作后续独立 UI 专项。
28. **QA 车道与核心链路判定**：批次 1 与批次 2 均按客观判据走**标准车道**（生产行为变更/局部架构重构、单包 `apps/web` 内改动、单会话串行可完成；不走 `/to-tickets` 与 `/implement-spec` 并行实现子代理）。两者均触及 `命理推演` 核心链路，批次 1 还触及 `对话（命理顾问追问）`、`历史（命理档案库）` 与 `计费`（首屏取消扣费 + 追问计费），**阶段 5 浏览器验收不可跳过**。流程路线：`/grill-with-docs` → `/to-spec` → `/qa-test-planner` → `/implement`。
29. **独立 worktree 隔离开发与未提交产物交接**：为避免当前工作区奇门零 AI 并行会话的大量已暂存未提交改动（含 `history-store.ts`、`GLOSSARY.md`、`CLAUDE.md`、`package.json`）污染 `qa init` 基线、引发 `STALE_CHECK` 或 `.next`/端口冲突，批次 1 在独立 git worktree 中实施（从 `master_mingli` 当前 `HEAD` 拉新分支 `feat/astrology-zero-ai`，目录如 `../ai-aggregation-astro`），需同步配置 `.env` / `apps/web/.env.local` 与 `pnpm install`，dev 使用独立端口（如 `3031`）。**未提交/被忽略产物交接**（worktree 不会自动带上，须显式复制，不替奇门会话执行 `git add`/`git commit`）：
    - `.scratch/` 已被 `.gitignore` 忽略：须把主工作区的 `.scratch/astrology-zero-ai/reference/` 复制到 worktree 同路径；批次 1 的 `spec.md`、样稿 `review-samples.md`、审校记录与 `_qa/` 直接在 **worktree 内** 的 `.scratch/astrology-zero-ai/` 下编写与运行 `qa` CLI（确保 `init` 的 featureDir 与 git root 同属 worktree）。
    - `docs/adr/0095-...md`（untracked）与修订后的 `docs/plans/2026-12-25-astrology-zero-ai-first-screen-plan.md`（未暂存）：原样复制进 worktree。
    - `GLOSSARY.md`（当前为 `MM`：奇门 staged 内容 + 本次未暂存的星座词条叠加）：worktree 内从 `HEAD` 版 `GLOSSARY.md` 出发，**只合入星座相关的词条修订**（`命理会话`、`断语库`、`命理模型`、`钟表时间` 与 7 条新词条），不把奇门未提交的 staged 词条混进星座分支提交；奇门会话在主工作区自行提交其 staged 部分，最终合并回 `master_mingli` 时 `GLOSSARY.md`（`断语库`/`命理模型` 等相邻行）、`history-store.ts` 的 `merge` 链（保留 `cleanLegacyQimenItems` 与 `cleanLegacyAstrologyItems` 串联）及 `CLAUDE.md` 均手工保留双方并集。
30. **阶段 5 浏览器探针方案（C1）**：采用**隔离 Playwright 进程 + Prisma 现场创建一次性测试账号**（仿 `.scratch/qimen-zero-ai/scripts/run-browser-isolated.mjs`，不共用桌面 `ego-browser` 登录态以免被并行会话登出；纯未登录 401/重定向用 API 接缝 `fetch(..., { redirect: 'manual' })` 断言），产出合法 `QA_PROBE` JSON 并满足声明式 `probeContract`。三条核心 `VisualTarget`：
    - **VT-1（首屏零 AI 闭环）**：准确档含夏令时城市生辰提交 → 900ms 仪式后单次 JSON 直出宇宙护照、主轴、大三要素、「命盘核心结构」区；网络层断言 `/api/destiny/astrology/report` 返回 JSON 且账户配额前后不变；全页无「重试解读 / AI 解读没有完成」字样。
    - **VT-2（时间精度降级与核心结构守卫）**：未知时间档断言无上升/宫位/度数泄露、核心结构区隐藏宫主飞宫与宫位项但正常显示四元素与行星落座；空宫盘断言 7/10 宫主飞宫说明可见，点击引用片可定位到对应卡片。
    - **VT-3（星语问答追问计费与动态芯片）**：未点击芯片前追问接口 0 调用；点击第 1 条动态芯片即发送 → 流式出字 → 收到 `answer` 帧与可点击引用片、配额扣减；敏感高危求判词组触发前置 `kind='blocked'` 安全话术且不扣配额；未登录请求接口返回 401（API 接缝断言）。

## 取代

* **ADR-0090 第 1 条中「`deepseek-flash` 用于（星座）首屏解读生成」的用途**：星座首屏改为断语库确定性生成，`deepseek-flash` 只用于星语问答追问（紫微、八字、奇门此前已由 ADR-0091/0093/0094 各自取代）。模型仍唯一使用 `deepseek-flash` 走 `/responses` 的规定不变。
* **ADR-0092 第 4 条（默认把钟表时间换算为东八区标准时间、「所填已是标准时间」开关）与第 5 条（农历→夏令时→真太阳时→排盘顺序）对星座寰宇的适用**：星座寰宇改用「星盘民用时间」口径（按出生地 IANA 时区直转 UTC，不减东八区、不做真太阳时修正、无「已是标准时间」开关；回拨重复须指明第一次/第二次，拨快不存在时刻直接拦截）。ADR-0092 第 1/2/3/6 条（公用城市库含海外、精度到区县、IANA/Intl 时区库、其他三门口径）继续有效。
* **ADR-0006 表格中星座首屏面向流式 AI 报告的 7 个 action 形态**：保留「具名 action 写入、禁止裸 `setWorkspaceState` 修改 `chartFacts`/`interpretation`、迟到与终态守卫内收 store」的核心契约，但删除 `beginAstrologyInterpretationRetry` 及按分区累计的流式语义，改为原子结果写入（`applyAstrologyResult` 等）；随批次 1 实现同步更新 ADR-0006 文档附注。
* **原实施方案 `docs/plans/2026-12-25-astrology-zero-ai-first-screen-plan.md`（2026-12-27 版）中未定的旧表述**：「接口协议二选一（推荐 JSON、备选保留 SSE 外壳）」「保持 IndexedDB 老历史快照结构兼容（不删除旧记录）」「星历替换前置但表单/星历耦合的旧估算」「P2 才评估服务端重算」「`module-rules.ts` 未知档 `weekly: null`」「P2 合并表单与结果页最小增量混在同一批」以及架构图中的「AI 全盘深度合参」按钮。全部以本 ADR 与同步改写后的方案文档为准（方案新 ADR 编号采用 ADR-0095，原草案设想的「新建 ADR-0094」因 0094 已被奇门占用而作废）。

依据：2026-12-28 产品负责人在 `/grill-with-docs` 中经 17 组问答逐项确认（含末轮「确认收口」）。

## 备选方案与代价

* **首屏保留 SSE 外壳瞬时连推全部帧，前端状态机零改动**：能少改 `chart-request.ts` 与 store，但会把 `report-events.ts`、分区扫描器、累计 merge、`unavailable`/`retryInterpretation` 等半套死状态永久留在仓库里，且与其他三门单次 JSON 不一致。放弃，选择单次 JSON + 死链路物理删除。
* **首屏放开匿名免登录排盘（去掉 `withAuth`），保留 sessionStorage 临时记录并在登录后迁移**：访客上手门槛更低，但直接违背 `GLOSSARY.md`「已彻底下线匿名设备身份」，与紫微/八字/奇门首屏口径不一，并向公网暴露免登录排盘计算端点增加被刷风险。放弃，保持 `withAuth` 并删除匿名临时记录死代码。
* **本地合成报告在每次请求时跑完整 Zod `parse*Section` 兜底**：可在运行期拦住个别非法引用，但线上静默过滤字段会掩盖断语库笔误，增加热路径开销与两套校验维护成本。放弃，改为类型直构 + 纯函数白名单守卫 + 发布期单测/1000 盘硬门禁。
* **凯龙与南北交直接塞进 `PlanetBody` 并画进星盘轮**：用户可在轮盘上看到交点/凯龙连线，但 `PlanetBody` 一变，前端 8+ 处 `Record<PlanetBody, ...>` 穷举映射、相位表、引用 `body` 定位与星盘轮排布全部要跟着改，且违背「它们不参与古典守护与本命十星相位格局」的领域口径。放弃，存 `extraPoints`、不画进轮、只在核心结构区展示。
* **本轮直接做 P3 结果页 4 Tab 视觉大重构与单屏表单一起做**：一次到位视觉最统一，但会把星历替换、断语库审校、接口换协议、状态机重写与大规模 UI 改版揉进一个巨型变更，独立审查与浏览器验收的证伪半径过大。放弃，分批次 1（零 AI 闭环）与批次 2（单屏表单）串行交付，P3 留待后续。
* **留在当前主工作区直接开发，或等奇门会话先提交再动手**：省去 worktree 搭建与 `pnpm install`，但 `init` 作用域一旦覆盖双方共改的 `history-store.ts` / `stores/` 等脏路径会被 QA 引擎拒绝，或被迫 `--accept-dirty` 进入强制人工签章基线，且并行修改与构建会互相触发 `STALE_CHECK`、`.next` 与端口冲突。放弃，采用独立 worktree 隔离。
* **已接受的代价（如实记录）**：
  - 开发期本地 IndexedDB 中的旧星座档案会被永久静默删除，不可恢复（依据：产品尚未上线、无真实用户，且旧星历偏差最高达 `52.81′` 不可信）。
  - 未登录访客必须先登录才能排盘（与其他三门一致）；默认仍需经过 `900ms` 仪式窗而非 0ms 瞬跳。
  - 断语库断语目前没有西方占星世家/持证占星师逐字背书，靠「负责人定稿 20–30 条样稿 + `astrology-reviewer` 子代理全量审校 + 字数/禁用词/1000 盘与 4-gram `<25%` 机器门禁」约束质量；首屏文案是否存在模板感由机制约束与抽样审校评估，**不预写「已证明媲美模型生成」的结论**。若后续要证明质量收益，需做同盘「断语库合成 vs DeepSeek Flash 首屏」盲评对照（本决策不做该评测，以机制口径为准）。
  - 用户在 2D/3D 星盘轮上看不到凯龙与南北交图标（本轮只在核心结构区卡片与文字中查看），将来若要上盘需扩展渲染层符号与排布而不改 `PlanetBody`。
  - 批次 1 完成时表单仍是两步（仅补夏令时歧义/不存在拦截），单屏体验要等批次 2；独立 worktree 合并回主分支时，`history-store.ts`、`history-store.test.ts`、`GLOSSARY.md`、`CLAUDE.md` 需人工/手工保留奇门与星座双方改动的合并。
  - 性能与精度收益以验收证据为准：星历精度只认「离线 Swiss 金样对拍 `<0.5′` + 夏令时/进位回归测试通过」，standalone 可用性只认「隔离构建产物内存在 `.wasm` 且启动实跑排盘成功」，不以估算倍数或构建退出码代替实测。

## 后果

* **文档同步时机**：
  - 本阶段（需求对齐收口）已更新 `GLOSSARY.md`（修订 `命理会话`、`断语库`、`命理模型`、`钟表时间`，新增 `星盘民用时间` 等 7 条占星领域词条）、新建本 ADR、同步改写 `docs/plans/2026-12-25-astrology-zero-ai-first-screen-plan.md`，并将外部审计脚本与结果 JSON 归档至 `.scratch/astrology-zero-ai/reference/`。
  - `CLAUDE.md` 首段「星座仍按各自链路」、`PRODUCT.md` 与 `README.md` 中星座首屏模型解读的描述、`断语库`/`命理模型` 的运行时口径，以及 ADR-0006 的 action 表格附注，**随批次 1 实现落地同步改写**为「紫微、八字（含合盘）、奇门与星座寰宇首屏均为本地排盘 + 断语库确定性生成（不调用模型、不扣配额），追问才调用 DeepSeek」，避免需求讨论阶段文档超前于生产代码。
  - 数据库无迁移（不涉及 Prisma 模型变更，严禁 `prisma migrate dev`）。
* **批次 1 下一步**：在独立 worktree（分支 `feat/astrology-zero-ai`）执行 `/to-spec` 编写批次 1 的 `.scratch/astrology-zero-ai/spec.md`（含交付命令与真实 standalone `.wasm` 验证步骤），再经 `/qa-test-planner` 确认测试接缝与上述 VT-1～VT-3 后进入 `/implement`。
