# 奇门遁甲「首屏零 AI + 追问调 AI」优化实施方案

- **日期**：2026-12-25（**2026-12-27 经 grill-with-docs 逐项问答与 advisor 终审定稿**）
- **状态**：已定稿，正式决策以 **[ADR-0094](../adr/0094-qimen-zero-ai-first-screen-and-pure-ts-core.md)** 为准；实施按 QA Schema 7 慢车道流程从 `/to-spec` 拆解执行。
- **范围**：`packages/shared/src/birthplace/birth-time.ts`（只复用不改接口）、`packages/shared/src/qimen/`、`packages/shared/src/qimen-types.ts`、`qimen-schema.ts`、`qimen-chart.ts`、`qimen-analysis.ts`、`qimen-prompts.ts`、`apps/web/src/app/api/destiny/qimen/`、`apps/web/src/app/api/destiny/copilot/`、`apps/web/src/app/api/destiny/_lib/qimen/`（新增）、`apps/web/src/lib/destiny/`、`apps/web/src/stores/history-store.ts`、`apps/web/src/components/destiny/`、`apps/web/src/app/destiny/`、`apps/worker`、`packages/redis`、`packages/queue`。
- **技术选型（方案 C）**：**`tyme4ts@1.4.6` 历法底座 + 自研纯 TS 时家转盘核心 + 清洗后复用 MIT 开源静态字典（只取两份 JSON 的结构化条件与专名）+ 项目自写白话断语库**
  - 历法底座：复用仓库已安装的 `tyme4ts@1.4.6`（MIT），与八字同源；移除 `qimen-dunjia@2.1.0` 与 `// @ts-nocheck`，**保留 `lunar-javascript`**（`lunar-calendar.ts` 农历转换仍在使用）。
  - 静态字典：仅复制 `perfhelf/bigfishmarquis-qimen`（MIT）的 `shi_gan_ke_ying.json`（81 组十干克应专名与分类，正文全部白话重写）与 `yun_chou.json`（三诈五假九遁 17 条结构化条件与提炼短说明）至 `packages/shared/src/qimen/data/`，附 `LICENSE-bigfishmarquis.txt`。**不复制** `ge_ju_duan_yu.json`、`zhi_fu_ke_ying.json`、`ba_shen.json`，绝不移植其排盘内核源码。

> **为何自研而非整库移植开源库（2026-12-27 实测结论）**
>
> 沙箱对 6 套引擎运行 28 例对抗性边界样本 × 10 项数学不变量，无一套开源库达 28/28：
> - **`perfhelf/bigfishmarquis-qimen`（6/28）**：`rijia.ts` 硬导入未声明依赖 `lunar-typescript`；无内置历法；茅山/置闰分支只改元数据不重排九宫；置闰误判超神提前跳节气；23 点二次 +1；`skyStem`/`earthStem` 字段反转；混用五行墓与十二长生墓。
> - **`kentang2017/kinqimen`（0/28，无开源许可证）**：阴遁宫序硬编码错误；月末晚子时崩溃。
> - **`qfdk/qimen`（25/28）**、**`ChesterRa/mingpan`（24/28）**、**`MrJelly/QiMenDunJia`（24/28）**：分别存在丢交节时分、茅山截断叠加 UTC 偏移与节气表失配、缺置闰/暗干/寄干/刑墓迫等硬伤。
> - 沙箱纯 TS 原型（约 823 行有效代码、0 `any`、0 `@ts-nocheck`）验证了自研路线可行，原型与样本数据保存在仓库外的 `~/.gemini/antigravity/brain/790ea794-3a42-42ad-95be-1c3ad0be53ec/scratch/qimen-eval/`，**P0 第一步必须先拷入仓库保管**。注意：原型的「28/28 参照一致」是同口径规则脚本核对结果（回归基线），不是外部权威软件真值验证；且下文对置闰日界等做了修正，参照期望值须按新口径重算。

---

## 1. 现状问题与定稿口径

