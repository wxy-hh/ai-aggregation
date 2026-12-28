# 0094. 奇门首屏零 AI、纯 TS 自研转盘内核与一事一断追问

* **编号**：ADR-0094
* **状态**：已接受
* **日期**：2026-12-27
* **决策者**：位笑雨（产品负责人）与 AI 结对收敛（经 grill-with-docs 逐项问答确认，并经 advisor 终审）
* **范围**：奇门遁甲的排盘内核、双时钟时间管道、起局法与流派口径、首屏零 AI 解读合成、断语库与发布门槛、结果页与表单、AI 追问接口与抽屉、本地档案清理、首屏异步队列与 Redis 存储下线

## 背景

奇门首屏每次起局强制校验 `apps-worker` 心跳（生产环境不健康直接 503），把 `strategyOverview`、`timingWindows`、`chartSummary` 三个任务塞进 BullMQ，由 `apps/worker` 发起 **3 路大模型调用**（输出上限分别为 8192 / 4096 / 4096 tokens），前端每 1500ms 轮询拉取，单次等待 30–60 秒。现网排盘内核 `qimen-dunjia@2.1.0`（`qimen-chart.ts` 顶部带 `// @ts-nocheck`）存在以下实测缺陷：

- **定局错误**：把真太阳时与节气时刻（北京时间）比较、起局时间截断到整点；拆补法实为 `floor(daysSinceJieQi / 5)` 按 5 天切元。2000 年立春后 5 分钟四个城市全部错用大寒，28 例对抗样本中 27 例定局错误。
- **空亡全灭**：返回繁体孤虚方向，代码用简体匹配，15/28 样本 `isVoid` 全为 `false`。
- **要素缺失与伪功能**：缺地八神、暗干、寄干、入墓、击刑、门迫；`pattern` 只是「天盘干+地盘干」字符串；`score: 75` 写死；未按问事分类取用神；`chartMethod: 'daily'`（日家奇门）选后仍按时家排盘；表单前端时辰预演在 23:00 未换日干。
- **首屏零解读质量责任**：开源静态字典（如 `bigfishmarquis-qimen`）的断语原文含「死罪难逃」「牢狱之灾」「车折马死」「家败人亡」「百事皆凶」等绝对凶词；其 `ge_ju_duan_yu.json` 存在「丙克辛为悖格」（而丙辛在十干克应中为吉格「日月相会」）、条件写五行墓而描述写十二长生墓等自相矛盾。

**为何自研纯 TS 转盘内核而不整库移植开源引擎**（2026-12-27 沙箱对 6 套引擎跑 28 例对抗样本 × 10 项数学不变量的实测结论，证据目录在 `~/.gemini/antigravity/brain/790ea794-3a42-42ad-95be-1c3ad0be53ec/scratch/qimen-eval/`，实施 P0 第一步须把原型代码与样本数据拷入仓库保存）：

- `qimen-dunjia@2.1.0`：定局、繁体空亡与要素问题见上。
- `perfhelf/bigfishmarquis-qimen`（6/28）：`rijia.ts` 硬导入未声明的 `lunar-typescript` 导致直接崩溃；无内置历法；茅山/置闰分支只改元数据不重排九宫；23 点对已换日干支二次 +1；`skyStem`/`earthStem` 字段反转；混用五行墓与长生墓。
- `kentang2017/kinqimen`（0/28，无开源许可证）：阴遁宫序硬编码错误；月末晚子时 `day+1` 崩溃。
- `qfdk/qimen`（25/28）、`ChesterRa/mingpan`（24/28）、`MrJelly/QiMenDunJia`（24/28）：分别存在丢交节时分、茅山截断叠加时区偏移与节气表失配、缺置闰/暗干/寄干/刑墓迫等硬伤。

纯 TS 原型（`clock.ts` / `ju.ts` / `zhuanpan.ts` / `dictionaries.ts`）基于仓库已装的 `tyme4ts@1.4.6`（与八字同源）实现拆补/茅山/置闰三法，在同口径参照与不变量检查下表现可用，单盘约 0.11ms。本决策在其基础上按以下口径收敛演进，**不移植上述任何开源库的排盘内核源码**。

## 决策

### 一、首屏与追问

