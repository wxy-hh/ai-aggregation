# 八字测算「首屏零 AI + 追问调 AI」优化实施方案

- **日期**：2026-12-25（2026-12-26 增补：GitHub 4 开源引擎源码审计 + 34 例双基准集实测选型与 Bug 修复方案）
- **范围**：`packages/shared`、`apps/web/src/app/api/destiny/report/`、`apps/web/src/app/api/destiny/_lib/`、`apps/web/src/app/api/destiny/copilot/`、`apps/web/src/lib/destiny/`、`apps/web/src/app/destiny/`
- **参考开源项目（已完成源码审计与基准集实跑）**：
  - [`AmsonntagChow/zhiji-bazi`](https://github.com/AmsonntagChow/zhiji-bazi)（TypeScript · Apache-2.0：**核心判定层主引擎**——身强弱、R1/R2 根质地判从、格局成败与救应、五法用神与《穷通宝鉴》调候、多流派交叉对照）
  - [`mengke-wang/xuziping-bazi`](https://github.com/mengke-wang/xuziping-bazi)（Python：**输出口径参考**——格局/扶抑/调候三口径分列与置信度标注）
  - [`gaaiyun/FOR-BAZI`](https://github.com/gaaiyun/FOR-BAZI)（TypeScript / Python · MIT：神煞、刑冲合害、18 例历法黄金边界回归集、古籍结构化语料）
  - [`china-testing/bazi`](https://github.com/china-testing/bazi)（Python：仅作对照组实测，因月令未加权与强弱失真不采纳）

---

## 1. 背景与核心目标

### 1.1 现状盘点与痛点
1. **排盘底座扎实，但判定层缺失**：
   - `packages/shared/src/bazi-chart.ts` 基于 `tyme4ts` 已精确实现四柱、藏干、十神、纳音、五行权重、十神权重、24 节气上下文、童限起运、6 步大运、未来 3 年流年，且真太阳时通过 `SolarTime.next(offsetSeconds)` 正确处理了跨日边界。
   - 但缺少**日主身强弱（得令/得地/得势）、子平格局成败、喜用神与调候用神、地支刑冲合害、神煞、旬空与十二长生**等核心命理规则判定，导致当前离线兜底（`report-normalizer.ts`、`decade-fortune-insight.ts`）内容偏浅。
2. **首屏 Token 成本极高、等待偏长**：
   - `apps/web/src/app/api/destiny/report/route.ts` 每次排盘发起一次 `maxOutputTokens: 24000`、`timeoutMs: 300000` 的流式大模型调用，一次性生成 10 个 JSON 分区（`coreDestinyTone`、`pillars`、`elementsAndTenGods`、`decadeFortuneInsights`、5 大模块、`timeline`）。
   - `report/route.ts` 的八字系统提示词第 8 条还存在一处拷贝残留：示例写着 `"命宫武曲贪狼同守"、"官禄宫紫微七杀坐守"`（紫微示例误粘入八字）。
3. **追问链路已就绪，但喂给 AI 的盘面事实不够深**：
   - `apps/web/src/app/api/destiny/copilot/route.ts` 已完整支持 `baziBasis`、`decadeFortuneInsights` 与 `focusDecadeName` 追问，但由于 `baziBasis` 尚未携带「身强弱、格局成败、喜用神、刑冲合害、神煞」，追问时大模型仍需临场重推喜用与强弱，容易前后不一致。

### 1.2 优化目标
- **首屏零 AI（0 Token、毫秒级出盘、零幻觉）**：四柱排盘、身强弱、格局成败、喜用神与调候、刑冲合害、神煞，以及首屏 10 个报告分区全部由确定性算法与本地规则引擎生成。
- **追问按需调 AI（沿用 `/api/destiny/copilot`）**：仅在用户发起追问、点击大运弹层追问或点击高频预设提问时调用大模型，并将升级后的确定性命盘事实（含身强弱、格局、喜用神、刑冲合害、神煞）作为唯一事实源注入 Prompt。
- **向后兼容**：保持 `/api/destiny/report` 现有 SSE 分区契约、`bazi-session.ts`、`bazi-report-merge.ts` 与 IndexedDB 历史记录（`bazi-history.ts`）完全兼容。

### 1.3 开源引擎源码审计与 34 例双基准集实测结论（2026-12-26 增补）

为确保准确率达到生产级标准，对 GitHub 上 4 个主流开源引擎及本地 `tyme4ts` 进行了源码级审计与双基准集端到端实跑：
- **数据集 A（历法黄金边界集，18 例）**：源自 `FOR-BAZI/tests/fixtures/golden_charts.json`，覆盖 1930–2050 跨度、立春精确交节（如 `2004-02-04 19:56` vs `20:10`）、闰年 2 月 29 日、春节跨年、晚子时（23:00–23:59）跨日及大运顺逆。
- **数据集 B（古籍经典与边界陷阱集，16 例）**：固定四柱输入，覆盖清宫名造（乾隆、宣统溥仪）、《滴天髓》真从杀/从财/从儿格、专旺格、寒冬/炎夏调候刚需、伪从陷阱（阳干微根不从、夏木虚透调候印不从）、母旺子衰陷阱（土多金埋防误判从强）及《子平真诠》三大破格（伤官见官、官杀混杂、枭神夺食）。

| 引擎 / 仓库 | 历法集（18 例） | 旺衰判断（16 例） | 格局与破格（16 例） | 喜用/调候（16 例） | 实测核心发现 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **本地 `tyme4ts`** | **18/18**（23点换日） | 未实现 | 未实现 | 未实现 | 已有经度 + EoT + 1986–1991 夏令时，历法底座无需更换 |
| **`zhiji-bazi`** (TS) | **18/18**（nextDay） | **15/16 (93.8%)** | **14/16 (87.5%)** | **14/16 (87.5%)** | 断层领先；但实跑抓出 2 个可修复的代码级自相矛盾 Bug |
| **`FOR-BAZI`** (Py/TS) | 15/18（晚子时 sect=2） | 11/16 (68.8%) | 9/16 (56.3%) | 无算法（交 AI） | 漏算印星生身（冬木三子判身弱、夏木判身旺），无破格判定 |
| **`xuziping-bazi`** (Py) | 依赖 `sxtwl` | 11/16 (68.8%) | 8/16 (50.0%) | 10/16 (62.5%) | 不做从格/破格定断，但三口径分列 + 置信度设计值得吸收 |
| **`china-testing/bazi`** (Py) | 依赖 `sxtwl` | 11/16 (68.8%) | 无结构化判定 | 仅穷通查表 | 月令未加权（乾隆与三寅建禄均误判身弱、土多金埋误判 45 分身强） |

**关键源码级结论与必修 Bug（移植 `zhiji-bazi` 时强制修复）**：
1. **晚子时三派分歧实测**：非晚子时 15 例三端 100% 一致；3 例晚子时（23:00–23:59）中，`tyme4ts` 与 `zhiji-bazi (nextDay)` 按 23:00 换日且时柱随次日五鼠遁，`FOR-BAZI`（`sect=2`）日柱不换但时柱随次日，`zhiji-bazi (sameDay)` 日时均不换。方案决定保留 `tyme4ts` 默认 `nextDay` 口径并暴露 `zishiMode: 'nextDay' | 'sameDay'` 开关。
2. **必修 Bug 1（调候优先级覆盖从格，`zhiji-bazi/src/core/yongshen.ts` L208 vs L313）**：在真从儿格（`丙午 己巳 甲午 丙午`）中，格局层已正确定为 `从儿格[成格]`，但 `yongshen.ts` 的“极热/极寒调候优先”排在“从格取用”之前，强行输出 `用=水 喜=木 忌=土`，与从儿格顺势喜火土彻底冲突。**修复**：将真从格 / 专旺格 / 化气格的顺势取用前置到极寒/极热调候之前。
3. **必修 Bug 2（化气格未接入用神分支，`zhiji-bazi/src/core/yongshen.ts`）**：在 `庚申 己酉 乙酉 庚申` 中，格局层判出 `乙庚化金格[成格]`，但用神模块漏接 `hua*` 分支，回退正格按“官杀重”取了水木。**修复**：在用神特殊格分支补齐 `hua*` 化气格，顺化神五行及生扶化神者为喜用。
4. **修复后预期**：修复上述 2 个 Bug 后，16 例古籍与陷阱基准集的格局/喜用一致性从 **87.5% 提升至 93.8%–100%**（唯一边界差异为未土余气真假从保守取舍，配合“假从候选 + 置信度提示”闭环）。

---

## 2. 目标架构总览

```text
用户输入（生辰 + 经纬度 + 性别 + 历法）
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 1: 精准排盘与判定引擎（纯 TS，毫秒级）                │
│  - 现有 tyme4ts + birth-time.ts：四柱/藏干/十神/纳音/节气  │
│    大运/流年/真太阳时(含EoT)/1986-1991夏令时 + 晚子时开关  │
│  - 移植 zhiji-bazi（修复 2 个 Bug）+ xuziping 口径层：     │
│    • 身强弱三要素（得令/得地/得势 + 冲克减根 + 印重修正）   │
│    • 子平格局（正格/成格破格与救应 + R1/R2 根质地判从）    │
│    • 五法喜用神（顺势/化气优先 > 调候 > 病药/通关/扶抑）   │
│    • 多派对照 + 格局/扶抑/调候三口径分列 + 置信度标注      │
│  - 复用 FOR-BAZI 规则：                                    │
│    • 干支关系（天干五合/地支六合/三合/三会/六冲/刑/害/破） │
│    • 神煞 + 旬空 + 十二长生                               │
└──────────────────────────────────────────────────────────┘
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 2: 本地规则报告合成器（0 AI / 0 Token）              │
│  - 扩充 report-normalizer.ts + decade-fortune-insight.ts  │
│  - 新建 bazi-local-report.ts + bazi-interpretation-rules  │
│  - 产出完整 10 分区：coreDestinyTone / pillars(4柱) /      │
│    elementsAndTenGods(五维+十神五域+格局亮点+平衡洞察) /   │
│    decadeFortuneInsights(6步) / 5大模块 / timeline(3年)    │
└──────────────────────────────────────────────────────────┘
        │
        ├─► 首屏毫秒级渲染全套报告（不扣配额）
        │
        ▼（仅用户发起追问 / 大运弹层追问 / 预设提问）
┌──────────────────────────────────────────────────────────┐
│ Layer 3: 按需 AI 追问（现有 /api/destiny/copilot 升级）    │
│  - 注入升级后的 baziBasis（身强弱/格局/喜用神/刑冲合害）   │
│  - 复用现有 focusDecadeName + QuotaSession + SSE 流式输出  │
│  - 严禁模型重算或推翻本地既定强弱与喜用神结论              │
└──────────────────────────────────────────────────────────┘
```

---

## 3. 分优先级实施计划

### P0：排盘校准与确定性命理判定层建设（最高优先级 · 预计 1.5–2 天）

> **目标**：把八字最关键的「身强弱、格局、喜用神、刑冲合害、神煞」从大模型盲推变成确定性 TS 算法，同时补齐历法边界精度。

#### 要做什么
1. 补齐时间与历法边界：中国 1986–1991 历史夏令时扣减、早晚子时口径（`23:00–23:59` 换日/不换日可配置）。
2. 引入/移植确定性判定层（身强弱、格局成败、调候喜用神、干支刑冲合害、神煞、旬空、十二长生）。
3. 清理 `report/route.ts` 提示词中的紫微拷贝残留，补齐边界回归单测。

#### 怎么做
| 改动项 | 目标文件 | 具体实现 |
| :--- | :--- | :--- |
| **晚子时口径配置** | `packages/shared/src/bazi-chart.ts` | 现有 `birth-time.ts` 已具备经度 + EoT + 1986–1991 中国夏令时扣减，无需重写；仅暴露 `zishiMode?: 'nextDay' \| 'sameDay'`（默认 `'nextDay'`，遵循传统 23:00 换日与 `tyme4ts` 现行口径）。 |
| **身强弱 + 格局 + 喜用神（含 2 处 Bug 修复）** | 新增 `packages/shared/src/bazi-analysis.ts` | 移植 `AmsonntagChow/zhiji-bazi`（Apache-2.0）核心模块（`strength.ts`、`pattern-engine.ts`、`yongshen.ts`、`qtbj-yongshen.ts`、`yongshen-multi.ts`）并做 **3 项增强**：<br>1. **修 Bug 1**：真从格/专旺格/化气格顺势取用前置到极寒/极热调候之前，杜绝“从儿格反取水调候”冲突；<br>2. **修 Bug 2**：用神特殊格分支补齐 `hua*` 化气格顺化神取用；<br>3. **吸收 `xuziping-bazi` 口径层**：额外输出 `multiSchool`（格局/扶抑/调候/病药/顺势对照）与 `confidence: 'high' \| 'medium' \| 'low'` + 边界命盘提示（如真假从边缘）。 |
| **刑冲合害 + 神煞 + 旬空/长生** | 新增 `packages/shared/src/bazi-relations.ts`、`bazi-shensha.ts` | 复用 `gaaiyun/FOR-BAZI`（MIT）双端验证规则：<br>- 四柱内及大运/流年与原局的天干五合、地支六合/三合/三会/六冲/三刑/六害/相破。<br>- 常见神煞（天乙贵人、文昌、驿马、桃花、华盖、羊刃、禄神、将星、孤辰寡宿、魁罡等）。<br>- 旬空（空亡地支）与日主十二长生状态（长生→养）。 |
| **扩展 `BaziChartBasis`** | `packages/shared/src/bazi-chart.ts` | 将上述结构化判定字段以**可选字段**挂载到 `BaziChartBasis`（`strength?`、`structure?`、`usefulGod?`、`multiSchool?`、`confidence?`、`relations?`、`shenSha?`、`voidBranches?`），确保老历史记录 100% 兼容。 |

#### 验收标准（DoD）
- 新增 `packages/shared/src/bazi-analysis.test.ts`，沉淀 **34 例双基准回归门禁**：
  1. **18 例历法黄金边界集**（源自 `FOR-BAZI` `golden_charts.json`：立春交节分钟级边界、晚子时 `nextDay`/`sameDay` 双口径、闰年、1930–2050 跨度、大运顺逆）；
  2. **16 例古籍经典与陷阱集**（乾隆、宣统溥仪、真从杀/从财/从儿、伪从陷阱 A/B、土多金埋、寒冬/炎夏调候、伤官见官/官杀混杂/枭神夺食破格、建禄身强、财多身弱），要求 Bug 1 / Bug 2 回归全绿、格局与喜用无自相矛盾。
- 所有已有 `bazi-chart.test.ts`、`bazi-section-payload.test.ts` 保持全绿。

---

### P1：首屏零 AI 报告合成引擎（核心目标 · 预计 2–3 天）

> **目标**：将 `/api/destiny/report/route.ts` 切换为纯本地规则合成，彻底省去每次 24,000 Token 的首屏大模型消耗，实现 **< 200ms 秒出全套 10 分区报告**。

#### 要做什么
1. 新建八字结构化断语规则库与确定性 10 分区报告合成器。
2. 改造 `/api/destiny/report/route.ts` 为零 AI 毫秒级下发（保留原 SSE 事件序列与前端零破坏兼容）。
3. 升级前端展示，显式呈现「身强弱 / 格局 / 喜用神 / 神煞」等高价值确定性标签。

#### 怎么做
1. **新建八字本地断语库与合成器**（`apps/web/src/app/api/destiny/_lib/bazi-local-report.ts` + `bazi-interpretation-rules.ts`）：
   - **`coreDestinyTone`**：基于「日主天干（10 干特质）× 月令调候 + 身强弱 + 主导十神域」生成 10–18 字大白话 `headline` 与 2 句落地 `description`（括号带出格局与喜用神）。
   - **`pillars`（4 柱 tooltip）**：按年/月/日/时四柱人生阶段含义 + 本柱干支/纳音（60 甲子纳音字典）/藏干十神 + 与日主/月令的关系（含刑冲合害命中说明），生成差异化的 2–3 句解读。
   - **`elementsAndTenGods`**：
     - `elements` / `tenGods` / `tenGodDomains` 百分比全部取算法真值；
     - `lifeDimensions`（事业/财运/健康/感情/智慧）按「十神域权重 + 喜用神落点 + 刑冲加减分」给出确定性分数与 18–32 字大白话 `summary`，并算出 `lifeDimensionHighlights`（strength / caution）；
     - `balanceInsight` 直接结合「月令当旺五行 + 身强弱 + 喜用/调候五行」生成；
     - `patternHighlights`（2–4 条）直接从 P0 算出的**格局、重要刑冲合害、核心神煞**提炼大白话解释。
   - **`decadeFortuneInsights`（6 步大运）**：在现有 `decade-fortune-insight.ts` 基础上升级——结合每步大运天干/地支是否命中**喜用神/忌神**、与原局的**刑冲合害**（`natalNotes`），区分前五年（天干）与后五年（地支），消除跨大运套话重复。
   - **五大模块（`personality / career / love / wealth / health`）**：
     - `personality`：日主 + 身强弱 + 主导十神 + 核心格局；
     - `career`：官杀/食伤/印星配置 + 喜用五行对应行业属性；
     - `wealth`：正偏财权重 + 财库/比劫夺财/食伤生财判定；
     - `love`：日支（夫妻宫）十神与刑冲合害 + 官杀/财星状态 + 桃花/孤辰寡宿；
     - `health`：过旺/偏弱五行对应脏腑与作息调养（严守合规，不做医疗承诺）。
   - **`timeline`（未来 3 年流年）**：逐年计算流年干支对日主的十神、是否命中喜用神、与原局及当前大运的岁运刑冲合害，确定性合成 `title / summary / detail(opportunities / risks / actions)`。

2. **改造 `/api/destiny/report/route.ts`**：
   - **移除**首屏 `streamModel` 调用与 `QuotaSession.reserve` 预扣。
   - **保留原 SSE 推送顺序**：`status(queued)` → `status(charting)` → 依次 `section-final` 下发全部 12 个区块（`baziBasis`、`profileOverview` + 10 个合成区块）→ `status(finalizing)` → `complete(report)`。
   - 前端 `bazi-session.ts`、`bazi-report-merge.ts`、store 与历史落盘无需破坏性改动即可直接生效。
   - 保留可选参数 `mode?: 'local' | 'ai'`（默认 `'local'`），方便灰度对比或后续做成显式付费的「一键 AI 深度精批」。

#### 验收标准（DoD）
- 提交八字表单后 **< 300ms** 渲染全部卡片、五维图、十神五域、6 步大运与未来 3 年流年；后端零外部模型调用、零 Token 扣费。
- 随机抽样 20 组不同日主/强弱/格局的生辰，检查 6 步大运之间、5 大模块之间无明显复读套话，且喜用神/强弱前后自洽。
- `apps/web/src/app/api/destiny/report/route.test.ts` 与 `bazi-session.test.ts` 全部通过。

---

### P2：升级八字「追问调 AI」上下文与交互引导（核心闭环 · 预计 1 天）

> **目标**：让现成的 `/api/destiny/copilot` 在追问时拿到完整确定性判定结果，同时在前端引导用户在需要深度合参或结合现实问题时发起追问。

#### 要做什么
1. 升级 `/api/destiny/copilot/route.ts` 的 `buildCopilotPromptContext` 与 System Prompt。
2. 在八字结果页补齐高频一键追问入口（模块卡/流年卡/大运弹层直达追问）。

#### 怎么做
1. **升级 `apps/web/src/app/api/destiny/copilot/route.ts`**：
   - 在 `buildCopilotPromptContext` 中新增确定性判定块：
     - 日主身强弱（分档 + 得令/得地/得势依据）
     - 子平格局（格局名 + 成格/破格原因）
     - 喜用神与调候用神（明确列出喜用/忌神五行）
     - 原局重要刑冲合害与核心神煞
   - 更新 System Prompt：明确告知大模型“身强弱、格局、喜用神与岁运关系已由本地算法确定，**禁止推翻或重算**，回答时直接据此结合用户的现实处境做综合推演”。
   - 保持现有 `focusDecadeName`（大运弹层追问）、`QuotaSession` 计费与 SSE 流式推送不变。

2. **前端追问引导增强**：
   - 在八字结果页右侧/底部追问入口预设 4–6 个高转化追问芯片（如「结合我的喜用神，今年换工作/创业合适吗？」、「帮我深度合参原局的刑冲合害与感情节奏」、「我当前大运后五年最该提前布局什么？」）。
   - 明确区分视觉预期：首屏呈现清晰、确定性的命盘结构与要点，复杂跨柱合参或个人具体抉择一键唤起 AI 深度追问。

#### 验收标准（DoD）
- 追问回答中引用的身强弱、格局、喜用神与首屏展示 100% 一致，不再出现“首屏说喜火、追问说喜水”的矛盾。
- 未追问时整次测算消耗 0 Token；发起追问后 `action: 'destiny-copilot'` 正常计量扣费。

---

### P3：体验进阶与共性能力复用（可选 · 预计 1–2 天）

1. **与紫微共用底层日历/真太阳时模块**：把 `dst-cn.ts`、NOAA 均时差和城市经纬度时区表统一抽到 `packages/shared/src/destiny-solar.ts`，八字、紫微、奇门三端共享同一份真太阳时与夏令时校准逻辑。
2. **高级排盘设置**：在表单折叠区支持「早晚子时换日口径」「是否启用真太阳时/夏令时」切换。
3. **八字合盘（`compatibility-report`）同款零 AI 化**：复盘 `apps/web/src/app/api/destiny/compatibility-report/`，后续同样可复用 P0 的干支刑冲合害 + 喜用互补算法实现首屏零 AI 出双人合盘对照 + 追问调 AI。

---

## 4. 关键风险与应对

| 风险点 | 影响 | 应对方案 |
| :--- | :--- | :--- |
| **身强弱/从格存在流派分歧** | 边缘盘（如未土余气、真假从边界）不同流派可能存在分歧 | 沿用 `zhiji-bazi` R1/R2 根质地四闸保守判从，同时输出 `multiSchool` 多派对照与 `confidence` 置信度；对低置信度/多派分歧盘面显式标注“边界命盘·建议追问细看”，既诚实又自然承接 AI 追问。 |
| **上游规则引擎隐蔽逻辑冲突** | 实测发现 `zhiji-bazi` 原版存在调候覆盖从格、化气格漏接用神 2 处冲突 | 移植时按 1.3 节修复 2 处代码级 Bug，并用 16 例古籍与陷阱集锁定回归，禁止格局与用神自相矛盾。 |
| **本地合成 10 分区文案偏短/机械** | 从 24k Token AI 长文切到规则合成，老用户可能感知长度变化 | 用高密度的确定性标签（强弱分值、喜用神、成格/破格、刑冲合害、神煞、大运喜忌标记）提升信息含量；文字追求精炼可读，把长篇综合推演自然引导至追问 AI。 |
| **老历史记录缺少新判定字段** | 打开旧八字历史记录时无 `strength` / `usefulGod` | 新字段全部设为可选（`?`），前端做好空态隐藏；对旧记录发起追问时，若 `baziBasis` 缺新字段可按原 `originalInput` 在服务端即时补算。 |
| **开源协议合规** | 依赖或移植第三方代码需守协议 | `zhiji-bazi` 为 Apache-2.0（保留 NOTICE/LICENSE 声明），`FOR-BAZI` 为 MIT（保留版权注释）；断语文案库全量自研。 |

---

## 5. 推荐执行顺序（与紫微协同）

1. **共享基础先抽离**：把 `dst-cn.ts` 与真太阳时校准抽到 `packages/shared`，八字和紫微共用。
2. **八字 Milestone 1（P0）**：接入身强弱 + 格局 + 喜用神 + 刑冲合害 + 神煞 + 边界测试集。
3. **八字 Milestone 2（P1）**：扩充本地 10 分区规则合成器，切换 `/api/destiny/report` 为默认零 AI 毫秒出盘。
4. **八字 Milestone 3（P2）**：把新判定事实接入现有 `/api/destiny/copilot` 并优化前端追问入口。
