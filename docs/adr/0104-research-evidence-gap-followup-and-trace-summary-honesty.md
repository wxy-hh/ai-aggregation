# ADR-0104：深度调研证据缺口增量补查与工具过程元信息去水分

- **状态**：已接受（经独立产品复审修订，见「修订记录」）
- **日期**：2026-12-26
- **关联**：延续 [ADR-0014](0014-capability-packs-and-session-tool-scoping.md)（能力包工具白名单）、[ADR-0037](0037-artifact-versioning-and-section-patch.md)（产物与章节补丁）、[ADR-0038](0038-agent-plan-dag-and-interactive-checkpoints.md)（计划与干预）、[ADR-0083](0083-duplicate-webhook-push-defense-by-terminal-lock.md)（写操作终态防重推）、[ADR-0102](0102-plan-step-budget-exhaustion-honesty.md)（预算耗尽诚实收尾）、[ADR-0103](0103-deep-research-delivery-phase-and-budget-alignment.md)（深度调研阶段语义推进与交付解耦）

## 背景

第一、第二优先级修复后，预算耗尽不再误标红叉，深度调研收敛为「3 检索阶段 + 1 交付阶段」并如实展示「正在撰写报告…」。真机验收后仍剩两类影响产品可信度与可用性的问题：

1. **过程条元信息名不副实**：
   - `getCompleteSummary` 把成功的 `web_search` 次数与 `web_fetch` 次数直接相加显示为「引用 N 个来源」。实际上一次搜索只是拿回若干条线索（列表 URL 并未存入 `ToolCallRecord`），并非精读或引用了一个信源。实测 22 场深度调研中 `web_search` 场均 10.0 次，`web_fetch` 场均仅 0.6 次。
   - 末尾的「耗时 X.Xs」只是各次工具自身 `durationMs` 之和（通常约 4~6s），而整场深度调研耗时大头是模型推理与撰写（本地实测平均约 50.8s）。消息上的 `reasoningDurationMs` 既不包含撰写也不持久化到历史，不能冒充全轮总耗时。
2. **报告有缺口时没有低成本补救路径**：
   - 计划卡「调整」按钮只在 `!isFinished` 且仍有 `pending` 步骤时显示；一旦报告收尾（哪怕因零进展跳过了检索环节、或预算耗尽降级），按钮就消失。
   - 「重新生成」（`reload`）截掉上一轮重跑原提问，丢弃上一轮 `plan` 与工具记录，整轮重新检索扣费（实测一场约消耗 6.8 万额度单位）。
   - 上一轮模型看到的网页原文只存在于服务端单次运行内存，跨轮不会重传；若增量补查期望模型在旧报告基础上精改，必须显式把旧报告产物正文作为上下文提供。

## 决策

### 1. 工具过程条元信息去水分（全 Agent 模式共享）

- `getCompleteSummary` 将原来的「引用 N 个来源」替换为**单个合并短语**（占 `candidatePhrases` 的第 1 个槽位，不与图片/外部工具争抢名额）：
  - 只有 `web_search` 成功调用：`检索 N 次`；
  - 只有 `web_fetch` 成功调用：`精读 M 篇`；
  - 两者都有且 `M > 0`：`检索 N 次 · 精读 M 篇`（同 1 个短语，内部用 ` · ` 连接）；
  - 两者都有但 `M === 0`：只显示 `检索 N 次`（不显示「精读 0 篇」）。
- 该短语仍与「生成 N 张图片」「调用外部工具」「调用 MCP」按既有规则取前 2 个结果短语拼接（例如「检索 7 次 · 精读 2 篇 · 生成 1 张图片」或只有检索时第 2 槽位留给图片）。
- 工具耗时短段统一改标签为 **`工具耗时 X.Xs`**（全失败态同步改为 `N 次调用均失败 · 工具耗时 X.Xs`），全失败警示色逻辑不变。
- **不改 `packages/shared` 的 `ToolCallRecord`、流式事件类型或 `PlanStep` 契约**。历史已持久化消息回看时立即按新口径展示。

### 2. 增量补查入口：只对「末条深度调研回答且存在证据缺口」开放

`hasEvidenceGap` 纯函数精确判定（集中一处导出，与代码真实 summary 常量严格对齐，不按模糊印象自造词）：

**前置条件（全部满足）**：
- 当前开启 Agent 模式；非用户消息、非流式中（`!isStreaming`）、全局无进行中生成（`!isLoading`）；
- 该消息是**当前会话最后一条 assistant 消息**（与 `reload`、`confirmApproval` 的末条契约一致，防止跨话题污染上下文）；
- 该消息关联了 `plan`（`plan.steps.length >= 2`），且属于深度调研或补查产出的计划语义（排除 `summary === '提前交付，步骤已略过'` 的主动提前结束步骤——这类步骤不计入缺口）。

