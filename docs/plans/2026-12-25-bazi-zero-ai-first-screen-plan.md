# 八字测算「首屏零 AI + 追问调 AI」优化实施方案

- **日期**：2026-12-25
- **范围**：`packages/shared`、`apps/web/src/app/api/destiny/report/`、`apps/web/src/app/api/destiny/_lib/`、`apps/web/src/app/api/destiny/copilot/`、`apps/web/src/lib/destiny/`、`apps/web/src/app/destiny/`
- **参考开源项目**：
  - [`AmsonntagChow/zhiji-bazi`](https://github.com/AmsonntagChow/zhiji-bazi)（TypeScript · Apache-2.0：身强弱三要素、格局成败、调候与喜用神）
  - [`gaaiyun/FOR-BAZI`](https://github.com/gaaiyun/FOR-BAZI)（TypeScript / Python · MIT：神煞、刑冲合害、18 个边界命例对拍、古籍结构化语料）
  - [`mingjing-me/bazi-engine`](https://github.com/mingjing-me/bazi-engine)（TypeScript：旬空、十二长生等事实层字段规范）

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

---

## 2. 目标架构总览

```text
用户输入（生辰 + 经纬度 + 性别 + 历法）
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 1: 精准排盘与判定引擎（纯 TS，毫秒级）                │
│  - 现有 tyme4ts 底座：四柱/藏干/十神/纳音/节气/大运/流年   │
│  - 补齐校准：中国 1986–1991 历史夏令时 + 早晚子时口径配置  │
│  - 引入/移植判定层（zhiji-bazi + FOR-BAZI 规则）：        │
│    • 身强弱三要素（得令/得地/得势 + 强弱分档与分值）       │
│    • 子平格局判定（正格/特格 + 成格/破格依据）             │
│    • 喜用神与调候用神（扶抑用神 + 寒暖燥湿调候）           │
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
| **夏令时 & 早晚子时** | `packages/shared/src/bazi-chart.ts`（复用紫微方案的 `dst-cn.ts`） | 1. 对 1986–1991 年中国大陆出生时间自动识别并扣减夏令时 1 小时，写入 `correction.summary`。<br>2. 暴露 `lateZishiSect`（默认遵循 `tyme4ts` 现行口径，支持 `next-day` / `current-day` 切换）。 |
| **身强弱 + 格局 + 喜用神** | 新增 `packages/shared/src/bazi-analysis.ts`（或直接接入 `zhiji-bazi` 适配层） | 参考/接入 `AmsonntagChow/zhiji-bazi`（Apache-2.0）：<br>- `dayMasterStrength`：`{ level: 'very_weak' \| 'weak' \| 'balanced' \| 'strong' \| 'very_strong', score, deLing, deDi, deShi, summary }`<br>- `structure`：`{ name, category, status: 'formed' \| 'broken' \| 'mixed', reasons[] }`（同时注意复核其 README 提及的从格误判边界，保守收敛从格阈值）<br>- `usefulGod`：`{ favorableElements[], unfavorableElements[], tiaoHouElement?, rationale }` |
| **刑冲合害 + 神煞 + 旬空/长生** | 新增 `packages/shared/src/bazi-relations.ts`、`bazi-shensha.ts` | 参考 `gaaiyun/FOR-BAZI`（MIT）规则：<br>- 四柱内及大运/流年与原局的天干五合、地支六合/三合/三会/六冲/三刑/六害/相破。<br>- 常见神煞（天乙贵人、文昌、驿马、桃花、华盖、羊刃、禄神、将星、孤辰寡宿、魁罡等）。<br>- 旬空（空亡地支）与日主十二长生状态（长生→养）。 |
| **扩展 `BaziChartBasis`** | `packages/shared/src/bazi-chart.ts` | 将上述结构化判定字段以**可选字段**挂载到 `BaziChartBasis`（`strength?`、`structure?`、`usefulGod?`、`relations?`、`shenSha?`、`voidBranches?`），确保老历史记录 100% 兼容。 |

#### 验收标准（DoD）
- 新增 `packages/shared/src/bazi-analysis.test.ts`，参考 `FOR-BAZI` 引入至少 15–18 组边界命例（立春交节前后、晚子时跨日、闰月、夏令时、典型旺衰/正格/调候命例）验证确定性输出稳定一致。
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
| **身强弱/从格存在流派分歧** | 不同命理软件对边缘盘强弱或从格判定可能不一致 | 采用保守的从格判定阈值（避免把普通偏弱盘误判为从格）；在 UI 与追问上下文中标注“参考子平旺衰+调候口径”，不作绝对化断言。 |
| **本地合成 10 分区文案偏短/机械** | 从 24k Token AI 长文切到规则合成，老用户可能感知长度变化 | 用高密度的确定性标签（强弱分值、喜用神、成格/破格、刑冲合害、神煞、大运喜忌标记）提升信息含量；文字追求精炼可读，把长篇综合推演自然引导至追问 AI。 |
| **老历史记录缺少新判定字段** | 打开旧八字历史记录时无 `strength` / `usefulGod` | 新字段全部设为可选（`?`），前端做好空态隐藏；对旧记录发起追问时，若 `baziBasis` 缺新字段可按原 `originalInput` 在服务端即时补算。 |
| **开源协议合规** | 依赖或移植第三方代码需守协议 | `zhiji-bazi` 为 Apache-2.0（保留 NOTICE/LICENSE 声明），`FOR-BAZI` 为 MIT（保留版权注释）；断语文案库全量自研。 |

---

## 5. 推荐执行顺序（与紫微协同）

1. **共享基础先抽离**：把 `dst-cn.ts` 与真太阳时校准抽到 `packages/shared`，八字和紫微共用。
2. **八字 Milestone 1（P0）**：接入身强弱 + 格局 + 喜用神 + 刑冲合害 + 神煞 + 边界测试集。
3. **八字 Milestone 2（P1）**：扩充本地 10 分区规则合成器，切换 `/api/destiny/report` 为默认零 AI 毫秒出盘。
4. **八字 Milestone 3（P2）**：把新判定事实接入现有 `/api/destiny/copilot` 并优化前端追问入口。
