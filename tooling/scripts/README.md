# 工具脚本

## init.sh

初始化项目，包括：
- 检查环境依赖
- 安装 npm 包
- 启动 Docker 服务
- 初始化数据库
- 创建环境变量文件

```bash
bash tooling/scripts/init.sh
```

## clean.sh

清理项目，删除所有 node_modules、构建产物等。

```bash
bash tooling/scripts/clean.sh
```

## dev.mjs

本地开发启动脚本，包括：
- 加载 `apps/web/.env.local` 作为 Web 与 Worker 共享环境
- 输出关键环境状态（仅显示 `SET/UNSET`，不打印真实密钥）
- 检查本机 `Redis` 是否可用
- 若检测到本地 `redis-server`，则尝试后台启动
- 若检测到 Homebrew 已安装 `redis`，则尝试 `brew services start redis`
- 若本机安装了 Docker，则可回退执行 `docker compose up -d redis`
- 启动前清理旧的 `turbo dev` / `worker tsx` 进程，避免多套进程抢任务
- 启动 `@repo/web` 与 `@repo/worker` 的开发进程

```bash
pnpm dev
```

推荐只使用根目录 `pnpm dev` 启动本地联调，不要并行手工执行 `pnpm dev:web` 与 `pnpm dev:worker`。

## seed-docs-corpus.mts (RAG 首发语料导入种子脚本)

将本仓库 `docs/` 目录下的核心技术 Markdown 文档（roadmap、19 份 ADR、project-guide、qa-workflow 系列等）通过正常上传管道（同用户界面上传同一入口）批量入库为一个「工程文档」知识库并索引至全部就绪：
- 严格遵循鉴权、格式校验与单库 50 篇限额
- 支持幂等重跑与 `--reindex` 单调版本更新
- 内置自动化抽查验证（ADR-0008、ADR-0014、连败熔断等词法全文检索命中校验）

```bash
# 默认模式：幂等复用已就绪文档
pnpm rag:seed

# 强制重传模式：递增版本 (version+1) 并原子替换切片
pnpm rag:seed --reindex
```

## 基础设施命令

```bash
pnpm infra:up
pnpm infra:down
pnpm infra:logs
```

适合团队协作、联调和更贴近生产的本地环境。

## QA 工作流脚本（vNext³ · Schema 7）

### tooling/scripts/qa/cli.mjs

新一代极简 4 模块 / 4 原语项目无关核心 QA 引擎（`ADR-0089` / `ADR-0077` 演进体系，物理取代旧版 tag `0.1` 与 tag `0.2-vnext` 引擎）：
- `core-git.mjs`：使用临时 `GIT_INDEX_FILE` 计算双树 OID（`codeTreeOid` 锚定审查与基线，`runtimeDepsOid` 排除文档并纳入作用域与 3 跳关联闭包，零污染 `.git/index`），提供 `git diff-tree -M -U8`、`-U0` 变更行号提取、`worktreeId`、`appendEvent`（写 `_qa/events.jsonl`）与 `withIsolatedWorktree` 隔离辅助。
- `falsify.mjs`：自动探测宿主 `typescript`（非 TS 仓降级凭据检测），执行 Diff-Scoped AST 预检（凭据泄露、认证绕过、恒真/弱断言、孤立新增导出），按需加载项目插件 `qa-rules.mjs`，运行单包 TS AST 精准源码变异门禁与反 fail-open 路由（`MUTATION_OUT_OF_SCOPE` / `UNCOVERED_BY_MUTATION` / `MUTATION_SUPPRESSED(N)`）、结构化 `QA_PROBE` 浏览器守卫与引擎混改拦截，并维护 `_qa/state.json` 的 `firstFail` + `latest` 双槽缓存。
- `review-once.mjs`：生成单一自适应无损审查包 `_qa/review-package.md`（去 ADR 正文内联、去测试/文档 diff、置顶 `suppressions[]` 豁免台账、AST 未覆盖调用点索引与无损折叠上下文，注入关联 ADR 引用与活跃 `evidenceLogs` 白名单），严格封顶单轮独立审查并经 `nonce` + `probeContract` 封存 `review.json`；`ship` 执行三态核验（反假修复、Post-Review 范围守卫、声明式 `probeContract` 校验、`MUTATION_SUPPRESSED` 强制人工签章 `Q1-A`、失败早退、同 `runtimeDepsOid` 交付命令与测试子集复用）、环境探活、并发交付命令（非构建命令全并发，构建/类型检查命令仅在目录互斥 key 冲突时串行，`--filter` 映射由插件 `readWorkspacePackageMap` 可选注入，未解析目录保守归入 `@all` 全局互斥），产出防篡改 `ship-receipt.json` 与 1 页 `report.md`。
- `cli.mjs`：统一暴露 `init` / `check` / `review` / `ship` 四个正交原语（快捷脚本 `pnpm qa` / `pnpm qa:check`）；`ship` 与 `ship --accept-human` 统一三态退出码：`READY=0`、`NEEDS_HUMAN_DECISION=2`、`BLOCKED=1`。

