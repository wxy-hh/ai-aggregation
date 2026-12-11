# QA 工作流 Schema 7（vNext³）首例实战深度复盘与战略方向裁决

- **评估日期**：2026-12-11
- **评估对象**：QA Schema 7（`vNext³` · `ADR-0089`）首例完整交付特性 `.scratch/knowledge-base-deletion/`
- **对照基线**：Schema 6（`vNext²` · `ADR-0077`/`0081`）实跑产物 `.scratch/feishu-webhook-push-quality/`、`.scratch/single-visual-system/`
- **一手机器数据源**：三特性 `_qa/{state.json,review-package.md,mutation-cache.json,events.jsonl,logs/*}`、`ship-receipt*.json`、`review.json`、`review.source.json`、`spec.md`、`scripts/tc-kb-delete*.mjs`；主会话转录 T1（701 行）/ T2（244 行）与审查子代理转录 T3（118 行）；现行引擎源码 `tooling/scripts/qa/*.mjs` 与契约测试 `qa-vnext2-contract.test.mjs`；隔离实测原型 `/tmp/qa-schema7-postmortem-proto/run-all-prototypes.mjs`

---

## 执行摘要与战略总裁决

> **核心结论先行**：Schema 7 已实质性达成最初的工程减负目标，**架构重构收益已触及物理天花板（QA 引擎纯开销仅占端到端时长的 2.15%–2.77%）**。继续发起「Schema 8 架构大改」不仅违反阿姆达尔定律的收益极限，还会引发规则膨胀与红线击穿风险。**正式建议：冻结 Schema 7 架构，仅执行 4 项总计 `+13 LOC / +0 正则` 的低成本止血修复与 3 项文档/协议对齐，并将工程优化重心彻底转移至引擎之外的头号瓶颈——独立审查子代理（占端到端总时长的 27.0%）。**

### 对三大核心问题的直接回答

1. **相比 Schema 6，Schema 7 到底提升了多少（真提效 vs 退步）？**
   - **真实大幅提效项**：
     - **审查包归一化体积压降 71.1%–79.9%**：`kb-delete` 单一审查包仅 `23,509 B`（每百行生产改动 `6.93 KB`），对比 `feishu` 双文件总输入 `134,457 B`（`23.95 KB/百行`）压降 **71.1%**，对比 `svs` 的 `332,180 B`（`22.77 KB/百行`）压降 **79.9%**。
     - **日志存储体积压降 99.1%**：`kb-delete` 30 份日志合计 `208.7 KB`（均值 `7.0 KB`），较 `feishu` 的 `23.60 MB`（108 份，均值 `218.5 KB`）彻底根治磁盘与上下文爆炸。
     - **流程摩擦与交付一次成行**：彻底废除独立微复核（消除 `feishu` 曾失控至 `24m43s / 59 次调用` 的子代理空转），`ship-receipt.json` 一次即达 `READY`（`sequence: 1`，对比 `feishu` 的 3 份回执与死锁返工）。
     - **零 fail-open 与物理红线兑现**：`runtimeDepsOid` 跨包依赖闭合（68 个关联文件指纹）、结构化 `QA_PROBE`（桌面 9/9 + 移动 6/6）零误报落地，核心 4 模块从 `2,011 LOC` 红灯压回 `1,905 / 2,000 LOC`，TS AST 正则 `34 / 50`。
   - **未改善或局部退步项**：
     - **单轮独立审查总耗时反增**：`kb-delete` 审查阶段耗时 **23.9 min**（子代理 T3 自身 **23.3 min** / 45 轮 / 72 次调用 / 194,601 output tokens），高于 `feishu` 首轮（`13.8 min` / 17 次）与 `svs` 首轮（`11.1 min` / 19 次），但低于 `feishu` 两轮合计（`38.5 min`）。
     - **4 处实证局部退步/缺口**：① `sealReview` 未拦截同 nonce 二次封存，允许静默覆盖 `review.source.json`（历史 `ADR-0048` 防线退化）；② `buildUncoveredCallsiteIndex` 误把 `-U8` 上下文当作修改行，产生 `3/3`（100%）假阳性调用点；③ 双树 OID（`codeTreeOid` vs 伪命名 `runtimeDepsOid`）在包头、日志和 `state.json` 中同名异义，直接诱发 T3 耗费 15 轮（`292.9s`）自查漂移；④ 核心 4 模块落盘从方案原型 `1,627 LOC` 反弹至 `1,905 LOC`，预算余量仅剩 `95` 行。

2. **现存真正成立的问题有哪些（剔除自审幻觉与规则膨胀）？**
   - 经逐一交叉核验，`retro-evidence.md` 存在 **7 处一手事实误判或归因偏差**（含误把宿主 LLM 生成时间计入工具空转、误称 `I1` 漏报、误判 `qa check` 默认输出、误判 `ego-browser -e` 可算脚本哈希、忽略 `@spec(US-x)` 已被 `ADR-0081 5A` 废除等）。
   - **真正成立且需要动代码的引擎缺陷仅有 4 项**（合计 `+13 LOC`、`0` 新增正则）：`sealReview` 单次封存锁、`review-package` 双 OID 头部消歧、`buildUncoveredCallsiteIndex` 仅用变更行判函数、`cli.mjs check` stdout 剥离 `relatedFileHashes`；外加 **3 项零 LOC 的文档/协议对齐**。其余 `S1`、`S5`、`S7`、`S8`、`S10` 均属已被历史 ADR 证伪或明显得不偿失的规则膨胀项，应予坚决拒绝。

3. **战略裁决：继续 Schema 8 重构，还是冻结 Schema 7 转向外部瓶颈？**
   - **明确裁决：正式冻结 Schema 7 架构，不立项 Schema 8。**
   - **阿姆达尔定律铁证**：在 `kb-delete` 主会话 `5,310.5s`（88.5 min）的端到端交付周期中，狭义四原语 QA 引擎纯计算与 I/O 开销仅 **`114.3s`（2.15%）**；即使计入 `--help`/规则探查与封存的全部广义工具链开销，也仅 **`147.3s`（2.77%）**。根据阿姆达尔定律 $S_{\max} = \frac{1}{1 - p}$，**哪怕把 QA 引擎开销压成绝对 0 秒，整需求最多也只省 `1.91–2.46 分钟`（加速比上限 `1.022×–1.029×`）**。
   - 反观引擎之外的真实头号瓶颈：**独立审查子代理 T3 独占 `1,432.0s`（27.0%）**，其中仅消除双 OID 歧义、补齐 `write` 权限与抑制一次冗余修改封存就能省出 **`~429s`（7.1 min）**——是把整个 QA 引擎彻底删掉所能节省时间上限的 **3 倍以上**；而更深层的 `~16 分钟` 则是大模型（76.1 万字符 `<thinking>` 占输出 95.0%）自身的推理速度与思考预算行为。

---

## 一、Schema 6 vs Schema 7 同口径量化对比

### 1.1 三特性真实代码规模基线（Git 树精确 Diff 口径）

为消除规模差异带来的错觉，以下基于各特性 `_qa/state.json` 的 `baseTreeOid` 与 `review.json` / `ship-receipt.json` 绑定的树 OID，通过 `git diff --numstat` 重建三组样本的真实改动体量：

| 特性与 Schema | 范围（scopes） | 审查树总变更（文件 / 增 / 删） | 审查树生产代码（文件 / 增+删行） | 终态树生产代码（文件 / 增+删行） | 终态测试与文档（文件 / 增+删行） |
| --- | --- | --- | --- | --- | --- |
| `feishu-webhook-push-quality`<br>（Schema 6） | 33 | 16 文件 / +785 / -1,397¹ | 10 文件 / **561 行**（计入热修 `review-once` 前业务 8 文件 405 行） | 8 文件 / **415 行**（+345 / -70） | 测试 6（+529/-5）<br>文档 1（+22/-0） |
| `single-visual-system`<br>（Schema 6） | 15 | 13 文件 / +511 / -1,196 | 8 文件 / **1,459 行**（+287 / -1,172） | 8 文件 / **1,459 行**（+287 / -1,172） | 测试 4（+192/-11）<br>文档 1（+32/-13） |
| `knowledge-base-deletion`<br>（Schema 7） | 5 | 11 文件 / +1,105 / -4 | 4 文件 / **339 行**（+338 / -1） | 4 文件 / **361 行**（+360 / -1） | 测试 5（+755/-2）<br>文档 2（+105/-1） |

> ¹ 注：`feishu` 审查树与 `baseTreeOid` 之间包含 `tooling/scripts/qa/review-once.mjs` 及模板 `-657` 行等基线差异，归一化时同时列出按审查树业务生产行（405 行，不含引擎热修）与含全生产文件（561 行，记作 `feishu` 审查包分母）两组视角；`kb-delete` 按审查树生产 339 行归一化。

### 1.2 同口径量化对比总表（绝对指标 + 规模归一化）

| 评估维度 | `feishu` (Schema 6) | `svs` (Schema 6) | `kb-delete` (Schema 7) | Schema 7 变化幅度与定性 |
| --- | --- | --- | --- | --- |
| **审查包总输入体积（绝对）** | `134,457 B`<br>（`review-package` 85.9 KB + `code-only.diff` 48.6 KB） | `332,180 B`<br>（`review-package` 180.5 KB + `code-only.diff` 151.7 KB） | **`23,509 B`**<br>（单一无损折叠包，`code-only.diff` 已取消） | **绝对下降 82.5%–92.9%** |
| **审查包归一化体积**<br>（字节 / 百行审查生产变更） | `23.97 KB / 百行`（按 561 行）<br>`33.20 KB / 百行`（按 405 业务行） | `22.77 KB / 百行`（按 1,459 行） | **`6.93 KB / 百行`**（按 339 行） | **同规模压降 71.1%–79.1%** |
| **日志总数与总体积** | 108 份 / **23,603,162 B**（均值 218.5 KB，最大 759.9 KB） | 18 份 / 99,655 B（均值 5.5 KB，最大 16.6 KB） | 30 份 / **208,690 B**（均值 7.0 KB，最大 27.4 KB） | 较重逻辑特性 `feishu` **压降 99.1%** |
| **`ship-receipt` 产出次数** | **3 次**（1 次 READY + 1 次 BLOCKED 死锁 + 1 次终版） | 1 次（READY） | **1 次**（`sequence: 1`, READY） | 消除 `browser-probe` 死锁返工 |
| **命令缓存命中率** | 未留 `events.jsonl`，无法精确逐轮还原 | 未留 `events.jsonl` | 基础槽 **`12 / 34 = 35.3%`**（含浏览器 `12 / 38 = 31.6%`）；同 OID 重复跑命中率 **100%**（6/6） | 增量去重生效；首测可审计 |
| **交付命令复用率（`ship`）** | `2 / 10 = 20.0%`（仅 typecheck/lint） | `2 / 7 = 28.6%`（仅 typecheck/lint） | **`2 / 6 = 33.3%`**（仅 typecheck/lint；3 条 Vitest 未命中） | 跨阶段 0ms 复用有效；目录级 Vitest 未命中属安全边界 |
| **变异门禁与缓存** | 30 唯一键；累计 119 杀 / 15 逃；终轮 18 杀 / 0 逃（耗时 `16ms` 命中缓存） | 2 唯一键；2 杀 / 0 逃（`3ms` 命中） | 17 唯一键；累计 78 杀 / 17 逃；终轮 20 杀 / 0 逃（`47ms` 命中，单次全量运行仅 `1.58s–6.61s`） | CoW 并行 + 3 跳依赖缓存稳定 |
| **门禁信噪比**<br>（有效真阳性 / 误报或噪声） | AST 0 发现（热修后）；独立审查 **2/2 真阳性**，0 假阳性 | 阶段 5 探查抓 1 真缺陷；独立审查 **0 发现** + 3/3 建议属实，但跳过 `review-package` | AST 拦 0（未犯触控/Esc 错）；变异初红拦 1 处（`use-knowledge-lifecycle`）；调用点索引 **0/3（100% 假阳性）**；独立审查 **3/3 真阳性**（含 1 blocking + 2 high-risk） | 独立审查极高信噪比（3/3 真阳性，0 假阳性）；AST 调用点索引存在假阳性噪声 |
| **审查阶段墙钟耗时** | 首轮 `13m48s` (17 调用) + 微复核 `24m43s` (59 调用) = **`38m31s`** | 单轮 `13m08s` (19 调用，子代理自身 `11m05s`) | 单轮 **`23m52s`** (1,432s，子代理自身 `23m18s` / **72 调用**)，微复核 `0s` | 总审查墙钟较 `feishu` **降 38.0%**，但单轮较前两例慢 1.7×–2.1× |
| **QA 引擎自身纯开销** | 未留逐次 `check` 耗时事件流 | 仅留单次 `durationMs` | 狭义四原语 **`114.3s` (2.15%)**；广义含探查 **`147.3s` (2.77%)** | **已压缩至全需求 2%–3% 量级** |
| **核心 4 模块 LOC / AST 正则** | 演进中：`1,999 LOC` (`ADR-0081`) → `2,011 LOC` 红灯 (`ADR-0085`) | 同左 | **`1,905 / 2,000 LOC`**（余量 95）<br>**`34 / 50` TS AST 正则**（余量 16） | 从红灯压回绿灯，但较原型 `1,627` 反弹 `+278 LOC` |