### 1.1 现网实锤问题
1. **排盘缺陷**：`qimen-chart.ts`（`// @ts-nocheck`）用 `qimen-dunjia@2.1.0`：拿真太阳时比节气时刻（北京时间）、`Solar.fromYmdHms(..., correctedHour, 0, 0)` 丢分钟、拆补法写成了 `floor(daysSinceJieQi / 5)` 按 5 天粗切（2000 立春后 5 分钟应阳遁 2 局却给 8 局，28 例中 27 例错）；繁体孤虚方向与简体匹配导致 15/28 样本 `isVoid` 全 `false`；缺地八神、暗干、寄干、入墓、击刑、门迫；`score: 75` 写死；未按 `question.category` 取用神；`chartMethod: 'daily'` 是选后仍按时家排盘的假选项；前端 `getDayStemIndex` 未在 23:00 换日。
2. **首屏链路过重**：`start/route.ts` 强校验 `apps-worker` 心跳、要求 `billingRequestId`、写 Redis `QimenAnalysisStore`、入队 `qimenBaseQueue`/`qimenSectionQueue` 由 Worker 跑 3 路大模型，前端 1500ms 轮询 `status`/`sections`，等待 30–60 秒且消耗配额。
3. **无奇门追问分支**：`/api/destiny/copilot/route.ts` 目前只有紫微与八字（其余全部落入 `handleBaziCopilot`）。

### 1.2 已拍板的口径清单（全部以 ADR-0094 为最终契约）

| # | 决策项 | 定稿口径 |
| :---: | :--- | :--- |
| 1 | **首屏与追问分工** | 首屏本地确定性生成，同步一次返回 JSON，0 AI、0 Token、不扣配额、不依赖 Worker/Redis；追问走 `/api/destiny/copilot` 奇门分支，服务端重算盘面作唯一事实源，沿用 `QuotaSession` 计费 + SSE 流式，带最近 10 轮（≤20 条）对话，不入档案。 |
| 2 | **双时钟基准** | 直接复用 `resolveBirthTime`（已有 `standard` 字段，**不新增 `standardTime`**）：`standard`（扣夏令时、未做真太阳时的北京时间）判节气交节（精确到秒）、茅山小时差、年月柱；真太阳时定日柱时柱，真太阳时 23:00 子初换日，无早晚子时开关。拆补符头与置闰 15 日周期日界均跟真太阳时日干支走。 |
| 3 | **起局法** | 默认拆补 `chaibu`；折叠「高级排盘口径」开放置闰 `zhirun`（15 日符头状态机，芒种/大雪超神 ≥9 天置闰）、茅山 `maoshan`（每元 60 时辰 = 120h，`<120h` 上元、`<240h` 中元、否则下元）。`chartMethod`（含 `daily`）下线，改 `juMethod`。 |
| 4 | **天禽寄宫与寄干** | 恒寄坤二宫随天芮双干（`jiGanStem` = 原始中五宫地盘干），无寄宫开关；寄干克应按「寄干作天盘干 + 该宫地盘干」查 81 表。 |
| 5 | **值使飞步与暗干** | 值使从**旬首遁仪原始所在宫（含 5 宫）**起，按时干支旬内序号 `step`（0–9）按九宫数阳顺阴逆飞步，仅最终落 5 寄坤二（不是一律从 5 起数，也不是过 5 即寄再步进）。暗干用值使飞布法（伏干特判入中五），八神统一「螣蛇」。 |
| 6 | **墓、刑、迫与空亡** | 唯一十二长生入墓（乙丙戊乾6、丁己庚艮8、辛壬巽4、癸坤2），**只判天盘干不判地盘干**；击刑只判天盘干；门迫 = 门克宫；拆分 `isVoid`（时空）与 `isDayVoid`（日空），九宫格标时空「空」，顶卡与单宫详情并列时空+日空。天干组合别名带「入墓」字样的不触发墓徽章。 |
| 7 | **主客与唯一主用神宫** | 主客落宫取**天盘干**所在宫（甲取旬首遁仪，落中五寄坤二），日干为求测人（主）、时干为所问之事（客）。主用神宫：事业开门、求财生门、感情**六合宫**（不分男女）、健康天芮星所在宫、学业景门、决策/其他以时干宫为主用神宫对照日干宫。 |
| 8 | **三档态势（替代假分数）** | 取消 `score` 与进度条分数卡，改 `stance`：`favorable` 偏顺 / `neutral` 中性（中性区间放宽）/ `cautious` 偏阻 + **固定 3 条真实命中的硬依据** + 轻提示「按盘面要素综合定调，供决策参考」。计分只用可见硬要素（主用神宫克应吉凶、门吉凶与吉格、空/刑/墓/迫、主客生克），**不引入旺相休囚死表**，不设外部准确率指标。 |
| 9 | **格局与十干克应** | 81 组十干克应保留专名、正文白话重写；`type` 的「大凶」展示层映射为「需留意」。`patterns` 只判白名单 **A 组 13 项**（星/门伏吟、星/门反吟、五不遇时、奇仪相合四组、三奇升殿、三奇得使、玉女守门、三奇受制、六仪击刑、三奇入墓、门迫）+ **B 组三诈五假九遁 17 项**（按 `yun_chou` 结构化条件判），其余原字典 56 条里的冲突/五行墓/自然语言错误项**显式剔除**，不做全量双向覆盖。 |
| 10 | **表单与追问交互** | 必填城市库经纬度（`longitude: z.number()`，`timezone` 走 `isChinaTimeZone`）；下线 `chartMethod`、`outputStyle`、`focus`，保留 `outputLength`（`brief` 2 窗口 / `detailed` 4 窗口与详略展开）。独立新建 `QimenFollowUpDrawer` + `QimenAskChip`（不改八字追问组件）；主 CTA 打开抽屉**预填问题描述待确认发送**（不自动扣费），高频芯片点击即发，单宫「追问此宫」只带 `focusPalace`（传 5 映射坤二宫 2）打开抽屉。 |
| 11 | **断语发布门槛** | 20–30 条样稿负责人定稿 → 新增 `.claude/agents/qimen-reviewer.md` 审校全部上线断语 → 机器检查禁用词（含单字「死」豁免「死门」）、81/81 覆盖、白名单覆盖、1000 盘随机拼装 Zod 校验与无空缺统计。 |
| 12 | **清理与死链路** | 旧档案在 `history-store.ts` persist `merge` 中按 `subType === 'qimen' && reportData.schemaVersion !== 2` 静默清理（新档案 `schemaVersion: 2` 必须写 `reportData` 顶层）+ 跨学科守卫测试。首屏死路由、队列、`packages/queue` 空包、`QimenAnalysisStore`、首屏 LLM 编排代码**前移到 P1 同批删净，取消独立 P3**；`apps/worker` 保留维护任务与配额账本对账。 |

