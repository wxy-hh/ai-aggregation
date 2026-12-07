# 问题跟踪器：本地 Markdown

本项目的 Issue 与 spec 以 Markdown 文件形式存放在 `.scratch/` 下（单机本地工作区，由 `.gitignore` 排除，不随仓库提交）。

## 约定

- 一个特性一个目录：`.scratch/<feature-slug>/`
- spec 唯一事实源固定为 `.scratch/<feature-slug>/spec.md`
- 慢车道拆分工单一题一文件：`.scratch/<feature-slug>/issues/<NN>-<slug>.md`，按依赖顺序编号（阻塞方在前）
- 跨人交接提炼至 `docs/handoff/<日期>-<slug>.md` 与 PR 描述
