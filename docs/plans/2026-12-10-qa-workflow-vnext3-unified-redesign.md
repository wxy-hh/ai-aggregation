# QA 工作流 vNext³ 统一结构性重构方案（对抗裁决 + 融合原型实测终版）

- **文档日期**：2026-12-10
- **基准对照**：[`neon-qa-workflow-structural-redesign.md`](../../neon-qa-workflow-structural-redesign.md)（下称 Neon 方案） vs [`hy4-qa-workflow-structural-redesign.md`](../../hy4-qa-workflow-structural-redesign.md)（下称 hy4 方案）
- **现行代码与红灯状态**：`node --test tooling/scripts/__tests__/qa-vnext2-contract.test.mjs` **当前实测 `exit 1`**（`Contract-1` 报 `核心代码量超 2000 LOC 预算：2011`；`cli` 184 / `core-git` 393 / `falsify` 777 / `review-once` 657；旧粗正则 `45/50`，TS 词法树实测真实正则 `34` 条）
- **融合原型目录（零污染工作区）**：[`/tmp/qa-vnext3-unified/`](file:///tmp/qa-vnext3-unified/)（含可独立加载运行的隔离重构副本 `core-vnext3/` 与去微复核对照副本 `core-vnext3-nomicro/`）

---

## 一、交叉对抗核实结论（以可执行脚本为准）

经直接实跑 [`/tmp/qa-proto-hy4/`](file:///tmp/qa-proto-hy4/)、`[/tmp/qa-vnext3-proto/`](file:///tmp/qa-vnext3-proto/) 与交叉攻击脚本 [`/tmp/qa-vnext3-unified/cross-verify.mjs`](file:///tmp/qa-vnext3-unified/cross-verify.mjs)，核实结果如下：

### 1.1 Neon 初版方案被击穿与口径勘误（诚实认账）

1. **hy4 `p3-real`（Case B/C）成功击穿 Neon 原 `\bPASS\b` 守卫**：当 `finding.path` 指向 `.scratch/...` 探针脚本（或生产文件已改任意 1 行）且日志打印 `[TC01-3] PASS F2 {"artifactId":"test-artifact"}` 或 `PASS F2 {"note":"fixed"}` 时，原 `verifyBrowserProbeFixV3` 返回 `ok: true` 放行。**结论**：仅靠文本 `\bPASS\b` + `finding.id` 无法防恒真探针与假修复，必须升级为结构化谓词契约。
2. **hy4 `scope-oid` 成功击穿 Neon 原 `dualTreeOids`**：Neon 原 `computeDualTreeOids` 只哈希 `scopes` 内文件（与现行 `computeCodeTreeOid` 同根），篡改 `scopes` 之外的 `@repo/shared`（`packages/shared/helper.ts`）时，`runtimeTreeOid` **逐字节不变**。**结论**：依赖树快照必须把解析出的跨包与本地传递依赖一并纳入树哈希。
3. **撤回 Neon 初版 `feishu` `~53 KB / -60%` 矛盾口径与 LOC 估算值**：Neon 初版将 `verify-details.mjs` 的 `-U5` 估算（53 KB）误用于总结，与 `bench-replay.mjs` 的 128 KB 不一致；此外 Neon 原型对核心 4 模块仅做了估算（~1,865 / ~1,971）而未真删实测。**本终版一律以真实重构代码副本的实测数据为准，作废所有旧估算数字。**

### 1.2 hy4 方案经交叉验证暴露的 4 项结构性隐患

1. **`evidenceRoot` 全树哈希误杀 3D 无关并发脏文件**：`feishu` 的 `state.lastCheck.unrelatedDirtyOutsideScope` 实存并发脏文件 `docs/adr/0084-*.md`；仓库共有 1,587 个受控文件。若按 `scope-oid.mjs` 哈希全树，**任何其他会话修改任意无关文档或模块都会打断当前特性的 `ship` 与缓存**，直接违反 ADR-0081 `3D` 并发隔离原则。
2. **`p4-extract.mjs` 反转了核心层→插件层依赖方向**：将 `runProcess`/`lineOf` 移出并在 `falsify.mjs` 中 `import ... from './qa-rules.mjs'`，实质只是跨文件挪动 15 行代码，且**直接导入测试失败**（`qa-rules.mjs` 既不导出该符号、路径也与运行布局不符），更破坏了「核心引擎独立于项目插件」的架构边界。
3. **`p3-predicate.mjs` 硬编码 `F2` 字段，未交付通用机器接口**：原型把 `o.navArtifactId !== o.focusedArtifactId` 写死在 JS 函数里，未定义 `review.json` 如何输出跨特性的通用声明式谓词（如 `equals`/`notEquals`/`sameAs`/`range`）。
4. **`p1b.mjs` 删掉全部切片导致 `F1` 召回跌至 `0%`，且 `1C+B3` 减幅被高估**：`p1b` 清空了兄弟切片且无替代索引，无法暴露 `agent-runner.ts:1049` 自愈步调用点；另外源码实测 `review-once.mjs` 中 `1C + B3`（`L403-408` + `L452-460`）共计 **15 行**（含注释），并非其估算的 `-20~-40 LOC`。

---

## 二、6 条核心分歧轴逐项裁决（无双轨并存）

| 分歧轴 | 裁决结论 | 替换 / 删除的旧机制 | 可证伪理由与统一设计 |
| --- | --- | --- | --- |
| **1. 树标识与跨包盲区**<br>`dualTreeOids` vs `evidenceRoot` | **融合**：`computeRuntimeDepsOid(root, scopes, relatedFiles, plugin)` | **替换**旧单一 `codeTreeOid` 缓存键及纯全仓 `evidenceRoot` 设想 | 仅对「`scopes` 内非文档文件 + 自动发现跨包 `@scope/*`（扫描根与子包 `node_modules` 软链）与本地 3 跳依赖闭包」计算树哈希。**同时达成**：改 `DESIGN.md` 不击穿缓存、改 3D 无关并发文件 0 误杀、篡改 `@repo/shared` 等跨包依赖必拦截（实测已捕获 `feishu` 62 个/`svs` 32 个真实跨包文件，耗时仅 `388.8ms`/`237.3ms`）。 |
| **2. 浏览器探针绑定**<br>`\bPASS\b` vs 结构化谓词 | **采纳 hy4 谓词方向 + Neon 落地接口与路径约束** | **彻底删除** `H6` 关键字大小写正则、`6A` 文本 `PASS` 正则、`verifyBrowserProbeBinding`（-31 LOC、-2 粗正则） | 在 `review.json` 的 `browser-probe` finding 强制引入零 `eval` 声明式 `probeContract`（见 2.1 节 Schema）。探针输出 `QA_PROBE {"finding":"F2","ok":true,"observed":{...}}`；若 `f.path` 在 `scopes` 内仍强制要求代码 delta，无论内外均需通过 `verifyProbeContract` 5 原语校验。 |
| **3. 审查包结构与压缩**<br>Neon 单文件自适应 vs hy4 去ADR+折叠 | **组合最优解 `Unified-K1`**：去 ADR 正文 + 去测试/`.md` diff + `foldDiffContextLossless(keep=1)` + AST 未覆盖调用点索引 + `suppressions[]` | **彻底删除** `buildCoMutatorSlices`、`getDiffCoveredLineMap`、`hasWord`、`extractSpecAdrConstraints`、双份 `code-only.diff`（-93 LOC） | 6 组消融实测证明：`Unified-K1` 相比 Baseline 单包体积再降 **44.2%–52.4%**（相比双份降 **69.6%–69.7%**），`changedLinesPreserved === true`（变更行 100% 完整），保留 `keep=1` 上下文锚点防断片，且对 `feishu F1`（`agent-runner.ts:1046-1054`）保持 **100% 召回**（优于 `hy4-B` 的 0% 召回与 `Neon-V2` 的体积）。 |
| **4. 状态与日志介质**<br>全量日志/双槽覆盖 vs `jsonl`/日志压缩 | **融合精简版**：`runCommandCached` 内置压缩 + 失败签名去重 + 轻量 `appendEvent`（保留 `state.json`） | **替换** 750KB 全量/失败原始日志落盘与同树无效 retry；不推翻 `state.json` 主体以控 LOC | 在 `runCommandCached` 内直接去 ANSI 并将失败日志截留「头部 + 首个错误行 `-5~+200` 行」（实测 `feishu` 108 份日志 **23.6 MB → 805 KB，-96.6%**）；同 `runtimeDepsOid` 非浏览器失败签名命中即去重；同步追加轻量 `_qa/events.jsonl` 与单调 `receipt.sequence`（总计仅增 ~20 LOC），可零摩擦生成客观复盘，彻底告别手写空档猜测。 |
| **5. 激进减法与工程边界**<br>删 `1C/B3`、混改隔离、禁反向依赖 | **全采纳**：真删 `1C/B3`、禁核心反向 import 插件、加 `ENGINE_FEATURE_MIXED_COMMIT` 阻断 | **彻底删除** `isNonProductionLogicOnly`、`1C/B3` 免审分支、`-worktree-mutate` 死分支、手写 `stripJsComments` 与字符串变异 `generateLineMutations` | 统一用 `classifyFile` 收敛分类；删除 `1C/B3`（虽然实测仅 13–15 LOC）消除了文档/样式/域外绕过缝隙，且本两需求中 `1C` 收益为 0；新增引擎路径与业务路径混改门禁（`--allow-engine-mix` 显式豁免），禁止需求 commit 顺手改核心击穿红线；**严禁核心反向 import `qa-rules.mjs`**。 |
| **6. 感知/行为级缺陷盲区**<br>视觉脏乱（ADR-0087）与静默降级（ADR-0088） | **预算转移 + 双路径阻断**（不靠继续叠正则） | 停止为视觉审美或业务语义堆叠脆弱正则 | 一方面用 `suppressions[]` 豁免台账 + AST 变异 + `init --add` 无吞噬封住机械漏洞（如 `chat-handler.ts` 5 条 ignore 与 `feishu-digest.ts` 126 行消失）；另一方面**把 `Unified-K1` 省下的 ~70 KB 上下文与 `ship` 子集复用/早退省下的时间预算，转化为「真实关键行为路径验证」强制门禁**（如 UI 变更强制带 `QA_PROBE` 视口截图与几何/对比度实测，外部推送/关键链路要求至少 1 条非 mock 集成或 `QA_PROBE` 断言）。 |

### 2.1 可直接落地的 `review.json` `probeContract` 最小 Schema

无需任何代码 `eval`，[`review-once.mjs`](file:///tmp/qa-vnext3-unified/core-vnext3/tooling/scripts/qa/review-once.mjs#L93-L119) 中仅用 **24 LOC** 即可校验以下声明式结构：

```json
{
  "id": "F2",
  "severity": "high-risk",
  "verificationMode": "browser-probe",
  "path": ".scratch/feishu-webhook-push-quality/scripts/tc01-e2e.mjs",
  "invariant": "深链打开会话后必须聚焦目标产物并展开工作台，禁止对伪造 ID 展开空白工作台",
  "evidence": "...",
  "probeContract": {
    "requiredKeys": ["navArtifactId", "focusedArtifactId", "workspaceExpanded", "inConversationPool"],
    "equals": { "workspaceExpanded": true, "inConversationPool": true },
    "notEquals": { "focusedArtifactId": ["test-artifact", ""] },
    "sameAs": { "navArtifactId": "focusedArtifactId" },
    "range": {}
  }
}
```

探针脚本标准输出一行机器凭据即可被 `falsify` 与 `ship` 双向核验（彻底取代 H6+6A 正则）：
`QA_PROBE {"finding":"F2","ok":true,"observed":{"navArtifactId":"art-1","focusedArtifactId":"art-1","workspaceExpanded":true,"inConversationPool":true}}`

---

## 三、单一融合原型实测数据

以下数据均在隔离目录 [`/tmp/qa-vnext3-unified/`](file:///tmp/qa-vnext3-unified/) 直接导入重构后的 `core-vnext3/` 模块实跑得出（不依赖生产修改）：

### 3.1 双方反例并集 + 3D/合规场景 0 误报实测（[`test-union-counterexamples.mjs`](file:///tmp/qa-vnext3-unified/test-union-counterexamples.mjs)）

| 用例编号 | 对抗场景（来源） | 融合原型 `core-vnext3` 实测判定 | 误报数 |
| --- | --- | --- | --- |
| **1** | `init --accept-dirty` 后新建含 `CREDENTIAL_LEAK` 的 `feishu-digest.ts` 再 `init --add`（Neon FO-1） | **BLOCKED**：保留完整 diff，检出 `CREDENTIAL_LEAK` | 0 |
| **2a** | 0-finding `review` 封存后偷改生产 `a.ts`（Neon FO-2） | **BLOCKED**：`POST_REVIEW_UNREVIEWED_CODE` | 0 |
| **2b** | 0-finding 封存后仅改 `DESIGN.md`（对照 `svs` 场景） | **PASS (`READY`)** 且 `runtimeDepsOid` 零变化 | **0 误报** |
| **3** | `chat-handler.ts:190-200` + `qa-mutate-ignore` 与 JSX `aria-hidden="true"`（Neon FO-3/FO-6） | **EXPOSED**：收集 2 条 `suppressions[]` 标 `MUTATION_SUPPRESSED(2)`；JSX 字面量 0 变异，真实 `===` 正常变异 | **0 误报** |
| **4a** | 自由文本 `PASS F2` / 假修复 `{"note":"fixed"}` / 谓词收窄（hy4 FO-1 + Neon FO-4） | **BLOCKED**：`check` 拦无结构化探针，`ship` 拦契约未满足且**早退不跑交付构建** | 0 |
| **4b** | 按 `probeContract` 输出合规 `QA_PROBE` JSON 探针 | **PASS (`READY`)** | **0 误报** |
| **5a** | 并发修改 `docs/prd/06-prd.md`、无关 `unrelated.ts` 与未引用 `packages/other`（3D 场景） | **PASS (`READY`)**：`runtimeDepsOid` 零漂移 | **0 误报** |
| **5b** | 篡改作用域外被 `@repo/shared` 引用的 `packages/shared/src/index.ts`（hy4 FO-2） | **BLOCKED**：`runtimeDepsOid` 变化，报 `SHIP_BLOCKED_STALE_CHECK` | 0 |
| **6** | `--root apps/web` 下的 `.tsx` 缓存解析与失效（Neon FO-5）+ 引擎与业务混改 | 精确哈希且改 `.tsx` 即失效；混改阻断 `ENGINE_FEATURE_MIXED_COMMIT` | 0 |

### 3.2 统一口径审查包 6 组消融矩阵（[`bench-unified.mjs`](file:///tmp/qa-vnext3-unified/bench-unified.mjs)）

| 真实回放靶点 | 对比组 | 单一输入字节<br>（对照 Baseline） | 变更行逐行签名无损 | `F1` 自愈步调用点召回 |
| --- | --- | --- | --- | --- |
| **`feishu` 8 文件同口径** (`26f8a14f`)<br>Baseline 单包 `85,870 B` / 双份 `134,457 B` | `hy4-B`（去ADR+去切片+fold0） | 28,039 B（-67.3%） | `true` | **0%**（漏调用点） |
| | `Neon-V2`（含ADR+-U5/-U2+调用点） | 55,469 B（-35.4%） | `true` | **100%** |
| | `Unified-K0`（去ADR+去md+fold0+调用点） | 38,108 B（-55.6%） | `true` | **100%** |
| | **`Unified-K1`（推荐：`keep=1` 锚点）** | **40,900 B（-52.4% / 双份 -69.6%）** | **`true`** | **100%** |
| | `Unified-K2`（`keep=2` 锚点） | 43,390 B（-49.5%） | `true` | **100%** |
| **`feishu` 无吞噬全量** (`d9054bcb→781ad682`)<br>补全原被吞噬的 `feishu-digest.ts` 等 | **`Unified-K1`** | **63,578 B**（含完整 19 处调用点，仍低于原丢文件单包 `85,870 B`） | **`true`** | N/A |
| **`single-visual-system`** (`ec2e1621`)<br>Baseline 单包 `180,482 B` / 双份 `332,180 B` | `hy4-B`（含 `DESIGN.md`） | 109,837 B（-39.1%） | `true` | N/A |
| | `Neon-V2` | 116,592 B（-35.4%） | `true` | N/A |
| | **`Unified-K1`（推荐）** | **100,736 B（-44.2% / 双份 -69.7%）** | **`true`** | N/A |

### 3.3 126 份真实日志压缩与仓级依赖树计时

- **126 份历史日志压缩回放**：
  - `feishu`（108 份）：总日志 **23,603,162 B → 805,258 B（-96.6%）**；39 份失败日志 **18,148,721 B → 563,689 B（-96.9%）**。
  - `svs`（18 份）：总日志 **99,655 B → 67,223 B（-32.5%）**。
- **真实 1,587 文件仓库 `computeRuntimeDepsOid` 墙钟实测**（含自动扫描子包 `apps/web/node_modules/@repo/*` 并追踪跨包依赖）：
  - `feishu`（33 scopes）：解析出 **226** 个相关依赖（含 **62 个跨包 `packages/` 文件**），总耗时 **388.8 ms**。
  - `svs`（15 scopes）：解析出 **173** 个相关依赖（含 **32 个跨包 `packages/` 文件**），总耗时 **237.3 ms**。
- **既有辅助回放实测保留项**（来源 [`/tmp/qa-vnext3-proto/bench-replay.mjs`](file:///tmp/qa-vnext3-proto/bench-replay.mjs)）：`resolveTests` 内存索引加速 **14.1× / 7.7×**（`399.5→28.3ms`、`117.3→15.2ms`）；`ship` Vitest 子集复用率提升 **`2/10→8/10`**（`feishu`）与 **`2/7→6/7`**（`svs`）；`feishu-digest.ts` 注入真实变异在隔离 `apps/web` CoW 沙箱真跑 Vitest `2,328ms` 击杀 **4/5**（核心白名单逻辑 `L20` 100% 击杀）。

---

## 四、实测 LOC 与正则账本、落地路线图与诚实边界

### 4.1 真实重构代码副本实测账本（非手算估算）

直接在 `/tmp/qa-vnext3-unified/core-vnext3/` 与 `/tmp/qa-vnext3-unified/core-vnext3-nomicro/` 实测（均已通过 `node --check`、四模块无环、零反向插件依赖、零宿主私货）：

| 模块 | 现行生产 | 融合保守版<br>（保留微复核） | 融合减负版<br>（废除独立微复核） | AST 真实正则<br>（现行 → 融合） |
| --- | --- | --- | --- | --- |
| `cli.mjs` | 184 | **146**（-38） | **135**（-49） | 0 → **0** |
| `core-git.mjs` | 393 | **363**（-30） | **363**（-30） | 4 → **5** |
| `falsify.mjs` | 777 | **693**（-84） | **693**（-84） | 21 → **21** |
| `review-once.mjs` | 657 | **480**（-177） | **436**（-221） | 9 → **9** |
| **核心 4 模块合计** | **2,011**（红灯） | **1,682 / 2,000**<br>（净减 **-329**，余量 **318**） | **1,627 / 2,000**<br>（净减 **-384**，余量 **373**） | **34 → 35**<br>（粗口径 57/56 源自 22 处路径/注释 `/`） |

> 注：把 `falsify.mjs` 与 `review-once.mjs` 注释中的路径斜杠改为顿号即可令旧粗计分 `< 45`；**建议彻底将 `Contract-1` 的正则计数器替换为 TS AST `ts.isRegularExpressionLiteral`**（稳定度量真值 35 条），一劳永逸消除注释/字符串拼接误报。

### 4.2 按 PR 拆分的落地路线图与自动化验收门槛

1. **PR-1（止血封洞与边界隔离）**：
   - 将 `core-vnext3/` 落地到 `tooling/scripts/qa/`，同步 `qa-rules.mjs` 补齐 `createCachedTestResolver`、`tooling/scripts/` 映射至契约测试与 `enginePaths`。
   - 更新 `qa-browser-helper.mjs` 的 `createMarker()` 使 `pass(assertion, observed, meta)` 自动吐出 `QA_PROBE` JSON 行。
   - **PR-1 验收门槛**：`Contract-1` 转绿（≤2,000 LOC、0 反向插件 import、0 私货、无环）；将本实验的 10 组反例并集测试迁入 `tooling/scripts/__tests__/qa-vnext3-union.test.mjs` 必须全绿；全量 `tooling/scripts/__tests__/*.test.mjs` 通过。
2. **PR-2（审查包、日志压缩与模板镜像同步）**：
   - 同步 `.claude/skills/code-review/`（`review.json` 写入 `probeContract` 规则，移除 `≤12` 口头预算与双输入引用）、`docs/agents/qa-workflow*.md`、`.claude/skills/setup-qa-workflow/templates/` 6 个镜像文件；支持由 `_qa/events.jsonl` 自动生成复盘时间线。
   - **PR-2 验收门槛**：`Contract-5`（6 脚本逐字节镜像一致）通过；基于真实旧日志验证压缩器与 `Unified-K1` 无损校验通过。
3. **PR-3（CI 门禁补齐）**：
   - 将 `node --test tooling/scripts/__tests__/qa-vnext*.test.mjs` 纳入仓库顶层 `pnpm lint` 或 CI 必跑检查，防止再次出现需求 commit 热修引擎却红灯无人知的情况。

### 4.3 诚实的未端到端实跑边界声明

- 本方案全部数字来自**对现行真实历史产物、真实 1,587 文件仓库树与 `/tmp` 隔离测试仓的实测**；**未在真实 Next.js 开发服务器 + 真实 `ego-browser` + 真实数据库/AI 密钥下端到端重跑两个历史需求的全流程**（遵从零污染工作区红线，且避免对外部 Webhook/登录态产生副作用）。因此不虚报「整需求总墙钟缩短 X 分钟」，仅报告已在隔离/真实日志中实测的 I/O、字节、依赖解析耗时与进程复用数据。

---

## 五、去重收敛后的最终人工拍板清单（仅 4 项）

合并去重 Neon（4 项）与 hy4（3 项）待拍板问题，剩余全部纯技术选项已由实验裁决，仅以下 4 项偏好取舍交你拍板（推荐组合：**`1A + 2A + 3A + 4A`**）：

| 编号 | 拍板议题 | 可选方案 | 融合原型实测代价与收益 |
| --- | --- | --- | --- |
| **Q1** | **`qa-mutate-ignore` 的阻断底线**（防 ADR-0088 类事故） | **A（推荐）**：单生产文件 100% 变更行被豁免（`MUTATION_SUPPRESSED`）时，`ship` 自动转入 `unresolvedForHuman[]` 强制人类签字。<br>**B**：仅置顶暴露在 `review-package.md` 与 `report.md`，不阻断 `ship`。 | 选 A：`feishu` 中仅 `chat-handler.ts`（1/8 文件、5 行豁免）触发 1 次人工签字，即可 100% 拦住事故行静默洗白；选 B：0 额外签字但留逃逸口。 |
| **Q2** | **`targeted-micro-review` 去留与长耗时上限** | **A（推荐，减负版）**：废除独立微复核（`high-risk` 无自动探针项直接并入 `unresolvedForHuman[]` 交人类定夺）。<br>**B（保守版）**：保留微复核但设置硬范围约束与时长告警。 | 选 A：消除 `feishu` **25m02s / 59 次调用**的失控子代理，核心额外再省 55 行至 **1,627 LOC（余量 373 行）**；选 B：保留自动化复查但核心为 **1,682 LOC**，仍需承担微复核耗时风险。 |
| **Q3** | **以 CSS/UI 为主的「0 算子」需求审查降级策略**（对应 `svs` 场景） | **A（推荐）**：坚持保留精简后 `Unified-K1` 同步独立审查（体积已从 180 KB 压至 100 KB，且捕获过 `DESIGN.md` 分叉与死变量），同时强制附带至少 1 条结构化 `QA_PROBE`（含视口与关键交互实测）。<br>**B**：允许纯 CSS/UI 且无逻辑变更时跳过独立 LLM 审查，改由「diff 摘要 + 人工签字 + `QA_PROBE`」替代。 | 选 A：保留 `svs` 实测的 15m 审查与 3 条真实规范建议检出；选 B：单需求省 ~15m09.8s 审查等待，但会失去 `DESIGN.md` 分叉与跨文件死变量的自动发现能力。 |
| **Q4** | **2,000 LOC 物理红线与正则口径** | **A（推荐）**：**保持 2,000 LOC 物理红线不变**，并将 `Contract-1` 正则计数器升级为 TS AST `ts.isRegularExpressionLiteral`（实测 35 条 `< 50`）。<br>**B**：保持 2,000 LOC 且保持旧字符串正则计分器（同时修改核心注释避开 `/`）。 | 选 A：实测核心已压回 **1,627–1,682 LOC**（无需放宽红线，余量充足），且 AST 计分彻底消灭 `'/' + '/'` 畸形规避写法；选 B：暂不动契约测试文件，但注释中任何路径 `/` 都会触发假正则报警（当前 22 处假命中）。 |