### qa-rules.mjs

AI-Aggregation 项目级 QA 规则插件（不计入核心引擎跨项目模板）：声明 `apps/web/src/` 单包变异作用域、`packages/` 工作区包标识、引擎路径 `qa_engine_tests` 自动路由、Diff-Scoped `<44px` 触控热区（`TOUCH_TARGET_LT_44`）与无守卫全局 `Escape`（`UNGUARDED_GLOBAL_ESC`）规则，`postgres:5432` 与 `dev-port` 环境探活，以及 `readWorkspacePackageMap`（读取 `pnpm-workspace.yaml` / `workspaces` 包名→目录映射注入构建互斥锁，供 `--filter` 精确对齐 `--dir`）。

### qa-worktree.mjs

Worktree-First 治理工具（`create <feature>` / `finish <feature> [--apply]`），对齐 Schema 7 `codeTreeOid` 与 `_qa/state.json` 口径执行只读预检、ff-only 合入与 `.scratch/<feature>/` 归档收口。

### dev-port.mjs 探活

使用 `node tooling/scripts/dev-port.mjs --probe --wait 90` 按端口决议范围寻找标题为 AI 聚合平台的服务；标题匹配后再校验首页引用的首个 `/_next/static/` JS chunk 返回 200，拦截 HTML 200 但前端资源全 404 的半死 Next 服务。标题不匹配时不要关闭其他进程；未找到时按输出启动 `pnpm dev:web` 后重试。

### qa-browser-helper.mjs

阶段 5 浏览器验收的仓库级薄辅助模块：`resolveRepoRoot()` 从模块位置解析仓库根，`resolveBaseUrl()` 优先读取 `QA_WEB_URL`、否则调用 `dev-port.mjs --probe`，`acquireQaPage()` 按 TaskSpace ownership 接管或新建页面，`withAnonymousContext()` 在 `try/finally` 中创建并回收 Playwright 隔离匿名浏览器上下文，`emitQaProbe()` 输出 `QA_PROBE <json>` 结构化探针记录，`createMarker().assertNoRateLimit()` 默认拦截 HTTP 429 与「请求过于频繁」页面并支持结构化探针输出。`captureTargetGeometry()` / `captureMobileGeometry()` 优先对显式 target 使用元素 `locator.screenshot()` 并做 PNG 校验；补充 `assertTouchTargets44()`、`assertMotionDefined()`、`assertMediaUrlsValid()` 探针与 `ego-browser nodejs` 内联脚本约束。

### 工具测试

运行 `pnpm qa:test`（`node --test tooling/scripts/__tests__/qa-*.test.mjs tooling/scripts/__tests__/eval-blind-vnext2.test.mjs`）执行全部 QA 引擎、契约与盲注测试，运行 `pnpm exec eslint tooling/scripts` 检查脚本规范。

## 使用前

确保脚本有执行权限：

```bash
chmod +x tooling/scripts/*.sh
```
