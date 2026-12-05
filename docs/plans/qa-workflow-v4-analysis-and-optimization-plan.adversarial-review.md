# QA Workflow v4 优化方案 · 对抗审查与逐条销项表

> **审查对象**：`docs/plans/qa-workflow-v4-analysis-and-optimization-plan.md`（Gemini 分析，2026-12-03）
> **审查基准**：`docs/agents/qa-workflow.md`（v4 正本）、`docs/reports/qa-workflow-evolution-report.md`（45 次演进）、两份 v4 标准车道实跑完整产物（`.scratch/faq-scene-eligibility/`、`.scratch/mock-seam-fix-1/`，含 `retro-evidence.md`、`review/*.md`、`review/*.source.json`、`_qa/review-*`、`_qa/review-context/*`、`evidence/gate-*.log`）、检查器源码（`tooling/scripts/qa-check/*`、`tooling/scripts/review-package/*`）
> **审查日期**：2026-12-04
> **审查性质**：只读对抗审查。本轮未改动任何文件、未运行 dogfood 发布验收、未实测「需确认」项。

---

## 〇、总结论与销项图例

**报告的方向判断成立**：主矛盾从「阶段 6 审查失控」转向「阶段 5 验收损耗 + 门禁闭环盲区」，且 `code-review` 架构债已基本清零、不宜再大改 —— 这两点判断正确，核心数字大多可复现。

**但报告有一个系统性毛病**：把大量**已存在的机制/规范**误判成「缺失、需新增」，据此设计的 OPT 有多项在重复造轮子；另有 4 处与检查器源码、产物原件直接矛盾，2 处存在时序/规范冲突，6 处数字口径需收紧，4 项高价值问题完全未收。

### 图例

| 标记 | 含义 | 销项动作 |
| :---: | --- | --- |
| ⬜ | 待处理：Gemini 报告需据此修改 | 修改原报告对应段落，或明确驳回并留痕，然后改为 ✅ |
| ✅ | 已确认属实 / 无需改动 | 仅登记，防止后续复盘误伤 |
| ❓ | 需实测确认，方案不能写死 | 在干净会话实测后回填结论，再定 ⬜ 或 ✅ |

### 销项进度

| 类别 | 条数 | ⬜ | ✅ | ❓ |
| --- | :---: | :---: | :---: | :---: |
| A · 与源码/产物直接矛盾的硬错误 | 4 | 4 | 0 | 0 |
| B · 方案落地层面的错误 | 4 | 4 | 0 | 0 |
| C · 数字与定性口径 | 6 | 6 | 0 | 0 |
| D · 遗漏补充 | 4 | 3 | 1 | 0 |
| E · 核对属实（防误伤） | 1 | 0 | 1 | 0 |
| F · 需实测确认 | 2 | 0 | 0 | 2 |
| **合计** | **21** | **17** | **2** | **2** |

> 使用方法：按「Gemini 锚点」列定位原报告章节 / 问题号 / OPT 编号 / 决策号，核对「证据」列后修改原报告，把状态列 ⬜ 改成 ✅ 并在「销项记录」列写下处置日期与动作。

---

## 一、主销项表

### A 类 · 与源码 / 产物原件直接矛盾的硬错误