1. **首屏零 AI、同步一次返回 JSON**：移除 `POST /api/destiny/qimen/analyze/start` 中的 Worker 心跳检查、首屏 `billingRequestId` 强校验、Redis `QimenAnalysisStore` 写入、BullMQ 入队与前端 1500ms 分区轮询/加载等待动画。服务端在请求内同步完成「排盘 + 三档态势 + 三分区本地合成」，一次返回 `{ success: true, baseResult, sections: { strategyOverview, timingWindows, chartSummary } }`（`baseResult` 与 `reportData` 均带 `schemaVersion: 2`）。首屏 **0 模型调用、0 Token、不扣配额**，不依赖 Worker 或 Redis 状态。三分区产物 100% 通过现有 Zod schema（含 `riskAlerts`/`actionSuggestions` 各 3–6 条）。
2. **追问调 AI、服务端重算**：在 `/api/destiny/copilot` 新增 `discipline: 'qimen'` 分支（独立 `handleQimenCopilot` 模块，仿紫微追问）。严禁接收前端传来的盘面（如 `qimenChart`）；服务端按原始起局参数实时重算全要素盘面与三档态势作为唯一事实源拼装提示词，明确「盘局已由服务端算法锁定，严禁重排或更改门星神位置」，并围绕用神宫、主客生克、十干克应、白名单格局、暗干、地八神与刑/墓/迫给出克制、可执行的权衡与风险提示（禁止迷信承诺，追问结论不得与首屏三档定调无解释地硬冲突）。
3. **追问契约与计费**：
   - `qimenContext` 与首屏 `context` **共用同一个 Zod schema**（`datetime`、`longitude`、`timezone`、`isStandardTime`、`juMethod`），另接收 `question`（本轮问题，1–1000 字）、`qimenCategory`（问事分类枚举）、可选 `focusPalace`（洛书宫数 1–9 整数；**传 5（中五）时映射到坤二宫 2 并在上下文注明「中五寄坤二」**）、`history`（最近 10 轮，上限 20 条，单条 ≤4000 字）。
   - 沿用 `QuotaSession.reserve` 计费与 `createQuotaStream` SSE 流式输出（`feature: 'destiny'`，`action: 'destiny-copilot'`，`maxOutputTokens: 2048`），异常或失败释放预留；对话仅保留在当前页面内，**不写入命理档案**。
4. **追问 UI 独立实现**：新建独立的 `QimenFollowUpDrawer` 与 `QimenAskChip`（参照 `ziwei-follow-up-drawer.tsx`），**不改动八字的 `AICoPilotConversation` / `AICoPilotDrawer` / `bazi-copilot-memory.ts`**。触发行为统一为：
   - 结果页顶部主 CTA「结合我的具体问题，让 AI 深度一断」：打开抽屉并把表单问题描述**预填进输入框，不自动发送、不扣费**，由用户确认或补充后点发送；
   - 高频追问预设芯片（如「主动推进还是观望等待？」「最需警惕的风险与时间窗口？」）及包装好的首断指令按钮：点击即发送并计费；
   - 单宫详情面板内「追问此宫」：只带 `focusPalace` 聚焦标签打开抽屉，不自动发问。

### 二、双时钟、排盘内核与定局口径

5. **复用现有 `resolveBirthTime`，不重复造时间换算**：
   - `packages/shared/src/birthplace/birth-time.ts` 的 `ResolvedBirthTime` **已有 `standard` 字段**（扣夏令时后、真太阳时前的北京时间），方案不再新增 `standardTime`，原型中重复的 `clock.ts` Intl/DST 实现废弃，统一调用 `resolveBirthTime`。
   - **北京时间（`standard`）**：判精确节气交节时刻（精确到秒，禁止截断到整点）、茅山法小时差、年柱、月柱。
   - **出生地真太阳时**：定日柱与时柱，**23:00 子初换日**（用 `tyme4ts` 的 `DefaultEightCharProvider`），**不做早晚子时开关**。
   - **符头与置闰日界跟日柱走**：拆补法按日柱符头地支定元；置闰法连续 15 日符头状态机的「日界」统一按**真太阳时 23:00 换日**（修正原型 `ju.ts` 按北京时 23 点切日界的偏差），保证「四柱日柱」与「定元符头」永远是同一日干支。
   - 起局时区与节气校验仍遵守 `tyme4ts` 边界：收集节气严禁按 `t.getYear() === y` 过滤（会丢 12 月冬至），按时间戳/日期去重；节气验收以 `tyme4ts` 自身时刻为界，避开与天文台历表 ±20s 的 ΔT 差异带。
