---
name: qa-test-planner
description: "QA 测试规划器：根据 spec 生成 Schema 5 的 qa-plan.json（冻结断言、接缝选择、执行记录与交付验证）并单向渲染只读 qa-plan.md，供 QA 工作流阶段 3B 使用。"
---

# QA Test Planner（QA Schema 5）

## 项目约定

输出落盘与全流程见 `docs/agents/qa-workflow.md` 与 `docs/adr/0075-qa-workflow-vnext-four-primitives-architecture.md`。

### 规划原则

1. **自动化友好定位器**：浏览器用例通过 `visualTarget: { region, locator, viewports }` 显式冻结语义区域与稳定定位器；非浏览器用例标注实际命令和公开接缝。
2. **可量化断言**：预期推导自 `spec.md`/工单，禁止先看实现再反向固化预期。
3. **优先级与接缝**：按 P0 → P1 → P2 规划，`P0` 严格收窄至安全、权限、计费、核心主链路与不可恢复风险；browser 默认 1–3 条核心主链路（15 分钟时间盒），其余下沉到 `api`/`integration`/`unit`/`static`。
4. **原子断言与正反双态反例**：每条断言对应单一可证伪结论；声称边界或「不出现/禁止」的负向断言须规划配对正/反双态反例。
5. **Spec CLI 与术语前置对账**：规划前确认 spec 引用的 CLI 命令真实存在、DB 列名与 `GLOSSARY.md` 一致。
6. **计划边界**：只测产品外部可观察行为，禁止把工作流合规性写成元用例（TC）。

### 成本边界

- 默认 `mode: "inline"`，由主 Agent 规划；仅用户显式 `/qa-test-planner --independent` 时增加 1 个规划子代理（不传 `model`、不自动升级）。
- 阶段 5 浏览器验收始终由主 Agent inline 执行；阶段 6 沿用正交 `Code` + `Verify` 双轴。

### Schema 5 输出契约（JSON 唯一事实源）

直接生成 `.scratch/<feature>/qa-plan.json`（禁止手写 `qa-plan.md`，由 CLI 单向渲染只读视图）：

```json
{
  "schemaVersion": 5,
  "feature": ".scratch/<feature>",
  "mode": "inline",
  "kind": "feature",
  "plannedNewPaths": [],
  "cases": [
    {
      "id": "TC01",
      "title": "示例场景",
      "priority": "P0",
      "covers": [1],
      "seam": "unit",
      "assertions": [
        { "num": 1, "text": "第一条可量化预期。" }
      ]
    }
  ],
  "executions": [
    {
      "id": "TC01-1",
      "status": "BLOCKED",
      "evidenceLogs": []
    }
  ],
  "deliveries": [
    { "command": "node --test ...", "log": null }
  ]
}
```

- `kind: "fix"` 时每个 `cases[]` 必填 `reproductionLog`（修复前红灯日志路径）；`kind: "feature"` 免修复前复现日志。
- `deliveries[]` 原样复制 `spec.md` `## 交付命令` 围栏代码块中的每条命令，可追加不可删减。
- 白名单若含当前与 `HEAD` 均不存在的新建路径，必须逐项写入 `plannedNewPaths[]`，否则 `cli.mjs init` 报 `UNKNOWN_SCOPE_PATH`。

### 阶段收口

1. 运行 `node tooling/scripts/qa-vnext/cli.mjs plan verify .scratch/<feature>` 校验 `qa-plan.json` 与 `spec.md` 交付命令一致性并生成只读 `qa-plan.md`。
2. 经 `node tooling/scripts/qa-vnext/cli.mjs run .scratch/<feature> baseline-1 -- <交付命令>` 跑基线（默认只读、一次聚合汇报；若发现非本需求大面积红灯停下建议新开会话解决）。
3. 依次运行：
   - `node tooling/scripts/qa-vnext/cli.mjs plan freeze .scratch/<feature>`（原地写入 `frozenText` 并刷新 `qa-plan.md`）
   - `node tooling/scripts/qa-vnext/cli.mjs init .scratch/<feature> -- <路径白名单>`（固化 40 字节 `baseTreeOid`）
   - 如有阶段 1–2 产物需纳入，运行 `node tooling/scripts/qa-vnext/cli.mjs add .scratch/<feature> -- <路径...>`
4. 汇报已完成阶段 3B、车道与产物；标准车道**建议下一步：`/implement`**，慢车道**建议下一步：`/implement-spec`**，只写一个命令。
