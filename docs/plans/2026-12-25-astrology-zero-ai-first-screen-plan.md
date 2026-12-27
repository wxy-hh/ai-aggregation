# 星座寰宇「首屏零 AI + 追问调 AI」优化实施方案

- **日期**：2026-12-25
- **范围**：`apps/web/src/lib/astrology/`、`apps/web/src/app/api/destiny/astrology/`、`apps/web/src/app/destiny/_components/astrology/`
- **参考开源项目**：
  - [`Anonyfox/celestine`](https://github.com/Anonyfox/celestine)（纯 TypeScript · MIT · 零运行时依赖：经 NASA JPL Horizons 校验的本命盘、宫制、相位、行运、推进与留/逆行引擎，可作为 P3 星历内核升级目标）
  - [`katelouie/stellium`](https://github.com/katelouie/stellium)（Python 算法蓝本参考：古典/现代先天尊贵度评分、经典相位格局检测——大三角 / T 三角 / 大十字 / 上帝手指 / 群星、定位星链）
  - [`Unforced-Dev/natalengine`](https://github.com/Unforced-Dev/natalengine)（纯 TS/JS 真值层设计参考：行运入相/出相 `applying/separating` 判定与极地宫制回退口径）

---

## 1. 背景与核心目标

### 1.1 现状盘点与痛点
1. **真值排盘与追问底座已高度完备（四门中基础最好）**：
   - `apps/web/src/lib/astrology/chart-engine.ts` 已基于 `circular-natal-horoscope-js@1.1.0` 实现确定性排盘（单盘约 110–150ms，零 AI）：覆盖十星体黄经/落座/度数/宫位/逆行、Placidus 宫制（高纬自动回退 Whole Sign）、冻结容许度表 `ORB_TABLE` 五大相位、自然周行运（割线法精确求入/脱相）以及严谨的**三档时间精度稳定性校验**（`accurate` / `approximate` / `unknown`）。
   - `apps/web/src/lib/astrology/interpretation.ts` 已内置 `SIGN_ELEMENT`、`PLANET_THEME`、`SIGN_STYLE`、`ASPECT_PLAIN` 与完整的**太阳 / 月亮 / 上升 × 12 星座白话与练习词典**（`SUN_READINGS`、`MOON_READINGS`、`ASCENDANT_READINGS`）。
   - `apps/web/src/app/api/destiny/astrology/copilot/route.ts` 已经上线独立 SSE 追问接口，具备医疗/财务/法律确定性前置敏感拦截（零 AI 不扣费）、与报告同源的降级事实层负载、`allowedRefs` 引用白名单与 `QuotaSession` 计费闭环。
2. **当前唯一的首屏 AI 瓶颈与成本浪费**：
   - `apps/web/src/app/api/destiny/astrology/report/route.ts` 在推送 `chart-facts` 真值帧后，仍会发起 1 次流式 LLM 调用（`maxTokens = 8000`、`temperature = 0.7`、`timeout = 300s`），按顺序产出 `headline` → `bigThree` → `modules` → `transits` 四个分区并预留/扣减用户配额。
   - 这带来三个直接问题：首屏等待时间长（10–30 秒）、每次排盘消耗数千 Token 额度、且在匿名档/模型波动时触发 `interpretation-unavailable` 降级卡。
3. **盘面专业分析维度尚有可确定性补强的空间**：
   - 目前事实层只有单颗星体落点与两两相位，尚未计算**四元素与三模式（开创/固定/变动）配比**、**先天尊贵度（庙/旺/落/陷）**、**经典相位格局（群星 Stellium、大三角、T 三角、大十字）**；而这些恰好是纯数学规则、零歧义、且最能撑起首屏深度的核心指标。

### 1.2 星座寰宇与另外三门的差异与切分原则
- 不同于紫微/八字/奇门需要同步补齐排盘或新建 `copilot` 路由，星座寰宇的**排盘、三档降级、行运、前端 SSE 契约与 `copilot` 追问全部现成**。
- 切分原则：
  - **首屏零 AI（0 Token、毫秒级出报告、不扣配额）**：新增纯 TS 盘面规则分析层（元素/模式 + 尊贵度 + 格局检测）+ 结构化中文占星词典，**严格按现有 `AstrologyReportEvent` 协议与 `AstrologyInterpretationReport` 数据结构**确定性合成 `headline`、`bigThree`、`modules`（五大生活模块）、`transits`（本周行动三角 + 关键相位三段式），实现前端零破坏切换。
  - **追问按需调 AI（复用既有 `astrology/copilot`）**：仅当用户在结果页提出个性化问题或点击「AI 深度综合解读」时调用 `POST /api/destiny/astrology/copilot`，并将新增的尊贵度、相位格局与元素配比注入事实层负载，让大模型专攻“全盘多相位交叉综合 + 贴合个人现实境遇的对话”。

---

## 2. 目标架构总览

```text
用户输入（出生日期 + 三档时间精度 + 出生城市/经纬度）
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 1: 真值计算域（chart-engine.ts，零 AI，~110-150ms）  │
│  - 十星体落座/度数/宫位/逆行 + Placidus/Whole-Sign 回退    │
│  - 冻结容许度五大相位 + 三档时间精度稳定性校验              │
│  - 自然周行运（computeTransitFacts + selectActiveTransits）│
│  - （P3 可选升级：circular-natal-horoscope-js → celestine）│
└──────────────────────────────────────────────────────────┘
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 2: 盘面规则分析 + 四分区确定性解读引擎（0 AI / 0 Token）│
│  - 规则分析层（chart-analysis.ts）：                       │
│    · 四元素（火土风水）与三模式（开创/固定/变动）加权统计   │
│    · 先天尊贵度（庙/旺/落/陷）判定                         │
│    · 经典相位格局检出（群星/大三角/T三角/大十字）          │
│  - 确定性合成器（local-report.ts + interpretation-data/）： │
│    · headline（主轴）→ bigThree（复用现成36条）            │
│    · modules（who/love/career/strengths/week）             │
│    · transits（本周行动三角 + Top 3-5 关键相位三段式）     │
│  - 沿用 SSE 事件流瞬时下发全部帧，免 QuotaSession 扣费     │
└──────────────────────────────────────────────────────────┘
        │
        ├─► 首屏 < 200ms 完整呈现星盘 + 四分区报告（绝不触发额度锁定）
        │
        ▼（仅用户发起星语问答 / 点击「AI 全盘深度合参」）
┌──────────────────────────────────────────────────────────┐
│ Layer 3: 按需 AI 追问（既有 /api/destiny/astrology/copilot）│
│  - 复用敏感话题确定性前置拦截 + allowedRefs 引用白名单     │
│  - 升级事实层负载：追加元素/模式、尊贵度与命中相位格局     │
│  - 复用 QuotaSession 计费 + temperature=0.3 流式输出       │
└──────────────────────────────────────────────────────────┘
```

---

## 3. 分优先级实施计划

### P0：构建盘面确定性规则分析层（预计 1–1.5 天）

> **目标**：在不破坏 `AstrologyChartFacts` 既有字段的前提下，新增纯函数式盘面分析模块，补齐元素/模式统计、先天尊贵度与相位格局检出，为 P1 的确定性首屏文案与 P2 的高质量 AI 追问提供硬核依据。

#### 要做什么
1. 实现四元素（火/土/风/水）与三模式（开创/固定/变动）加权分布算法（兼顾无宫位降级档与跨座隐藏星体）。
2. 实现传统 + 现代先天尊贵度表（入庙 Domicile / 擢升 Exaltation / 失势 Detriment / 落陷 Fall）。
3. 参考 `katelouie/stellium` 移植经典相位格局检测算法（纯 TS，无外部依赖）。

#### 怎么做
| 改动项 | 目标文件 | 具体实现 |
| :--- | :--- | :--- |
| **元素与模式统计** | 新增 `apps/web/src/lib/astrology/chart-analysis.ts` | 仅统计 `sign !== null` 的稳定星体（含 `ascendant.sign !== null` 时纳入权重：日/月/升权重 2，水/金/火权重 1.5，木/土权重 1，三王星权重 0.5）；输出主导元素、缺失元素、主导模式与百分比分布。 |
| **先天尊贵度判定** | `apps/web/src/lib/astrology/chart-analysis.ts` | 映射十星体在 12 星座的庙/旺/落/陷状态（如太阳狮子入庙、白羊擢升、水瓶失势、天秤落陷），仅对稳定落座星体打标，作为优势与课题的权重因子。 |
| **经典相位格局检出** | `apps/web/src/lib/astrology/chart-analysis.ts` | 基于 `facts.aspects` 中 `stability === 'stable'` 的相位图谱，确定性检出：<br>- **群星（Stellium）**：同星座或同宫位聚集 ≥3 颗稳定星体（至少含 1 颗个人行星）；<br>- **大三角（Grand Trine）**：3 颗星两两成 `trine`；<br>- **T 三角（T-Square）**：2 颗星成 `opposition` 且同时 `square` 第 3 颗顶点星；<br>- **大十字（Grand Cross）**：4 颗星组成两对对冲 + 四组刑相。 |
| **类型导出** | `apps/web/src/lib/astrology/chart-analysis.ts` | 导出纯数据接口 `AstrologyChartAnalysis`（`elements`, `modalities`, `dignities`, `patterns`, `dominantPlanets`），不修改 `AstrologyChartFacts` 的哈希修订号，保证老历史记录与冻结示例盘零破坏。 |

#### 验收标准（DoD）
- 新增 `chart-analysis.test.ts`：覆盖 `accurate` / `approximate` / `unknown` 三档精度（确保隐藏星体与无宫位档不参与虚构统计）、庙旺落陷边界、群星/大三角/T 三角/大十字的精准检出。

---

### P1：确定性四分区解读引擎与首屏零 AI 切换（核心目标 · 预计 2–2.5 天）

> **目标**：把 `POST /api/destiny/astrology/report` 改造为 100% 零 AI 确定性合成并瞬间推送完所有 SSE 分区，**彻底砍掉首屏 8000 Token 大模型调用与首屏配额预留**，同时严格守住既有契约与文案铁律（不出现「一定/必然/注定/绝对/永远」、只引用稳定白名单键）。

#### 要做什么
1. 建设结构化中文占星规则词典（精炼、模块化、符合白话 + 行为练习的既有产品语调）。
2. 编写确定性四分区合成器 `buildLocalAstrologyReport(facts, analysis, selectedTransits, options)`。
3. 改造 `apps/web/src/app/api/destiny/astrology/report/route.ts`：移除首屏 `resolveModelConfig`、`QuotaSession.reserve` 和 `streamModel`，改为同步算出四分区后沿原 SSE 事件顺序立即推送。

#### 怎么做
1. **新建结构化中文词典目录 `apps/web/src/lib/astrology/dictionaries/`**：
   - `big-three.ts`：直接复用 `interpretation.ts` 既有的 `SUN_READINGS` / `MOON_READINGS` / `ASCENDANT_READINGS`（36 条已完备）。
   - `planet-houses.ts`：核心 7 颗内行星及社会行星（日/月/水/金/火/木/土）× 12 宫位（84 条精炼中文白话 + 场景/行动短句），无宫位档自动降级为「行星落座 + 相位」口径，绝不编造宫位。
   - `aspect-readings.ts`：按「行星主题组合 × 相位性质（合/六合/刑/拱/冲）」构建可组合的三段式（`energy` / `life` / `practice`）词典，优先覆盖个人行星（日/月/水/金/火）之间及与木/土/三王星的高频核心相位（约 60–90 条精选模板 + 通用主题兜底合成）。
   - `transit-guidance.ts`：按「行运外行星/个人行星 × 本命目标主题 × 和谐/紧张/融合相位」构建 `opportunity` / `caution` / `action` 行动三角规则库。
   - `module-rules.ts`：五大模块的确定性选材与权重规则：
     - `who`（我是谁）：主导元素/模式 + 太阳/月亮/上升（含群星格局加权）+ `scenario` 生活场景；
     - `love`（关系如何运作）：金星落座/落宫 + 月亮/火星落座 + 金星核心相位（含宫位档参考 7 宫/5 宫）；
     - `career`（事业如何发挥）：天顶 MC / 10 宫（无宫位档取太阳/土星/火星）+ 庙旺行星优势；
     - `strengths`（我的优势与盲点）：最强和谐相位（拱/六合）+ 入庙/擢升星体作为优势，最强紧张相位（刑/冲）+ 缺失元素作为盲点；
     - `week`（本周宇宙提示）：与既有 `attachWeeklyGuidance` 完全对齐，基于 `selectActiveTransits` 首条最紧密行运生成摘要与行动三角（未知档无行运时自动保持 `weekly: null`）。

2. **新建 `apps/web/src/lib/astrology/local-report.ts`**：
   - 输出严格满足 `AstrologyInterpretationReport` 四个分区（`headline`、`bigThree`、`modules`、`transits`），并通过既有的 `parseHeadlineSection` / `parseBigThreeSection` / `parseModulesSection` / `parseTransitsSection` 同一套白名单与字数校验（确保所有 `factReferences` 100% 落在 `allowedRefs` 内、`summary` ≤ 120 字、无禁用绝对化词汇）。

3. **改造 `apps/web/src/app/api/destiny/astrology/report/route.ts`**：
   - 保持 SSE 事件顺序完全不变：`chart-facts` → `headline` → `bigThree` → `modules` → `transits` → `complete`。
   - 移除首屏 `QuotaSession.reserve`、`createQuotaStream` 与 `streamInterpretation`（首屏排盘与基础解读完全免费、零 AI、不因余额不足或模型配置异常而弹出锁定卡）。
   - 保留 `buildProfileFromRequestBody` 与 `AstrologyReportRequestSchema` 校验，确保请求层与前端 `chart-request.ts` 零破坏兼容。

#### 验收标准（DoD）
- `POST /api/destiny/astrology/report` 端到端耗时 **< 250ms**，0 LLM 调用、0 Token 消耗、0 配额扣减；在未配置大模型 API Key 或用户配额为 0 时仍可完整渲染整页报告。
- 更新 `apps/web/src/app/api/destiny/astrology/report/route.test.ts` 与新增 `local-report.test.ts`：覆盖三档时间精度（`accurate` / `approximate` / `unknown`）、高纬整宫回退、无行运场景、引用键白名单 100% 合法、绝不出现禁止绝对化用语。

---

### P2：强化现有 `astrology/copilot` 追问闭环 + 单屏表单合并（预计 1–1.5 天）

> **目标**：把大模型算力集中到「星语问答」上，并将现有两步信息录入合并为单屏定盘体验；**结果页保留现有布局结构不动**（严格沿用四分区协议），结果页大规模 UI 重构留到后续 UI 专项优化阶段再做。

#### 要做什么
1. 升级 `astrology-prompt.ts` 的事实层负载，把 P0 算出的四元素/三模式、先天尊贵度与相位格局喂给 `copilot`。
2. **合并录入表单（采纳原型「定盘输入态」）**：将 `astrology-form-step1.tsx` + `astrology-form-step2.tsx` 合并为单屏双栏定盘表单（参考 `.oil-ui/astrology-redesign/index.html`），去掉桌面端全宽通栏巨型按钮与星盘顶部裁切，并在零 AI 秒出盘后缩短全屏加载仪式等待。
3. **保留现有结果页 UI**：`AstrologyResultView` 保持现有双栏与章节结构零破坏复用，仅在现有 `AstrologyQa` 入口补充基于盘面格局的场景化追问芯片。

#### 怎么做
1. **升级 `apps/web/src/app/api/destiny/astrology/_lib/astrology-prompt.ts`**：
   - 在 `buildAstrologyPromptPayload` 中追加 `analysis: analyzeChartFacts(facts)` 的精简摘要（主导/缺失元素、庙旺落陷星体、命中的大三角/T 三角/群星格局），让 `/api/destiny/astrology/copilot/route.ts` 的模型回答直接站在确定性高阶规则之上，避免自己数错元素或漏看格局。
   - 同时保留既有 `detectSensitiveTopic` 敏感拦截、`allowedRefs` 引用白名单与 `QuotaSession` 按量结算机制。
2. **合并两步表单为单屏定盘态**（`apps/web/src/app/destiny/_components/astrology/astrology-form.tsx`）：
   - 将昵称、阳历出生日期（含太阳星座实时锁定条）、三档时间精度（准确/约时/未知）与城市、关注方向收拢进左侧单张液态玻璃卡片内，主 CTA 按钮放回表单卡内部底部（与卡片等宽，移动端保持底部安全区热区 ≥44px）。
   - 右侧预览星盘留足上下边距避免「天顶」被裁切，保持日期改动时太阳实时滑座的联动体验。
3. **结果页最小增量（保留原布局）**：
   - `AstrologyResultView` 与现有四个分区组件结构不变；仅在现有 `astrology-qa.tsx` 中增加 3 条基于当前盘面真实格局动态生成的追问芯片，未点击保持 0 AI 调用。

#### 验收标准（DoD）
- 用户从进入表单到出盘由两步缩减为单屏一次提交，表单校验、三档时间精度降级提示与历史恢复全部回归通过。
- 不进入追问时，整次测算 0 Token；发起追问后，AI 回答能准确引用元素配比、尊贵度与命中格局，且所有引用片均可点击定位回星盘轮。
- `apps/web/src/app/api/destiny/astrology/copilot/route.test.ts` 与 `astrology-form-focus.test.tsx` 全量通过。

---

### P3：星历内核升级（`celestine`）与结果页 UI 专项重构（后续阶段 · 可选）

> **目标**：先跑通零 AI 首屏与单屏录入闭环，后续按需推进底层星历升级与结果页视觉重构。

1. **替换星历底座**：在 `apps/web/src/lib/astrology/chart-engine.ts` 中将底层 `circular-natal-horoscope-js` 替换为 `celestine`（MIT、纯 TS、零运行时依赖，经 NASA JPL Horizons 精度校验），并递增 `ENGINE_VERSION`；可彻底去除 `moment-timezone`/`tz-lookup` 兼容补丁，并原生支持南北交点、凯龙星与次限推进。
2. **结果页 UI 专项优化（已留档原型）**：待后续专门做 UI 升级时，再参考 `.oil-ui/astrology-redesign/index.html` 的「结果工作台」方案，将星盘轮提至首屏、用 4 Tab 消除长页数据重复，并将星语问答升级为底部呼吸弥散光晕追问舱。
3. **回归护栏**：切换星历引擎时执行 `chart-engine.test.ts` 对比样本差异，并重新运行 `scripts/freeze-sample-chart.mjs` 更新冻结示例盘。

---

## 4. 关键风险与应对

| 风险点 | 影响 | 应对方案 |
| :--- | :--- | :--- |
| **零 AI 首屏文案偏机械、不如 LLM 灵活** | 用户觉得首屏“像模板”，阅读体验下降 | 1. 复用现有 `interpretation.ts` 的“先白话、后证据、带本周可练习动作”语调，确保词典本身具备温度与克制感；<br>2. 引入 P0 的元素失衡、庙旺落陷与大三角/T 三角/群星格局，让首屏**信息密度和专业度反超旧版**；<br>3. 模块底部放场景化追问芯片，把个性化深度解读自然导向 `copilot`。 |
| **旧版测试与代码耦合了首屏 LLM 流程** | 直接改 `report/route.ts` 会让一批旧单测报错 | 保留 `AstrologyReportEvent` 全部事件类型与顺序（`chart-facts → headline → bigThree → modules → transits → complete`），前端状态机和历史恢复逻辑完全不用改；同步更新 `report/route.test.ts` 的断言口径为确定性零 AI 输出。 |
| **约时 / 未知时间档的降级合规** | 若规则层误引用了不稳定星体或宫位，会破坏产品既定的诚实降级铁律 | `chart-analysis.ts` 与 `local-report.ts` 严格只消费 `sign !== null` 的稳定行星与 `stability === 'stable'` 的相位，所有 `factReferences` 必须经过 `buildFactReferenceKeys` 白名单二次过滤。 |
| **P3 切换星历库导致历史修订号变化** | `engineVersion` 变更后，同一出生资料在历史对比时可能出现微小度数偏移 | P0–P2 阶段**不更换星历库**，零风险先完成首屏零 AI；P3 独立评估推进，切换时递增 `ENGINE_VERSION` 并在历史记录中保留旧版快照。 |

---

## 5. 四学科总执行节奏与收口

至此，命理工作台全部四个学科的「首屏零 AI + 追问调 AI」方案已齐备，推荐总节奏如下：

1. **第一站：紫微斗数**（已启动）— 跑通「零 AI 首屏 + `copilot` 追问」样板，沉淀共享的 `dst-cn.ts` 与真太阳时校准至 `packages/shared`。
2. **第二站：星座寰宇（高性价比快赢，可插队）** — 排盘、降级、行运、`copilot` 全现成，2–4 天即可落地，立刻砍掉首屏 8000 Token 消耗并补齐元素/尊贵度/格局分析。
3. **第三站：八字测算** — 复用共享真太阳时与统一 `copilot` 交互范式，补齐身强弱/格局/喜用神并切零 AI 首屏。
4. **第四站：奇门遁甲** — 接入 `bigfishmarquis-qimen`（MIT）替换 `qimen-dunjia`，首屏同步化摆脱 Worker 强依赖，并接入统一的 `/api/destiny/copilot` 奇门分支。
