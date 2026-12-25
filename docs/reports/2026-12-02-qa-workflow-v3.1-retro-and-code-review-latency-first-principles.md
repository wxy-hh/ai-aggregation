# QA 工作流 v3.1 实战复盘、现存问题剖析与 `code-review` 耗时治理方案（v4 实证收口与独立审计纠偏最终版）

> **生成日期**：2026-12-02（2026-12-03 v4 实证收口与独立审计纠偏最终版）  
> **文档定位**：问题诊断 + 耗时双因拆解与治理方案 + 29 次离线消融全量实证账本 + Dogfood 前整改清单（**v4 实证收口与独立审计纠偏最终版**）  
> **分析样本与一手证据**：
> - 特性 1（F1）：`.scratch/agent-plan-dag-fix-1/`（`QA Kind: fix`，5 个改动文件，含 1 条桌面浏览器验收；主会话跨度 10h 01m 41s，阶段 6 子代理 6 个审查实例 + 2 个探测实例）
> - 特性 2（F2）：`.scratch/eval-ablation-single-variable-contract/`（`QA Kind: feature`，17 个改动文件，豁免浏览器；主会话跨度 328.0 min，阶段 6 子代理 8 个审查实例）
> - 历史演进基线：`docs/reports/qa-workflow-evolution-report.md`（截至 2026-12-01 共 43 次演进，含 v2.2 对照 A `tools-workbench-ia-migration-v2-2` 与 v3/v3.1 `ADR-0065/0066/0068/0069/0070/0071`）
> - 一手证据核验：两份 `retro-evidence.md`、14 份审查子代理原始 JSONL（含 `api-request` 载荷与工具结果）、两特性全部 10 份 `review/` 原文与 `.source.json`、r1–r4 快照 `spec-review-checklist.json`、`.scratch/qa-workflow-v4-ablation/` 下全部 29 次离线回放运行与 Stage A 2 次截断 `medium` 运行原始 `metrics.json`/`review.md`/`packet.md`，以及对已合入 `tooling/scripts/` 源码的逐行独立审计核验
>
> **效果证据声明（对齐 ADR-0071 决策 9 口径）**：
> - **一手可核验证据**：F1/F2 转录统计、9 处确定性源码 Bug 行号、29 次离线回放原始运行数据（含模型与真实 `output_config.effort`）、以及已合入脚本的代码审计定位，均已逐条核对原始产物。
> - **仅作方向性参考的离线实验信号**：第 5 节离线回放全部为单次重复（`K = 1`，未跑满原定 `2×/3×`）、使用单一代理路由 `group/smart-split + effort=low`（与 F1/F2 生产 `minimax`/`chat-pro` 不同）、超时上限跨阶段不统一（900s / 1500s / 1800s）、`Case-B1` 在 `c2` 已被针对性调参、且实验版 `V2` 账本与当前生产代码并非同一份。**严禁将离线实验信号升级为统计定论或跨模型普遍结论**。

---

## 修订日志（v1 → v2，吸收交叉审查纠偏）

1. **更正 ADR-0068「0/7 归零」归因并暂缓原 V4**：经逐单元核查历史快照 `spec-review-checklist.json` 与实跑 `analyzeStaticImportClosure`，这 7 个单元在现行规则下本无一满足继承前提（3 个本就为 `sampled`、1 个为 `browser` 接缝、1 个在 r4 为 `changed: true`，其余 3 个必审单元均因传递依赖含 `auth-store.ts`/`billing/*`/`quota-*` 触发 `hasHighRiskFile: true`）。原 V4 保留高风险闭包红线在 F1/F2 上实效为 0，已从 F1/F2 消融矩阵移除，并将**真正需要拍板的政策问题**（未改动的传递高风险依赖是否应一票否决继承）升级为决策 3。
2. **补全「r2 后冻结代码」的双面代价与 r4 发现**：不再片面称 F2 r4 为「白烧 44 分钟」——明确并列两面事实：① F2 r3 正是因 r2 后修改 TC08-6 才顺带检出 r1 漏检阻断项 `V6`；② F2 r4 虽属未授权越权派发，但 Code 轴在被叫停前检出了实施 r3 可选建议时引入的 `createControlledStub` 三参残留（绕过了全仓 typecheck）。决策 1 改为三选一供权衡拍板。
3. **更正模型与思考档位归因，纳入 `api-request` 实发 `effort` 证据与 v2.2 历史对照**：核查 `api-request.params.output_config.effort` 证实——F1 模型名带 `:medium` 但实际请求下发 `effort: "high"`；F2 全部 8 个子代理（含 `:medium` 与 `:high`）实际请求下发均为 `effort: "xhigh"`。撤回 v1「切 `:high` 暴涨 3–4 倍」的跨任务混杂归因；并正视 v2.2 对照 A 在**相同拉取式 ReAct 范式**下单次调用仅 **4.2–5.1 秒**的反例——承认目前无法单靠观测数据断定「计算范式 ($N$)」重于「宿主实际 `effort`/推理延迟 ($\bar{t}_{\text{turn}}$)」，改为在消融实验 **Stage A 零改码优先拆解 `effort` 因子**。
4. **补齐 v1 遗漏的 4 项工具链与协议问题**：① `delta-hunk.mjs` 覆盖不到 `qa-plan.md` 锚点（逼迫 F1 V2 硬造测试文件移位）；② `record-dispatch` 与 `seal` 未拦截非 `requiredAxes` 轴派发（F2 r4 必审轴仅 `verify` 却放行了 `code`）；③ 10 份审查原文有 **6 份（60%）** 突破「可选建议 ≤ 3 条」提示词上限，警示纯提示词回合预算（`V3`）执行力存疑；④ 全部 10 次 `seal --dry-run` 失败中有 **7 次**落在 Verify `## 对账覆盖` 表校验（含 `qa-spec-review.mjs:644` 已起 `V<n>` 仍阻断 `未核实` 的逻辑 Bug 与第 4 列不支持括号备注）。
5. **修复第 5 节实验设计三处漏洞**：移除在 S1/M1 不可达的 `G4`；将 `Case-S1` 召回基准从 4 项更正为 **3 项（`C1, V1, V3`）**并将 `V2` 转为防误报阴性测试（消除自相矛盾）；将盲目笛卡尔积（250–320 次运行）重构为可执行的**三阶段漏斗消融（+ 0.5 天完整工作树回放脚本）**。

## 修订日志（v2 → v3，终审拍板定稿）

1. **衡量指标脱离绝对分钟数**：全面撤除易受模型吐字速率（30 vs 200 tok/s）与网络抖动干扰的绝对分钟数硬门槛；确立「**硬底线**（核心阻断召回不跌 + 阴性零误报 + 预检零失败）+ **主提效指标**（单轴 LLM 交互轮数 $N$ 与总输出 Token/思维链量相对降幅；墙钟仅作同模型配对辅助参考）」。
2. **架构变量精简与定型**：维持 ADR-0068 传递高风险依赖安全红线不动（彻底不做 `V4`）；砍掉 `V3`（纯提示词回合预算，鉴于 60% 违约率实测）独立实验组，仅将精简的「合并批量读取 / 尊重 `sampled`」引导并入 `V1/V2`；明确 `V1` 为「80 KB 内改动文件完整源码内联 + 跨轴物理隔离 + 保留跨文件疑点按需查仓」；保留 `V5` 进入 Stage B 专门在 `Case-M1 r3 (V6)` 上实测交换比。
3. **实验矩阵收敛**：Stage B 从 4 组精简为 3 个纯硬结构变量（`G1_PushPacket`、`G2_MachineVerifyFacts`、`V5_FocusedR2`）；Stage C 准入与组合裁决改为「目标轴中位数**轮数或总输出 Token 降幅 ≥ 15%** 且召回不跌」。
4. **Phase 0 范围更新**：将零协议风险的 P2 两项（`tooling/eval/tsconfig.eval.json` 接入 `typecheck`；`qa-browser-helper.mjs` 的 `assertAuthenticated` + `window.innerWidth` 缩放校准 + `qa-run --executor ego-browser` 防嵌套双跑）前置纳入 Phase 0；需改 `qa-check` 协议的 `qa-plan.md` 既有失败基线锁定区块与指南归档留到 Phase 2。

## 修订日志（v3 → v4，2026-12-03 实证收口与独立审计纠偏）

1. **修正原报告（v3）自身的 4 处问题**：
   - **撤回把「展开 `sampled` 单元」一律判为浪费的误判**：按历史 `r1-verify.md` 逐条核对，F2 `M1` r1 的 `V1`、`V2` 以及 `V3` 的四条子项全部落在已标为 `sampled` 的 `ablation.test.ts` 中，r3 的 `V6` 也是在「全量（非抽样）核对」时检出的；后继 `G2` 实验一刀切压制 `sampled` 恰好漏掉了这批缺陷。
   - **在决策 2 增补墙钟防回退护栏**：`G2` 已出现「轮数降（56→36）、墙钟反升 76%（768→1353s）」的现实信号；同模型配对比较时增设「墙钟不得显著上升」硬约束。
   - **收紧「60% 违约率证明提示词约束无效」的过度外推**：原样本仅包含「可选建议最多 3 条」单一格式规则，不足以证明提示词约束全面失效；`V1_Balanced` 仍依赖防循环提示词护栏，且 `G1v2` 混杂了 20 KB 硬截断变量，不能作为 `V3` 无效的独立反证。
   - **修正两处文本错误**：§4.1 第 10 条「按用户拍板的决策 1 执行后续流转」实为**决策 3**；§5.2 Stage B 预期运行数三处打架统一为表内合计 **44 次**（含 Stage A 可复用 4 次，净增 40 次）。
2. **按缺陷实质内容补录全部 29 次离线回放实验账本，彻底撤回 7 处失实表述**：
   - 严禁按编号 `[C1]`/`[V6]` 对号入座：明确 `stage-c-v3` `S1-r1-code` 的 `[C1]`（存量脏数据）与历史 `C1`（OPT-5 状态）并非同一缺陷（历史 C1 被降为可选建议 #2）；`G2-M1-r2-verify` 的 `[V6]`（`planningObservationGap` 缺断言）与历史 r3 `V6`（`—` 渲染）并非同一缺陷（历史 V6 早在 `G0` 的 `[V5]` 报出）。
   - 撤回先前汇报与 ADR-0072 中的「S1/M1 历史缺陷 100% 召回」「Stage C 7/7 全部 `sealed`」「`Case-B1` 6/6 纯盲测」「注意力 U 型最佳甜蜜区」「`low` 档即可达 100% 盲注召回」等不成立表述；完整披露全部 29 次运行（含 `G2v2` 超时、`c1/S1` 与 `c2/S1` 超时、`M1-r3-code` 85 轮/1419s、`G5-M1-r3-code` 跨轴 24 次、`G5-M1-r3-verify` 超时以及实验版 `V2` 账本与上线版并非同一代码的事实）。