| 编号 | 状态 | Gemini 锚点 | 一句话结论 | 证据 | 建议处置 | 销项记录 |
| --- | :---: | --- | --- | --- | --- | --- |
| AR-01 | ⬜ | §四问题 3、§五 **OPT-V4.1-2** | 「acceptance 未比对冻结断言文本」不成立：机检早已存在且已逐条比对；faq 冻结断言正文逐字未变 | `tooling/scripts/qa-check/acceptance.mjs:141`（`frozenPlanIssues` 定义）、`:563`（acceptance 主流程调用）、`:190-195`（归一化后逐条比对断言正文）、`:136`（`planChangeRecorded`）、`:168`（`UNRECORDED_PLAN_CHANGE` FAIL）；`diff .scratch/faq-scene-eligibility/_qa/prechange/qa-plan.md .scratch/faq-scene-eligibility/qa-plan.md` 仅执行记录/交付验证路径不同，48 行断言一致 | **删除或重写 OPT-V4.1-2**。若要补，只能补「绑定列指向的测试源码谓词」「BLOCKED↔PASS 翻转」这两类现有比对未覆盖项，并如实说明已被 Verify 轴 V1–V5 抓到、机检边际收益有限 | |
| AR-02 | ⬜ | §五 **OPT-V4.1-3** ②、`review-package/triage-scaffold.mjs` | `scaffold-report` 在阶段 7 之前运行，拿不到最终 `gate-review-*` 状态，无法在分流表顶部写「最终门禁状态」 | `docs/agents/qa-workflow.md:148`（必审轴封存后 scaffold）、`:157`（阶段 7 交付验证在后）、`:160`（`qa-check review` 只读校验、不改写 `review-report.md`） | 改由 `qa-check review` 输出门禁汇总，或先写占位再回填；方案须写明「谁写、何时写」。`review-report.md` 变更是否计入 `qaArtifactsDigest` 见 AR-20，**不得写死** | |
| AR-03 | ⬜ | §一、§二、§四问题 3 | 「Verify 轴漏检」错配了轴：US 承诺与 BLOCKED 落差属规格一致性 / Code 轴，且 BLOCKED 证据机器里本就可见 | `docs/agents/qa-workflow.md:138`（Code 轴含规格一致性/Spec 缺失）、`:147`（Verify 阻断仅假绿/证据失真/缺失覆盖）；`.scratch/mock-seam-fix-1/review/r1-code.md`（明写「已逐条核对 US-1 至 US-4」并判无发现）；`gate-review-final-r2.log`（6 条 `ASSERTION_BLOCKED` 逐条打印）；`_qa/review-context/verify-machine-facts.md`（相关单元已列 `required`） | 归因改为「阶段 1–2 冻结期 US 可达性 + Code 轴规格一致性 + `## 规格变更` 未下调」。OPT-V4.1-3 的 US→Covers→状态交叉高亮**有价值可保留**，但应写「交人工终审 / 归 Code 轴」，删掉「要求 Verify 轴显式核对」 | |
| AR-04 | ⬜ | §三、§四问题 9、§五 **OPT-V4.1-10** ④ | `symbol-index.md` 316 字节是**预期行为**，不是「退化待排查」 | `tooling/scripts/review-package/context-bundle.mjs:448-465`（仅当 diff 命中新增/修改的**导出生产符号**才生成内容，否则固定输出 header + 一句「未提取到…」）；两特性 r2 delta 只改测试/`scripts/`/`_qa/`；`.scratch/mock-seam-fix-1/review/r1-code.md` 自证「Code-only Diff 为空」 | 改成确定性结论；**删除 OPT-V4.1-10 第④项**，§一维度表「值得核查是否退化」「顺带排查」两处一并删 | |

### B 类 · 方案落地层面的错误

