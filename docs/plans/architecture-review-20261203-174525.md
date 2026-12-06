# /chat 与 /knowledge 的深化机会

> Architecture review · 2026-12-03 · AI-Aggregation
>
> 只呈现收拢后残留的 seam 与跨 module 编排。ADR-0008～0011、0045/0046、0050、0051、0053、0055 已决策的方向不重提。

**图例**

- 实线框 = module
- 虚线 = seam
- 红箭头 = 泄漏
- 深色厚框 = deep module

> **行号说明**：候选 01 的源码行号按 2026-12-05 落地快照更新；候选 02–06 的行号沿用 2026-12-03 走查快照，均以符号名为准。

---

## 边界声明

本报告不提出任何新 interface。仓库既有审查已把工具治理、流投影、链式状态、运行时装配、请求契约、完成生命周期、DocumentPreview 投影与 KnowledgeFaq 政策做成 deep module；以下候选只针对这些 module *之间* 残留的编排、范围裁决与传输 seam。已关闭项与不做项见文末，不重复立项。

---

## 候选 01 · 让 KnowledgeFaq 场景资格回到单一 owner

**Strong** · `in-process` · ✅ **已优化 / 已落地**（2026-12-05 · `ac69403`）

> 本候选已由提交 `ac69403`（`refactor(chat): 收拢 KnowledgeFaq 场景资格到统一政策 module`，2026-12-05 00:39）完成收口。下方 Before / After 保留原报告推理链；实际落地与设想的偏差如实记录于「实际落地」小节。

源码引用：

```text
apps/web/src/app/api/chat/_lib/chat-handler.ts:205-239（FAQ 段）· :88-92（faqMatchPolicy 注入点）
apps/web/src/app/api/chat/_lib/faq-short-circuit.ts（createFaqShortCircuitStream）
apps/web/src/app/api/chat/_lib/faq-match-policy.ts:29-49（FaqMatchFacts）· :134-150（directAnswerIneligible）· :152-218（match）
apps/web/src/app/api/chat/_lib/faq-match-policy-defaults.ts（进程内单例）
apps/web/src/app/api/chat/_lib/chat-handler.faq-scene.test.ts · faq-match-policy.test.ts · faq-short-circuit.test.ts · chat-handler.agent.test.ts · knowledge-search.test.ts
```

### Before · 两半资格，两个 seam

```mermaid
flowchart TB
  H["ChatHandler<br/>资格条件 A<br/>!approvalResume · !agent<br/>chatScene · !reservationId<br/>lastUserMsg 形状"]
  W["checkFaqShortCircuit<br/>薄 adapter：字段映射"]
  P["KnowledgeFaqMatchPolicy<br/>资格条件 B<br/>scene · 附件 · 500 字符<br/>阈值 · 选库 · 仲裁"]
  H -. "scene 硬编码<br/>'chat-short-circuit'" .-> W
  W -.leak.-> P
  T1["faq-scene.test<br/>只测 A"] -.-> H
  T2["faq-match-policy.test<br/>只测 B"] -.-> P
  classDef leak stroke:#dc2626,stroke-width:2px;
  class W leak
```

> 红色：handler 与政策 module 各自持有一半资格，中间只靠一个硬编码 scene 字符串缝合。

### After · 一个 deep module 拥有完整资格

**Small interface · KnowledgeFaq 决策**（deep module）

- ChatRequestContract 场景事实
- 资格矩阵（A ∪ B）
- FaqMatchScope / 仲裁 / 阈值
- FaqHitCount 归属
- FaqMatchingFallback

> ChatHandler 只投影请求事实；测试跨同一个 seam 断言复合条件。

### Problem / Solution / Benefits

**Problem** — FaqShortCircuit 的资格被切成 handler 过程代码与政策 module 两半，两套测试各测一半，中间没有用例守护「谁负责哪一半」。

**Solution** — 把 ChatRequestContract 的场景事实与全部资格条件收进 KnowledgeFaq 政策 module，删掉薄 adapter；handler 只消费判别结果。

**Benefits**

- locality：复合条件改一处
- interface 收窄为一次判别
- 两套测试合并跨同一 seam
- 删掉 1 个 shallow adapter

### 实际落地（2026-12-05 · `ac69403`）

以下为落地后的真实形态，与上方「After」设想对照：

