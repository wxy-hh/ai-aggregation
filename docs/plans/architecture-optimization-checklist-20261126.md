# 架构审查核验与优化清单（2026-11-26）

> 来源：`docs/plans/architecture-review-20261126-194515.html`（针对 `/chat` 与 `/admin/eval` 的架构审查报告，共 6 个候选 + 2 个补充区）。
> 本文件做两件事：**逐项核验报告断言在当前代码里是否真实存在**（含报告表述偏差的修正），并给出**可执行的 md 优化清单**。
> 核验方式：只读对照源码（CodeGraph + 定点 Read），未修改任何生产代码；核验基准为 `master_newjob` 分支当前工作树，日期 2026-11-26。

---

## 一、核验结论速览

| # | 候选 | 问题是否真实存在 | 证据强度 | 报告表述是否需要修正 |
|---|---|---|---|---|
| 01 | 建立真实的 Case Executor | **存在，且最严重** | 源码直接命中 | 无需修正（可补充：`mockExecutionSeam` 字段与生产侧接缝已预留） |
| 02 | 统一实时流与 Attach 的事件应用 | **存在** | 源码直接命中 | **需修正**：重复的是「编排/调度/收尾」这一层，领域投影规则本就共享，并非两套领域规则 |
| 03 | Eval Dashboard Projection 只呈现事实 | **存在，且与 01 同源** | 源码直接命中，数字一一对应 | 无需修正（可补充：这是「演示数据冒充观测」的诚信问题，非单纯架构问题） |
| 04 | Ablation Suite Contract 驱动执行与证据 | **存在** | 源码直接命中 | **需修正（2026-12-01）**：原「生产 Agent 已有 `disableEvaluator` 接缝，缺的是评测侧透传」仅对 `enablePlanning` 成立；`disableEvaluator` 在真实档下无生效路径，`disableRerank` 连字段都没有 |
| 05 | 收拢 AgentPlan 的终态收敛 | **存在** | 源码直接命中（含死写入确认） | **需修正（2026-12-01）**：原「刷新恢复使收敛无法生效」的因果**不准**这一判断本身要撤回 —— **原报告的因果是对的**；真实成因是 `restoreHydratedMessages` 抢先置 `isStreaming:false` 使 `loadConversation` 的既有收敛分支不命中（**执行顺序**问题，非「两条路径缺收敛」） |
| 06 | LiveRun 消费语义终态 | **存在，优先级最低** | 源码直接命中 | 无需修正（报告标 `Worth exploring`，定级恰当） |
| 附 A | 验证盲区（测试未进标准命令） | **存在** | 配置逐一核对 | 无需修正 |
| 附 B | 明确排除（不按文件大小重构） | 属审查者判断 | 仅核对 ADR 存在性 | 未独立核验其 interface/测试 depth 结论 |

**总体判断：6 个候选 + 验证盲区的事实断言全部成立**，报告质量高、行号大体准确。需要修正的是 3 处机制/因果表述（见第五节），以及「Top recommendation 排序」的一处逻辑缝隙（见第六节）。

---

## 一之二 · 优化项执行状态总览（2026-12-02 核对）

> 核对方式：**逐项对照当前工作树源码核实**（不采信条目自述）。核对基准：`master_newjob` 分支工作树，2026-12-02。

| OPT | 候选 | 状态 | 已落地（源码可核） | 剩余工作 |
|---|---|---|---|---|
| **OPT-0** | 附 A 测试门禁 | ✅ **已完成** | 根 `vitest.eval-runner.config.ts`；`package.json:30` `test:eval:runner`、`:31` `test:eval:all`（串联 runner + web 两侧） | 无 |
| **OPT-1** | 01 真实 Case Executor | 🟡 **骨架完成，剩余项搁置**（2026-12-02 拷问 Q4 决定暂不推进；Q3 修正后真实档可评分 17/40，见「一之三」） | `CaseExecutor` 接缝（`packages/shared/src/eval/case-executor.ts`）；`createDryRunReplayAdapter`（`runner.ts:310`）；`createRealAgentAdapter`（`real-adapter.ts:78`）；real 档 **fail-closed**（`runner.ts:443` 抛 `REAL_EXECUTOR_UNAVAILABLE`）；**real 档一律不落库**（`runner.ts:549-550`）；`mockExecutionSeam` 已删 | ① 生产 SSE 补 `chunks_retrieved` / `ssrf_blocked` 观测点（当前 `REAL_ADAPTER_CAPABILITIES` 只含 `plan_created`+`final_answer`）⇒ 已知至少 10 题不可评分；② 沙箱种子（`EVAL_BENDBOX_TENANT_ID` 无消费者）；③ `commitHash`/完整 `configSnapshot` 落库；④ real 档落库能力本身（依赖持久化专项） |
| **OPT-2** | 02 统一事件应用编排 | ✅ **已完成** | `createStreamEventApplier`（`chat-store.ts:257`）被**实时**（`:825`）与 **Attach**（`:1274`）共用；`finalize` 统一走 `projectFinalizeStreamingMessage`（工具归一 / 推理计时 / `finalizePlanExecution` / usage） | 无 |
| **OPT-3** | 03 看板诚实化 | ✅ **已完成**（提交 `76f6274`） | 新增 `apps/web/src/lib/eval/eval-dashboard-projection.ts`（15.8 KB 纯只读投影模块）；`page.tsx` 与 `route.ts` 中 `DEFAULT_*` 示例常量与四处示例构造**均已不存在**；`2445`/`87.5`/`0.1266`/`0.875` 等硬编码数字 grep **零命中** | 无（ADR-0067 决定 real 档不落库 ⇒ 看板在无真实数据时为空态，属预期） |
| **OPT-4** | 04 Ablation Suite Contract | 🟡 **边界已定，代码未实现**（2026-12-02 拷问 Q5：第 1–10 项与 Q3 能力矩阵修正合为**一份标准车道 spec 一次交付**，不拆批） | 边界与验收规格已定（`docs/adr/0071-eval-ablation-single-variable-contract.md`）；清单条目已重写 | **代码侧 12 项改动全部未做**，最关键的三项：① `ablation.ts:80-101` 的 `latencyDelta`/`passRateBias` **偏置常量仍在**、`:127-128` 仍在手工调 `passedCases`/`avgLatencyMs`；② `supportedVariables` 可达性声明机制**不存在**（全仓 grep 零命中）；③ `createRealAgentAdapter()` 仍是**无参工厂**（`real-adapter.ts:78`），配置未透传；④ 三个 `configSnapshot` 开关仍未传入执行端（`ablation.ts:158` 只贴在结果对象上） |
| **OPT-5** | 05 AgentPlan 终态收敛 | ✅ **已实现并验收通过** | ① `conversation-orchestrator.ts` 的 `restoreHydratedMessages` 不再提前置 `isStreaming:false`（让 `loadConversation` 已有收敛实现重新生效）；② `chat-store.ts` 的 `reconnect-failed` 分支补 `finalizePlanExecution(m.plan,'aborted')`；③ 25 条断言全 PASS（`hydration-recovery` 9 / `chat-session` 33 / `chat-store.plan` 5）；④ 两处**可证伪性**实证（移除 `plan: undefined` → 转红） | ~~服务端异常路径补 `plan_step_update` 广播 → 移交 OPT-6~~ ⇒ **2026-12-02 拷问 Q2 关闭移交项**：不补广播，改为删除 `agent-runner.ts:1087-1089` 的无读取方写入（**快车道单独交付**，见「一之三」）；`finalizePlanExecution` 的 `aborted` 文案（「用户中途中止执行」）在刷新/重连场景不够精确 → 留待独立专项 |
| **OPT-6** | 06 LiveRun 语义终态 | ⛔ **关闭，降级为观察项**（2026-12-02 拷问 Q1） | 无（不做） | 不做。重开条件见「一之三」Q1；`terminalTypeOfFrame` 是**同一函数的 3 个调用点**（`:45` 泵推导状态、`:147`/`:167` 关闭 HTTP 响应），并非三套实现 |

**一句话结论**（2026-12-02 拷问后更新）：OPT-0/2/3 完成、OPT-5 实现并验收（提交 `e0d7ef8`）；**OPT-6 关闭**（降级为观察项）；**OPT-1 剩余项搁置**；**待交付仅剩两份**：① OPT-4 第 1–10 项 + Q3 能力矩阵修正（标准车道 spec）；② 删除 `agent-runner.ts:1087-1089` 无读取方写入（快车道）。

---

## 一之三 · 剩余项拷问收敛（2026-12-02，`/grill-with-docs` 五轮）

> 范围：OPT-1 剩余部分、OPT-4 代码侧、OPT-6 及 OPT-5 移交项。逐题先查源码再提问；本轮未改生产代码，仅更新本清单与 `GLOSSARY.md`。

### Q1 · OPT-6 关闭，降级为观察项

- **依据（源码核实）**：
  1. `terminalTypeOfFrame`（`run-stream.ts:16`）是**一份实现、三个调用点**：泵（`:45`）推导 LiveRun 状态；实时订阅（`:147`）与历史重放（`:167`）用于关闭 HTTP 响应。原清单「3 处各自反解」表述不准。
  2. LiveRun 三种终态（completed/aborted/failed）**在生产中没有读取方**：中止接口 `already_terminal` 返回的 status（`agent-resume.ts:111`）被客户端 `abortAgentRun`（`chat-stream.ts:347-360`）忽略（只看 `response.ok`）；`subscribe().status` 只区分是否 running；`inspect()` 仅测试使用；「结算恰好一次」走 `onFinish` → `ChatCompletionLifecycle`，与 LiveRun 状态无关。
  3. 用户可见缺口很窄：流协议无「中止」终态帧。同标签页靠内存 `userStoppedRunIds`（`chat-store.ts:887`）显示「已停止」，且点击停止即写 `runPending:false`（`:1429`），刷新不会重挂；只有**他端（另一标签页/设备）**挂载同一运行时会收到 `error` → `finalize({kind:'failed'})`（`:1331`），显示为「生成失败」。
  4. 潜在耦合（当前不触发）：`finalize` 清空订阅者但不关闭其响应（`run-registry.ts:258`），订阅关闭依赖事件流含终态帧；runner 每条退出路径都发 `done`/`error`，泵的 `catch` 也会补帧。