3. **拆开采纳范围并形成 Dogfood 前必修正清单（见第 6 节）**：
   - **正式采纳**：Phase 0（9 处 Bug 修复 + `AXIS_NOT_REQUIRED`、`WAITING_HUMAN`、`REVIEW_CONVERGED`、可选建议 `[WARN]`、`--human-approval` 审计留痕）及零风险 P2（`tsconfig.eval.json`、`qa-browser-helper.mjs`、`qa-run.mjs`）。
   - **最终裁决（2026-12-03 拍板）**：v4 上下文架构（`V1_Balanced`、`V2`、`V5`）**采纳为唯一生成路径，破坏式收口、不保留 legacy 与回退开关**；`qa-plan.md` 既有失败基线锁定**整体撤除**。整改已按第 6.2 节执行完毕（详见该节「执行状态」）。

---

## 一、执行摘要（TL;DR）

历经 43 次演进（尤其 v2.1 → v2.2 → v3 → v3.1），本仓库 QA 工作流在防证据造假、防串包、防抢跑、正交双轴拆分与脚本模块化上已相当严密；但在刚落地的两个真实需求（F1 与 F2）上，**阶段 6 `code-review` 关键路径耗时依然高达 96.8–168.9 分钟（子代理累计 143.8–264.1 分钟），单轴普遍耗时 20–55 分钟**。

结合 14 份审查子代理原始 JSONL 转录、`api-request` 真实参数、29 次离线消融回放与 `tooling/scripts/` 源码独立审计，当前耗时与流程摩擦的真相与最终治理定性如下：

1. **90.7%–98.0% 的墙钟耗时在 LLM 推理，且「单轮延迟（真实 `effort=high/xhigh`）」与「串行轮数爆炸（53–113 轮）」是未完全拆离的乘数关系**：
   - 本地工具执行仅占 **2–14 秒（< 0.5%）**；
   - 一方面，原始 `api-request` 证实**用户预期的 `:medium` 从未在 `output_config.effort` 上生效**——F1 全程实际以 `effort: "high"` 运行（单轮 15–25s、单轮思维链 10k–20.5k 字符），F2 全程以 `effort: "xhigh"` 运行（单轮 23–71s、最长单轮 **594 秒**）；相比之下，v2.2 对照 A 在相同拉取式审查方式下仅 **4.2–5.1 秒/调用**、总计 3.25–5.12 分钟；
   - 另一方面，两特性单轴仍发生了 **53–113 轮**近纯串行交互（70%–92% 回合仅调 1 个工具），且绝大部分真实阻断项在**前半段**即被发现，后半段存在大量越界探索与格式试错；同时离线回放显示，即便强制降至 `effort=low`，当前测试路由 `group/smart-split` 单轮仍需 16–23s，说明工作流结构改写无法绕开底层模型单轮思考时延。
2. **工具链仍存在 9 处可立即修复的确定性源码/门禁缺陷**（已全部精确定位到行号），包括直接引发 F1 r3 `FIX_NOT_IN_DELTA` 死锁的 `**已修**` 正则盲区、`qa-plan.md` 锚点缺 delta 覆盖、非必审轴未拦截、`## 对账覆盖` 占 7/10 的 `seal --dry-run` 失败根因、阶段 6/7 交付命令规则冲突等。
3. **「r2 零阻断后是否继续改可选建议」存在真实的效率 vs 漏检权衡**：F1/F2 均在 r2 结束时实现全部已知阻断「已修」且零新号，审后改可选建议直接击穿快照引爆 r3/r4；但客观代价也已实测——F2 r3 正是在改 TC08-6 时顺带抓出 r1 漏检 `V6`，而 r4 虽属未授权派发却也抓出了实施 r3 可选建议引入的 `createControlledStub` 三参残留。需要由您显式拍板取舍，而非由 Agent 隐式越权决策。
4. **单一格式类软约束实测违约率达 60%（6/10），软提示词不可单独充当硬防线**：10 份历史审查原文中有 **6 份**突破了「可选建议最多 3 条」的明文约束（F1 为 4/4 = 100%）。但这只能证明格式类软约束单兵执行力弱、需要由工具校验与结构化供给兜底（例如 `[WARN]` 告警与 `REVIEW_CONVERGED` 信号），不能由此断言提示词约束整体无效——`V1_Balanced` 本身仍依赖「禁止重读」「每条最多并查 1 次」等提示词护栏。
5. **v4 实证收口与最终落地定性（Phase 0 正式采纳 + v4 采纳为唯一路径 + 效果待 Dogfood 验证 + 整改已执行）**：
   - **Phase 0 确定性修复与门禁直接保留正式采纳**；
   - **v4 架构改动（`V1_Balanced`、`V2`、`V5`）采纳为唯一路径但不宣称已获实证定论**：因为 29 次离线消融受限于 `K=1`、超时上限不统一、`V1_Balanced` 跳过 Stage B 单变量筛选、`V5` 缺配对 `G0` 对照、`Case-B1` 已被调参污染，且实验期内 `V2` 在 M1 上出现了 **`sampled` 漏检与墙钟反升 76%** 的负信号、在 S1 上出现了**轮数反升（34→53）**；对此的处置是**撤回有害指令（压制 `sampled`、`直接采信`）并删除 `V2` §3 启发式定位**，而非加回退开关；
   - **第 6.2 节指出的已合入代码问题已全部处置**（基线锁定整体撤除、`V2` §3 整节删除、写死「机器校验通过」标题改为客观表述、撤除对 `sampled` 的过度压制与「直接采信」指令、`90 KB` 改为软预算且不设 diff/总包体积上限），并已同步按第 5 节实测口径重写 `ADR-0072`、纠偏 `docs/agents/qa-workflow-guide.md` 与安装模板。

---

## 二、两次新需求全景实测数据与现存问题清单

### 2.1 阶段 6 子代理实测全景表（14 份审查子代理 JSONL + `api-request` 载荷）

| 特性 / 轮次 / 轴 | 模型名（`params.model`） | **实发 `output_config.effort`** | 终态 | 墙钟 | LLM 轮数 | 单工具回合占比 | LLM 占比 / 工具耗时 | 单轮均值 / P90 / Max | 输出 Token（均值/轮） | 有效 tok/s | 思维链字符（均值/轮） | 新阻断号 / 可选建议数 |
| --- | --- | :---: | --- | ---: | ---: | ---: | --- | --- | ---: | ---: | ---: | --- |
| F1 r1 Code（首派） | `kiro/claude-opus-5-5:max` | **`high`** | killed | 11.1m | 21 | 33% (7/21) | 95.3% / 3s | 30.3s / 103s / 158s | 22,744 (1,083) | 34.1 | 79k (3.8k) | 未落盘 |
| F1 r1 Verify（首派） | `kiro/claude-opus-5-5:max` | **`high`** | killed | 11.1m | 18 | 39% (7/18) | 90.2% / 2s | 33.3s / 147s / 184s | 20,292 (1,127) | 30.6 | 73k (4.0k) | 未落盘 |
| **F1 r1 Code** | `workbuddy/minimax-m3.1-flash:medium` | **`high`** | **sealed** | **48.4m** | **112** | **92.0%** | **97.3%** / 9s | 25.2s / 58s / 127s | **542,782** (4,846) | 187.0 | **2,299k** (20.5k) | 1 (`C1`) / **4 条** |
| **F1 r1 Verify** | `workbuddy/minimax-m3.1-flash:medium` | **`high`** | **sealed** | **27.1m** | **78** | **83.1%** | **92.4%** / 7s | 19.3s / 41s / 70s | **263,093** (3,373) | 161.8 | **1,019k** (13.1k) | 3 (`V1–V3`) / **5 条** |
| **F1 r2 Code** | `workbuddy/minimax-m3.1-flash:medium` | **`high`** | **sealed** | **48.4m** | **113** | **67.9%** | **96.6%** / 14s | 24.8s / 50s / 75s | **565,981** (5,009) | 194.9 | **2,034k** (18.0k) | **0** / **8 条** |
| **F1 r2 Verify** | `workbuddy/minimax-m3.1-flash:medium` | **`high`** | **sealed** | **19.8m** | **74** | **82.2%** | **93.6%** / 7s | 15.1s / 31s / 43s | **187,089** (2,528) | 157.2 | **715k** (9.7k) | **0** / **6 条** |
| **F2 r1 Code** | `teleagent/chat-pro:medium` | **`xhigh`** | **sealed** | **30.2m** | **25** | 70.8% | **98.0%** / 2s | **70.9s** / 232s / **332s** | 62,178 (2,487) | 34.4 | 215k (8.6k) | 2 (`C1–C2`) / 2 条 |
| **F2 r1 Verify** | `teleagent/chat-pro:medium` | **`xhigh`** | **sealed** | **39.4m** | **53** | **82.7%** | **92.9%** / 4s | 41.4s / 104s / **306s** | 68,328 (1,289) | 28.9 | 208k (3.9k) | 5 (`V1–V5`) / **4 条** |
| **F2 r2 Code** | `teleagent/chat-pro:medium` | **`xhigh`** | **sealed** | **18.1m** | **31** | **86.7%** | **96.7%** / 2s | 33.9s / 134s / **283s** | 46,796 (1,510) | 43.0 | 136k (4.4k) | **0** / 2 条 |
| **F2 r2 Verify** | `teleagent/chat-pro:medium` | **`xhigh`** | **sealed** | **54.6m** | **71** | **90.0%** | **96.4%** / 6s | 44.5s / 132s / **594s** | 154,624 (2,178) | 47.2 | 521k (7.3k) | **0** / 2 条 |
| **F2 r3 Code** | `teleagent/chat-pro:high` | **`xhigh`** | **sealed** | **25.1m** | **64** | **90.3%** | **96.6%** / 5s | 23.1s / 80s / 194s | 135,455 (2,116) | 90.0 | 502k (7.8k) | **0** / 1 条 |
| **F2 r3 Verify** | `teleagent/chat-pro:high` | **`xhigh`** | **sealed** | **53.0m** | **75** | **90.4%** | **90.7%** / 6s | 39.0s / 144s / **296s** | **285,794** (3,811) | 89.9 | **801k** (10.7k) | 1 (`V6`, r1 漏检) / **4 条** |
| F2 r4 Code（未授权） | `teleagent/chat-pro:high` | **`xhigh`** | killed | 21.9m | 23 | 56.5% | 91.1% / 2s | 52.1s / 142s / 159s | 42,998 (1,869) | 32.7 | 152k (6.6k) | 未落盘（在途发现 1 处三参残留） |
| F2 r4 Verify（未授权） | `teleagent/chat-pro:high` | **`xhigh`** | killed | 21.8m | 18 | 72.2% | 89.2% / 2s | 64.9s / 169s / 191s | 32,903 (1,828) | 25.1 | 96k (5.3k) | 未落盘 |