- **判别键是「采纳形态」而非「是否 Agent」**：`FaqMatchFacts` 是 discriminated union——`form: 'direct-answer'`（聊天入口，命中结果直接作为答复返回）与 `form: 'context-injection'`（知识检索工具，命中结果作为权威口径进入模型上下文）。同一 Agent 请求内两种形态语义相反，故不能用「是否 Agent」一刀切。
- **完整资格矩阵内化到单一 module**：`directAnswerIneligible()`（`faq-match-policy.ts:134-150`）在**任何 embedding / 查库之前**裁决 agent / compare 场景 / 预留号 / 当前问题 / 附件 / `maxQuestionLength` 超长；`match()`（`:152-218`）统一选库、阈值（直出用 `shortCircuitThreshold`，注入用 `groundTruthThreshold`）与降级。删除了薄 adapter `checkFaqShortCircuit`，`faq-short-circuit.ts` 仅保留 `createFaqShortCircuitStream` 直出流构造。
- **13 种 `NoMatchReason` 显式化**：把原先散在过程代码里的复合条件变成可跨同一 seam 断言的判别结果；删除含生产死值的 `KnowledgeFaqMatchScene` 三值枚举。
- **接入范围比报告设想更大**：`knowledge-search` 工具侧也构造 `context-injection` facts 接入同一政策，删除工具侧重复 catch，降级归单一 owner。
- **纵深防御保留**：`chat-handler.ts:205-239` 仍保留路由侧匹配降级兜底（`FaqMatchingFallback`）与 `faqDecision.kind === 'short-circuit' && !agent` 执行侧硬守卫；这是防御性冗余，不是「handler 只消费结果」的违背。政策注入点见 `ChatHandlerConfig.faqMatchPolicy`（`:88-92`），缺省使用 `faq-match-policy-defaults.ts` 的进程内单例。
- **测试面**：`faq-match-policy.test.ts`、`chat-handler.faq-scene.test.ts`、`faq-short-circuit.test.ts`、`chat-handler.agent.test.ts`、`knowledge-search.test.ts` 均有更新，对应报告「两套测试合并跨同一 seam」的预期（10 文件，+693 / -423）。
- **术语同步**：`GLOSSARY.md` 新增 `FaqMatchEligibility`，并修订 `FaqShortCircuit` 词条的「当前问题」措辞。

> **ADR 关系：** ADR-0055 §7 已要求场景标识由三条路径显式投影、§8 已划定 Agent 执行边界——本候选是已决策方向的**未完成收口**，不冲突。落地另关联 ADR-0055 §1/§2/§3/§5/§6、ADR-0050、ADR-0021。

---

## 候选 02 · 让 ChatStreamFinish 的触发时机有 owner

**Worth exploring** · `ports & adapters`

源码引用：

```text
apps/web/src/app/api/chat/_lib/sse.ts:141-193
apps/web/src/app/api/chat/_lib/adapters/generic.ts:37-58 · xunfei.ts:32-47
apps/web/src/app/api/chat/_lib/adapters/doubao.ts:273-325
apps/web/src/app/api/chat/_lib/types.ts:71-91
```

### Before · 顺序不变量藏在实现与注释里

- `textStreamToSse` · 三回调 onText / onDone / onError
- `await onDone()` → 返回值塞进 done 帧（顺序隐含，无断言）
- `GenericAdapter` · 构造 ChatStreamFinish
- `XunfeiAdapter` · 再构造一次 ChatStreamFinish
- `DoubaoAdapter` · 手写 4 处 onFinish 分支
- `ChatCompletionLifecycle` · 只管「完成之后」

> 六条薄带，每条都要求调用方知道「完成事实何时算、带什么字段」。

### After · 一个 deep module 拥有何时／带什么

**Small interface · 流完成事实 owner**（deep module）

- 终态识别（success / partial / failed）
- ChatStreamFinish 载荷构造
- onFinish 先于 done 帧
- usage 结算口径
- 三个 ProviderAdapter 共用

> 接口只剩「喂入上游流，产出事件序列 + 完成事实」。

### Problem / Solution / Benefits

**Problem** — ADR-0051 收走了完成之后的副作用，却把「何时算完成、带什么事实」留给三个 adapter 各自实现；顺序契约以注释存在，`sse.test.ts` 零覆盖。

**Solution** — 把终态识别、ChatStreamFinish 构造与「onFinish 先于 done 帧」收进单一 module，三个 ProviderAdapter 退化为只产上游字节。