6. **起局法与三法口径**：
   - 请求参数以 `juMethod: z.enum(['chaibu', 'zhirun', 'maoshan']).default('chaibu')` 取代 `chartMethod`；**直接下线 `daily`（日家奇门）伪入口**。默认拆补法，高级排盘口径折叠开放置闰、茅山。
   - 拆补法：严格按北京标准时间精确交节切节气，按真太阳时日柱符头（甲/己日）地支定元（子午卯酉上元、寅申巳亥中元、辰戌丑未下元），不存在超神接气。2000-02-04 20:45（壬辰日）交立春后定局为**阳遁 2 局**。
   - 茅山法：按北京标准时间距交节时刻的精确时差分元，**每元 60 时辰 = 120 小时**：距交节 `< 120` 小时为上元、`120–240` 小时为中元、`240–360` 小时为下元（交下一节气时刻即切换节气）。与原型 `ju.ts`（`elapsedShichen < 60 ? 0 : elapsedShichen < 120 ? 1 : 2`）一致；测试须覆盖 120h 临界点（如清明后 `119.69h` 为上元、`120.19h` 为中元）。
   - 置闰法：连续 15 日符头状态机，只在芒种/大雪超神达到阈值（≥9 天）时置闰（2021/2024/2027 年 12 月闰大雪），区分正授/超神/接气/闰奇，2020–2028 年 228 个周期连续无断层。
7. **天禽寄宫与值使飞步**：
   - **天禽恒寄坤二宫**（随天芮呈现双干，寄干字段 `jiGanStem` = 地盘原始中五宫之干），不设寄宫开关，不做季节性寄坤/寄艮切换。
   - **值使飞步（取代方案原「从 5 宫起数」的歧义表述）**：以**旬首遁仪在地盘上的原始所在宫 `zhiFuPalaceRaw`（含 5 宫本身）**为起点，按时干支旬内序号 `step = ganZhiIndex(hourPillar) % 10`（0–9），按**九宫数阳顺阴逆**（1→2→…→9→1 或反向）飞步 `step` 步，**仅最终落点为 5 宫时才寄坤二宫**。不是任何旬都从 5 起步，也不是途中经过 5 就寄坤二再继续步进。
   - 暗干统一用**值使门飞布法**（时干为甲取旬首遁仪；若时干与值使落宫地盘干重合的伏干特判改从 5 宫起飞；阳顺阴逆按九宫数 1–9 飞布）。
8. **墓、刑、迫与空亡口径**：
   - **十二长生入墓（阳顺阴逆）为唯一入墓表**：乙、丙、戊入乾六宫；丁、己、庚入艮八宫；辛、壬入巽四宫；癸入坤二宫。注意乙墓按阳顺阴逆在乾六而非传统五行墓的坤二（未墓），这是本项目统一锁定口径，所有判断与展示必须一致。**入墓与击刑只判天盘干 `heavenStem`，不判地盘干**（杜绝双墓/双刑）。
   - 击刑表：戊在 3、己在 2、庚在 8、辛在 9、壬在 4、癸在 4（仅天盘干命中判定）；门迫 = **门五行克宫五行**（不另立「宫迫门」）。
   - 时空与日空拆成两个独立标志：`isVoid`（时空，主标「空」）与 `isDayVoid`（日空），修复原型 `voidMode` 二选一缺陷。中五宫不标刑/墓/门迫。八神名称统一用「螣蛇」，严禁出现「腾蛇/滕蛇」。
9. **主客落宫一律取天盘干**：日干宫（主，求测人）与时干宫（客，所问之事）均按**天盘干**查找落宫（天干为「甲」时取旬首遁仪六仪天干找天盘落宫；落中五宫 5 时寄坤二宫 2）。主客生克按两宫五行相生/相克/比和判定。天禽寄干的克应按「**寄干作天盘干 + 该宫地盘干**」查同一张 81 组十干克应表。

### 三、用神、三档态势与核心格局白名单

10. **唯一主用神宫**（消除多用神打架；门/神/星/八神用神宫取该门、神、星在八宫转盘分布中的所在宫，洛书宫数均为 1–9，不含中五宫）：
    - `career` 事业 → **开门所在宫**
    - `wealth` 求财 → **生门所在宫**
    - `love` 感情 → **六合神所在宫**（不分男女，不设性别字段）
    - `health` 健康 → **天芮星所在宫**
    - `study` 学业 → **景门所在宫**
    - `decision` 决策 / `other` 其他 → **以时干宫为主用神宫、日干宫为主客对照宫**