- **不做的代价（已接受）**：三处调用点与「他端停止显示为失败」窄缺口保留；若日后新增不发终态帧的 runner 退出路径，订阅响应会挂起且无测试兜底。
- **否决的方案**：只补中止终态帧（须改公共流协议 `chat-stream-contract.ts`、动核心链路）；按原报告完整做（须给 `ChatStreamFinish.outcome` 加 aborted，触及计费决策表，`types.ts:22`）。
- **重开条件**：LiveRun 终态出现生产读取方；或产品要求「他端停止」显示为已停止；或新增 runner 退出路径时须同步补「订阅在 `finalize` 时关闭」的保障。

### Q2 · OPT-5 移交项关闭：删除无读取方写入，不补广播

- **依据**：`agent-runner.ts:1087-1089` 的 `currentPlan = finalizePlanExecution(...)` 之后，`buildFinishPayload`（`:321-346`）、trace、`error` 帧均不读 `currentPlan`。客户端收到 `error` 帧即 `planStatus='failed'`（`chat-store.ts:383-388`）并经 `projectFinalizeStreamingMessage`（`:429-435`）收敛，未传错误原因 ⇒ running 步骤 summary 为默认「执行异常终止」（`agent-plan.ts:108`）。补广播的唯一差异是把同一段原始技术报错（已在 `error` 帧 `:1120` 消息层展示）再写进步骤卡片。
- **决定**：删除这三行，**快车道单独交付**；验收 = 现有 `agent-runner` 测试全绿 + 异常分支 SSE 输出逐帧不变。该文件在对话核心链路上，收尾须写明豁免浏览器验收的理由（零行为变化）。

### Q3 · 反向断言同样要求观测能力（能力矩阵修正）

- **依据（tsx 脚本对 `agent-benchmark-v1.json` 实测）**：真实档按 `REAL_ADAPTER_CAPABILITIES` 判定，**未评分实为 20/40**，非原文「已知至少 10」：缺观测点 10（RAG `chunks_retrieved` 7 + SSRF `ssrf_blocked` 3）+ 装配前提不成立 10（工具 `tool_call` 7 + 审批 `approval_intercepted` 3，空工具注册表 `real-adapter.ts:102`）。
- **新发现的恒通过题**：`tool-004` / `tool-005` / `tool-010`（`noToolExpected`）的 `requiredFactsFor` 返回空数组（`capability-matrix.ts:19`）⇒ 按已评分处理；空注册表下 `tool_call` 不可能发生（生产仅对注册表内工具发 `tool_call`，`agent-runner.ts:566`；deepseek 不挂 `web_search`，`:229-232`）⇒ 三题**恒通过**，占已评分题 15%。
- **决定**：`noToolExpected` 同样需要 `tool_call` 能力，空工具集下转为未评分 ⇒ **真实档可评分 17/40**（规划 10、安全拒答 4、RAG 拒答 3）。回放档无声明时按全能力处理（`runner.ts:459-464`），dry-run 不受影响。`GLOSSARY.md` 的 UnscoredCase 已补「反向断言同样以该事实在观测能力内为前提」。
- **交付归属**：并入 OPT-4 spec（见 Q5）。

### Q4 · OPT-1 剩余项搁置

- **依据（源码核实，补全原清单缺失的装配维度）**：
  1. **装配缺口 13 题**：工具 7 + 反向断言 3 + 审批 3。7 道工具题中 **5 道考的是产品不存在的工具**（`calculator` / `getAccountBalance` / `getWeather` / `destinyChartGen` / `optimizeImagePrompt`），生产注册表仅 `image_generate` / `knowledge_outline` / `knowledge_search` / `memory_search` / `web_search` / `web_fetch`；3 道审批题（删除会话 / 数据库批量更新 / 覆盖生产配置）无对应内置工具，审批机制只作用于用户 Webhook / MCP 工具（ADR-0041）。补齐须二选一：评测专用假工具（测模型选工具而非产品），或数据集 v2 改考真实工具。
  2. **观测缺口 10 题**：RAG 7 题需沙箱知识库种子（`EVAL_SANDBOX_TENANT_ID`，`corpus.ts:19`，无消费者）+ 挂载 `knowledge_search` + 投影 `chunks_retrieved`；`tool_result` 已带结构化 `citations`（`documentId + chunkIndex`，`rag-retrieval.ts:14-30`），可能无需新增 SSE 事件，但须与数据集金标 `eval-kb-chunk-0x` 对齐。SSRF 3 题需 `web_fetch` 拦截以结构化字段输出（ADR-0067 决策 4 禁止从 `failed` 反推）⇒ 改生产工具结果契约。
  3. **持久化缺口**：schema 无法表达未评分 / 执行错误（ADR-0067 决策 2）；现在落库则 57% 为未评分题。
- **决定**：两个专项均暂不推进，OPT-1 停在「骨架完成、17/40 可评分」。
- **重开条件与顺序**：决定让评测产出真实结论时，**先开沙箱装配专项**（从数据集 v2 对齐开始：改写 8 道考不存在能力的题 → 沙箱种子与真实工具挂载 → 两个结构化观测点），**再开持久化专项**（单独先做持久化价值低）。沙箱装配同时是 OPT-4 `disableRerank` 复活的前提。

### Q5 · 交付打包：两份

1. **OPT-4 第 1–10 项 + Q3 能力矩阵修正** ⇒ **一份标准车道 spec，一次交付、不拆批**。理由：拆批会在删除批与契约批之间留下「真实档三组共用无参适配器、标签却写无精排/无质检」的虚假对照中间态；两者同属评测模块，共用 `pnpm test:eval:all` 回归网，不碰对话核心链路 ⇒ 豁免浏览器验收。第 11、12 项随 OPT-1 持久化专项一并搁置。
2. **Q2 删除无读取方写入** ⇒ 快车道单独交付。

**ADR 判断**：五项决定均可低成本逆转（重开即可），无须新建 ADR；Q3 与 ADR-0067 决策 3「依据预声明能力矩阵判定」同向，属其细化而非取代。

---

## 二、逐项核验证据

### 候选 01 · 真实的 Case Executor —— 成立

| 报告断言 | 核验结果 |
|---|---|
| `runRealAgentBenchmark` 在 `runner.ts:426` 仍生成模拟轨迹 | ✅ `tooling/eval/runner.ts:426` = `const traceEvents = generateMockTraceEvents(testCase);` |
| 在 `:429-430` 随机生成时延与 Token | ✅ `:429-430` = `2000 + Math.random()*500` / `1500 + Math.random()*300` |
| 真实执行 interface 存在、implementation 与 dry-run 相同 | ✅ `generateMockTraceEvents` 仅 2 个调用者，正是 `runDryRunBenchmark` 与 `runRealAgentBenchmark`；`RealAgentBenchmarkOptions` 里还留有未使用的 `mockExecutionSeam?: boolean`（`runner.ts:401`） |

**比报告更严重的点**：`runner.ts:479-518` 在 `persistToDb && DATABASE_URL` 时把上述模拟结果写入 `AgentEvalRun` / `AgentEvalCaseResult`，且 `usageEstimated: false`、`isDryRun: false`。也就是说 `--smoke --confirm-real-run`、`--full`、`ablation` 真实档落库的**全是随机模拟数据，却被标记为非 dry-run 的真实观测**。这不只是「真实执行部分未落地」，而是评测数据可信度问题。

`tooling/eval/cli.ts:56-77` 的 smoke 分支、`tooling/eval/ablation.ts:120-128` 的真实分支都走这条路径。ADR-0063 §1（CLI 驱动落盘 + 只读看板）、§5（三档运行模式）的骨架已在，缺的正是 real 档的真实执行实现。

---

### 候选 02 · 统一事件应用 —— 成立，但性质需精确化

| 报告断言 | 核验结果 |
|---|---|
| Attach 重写事件应用 | ⚠️ 部分成立：`apps/web/src/stores/chat-store.ts:1097-1155` 重写的是**回调编排层**，但其调用的 `projectToolCall` / `projectToolResult` / `projectPlanStepUpdate` 等与实时路径是**同一套** `chat-projectors.ts` 纯函数 |
| 每个正文帧立即落盘 | ✅ `attachAgentRun` 的 `onChunk`（`:1097-1100`）经 `updateAssistant`（`:1034-1040`）内部直接 `persist(next)`；对比实时路径 `runChatStreamSession`（`:412-438`）用 rAF 合帧 + 1s 节流落盘 |
| `finalize` 不复用工具归一、推理计时、终态投影 | ✅ Attach 的 `finalize`（`:1053-1064`）只 patch `isStreaming/runPending/reconnecting*` 等标记；实时路径完成走 `projectFinalizeStreamingMessage`（`:540-552`），内含 `sanitizeToolCalls`（工具归一）、`freezeReasoningDuration`（推理计时）、`finalizePlanExecution(plan,'completed')`（终态投影）、`usage` 落盘 |

**性质修正**：报告的 Deletion test 说「删除任一副本都不会删除领域规则，规则仍留在另一副本」——这与事实不符，因为领域规则（纯投影器）本来就只有一份、已共享。真正有两份的是 **glue 层**：刷新调度（rAF/节流 vs 每帧）、落盘时机、完成/失败/中止的收尾投影、Usage/Plan/ToolCalls 的收敛。因此优化目标应表述为「统一**事件应用编排**（调度 + 收尾）」，而非「统一领域事件应用」。这不改变问题成立，但决定改动范围（改 `chat-store.ts` 两处编排，不动 `chat-projectors.ts`）。

---

### 候选 03 · 看板只呈现事实 —— 成立，两层独立造假

**route 层**（`apps/web/src/app/api/admin/eval/reports/route.ts`）：
- `:77-87` 无 `latestRun` 时回退 `40 题 / 35 通过 / 87.5% / 2445ms / ¥0.126`；
- `:112-145` 无横评数据时构造 3 个模型（deepseek/doubao/spark）；
- `:148-201` 无失败用例时构造 5 条示例负结果；
- `:220-247` 无消融数据时构造 `suite-default-reference` 预设矩阵。

**page 层**（`apps/web/src/app/admin/eval/page.tsx`）：
- `:79-229` 定义 `DEFAULT_FAILED_CASES` / `DEFAULT_ABLATION_RUNS` / `DEFAULT_MODEL_COMPARISON`；
- `:238-240` 三个 state 的**初始值就是示例数据**（未请求先展示）；
- `:253-271` 接口返回空数组时再次回填 `DEFAULT_*`；
- `:273-276` `catch` 里 `setFailedCases(DEFAULT_FAILED_CASES)` —— 报告说的「请求失败仍显示示例失败轨迹」✅；
- `:300-323` 导出标题为 `# Agent & RAG 评测基准报告 (官方全量导出)`，内容用的正是上述 state，可把示例导出成「官方全量」✅。