### 1.3 ADR-0089 承诺项真实兑现率核查

逐条对照 [0089-qa-workflow-vnext3-unified-redesign.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/adr/0089-qa-workflow-vnext3-unified-redesign.md) 的 5 大核心架构承诺：

| ADR-0089 承诺项 | 实证运行验证结果 | 兑现度 | 偏差说明 |
| --- | --- | --- | --- |
| **1. 双树 OID（`codeTreeOid` + `runtimeDepsOid`）与统一 `classifyFile`** | `state.lastCheck` 精确输出不同 OID（`e59ab9d4` vs `e9973998`），`relatedFileHashes` 成功闭合 **68 个**跨 `@repo/shared`、`@repo/storage`、`@repo/db`、`apps/worker` 与测试文件，0 并发误杀。 | **90%**（核心逻辑 100%，命名 UX 扣分） | 日志头 `# codeTreeOid` 与 `state.commands.*.latest.codeTreeOid` 实际存的是 `runtimeDepsOid`，同名异义直接误导 T3 排查 15 轮。 |
| **2. 结构化 `QA_PROBE` + 声明式 `probeContract`（Q3-A）** | `tc-kb-delete.mjs`（9 条）与 `tc-kb-delete-mobile.mjs`（6 条）均以 `createMarker()` 输出结构化 `QA_PROBE` JSON 并全通过。本次 F1–F3 均为 `mutation` 模式，尚未在真实运行中触发 `probeContract` 现场核验（仅单测覆盖）。 | **95%** | `QA_PROBE` 全链路真机跑通；`probeContract` 真实缺陷分支待后续 UI 缺陷实跑观察。 |
| **3. 单一自适应审查包 + 废除独立微复核（Q2-A）** | `review-package.md` 成功压至 `23.5 KB`，`keep=1` 无损折叠完好，`microReviews` 彻底清零；`review` 与 `ship` 之间仅耗 4m04s。 | **80%** | `buildUncoveredCallsiteIndex` 用 `-U8` 上下文行而非变更行判定修改函数，在 `kb-delete` 产生 3 条误报（`getDocumentFormatMeta`）；包内无 `runtimeDepsOid` 说明。 |
| **4. `qa-mutate-ignore` 严格升级（Q1-A）+ Post-Review 守卫 + 早退 + 事件流 + 日志压缩** | `events.jsonl` 精确记录 45 条事件；日志体积压降 99.1%；`check` 8/12 次失败全在本地快检阶段暴露并阻断；`ship` 隔离构建至 `.next-qa-build` 且 0 污染。 | **85%** | **`sealReview` 未拦截同 nonce 二次覆盖**（`events.jsonl` 出现两条 `review_seal` 覆盖前 sha）；`ship` 子集复用未匹配目录级 Vitest 命令（属预期 fail-closed，但可明确口径）。 |
| **5. 物理红线 `≤2,000 LOC` + TS AST 正则 `<50`（Q4-A）** | `qa-vnext2-contract.test.mjs` 实测 5/5 绿灯：核心 **1,905 LOC / 34 TS AST 正则**，严格无环、0 私货、6 模板逐字节同步。 | **90%** | 上线实现较设计方案中的减负原型 `1,627 LOC` 多出 278 行（主要在 `falsify.mjs` 809 行与 `review-once.mjs` 561 行），当前预算仅剩 **95 行**。 |

### 1.4 `retro-evidence.md` 一手事实核验与 7 处勘误

将 `.scratch/knowledge-base-deletion/retro-evidence.md` 作为待证伪线索与原始文件交叉比对后，确认其存在 **7 处直接事实错误或严重归因偏差**：

| # | `retro-evidence.md` 原文断言 | 真实机器事实与出处 | 偏差定性 |
| --- | --- | --- | --- |
| **1** | §1.2(7) & §6.1：称 T3 无法还原推理时间，把 `write` 失败 `127.6s` 归为「工具调用空转」、`grep 87.9s / read 85.4s` 归为「等待原因不可判定」，并用 `127.6 / 2323 = 5.5%` 计算占比。 | 对比 T3 `messages.jsonl`（45 轮）每轮 `outputTokens` 与墙钟相关性达 **$R^2 = 0.9963$**（斜率恒定 `150.7 tok/s`）。`svs` 复盘 §0 已指明宿主在 LLM 开始生成时打 `assistant.timestamp`。`127.6s` 中 **~123s 是模型在生成 65,839 字符思考链与 6,411 字符 `review.json` 载荷**，工具报错本身几乎瞬时完成；`2,323s` 是并发 toolCall 跨度重复累加的伪分母。 | **严重归因错误**（混淆模型思考生成时间与工具执行时间） |
| **2** | §6.2 第 253 行：称「spec 承诺的『该库文档不再出现在检索范围』断言缺失（I1）——**审查完全未提，属真实漏报**」。 | 读取 `review.json:84`（`optionalSuggestions[2]`）原文即写明：「桌面浏览器探针（`browser-kb-delete-a9f77782.log`）…**未覆盖 spec 主链路断言中的『该库文档不再出现在检索范围』；建议补一条检索侧断言**」。且在 T3 #106 首次封存中即已写入！审查子代理**明确发现了 I1**，只是将其定级为 `optionalSuggestion` 而非 `finding`。 | **一手事实错误** |
| **3** | §1.1 表格 & §1.2：称 `_qa/events.jsonl` 「**全文读取（41 行）**」。 | 实际读取 `_qa/events.jsonl` 共有 **45 行**（1 `init` + 2 `init_add` + 26 `cmd` + 12 `check` + 1 `review_prepare` + 2 `review_seal` + 1 `ship`）。 | **计数事实错误** |
| **4** | §7 S6：称「真正的缺口在输出形态：默认输出是人读的文本，要拿结构化结论必须再跑一次 `--json`」。 | 阅读 `tooling/scripts/qa/cli.mjs:102` 实证：`check` 分支**无条件执行 `console.log(JSON.stringify(result, null, 2))`**，默认输出本就是纯 JSON！主会话在 T1 `#496/#498/#500` 连跑 3 次，是因为 `result` 末尾附带 130 行（~15 KB）`relatedFileHashes` 把首部 `passed` 冲出了 `tail -45` 视野。 | **源码误读导致的归因错误** |
| **5** | §2.2(C) & §7 S9：称「`qa check --run` 需 argv 中出现可解析的 `.mjs` token 才计脚本哈希，因此脚本**必须以 `-e "$(cat file)"` 形式传入**」。 | 用真实 `computeCommandScriptSha()` 实测：`ego-browser nodejs -e "$(cat file)"` 展开后不含文件路径，返回的是 **`'none'`（实际绕过了脚本哈希！）**，且将整份 212 行脚本正文写入 `_qa/state.json` 令其膨胀 **+70%**（`21.8 KB → 37.0 KB`）。能被 `computeCommandScriptSha` 正确解析出真实文件哈希 `2973af7f487558df` 的写法是 `sh -c "ego-browser nodejs < path/to/script.mjs"`（`svs` 先例即用此法）。 | **机制误判（反而是现行踩坑写法）** |
| **6** | §4 I2 & §7 S5/S10：认为 `@spec(US-x)` 0 命中是流程漏检，建议在 `qa check` 加扫描强制告警。 | `@spec(US-x)` 锚点已于 **ADR-0081 `5A`（2026-12-09）被正式废除**，`.claude/skills/` 下全量检索为 **0 命中**（`qa-test-planner/SKILL.md:14` 明确写「不再要求注释锚点」）。T1 `#158/#160` 查先例时误抄了旧特性 `.scratch/admin-user-batch-deletion/spec.md:178` 里的过期模板。 | **未检索历史 ADR 导致的伪问题** |
| **7** | §4 I6：将 `GLOSSARY.md` 与 `ADR-0090` 树差异判为「低（不影响结论）」。 | 未追查 T3 转录中 `#31–#43` 整整 8 轮围绕 `d8d474d0` vs `283813a5` 差异进行的排查，真正原因是日志头与 `state.commands` 借用 `codeTreeOid` 键名存储 `runtimeDepsOid` 引发的机器口径混淆。 | **低估真根因** |

---

## 二、审查子代理（T3）法医级拆解：23.5 KB 审查包为何仍耗时 23.3 分钟 / 72 次调用？

`kb-delete` 的 `review-package.md` 已压缩至仅 `23,509 B`（502 行），但 T3 会话（`mvs_583e1630af6645459b9d8940d60b8a95`）却耗时 **1,398.9s（23.3 min）**、经历 **45 轮 assistant 消息**、发起 **72 次工具调用**、上下文从 `20.5K` 爬坡至 **`308.2K tokens`**。直接读取 T3 全部 118 行 JSONL 的法医级解剖揭示了真相。

### 2.1 耗时物理学真相：$R^2 = 0.9963$ 的输出锁定律

对 T3 全部 44 个工具调用轮次的 `outputTokens` 与单轮墙钟耗时 `wallSec` 做线性回归：

$$\text{wallSec} = 2.71 + 0.006635 \times \text{outputTokens}, \quad r = 0.99815, \quad R^2 = 0.9963$$

- **平均输出速度恒定在 `150.7 tok/s`**（截距 `2.71s/turn` 为工具并发执行与网络往返基线）。
- T3 总计输出 **194,601 tokens**（801,405 字符），其中 **`<thinking>` 内部推理占 761,076 字符（`95.0%`）**——是主会话 T1 全程 343 轮思维链总量（`279,566` 字符）的 **2.72 倍**！可见文本仅 `7,147` 字符（0.9%），工具参数 `33,182` 字符（4.1%）。
- 随上下文窗口从 T1–T6 的 `<50K` 膨胀到 T24–T44 的 `136K–308K`，模型单轮 `<thinking>` 从 `~500 字符` 阶跃至 **`30,000–65,839 字符`**（即每多一轮长上下文调用，就会白白烧掉 40–127 秒思维链生成）。

### 2.2 45 轮互斥根因分布（严禁重复计数，总和严格 = 1,398.9s）