11. **三档态势（不打分、不引入无基准旺衰权重）**：
    - 输出 `stance`：`level: 'favorable' | 'neutral' | 'cautious'`（标签固定为「偏顺 / 中性 / 偏阻」）+ `reasons`（固定 3 条硬依据文字）+ 轻提示「按盘面要素综合定调，供决策参考」。**移除 `QimenAnalysisBaseResult.score` 及前端进度条分数卡**，改渲染三档态势徽章与 3 项硬依据。
    - 计分输入只用用户在九宫格上可见的硬要素（不引入月令旺相休囚死表）：① 主用神宫主干十干克应的吉凶标签（`type`）；② 用神宫门的三吉门（开/休/生）/平门/凶门属性与命中的吉格；③ 用神宫时空、击刑、十二长生入墓、门迫的命中项；④ 主客（日干宫 vs 时干宫/用神宫）五行生克比和。
    - 采用**固定加减分映射三档**（`neutral` 中性区间放宽），`reasons` 从本次实际命中并参与加减分的项中按固定优先级挑选真实原因生成，保证每一条依据都能在当前盘面宫格中指出来。
    - 不设一致率或准确率验收线，不用模型离线判答案表。
12. **静态字典只保留两份入库，其余不搬**：
    - 仅复制 `shi_gan_ke_ying.json`（81 组十干克应）与 `yun_chou.json`（三诈五假九遁 17 条）至 `packages/shared/src/qimen/data/`，附带 `LICENSE-bigfishmarquis.txt`（MIT）与来源注释。
    - **不复制** `ge_ju_duan_yu.json`（自然语言条件含错）、`zhi_fu_ke_ying.json`（108 条古法直断与分类用神和三档定调易冲突）、`ba_shen.json`（大段万物类象，八神简释由项目自写）。
    - `shi_gan_ke_ying.json` 保留传统专名 `name` 与吉凶分类标签（`吉 / 平 / 凶 / 大凶` 中的 `大凶` 标签在展示层收敛为「偏阻/需留意」类友好标签，原 `type` 字段不直接透出「大凶」字样），`desc` 全部白话重写为「组合象意 + 应对提示」，不照抄原文。
    - `yun_chou.json` 取 `条件`（门/天盘干/地盘干/八神/宫位结构化数组）直接写代码精确判定；原 `描述` 提炼为一句现代行动建议，删去求仙、治病、出师、祈祷等古代场景堆砌，正文不出现「上吉」断言（标「吉格」或「助力」）。
13. **核心格局白名单（显式代码判定，替代 56 条双向覆盖）**：实现严格只判以下两组（A 组确定性组合 13 项 + B 组运筹类「三诈五假九遁」17 项 = 30 项），**不得自行扩充；确需扩充须先改本 ADR**。
    - **A 组：确定性组合白名单（11 项，`patterns.ts` 显式函数判定）**：
      1. **星伏吟**（值符星归本位）；2. **门伏吟**（值使门归本位）；3. **星反吟**（值符星落对冲本位宫）；4. **门反吟**（值使门落对冲本位宫）；
      5. **五不遇时**（时干克日干的同阴阳正克，共 10 组：甲日庚时、乙日辛时、丙日壬时、丁日癸时、戊日甲时、己日乙时、庚日丙时、辛日丁时、壬日戊时、癸日己时。判定式：直接取四柱时干 `shiGan` 与日干 `riGan` 的天干序数差 `(shiIdx - riIdx + 10) % 10 === 6`，日干与时干均不替换为遁仪）；
      6. **奇仪相合**（天盘干 + 地盘干的固定四组相合：**乙+庚、丙+辛、丁+壬、戊+癸**；原字典里的「甲+己」因甲遁六仪盘上无甲而永不触发，不列）；
      7. **三奇升殿**（天盘乙在震3宫 / 天盘丙在离9宫 / 天盘丁在兑7宫）；
      8. **三奇得使**（天盘乙/丙/丁与值使门同宫）；
      9. **玉女守门**（值使门落宫的地盘干为丁）；
      10. **三奇受制**（天盘乙+地盘庚、天盘丙+地盘壬、天盘丁+地盘癸同宫，与十干克应同触发但作独立风险提示标签）；
      11. **六仪击刑**（天盘干命中六仪击刑表，`isPunishment` 为真）；
      12. **三奇入墓**（该宫天盘干为乙、丙或丁且命中十二长生入墓 `isGrave` 为真）；
      13. **门迫**（宫内门五行克宫五行，`isDoorPressure` 为真）。
      以上 A 组共 **13 项**。
    - **B 组：运筹类三诈五假九遁（17 项，由 `yun_chou.json` 结构化 `条件` 精确判定）**：真诈、重诈、休诈（三诈）；天假、地假、人假、神假、鬼假（五假）；天遁、地遁、人遁、风遁、云遁、龙遁、虎遁、神遁、鬼遁（九遁）。判定字段：`条件.门`（宫内门名命中其一）、`条件.天盘干`（宫内天盘干 `heavenStem` 命中其一）、`条件.地盘干`（宫内地盘干 `earthStem` 命中其一）、`条件.八神`（宫内天八神 `god` 命中其一）、`条件.宫位`（若存在该字段，指洛书宫数 `luoshu` 命中其一）；只校验 JSON 里出现的键，未出现的键不约束。
    - **显式剔除、永不作为 `patterns` 条目输出的原字典项**：`悖格`（「丙克辛」条件错误）、`门入墓`、`星入墓`（五行墓门星体系）、`宫迫门`、五行墓版`乙奇入墓/丙奇入墓/丁奇入墓`（只保留十二长生版「三奇入墓」）、`飞干格`、`伏干格`、`飞宫格`、`伏宫格`、`岁格`、`月格`、`奇格`、`大格`、`小格`、`天网四张`、`地网高张`、`三奇入墓`旧五行墓条件（原字典条件与描述自相矛盾）、`门生宫`、`宫生门` 等不在 A/B 两组白名单内的全部条目；也不把 81 组十干克应本身重复塞进 `patterns` 数组。
    - **克应专名与「墓」徽章解耦**：81 组里有专名本身带「入墓/墓」字样的组合（如 `乙加己` 别名「日奇入墓」、`己加乙`「墓神不明」、`己加辛`「游魂入墓」）。它们只是天干组合的传统别名，**不代表该宫命中 `isGrave`**。正文改写时只写组合象意，严禁写「此宫已入某地支墓库」，所有「墓」徽标只由 `isGrave`（十二长生入墓）渲染。