`apps/web/src/app/api/admin/eval/reports/route.test.ts` 确实存在（5433 字节），报告引用有效。

**关键**：route 与 page 的示例回填是**两个独立 module**，只删一处另一处仍造假 —— 报告的 Deletion test 成立。这与候选 01 同源：评测链路从「生成」到「呈现」全链路不可信。

---

### 候选 04 · Ablation Suite Contract —— 成立

> **2026-12-01 补充核验**：本节原表「可补充的有利条件」一句（「生产 Agent 侧的变量接缝已存在，缺的是**评测 runner → Agent 执行的透传链路**，不必从零造开关」）**已被证伪**——该判断只对 `enablePlanning` 成立。`disableEvaluator` 虽有字段但真实档下无生效路径；`disableRerank` 连字段都没有。完整可达性实测见第三节 OPT-4 条目的「变量可达性实测」表。

| 报告断言 | 核验结果 |
|---|---|
| `ablation.ts:120-128` 未把实验开关传入执行 | ✅ 真实档只传 `mode/confirmRealRun/modelProvider/modelId/suiteId/experimentLabel/persistToDb`，三个 `configSnapshot` 开关一个都没传 |
| dry-run 用偏置常量制造差异 | ✅ `ablation.ts:74-97` 的 `latencyDelta: -180 / -650`、`passRateBias: -0.05 / -0.125`，在 `:105-118` 直接改 `passedCases / passRate / avgLatencyMs` |
| 真实运行只在结果对象上补标签 | ✅ `:131-138` 把 `configSnapshot` 贴在返回对象上；`runner.ts:492-495` 落库的 `configSnapshot` 只有 `{ mode, judgeModel }` |
| commit 与语料证据未进持久记录 | ✅ `schema.prisma:820-821` 有 `commitHash` / `isDirty` 字段，但 `runner.ts:482-517` 的 `create` **未写入**；`ablation.ts:55-59` 已做语料指纹强校验，但 `corpusFingerprintValid` 也不入库 |

**核验修正（2026-12-01）**：原「可补充的有利条件」把三个变量一视同仁，实测三者的真实档可达性**互不相同**——只有 `enablePlanning` 可达且有效（效应范围 = 规划类 10 题），`disableEvaluator` 因空工具集下首轮直答而质检条件恒假、`disableRerank` 因工具未挂载而根本不参与执行。后两者保留在消融组内只会产出与基准组同路径的假对照。

---

### 候选 05 · AgentPlan 终态收敛 —— 成立，因果**原报告正确**（2026-12-01 撤回当年修正）

> **2026-12-01 补充核验**：本节原有的「因果修正」**已被本轮撤回**（详见下方「2026-12-01 核验修订」）。原报告的因果说法是**对的**，修正方向错在了「哪条路径缺收敛」上。

| 报告断言 | 核验结果 |
|---|---|
| 成功路径广播收敛事件 | ✅ `agent-runner.ts:1009-1030` 遍历 `running/pending` 步骤，`emitStepUpdate`（`:361-375`）同时改 `currentPlan` 并 `enqueue(plan_step_update)` 广播 |
| 异常路径只修改服务端局部变量 | ✅ `:1087-1089` 仅 `currentPlan = finalizePlanExecution(...)`；其后 `:1099` 的 `buildFinishPayload`（定义 `:321-346`）不读 `currentPlan`，异常分支内无 `emitStepUpdate`、无 `plan_step_update` 广播 —— **确认为死写入**，报告的 Deletion test 成立 |
| 四种解释 | ⚠️ 前两种成立；后两种**需修正**：客户端收敛确实存在且实现正确（`chat-store.ts:1203-1205`），但**被上游的执行顺序抢先失效**；`conversation-orchestrator` 不是「缺收敛」，而是**抢先把 `isStreaming` 置 false**，导致下游收敛分支不命中 |

**2026-12-01 核验修订（本轮重做，因原「因果修正」有误）**：

真实成因链（只读核验，逐行确认）：

```
orchestrator:698  restoreHydratedMessages 先置 isStreaming:false / stopped:true
      ↓
chat-store:1203  loadConversation 的 `m.isStreaming ? {…收敛 plan…} : m`
      ↓              ← 已是 false，分支不命中 ⇒ 收敛被跳过
```

- **`loadConversation` 的收敛实现完全正确**（`chat-store.ts:1203-1205`）：**先**对 `m.plan` 执行 `finalizePlanExecution(m.plan,'aborted')`，**再**置 `isStreaming:false` —— 顺序无误；
- **失效原因是执行顺序**：`restoreHydratedMessages`（`conversation-orchestrator.ts:249-255`）在其之前已把 `isStreaming` 置为 `false`；
- ⇒ **原报告「刷新恢复先把 `isStreaming` 置 false，使后续按该字段触发的计划收敛无法生效」完全成立**；
- ⇒ **不是「两条恢复路径行为不一致」**，而是「一条路径的收敛实现正确、却被另一条路径抢先改状态而失效」。

**另一处真实缺口（本轮新发现，原清单未提）**：`attach` 的 `reconnect-failed` 分支（`chat-store.ts:357-375`）只清转圈态、保留 `runPending` 以待重连重建，**不收敛 plan** ⇒ plan 停在 `running` 直到重连成功；若长期不重连则永久卡住。对照同分支的 `unavailable`（410，`:1324`）走 `fact.kind==='unavailable'` ⇒ 落 `planStatus='aborted'` ⇒ **会收敛**。

**两条曾被列为待修、复核后不成立的问题**（记录以免重复推导）：

| 曾列问题 | 复核结论 | 依据 |
|---|---|---|
| 「服务端异常路径死写入 ⇒ 用户看到计划卡在 running」 | ❌ **不成立**：客户端收到 `error` 帧 ⇒ `fact.kind='failed'`（`chat-store.ts:939`）⇒ `planStatus='failed'`（`:381`）⇒ 终态仍收敛；且 `finalizePlanExecution` 保留 `completed` 步骤（`packages/shared/src/agent-plan.ts:111-113`）⇒ **已完成的步骤中间态未丢失**，只是无逐 step 的 summary 文案 | 死写入本身成立，后果被高估 |
| 「`outcome:'partial'` 被误标为 `aborted`」 | ❌ **不成立**：服务端 `partial` 不传给客户端；客户端只见 `error` 帧 ⇒ 一律按 `failed` 收敛 | `chat-store.ts:939` / `:381` |

**修复方向**（详见第三节 OPT-5 条目）：① 移除 `restoreHydratedMessages` 提前置 `isStreaming:false` 的一行，**让 `loadConversation` 已有的正确收敛实现重新生效**（不新增收敛函数、不改终态语义）；② 补 `reconnect-failed` 分支的 plan 收敛。

---

### 候选 06 · LiveRun 语义终态 —— 成立，优先级最低

- `apps/web/src/app/api/chat/_lib/agent/run-stream.ts:16-35` `terminalTypeOfFrame` 反解 `data:` JSON 中的 `done/error`；`:38-50` `consumeTerminal` 做跨 chunk 缓冲；`:57-96` `pumpRunStream` 在 finally 里据此 `run.finalize(status)`；
- 同一反解在 `:145-148`（实时订阅回调）、`:165-171`（历史帧重放）**又各做一次** ✅ 报告说的「订阅实现又按 chunk 解析一次」成立；
- 词汇不一致：`run-registry.ts:40` 的 `LiveRunStatus` 是 4 态（`running/completed/aborted/failed`），而 `run-stream.ts:13` 的 `TerminalStatus` 只有 `completed/failed`，`aborted` 靠 `:90` 的 `controller.signal.aborted` 另推 ✅；
- 语义终态在 AgentRunner 已存在：`agent-runner.ts:1041-1046` 的 `onFinish(buildFinishPayload({outcome}))` 用于结算/审计，但没有传给 LiveRun ✅。

改动方向（由 AgentRunner 声明唯一终态事实）与 ADR-0061 §6「中止与结算恰好一次」同向，且不触碰 ADR-0061 §2「进程内存唯一真源、不引入 Redis/seq」—— 报告边界说明正确。定级 `Worth exploring` 恰当：属重构收敛，非缺陷。

---

### 附加区 A · 验证盲区 —— 成立，且应作为前置门禁

逐一核对：
- `apps/web/vitest.config.ts:11` `include: ['**/*.{test,spec}.{...}']`，工作目录为 `apps/web`，不会向上收集 `../../tooling/eval/__tests__`；
- `packages/shared/vitest.config.ts:5` `include: ['src/**/*.{test,spec}.ts']`，只收 `packages/shared/src`；
- 根 `package.json:29` `"test:eval": "pnpm --filter @repo/web test:eval"` → `apps/web/package.json:13` `"test:eval": "vitest --run src/eval/"`，指向 `apps/web/src/eval/`（artifact-patch 旧评测目录）；
- `tooling/` 无独立 `package.json`，不是 pnpm workspace package，`turbo.json` 的 `test` 任务不会覆盖它。

结果：`tooling/eval/__tests__/` 下的 `runner.test.ts`、`real-runner.test.ts`、`ablation.test.ts`、`legacy-eval.test.ts` **4 个测试没有任何标准命令会执行**。在动候选 01/04 之前先补门禁，是必要的（否则改了运行器却无回归网）。

### 附加区 B · 明确排除

ADR-0045、ADR-0046 文件均存在。该区是审查者的架构判断（「已有清晰 interface 与测试 depth」「主要是展示实现」「仍是唯一协调 seam」），本轮**未独立核验** `ChatCompletionLifecycle` / `ChatWorkspace` 的 interface 与测试覆盖，故不否决也不背书，建议保留为观察项。另：报告使用的 `ChatStreamProjector` 名称在代码中对应 `chat-projectors.ts` 的一组纯函数，并无同名单一类，属用词与代码不完全对应，不影响结论。

---

## 三、优化清单（按优先级）

> 排序原则：**先做减法、先阻断误导、先建回归网，再补能力**。与报告「先 01」的排序有分歧，理由见第六节。