| 编号 | 状态 | Gemini 锚点 | 一句话结论 | 证据 | 建议处置 | 销项记录 |
| --- | :---: | --- | --- | --- | --- | --- |
| AR-05 | ⬜ | §五 **OPT-V4.1-7**、§六 **决策 1** | 伪三选一：选项 A 基本是复述现规范；选项 B 正是 v4 已撤除的 fail-open 家族且报告自认无效 | `docs/agents/qa-workflow.md:44`（Worktree 不隔离 DB/Redis/端口）、`:110`（前置问题另开独立会话）、`:158`（非零退出一律 `VERIFICATION_FAILED`、不设豁免）；`CLAUDE.md`（默认单会话串行）；`docs/reports/qa-workflow-evolution-report.md:366`（`3bd724f` 撤除基线豁免） | 收敛为 **A + C，明确否掉 B**。另「基线落盘 `failedTests[]`」不需新造解析器 —— `tooling/scripts/README.md:82` 已写明 `extractFailedTestsFromLog()` 用途就是失败项集合解析与展示，复用即可 | |
| AR-06 | ⬜ | §四问题 6、§五 **OPT-V4.1-8**、§六 **决策 3** | 「区分当前采信 / 历史日志」的口径已存在；选项 B 自动归档会破坏证据树 | `.scratch/faq-scene-eligibility/_qa/review-context/verify-machine-facts.md` 头部（「共 7 份活跃日志；已屏蔽其余 80 份未引用历史中间日志」+ 活跃引用日志账本） | **只选 A，否 B**。理由补上：移动文件会改变 `evidenceTree` / `qaArtifactsDigest`，且与 `qa-run` 只增不减、不可覆盖特性冲突 | |
| AR-07 | ⬜ | §四问题 6、§五 **OPT-V4.1-4** | 漏 `build` 属实，但降成 `[NOTE]` 是对现规范的**退让** | `.scratch/faq-scene-eligibility/spec.md:151-161`（7 条交付命令无 `build`，`evidence/` 无任何 build 日志）；`.scratch/mock-seam-fix-1/spec.md:149`（有 `build`）、`evidence/delivery-web-build.log`；`docs/agents/qa-workflow.md:157`（含单次最终构建）、`:116`（路由/RSC/打包边界阶段 4 预跑 1 次 build） | faq 改的是 `app/api/chat/**` 路由，按现规范本就不该豁免。改为：路由/RSC/打包边界类设硬 FAIL 或强制人工豁免，纯文档/工具才给 NOTE，并覆盖 `:116` 预跑口 | |
| AR-08 | ⬜ | §四问题 5、§五 **OPT-V4.1-5** | 「冻结前下调 US」与 `:110` 冲突且等于改规格；探针对象写成「通用 LLM 余额」也错 | `docs/agents/qa-workflow.md:110`（前置问题停下、另开会话）、`:68`（`init` 后改规格走 `## 规格变更`）；faq 是** embedding 端点**欠费且 `TC09` 模型链路其实通（额度 52016→41739）；mock 是 `/api/voice/transcribe` 的 SiliconFlow 402 | 探针写成「具体 embedding / transcribe 端点最小探针」；「下调 US」必须走 `## 规格变更` + 人工裁决，**不得自动降级**；说明与 `:110` 的先后关系 | |

### C 类 · 数字与定性口径（点名但不扩大化）

| 编号 | 状态 | Gemini 锚点 | 一句话结论 | 证据 | 建议处置 | 销项记录 |
| --- | :---: | --- | --- | --- | --- | --- |
| AR-09 | ⬜ | §一「6/6 一次封存，100% 首次通过」「彻底告别失控」 | `sealAttempts:1` 只证明机械封存成功，**不是交付授权**；两特性最终门禁都不是 PASS | 6 份 `.source.json` 实测 `sealAttempts: 1`、0 续传、0 漂移（属实）；`.scratch/faq-scene-eligibility/evidence/gate-review-3.log:95`（`结果: BLOCKED` / `ASSERTION_BLOCKED`）；`.scratch/mock-seam-fix-1/evidence/gate-review-final-r2.log`（`结果: FAIL` / `ASSERTION_BLOCKED`+`VERIFICATION_FAILED`，靠人工裁决「跳过门禁直接提交」收口） | 措辞收紧为「封存首次成功率 100%」，并补一句两特性均带 BLOCKED / FAIL 终态、均未取得机器交付授权 | |
| AR-10 | ⬜ | §一、§三「极端耗时压降 90%+」 | 四个数字量纲不同，不可直接相除 | `239.6m`=阶段 6 耗时；`32.0m`=v2.2 全流程活跃（`docs/reports/qa-workflow-evolution-report.md:296`）；`17.03m`=子代理墙钟合计；`16.0m`=日历跨度 | 补同口径对照表，或只保留同口径的「封存首次成功率 0%→100%」 | |
| AR-11 | ⬜ | §三 v4 实跑 2「阶段 6 日历跨度 16.0m」 | 数字本身**没错**，但需补并行/重叠口径，否则读者会以为与三份墙钟之和 24.9m 矛盾 | r1 双轴并行（Code 358.4s / Verify 525.4s）+ r2 Verify 612.0s；r2 dispatched `13:55:17`、completed `14:05:29`，落在 `13:49:27→14:05:29` 区间内 | 补一句「r1 双轴并行、r2 与 r1 时间区间重叠，故日历跨度小于墙钟之和」 | |
| AR-12 | ⬜ | §三「`effort=max` 可把单轴拉长 3–5 倍」 | 本次两实跑无此证据，且触碰既有「思考档位归用户」约束 | 两份 retro 记录子代理模型均为 `workbuddy/hy4flash-free:high`；`5h17m` 来自另一台锁定 `EFFORT_LEVEL=max` 的宿主（`docs/reports/qa-workflow-evolution-report.md:349`），属跨样本外推 | 标注样本来源或删除；不得写成由工作流探测/强改档位 | |
| AR-13 | ⬜ | §四问题 5「两个特性都因外部上游账户欠费拖到阶段 5 才暴雷」 | mock 欠费只覆盖 **TC06**；TC05 的 11 轮是工具/可访问性限制，不是欠费 | `.scratch/mock-seam-fix-1/retro-evidence.md:47-55`（`aria-label="打开配置面板"` 与可见文本「配置」不符、ego-browser 坐标偏移、`element.click()` 的 `isTrusted=false`）；`:65-72`（probe-voice9 才抓到 TC06 的 402） | 拆开表述：欠费阻塞 = faq TC08 + mock TC06；工具限制阻塞 = mock TC05 移动端 | |
| AR-14 | ⬜ | §四问题 8、§五 **OPT-V4.1-10** ① | `TC05-4`「一用两义」作用在**脚本 `[TCxx-n]` 标记输出层**，不是 qa-plan 冻结断言行 | `.scratch/mock-seam-fix-1/qa-plan.md:116-117`（TC05-3 / TC05-4 已是两行独立断言）；`.scratch/mock-seam-fix-1/retro-evidence.md:183-186`（日志 `tc05-video-optimize-r11.log:20/:22` 出现两条同名 `[TC05-4]`） | OPT 落点改为「过程脚本标记输出不得同号承载多视口结果」，qa-plan 层无需改 | |

