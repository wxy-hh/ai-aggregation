# 问题跟踪器：GitLab

本项目的 Issue 与规格通过 GitLab Issues 管理，统一使用 [`glab`](https://gitlab.com/gitlab-org/cli) CLI 执行操作。

## 操作约定

- **创建 Issue**：`glab issue create --title "..." --description "..."`（多行描述可传入 `-` 从编辑器输入）。
- **查看 Issue**：`glab issue view <number> --comments`（机器读取加 `-F json`）。
- **列表查询**：`glab issue list -F json` 并配合 `--label` 过滤。
- **发表评论**：`glab issue note <number> --message "..."`（GitLab 中评论称作 note）。
- **增删标签**：`glab issue update <number> --label "..."` / `--unlabel "..."`（支持逗号分隔或重复传参）。
- **关闭 Issue**：先执行 `glab issue note <number> --message "..."` 说明原因，再执行 `glab issue close <number>`（`close` 命令不带评论参数）。
- **Merge Request**：对应 GitHub 的 PR，使用 `glab mr create`、`glab mr view`、`glab mr note`、`glab mr update` 与 `glab mr close`。

仓库坐标由 `glab` 基于 `git remote -v` 自动推导，无需硬编码。

## 外部 Merge Request 分诊开关

**MRs as a request surface: no.** _（若本仓库将外部 MR 视为特性需求入口，请改为 `yes`；`/triage` 会读取该标记。）_

当设置为 `yes` 时，外部 MR 沿用相同的状态标签与处理流程：
- **查看 MR**：`glab mr view <number> --comments` 与 `glab mr diff <number>`
- **筛选待分诊外部 MR**：`glab mr list -F json`，过滤作者非维护者/成员的外部贡献 MR
- **评论 / 改标签 / 关闭**：`glab mr note`、`glab mr update --label` / `--unlabel`、`glab mr close`

GitLab 的 Issue 与 MR 独立编号，引用 `#42` 时需结合维护者上下文区分目标类型。

## 技能联动约定

- **发布到问题跟踪器**：创建一条新的 GitLab Issue。
- **读取相关工单**：执行 `glab issue view <number> --comments`。

## Wayfinding 操作约定

供 `/wayfinder` 使用：**地图（Map）**为带 `wayfinder:map` 标签的单个 Issue（或付费版中的 Epic），**子工单**为对应子 Issue。

- **地图**：使用 `glab issue create --label wayfinder:map` 创建，正文记录 Notes / Decisions-so-far / Fog。
- **子工单**：顶部注明 `Part of #<map>`，附加 `wayfinder:<type>`（`research` / `prototype` / `grilling` / `task`）标签；认领时指派给当前开发者。
- **阻塞边**：在支持原生阻塞链接的 GitLab 版本中，使用 `/blocked_by #<n>` 快捷指令写一条 note（`glab issue note <child> --message "/blocked_by #<blocker>"`）；免费版或不可用时在正文顶部写 `Blocked by: #<n>, #<n>`。所有前置阻塞均已关闭后方可视为解锁。
- **前沿查询（Frontier）**：通过 `glab issue list -F json` 查出地图关联子 Issue，过滤存在未关闭阻塞（`glab api projects/:id/issues/:iid/links` 返回 open 阻塞或 `Blocked by` 列表仍有 open Issue）及已被指派的项，按地图顺序取第一条。
- **认领**：执行 `glab issue update <n> --assignee @me` 作为本轮首笔写操作。
- **结项**：评论记录结论 `glab issue note <n> --message "<answer>"` 后关闭 `glab issue close <n>`，并在地图的 Decisions-so-far 中追加一条摘要链接。