### 四、表单、呈现与契约

14. **表单参数收敛**：
    - 下线 `chartMethod`（含日家）与 `outputStyle`（语言风格）、`focus`（分析侧重）三个原提示词参数，**不做两套断语模板**；首屏文风统一为「白话正文 + 传统专名标签」。
    - 保留 `outputLength: 'brief' | 'detailed'`（默认 `detailed`）仅控制本地合成详略：`brief` 生成 2 个时间窗口 + 精简条目，`detailed` 生成 4 个时间窗口 + 完整依据展开。
    - **起局地点必须来自公用城市库且带经纬度**：`context.longitude` 改为 `z.number()` 必填（不接受 `null` 按 120° 兜底），`timezone` 沿用 `isChinaTimeZone` 四城市时区校验；`location` 保留字符串名称。
    - **文本长度校验**：首屏 `qimenAnalyzeRequestSchema` 的 `question.description` 维持 `trim().min(10).max(300)`；追问抽屉里的「本轮问题 `question`」为 `trim().min(1).max(1000)`。主 CTA 预填的就是表单里已过校验的 `description`。
    - 客户端时辰预演修复：删除 `qimen-input-form.tsx` 里手写的 `getDayStemIndex`（未在 23:00 换日且用浏览器本地时区天数差），改为在 `@repo/shared` 导出纯函数直接按真太阳时 + `tyme4ts` 计算日柱/时柱/节气局数预演，客户端与服务端同一套算法。
15. **契约字段**：
    - `QimenBoardCell` 字段契约：
      - 新增：`jiGanStem?: string | null`、`earthGod?: string`、`hiddenStem?: string`、`isDayVoid?: boolean`、`isGrave?: boolean`、`isPunishment?: boolean`、`isDoorPressure?: boolean`、`tenStemPattern?: { name: string; type: '吉' | '平' | '凶' | '需留意'; text: string } | null`、`jiTenStemPattern?: { name: string; type: '吉' | '平' | '凶' | '需留意'; text: string } | null`、`patterns?: string[]`（本宫命中的白名单格局名）。
      - `tenStemPattern.type` 对原字典 `type: '大凶'` 的映射固定为 `'需留意'`（前端标签显示 `吉 / 平 / 凶 / 需留意` 四档色阶，不出现「大凶」字样）。
      - 原有 `pattern` 字段保留用于九宫格主干下方的兼容展示，内容改为 `tenStemPattern.name`（格局专名，未命中时为空串），不再展示原始「干+干」拼接；`god` 统一存天八神，`earthGod` 存地八神，中五宫两者均为 `-`。
    - `QimenAnalysisBaseResult` 与 `chartMeta`：
      - 顶层新增 `schemaVersion: 2`、`juMethod`、`timeKongWang`（时空地支如 `戌亥`）、`dayKongWang`（日空地支如 `午未`）、`stance: { level: 'favorable' | 'neutral' | 'cautious'; label: '偏顺' | '中性' | '偏阻'; reasons: [string, string, string] }`；**删除 `score`**。
      - `chartMeta` 删除存繁体方位串的 `jiaziXunkong`（或改为兼容存 `timeKongWang` 的同值地支文本，前端统一改读顶层 `timeKongWang` 与 `dayKongWang`）。