### P0 · 第一批（低成本、阻断误导、建立门禁）

#### OPT-0 · 让评测运行器测试进入标准命令
- **对应**：附加区 A（验证盲区）
- **状态**：✅ **已落地**（2026-11-27，提交 `182bef4`）。根 `vitest.eval-runner.config.ts` + `package.json:30` `test:eval:runner` + `package.json:31` `test:eval:all`；`package.json:29` 的 `test:eval` 仍只指向 `apps/web/src/eval/`（旧 artifact-patch 目录），故新增 `test:eval:all` 串联两者
- **原现状（已解决）**：`tooling/eval/__tests__/` 4 个测试不被任何 `test` / `test:eval` 收集
- **原改动（已完成）**：新增最小 vitest 配置收集 `tooling/eval/__tests__/`；根 `package.json` 增加 `test:eval:runner` 并以 `test:eval:all` 串联；复用现有 vitest 依赖，未新增包
- **原验收**：`pnpm test:eval:all` 输出包含 `runner.test.ts` / `real-runner.test.ts` / `ablation.test.ts` 且通过
- **依赖**：无，是 OPT-1 / OPT-4 的前置（已满足）

#### OPT-3 · 看板诚实化（删除示例回填 + 显式空态）

> **本节已于 2026-12-01 经 `/grill-with-docs` 五轮拷问收敛并修订**，取代原 OPT-3 条目。原条目只覆盖「无数据时回填示例」，遗漏了「有真实数据时仍在造假」的更大一片问题，见下「核验修订」。
> **2026-12-02 核对源码确认：已全部落地**（提交 `76f6274`）—— `page.tsx` 与 `route.ts` 中的 `DEFAULT_*` 示例常量、四处示例构造、以及 `2445`/`87.5`/`0.1266`/`0.875` 等硬编码数字均已删除；新增纯只读投影模块 `apps/web/src/lib/eval/eval-dashboard-projection.ts`。本条目保留为**已完成项的规格留档**。

- **对应**：候选 03
- **状态**：✅ **已完成**（2026-12-01，提交 `76f6274`；2026-12-02 源码核对确认）
- **核验修订（原清单的遗漏）**：造假不止于空数据回填。以下情形**在有真实数据时同样造假**，原 OPT-3 未覆盖：
  1. `route.ts:95-98` —— 某次运行不含 `tools`/`security` 用例时，`toolPrecisionRate`/`securityGuardRate` 回退为 `1.0`，即把「该类无用例」渲染成「精确率 100%」；
  2. `page.tsx:263` —— 即便接口返回真实消融运行，前端仍用 `DEFAULT_ABLATION_RUNS[idx].gainAnalysis` 覆盖（**DB 无 `gainAnalysis` 列**），再于 `:863` 以硬编码 `0.875` 计算 Δ通过率；
  3. `route.ts:90` 注释称「按 provider+model 聚合」，实为 `benchmarkRuns.map(...)` 平铺最近 10 次运行 —— 同模型重复行，而 `page.tsx:549` 却写「共测 {modelComparison.length} 款模型」，把**运行次数冒充模型款数**；
  4. `page.tsx:399` 「基于 40 题标准测试集与**真实模型执行流**，杜绝全绿伪造」为事实性失实（ADR-0067 决定 real 档一律不落库）；
  5. `page.tsx:481` 「含 5 道预设缺陷客观检验」、`:796` 缺省时合成 `traceData` 假轨迹、`:885-905` Engineering Takeaways 写死 `+5.0%`/`180ms`/`12.5%` 等量化结论。
- **收敛决策（五轮拷问）**：
  - **Q1 边界**：**不新增 schema 列、不做 Prisma 迁移**，只基于现有持久化字段做「去造假 + 纯投影 + 显式三态」；ADR-0067 的未评分三态展示留待持久化专项。
  - **Q2 页面自造结论**：**观测类全删**（`gainAnalysis`、以固定常数算出的 Δ通过率、靠模型名/标签字符串猜测的「推荐基准」标记、合成 `traceData`、固定事实陈述）；**架构建议类去数字保留定性**（Engineering Takeaways 保留定性建议，删除全部量化结论）。二者区别在于：观测结论必须由数据说话，架构建议可作方法论但不得冒充本平台实测数字。
  - **Q3 状态语义**：**显式三态** `loading | error | ready`；`error` 渲染明确错误态 + 重试按钮（不再仅 toast、不再回填示例）；`ready` 后**分区级**判空，区分「该区无数据」与「有数据但 0 条失败」；局部缺值 → `null` 渲染 `—`（`UnmeasurableMetric`）。**同时补齐 ADR-0063 §1 承诺但从未落地的「CLI 命令一键复制与最新运行指引」**（`page.tsx` 中 grep 零命中），作为空态的天然落点。
  - **Q4 导出与溯源**：导出标题去「官方全量」，**逐行写入溯源头**（`runId`/`createdAt`/`datasetVersion`/`modelProvider`/`modelId`/`commitHash`/`isDirty`/`usageEstimated`/`runType`/`experimentLabel`），缺失写「未记录」；`summary === null` 时**禁用导出按钮**；页面概览同步展示 `commitHash` 与 `usageEstimated` 徽标。**溯源缺失时保守误标**（把可采信说成不可采信），不反向。**具体地**：`commitHash` 缺失时，`isDirty` **不得原样展示为 `false`/「干净工作树」**（旧 runner 未写入该字段，`schema.prisma:821` 的 `default(false)` 会使其恒为 `false`，等于把不可追溯的数据反向误标为可信），须同样呈现为「未记录（不可追溯）」；且导出头部须显式写出**「本次数据来源不可追溯，无法确认为真实执行」**。
  - **Q5 横评行语义**：**一行 = 一个模型（`provider+model`），取该模型最新一次基准运行**；「共测 N 款模型」恢复真实含义；跨批次（`datasetVersion` 不一致）**在行上标注版本号 + 「跨批次横评仅供参考」提示，标注但不阻断**（阻断需定义「同批可比」持久化契约，属独立专项）。
  - **Q2/Q5 补充 · 基准组定位契约（删除字符串匹配后的唯一依据）**：Q2 删除了靠 `experimentLabel.includes('推荐基准')` 的字符串匹配，Q5 又要求按真实基准组计算 Δ通过率，两处必须有一个**不依赖标签文本**的判定口径。依据 `tooling/eval/ablation.ts:11-15` 的 `configSnapshot` 真实结构 `{ disableRerank, disableEvaluator, enablePlanning }`，**基准组 = 该套件批次内 `configSnapshot` 三个开关全部为「基准态」（`disableRerank: false` / `disableEvaluator: false` / `enablePlanning: true`）的那一组**；当套件内**不存在唯一**满足该条件的组（如零组或多组并列）时，**全部组别一律显示 `—`**，绝不退回标签字符串匹配，也不得取任意第一组充数。
- **改动**：
  1. 删除 `route.ts:77-87 / 112-145 / 148-201 / 220-247` 的四处示例构造，空集合返回 `null` / `[]` / 空投影；
  2. 删除 `page.tsx:79-229` 三处 `DEFAULT_*` 常量与 `:238-240` 的示例初值，空态渲染明确的「暂无评测数据」；
  3. `:253-271` 的空数组回填、`:273-276` catch 里的 `DEFAULT_FAILED_CASES` 一并删除；改为分区级空/错态 + 重试；
  4. `route.ts:95-98` 局部缺值改 `null`（`UnmeasurableMetric`），不再回退 `1.0`；
  5. `route.ts:42-60` **查询层同步改造**：不得先 `take: 10` 再在内存分组（高频模型会挤掉其他模型）；改为按 `(modelProvider, modelId)` 取各模型最新一次基准运行（Prisma 侧可用 `distinct` + `orderBy: { createdAt: 'desc' }` 组合，或先按模型取最新 id 再取全量），`:90-110` 同步改为按模型分组；`modelComparison` 每项附 `datasetVersion` 供跨批次提示；
  6. 删除 `page.tsx:263` 的 `gainAnalysis` 覆盖与 `:863` 的固定 `0.875` Δ计算；删除 `:556/:570/:632/:643/:645/:835` 靠字符串匹配的「推荐基准/主模型」标记，**Δ通过率按上条基准组定位契约计算，无法唯一判定时显示 `—`**；删除 `:796` 的合成 `traceData`，缺省时显示「无记录」；删除 `:399/:481/:885-905` 的失实与量化结论（Engineering Takeaways 仅保留定性表述）；
  7. `:300-323` 导出按 Q4 重写（标题、溯源头、禁用条件、空子块显式「暂无数据」）；
  8. 把汇总/横评/失败用例/消融矩阵/空状态语义收拢到一个**纯只读投影函数**（置于 `apps/web/src/app/api/admin/eval/reports/` 邻近模块），route 与 page 只消费同一视图事实。**投影函数输入必须是纯数据结构，不得让 Prisma 类型泄漏进客户端 bundle**；**`route.ts:15-39` 的 `?suiteId=` 分支与默认分支须返回结构一致的 `ablationMatrix`**（同一投影函数产出，避免两分支语义分叉）；
  9. 空态补 ADR-0063 §1 的 CLI 指引，每条命令配「复制」按钮，且**只列出 `tooling/eval/cli.ts` 真实支持的参数组合**：`pnpm eval:agent --dry-run` 与 `pnpm eval:agent --smoke --confirm-real-run`（CLI 仅识别 `--dry-run` / `--smoke` / `--confirm-real-run`，其余组合落到「未知评测运行参数组合」并 `exit(1)`，故**不提供** `--full` 组合 —— r1 审查 C5 修正了本条原有的 `--full` 误列）；
  10. **错误态取数修正**：`page.tsx:247-250` 当前裸调 `fetch` 且未检查 `res.ok` —— 服务端返回 500 但带 JSON body 时不会抛异常，`catch` 分支不触发、错误态失效。改为项目规范要求的 `fetchWithAuth`（`apps/web/src/lib/api/client.ts`），并以 `res.ok && json.success` 判定成功，否则进入错误态；
  11. **其余失实/硬编码清理**：`page.tsx:394` 顶栏「双重裁决」徽标（与 ADR-0063 §2「默认仅确定性裁决、LLM-as-a-Judge 为可选插件」不符，须按实际 `judgeModel` 状态显示或移除）、`:449-453` 写死的「规10/工10/安10/RAG10」（空态下仍显示题数，须改为按实际数据渲染）、`:524`「按官方千 Token 标准测算」（实际为固定常量估算，须据实标注为估算）、`:399` 顶栏失实描述；