---

## 2. 目标架构

```text
用户输入（起局时间 + 城市库经纬度/时区 + 夏令时开关 + [折叠]juMethod + 分类 + 具体问题 + 详略）
        │
        ▼
Layer 0: 复用 resolveBirthTime → { standard (北京标准时), 顶层年月日时分 (真太阳时) }
        │
        ▼
Layer 1: packages/shared/src/qimen/ 自研纯 TS 转盘内核（tyme4ts@1.4.6）
        - clock 适配 / ju（三法定局）/ zhuanpan（天盘地盘、寄干、值使飞步、暗干、天地八神、刑墓迫、时空日空）
        - data/（十干克应清洗 JSON + yun_chou JSON + MIT 许可证）/ patterns（A 13 + B 17 白名单）
        - yongshen（唯一主用神宫 + 主客天盘生克）/ stance（三档态势 + 3 条真实依据）
        - local-report（合成 strategyOverview / timingWindows / chartSummary，全过 Zod）
        │
        ├─► POST /api/destiny/qimen/analyze/start 同步一次返回 JSON（0 Token、不扣配额）
        │
        ▼（用户主动发起 AI 追问）
Layer 3: /api/destiny/copilot 分支 discipline === 'qimen' → handleQimenCopilot
        - 复用首屏同一 context schema 重算盘面 + 三档态势（防篡改、同源同果）
        - QimenFollowUpDrawer（独立抽屉，最近 10 轮）+ QuotaSession + SSE
```

---

## 3. 分优先级实施计划

### P0：原型入库、双时钟复用、纯 TS 内核、白名单与断语库清洗（预计 2–3 天）

