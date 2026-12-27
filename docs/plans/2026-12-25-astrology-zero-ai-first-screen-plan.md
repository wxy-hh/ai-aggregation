# 星座寰宇「首屏零 AI + 追问调 AI」优化实施方案（实测修订版）

- **初稿日期**：2026-12-25
- **修订日期**：2026-12-27（基于 32 边界样本星历对拍、200 盘规则审计、500 盘空宫压测及 5 盘+50 盘零 AI 最小原型实测结果修订）
- **范围**：`apps/web/src/lib/astrology/`、`apps/web/src/app/api/destiny/astrology/`、`apps/web/src/app/destiny/_components/astrology/`、`apps/web/next.config.ts`
- **开源工具选型与参考（基于源码实查与实测，不轻信 README）**：
  - **首选星历内核**：[`intellecat/ephemera`](https://github.com/intellecat/ephemera)（`@astrologer/ephemera@1.3.0`，MIT · 零运行时依赖 · `248KB` WASM + `106KB` 数据内置 JPL DE440 1″ + 凯龙；实测 `0.033ms/盘`、十星最大误差 `0.010′`、凯龙 `0.008′`、真北交 `0.041′`、极圈 ASC 与 Swiss Ephemeris `0°` 偏差）
  - **纯 JS 备选星历**：[`Anonyfox/celestine`](https://github.com/Anonyfox/celestine)（`celestine@0.10.2`，MIT · 零运行时依赖 · `1.4MB` 纯 JS 可树摇；实测 `0.088ms/盘`、十星最大误差 `0.044′`、凯龙 `0.011′`、MC/Placidus 宫头 `0.002′`/`0.003′`；仅在 Next.js 15 standalone Docker 构建中 WASM 追踪受阻时切换，切换时须覆盖其极圈 ASC `180°` 反转并禁用其默认 `summary`/`patterns`）
  - **算法蓝本参考（不引入包依赖）**：[`heavyblotto/caelus`](https://github.com/heavyblotto/caelus)（MIT，借鉴其 `dist/src/patterns.js` 极大格局抑制与 `dist/src/dignity-score.js` 古典权表思路；不引入其 `34MB` `data/` 目录）
  - **明确排除项与协议红线**：
    - `swisseph-wasm@1.1.0`、`openastrology-library`、`katelouie/stellium` 均受 **AGPL-3.0** 约束（商用闭源 SaaS 受第 13 条传染限制），**严禁进入生产代码**；`swisseph-wasm` 仅可用于离线/CI 真值对拍标尺；
    - `natalengine@1.8.3` 主依赖硬绑 `@modelcontextprotocol/sdk` 且 `balance` 元素统计存在严重漏星 Bug（金样盘只算出 `Air: 1`），不引入。

---

## 1. 背景、实测盘点与锁定口径

### 1.1 现状与实测暴露的硬伤

1. **业务与追问闭环已完备（四门中底座最齐）**：
   - `apps/web/src/lib/astrology/chart-engine.ts` 已实现回归黄道/地心视角/Placidus（高纬回退 Whole Sign）、冻结容许度表 `ORB_TABLE` 五大相位、自然周行运以及严谨的**三档时间精度降级校验**（`accurate` / `approximate` / `unknown`）。
   - `apps/web/src/lib/astrology/interpretation.ts` 已内置 `SIGN_ELEMENT`、`PLANET_THEME`、`SIGN_STYLE`、`ASPECT_PLAIN` 与太阳/月亮/上升 × 12 星座共 36 条白话与行动练习词典。
   - `apps/web/src/app/api/destiny/astrology/copilot/route.ts` 已具备医疗/财务/法律确定性前置拦截（零 AI 不扣积分）、与报告同源的降级事实负载、`allowedRefs` 引用白名单与 `QuotaSession` 积分/配额计费闭环。
2. **实测证实的星历底座与夏令时/进位硬伤（「P3 再换星历」不成立，必须前置到 P0）**：
   - 以 `swisseph-wasm@1.1.0`（`SEFLG_SWIEPH` 原生数据，与 `sample-chart.ts` 中 `pyswisseph` 金样十星最大差 `0.000143°`）为标尺，在 32 个边界样本（1950–2030、1986–1991 中国夏令时、境外夏令时、非整点时区、高纬度、29°55′/0°05′ 交界、月亮近远地点、逆行留点）上实测发现：
     - **`chart-engine.ts` `originForUtcInstant` 夏令时回拨丢失 1 小时**：`1988-09-11 01:30` 上海第 2 次出现（+8，`17:30Z`），`circular-natal-horoscope-js` 输出 ASC `102.600°`（与第 1 次 `16:30Z` 完全相同），相对真值 `115.466°` **偏差 `771.96′`（`12.87°`）、MC 偏差 `980.43′`（`16.34°`）**；`1991-09-15 01:30` 同理（ASC 差 `12.79°`、MC 差 `16.30°`）。
     - **`circular-natal-horoscope-js@1.1.0` 精度、体量与性能均落后 3 个数量级**：Placidus 宫头最大误差 **`52.81′`**（近 `1°`）、内置凯龙星偏差 **`44.69′`**、北交点实为平交点（与真北交差 **`28.25′`**）；单盘耗时 **`148.96ms`**（比 `@astrologer/ephemera` 慢 **4,514 倍**）；本体 + `moment`/`moment-timezone`/`tz-lookup` 传递依赖高达 **`9.24MB`**。
     - **`astrology-mappers.ts:125` 偏移探测硬编码 `Date.UTC(year, month-1, day, 4, 0, 0)`**：导致 `1988-09-11 01:30` 上海（mapper `480m` vs 实际 `540m`）、`2024-03-10 14:00` 洛杉矶（`-480m` vs `-420m`）、`2024-11-03 10:00` 纽约（`-240m` vs `-300m`）偏移算错。
     - **度数进位边界 Bug**：`astrology-mappers.ts:29` `formatDegreeMinute(29.999)` 输出 `"29°60′"`；`zodiac-geometry.ts:151` `placementStability({ min: 29.55, max: 29.65 })` 判为 `stable` 且 `Math.round(29.55)` 输出 `30°`。
3. **行运筛选倒挂与短时行运漏检**：
   - `transit-selection.ts:50-65` 用本命 `8°` 宽容许度配 `orbLimit - swept/2` 估算紧密度，实测金样盘 `2026-09-16` 当周 Top 8 **全部被月亮占满**，而真实最小偏差 `orb = 0.722°` 的 **`transit:saturn:trine:jupiter` 直接落选**（被估算成 `>7.8°`）。
   - `chart-engine.ts:766-773` 合相/对冲 `delta = separation - ideal` 恒为非负/非正，无法靠变号检出跨日窗口内的短时成相；按日采样配合 `2°` 行运容许度时，近地点月亮合相**漏检 1/7**。
4. **首屏 AI 瓶颈与强制仪式窗**：
   - `report/route.ts` 推送 `chart-facts` 后仍调 `streamModel`（`maxTokens = 8000`、`temperature = 0.7`、`timeout = 300s`）并预留/扣减配额，导致首屏等待 10–30 秒、浪费数千 Token。
   - `astrology-ritual.tsx:51-57` 写死最小强制仪式窗 `WINDOW_END_AT = 3200ms`，即使后端零 AI 毫秒级返回，用户仍被强制等待 3.2 秒。
5. **空宫失灵与高价值数据缺口（500 盘压测实证）**：
   - 500 张随机真实准确盘中，**第 7 宫空宫 48.8%（244/500）、第 10 宫空宫 46.6%（233/500）、第 5 宫空宫 44.0%、第 2 宫空宫 42.4%、7&10 同时空宫 22.4%（112/500）、5&7 同时空宫 19.4%、平均每盘空宫 5.63/12**。
   - 原方案未纳入**命主星（上升守护星）**、**7/10 宫主飞宫**（引入后仅 7 宫主×飞宫就有 83 种组合、10 宫主×飞宫 82 种组合）、**南北交点**、**凯龙星**以及**行运入出相（`applying/separating`）与精确峰值日期**。
6. **P0 规则层与前端既有小漏洞**：
   - **世代慢行星与跨座假格局**（200 盘实测）：94 个原始 T 三角含 **7 个纯非个人行星**、**12 个跨模式假 T 三角**；16 个大三角含 **3 个跨座假大三角**；132 盘群星含 **12 个纯非个人行星假群星**。
   - **`unknown` 档泄露与误报**（200 盘实测）：**17.5%（35/200）** 的盘存在「相位 `stability === 'stable'` 但端点 `planet.sign === null`」（**冻结示例盘 `1995-10-10 unknown` 本身即命中 `venus-square-uranus`**）；**10.5%（21/200）** 因月亮或上升为 `null` 而误报「缺失元素」。
   - **前端既有小漏洞**：`astrology-summary-section.tsx:56-58` 将 `angle:midheaven:sign` 误渲染为「上升」；`qa-events.ts:115` 静默丢弃所有 `angle:*` 引用。

### 1.2 已拍板的 7 项产品与技术口径

| 编号 | 决策项 | 锁定口径（实施必须严格遵守） |
| :--- | :--- | :--- |
| **1** | **星历底座升级（前置 P0）** | P0 直接用 **`@astrologer/ephemera@1.3.0`**（MIT · 零依赖 · `0.033ms/盘`）替换 `circular-natal-horoscope-js`，顺手修清 §1.1 全部实测 Bug；若 Next.js 15 standalone Docker 中 WASM 追踪受阻，无痛退回纯 JS **`celestine@0.10.2`**。 |
| **2** | **守护星与尊贵度流派** | **古典 7 星为主计算口径 + 现代 10 星并注（双轨展示）**：先天尊贵度（庙/旺/落/陷）、命主星与 7/10 宫主飞宫按古典 7 星计算（消除 67.5% 尊贵度冲突与 21%–26% 宫主星争议）；深度依据片与 `copilot` 上下文对天蝎/水瓶/双鱼同步注明现代守护星（冥/天/海）。 |
| **3** | **首屏数据范围** | **补齐 4 项高价值确定性数据**：命主星 + 7/10 宫主飞宫、真交点（True Node）南北交点、凯龙星、行运真实最小 `orb` + 入出相（`applying/separating`）+ 精确峰值日期。四小行星（婚神/智神/谷神/灶神）、黑月莉莉丝、次要相位、恒星等**不入首屏**。 |
| **4** | **格局与降级硬不变量** | **严格口径**：所有格局必须包含 **≥1 颗个人行星**；大三角限同元素、T 三角/大十字限同模式；启用极大格局抑制（大十字抑制子 T 三角）。强制两条降级守卫：① 参与格局/解读的相位两端必须 `sign !== null`；② 仅当 `sun`/`moon`/`ascendant` 均稳定可见时才输出「缺失元素」。 |
| **5** | **本命与行运容许度** | **本命保持冻结 `ORB_TABLE` 不变**（合/冲 `8°`、刑/拱 `6°`、六合 `4°`）；**行运单独收紧**（外行星木/土/天/海/冥 `2°`、个人行星 `3°`、月亮不抢占本周主位），废除 `transit-selection.ts` 估算代理，改按真实最小 `orb` + 慢行星权重排序并精确检索跨界。 |
| **6** | **首屏语调与去模板感** | 延续 `interpretation.ts` 克制白话 + 行动练习语调与去宿命论红线（禁用「一定/必然/注定/绝对/永远」）；通过主轴交叉张力修饰（化解 14% 日月与主导元素表面矛盾）、7/10 宫主飞宫分议题独立词典、高频相位独立三段式文案压低重复率，并缩短仪式窗等待。 |
| **7** | **零模型首屏与计费边界** | **首屏全部参数计算、规则分析与展示内容 100% 零模型参与、0 Token、不扣积分**；**仅星语问答（`/api/destiny/astrology/copilot`）调用模型并沿用项目既有积分/配额计费闭环**。传输协议：**推荐对齐紫微（ADR-0091）/ 八字（ADR-0093）改为单次 JSON 一次性返回**（0 Token、毫秒级直出、去除 SSE 胶水，保留 IndexedDB 历史兼容）；**备选：保留 SSE 外壳瞬时连推全部帧实现前端零改动**——实施开工前最终拍定。 |

---

## 2. 目标架构总览

```text
用户输入（出生日期 + 三档时间精度 + 出生城市/经纬度）
        │
        ▼
┌──────────────────────────────────────────────────────────────┐
│ Layer 1: 真值计算域（chart-engine.ts，零 AI，~0.03–0.5ms/盘） │
│  - 星历内核：@astrologer/ephemera@1.3.0（备选 celestine）      │
│    · 十星体 + 凯龙星 + 真交点（True Node）南北交点 + 逆行状态   │
│    · Placidus 宫制（高纬显式回退 Whole Sign）                  │
│    · 传入绝对 UTC 时刻（根治夏令时回拨 1 小时 Bug）             │
│  - 本命相位：冻结 ORB_TABLE 五大相位 + 三档稳定性校验           │
│  - 本周行运：独立收紧容许度（外星 2° / 个人星 3°）             │
│    · 真实最小 orb + applying/separating + 精确峰值日期         │
└──────────────────────────────────────────────────────────────┘
        │
        ▼
┌──────────────────────────────────────────────────────────────┐
│ Layer 2: 规则分析 + 四分区确定性合成引擎（0 模型 / 0 Token）   │
│  - chart-analysis.ts（纯 TS，借鉴 caelus 极大格局抑制与权表）： │
│    · 四元素/三模式加权分布（三要素齐全守卫）                    │
│    · 古典 7 星先天尊贵度（庙/旺/落/陷）+ 双轨现代守护并注       │
│    · 命主星 + 7/10 宫主飞宫（拯救 48.8% / 46.6% 空宫盘）        │
│    · 严格相位格局（群星/大三角/T三角/大十字，≥1 个人星+同元/同模）│
│  - local-report.ts + dictionaries/（确定性合成四分区报告）：    │
│    · headline（120+ 交叉张力）→ bigThree（复用现有 36 条）      │
│    · modules（who/love/career/strengths/week，分议题防复读）    │
│    · transits（本周行动三角 + 高频独立相位三段式）              │
│  - 输出：不预留/不扣减任何积分，直接响应单次 JSON               │
│    （备选：保留 SSE 外壳瞬时连推全部帧）                        │
└──────────────────────────────────────────────────────────────┘
        │
        ├─► 首屏端到端 < 100ms 完整呈现星盘与解读（0 AI / 0 积分）
        │
        ▼（仅用户发起星语问答 / 点击「AI 全盘深度合参」）
┌──────────────────────────────────────────────────────────────┐
│ Layer 3: 按需 AI 追问（既有 /api/destiny/astrology/copilot）  │
│  - 复用医疗/财务/法律确定性前置拦截 + allowedRefs 白名单        │
│  - 注入高阶分析摘要：元素/模式、古典尊贵度+现代并注、           │
│    命主星与飞宫、命中格局、南北交点/凯龙、精确行运峰值与入出相  │
│  - 复用既有 QuotaSession 积分计费 + temperature=0.3 流式输出   │
└──────────────────────────────────────────────────────────────┘
```

---

## 3. 修订后的分优先级实施计划

### P0：星历底座前置替换 + 实测 Bug 清零 + 确定性规则分析层（预计 2–2.5 天）

> **目标**：先打牢“算得准、不泄露、毫秒级”的真值地基——完成星历内核切换与 6 项实测 Bug 清零，并构建纯函数式规则分析层 `chart-analysis.ts`。

#### 要做什么
1. 将 `circular-natal-horoscope-js` 替换为 `@astrologer/ephemera@1.3.0`，在 `next.config.ts` 补齐 WASM 资产追踪；同步删除 `moment`/`moment-timezone`/`tz-lookup` 传递负担（减重 ~9MB，单盘提速 4,000+ 倍）。
2. 清零 §1.1 实证的全部 6 项精度、夏令时、行运、进位与引用小 Bug。
3. 扩展事实层输出**凯龙星、真交点（True Node）南北交点、行运真实最小 `orb` / `applying/separating` / 精确峰值日期**（向后兼容老历史快照，允许新字段可选）。
4. 新增纯 TS 规则分析层 `chart-analysis.ts`（不依赖第三方规则脏输出）。

#### 具体改动清单
| 改动项 | 目标文件 | 具体实现 |
| :--- | :--- | :--- |
| **Next.js standalone WASM 追踪** | `apps/web/next.config.ts` | 在 `serverExternalPackages` 与 `outputFileTracingIncludes` 中显式纳入 `@astrologer/ephemera` 的 `.wasm` 与 `.bin`（仅打入 `ephemeris-1as-chiron.wasm` 与 `eph-1as-chiron.bin` 或对应内置模块）。 |
| **切换星历内核与扩充星点** | `apps/web/src/lib/astrology/chart-engine.ts` | 1. 接入 `@astrologer/ephemera` 的 `createEphemeraSync({ module: '1as-chiron' })`，直接传入绝对 UTC 时间转 `utcToJd`，彻底删除 `originForUtcInstant` 补丁；<br>2. **严守参数顺序坑**：调用 `housesInfo(jdUt, lon, lat, HouseSystem.Placidus)`（先经度后纬度！）；<br>3. 极圈/非闭合时显式再调 `HouseSystem.WholeSign` 回退，保持项目整宫制口径（不留 `porphyry`）；<br>4. 补出凯龙星、真交点北交/南交（北交 `+180°`），并递增 `ENGINE_VERSION`；<br>5. 同步更新 `apps/web/src/lib/astrology/chart-engine-isolation.test.ts` 的服务端独占包清单，并重跑 `scripts/freeze-sample-chart.mjs --write`。 |
| **行运真实计算与排名修复** | `apps/web/src/lib/astrology/chart-engine.ts`、`transit-selection.ts` | 1. 本命继续沿用冻结 `ORB_TABLE`；行运独立收紧（外行星 `2°`、个人行星 `3°`），废除按日无符号 `delta` 漏检路径（加密采样或使用二分/跨界检索，确保 `2°` 容许度下近地点月亮不漏检）；<br>2. `transit-selection.ts` 废除 `orbLimit - swept/2` 估算代理，改为读取真实最小 `orb`、`isApplying`（入相/出相）与精确峰值日期（`peakAt`），并对木/土/天/海/冥给予合理权重，禁止月亮霸榜挤掉精确慢行星行运。 |
| **Bug 清零（偏移/进位/引用）** | `astrology-mappers.ts`、`zodiac-geometry.ts`、`astrology-summary-section.tsx`、`qa-events.ts` | 1. `astrology-mappers.ts:125` 废除 `Date.UTC(y,m-1,d,4,0,0)` 探测，改用 `resolveLocalWallTime` 按真实出生时刻求 UTC 偏移；<br>2. 修复 `formatDegreeMinute(29.999)` → 正确进位为 `0°`（不出现 `29°60′`）；修复 `placementStability` 中 `Math.round(29.55)` 溢出为 `30°`；<br>3. 修复 `astrology-summary-section.tsx:56-58` 区分 `ascendant`（上升）与 `midheaven`（天顶）；<br>4. 修复 `qa-events.ts:115` 补充 `angle:*` 引用片解析。 |
| **P0 规则分析层** | 新增 `apps/web/src/lib/astrology/chart-analysis.ts` | 纯函数输出 `AstrologyChartAnalysis`：<br>- **元素/模式加权**：日/月/升 `2`、水/金/火 `1.5`、木/土 `1`、三王星 `0.5`；**仅当 `sun`/`moon`/`ascendant` 均稳定非空时判定缺失元素**；标记 `dominantMismatch`（主导元素 ≠ 日月元素）；<br>- **古典 7 星先天尊贵度 + 双轨现代守护**：主判定使用古典 7 星庙/旺/落/陷（参考 `caelus/dist/src/dignity-score.js` 权表），附带 `modernRuler` 字段用于天蝎/水瓶/双鱼并注；<br>- **命主星与宫主星飞宫**：输出 `ascRuler` 与 `houseRulers[7|10]`（古典主星 + 落宫 + 飞宫状态 + 现代共主星标注），无宫位档为 `null`；<br>- **严格格局检出**（借鉴 `caelus/dist/src/patterns.js` 极大格局抑制）：群星/大三角/T 三角/大十字均强制 **① 参与相位两端 `sign !== null`；② 至少 1 颗个人行星；③ 大三角限同元素、T 三角/大十字限同模式；④ 大十字抑制其包含的子 T 三角**。 |

#### 验收标准（DoD）
- `next build`（`output: 'standalone'`）验证 `@astrologer/ephemera` 的 `.wasm`/`.bin` 资源正确打包并在产物中可读；若构建环境受阻，立即按备选切 `celestine` 并补极圈 `180°` 修正测试。
- 新增/更新 `chart-engine.test.ts` 与 `chart-analysis.test.ts`：覆盖 `1988-09-11 01:30` 上海回拨第 1/2 次（ASC/MC 与 Swiss 差 `<0.5′`）、`2024-03-10` 洛杉矶与 `2024-11-03` 纽约偏移、高纬整宫回退、凯龙与真北交精度、`29°60′`/`30°` 进位、`2°` 行运近地点月亮零漏检、慢行星不被月亮挤出、`1995-10-10 unknown` 零相位泄露、古典/现代双轨与极大格局抑制。

---

### P1：确定性四分区解读引擎与首屏全零 AI 切换（核心目标 · 预计 2–2.5 天）

> **目标**：把 `POST /api/destiny/astrology/report` 改造为 **100% 零模型参与、0 Token 消耗、不扣积分** 的毫秒级确定性接口，补齐高价值解读词典并压低模板重复感，同时严格守住去宿命论红线与引用白名单。

#### 要做什么
1. 建设模块化中文占星词典目录 `apps/web/src/lib/astrology/dictionaries/`，把空宫飞宫、交叉张力、南北交点、凯龙星与独立相位文案补齐。
2. 编写确定性合成器 `apps/web/src/lib/astrology/local-report.ts`，产出严格满足 `AstrologyInterpretationReport` 四分区结构与白名单校验的报告。
3. 改造 `apps/web/src/app/api/destiny/astrology/report/route.ts`：彻底移除 `resolveModelConfig`、`QuotaSession.reserve`、`createQuotaStream`、`streamModel`。
4. 缩短 `apps/web/src/app/destiny/_components/astrology/astrology-ritual.tsx` 的强制仪式窗（从 `3200ms` 降至 `≤800–1000ms` 或直出）。

#### 词典目录拆分清单（`apps/web/src/lib/astrology/dictionaries/`）
| 文件 | 内容与去模板化设计 |
| :--- | :--- |
| `big-three.ts` | 直接复用 `interpretation.ts` 既有的 `SUN_READINGS` / `MOON_READINGS` / `ASCENDANT_READINGS`（36 条已完备）。 |
| `headlines.ts` | 在现有 16 条日月元素主轴基础上，补充 **`dominantMismatch` 交叉张力修饰句**（解决实测 14% 的“主轴喊火象、我是谁说水象偏强”矛盾）+ 群星/大三角/T 三角/大十字主题槽位，组合上限由 16 条扩展至 **120+ 条**。 |
| `planet-houses.ts` | 古典 7 星（日/月/水/金/火/木/土）× 12 宫（84 条精炼白话 + 场景短句）；无宫位档自动降级为「行星落座 + 相位」，绝不编造宫位。 |
| `house-rulers.ts` | **命主星飞 1–12 宫（12 条）+ 7 宫主飞 1–12 宫（感情关系视角，12 条）+ 10 宫主飞 1–12 宫（事业发展视角，12 条）**；**严禁 7 宫主与 10 宫主共用通用宫位短语**（根治实测中双子/处女同为水星主宫时的跨模块复读）。 |
| `aspect-readings.ts` | 为高频核心相位（个人星×个人星、个人星×土星/木星/三王星）编写**独立三段式文案**（`energy` / `life` / `practice`），杜绝「日常里常在涉及 X 与 Y 的场景被触发」类万能骨架（实测通用骨架 4-gram Jaccard 高达 `41.2%`）。 |
| `extra-points.ts` | 真交点**南北交点**（12 星座轴线 / 落宫）与**凯龙星**（12 星座 / 落宫）克制版心理成长短句。 |
| `transit-guidance.ts` | 按「行运星体组（外行星/社会星/个人星）× 本命目标 × 相位性质 × 入相/出相（`applying/separating`）」生成 `opportunity` / `caution` / `action` 行动三角，展示真实 `orb` 与精确峰值日期。 |
| `module-rules.ts` | 五大模块确定性选材规则：<br>- `who`：主导元素/模式（含 `dominantMismatch` 连接句）+ 日/月/升 + 命主星 + 群星格局；<br>- `love`：金星 + 月亮 + 7 宫有星直接解 / **7 宫空宫走 7 宫主飞宫**（拯救 48.8% 空宫盘）；<br>- `career`：天顶 MC + 10 宫有星直接解 / **10 宫空宫走 10 宫主飞宫**（拯救 46.6% 空宫盘）+ 古典尊贵度优势星；<br>- `strengths`：最强和谐相位 + 入庙/擢升星体 + 缺失元素（仅三要素齐全时提示）+ 南北交点/凯龙简注；<br>- `week`：基于收紧容许度后的真实最紧密行运生成摘要与三角（未知档保持 `weekly: null`）。 |

#### 接口传输协议（开工前二选一最终定夺）
- **推荐：单次 JSON 一次性返回**（对齐紫微 ADR-0091 / 八字 ADR-0093）——服务端毫秒级算完真值与四分区后一次返回 JSON，彻底删掉首屏 SSE 编解码与流扫描胶水代码，保持 IndexedDB 老历史快照结构兼容（缺新字段安全降级）。
- **备选：保留 SSE 外壳瞬时连推全部帧**——事件顺序 `chart-facts → headline → bigThree → modules → transits → complete` 不变，前端 `chart-request.ts` 与状态机零改动。

#### 验收标准（DoD）
- `POST /api/destiny/astrology/report` 端到端耗时 **< 100ms**，**0 模型调用、0 Token 消耗、0 积分扣减**；未配置 API Key 或用户积分余额为 0 时仍完整渲染首屏报告。
- 更新 `report/route.test.ts` 与新增 `local-report.test.ts`：
  - 覆盖三档精度、5/7/10 三空宫盘、共主星盘、高纬整宫回退、无行运场景；
  - 批量跑 **50+ 张随机盘**自动化门禁：**非法引用 = 0、禁用词 = 0、摘要超 120 字 = 0、`unknown` 泄露 = 0、空宫盘飞宫依据覆盖率 100%**，且 `strengths` 与 `keyAspect.life` 4-gram Jaccard 显著低于原型基线（`29.6%` / `41.2%`）。

---

### P2：强化现有 `astrology/copilot` 追问闭环 + 单屏表单合并（预计 1–1.5 天）

> **目标**：让大模型与积分计费 **100% 专注在「星语问答」**，并简化录入步骤；结果页保留现有布局结构，大规模结果页 UI 重构留至 P3。

#### 要做什么
1. 升级 `apps/web/src/app/api/destiny/astrology/_lib/astrology-prompt.ts`，注入 P0 全部高阶分析摘要（元素/模式与交叉张力、古典尊贵度 + 双轨现代守护、命主星与 7/10 宫主飞宫、严格格局、真交点南北交点、凯龙星、精确行运 `orb` / 入出相 / 峰值日期）。
2. 评估并强化 `copilot` 事实源安全（参考 ADR-0091/0093，考虑由服务端按生辰重算真值而非盲信前端上传的 `report.facts`）。
3. 沿用既有医疗/财务/法律确定性前置拦截、`allowedRefs` 引用白名单与 `QuotaSession` 积分计费闭环。
4. 合并 `astrology-form-step1.tsx` + `astrology-form-step2.tsx` 为单屏定盘表单（参考 `.oil-ui/astrology-redesign/index.html`），保证移动端热区 ≥44px 与安全区适配。
5. 结果页最小增量：保持现有四分区结构不动，仅在 `astrology-qa.tsx` 补充 3 条基于本盘真实格局/空宫飞宫/本周行运生成的动态追问芯片（未点击保持 0 AI 调用）。

#### 验收标准（DoD）
- 用户从进入到出盘由两步缩减为单屏一次提交；不追问时整次测算 **0 Token / 0 积分**；发起追问后按现有积分逻辑计费，回答准确引用双轨守护、飞宫与格局且引用片可点击定位回星盘轮。
- `copilot/route.test.ts` 与 `astrology-form-focus.test.tsx` 全量通过。

---

### P3：结果页 UI 专项重构（后续独立阶段 · 可选）

> 注：底层星历替换已前置至 P0 完成，本阶段**仅保留结果页视觉体验升级**。

- 参考 `.oil-ui/astrology-redesign/index.html` 的「结果工作台」方案，将星盘轮提至首屏、用 4 Tab 消除长页数据重复，并将星语问答升级为底部呼吸弥散光晕追问舱。

---

## 4. 关键风险与应对

| 风险点 | 实测依据与影响 | 应对方案 |
| :--- | :--- | :--- |
| **WASM 在 Next.js standalone Docker 打包丢失** | `apps/web/next.config.ts` 使用 `output: 'standalone'`，未显式追踪的 `.wasm`/`.bin` 会在生产容器 `ENOENT` | P0 必须通过 `outputFileTracingIncludes` 显式追踪并实测 `next build` 产物；备选方案为纯 JS `celestine@0.10.2`（需补极圈 ASC `180°` 反转修正测试）。 |
| **零 AI 文案机械感与“元素打架”** | 50 盘原型实测：16 条主轴仅去重出 15 条、14% 盘出现日月元素与主导元素表面冲突、`keyAspect.life` 通用骨架 Jaccard 达 `41.2%` | 用 `dominantMismatch` 连接句化解表面矛盾；主轴组合扩充至 120+；高频核心相位编写独立三段式；持续跑 50 盘 Jaccard 自动化检查。 |
| **空宫与共主星跨模块复读** | 500 盘压测：7 宫空 48.8%、10 宫空 46.6%；特罗姆瑟盘 7/10 宫同主水星时通用短语直接复读 | `house-rulers.ts` 严格拆分为「7 宫关系视角」与「10 宫事业视角」独立词典，严禁共用同一句宫位短语。 |
| **降级档位泄露不稳定星体或误报缺元素** | 200 盘实测：17.5% `unknown` 盘（含 `1995-10-10` 冻结盘）存在 `aspect.stability='stable'` 但端点 `sign=null`；10.5% 误报缺失元素 | 规则层与合成层双重强制校验 `source.sign !== null && target.sign !== null`；缺失元素判定绑定日/月/升三要素全稳定条件；所有 `factReferences` 过白名单二次过滤。 |
| **更换星历导致历史记录微小度数偏移** | 新旧引擎对 Placidus 宫头最大差达 `52.81′` | P0 递增 `ENGINE_VERSION`；IndexedDB 既有历史记录保留原快照正常展示（缺新字段安全降级，不删除旧记录）。 |

---

## 5. 四学科总执行节奏与收口

1. **紫微斗数**（ADR-0091 已接受）— 首屏零 AI + 单次 JSON + 追问重算样板已落地。
2. **共享出生地与时间换算**（ADR-0092 已接受）— 公用 `packages/shared/src/birthplace/` 与 IANA/Intl 夏令时已落地。
3. **八字测算（含合盘）**（ADR-0093 已接受）— 首屏零 AI + 单次 JSON + 确定性判定层推进中。
4. **星座寰宇（本方案）** — 已完成全链路源码审查、32 样本星历对拍、200 盘规则审计、500 盘空宫压测与 5 盘+50 盘零 AI 原型实测，并已按拍板口径修订本文档；**下一步**：确认首屏采用「单次 JSON」或「保留 SSE」，如需固化决策再新建 ADR-0094 与 `spec.md`，随即启动 P0。
5. **奇门遁甲** — 按各自计划文档推进。
