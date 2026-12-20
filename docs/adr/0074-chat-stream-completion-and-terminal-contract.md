# 0074. 聊天流完成事实与唯一终止事件契约

* **状态**：已接受
* **日期**：2026-12-05
* **范围**：`packages/shared` 公共聊天流契约、`apps/web` 聊天流生产者与消费者、Agent 运行时重连重放、复用聊天流契约的评测与解析工具、`GLOSSARY.md`
* **来源**：`docs/plans/architecture-review-20261203-174525.md` 候选 02；2026-12-05 `/grill-with-docs` 需求拷问
* **关联决策**：ADR-0001、ADR-0015、ADR-0051、ADR-0055、ADR-0061、ADR-0062、ADR-0073；`docs/plans/architecture-optimization-checklist-20261126.md` OPT-6 Q1

---

## 背景与问题成因

架构报告候选 02 原先把问题限定为「三个 ProviderAdapter 各自识别 ChatStreamFinish 触发时机」，并声明不改变 ADR-0051 已定的完成语义、不提出新 interface。首轮拷问据此收敛出「只收口三个普通 ProviderAdapter、保持帧序列、保留 `error + done` 历史兼容帧」等保守结论。

用户要求回到第一性原理，明确允许破坏式更新，只要架构设计合理，不为历史负债保留 legacy 路径或回退开关。重开范围后核验发现，完成事实与公共终止事件并非局部重复，而是协议层分裂：

1. `ChatStreamFinish` 是 adapter → handler 的完成事实，但 Generic / Xunfei / Doubao / AgentRunner 各自构造它；`ChatCompletionLifecycle` 只消费完成之后的副作用顺序。
2. 公共 `ChatStreamEvent` 同时把 `done` 与 `error` 定义为终止事件，且字段不对等：`done` 可携带 `ChatStreamUsage`，`error` 只携带字符串；另有 `data: [DONE]` 历史兼容哨兵。
3. 同类失败流存在三种写法：Generic / Xunfei / destiny-copilot 发 `error + done`，Doubao / AgentRunner 发单个 `error`，FAQ 与合规短路发单个 `done`。前端 `consumeChatResponse` 遇 `error` 立即抛终态错误并停止读取，因此 `error` 后的 `done` 对当前前端不可达。
4. `run-stream.ts` 的 `terminalTypeOfFrame` 从 SSE 字节反解 `done/error` 推导 LiveRun 终态，订阅关闭也依赖字节里的终止帧；传输字节由此成为第二套终态事实来源。
5. ADR-0061 §6 规定「运行器写入唯一终态事件并把 LiveRun 标记终态，再由 ChatCompletionLifecycle 结算」；这与「完成生命周期闭环后才声明终态」的新共识方向相反。
6. OPT-6 Q1 曾因 LiveRun 终态在生产中无读取方、「他端停止显示为失败」缺口很窄，把「终态由领域事件声明」关闭为观察项；其否决路径还包括给 `ChatStreamFinish.outcome` 增加 `aborted` 并触碰计费决策表。

本 ADR 记录的是**协议与 owner 的重新裁决**，不是对候选 02 原文「不改变语义」的补充实现。

## 决策

### 1. 一次流只有一个完成事实，并投影为恰好一个公共终止事件

`StreamCompletionFact` 是一次聊天流在服务端闭环的唯一领域事实；公共 `ChatStreamTerminalEvent` 是它在线协议中唯一且最后的声明。二者一一对应，不允许 `error + done`、不允许传输层从字节反解终态、不允许旧 `done` / `error` / `[DONE]` 与结构化终态事件并存。旧 `ChatStreamTerminalEvent` 类型表示 `done | error` 联合，后续 spec 必须显式删除或重命名该旧类型，不得让新术语默默继承旧语义。

所有复用 `ChatStreamEvent` 的生产者一次性纳入：普通 ProviderAdapter、FAQ 短路、合规拦截、AgentRunner / LiveRun / RunEventLog / 订阅重放、destiny/copilot 复用路径，以及依赖该契约的评测、事件解析与测试夹具。发布前完成确定性整改，不留第二套协议、兼容解析或回退开关。

