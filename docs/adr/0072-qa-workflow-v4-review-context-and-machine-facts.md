# 0072. QA 工作流 v4：审查上下文去重闭合与确定性活跃证据摘要

* **状态**：Phase 0（9 项确定性修复 + 硬门禁）**已采纳**；v4 上下文架构（`V1_Balanced` / `V2` / `V5`）**已采纳为唯一生成路径**（破坏式收口，不保留 v3.1 legacy 上下文与回退开关），但其**效果尚未经受控实验证明**，待真实业务 Dogfood 验证后定态
* **日期**：2026-12-03
* **范围**：`tooling/scripts/qa-check/{plan,acceptance,review-triage}.mjs`、`tooling/scripts/review-package/{core,context-bundle,dispatch-bundle,snapshot,seal,triage-scaffold}.mjs`、`tooling/scripts/qa-spec-review.mjs`、`tooling/scripts/qa-browser-helper.mjs`、`tooling/scripts/qa-run.mjs`、`.claude/skills/code-review/references/*`、`.claude/skills/setup-qa-workflow/templates/*`、`docs/agents/{qa-workflow,qa-workflow-guide}.md`、`tooling/scripts/README.md`
* **关联决策**：延续并深化 **ADR-0069**（正交 Code/Verify 双轴与宿主中立原则）与 **ADR-0070**（七子模块无环拆分、受控单次续传与按轴首审），保留 **ADR-0068** 静态导入闭包继承与高风险鉴权/计费红线不变

## 背景与问题成因

在 `.scratch/agent-plan-dag-fix-1`（`S1`）与 `.scratch/eval-ablation-single-variable-contract`（`M1`）真实交付复盘以及 `docs/reports/2026-12-02-qa-workflow-v3.1-retro-and-code-review-latency-first-principles.md` 系统排障中，暴露出阶段 6 独立审查的两类根因：

1. **确定性工程 Bug（9 项）与协议摩擦**：包括 `r2+` 分流已 settled 条目仍触发待复核与 `FIX_NOT_IN_DELTA` 死锁、`collect` 仅传 `--allow-manual-round` 即可无授权绕过、`REVIEW_CONVERGED` 自动收敛缺失、`qa-browser-helper.mjs` 缺登录守卫与视口裁剪边界、`qa-run.mjs` 嵌套 `ego-browser` 问题，以及 Verify 预检对「交付验证待执行」与「未核实（...，见 V<n>）」误报等。
2. **上下文供应范式低效引发的高回合数 $N$ 与思维链膨胀**：
   - `Verify` 轴缺少确定性证据摘要，子代理平均用 ~20–30 轮手工扫描 `evidence/` 下未引用历史中间日志、`shasum`/`git diff` 重复核验快照、手算 `it()/test()` 行数；
   - `Code` 轴被迫在混合 diff（含测试）中逐轮串联 `Read`/`grep` 拉取上下文，`S1`/`M1` 首审出现 `crossAxis=8~9` 与 84 轮超时。

## 采纳决策

### 一、Phase 0：确定性修复与硬门禁（已采纳）

1. 修复 9 处确定性 Bug（`settledBefore` 加粗匹配、`parsePrimaryLocationAnchor` 括号内分号截断、无发现变体、`INCOMPLETE_TRIAGE` 双向漏洞、日志头 `challengeRoundAtRun` 重命名、`qa-plan.md` 等特性根文档 delta 覆盖、非必审轴拦截、Verify 对账表两处根因、阶段 6/7 交付命令规则冲突）。
2. 门禁补强：`--allow-manual-round` 必须配 `--human-approval`（审计留痕与防误触摩擦，**非**防主代理自填越权的技术锁）、`[WARN][OPTIONAL_SUGGESTIONS_LIMIT]`、`REVIEW_CONVERGED` 自动收敛信号。

### 二、v4 上下文架构（已采纳为唯一路径，效果待验证）