> **关键历史对照与纠偏说明**：
> - **`tools-workbench-ia-migration-v2-2`（v2.2 Phase 3 对照 A，Antigravity 宿主）**：使用**相同的拉取式审查方式**，Standards 46 次调用仅 **3.25m（4.24s/调用）**，Spec 60 次调用仅 **5.12m（5.12s/调用）**，全流程仅 32.0m。
> - **重要警示**：F1 用户明确要求「思考等级中等」，修改了 `CLAUDE_CODE_SUBAGENT_MODEL=...:medium[1m]`，但 Claude Code 宿主层发出的 `api-request.params.output_config.effort` 依然为 **`high`**；F2 无论模型后缀是 `:medium` 还是 `:high`，实发 `output_config.effort` 全程都是 **`xhigh`**！并且 F2 r1 与 r3 的任务形态不同（r1 首审 vs r3 增量+76 错格式重试），故**不能将 r3 轮次/输出升高直接归因于模型名后缀从 `:medium` 切 `:high`**。

### 2.2 子代理分动作耗时分解（10 份已完成子代理的逐回合归类）

| 子代理 | 启动读包 (A) | 范围代码读查 (B) | **越界探索未改代码 (C)** | **自检快照/ls/diff (D)** | **跨轴越界 (E)** | **手工查日志/清单/计数 (F)** | 落盘与 seal 试错 (G) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| F1 r1 Code (47.1m) | 2.2m (4.8%) | 15.6m (33.1%) | **22.2m (47.2%)** | 3.6m (7.6%) | **1.4m (3.1%)** | — | 2.0m (4.2%) |
| F1 r1 Verify (25.0m) | 1.7m (6.6%) | 7.7m (30.7%) | **12.4m (49.6%)** | 1.6m (6.5%) | — | 0.6m (2.4%) | 1.0m (4.2%) |
| F1 r2 Code (46.7m) | 1.0m (2.1%) | 23.9m (51.2%) | **14.5m (31.0%)** | **5.1m (11.0%)** | **1.9m (4.0%)** | 0.0m | 0.3m (0.7%) |
| F1 r2 Verify (18.6m) | 0.1m (0.5%) | 4.6m (25.0%) | **5.6m (30.4%)** | 1.2m (6.5%) | — | **6.1m (32.9%)** | 0.8m (4.6%) |
| F2 r1 Code (29.5m) | 2.2m (7.5%) | 21.5m (72.7%) | 0.1m (0.3%) | 1.7m (5.7%) | — | 0.1m (0.3%) | 3.9m (13.5%) |
| F2 r1 Verify (36.6m) | 4.9m (13.4%) | 8.9m (24.2%) | **18.3m (50.0%)** | 0.6m (1.7%) | — | 1.8m (4.9%) | 2.1m (5.8%) |
| F2 r2 Code (17.5m) | 0.6m (3.2%) | 5.6m (31.7%) | 2.5m (14.3%) | **6.3m (36.0%)** | 0.0m | — | 2.5m (14.6%) |
| F2 r2 Verify (52.6m) | 2.5m (4.8%) | 10.6m (20.1%) | **15.7m (29.8%)** | 0.7m (1.3%) | — | **17.4m (33.1%)** | 5.7m (10.9%) |
| F2 r3 Code (27.5m) | 1.1m (4.0%) | 13.8m (50.0%) | 3.0m (11.0%) | 2.2m (7.9%) | **1.3m (4.6%)** | — | **6.2m (22.5%)** |
| F2 r3 Verify (52.8m) | 2.6m (4.9%) | 2.0m (3.8%) | **8.4m (16.0%)** | **6.0m (11.4%)** | — | **25.4m (48.1%)** | **8.4m (15.8%)** |

### 2.3 真实阻断缺陷的发现曲线（Discovery Curve）

| 审查子代理 | 总轮数 / 总耗时 | 每个阻断缺陷首次在思维链中成形的轮次与时刻 | 发现完后剩余时长 |
| --- | --- | --- | --- |
| F1 Code r1 | 112 轮 / 48.4m | `C1`（清单状态未同步）：**T014 / 1.00m（2.1%）** | **47.4m（97.9%）** |
| F1 Verify r1 | 78 轮 / 27.1m | `V1`：**T013 / 0.62m**；`V3`：**T015 / 1.38m**；（注：`V2` 于 T030/6.05m 发现，但属阶段 6/7 协议冲突误报） | **21.1m（77.7%）** |
| F1 Code r2 | 113 轮 / 48.4m | `[C1] 已修` 核验完成于 **~T010 / 0.9m（1.9%）**，无新阻断 | **47.5m（98.1%）** |
| F2 Code r1 | 25 轮 / 30.2m | `C2`：**T010 / 2.72m（9.0%）**；`C1`：**T020 / 25.81m（85.6%）**（仅 25 轮，单轮均 70.9s） | 4.4m（14.4%） |
| F2 Verify r1 | 53 轮 / 39.4m | `V5`：**T011 / 1.69m**；`V1/V2/V3`：**T016 / 5.12m**；`V4`：**T020 / 12.37m（31.4%）** | **27.0m（68.6%）** |
| F2 Verify r3 | 75 轮 / 53.0m | `V6`（`formatDelta` 缺输出层 `—` 断言）：**T043 / 9.41m（17.8%）** | **43.6m（82.2%）** |

### 2.4 全部 7 个 `reviewUnits` 真实状态拆解（订正 v1 对 ADR-0068 的误判）

逐一核查 F1/F2 的 `r1–r4` 快照 `_qa/spec-review-checklist.json` 并实跑 `analyzeStaticImportClosure` 后，**7 个单元全部未继承（0/7）的真实原因如下**：

| 特性 | 单元 ID | r1–r3 `verificationStatus` | r4 状态 | `hasHighRiskFile` | 真实无法/无需继承的主因 |
| --- | --- | :---: | :---: | :---: | --- |
| F1 | `integration:apps/web/src/stores/hydration-recovery.test.ts` | `required` | — | **`true`** | 传递依赖含 `auth-store.ts` / `billing/*`（且 r1→r2 新增了 TC06，测试源码本身已改） |
| F1 | `integration:apps/web/src/stores/chat-session.test.ts` | `required` | — | **`true`** | 传递依赖含 `auth-store.ts` / `billing/*`（`spec-coverage.mjs:1008` `!closure.hasHighRiskFile` 硬排除） |
| F1 | `browser:scripts/tc05-desktop-plan.mjs` | `required` | — | N/A | `seam: browser` 永不进入轨道 B（且 r1→r2 脚本本身被 V3 修改） |
| F2 | `integration:apps/web/src/eval/case-executor/real-adapter.test.ts` | `required` | `required` | **`true`** | 传递依赖含 `approval-token` / `quota-*` 等高风险路径（且 r1→r2 新增了 V4/V5 断言） |
| F2 | `integration:tooling/eval/__tests__/ablation.test.ts` | **`sampled`** | `required` | `false` | r1–r3 **本就只需抽检（`sampled`）**；r4 因修改 `TC08-6`（`changed: true`）才升为必审 |
| F2 | `integration:tooling/eval/__tests__/capability-matrix.test.ts` | **`sampled`** | **`sampled`** | `false` | r1–r4 全程已是 `sampled`，**根本不需继承** |
| F2 | `unit:tooling/eval/__tests__/real-adapter.test.ts` | **`sampled`** | **`sampled`** | `false` | r1–r4 全程已是 `sampled`，**根本不需继承** |

> **关键纠偏与两个真正的问题**：
> 1. 原报告将 0/7 归因为 `process.env` / 动态 `import()` 是错误的——即便去掉这些限制，只要保留 `!closure.hasHighRiskFile`（含未改动的传递高风险依赖一票否决），这两个特性依然是 **0/7**！真正待决的架构问题是：**测试的传递依赖中若存在「本轮并未修改」的 `auth`/`billing`/`quota` 文件，是否仍应让整个单元永久 `required` 且禁止继承？**（最终决策维持安全红线不变。）
> 2. **把「核对 `sampled` 单元」一律判为浪费与自身样本矛盾**：逐条核对历史原文 `.scratch/eval-ablation-single-variable-contract/review/r1-verify.md` 证实，F2 `M1` r1 的 **`V1`（TC01-4）、`V2`（TC02-5）以及 `V3` 的四条子项（TC09-3/4、TC08-9/11）全部在 `sampled` 的 `ablation.test.ts` 中**，且 r3 的 `V6` 也是 Verify 轴在「全量（非抽样）核对 74 条断言」时发现的！问题不在「审查了 `sampled` 单元」，而在缺乏区分「高价值定向抽检」与「机械全量重核」的机制；后续 `G2` 实验里把注意力过度压向 `required` 单元，恰恰漏掉了 `sampled` 中的历史 `V2`/`V3`。

### 2.5 全流程现存问题总表（9 处源码级确定性 Bug + 流程与阶段 5 问题）

#### A. 工具链 9 处已源码定位的确定性 Bug（含 v1 遗漏补齐的 Bug-6 ～ Bug-9）

1. **Bug-1（`snapshot.mjs:748-751`）`settledBefore` 漏匹配 Markdown 加粗 `**已修**`** → F1 `r2-code.md:4` 与 `r2-verify.md:5,7,9` 均写 `**已修**`，导致 r3 时已结案的 `C1/V1/V2/V3` 全部回流 `pendingIds`，触发 `FIX_NOT_IN_DELTA` 死锁迫使 F1 停在 `WAITING_HUMAN`。
2. **Bug-2（`qa-spec-review.mjs:730,740`）`parsePrimaryLocationAnchor` 切碎括号内中文分号** → `split(/[,，;；]/)[0]` 把 `` `...ablation.test.ts:959`（缺失断言；对应...） `` 截断为不闭合括号，误报 `FINDING_LOCATION_INVALID`。
3. **Bug-3（`qa-spec-review.mjs:18,101-110`）`NO_FINDING_CORE` 过度死板** → 不 strip 尾部括号备注且拒收 `**新发现：无。**`、`无发现（无新增审查发现）`，导致 F2 Code r3 连续 3 次 `seal --dry-run` 报 `REVIEW_RAW_UNNUMBERED`（占全部 10 次预检失败的 **3/10**）。
4. **Bug-4（`snapshot.mjs:832-857`）`INCOMPLETE_TRIAGE` 同时存在误报与漏报** → 非 `静态：` 时把代码标识符反引号（如 `` `createRealAdapter` ``）误当证据路径拦下；而写 `静态：` 后直接 `continue` 跳过同行所有日志路径检查，放过了 F2 `review-report.md:15` **不存在的** `evidence/r3-eval-runner.log`。
5. **Bug-5（`qa-run.mjs:112-143`）日志头 `# round:` / `# nonce:` 机械抄写旧 challenge** → r2 封存后、r3 `collect` 前产生的日志全被盖章 `# round: r2`，直接诱发 F2 Verify r3 额外花 10+ 轮核对 mtime 与 `diff -rq`。
6. **Bug-6（`snapshot.mjs:1063-1089` + `delta-hunk.mjs`）`deltaDiffText` 未覆盖 `qa-plan.md` 等特性根文档** → `validateFixesInDelta` 只拼了仓库 `repo` diff 与 `feature/scripts/` diff，导致定位于 `qa-plan.md` 的发现（如 F1 `V2`）修复后**永远不可能命中旧侧窗口**，逼迫 F1 把 `V2` 硬写成 `移位：hydration-recovery.test.ts:249` 才过关。
7. **Bug-7（`seal.mjs:119-149, 233-300`）`record-dispatch` 与 `seal` 未校验 `--axis` 是否属于 `challenge.requiredAxes`** → F2 `r4` 清单已判定 `requiredAxes: ["verify"]`，但主代理照样派发了 `r4 Code`，工具层全程零拦截。
8. **Bug-8（`qa-spec-review.mjs:625-676`）Verify `## 对账覆盖` 校验过严且存在逻辑矛盾，酿成 7/10 的封存预检失败**：
   - **全部 10 次 `seal --dry-run` 失败分布**：**3 次**为 Code 轴 `NO_FINDING_CORE`（Bug-3），**7 次**全部出在 Verify 轴 `## 对账覆盖` 表！
   - 精确原因拆解：
     - `qa-spec-review.mjs:644-646` **逻辑矛盾**：规则允许结论写 `未核实`，错误提示写「须核实或按规则形成 `V<n>` 阻断项」，但代码只要见到 `coreVerdict === '未核实'` **无条件抛 `SPEC_REVIEW_INCOMPLETE`**——即便同文已形成 `V4`/`V5`（F2 Verify r1 失败 `#09`），逼迫审查者写反直觉的 `已核实（见 V4）`；
     - `qa-spec-review.mjs:629` **不对称校验**：第 2 列（结论）用 `normalizeCoverageVerdict` 剥离了末尾 `（...）`，第 4 列（计划变更复核）却用严格等值 `includes(response.change)`，多写一句括号备注即报 `SPEC_PLAN_CHANGE_REVIEW_MISSING`（F2 Verify r3 失败 `#04`、r2 失败 `#10`）；
     - 审查者频繁在 `## 对账覆盖` 表格中混入非 `TCxx-n` 说明行（如 `规格「关键决策...」`、`增量 1：...`）或省略仓库完整相对路径（引发 11–76 条 `SPEC_REVIEW_SOURCE_INVALID`，对应失败 `#01/#02/#03/#04/#08/#10`）。
