---
name: implement-spec
description: "慢车道实现整份技术规格：沿工单依赖图调度，互不阻塞的工单最多两个实现子代理并行，其余串行（QA Schema 5）。"
disable-model-invocation: true
---

本技能用于慢车道（由用户调用）；标准车道使用 `implement` 单会话串行。工单是带阻塞关系的任务图，不是可以无视依赖同时派发的清单。所有 QA 命令统一经 `node tooling/scripts/qa-vnext/cli.mjs` 执行。

## 成本与隔离边界

- 同时最多 **2 个实现子代理**，不追求 maximum concurrency，不默认增加 exploration 或 merger 子代理，不自动指定或升级模型。
- 上下文以 spec、工单、研究笔记和 commit 的路径指针为主，避免重复粘贴。
- Worktree 只隔离文件和分支，不隔离数据库、Redis、端口、上游额度或测试账号。DB 迁移、共享状态、相同文件和公共契约高耦合任务必须串行。
- 创建分支、合并、清理 Worktree 等操作遵循 `.claude/rules/git-workflow.md` 与 `tooling/scripts/qa-worktree.mjs` 的确认边界。

## 执行步骤

1. 阅读 `spec.md`、`qa-plan.json` 和 tickets，确认依赖边、任务路径范围和测试命令；没有 tickets 时停止，请用户运行 `/to-tickets`，再运行 `/qa-test-planner` 后重新调用本技能。
2. 按既有 Git 规则创建或确认 integration branch。开工/`init` 前发现非本需求前置问题时停止并建议新开独立会话解决。已有 `_qa/scope.json` 时不再 init；没有时先执行 `node tooling/scripts/qa-vnext/cli.mjs plan freeze .scratch/<feature>` 与 `node tooling/scripts/qa-vnext/cli.mjs init .scratch/<feature> -- <路径白名单>` 生成 40 字节 `baseTreeOid`。
3. 计算无阻塞的就绪工单，仅向彼此独立且资源不冲突的工单最多派发 2 个实现子代理；其余串行处理（派发时附上对应 `qa-plan.json` 中的冻结 `TC`）。每个子代理在独立 Worktree 中基于 integration 基线用 `tdd` 完成工单及测试，不自行宣称整份 spec 完成。
4. 主 Agent 串行合并完成的分支，每次合并后运行特性集成测试；失败先修复，不解锁后续工单。
5. 重复步骤 3–4 直至全部工单完成。
6. 主编排 Agent 在 integration 结果上完成阶段 4 集成测试、`cli.mjs lint` 静态预检与（触及核心链路时）阶段 5 inline 真实浏览器验收，并更新 `qa-plan.json` 执行记录。
7. 严守阶段 5 → 阶段 6 冻结屏障：运行 `node tooling/scripts/qa-vnext/cli.mjs collect .scratch/<feature>` 后，用 Skill 工具调用 `code-review`（技能内执行 `cli.mjs dispatch` → 子代理写 `review/r<n>-{code,verify}.json` 并 `cli.mjs review seal` → `cli.mjs check-ready` → `cli.mjs triage scaffold`）；必审轴全达终态前冻结全部输入。
8. 未拿齐真实独立返回时保持“待独立审查”，不运行最终 `cli.mjs gate`；通过 `cli.mjs triage decide` 维护 `triage.json`（自动重渲染只读 `review-report.md`），本次修修复后重新 `cli.mjs collect --round r2`，**自动上限 `r2`**，超限停在 **`WAITING_HUMAN`** 交人工裁决。
9. 全部验收与独立审查完成后，经 `cli.mjs run` 执行最终交付命令并回填 `qa-plan.json` 的 `deliveries[]`，运行 `node tooling/scripts/qa-vnext/cli.mjs gate .scratch/<feature>`。`PASS` 只称机器校验通过，不替代人工终审；未经授权不 push、不提交 PR、不删除分支或 Worktree。
