# 审批恢复的终态零模型直出与写操作快速通道

审批恢复请求（`mode='approval_resume'`）在终态单步写操作上执行完被批准调用后，绕过决策循环、独立质检节点与强制收尾步，直接以工具结果投影结构化回执，本轮不调用模型；「单步写操作不生成多步计划」由独立的写操作快速通道负责，两者验收分离。

理由：实测中确认一次推送，恢复请求仍消耗约 8,000 输入 token。恢复路径上存在三个模型调用点：`apps/web/src/app/api/chat/_lib/agent/agent-runner.ts:812-833` 的决策循环、`:836-915` 的质检节点、`:917-1003` 的强制收尾 `streamText`。实测那次决策步已产出「消息已推送到飞书群…」正文并置 `finalAnswerDelivered=true`（`:536`/`:551`），因此质检与收尾当时**没有触发**，8,094 tokens 大概率就是决策步一次调用；本 ADR 不在实测层面断言「三次合计」。但恢复路径在别的输入下（决策步未直接交付正文）确会触发后两点，因此 Fast Finish 采取保守策略一次性绕过全部三个模型调用点，以保证「LLM 调用次数 = 0」在所有情形下成立。

代价与分工：
- 快速通道的判据仍跑一轮模型决策（读全量历史），因此它**不省 token**，只消除表演性多步计划及其状态同步面；真正的零 token 收益全部来自 Fast Finish。验收口径因此拆开：快速通道断言「无 `plan_created` 帧」，Fast Finish 断言「恢复请求 LLM 调用 = 0」。
- Fast Finish 的判定依赖可信的「无后续步骤」事实：拟在恢复请求的审批凭证里携带一个布尔标志并纳入参数哈希防篡改，由服务端按它决定直出还是续跑 ReAct；仅靠 `enablePlanning:false` 得到的 `currentPlan=null` 不足以区分单步与多步。**待验证接缝（`/to-spec` 阶段必须先查实）**：`apps/web/src/app/api/chat/_lib/agent-admission.ts` 中 `approvalResume` 到 `verifyApprovalToken` 的实参组装方式，确认该标志能否自然进入现有参数哈希，而不破坏 `apps/web/src/lib/agent/approval-token.ts:208-297` 的验签绑定。
- 跳过模型意味着恢复请求没有 upstream usage，`QuotaSession.settle` 在无 measurement 时走释放：本请求的模型 token 为 0，但不等于「不扣额度」或「结算成功」。Webhook 出站有真实外部成本而模型侧零消耗，这种「零预留扣减」是有意接受的口径，须在 spec 里写清，避免实现时被当成 bug 顺手改成固定扣费。
- **完成态收口陷阱**：`onFinish` 与唯一的 `stream_end` 帧在 try 块末尾（`agent-runner.ts:1061-1109`），而决策/质检/收尾之后紧接着就是这段。Fast Finish 的提前结束**必须仍走到这段收口**——`consumeChatResponse`（`chat-stream.ts:612`）收不到 `stream_end` 会抛「回答流被中断」，前端会显示失败。实现时用受控跳转而非裸 `return`，确保 `onFinish`、`runtime.dispose`、终止帧与 `controller.close()` 全部执行。
- **Fast Path 时序接缝（`/to-spec` 必须验证）**：把 planner 从前置改成「先决策后判断」后，首个决策步的消息已进 session，需处理三处时序——规划与首决策的先后顺序变更对 plan 语义的影响、暂停（`outcome.paused`）恢复时不重复执行首决策、以及 Fast Path 判定失败回流到常规流程时的消息一致性。
- 结构化回执复用 `tool_result` 事件已有的 `status/summary/durationMs/name` 与消息时间戳投影，不扩展 `stream_end` 公共契约；但 `summary` 受 `MAX_SUMMARY_CHARS=240`（`executor.ts:55`）截断，失败原因超过 240 字会只剩半句——spec 需决定接受截断（改写验收口径）还是为失败回执单独携带更长错误载荷（动公共契约）。