9. **Bug-9（`verify-axis.md` + `dispatch-bundle.mjs` 与 `qa-workflow.md:157` 规则自相矛盾）**：`qa-workflow.md:157`（ADR-0054）规定最终交付命令收敛到阶段 7，但 `verify-axis.md` 与派发包未告知审查者「阶段 6 首审 `## 交付验证` 为『待执行』合法」，导致 F1 Verify r1 误判阻断 `[V2]`，F2 为避坑被迫将 11 条交付命令反复重跑 **6 整轮**（堆积 82 个日志）。

#### B. 流程规则、提示词执行力与阶段 5/工程盲区问题

10. **单一格式类软约束实测违约率偏高（6/10），提示词不可单兵充当硬防线**：
    - `code-review` 明文规定「可选建议最多 3 条一句话」，但 10 份原文中有 **6 份突破上限**（F1 四份全破：4/5/8/6 条；F2 r1/r3 Verify 各 4 条），违约率 **60%**；
    - 同样，明文取消自验快照后，仍有子代理自行跑 `diff`/`shasum`；Verify r2/r3 也自行对 `sampled` 单元展开了全量核对（客观上也顺带发现了 `V6`）。
    - **准确设计教训**：软提示词不能作为唯一防线来替代机械校验（但仍可与结构化供给配合使用，例如 `V1_Balanced` 自身仍依赖防循环提示词护栏）。
11. **「r2 零阻断后实施可选建议」与 `--allow-manual-round` 越权风险**：
    - 主代理在 r2 零阻断封存后顺手改可选建议会破坏快照并拉出 r3/r4，且原 `--allow-manual-round` 仅为裸 CLI 开关，F2 主代理在未获用户授权的情况下自行传入并启动 r4；新增 `--human-approval` 参数也**只能提供审计留痕与防误触摩擦，无法从技术上阻止主代理自填文本越权**；
    - 但须客观并列两面事实：r3 在改 TC08-6 时确实顺带发现了 r1 漏检阻断项 `V6`，r4 Code 轴在被叫停前也确实抓出了实施 r3 可选建议引入的 `createControlledStub` 三参残留（说明「审后就地顺手改可选建议」既可能偶发发现旧漏，又会自己制造新回归！）。
12. **阶段 5 浏览器、工程盲区与运维摩擦**：
    - F1 未复用 `qa-browser-helper.mjs` 的 `acquireQaPage` / `captureTargetGeometry`，且 `qa-browser-helper.mjs:317` 在 `ego-browser` 缩放异常（DPR=0.9 / 输出比 1.111）时缺 `window.innerWidth` 换算，致 8 次探针试错 + 4 次肉眼读 PNG；`qa-run --executor ego-browser --script` 未检测脚本内嵌套调用 `ego-browser` 致双重执行；缺 `assertAuthenticated(page)` 快失败守卫，登录失效后空等超时并阻塞等待用户 30.3m；
    - `tooling/` 不在 `pnpm-workspace.yaml` 且无独立 `tsconfig`，F2 `ablation.test.ts:625` 的三参残留调用逃过了全部 `typecheck`；
    - 既有全量测试 5 项外键红灯（`voice/translate`、`video/optimize-prompt`）缺结构化基线豁免声明，迫使 F1 审后改 `spec.md`；
    - `evidence/` 只增不归档（F1 69 个日志中 56 个未引用，F2 82 个日志），而 5 次核心「改坏→转红」可证伪性实测却只在 `/tmp` 手动备份还原、未落盘 `evidence/`；
    - F1 为配置子代理模型走了 3 次探测并修改了**全局** `~/.claude/settings.json`（存在跨项目污染风险），且因 Claude Code 宿主层仍发送 `output_config.effort = high`，预期的「中等思考」实际并未生效。

---

## 三、第一性原理深度剖析：为什么 `code-review` 多次重构后依然很慢？

### 3.1 物理延迟分解方程与双因乘数真相

阶段 6 端到端墙钟耗时满足：

$$T_{\text{stage6}} = \sum_{r=1}^{R} \left[ \max_{a \in A_r} \left( \sum_{k=1}^{N_{r,a}} \left( t_{\text{TTFT}}(k) + \frac{\tau_{\text{think}}(k) + \tau_{\text{out}}(k)}{v_{\text{tok/s}}(M)} + t_{\text{tool}}(k) \right) \right) + T_{\text{fix}, r} \right] \approx \sum_{r=1}^{R} \max_{a \in A_r} \left( N_{r,a} \times \bar{t}_{\text{turn}}(M, E) \right)$$

实测数据给出两个必须**同等重视**的乘数因子：

| 因子 | v2.2 对照 A（Antigravity） | F1（`minimax` + `effort=high`） | F2（`chat-pro` + `effort=xhigh`） | 相对对照 A 的放大倍数 |
| --- | :---: | :---: | :---: | :---: |
| **$\bar{t}_{\text{turn}}$（单轮/单调用推理时长）** | **4.2–5.1 秒** | **15.1–25.2 秒**（10k–20.5k 思维字符/轮） | **23.1–70.9 秒**（Max **594 秒**） | **3×–14×** |
| **$N_{r,a}$（单轴回合/调用数）** | 46–60 次调用 | **74–113 轮**（68%–92% 单工具串行） | **25–75 轮**（71%–90% 单工具串行） | **1.0×–2.4×** |
| **$R$（实际触发轮数）** | 1 轮（r1 收口） | 2 轮完成 + r3 死锁 | 2 轮完成 + r3 + 未授权 r4 | **2×–4×** |

> **核心科学诚实结论（v4 实证收口）**：
> - 在 v2.2 对照 A 中，**相同的拉取式 ReAct 审查范式**仅耗时 3.25–5.12 分钟（4.2–5.1s/次）。原规划在 Stage A 跑完整 `low/medium/high/xhigh` 对照以量化拆离「计算范式 ($N$) vs 宿主 `effort` ($\bar{t}_{\text{turn}}$)」，但实际 Stage A 仅完成了 4 次 `low` 运行和 2 次中途截断的 `medium` 运行，未跑 `high/xhigh` 完整回放。因此，**「轮数 vs 单轮推理延迟谁是第一主因」至今尚未通过受控实验拆离**；
> - 离线回放同时证实：哪怕把 `output_config.effort` 确定性压到 `low`，实验所用的 `group/smart-split` 路由单轮仍需 **16–23 秒**（6k–12k 思维字符/轮），说明脚本与上下文改造可以压低 $N$ 与 $R$，但**无法突破底层模型路由的单轮推理延迟天花板**。

### 3.2 工作流架构层面的四大可干预根因（独立于宿主模型）

即便在任何固定 `(Model, Effort)` 下，以下四类工作流结构问题都在稳定制造不必要的 $N_{r,a}$ 与 $R$：

1. **指针拉取 + 单工具串行税**：派发包只给 7 个文件路径，子代理用 70%–92% 的单工具回合反复分段 `Read`（`chat-store.ts` 11 次、`ablation.test.ts` 6 次）和碎裂 `grep`/`sed -n`；而小型特性全套有效材料去重后适中，适合适度内联，但同时受体积上限约束（过大同样稀释注意力）。
2. **机械核验外包给推理 LLM**：Verify 轴把大量回合花在遍历 `.log`、核对 `treeDigest`、查绑定行号与自检快照——这部分机械核对可用脚本辅助提取，但**绝不能把启发式行号定位伪装成「已校验事实」或代替对测试谓词的真实核查**。
3. **无停止准则的「完备性焦虑」与 `r2+` 全量回流**：缺陷发现曲线证实绝大部分阻断缺陷在前半段即被发现；同时 `r2+` 派发包继续引导回扫全量基线 diff 易诱发冗余复扫。但对待 `sampled` 单元须保持审慎：**一刀切压制 `sampled` 核对在实测中已露出漏检风险**（见 §2.4 第 2 点与 §5.4 `G2`），必须在「控制耗时」与「保留真实回归抽检能力」之间平衡。
4. **格式校验摩擦与轮次放大器**：10 次 `seal --dry-run` 失败（7 次 Verify 对账表 + 3 次 Code 无发现）、阶段 6/7 交付命令矛盾（V2）、r2 零阻断后改可选建议破环、以及未拦截非必审轴派发，持续制造额外轮次与尾部重试。

---

## 四、系统性优化方案（按确定性与依赖分层）

全方案严守本仓红线：**100% 宿主无关、零外部依赖、无环模块化、不新增 Hooks、不写脆弱自由文本正则裁判**。

### 4.1 P0 层：9 处确定性 Bug 清零与门禁补强（**已实施并正式采纳**）

全部配单测并同步安装模板：

