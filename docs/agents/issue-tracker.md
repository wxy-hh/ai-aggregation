# 问题跟踪器：本地 Markdown

本仓库的 Issue 与 spec 以 markdown 文件形式存放在 `.scratch/` 下（仓库托管在 Gitee，无可用 `gh` CLI，不采用 GitHub Issues）。

## 约定

- 一个特性一个目录：`.scratch/<feature-slug>/`
- spec 唯一事实源固定为 `.scratch/<feature-slug>/spec.md`（开发与交付全程不建立第二份活副本，不用指针文件；`docs/agents/features/` 仅作为早期历史只读归档，需长期随仓库共享的设计决策与术语统一沉淀进 `docs/adr/`、`GLOSSARY.md` 与 PR 描述）
- 实现工单一题一文件：`.scratch/<feature-slug>/issues/<NN>-<slug>.md`，从 `01` 起按依赖顺序编号（阻塞方在前）——绝不合并为单一工单文件
- 分诊状态记录在工单文件顶部的 `Status:` 行（角色字符串见 `triage-labels.md`）
- 评论与对话记录追加到文件底部 `## Comments` 标题下

## 当技能说"发布到问题跟踪器"

在 `.scratch/<feature-slug>/` 下新建文件（目录不存在则创建）。

## 当技能说"获取相关工单"

读取对应路径的文件。用户通常会直接传入路径或工单编号。

## 导航操作

供 `/wayfinder` 使用。**地图**是一个文件，每个**子**工单一个文件。

- **地图**：`.scratch/<effort>/map.md`——承载 Notes / Decisions-so-far / Fog 正文。
- **子工单**：`.scratch/<effort>/issues/NN-<slug>.md`，从 `01` 起编号，正文写清问题。`Type:` 行记录工单类型（`research`/`prototype`/`grilling`/`task`）；`Status:` 行记录 `claimed`/`resolved`。
- **阻塞**：文件顶部附近写 `Blocked by: NN, NN` 行。所列工单全部 `resolved` 时本工单解除阻塞。
- **前沿**：扫描 `.scratch/<effort>/issues/` 中开放、未阻塞、未认领的文件；编号小者优先。
- **认领**：开工前先把 `Status:` 改为 `claimed` 并保存。
- **解决**：在 `## Answer` 标题下追加答案，`Status:` 改为 `resolved`，再把上下文指针追加到 `map.md` 的 Decisions-so-far。

## 跨人交接

`.scratch/` 是单机工作区且被 `.gitignore` 排除——工单、spec、`_qa` 状态、截图、执行记录均不出本机。跨人交接时：

- 正式载体为**已入库**的 `docs/handoff/<日期>-<slug>.md` 交接文档 + Gitee PR 描述：由交接方从 `.scratch` 提炼关键决策、工单状态快照与验收证据写入，而非直接共享工作区；
- Epic 级特性的工单看板如需跨人可见，在交接文档中附工单清单与状态快照；
- 同机会话续接不受此限，仍直接读写 `.scratch/`。
