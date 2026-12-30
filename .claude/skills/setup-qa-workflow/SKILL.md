---
name: setup-qa-workflow
description: "一站式初始化新项目工程环境与 Schema 7 QA 闭环：配置问题跟踪器、分诊标签词典、领域文档规范、轻量检查引擎、技能定制与浏览器验收约定；幂等补齐缺失项，不覆盖本地定制。"
disable-model-invocation: true
---

# Setup QA Workflow

为新项目或已有仓库**一次性完成工程基础设施与七阶段 QA 闭环（Schema 7）**安装：
- **工程协作约定**：问题跟踪器（`docs/agents/issue-tracker.md`）、可选分诊标签词典（`docs/agents/triage-labels.md`）、领域文档规范（`docs/agents/domain.md`）与 `## Agent skills` 入口；
- **QA 闭环链路**：spec → tickets / 接缝规划 → TDD 与执行期证伪 → 浏览器实测 → 单轮独立审查 → 三态核验交付。

本技能本身是提示词引导的交互式安装流程，完全自包含、**不依赖任何前置初始化技能**，且不添加 Git/IDE Hooks。`tooling/scripts/qa/cli.mjs` 为独立 CLI 引擎，只在用户或 Agent 显式调用时运行，不自动重试。

## 0. 前置条件与自包含边界

- 当前工作目录为 Git 仓库，本机已安装 Node.js ≥ 20。
- **完全自包含**：通用核心脚本（`templates/scripts/`）、规则插件骨架（`templates/qa-rules.template.mjs`）、工作流规范、问题跟踪器模板（`templates/issue-tracker-{local,github,gitlab}.md`）、分诊标签模板（`templates/triage-labels.md`）、领域文档模板（`templates/domain.md`）及指令与技能定制均内置在本技能目录中。
- 若目标项目缺失部分协作技能（如 `to-spec`、`to-tickets`、`implement`、`tdd`、`code-review`、`triage` 等），照常完成配置、文档与脚本安装，并在末尾列出缺失技能清单提醒按需补齐即可，不阻塞安装。

## 1. 探索

只读探测目标项目现状，基于真实文件而非猜测：

- **问题跟踪与代码托管**：`git remote -v`、`.git/config`（是否指向 GitHub / GitLab 或纯本地仓库），以及是否已存在 `.scratch/` 与 `docs/agents/`；
- **协作技能**：检查同级技能目录（`.claude/skills/`）中是否已安装 `triage`（决定 Section B 是否运行），以及 `to-spec`、`to-tickets`、`implement`、`implement-spec`、`tdd`、`code-review` 等的存在状态；
- **领域文档与多包信号**：根目录是否存在 `GLOSSARY.md`、`GLOSSARY-MAP.md`、`CONTEXT.md`、`docs/adr/` 或按模块切分的子目录 `src/*/docs/adr/`；是否存在 `pnpm-workspace.yaml`、`package.json#workspaces` 或多子包源码结构；
- **工程工具链**：包管理器（`pnpm` / `npm` / `yarn` / `bun`）与根 `package.json` 的 `dev`、`typecheck`、`lint`、`test`、`build` 命令；源码目录与单包前端位置，确定 `{IN_SCOPE}`、`{PACKAGE_ROOT}`、`{WORKSPACE_PACKAGES}`、`{CHECK_COMMANDS}`、`{AFFECTED_TEST_ARGV}`、`{MUTATION_RUNNER}`；
- **浏览器与运行时参数**：Playwright 配置、E2E 目录（`{E2E_COMMAND}`、`{E2E_DIR}`）与可用浏览器能力、用户可见核心链路 `{CORE_LINKS}` 与开发端口 `{WEB_PORT}`；
- **指令与路径环境**：根目录下 `CLAUDE.md` 与 `AGENTS.md` 的存在状态及符号链接关系（不得直接编辑符号链接），`.agents/skills` 是否已建立软链，`.gitignore` 与 `tooling/scripts/` 现状。

## 2. 汇报发现并逐项确认

先向用户总结探测到的已有文件与缺失项，再按以下小节**推荐默认值先行**逐项确认；探索已确定结果的分支直接跳过：

### Section A：问题跟踪器（`docs/agents/issue-tracker.md`）