| 动因分类 | 轮次编号 | 轮数 / 调用数 | 累计墙钟 | 占 T3 比 | 输出 Tokens | 思考字符数 | 工程本质与可优化性 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **A. 包体裁剪与深度语义审计补读**<br>（生产全貌、5 份测试、Prisma/Storage/ADR 关联上下文） | T7–T9, T17–T23, T26, T28–T29, T33, T36–T37 | 16 / 29 | **624.4s** | **44.6%** | 87,057 | 356,263 | **主要高价值审计区间**：3 个真阳性（F1/F2/F3）全部在此诞生；且纯读 5 份测试文件的 3 轮（T19/T20/T22）仅耗 **13.2s**，大头是深思分析。 |
| **B. 双 OID 命名歧义与 QA 引擎自查**<br>（误疑 `d8d474d0` vs `283813a5` 树漂移，反复查 `core-git`/`review-once`/`cli`） | T4–T5, T10–T16, T27, T31, T34–T35, T40, T43 | 15 / 21 | **292.9s** | **20.9%** | 37,332 | 146,160 | **100% 可消除的流程摩擦**：仅因日志/state 把 `runtimeDepsOid` 标作 `codeTreeOid`，以及探查 QA 内部规则与封存字段，白白消耗 15 轮。 |
| **C. 过度深挖外部库与僵尸规则核查**<br>（深入 `node_modules/@radix-ui+react-popover` 源码、全库搜已废除的 `@spec(US-x)`） | T24–T25, T30, T32 | 4 / 8 | **218.0s** | **15.6%** | 32,264 | 132,355 | **模型审查纪律漂移**（可经 `code-axis.md` 边界指引压缩，但属模型自主行为）。 |
| **D1. 终局综合与 `write` 工具缺失报错**<br>（T38 思考合成完整 `review.json` 后调用不存在的 `write`） | T38 | 1 / 1 | **127.6s** | **9.1%** | 18,540 | 65,839 | T38 中绝大部分时间为合成全部 findings 的正常思考，真正因 `write` 缺失引发的**纯冗余重做成本**落在下一轮 T39。 |
| **D2. `write` 缺失后 bash heredoc 重试** | T39 | 1 / 1 | **40.3s** | **2.9%** | 6,096 | 15,716 | **100% 可消除的宿主工具摩擦**（协议未声明 `write` 缺失时直走 heredoc）。 |
| **E. 二次修改 `optionalSuggestions` 并二次封存**<br>（T44 用 python 改写 1 条可选建议并重跑 `--seal`） | T44 | 1 / 1 | **44.6s** | **3.2%** | 6,234 | 24,918 | **100% 可消除的违规重试**（单轮封存 Lock 生效后自然阻断）。 |
| **F. 首次封存、合规自检与基础读取**<br>（T1–T3/T6/T45 读协议/包/日志、T41–T42 首封与 status 自检） | T1–T3, T6, T41–T42, T45 | 7 / 11 | **51.0s** | **3.6%** | 7,078 | 19,825 | 必要基础开销（协议读取、首次封存、终报输出）。 |
| **合计** | **T1–T45** | **45 / 72** | **1,398.9s** | **100%** | **194,601** | **761,076** | — |

### 2.3 核心归因结论

1. **包体裁剪不是 23.3 分钟的元凶**：审查包省略测试源码与 ADR 正文，虽然触发了 T3 补读测试/ADR（A 类），但**纯文件读取回合只花了十几秒**；测试 diff 本身即使按 `keep=1` 折叠内联也会让 `review-package.md` 从 `23.5 KB` 暴增至 `51.8 KB`（`+120.5%`），反而会更早把上下文推入高思考耗时区。
2. **明确可归咎于工作流/宿主摩擦的时间约为 `377.8s`（约 `6.3 min`，占比 `27.0%`）**：即 `B（292.9s）+ D2（40.3s）+ E（44.6s）`；若计入 T38 本身重新输出 `6.4 KB` JSON 载荷的少量浪费约 ~`50s`，可消除的确定性摩擦共计约 **`~429s`（~7.1 分钟，30.7%）**。
3. **剩余 `~16 分钟`（~69.3%）纯粹由高思考档位模型行为主导**：76.1 万字符 `<thinking>` 在 `150.7 tok/s` 恒定速率下的串行生成时间，加上 45 轮大上下文来回，决定了单靠压缩 QA 引擎的审查包字节数已无法把审查降到 5 分钟以内。

---

## 三、阿姆达尔定律（Amdahl's Law）天花板论证与跨代演进曲线

### 3.1 `knowledge-base-deletion` 端到端全生命周期账本（主会话 T1 精确闭合）

T1 主会话从 `/grill-with-docs` 开始（`15:14:39.703Z`）至 `qa ship` 后压缩边界（`16:43:10.185Z`），日历总跨度精确为 **`5,310.5s`（`88.51 min`）**；另计压缩后 T2 中的「交付后人工复验补证轮」（`16:43:10Z → 16:51:11Z`）为 `480.8s`（`8.01 min`），全特征实测合计 `96.5 min`。以下对主会话 T1 做**两种严格互斥闭合（总和 = `5,310.5s`）**：

#### （1）按开发阶段划分（100% 互斥闭合）

| 阶段 | 转录范围 | 耗时（秒） | 耗时（分） | 占比 | 说明 |
| --- | --- | ---: | ---: | ---: | --- |
| 阶段 1 · 需求对齐 (`/grill-with-docs`) | `#1 → #152` | 834.9s | 13.9m | 15.7% | 含 4 次 `ask_user` 等人答题 379.9s、advisor 咨询及源码探查 |
| 用户回合等待 1 | `#152 → #153` | 44.1s | 0.7m | 0.8% | 用户审阅对齐结果并发起 `/to-spec` |
| 阶段 2 · 规格确立 (`/to-spec`) | `#153 → #262` | 440.7s | 7.3m | 8.3% | 编写 `spec.md` 与 `ADR-0090` |
| 用户回合等待 2 | `#262 → #263` | 184.1s | 3.1m | 3.5% | 用户审阅规格并发起 `/qa-test-planner` |
| 阶段 3B · 接缝规划与基线 (`planner` + `qa init`) | `#263 → #350` | 327.7s | 5.5m | 6.2% | 含 `qa init` ×3（13.6s）与 `qa check` 基线 ×2（16.5s） |
| 用户回合等待 3 | `#350 → #351` | 343.8s | 5.7m | 6.5% | 用户确认规划并发起 `/implement` |
| 阶段 4 · 编码实现与 TDD（7 垂直切片 + 6 次 `check`） | `#351 → #595` | 1,035.1s | 17.3m | 19.5% | 含大量 Vitest 单测（343.3s）、`edit`/python 改写与 6 次 `qa check`（105.2s） |
| 阶段 5 · 浏览器验收（探针调试与执行） | `#595 → #649` | 345.1s | 5.8m | 6.5% | `ego-browser` 调试（175.7s）与 `qa check --run` 登记双端探针（23.7s） |
| 阶段 6 · 审查打包 (`qa review`) 与派发准备 | `#649 → #662` | 54.5s | 0.9m | 1.0% | 含 `qa review`（8.0s）及派发前状态校验 |
| **阶段 6 · 独立审查子代理阻塞等待（T3）** | `#662 → #663` | **1,432.0s** | **23.9m** | **27.0%** | **全流程最大单一热区** |
| 阶段 7 · 修复 + 双向证伪 + 复验 | `#663 → #695` | 207.0s | 3.5m | 3.9% | 修复 F1–F3（142s）+ 3 次 `qa check` 含探针复跑（58.2s） |
| 阶段 7 · `qa ship` 与收尾 | `#695 → #701` | 61.4s | 1.0m | 1.2% | 含 `qa ship`（37.2s，其中 `pnpm build` 27.7s） |
| **主会话 T1 合计** | **`#1 → #701`** | **`5,310.5s`** | **88.5m** | **100.0%** | 校验误差 `0.0s` |

#### （2）按正交资源归属划分（用于精确套用阿姆达尔定律，总和 = `5,310.5s`）

| 正交资源项 | 绝对耗时（秒） | 占 T1 比例 ($p$) | 备注与来源 |
| --- | ---: | ---: | --- |
| **1. 工程实现、TDD、编辑与直跑浏览器**（不含 QA CLI 回合） | 2,412.1s | **45.42%** | 38 次 vitest + 64 次 edit + 15 次 python + 12 次直跑 `ego-browser` + 主模型自身思考生成 |
| **2. 独立审查子代理（T3）阻塞等待** | **1,432.0s** | **26.97%** | 含审查模型 194.6K output tokens 生成、补读源码、排查歧义等（内部含 ~1s `--seal`） |
| **3. 用户决策与指令周转等待** | 951.9s | **17.92%** | 4 次 `ask_user`（379.9s）+ 3 次用户指令周转（572.0s） |
| **4. 外部顾问模型（`advisor` ×6）** | 241.6s | **4.55%** | 对齐与实现节点建议咨询 |
| **5. QA CLI 触发的项目必跑构建/校验/浏览器** | 91.9s | **1.73%** | 并发 `lint/typecheck/affected_tests`（`39.8s`）+ 4 次登记浏览器探针（`24.4s`）+ `ship` 构建 `pnpm build`（`27.7s`）。无论有无 QA 引擎，交付都必须跑这些动作 |
| **6. QA CLI 回合内的 LLM 生成开销** | 34.7s | **0.65%** | 主模型调用 `cli.mjs` 前后思考与输出（`5,226 tokens / 150.7 tok/s`） |
| **7. QA 引擎自身纯计算与 I/O 开销**（含 `init`/`check` 树哈希+AST+变异+状态/`review`/`ship` 调度） | **146.3s** *(狭义四原语 113.3s + 规则探查 33.0s)* | **2.75%** *(加 T3 内封存 1.0s 为 **2.77%**)* | **这才是 QA 引擎架构重构真正能优化的 $p$ 上限！** |
| **主会话 T1 合计** | **5,310.5s** | **100.00%** | — |

### 3.2 阿姆达尔极限计算：架构已触达物理天花板

设想一个极端不可能存在的「零延迟理想引擎（Schema ∞）」，把 QA 引擎全部算法、文件 I/O 与依赖解析开销直接压到 **0 秒**（保留必须执行的项目 `lint/typecheck/vitest/build` 与浏览器验证）：

- **狭义引擎归零**（四原语纯计算与 I/O `114.3s`，占 `p = 2.15%`）：
  $$S_{\max} = \frac{1}{1 - 0.0215} = 1.0220\times \quad \Longrightarrow \quad \text{整需求最多节省 } \mathbf{1.91\text{ 分钟}}$$
- **广义引擎归零**（连同 `cli.mjs --help` 与源码规则探查 `33.0s` 一并归零，合计 `147.3s`，占 `p = 2.77%`）：
  $$S_{\max} = \frac{1}{1 - 0.0277} = 1.0285\times \quad \Longrightarrow \quad \text{整需求最多节省 } \mathbf{2.46\text{ 分钟}}$$
- **甚至连 QA CLI 回合 LLM 生成与项目必跑校验也算作固定底座**：即使把整套 `qa cli.mjs` 全量回合（`273.9s` / `5.16%`）从宇宙中抹除，加速上限也仅 **`1.0544×`**（最多省 `4.57 min`）——前提还是放弃所有自动门禁、构建与类型检查。

> **结论一目了然**：当前 `qa check` 自身 AST + CoW 变异 + 双树缓存仅需 `1.58s–6.61s/次`，`qa review` 打包仅 `7.3s`，`qa ship` 除 `pnpm build` 外仅 `8.9s`。**QA 引擎的运行速度已经从瓶颈变成背景噪音（< 3%）**；任何企图通过「Schema 8 引擎再造」去提速的努力，在数学上注定最多换回不到 2.5 分钟的收益，却要冒着打破现有 80/80 契约绿灯与引入新回归的巨大风险。

### 3.3 跨代演进曲线：边际收益递减的实证轨迹

按需检索 [qa-workflow-evolution-report.md](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/docs/reports/qa-workflow-evolution-report.md) 与 `ADR-0075` / `0077` / `0081` / `0089` 的历史基线数据，拉出 Schema 4 → Schema 7 的真实演化曲线：

| 代际与里程碑 | 核心代码 LOC | 正则数 | 特性目录 / 审查包规模 | 典型审查阶段墙钟 | 核心突破与边际收益判定 |
| --- | ---: | ---: | --- | --- | --- |
| **Schema 4**（v3/v4，`10-28 ~ 12-05`） | `13,123` | `825` | 多轴/多轮文本账本膨胀 | `239.6 min`（`tools-workbench-ia`） | 堆叠文本规则与多轮全量复审，流程成本严重高于代码成本 |
| **Schema 5**（`ADR-0075`，`12-06`） | `3,341`（落地 2,964） | `132`（落地 105） | `3.54 MB` / 51 KB `qa-plan.json` / 109 KB Verify | `134.2 min`（`chat-history-batch-delete`） | **重要历史教训**：只做底层存储 JSON 化但不撤除「逐行台账 + 全量 Verify」坏抽象，未突破范式天花板（未验收即被取代） |
| **Schema 6**（`ADR-0077`，`12-07`） | **`1,580`**（压缩 -52.7%） | **`36`**（-72.7%） | 3 份小 JSON；`134 KB`–`332 KB` 审查包 | `5.22m`（靶 A） / `38.5m`（`feishu`含微复核） / `13.1m`（`svs`） | **范式跃迁拐点（边际收益最大的一代）**：零台账 + 执行期变异证伪 + 单轮审查，审查耗时断崖压降 71%–96% |
| **Schema 6 加固**（`ADR-0081` / `0085`，`12-09 ~ 12-10`） | `1,999 → 2,011`（红灯） | `44` 粗正则 | 同上（`feishu` 日志飙至 `23.6 MB`） | 同上 | 封堵 8 处 fail-open 与 CoW 并行，但热修击穿 `2,000 LOC` 红线 |
| **Schema 7**（`ADR-0089`，`12-10`） | **`1,905`** | **`34`** (TS AST) | `23.5 KB` 单一折叠包 / `208.7 KB` 日志 | `23.9 min`（`kb-delete` 单轮，0 微复核） | **收口成熟态**：补齐双树闭合、结构化 `QA_PROBE` 与日志压缩，并将 QA 引擎纯开销压至 **`2.15%–2.77%` 地板** |