1. **原型与基线数据拷入仓库**：先把沙箱原型 4 文件、`02-dataset.mjs`、`05-verify-prototype.mjs` 拷到 `.scratch/qimen-eval-backup/`（或 `packages/shared/src/qimen/` 开发参考目录，不入包导出）保管，随后正式代码全部落在 `packages/shared/src/qimen/`。
2. **时间基准接入**：内核直接用 `resolveBirthTime` 返回的 `standard` 与顶层真太阳时字段，删除原型 `clock.ts` 的重复 Intl/DST 代码。日柱/时柱用 `tyme4ts` 的 `DefaultEightCharProvider` 对真太阳时换算，日柱在真太阳时 23:00 换日。
3. **定局模块 `ju.ts`**：
   - 拆补：北京时间精确交节切节气 + 真太阳时日柱符头定三元（修正 2000 立春后 5 分钟阳遁 2 局）。
   - 茅山：北京时间精确交节小时差，120h / 240h 分上中下元（覆盖 T24 `119.69h` 上元、T25 `120.19h` 中元）。
   - 置闰：15 日符头状态机，**日界改为按真太阳时 23:00 所属日干支**（修正原型 `ju.ts` 用 `bj.hour >= 23` 的写法）；收集 `SolarTerm.fromIndex` 严禁按 `t.getYear() === y` 过滤（按日期时间戳去重）；2020–2028 228 周期连续无断层。
   - 删除原型中已定稿否决的开关：`lateZiHourMode`、`graveMode`、`jiGongMode`、`hiddenStemMode`、`voidMode`。
4. **转盘模块 `zhuanpan.ts`**：
   - 恒寄坤二，`jiGanStem` = 原始中五宫地盘干；符首/值符落 5 寄坤二；**值使从 `zhiFuPalaceRaw` 按九宫数飞 `step` 步、最后落 5 才寄坤二**。
   - 暗干按值使飞布法；天八神、地八神统一「螣蛇」；`isVoid`（时空）与 `isDayVoid`（日空）同时计算；`isGrave`、`isPunishment` 只查 `heavenStem`，中五宫不标刑/墓/门迫；`isDoorPressure` = 门克宫。
5. **字典清洗与白名单 `patterns.ts` / `data/`**：
   - 只入库 `shi_gan_ke_ying.json`（清洗版）与 `yun_chou.json` 及 `LICENSE-bigfishmarquis.txt`。
   - 81 组克应：专名保留，`type` 映射为 `吉 | 平 | 凶 | 需留意`（原「大凶」→「需留意」），`desc` 按第 11 项门槛白话重写为「组合象意 + 应对提示」，清理「墓」字误导性表述。
   - `yun_chou.json`：只按 `门 / 天盘干 / 八神 / 宫位` 四个条件键做精确判定，描述提炼为现代行动建议。
   - `patterns.ts` 只实现 A 组 13 项 + B 组 17 项（共 30 项），逐项配断语与单测；显式剔除原字典其余 26 项，不写通用自然语言条件解析器。
6. **契约与清理 `qimen-types.ts`、`qimen-schema.ts`**：
   - `context`：`datetime`、`location`、`longitude: z.number()`、`timezone`（`isChinaTimeZone`）、`isStandardTime?`、`juMethod` 默认 `'chaibu'`。删除 `chartMethod`。
   - `question`：`category` 枚举不变、`description` 保持 `trim().min(10).max(300)`、保留 `outputLength` 默认 `'detailed'`；**删除 `focus`、`outputStyle`**。
   - `QimenBoardCell` 与 `QimenAnalysisBaseResult` 按 ADR-0094 第 15 条扩展（`schemaVersion: 2`、`juMethod`、`timeKongWang`、`dayKongWang`、`stance`、`jiGanStem`、`earthGod`、`hiddenStem`、`isDayVoid`、`isGrave`、`isPunishment`、`isDoorPressure`、`tenStemPattern`、`jiTenStemPattern`、`patterns`），移除 `score`。
   - 卸载 `qimen-dunjia`，删除 `// @ts-nocheck`；导出共享的纯函数时间预演工具（用 `tyme4ts` + 真太阳时），重写 `qimen-input-form.tsx` 的时辰预演。
