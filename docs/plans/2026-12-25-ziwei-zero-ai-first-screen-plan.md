# 紫微斗数「首屏零 AI + 追问调 AI」优化实施方案

> **注意（2026-12-26）**：本方案经需求对齐后部分结论已变更，实现时以下列决策记录为准：
> [ADR-0090](../adr/0090-destiny-model-converges-to-deepseek-flash.md)（模型只用 DeepSeek Flash）、
> [ADR-0091](../adr/0091-ziwei-zero-ai-first-screen-and-follow-up.md)（首屏零 AI、不兼容旧档案、格局呈现、事实修正）、
> [ADR-0092](../adr/0092-shared-birthplace-time-and-chart-convention.md)（公用出生地与时间工具、夏令时、排盘口径）。
> P3 不在本次范围。

- **日期**：2026-12-25
- **范围**：`packages/shared`、`apps/web/src/app/api/destiny/`、`apps/web/src/app/destiny/`、`apps/web/src/lib/destiny/`
- **参考源码**：[`Renhuai123/ziwei-doushu`](https://github.com/Renhuai123/ziwei-doushu)（MIT License，底层同样为 Next.js + TypeScript + `iztro@2.5.8`）

---

## 1. 背景与核心目标

### 1.1 现状痛点
1. **首屏成本高、等待久**：当前 `/api/destiny/ziwei-report` 每次排盘需并行发起 3 路大模型调用（`quick` + `full:a` + `full:b`），耗时 30–60 秒，且消耗大量 Token 配额（含 reasoning token）。
2. **排盘与前端存在 4 处精度 Bug**：
   - `ziwei-palace-grid.tsx` 的 `isCurrentYearPalace` 用 `currentYear % 12` 映射地支，导致流年宫位整整错位 4 宫（2026 丙午年被算成戌）。
   - `ziwei-palace-grid.tsx` 的 `getCurrentAge` 用 `currentYear - birthYear`（周岁），而紫微大限采用中国虚岁（春节前出生按农历生年差），大限交界年错位。
   - `ziwei-chart.ts` 真太阳时跨日边界只回绕了时分（`±1440`），未同步增减 `year/month/day`，偏西地区或子时附近出生会整盘错位。
   - `ziwei-chart.ts` 的 `buildPersonalizedGlossary` 用地支 `chart.bodyPalaceBranch` 去查以宫名为 key 的 `palaceMap`，导致身宫词汇恒判为空宫。
3. **AI 上下文信息不足**：`buildZiweiPromptContext` 仅提供裸宫位星曜与生年四化，缺少古籍格局判定、空宫借星展开、当前大限与未来 3 年精确流年宫位/四化，AI 写流年和格局时存在盲推与幻觉风险。
4. **紫微追问链路尚未打通**：`/api/destiny/copilot/route.ts` 目前的 `buildCopilotMessages` / `buildCopilotPromptContext` 仅针对八字（`baziBasis` / `pillars` / `tenGods`），尚未支持紫微结构化盘面追问。

### 1.2 优化目标
- **首屏零 AI（0 Token、毫秒级出盘、零幻觉）**：排盘、亮度校准、83 条古籍格局识别、大限/流年四化与首屏全部解读（五大模块、十二宫总论、未来 3 年流年、六亲总览）全部由确定性算法与本地规则引擎完成。
- **追问按需调 AI（高精度、低成本）**：仅在用户点击预设追问、宫位追问或自由提问时调用大模型，并将升级后的高精度结构化盘面（含格局/破格、空宫借星、当前大限、流年四化）作为唯一事实源喂给 AI。
- **向后兼容**：保持 `ziwei-session.ts`、SSE 契约与 IndexedDB 历史记录结构兼容，老历史记录可正常回放。

---

## 2. 目标架构总览

```text
用户输入（生辰 + 经纬度 + 性别）
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 1: 精准排盘与校准内核（纯 TS，毫秒级）                │
│  - 真太阳时（NOAA 均时差 + 跨日增减日期 + 中国历史夏令时）  │
│  - iztro@2.5.8 + 《全书》亮度校准 + 闰月/晚子时策略        │
│  - 截空/副截对调 + 年支大耗 + 副旬 + 博士/将前/岁前十二神   │
│  - 空宫借对宫星曜结构化 + 虚岁当前大限 + 未来3年精确流年    │
└──────────────────────────────────────────────────────────┘
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 2: 格局引擎 + 本地规则断语合成器（0 AI / 0 Token）   │
│  - 83 条古籍格局识别（正格/定富/定贵/定贫/定杂 + 破格警示） │
│  - 14 主星×12 宫断语库 + 常见双星组合 + 亮度/四化/煞星修饰 │
│  - 产出完整：overviewModules / palaceAnalysis(12宫) /     │
│             timeline(未来3年) / relations / patterns      │
└──────────────────────────────────────────────────────────┘
        │
        ├─► 首屏立即渲染完整星盘与报告（不扣配额）
        │
        ▼（仅用户触发追问 / 点击专题精批）
┌──────────────────────────────────────────────────────────┐
│ Layer 3: 按需 AI 追问（/api/destiny/copilot 紫微分支）     │
│  - 注入高精度结构化盘面 + 格局/破格 + 当前大限/流年四化    │
│  - 支持 focusPalace（追问某宫）/ focusYear（追问某流年）   │
│  - 复用 QuotaSession 计费 + 流式 SSE 输出                 │
└──────────────────────────────────────────────────────────┘
```

---

## 3. 分优先级实施计划

### P0：修复现存 Bug 与排盘内核升级（最高优先级 · 预计 1–2 天）

> **目标**：先根治排盘准确性问题，为后续格局引擎与 AI 追问提供可信底座；不破坏现有 UI 与接口契约。

#### 要做什么
1. 修复本地 4 处现存 Bug。
2. 移植 `Renhuai123/ziwei-doushu` 的核心排盘校准与真太阳时模块。
3. 补齐单元测试与金标准盘回归测试。

#### 怎么做
| 改动项 | 目标文件 | 具体实现 |
| :--- | :--- | :--- |
| **修流年地支 Bug** | `apps/web/src/app/destiny/_components/ziwei-palace-grid.tsx` | `isCurrentYearPalace` 改用 `((currentYear - 4) % 12 + 12) % 12` 对应 `['子','丑',...,'亥']`，优先消费服务端下发的精确农历流年地支。 |
| **修虚岁大限 Bug** | `ziwei-palace-grid.tsx`、`ziwei-chart.ts` | 服务端排盘直接计算中国虚岁 `nominalAge`（农历流年 - 农历生年 + 1，优先取 `astrolabe.horoscope().age.nominalAge`）并写入 `ZiweiChartData.currentAge`，前端不再用 `currentYear - birthYear`。 |
| **修身宫 Glossary Bug** | `apps/web/src/app/api/destiny/_lib/ziwei-chart.ts` | `buildPersonalizedGlossary` 中查找身宫改为 `chart.palaces.find((p) => p.isBodyPalace)`，不再用 `bodyPalaceBranch` 查 `palaceMap`。 |
| **升级真太阳时与夏令时** | 新增 `apps/web/src/app/api/destiny/_lib/ziwei/true-solar-time.ts`、`dst-cn.ts` | 移植 `Renhuai123/ziwei-doushu/lib/ziwei/true-solar-time.ts` 与 `dst-cn.ts`：包含 NOAA 均时差、经度修正、**跨日时同步增减公历日期**、中国 1986–1991 历史夏令时扣减、晚子时换日（默认 `next-day`）。 |
| **升级排盘校准层** | 新增 `apps/web/src/app/api/destiny/_lib/ziwei/school-data.ts`、`shier-shen.ts`，改造 `ziwei-chart.ts` | 1. 接入《紫微斗数全书》亮度校准表（修复 `iztro` 24 处亮度差异，含铃星、太阴等）。<br>2. 支持闰月策略（默认 `split` 月中分界，兼容闰月 30 日落 29 天月的边界）。<br>3. 补齐截空/副截阴干对调、年支大耗、副旬及博士/将前/岁前十二神。<br>4. 为每个空宫写入结构化字段：`isEmpty`、`oppositeBranch`、`borrowedFromName`、`borrowedStars`。 |
| **扩展共享类型** | `packages/shared/src/destiny-report.ts` | 向 `ZiweiChartData`、`ZiweiChartPalace` 追加可选字段（`currentAge`、`lunarYear`、`isEmpty`、`borrowedStars`、`shierShen` 等），保持全量向后兼容。 |

#### 验收标准（DoD）
- 2026 年排盘流年标在「午」宫；大限按虚岁精准命中；新疆/拉萨及 23:00–00:59 边界出生跨日日期正确。
- 新增 `ziwei-chart.test.ts` 覆盖：跨日真太阳时、1986–1991 夏令时、闰月边界、全书亮度核对、身宫 glossary 非空。

---

### P1：格局引擎 + 首屏零 AI 报告合成引擎（核心目标 · 预计 2–3 天）

> **目标**：首屏排盘与初始报告完全脱离大模型，实现 **0 Token、毫秒级完整出盘**，同时用 83 条古籍格局 + 精确运限数据大幅提升专业度。

#### 要做什么
1. 移植 83 条古籍格局引擎与多层运限四化引擎。
2. 构建本地结构化断语库与规则合成器（替代首屏 3 路 AI 生成）。
3. 改造 `/api/destiny/ziwei-report/route.ts` 与前端格局展示。

#### 怎么做
1. **移植格局与运限引擎**（新建 `apps/web/src/app/api/destiny/_lib/ziwei/` 目录）：
   - 移植 `patterns.ts` + `patterns-ding{gui,fu,pin,za}.ts`（共 83 条格局），适配本地 `ZiweiChartData` 结构，输出 `ZiweiPattern[]`：
     ```ts
     export type ZiweiPattern = {
       name: string;
       level: 'excellent' | 'good' | 'neutral' | 'caution';
       description: string;
       palaces: string[];
       conditions?: {
         required: string[];
         bonus?: string[];
         breaking?: string[];
       };
       source?: string; // 古籍出处
     };
     ```
   - 移植 `sihua.ts` 与 `yunxian-context.ts`，计算：
     - 当前大限（大限宫位、起止虚岁、大限宫干四化）。
     - 未来 3 年流年（每年流年命宫、小限宫位、流年天干四化及落宫）。
     - 宫干自化与来因宫追溯（供详情和追问使用）。

2. **新建本地规则断语合成引擎**（不依赖原仓库未开源的 `STAR_DB`，保持本地「小白友好、克制不迷信」文案风格）：
   - `ziwei-star-rules.ts`（静态数据字典，纯 TS）：
     - **14 主星 × 12 宫**核心断语（每条含 `summary`、`advantage`、`suggestion`）。
     - **核心双主星组合表**（如紫府、紫杀、机月、机梁、日月、武贪、武杀、廉杀、廉贪、同阴、同梁、巨日、巨机等，避免双星机械拼接）。
     - **亮度修饰器**（庙旺增强正面、平利稳健、陷不提示风险与调适）、**六吉/六煞修饰器**、**四化落宫增强器**（复用并扩充现有 `SIHUA_*_EFFECT`）。
   - `ziwei-local-report.ts`（确定性报告合成器）：
     - `buildLocalOverviewModules(chart, patterns)` → 合成 `personality`（命宫+身宫+核心格局）、`career`（官禄+三方财迁）、`wealth`（财帛+田宅财库）、`love`（夫妻+福德）、`health`（疾厄+体质倾向）。
     - `buildLocalPalaceAnalyses(chart, patterns)` → 合成全部 12 宫解读（主星/双星断语 + 空宫借对宫说明 + 亮度/四化/辅煞修正 + 三方四正联动 + 2–3 条行动建议）。
     - `buildLocalTimeline(chart, annualFortunes)` → 基于未来 3 年**真实流年宫位 + 流年四化落宫 + 所属大限**合成 `year / title / summary / detail(opportunities/risks/actions)`。
     - `buildLocalRelations(chart)` → 综合父母、兄弟、夫妻、子女、仆役五宫主星与四化合成六亲总览。

3. **改造 `/api/destiny/ziwei-report/route.ts`**：
   - **彻底移除** `generateQuickSections`、`generateFullSections`、`generatePalaceGroup` 的 3 路大模型调用与 `QuotaSession` 预扣。
   - **保留现有 SSE 事件契约**（`status` → `section-final(chartData)` → `section-final(profileOverview)` → `section-final(overviewModules / timeline / relations / palaceAnalysis / love / health)` → `complete`），毫秒级依次下发，使前端 `ziwei-session.ts`、store、历史记录落盘**零改动即可无缝运行**。
   - （可选）请求体保留 `mode?: 'local' | 'ai'` 扩展位，默认 `'local'`（零 AI）。

4. **前端格局展示升级**（`ziwei-palace-grid.tsx`、`ziwei-workspace.tsx`）：
   - 用服务端返回的 `chartData.patterns` 替换前端写死的 9 条 `STAR_PATTERNS`。
   - 在右侧「命理总论」顶部新增「命盘格局」折叠块，展示命中的格局等级标签、成立条件、加分项、破格警示与古籍出处。

#### 验收标准（DoD）
- 提交排盘表单后 **< 300ms** 展示完整星盘、五大模块、十二宫解读、未来 3 年流年与六亲总览，后端零外部 LLM 请求、零配额扣减。
- 任意随机 20 组生辰测试：12 宫解读完整无空值、空宫明确标注借对宫主星、未来 3 年流年宫位与流年四化 100% 准确。
- 现有 `route.test.ts` 与 `destiny-workspace-store.ziwei.test.ts` 全部通过并补充本地合成测试。

---

### P2：打通紫微「追问调 AI」闭环（核心闭环 · 预计 1.5–2 天）

> **目标**：把大模型预算集中用在用户真正关心的追问场景上，让 AI 带着升级后的精确结构化盘面做深度综合推演。

#### 要做什么
1. 后端扩展 `/api/destiny/copilot/route.ts`，新增紫微专属上下文构建与 System Prompt。
2. 前端在紫微结果页集成追问交互入口（右侧 Tab / 宫位一键追问 / 高频预设问题）。

#### 怎么做
1. **后端接口升级**（`apps/web/src/app/api/destiny/copilot/route.ts`）：
   - 在 `RequestSchema` 中补充紫微可选字段：
     ```ts
     discipline: z.enum(['bazi', 'ziwei']).default('bazi'),
     ziweiChart: z.any().optional(),       // 完整 ZiweiChartData（含 patterns、annualFortunes、currentDecade）
     focusPalace: z.string().optional(),   // 用户点「追问此宫」时传入，如「官禄」「夫妻」
     focusYear: z.number().int().optional(), // 用户追问指定流年时传入
     ```
   - 新增 `buildZiweiCopilotMessages(report, ziweiChart, question, focusPalace, focusYear)`：
     - **System Prompt（紫微专用）**：声明“盘面、格局、四化与流年均已由本地精确算法算定，严禁修改星曜位置或编造格局；回答须优先引用命宫三方四正、命中格局及破格条件、当前大限与对应流年四化，结合用户具体问题给出可执行建议，避免绝对化与迷信措辞”。
     - **上下文裁剪器**：始终注入核心命盘（12 宫简表 + 生年四化 + 命中格局/破格 + 当前大限）；若指定 `focusPalace`，展开该宫及三方四正/对宫借星/宫干自化；若问题命中流年/今年/明年关键词或指定 `focusYear`，展开对应流年宫位与流年四化，控制 Prompt Token 在合理区间。
   - **计费与流式复用**：直接复用现有 `QuotaSession.reserve` + `createQuotaStream` + SSE `text-delta` 推送，无需重写计费与限流逻辑。

2. **前端追问交互**（`apps/web/src/app/destiny/_components/ziwei-workspace.tsx` + 新建 `ziwei-copilot-panel.tsx`）：
   - 在右侧 `RightPanel` 增加第 5 个 Tab **「AI 追问」**（或做成常驻底部快捷提问栏 + 抽屉），内置 5–6 个高价值一键追问芯片：
     - 「综合我的核心格局，深度解读事业与财运方向」
     - 「结合夫妻宫与三方四正，分析感情婚姻走势」
     - 「我现在所在的大限有哪些关键机会与避坑点？」
     - 「2026 流年四化对我影响最大的领域是什么？」
   - 在「命理总论」当前宫位卡和「大运流年」卡片右上角增加轻量入口：**「AI 深度追问此宫」/「追问此流年」**，点击后自动切换到追问面板并携带 `focusPalace` / `focusYear` 发起流式回答。
   - 追问对话支持多轮上下文（可选随 `ziwei-history` 持久化或会话内保留），并复用工作区顶部已有的 `DestinyModelSwitcher`（豆包 / DeepSeek）。

#### 验收标准（DoD）
- 用户点击预设追问或输入自定义问题时，流式返回紫微专业解答，内容准确引用命盘主星、命中格局、当前大限与流年四化，不出现八字术语串台。
- 计费日志 `action: 'destiny-copilot'` 正常扣费/失败释放，未追问时整次排盘会话消耗为 0 Token。

---

### P3：星盘运限交互与高级扩展（体验进阶 · 可选 · 预计 2–3 天）

> **目标**：在 P0–P2 跑通并验证留存与转化后，按需迭代产品差异化能力。

1. **动态运限时间轴**（参考原仓库 `components/TimeNav.tsx`）：
   - 在 `ZiweiPalaceGrid` 上方增加 `本命 / 大限 / 流年 / 小限 / 流月` 切换条。
   - 切换运限时，十二宫动态高亮对应运限命宫，并在星曜旁叠加显示**本命（朱红）+ 大限（鎏金）+ 流年（紫微紫）**多层四化印章。
2. **高级排盘设置抽屉**：
   - 在输入表单折叠区开放：闰月归属（月中分界 / 归本月 / 归下月）、晚子时换日（次日 / 当日）、亮度流派（全书默认 / 中州 / 现代修订）。
3. **紫微双人合盘**：
   - 复用 `Renhuai123/ziwei-doushu/lib/ziwei/heming-knowledge.ts`，与本地已有的八字合盘形成对称能力（首屏零 AI 出双盘对照 + 追问调 AI）。
4. **可选「一键 AI 深度精批」按钮**：
   - 如重度用户仍希望生成一整篇连贯的长文报告，可在结果页保留一个显式付费/耗额按钮按需触发，而非默认强制消耗。

---

## 4. 关键风险与应对

| 风险点 | 影响 | 应对方案 |
| :--- | :--- | :--- |
| **本地断语库“模板感”偏重** | 首屏长文本流畅度略逊于大模型 | 做好 3 层拼装去重（双星优先于单星、亮度与四化融入句式而非生硬罗列），并用清晰的卡片结构呈现事实 + 格局 + 建议；复杂跨宫合参引导点击「AI 追问」。 |
| **`astro.config()` 全局副作用** | 服务端并发切换流派亮度表可能互相污染 | 采用原仓库最新方案：**不依赖 `astro.config` 动态改亮度**，在排盘装配层按纯函数 `schoolStarBrightness(starName, branch, school)` 查表，天然并发安全。 |
| **老历史记录字段缺失** | 历史列表打开旧紫微记录时无 `patterns` / `currentAge` | 所有新增字段均为可选（`?`），前端渲染层做好空值兜底；旧记录点击追问时允许服务端根据 `chartData` 临时补算格局。 |
| **开源协议合规** | 法律与版权风险 | 仅移植 `Renhuai123/ziwei-doushu` 的 **MIT** 源码（在移植文件头部保留 MIT 版权注释），不引入其单独许可的 38GB 数据集，断语库全量原创编写。 |

---

## 5. 推荐执行顺序

1. **Milestone 1（P0）**：修 4 个 Bug + 移植真太阳时/夏令时/全书亮度/十二神 + 单测过关。
2. **Milestone 2（P1）**：移植 83 条格局 + 运限四化 + 编写本地断语合成器 + 切换 `ziwei-report` 为零 AI 秒出 + 前端格局展示。
3. **Milestone 3（P2）**：扩展 `/api/destiny/copilot` 紫微分支 + 前端「AI 追问」面板与一键追问入口 + 端到端验证。
4. **Milestone 4（P3，按需）**：运限时间轴多层四化叠层 & 高级排盘设置。