### 2. 唯一终止事件是结构化完成声明

公共终止事件携带显式 `outcome`（`success` / `partial` / `failed` / `stopped` 为传输语义）、可选 `ChatStreamUsage` 与可选用户可读 `error`。它不暴露 `outputText`、Agent 审计计数、原始 usage、SettlementResult 或计费结果。

`stopped` 只表达传输层的主动停止，不扩展 `QuotaOutcome = 'success' | 'partial' | 'failed'`，不给 `ChatStreamFinish.outcome` 增加计费态，不改 `QuotaSession.finalize` 的三态决策表。该约束主动区分本 ADR 与 OPT-6 原先否决的「加 aborted 计费终态」方案。

### 3. `ChatCompletionLifecycle` 是完成事实唯一 owner

ADR-0051 建立的 `ChatCompletionLifecycle` 从「完成之后的副作用编排」扩展为完成事实唯一 owner：接收或产出 `StreamCompletionFact`，驱动既有「输出合规 → 结算 → 审计落库 → 观测 flush → 记忆派发」顺序，并把同一事实投影为唯一公共终止事件。

ProviderAdapter、AgentRunner、FAQ 与合规短路只提供正文、用量、错误与停止原因等原料，不再各自构造 `ChatStreamFinish`，也不直接发终止帧。`ChatStreamFinish` 不再作为生产者的完成输入接口；旧 `onFinish(finish)` 不是第二套 owner。

FAQ 短路与合规拦截等无配额预留路径走同一 owner 的 no-settlement 完成事实路径：它们仍声明唯一完成事实与唯一终止事件，但不触发配额结算。`ChatCompletionLifecycle` 当前对 `reservedSession` 的 fail-fast 契约须在后续 spec 中按有计费 / 无计费完成事实显式拆分，不能靠短路路径自行发旧帧绕过 owner。

### 4. 唯一终止事件在生命周期闭环后发出

唯一公共终止事件必须在 `ChatCompletionLifecycle.complete` 完成之后才发出；无计费短路在对应完成事实声明之后发出。ADR-0051 §4 的「全部副作用在客户端 `done` 事件前 await 完成」修订为「全部副作用在唯一终态帧前 await 完成」，同步边界与「不异步后置」不变。

`complete()` 对业务异常仍不得 reject，非关键副作用仍受超时熔断保护；后续实现必须保证生命周期 await 自身未决时不会让订阅永久挂起。该要求属于实现约束，不改变「终态帧代表事实已闭环」的语义。

### 5. 修订 ADR-0061 §6 与重开 OPT-6 的传输终态部分

ADR-0061 §6 的「运行器写入唯一终态事件并把 LiveRun 标记终态，再由 ChatCompletionLifecycle 结算」由本 ADR **修订**：LiveRun 终态由完成生命周期产出的完成事实驱动，不由 `terminalTypeOfFrame` 从 SSE 字节反解；唯一公共终止事件在完成生命周期闭环后发出。ADR-0061 的执行与 HTTP 请求解耦、进程内存唯一真源、重连挂载与中止边界继续有效。本 ADR 同时修订 ADR-0073 §3「不推翻 ADR-0061 §6」这一附注；ADR-0073 的准入边界与运行连接所有权交接结论不变。

本 ADR 因「公共协议只有一个终止事件」主动**重开** `docs/plans/architecture-optimization-checklist-20261126.md` OPT-6 Q1 的传输终态部分，而不是因「他端停止显示」产品需求重开；重开条件的变化是用户明确允许破坏式替换并要求单一完成事实 owner。`terminalTypeOfFrame`、旧的字节终态识别与相关重放关闭分支列入一次性删除范围。

### 6. 全链路一次性整改与效果证据口径

`/to-spec` 必须把以下可证伪证据写成冻结断言：