**历史规律佐证**：Schema 6 完成了 90% 以上的范式降本（`134m → 13–38m`），Schema 7 完成了工程防线收敛与体积/日志扫尾（`134 KB → 23.5 KB`、`23.6 MB → 209 KB`、引擎占比降至 `<3%`）。**工作流引擎本身的架构周期已经走完**，唯一待优化的高杠杆环节已脱离引擎本身，转变为「审查子代理模型上下文与思维链管理」。

---

## 四、现存问题全量分诊与「反规则膨胀」过滤

本节对本次一手核查发现的所有问题，以及 `retro-evidence.md` 的 **I1–I9（9 项不一致）** 和 **S1–S10（10 项建议）** 逐一进行四象限裁决，**严守反规则膨胀底线，绝不复用任何历史上已被 ADR 证伪废除的旧方案**。

### 4.1 象限一：P0 / P1 立即止血项（真漏洞、防篡改缺口、高频摩擦、文档漂移）

| 编号 | 来源映射 | 问题描述与事实依据 | 精确止血方案（均在 `/tmp` 原型实测） | 核心 LOC/正则影响 |
| --- | --- | --- | --- | --- |
| **P0-1** | **S3 + I7**<br>（修正收敛） | **封存凭据被静默覆盖（防篡改退化）**：现行 `sealReview()` 不校验 `state.review.sealedAt`，允许同一 nonce 二次写入 `review.json` 并覆盖 `review.source.json`（`_qa/events.jsonl` 出现两条 `review_seal`，违反 `ADR-0048`「拒绝覆盖已有凭据」不变量）。 | **直接禁止二次 `--seal`**（`if (state.review.sealedAt) throw new Error('REVIEW_ALREADY_SEALED：...')`）。**拒绝 S3 的 `--reseal` 提案**——Schema 7 既然单轮封顶且禁二次改写，开一个 `--reseal` 后门反而制造合法改档口子。 | `review-once.mjs` **`+1 LOC`**, `+0` 正则 |
| **P0-2** | **I6 + T3 根因** | **双树 OID 同名异义诱发 15 轮子代理空耗**：`review-package.md` 写 `codeTreeOid: 283813a5`，而 `logs/*.log` 的 `# codeTreeOid:` 与 `state.commands.*.codeTreeOid` 实际存的是 `runtimeDepsOid`（`d8d474d0`），导致 T3 耗费 15 轮 / `292.9s` 排查「漂移假象」。 | ① `review-package.md` 头部显式增列 `- runtimeDepsOid:` 并注明两者的区别；② `falsify.mjs` 日志头明确标注 `# runtimeDepsOid:`（并在 `state.commands` 同步保留清晰说明或日志注释）。 | `review-once.mjs` `+2 LOC`, `falsify.mjs` `+1 LOC`, `+0` 正则 |
| **P1-1** | **一手新发现** | **AST 未覆盖调用点索引 100% 假阳性**：`review-once.mjs:81` `buildUncoveredCallsiteIndex` 用含 `-U8` 未变上下文的 `diffCoveredLines` 判定「被修改函数」，导致 `knowledge-workspace.tsx:256/1062/1213` 完全未变的 `getDocumentFormatMeta` 被当作修改函数注入审查包（3/3 误报）。 | 区分 `changedLines`（仅 `+` 新增/修改行，用来识别被修改函数）与 `diffCoveredLines`（含 `-U8` 上下文，用来排除 diff 内已可见的调用点）。实测 `kb-delete` 误报 `3 → 0`，`feishu` 噪声减半 `18 → 9` 且 100% 保留 `F1` 关键调用点。 | `review-once.mjs` **`+7 LOC`**, `+0` 正则 |
| **P1-2** | **S6（纠偏后）** | **`qa check` 默认 stdout 尾部被 130 行指纹刷屏**：`cli.mjs:102` 默认输出全量 `state.lastCheck` JSON，尾部 130 行 `relatedFileHashes`（15.1 KB）把首部的 `passed`/`astFindings`/`mutationSummary` 挤出常规 `tail` 视野，诱发主代理同一棵树连跑 3 次 `check`。 | 仅在 `cli.mjs check` stdout 输出前剥离 `relatedFileHashes` 并替换为 `relatedFileCount`（磁盘 `_qa/state.json` 保留完整哈希表供 `qa ship` 验漂移），使 stdout 从 `17.6 KB / 205 行` 缩减至 **`2.5 KB / 75 行`（-85.9%）**。 | `cli.mjs` **`+2 LOC`**, `+0` 正则 |
| **P1-3** | **S2（协议兜底）+ S9（纠偏）+ I2 根源** | **三处零代码/纯文档漂移**：① 协议未写 `write` 缺失时的 bash heredoc 降级指引（导致 T38 试错后 T39 重写耗 `40.3s`）；② `ego-browser nodejs -e "$(cat file)"` 令 `computeCommandScriptSha` 返回 `'none'` 并把整段脚本写进 `state.json` 膨胀 41%；③ `qa-test-planner` 未警示禁抄旧特性 `@spec(US-x)` 僵尸条款。 | ① `code-review/references/qa-protocol.md` 写明「若当前环境无 `write` 工具，直接使用 `cat > ... << 'EOF'` 写出后一次 `--seal`」；② `docs/agents/qa-workflow.md`（及模板）阶段 5 给出正确标准命令 `sh -c "ego-browser nodejs < .scratch/<feature>/scripts/<probe>.mjs"`；③ `qa-test-planner/SKILL.md` 补一句「严禁从旧特性 `spec.md` 沿用已废除的 `@spec(US-x)` 锚点条款」。 | **核心 4 模块 `0 LOC`**（零预算消耗） |

### 4.2 象限二：明确拒绝的规则膨胀与历史倒车项（附拒绝依据）

| 来源编号 | 原建议核心内容 | 裁决 | 拒绝依据与历史 ADR 防倒车溯源 |
| --- | --- | --- | --- |
| **S1** | 在 `qa-rules.mjs` 增加「含 `prisma.*.delete` 的路由内所有客户端工厂调用必须在 `try/catch` 中」的特定 AST 规则。 | **坚决拒绝** | 1. **直接违背 `ADR-0089` 分歧轴 6**：Schema 7 刚明确「停止为业务语义堆叠脆弱单点 AST 规则」；<br>2. **典型事后单点过拟合**：只防住了本次 `prisma.delete + createStorageProvider()` 这一个具体组合，对 F3（异步序列号竞态）或下一次 `redis`/`fetch` 降级毫无用处，且任何封装成 helper 的工厂调用就能绕过；<br>3. 缺失型业务语义漏洞应由分层防线中的**单轮独立审查**（而非规则膨胀）承接——事实上独立审查已 100% 抓出 F1 并验证修复。 |
| **S5 / S10 / I2** | `qa check` 从 `spec.md` 抽取 `@spec(US-x)` 与 `VisualTarget` 关键字在测试源码中计数，0 命中报 WARN；并以此为「零台账例外」。 | **坚决拒绝** | **典型历史倒车！** ① `@spec(US-x)` 锚点已由 **`ADR-0081 5A`（12-09）正式废除**（原全仓命中率为 0，纯属注释仪式感）；② `ADR-0077`（12-07）也已废除基于文本关键字的 `coverage.units` 对账台账，证明关键字计数既无语义保障又制造大量误报摩擦。把僵尸条款写回机器门禁是直接开倒车。 |
| **S8** | 让 `qa init` 解析 `spec.md` 的「测试接缝表」自动推导作用域。 | **坚决拒绝** | 违背 `ADR-0077`「`spec.md` 保持人类手写散文，核心机器不解析人类 Markdown 表格格式」的原则；且整个特征全周期 `qa init --add` 仅花了 **8.9s（2 次）**，为了省 8.9 秒让核心引擎耦合 Markdown 表格解析得不偿失。 |
| **S7** | `qa ship` 对未纳入交付命令的全量套件自动 `git stash` 重跑基线并写入 `report.md`。 | **坚决拒绝** | ① **高危越权**：`qa ship` 绝不允许替用户对工作树执行 `git stash` / `checkout` 等写操作（在 3D 并发或未暂存多任务场景极易损坏并发工作树）；② **违背 `ADR-0081 5A`**：已禁止在流程中维护存量红灯白名单；正确的解法是独立清理那 2 个存量测试红灯（见 D3），而非在 `ship` 里塞复杂的 stash 对照机器。 |
| **隐含提议（测试 diff 进包）** | 是否因 T3 补读测试源码耗时，把测试 diff 也折叠放进 `review-package.md`？ | **实测拒绝** | **原型 P2-B 实测否决**：`kb-delete` 测试 `fold(k=1)` 会将审查包从 `23.5 KB` 暴增到 **`51.8 KB`（+120.5%）**，而 T3 纯读测试轮次仅花了 **`13.2s`**。包体翻倍抬高大上下文区思考开销的代价远高于省掉的 13s 读盘时间。 |
| **I4 / I5 / I8 / I9** | 无独立对账表（I4）、`reusedFromCheck` 未写进 `spec.md`（I5）、压缩摘要误记路径（I8）、spec 未记 `QA_PROBE` 条数（I9）。 | **接受现状，不加规则** | I4 是 Schema 7 有意收益而非缺陷；I5 在 `ship-receipt.json` 和 `report.md` 均已显式标注「复用 check 结论」，无需污染 `spec.md`；I8 属单次对话压缩笔误；I9 不应迫使人类在写 `spec.md` 时预估探针精确条数（防止倒退回 Schema 4 `qa-plan` 逐条冻结僵化）。 |

### 4.3 象限三：宿主与工具链外部坑（不塞入 QA 核心引擎）

| 来源编号 | 外部环境现象 | 归属与处置边界 |
| --- | --- | --- |
| **S2（权限侧）** | MiniMax Code 派发的 verifier 子代理环境下缺少 `write` 工具（T3 `#105` 调用报 `Tool write not found`）。 | 属**宿主运行环境子代理权限配置**，不属于 QA 脚本职责；QA 侧仅在 `qa-protocol.md` 注明 bash heredoc 兜底，不为此改造 `cli.mjs`。 |
| **S4（390px 触控）+ I3** | `ego-browser` 390px 仿真视口下 CDP Input 坐标按 `0.9` 缩放打偏（`200,240 → 180,216`），且 `Browser.setWindowBounds` 静默无效；`assertTouchTargets44` 实为 `page.evaluate` 测量（I3）。 | 属 **`ego-browser` 外部客户端缺陷**。`qa-browser-helper.mjs:15`（及 `qa-workflow-guide.md:39`）**已明文规定**「精确 390px 且含真实点击时优先原生 Playwright；仅复用桌面登录态时使用 `ego-browser`」。无需在核心引擎或 `probeContract` 中强行塞入 `pointermove` 缩放探测黑魔法；阶段 5 如遇 390px 真实点击直接切 Playwright 或用无副作用真实点击即可，并在 `spec` 纠正 `assertTouchTargets44` 机制描述（I3）。 |
| **T1 工具噪声** | 宿主会话目录 `reports/tool-outputs/` 缺失无法回溯截断输出；`edit` 失败后改用 `python3` heredoc 15 次；模型在 T3 输出 76.1 万字符思考链（占输出 95%）。 | 均属**宿主 CLI/模型本身特性**，不归 QA 工作流管辖；其中模型思考链占比是后续专项优化审查子代理的主要对象（见 D1）。 |
| **仓库存量债务** | 根仓全量 Web 套件存在 2 个与本特性无关的存量红灯（`hydration-recovery.test.ts`、`structural-constraints.test.ts`）。 | 属**业务代码库存量测试债务**，应单独开小修清零（见 D3），不能用 QA 工作流复杂度去兜底。 |

### 4.4 象限四：技术机理固有边界（透明承认，分层兜底）