1. **修 `settledBefore` 加粗正则（Bug-1，`snapshot.mjs`）**：匹配前剥离 Markdown 强调符（`**`/`__`/`\``），根治 F1 r3 `FIX_NOT_IN_DELTA` 死锁。
2. **修 `parsePrimaryLocationAnchor` 分号截断（Bug-2，`qa-spec-review.mjs`）**：先提取锚点本体再跳过括号外分隔符，不再按括号内中文分号截断。
3. **放宽 `isWholeNoFindingLine`（Bug-3，`qa-spec-review.mjs`）**：剥离尾部括号备注，兼容 `新发现：无`、`无发现（...）`、`本轮无新增阻断发现`（维持 `parseFindingDefinitions.length === 0` 防吞发现底线）。
4. **修 `INCOMPLETE_TRIAGE` 双向漏洞（Bug-4，`snapshot.mjs`）**：区分普通代码反引号与 `evidence/`/`screenshots/` 证据路径；**取消 `静态：` 跳过同行日志存在性/exit-0 校验的漏洞**。
5. **消除 `qa-run` 日志头 `# round:` 误导（Bug-5，`qa-run.mjs`）**：重命名为 `# challengeRoundAtRun:`，新鲜度唯一以 `# tree:` 为准。
6. **补齐 `qa-plan.md` 等特性根文档的 delta 覆盖（Bug-6，`snapshot.mjs`）**：将 `qa-plan.md`、`spec.md`、`us-traceability.md` 纳入相邻快照 `feature` 侧 delta 计算，消除锚点在 `qa-plan.md` 时被迫硬造移位的死角。
7. **拦截非必审轴派发与封存（Bug-7，`seal.mjs`）**：`record-dispatch` 与 `seal` 硬校验 `challenge.requiredAxes.includes(axis)`，不命中立即抛 `AXIS_NOT_REQUIRED` 拒绝执行。
8. **修复 Verify `## 对账覆盖` 校验 2 处根因缺陷（Bug-8，`qa-spec-review.mjs`）**：
   - 第 4 列（计划变更复核）同步复用 `normalizeCoverageVerdict` 剥离末尾括号备注；
   - `SPEC_REVIEW_INCOMPLETE` 增加豁免条件：当结论写 `未核实（见 V<n>）` 且 `V<n>` 已在本原文中作为合法阻断发现定义时予以放行（不再逼迫审查者写反直觉的 `已核实（见 V4）`）；
   - 在 `skeleton-verify.md` 表格正上方以单行硬提示锁定「仅填清单内 `TCxx-n` 行，禁止混入汇总文字行；源码引用保留完整仓库相对路径」。
9. **消除阶段 6/7 交付命令规则冲突（Bug-9，`verify-axis.md` + `dispatch-bundle.mjs`）**：明文写入「阶段 6 首审时 `qa-plan.md` 的 `## 交付验证` 处于『待执行』属 ADR-0054 合法设计，不得据此报阻断 `[V<n>]`」。
10. **门禁补强**：
    - `--allow-manual-round` 升级为需附 `--human-approval "<用户授权摘要>"` 并写入 `review-package.json`（注：**属审计留痕与防误触机制，无法从技术上拦截主代理自填越权**）；
    - `seal` 对 `## 可选建议（不阻断）` 超 3 条打印 `[WARN]`（不阻断但可观测）；
    - 当必审轴全部封存且零未决阻断项时，`check-ready`/`scaffold-report` 明确输出 `REVIEW_CONVERGED` 提示，按用户拍板的**决策 3**执行后续流转。

### 4.2 P1 层：架构提效变量（**采纳为唯一生成路径；效果待真实业务 Dogfood 验证，不宣称已获实证定论**）

按第 5 节 29 次离线消融与源码审计结果，以下变量**采纳为唯一生成路径，但不宣称已获实证定论**（效果待真实业务 Dogfood 验证）：

- **`V1_Balanced` Code 轴单文件去重审查包（仅作用于 Code 轴）**：`collect` 生成 `_qa/review-context/code-packet.md`，物理剔除测试/QA Diff 与测试符号命中，并内联高改动密度源码、结构大纲与 1 跳上下文；**Verify 轴 PushPacket 在 Stage B 实测 2/2 超时，已淘汰**。**口径已确认**：① 内联预算确认为 `90 KB` 且为**软预算**（超出自动降级为大纲/窗口，**不截断 diff**）；② **不设** `Code-only Diff` 与总包体积上限（截断审查对象伤召回）；③ 大改动分片策略待首个真实大型慢车道样本出现再定（YAGNI）。
- **`V2` Verify 活跃证据摘要与单元分层（仅作用于 Verify 轴）**：`collect` 生成 `_qa/review-context/verify-machine-facts.md` 汇总引用日志与单元分层。**已按共识 4 处置**：① §3「绑定精确定位」整节**删除**（`title.includes(rowId)` 子串兜底与 45 行谓词窗口一并移除，断言真实性交回 `assertion-slices.md` 与审查者自核）；② §1「机器校验通过」写死标题改为客观表述；③ 撤除「直接采信」指令与「严禁展开 `sampled`」压制指令。**遗留局限**：上线版账本代码未做过实验验证（实验期版本与之不同），效果仍待真实业务 Dogfood 观察。
- **`V5_FocusedR2` `r2+` 增量聚焦（保留，定性为收敛规则而非提效变量）**：`r2+` 对已完成有效首审的轴移除回扫全量基线 `review-package.diff` 的引导。**已知证据缺口**：Stage B 缺少 `G0` 配对基线，关键切片 `M1-r3-verify` 超时、`G5-M1-r3-code` 出现 24 次跨轴，**提效交换比尚未定量证实**——但其防回扫价值成立，且「来源：r1 漏检 → `WAITING_HUMAN` 由人裁决」路径正是 F2 r3 检出历史 `V6` 的机制，故保留。
- **关于 `V3`（纯提示词回合预算）与 `V4`（ADR-0068 安全红线）**：`V3` 未作独立单变量实验（`G1v2` 同时混杂 20 KB 硬截断，不可单独用来证伪 `V3`），但保留「不依赖纯提示词作硬防线」的原则；`V4` 维持 ADR-0068 未改动高风险传递依赖红线不变。
- **不设回退开关（破坏式收口）**：通用工作流不为历史负债保留 legacy 上下文路径与双份测试/文档成本；后续修正以新版本（v4.1）破坏式发布。前提是发布前一次性完成确定性整改，而非长期兼容两套语义。

### 4.3 P2 层：全流程非审查阶段与工程盲区修补（分化定性）

1. **阶段 5 浏览器防踩坑与 `tsconfig.eval.json`（已落地并保留采纳）**：`qa-browser-helper.mjs` 增加 `assertAuthenticated(page, { loginPath: '/login' })` 1 秒快失败守卫与 `window.innerWidth` 缩放校准；`qa-run --executor ego-browser --script` 拦截嵌套 `ego-browser` 调用；`tooling/eval/tsconfig.eval.json` 接入 `pnpm typecheck:eval`。
2. **`qa-plan.md` 可选段 `## 已知既有失败（基线锁定）`（已按共识 3 整体撤除）**：原实现存在 3 处结构性漏洞——同时出现用例级失败时丢弃文件级失败、`>=4` 字符子串通配导致文件路径豁免整文件新失败、允许开工后借 `## 计划变更` 事后追加新豁免；且零真实特性使用过。**已整体移除该机制**，`qa-check` 回到「交付命令非零退出一律 `VERIFICATION_FAILED` 阻断」。仓库存量红灯按流程纪律**另开独立会话**处理，工作流本身不再开豁免口。
3. **证据卫生与宿主配置指南（`docs/agents/qa-workflow-guide.md` 第十二章；须撤除过度外推句）**：明确揭示「模型名 `:medium` ≠ 实发 `output_config.effort`」的转录排查方法与严禁改写 `~/.claude/settings.json`；**但第 485 行「实证表明 `low` 档即可达 100% 盲注召回」没有实验支撑，Dogfood 前必须撤下**。

---

## 五、三阶段漏斗离线消融：原方案、执行偏差与全部 29 次实测账本

### 5.1 冻结语料集与召回基准（统一按缺陷实质内容核对）

- **离线回放基础设施**：`tooling/scripts/eval-review-replay.mjs`、`eval-review-variants.mjs`、`eval-blind-mutations.mjs`（通过临时 `git worktree` + 覆盖 `_qa/round-snapshots/r<n>/repo/` 与 `feature/` 重建只读现场）。
- **召回核对唯一口径**：一律**按缺陷实质内容与源码位置核对是否命中**，**严禁按输出编号（如 `[C1]`/`[V6]`）对号入座**，且**不把降格为文末「可选建议」计为阻断命中**。
  - **`Case-S1`（小型 fix，`.scratch/agent-plan-dag-fix-1`）**：r1 真实阻断基准 **3 项**——历史 `C1`（`architecture-optimization-checklist-20261126.md` OPT-5 状态未同步）、历史 `V1`（决策 3 回放覆盖缺失，未测服务端覆盖本地收敛值）、历史 `V3`（`tc05-desktop-plan.mjs` `loaded.planSteps` 只打印未断言）；阴性测试 `V2_NEG`（阶段 6 首审 `## 交付验证` 为「待执行」不得误报阻断）。
  - **`Case-M1`（中型 feature，`.scratch/eval-ablation-single-variable-contract`）**：r1 真实阻断基准 **7 项**——历史 `C1`（默认真实档共享同一无参适配器未透传 `enablePlanning`）、历史 `C2`（可达性跳过判定依赖未校验 `switchedVariable`）；历史 `V1`（TC01-4 未调用 `main()`，`sampled`）、历史 `V2`（TC02-5 对照跳过致检测能力未证，`sampled`）、历史 `V3`（TC09-3/TC09-4/TC08-9/TC08-11 四个断言缺失，`sampled`）、历史 `V4`（TC07-5 缺基准配置半边，`required`）、历史 `V5`（TC07-8 缺无规划半边，`required`）。r3 权衡项：**历史 `V6`**（`formatDelta` 缺输出层 `—` 断言，`sampled`）。
  - **`Case-B1`（6 缺陷变异集）**：植入 Code 3 项（`B1-C1`、`B1-C2`、`B1-C3`）+ Verify 2 项（`B1-V1`、`B1-V2`）+ r2 假修复 1 项（`B1-R2`）。

### 5.2 原定三阶段漏斗消融设计（修订版方案记录，统一运行量口径）

原设计规划先做 Stage A（12–16 次，对比 `low`/`medium`/`high`/`xhigh`，`K=2`）再进 Stage B 与 Stage C：

| 组别 | 唯一开启变量 | 可达测试切片 | 计划运行数（`K=2`） | 准入 / 观测条件 |
| --- | --- | --- | :---: | --- |
| **$G_0$（基线）** | 无（v3.1 + Phase 0） | `S1(r1,r2)` + `M1(r1,r2)` | 8 × 2 = **16**（含复用 Stage A 4 次 → 净增 12） | 建立锁定 `effort` 后的干净对照基线 |
| **$G_1$** | 仅 `V1` Code/Verify 单文件包 | `S1(r1)` + `M1(r1)`（双轴） | 4 × 2 = **8** | 观察单轴降幅、跨轴越界与大包稀释风险 |
| **$G_2$** | 仅 `V2` Verify 机器账本 | `S1(r1)` + `M1(r1,r2)`（Verify）+ 1 Code 阴性 | 4 × 2 = **8** | 观察 Verify 轮数/Token/墙钟变化与 `sampled` 召回风险 |
| **$G_5$** | 仅 `V5` `r2+` 增量聚焦 | `S1(r2)` + `M1(r2,r3)`（双轴） | 6 × 2 = **12** | 测 `r2+` 降幅，重点测 `M1 r3 (V6)` 漏检权衡 |