**Benefits**

- leverage：一份顺序，3 个 adapter
- locality：新 provider 不重答时序
- 顺序不变量进入测试表面
- 消除 Doubao 的 4 处重复

> **ADR 关系：** ADR-0051 §2/§4 明确「同步边界维持现状、副作用在 done 前 await」——本候选只把该顺序的 owner 补齐，不改变语义，不冲突。

---

## 候选 03 · 收拢 Agent 前置资格与配额查询

**Worth exploring** · `in-process`

源码引用：

```text
apps/web/src/app/api/chat/_lib/chat-handler.ts:134-158 · 226-256 · 319-360 · 507-515
apps/web/src/app/api/chat/_lib/agent-probe.ts:1-46
apps/web/src/app/api/chat/_lib/agent/agent-config.ts
```

### Before · 一次请求两次查同一事实

```mermaid
sequenceDiagram
  participant H as ChatHandler
  participant Q as QuotaService
  participant P as AgentProbe
  participant B as AgentStepBudget
  H->>Q: getAvailableQuota(userId) ① 环境探针
  Q-->>H: availableQuota
  H->>P: checkAgentEnvironment({availableQuota})
  P-->>H: fallback / ok
  H->>Q: getAvailableQuota(userId) ② 步数预算
  Q-->>H: availableQuota
  H->>B: resolveAgentStepBudget(...)
  Note over H: 顺序不变量散在注释：<br/>验签/过载守卫「在预留之前」<br/>consume「在预留成功之后」<br/>finally 靠布尔 flag 释放连接
```

### After · 一个 deep module 拥有资格与顺序

**Small interface · Agent 准入决策**（deep module）

- 一次可用额度读取
- checkAgentEnvironment 降级
- AgentStepBudget 换算
- 验签 / 过载 / 容量守卫顺序
- 预留与 consume 的时序
- runtime 连接的释放责任

> 输出一个准入结果；handler 不再靠布尔 flag 记住「走到第几步」。

### Problem / Solution / Benefits

**Problem** — 可用额度在一次请求内被读取两次（探针、步数预算），且准入资格、验签、过载与预留的先后规则以过程注释和 `runtimeHandedOffToRunner` 布尔量承载。

**Solution** — 把额度读取与整段准入时序收进单一 module，产出准入决策；handler 只消费结果与错误。

**Benefits**

- locality：顺序规则集中一处
- 删掉重复查库与桥接布尔
- 复合条件可跨同一 interface 测
- leverage：探针 / 预算 / 守卫共用

> **Deletion test 诚实标注：** 删掉这段过程代码，复杂度只会回到唯一调用方 `route.ts`，*不是*「散回 N 个调用方」。所以它不是 shallow module，而是「深化未完成」——故定级 Worth exploring，不以 620 行作为拆分理由（backlog「明确不做」）。

---

## 候选 04 · 让 FaqMatchScope 与文档检索范围共用一次裁决

**Worth exploring** · `local-substitutable`

源码引用：

```text
apps/web/src/app/api/chat/_lib/agent/tools/knowledge-search.ts:84-108 · 147-172
apps/web/src/app/api/chat/_lib/agent/tools/knowledge-outline.ts:65-92 · 155
apps/web/src/app/api/chat/_lib/faq-match-policy-defaults.ts · faq-match-policy.ts
```

### Before · 三套各自读库、各自「取三库」

```mermaid
flowchart LR
  KB[("KnowledgeBase<br/>active · 归属")]
  A["knowledge_search<br/>默认范围<br/>orderBy createdAt desc<br/>slice(0,3)"]
  B["knowledge_outline<br/>文档总览<br/>orderBy updatedAt desc<br/>take 10"]
  C["FaqMatchScope<br/>orderBy updatedAt<br/>最多 3 库"]
  KB -.leak.-> A
  KB -.leak.-> B
  KB -.leak.-> C
  A -. "显式选库另走<br/>verifyKnowledgeBase" .-> KB
  classDef leak stroke:#dc2626,stroke-width:2px;
  class A,B,C leak
```

> 红箭头：租户归属、活跃状态、默认范围与显式选库校验从数据库 seam 泄漏进三个 module。

### After · 范围裁决成为 deep module

**Small interface · 知识库访问范围裁决**（deep module）