### D 类 · 报告 9 大问题完全未收的补充

| 编号 | 状态 | Gemini 锚点 | 一句话结论 | 证据 | 建议处置 | 销项记录 |
| --- | :---: | --- | --- | --- | --- | --- |
| AR-15 | ⬜ | §四问题 1–9（全未收） | 两次 `UNKNOWN_SCOPE_PATH` 是两份实跑都踩过的高频返工，成本极低的修复点漏了 | `.scratch/mock-seam-fix-1/retro-evidence.md:82-83`（`review-package init` 因 `screenshots/`、`scripts/` 未在 `## 计划新建路径` 声明连续失败两次）；`docs/agents/qa-workflow.md:110`（确有此规则，但模板未预填） | 新增一条 OPT：`/qa-test-planner` 模板预填 `evidence/`、`scripts/`、`screenshots/` 新建路径，或 init 前提示待声明 | |
| AR-16 | ⬜ | §六 **决策 4** | 改工作流自身有硬前置，决策 4 完全没提 | `docs/agents/qa-workflow.md:176`（发布 QA 工作流自身须干净会话真实 `/implement` dogfood 验收，未完成保持「待发布验收」、不得写成完成态）；`tooling/scripts/__tests__/qa-workflow-contract.test.mjs:1431`、`:1512`（硬编码 6 个 `qa-check/` 子模块清单与导出契约） | Phase 1 上线门槛补两项：**契约测试同步** + **干净会话 dogfood 发布验收**；在此之前不得写成「已上线」 | |
| AR-17 | ⬜ | §四问题 1 / 4 / 6、§五 OPT-V4.1-1 / -6 | 多处是「违反已有规范」而非「规范缺失」，措辞会误导实施方向 | `docs/agents/qa-workflow.md:124`（已写「凭据不得进入命令行、日志或证据」）、`:142`（冻结屏障 / mock r1 后改脚本触发 `STALE_QA_ARTIFACTS`+`SUPERSEDED`+`VERIFICATION_BEFORE_REVIEW`，见 `retro-evidence.md:89-96`）、`:38`（已有「≤5 条 / 15 分钟」整体时间盒） | OPT-V4.1-1 改写成「把已有禁令下沉为机检」，明确扫描范围（`evidence/**/*.log`、`_qa/**`、`.auth/**`，不扫 PNG）+ 脱敏占位符负向单测；OPT-V4.1-6 单 TC 熔断须写清**与整体时间盒谁优先**，否则两条规则打架 | |
| AR-18 | ✅ | §四问题 9、§五 OPT-V4.1-10 ③ | `advisor` 不可用时补一行 `[NOTE]`、不阻塞、不静默，放 Phase 3 合理，**无异议** | `.scratch/mock-seam-fix-1/retro-evidence.md:243-245`（4 次全部 `advisor failed: unavailable`） | 无需改动，仅登记 | 2026-12-04 确认属实 |

