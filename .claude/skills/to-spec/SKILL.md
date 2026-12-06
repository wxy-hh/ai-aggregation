---
name: to-spec
description: "将当前对话讨论成果提炼为正式的技术规格说明书（Spec），并发布至工单系统。"
disable-model-invocation: true
---

This skill takes the current conversation context and codebase understanding and produces a spec. Do NOT re-run a discovery interview; synthesize what you already confirmed.

The issue tracker is `.scratch/<feature-slug>/spec.md` (configured in `docs/agents/issue-tracker.md`).

## Process

1. Explore the repo to understand the current state of the codebase, if you haven't already. Use the project's domain glossary vocabulary throughout the spec, and respect any ADRs in the area you're touching.

2. Reuse the test seams confirmed in `/grill-with-docs` directly; only ask once if seams were not confirmed or need adjustment（项目定制，上游升级时保留）. Existing seams should be preferred to new ones. Use the highest seam possible. The fewer seams across the codebase, the better - the ideal number is one.

3. Write the spec directly to `.scratch/<feature-slug>/spec.md` as the sole source of truth throughout development and delivery（不维护双份活副本，项目定制，上游升级时保留）. Do not copy a duplicate living spec into `docs/agents/features/`.

<spec-template>

## Problem Statement

The problem that the user is facing, from the user's perspective.

## Solution

The solution to the problem, from the user's perspective.

## User Stories

精简数字列表且每条以显式 `US-n` 开头，按外部可区分的行为完整覆盖，直接删除实现步骤型或内部接线型 US；涉及界面的 US 必须明确适用视口（桌面端 / 移动端是否均要求）（项目定制，上游升级时保留）：

1. **US-1**：作为 <角色>，我希望 <外部可观察功能与适用视口>，以便 <收益>

## Implementation Decisions

A list of implementation decisions that were made. This can include:

- The modules that will be built/modified
- The interfaces of those modules that will be modified
- Technical clarifications from the developer
- Architectural decisions
- Schema changes
- API contracts
- Specific interactions

仅保留机器门禁所需路径（`## 交付命令` 测试路径、`## 计划新建路径`、核心接口与先例路径），不堆砌易过时代码片段；凡写入路径必须先对照仓库同类先例核实真实存在（项目定制，上游升级时保留）.

Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it within the relevant decision and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.

## Testing Decisions

A list of testing decisions that were made. Include:

- A description of what makes a good test (only test external behavior, not implementation details)
- Which modules will be tested
- Prior art for the tests (i.e. similar types of tests in the codebase)

## 交付命令

```bash
# 逐行写出最终需要真实运行的完整命令（`cli.mjs plan freeze` 核对计划包含关系）
```

## Out of Scope

A description of the things that are out of scope for this spec.

## 规格变更（可选，`init` 后修改规格时追加记录）

- 无

## Further Notes

Any further notes about the feature.

</spec-template>

---

US 粒度与交付面（项目定制，上游升级时保留本节）：上文保留精简原则，直接删除实现步骤型或内部接线型 US，不为实现步骤或参数变体拆条，严格按外部可区分的行为覆盖；一个 TC 可覆盖多条 US。控制单批审查交付面，不一次性捆审多个高风险独立主题（如失败关闭策略、真实外部适配器、消融或大规模扩展），按可独立验证的最小切片拆分。每条 US 默认以 `1. **US-1**：...` 显式编号，以便后续 `us-traceability.md` 与 `Code` 轴核对；`init` 之后确需调整规格时只追加 `## 规格变更` 记录改动条号与原因。

spec 内容要求（项目定制，上游升级时保留本节）：Testing Decisions、Out of Scope 与 `## 交付命令`（放在 Testing Decisions 之后，用一个代码块逐行写出最终需要真实运行的完整命令，`cli.mjs plan freeze` 会核对 `qa-plan.json` 是否原样包含）不得省略；涉及多源规格头字段时，写明引用 ADR 与 `GLOSSARY.md` 供审查阶段查阅。spec 引用的任何 CLI 命令与参数开关须先以无副作用方式实跑确认真实支持（不得凭记忆捏造 CLI 标志），引用的数据库列名与 `GLOSSARY.md` 领域术语须先 grep 对账一致。推翻既有 ADR、评测结论或默认值时，在 Implementation Decisions 写明被推翻项、依据与各选项代价；宣称质量或性能收益时写明所需效果证据，否则写成机制描述。

仅 `QA Kind: fix` 要求留存修复前红灯复现日志；`QA Kind: feature` 不得在 Testing Decisions 或后续 `qa-plan.json` 中把「修复前复现日志」写成验收或审查项，所有 QA Kind 的阶段 4 TDD 垂直切片红灯证据要求不变。`qa-plan.json` 只测产品外部可观察行为，不得把 `cli.mjs` 门禁、截图独立性、`review/` 或 `handoff.md` 合规性写成元用例。

发布 spec 后按统一阶段收口报告（项目定制，上游升级时保留本节）：当前已完成阶段 2、车道（沿用当前车道，只写车道名）、本阶段产物（spec 路径）和建议下一步，只写一个命令：标准车道**建议下一步：`/qa-test-planner`**；慢车道**建议下一步：`/to-tickets`**；快车道**建议下一步：`/implement`**。
