# 技能定制注入清单（Skill Customizations · Schema 7）

本文件描述 `/setup-qa-workflow` 对既有技能和配置的定制。每项必须带 `项目定制` 标记；已存在相同标记时跳过，不重复注入。`{CORE_LINKS}` 必须替换为安装时确认的核心链路。

## 1. `to-spec` —— 后续动作与成本默认值

安装方式为整份复制 `templates/to-spec/SKILL.md`：目标已带 `项目定制` 标记时不覆盖，按下列要点核对差异并报告：

```text
US 按外部可区分的行为完整覆盖，直接删除实现步骤型或内部接线型 US；每条 US 按 `1. **US-1**：...` 显式编号（UI 类须标明桌面端/移动端适用视口），`.scratch/<feature>/spec.md` 为全程唯一事实源，`init` 后修改可在 `## 规格变更` 追加。spec 必须包含 Testing Decisions、Out of Scope 和 `## 交付命令`（放在 Testing Decisions 之后，用一个代码块逐行写出最终需要真实运行的完整命令；纯文档/纯脚本项目可在代码块外正文行写「构建豁免：<理由>」）；涉及关联 ADR 时明确引用 `ADR-xxxx` 供 `qa review` 提取引用清单。沿用当前车道，只写一个建议下一步：标准车道 `/qa-test-planner`，慢车道 `/to-tickets`，快车道 `/implement`。只有用户显式 `--independent` 才增加一个规划子代理。仅 `QA Kind: fix` 要求经 `qa check --run repro -- <命令>` 留存修复前红灯复现日志；测试只测产品外部可观察行为，严禁沿用已废除的 `US-x` 注释锚点条款。
```

## 2. `implement` —— 基线、串行冲刺与单轮交付

在实现步骤中注入或更新项目段：

```text
已有 `_qa/state.json` 时不再 init；没有时在改代码前执行 `node tooling/scripts/qa/cli.mjs init .scratch/<feature> -- <路径白名单>` 固化 `baseTreeOid`；阶段产物需要纳入时加 `--add`（默认从 baseCommit 合并，显式 `--absorb-dirty-add` 才吸收工作区脏态），禁止手改 `_qa/` 与混改引擎和业务生产代码。默认单会话串行实现，使用 `tdd` 驱动红绿循环；不自动提交。阶段 4/5 统一执行 `node tooling/scripts/qa/cli.mjs check .scratch/<feature>` 完成并发测试/静态检查、Diff-Scoped AST、安全并行单包源码变异证伪（等价变异可用 `// qa-mutate-ignore: <reason>` 豁免并置顶注入审查包，单文件 100% 豁免时 `ship` 强制升级人工签章）、跨包依赖闭合校验与结构化 `QA_PROBE` 守卫。触及 {CORE_LINKS} 时按 `qa-workflow.md` 完成阶段 5 浏览器验收并输出 `QA_PROBE` JSON 日志（`createMarker().pass()` / `emitQaProbe()`），经 `cli.mjs check --run browser-<标签> -- <命令>` 登记 `kind: 'browser'` 证据。`qa check` 全绿后运行 `cli.mjs review .scratch/<feature>` 并用 Skill 工具调用 `code-review` 完成单轮独立审查（基于单一 `_qa/review-package.md`，写出含 `probeContract` 的 `review.json` 并 `--seal`）。修复发现并重跑 `qa check` 后运行 `cli.mjs ship .scratch/<feature>` 执行三态核验（`human-verify` 与全文件豁免直接进入 `unresolvedForHuman`）、环境探活与交付命令，产出 `ship-receipt.json` 与只读 `report.md`（存在 `unresolvedForHuman` 时交人类 `--accept-human`）。`READY` 只称机器校验与交付命令通过，不替代人工终审。
```

## 3. `implement-spec` —— 显式并行与集成交付

在并发实现步骤中注入或更新项目段：

```text
慢车道由用户调用，按依赖图只对互不阻塞的工单并行，最多 2 个实现子代理，不自动指定模型。主 Agent 串行合并并运行集成测试，在 integration 结果上运行 `node tooling/scripts/qa/cli.mjs check .scratch/<feature>` 与（触及 {CORE_LINKS} 时）阶段 5 inline 浏览器验收（输出结构化 `QA_PROBE` JSON），随后执行 `cli.mjs review` → `code-review` 单轮独立审查（写 `review.json` 并 `--seal`）→ 修复后运行 `cli.mjs ship` 三态核验与最终交付。
```

## 4. `to-tickets` —— 拆票后的下一步

安装方式为整份复制 `templates/to-tickets/SKILL.md`：

```text
工单模板必填 Covers（对应 spec.md US 编号），Acceptance criteria 只写用户可见结果；发布工单后报告当前已完成阶段 3A、车道、本阶段产物（issues 目录与就绪工单）；建议下一步：/qa-test-planner，只写这一个命令。
```

## 5. `handoff` —— 工作区交接

```text
同机断点续接写入 `.scratch/<feature>/handoff.md`（历史快照防覆写复制到 `history/`）；处于 QA 工作流中时附最新 `cli.mjs`（`init/check/review/ship`）状态、`_qa/state.json` 与 `ship-receipt.json` 指针，不复制大段正文，严禁写入凭据或隐私。
```

## 6. `code-review` —— Schema 7 单轮独立审查

`templates/code-review/` 整目录复制到 `.claude/skills/code-review/`（含 `SKILL.md` 与 `references/{code-axis,qa-protocol}.md`）。

## 7. `tdd`、`pr`、`diagnosing-bugs`、`resolving-merge-conflicts` 与 `issue-tracker`

- `tdd`：`spec.md` 的 Testing Decisions 与 `/qa-test-planner` 确认的 Seam 视为已确认 Seam；需调整时在 `spec.md` 的 `## 规格变更` 记录。
- `pr`：在 Merge Danger 之后追加 `## 遗留事项`，引用 `node tooling/scripts/qa/cli.mjs ship` 产出的 `ship-receipt.json` `verdict` 与 `unresolvedForHuman[]`（没有写“无”）。
- `diagnosing-bugs`：在 QA 工作流内修复已交付特性（`kind: "fix"`）时，经 `node tooling/scripts/qa/cli.mjs check .scratch/<feature>-fix-<n> --run repro -- <命令>` 记录 `firstFail` 红灯快照，修复后同命令跑绿更新 `latest` 槽位。
- `resolving-merge-conflicts`：完成冲突解决与检查后向用户确认，不得未经确认自动 commit 或 push。
- `issue-tracker`：`.scratch/` 为单机工作区，跨人交接以入库 `docs/handoff/` 与 PR 描述为准。