### E 类 · 核对属实（防误伤，不要改动）

| 编号 | 状态 | Gemini 锚点 | 结论 | 证据 | 销项记录 |
| --- | :---: | --- | --- | --- | --- |
| AR-19 | ✅ | §一、§三全表 | 以下数字核对属实，后续复盘**不得误伤**：`16 个阶段 / 45 次提交 / 21 份 ADR`（`docs/reports/qa-workflow-evolution-report.md:18`）、`6/6 sealAttempts: 1`（6 份 `.source.json` 实测）、`26/62.8 ≈ 42%`、`code-packet 32.4KB / 26.8KB`、`assertion-slices 45.3 / 20.8KB`、`verify-machine-facts 3.7 / 3.4KB`、`diffBytes 84.7KB / 7.0KB`、mock 子代理墙钟 `86.9+631.9+303.2 = 1022s = 17.03m`、`7 reviewUnits / 12 reviewUnits`、两特性 `requiredAxes: ["verify"]` 单轴增量复审 | 无 | 2026-12-04 逐项核对 |

### F 类 · 需实测确认（方案不得写死）

| 编号 | 状态 | Gemini 锚点 | 待确认问题 | 影响范围 | 销项记录 |
| --- | :---: | --- | --- | --- | --- |
| AR-20 | ❓ | §五 OPT-V4.1-3 ② | `review-report.md` 变更是否计入 `qaArtifactsDigest` / `evidenceTree`，从而触发 `STALE_QA_ARTIFACTS` / `SUPERSEDED` | 决定「分流表顶部写最终门禁状态」由谁写、在哪个阶段写；本轮**未确认** | |
| AR-21 | ❓ | §五 OPT-V4.1-3 ② | `scaffold-report` 阶段（阶段 7 之前）能否为尚不存在的 `gate-review-*` 写占位并回填 | 决定 AR-02 的可实现路径；需在干净会话实测 | |

---

## 二、硬错误详述（AR-01 ~ AR-04）

### AR-01 · 冻结断言机检早已存在，faq「私改」是误判

报告的因果链是：「acceptance 未比对 `_qa/prechange/qa-plan.md` 与当前断言文本」→「4 处冻结断言私改未记账」→「需新增 `UNRECORDED_PLAN_CHANGE` 规则」。三个环节里有两个不成立：

1. `tooling/scripts/qa-check/acceptance.mjs:141` 的 `frozenPlanIssues()` 在 `:563` 被 acceptance 主流程调用，`:190-195` 用 `normalizeAssertion()` 归一化空白后逐条比对冻结断言正文，文字变化即经 `record()`（`:165`）报 `UNRECORDED_PLAN_CHANGE`（`:168`，FAIL）；`:136` 的 `planChangeRecorded()` 正是报告说要「统一复用」的函数 —— 它本来就在用。
2. faq 的 `_qa/prechange/qa-plan.md` 与当前 `qa-plan.md` 完整 diff 只有两类差异：`## 执行记录` 列（`BLOCKED`→`PASS`、绑定回填、备注）和 `## 交付验证` 路径（`待执行`→`evidence/deliver-final-*.log`）。**48 行冻结断言正文逐字相同**。所以 `gate-acceptance-9.log` 未报 `UNRECORDED_PLAN_CHANGE` 是正确行为。
3. retro D6 列的「4 处改写」（TC01-9、TC07-6、TC04/05、TC08）对照 `review-report.md` 的 V1–V5 分流行，是 r1 审查发现后**已记账、已填「证据与理由」、已在 r2 复审确认「已修」**的合规修复，改的是测试源码谓词与绑定指向；TC08 是状态由 PASS 翻 BLOCKED 并在 V6 转专项。这既不是「私改」，也不是「冻结断言文本改写」。