7. **断语发布流程执行**：产出 20–30 条样稿交负责人定稿 → 创建 `.claude/agents/qimen-reviewer.md`（含定稿文风锚点、字数规范、禁用词表）→ 完成全部 81 组 + 白名单 + 三分区模板白话文案 → 跑 `qimen-reviewer` 审查并修订 → 通过机器检查（禁用词、专名「腾蛇/滕蛇」零出现、81/81 与白名单覆盖、1000 盘随机拼装）。

#### P0 DoD
- `packages/shared` `tsc --noEmit` 零错误，新目录零 `any`、零 `@ts-nocheck`。
- 单测覆盖：28+ 例对抗样本（2000 立春 4 城 6 时矩阵、晚子时跨元、1986/1990 夏令时、寄宫、伏吟反吟、残元、茅山 120h/240h、2024 闰大雪与 2023 大寒接气）：
  - 10 项不变量独立断言 + `zfGongRaw`/`sgGongRaw`/`zsGongRaw`/四柱/旬首/局数/时空日空的显式期望值比对（按真太阳时 23:00 日界口径重算旧 `ref` 中受影响的样本）；
  - 2020–2028 置闰 228 周期 0 断层与 3 次闰大雪；
  - 十干克应 81/81 非空、类型标签无「大凶」、零禁用词（「死门」除外）、白名单覆盖与负例断言。

### P1：首屏同步 JSON、三分区本地合成、UI 升级与死链路同批清除（预计 1.5–2.5 天）

1. **`packages/shared/src/qimen/local-report.ts`**：
   - `buildLocalStrategyOverview`：按主用神宫、主客生克、克应白话、白名单格局与刑/墓/迫/空合成 `overallAssessment`、`riskAlerts`（严格 3–6 条，brief 取 3、detailed 取 5–6）、`actionSuggestions`（3–6 条）。
   - `buildLocalTimingWindows`：按奇门应期规则（用神宫地支/对冲、时空填实冲空、马星、值使门落宫与宫数应期等确定性规则）生成 `brief` 2 个 / `detailed` 4 个 `{ period, guidance }` 时间窗口，附相关方位建议（若写方位用空间方位字，不依赖地支硬凑）。三分区文本风格与三档定调一致。
   - `buildLocalChartSummary`：120–240 字精炼总评（局数、起局法、值符值使、主用神宫、主客生克、三档定调与主要格局专名）。
2. **首屏 API 同步化**：`start/route.ts` 去掉心跳、计费幂等键、`QimenAnalysisStore` 与队列，直接 `computeQimenChart` + `buildQimenStance` + `buildLocal*` 一次返回 `{ success: true, baseResult, sections: { strategyOverview, timingWindows, chartSummary } }`。
3. **前端会话与档案**：
   - `qimen-session.ts` 删除 1500ms 轮询、分区 `pending` 加载态与 `status`/`sections` 请求，直接消费同步响应（同步适配 `qimen-workspace.tsx`、`qimen-analysis-result.tsx` 中读取 `sectionStatuses`/`analysisId` 展示「2/2 全部分块锁定」的地方，改成静态就绪态或移除进度徽章）。
   - `qimen-history.ts` 保存时在 `reportData` 顶层写 `schemaVersion: 2`。
   - `history-store.ts` 新增 `cleanLegacyQimenItems` 并接入 `merge`，更新 `removedTotal` 计数但不增加 `legacyCleanupNoticeCount`；补跨学科守卫测试（八字 v2、合盘、紫微 v2、星座全部不删）。
4. **表单与结果页 UI（先读 `DESIGN.md` 与 `.claude/rules/ui.md`）**：
   - 表单移除日家、`focus`、`outputStyle`；新增默认折叠的「高级排盘口径」（拆补默认 / 置闰 / 茅山）；保留「解读详略」（`outputLength`）；补充「北京时间判节气，真太阳时定日时柱，子初 23:00 换日」说明；预演改用 shared 纯函数。
   - 结果页顶部用三档态势徽章 + 3 条硬依据替换 `QimenDecisionScoreCard` 分数卡；`void` 信息卡并列展示时空 + 日空；时间卡注明双时钟与起局法；移除「部分区块失败/全部分块已锁定/ID」等异步残留标签。
   - 九宫格主视图加 `空 / 刑 / 墓 / 迫` 微型徽章与坤二寄干角标；点击热区 ≥ 44×44。
   - 现有 `QimenPalaceDetailPanel`（单宫详情面板）展示暗干、地八神、时空+日空状态、主干与寄干十干克应白话、刑墓迫标签与白名单格局断语，并放「追问此宫」入口（P2 接通，P1 可先留位或 P2 一起加）。

