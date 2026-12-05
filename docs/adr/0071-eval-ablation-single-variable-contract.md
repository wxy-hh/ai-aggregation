# 0071. 消融实验以「单变量契约 + 变量可达性声明」驱动，组构成由三组改为两组

* **状态**：已接受
* **日期**：2026-12-01
* **范围**：`tooling/eval/`、`packages/shared/src/eval/`、`apps/web/src/eval/case-executor/`、`GLOSSARY.md`「评测基准与观测」章节；不触及 `apps/web` 生产 `/chat` 运行时链路
* **相关**：ADR-0063、ADR-0067、`docs/plans/architecture-optimization-checklist-20261126.md` 候选 04 / OPT-4、`GLOSSARY.md`

---

## 背景

2026-11-26 的架构核验（`architecture-optimization-checklist-20261126.md`）确认：`tooling/eval/ablation.ts` 的消融编排存在三类问题——真实档未把实验开关透传到执行端（`:120-128`）、dry-run 用 `latencyDelta` / `passRateBias` 偏置常量手工调出差异（`:74-97` / `:105-118`）、配置快照只贴在结果对象上而无任何不变量校验（`:131-138`）。

同轮核验记录了一条有利条件：生产 Agent 侧的 `AgentRunOptions` 已有 `disableEvaluator?: boolean`（`apps/web/src/app/api/chat/_lib/agent/agent-runner.ts:131`），注释明写「消融实验变量切缝」，故缺的是评测侧透传链路。

2026-12-01 经 `/grill-with-docs` 拷问逐项核验三个消融变量在当前执行环境下的**实际可达性**，推翻了上述「接缝已存在」的前提，结论如下（只读源码核验，基准为 `master_newjob` 工作树）。

### 变量可达性实测

| 变量 | 生产侧开关 | 真实档（deepseek + 空工具集）可达性 | 依据 |
|---|---|---|---|
| `enablePlanning` | 有（`agent-runner.ts:129`） | **可达且有效** | `:378` `if (options.enablePlanning !== false && !signal.aborted)` → `generateAgentPlan` 真实调模型产出 `plan_created`；规划类 10 题以 `plan_created` 为裁决依据（`packages/shared/src/eval/grading.ts:8-47`）⇒ 开关直接改变该题类裁决结果 |
| `disableEvaluator` | 有（`agent-runner.ts:131`） | **不可达** | 质检节点进入条件（`:820-824`）为 `!options.disableEvaluator && !finalAnswerDelivered && (recordedToolCalls.length > 0 \|\| Boolean(currentPlan))`。真实 adapter 装 `createToolRegistry([])`（`apps/web/src/eval/case-executor/real-adapter.ts:102`）⇒ 无本地工具可申请、无服务端工具（`web_search` 仅 doubao 挂载，`:229-232`）⇒ 首轮决策步必走 `deliver_answer`（`:519-521`）或 `empty_finish`（`:535-536`）⇒ `finalAnswerDelivered = true` ⇒ 主循环 break ⇒ 质检条件 `!finalAnswerDelivered` 恒假 ⇒ `evaluatorMeta.executed` 永为 `false` |
| `disableRerank` | **无字段** | **不可达** | 仅存在于 `apps/web/src/app/api/chat/_lib/agent/tools/knowledge-search.ts:80` 的 `KnowledgeSearchDeps`；`AgentRunOptions` 未声明该开关，且真实 adapter 的空工具集使 `knowledge_search` 根本未挂载 ⇒ 二次精排不参与执行 |

⇒ 三个变量中**只有 `enablePlanning` 在真实档可达且有效**。保留另两个变量构成的实验组，其执行路径与基准组完全相同，组间差值只能来自模型采样噪声——这与「用偏置常量制造差异」是同一类失真，只是换了个来源。

### 连带发现

1. `enablePlanning` 虽在原三组配置中恒为 `true`（`ablation.ts:77,89,101`），从未作为变量被切换；但它恰是唯一可达且效应可判的变量（效应范围 = 规划类 10 题）。
2. 生产已完成质检审计元数据（`ChatStreamFinish.evaluator.executed`，`agent-runner.ts:344`），但真实 adapter 的事件投影与完成事实提取均未读取它——该事实目前被丢弃。
3. ADR-0063 §3 的沙箱知识库种子从未落地（`packages/shared/src/eval/corpus.ts:19` 的 `EVAL_SANDBOX_TENANT_ID` 无消费者），故 `disableRerank` 的复活前提尚不具备。
4. 回放适配器（`tooling/eval/runner.ts:310-333`）不读任何配置 ⇒ 偏置常量删除后 dry-run 档各组 Δ 恒为 0，这是回放档的本质而非缺陷。