- 租户归属 + active（不降级）
- 显式 knowledgeBaseId 校验
- FaqMatchScope 默认三库
- 文档检索三库 / 大纲十篇
- 一次查询，多个消费者复用

> ADR-0055 §3 已明确「两套范围可以用不同集合」——收拢的是校验与读取，不是抹平差异。

### Problem / Solution / Benefits

**Problem** — 租户归属、active 状态与「取前三库」在 `knowledge_search`、`knowledge_outline` 与 `FaqMatchScope` 各写一遍；显式选库校验又另走一条查询。ADR-0055 §6 要求归属拒绝不属于可降级异常，散落时容易在一处被降级绕过。

**Solution** — 把归属与活跃校验、显式选库校验、默认范围裁决收进单一 module，三个消费者只声明各自的集合口径。

**Benefits**

- locality：ACL 拒绝只一处
- leverage：一次读库 3 个消费者
- 删除重复 defaultFind 函数
- 测试跨同一 seam 断言越权

> **ADR 关系：** 与 ADR-0021 §1（双保险多租户隔离）、ADR-0055 §3/§6 同向；**不**推翻「FAQ 范围与文档范围相互独立」这一已决策差异。ARCH-CK-05 已保留 `RerankProvider` seam，本候选不动它。

---

## 候选 05 · 消费 RunEventLog 时不再反解 SSE 字节

**Speculative** · `in-process`

源码引用：

```text
apps/web/src/app/api/chat/_lib/agent/run-stream.ts:16-50 · 70-94 · 145-171
apps/web/src/app/api/chat/_lib/agent/agent-runner.ts:1041-1046
apps/web/src/app/api/chat/_lib/agent-resume-abort.test.ts:43
```

### Before · 传输字节成为第二套事实来源

```text
frame → TextDecoder → split('\n\n') →
filter('data:') → JSON.parse → event.type
→ done = completed / error = failed
```

`pumpRunStream` —泄漏→ 订阅回调 —泄漏→ 历史重放

> 测试夹具自己又写一遍分帧，编码/解码不对称永远测不出来。

### After · 终态由领域事件声明

```mermaid
flowchart LR
  R["AgentRunner<br/>onFinish 终态事实"] --> E["RunEventLog<br/>领域事件序列"]
  E --> P["pumpRunStream<br/>只追加帧"]
  E --> S["订阅 / 重放<br/>只编码与重放"]
  R -. "唯一终态来源" .-> E
  classDef deep fill:#0f172a,color:#fff,stroke:#0f172a;
  class R deep
```

> 传输层不推断领域状态；`terminalTypeOfFrame` 收敛为单一用途或删除。

### Problem / Solution / Benefits

**Problem** — LiveRun 终态由 SSE 字节反解得出，与 AgentRunner 已有的 onFinish 终态事实并存；传输契约变更时这条 seam 不会同步。

**Solution** — 由 AgentRunner 声明唯一终态事实，泵与订阅只负责追加、编码与重放，不再各自反解 done/error。

**Benefits**

- locality：终态只有一个 owner
- interface 不再暴露字节格式
- 删除测试夹具里的解析器副本
- 与 ChatStreamContract 同源

> **⚠ 与既有清单冲突，仅在重开条件成立时推进。** 该方向是 `docs/plans/architecture-optimization-checklist-20261126.md` 的 OPT-6，Q1 已于 2026-12-02 **明确关闭并降级为观察项**：LiveRun 三种终态在生产中无读取方，缺口仅限「他端停止显示为失败」，补中止帧须改公共流协议、按原方案全做须触碰计费决策表。清单给出的重开条件为：出现生产读取方 / 产品要求他端显示已停止 / 新增不发终态帧的 runner 退出路径。**本报告不主张现在重开**，仅记录为已被评审过、条件变了才值得动的观察项。

---

## 候选 06 · 收口 ChatEntryIntent 的两个剩余入口

**Speculative** · `in-process`

源码引用：

```text
apps/web/src/components/home/home-content.tsx:191
apps/web/src/app/chat/chat-workspace.tsx:402-420
docs/plans/2026-10-30-chat-knowledge-architecture-backlog.md · ARCH-CK-07 / ARCH-CK-08
```

### Before · 入口意图有两条未被消费的事实

