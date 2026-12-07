---
name: setup-qa-workflow
description: "为项目安装 QA 工作流、轻量检查器、技能定制和浏览器验收约定；幂等补齐缺失项，不覆盖本地定制。"
disable-model-invocation: true
---

# Setup QA Workflow

在已有 Matt Pocock 基础技能的项目上安装七阶段 QA 闭环（Schema 6）：spec → tickets/接缝规划 → TDD 与执行期证伪 → 浏览器实测 → 单轮独立审查 → 三态核验交付。

本技能本身是提示词引导的安装流程，不添加 Hooks。`tooling/scripts/qa/cli.mjs` 是独立 CLI 引擎，只在用户或 Agent 显式调用时运行，不自动重试。

## 0. 前置条件（不满足则停止）

- 已安装 `to-spec`、`to-tickets`、`implement`、`implement-spec`、`tdd`、`code-review`、`pr`、`retro`、`handoff`、`grill-with-docs`、`diagnosing-bugs`、`resolving-merge-conflicts`、`improve-codebase-architecture`。
- 已安装 `qa-test-planner`；浏览器技能按宿主能力选择，macOS 可优先 vendor `ego-browser`。
- 已有 `docs/agents/issue-tracker.md`、`domain.md`（`docs/agents/triage-labels.md` 仅安装 `triage` 技能时必选）；缺失时先运行 `/setup-matt-pocock-skills`。

## 1. 探索

只读确认：

- 根 `package.json` 的 dev 命令、包管理器、首选端口与测试命令；
- Playwright 配置、E2E 目录和运行命令；选择原生 Node 驱动时，只读检查宿主根 `package.json` 是否将 `playwright` 声明为根级直接开发依赖，仅安装在工作区子包中不算；
- `CLAUDE.md` / `AGENTS.md` 及其符号链接关系；
- `docs/agents/`、`docs/handoff/`、`.gitignore` 和 `.claude/skills/` 是否入库；
- 用户可见核心链路，以及 `docs/agents/qa-workflow.md`、`tooling/scripts/` 核心工具是否已存在。

向用户汇总 `{DEV_COMMAND}`、`{WEB_PORT}`、`{E2E_COMMAND}`、`{E2E_DIR}`、`{CORE_LINKS}`、`{TEST_COMMAND}` 和技能入库选择，确认后再写入。不得读取或打印秘密值。探索不等于修改，安装过程不得修改宿主 package.json。

## 2. 分层幂等规则

- 已有 `docs/agents/qa-workflow.md` 时**绝不重写任何既有文档**，但仍检查检查器是否缺失，并继续环境检查。
- 已有 `tooling/scripts/qa/cli.mjs` 时不覆盖；与源目录不一致只报告差异，由用户决定是否升级。
- 通用安装器不得修改宿主 package.json，不注入任何 scripts 别名；项目已有 scripts 保留原样。
- 新安装项目执行完整模板写入；已配置项目只补齐缺失项，不借“更新”覆盖本地定制。

## 3. 写入

所有模板占位符必须替换为确认值，不留 `{PLACEHOLDER}`：

1. 从 `templates/qa-workflow.md` 生成 `docs/agents/qa-workflow.md`，适配核心链路、dev 命令、端口、E2E 参数及测试命令 `{TEST_COMMAND}`。
2. 从 `templates/prompt-shortcuts.md` 复制思维快捷键；已有文件跳过。
3. 向真实 `CLAUDE.md` 或 `AGENTS.md` 注入 `templates/claude-qa-directive.md`，不清空其他段落，不直接编辑符号链接。
4. 按 `templates/skill-customizations.md` 幂等注入 `implement`、`implement-spec`、`code-review`、`handoff`、`tdd`、`pr`、`diagnosing-bugs`、`resolving-merge-conflicts` 和 issue tracker 的项目约定。`to-spec`、`to-tickets` 的定制需要就地替换上游原句，只追加段落会与上游原文冲突，因此整份复制 `templates/to-spec/SKILL.md`、`templates/to-tickets/SKILL.md` 到 `.claude/skills/to-spec/`、`.claude/skills/to-tickets/`：目标尚无 `项目定制` 标记（上游原版）时覆盖；已有标记时不覆盖，只按该清单第 1、4 节报告差异，由用户决定是否升级。
5. 将 `templates/code-review/` 复制到 `.claude/skills/code-review/`；核心工具脚本采取**单源无镜像分发（ADR-0077）**——直接从本仓 `tooling/scripts/qa/`（4 模块：`cli.mjs`、`core-git.mjs`、`falsify.mjs`、`review-once.mjs`）以及辅助脚本 `tooling/scripts/qa-browser-helper.mjs`、`tooling/scripts/qa-worktree.mjs` 复制到目标项目的 `tooling/scripts/`，不再在 `templates/` 下维护逐字节重复的 `.mjs` 镜像，也不复制项目私有 `qa-rules.mjs`（若宿主需要特定规则，可自行创建可选的 `tooling/scripts/qa-rules.mjs` 插件）。不增加 npm 依赖（自动探测宿主已安装的 `typescript`，无 TS 仓自动降级），不得修改宿主 `package.json`。
6. 确保 `.scratch/` 被忽略；按用户选择设置 `.claude/skills/` 入库规则，仅忽略本地配置和临时 Worktree。
7. 创建 `docs/handoff/.gitkeep`（目录不存在时）。不得新增 PreToolUse、Stop、SessionStart 或 Git Hook。

## 4. 完成检查

报告实际写入、跳过和冲突项，并检查：

- Node 版本满足项目要求，依赖已安装；
- `implement` / `implement-spec` 能在验收后实际调用 `code-review` 并取得独立上下文的真实独立审查返回；无独立上下文能力时只交付审查包并保持待独立审查，不运行最终 `ship` 校验；
- `node tooling/scripts/qa/cli.mjs --help` 能正常输出用法（`init / check / review / ship`）；
- 能用 `node tooling/scripts/qa/cli.mjs check .scratch/<feature> --run smoke -- <命令>` 生成不可覆盖的 `# qa-run v6` 证据日志；
- dev 服务与端口锚点可用；
- 浏览器工具符合宿主优先级，ego-browser 不可用时说明 Playwright 降级；
- 必需环境变量仅报告 SET/UNSET，不显示值；
- 异步链路所需 Worker/队列健康。

后续可直接编辑 `docs/agents/qa-workflow.md`。重复运行只允许补缺和报告，不得覆盖已有文件。