> 结论：OPT-V4.1-2 是重复造轮子。真正未被机检覆盖的只有「绑定列指向的测试源码谓词能否证伪」与「BLOCKED↔PASS 状态翻转」，但前者已被 Verify 轴 V1–V5 抓到，且正本 `:3` 明确「语义判断交审查者」，机检化边际收益有限。

### AR-02 · scaffold-report 拿不到最终门禁状态

按 `docs/agents/qa-workflow.md:148`，`scaffold-report` 在**必审轴全部封存后**运行；按 `:157`，阶段 7 交付验证与 `qa-check review` 都在其**之后**。因此 scaffold 运行时 `gate-review-*.log` 尚不存在，无法在 `review-report.md` 顶部写「最终门禁状态」。而 `:160` 的 `qa-check review` 是只读校验，不改写 `review-report.md`。方案没交代「谁写、何时写」，且 AR-20/AR-21 两个前置问题未确认，不能写死实现。

### AR-03 · 「Verify 轴漏检」错配了轴

报告 §二先把 Code 轴定义窄化成「只审生产实现完备性、缺陷与 ADR 红线」，再把 US 承诺落差全算到 Verify 头上。但正本 `:138` 的 Code 轴本就含「规格一致性 / Spec 缺失 / 实现错误」，`:147` 的 Verify 阻断类别只有「假绿/不可证伪、证据失真/跳过、缺失覆盖」。mock 的 `review/r1-code.md` 原文明确写了「已逐条核对 US-1 至 US-4 与 `us-traceability.md`」并判「无发现」—— 若说漏检，首先是 Code 轴规格一致性核对未把「双端承诺 vs 全 BLOCKED」判为缺口。

同时，`gate-review-final-r2.log` 已把 6 条 `ASSERTION_BLOCKED` 逐条打印、`verify-machine-facts.md` 已把相关单元列为 `required`，所以问题不是「证据不可见」，而是「spec 冻结时高估可达性（`spec.md:42-43`）+ 冻结后未走 `## 规格变更` 下调措辞 + 分流表无编号行承载 FAIL」。正确归因是**阶段 1–2 冻结期 US 可达性 + Code 轴规格一致性 + 规格变更纪律**。

### AR-04 · 316 字节是确定性输出，不是退化

`tooling/scripts/review-package/context-bundle.mjs:448-465`：`buildSymbolIndex()` 从 diff 提取候选导出生产符号；`r2` 的 `deltaChangedFiles` 兜底也只扫变更文件中的 `export` 声明。两特性 r2 delta 仅改测试 / `scripts/` / `_qa/`（`mock-seam-fix-1` 更是生产代码零改动），`symbols` 为空，于是固定输出 header（约 300 字节）+ 一句「本轮改动范围未提取到需检索的新增/修改导出生产符号」= 316 字节。这是**设计行为**，与「r2 delta 过滤导致信息过空」的猜测方向相反。

---

## 三、方案落地详述（AR-05 ~ AR-08）

### AR-05 · 决策 1 应直接收敛，不要再开放选择题

`docs/agents/qa-workflow.md:44`、`:110`、`:158` 与 `CLAUDE.md` 已构成完整约束：默认单会话串行、Worktree 不隔离 DB/Redis/端口/上游额度、开工前发现非本需求前置问题应另开独立会话、交付命令非零退出一律 `VERIFICATION_FAILED` 且不设豁免。选项 A 基本是复述；选项 B 的「基线精确失败集合不增集即放行」正是 `3bd724f` 撤除的 fail-open 家族（`docs/reports/qa-workflow-evolution-report.md:366`），报告自己也承认「对开工后并发会话新引入的红灯仍无法豁免」。唯一增量是选项 C 的脏树预警提示。

