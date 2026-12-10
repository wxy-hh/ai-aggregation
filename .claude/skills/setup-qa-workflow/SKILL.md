---
name: setup-qa-workflow
description: "为项目安装 QA 工作流、轻量检查器、技能定制和浏览器验收约定；幂等补齐缺失项，不覆盖本地定制。"
disable-model-invocation: true
---

# Setup QA Workflow

在已有 Matt Pocock 基础技能的项目上安装七阶段 QA 闭环（Schema 7）：spec → tickets/接缝规划 → TDD 与执行期证伪 → 浏览器实测 → 单轮独立审查 → 三态核验交付。

本技能本身是提示词引导的安装流程，不添加 Hooks。`tooling/scripts/qa/cli.mjs` 是独立 CLI 引擎，只在用户或 Agent 显式调用时运行，不自动重试。

## 0. 前置条件（极简自包含，不再因缺文档而阻塞）

- 当前工作目录为 Git 仓库，本机已安装 Node.js ≥ 20。
- 本技能**完全自包含**：通用核心脚本（`templates/scripts/`）、规则插件骨架（`templates/qa-rules.template.mjs`）、工作流文档与本地问题跟踪约定（`templates/issue-tracker.md`、`templates/domain.md`）均内置在本技能目录中。
- 若目标项目缺失其他协作技能（如 `to-spec`、`to-tickets`、`implement`、`tdd`、`code-review` 等），照常完成脚本、文档与配置安装，并在末尾列出缺失技能提醒按需补齐即可。

## 1. 探索

只读探测目标项目：

- 包管理器（`pnpm` / `npm` / `yarn` / `bun`）与根 `package.json` 的 `dev`、`typecheck`、`lint`、`test`、`build` 命令；
- 源码目录结构（如 `src/` 或单包前端目录）与工作区配置（如 `pnpm-workspace.yaml` 或 `package.json#workspaces`），确定 `{IN_SCOPE}`、`{PACKAGE_ROOT}`、`{WORKSPACE_PACKAGES}`、`{CHECK_COMMANDS}`、`{AFFECTED_TEST_ARGV}`、`{MUTATION_RUNNER}`；
- Playwright 配置、E2E 目录与可用浏览器能力（若宿主提供可用浏览器工具）；
- `CLAUDE.md` / `AGENTS.md` 及其符号链接关系，以及 `.agents/skills` 是否需要软链兼容；
- `docs/agents/`、`docs/adr/`、`.gitignore` 与 `tooling/scripts/` 现状；
- 用户可见核心链路 `{CORE_LINKS}`、开发端口 `{WEB_PORT}`。

向用户简要确认关键探测参数（`{DEV_COMMAND}`、`{WEB_PORT}`、`{TEST_COMMAND}`、`{CORE_LINKS}`、`{IN_SCOPE}`）后即执行一键写入；不得读取或打印秘密值，也不得修改宿主 `package.json`。

## 2. 分层幂等规则

- 已有 `docs/agents/qa-workflow.md`、`tooling/scripts/qa-rules.mjs` 或 `docs/agents/{issue-tracker,domain}.md` 时**绝不强行覆盖既有定制**，只补缺或报告差异。
- 已有 `tooling/scripts/qa/*.mjs` 时不直接覆盖；若与技能内 `templates/scripts/` 版本不一致，报告差异供用户决定是否升级。
- 通用安装器不修改宿主 `package.json`，不强制注入 npm scripts。

## 3. 自包含一键写入

所有模板占位符必须替换为实际探测或确认值，不留 `{PLACEHOLDER}` / `__PLACEHOLDER__`：

1. **一键安装 6 个通用工具脚本（完全自包含）**：
   - 从本技能目录 `templates/scripts/` 逐字节复制到目标项目的 `tooling/scripts/`：
     - `templates/scripts/qa/{cli,core-git,falsify,review-once}.mjs` → `tooling/scripts/qa/`
     - `templates/scripts/qa-browser-helper.mjs` → `tooling/scripts/qa-browser-helper.mjs`
     - `templates/scripts/qa-worktree.mjs` → `tooling/scripts/qa-worktree.mjs`
2. **一键生成项目级插件 `tooling/scripts/qa-rules.mjs`**：
   - 基于 `templates/qa-rules.template.mjs` 替换 `__IN_SCOPE__`、`__PACKAGE_ROOT__`、`__WORKSPACE_PACKAGES__`、`__CHECK_COMMANDS__`、`__AFFECTED_TEST_ARGV__`、`__MUTATION_RUNNER__`（若项目尚无单测运行器可配置 `runner: null`，有 vitest / node:test 时自动填入实际命令），生成可直接执行的 `tooling/scripts/qa-rules.mjs`。
3. **补齐工作流文档与目录骨架**：
   - 从 `templates/qa-workflow.md` 生成 `docs/agents/qa-workflow.md`；
   - 缺失时从 `templates/prompt-shortcuts.md`、`templates/issue-tracker.md`、`templates/domain.md` 自动补齐 `docs/agents/` 对应文件；
   - 确保 `docs/adr/.gitkeep` 与 `docs/handoff/.gitkeep` 存在。
4. **注入项目指令与对齐技能**：
   - 向真实 `CLAUDE.md` 或 `AGENTS.md`（不直接编辑符号链接）幂等追加 `templates/claude-qa-directive.md`；
   - 将 `templates/code-review/` 复制到 `.claude/skills/code-review/`；按 `templates/skill-customizations.md` 对已安装的 `implement`、`implement-spec`、`handoff`、`tdd`、`pr`、`diagnosing-bugs`、`resolving-merge-conflicts` 幂等补齐定制；对 `to-spec`、`to-tickets` 在无 `项目定制` 标记时从 `templates/` 同步。
5. **配置 `.gitignore` 与多宿主技能路径**：
   - 确保 `.gitignore` 包含 `.scratch/`；
   - 若目标项目同时存在需要兼容 `.agents/skills` 的宿主工具且目录尚未建立，提示或创建 `.agents/skills -> ../.claude/skills`（或 `.claude/skills`）软链；不得新增任何 Git/Hook。

## 4. 完成检查

报告实际写入、跳过和冲突项，并自动运行以下冒烟检查：

- `node tooling/scripts/qa/cli.mjs --help` 正常输出 `init / check / review / ship`；
- `node -e "import('./tooling/scripts/qa-rules.mjs').then((m) => console.log(Object.keys(m)))"` 能正常加载 `mutationConfig` 与 `checkCommands`；
- 宿主是否已安装 `typescript`（有则自动启用完整 Diff-Scoped TS AST，无则自动降级为基础凭据检查）；
- 检查 `.claude/skills/` 是否存在从源仓库带入但与目标项目业务无关的私有技能，如有则在汇报中列出清单供用户自行清理；
- 验证目标项目可按 `node tooling/scripts/qa/cli.mjs init .scratch/<feature> -- <作用域>` → `check` → `review` → `ship` 立即开工。