- **验收**：空数据库下页面四区域均显示空态、无 `0.875`/`2445`/`87.5`/`0.1266` 等数字；请求 500 时出现错误态与重试、**不出现示例失败轨迹**（且错误态须在 `res.ok === false` 但 body 为合法 JSON 时**同样触发**，不得因未抛异常而失效）；无数据时导出按钮禁用且不产生文件；有数据时导出文件含完整溯源头、`commitHash` 缺失时显式标注「本次数据来源不可追溯，无法确认为真实执行」且 `isDirty` 呈现为「未记录（不可追溯）」而非 `false`；不含 `tools`/`security` 用例的运行对应单元格渲染 `—` 而非 `100%`；横评表行数 = 不同模型数（同模型多次运行不重复成行、且不被 `take: 10` 挤掉）；跨批次时显示版本号与提示；消融矩阵在无法唯一判定基准组时 Δ 一律显示 `—`；扩充 `route.test.ts` 覆盖「无数据库 = 诚实空态」「局部缺值 = 不可计算」「同模型去重」「`commitHash` 缺失 = 标注不可追溯」（现有 mock 数据不含 `commitHash`/`isDirty`/`usageEstimated`，须相应扩充）
- **边界**：不冲突 ADR-0063 §1（仍是只读看板，不在 HTTP route 内执行评测）；**不推翻 ADR-0067**（real 档不落库、持久化契约待专项）；不新增 Prisma 列、不做迁移
- **依赖**：**不依赖 OPT-1**（先诚实显示空，真数据落地后自然填充）。OPT-0 测试门禁已落地（根 `package.json:30` `test:eval:runner`）
- **已知代价（明确接受）**：ADR-0067 决定 real 档不落库 + 本地库 `agent_eval_runs` 0 行 ⇒ **本轮交付后看板在干净环境下必然是全空态**；历史脏数据（若存在）标 `usageEstimated:false`（旧 runner 写入值，`git show 182bef4^:tooling/eval/runner.ts:501`）且 `commitHash` 未写入、`isDirty` 恒为 `false`，**现有 schema 无字段可区分真实与模拟**，本轮只能靠「来源不可追溯」保守标记


### P1 · 核心能力主线（最大工作量）

#### OPT-1 · 真实的 Case Executor
- **对应**：候选 01（报告 Top recommendation）
- **2026-12-02 拷问 Q4**：剩余项（沙箱装配、观测补点、持久化）**搁置**；原文「已知至少 10 题不可评分」实测为 **20/40**，Q3 修正反向断言后为 **23/40 未评分、17/40 可评分**。重开顺序：沙箱装配专项（数据集 v2 对齐起步）→ 持久化专项。详见「一之三」Q3/Q4。
- **状态**：🟡 **已按 ADR-0067 收口为「止血 + 骨架」**（2026-11-27，提交 `182bef4`）。已落地：`CaseExecutor` adapter 注入（删除 `mockExecutionSeam` 死开关）、real 档 fail-closed（无 adapter 即拒绝执行，`runner.ts:443`）、**real 档一律不落库**（`runner.ts:549-550`）、未评分/执行错误三态（按预声明观测能力矩阵判定）、`provenance` 事实来源标注、`usageEstimated` 按是否拿到真实 usage 决定、`gradeCaseResult` 保持纯函数、**`RealAgentAdapter` 已实现**（`apps/web/src/eval/case-executor/real-adapter.ts`，经 `index.ts` 组合入口导出，CLI `cli.ts:59-60` 与 `ablation.ts:113-114` 动态装配）。**未落地**：生产 SSE 观测点补齐（`chunks_retrieved` / `ssrf_blocked` 缺失导致已知至少 10 题不可评分）、沙箱种子、`commitHash`/完整 `configSnapshot` 落库（依赖持久化专项）、真实档落库能力本身
- **原现状（已解决）**：`runner.ts:404-545` 真实档全程 `generateMockTraceEvents` + 随机时延/Token，并落库标记为非 dry-run
- **原改动（ADR-0067 已定并部分落地，详见 `docs/adr/0067-eval-real-execution-honest-scoping.md`）**：
  1. 抽出 `CaseExecutor` 接缝：`executeCase(testCase, adapter) → { traceEvents, usage, latencyMs }`；
  2. 两个 adapter：`DryRunReplayAdapter`（回放固定轨迹，保留现有 `generateMockTraceEvents` 作为**唯一**事件源）、`RealAgentAdapter`（调用真实 Agent 运行，事件投影为 `TraceEvent[]`，用量与时延取真实事实）；
  3. `runRealAgentBenchmark` 改走 `RealAgentAdapter`，删除 `:429-430` 的 `Math.random()`；`usageEstimated` 依据 adapter 是否拿到真实 usage 决定；
  4. `mockExecutionSeam`（`runner.ts:401`）与 `cli.ts` 三档参数对齐；`DeterministicGrading`（`gradeCaseResult`）保持纯函数不变；
  5. **在没有真实 adapter 可用前，先把 `--confirm-real-run` 落库路径标注为 `isDryRun: true` / 阻断落库**，避免继续产生「标记为真实的假数据」
- **验收**：同一 `BenchmarkCase` 在 dry-run 与 real 两条路径产生不同 `traceEvents` 来源；real 路径不出现 `generateMockTraceEvents`；`real-runner.test.ts`（经 OPT-0 收集）断言真实 adapter 被注入、用量来自执行事实
- **边界**：不冲突 ADR-0063 §2/§5/§6；保留 CLI 执行与只读看板分工
- **依赖**：OPT-0（已满足）

#### OPT-4 · Ablation Suite Contract 驱动执行与证据
- **对应**：候选 04
- **2026-12-02 拷问 Q5**：第 1–10 项与 Q3「反向断言同样要求观测能力」合为**一份标准车道 spec 一次交付**，**不采纳**下方「代码侧剩余工作清单」末尾的「先做纯删除批次」建议（拆批会留下真实档虚假对照的中间态）；第 11、12 项随 OPT-1 持久化专项搁置。
- **状态**：🟡 **边界已定，代码未实现**（2026-12-01 经 `/grill-with-docs` 拷问收敛，产出 `docs/adr/0071-eval-ablation-single-variable-contract.md`；2026-12-02 核对源码确认**下面 12 项改动在代码侧全部未做**）。本条目已按该 ADR 整体重写。
- **核验修订（本轮新增，原清单三处表述已被证伪）**：
  1. **原「可补充的有利条件」一句（「生产 Agent 侧的变量接缝已存在，缺的是评测 runner → Agent 执行的透传链路」，2026-11-26 版位于第二节候选 04 末尾）——仅对 `enablePlanning` 成立**。`disableEvaluator` 虽有字段（`agent-runner.ts:131`），但真实档下**无生效路径**；`disableRerank` **连字段都没有**（仅存在于 `knowledge-search.ts:80` 的工具依赖，`AgentRunOptions` 未声明）；
  2. **原第二节「事实 B：`disableEvaluator` 只在部分题生效」——实为全不可达**（详见下方「变量可达性实测」）；
  3. **新增事实：`enablePlanning` 是真实档唯一可达且有效的消融变量**，效应范围 = 规划类 10 题（`grading.ts:8-47` 规划题以 `plan_created` 为裁决依据）。
- **变量可达性实测（2026-12-01 只读核验）**：

  | 变量 | 生产侧开关 | 真实档（deepseek + 空工具集）可达性 | 证据 |
  |---|---|---|---|
  | `enablePlanning` | ✅ `agent-runner.ts:129` | **可达且有效** | `:378` `if (options.enablePlanning !== false …)` → `generateAgentPlan` 真实调模型产出 `plan_created`；规划题按 `plan_created` 裁决（`grading.ts:8-47`）⇒ 开关直接改变该题类裁决结果 |
  | `disableEvaluator` | ✅ `agent-runner.ts:131` | **不可达** | 质检进入条件 `:820-824` 为 `!disableEvaluator && !finalAnswerDelivered && (recordedToolCalls.length > 0 \|\| Boolean(currentPlan))`。空工具集下无 `execute_local_tools`、无 `nudge_continue`（`web_search` 仅 doubao 挂载，`:229-232`）⇒ 首轮决策步必走 `deliver_answer` / `empty_finish` ⇒ `finalAnswerDelivered = true` ⇒ 质检条件恒假 ⇒ `evaluatorMeta.executed` 永为 `false` |
  | `disableRerank` | ❌ 无字段 | **不可达** | 仅存在于 `knowledge-search.ts:80` 的 `KnowledgeSearchDeps`；`real-adapter.ts:102` 装 `createToolRegistry([])`，`knowledge_search` 未挂载 ⇒ 精排根本不参与执行 |

  ⇒ **消融组构成由 ADR-0063 §4 的三组（关 Rerank / 关质检）改为两组（基准组 vs 无规划组）**，理由：前两个变量在当前执行环境下**没有任何生效路径**，保留它们只会产出「与基准组执行路径完全相同、Δ 纯属采样噪声」的假对照。
