# ADR-0102: 计划步骤预算耗尽正常收敛与连败精准归因

- **状态**：已采纳（2026-12-26）
- **来源**：深度调研第 4 步「连续工具执行失败，熔断进入收尾」红叉误报与部分完成摘要自相矛盾的缺陷诊断（ego 浏览器真实取证 + runner 级复现）

## 关联与取代关系

- **局部取代 `ADR-0008` 已知不对称 #1**：原文「skip 也计入连败熔断」废止；改为「skip（被治理规则拦截未执行的调用）不增加连败计数，且会清零已有连败序列」，连败熔断仅由真实执行失败触发。
- **局部细化 `ADR-0039`（质检自愈优先序）**：全局工具调用上限或运行时间预算耗尽触发降级收尾时，直接注入诚实局限性约束进入收尾步，跳过质检与自愈模型调用；真实连败熔断仍保留首检提取 `missingAspects`（沿用 ADR-0039 的 `pipeline.shouldHalt()` 阻断自愈重试）。
- **沿用 `ADR-0038` 检查点状态契约**：`PlanStepStatus` 枚举（`pending | running | completed | failed | skipped`）保持不变，不新增跨包 Schema 字段。

## 背景

原 `agent-runner` 在工具轮末先执行 `computeToolRoundStepTransitions`（把当前 running 步涂绿 completed 并激活下一个 pending 为 running），再检查 `pipeline.shouldHalt()`，一旦为真就把「新的 running 步」标为 `failed`，摘要统一写死为「连续工具执行失败，熔断进入收尾」。由于 `shouldHalt()` 是时间预算、连败熔断、全局工具上限三者的或运算且只返回布尔值，导致：

1. 全局调用 10 次额度耗尽（甚至同轮第 10 次成功、第 11 次被 skip，真实 0 报错）或时间预算耗尽时，正在撰写的整合/交付步骤被误标失败；随后收尾步仍正常产出完整报告，形成「红叉失败 + 成功交付报告」自相矛盾；
2. 真正发生连败的步骤已被涂绿并推进下一步，无辜的下一步反被涂红；
3. `summarizeRoundToolCalls` 无条件冠以「已完成：」前缀，把「未执行：本轮工具调用数量超过上限（3 次）」拼在「已完成」后面。

## 决策

1. **停止原因显式化**：`ToolExecutionPipeline` 新增 `haltReason(): 'time' | 'consecutive_failures' | 'total_calls' | null`（优先级同原 `shouldHalt`：时间 → 连败 → 全局上限），`shouldHalt()` 等价于 `haltReason() !== null`。`executeCall` 返回结果新增可选 `skipped?: boolean`（仅治理 skip 为 `true`）。
2. **skip 不计连败**：`settle` 中 `outcome.ok || outcome.skipped` 均清零 `consecutiveFailures`，仅真实失败自增。注意去重缓存命中的失败结果属于「历史真实失败的重复请求」，不在 `skipped` 标记范围内。
3. **先判 halt 再推进步骤**：
   - `consecutive_failures`：不做步骤推进迁移，直接把当前真实执行工具所在的 `running` 步骤标 `failed`，摘要写「连续 N 次工具执行失败，已停止重试并基于已收集信息收尾」；后续未执行步骤在最终收敛时标 `skipped`（`前序故障已跳过`）。
   - `time` / `total_calls`：轮末不推进步骤（保持当前 `running` 步骤原样），记录 `budgetHaltReason` 并退出工具循环；收尾入口调用 `computeSummaryEntryTransitions(plan, { reason: 'budget' })`：将当前未完成的中间检索步诚实标 `completed`（摘要「检索预算已达上限，已基于已收集信息整理」）或将中间未执行步标 `skipped`（「检索预算已达上限，未执行」），最终交付步保持或推进为 `running`（摘要明确「检索预算已达上限 / 基于已收集资料撰写」）；收尾报告正常产出且未截断时，最终交付步收敛为 `completed` + 「已基于已收集资料完成报告交付（部分检索因达到上限未执行）」。若收尾输出被 `maxOutputTokens` 截断（`finishReason === 'length'`），仍诚实标 `failed`（截断文案优先）。
4. **步骤摘要如实区分完成、未执行与失败**：`summarizeRoundToolCalls` 仅在全部 `ok` 时使用「已完成：…」；含 skip 时前缀为「部分完成：」（有成功项）或「未完成：」（无成功项），列出成功项摘要及「N 项未执行（原因）」「M 项失败（原因）」，长度上限沿用 140 字正文截断。

### 为何不扩展 `PlanStepStatus` 枚举（如 `partial`）

`PlanStepStatus` 定义在 `packages/shared/src/agent-plan.ts` 的 zod schema 中，扩展枚举属于跨包公共契约变更（慢车道），且会波及 `agent-plan-card.tsx` 图标色板、`finalizePlanExecution`、历史 `localStorage` 持久化与评测事实归一化（`fact-normalization.ts`）。本轮用 `completed` + 明确的「部分完成/预算已达上限」摘要即可消除「假红叉」与「已完成：…未执行」矛盾，保持最小且正确的改动。

## 后果

- **正面收益**：预算触顶降级交付不再误报步骤失败；真实连败定位到真正出错的步骤；步骤摘要与工具明细一致。
- **测试债清理**：修复了原 `tool-pipeline.test.ts`「连续 3 次失败」用例中第 4~6 次调用因未放宽单轮上限、实际全部走了 skip 而未执行真实工具的假绿盲区。