16. **九宫格与单宫详情 UI**（改 UI 前必读根目录 `DESIGN.md`）：
    - 顶部信息卡并列展示「时空（XX · 落宫）+ 日空（XX · 落宫）」；时间卡同时说明「北京时间判节气，真太阳时定日时柱，子初 23:00 换日」与起局法名称。
    - 九宫格主卡片：保留星/门/天八神/天盘干/地盘干、值符值使、马星；新增「空（时空）/刑/墓/迫」微型警示徽章与坤二寄干角标（显示 `jiGanStem`）；**不在主卡片放暗干与地八神**。移动端点击热区 ≥ 44×44。
    - 单宫详情面板：沿用并扩展结果页现有的 `QimenPalaceDetailPanel`（现网点击宫格下方/旁侧展示的详情面板，方案原称「详情抽屉」统一更名为「单宫详情面板」，以区别于追问抽屉 `QimenFollowUpDrawer`）。展示：暗干、地八神、时空+日空状态、主干十干克应（白话）、寄干十干克应（若有寄干且与主干不同）、刑/墓/迫标签、本宫命中的白名单格局与运筹格（含白话说明），并提供「追问此宫」按钮透传 `focusPalace: cell.luoshu`。

### 五、断语发布门槛、旧档案与死链路清理

17. **断语发布门槛（对齐 ADR-0093 第 11、13 条）**：
    - **样稿定稿**：先出 20–30 条核心样稿（覆盖三档定调与依据句式、81 组克应中吉/平/凶各代表条目、白名单格局与三分区模板）交产品负责人定稿文风锚点，写入审查代理基准。
    - **新增 `qimen-reviewer` 子代理**：新建 `.claude/agents/qimen-reviewer.md`（只审不改生产源码），审校全部上线断语条目与随机拼装结果。
    - **机器检查（进单测/脚本）**：
      - **禁用词表**（以八字禁用词为基线 + 奇门扩展词）：`改运、化解、注定、算命、占卜、必定、一定会、绝对、亡、绝症、癌、血光、牢狱、转运、消灾、必凶、大凶、极凶、百事皆凶、死罪、车折马死、家败人亡、盗贼横行、必发、必亏、大吉`；单字「死」**除固定术语「死门」外一律禁用**（如「死罪、必死、断生路」禁用；提到八门「死门」允许）。同时禁「腾蛇」「滕蛇」「上吉」「大吉」「下下」。
      - 81/81 十干克应覆盖完整、白话正文非空且字数在约定区间（如 20–60 字）；
      - 白名单代码规则与展示条目双向覆盖（白名单每一项都有对应断语与单测，不在白名单内的条目不得出现在 `patterns`）；
      - 随机生成 1000 个盘（含三起局法、七分类）跑合成器：三分区与 `stance.reasons` 全部通过 Zod schema 校验、`reasons.length === 3`、无空字符串、无超限，统计同分类下 `strategyOverview` 组合重复率并输出报告。
18. **旧本地档案静默清理（位置更正）**：
    - 清理函数必须写在 `apps/web/src/stores/history-store.ts` 的 persist `merge` 流程中（紧邻 `cleanLegacyZiweiItems`、`cleanLegacyBaziItems` 之后），新增纯函数 `cleanLegacyQimenItems`：`item.subType === 'qimen'` 且 `item.reportData?.schemaVersion !== 2` 即剔除，完全静默（`legacyCleanupNoticeCount` 不因此增加）。**写在 `qimen-history.ts` 里不会在水合时执行，禁止只写在那里。**
    - 保存新档案时，`saveQimenHistoryRecord` 必须把 `schemaVersion: 2` 写在 **`reportData` 顶层**（与紫微、八字完全一致），不能只放在 `reportData.baseResult.schemaVersion`（否则下次水合会被误删）。
    - 守卫测试必须断言：`bazi`（新版 v2）、`bazi-compatibility`、`ziwei`（新版 v2）、星座（`astrology` 或现网实际 `subType`）及不带 `schemaVersion` 的其他学科记录全部保留，只清 `subType === 'qimen'` 且非 v2 的记录。