**缺口条件（满足任一）**：
1. 任一非末步步骤 `status === 'failed'`；
2. 任一非末步步骤 `status === 'skipped'` 且 `summary !== '提前交付，步骤已略过'`（自然涵盖 `信息已充分，本阶段未执行检索`、`前序检索已收敛，本阶段未执行`、`检索预算已达上限，未执行`、`执行时间已达上限，未执行` 等）；
3. 任一步骤 `summary` 包含 `'未继续补充检索'` 或包含 `'部分检索因'`（覆盖末步降级交付文案 `已基于已收集资料完成报告交付（部分检索因达到上限未执行）`）；
4. 消息本身 `stopped === true` 或 `failed === true`。

**明确排除**：单纯的「部分完成（…）」步骤摘要**不单独触发**按钮——实测大量此类情况只是「单轮第 4 个并行搜索超出单轮 3 次上限未执行」，但已有多次成功检索且整场 `outcome === 'success'`，弹按钮会制造焦虑诱导二次扣费（除非该步同时为 `failed`/`skipped` 被规则 1/2 覆盖）。

**按钮形态**（计划卡展开区底部，热区 ≥44px，符合 `DESIGN.md`）：
- 按钮文案：`补充未完成的检索并更新报告`；
- 上方一行小字列出最多 2 个缺口环节标题（超出写「等 N 个环节」），例如 `未覆盖环节：多信源交叉验证，对比差异观点与趋势`；
- 小字固定附一句：`仅补充检索，不会重复执行推送等外部动作`；
- 目标产物提示：
  - 能按 `message.artifactIds` 精确匹配到会话 `artifacts` 池中的完成态非图片产物、且长度未超服务端注入上限 → 提示「将更新右侧工作台原报告」；
  - 未命中原产物（如历史归档恢复丢失 `artifactIds`）或超过注入上限 → 提示「将生成一份整合补充后的新版报告」。

### 3. 补查请求：显式可选标记，不走自然语言前缀伪装机器指令

- 点击按钮后，前端发送一条**人话用户消息**留在对话流（例如 `补充未完成的检索（<缺口环节名>）并更新报告`），**不在用户消息文本里塞隐藏机器前缀**。
- 在 `sendMessage` 的 `options` 增加 `researchFollowUp?: { sourceMessageId: string }`，经 `request-projection.ts` 写入请求体 `researchFollowUp: true`（布尔标记即可，缺口详情放在用户消息正文与系统上下文中）；在 `packages/shared/src/chat-wire-contract.ts` 的 `parseChatRequestBody` 增加该**可选布尔字段**的校验与透传（仅 `agent` 模式保留，与 `artifactContext` 同规则；非 agent 请求强制剥离）。
- 补查请求**不受用户当前会话工具芯片/开关漂移影响**：服务端 `isResearchFollowUp` 分支不读取 `activeCapabilityPackKey` 的白名单限制、不读取前端 `disabledToolKeys` 对 `web_search`/`web_fetch` 的停用、不执行外部工具（见下）。
- **低余额/环境降级防静默扣费**：若准入阶段或 `checkAgentEnvironment` 对补查请求返回降级（如可用额度 `< 4096` 触发 `fallback`），服务端**拒绝按普通聊天执行补查**，直接返回明确的中文错误提示（如「当前额度不足，未能执行联网补查，请充值后重试」），不静默输出一段没有联网、没看报告原文的通用回答扣费。

### 4. 补查执行环：无计划只读环 + 独立无工具收尾步 + 固定撰写态信号

- **不生成计划卡、不调用 Planner**：`enablePlanning: false`，`currentPlan = null`。
- **工具与副作用物理隔离**（全部在服务端 `chat-handler.ts` / runner / `runtime-context` 落地）：
  - 工具只保留只读检索：内置 `web_search`、`web_fetch`（若用户有可用知识库，允许保留 `knowledge_search`），明确**剔除 `image_generate`**（防止补查变成画图）；
  - 服务端启用现成的 `excludeExternalTools: true` 机制（`runtime-context.ts` 已有开关，一键跳过用户 Webhook、MCP、官方连接器）——补查模式下强制为 `true`；
  - 强制 `notifyFeishuOnComplete: false`（关闭「完成后飞书通知我」自动推送旁路），不执行任何写审批。