说明：工单、规格与拆分任务存放位置（供 `to-spec`、`to-tickets`、`triage`、`wayfinder` 读取）。按仓库情况给出默认推荐：
- **本地 Markdown（`.scratch/<feature-slug>/`）**（推荐用于个人/团队以仓库内 QA 闭环为主的场景，也是无合适远端时的默认选项）；
- **GitHub Issues**（检测到 GitHub 远端且团队用 Issue 协作时推荐，使用 `gh` CLI）；
- **GitLab Issues**（检测到 GitLab 远端且团队用 Issue 协作时推荐，使用 `glab` CLI）；
- **其他（Jira / Linear 等）**：请用户用一段话描述创建、查询与关闭工单的约定，写入自由文本模板。

注：GitHub / GitLab 模板中的 `PRs/MRs as a request surface` 开关默认关闭（`no`），无需主动展开询问。

### Section B：分诊标签词典（`docs/agents/triage-labels.md`）

**若未安装 `triage` 技能，整节直接跳过。** 若已安装，只问一个问题：
> 是否保持默认五态分诊标签？（推荐：**是**）

五态默认映射为 `needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`；仅当用户明确要求映射仓库既有标签名时才收集覆盖表。

### Section C：领域文档布局（`docs/agents/domain.md`）

默认采用**单上下文**（根 `GLOSSARY.md` + 按需 `CONTEXT.md` + `docs/adr/`），绝大多数项目无需询问即可确认；仅当探索检测到多包 Monorepo 信号时，询问是否改用**多上下文**（根 `GLOSSARY-MAP.md` 指向各子上下文 `GLOSSARY.md` 与 `src/<context>/docs/adr/`）。

### Section D：QA 引擎探测参数

向用户简要确认关键替换参数：`{DEV_COMMAND}`、`{WEB_PORT}`、`{TEST_COMMAND}`、`{CORE_LINKS}`、`{IN_SCOPE}`（以及多包场景下的 `{PACKAGE_ROOT}`、`{WORKSPACE_PACKAGES}`）。

### Section E：指令目标文件选择与写入前预览

选择待注入的根目录指令文件：
- 若 `CLAUDE.md` 已存在（或为真实文件），编辑它；
- 否则若 `AGENTS.md` 已存在，编辑它；
- 两者皆不存在时，请用户指定创建哪一个，**绝不代选**；
- 绝不在已有 `CLAUDE.md` 时另建 `AGENTS.md`（反之亦然），且禁止直接写入符号链接源文件之外的假路径。

写入前向用户展示 `## Agent skills` 区块草稿及待生成的 `docs/agents/{issue-tracker,domain,triage-labels,prompt-shortcuts}.md` 摘要。说明方案讨论默认可低频推荐思维快捷键，保留项目已有的关闭设置。严禁读取或打印 `.env*` 等秘密值，严禁修改宿主 `package.json`。

## 3. 分层幂等规则

- 已有 `docs/agents/qa-workflow.md`、`tooling/scripts/qa-rules.mjs` 或 `docs/agents/{issue-tracker,domain,triage-labels}.md` 时**绝不强行覆盖既有定制**，仅补齐缺失文件或报告差异由用户确认。
- 已有 `tooling/scripts/qa/*.mjs` 时不直接覆盖；若与技能内 `templates/scripts/` 版本不一致，报告差异供用户决定是否升级。
- 目标指令文件若已存在 `## Agent skills` 或 `## QA & 研发闭环默认执行准则` 区块，**原地更新对应区块**而不重复追加、不覆盖周边用户定制。
- 通用安装器不修改宿主 `package.json`，不强制注入 npm scripts。

## 4. 自包含一键写入

所有模板占位符必须替换为实际探测或确认值，不留 `{PLACEHOLDER}` / `__PLACEHOLDER__`：