3. **Code 去重闭合单文件审查包 `_qa/review-context/code-packet.md`（`V1_Balanced`）**：`Code-only Diff` 物理剔除全部测试与 QA 产物；`symbol-index` 对 Code 轴物理屏蔽测试命中并附带跨文件生产 Caller 微切片；大清单文档仅列目录、低密度大文件给结构大纲 + 变动窗口、高密度核心源码完整内联、确定性摘录 1 跳直接被调本地定义。**源码内联 90 KB 为软预算**：超出即降级为结构大纲与变动窗口，**不截断 Code-only Diff**（截断审查对象会直接伤召回）；本 ADR 不设任何包体或 diff 体积上限。
4. **Verify 活跃证据摘要与单元分层 `_qa/review-context/verify-machine-facts.md`（`V2`）**：`collect` 确定性写入 `qa-plan.md` 引用活跃日志的存在性、`exitCode`、树新鲜度、测试计数摘要与命令摘要，以及 `required`/`sampled`/`inherited` 单元分层名单。
5. **`r2+` 增量聚焦（`V5`）**：对已完成有效首审的轴在 `r2+` 移除回扫全量基线 `review-package.diff` 的引导，聚焦 `review-package-delta.diff` 与 `pendingIds`（未完成首审轴仍强制走全量基线模式）。**定性为收敛规则而非提效变量**。

### 三、破坏式收口与安全纠偏（本轮）

6. **不保留 v3.1 legacy 上下文与 `--context-mode` 回退开关**：v4 是唯一生成路径；后续修正以新版本（v4.1）破坏式发布，不维护双路径。前提是发布前一次性完成下列确定性整改，而非长期兼容历史负债。
7. **撤除「已知既有失败（基线锁定）」整个豁免机制**：`qa-check` 回到「交付命令非零退出一律 `VERIFICATION_FAILED` 阻断」。原机制存在三处 fail-open（日志含用例级失败时丢弃文件级失败、`>=4` 字符子串通配使登记一个文件路径即豁免该文件下任意新增失败、开工后可借 `## 计划变更` 事后追加豁免条目），且零真实特性使用过。`extractFailedTestsFromLog()` 作为通用失败项解析能力保留。
8. **删除 `V2` 的 §3「绑定精确定位」整节**：原实现以 `title.includes(rowId)` 子串兜底与 45 行谓词窗口**推测**断言行号，再以「直接采信」指令让审查者采信，属把启发式定位伪装成已校验事实。账本现只保留证据摘要与单元分层；断言真实性由审查者对 `assertion-slices.md` 逐条自核，静态预定位仅作辅助。
9. **撤除对 `sampled` 单元的过度压制**：原「`sampled` 禁止展开写入 `## 对账覆盖`」指令已实证有害——离线实验中 `G2` 一刀切压制 `sampled` 恰好漏掉历史 `V2`/`V3`。现改为「`sampled` 在 `## 抽检范围` 写明抽检文件名与结果，其中与变更逻辑紧密耦合的核心文件仍须做关键断言真实性抽查」；`## 对账覆盖` 仍只接受清单内 `TCxx-n` 行（混入非清单行仍报 `SPEC_REVIEW_COVERAGE_INVALID` / `SPEC_REVIEW_SOURCE_INVALID`）。
10. **`effort` 与模型档位归用户与宿主**：工作流不代选档、不下发 `--effort`、不改写 `~/.claude/settings.json`，只做文档级可观测与排查方法说明（见 `docs/agents/qa-workflow-guide.md`）。

## 效果证据口径

> 本节是本 ADR 的强制引用口径，任何引用 v4 收益的结论都必须同时声明其局限。

### 一手可核验证据

- 29 次离线回放的原始运行数据（`.scratch/qa-workflow-v4-ablation/{stage-a,stage-b,stage-c,stage-c-v2,stage-c-v3}/runs/*/metrics.json`、`review.md`、`packet.md`），含每切片真实 `api-request.params.output_config.effort`。
- `S1`/`M1` 两次真实特性的审查子代理原始转录与审查原文。
- 9 处确定性 Bug 的源码定位与修复。

### 仅作方向性参考的离线信号（不得升级为统计定论）

- **重复次数全为 `K = 1`**（29 次 vs 原规划 70–80 次），单次运行无法排除随机波动；
- 全部运行使用单一代理路由 `group/smart-split + effort=low`，与生产实际模型不同；
- 超时上限跨阶段不统一（900s / 1500s / 1800s）；
- `Case-B1` 在 `c2` 批次已被针对性调参，失去纯盲测资格，且盲注未覆盖 `sampled` 单元；
- 实验期 `V2` 账本代码与上线版并非同一份，上线版未经实验验证；
- 「轮数 $N$ vs 单轮推理延迟 $\bar{t}_{\text{turn}}$ 谁是主因」**未通过受控实验拆离**。

### 已撤回的过度宣称（不得再引用）