- **轮次与预算收敛**：
  - 补查 `maxSteps` 固定传小预算（如准入 `resolveAgentStepBudget` 以 `maxSteps = 4` 计算预留，使 `reserveOutputLimit` 只需 8,192 而非 16,384；服务端 `maxSteps` 上限封顶 4，传给 runner 的 `maxSteps` 即准入算出的 `agentBudget.steps`，不再按 `deep-research` 的 `8` 预留）；若低余额使准入 `steps < 2`（`AGENT_MIN_STEPS`）则按准入失败明确拒绝。
  - 工具轮循环最多 **3 轮**工具决策（或全局工具调用上限 12 次内收敛），到顶后**必须进入独立无工具收尾步**撰写补丁/新版报告；
  - 补查 `deliver_answer` / `empty_finish` 分支**不直接在决策步 `emitText` 长报告**（避免决策步 token 挤压截断，也避免漏掉补丁失败提示时机），统一结束工具环进入 `shouldSummarize: true` 的无工具收尾步（`maxOutputTokens` 用 8,192 即可覆盖局部补丁或中等篇幅新版报告，并受剩余预留额度封顶）；
  - 补查显式 `disableEvaluator: true`（跳过通用质检自愈步，防止通用质检按整篇原报告挑刺把补查拖成第二场调研）。
- **「正在撰写报告…」信号（零新增 SSE 事件类型）**：
  - runner 在进入无工具收尾步前，若为补查模式，通过既有 `agent_note` 事件下发一条固定常量文案旁白（如常量 `RESEARCH_FOLLOW_UP_COMPOSING_NOTE = '补查检索完成，正在撰写更新后的报告'`）；
  - 前端 `message-item.tsx` 计算 `isComposingReport` 时，额外对该固定旁白命中（或补查消息正文/`artifactIds` 已有产出）的情况返回 `true`，使 `AgentTrace` 在无运行中工具时显示「正在撰写报告…」而非「正在思考下一步…」。该旁白不进正文、不归档，只在本次过程明细里如实记录。

### 5. 原报告定位、上下文注入与更新结果反馈

- **原产物精确匹配（绝不回退到最后一个产物）**：只取 `sourceMessage.artifactIds` 中能在 `artifacts` 池命中的 `status === 'complete' && type !== 'image'` 产物（多个时取最后一个命中项）。**禁止**使用 `artifactContextField()`（它会回退到 `editable[last]` 且受工作台开关限制）。
- **手工构造 `artifactContext`**：当命中目标产物且未超上限时，直接传 `{ workspaceOpen: true, directory: [{ id, type, title }], focus: { id, type, title, content, outline } }`——**强制 `workspaceOpen: true`**（绕过 `resolveArtifactContext` 的 `workspaceOpen === true` 硬门禁，且不改用户屏幕上的工作台展开状态）；不改变 `activeArtifactId` 屏幕状态，但收尾完成后目标产物版本链自然更新。
- **分支更新策略**：
  - **命中且未超限**（带标题 Markdown ≤ 30,000 字、其他 ≤ 6,000 字）：收尾步指引模型沿用原 `identifier`，用 `SectionPatch`（`section` 原样抄「标题目录」中的行）更新需补强章节并补充必要新章节；标签外只写简短说明补了什么（200 字内）。
  - **未命中原产物或超限**：指引模型用**全新 `identifier`** 输出 `<artifact>` 完整新版报告（标题为「原标题（补查更新版）」），整合原报告已有有效信息与本次补查成果，绝不使用原 `identifier`（避免与 `oversize` 服务端「不得修改或重写该产物」指令冲突，也绝不 patch 无关文档）。
- **补丁未应用的诚实反馈**：补查流结束时（`finalize`），前端检查本次补查新写入的 `patchReport`（及草稿丢弃 `notice`）：若存在 `status !== 'applied'` 的补丁结果或新版本未生效，在新气泡正文末尾如实追加一句中文提示（例如「提示：部分章节更新未能应用，请打开右侧工作台查看详情。」），不只依赖藏在默认收起工作台里的 `patchReport` 面板。

### 6. 与 ADR-0083 的关系

本决策细化而非推翻 ADR-0083：「调整」按钮的 `hasSuccessfulWrite` 屏蔽保持不变（调整计划续跑仍可能跑写工具）；补查入口之所以不被 `hasSuccessfulWrite` 屏蔽，是因为补查在服务端通过 `excludeExternalTools` 与内置工具白名单物理隔离了一切写工具与外部推送。

## 修订记录（2026-12-26 独立产品复审后修订）