#### 5. 同批物理删除死链路（原独立 P3 前移合并至此）
- 删除 `api/destiny/qimen/analyze/status/`、`api/destiny/qimen/analyze/sections/` 目录及测试。
- 删除 `packages/redis/src/qimen-analysis-store.ts`、`apps/web/src/lib/destiny/qimen-analysis-store.test.ts` 与 `redis` 导出（保留 `WorkerHeartbeatStore`）。
- 删除 `apps/worker/src/workers/qimen-*`（4 个文件）及 `apps/worker/src/index.ts` 对它们的 import、注册与 `workers` 数组项；**保留 `maintenanceWorker`、账本对账与心跳**。
- 清理 `packages/queue`（仅含两个奇门队列）：从 `apps/web`、`apps/worker` 的 `package.json` 依赖、workspace/`turbo` 引用中移除 `@repo/queue` 并删除 `packages/queue` 目录。
- 删除 `packages/shared/src/qimen-prompts.ts` 与 `qimen-analysis.ts`（`qimen-analysis.ts` 目前含 `QimenSection*` 编排逻辑；`index.ts` 改为直接 `export * from './qimen-types'`、`qimen-schema` 纯校验部分，删去三个 LLM `QIMEN_*_SCHEMA` 与 `generateQimenSectionResult` 等），重写 `model-upstream-protocol.test.ts` 与 `start/route.test.ts` 中的奇门队列/心跳 mock 与断言。

#### P1 DoD
- 停掉 `apps/worker` 进程、无奇门 Redis key 时，起局与全部分区正常返回，端到端 < 100ms，0 LLM 调用、0 Token、0 配额扣减。
- 三分区 100% 过 Zod；`qimen-session.test.ts`、`qimen-history.test.ts`、守卫测试与重写后的路由测试全绿；全仓 grep `qimen-dunjia`、`qimenBaseQueue`、`qimenSectionQueue`、`QimenAnalysisStore`、`qimen-prompts` 零代码残留；窄屏视觉验收通过。

### P2：打通奇门「一事一断」追问闭环（预计 1.5–2 天）

1. **后端 `apps/web/src/app/api/destiny/_lib/qimen/copilot.ts`（新建）+ `copilot/route.ts` 路由分发**：
   - `discipline === 'qimen'` 分流到 `handleQimenCopilot`；Zod 校验 `discipline`、`question`（1–1000 字）、`history`（≤20 条，单条 ≤4000 字，默认 `[]`）、`focusPalace`（1–9 整数，5 映射为 2 并注明）、`qimenContext`（**直接复用 P0 的 `context` Zod schema**）与 `category`。
   - 服务端调用 `computeQimenChart` + `buildQimenStance` 实时重算盘面，拼装 `buildQimenCopilotMessages`：System Prompt 锁定盘面事实、要求紧扣分类与背景做权衡与风险提示、禁止迷信承诺且不得与三档定调无解释冲突；用户消息附完整盘面事实（含主用神宫、日干/时干天盘落宫与生克、寄干、暗干、地八神、时空日空、刑墓迫、十干克应与白名单格局、三档态势及 3 条依据，若 `focusPalace` 存在另附该宫聚焦块）→ `history` → 最新问题。
   - 复用 `QuotaSession.reserve`（`feature: 'destiny'`，`maxOutputTokens: 2048`，`metadata.discipline: 'qimen'`）与 `createQuotaStream`（`action: 'destiny-copilot'`）输出 SSE，失败 `session.release`。