「阶段 3B 基线机器落盘 `failedTests[]`」也不必新造解析器：`tooling/scripts/README.md:82` 已写明 `extractFailedTestsFromLog()` 存在，用途即「失败项集合解析与展示」。

### AR-06 · 证据清单口径已存在，自动归档会破坏证据树

faq 的 `_qa/review-context/verify-machine-facts.md` 头部已写「共 7 份活跃日志；已屏蔽其余 80 份未引用历史中间日志」，并附活跃引用日志账本（逐份列 `exitCode`、树新鲜度、测试计数）。`evidence/` 实测 97 份 `.log`，与报告说的「96 份平铺」一致 —— 问题只在于 `qa-check acceptance` 输出没复用这套口径，而非口径不存在。选项 B 移动文件会改变 `evidenceTree` / `qaArtifactsDigest`，且与 `qa-run` 只增不减、不可覆盖特性冲突，应明确否掉。

### AR-07 · 漏 build 不该降成 NOTE

faq `spec.md:151-161` 的 7 条交付命令无 `build`，`evidence/` 无任何 build 日志；mock `spec.md:149` 有 `build` 且有 `delivery-web-build.log`。正本 `:157` 已要求「含单次最终构建 `build` 验证」，`:116` 对路由/RSC/打包边界还要求阶段 4 收尾预跑 1 次。faq 改的正是 `app/api/chat/**` 路由，按现规范**本就不该豁免**。OPT-V4.1-4 做成 `[NOTE] MISSING_BUILD_COMMAND` 且「不设硬 FAIL」是往回退：应区分场景，路由/RSC/打包边界设硬 FAIL 或强制人工豁免，纯文档/工具才给 NOTE。

### AR-08 · 探针前置有价值，但「自动下调 US」越过了规格变更纪律

`:110` 规定开工/init 前发现非本需求前置问题应「停下、建议新开独立会话解决后再回本会话」；而「冻结前下调 US」是修改 `spec.md` 的 `## User Stories`，按 `:68` 必须走 `## 规格变更` + 人工裁决。两者需写明先后关系，不能让探针自动改规格。

探针对象也写错了：faq 阻塞的是 **embedding 端点**（TC08），其 `TC09` 模型链路其实通（额度 52016→41739）；mock 阻塞的是 `/api/voice/transcribe`（TC06，SiliconFlow 402 `code: 30001`）。应写「具体 embedding / transcribe 端点最小探针」，而非「通用 LLM 余额探针」。

---

## 四、遗漏补充详述（AR-15 ~ AR-17）

### AR-15 · `UNKNOWN_SCOPE_PATH` 是最便宜的修复点

`.scratch/mock-seam-fix-1/retro-evidence.md:82-83`：`review-package init` 因 `screenshots/`、`scripts/` 未在 `## 计划新建路径` 声明连续失败两次（L1110、L1127），另 `us-traceability.md` 缺失也触发过一次 `US_TRACEABILITY_INVALID`（L788）。正本 `:110` 确有该规则，但 `/qa-test-planner` 模板没预填这三个每个 browser 特性必建的路径。在模板预填或 init 前提示待声明，成本极低、可消除确定性返工 —— 报告 9 大问题完全未收。

### AR-16 · 决策 4 漏了发布工作流自身的硬门槛

本批 OPT 要改 `qa-check/*`、`review-package/*`、正本与指南。按 `docs/agents/qa-workflow.md:176`，发布 QA 工作流自身必须另以**干净会话真实 `/implement` dogfood** 验证「独立上下文审查真实发生、无独立上下文能力时合法暂停」，未完成须保持「待发布验收」、不得写成完成态；且 `tooling/scripts/__tests__/qa-workflow-contract.test.mjs:1431`、`:1512` 硬编码了 6 个 `qa-check/` 子模块清单与导出契约，新增/改动模块必须同步。决策 4 只谈「Phase 1 走一个标准车道」，缺这两项上线门槛。

### AR-17 · 分清「规范缺失」与「违反规范」