`S1`/`M1` **历史缺陷 100% 召回**、`Case-B1` 6/6（100%）盲注召回、Stage C 7/7 全部 `sealed`、「注意力 U 型最佳甜蜜区」、「`low` 档即可达 100% 盲注召回」。

### 验证方式声明

Phase 0 与本轮纠偏改动经阶段 6 **双轴独立审查**（`Code` + `Verify`）覆盖，审查原文见 `.scratch/qa-workflow-v4-correction/review/`。本轮审查共发现 **6 条阻断**并全部修复：

| 编号 | 类别 | 问题 | 处置 |
| --- | --- | --- | --- |
| `C1` | 规范/ADR红线 | `qa-workflow-guide.md` 三处仍写裸 `--allow-manual-round`，未与 `--human-approval` 门禁同步 | 三处补齐 `--human-approval "<授权摘要>"` |
| `V1` | 缺失覆盖 | TC03 的「对账表混行」负向反例从未被调用 | 补真实调用 `specReviewCoverageIssues`；据此确认「清单内 `sampled` 行允许响应、清单外行报 `SPEC_REVIEW_COVERAGE_UNKNOWN`」的真实契约 |
| `V2` | 缺失覆盖 | TC04 未断言「不截断 diff」与「diff 完整保留」 | 补实际生成 `code-packet`，验证被改动末行仍在包内、超内联预算时降级而非丢弃 |
| `V3` | 假绿/不可证伪 | 指南「不包含 `已知既有失败（基线锁定）`」断言过严（否定句必然含该词） | 冻结断言改为可判定的「不提供**登记指引**」 |
| `V4` | 假绿/不可证伪 | TC03/TC05 的正则收窄冻结谓词未在 `## 计划变更` 登记 | 冻结断言改写为明确允许「可直接采信」用于脚本解析事实，并同步实现 |
| `V5` | 缺失覆盖 | TC02 行号正则因夹具文件不存在而恒真；无日志解析字段断言 | 补真实夹具文件与 `存在性 / exitCode / 同树性 / 测试计数摘要` 实际断言 |

**r2 增量复审结论与新增阻断**（复审原文见 `.scratch/qa-workflow-v4-correction/review/r2-*.md`）：

| 编号 | 轴 | r2 结论 | 说明 |
| --- | --- | --- | --- |
| `C1` | code | 已修 | 指南第 76/325/445 行三处已补齐 `--human-approval "<授权摘要>"`，与正本及本 ADR 门禁一致 |
| `V1` | verify | 已修 | 三处真实 `specReviewCoverageIssues` 调用，正/反态均可证伪 |
| `V2` | verify | 已修 | 真实生成 `code-packet`，diff 末行与第二文件改动完整保留 |
| `V4` | verify | 已修 | 正则/切段与改写后冻结断言逐字对应，计划变更已登记 |
| `V3` | verify | 未修（r2 指出后已修） | 「模型名后缀」半条断言缺失 → 已补 |
| `V5` | verify | 未修（r2 指出后已修） | 计数断言首分支恒真、实测 `pass 0 / fail 1` → 夹具改 Node 风格计数并精确断言 `pass 2 / fail 1` |

| 编号 | 轴 | 类别 | 问题 | 处置 |
| --- | --- | --- | --- | --- |
| `C2` | code | 规范/ADR红线 | 安装模板 `qa-workflow.md` 仍写裸 `--allow-manual-round`（0 处 `--human-approval`），而模板内 `review-package.mjs` 已改为缺该参数即抛 `HUMAN_APPROVAL_REQUIRED`——按模板安装的项目会拿到一条 collect 必然拒绝的命令 | 模板三处（141/143/153）补齐 `--human-approval`，并一并补齐 Phase 0 遗留的 `REVIEW_CONVERGED` 与 `AXIS_NOT_REQUIRED` 表述；新增回归断言锁定「模板与正本门禁语义一致 + 两侧均无裸 `--allow-manual-round`」 |
| `V6` | verify | 假绿/不可证伪 | TC05-3 的 ADR 审查状态断言被无登记放宽为「已审/未审三选一」，两种相反状态均判 PASS，无法证伪审查状态失真 | 改为可证伪断言：ADR 须**明确**声称已覆盖双轴独立审查、且逐条列出 `C1`/`V1`–`V5` 六条编号、须记录 `isVerifyDiffPath` 缺陷 |