2. **前端 `QimenFollowUpDrawer` 与 `QimenAskChip`**（放 `apps/web/src/components/destiny/qimen-follow-up-drawer.tsx`）：
   - 仿 `ZiweiFollowUpDrawer` 的 Dialog 抽屉结构，保留最近 10 轮配对历史（对齐成偶数条），用 `authFetch` 请求并消费 SSE，错误态可重试，不写本地长期记忆与命理档案；标题「奇门一事一断顾问」与副标题说明「服务端按起局参数重算盘局作答 · 对话仅保留在当前页面」及配额提示。
   - 接入点：结果页顶部主 CTA「结合我的具体问题，让 AI 深度一断」（打开抽屉，**把 `question.description` 预填进输入框，不自动发送**）；2–3 个高频芯片（点击直接发送，如「主动推进还是观望等待哪边更有利？」「局中最需警惕的风险点与对应时间窗口是什么？」）；单宫详情面板「追问此宫」（只带 `focusPalace: cell.luoshu` 与宫名标签打开抽屉）。

#### P2 DoD
- 不点追问时整次起局 0 Token、0 配额变化；点击追问芯片后 AI 回复引用服务端重算用神宫、克应、格局与刑墓迫，计费预留/结算/异常释放记录正常。
- 单测断言：篡改请求中夹带伪造盘面字段被忽略；`focusPalace: 5` 映射到坤二宫 2；首屏与追问重算结果深度全等；八字与紫微 `copilot` 原有测试无回归。
- 按 QA Schema 7 完成阶段 5 浏览器真实链路验收（起局同步秒开 → 三档与详情展示 → 预填主 CTA 不自动扣费 → 芯片追问 SSE 流式回答 → 点宫追问透传 `focusPalace`），覆盖桌面与移动端窄屏。

---

## 4. 关键风险与应对

| 风险点 | 影响 | 应对 |
| :--- | :--- | :--- |
| `tyme4ts` 跨年冬至索引与 ΔT 差异 | 过滤 `t.getYear() === y` 丢冬至；与天文台历表差 11–19 秒 | 按时间戳去重收集节气并写单测；节气用例避开 ±20s 模型差异带 |
| 原型在仓库外且部分逻辑被修正 | 原型丢失，或照抄旧参照数据把修正判成错 | P0 第一步拷入仓库保管；按真太阳时 23:00 日界重算受影响样本期望值；不以「28/28 外部真值」作不实宣称 |
| 字典别名「入墓」与十二长生墓口径冲突 | 用户看到「日奇入墓」却不在入墓宫，或混出双墓 | 克应正文白话重写避开地支墓断言；墓徽章只由 `isGrave` 渲染，刑墓只判天盘干 |
| 白名单与禁用词执行走样 | 死门被误判含「死」字；漏审旧 JSON 原文 | ADR-0094 固定白名单 30 项与禁用词表；只入库两份 JSON；`qimen-reviewer` + 1000 盘机器检查 |
| 旧档案清理误删新版或其他学科 | 新版忘记在 `reportData` 顶层写 `schemaVersion: 2` 被自删；误删八字等 | 落盘处显式写顶层 `schemaVersion: 2`；`merge` 严格限定 `subType === 'qimen'` 配守卫测试 |
| 移除 `@repo/queue` 空包影响构建配置 | workspace/turbo/Dockerfile 引用残留导致构建失败 | P1 全仓搜索 `@repo/queue`（含 `Dockerfile`、`docker-compose`、CI、`turbo.json`、`package.json`）一并清理并在 QA 构建验证 |
| 断语文案量大 | 81 组 + 30 项格局 + 模板重写超期 | 样稿定稿锚点后再批量重写，禁止一次性写完再返工；`qimen-reviewer` 独立审校 |

---

## 5. 三学科收口节奏

1. **紫微斗数**（ADR-0091，已完成）— 零 AI 首屏 + 独立追问抽屉样板。
2. **八字测算**（ADR-0093，已完成主体）— 双时钟修复（`standard` 已入库）、三档替代打分、服务端重算追问、`history-store` 静默清旧档案、独立审查代理与发布门槛样板。
3. **奇门遁甲**（本方案，ADR-0094）— 自研纯 TS 内核 + 两份 MIT 字典清洗复用 + 白名单 + 唯一主用神宫三档态势 + 首屏同步零 AI 与死链路同批清退 + 独立抽屉「一事一断」追问。