- `:124` 已写「凭据不得进入命令行、日志或证据」→ OPT-V4.1-1 应写成「把已有禁令下沉为机检」，并明确扫描范围（`evidence/**/*.log`、`_qa/**`、`.auth/**`，**不扫 PNG**）与脱敏占位符（`***` / `REDACTED` / `mock-token`）负向单测。
- `:142` 已有冻结屏障。mock r1 封存后改脚本触发 `STALE_QA_ARTIFACTS` + `SUPERSEDED` + `VERIFICATION_BEFORE_REVIEW`（`.scratch/mock-seam-fix-1/retro-evidence.md:89-96`）是主代理违反屏障，不是规范缺「防重跑机制」。
- `:38` 已有「浏览器时间盒默认 ≤5 条 / 15 分钟」整体软时间盒。OPT-V4.1-6 新增单 TC 熔断（3 次 / 8 分钟）必须写清**与整体时间盒谁优先、谁覆盖谁**，否则两条规则打架；建议先只写文档、不硬编码进检查器。

---

## 五、对 §六 4 个决策的收敛答案（不再重新开放选择题）

| 决策 | 结论 | 依据 |
| --- | --- | --- |
| **1 · 多会话并发工作区 vs 交付门禁零豁免** | **A + C，明确否掉 B** | AR-05。A/C 是现规范复述 + 脏树提示增量；B 是已撤除的 fail-open 家族。`failedTests[]` 复用 `extractFailedTestsFromLog()`，不新造解析器 |
| **2 · 阶段 5 单 TC 失败熔断阈值** | **同意，但先只写文档** | 连续 3 次 / 排障 8 分钟作**建议阈值**，不硬编码进检查器；同时写明与「≤5 条 / 15 分钟」整体时间盒的优先级（AR-17） |
| **3 · 历史证据日志归档方式** | **只选 A，否 B** | AR-06。B 会动文件树影响 `evidenceTree` / `qaArtifactsDigest`；A 复用 `verify-machine-facts.md` 已有的「活跃 7 份 / 屏蔽 80 份」口径 |
| **4 · 落地范围与节奏** | **Phase 1 单独走标准车道，但先补两项硬前置** | AR-16：契约测试同步 + 干净会话 dogfood 发布验收。Phase 2 的「余额探针前置」「单 TC 熔断」**先只改文档、不动检查器**；探针写具体端点；下调 US 必须走 `## 规格变更` + 人工裁决（AR-08）。Phase 3 低成本项随附 |

---

## 六、销项操作说明

1. **先销 F 类**（AR-20、AR-21）：在干净会话实测 `review-report.md` 变更是否计入 `qaArtifactsDigest`、`scaffold-report` 阶段能否占位回填，回填结论后再定 AR-02 的改法。
2. **再销 A / B 类**（AR-01 ~ AR-08）：这 8 条会改变原报告的 OPT 清单本身（删 2 项、重写 4 项、合并 2 项），建议一次性改写 §四、§五、§六，避免逐条补丁导致表内编号互相引用失效。
3. **然后销 C 类**（AR-09 ~ AR-14）：主要是措辞与口径收紧，不改 OPT 结构。
4. **补 D 类**（AR-15 ~ AR-17）为新增 OPT，并给 AR-16 单列「发布验收门槛」小节。
5. **E 类**（AR-19）保持 ✅，后续任何复盘不得把这些数字当错误改掉；**AR-18** 保持 ✅ 无异议。
6. 每条销项在「销项记录」列写日期 + 动作（「已改写 §五 OPT-V4.1-2」/「已驳回，理由…」/「实测结论…」），状态列 ⬜ → ✅。

---

## 附：本审查的自限说明

- 本审查只使用**仓库内原件**：正本、演进报告、检查器源码、两份 `retro-evidence.md`、审查原文、`.source.json`、`gate-*.log`、`spec.md`、`qa-plan.md`、`review-report.md`、`_qa/review-context/*`。未依赖对话摘要，未外推到未读取的并发会话转录。
- 未改动任何文件；未实施任何 OPT；未运行干净会话 dogfood 发布验收；未实测 AR-20 / AR-21。
- 凡标注「需确认」处，方案落地前应在干净会话实测，不得据本审查直接改检查器。
- 本文件是**只读对抗审查产物**，与 Gemini 原报告并列存放，供逐条销项，不替代原报告、不构成任何交付授权。