**r3 增量复审结论与新增阻断**（复审原文见 `.scratch/qa-workflow-v4-correction/review/r3-*.md`）：

| 编号 | 轴 | r3 结论 | 说明 |
| --- | --- | --- | --- |
| `C1` | code | 已修 | 指南第 76/325/445 行三处均补齐 `--human-approval "<授权摘要>"`，裸参数 0 处 |
| `C2` | code | 已修 | 安装模板第 141/143/153 行三处配对、裸参数 0 处，`REVIEW_CONVERGED`/`AXIS_NOT_REQUIRED` 与正本逐字对齐，占位符完整、本仓私货 0 处 |
| `V3` | verify | 已修 | 已补 `assert.match(guide, /模型(?:名称|别名)后缀/)`，与冻结措辞逐字一致，删除措辞即失败 |
| `V4` | verify | 已修 | 正则与切段与改写后冻结断言逐字对应，计划变更已登记 |
| `V5` | verify | 已修 | 夹具改 Node 风格 `# pass 2`/`# fail 1`，断言收紧为精确 `/pass 2 \/ fail 1/`（恒真首分支已删）；实测 `summarizeLogTestCounts` 对新夹具输出 `pass 2 / fail 1` 命中，旧 vitest 夹具输出 `pass 0 / fail 1` 不命中 |
| `V6` | verify | 未修（部分修复，r3 指出后已修） | 「经」是「未经」的子串，最小否定编辑仍命中；且冻结断言仍写「未经」而实现已要求「经」，语义翻转未登记 → 断言加否定前瞻 + `doesNotMatch`「未经」形态，冻结断言改为「明确声明当前为『经阶段 6 双轴独立审查』」并在 `## 计划变更` 登记 |

| 编号 | 轴 | 类别 | 问题 | 处置 |
| --- | --- | --- | --- | --- |
| `V7` | verify | 假绿/不可证伪 | TC04 新增的两条「超预算降级」断言恒真：`match` 只命中 code-packet 头部恒在的模板文字；`doesNotMatch` 因 `helper0` 在 `helper3999` 之前相隔 4000 行而永不命中 | 改为**逐文件**绑定：断言 `` - `src/big.ts`（90 KB 软预算已用尽，已降级为结构大纲与变动窗口… `` 与 `### `src/big.ts`（软预算已用尽未内联，变动区间 L\d+-\d+ …）` 两条降级行，并断言大文件正文（`helper3999`/`helper3998`）不出现在内联段 |



**审查额外暴露并修复的确定性缺陷**：`isVerifyDiffPath` 以 `/(?:^|\/)scripts\//` 判定 Verify 侧文件，导致**仓库内生产代码目录**（`tooling/scripts/`、`scripts/`）被从 Code 轴 Code-only Diff 中物理剔除——Code 轴完全看不到 US-1～US-4 的生产实现。规则已收紧为仅排除特性目录产物（`.scratch/**`），并由回归用例 `[V4C-TC07]` 锁定。

真实业务收益仍须由后续独立新会话以干净 `/implement` Dogfood 实证。

## 明确否决的备选方案

- **否决在 Verify 轴推行 `V1` PushPacket**：Stage B 实测 2/2 超时（模型反而自写脚本重算校验和）。
- **否决 `V3`（仅靠 Prompt 限制回合/批次数）独立成组**：`G1v2` 同时混杂 20 KB 硬截断与提示词两个变量，不可单独归因。原则仅锁定「软提示词不可单独充当硬防线」。
- **否决 `V4`（放宽 ADR-0068 鉴权/计费高风险依赖必审红线）**：安全红线不予妥协。
- **否决 20 KB 盲目切碎枢纽源码（`G1v2`）**：切碎核心文件只会逼出串联 `sed` 翻页而更慢。
- **否决给 Code-only Diff 或总包设置体积上限**：对 Code 轴 diff 即审查对象，截断即伤召回；实测各运行 diff 仅占总包 3%–41%，「全量 diff 导致体积膨胀」不成立。
- **否决保留 v3.1 legacy 上下文回退开关**：通用工作流不为历史负债付双份测试与文档成本。

## 发布验收状态

- **待 Dogfood 验证**：工具脚本回归测试、无环模块化约束与模板逐字节一致性校验须在每次发布前通过；实际生产端到端收益与真实耗时尚需后续在新会话通过干净的 `/implement` 业务需求完成 Dogfood 发布验收后再定态。