1. 公共契约仅接受唯一结构化终止事件；旧 `done`、`error`、`error + done`、`[DONE]` 全部解析失败或被显式拒绝。
2. 每个生产者恰好发出一个终止事件，且它是最后一个事件。
3. 完成生命周期未 resolve 时读不到任何终止事件；resolve 后才可读。
4. 成功 / 部分 / 失败 / 停止 × usage / error × 实时 / 重放 / 重连 / 订阅关闭矩阵。
5. 前端、重放、评测与解析工具不再依赖 `terminalTypeOfFrame` 或旧事件类型；`chat-store.artifacts.test.ts` 中 `artifact_end(error)` 的产物错误状态语义不得被误删。
6. 对话核心链路浏览器验收与构建 / 类型 / 单测门禁。

本轮只确认机制取舍：locality、唯一 owner、单一终态事实与可断言时序。未执行对照测量，不宣称时延、事故率或质量收益已证实；未来若主张效果收益，须另给可复现的对照评测。

### 7. 取代与不推翻的边界

**取代**：2026-12-05 首轮 `grilling` 中「只收口三个 ProviderAdapter」「保持公共帧序列」「保留 `error + done`」「不改 ADR-0061 / 不碰 OPT-6」等保守结论；以及架构报告候选 02 中「不改变语义、不提出新 interface」的边界声明。依据是全仓生产点与消费点核验后确认 `done/error` 双终止、字节反解与多套完成 owner 构成协议层分裂，局部收口无法得到唯一完成事实。

**不推翻**：`QuotaSession.finalize` 三态计费决策表与 SettlementResult；ADR-0051 的恰好一次守卫、副作用顺序、AgentRun 审计构造与业务异常容错；ADR-0055 的 FAQ 匹配资格 owner；ADR-0061 的执行/连接解耦与重连作用域；ADR-0073 的准入与运行连接所有权交接。旧 ADR 正文保留为历史记录，修订关系由本 ADR 承担。

## 备选方案及否决理由

1. **只收口三个 ProviderAdapter，保留 `done/error` 与 `error + done`**：否决。公共协议仍有两类终止事件、三套失败帧序列，`run-stream.ts` 仍需反解字节；「完成事实唯一 owner」名存实亡，且与用户确认的破坏式重构目标冲突。
2. **保留 `done` / `error` 两类但强制互斥**：否决。字段仍不对等，`error` 无法承载 usage 或传输终态，重放仍需按类型猜状态；只是删除冗余帧，没有建立一一对应。
3. **给 `ChatStreamFinish.outcome` 增加 `aborted` 并统一计费决策表**：否决。直接触碰 OPT-6 已列明的计费决策表风险；`stopped` 只是公共传输终态，不应改变 `QuotaOutcome` 三态。
4. **保留 `[DONE]`、旧解析或双协议作为过渡**：否决。用户明确不保留 legacy 路径或回退开关；双份语义、双份测试与双份文档会把本次重构的复杂度长期固化。
5. **由 SSE 编码器或传输层持有完成事实**：否决。会让传输字节再次成为终态来源，并破坏 ADR-0051 的完成生命周期同步边界。

## 后果

- 公共 `ChatStreamEvent` 的终止语义破坏式替换：旧 `done` / `error` / `[DONE]` 与相关编码、解析、消费、夹具全部删除，不提供兼容解析。
- `ChatCompletionLifecycle` 的职责从「完成之后」前移为「完成事实唯一 owner」；`GLOSSARY.md` 同步修订 `ChatCompletionLifecycle`，新增 `StreamCompletionFact` 与 `ChatStreamTerminalEvent`。
- LiveRun 终态、重放日志与订阅关闭改由完成事实驱动，传输层只编码与重放，不再推导领域状态。
- 跨 `packages/shared` 公共契约、`apps/web` 多生产/消费点、重连重放、评测夹具与浏览器验收协同，属于**慢车道**：≥3 组有依赖改动面且跨包公共契约；如 `/to-spec` 后需要并行实现子代理，按慢车道调度。
- 触及对话核心链路，阶段 5 真机验收不可豁免；具体 qa-plan 路径与工具在规格 / QA 规划阶段生成，需复用登录态时使用 ego-browser 可见窗口。本轮阶段 1 不执行测试、构建或浏览器验收。