初版 ADR-0104 经独立上下文评审子代理（核对源码与本机 PostgreSQL `agent_runs` 22 场真实数据）复审，用户确认推翻/修正以下初版决策：

1. **取代初版第 3 条的「本地生成 2~3 步精简计划卡 + prompt 前缀识别、沿用 ADR-0103 阶段推进」→ 改为无计划只读补查环 + 显式 `researchFollowUp` 布尔请求字段**。依据：
   - runner 中 `currentPlan` 仅由 Planner 赋值，前缀「请根据已调整的计划继续执行」会使 `isStageResearchMode=false` 退化成最多 6 轮无计划普通循环且不出计划卡（`agent-runner.ts:531-563`、`agent-runner.test.ts:5266`）；
   - ADR-0103 的 `researchSearchStepCount` 只由 `maxSteps` 折算（满配恒为 3，`agent-runner.ts:536`），2 步补查计划的交付步会被误判为检索步；
   - `sendMessage` 文本直接进用户气泡与持久化 wire 历史，机器前缀会污染界面与上下文。
2. **修正「只要传 `focus` 就能不看工作台更新原报告」**：`resolveArtifactContext` 要求 `workspaceOpen === true`（`artifact-context.ts:126`），且 `buildArtifactContextRequest`/`loadConversation` 会回退到最后一个产物；改为精确按 `message.artifactIds` 匹配并手工传 `workspaceOpen: true`。未命中或超限时改为新 `identifier`（避开 `oversize` 指令冲突）。
3. **收紧证据缺口判定**：初版自造文案「部分动作未执行成功」与代码实际 `部分完成（…）` 不符；补入末步 `部分检索因…` 文案；排除健康报告中的单轮超限「部分完成」；限定为当前会话最后一条 assistant 消息且属深度调研计划语义。
4. **强化 D7 只读物理隔离**：`pack.toolWhitelist` 只过滤内置工具，外部 Webhook/MCP/连接器走 `disabledSet` 旁路，`notifyFeishuOnComplete` 走 lifecycle 推送旁路；补查强制 `excludeExternalTools: true` + 关闭飞书完成通知 + 强制内置只读工具集，并剥离 `disabledToolKeys`/`capabilityPack` 漂移干扰；低余额 `agentFallback` 时明确拒绝补查而非静默降级普通对话。
5. **过程条短语合并而非两段并列**：避免拆两段后 `slice(0, 2)` 挤掉「生成 N 张图片」；`web_fetch` 为 0 时不显示「精读 0 篇」（真实 22 场中多数为 0）。
6. **补查关闭质检自愈并补补丁失败提示**：`disableEvaluator: true` 防小补查膨胀成第二场调研；收尾前发既有 `agent_note` 固定旁白驱动「正在撰写报告…」，结束时检查 `patchReport` 如实反馈未应用章节。

## 备选方案与否决理由

- **给 `ToolCallRecord` 增加搜索结果 URL 列表并按 URL 去重显示「参考 N 个信源」**：需改 shared 持久化 schema 与 `tool_result` 契约（慢车道），历史消息无该字段口径仍分裂；否决。
- **保留补查精简计划卡（`initialPlan` 注入）**：用户已确认做减法（复审取舍一选 A），避免改动 `currentPlan` 初始化矩阵与 `researchSearchStepCount` 耦合；补查目标标题已在按钮上方小字与用户消息里明示，配合过程条文案与工具明细足够清晰。
- **对任意历史轮次缺口报告开放补查**：新气泡落在会话末尾、中间隔多轮无关话题导致上下文串味，且 `projectAssociateArtifact` 只追加 `artifactIds` 造成多张卡指同一产物；否决，限末条（与 `reload` 一致）。
- **单独列出「引用信源数」或整场 wall-clock 耗时**：前者缺 URL 数据支撑，后者需扩展消息持久化契约并处理恢复/重连边界；本期以「检索/精读次数 + 工具耗时」准确命名消除误导。

## 后果

- 正面：过程条数字名实相符且不再挤占图片/外部工具摘要；有真实证据缺口的最新深度调研报告可用较低预留成本定向补查，不重复推送飞书、不改坏无关文档、低余额时不被静默降级扣费；产物更新留版本链可回滚，未应用的补丁对用户可见。
- 代价：补查无独立打勾计划卡（通过缺口小字、用户消息、过程条文案与工具明细反馈进展）；对非末条历史报告与全绿报告不提供一键补查（用户可手动输入框追问）；补查若遇找不到原产物/超限会新增一份「补查更新版」产物而非原位覆盖。