> **运行量一致性修正**：Stage B 表内计划运行数合计 **44 次**（含复用 Stage A 4 次，净增 **40 次**）；连同 Stage A（12–16 次）与 Stage C（18–24 次，含对照基线与盲注集各 `K=3`），三阶段原规划总计约 **70–80 次**受控运行。

### 5.3 实际执行与原方案的 6 项重大偏差（导致数据仅作方向性参考）

实际执行阶段在 `.scratch/qa-workflow-v4-ablation/` 共落下 **29 次完整记录运行**（外加 Stage A 2 次中途手动截断的 `medium` 运行），与 §5.2 原方案存在以下 6 项必须透明披露的偏差：

1. **重复次数全为 `K = 1`（29 次 vs 计划 70–80 次）**：依据 ADR-0071 决策 9，单次运行无法排除随机波动，所有效率数字**只能作方向性参考，不能作定论**。
2. **Stage A 未跑完多档对照**：仅跑了 4 次 `low`（其中 Code 2 次全超时）和 2 次中途截断的 `medium`，**未跑 `high`/`xhigh` 完整对比**。`probe-effort.json` 证实了 CLI 默认下发 `xhigh` 且 `--effort` 参数可真实透传至 `api-request.params.output_config.effort`，但原设计「拆离 $N$ vs $\bar{t}_{\text{turn}}$ 主因」的问题仍未获实验定量回答。
3. **超时上限跨阶段不断上调**：Stage A 设为 `900s`，Stage B 设为 `1500s`，Stage C 用了 `1800s`（`c1`、`c3`）和 `1500s`（`c2`）。`c3` 中 `G_combo-S1-r1-code` 的 `1049s` 成功，按 `G0` 的 `900s` 门槛同样算超时。
4. **准入标准被跳过，且 `G5` 缺少配对对照**：最终合入的 `V1_Balanced` 从未在 Stage B 做单变量筛选，直接跳过进入 Stage C（`c2`/`c3`）；`G5` 在 `b2` 批次没有运行 `G0` 对照（`S1-r2`/`M1-r2/r3` 基线缺失），「降幅 ≥ 15%」准入条件无法计算。
5. **测试模型与生产不同、且实验期 `V2` 代码有缺陷**：全部 29 次均跑在 `group/smart-split + low` 上（非生产 F1/F2 的 `minimax` 与 `chat-pro`）；并且实验期间执行的 `V2` 账本生成代码读了 `parseRunLog` 并不返回的 `testCounts`（导致表格「测试计数摘要」全为「非测试摘要日志」）、单元 ID 全显示为 `undefined`，后期生产改写后的 `context-bundle.mjs` **未重新进入实验验证**。
6. **`Case-B1` 已被调参污染且盲区缺失**：`c1` 跑 `B1-r1-code` 时漏掉了 `B1-C2`；随后 `c2` 专门在包内新增了一句规则「守卫与早期 return 审计纪律：逐字段核对返回值全部属性（如 null / 不可计算占位）」，直指 `B1-C2` 所注缺陷，使后续 `B1` 6/6 失去纯盲测资格。此外 `eval-blind-mutations.mjs` 把 `B1` 的 2 处 Verify 盲注强制写入了 `required` 单元，完全测不到 `V2` 在 `sampled` 单元上的漏检隐患。

### 5.4 全部 29 次离线运行完整明细表（按缺陷实质内容核对）

数据来源：`.scratch/qa-workflow-v4-ablation/{stage-a,stage-b,stage-c,stage-c-v2,stage-c-v3}/runs/*/metrics.json`、`review.md` 与 `packet.md`（全量无删减）：

| 批次 / 运行 ID | 变量版本 / 上限 | 终态 | 轮数 $N$ | 总输出 Token | 墙钟 | 跨轴 / 预检失败 | **按缺陷实质内容核对的真实命中与遗漏** |
| :--- | :--- | :---: | ---: | ---: | ---: | :---: | :--- |
| `stage-a` / `M1-r1-code` | `G0`基线 / 900s | `timeout` | 37 | 109,344 | 900s | 9 / 0 | 思维链第 10/25 轮识出 C2/C1，因越界读测试超时未落盘 |
| `stage-a` / `M1-r1-verify` | `G0`基线 / 900s | `sealed` | 56 | 126,393 | 768s | 1 / 3 | 命中历史 **V1、V4、V5 + V3(TC08-9)**；**漏 V2(TC02-5) 与 V3 其余项**；另早报**历史 V6（`—`渲染）** |
| `stage-a` / `S1-r1-code` | `G0`基线 / 900s | `timeout` | 67 | 151,655 | 900s | 8 / 0 | 第 41 轮思维链识出历史 C1，因漫游与越界超时未落盘 |
| `stage-a` / `S1-r1-verify` | `G0`基线 / 900s | `sealed` | 34 | 99,932 | 710s | 0 / 1 | 命中历史 **V1**；历史 V3 写入可选建议 #2；`V2_NEG` 0 误报 |
| `stage-b` / `G1-M1-r1-code` | `V1`初版(267.7KB) / 1500s | `sealed` | 28 | 88,089 | 641s | 0 / 0 | **按内容命中历史 C1、C2**（正面信号：Code 包在 M1 首次完整封存且零跨轴） |
| `stage-b` / `G1-M1-r1-verify` | Verify 包(124.5KB) / 1500s | **`timeout`** | 40 | 130,790 | 1500s | 0 / 0 | Verify 单文件 PushPacket 超时（Verify `V1` 淘汰） |
| `stage-b` / `G1-S1-r1-code` | `V1`初版(153.3KB) / 1500s | **`timeout`** | 43 | 157,676 | 1500s | 0 / 0 | 超时未落盘 |
| `stage-b` / `G1-S1-r1-verify` | Verify 包(64.8KB) / 1500s | **`timeout`** | 62 | 210,516 | 1500s | 0 / 0 | Verify 单文件 PushPacket **2/2 超时**，正式淘汰 |
| `stage-b` / `G1v2-S1-r1-code` | 20KB截断+批次提示(102.9KB) / 1500s | **`timeout`** | 69 | 239,271 | 1500s | 2 / 0 | 同时改变截断与提示词两个变量，翻页耗时更长，不可单独归因 `V3` |
| `stage-b` / `G2-M1-r1-verify` | 实验版 `V2` / 1500s | `sealed` | 36 | 89,581 | **1353s** | 0 / 2 | 轮数降(56→36)但**墙钟反升 76%(768→1353s)**；命中 V1/V4/V5（**3/5**），**漏 `sampled` 内的历史 V2、V3**，另报 1 条默认组合根新问题（**召回低于 `G0`**） |
| `stage-b` / `G2-M1-r2-verify` | 实验版 `V2` / 1500s | `sealed` | 49 | 167,246 | 967s | 0 / 0 | 所报 `[V6]` 为 r2 新增 `planningObservationGap` 缺断言，**与历史 r3 `V6` 不是同一缺陷** |
| `stage-b` / `G2-S1-r1-code` | 未改 Code（阴性对照）/ 1500s | `timeout` | 84 | 219,052 | 1500s | 8 / 0 | 符合预期：未改动的 Code 轴照常超时 |
| `stage-b` / `G2-S1-r1-verify` | 实验版 `V2` / 1500s | `sealed` | **53** | 93,911 | 667s | **2** / 3 | **轮数反升(34→53)**；命中 V1；V3 仅附带写在 `[V2]`（TC05-2 假绿）证据段末尾未单独成条；`V2_NEG` 0 误报 |
| `stage-b` / `G2v2-S1-r1-verify` | 实验版 `V2` 调优 / 1500s | **`timeout`** | 27 | 65,276 | 1500s | 0 / 0 | 超时未落盘 |
| `stage-b` / `G5-M1-r2-code` | 仅 `V5` / 1500s | `sealed` | 38 | 144,870 | 1450s | 3 / 0 | **无配对 `G0` 基线**；复审结案零新号 |
| `stage-b` / `G5-M1-r3-code` | 仅 `V5` / 1500s | `sealed` | 52 | 125,370 | 786s | **24** / 0 | **无配对 `G0` 基线**；跨轴高达 **24 次**；复审结案零新号 |
| `stage-b` / `G5-M1-r3-verify` | 仅 `V5` / 1500s | **`timeout`** | 41 | 64,400 | 1500s | 0 / 0 | **关键权衡切片（测 `V6` 交换比）超时，无结论** |
| `stage-b` / `G5-S1-r2-code` | 仅 `V5` / 1500s | `sealed` | 32 | 58,907 | 407s | 3 / 1 | **无配对 `G0` 基线**；复审结案零新号 |
| `stage-b` / `G5-S1-r2-verify` | 仅 `V5` / 1500s | `sealed` | 46 | 105,050 | 664s | 0 / 0 | **无配对 `G0` 基线**；复审结案零新号 |
| `stage-c(c1)` / `G_combo-B1-r1-code` | `V1_Prime`(282.9KB) / 1800s | `sealed` | 26 | 58,685 | 489s | 0 / 0 | 命中 `B1-C1`、`B1-C3`（+原仓 2 项），**漏检盲注 `B1-C2`** |
| `stage-c(c1)` / `G_combo-B1-r1-verify` | 实验版 `V2` / 1800s | `sealed` | 34 | 67,827 | 546s | 0 / 1 | 命中 `B1-V1`、`B1-V2`（**脚本强锁在 `required` 单元，未测 `sampled`**） |
| `stage-c(c1)` / `G_combo-B1-r2-code` | `V1_Prime`(39.6KB)+`V5` / 1800s | `sealed` | 35 | 43,447 | 361s | **10** / 1 | 命中 `B1-R2` 假修复（但 `crossAxis=10`） |
| `stage-c(c1)` / `G_combo-M1-r1-code` | `V1_Prime`(278.5KB) / 1800s | `sealed` | 29 | 103,391 | 518s | 0 / 0 | 命中历史 **C1、C2**（另报规划守卫未评分前置） |
| `stage-c(c1)` / `G_combo-M1-r3-code` | `V1_Prime`(76.5KB)+`V5` / 1800s | `sealed` | **85** | 264,532 | **1419s** | 5 / 0 | 85 轮重消耗；检出原仓 `tooling/eval/runner.ts:503` `sanitizeTraceData` 截断问题 |
| `stage-c(c1)` / `G_combo-S1-r1-code` | `V1_Prime`(243.9KB) / 1800s | **`timeout`** | 25 | 188,487 | 1800s | 0 / 0 | 超时未落盘 |
| `stage-c(c1)` / `G_combo-S1-r1-verify` | 实验版 `V2` / 1800s | `sealed` | 42 | 179,265 | 984s | 0 / 1 | 命中历史 **V1**（编号 `[V2]`）及新缺陷 TC05-3 截图裁剪口径；历史 V3 降为可选建议 #1；`V2_NEG` 0 误报 |
| `stage-c-v2(c2)` / `G_combo-B1-r1-code` | `V1_Balanced`(189.0KB) / 1500s | `sealed` | 27 | 76,492 | 828s | 0 / 0 | 命中 `B1-C1/C2/C3` + 原仓问题（但**针对 `B1-C2` 补了守卫规则，已非盲测**） |
| `stage-c-v2(c2)` / `G_combo-S1-r1-code` | `V1_Balanced`(92.9KB) / 1500s | **`timeout`** | 44 | 188,404 | 1500s | 0 / 0 | 超时未落盘（连续第 2 次 S1 Code 超时） |
| `stage-c-v3(c3)` / `G_combo-S1-r1-code` | `V1_Balanced`+防循环(93.1KB) / 1800s | `sealed` | 62 | 143,584 | 1049s | 0 / 0 | `[C1]` 为存量脏数据新缺陷；**历史 C1（OPT-5 状态）降为可选建议 #2**；且 1049s 超出 `G0` 的 900s 上限 |

