# ADR-0089: QA 工作流 vNext³（Schema 7）结构性重构

- **状态**：已采纳（2026-12-10）
- **前置决定**：`ADR-0077`（Schema 6 基线）、`ADR-0081`（vNext² 加固）
- **关联方案**：[docs/plans/2026-12-10-qa-workflow-vnext3-unified-redesign.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/plans/2026-12-10-qa-workflow-vnext3-unified-redesign.md)

## 背景与根因

基于真实特性产物与反例对抗验证，Schema 6（vNext²）暴露了五个结构性问题：
1. **规则叠加逼近物理红线**：核心 4 模块膨胀至 2,011/2,000 LOC 触发契约红灯，H6 浏览器文本正则出现复杂度增长与自由文本绕过漏洞。
2. **局部 fail-open**：`init --add` 吸收工作区脏文件、`0-finding` 封存后偷改生产源码、`sh -c vitest --root` 漏算 `.tsx` 脚本哈希、JSX 属性字面量误变异、`qa-mutate-ignore` 隐藏逃逸变异且缺少人类终审升级路径。
3. **跨包依赖盲区与缓存击穿冲突**：单一 `codeTreeOid` 对作用域外 `@repo/*` 篡改零感知，而朴素全仓库哈希又会误杀 `docs/` 修改与 3D 无关并发脏文件。
4. **审查包体积与独立微复核收益倒挂**：Co-Mutator/ADR 正文重复内联膨胀审查包，且无自动探针的 `high-risk` 定点微复核在修复循环中引入高昂流程摩擦。
5. **流程/业务混改无隔离**：QA 引擎修改与业务生产代码混改，导致校验基线互污染。

## 决策结果（`Q1-A + Q2-A + Q3-A + Q4-A`）

1. **双树 OID（`codeTreeOid` + `runtimeDepsOid`）与统一 `classifyFile`**：
   - `detectWorkspaceInfo` 同时扫描根与包级 `node_modules` 软链映射，配合 `expandLocalDeps` 闭合跨包 `@repo/*` 依赖纳入 `runtimeDepsOid`，排除 `doc` 与 3D 无关并发文件，彻底消除跨包篡改漏放与并发误杀。
2. **结构化 `QA_PROBE` + 声明式 `probeContract`（Q3-A）**：
   - 彻底删除 H6 文本正则，要求浏览器探针经 `emitQaProbe` / `createMarker` 输出合法 `QA_PROBE` JSON 且全部 `ok: true`；`browser-probe` 类审查发现强制携带 `probeContract`（`requiredKeys` / `equals` / `notEquals` / `sameAs` / `range`）。
3. **单一自适应审查包 + 废除独立微复核（Q2-A）**：
   - `qa review` 收口为唯一 `_qa/review-package.md`（无损上下文折叠 `keep=1` + AST 未覆盖调用点索引 + 置顶 `suppressions[]` 豁免台账 + ADR 引用清单）；废除 `targeted-micro-review` / `--seal-micro` / `_qa/micro-reviews/`，将 `human-verify` 发现直通 `unresolvedForHuman[]` 交 `--accept-human` 签章。
4. **`qa-mutate-ignore` 严格升级（Q1-A）与 Post-Review 守卫**：
   - 局部 `qa-mutate-ignore` 在审查包与 `report.md` 显式暴露；单文件 100% 变更行被豁免（`MUTATION_SUPPRESSED(N)`）时，`qa ship` 自动将其升级至 `unresolvedForHuman[]` 强制人类签章。新增 `verifyPostReviewScope` 与 `ENGINE_FEATURE_MIXED_COMMIT` 混改隔离、失败前置早退不空跑构建、append-only `_qa/events.jsonl` 与失败签名去重。
5. **物理红线与 TS AST 正则计数升级（Q4-A）**：
   - 坚守核心 4 模块 `<= 2,000 LOC`、严格 DAG 无环、零宿主私货、零反向插件依赖；契约测试升级为基于 TypeScript AST（`ts.isRegularExpressionLiteral` + `new RegExp`）精确统计正则数 `< 50`；`qa-rules.mjs` 为引擎改动自动挂载 `qa_engine_tests`。

## 不变量

- 禁止核心 4 模块（`tooling/scripts/qa/*.mjs`）引入任何宿主包名/目录字面量或反向 import `qa-rules.mjs` / `qa-browser-helper.mjs`。
- `.claude/skills/setup-qa-workflow/templates/scripts/` 下 6 个脚本模板必须与 `tooling/scripts/` 逐字节同步。
- 任何 `MUTATION_SUPPRESSED(N)` 全文件豁免不得未经 `--accept-human` 静默返回 `READY`。
- **补充策略裁决（hy4 终审采纳：H-6-A + N-1-A + H-4-A）**：`init --accept-dirty` 吸收未提交代码基线且后续无代码 delta 时升级 `ACCEPT_DIRTY_BASELINE` 交人类 `--accept-human` 签章；`ENGINE_FEATURE_MIXED_COMMIT` 收紧至全仓工作区检测（拦引擎与业务源码/样式/业务测试混改，放行引擎伴随单测/技能/文档）；`browser-probe` 指向 scope 外探针脚本继续兼容免生产 delta（`verifyPostReviewScope` 保持 scope 内口径兼顾 3D 并发）。
