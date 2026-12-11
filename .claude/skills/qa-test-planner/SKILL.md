---
name: qa-test-planner
description: "QA 测试接缝规划器（Schema 7）：根据 spec.md 确定 P0/P1 测试接缝、浏览器 VisualTarget 与交付命令，并执行 qa init 固化基线；不再生成散文计划台账。"
---

# QA Test Planner（QA Schema 7）

## 项目约定

输出落盘与全流程见 `docs/agents/qa-workflow.md`。Schema 7 彻底废除散文计划与对账台账；规划产物直接沉淀为**可执行测试接缝、精准受影响基线核对与 `spec.md` `## 交付命令` 校验**。

### 规划原则

1. **接缝规划与覆盖证据**：在实现前为每条 `P0`/`P1` US 确定最优测试接缝（`unit` / `integration` / `browser`），以实际测试源码、变异击杀率、浏览器探针与独立审查共同承担覆盖证据（严禁从历史旧特性复制已废除的 `US-x` 注释锚点要求）。
2. **浏览器最小闭环（`VisualTarget`）**：仅将安全、权限、计费、核心主链路与不可恢复交互纳入阶段 5 浏览器探针（1–3 条核心主链路，15 分钟时间盒）；组件测试能覆盖的分支矩阵不下放到浏览器。为浏览器用例明确区域、稳定定位器与视口（桌面 + 390px 移动视口）。
3. **正反双态与 CLI/术语对账**：规划前确认 `spec.md` 引用的命令真实存在、DB 列名与 `GLOSSARY.md` 一致；边界/禁止类需求需规划正/反双态测试。
4. **交付命令校验**：确认 `spec.md` `## 交付命令` 代码块包含真实构建步骤（无构建步骤的纯文档/纯脚本项目需在代码块外正文行写「构建豁免：<理由>」）。

### 成本边界

- 默认 `mode: "inline"`，由主 Agent 规划；仅用户显式 `/qa-test-planner --independent` 时增加 1 个规划子代理（不传 `model`、不自动升级）。

### 阶段收口

1. 核对 `spec.md` 与 `## 交付命令` 完整可用，必要时补充测试接缝与 `VisualTarget` 列表（不新建独立计划台账）。
2. 运行基线检查命令（只读、仅跑当前 `spec.md` 涉及的精准受影响单测与静态检查；**禁止跑全量单测套件或落盘大体积基线日志，也不得引入既有红灯豁免白名单**；若发现阻塞本特性的红灯停下建议新开会话解决）。
3. 运行 `node tooling/scripts/qa/cli.mjs init .scratch/<feature> -- <路径白名单>`（由人工明确传入白名单作用域）固化 40 字节 `baseTreeOid` 与 `_qa/state.json`（如有阶段 1–2 产物需纳入，运行 `node tooling/scripts/qa/cli.mjs init .scratch/<feature> --add -- <路径...>`）。
4. 汇报已完成阶段 3B、车道、测试接缝与基线 OID；标准车道**建议下一步：`/implement`**，慢车道**建议下一步：`/implement-spec`**，只写一个命令。