1. **AST 变异门禁对「缺失型缺陷」的固有盲区（F1 缺失 `try/catch`、F3 缺失 `requestId` 守卫）**：
   - 任何源码级算子变异（Mutation Testing）按第一性原理只能对**已存在的语法节点**做算子替换（`===` → `!==`、`>` → `>=`、`true` → `false`），无法凭空变异出「不存在的 `try/catch` 或并发序号检查」（本次 `use-knowledge-lifecycle.ts:226` 甚至需刻意写 `=== true` 以获得变异算子）。
   - **架构立场**：承认变异门禁的边界就是「锁定已有分支逻辑不假绿」，而把「缺失边界条件 / 竞态遗漏 / 异常处理缺口」完整交由**单轮独立审查**兜底。本次 F1（1 blocking）+ F2（1 high-risk）+ F3（1 high-risk）全部被独立审查 3/3 精确命中并在修复后经 22/22 变异击杀锁定，恰恰证明「自动化变异 + 独立审查」的双层正交设计工作完全正常，无需互相越界。
2. **`qa ship` 对目录级 Vitest 命令的保守复用边界**：
   - 本次 `kb-delete` 的 `deliveries` 仅复用了 `typecheck` 与 `lint`（`2/6 = 33.3%`），前 3 条目录级 Vitest 命令（如 `vitest run src/app/api/knowledge-bases`）仍实跑了 `2.0s–2.6s`。原因在于 `review-once.mjs:374` 只校验文件级子集，而 `affected_tests` 只列具体文件而不保证覆盖整个目录树下的全部无关测试——保持保守不复用总耗时仅多 `~2.6s`（并发），却守住了 100% 不漏跑的 fail-closed 底线。

---

## 五、`/tmp` 原型实测对照与可执行止血收口方案

所有技术向止血修法均已在 `/tmp/qa-schema7-postmortem-proto/run-all-prototypes.mjs` 针对真实三特性仓库树与隔离沙箱实跑验证，全部基于实测数据做出唯一裁决：

### 5.1 五项隔离原型实测对比表

| 实验编号 | 测试靶点 | 现行实现实测 | 原型方案实测 | 唯一裁决 |
| --- | --- | --- | --- | --- |
| **P1** | `sealReview` 重复封存漏洞<br>（`/tmp/seal-sandbox`） | 允许用同一 nonce 篡改 `review.json` 后覆盖 `review.source.json`（`f64e1bf093b3 → c6c454890072`），`events.jsonl` 写入 2 条 `review_seal`。 | 在入口检查 `state.review?.sealedAt`，二次封存立即抛出 `REVIEW_ALREADY_SEALED` 阻断，原凭据 `reviewSha256` 100% 不可变。 | **采纳单次封存硬锁**（`+1 LOC`，拒绝 `--reseal`）。 |
| **P2-A** | `buildUncoveredCallsiteIndex`<br>（`kb-delete` & `feishu` 真实树） | `kb-delete` 报 3 条假阳性（`1,806 B`）；`feishu` 报 18 条（`9,413 B`）。 | 仅用纯 `+` 变更行判定修改函数、保留 `-U8` 过滤已可见调用点：`kb-delete` 降至 **`0 条（0 B，-100%）`**；`feishu` 降至 **`9 条（4,795 B，-49%）`** 且 100% 保留 F1 关键调用点 `executeDecisionStep`。 | **采纳分离变更行集**（`+7 LOC`）。 |
| **P2-B** | 内联折叠测试 diff 消融<br>（三特性真实树） | 仅列测试文件摘要清单（`23,509 B`）。 | 将测试 diff 按 `foldDiffContextLossless(k=1)` 纳入审查包：`kb-delete` 增加 **`+28,323 B`（体积暴增 `+120.5%`）**、`feishu` `+24,332 B`（+28.3%）、`svs` `+12,156 B`（+6.7%）。 | **拒绝内联测试 diff**（维持按需读盘）。 |
| **P2-C** | 双 OID 头部消歧<br>（`kb-delete` 包头 & 日志头） | 包头只写 `codeTreeOid`；日志与 `state` 把 `runtimeDepsOid` 写成 `codeTreeOid`（误导 T3 查 15 轮）。 | 包头增加 1 行 `- runtimeDepsOid:` 说明（仅 **`+142 B`**），日志头改为 `# runtimeDepsOid:`（并保留关联语义）。 | **采纳双字段显式消歧**（`+3 LOC`）。 |
| **P3** | `cli.mjs check` stdout 瘦身<br>（`kb-delete/_qa/state.json`） | stdout 输出完整 `lastCheck`：**`17,617 B / 205 行`**，末尾 130 行指纹把状态冲出 `tail`。 | stdout 剥离 `relatedFileHashes` 替换为 `relatedFileCount`（磁盘 `_qa/state.json` 不变）：降至 **`2,476 B / 75 行`（字节 `-85.9%`、行数 `-63.4%`）**。 | **采纳 stdout 瘦身**（`+2 LOC`）。 |
| **P4** | `ego-browser` 传参与哈希<br>（`tc-kb-delete.mjs`） | `-e "$(cat file)"` 令 `computeCommandScriptSha` 返回 **`'none'`**，`_qa/state.json` 膨胀至 **`37,045 B`**。 | `sh -c "ego-browser nodejs < file"` 返回真实文件哈希 **`2973af7f487558df`**，`_qa/state.json` 缩减至 **`21,808 B`（`-41.1%`）**。 | **采纳 `< file` 文档规范对齐**（`0 LOC`）。 |

### 5.2 止血方案精确改动清单与预算净影响

| 目标文件 | 精确修改函数/段落 | 改动说明 | LOC 净变化 | TS AST 正则变化 |
| --- | --- | --- | ---: | ---: |
| `tooling/scripts/qa/cli.mjs` | `check` 命令 `console.log` 输出前（`L102` 附近） | 浅拷贝 `result` 删除 `relatedFileHashes` 并置 `relatedFileCount: Object.keys(result.relatedFileHashes ?? {}).length`（磁盘 `_qa/state.json` 仍存完整哈希） | `143 → 145` (**`+2`**) | `0 → 0` |
| `tooling/scripts/qa/review-once.mjs` | ① `sealReview` 入口（`L250`）<br>② `parseChangedOnlyLineMap` / `buildUncoveredCallsiteIndex`（`L25-107`, `L206-211`）<br>③ `prepareReview` 包头（`L224`） | ① 增加 `if (state.review.sealedAt) throw new Error('REVIEW_ALREADY_SEALED：...')`；<br>② 拆出纯 `+` 行 `changedMap` 仅用于判定 `modifiedFuncs`，保留 `-U8` `diffCoveredMap` 排除可见调用点；<br>③ 包头补 `- runtimeDepsOid: ...` 显式区分双树指纹 | `561 → 571` (**`+10`**) | `8 → 8` |
| `tooling/scripts/qa/falsify.mjs` | `runCommandCached` 日志头生成（`L748`） | `# codeTreeOid:` 更名为 `# runtimeDepsOid:`（并在 `state.commands` 保持向后兼容字段名或文档说明，避免破坏旧单测） | `809 → 810` (**`+1`**) | `21 → 21` |
| `tooling/scripts/qa/core-git.mjs` | 无改动 | — | `392 → 392` (`0`) | `5 → 5` |
| **核心 4 模块合计** | — | **远低于 2,000 LOC 红线与 50 正则预算** | **`1,905 → 1,918`**<br>（净增 `+13`，余量 **`82`**） | **`34 → 34`**<br>（净增 `0`，余量 **`16`**） |
| 镜像与文档（0 核心 LOC 消耗） | 1. `.claude/skills/setup-qa-workflow/templates/scripts/qa/*.mjs`（含文档模板）<br>2. `.claude/skills/code-review/references/qa-protocol.md`<br>3. `.claude/skills/qa-test-planner/SKILL.md`<br>4. `docs/agents/qa-workflow.md`<br>5. `tooling/scripts/__tests__/qa-vnext3-union.test.mjs` | ① 同步 6 脚本镜像过 `Contract-5`；<br>② `qa-protocol.md` 注明无 `write` 时直用 heredoc 写出并说明双 OID 口径；<br>③ `qa-test-planner` 禁抄旧特性 `@spec(US-x)`；<br>④ `qa-workflow.md` 阶段 5 给出 `sh -c "ego-browser nodejs < file"`；<br>⑤ 新增 4 条可证伪单测锁定 P0-1/P0-2/P1-1/P1-2 | 0（不计入核心 4 模块） | 0 |

### 5.3 可自动化验收标准

止血方案实施时需单独新建纯净工具提交（不与业务代码混改，遵守 `ENGINE_FEATURE_MIXED_COMMIT` 规则），并由以下唯一命令全量验收：

```bash
pnpm qa:test
# 等价执行：node --test tooling/scripts/__tests__/qa-*.test.mjs tooling/scripts/__tests__/eval-blind-vnext2.test.mjs
```

验收通过条件：
1. `vNext2-Contract-1` 至 `Contract-5` 全部通过（核心 LOC `<= 2,000`、TS AST 正则 `< 50`、6 模板脚本逐字节一致、0 旧符号残留）；
2. `qa-vnext3-union.test.mjs` 新增 4 条反例回归全绿（二次 `sealReview` 抛 `REVIEW_ALREADY_SEALED`、`buildUncoveredCallsiteIndex` 对 `-U8` 上下文函数返回 0 切片、`review-package` 含 `runtimeDepsOid` 行、`cli check` stdout 不含 `relatedFileHashes` 明细且磁盘 `state.json` 完整保留）。

---

## 六、仅留给决策者拍板的 3 项偏好取舍

所有技术路径均已通过原型实测收敛，仅以下 **3 项涉及质量/耗时偏好与外部投入边界** 的取舍交由你最终拍板（推荐组合：**`D1-B（先低成本止血+协议瘦身，暂不开 Schema 8） + D2-A + D3-A`**）：

### D1：独立审查子代理「耗时（23m / 27% 占比）vs 质量（3/3 真阳性）」战略投入取舍

| 选项 | 具体做法 | 实测代价与收益（基于 T3 与 T1 数据） |
| --- | --- | --- |
| **D1-A · 维持重思考配置，仅吃止血红利** | 保留现有审查子代理模型/思考档位不变，仅落地本文 4 项止血（消双 OID 歧义 + 协议补 heredoc + 禁重复封存）。 | **收益**：直接砍掉 T3 约 **~378–429s（6–7 分钟，-30%）** 纯摩擦，保持 3/3 真阳性（F1–F3）高质量。<br>**代价**：剩余 **~16–17 分钟** 仍需等待大模型生成长 `<thinking>` 链，整体端到端时间降幅约 `7%–8%`。 |
| **D1-B · 冻结 Schema 7 架构，把下一阶段精力立项专项优化审查子代理** *(推荐)* | 不改 QA 引擎，专门针对独立审查子代理做外部工程优化：① 宿主层为 `verifier` 补齐原生 `write` 工具或规范免重做；② 调整审查子代理模型档位/思考预算对比（如 `pro`/`medium` 思考盲测对照），并在 `code-axis.md` 增加反外部库源码深挖约束（防 `node_modules/@radix-ui` 级 218s 漂移）。 | **收益**：瞄准占端到端 `27.0%` 的头号瓶颈，有望将审查耗时从 `23.9 min` 压降至 **`5–10 min`**（参照 `svs` 11m / 靶 A 5.2m），整需求端到端再提速 **`15%–20%`**——效益是重做 QA 引擎上限的 **6–8 倍**。<br>**代价**：需做一次盲测评估中/高思考档位是否会让 F1/F3 级别深层逻辑缺陷召回率下降。 |

### D2：`spec.md` 核心主链路断言缺失（I1）在审查中的定级红线

| 选项 | 具体做法 | 实测代价与收益 |
| --- | --- | --- |
| **D2-A · 收紧 `code-axis.md` 一句话定级指引** *(推荐)* | 在 `.claude/skills/code-review/references/code-axis.md` 维度 1 增加 1 句：「`spec.md` 主链路断言（VisualTarget）在 `evidenceLogs` 中无对应校验且未在 Out of Scope 登记豁免时，默认按 `high-risk`（`browser-probe`）进 `findings[]` 而非 `optionalSuggestions`。」 | **收益**：`0 LOC` 成本堵住「`spec` 承诺与探针断言脱节（I1）」在 `ship` 时被静默放行的漏洞。<br>**代价**：若后续特征确实故意删减主链路断言，必须诚实在 `spec.md` 的 Out of Scope 登记理由，否则会在阶段 7 被退回补跑探针（~1–2 分钟）。 |
| **D2-B · 维持现有审查者自由裁量** | 不加规则，允许审查子代理视上下文决定写进 `optionalSuggestions` 还是 `findings`。 | **收益**：减少对弱关联断言的严格阻断摩擦。<br>**代价**：类似 I1「承诺检索范围退出但未实测」的缺口仍可能仅以不阻塞交付的建议形式溜走。 |