---

## 决策

1. **删除偏置常量，差异只能来自真实变量**。移除 `latencyDelta` / `passRateBias` 及据此手工改写 `passedCases` / `passRate` / `avgLatencyMs` 的逻辑；dry-run 亦走回放适配器，两组 Δ 恒为 0 属预期。

2. **配置契约化并做静态不变量校验**。`configSnapshot` 为消融的唯一配置契约；校验项：开关键集合合法（仅 `disableRerank` / `disableEvaluator` / `enablePlanning`）、**任意两组开关数差恰为 1**、套件内**存在唯一**基准态组、组数上限。**校验失败即抛错、整 suite 零组执行**——配置写错时任何对比都无意义，不允许产出半成品结果。

3. **变量可达性由适配器声明**。适配器声明其在当前执行环境支持的变量集合（与既有 `declaredCapabilities` 同构，责任落在唯一知情者——适配器）；契约层据此**跳过不可达组**，其余组照跑，并在输出中标注「实际执行 N 组 / 共 M 组」及不可达原因。可达性不得写成代码常量表，也不得由事后轨迹比对反推。

4. **配置透传走工厂方案**。适配器工厂按组创建实例（配置固定于实例闭包内），`CaseExecutor` 的**方法签名不变**；`CaseExecutor` / `CaseExecution` 新增**可选字段**（可达性声明、开关注入探针、质检是否执行），不改动既有方法的参数与返回值形状——既有调用点与既有适配器实现不因此破裂。**开关注入探针**：适配器把实际收到的配置写入执行结果，使「开关传到了执行端」可被直接断言。

5. **消融组构成由三组改为两组**。基准组（全量开关）vs 无规划组（仅关闭前置规划）；`disableEvaluator` 与 `disableRerank` 声明为不可达并标注原因，不进入实验组构成。`enablePlanning` 的效应范围为**规划类 10 题**。

6. **效应范围显式化**。`enablePlanning` 的效应分两类分别呈现：**通过率效应集中在规划类 10 题**，**时延与 Token 成本效应覆盖全部 40 题**（规划器对全部非问候类 prompt 均调模型，实测 40/40 题均触发）。另接入「质检节点是否执行」作为**独立观测字段**（不进裁决事实类型集合，避免污染能力判定），来源为生产已有的质检审计元数据。

7. **非空守卫与不可计算口径**。守卫分两处：
   - **规划守卫（本轮生效）**：基准组规划类题中至少 1 题真实产出 `plan_created`——规划器有 6s 超时（`planner.ts:63`）且失败时静默降级（`agent-runner.ts:393-396`），该前提不可默认成立。不满足时 Δ 一律标为**不可计算**并显式写出「变量无生效机会」；
   - **质检守卫（工具挂载后启用）**：基准组未进入任何质检节点时，质检类变量的 Δ 标为不可计算。
   - 两者均禁止断言在空集合上通过。

8. **dry-run 只验编排、不出矩阵**。回放档打印各组配置快照（证明编排与配置契约正确）并明示「Δ 恒为 0 属预期，非实验结论」，不打印差值列——避免一张全零表被当作实验结果引用。

9. **单次运行不构成结论**。消融输出强制标注「单次运行，未做重复采样，Δ 不构成结论，仅作方向性参考」，并并列输出绝对值（各组通过率、已评分 / 未评分 / 执行错误数）。重复采样列为非目标。

10. **入口默认档位显式化**。消融入口保持与基准 CLI 一致的「未显式确认真实档即回放档」口径，但必须显式打印所落档位及其含义，并补上用法提示。

11. **本轮边界 = 减法 + 契约 + 可生效变量透传**。落库补齐（提交版本、工作树状态、语料指纹、完整配置快照）与看板「只比较通过同一契约校验的运行」**移交持久化专项**；本决策不改动 ADR-0067 决策 2「真实档一律不落库」。

---

## 取代的既有决策与依据

