# QA 标准/慢车道审查协议（Schema 6 · 单轮封顶、三态核验与定点微复核）

本参考仅在 **QA 标准车道或慢车道（阶段 6–7）**加载，所有命令统一经 `node tooling/scripts/qa/cli.mjs` 执行。

## 1. 单轮审查输入与隔离红线

- **前置门禁**：主代理运行 `node tooling/scripts/qa/cli.mjs review .scratch/<feature>` 前，当前 `codeTreeOid` 下的 `qa check`（含必要的浏览器探针）必须全部通过。
- **权威输入**：`_qa/state.json`（40 字节 `baseTreeOid` / `codeTreeOid`、双槽命令缓存、`lastCheck`、`nonce`）、`_qa/review-package.md`（Co-Mutator Diff-Aware 兄弟符号切片 + 过程契约 + 关联 ADR 约束 + 机器事实 + 活跃 `evidenceLogs` 白名单）、`_qa/code-only.diff`（物理剔除测试，**绝不截断生产 hunk**）、`spec.md`。
- **只读与过程契约红线**：不得重跑测试、`typecheck`、`lint` 或启动服务；不得修改源码或执行任何 `git` 写操作；单轮工具调用上限 **≤ 12 次**、禁止重读已读文件；仅可按活跃 `evidenceLogs` 白名单定点读取日志；严禁跨特性读取其他 `.scratch/` 目录。
- **单轮封顶与非生产跳过**：纯测试/文档/样式改动在 `ship` 时可自动跳过独立审查；涉及任何生产逻辑代码则全量独立审查严格封顶 **1 轮**，`review.json` 封存后严禁重新派发第 2 轮全量审查，也无中途人类授权弹窗。

## 2. 结构化 JSON 产出与 `--seal` 封存

1. 独立子代理直接写出符合 Schema 6 契约的 `.scratch/<feature>/review.json`（主代理不得代写或篡改）。
2. 子代理执行正式封存（校验 `nonce`、`schemaVersion: 6`、`codeTreeOid` 及禁用旧版遗留字段检查，生成 `review.source.json`）：
   ```bash
   node tooling/scripts/qa/cli.mjs review .scratch/<feature> \
     --seal --nonce <nonce> --host "<宿主名>" --file review.json
   ```
3. **验证模式（`verificationMode`）标注规则**：
   - `mutation`：可由单包源码变异击杀验证的逻辑缺陷；
   - `browser-probe`：需要真实浏览器 DOM/几何/媒体探针验证的 UI/路由缺陷；
   - `targeted-micro-review`：无自动变异或浏览器探针覆盖的 `high-risk` / 跨文档语义缺陷。

## 3. `qa ship` 三态核验与 `high-risk` 定点微复核

主代理修复全部发现并跑通 `qa check`（及所需浏览器探针）后，执行 `node tooling/scripts/qa/cli.mjs ship .scratch/<feature>`：
1. **反假修复硬拦截**：对每条 finding 计算 `reviewCodeTreeOid → finalCodeTreeOid` 的有效代码 delta hunk（剥离纯注释与空行）；若有效变更为空，直接报 `FAKE_FIX_COMMENT_ONLY` 阻断。
2. **三态核验路由**：
   - `mutation` 类：有效代码 delta hunk 命中 **且** 变异门禁实测击杀 `killed > 0 && survived === 0`；
   - `browser-probe` 类：有效代码 delta hunk 命中 **且** 当前 `codeTreeOid` 下 `kind === 'browser'` 探针实测通过（须经零 fail-open 校验且日志 `PASS` 行显式绑定该 `finding.id`，否则报 `BROWSER_PROBE_FINDING_UNBOUND`）；
   - `targeted-micro-review` 类：自动生成仅含「该单条 finding + 目标文件修复 delta hunk」的极简任务单 `_qa/micro-reviews/<id>.md`，返回退出码 `2`（`NEEDS_MICRO_REVIEW`）。独立子代理仅读该单条任务单后执行（封存时代码树不可漂移，已封存 `fixed` 在后续改动未触及目标文件/一跳直接依赖/共享状态时自动增量复用）：
     ```bash
     node tooling/scripts/qa/cli.mjs ship .scratch/<feature> \
       --seal-micro <id> --nonce <nonce> --host "<宿主名>" \
       --verdict <fixed|unresolved> --reason "<简洁依据>"
     ```
3. **防篡改终审与人工裁决**：若存在 `unresolved`，`ship` 写入 `ship-receipt.json`（状态 `NEEDS_HUMAN_DECISION`）与 1 页只读 `report.md`，由人类运行 `cli.mjs ship .scratch/<feature> --accept-human <id> --decision accept --reason "<理由>"` 落盘并重算 `receiptSha256`。