### D3：仓库 2 个无关存量红灯测试与 `DESIGN.md §8.4` 弹窗例外是否顺手清零

| 选项 | 具体做法 | 实测代价与收益 |
| --- | --- | --- |
| **D3-A · 开独立小修直接清零存量债** *(推荐)* | ① 单独修复 `src/stores/hydration-recovery.test.ts` 与 `src/stores/structural-constraints.test.ts` 两个存量红灯，使全仓 `pnpm --filter @repo/web test` 恢复绿灯；② 把 `DESIGN.md §8.4` 确认删除类轻弹窗允许桌面/移动统一居中 Dialog 的例外回写文档（或按 `DESIGN.md` 改组件）。 | **收益**：彻底消除每个后续特性都在 `## 交付命令` 绕开全量测试与人工 `git stash` 对照（S7）的隐患，且不污染 QA 引擎代码。<br>**代价**：需投入 1 个独立快车道小修（约 15–30 分钟），并处理 `kb-delete` 对话分支 `DESIGN.md` 对齐。 |
| **D3-B · 维持现状（交付命令继续过滤目录，暂不处理存量红灯）** | 保持 `spec.md` 定向 `vitest run <path>` 过滤写法，保留 2 个全仓红灯与 `DESIGN.md` 建议在台账外。 | **收益**：当前 0 投入。<br>**代价**：后续每次交付仍无法在 `## 交付命令` 直接写全量 `pnpm --filter @repo/web test`。 |

---

# 附录 A · 独立对抗审查复核结果（对抗审查者回填）

> **附录性质说明**：本附录由独立对抗审查者对本文正文（§一–§六）做**一手复核与压力测试**后回填，**不修改正文任何结论**。审查者把本文正文当作「待证伪的答辩书」，直接回到一手原始材料独立核验：T1/T3 宿主转录快照、三特性 `_qa/{state.json,events.jsonl,review-package.md,mutation-cache.json,logs/*}`、`review.json` / `review.source.json` / `ship-receipt*.json` / `spec.md` / `retro-evidence.md`、Git 提交 `1f9c8608` 与 `2ebd172a`、`docs/adr/0089`、`docs/adr/0048`、`docs/adr/0081`、以及现行引擎源码 `tooling/scripts/qa/{cli,core-git,falsify,review-once}.mjs` 与 `tooling/scripts/__tests__/qa-*.test.mjs`。所有技术分歧均在 `/tmp` 隔离环境写最小原型实测裁决。
>
> **审查环境**：macOS 27.2.1 / Node v24.16.0；主仓工作树**零改动**（`git status --porcelain` 仅显示本文与另一份报告为 `??` 未跟踪，`git diff` 为空）；全部原型位于 `/tmp/qa-audit-proto/`。

## A.0 总裁决

| 审查对象 | 判定 | 核心理由 |
| --- | --- | --- |
| **冻结 Schema 7 架构（不立项 Schema 8）** | **AGREE** | 阿姆达尔结论在**所有**合理分母下均成立：剔除 951.9s 人类等待后的「纯代理活跃时间」口径 p=2.62%–3.38%；「编码后验证期墙钟」口径 p=5.44%–7.01%；实测 `cli.mjs` 全量墙钟 264.6s 口径 p=6.07%–12.60%。加速上限 1.03×–1.14×。T3 独占 27.0% 的头号瓶颈判断成立 |
| **本文 §5.2 的 `+13 LOC` 止血方案** | **AGREE WITH REVISIONS** | P0-1 与 P1-2 实测通过、可直接采纳；**P0-2 按原方案实施会打破 `qa-worktree.mjs`**；**P1-1 按原方案（仅用 `+` 行）会漏检纯删除改动**。两处必须改法，净预算需 `+6 LOC`（另建议新增 P1-4） |

**冻结裁决方向正确，但正文两处归因口径被证伪**，且这两处正是 D1-B 收益估算的依据（见 A.2 的 B4/B5）。

## A.1 事实与论证偏差表

### A.1.1 经一手复核**成立**的宣称（无需改动）

以下宣称全部逐条复算**吻合**，正文结论可信：

| 宣称 | 复核证据（命令 / 路径） |
| --- | --- |
| 审查包体积 `23,509 B`；日志 30 份 / 208,690 B（feishu 108 份 / 23,603,162 B；svs 18 份 / 99,655 B） | `wc -c .scratch/*/\_qa/review-package.md`；`find .scratch/*/_qa/logs -type f -exec cat {} + \| wc -c` 逐字节吻合 |
| `_qa/events.jsonl` **45 行**（含 2 条 `review_seal`）；`ship-receipt.json` `sequence:1` READY；feishu 3 份回执含 1 份 BLOCKED | `node` 解析 `events.jsonl` 与三份回执全部吻合 |
| T3 = **45 轮 / 72 次调用 / 761,076 思考字符 / 7,147 可见文本 / 1,398.9s** | 读 `…/16-15-07-952-…/messages.jsonl` 逐轮重算，**精确吻合**（思考占比 99.1% 按「思考/(思考+可见文本)」计，正文 95.0% 按「思考/含工具参数总输出」计，两者口径不同、均自洽） |
| T1 = **5,310.5s**，340 次工具调用合计 **4,728.5s**，用户等待 44.1/184.1/343.8s | 快照 `snapshots/g000000000000--ctx_6ab5bf63-….jsonl` **701 行**，`span_s 5310.5`；审查者独立重建的逐工具耗时表与正文**逐行吻合**（bash 1735.2s / task 1432.0s / edit 490.1s / ask_user 379.9s / advisor 241.6s / read 204.5s / write 116.2s / todowrite 70.1s / skill 50.4s / grep 8.5s） |
| §1.4 的 **7 处 retro-evidence 勘误全部正确** | 逐条核对：events 41→45 行 ✓；I1 **确在首次封存中已写入**（T3 #106 的原始 heredoc 已含「桌面浏览器探针补一条『被删库的文档不再进入检索范围』的断言」）✓；`cli.mjs:102` 默认即纯 JSON、`--json` 标志在 check 分支**从未被读取** ✓；`@spec(US-x)` 已被 `ADR-0081 5A`（12-09）废除且 `.claude/skills/` 下检索 **0 命中** ✓ |
| 核心 4 模块 **1,905 LOC / 34 TS AST 正则** | `wc -l tooling/scripts/qa/*.mjs` 精确；`node --test tooling/scripts/__tests__/qa-vnext2-contract.test.mjs` → **5/5 绿** |
| P1-2 stdout 瘦身 `17,617 B/205 行 → 2,476 B/75 行`（-85.9%/-63.4%） | 审查者独立重算，**逐字节吻合**；且实测所有测试消费的是 `runCheck()` **返回值**而非 stdout（`qa-vnext2-review-ship.test.mjs:463`、`qa-vnext3-union.test.mjs:286`），**无契约破坏** |
| P0-1 沙箱复现篡改覆盖（`f64e1bf093b3 → c6c454890072`，2 条 `review_seal`） | 隔离复跑本文自带原型 `run-all-prototypes.mjs`，`p1` 段输出**完全一致** |
| P4 脚本哈希：`-e "$(cat file)"` → `'none'`，`sh -c "… < file"` → `2973af7f487558df` | 原型复跑一致；`falsify.mjs:584-610` 源码证实「只对 argv 中的脚本 token 取哈希」 |
| 变异门禁 **17 唯一键 / 累计 78 杀 17 逃 / 终轮 20 杀 0 逃**；`relatedFileHashes` 闭合 68 个 | 审查者从 `mutation-cache.json` 逐条汇总**精确吻合**（total=95 killed=78 survived=17）；**唯 `relatedFileHashes` 计数不符，见 B2** |

### A.1.2 经一手复核**发现偏差**的宣称

| # | 正文位置与宣称 | 一手实测 | 性质 |
| --- | --- | --- | --- |
| **B1** | 执行摘要（正文第 18 行）：对比 `svs` 的 `332,180 B`（`22.77 KB/百行`）压降 **79.9%** | `1 − 6.9348 / 22.7680` = **69.5%**。正文 §1.2 表（同口径）写 **79.1%**，二者自相矛盾；79.1% 实为 feishu-405 口径（`1 − 6.9348/33.1965`）。**79.9% 无任何分母可得** | 口径错误；正文自身不一致 |
| **B2** | §1.3 第 1 行（正文第 73 行）：`relatedFileHashes` 成功闭合 **68 个** | 实测 **129 个**：`apps/web/src` 58 + `packages/shared` 35 + `packages/db` 17 + `apps/worker/src` 6 + `packages/queue` 3 + `packages/text` 3 + `packages/storage` 2 + `packages/logger`/`providers` 各 1 + `tooling/scripts` 3 | 事实错误（低估 61 个） |
| **B3** | §1.2「命令缓存命中率」行（正文第 59 行）：基础槽 **12/34 = 35.3%**（含浏览器 **12/38 = 31.6%**） | 分母把 **12 个 `check` 事件**（一次 `qa check` 整轮运行）当作缓存槽计入，而缓存槽的唯一单位是 `cmd` 事件（`falsify.mjs:735-738` 命中即 return，**不写事件**）。按 `cmd` 事件对齐重算：12 次 check × 3 个 check 类槽 = **36 槽**，实跑 22 次 → **命中 16/36 = 44.4%**（check 类）/ **16/60 = 26.7%**（含浏览器） | 类别错误，两处口径均错 |
| **B4** | §2.2 表 B 类（正文第 114 行）：**15 轮 / 292.9s / 20.9%** 归因于「双 OID **同名异义**」 | 读 T3 原始思考链：**T10–T16 共 7 轮**在排查 `d8d474d0` vs `283813a5`，T16 已**正确判定**「两个树按设计就是不同的」（原文 thinking：“the two trees are different scopes… They're different by design, not a mismatch”）。真正根因是 `283813a5` 是 **scoped tree**（`git ls-tree` 实测仅含 `GLOSSARY.md`/`apps`/`docs`），而日志头存的是 **runtimeDepsOid**——**是两棵不同的树，不是同名异义的同一棵树**。且 B 类清单中的 T40（`BLOCKED_SCHEMA5_KEYS` 校验）与 T43（blob 级 SAME/DIFF 核查）**与 OID 命名无关** | 归因偏差：根因应为「审查包头未声明树作用域」，而非「同名异义」 |
| **B5** | §2.3 结论 1（正文第 124 行）：「纯文件读取回合只花了十几秒」，故「**包体裁剪不是 23.3 分钟的元凶**」 | 按**墙钟**口径：6 个含测试读取的轮次（T20/T21/T22/T28/T30/T34）合计 **243.9s = T3 的 17.4%**，触发思考 **141,986 字符 = 全部思考的 18.7%**。分桶实证：累计上下文 0–50K 时平均思考 **185** 字符，50–150K 时 **5,636**，150–300K 时 **22,533**（r=0.527） | **口径错误，且掩盖了二阶退化链路**（见 A.3.5） |
| **B6** | §3.1 阶段 4 行（正文第 146 行）：含「大量 Vitest 单测（**343.3s**）」 | 全窗口 38 次 / 343.3s 正确，但阶段 4（`#351 → #595`）内仅 **24 次 / 209.4s**，其余 **14 次 / 134.0s** 散落于 `#134–#314` 与 `#675–#685` | 归属标注不精确（总量口径正确） |
| **B7** | §3.1 阶段 3B 行（正文第 144 行）：含 `qa init` ×3（**13.6s**） | 实测 **4 次**（1 `init` + 2 `init_add` + 1 额外 `init`）合计 **20.5s** | 计数与耗时偏差 |
| **B8** | §5.1 表格 P1 行（正文第 247 行）：沙箱路径 `/tmp/seal-sandbox` | 该路径**不存在**；实际为 `/tmp/qa-schema7-postmortem-proto/seal-sandbox` | 路径引用错误 |
| **B9** | §2 开头（正文第 97 行）：审查包「**502 行**」 | 实测 **501 行** | 轻微 |

### A.1.3 `UNVERIFIED` 宣称（当前环境无法独立核验）