19. **死链路前移到 P1 同批物理删除（取消独立 P3）**：首屏切到同步 JSON 的同一变更中直接删除，不留无调用方的旧路由与 mock 旧队列的僵尸测试。
    - 删除路由目录：`apps/web/src/app/api/destiny/qimen/analyze/status/` 与 `apps/web/src/app/api/destiny/qimen/analyze/sections/`（含各自测试）。
    - 删除 Redis 存储：`packages/redis/src/qimen-analysis-store.ts` 与 `apps/web/src/lib/destiny/qimen-analysis-store.test.ts`，清理 `packages/redis/src/index.ts` 对应导出。**保留 `WorkerHeartbeatStore`**（`apps/worker/src/index.ts` 自身仍上报心跳）。
    - 删除队列与 Worker 消费端：`packages/queue` 里只有 `qimenBaseQueue` 与 `qimenSectionQueue` 两个奇门队列（`queues.ts`、`jobs.ts`），无其他业务使用。清理所有 `@repo/queue` 依赖（`apps/web/package.json`、`apps/worker/package.json`、根 `package.json` / `pnpm-lock.yaml` / `turbo.json` 引用一并检查），将 `packages/queue` 空包移除；删除 `apps/worker/src/workers/qimen-base.ts`、`qimen-section.ts`、`qimen-section-processor.ts`、`qimen-section.test.ts`。**`apps/worker` 服务本身保留**：`maintenanceWorker`、配额账本对账（`reconcileBilling`）与心跳继续运行。
    - 删除共享层废弃 LLM 编排与测试：`packages/shared/src/qimen-prompts.ts`、`packages/shared/src/qimen-analysis.ts` 中所有首屏 LLM 调用/提示词/schema 常量（把 `qimen-types` 与 `qimen-schema` 的导出改为在 `packages/shared/src/index.ts` 直接导出），清理 `qimen-dunjia` 依赖（**保留 `lunar-javascript`**，`lunar-calendar.ts` 仍在使用）及 `packages/shared/src/types/` 下只服务 `qimen-dunjia` 的声明（若有）。重写 `start/route.test.ts`、`model-upstream-protocol.test.ts` 中针对奇门队列与心跳的测试断言。全仓 grep 验收 `qimen-dunjia`、`qimenBaseQueue`、`qimenSectionQueue`、`QimenAnalysisStore`、`qimen-prompts` 为零残留（历史 ADR 与 plan 文档除外）。
20. **验收证据口径（诚实表述）**：
    - 28+ 例对抗样本（含 2000 立春 4 城 6 时矩阵、晚子时跨元、夏令时、寄宫、伏吟反吟、残元补局、茅山 120h/240h 边界、置闰闰奇与接气窗口）跑：
      1. **10 项数学不变量**（不变量断言要对照规则定义独立书写，不只复抄实现循环）；
      2. **关键字段显式断言**：`zfGongRaw`（旬首仪原始宫）、`sgGongRaw`（时干原始落宫）、`zsGongRaw`（值使未寄前宫）、四柱干支、旬首、三元、局数、时空与日空——其中涉及「置闰日界与符头按真太阳时 23:00 换日」改口径的样本（如原 T07、T27 等晚子时样本）**必须按新口径重新生成期望值，不得直接沿用旧 `02-dataset.json` 的 ref 值**；
      3. 2020–2028 年 228 个置闰周期连续性回归；
      4. 首屏与追问「同一组输入重算盘面结果深度全等」测试；
      5. 字典完整性与禁用词测试（`tenStemPattern` 81/81、白名单覆盖、零禁用词、零「腾蛇」、1000 盘无空缺）。
    - 报告里只能表述为「与同口径独立规则脚本核对一致 + 不变量通过」，**不得写成「经外部权威软件 28/28 真值验证」**（`zsGongRaw` 等参照本身出自同一套飞步算法公式，属于回归基线而非外部真值）。

## 取代

