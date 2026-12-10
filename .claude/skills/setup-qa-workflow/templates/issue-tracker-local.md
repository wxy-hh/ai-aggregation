# 问题跟踪器：本地 Markdown

本项目的 Issue、规格说明与拆分工单均以 Markdown 文件形式存放在 `.scratch/` 下（单机本地工作区，由 `.gitignore` 排除，不随仓库提交）。

## 约定

- 一个特性一个目录：`.scratch/<feature-slug>/`
- 规格唯一事实源固定为 `.scratch/<feature-slug>/spec.md`
- 慢车道拆分工单一题一文件：`.scratch/<feature-slug>/issues/<NN>-<slug>.md`，从 `01` 开始按依赖顺序编号（阻塞方在前），绝不合并进单个 tickets 文件
- 分诊状态在每份工单顶部用 `Status:` 行记录（标准状态字符见 `docs/agents/triage-labels.md`）
- 讨论与复核历史追加到工单文件末尾的 `## Comments` 标题下
- 跨人交接提炼至入库的 `docs/handoff/<日期>-<slug>.md` 与 PR 描述

## 技能联动约定

- **发布到问题跟踪器**：在 `.scratch/<feature-slug>/` 下新建对应文件（不存在时自动创建目录）。
- **读取相关工单**：按用户提供的路径或编号直接读取对应 Markdown 文件。

## Wayfinding 操作约定

供 `/wayfinder` 使用：**地图（Map）**为一个主文件，每个子任务对应独立工单文件。

- **地图**：`.scratch/<effort>/map.md`（记录背景笔记、阶段性决策 `Decisions so far` 与待探索区域）。
- **子工单**：`.scratch/<effort>/issues/NN-<slug>.md`，从 `01` 编号，正文写待解决决策问题；用 `Type:` 标记类型（`research` / `prototype` / `grilling` / `task`），用 `Status:` 标记认领与完成状态（`claimed` / `resolved`）。
- **阻塞边**：工单顶部使用 `Blocked by: NN, NN`；当所列工单状态均为 `resolved` 时才视为解除阻塞。
- **前沿查询（Frontier）**：扫描 `.scratch/<effort>/issues/`，筛选尚未关闭、无未解决阻塞且未被认领的工单，按最小编号优先。
- **认领**：开始处理前先将工单改为 `Status: claimed` 并保存。
- **结项**：在工单下追加 `## Answer` 写明结论、将状态改为 `Status: resolved`，随后在 `map.md` 的 `Decisions so far` 中追加一条摘要索引链接。