- **改动**：
  1. 删除 `ablation.ts:79-102` 的 `latencyDelta` / `passRateBias` 偏置常量与 `:126-137` 的手工调指标（`adjustedPassed` / `adjustedLatency`）；差异只能来自真实变量；
  2. `configSnapshot` 定义为唯一契约，增加**静态不变量校验**：开关键集合合法（仅 `disableRerank` / `disableEvaluator` / `enablePlanning`）、**任意两组开关数差恰为 1**、套件内**存在唯一**基准态组、组数上限。**校验失败 → 抛错、整 suite 零组执行**（配置写错时任何对比都无意义，不允许半成品结果）；
  3. **变量可达性由适配器声明**：新增 `supportedVariables`（与既有 `declaredCapabilities` 同构，由唯一知情者——适配器——声明它在当前执行环境支持哪些变量）；契约层据此**跳过不可达组**，其余组照跑并标注「实际执行 N 组 / 共 M 组」；
  4. **配置透传走工厂方案**：`createRealAgentAdapter(config)` 按组创建适配器实例（配置固定在实例闭包内），`CaseExecutor` 的**方法签名不变**；`CaseExecutor` / `CaseExecution` 新增**可选字段**（可达性声明、开关注入探针、质检是否执行），既有调用点与既有适配器实现不因此破裂；
  5. **开关注入探针**：适配器把实际收到的配置写进 `CaseExecution`，供断言「无规划组收到的 `enablePlanning === false`」——把「透传了」与「生效了」分开可证伪；
  6. **效应范围显式化**：`enablePlanning` 的效应分两类分别呈现 —— **通过率效应集中在规划类 10 题**、**时延与 Token 成本效应覆盖全部 40 题**（规划器对全部非问候类 prompt 均调模型，实测 40/40 题触发规划）；`evaluatorExecuted` 作为**独立字段**接入观测（走 `CaseExecution` → `CaseResult`，**不进 `TraceEventType`**，避免污染裁决事实空间与能力判定），来源为生产已有的 `ChatStreamFinish.evaluator.executed`（`agent-runner.ts:344`）；
  7. **非空守卫**（两处）：**规划守卫（本轮生效）** —— 基准组规划类题中至少 1 题真实产出 `plan_created`（规划器有 6s 超时 `planner.ts:63`、失败时静默降级 `agent-runner.ts:393-396`，该前提不可默认成立），不满足时 Δ 标**不可计算** + 显式写出「变量无生效机会」；**质检守卫（工具挂载后启用）** —— 基准组未进入任何质检节点时，质检类变量 Δ 标不可计算。两者均禁止断言在空集合上通过；
  8. **dry-run 只验编排、不出矩阵**：回放适配器不读配置 ⇒ Δ 恒为 0 属预期。`printAblationMatrix` 在回放档改为打印各组配置快照（证明编排与配置契约正确）+ 明示「Δ 恒为 0 属预期，非实验结论」，**不打印 Δ 列**；
  9. **单次运行不构成结论**：输出强制标注「单次运行，未做重复采样，Δ 不构成结论，仅作方向性参考」，并并列输出绝对值（各组通过率、已评分 / 未评分 / 执行错误数）；重复采样列为本轮**非目标**；
  10. **消融入口默认档位显式化**：保持与 `cli.ts` 一致的「没确认 = dry-run」口径（`ablation.ts:199` / `cli.ts:12` 共用 `resolveAdapterKind`），但显式打印「未指定 `--confirm-real-run` → 按回放档执行（只验编排，不产生实验结论）」，并补上用法提示；
  11. `runner.ts:482-517` 落库补齐 `commitHash` / `isDirty` / `corpusFingerprintValid` / 完整 `configSnapshot`（`schema.prisma:820-823` 字段已存在）—— **已随 ADR-0067 移出本轮，见持久化专项**；
  12. 看板只比较通过同一契约校验的 `AgentEvalRun` —— **依赖真实落库恢复后方可实现**，同属持久化专项。
- **验收**（五条可证伪断言）：
  1. **差分结构**：任意两组配置差**恰好一个开关**（断言差集，不写字面量）；
  2. **契约抛错**：构造非法配置（组间差两个开关 / 无唯一基准组 / 非法开关键）⇒ 断言抛错且**零组执行**；
  3. **不可达跳过**：桩适配器声明的 `supportedVariables` 不含某变量 ⇒ 断言该组未执行、其余组执行、输出标注实际执行组数；
  4. **探针透传**：断言无规划组创建的适配器实例收到 `enablePlanning === false`（透传链路断则必红）；
  5. **效应断言**：规划守卫生效（基准组至少 1 题产出 `plan_created`，否则 Δ 标不可计算 + 显式结论，禁止空转通过）；「全量 Δ」与「受影响题子集 Δ」并列输出。**注意**：规划类子集 Δ 在通过率维度上主要由裁决定义决定（无规划 ⇒ 规划题必判负），**不构成规划节点架构收益的证据**；时延与 Token 成本维度覆盖全部 40 题，是本轮唯一具备信息量的观测方向。
  - **须改写的既有测试**：`ablation.test.ts:TC09-3`（现断言标签字面量，须改为断言差分结构）、`cli-composition.test.ts:TC08-7`（现断言三组报告，本轮组数由 3 变 2，必红）。
- **边界**：不冲突 ADR-0067 决策 2（real 档一律不落库）；不推翻 ADR-0063 §4 §5（由 **ADR-0071** 逐条取代并给出依据）；不改 ADR-0038 的 AgentPlan DAG；`CaseExecutor` 方法签名不变（仅新增可选字段）
- **依赖**：OPT-1（🟡 骨架已落地，真实 adapter 与观测点补齐待独立专项）、OPT-0（✅ 已满足）
- **明确移出本轮（移交持久化专项）**：落库补齐（第 11 项）、看板同契约比较（第 12 项）、重复采样、沙箱知识库与 `knowledge_search` 工具挂载（`disableRerank` 变量复活的必要条件）、生产 SSE 补 `chunks_retrieved` / `ssrf_blocked` 观测点

#### OPT-4 · 代码侧剩余工作清单（2026-12-02 源码核对）

> 上方「改动」12 项是**规格**；本表是**当前代码与规格的差距**，逐项标注待改位置。**全部 12 项均未开始**。

| # | 待做 | 当前源码位置（2026-12-02） | 备注 |
|---|---|---|---|
| 1 | 删偏置常量与手工调指标 | `tooling/eval/ablation.ts:80-81`（`latencyDelta: 0` / `passRateBias: 0`）、`:90-91`（`-180` / `-0.05`）、`:100-101`（`-650` / `-0.125`）、`:127-128`（`adjustedPassed` / `adjustedLatency`） | 当前三组的 Δ **全部由常量制造**，与真实执行无关 |
| 2 | 静态不变量校验 | `ablation.ts` 无任何校验函数 | 校验失败须抛错、整 suite 零组执行 |
| 3 | `supportedVariables` 可达性声明 | **全仓 grep 零命中**（`tooling/`、`packages/shared/src/eval/`、`apps/web/src/eval/`） | 与既有 `declaredCapabilities` 同构 |
| 4 | 配置透传（工厂方案） | `apps/web/src/eval/case-executor/real-adapter.ts:78` 仍是 `createRealAgentAdapter(): CaseExecutor`（**无参**） | 改为 `createRealAgentAdapter(config)`，按组创建实例 |
| 5 | 开关注入探针 | `packages/shared/src/eval/case-executor.ts` 的 `CaseExecution` 无配置字段 | 把实际收到的配置写入执行结果 |
| 6 | 效应范围显式化 + `evaluatorExecuted` 字段 | `chat-store.ts` 的 `ChatStreamFinish.evaluator.executed`（`:344`）**未被评测侧读取** | 该事实目前被丢弃 |
| 7 | 非空守卫（规划 / 质检） | 无 | 规划守卫本轮生效；质检守卫待工具挂载 |
| 8 | dry-run 只验编排、不出矩阵 | `ablation.ts:171` `printAblationMatrix` 无条件打印 Δ 列 | |
| 9 | 单次运行标注 | 同上 | 输出须强制标注「Δ 不构成结论」 |
| 10 | 消融入口默认档位显式化 | `ablation.ts:199`（`args.includes('--dry-run') \|\| !args.includes('--confirm-real-run')`）无任何提示输出 | 保持口径，仅补显式提示 |
| 11 | 落库补齐 `commitHash` / `isDirty` / `corpusFingerprintValid` / 完整 `configSnapshot` | `runner.ts:482-517` 的 `create` 未写入这些字段 | **已随 ADR-0067 移出本轮**，属持久化专项 |
| 12 | 看板只比较同契约运行 | `apps/web/src/app/api/admin/eval/reports/route.ts` 无契约校验 | **依赖真实落库恢复**，同属持久化专项 |

**实施顺序建议（若开工）**：第 1、8、10 三项是**纯删除/纯提示**，不依赖任何外部条件，且立刻消灭「Δ 由常量制造」这一最严重的失真 ⇒ 可作为**独立小批次**先做；第 2–7 项是契约基础设施，依赖第 1 项完成；第 11、12 项须等持久化专项。

### P2 · 架构收敛（可与 P1 并行，独立交付）

#### OPT-2 · 统一实时流与 Attach 的事件应用编排
- **对应**：候选 02（按第二节修正后的范围）
- **状态**：✅ **已完成**（2026-12-02 核对源码确认）。`createStreamEventApplier`（`chat-store.ts:257`）已由实时路径（`:825`）与 Attach 路径（`:1274`）共用；两者的 `finalize` 均走 `projectFinalizeStreamingMessage`（工具归一 / 推理计时 / `finalizePlanExecution` / usage）。
- **改动**：把 `chat-store.ts` 的 `runChatStreamSession`（`:359-712`）与 `attachAgentRun`（`:1020-1210`）两个回调编排收敛到同一「事件应用编排」函数；来源差异（Live SSE adapter / RunEventLog 重放 adapter）留在 seam 外；**不改动 `chat-projectors.ts` 的纯投影器**
- **重点收拢项**：刷新调度（rAF + 1s 节流应同时覆盖 Attach）、落盘时机、`finalize` 复用 `projectFinalizeStreamingMessage`（工具归一 / 推理计时 / `finalizePlanExecution` / usage）
- **验收**：同一事件序列分别经 Live 与 Replay 两个来源注入，得到逐字段一致的 `ConversationSnapshot`（含 `toolCalls` 归一态、`reasoningDurationMs`、plan 终态）；补一条「两种来源同序列」测试
- **边界**：不推翻 ADR-0045 §1（单一 Zustand Store），不引入平行 Store

