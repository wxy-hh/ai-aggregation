---
name: implement-spec
description: "慢车道实现整份技术规格：沿工单依赖图调度，互不阻塞的工单最多两个实现子代理并行，其余串行。"
disable-model-invocation: true
---

本技能用于慢车道（由用户调用）；标准车道使用 `implement` 单会话串行。工单是带阻塞关系的任务图，不是可以无视依赖同时派发的清单。

## 成本与隔离边界

- 同时最多 **2 个实现子代理**，不追求 maximum concurrency，不默认增加 exploration 或 merger 子代理，不自动指定或升级模型。
- 上下文以 spec、工单、研究笔记和 commit 的路径指针为主，避免重复粘贴。
- Worktree 只隔离文件和分支，不隔离数据库、Redis、端口、上游额度或测试账号。DB 迁移、共享状态、相同文件和公共契约高耦合任务必须串行。
- 创建分支、合并、清理 Worktree 等操作遵循 `.claude/rules/git-workflow.md` 的确认边界，不以本技能为名绕过确认。

## 执行步骤

1. 阅读 spec 和 tickets，确认依赖边、任务路径范围和测试命令；没有 tickets 时停止，请用户运行 `/to-tickets`，再运行 `/qa-test-planner` 后重新调用本技能；`to-tickets` 只能由用户触发，不得自行调用或伪造依赖图。
2. 按既有 Git 规则创建或确认 integration branch。开工/`init` 前若发现非本需求前置问题（如既有核心基线大面积失败或阻塞性环境/构建故障），停止推进并明确建议用户新开独立会话解决提交后再回本会话继续。已有特性 `_qa/scope.json`（规划收口时已 init）时不再 init，没有时在改代码前执行 `review-package.mjs init` 生成 `_qa/scope.json`、冻结计划。若使用 PR，遵循现有 tracker 与用户授权。
3. 计算无阻塞的就绪工单，仅向彼此独立且资源不冲突的工单最多派发 2 个实现子代理；其他情况串行处理（派发时随工单附上 `qa-plan.md` 中 `Covers` 与该工单 `Covers` US 有交集的冻结 `TC`，避免实现与冻结断言脱节）。每个子代理：
   - 在独立 Worktree 和分支中工作，确认基于 integration 当前基线；不得通过 reset 丢弃已有改动；
   - 调用 `tdd` 完成工单及对应测试；
   - 报告修改、测试和共享资源风险，不自行宣称整份 spec 完成。
4. 主 Agent 串行合并完成的分支，不默认另派 Merger。每次合并后运行该特性约定的集成测试；失败时先修复集成结果，不继续解锁后续就绪工单。
5. 新的就绪工单解锁后重复步骤 3–4，直到全部工单完成。保持实际并发数不超过 2，不在等待时盲目轮询。
6. 主编排 Agent 在 integration 结果上运行阶段 4 集成测试（不是提前执行 spec 的最终交付命令）。触及核心链路时，先按 `docs/agents/qa-workflow.md` 阶段 5 inline 完成真实浏览器验收；实现子代理不承担这项验收。
7. 主编排 Agent 在 integration 结果上按 `docs/agents/qa-workflow.md` 阶段 6 串联：先 collect（默认挂载 `qa-preflight`，并在 `r2+` 拦截缺证据 `INCOMPLETE_TRIAGE`）生成完整改动范围的审查包，再用 Skill 工具调用 `code-review`（参数写明特性目录与轮次，按 `requiredAxes` 派发 `Code` / `Verify`）；审查子代理的派发、编号与落盘规则只在该技能内，不要用 Agent 工具自行派审查子代理；必审轴均达终态前冻结全部输入。必审轴原文落盘后，主 Agent 先用 `scaffold-report` 生成结构化 7 列分流表骨架并在 `review-report.md` 按编号逐条核对写三档分流与范围说明。Schema 4 计划按阶段运行 `qa-check`。
8. 未实际调用 `code-review` 或拿不到必审轴真实独立返回时保持“待独立审查”，不得凭空生成 `review/` 原文、`review-report.md` 或填写“独立审查”。宿主完全没有独立上下文能力时，只交付审查包并合法暂停，不运行最终 `qa-check review`，由独立会话或人工接续。遇三类错误按契约路由：`REVIEWER_EDITABLE`（格式或行号错，同轮最多修正重试 `seal` 1 次）、`PACKAGE_INVALID`（候选/快照/失鲜包错，立即停止先重建包）、`INFRA_UNAVAILABLE`（配额/模型/服务不可用，停在 `WAITING_INFRA` 保持待独立审查，不自动换模型或重派）。先分流再修，本次修明确修复、填齐 `证据与理由` 并重跑受影响验证后，重新 collect 按 `requiredAxes` 增量复审，**自动上限 1 轮（`r2`，超限需人工 `--allow-manual-round` 授权）**，`C<n>`、`V<n>` 被驳回或转专项须引 ADR 或契约且同样由审查者复核，判改档不成立的改为本次修，用尽后停在 **`WAITING_HUMAN`** 交人工裁决；独立审查完成前不得把文档写成完成态。
9. 全部浏览器验收、当前独立审查与必要复审完成后，QA 工作流才执行最终交付命令，再经 qa-run 以 `gate-review-*` 保存 `qa-check review` 输出。`结果: PASS` 只称机器校验通过，不证明独立来源、不判断证据语义、不构成交付授权；报告集成分支、证据、未验证项和实际 Agent 次数，未经授权不 push、不提交 PR、不删除分支或 Worktree。
