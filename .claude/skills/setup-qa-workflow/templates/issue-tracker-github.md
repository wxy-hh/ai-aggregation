# 问题跟踪器：GitHub

本项目的 Issue 与规格通过 GitHub Issues 管理，统一使用 `gh` CLI 执行操作。

## 操作约定

- **创建 Issue**：`gh issue create --title "..." --body "..."`（多行正文建议使用 heredoc）。
- **查看 Issue**：`gh issue view <number> --comments`（可结合 `--json` 与 `jq` 提取标签与评论）。
- **列表查询**：`gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`，按需配合 `--label` 与 `--state` 过滤。
- **关联父子 Issue**：使用 `gh issue create --parent <parent> ...`，或在创建后执行 `gh issue edit <parent> --add-sub-issue <child>`（`gh` 2.94+）；较旧版本可用 `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`，或在子 Issue 顶部注明 `Part of #<parent>`。
- **发表评论**：`gh issue comment <number> --body "..."`
- **增删标签**：`gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **关闭 Issue**：`gh issue close <number> --comment "..."`

仓库坐标由 `gh` 基于 `git remote -v` 自动推导，无需硬编码。

## 外部 Pull Request 分诊开关

**PRs as a request surface: no.** _（若本仓库将外部 PR 视为特性需求入口，请改为 `yes`；`/triage` 会读取该标记。）_

当设置为 `yes` 时，外部 PR 沿用相同的状态标签与处理流程：
- **查看 PR**：`gh pr view <number> --comments` 与 `gh pr diff <number>`
- **筛选待分诊外部 PR**：`gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`
- **评论 / 改标签 / 关闭**：`gh pr comment`、`gh pr edit --add-label` / `--remove-label`、`gh pr close`

由于 GitHub 的 Issue 与 PR 共用同一套编号空间，引用 `#42` 时可先尝试 `gh pr view 42`，未命中再回退 `gh issue view 42`。

## 技能联动约定

- **发布到问题跟踪器**：创建一条新的 GitHub Issue。
- **读取相关工单**：执行 `gh issue view <number> --comments`。

## Wayfinding 操作约定

供 `/wayfinder` 使用：**地图（Map）**为带 `wayfinder:map` 标签的单个 Issue，**子工单**为关联子 Issue。

- **地图**：使用 `gh issue create --label wayfinder:map` 创建，正文记录 Notes / Decisions-so-far / Fog。
- **子工单**：关联为地图的 GitHub sub-issue（不支持时将链接写入地图任务列表并在子工单顶部写 `Part of #<map>`），附加 `wayfinder:<type>`（`research` / `prototype` / `grilling` / `task`）标签；认领时指派给当前开发者。
- **阻塞边**：优先使用 GitHub 原生依赖：`gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`（`<blocker-db-id>` 为数字 `database id`，即 `gh api repos/<owner>/<repo>/issues/<n> --jq .id`）；不可用时在子工单顶部写 `Blocked by: #<n>, #<n>`。当所有前置阻塞均已关闭时解锁。
- **前沿查询（Frontier）**：列出地图下处于 open 状态的子 Issue，过滤存在未关闭阻塞（`issue_dependencies_summary.blocked_by > 0` 或 `Blocked by` 列表仍有 open Issue）及已被指派的项，按地图顺序取第一条。
- **认领**：执行 `gh issue edit <n> --add-assignee @me` 作为本轮首笔写操作。
- **结项**：评论记录结论 `gh issue comment <n> --body "<answer>"` 后关闭 `gh issue close <n>`，并在地图的 Decisions-so-far 中追加一条摘要链接。