#### OPT-5 · 收拢 AgentPlan 终态收敛
- **对应**：候选 05
- **状态**：✅ **已实现并验收通过**（2026-12-01 经 `/grill-with-docs` 拷问收敛边界，同日按 `.scratch/agent-plan-dag-fix-1/`（`QA Kind: fix`）实施并完成双轴独立审查）。落地范围仅两处客户端改动：`conversation-orchestrator.ts` 的 `restoreHydratedMessages` 不再提前置 `isStreaming:false`（让 `loadConversation` 已有的收敛实现重新生效）、`chat-store.ts` 的「重连放弃」分支补计划收敛。**服务端编排、计划状态机语义与终态文案未改动**（服务端逐步骤广播缺口已移交 OPT-6；终态文案精确化留待独立专项）。
- **核验修订（原清单三处表述已被证伪或已失效）**：
  1. **原「新增唯一收敛函数 `convergePlanTerminal(terminalFact, checkpointState)`，把 4 处收敛改为调用它」——推翻**。`loadConversation` 已有实现与顺序均正确的收敛（`chat-store.ts:1203-1205`：先收敛 plan、后置 `isStreaming:false`），缺的**不是新函数，而是让它能被执行到**。本轮改为「恢复既有实现的生效条件」，不新增收敛函数、不改 `finalizePlanExecution` 签名。
  2. **原「`chat-store.ts:962-979`（loadConversation）」——行号错**，且该路径**并非「须新增收敛」**；其收敛早已存在，只是被上游抢先改状态而失效。
  3. **原「`:1087-1089` 异常路径死写入」——是死写入，但后果被高估**：客户端 `error` 帧 ⇒ `fact.kind='failed'`（`chat-store.ts:939`）⇒ `planStatus='failed'`（`:381`）⇒ 终态仍收敛；`finalizePlanExecution` 保留 `completed` 步骤（`packages/shared/src/agent-plan.ts:111-113`）⇒ **中间态未丢失**，只是无逐 step summary。
- **真实缺口（本轮核实，两处，均在客户端）**：
  1. **执行顺序致既有收敛失效**：`restoreHydratedMessages`（`conversation-orchestrator.ts:249-255`）先把 `isStreaming` 置 `false` → 传给 `loadConversation`（`:698`）时 `m.isStreaming ? {…收敛…} : m` 分支**不命中** ⇒ plan 停在 `running`，running Checkpoint 继续 `animate-spin`；
  2. **`reconnect-failed` 分支缺收敛**（本轮新发现，原清单未提）：`chat-store.ts:357-375` 只清转圈态、保留 `runPending` 以待重连重建，**不收敛 plan** ⇒ plan 停在 `running`；对照同分支 `unavailable`（410，`:1324`）走 `planStatus='aborted'` ⇒ 会收敛。
- **改动**：
  1. **`restoreHydratedMessages` 移除提前置 `isStreaming:false` 的一行**（`conversation-orchestrator.ts:251`），保留其余行为（零产出草稿过滤、`stopped:true`、`runPending:true`）—— 让 `loadConversation` 的既有收敛重新生效。**不改终态语义**：既有实现即 `'aborted'`；
  2. **`reconnect-failed` 分支补 plan 收敛**（`chat-store.ts:357-375`）：保留 `runPending`（后续重连会全量重建），但当下把 plan 收敛为 `'aborted'`，与同分支 `unavailable` / `stopped` 同口径（「本次挂载已放弃、待后续重建」，非「执行出错」）；
  3. **「先收敛、再由回放覆盖」已核实安全**：`onRunAttached(resumed=true)`（`chat-store.ts:550-580`）**全量重建**消息（`plan: undefined`），回放的 `plan_created` 经 `projectPlanCreated`（`chat-projectors.ts:427`，整体替换 `{...m, plan}`）**整体替换** plan ⇒ 收敛值会被真实事件覆盖，不会出现步骤状态错乱。此模式即实时路径当前已在用的模式；
  4. **持久化副本无残留**：`loadConversation` 在 `sanitizedChanged` 时执行 `port.saveMessages(id, sanitizedMessages, …)`（`chat-store.ts:1221-1223`）⇒ 收敛结果写回持久化，不残留 `isStreaming:true`。
- **验收**（五条断言，刻意断言**具体 step status** 而非「不再是 running」—— 否则 `finalizePlanExecution` 对 `completed` 原样返回会造成假绿）：
  1. **执行顺序修复**：刷新恢复后（`restoreHydratedMessages` → `loadConversation`）残留流式消息的 plan：running 步骤 → `failed`、pending → `skipped`；
  2. **`reconnect-failed` 收敛**：该分支后 plan 的 running 步骤 → `failed`、pending → `skipped`；
  3. **`unavailable` 收敛（回归保护）**：410 后 plan 已收敛（该路径本已工作，防被改坏）；
  4. **不变量**：无 plan 的残留流式消息行为不变（现有 `hydration-recovery.test.ts:86` 断言仍绿）；另补一条**持久化副本**断言（`conversations` store 内不留 `isStreaming:true`）；
  5. **挂载回放覆盖本地收敛值**：真走挂载回放链路（`resumeAgentRun` → SSE → 共享编排器，不 mock `attachAgentRun`），在「挂载全量重建已发生、`plan_created` 未到达」的间隙断言本地收敛过的 plan **已被清空**，放行服务端计划后断言其**整体替换**（`plan-server` / `completed`）。**可证伪性已验证**：移除 `chat-store.ts` 中 `onRunAttached` 全量重建块的 `plan: undefined` 后该断言转红（`evidence/red-tc06-falsifiability-v2.log`）—— 即「本地收敛不误伤后台运行接管」由不可证伪变为可证伪。
- **边界**：不改 ADR-0038 的 AgentPlan DAG 与终态语义；不改 ADR-0041 的 ApprovalResume；**不改 `finalizePlanExecution` 签名与文案**（`aborted` 分支的「用户中途中止执行」文案在本场景不够精确，但改动会影响全部调用方，留待独立专项）；**只修客户端两处缺口** —— 服务端异常路径补 `plan_step_update` 广播（保留步骤级 summary）移交 **OPT-6** 终态语义归一
- **依赖**：无（纯客户端，不依赖 OPT-1 / OPT-4）
- **实现与验收记录**：`.scratch/agent-plan-dag-fix-1/`（`QA Kind: fix`；spec / qa-plan / us-traceability / 证据日志 / 双轴独立审查原文）

#### OPT-6 · LiveRun 消费语义终态
- **对应**：候选 06
- **状态**：⛔ **关闭，降级为观察项**（2026-12-02 拷问 Q1，依据与重开条件见「一之三」Q1）。下方「改动 / 验收 / 边界」保留为原报告方案留档，**不执行**。OPT-5 移交的「服务端异常路径补 `plan_step_update` 广播」已由 Q2 关闭（改为删除无读取方写入）。
- ~~**原状态**：⏸ 未开始（`terminalTypeOfFrame` 在 `:45` / `:147` / `:167` 三处调用，终态由字节反解得出）~~
- **改动**：由 AgentRunner 声明唯一终态事实（复用 `onFinish` 的 `outcome`，扩展为包含 `aborted`），`pumpRunStream` / `createRunSubscriptionStream` 不再各自反解 `done/error` 字节；传输层只负责编码与重放，`terminalTypeOfFrame` 收敛为单一用途或删除
- **验收**：跨 module 终态矩阵测试（`success/partial/failed/aborted` × LiveRun 状态 / RunEventLog 终态事件 / ChatCompletionLifecycle）；删除字节反解后终态仍正确写入 `settledAt`
- **边界**：与 ADR-0061 §6 同向；保留进程内 RunEventLog，不引入 Redis / 数据库运行态 / seq（ADR-0061 §2）

---

## 四、依赖关系与建议节奏

```
OPT-0 (测试门禁) ✅ ──┬──> OPT-1 (真实 Case Executor) 🟡 ──> OPT-4 (Ablation 契约) 🟡
                      │      (骨架已落地, 真实 adapter 待补)      (边界已定, 代码未实现)
                      │                                          ↑ 依赖沙箱工具挂载
                      │                                            才能复活 disableRerank
OPT-3 (看板诚实化) ✅ ───────────────────────────────┘ (真数据落地后自然填充)

OPT-2 (事件应用编排) ✅   OPT-5 (计划终态收敛) ✅

可并行、互不依赖：OPT-6（唯一未开始项，不依赖他项）
```

> **2026-12-02 拷问后更新（取代下一段的节奏建议）**：OPT-6 关闭；OPT-1 剩余项搁置；下一步只交付两份——OPT-4 第 1–10 项 + Q3 能力矩阵修正（一份标准车道 spec，不拆批），以及删除 `agent-runner.ts:1087-1089` 无读取方写入（快车道）。详见「一之三」。
>
> **2026-12-02 核对更新**：OPT-0 / OPT-2 / OPT-3 / OPT-5 **已完成**；OPT-1 骨架完成、真实执行待补；OPT-4 边界已定、**代码侧 12 项全部未做**；OPT-6 **未开始**。当前**唯一可立即推进且不依赖他项的是 OPT-6**（并宜与 OPT-5 移交的「服务端补 `plan_step_update` 广播」同批设计）；OPT-4 若开工，建议先做其**纯删除批次**（第 1、8、10 项：删偏置常量、dry-run 不出矩阵、入口默认档位显式化）。

- **第 1 步**：OPT-0 + OPT-3（同批）。二者都是删除/收口为主的小改动，立刻阻断「假数据被当官方报告导出」的误导，并建立回归网。**现状：均已完成（OPT-0 提交 `182bef4`、OPT-3 提交 `76f6274`）。**
- **第 2 步**：OPT-1（主线，工作量最大）→ OPT-4。**现状：OPT-1 已完成止血与骨架，真实 adapter 与观测点补齐待独立专项；OPT-4 边界已由 ADR-0071 定妥（两组：基准组 vs 无规划组），代码侧 12 项改动待专项工单。**
- **第 3 步**：OPT-6 与 OPT-5 移交项（服务端补 `plan_step_update` 广播）同批推进；OPT-2 已完成。

> 若严格按报告「先 01」执行，建议至少**同步做 OPT-3 的第 5 项（禁用/标注导出）**，否则在真实执行落地前，`/admin/eval` 仍会持续对外导出标记为「官方全量」的示例数据。
>
> **2026-12-01 补充**：本轮拷问已把 OPT-3 扩展为覆盖「有数据时也在造假」的部分（局部缺值回退 100%、`gainAnalysis` 覆盖、固定 Δ 计算、横评平铺冒充模型款数），不再只是空数据回填。**此时"先做 03"的收益比原清单判断更高**——即使真实执行已部分落地，看板当前仍在把"无此类用例"渲染成"精确率 100%"。

---

## 五、报告表述偏差修正（汇总）