1. **生成工程基础规范文档（`docs/agents/`）**：
   - 缺失 `docs/agents/issue-tracker.md` 时：按 Section A 选择复制并填充 `templates/issue-tracker-local.md`、`templates/issue-tracker-github.md` 或 `templates/issue-tracker-gitlab.md`（选择「其他」则根据用户描述写入）；
   - 缺失 `docs/agents/domain.md` 时：按 Section C 布局从 `templates/domain.md` 生成；
   - 仅当 Section B 运行且缺失 `docs/agents/triage-labels.md` 时：从 `templates/triage-labels.md` 写入（并填入自定义标签覆盖）；
   - 仅在缺失 `docs/agents/prompt-shortcuts.md` 时从 `templates/prompt-shortcuts.md` 补齐。已有文件原样保留，不自动追加或覆盖。
2. **一键安装 6 个通用工具脚本（逐字节同步）**：
   - 从 `templates/scripts/` 复制到目标仓库 `tooling/scripts/`：
     - `templates/scripts/qa/{cli,core-git,falsify,review-once}.mjs` → `tooling/scripts/qa/`
     - `templates/scripts/qa-browser-helper.mjs` → `tooling/scripts/qa-browser-helper.mjs`
     - `templates/scripts/qa-worktree.mjs` → `tooling/scripts/qa-worktree.mjs`
3. **一键生成项目级插件 `tooling/scripts/qa-rules.mjs`**：
   - 基于 `templates/qa-rules.template.mjs` 替换 `__IN_SCOPE__`、`__PACKAGE_ROOT__`、`__WORKSPACE_PACKAGES__`、`__CHECK_COMMANDS__`、`__AFFECTED_TEST_ARGV__`、`__MUTATION_RUNNER__`（尚无单测运行器可设 `runner: null`，有 vitest / node:test 时自动填入实际命令），生成可直接执行的 `tooling/scripts/qa-rules.mjs`。
4. **补齐 QA 工作流规范与目录骨架**：
   - 从 `templates/qa-workflow.md` 生成 `docs/agents/qa-workflow.md`；
   - 确保 `docs/adr/.gitkeep` 与 `docs/handoff/.gitkeep` 存在。
5. **写入项目指令与对齐技能**：
   - 向 Section E 选定的真实指令文件原地写入/更新 `## Agent skills` 区块（列出 Issue tracker、`triage` 已安装时的 Triage labels、Domain docs 布局及对应 `docs/agents/*.md` 指针）与 `templates/claude-qa-directive.md`；
   - 将 `templates/code-review/` 复制到 `.claude/skills/code-review/`；按 `templates/skill-customizations.md` 对已安装的 `implement`、`implement-spec`、`handoff`、`tdd`、`pr`、`diagnosing-bugs`、`resolving-merge-conflicts` 幂等补齐定制；对 `to-spec`、`to-tickets` 在无 `项目定制` 标记时从 `templates/` 同步。
6. **配置 `.gitignore` 与多宿主技能路径**：
   - 若使用 `.scratch/` 存放本地工单或 QA 产物，确保 `.gitignore` 包含 `.scratch/`；
   - 若目标项目同时需要兼容 `.agents/skills` 的宿主工具且目录尚未建立，提示或创建 `.agents/skills -> ../.claude/skills` 软链；不得新增任何 Git/Hook。

## 5. 完成检查与交付说明

报告实际写入、跳过与冲突项，告知后续可直接编辑 `docs/agents/*.md`（仅切换问题跟踪器或重装时才需重跑本技能），并自动执行以下冒烟检查：

- `node tooling/scripts/qa/cli.mjs --help` 正常输出 `init / check / review / ship`；
- `node -e "import('./tooling/scripts/qa-rules.mjs').then((m) => console.log(Object.keys(m)))"` 能正常加载 `mutationConfig` 与 `checkCommands`；
- 探测宿主是否已安装 `typescript`（有则自动启用完整 Diff-Scoped TS AST，无则自动降级为基础凭据检查）；
- 核对目标指令中的快捷键入口与 `docs/agents/prompt-shortcuts.md` 的「主动推荐」一节。已有文档缺少该节时，仅在安装报告说明跳过推荐，可按需手动合并模板中的该节与所需口令，不改原文件；
- 检查 `.claude/skills/` 是否存在从源仓库带入但与目标项目业务无关的私有技能（或缺失的工程协作技能），在汇报中列出清单供用户处理；
- 确认目标项目可立即按 `node tooling/scripts/qa/cli.mjs init .scratch/<feature> -- <作用域>` → `check` → `review` → `ship` 开展开发。