```mermaid
flowchart LR
  Home["首页灵感入口<br/>?new=true&prompt=..."]
  Goal["?goal= 入口"]
  Intent["ChatEntryIntent<br/>固定优先级互斥"]
  Input["对话输入预填"]
  Goal --> Intent --> Input
  Home -.leak.-> Input
  classDef leak stroke:#dc2626,stroke-width:2px;
  class Home leak
```

> 红箭头：`prompt` 生成后无处消费；同一意图两个参数，只有一条生效。

### After · 同一意图字段，单一入口

```mermaid
flowchart LR
  Home["首页灵感入口"]
  Goal["?goal= 入口"]
  Intent["ChatEntryIntent<br/>prompt / goal 等价归一<br/>优先级唯一"]
  Input["对话输入预填"]
  Home --> Intent
  Goal --> Intent
  Intent --> Input
  classDef deep fill:#0f172a,color:#fff,stroke:#0f172a;
  class Intent deep
```

> 不改首页跳转文案，不新增自动发送；URL 清理后不残留已消费参数。

### Problem / Solution / Benefits

**Problem** — ARCH-CK-07 仍为「待分析」：首页灵感入口生成 `?prompt=`，ChatWorkspace 只消费 `goal/pack/agent/new`，意图事实被静默丢弃；ARCH-CK-08 的对比视图顶部避让同样未收口。

**Solution** — 在既有 ChatEntryIntent 内把 prompt 与 goal 归一为同一意图字段并定优先级；对比视图避让并入同一页面编排回合，不新建第二条 URL 解析路径。

**Benefits**

- locality：入口规则只一处
- 不新增平行 seam
- 窄屏与桌面端共用同一断言
- 复用 ARCH-CK-04 已确认契约

> **定级说明：** 这是仓库 backlog 已登记、已定界、只差立项的**剩余待办**，不是新架构发现。按 fast lane 局部修正处理即可，故为 Speculative；不因「看起来小」而默认重做布局或协议。

---

## 已关闭 / 明确不做 · 不重复立项

- **ToolExecutionPipeline / StreamEventApplier / AgentRuntimeContext**：ADR-0008～0011、0045/0046 已做深，不以 agent-runner 行数为由重拆。
- **ConversationOrchestrator 与双快照**：ADR-0046 唯一协调位置，不引入事件总线、不拆平行 Store。
- **ChatRequestContract / ChatCompletionLifecycle**：ADR-0050/0051 已收口；仅其残留编排见候选 01/02。
- **CrossEncoderRerank 政策**：ADR-0030 已权威，不另写多库精排政策。
- **DocumentPreviewDrawer**：deletion test 表明已有良好 depth / leverage / locality，明确不拆。
- **KnowledgeFaq 政策 module 本身**：ADR-0055 已建立，不重议实体分层与阈值数值。
- **RerankProvider / ChatStreamSessionDeps 等 seam**：ARCH-CK-05 已逐字段审查并保留，不为「更易 mock」新增 seam。
- **旧版 RAG 索引版本护栏**：核心评审 §10.1 判为局部并发正确性修正，不需要新架构层。

---

## 最高优先级建议（Top recommendation）

> **状态更新（2026-12-05）：候选 01 已完成收口并落地**（提交 `ac69403`）。原文此处主张「先做 01」，现已兑现，故不再作为待办建议保留；原论证留作历史记录。

原报告论证（2026-12-03）：

> 它不是架构重做，而是 ADR-0055 已决策方向的未完成收口：资格被 handler 过程代码与政策 module 各持一半，两套测试各测一半，复合条件（场景 × 附件 × 500 字符 × 审批恢复 × 预留号）没有用例守护那道缝。改动面最小、漏判风险最高，且不触碰任何已做深的 Agent / 工具 / 完成生命周期 module。

落地结果（2026-12-05）：该收口已由 `ac69403` 完成，详见「候选 01 · 实际落地」小节。其余候选中 02 / 03 / 04 仍为 Worth exploring、05 / 06 为 Speculative，维持只读评审结论，**未重排优先级**；如需调整下一步顺序请另行说明。

---

本报告为只读架构走查产物（2026-12-03），已转为 Markdown 落入 `docs/plans/`。候选 01 于 2026-12-05 由提交 `ac69403` 落地，其余候选仍为只读评审结论。词汇取自 `GLOSSARY.md` 与 codebase-design；未提出任何具体 interface；结论以所列源码符号、ADR 与 backlog 状态为依据。原走查未执行测试或浏览器验收；候选 01 的落地提交附带了单元测试更新。