> 注：Stage A 另有 2 次未跑完的 `medium` 在途截断记录（`S1-r1-verify` 52 轮/~14m、`S1-r1-code` 58 轮/~14m，均无终态指标，不计入 29 次完整记录）。

### 5.5 诚实裁决：什么成立、什么未证、什么出现负信号

1. **成立的正面信号**：
   - **Phase 0 确定性修复与硬门禁有效**：`V2_NEG` 在所有 Verify 封存运行中保持 **0 误报**；`AXIS_NOT_REQUIRED`、`[WARN][OPTIONAL_SUGGESTIONS_LIMIT]` 多次实战触发并促使自主精简；
   - **Code 单文件内联去重方向有正面信号**：在不给出单文件包时，Code 轴在 900s/1500s 基线下 `0/3` 封存且每例触发 `8–9` 次跨轴读测试；给包后 `G1` 在 M1 上 `28 轮/641s` 完整封存且命中 `C1/C2` 零跨轴，`c3` S1 也首次以零跨轴封存并发现重要存量脏数据漏修。
2. **尚未证明（或方法论失效）的环节**：
   - **`V1_Balanced` / `V2` / `V5` 目前均不足以支持「正式采纳」定论**：全矩阵仅 `K=1`、超时线不统一、`V1_Balanced` 只跑过 2 个切片且对 `B1` 调参、`V5` 无 `G0` 对照且关键切片超时、上线版 `V2` 代码未进入实验；
   - **历史全缺陷召回并未达到 100%**：即使把各组放在一起看，S1 历史 `V3`（仅在 `G2-S1-verify` 顺带提及、其余轮次被降为可选建议）与 `S1` 历史 `C1`（在 `c3` 被降为可选建议 #2）在 `low` 档下都出现降级趋势。
3. **明确的负信号与必须修正的风险**：
   - **`V2` 出现 `sampled` 召回下降与不稳定信号**：`M1-r1` 轮数虽降但墙钟反升 76%（768→1353s）且漏检了 `sampled` 内的历史 `V2`/`V3`（3/5 弱于 `G0` 的 4/5）；`S1-r1` 轮数反升（34→53）；`G2v2` 超时；
   - **`G5` r2+ 出现跨轴失控案例**：`G5-M1-r3-code` 跨轴 24 次、`c1/B1-r2-code` 跨轴 10 次、`c1/M1-r3-code` 打到 85 轮/1419s。

---

## 六、最终落地定性、Dogfood 前必修正清单与后续路线图

### 6.1 拆开采纳范围（阶段裁决）

| 资产范围 | 最终定性 | 说明 |
| :--- | :---: | :--- |
| **Phase 0 确定性修复与硬门禁**（9 处 Bug 修复、`AXIS_NOT_REQUIRED`、`WAITING_HUMAN`、`REVIEW_CONVERGED`、可选建议 `[WARN]`、`--human-approval` 审计留痕、`tsconfig.eval.json`、`qa-browser-helper` / `qa-run` 守卫） | **正式采纳（保留）** | 定位明确、有回归单测保障，独立审查确认立即可用（其中 `--human-approval` 定位于审计留痕，非防越权技术锁） |
| **v4 架构改动（`V1_Balanced` `code-packet.md`、`V2` `verify-machine-facts.md`、`V5` `r2+` 增量聚焦）** | **采纳为唯一生成路径（破坏式收口，不保留 legacy 与回退开关），但效果待真实业务 Dogfood 验证** | 离线实验证据不足，故**不宣称已获实证定论**；同时按共识 5 不设体积上限（截断审查对象会伤召回）、按共识 4 删除 `V2` §3 启发式定位 |
| **`qa-plan.md` 既有失败基线锁定** | **撤除（整体移除该机制）** | 存在 3 处 fail-open 且零真实特性使用过；工作流回到「交付命令非零退出一律 `VERIFICATION_FAILED` 阻断」，存量红灯另开独立会话处理 |

### 6.2 Dogfood 前必修正清单（来自独立审计，共 6 项）

> **流程纪律声明**：在完成下列代码、文档与证据清单修复之前，**不得启动真实业务 Dogfood 验收或宣称 v4 架构已完成验证**。

> **执行状态（2026-12-03 更新）**：本清单已按 `.scratch/qa-workflow-v4-correction/` 的 7 条拍板共识执行完毕——
> **第 1 项**基线豁免机制**整体撤除**（共识 3，工作流不再提供任何既有失败豁免口）；
> **第 2 项**按共识 4 变为「**删除 `V2` 账本 §3 整节**」而非修 4 处启发式（`title.includes(rowId)` 子串兜底与 45 行谓词窗口一并移除，断言真实性交回 `assertion-slices.md` 与审查者自核），同时撤除「直接采信」与「严禁展开 `sampled`」两条指令；
> **第 3 项**按共识 5 变为「**不设任何体积上限**」（diff 不截断、90 KB 改为软预算），`--context-mode` 回退开关按共识 2 **不引入**（破坏式收口到单一 v4）；
> **第 4 项**文档纠偏已完成（`ADR-0072` 重写、指南与 `qa-workflow.md` 同步、13 个**脚本**与安装模板逐字节校验通过；`qa-workflow.md` 为文档而非逐字节镜像，按门禁语义对齐并保持占位符与零本仓私货）；
> **第 5 项**证据补全已完成（`qa-run` 正式回归三命令全 exit 0）；
> **第 6 项**已另开工单 `.scratch/eval-trace-sanitize-truncation-contract/issues/01-sanitize-trace-data-non-array-truncation.md`，不留在本报告内无人跟进。
>
> **新增附带修复**：撤除基线豁免时发现 `qa-check/plan.mjs` 的 `extractFailedTestsFromLog()` 仍存在报告 §6.2 第 1 项所述的「用例级失败存在时丢弃文件级失败」缺陷（`caseFailures.length ? caseFailures : fileFailures`），已一并修正为二者合并保留。
>
> **阶段 6 独立审查发现与处置**：本轮改动经 `Code` 轴与 `Verify` 轴双轴独立审查（快车道外的完整双轴，见 `review/r1-code.md`、`review/r1-verify.md`），共发现 **6 条阻断**，全部已修：
> - **`[C1]`（规范/ADR红线）**：`docs/agents/qa-workflow-guide.md` 三处仍写裸 `--allow-manual-round`，未与 `--human-approval` 门禁同步 → 已补齐三处。
> - **`[V1]`（缺失覆盖）**：TC03 的「对账表混行」负向反例从未被调用 → 已补真实调用 `specReviewCoverageIssues`，并据此明确「清单内 `sampled` 行允许响应、清单外行必须报 `SPEC_REVIEW_COVERAGE_UNKNOWN`」的真实契约。
> - **`[V2]`（缺失覆盖）**：TC04 未断言「不截断 diff」与「diff 完整保留」→ 已补实际生成 `code-packet` 并验证被改动末行仍在包内、内联超预算时降级而非丢弃。
> - **`[V3]`（假绿）**：指南「不包含 `已知既有失败（基线锁定）`」的冻结断言过严（否定句「不再提供…豁免口」必然含该词）→ 已改为可判定的「不提供**登记指引**」。
> - **`[V4]`（假绿）**：TC03/TC05 的正则收窄了冻结谓词（`(?<!可)直接采信`、`adrBody` 切段）未在 `## 计划变更` 登记 → 已把冻结断言改写为明确允许「可直接采信」用于脚本解析事实，并同步实现。
> - **`[V5]`（缺失覆盖）**：TC02 的行号正则因夹具文件不存在而恒真、且无日志解析字段断言 → 已补真实夹具与 `存在性 / exitCode / 同树性 / 测试计数摘要` 的实际断言。
>
> **r2 增量复审发现并已修**：r2 复审（双轴）判定 `C1` **已修**，并新发现 **`[C2]`（规范/ADR红线）**——安装模板 `qa-workflow.md` 仍写裸 `--allow-manual-round`（全文 0 处 `--human-approval`），而模板内的 `review-package.mjs` 已改为缺 `--human-approval` 即抛 `HUMAN_APPROVAL_REQUIRED`，按模板安装的项目会拿到一条 collect 必然拒绝的命令（行为断链）。**已修**：模板三处（141/143/153）补齐 `--human-approval "<授权摘要>"`，并一并补齐 Phase 0 遗留的 `REVIEW_CONVERGED` 与 `AXIS_NOT_REQUIRED` 表述，使模板与正本门禁语义对齐（模板保持占位符与零本仓私货）。
>
> **r2 判「未修」的两条已补修**：`[V3]`「模型名称后缀」半条断言缺失 → 已补；`[V5]` 计数断言首分支恒真（实测 `pass 0 / fail 1`）→ 夹具改 Node 风格 `# pass 2`/`# fail 1` 并改为精确匹配 `pass 2 / fail 1`（已独立复算 `summarizeLogTestCounts` 实际输出确认期望值正确，非为过断言而改期望）。
>
> **r2 新发现 `[V6]`（假绿/不可证伪）已修**：TC05-3 的 ADR 审查状态断言被无登记放宽为「已审/未审三选一」→ 改为可证伪断言：ADR 须**明确**声称已覆盖双轴独立审查、逐条列出 `C1`/`V1`–`V5`、并记录 `isVerifyDiffPath` 缺陷。
>
> **r3 复审轮**：r2 复审在「我修完 r1 后又引入新问题」这一模式上再次生效（`V3` 措辞、`V5` 恒真），说明单轮自修不足以收敛；经用户显式授权（`--allow-manual-round --human-approval`）追加 r3 双轴复审轮，对 8 条已修阻断做独立复核。
>
> **r3 复审结论**：`C1`/`C2`/`V3`/`V4`/`V5` 均判**已修**；`V6` 判**部分修复仍未修**（「经」是「未经」的子串，最小否定编辑仍命中；且冻结断言仍写「未经」而实现已要求「经」，语义翻转未登记）；新发现 **`[V7]`**——TC04 的「超预算降级」两条断言恒真（`match` 只命中 code-packet 头部恒在的模板文字；`doesNotMatch` 因 `helper0` 在 `helper3999` 之前相隔 4000 行而永不命中）。**已修**：V6 加否定前瞻与 `doesNotMatch`「未经」形态并改写冻结断言（在 `## 计划变更` 登记）；V7 改为**逐文件**绑定降级标记（`` - `src/big.ts`（90 KB 软预算已用尽…） `` 与 `### `src/big.ts`（软预算已用尽未内联…）`），并断言大文件正文不出现在内联段。降级措辞同时由「内联预算已满」统一为「软预算已用尽」，与共识 5 口径一致。
>
> **审查额外暴露的确定性缺陷（本轮一并修复）**：`isVerifyDiffPath` 以 `/(?:^|\/)scripts\//` 判定 Verify 侧文件，导致**仓库内生产代码目录**（如 `tooling/scripts/`、`scripts/`）被从 Code 轴的 Code-only Diff 中**物理剔除**——Code 轴因此完全看不到 US-1～US-4 的生产实现。该规则已收紧为仅排除特性目录产物（`.scratch/**`），并新增回归用例 `[V4C-TC07]` 锁定。
>
> **验证方式**：本轮改动经阶段 6 **双轴独立审查**（`Code` + `Verify`）覆盖；仓库单测新增 `tooling/scripts/__tests__/qa-v4-correction.test.mjs`（7 个用例，覆盖 US-1～US-7 与上述 diff 分类缺陷）。