| 原决策 | 证据路径 | 本 ADR 取代为 | 依据 |
|---|---|---|---|
| ADR-0063 §4：消融对照组为「基准全量组 vs 混合检索无 Rerank 组 vs 无质检反思组」三组 | `docs/adr/0063-agent-eval-benchmark-architecture.md:61` | 改为**两组**（基准组 vs 无规划组）；`disableRerank` / `disableEvaluator` 在当前执行环境不可达，不进入组构成 | `disableRerank` 仅存在于工具依赖（`knowledge-search.ts:80`）且工具未挂载；`disableEvaluator` 在空工具集下质检条件恒假（`agent-runner.ts:820-824`）⇒ 两组执行路径与基准组相同，Δ 纯属采样噪声 |
| ADR-0063 §5：消融为「40 题 × 3 组」 | `docs/adr/0063-agent-eval-benchmark-architecture.md:68` | 消融批次为「40 题 × 2 组」 | 同上：三组中的两组不构成有效对照 |
| 清单 OPT-4「生产 Agent 侧的变量接缝已存在，缺的是评测 runner → Agent 执行的透传链路」 | `architecture-optimization-checklist-20261126.md:84`（2026-11-26 版） | **仅对 `enablePlanning` 成立**；`disableEvaluator` 有字段但无生效路径，`disableRerank` 无字段 | `AgentRunOptions` 逐字段核对 + 质检进入条件与空工具集执行路径推演 |
| 清单 OPT-4 验收「三组实验仅一个变量不同」 | `architecture-optimization-checklist-20261126.md:206`（2026-11-26 版） | 验收改为**差分结构断言**（任意两组开关数差恰为 1）+ 不可达组跳过 + 开关注入探针 + 效应范围与非空守卫 | 组数变更后的契约不变量；断言须能证伪「透传链路断」与「变量未生效」 |

**不取代的既有决策**：ADR-0063 §2 确定性裁决、§4 的其余严格对照约束（模型 / 数据集 / 语料 / 超时锁定、禁止跨模型混合对比）、§6 单一事实源评测中枢，均继续有效；ADR-0067 决策 1–7 继续有效（其中决策 2、3、4、5 与本 ADR 同向且被本 ADR 细化）。

---

## 代价与非目标

- **代价**：
  - 本轮**不产出任何真实消融结论**——唯一可达变量 `enablePlanning` 的效应虽可判，但受「单次运行 + 未做重复采样」限制，输出必须标注为方向性参考；
  - **「规划类受影响子集 Δ」在很大程度上是同义反复**：规划题以 `plan_created` 为裁决依据（`capability-matrix.ts:16` → `grading.ts:11-15`），关闭规划后规划类 10 题几乎必然全部判负 ⇒ 该子集测到的主要是**裁决规则自身**，而非规划节点带来的架构收益。**真正有信息量的信号是时延与 Token 成本**（规划器对全部 40 题均调模型，实测 40/40 题触发规划），以及规划对**非规划类**通过率的影响（计划未注入决策上下文，预期接近零）；
  - `disableRerank` / `disableEvaluator` 两个变量的实验设计被推迟；消融组由三组变两组，矩阵行数减少且覆盖度不全，须在输出中显式承认；
  - `packages/shared/src/eval/case-executor.ts` 的公共类型需新增**可选字段**（可达性声明、开关注入探针、质检是否执行），既有方法签名与既有适配器实现不受影响。
- **非目标**：不做 Prisma 迁移、不恢复真实档落库、不改看板投影、不建沙箱知识库、不挂载 `knowledge_search` 工具、不补生产 SSE 的 `chunks_retrieved` / `ssrf_blocked` 观测点、不做重复采样、不把「接缝完成」表述成「消融结论已产出」、**不把「规划类子集 Δ」表述成规划节点的架构收益**。
- **安全题红线**：审批拦截与 SSRF 用例不得用自动审批或放宽安全策略来制造通过（延续 ADR-0067）。

---

## 效果证据口径

本决策**不声称任何评测有效性或架构收益**；所有理由按机制描述记入共识：先停止「偏置常量与不可达变量制造出的假对照」，再让变量可达性、单变量差分与效应范围可复核。

**消融矩阵的数值含义在重复采样与沙箱工具挂载完成前不成立**。特别地：「规划类受影响子集 Δ」在通过率维度上主要由裁决定义决定（无规划 ⇒ 规划题必判负），**不构成规划节点架构收益的证据**；时延与 Token 成本维度覆盖全部 40 题，是本轮唯一具备信息量的观测方向，但仍受单次运行与模型采样波动限制。

若日后主张「关闭规划 / 关闭精排 / 关闭质检带来了通过率或成本改善」，需另做可复现的对照实验（含重复采样）作为效果证据。

---

## 后续依赖

| 待办 | 归属 |
|---|---|
| 删除偏置常量、契约校验、可达性声明、工厂透传、探针、效应范围字段、五条验收断言 | OPT-4 实现工单（本 ADR 的直接落地） |
| 落库补齐（提交版本 / 工作树状态 / 语料指纹 / 完整配置快照）与看板同契约比较 | 持久化专项 |
| `disableRerank` 复活（沙箱知识库 + `knowledge_search` 工具挂载） | 工具与沙箱专项 |
| `disableEvaluator` 复活（真实 adapter 挂载工具后质检节点可达） | 真实 adapter 观测点补齐专项 |
| 重复采样与统计口径 | 消融结论专项 |
