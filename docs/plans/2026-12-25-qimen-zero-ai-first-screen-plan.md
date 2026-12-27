# 奇门遁甲「首屏零 AI + 追问调 AI」优化实施方案

- **日期**：2026-12-25（**2026-12-27 实测审计与口径定稿**）
- **状态**：已定稿，待排期实施（正式 ADR 在实施时单独生成）
- **范围**：`packages/shared/src/birthplace/birth-time.ts`、`packages/shared/src/qimen/`、`packages/shared/src/qimen-*.ts`、`apps/web/src/app/api/destiny/qimen/`、`apps/web/src/app/api/destiny/copilot/`、`apps/web/src/lib/destiny/`、`apps/web/src/app/destiny/`、`apps/worker`（清理）
- **最终技术选型（方案 C）**：**`tyme4ts@1.4.6` 历法底座 + 自研纯 TS 时家转盘排盘核心 + 清洗后复用 MIT 开源静态字典**
  - 历法底座：复用仓库已安装的 [`tyme4ts@1.4.6`](https://github.com/6tail/tyme4ts)（MIT），与八字 `bazi-chart.ts` 同源，移除无类型声明的 `qimen-dunjia@2.1.0` 与 `// @ts-nocheck`。
  - 静态字典复用：按 MIT 协议仅清洗复用 [`perfhelf/bigfishmarquis-qimen`](https://github.com/perfhelf/bigfishmarquis-qimen) 的 `src/data/` 静态 JSON 字典（81 组十干克应、108 组值符克应、三诈五假九遁与经人工校对的格局断语），**保留原 MIT 版权与许可声明，绝不移植其排盘内核源码**。
  - 交互参考：[`oceanjustinlin/qimen`](https://github.com/oceanjustinlin/qimen)（「正本不动、一局一解、按局流式追问」交互范式）。

> **为何放弃整库移植 `perfhelf/bigfishmarquis-qimen` 或其他开源库（2026-12-27 实测结论）**
>
> 沙箱对 6 套引擎（现网 `qimen-dunjia@2.1.0`、`bigfishmarquis-qimen`、`qfdk/qimen`、`ChesterRa/mingpan`、`kentang2017/kinqimen`、`MrJelly/QiMenDunJia`）运行 28 例对抗性边界样本 × 10 项数学不变量检验，**没有任何一个开源库达到 28/28**：
> - **`perfhelf/bigfishmarquis-qimen`（6/28）**：宣称「零依赖」为假（`src/engines/rijia.ts:27` 硬导入未在 `package.json` 声明的 `lunar-typescript`，直接导入 `src/engine.ts` 即崩溃）；无内置历法/节气引擎；`src/engine.ts:104-131` 茅山/置闰分支仅改元数据不重排九宫；`src/engines/zhirun.ts:114-145` 把接气误判为超神提前 14 天跳节气且闰奇后连续误闰；`src/engines/chaibuquju.ts:126-129` 在 23 点对已换日干支二次 +1（T07 错为 8 局）；`src/engines/shijia.ts:463-464` 将 `skyStem`/`earthStem` 字段名全盘反转；混用五行墓与十二长生墓造成 35 次双墓冲突；`src/interpretation.ts:464` 将 `丙+辛` 误判为悖格。
> - **`kentang2017/kinqimen`（0/28，无开源许可证）**：`config.py:23` 阴遁宫序硬编码错误导致八门/八神环序全错；`jieqi.py:258,283` 月末晚子时 `day+1` 直接崩溃。
> - **`qfdk/qimen`（25/28）**：`lib/qimen.js:149` 使用 `getPrevJieQi(true)` 丢掉交节时分，晚子时未换日，符首入中五步进失守。
> - **`ChesterRa/mingpan`（24/28）**：茅山法截断交节时分并叠加 UTC 偏移提前 1 天换元，仓库内 `SolarTermsCalculator.ts` 在 2024 年 23 节气日上 0/23 匹配，缺置闰/暗干/地八神/寄干。
> - **`MrJelly/QiMenDunJia`（24/28）**：代码干净但缺茅山/置闰/夏令时/真太阳时/入墓击刑门迫，符首入中五提前寄坤二。
> - **方案 C 纯 TS 原型实测（28/28 × 3 法）**：4 文件仅 **823 行有效代码（978 总行）**、`0` 个 `any`、`0` 个 `@ts-nocheck`、`tsc --noEmit --strict` 零错误；拆补/茅山/置闰三法全部 **28/28** 通过（拆补 28/28 匹配基准真值）；2020–2028 年 **228 个 15 日置闰周期零断层**；1000 盘压测（含 9 宫十干克应查表）**P50 = 0.111ms / P99 = 0.908ms**。

---

## 1. 背景、实测问题与定稿口径

### 1.1 现状盘点与痛点
1. **排盘层要素偏薄、存在实锤缺陷与伪功能**：
   - `packages/shared/src/qimen-chart.ts` 依赖无类型声明的 `qimen-dunjia@2.1.0` + `lunar-javascript@1.7.7`（文件顶部带 `// @ts-nocheck`）。
   - **空亡全灭**：`qimen-dunjia` 返回繁体孤虚方向（如 `東北東、東`），现网 `qimen-chart.ts:199` 用简体方位匹配，实测 15/28 样本 `isVoid` 全盘为 `false`。
   - **缺失核心断局要素**：未计算地八神、暗干、天禽寄干（`jiGanStem`）、入墓、击刑、门迫；`pattern` 仅拼接 `"天盘干+地盘干"`；未按 `question.category` 取用神；`score: 75` 为写死常量。
   - **虚假日家选项**：表单与 schema 虽提供 `chartMethod: 'daily'`，但 `start/route.ts:72-77` 与 `qimen-chart.ts` 完全忽略该参数，选日家仍按时家排盘。
   - **前端时辰预演偏差**：`qimen-input-form.tsx` 中的 `getDayStemIndex` 未在 23:00 推进日干，与晚子时换日口径不一致。
2. **首屏链路过重、既耗 Worker 又耗 Token**：
   - `apps/web/src/app/api/destiny/qimen/analyze/start/route.ts` 每次起局强制校验 `apps-worker` 心跳，并将 `strategyOverview`（8192 tokens）、`timingWindows`（4096 tokens）、`chartSummary`（4096 tokens）三个任务塞入 BullMQ（`qimenSectionQueue`），由 Worker 发起 **3 路大模型调用**写回 Redis，前端 `qimen-session.ts` 反复轮询拉取，单次等待 30–60 秒且强依赖后台队列可用性。
3. **奇门专属追问链路尚未建立**：
   - `/api/destiny/copilot/route.ts` 尚未接入奇门分支，用户起完局后无法针对具体事件背景连续追问，只能依赖首屏一次性大而全地调用 3 路 AI。

### 1.1.1 定局与时间管道错误（2026-12-27 实测核实，重构必修）

以下问题存在于现有代码，单纯替换排盘库不会自动解决前四项：

1. **节气比较用了真太阳时**：`calculateJu` 拿修正后的出生地真太阳时与节气时刻（北京时间）比较。应严格按北京时间（已扣夏令时、未做真太阳时修正）判节气、计算茅山法小时偏移、定年柱与月柱；日柱、时柱仍按真太阳时。
2. **取节气前丢掉了分钟**：`Solar.fromYmdHms(..., correctedHour, 0, 0)` 把起局时间截到整点。
3. **标称拆补法，实现是按天数切三元**：`yuan = min(floor(daysSinceJieQi / 5), 2)` 从交节起每 5 天一元，实为按日粗切茅山。拆补法严格以交节时刻切节气、按日柱符头（甲/己日）地支定元：子午卯酉上元，寅申巳亥中元，辰戌丑未下元；**拆补法不存在超神接气（超神、接气、闰奇仅属置闰法）**。实测例：2000-02-04 `20:45` 壬辰日，符头己丑属下元，交立春后拆补法应为**阳遁 2 局**（现有代码错给 8 局），28 例样本中现网有 **27 例**定局错误（仅 T01 巧合命中）。
4. **`resolveBirthTime` 丢失了东八区标准时间**：`packages/shared/src/birthplace/birth-time.ts`（ADR-0092）目前返回结构只含最终真太阳时与 `dstMinutes` / `solarOffsetSeconds`，未单独暴露「扣夏令时后、真太阳时前」的标准时间（`standardTime`），重构必须先扩展双时钟返回字段。
5. **`tyme4ts` 历法 API 陷阱与精度边界**：
   - **跨年冬至陷阱**：实测 `SolarTerm.fromName(2000, '冬至')` 返回的是 **`1999-12-22 15:43:48`**，`fromName(2001, '冬至')` 才是 **`2000-12-21 21:37:26`**。用 `SolarTerm.fromIndex(y, i)` 收集节气时**严禁**按 `t.getYear() === y` 过滤，必须按日期/时间戳去重，否则会丢弃每年 12 月的冬至。
   - **ΔT 误差带**：`tyme4ts@1.4.6` 与 `lunar-javascript@1.7.7` 在 26 个测试节气上 **0 秒差**；与 `sxtwl`/紫金山秒级参考在 2000 年前 **0 秒差**，2023–2026 年逐年递增偏晚 **+11s → +19s**。交节验收用例应注明以 `tyme4ts` 自身时刻为界，并避开 ±20s 的历表模型差异带。

前两项与第 3 项实测（2000 年立春，北京时间 `20:40:24`；交节前应为大寒 6 局，交节后拆补法应为立春 2 局）：

| 起局时刻（北京时间） | 期望 | 无经度 (120°) | 上海 (121.47°) | 成都 (104.07°) | 乌鲁木齐 (87.62°) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 交节前 5m `20:35` | 大寒 / 6局 | 大寒 / 6局（对/对） | 大寒 / 6局（对/对） | 大寒 / 6局（对/对） | 大寒 / 6局（对/对） |
| 交节后 5m `20:45` | 立春 / 2局 | 大寒 / 6局（错/错） | 大寒 / 6局（错/错） | 大寒 / 6局（错/错） | 大寒 / 6局（错/错） |
| 交节后 15m `20:55` | 立春 / 2局 | 大寒 / 6局（错/错） | 大寒 / 6局（错/错） | 大寒 / 6局（错/错） | 大寒 / 6局（错/错） |
| 交节后 30m `21:10` | 立春 / 2局 | 立春 / 8局（节对/局错） | 立春 / 8局（节对/局错） | 大寒 / 6局（错/错） | 大寒 / 6局（错/错） |
| 交节后 90m `22:10` | 立春 / 2局 | 立春 / 8局（节对/局错） | 立春 / 8局（节对/局错） | 大寒 / 6局（错/错） | 大寒 / 6局（错/错） |
| 交节后 150m `23:10` | 立春 / 2局 | 立春 / 8局（节对/局错） | 立春 / 8局（节对/局错） | 立春 / 8局（节对/局错） | 大寒 / 6局（错/错） |

**P0 验收口径**：必须纳入 28+ 例对抗性边界集（含交节 ±5/15/30/90/150 分钟与经度矩阵、晚子时跨元、1986–1991 夏令时、中五寄宫、伏吟/反吟、拆补残元补局、茅山 120h 边界、置闰闰奇与接气窗口）、**10 项奇门数学不变量门禁**，以及 **2020–2028 年置闰连续性回归**。

### 1.2 奇门与紫微/八字的产品差异与切分原则
- 紫微与八字是**定盘（看一生格局）**，奇门是**问事局（一事一局）**，用户带着分类与具体现实事件（如“这个合作能签吗”）。
- 切分原则：
  - **首屏零 AI（0 Token、毫秒级单次 JSON 返回、不依赖 Worker/Redis 轮询）**：由方案 C 内核算出完备九宫 + 81 组十干克应 + 校对后的格局判定 + 入墓/击刑/门迫 + **按 `question.category` 自动取用神与日干/时干主客生克**，确定性生成**三档态势定调**与 `strategyOverview`、`timingWindows`、`chartSummary` 全部首屏内容。
  - **追问按需调 AI（针对具体事件背景“一事一断”）**：当用户需要结合自己写的具体条件做深度权衡或连续追问时，调用 `/api/destiny/copilot`（奇门分支），**由服务端按原始起局参数实时重算盘面**，作为唯一事实源喂给大模型。

### 1.3 已定稿的产品与流派口径（2026-12-27 拍板）

| # | 决策项 | 定稿口径 | 关键依据与交互落点 |
| :---: | :--- | :--- | :--- |
| 1 | **默认起局法** | **默认拆补法**；折叠「高级排盘口径」开放拆补 / 置闰 / 茅山 | 拆补最贴合主流排盘心智；三法内核已 28/28 通过，折叠开放兼顾专业用户与主流程简洁。 |
| 2 | **晚子时（23:00–23:59）** | **23:00 子初换日柱，不做早晚子时开关** | 与 ADR-0092 / ADR-0093 四学科口径统一，保证五鼠遁自洽；结果页注明「子初 23:00 换日」。 |
| 3 | **天禽寄宫** | **恒寄坤二宫（随天芮双干 `jiGanStem`）**，不设开关 | 主流排盘一致率最高；九宫格用轻量角标展示寄干，单宫详情展开寄干克应与寄干刑墓。 |
| 4 | **符首入中五值使步进** | **从 5 宫起数（按九宫数阳顺阴逆，落 5 再寄坤二）** | 符合九宫飞步本义与 `INV-7`，避免先寄 2 再步进导致值使落宫偏 3 宫。 |
| 5 | **暗干排法** | **值使门飞布法**（伏干特判入中五） | 伏吟局仍具区分度；**暗干与地八神**不挤占九宫格主视图，收进单宫详情抽屉与 AI 上下文。 |
| 6 | **空亡基准** | **九宫格主标「时空」**；顶卡与单宫详情并列展示 **「时空 + 日空」** | 问事局以时空主断应期、日空辅看求测人状态；复用结果页现有 `void` 信息卡。 |
| 7 | **入墓口径** | **单一「十二长生入墓（阳顺阴逆）」** | 乙丙戊乾 6、丁己庚艮 8、辛壬巽 4、癸坤 2；严禁混标五行墓避免双墓污染。 |
| 8 | **日家奇门入口** | **直接下线 `daily` 选项，专注时家** | 消除现网未实现的虚假入口，聚焦「一事一断」核心场景。 |
| 9 | **首屏 `score` 打分** | **取消 0–100 数字分，改「三档态势定调」** | 对齐 ADR-0093 第 10 条拒绝伪精确；展示三档定调（`偏顺` / `中性` / `偏阻`）+ 3 项可核查硬依据。 |
| 10 | **接口、档案与追问安全** | **一次返回 JSON + 按版本清旧档案 + 追问服务端重算** | 单盘实测 0.11ms，弃用首屏 Redis 与 4-GET 轮询；旧档案清零无包袱；杜绝前端伪造盘面。 |

---

## 2. 目标架构总览

```text
用户输入（起局时间 + 城市经纬度/时区 + 夏令时开关 + [折叠]起局法 + 问事分类 + 具体问题）
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 0: 双时钟时间管道（packages/shared/birthplace）      │
│  - 扩展 resolveBirthTime 返回 standardTime 与 correctedTime│
│  - 北京标准时间（扣夏令时、未做真太阳时）→ 节气/年柱/月柱/茅山│
│  - 出生地真太阳时（NOAA 经度+均时差）→ 日柱/时柱（23:00 换日）│
└──────────────────────────────────────────────────────────┘
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 1: 自研纯 TS 时家转盘内核（packages/shared/src/qimen）│
│  - 历法底座：tyme4ts@1.4.6（MIT，防跨年冬至索引陷阱）       │
│  - 三法：拆补（默认）/ 茅山（精确小时）/ 置闰（15日状态机）  │
│  - 完备要素：地盘 + 天盘（含天禽寄干）+ 九星 + 八门 + 天/地八神│
│    + 暗干（值使飞布）+ 时空/日空 + 马星 + 刑/十二长生墓/门迫 │
│  - 静态字典：清洗复用 MIT JSON（81 十干克应/值符克应/格局）  │
└──────────────────────────────────────────────────────────┘
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 2: 确定性断局与三分区合成器（0 AI / 0 Token / ~0.1ms）│
│  - 按 question.category 锁定用神宫位 + 日干(主)/时干(客)生克 │
│  - 三档态势定调（偏顺/中性/偏阻）+ 3 项可核查硬依据          │
│  - 同步合成：strategyOverview / timingWindows / chartSummary│
│  - POST 一次返回完整 JSON，彻底移除首屏 Worker 与 Redis 轮询 │
└──────────────────────────────────────────────────────────┘
        │
        ├─► 首屏毫秒级渲染九宫盘面、态势定调与三分区解读（不扣配额）
        │
        ▼（仅用户点击「结合具体问题做 AI 深度一断」/ 连续追问）
┌──────────────────────────────────────────────────────────┐
│ Layer 3: 按需 AI 追问（/api/destiny/copilot 奇门分支）     │
│  - 仅接收原始起局参数，服务端 <1ms 重算全要素盘面（防篡改）   │
│  - 注入用神宫、主客生克、十干克应、格局、暗干、地八神与刑墓迫 │
│  - 支持 focusPalace 点宫追问 + 最近 10 轮对话（不入档案）    │
│  - 复用 QuotaSession 计费 + SSE 流式输出                   │
└──────────────────────────────────────────────────────────┘
```

---

## 3. 分优先级实施计划

### P0：双时钟管道、自研纯 TS 转盘内核与静态字典清洗（最高优先级 · 预计 2–2.5 天）

> **目标**：彻底移除 `qimen-dunjia@2.1.0` 与 `// @ts-nocheck`，落地 **方案 C**（`tyme4ts@1.4.6` + 自研纯 TS 转盘内核 + 清洗后 MIT 静态字典），落实全部 10 项口径中的排盘与类型契约。

#### 改动清单
| 改动项 | 目标文件 | 具体实现 |
| :--- | :--- | :--- |
| **扩展双时钟返回** | `packages/shared/src/birthplace/birth-time.ts` | 在 `ResolvedBirthTime` 新增 `standardTime: { year, month, day, hour, minute }`（扣夏令时后、真太阳时前），保留现有字段向后兼容八字/紫微/星座；补单测覆盖 1986 上海、1990 北京 vs 香港、2000 乌鲁木齐。 |
| **自研纯 TS 排盘核心** | 新增 `packages/shared/src/qimen/`（`clock.ts`、`ju.ts`、`zhuanpan.ts`、`dictionaries.ts`、`patterns.ts`、`yongshen.ts`、`stance.ts`） | 基于本次实测通过的 823 行原型演进，零 `any`、零 `@ts-nocheck`：<br>• `ju.ts`：拆补（默认）/ 茅山（精确 120h 分元）/ 置闰（连续 15 日符头状态机，严禁 `SolarTerm.fromIndex` 按 `t.getYear() === y` 过滤冬至）；<br>• `zhuanpan.ts`：恒寄坤二双干 `jiGanStem`、符首中五从 5 步进、值使飞布暗干、天/地八神（统一 `'螣蛇'`）、时空+日空、单一十二长生入墓、击刑、门迫（门克宫）、伏吟/反吟标志。 |
| **静态字典清洗与复用** | 新增 `packages/shared/src/qimen/data/`（保留 `LICENSE-bigfishmarquis.txt` MIT 声明） | 仅复制并校对 `shi_gan_ke_ying.json`（81/81）、`zhi_fu_ke_ying.json`（108/108）、`yun_chou.json`（三诈五假九遁）、`ge_ju_duan_yu.json`（吉27/凶29）、`ba_shen.json`：<br>• 统一 `ba_shen.json` 及全部文本中的 `腾蛇`→`螣蛇`，清理冗余别名；<br>• 逐条人工校对 `ge_ju_duan_yu.json` 条件文本（修正 `悖格` 等与代码口径混杂的条目），`patterns.ts` 判定规则与字典条目一一对应、可单测证伪。 |
| **用神与三档态势** | `packages/shared/src/qimen/yongshen.ts`、`stance.ts` | 1. 映射 `question.category` → 核心用神（事业→开门、求财→生门/戊、感情→六合/乙庚、健康→天芮/乙奇、决策→日干/时干/值符值使、学业→景门/天辅、其他→日干/时干）。<br>2. 计算主客生克、用神门星旺衰与空/迫/刑/墓命中数，确定性输出**三档态势**（`favorable` 偏顺 / `neutral` 中性 / `cautious` 偏阻）及 3 条可核查硬依据，**不再计算无依据的 0–100 `score`**。 |
| **契约更新与清理** | `packages/shared/src/qimen-types.ts`、`qimen-schema.ts`、`qimen-chart.ts`、`packages/shared/package.json` | 1. 下线 `chartMethod: 'daily'`，新增 `juMethod: z.enum(['chaibu', 'zhirun', 'maoshan']).default('chaibu')`。<br>2. `QimenBoardCell` 补齐：`jiGanStem?`、`earthGod?`、`hiddenStem?`、`isDayVoid?`、`isGrave?`、`isPunishment?`、`isDoorPressure?`、`tenStemPattern?`、`jiTenStemPattern?`、`patterns?`。<br>3. `QimenAnalysisBaseResult` 新增 `schemaVersion`、`juMethod`、`dayKongWang`、`stance`（三档 + 依据列表）；移除写死 `score: 75`。<br>4. 卸载 `qimen-dunjia` 依赖，删除 `// @ts-nocheck`。 |
| **修复前端时辰预演** | `apps/web/src/app/destiny/_components/qimen-input-form.tsx` | 将 `getDayStemIndex` 等客户端时辰预演逻辑统一为与服务端一致的 23:00 换日口径（或直接复用 `packages/shared` 轻量工具）。 |

#### 验收标准（DoD）
- `packages/shared` 通过 `tsc --noEmit`（零错误、零 `@ts-nocheck`、新增 `src/qimen/` 零 `any`）。
- 新增 `packages/shared/src/qimen/__tests__/qimen.test.ts`：
  - 覆盖 28+ 例对抗性边界样本（含 2000 立春 4 城 6 时矩阵、晚子时跨元、1986/1990 夏令时、中五寄宫、伏吟/反吟、拆补残元、茅山 120h 边界、2024 闰大雪与 2023 大寒接气窗口）；
  - **10 项奇门数学不变量断言**全通过（`INV-1` 九星全排列、`INV-2` 八门环序、`INV-3` 八神阳顺阴逆、`INV-4` 地盘三奇六仪、`INV-5` 天盘干守恒含寄干、`INV-6` 值符随当前时干、`INV-7` 值使从 5 步进、`INV-8` 伏吟一致、`INV-9` 反吟对冲、`INV-10` 单一十二长生入墓/击刑/门迫/时空非空）；
  - **2020–2028 年置闰连续性测试**（228 个 15 日周期 0 断层，准确触发 2021-12/2024-12/2027-12 闰大雪）；
  - 静态字典完整性测试（十干克应 81/81、值符克应 108/108、无 `腾蛇`/`螣蛇` 混用、格局规则与字典双向覆盖）。

---

### P1：首屏零 AI 三分区合成、同步一次返回 JSON 与 UI 升级（核心目标 · 预计 1.5–2 天）

> **目标**：首屏三分区全部本地确定性合成，**砍掉首屏 3 路大模型、Worker 强依赖、首屏 Redis 写入与 4 次 GET 轮询**，对齐 ADR-0093 实现 `POST` 一次返回、瞬开呈现。

#### 具体实施
1. **新建 `packages/shared/src/qimen/local-report.ts`**：
   - `buildLocalStrategyOverview(chart, input)`：基于用神宫位、日干/时干主客生克、十干克应与刑/墓/迫/空，合成核心判断、风险警示与运筹建议（严格满足 `qimenStrategyOverviewSchema`）。
   - `buildLocalTimingWindows(chart, input)`：按奇门应期规则（用神宫地支/对冲/填实/冲空/马星/值使门落宫）生成 2（`brief`）或 4（`detailed`）个确定性时间/方位窗口（严格满足 `qimenTimingWindowsSchema`）。
   - `buildLocalChartSummary(chart, input)`：浓缩局数、起局法、值符值使、主客生克、三档定调与核心格局为 120–240 字精炼总评。
2. **改造首屏 API（同步单次返回 JSON）**：
   - 改造 `apps/web/src/app/api/destiny/qimen/analyze/start/route.ts`（或迁移为同路径同步 `POST`）：移除 `workerHealthy` 503 检查、首屏 `billingRequestId` 校验、Redis `store.initializeAnalysis/saveBaseResult` 以及 `qimenBaseQueue`/`qimenSectionQueue` 入队；请求内同步执行排盘 + 三分区合成，一次返回 `{ success: true, baseResult, sections: { strategyOverview, timingWindows, chartSummary } }`。
   - 精简前端 `apps/web/src/lib/destiny/qimen-session.ts`：不再走 1500ms 分区轮询和加载等待动画，直接消费同步响应。
3. **旧本地档案清理（对齐 ADR-0093 第 14 条）**：
   - 在 `apps/web/src/lib/destiny/qimen-history.ts` 按 `schemaVersion` 过滤清除旧版错局/假 75 分奇门档案，不弹窗打扰。
   - **必补跨学科守卫测试**：确保清理逻辑绝不误删八字、紫微、星座档案。
4. **前端表单与盘面增强（先读根目录 `DESIGN.md`）**：
   - **输入表单 `qimen-input-form.tsx`**：移除「日家奇门」选项；新增默认折叠的「高级排盘口径」区（`拆补法（默认）/ 置闰法 / 茅山法`）；补充说明「子初 23:00 换日，按出生地真太阳时定日时柱，北京时间判节气」。
   - **结果页 `qimen-analysis-result.tsx`**：
     - 顶部总览：将数字分替换为**三档态势定调徽章** + **3 项可核查硬依据**；复用现有 `void` 信息卡并列展示 **时空 + 日空**（如 `时空：戌亥（乾六） · 日空：午未（离九/坤二）`）。
     - 九宫格主视图（移动端克制）：保留主干、九星、八门、天八神、值符/值使、马星；新增 **`空`（时空）/ `刑` / `墓` / `迫`** 微型警示徽章及坤二/天芮随行宫的**寄干角标**；**不**在九宫格主卡片硬塞暗干与地八神。
     - 单宫详情抽屉（点击任意宫展开）：展示完整**暗干、地八神、日空状态、主干与寄干的十干克应断语、命中的格局与三诈五假九遁**。

#### 验收标准（DoD）
- **关闭 `apps/worker` 与不依赖奇门 Redis 状态**仍可完成起局与全部分区展示，端到端耗时 **< 100ms**，0 LLM 调用、0 Token 消耗。
- 三分区 100% 通过现有 Zod schema 校验；`qimen-session.test.ts`、`qimen-history.test.ts`（含跨学科守卫测试）与移动端窄屏视觉验收全绿（点击热区 ≥ `44×44`）。

---

### P2：打通奇门「追问调 AI」一事一断闭环（核心闭环 · 预计 1.5 天）

> **目标**：把大模型用在奇门真正不可替代的场景——结合用户填写的**具体现实问题与谈判/决策细节**，基于服务端权威盘面做流式深度推演。

#### 后端接口安全改造（`apps/web/src/app/api/destiny/copilot/route.ts`）
- **严禁接收前端传来的 `qimenChart: z.any()`**（对齐 ADR-0093 第 3 条防篡改与一致性原则）。
- `RequestSchema` 奇门分支仅接收原始输入参数与问事文本：
  ```ts
  discipline: z.enum(['bazi', 'ziwei', 'qimen']).default('bazi'),
  qimenContext: z.object({
    datetime: z.string().min(1),
    longitude: z.number().nullable(),
    timezone: z.string().optional(),
    isStandardTime: z.boolean().optional(),
    juMethod: z.enum(['chaibu', 'zhirun', 'maoshan']).default('chaibu'),
  }).optional(),
  qimenQuestion: z.object({
    category: z.enum(['career', 'wealth', 'love', 'health', 'decision', 'study', 'other']),
    description: z.string().trim().min(1).max(300),
  }).optional(),
  focusPalace: z.number().int().min(1).max(9).optional(), // 点宫追问
  ```
- 服务端收到请求后，调用 `packages/shared` 在 **< 1ms** 内实时重算全要素盘面（含暗干、地八神、寄干、时空+日空、刑/墓/迫、十干克应与格局），拼装 `buildQimenCopilotMessages`：
  - **System Prompt（奇门专用）**：声明盘局已由服务端算法锁定，**严禁重排盘或更改门星神位置**；要求紧扣用户具体问事背景，以用神宫与主客生克为主线给出克制、可执行的决策权衡与风险提示（禁止迷信承诺）。
  - 附带本页最近 10 轮对话上下文，**不写入命理档案**；复用现有 `QuotaSession` 计费（`action: 'destiny-copilot'`）与 SSE 流式输出。

#### 前端追问交互
- 在结果页顶部显著位置提供主 CTA：**「结合我的具体问题，让 AI 深度一断」**（自动携带表单 `question.description` 发起首条追问，按需扣费）。
- 提供连续追问面板 + 高频追问芯片（如「主动推进 vs 观望等待哪边更有利？」「局里最需警惕的风险点与时间窗口是什么？」）+ 单宫详情抽屉内「追问此宫」快捷入口（透传 `focusPalace`）。

#### 验收标准（DoD）
- 未点击追问时整次起局 0 Token 消耗；点击追问后 AI 回答准确引用服务端重算的用神宫、十干克应、格局与暗干/刑/墓/迫，且不与首屏三档态势冲突。
- 篡改前端请求体无法影响服务端排盘结果；计费预留/扣费/失败释放日志正常。

---

### P3：冗余异步设施物理下线（预计 0.5 天）

1. 零 AI 首屏稳定验收后，物理删除不再使用的：
   - `qimenBaseQueue`、`qimenSectionQueue` 及 `apps/worker/src/workers/qimen-*` 消费逻辑；
   - `packages/redis/src/qimen-analysis-store.ts` 及旧 `sections/[sectionKey]` 轮询路由；
   - `packages/shared/src/qimen-prompts.ts`、`qimen-analysis.ts` 中废弃的首屏 LLM 编排代码与 `ai-usage` 废弃枚举项。
2. 同步更新项目文档中关于奇门首屏调用 Worker/模型的过期描述；按需单独沉淀奇门正式 ADR。

---

## 4. 关键风险与应对

| 风险点 | 影响 | 应对方案 |
| :--- | :--- | :--- |
| **`tyme4ts` 跨年冬至索引与 ΔT 误差带** | 误用 `t.getYear() === y` 会丢失每年 12 月冬至；2023–2026 年较天文台秒级值偏晚 11–19s | 置闰周期表严格按时间戳/日期去重收集，写入单测锁死；验收用例避开 ±20s 误差带并标明历表基准。 |
| **开源静态字典存在口径混杂** | 直接透传 `ge_ju_duan_yu.json` / `ba_shen.json` 会引入 `悖格` 错误与 `腾蛇`/`螣蛇` 不一致 | P0 设独立清洗与双向校验测试，确保每条可判定格局条件与 `patterns.ts` 一一对齐。 |
| **个性化问事文本首屏未逐字回应** | 用户感觉首屏规则解读不够贴合具体细节 | 首屏明确定位「盘局事实 + 分类用神态势定调」，顶部高亮「结合具体问题，让 AI 深度一断」主 CTA，预期清晰。 |
| **按版本清旧档案误伤其他学科** | 若过滤 key 范围写宽可能误删八字/紫微/星座档案 | 严格限定奇门专用 storage key + `schemaVersion`，强加跨学科保留守卫单测。 |
| **开源协议合规** | 复用第三方静态 JSON 需保留许可声明 | `packages/shared/src/qimen/data/` 随库附带 `LICENSE-bigfishmarquis.txt`（MIT）与来源说明注释。 |

---

## 5. 三学科收口节奏

1. **第一站：紫微斗数**（已完成 ADR-0091）— 跑通「零 AI 首屏 + `copilot` 追问」样板，ADR-0092 完成公用出生地与夏令时/真太阳时接入。
2. **第二站：八字测算**（已定稿 ADR-0093）— 双时钟修复、零 AI 首屏、三档替代假打分、服务端重算追问、清旧档案。
3. **第三站：奇门遁甲**（本方案定稿）— 按 **方案 C**（`tyme4ts@1.4.6` + 自研纯 TS 时家转盘核心 + 清洗后 MIT 静态字典）彻底替换 `qimen-dunjia`，补齐双时钟、去 Worker/去首屏 Redis 轮询、改三档态势定调、接通服务端重算的 `/api/destiny/copilot` 奇门追问分支，下线未实现的日家入口与废弃异步队列。
