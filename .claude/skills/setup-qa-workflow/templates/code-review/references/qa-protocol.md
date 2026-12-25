# QA 标准/慢车道审查协议（Schema 7 · 单轮封顶与三态核验）

本参考仅在 **QA 标准车道或慢车道（阶段 6–7）**加载，所有命令统一经 `node tooling/scripts/qa/cli.mjs` 执行。

## 1. 单轮审查输入与隔离红线

- **前置门禁**：主代理运行 `node tooling/scripts/qa/cli.mjs review .scratch/<feature>` 前，当前 `codeTreeOid` 下的 `qa check`（含必要的浏览器探针）必须全部通过。
- **单一审查包**：`_qa/state.json`（双树 OID、双槽命令缓存、`lastCheck`、`review`）、`_qa/review-package.md`（自适应无损折叠 Code-only Diff + AST 未覆盖调用点索引 + 置顶 `suppressions[]` 豁免台账 + 机器事实 + 关联 ADR 引用清单 + 活跃 `evidenceLogs` 白名单）、`spec.md`。包头同时列出 `codeTreeOid`（仅 `scopes` 作用域快照树）与 `runtimeDepsOid`（作用域非文档文件 + 跨包依赖闭包；命令缓存与日志头以此为准），二者按设计不同，非树漂移。
- **只读与隔离红线**：不得重跑测试、`typecheck`、`lint` 或启动服务；不得修改源码或执行任何 `git` 写操作；仅可按活跃 `evidenceLogs` 白名单定点读取日志与关联 `docs/adr/` 正文；严禁跨特性读取其他 `.scratch/` 目录。
- **单轮封顶**：标准与慢车道在涉及任何生产逻辑或 UI 源码改动时均严格封顶 **1 轮**全量审查，`review.json` 封存后严禁重新派发第 2 轮全量审查，也已废除中途独立微复核。

## 2. 结构化 JSON 产出与 `--seal` 封存

1. 独立子代理直接写出符合 Schema 7 契约的 `.scratch/<feature>/review.json`（主代理不得代写或篡改；若当前运行环境缺少原生 `write` 工具，直接使用 `cat > .scratch/<feature>/review.json << 'EOF'` 写出后一次执行 `--seal`）。
2. 子代理执行正式封存（校验 `nonce`、`schemaVersion: 7`、`codeTreeOid`、`probeContract` 及禁用旧版遗留字段检查，生成 `review.source.json`；**单次不可逆硬锁**，封存后严禁修改 `review.json` 或重复 `--seal`）：
   ```bash
   node tooling/scripts/qa/cli.mjs review .scratch/<feature> \
     --seal --nonce <nonce> --host "<宿主名>" --file review.json
   ```
3. **验证模式（`verificationMode`）标注规则**：
   - `mutation`：可由单包源码变异击杀验证的逻辑缺陷；
   - `browser-probe`：需要真实浏览器 DOM/几何/媒体探针验证的 UI/路由缺陷。**必填 `probeContract`**（`requiredKeys` 须为非空自有键 `string[]`；可选 `equals` 值为标量、`notEquals` 值为非空数组、`sameAs` 值为自有键名、`range` 值为有序二元数值 `[min, max]`）；
   - `human-verify`：无自动变异或浏览器探针覆盖的 `high-risk` / 跨文档语义缺陷，直接汇入 `unresolvedForHuman[]` 交人工终审签章。

## 3. `qa ship` 三态核验与强制人工升级

主代理修复全部发现并跑通 `qa check`（及所需浏览器探针）后，执行 `node tooling/scripts/qa/cli.mjs ship .scratch/<feature>`：
1. **反假修复与作用域守卫**：对每条 finding 计算 `reviewCodeTreeOid → finalCodeTreeOid` 的有效代码 delta hunk（剥离纯注释与空行），为空直接报 `FAKE_FIX_COMMENT_ONLY` 阻断；`0-finding` 后偷改生产或样式文件报 `POST_REVIEW_UNREVIEWED_CODE`；有发现时偷改 `findings[]` 之外的生产/样式文件报 `POST_REVIEW_UNREVIEWED_SCOPE`。
2. **三态核验路由**：
   - `mutation` 类：有效代码 delta hunk 命中 **且** 变异门禁实测击杀 `killed > 0 && survived === 0`；
   - `browser-probe` 类：有效代码 delta hunk 命中 **且** 当前 `runtimeDepsOid` 下 `kind === 'browser'` 探针输出结构化 `QA_PROBE` JSON（`ok: true`、`finding === f.id` 且全部满足 `f.probeContract`）；
   - `human-verify` 类（含全文件 `qa-mutate-ignore` 触发 `MUTATION_SUPPRESSED(N)` 或 `--accept-dirty` 基线真空触发 `ACCEPT_DIRTY_BASELINE` 的强制升级项）：直接记入 `unresolvedForHuman[]`，产出状态为 `NEEDS_HUMAN_DECISION`（退出码 `2`）的 `ship-receipt.json` 与 `report.md`。
3. **防篡改终审与人工裁决**：由人类运行 `node tooling/scripts/qa/cli.mjs ship .scratch/<feature> --accept-human <id> --decision accept --reason "<理由>"` 落盘并重算 `receiptSha256`（退出码与普通 `ship` 对齐：`READY=0`、仍有未签项 `NEEDS_HUMAN_DECISION=2`、`BLOCKED`（含 `reject` 或交付命令失败）=`1`）。
