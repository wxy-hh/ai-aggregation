# ADR-0099: master_agent 为开发主线、master 为生产发布基线

- **状态**：已采纳（2026-12-20）
- **来源**：把 master_agent 整体并入 master 并发布生产的分支合并决策
- **范围**：仓库分支职责、master 替换方式、生产修复的回灌规则；不涉及业务代码

---

## 背景（实测事实，2026-12-20）

- `master`（02b1cd58，11-20）与 `master_agent`（0d26dd56，12-20）自分叉点 fcb71e18 各自演进；master 独有 5 个提交，其中 3 个是生产修复，master_agent 分叉在它们之前，所以没有。
- **Dockerfile 两处修复是构建必需**（`cd14b096` 补齐 workspace 包依赖复制、`704dcddd` 预先复制 prisma 目录）：按 master_agent 的复制集合执行 `pnpm install --frozen-lockfile`，postinstall 的 `prisma generate` 因找不到 schema 而失败；`@repo/queue|redis|text` 的 package.json 未复制，而 web 与 worker 都依赖它们。
- **worker 的 `.js` 后缀修复不是必需**（`02b1cd58`）：无增量缓存的全新构建下，`node --import tsx dist/index.js` 与 `tsx src/index.ts` 两个入口都能完成模块解析并启动全部 worker。master 上该问题出现在陈旧的增量构建产物下，Docker 每次全新构建不复现。

## 决策

1. **分支职责**：`master_agent` 是开发主线；`master` 是生产发布基线（服务器检出 master 部署）。master_agent 不是 master 的后代，无法快进。
2. **替换方式**：在 master 上建合并提交（双亲 master + master_agent），树整体取 master_agent；普通 push，不强推、不改写远端默认分支历史。master 原有提交仍留在 master 历史中。
3. **回灌规则**：master 独有的生产修复必须先 cherry-pick 到 master_agent 再替换 master，使两者内容一致；否则下次替换会再次丢失。本次回灌两个 Dockerfile 修复。
4. **备份**：替换前先建备份分支与不可变 tag 并推送远端，核对指向无误后才允许改动 master。

## 考虑过的选项

- `reset --hard` + 强推：历史线性，但改写默认分支，master 原提交从 master 历史消失。
- `merge -X theirs`：会保留 master 独有的非冲突内容（如 `.oil-ui` 审查文档），内容不再与 master_agent 一致。
- 修复只 cherry-pick 到 master：下次替换会再丢。

## 后果

- master 上有一个相对 master_agent 无内容差异的合并提交；发布前以 `git diff master master_agent` 为空作为核对判据。
- 两个 Dockerfile 修复在两条分支上各有一份提交（原始 + cherry-pick），cherry-pick 保留原提交号便于追溯。
- `02b1cd58` 不进 master_agent：master 上该提交仍在历史中，master_agent 侧的同名目录解析依赖全新构建，Docker 构建天然满足。