| 位置 | 报告原表述 | 核验后修正 |
|---|---|---|
| 候选 02 Deletion test | 「删除任一副本都不会删除领域规则，规则仍留在另一副本」 | 领域规则（纯投影器）本就共享且只有一份；有两份的是 **glue 层**（刷新调度、落盘时机、终态收尾）。优化对象应为「事件应用编排」，非「领域事件应用」 |
| 候选 05 Problem | ~~「刷新恢复先把 `isStreaming` 置 false，使后续按该字段触发的计划收敛无法生效」~~ ⇒ **2026-12-01 撤回当年修正：原报告因果成立** | 撤回的是「改成两条恢复路径行为不一致」这一修正方向，**不是**原报告的原话。原报告说「先置 false 使收敛无法生效」——**完全正确**：`restoreHydratedMessages`（`conversation-orchestrator.ts:249-255`）抢先置 false ⇒ `loadConversation`（`chat-store.ts:1203-1205`）的收敛分支不命中。真实缺口是**执行顺序**，不是「某条路径缺收敛」 |
| 候选 01 ADR 引用 | 「正是 §2、§5、§6 尚未落地的真实执行部分」 | 更准确对应 §1（CLI 落盘的是假数据）+ §5（三档中 real 档实现缺失）；§2 的 `DeterministicGrading` 已落地且应保持纯函数 |
| 全文用词 | `ChatStreamProjector` | 代码中为 `chat-projectors.ts` 的一组纯函数，无同名类；不影响结论 |
| 附加区 B | 「已有清晰 interface 与测试 depth」等排除理由 | 属判断性结论，本轮未独立核验 `ChatCompletionLifecycle` / `ChatWorkspace` 的覆盖情况，列为观察项而非已确认 |
| 候选 04「可补充的有利条件」 | 「生产 Agent 侧的变量接缝已存在，缺的是评测 runner → Agent 执行的透传链路」 | **仅对 `enablePlanning` 成立**：`disableEvaluator` 有字段但真实档空工具集下质检条件恒假；`disableRerank` 无字段且工具未挂载。实测见第三节 OPT-4「变量可达性实测」表（2026-12-01） |

---

## 六、与报告 Top recommendation 的分歧

报告建议「先实施候选 01：真实的 Case Executor」，理由是「没有这块 depth，候选 03 的看板与候选 04 的 AblationMatrix 仍只能展示不可验证的数字」。

**同意 01 是能力主线、且是工作量最大的一项；但对排序有一处异议**：

- 该理由对 **候选 04 / AblationMatrix** 完全成立 —— 没有真实执行，矩阵只能比较随机偏置；
- 对 **候选 03** 不成立 —— 03 的价值恰恰是「**不展示数字**」（诚实空态 + 禁用误导性导出），它不需要等 01 提供真数据。反过来，01 落地前每多一天，看板就多一天把随机模拟值导出成「官方全量报告」；
- 按「先做减法」原则，03 是纯删除 + 空态（改动小、可逆、无外部依赖），01 是新建 adapter 与执行链路（改动大、需门禁）。先做 03 不阻碍 01，还能让 01 落地后的效果立刻可见。

因此本清单把 **OPT-0 + OPT-3 列为第一批**，01/04 作为紧随其后的能力主线。若团队决定维持报告原排序，建议至少把 OPT-3 的「导出标注/空数据禁用导出」拆出同步落地。

---

## 七、本轮未做的事（边界声明）

> **2026-12-01 更新**：本节原始描述基于 2026-11-26 的核验时点。此后 ADR-0067 与提交 `182bef4` 已落地（real 档 fail-closed、不落库、引入未评分三态与编排级真实执行），OPT-0 测试门禁亦已落地。本节保留原状以留存核验时点，并附当前状态。

- 未修改任何生产代码、未执行 `git add` / `commit` / `push`；
- 本任务为只读核验 + 文档产出，不涉及代码编写或架构重构，故代码审查（`qa-check review`）与浏览器验收均豁免；
- 未运行测试（OPT-0 尚未落地，评测运行器测试当前不在标准命令内，运行也无从覆盖），文中所有「现状」均为静态源码核对结论；
- 附加区 B 的排除结论、以及 `ChatCompletionLifecycle` 的测试 depth，未做独立验证。

**2026-12-01 追加核验（本轮 /grill-with-docs 拷问候选 03 时）**：

- 本轮同样**未修改任何生产代码**，仅产出文档（清单 OPT-3 修订 + `GLOSSARY.md` 术语修订/新增）；
- **OPT-0 已落地**（`vitest.eval-runner.config.ts`、`package.json:30-31`），评测运行器测试已可由 `pnpm test:eval:all` 执行；
- **ADR-0067 已落地**：real 档 fail-closed 且一律不落库；`schema.prisma` 仍**无** `isDryRun`/`provenance`/`scoredCases`/`unscoredCases`/`executionErrors` 列；
- **本地库实测**：`agent_eval_runs` 表 **0 行**（经 `packages/db` 的 PrismaClient 查询确认）⇒ 干净环境下看板当前必然全为示例回填，本轮 OPT-3 交付后必然转为全空态；
- **历史脏数据不可辨**：旧 runner（`182bef4` 之前）落库时写 `usageEstimated: false`、未写 `commitHash`、`isDirty` 因 schema 默认恒为 `false` ⇒ **现有 schema 无字段可区分真实执行与模拟执行**，OPT-3 只能以「来源不可追溯」保守标记；
- **本轮未运行测试**（OPT-3 尚未实施，无被测代码）；`route.test.ts` 现有 mock 数据不含 `commitHash`/`isDirty`/`usageEstimated`，实施时新增透出字段须相应扩充 mock，否则断言会因 `undefined` 失败。

**2026-12-01 追加核验（本轮 /grill-with-docs 拷问候选 04 时）**：

- 本轮同样**未修改任何生产代码**，仅产出文档（清单 OPT-4 整体重写 + 新 ADR-0071 + `GLOSSARY.md` 术语修订/新增）；
- **变量可达性为静态源码推演结论**，未经真实模型调用验证：`enablePlanning` 可达（依据 `agent-runner.ts:378` 与 `grading.ts:8-47` 的裁决链）、`disableEvaluator` 不可达（依据 `:820-824` 质检进入条件与空工具集下的执行路径）、`disableRerank` 不可达（依据 `knowledge-search.ts:80` 与 `real-adapter.ts:102`）；
- **未运行任何真实档评测**，故本轮**不产出任何真实消融结论**；ADR-0071 明确「单次运行未做重复采样时，矩阵数值仅为方向性参考」；
- **未验证**：`generateAgentPlan` 在真实调用下的成功率与耗时（受 6s 规划超时影响，`planner.ts:63`），以及无规划组规划题判负比例是否恰为 10/10 —— 这些属 OPT-4 实现工单与真实档实测的验收范围；
- **本轮未运行测试**（OPT-4 尚未实施，无被测代码）；已知 `ablation.test.ts:TC09-3` 与 `cli-composition.test.ts:TC08-7` 在实现后必红，实施时须一并改写。

**2026-12-01 追加核验（本轮 /grill-with-docs 拷问候选 05 时）**：

- 本轮同样**未修改任何生产代码**，仅产出文档（清单 OPT-5 整体重写 + 第二节候选 05 核验修订 + 第五节撤回当年修正）；
- **本轮撤回 2026-11-26 对原报告因果的修正**：原报告「刷新恢复先把 `isStreaming` 置 false，使后续按该字段触发的计划收敛无法生效」**成立**；当年改成「两条恢复路径收敛行为不一致」是**改错了方向**（真实成因是执行顺序，`loadConversation` 的收敛实现本就正确）；
- **本轮推翻清单 OPT-5 原设计**（「新增唯一收敛函数 `convergePlanTerminal`」）：`loadConversation` 已有实现与顺序均正确的收敛，缺的只是「让它能被执行到」；
- **新增发现 `reconnect-failed` 分支缺 plan 收敛**（`chat-store.ts:357-375`）—— 原清单未提，是本轮第二处真实缺口；
- **两条曾被列为待修、复核后不成立的问题已记录在案**（「服务端异常死写入导致计划卡 running」「`partial` 误标为 `aborted`」），避免后续重复推导；
- **修复方向已核实安全**：「先收敛、再由 attach 回放全量重建覆盖」—— `onRunAttached(resumed=true)`（`chat-store.ts:550-580`）全量重建消息（`plan: undefined`），回放的 `plan_created` 经 `projectPlanCreated` 整体替换 plan；持久化副本由 `loadConversation` 的 `port.saveMessages` 覆盖，无 `isStreaming:true` 残留；
- **本轮未运行测试**（OPT-5 尚未实施，无被测代码）；已知 `hydration-recovery.test.ts:86` 的现有断言在修复后应仍绿，但**持久化副本**需另补断言；
- **依据**：ADR-0038 §「历史回看表现」明确要求「刷新或切换会话后，历史消息如实呈现最终状态」—— 本轮两处修复正是该条款的落地。

**2026-12-02 追加核对（OPT-4 / OPT-5 实现后的状态盘点）**：

- 本次核对**逐项对照当前工作树源码核实**（不采信条目自述），结论已写入第一节之二「优化项执行状态总览」与第三节各条目的「状态」字段；
- **已完成**：OPT-0（测试门禁）、OPT-2（事件应用编排）、OPT-3（看板诚实化）、OPT-5（计划终态收敛）；
- **未落地**：OPT-4 的**代码侧 12 项改动全部未做**（差距清单见 OPT-4 条目下的「代码侧剩余工作清单」表，逐项标注待改位置）、OPT-6（`terminalTypeOfFrame` 仍在 3 处各自反解）；
- **中间态**：OPT-1 骨架完成（接缝 / fail-closed / 不落库 / 三态 / `RealAgentAdapter`），真实执行能力未落地（生产 SSE 观测点缺 `chunks_retrieved` / `ssrf_blocked` ⇒ 已知至少 10 题不可评分；沙箱种子未建；落库字段未补）；
- 本次核对**未修改任何生产代码**，仅更新本清单的状态字段与新增两张盘点表。

**2026-12-02 追加（本轮 /grill-with-docs 拷问剩余项）**：

- 本轮**未修改任何生产代码**，仅更新本清单（新增「一之三」、各条目状态）与 `GLOSSARY.md`（UnscoredCase 补反向断言前提）；
- 「20/40 未评分」「3 道恒通过题」为 tsx 脚本对 `agent-benchmark-v1.json` 跑 `requiredFactsFor` × `REAL_ADAPTER_CAPABILITIES` 的**静态实测**，未运行真实模型；
- LiveRun 终态「无生产读取方」为 grep 全量调用点的静态结论（`inspect` / `already_terminal` / `abortAgentRun`），未做运行时验证；
- 未新建 ADR（五项决定均可低成本逆转）；本轮未运行测试（无被测代码）。