| 宣称 | 状态与原因 |
| --- | --- |
| feishu 首轮 **13m48s / 17 次调用**；svs 首轮 **11m05s / 19 次调用**（§1.2、§3.3） | **UNVERIFIED**。按时间窗检索宿主转录，命中的是**父会话**（窗口内 48 轮 / 46 次调用），未能干净隔离出对应子代理会话；仅有 feishu/svs 各自 `retro-evidence.md` 的**二手**佐证。这些数字只支撑「Schema 7 单轮 23.9m > Schema 6 首轮」的**定性**对比，**不支撑**正文任何精确倍数推论 |
| feishu 微复核 **24m43s / 59 次调用**、首轮 **13m48s**（§1.2、§3.3） | **UNVERIFIED**（同上，仅二手佐证） |
| 「T3 内封存 1.0s」（§3.1 表第 7 行备注） | **UNVERIFIED**（量级成立——T3 的 `--seal` 出现在 T41——但非精确值） |
| 「广义 147.3s」中 T3 侧贡献 | **UNVERIFIED**（同上） |

### A.1.4 审查召回率抽检：独立审查与变异门禁**共同漏掉**的真实缺陷

审查者独立复核 `1f9c8608` 的生产与测试代码，**确认 5 项真实缺陷同时逃过独立审查（`review.json`）与变异门禁**。这 5 项**不在**正文任何一处，独立构成对正文「双层正交设计工作完全正常」判断的补充证据。

| # | 位置 | 缺陷 | 为何双双漏掉 |
| --- | --- | --- | --- |
| **R1** | `apps/web/src/app/api/knowledge-bases/[id]/route.ts:245` → `:262` | 存储回收成功但 `prisma.knowledgeBase.delete` 失败 → 统一 catch 返回 500「删除知识库失败，请稍后重试」，但**原件已被物理删除**、库行与文档行仍在。回收与删行**无事务、无补偿**（`grep '\$transaction'` 全文件 0 命中） | 变异算子只改写已存在的语法节点，无法覆盖「DB 调用抛错」运行时路径；**F1 是反方向**（存储初始化失败导致删不掉），两条互不覆盖 |
| **R2** | `apps/worker/src/workers/rag-index/processor.ts:158` / `:176-190` vs `route.ts:245` | Worker 的对象存在性检查只在任务**开始时**做一次（`processor.ts:68-81`），此后到写存储之间有数秒至数十秒窗口；若 DELETE 落在此窗口，Worker 随后把衍生正文 `content.md` 或 URL 源资产**重新 upload** → 该对象在库行级联清除后成为**无任何 DB 行引用的孤儿对象**，此后无路径可再回收 | 本提交**未改 worker 生产代码**（只加了 `processor.test.ts`）→ `processor.ts` 上零变异体；跨进程并发无法被源码级变异表达。`review.json` 的 `adrChecks` 对 ADR-0090 判「索引中允许删除」实现与 ADR 一致，但该论证**只覆盖 DB 行层面**，从未论证**存储对象层面** |
| **R3** | `apps/web/src/app/knowledge/_lib/use-knowledge-lifecycle.ts:184` vs `:88` / `:95` | `clearLocalDocuments` 只 `setDocuments([])`，**未推进 `docRequestIdRef`**；而 `loadDocuments` 的竞态守卫判据是 `docRequestIdRef.current !== requestId \|\| selectedKbIdRef.current !== kbId`。删除瞬间 `selectedKbIdRef.current` 仍是被删库 id（选区要等列表重载返回后才自愈）→ **两个判据都不成立，在途请求把已删库的文档重新写回内存**并因存在非终态文档而**重启对已删库的轮询**（持续 404） | 跨函数耦合不变量，变异门禁只在单函数内改写表达式，无法表达「清空内存态必须同时推进请求序号」；**F3 只审了影响面明细的 `kbDetailRequestIdRef`，是两套独立 ref** |
| **R4** | `apps/web/src/app/knowledge/knowledge-workspace.tsx:402` 与 `:433` | 本次新增的两处 `await res.json()` **无 `.catch` 兜底**（同文件既有范式 `:347` 有 `res.json().catch(() => ({}))`）。上游返回非 JSON（Next 500 HTML / 网关 502-504 HTML）时抛 `SyntaxError`，被外层 catch 捕获后 `err.message` **原样**写入中文弹窗与 toast | 异常路径无变异算子；`knowledge-workspace.test.tsx` 的 `fetchWithAuthMock` 一律返回可解析的 `json()`，从未 mock reject |
| **R5** | `route.ts:226` / `:245` / `:257` vs `knowledge-workspace.tsx:445` | `residualObjects` 统计的是**存储键数**（`collectStorageKeysToReclaim` 对 DOCX/XLSX/CSV 每篇产出源资产 + 衍生正文**两个**键），UI 文案却称「个**文件**未能回收」→ 最多虚报一倍 | 跨模块口径漂移，单侧改写都能存活。`route.test.ts` 断言 `residualObjects` 为 3（2 篇文档含 1 篇 DOCX）、UI 测试断言「2 个文件未能回收」，两测试**各自自洽，无任何测试对齐两侧口径** |

**复核状态**：R1/R2/R3 为代码路径与时序推演（未起真实服务 + 真实存储 + 真实 Worker 复现）；R4/R5 为确定性可复现。上述 5 项**独立于**正文 §5 的 4 项引擎止血补丁，属**已交付业务代码**缺陷。

## A.2 技术分歧的隔离原型实测与唯一推荐

全部在 `/tmp/qa-audit-proto/` 隔离环境实测（主仓零改动）。P1-1 使用**真实引擎函数**（对 `review-once.mjs` 副本注入三种 diff-map 变体）而非重写实现。

### A.2.1 P0-1 `sealReview` 单次封存锁 —— **采纳（+1 LOC），但追加第二道守卫**

边界矩阵实测：

| 场景 | 现行 | 加固后 |
| --- | --- | --- |
| 首次 seal | 成功 | 成功 |
| 同 nonce 二次 seal | **成功（篡改覆盖 `review.source.json`）** | 抛 `REVIEW_ALREADY_SEALED` |
| 首次 seal 校验失败后重试 | 失败可重试 | **失败可重试（不误锁）** |
| 「合法重新 `qa review` 换新 nonce」 | **路径不存在** | 路径不存在 |

**不误锁的机制证据**：`prepareReview:188` 已对 `state.review?.sealedAt` 抛「严格封顶 1 轮」；且 `core-git.mjs:328` 的 `writeStateMerged` 有**落盘层二次守卫**（`if (disk?.review?.sealedAt && !draft.review?.sealedAt) draft.review = disk.review;`），即使 `prepareReview:220` 试图写 `sealedAt: null` 也会被回滚。故 `sealedAt` 在现行引擎中**不可被清除**，合法换 nonce 路径根本不可达 → **加硬锁不会误锁任何现存合法路径**。

> **唯一推荐**：`review-once.mjs:250` 后加 `if (state.review?.sealedAt) throw new Error('REVIEW_ALREADY_SEALED：…')`，**+1 LOC**。
> **追加（正文遗漏）第二道守卫**：`sealReview` 写 `review.source.json` 前校验 `state.review.sealedAt` 与磁盘 `review.source.json` 的 `sealedAt` 一致，防止 `.scratch`（被 gitignore）丢失或回滚 `state.json` 后用同一 nonce 静默重封。
> `--reseal` 后门仍**坚决拒绝**——`ADR-0048 §9`「取消新协议同轮纠偏：新协议原文由子代理写，主代理不得改原文或重算凭据」已明文禁止。

### A.2.2 P0-2 双 OID 头部消歧 —— **驳回原方案，改为「改名 + 同步改解析器」**

正文 §5.2 只改 `falsify.mjs:748` 日志头，**会打破现行消费者**：

- `tooling/scripts/qa-worktree.mjs:183` → `text.match(/^# codeTreeOid:\s*(\S+)\s*$/m)`：改名后 `tree === null` → `continue` → 绿灯日志候选**完全消失**；
- `tooling/scripts/__tests__/qa-worktree.test.mjs:54` 断言 `# codeTreeOid:` 格式 → 失败；
- `Contract-5` 要求 6 个脚本与 `templates/scripts/qa/*` **逐字节一致** → 契约测试失败。

**更严重的是审查者发现的既存隐性缺陷**：日志头 `# codeTreeOid:` 里存的**实际是 `runtimeDepsOid`**（`falsify.mjs:786` 把 `runtimeDepsOid` 传进 `codeTreeOid` 形参），而 `qa-worktree` 拿它与 `state.lastCheck.codeTreeOid` 比较 → 实测**精确命中恒为 0 条**，绿灯复用**当前已完全失效**（按 `codeTreeOid` 匹配 0 条；按 `runtimeDepsOid` 匹配 **5 条**）。

> **唯一推荐**（比正文多 6 LOC）：
> 1. `falsify.mjs:748` 日志头 `# codeTreeOid:` → `# runtimeDepsOid:`（**+1 LOC**）
> 2. `qa-worktree.mjs:183` 改匹配 `runtimeDepsOid`，并与 `state.lastCheck.runtimeDepsOid` 比较（**+3 LOC**）→ **顺带修复已失效的 worktree 绿灯复用**
> 3. `review-package.md` 包头增列 `- runtimeDepsOid:`，并注明 `codeTreeOid` 是 **scoped tree**（`review-once.mjs:224` 附近，**+2 LOC**）——这才是 T3 真正需要的消歧信息（见 A.1.2 B4）
> 4. 同步 `templates/scripts/qa/{falsify,qa-worktree}.mjs` 镜像（`Contract-5` 逐字节）

### A.2.3 P1-1 `buildUncoveredCallsiteIndex` 判定策略 —— **采纳，但必须用「`+` 行 + 删除锚点」**

三特性真实树实测（`visibleSet` 统一为 `-U8` 上下文，用于排除 diff 内已可见调用点）：

| 树 | A 现行（-U8 上下文） | B 仅 `+` 行（正文提议） | C `+` 行 + 删除锚点 | C 相比 A |
| --- | --- | --- | --- | --- |
| kb-delete | 3 | 0 | 0 | 丢 3 |
| feishu | 18 | 9 | 9 | 丢 9 |
| svs | 7 | 0 | 0 | 丢 7 |

**丢的是不是真信号？** 审查者用 TS AST 逐个核验被丢弃调用点的「被调函数」是否真被修改：

- feishu 的 9 个：`accumulate` / `formatCountdown` / `handleAction` / `normalizeMcpBinding` / `clearChatEntryParams` 声明体 `+0/-0` → **全部未修改 = A 的假阳性**；F1 关键调用点 `executeDecisionStep` **100% 保留**（A/B/C 三者均保留）
- svs 的 6 个：`setSearchQuery` / `renderCard` / `isActivePath` / `RailDuotoneIcon` 声明体 `+0/-0` → **全部未修改 = 假阳性**

→ **正文的 P1-1 精度收益成立（3→0、18→9），且零真信号损失。**

**但「纯删除」盲区是真实的**。审查者构造「删除鉴权守卫行」的合成仓库实测：

```
=== 该改动的 diff（纯删除，无 + 行）===
@@ -1,11 +1,10 @@
-  if (!isOwner(id)) throw new Error('forbidden');

策略 A: covered=1..10 | 切片数=1  → // service.ts:15-20 (未覆盖调用点: deleteKb)  ✓
策略 B: covered=（空）  | 切片数=0  ✘ 漏检
策略 C: covered=1,2      | 切片数=1  ✓ 与 A 一致
```

即**仅用 `+` 行会完全漏掉纯删除改动**（例如删掉鉴权/守卫行——恰是安全敏感形态）。方案 C 在**调用点距删除点 >8 行**时仍产出与 A 相同的切片，且在真实三树上为 **B 的严格超集**（`B⊆C` 全部 true，C 额外捕获 0、新增噪声 0）。

> **唯一推荐**：采用**方案 C**（`+` 变更行 + 删除点在 NEW 文件中的锚点行 `newLn` / `newLn+1`），**不是**正文的纯 `+` 行方案。实现上 `parseDiffCoveredLineMap` 同时产出 `changedMap`（`+` 行 + 删除锚点）与 `visibleMap`（`-U8` 上下文），`buildUncoveredCallsiteIndex` 接收两个集合。**+9 LOC**（正文估 +7，实测需 +9）。

### A.2.4 P1-2 `cli check` stdout 剥离 `relatedFileHashes` —— **原样采纳（+2 LOC）**