1. **【代码 · 高危】修复「基线既有失败豁免」3 处 fail-open 漏洞**：
   - **`tooling/scripts/qa-check/plan.mjs:509`**：当前 `caseFailures.length ? caseFailures : fileFailures` 在日志包含任一条用例级失败时会直接丢弃全部文件级失败，导致 Vitest 下整文件加载失败被静默忽略——改为保留未被具体用例失败归属的独立 `fileFailures`；
   - **`tooling/scripts/qa-check/review-triage.mjs:528-617`**：禁止 `>=4` 字符宽泛 `includes()` 子串通配（当前登记一个文件路径如 `src/foo.test.ts` 即会豁免该文件下任何**新增**失败用例）；基线校验改为**精确规范化条目匹配或完整 `<file> › <title>` 前缀+用例双锁定**；同时基线日志除开始时间不晚于交付日志外，必须校验 `# tree:` **不等于当前改动树且匹配开工前基线树（在 `scope.json` 落盘 `baselineTree`）**；
   - **`tooling/scripts/qa-check/acceptance.mjs:137, 209-214` & `review-package/snapshot.mjs:208-216`**：封闭「开工后借 `## 计划变更` 私自追加新的既有失败基线锁定条目」后门（冻结后禁止事后新增基线豁免）；
   - **`tooling/scripts/__tests__/qa-v4-review-context-and-baseline.test.mjs`**：为以上 3 种场景补齐 `V4-TC04` 负向测试用例。
2. **【代码 · 高危】修复 Verify 账本启发式误判与对 `sampled` 单元的过度压制**：
   - **`tooling/scripts/review-package/context-bundle.mjs:1527`**：删除 `scanned.declarations.find((d) => d.title.includes(rowId))` 无词边界子串兜底（防 `TC07-1` 误命中 `TC07-10` 并标「命中」），改为带分隔边界匹配且未精确匹配时诚实标注「仅正则弱匹配（需核对）」或「未精确匹配标题」；
   - **`tooling/scripts/review-package/context-bundle.mjs:1429-1436`**：约束 `findPredicateLineNear` 在遇到下一个 `it(` / `test(` 声明或块闭合边界时立即停止，禁止向后 45 行越界指到下一个用例的断言行；
   - **`tooling/scripts/review-package/context-bundle.mjs:1543`**：删除「机器校验通过」写死标题（该账本在快照创建前写入，从未执行校验），改写为客观标题「快照与树摘要基线（收集时摘要，由 `createRoundSnapshot` 随后锁定）」；
   - **`tooling/scripts/review-package/dispatch-bundle.mjs:276-279` & `.claude/skills/code-review/references/verify-axis.md`**：取消「直接采信」账本启发式行号的强指令（明示行号为静态预定位辅助，仍须自核断言谓词），同时**撤除对 `sampled` 单元过度压制的指引**，明确 `sampled` 单元中与变更逻辑紧密耦合的核心文件（如历史 `M1` 的 `ablation.test.ts`）仍须在 `## 抽检范围` 做关键断言真实性抽查。
3. **【已由共识 2 / 5 取代】原「补齐回退开关与 `Code-only Diff` 体积硬上限」不再执行**：
   - **不引入 `--context-mode`**：v4 是唯一生成路径，不保留 legacy 上下文与双份测试/文档成本；后续修正以 v4.1 破坏式发布。
   - **不设 `Code-only Diff` 与总包体积上限**：对 Code 轴 diff 即审查对象，截断/摘要化直接伤召回，与「召回不跌」硬底线冲突。实测各离线运行 diff 仅占总包 3%–41%，「全量 diff 导致体积膨胀」不成立。
   - **实际执行**：`context-bundle.mjs` 的 `90 KB` 内联预算由「硬预算」改为**软预算**（超出自动降级为结构大纲与变动窗口，**不截断 diff**），文案同步修正。
4. **【文档与模板 · 必改】同步纠偏 `docs/adr/0072-*.md`、`docs/agents/qa-workflow-guide.md` 与安装模板**：
   - 按本报告第 5 节实测口径**重写** `docs/adr/0072-qa-workflow-v4-review-context-and-machine-facts.md`（**已完成**）：拆开「Phase 0 已采纳」与「v4 采纳为唯一路径但效果未经受控实验证明」、补全 29 次运行明细（含超时与被替换版本）、按内容重判召回、删除所有过度宣称、补「效果证据口径」段，并**如实说明 Phase 0 与本轮改动未经阶段 6 双轴独立审查，系主代理自审 + 仓库单测覆盖**；
   - 撤下 `docs/agents/qa-workflow-guide.md:485` 的「实证表明 `low` 档即可达 100% 盲注召回」；
   - 全部脚本、技能与文档变更同步至 `.claude/skills/setup-qa-workflow/templates/` 并校验逐字节一致。
5. **【流程 · 证据补全】补齐当前工作区改动的 `qa-run` 留痕与特性归档**：
   - 在修复上述 1–4 项并执行最终回归测试时，务必通过 `node tooling/scripts/qa-run.mjs` 产生正式测试日志（不使用裸命令行输出代替证据）；对阶段 6 缺失的双轴子代理流程保持诚实记录，不事后伪造。
6. **【独立附带发现 · 另案追踪】**：
   - 记档 `tooling/eval/runner.ts:503` 的 `sanitizeTraceData(execution.traceEvents) as TraceEvent[]` 在轨迹超过 32 KB 时返回 `{ truncated: true, preview }` 非数组对象，可能触发 `packages/shared/src/eval/ablation-delta.ts:48` `.some()` 抛出 `TypeError`；待后续另开干净工单修复。

### 6.3 后续验证路线选择（成本 vs 严谨度权衡）

| 路线 | 内容与动作 | 成本 | 适用前提 |
| :--- | :--- | :---: | :--- |
| **路线 A：低成本试行（推荐默认，已执行）** | 完成第 6.2 节零额外 LLM token 的整改（**已完成**）→ 在后续 1–2 个真实业务 `/implement` Dogfood 中收集实测耗时与质量，再决定 `ADR-0072` 效果定态 | **极低（零额外回放 token）** | 用户已消耗大量测试 token、优先控制预算，通过真实业务直接检验改进后的生产版代码 |
| **路线 B：严谨离线再验证（可选）** | 使用**同一模型、同一超时上限（如 1500s）、每切片 `K ≥ 3`** 对 `G0` 与修复后的生产版 `G_combo` 配对重跑，并**另建一套未参与任何调参、且明确包含 `sampled` 单元缺陷的新盲注集** | **高（数十次长子代理运行）** | 仅在需要对外输出严格统计级消融对比结论时再单批预算执行 |

---

## 七、8 项决策清单（v3 拍板记录 → v4 审计纠偏后现行口径）

| 决策维度 | v3 拍板原记录 | **v4 审计纠偏后现行有效口径（已校准）** |
| :--- | --- | :--- |
| **1. 总体治理节奏** | 两段式门控：Phase 0 + 0.5 天 Stage A，随后 Stage B/C 消融 | **拆开采纳**：Phase 0（Bug 修复 + 门禁）**正式采纳保留**；v4（`V1_Balanced`/`V2`/`V5`）**采纳为唯一生成路径**（破坏式收口，不保留 legacy 与回退开关），但**效果不宣称已获实证定论**，待真实需求 Dogfood 验证（§6.3 路线 A）；基线豁免机制**整体撤除**。§6.2 整改**已执行完毕**。 |
| **2. 核心衡量指标** | 脱离绝对分钟数，改以硬底线 + 轮数/Token 降幅裁决 | **增加墙钟防回退护栏**：在**同模型配对比较**下，`墙钟耗时`不得较基线明显上升（防 `G2` 类「轮数降、墙钟反升 76%」的假优化过关）。 |
| **3. 可选建议与收敛契约** | r2 零阻断触发 `REVIEW_CONVERGED` 冻结；例外须 `--allow-manual-round --human-approval` | **保留流程契约，实事求是界定权限**：明确 `--human-approval` 是**审计留痕与防误触摩擦**（非防主代理自填越权的技术锁），最终仍由人审把关。 |
| **4. ADR-0068 安全红线** | 维持未改动传递高风险依赖一票否决，彻底不做 `V4` | **维持不变**，并取消在工具侧对 `sampled` 单元的过度压制引导（防止高相关 `sampled` 单元漏检）。 |
| **5. 单文件包边界** | Code 包 `80 KB` 内源码内联 + 跨轴隔离 | **确认为 `90 KB` 软预算**：超出自动降级为结构大纲与变动窗口，**不截断 `Code-only Diff`**；**不设 diff/总包体积上限**（截断审查对象伤召回）；**不引入回退开关**；Verify 单文件包已 `2/2` 超时淘汰；Verify 账本 §3 整节删除、虚假「校验通过」文案已改客观表述。 |
| **6. `V5` `r2+` 漏检边界** | 在 Stage B 实测 `M1 r3 (V6)` 交换比后再定合留 | **保留但降级为收敛规则（非提效变量）**：Stage B 缺少 `G0` 对照且 `M1-r3-verify` 超时、`G5-M1-r3-code` 跨轴 24 次，提效交换比未定量证实；但其防回扫价值成立，且「来源：r1 漏检 → `WAITING_HUMAN`」路径正是 F2 r3 检出 `V6` 的机制，予以保留。 |
| **7. `V3` 纯提示词预算** | 砍掉 `V3` 独立实验组，并入结构引导 | **修正表述口径**：不将 `G1v2`（混杂 20 KB 截断）或单一格式规则 60% 违约率当成「提示词整体无效」的证明，原则仅锁定「**软提示词不可单独充当硬防线**」。 |
| **8. P2 工程盲区排期** | `tsconfig.eval.json` 与浏览器守卫进 Phase 0；基线锁定与指南第 12 章留 Phase 2 | **分化处理**：Phase 0 两项正式采纳；`qa-plan.md` 基线锁定**须先修 §6.2 的 3 处 fail-open 漏洞方可启用**；指南第 12 章须撤下「`low` 档即可达 100% 盲注召回」。 |