* ADR-0090 第 1 条中「模型 `deepseek-flash` 用于奇门首屏解读生成」的部分：奇门首屏改为本地断语库与规则确定性生成，模型只用于奇门追问。
* ADR-0092 第 5 条「农历转公历 → 夏令时 → 真太阳时 → 排盘」对奇门的统一口径：奇门改为双时钟（北京标准时间判节气与年月柱，真太阳时定日时柱）。
* 原方案 `docs/plans/2026-12-25-qimen-zero-ai-first-screen-plan.md` 中与本决策不一致的条目：新增 `standardTime` 字段、在 `qimen-history.ts` 清旧档案、56 条格局双向覆盖、「值使一律从 5 宫起数」、拆补三元按天数切、置闰按北京时 23 点切日界、独立 P3 才删异步设施、`zhi_fu_ke_ying.json`/`ba_shen.json`/`ge_ju_duan_yu.json` 入库、`qimenChart` 等旧追问描述（原方案已写服务端重算，本条确认细化契约）。原方案文件同步改写为与本 ADR 一致。

依据：2026-12-27 产品负责人逐项问答拍板及 advisor 终审。

## 备选方案与代价

* **继续用 `qimen-dunjia` 只修补定局**：定局按 5 天切元与字段反转、繁体空亡、缺地八神/暗干/寄干/刑墓迫在库内难以根除，还要长期维护 `@ts-nocheck` 与补丁层。放弃。
* **整库移植 `bigfishmarquis-qimen` 或其他开源奇门库**：6 套实测无一过 28/28（最高 25/28，被审字典库本身仅 6/28 且内核字段反转）；许可证、未声明依赖与内核对局不可靠。放弃；只按 MIT 协议复用其两份静态 JSON 的专名与结构化条件并附许可证。
* **保留首屏 AI 或加 `mode: 'local' | 'ai'` 开关**：首屏仍需 Worker 心跳、Redis 轮询与三路模型费用，长期维护两套解读代码。放弃。
* **三档态势引入完整旺相休囚死权重或多个分类多用神加权**：无外部基准验证权重，且感情分男女、戊与生门分宫会出现自相矛盾。改为唯一主用神宫 + 用户可见硬要素计分。
* **照搬 56 条格局断语「一一对应、双向覆盖」**：字典条件含错且与十二长生墓冲突。改为核心白名单 + 显式剔除清单。
* **复用八字 `AICoPilotDrawer` 支持多学科**：该组件硬编码 `discipline: 'bazi'`、`baziBasis` 与大运聚焦及八字本地记忆，改造易回归破坏已验收的 ADR-0093。改为仿紫微独立抽屉。
* **主 CTA 一点击即自动发 `question.description` 扣费**：表单描述常是背景陈述而非明确提问指令，自动扣费可能答非所问。改为打开抽屉预填待确认发送。
* **保留 `outputStyle` 与 `focus`**：零 AI 规则模板无法兑现「专业/通俗」两种文风，「短期/长期」在时家问事局也难有确定规则含义，会成为第二个「虚假日家选项」。下线。
* **允许 `longitude: null` 按东经 120° 兜底**：真太阳时经度错则时柱、旬首、值符值使全盘皆变。与八字 ADR-0093 一致强制城市库经纬度。
* **死链路留到 P3 再删**：P1 合并后旧 `status`/`sections` 路由与队列已无前端调用，却要继续维护 mock 旧队列的测试。前移到 P1 一次删净。

## 后果

* 排盘结果与旧版全面不同（定局、寄干、值使落点、空亡、入墓等）。因产品尚未上线、无真实用户，按 `schemaVersion !== 2` 静默删除旧奇门档案不可逆但影响可控；误删其他学科由守卫测试阻断。
* 十干克应与部分格局统一采用「十二长生阳顺阴逆入墓」（乙墓在乾六），与传统部分排盘软件按「乙未墓在坤二」或五行墓显示入墓的结果不同；页面与断语内部自洽，不兼容他派软件逐宫对照入墓标签。
* 拆补、茅山、置闰三法收敛为自研纯 TS 内核，需由本项目长期维护 `tyme4ts` 升级后的历表回归测试（尤其是冬至索引与 ΔT 变化）。
* `packages/queue` 物理移除会改动 `pnpm-lock.yaml`、workspace 引用与 `apps/worker` 启动配置；`apps/worker` 仍需部署用于配额账本对账与维护任务（首屏零 AI 只是不再依赖它，不是删掉整个 Worker 服务）。
* 断语正文虽经白话重写、负责人定稿样稿与 `qimen-reviewer` 审查，仍无命理行家逐字背书；81 组重写与模板撰写是 P0/P1 工作量中不可省略的一部分。
* `CLAUDE.md` 首段「合盘与奇门、星座仍按各自链路」的奇门表述，以及奇门首屏走 Worker 的文档描述，须随实现更新为「奇门首屏零 AI，追问才调用 DeepSeek」。