- 数字精确复现：`17,617 B/205 行 → 2,476 B/75 行`（-85.9% / -63.4%）
- **无下游破坏**：所有测试消费 `runCheck()` 的**返回值**（`qa-vnext2-review-ship.test.mjs:463`、`qa-vnext3-union.test.mjs:286`），`cli-e2e` 测试只 `JSON.parse(rev.stdout)`（review），不解析 check stdout
- 磁盘 `_qa/state.json` 仍存完整哈希表，`qa ship` 的 `relatedFileHashes` 漂移校验（`review-once.mjs:418-425`）不受影响

### A.2.5 P1-4（正文完全遗漏，但直击真实瓶颈）—— 测试**用例名清单**替代源码补读

正文的 P2-B 否决「内联测试 diff」（包体 +120.5%），理由是「补读测试只花 13.2s」——该理由已被 **A.1.2 B5** 证伪。审查者实测了一个**中间方案**：只注入**测试用例名清单**（`describe`/`it` 标题）而非源码：

```
route.test.ts                     源码 17,602B → 清单   652B (23 个用例)
knowledge-lifecycle-rules.test.ts 源码  5,348B → 清单   504B (21 个用例)
use-knowledge-lifecycle.test.ts   源码 20,864B → 清单   625B (24 个用例)
knowledge-workspace.test.tsx       源码 19,659B → 清单   507B (16 个用例)
processor.test.ts                 源码 34,124B → 清单   874B (20 个用例)
合计: 测试源码全文 97,597B → 清单 3,162B (削减 96.8%)

正文 P2-B 内联测试 diff = +28,323B (包体 +120.5%)  vs  本方案 = +3,162B (包体 +13.5%)
```

代价 +3.2 KB 包体（+13.5%），可让审查者定位到具体用例（保住 F2 那类「假绿断言」的可查性），同时**直接切断**「补读测试 → 上下文膨胀 → 长思考」这条二阶链路（实测占 T3 的 17.4% 时间、18.7% 思考量）。

> **唯一推荐**：新增 P1-4（`review-once.mjs` +12 LOC，`review-package.md` 增列「测试用例名清单」段），与 A.2.3 的方案 C 一起实施。需新增 1 条可证伪单测。

### A.2.6 校准后的止血预算（核心 4 模块）

| 目标文件 | 修改 | LOC 净变化 |
| --- | --- | ---: |
| `tooling/scripts/qa/cli.mjs` | P1-2：check stdout 剥离 `relatedFileHashes` + 置 `relatedFileCount` | **+2** |
| `tooling/scripts/qa/falsify.mjs` | P0-2①：日志头 `# codeTreeOid:` → `# runtimeDepsOid:` | **+1** |
| `tooling/scripts/qa/review-once.mjs` | P0-1 封存锁（+1）＋ P0-2①第二道守卫（+2）＋ P0-2③ 包头双 OID（+2）＋ **P1-1 方案 C**（+9）＋ **P1-4 用例名清单**（+12） | **+26** |
| `tooling/scripts/qa/qa-worktree.mjs`（**非核心 4 模块**） | P0-2②：解析器改匹配 `runtimeDepsOid` 并与 `state.lastCheck.runtimeDepsOid` 比较 | +3（不占核心预算） |
| **核心 4 模块合计** | — | `1,905 → 1,931`（净 **+26**，余量 **69**）<br>TS AST 正则 `34 → 34`（净 0，余量 16） |
| 镜像与文档（0 核心 LOC） | `templates/scripts/qa/{falsify,qa-worktree}.mjs` 同步；`qa-protocol.md` 注明无 `write` 时直用 heredoc；`qa-test-planner` 禁抄旧特性 `@spec(US-x)`；`docs/agents/qa-workflow.md` 阶段 5 给出 `sh -c "ego-browser nodejs < file"`；新增 4 条反例回归单测 | 0 |

> 与正文 §5.2 的差异：正文为 `+13 LOC`（含会破坏 `qa-worktree` 的 P0-2、且漏检纯删除的 P1-1、未含能直击真实瓶颈的 P1-4）；校准后为 **+26 LOC**（核心 4 模块内），仍**远低于 2,000 LOC 红线与 50 正则预算**。

## A.3 校准后留待拍板的决策清单

> 已剔除全部可由实验裁决的技术问题（A.2.1–A.2.6）。以下 4 项**实验无法裁决**，属质量/耗时偏好与外部投入边界取舍。**推荐组合：D1-A + D2-A + D3-A + D4-A**。

### D1 · 审查子代理「耗时（23m / 27% 占比）vs 质量（3/3 真阳性）」的投入取舍

> **校准后的事实基础**：T3 占端到端 **27.0%**（1,432.0s）；其中可归因于工作流摩擦的仅 **~377.8s（27.0%）**，其余 ~16 分钟是 76.1 万字符思考链在 150.7 tok/s 下的生成时间。**上下文膨胀是可测的驱动因素**（分桶：185 → 5,636 → 22,533 字符）。正文 §2.3.2 把这 377.8s 全部归给「双 OID 歧义」，但据 **A.1.2 B4/B5**，其中相当部分实际来自补读链路。

| 选项 | 具体做法 | 量化收益 | 明确代价 |
| --- | --- | --- | --- |
| **D1-A · 维持现有模型档位，落地 4 项止血 + P1-4（用例名清单）** | 保留现有审查子代理模型/思考档位不变；落地 A.2.1–A.2.5 全部补丁（含新增 P1-4） | 消除 B（292.9s，其中 OID 部分据 B4 应下调）+ D2（40.3s）+ E（44.6s）≈ **378s**；P1-4 额外针对补读链路（实测 243.9s 墙钟 / 18.7% 思考量）——端到端降 **7%–12%** | 剩余 ~14–16 分钟思考生成时间不变；P1-4 需 +12 LOC 与 1 条新单测 |
| D1-B · 冻结 Schema 7 后立项专项优化审查子代理模型档位 | 宿主层补齐 `write` 工具；在中/高思考档位间做盲测对照 | 正文估可压至 5–10 min、端到端再提速 15%–20% | **正文的收益估算建立在 B4/B5 两个已被证伪的口径上，实际收益未知**；且盲测需记录模型档位，而 `ADR-0048 §4` 明确「**不记录模型**」→ 凭据无法标注模型，盲测结果**不可溯源、与 ADR 冲突**（正文未识别此红线） |

### D2 · `spec.md` 主链路断言缺失（I1）在审查中的定级红线

| 选项 | 具体做法 | 量化收益 | 明确代价 |
| --- | --- | --- | --- |
| **D2-A · 收紧 `code-axis.md` 一句话定级指引** | 在 `.claude/skills/code-review/references/code-axis.md` 维度 1 增加 1 句：「`spec.md` 主链路断言（VisualTarget）在 `evidenceLogs` 中无对应校验且未在 Out of Scope 登记豁免时，默认按 `high-risk`（`browser-probe`）进 `findings[]` 而非 `optionalSuggestions`」 | **0 核心 LOC**；堵住 I1 类缺口被静默放行 | 后续特性若故意删减主链路断言，须在 spec Out of Scope 诚实登记，否则阶段 7 被退回补跑探针（~1–2 分钟/特性） |
| D2-B · 维持审查者自由裁量 | 不加规则，允许审查者视上下文写入 `optionalSuggestions` 或 `findings` | 减少弱关联断言的阻断摩擦 | I1 类缺口继续以非阻塞建议形式溜过——**实测本特性 I1 确实存在于首次封存中，仅被定级为 `optionalSuggestion` 而非 `finding`** |

### D3 · 仓库存量债务清理（**审查者实测确认红灯存在**）

实测：`pnpm --filter @repo/web exec vitest run src/stores/hydration-recovery.test.ts src/stores/structural-constraints.test.ts` → **2 failed / 13 passed**，确认正文 D3 的前提成立。

| 选项 | 具体做法 | 量化收益 | 明确代价 |
| --- | --- | --- | --- |
| **D3-A · 开独立快车道小修清零存量债** | ① 单独修复 2 个存量红灯，使全仓 `pnpm --filter @repo/web test` 恢复绿灯；② 把 `DESIGN.md §8.4` 弹窗例外回写文档 | 后续特性可在 `## 交付命令` 直接写全量测试；消除「交付命令过滤目录」的长期规避动机（**S7 的真正解法**） | 约 15–30 分钟独立小修；需处理 `kb-delete` 对话分支与 `DESIGN.md` 的对齐 |
| D3-B · 维持现状 | 保持定向 `vitest run <path>` 过滤写法，保留 2 个全仓红灯 | 0 投入 | 每个后续特性继续无法跑全量测试，存量红灯持续累积 |

### D4 · 本次抽检发现的 5 项交付物缺陷（R1–R5）的处置（**正文完全未覆盖的新增决策**）

这 5 项是**已交付代码**（`1f9c8608`）的缺陷，与 Schema 7 冻结裁决无关，必须单独处置。

| 选项 | 具体做法 | 量化收益 | 明确代价 |
| --- | --- | --- | --- |
| **D4-A · 开独立特性全量修复 R1/R2/R3/R4/R5** | R1（回收/删行无事务补偿）、R3（`clearLocalDocuments` 未作废在途请求）、R4（`res.json()` 无兜底）、R5（键数/文件数口径）在本项修复；R2（Worker 写回孤儿对象）与 Worker 侧联修 | 消除「删除失败但数据已毁」「已删库文档回流并重启轮询」「英文异常抛给用户」「残留计数虚报一倍」四类用户可见故障 | 约 0.5–1 天；R2 跨 `apps/web` + `apps/worker`，触发 Post-Review 范围守卫，需独立走一轮独立审查（**约 +25 min 审查耗时**）；**会部分抵消 D1-A 的端到端提速** |
| D4-B · 只修 R4 + R5（确定性、低风险、纯 UI/口径） | R1/R2/R3 作为已知风险登记 | 0.5 小时内完成；消除全部中文 UI 红线违规与计数口径虚报 | R1（**数据在「删除失败」提示下被销毁、不可恢复**）与 R3 保留为线上风险；R2 的孤儿对象持续累积且无回收路径 |
| D4-C · 全部登记不修 | — | 0 成本 | R1 属**不可逆数据损失**形态，不建议 |

## A.4 复核环境与可复现性说明

- **主仓工作树零改动**：`git status --porcelain` 仅显示本文与 `2026-12-11-qa-workflow-hy4-…md` 为未跟踪（`??`），`git diff` 为空。全部原型在 `/tmp/qa-audit-proto/`：引擎副本 `engine/review-once.mjs`（注入 A/B/C 三种 diff-map 变体）、`p11_final.mjs`（三树最终对照）、`p11_c_slots.mjs`（纯删除盲区）、`p01_flow.mjs`（P0-1 边界矩阵）、`p02_worktree.mjs`（P0-2 影响链）、`t3_ctx.mjs` / `t3_testcost.mjs`（T3 二阶假设）、`phase_check.mjs`（阶段表子项重算），以及本文自带的 `report-proto/run-all-prototypes.mjs` 隔离复跑副本（转录改为本地副本引用后 `p0`–`p4` 段输出与正文**完全一致**）。
- **本文自带原型的可复现性**：正文 §5 引用的 `/tmp/qa-schema7-postmortem-proto/run-all-prototypes.mjs` 在本环境**存在且可复跑**，其 `p0`（coreStats 1905 LOC / 34 正则、events 45、T3 45 轮 72 调用 1398.9s、R²=0.9963、150.7 tok/s）、`p1`（篡改覆盖复现 + 加固阻断）、`p2a`（kb 3→0、feishu 18→9、保留 F1 关键调用点）、`p2b`（+120.5%）、`p2c`（+142 B）、`p3`（-85.9%）、`p4`（`'none'` vs `2973af7f487558df`）各段输出**全部复现**。**唯一路径错误是正文 §5.1 表格写成 `/tmp/seal-sandbox`**（实际 `/tmp/qa-schema7-postmortem-proto/seal-sandbox`）。
- **UNVERIFIED 范围**：feishu/svs 审查耗时（13m48s/17 次、11m05s/19 次）与微复核数据，当前环境无法从宿主转录干净隔离出子代理会话，仅有二手 `retro-evidence.md` 佐证。
- **动态复现缺口**：R1/R2/R3 为代码路径与时序推演，未起真实服务 + 真实存储 + 真实 Worker 复现；R4/R5 为确定性可复现。
- **审查者未修改任何主仓文件**：本附录为唯一写入，且写入对象即用户明确指定的本文档。
