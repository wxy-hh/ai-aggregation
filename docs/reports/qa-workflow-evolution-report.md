# QA 工作流优化记录

> 生成时间：2026-11-05
> 最近更新：2026-12-11（补录 2026-12-11 阶段二十二：`#58` `ac0e9538` Schema 7 双报告仲裁止血补丁与协议对齐、`#59` `25333d2d` 存量 Web 单测红灯归零与 `DESIGN.md §8.4` 对齐、首次全栈 Dogfood `c8344c29`，以及独立对抗审查后的工作区待提交加固补丁与 Worker 配置治理）
> 范围：2026-10-08 ~ 2026-12-11 之间以 QA 工作流为主体（或含独立 QA 架构演进）的 58 次已提交主仓优化（编号 `#1`–`#59`，其中 `#29-30` 共用提交 `5d05aaa`）；另记录通用仓同步提交 `d1fc362` 及 12-11 工作区待提交加固补记
> 数据来源：git 提交历史、提交说明、`docs/adr/` 决策记录、两仓测试与发布 lint；各次真实运行的复盘材料位于本机 `.scratch/`（不入库，见 `docs/agents/issue-tracker.md`）
> 相关文件：正本 `docs/agents/qa-workflow.md`（70 行）、参考书 `docs/agents/qa-workflow-guide.md`（65 行）、核心四模块 `tooling/scripts/qa/{cli,core-git,falsify,review-once}.mjs`、项目规则插件 `tooling/scripts/qa-rules.mjs`、浏览器辅助 `tooling/scripts/qa-browser-helper.mjs`、Worktree 治理 `tooling/scripts/qa-worktree.mjs`、盲测脚手架 `tooling/scripts/eval-blind-vnext2.mjs`、契约与回归测试 `tooling/scripts/__tests__/qa-*.test.mjs` + `eval-blind-vnext2.test.mjs`（`pnpm qa:test`）、历史基线统计 `docs/reports/qa-wf-02-baseline-2026-11-25.md`
> 本轮审计与收敛修复的详细记录：`docs/reports/2026-11-18-qa-workflow-audit-remediation.md`、`docs/plans/gemini4-2026-11-26-qa-workflow-v2.2-code-review-root-cause-and-optimization.md`、`docs/plans/2026-12-01-qa-workflow-v3.1-code-review-optimization.md`、`docs/reports/2026-12-02-qa-workflow-v3.1-retro-and-code-review-latency-first-principles.md`、`docs/plans/qa-workflow-v4-analysis-and-optimization-plan.md`、`docs/plans/2026-12-06-qa-workflow-vnext-migration-plan.md`、`docs/reviews/2026-12-06-qa-workflow-schema5-code-review.md`、`docs/plans/2026-12-06-qa-workflow-vnext2-migration-plan.md`、`docs/plans/2026-12-08-qa-workflow-100x-audit-and-architecture-plan.md`、`docs/plans/2026-12-10-qa-workflow-vnext3-unified-redesign.md`、`docs/reports/2026-12-11-qa-workflow-schema7-final-arbitration-and-action-plan.md`、`docs/reports/2026-12-11-qa-schema7-execution-adversarial-audit.md`、`docs/adr/0068-qa-review-units-static-closure-inheritance.md`、`docs/adr/0069-qa-workflow-v3-orthogonal-code-verify-review.md`、`docs/adr/0070-qa-workflow-v3-1-modular-guards-and-controlled-resume.md`、`docs/adr/0071-eval-ablation-single-variable-contract.md`、`docs/adr/0072-qa-workflow-v4-review-context-and-machine-facts.md`、`docs/adr/0075-qa-workflow-vnext-four-primitives-architecture.md`、`docs/adr/0077-qa-workflow-vnext2-radical-simplification.md`、`docs/adr/0081-qa-workflow-vnext2-hardening-and-acceleration.md`、`docs/adr/0085-browser-probe-finding-fix-verification-without-git-delta.md`、`docs/adr/0089-qa-workflow-vnext3-unified-redesign.md`

## 概览

截至 12-11，共 58 次已提交主仓优化（编号 `#1`–`#59`，`#29-30` 共用一次提交；不含通用仓同步提交；另含工作区待提交对抗审查补丁）。三个核心产物的规模变化：

| 产物 | 起点 | 现状（12-11） |
| --- | --- | --- |
| 正本 `qa-workflow.md` | 86 行（初版） | 70 行（Schema 7 · vNext³；较 12-03 峰值 178 行再减 60.7%） |
| 核心引擎与插件 | 0（10-25 随安装模板引入） | 核心 4 模块 `tooling/scripts/qa/{cli,core-git,falsify,review-once}.mjs` 已提交 `ac0e9538` 为 1,925 LOC / 34 条 TS AST 正则（`pnpm qa:test` 82/82），含工作区待提交对抗审查补丁后为 1,928 LOC / 34 条 TS AST 正则（较 Schema 4 峰值 13,123 LOC / 825 正则压降 85.3% 与 95.9%），严格无环、零宿主私货；项目插件 `qa-rules.mjs`（286 行）+ `qa-browser-helper.mjs`（789 行）+ `qa-worktree.mjs`（475 行）；`pnpm qa:test` 83/83 通过 |
| QA 相关 ADR | 0 | 26 份：0023、0024、0026、0031、0033、0035、0040、0042、0043、0044、0047、0048、0054、0057、0065、0066、0068、0069、0070、0071、0072、0075（已取代）、0077、0081、0085、0089 |

每次大改动几乎都源自一次真实运行暴露的问题，而不是预先设计：agent-kb-loop 暴露了审查闭环漏洞（ADR-0033/0035），KB-CHAT-CITE 与知识库预览修复暴露了证据造假路径（ADR-0026），agent-hitl-action 暴露了流程成本倒挂（ADR-0042），一次外部评价暴露了车道与宿主缺口（ADR-0043/0044），四次真实需求复盘又暴露了审查来源、事件时间与正文编号语义边界（ADR-0047 及 ADR-0040 修订），四特性复盘基线驱动了 v2.1 预检前置与防线闭环（ADR-0065），`.scratch/tools-workbench-ia-migration/` 的真实 239.6 分钟阶段 6 翻车复盘最终驱动了 v2.2 不可变快照、增量继承、基础设施治本、六模块拆分与 Phase 3 干净会话双对照发布验收（ADR-0066），`.scratch/eval-real-execution-honest-scoping/` 复盘驱动了步骤 1–4 工具加固与 ADR-0068 静态导入闭包继承实验，`.scratch/stream-event-applier/` 仅 4 个源码文件却耗时约 5.1 小时的真实复盘与 6 份转录分析催生了阶段十三从第一性原理出发的 v3 正交双轴 `Code`/`Verify` 重构（ADR-0069 + 修订 ADR-0068），`S1`/`M1` 复盘催生了 v4 上下文纠偏（ADR-0072）与 v4.1 Worktree-First 收口；随后对 9 次真实运行与 13,123 LOC / 825 正则工具链的定量审计催生了 Schema 5 四原语重构（ADR-0075），`.scratch/chat-history-batch-delete/` 实跑 134.2 分钟审查与 3.54 MB 账本膨胀的复盘进而驱动了零台账、执行期证伪与单轮审查的 Schema 6 vNext² 极简架构（ADR-0077），`tool-metrics-single-fetch` 与 `admin-user-batch-deletion` 双实跑暴露的 8 处机制级 fail-open 驱动了零 fail-open 加固与 CoW 并行变异（ADR-0081），而飞书推送与单视觉系统实跑及 `ADR-0085` 热修击穿 2,000 LOC 红线则最终促成阶段二十一 Schema 7 vNext³ 结构性重构（ADR-0089）与初始化技能合一；随后 `.scratch/knowledge-base-deletion/` 复盘引发的双方案实测仲裁、全栈端到端 Dogfood 与独立对抗审查又驱动了阶段二十二的 Schema 7 止血闭环与跨包重命名/双守卫加固。本记录按二十二个阶段逐次说明。

## 阶段一：奠基与门禁（10-08 ~ 10-16，7 次）

### 1. `6179aee` 添加 Agent 技能规范和 QA 工作流文档（10-08）

- **解决什么**：仓库缺少成文的 Agent 协作规则，开发流程依赖模型自觉。
- **改动**：初版七阶段闭环（需求对齐 → 规格确立 → 任务拆解 → 编码实现 → 浏览器验收 → 代码审查 → 交付沉淀）；CLAUDE.md 增加 QA 默认执行准则（未对齐不写码、双轨规格联动、真实浏览器卡点、快慢车道）；定义 `.scratch/` 本地 issue tracker、分诊标签、领域文档规范。

### 2. `f30406b` 新增 QA 工作流全景实战指南（10-09）

- **解决什么**：正本只有规则没有用法，使用者不知道每个阶段实际怎么操作。
- **改动**：新增 `qa-workflow-guide.md`（阶段详解、避坑指南），新增工作流优化交接文档，明确后续优化方向。

### 3. `b1ab043` 吸收外部工作流对比结论（10-10）

- **解决什么**：初版流程只讲"要做什么"，缺"什么时候停"。
- **改动**：阶段 1 增加需求对齐止损线（不显著改变实现方向即可开工）；阶段 5 增加异步链路终态验收（提交成功不算 PASS，防无限轮询）；阶段 6/7 明确人工终审顺序（测试证据 → 高危雷达 → 不逐行深读）与发现三档分流；剪裁节增加流程自身的减法法则；新增 `prompt-shortcuts.md`。

### 4. `dc21935` 引入双轴代码审查硬门禁（10-12）

- **解决什么**：实现者自审自交，规范与需求无人对账。
- **改动**：中大型改动真机验收后、提交前必须触发 code-review 技能，完成 Standards 规范轴 + Spec 需求轴对账并出具三档分流结论后方可提交；CLAUDE.md 与正本同步审查流程与豁免条件。

### 5. `339f9dd` 流程六键优化、技能随库分发与跨项目 scaffold（10-13）

- **解决什么**：流程在真实运行中暴露的六类操作漏洞，以及流程资产无法跨项目复用。
- **改动**：工单按协作形态条件触发；阶段 5 环境三级自愈（探活、防伪绿锚点、后台拉起，禁止 kill 占用进程）；定位器就地校准护栏（只校准选择器、禁改断言）；`.scratch` 明确为单机工作区，跨人交接经入库的 `docs/handoff/`；`.claude/skills` 随库分发；新增 `setup-qa-workflow` 技能把整套流程模板化安装到其他项目。

### 6. `9a6801f` 重构全景实战指南与教学演练（10-15）

- **解决什么**：guide 与正本脱节、路径占位虚假、使用者无法自检掌握程度。
- **改动**：guide 增加 Matt Pocock 技能体系溯源与对比表、重构流程图、补阶段 4 三大实现范式与阶段 6 坏味道审查说明；handoff 技能交接落盘收敛；升级教学演练页面与互动测验。

### 7. `66d5ac3` 强制 ego-browser 可见窗口（10-16）

- **解决什么**：存在 Playwright MCP 工具时，Agent 擅自降级后台无头运行，真实浏览器门禁被架空（Schema Bias 漏洞）。
- **改动**：CLAUDE.md 与正本规定 macOS 桌面开发机必须且唯一首选 ego-browser 可见窗口；阶段 5 验收前必须命令行探活，未经探活直接调 Playwright 定义为严重流程违规。

## 阶段二：证据链、可移植与审查回归上游（10-25 ~ 10-27，7 次）

### 8. `b926686` code-review 技能增强并行子代理（10-25）

- **解决什么**：审查范围只覆盖已提交变更，未提交的工作区改动游离在审查之外。
- **改动**：基线确定逻辑改进，审查范围扩展到完整未提交交付变更；增强并行子代理处理与审查包构建。**BREAKING**：审查范围语义变化。创建 ADR-0023（证据契约、成本边界与无 Hook 实施策略）。

### 9. `ace1c80` 术语单源化、唯一后继与开工前审查快照（10-25，ADR-0024）

- **解决什么**：领域词汇散在 GLOSSARY 与 CONTEXT 两处漂移；阶段收口给多个并列建议，使用者迷失；`git diff HEAD` 无法区分开工前已存在的未提交改动与本任务改动。
- **改动**：术语默认只写 GLOSSARY.md；收口统一为"当前已完成阶段、车道及理由、本阶段产物、建议下一步"四件；新增 `review-package.mjs`，开工前快照隔离既有改动、零污染 Git index；qa-check 升级 Schema 2，校验审查包 manifest、diff 与 review-report 结构；落地 ADR-0024，补 35 项契约与流程测试。

### 10. `5ec28d4` 完善 QA 证据链与可移植工作流（10-26，ADR-0023/0026 落地）

- **解决什么**："Agent 自述通过"没有机器凭据；流程绑定本仓库无法移植。
- **改动**：新增 `qa-run.mjs`（不可覆盖的证据日志，带 tree 哈希与时间戳）；确立"不宣称模型或截图具有不可绕过的绝对保证"的定位；正本路线改为 init/add + TDD + qa-run 的证据链结构；qa-check、qa-run、review-package 三工具模板化，随 `setup-qa-workflow` 安装到任意项目；创建 ADR-0026（证据绑定与审查完整性）。

### 11. `1dbfbf4` 完善 QA 审查交接与完成语义（10-26）

- **解决什么**：collect、审查、最终交付的职责在 code-review 技能与 QA 工作流之间含糊，两端都以为对方在做。
- **改动**：明确"调用 /code-review → collect + 双轴 → review-report"的串联顺序；ADR-0026 补充：审查报告结构、实现者自查为 BLOCKED、审查来源按宿主能力核对、机器 PASS 只称"机器校验通过"。

### 12. `72866c1` 明确 code-review 纯审查边界（10-27）

- **解决什么**：上一步把"最终交付验证"写在了 code-review 名下，技能越界成总控。
- **改动**：阶段 7 收口改为"QA 工作流最终交付验证"，code-review 只返回两轴发现；契约测试锁定该边界。

### 13. `3fc3f76` 明确独立审查交接与合法暂停（10-27）

- **解决什么**：宿主没有独立上下文能力时流程卡死或造假；审查子代理被误算进"可选实现代理"的成本边界。
- **改动**：拿不到两份真实独立返回时保持"待独立审查"、只交付审查包、由独立会话或人工接续，不自动重试；CLAUDE.md 明确标准/慢车道的双轴审查子代理不属于可选实现代理。

### 14. `4711dd5` qa-workflow 流程大优化（10-27，ADR-0031）

- **解决什么**：前三天的碎片修正需要一次系统整合；同时历史复盘发现个人级技能会遮蔽项目流程技能（ADR-0031 背景），三份历史执行记录加载的都是个人版 code-review，项目定制审查从未生效。
- **改动**：阶段 3B 在 plan 通过后 init 建基线并冻结计划；阶段 6 改为 collect → 调用 code-review（上游双轴）→ 原文落盘 + 三档分流的纯路由；新增"只保证 Claude Code"与同名技能检测（BLOCKED）；tree 不一致 NOTE 按变化性质处置；明确 code-review 使用上游原文、项目定制段只换 diff 来源。创建 ADR-0031。

## 阶段三：Schema 4 与审查闭环（10-28，4 次）

### 15. `953ad60` Schema 4 证据绑定与增量复审（ADR-0033）

- **解决什么**：agent-kb-loop（Schema 4 上线后首个真实需求）复盘暴露：主代理用 Agent 工具自行派审查子代理、code-review 定制段从未加载、原文无编号、编号对账在空输入上静默放行、修复后沿用旧截图。
- **改动**：两轴子代理原文逐字落盘 `review/r<n>-*.md`，编号与三档分流表逐条对账；增量复审自动上限 2 轮，用尽报 `UNRESOLVED_FINDINGS` 交人工；browser/api 断言标记 `[TCxx-n] PASS 实测：`、unit/integration 用例绑定、acceptance 对账表；`scripts/` 静态扫描（绕过登录不可豁免 FAIL，页面内模拟输入只 NOTE）；审查包记录 packagedAt，代码未变时重复 collect 不让原文过期；门禁声明降为只在任务首轮与交付。创建 ADR-0033。

### 16. `9799fda` 审查闭环与修复验证（ADR-0035）

- **解决什么**：复审回放中仍发现原文被截断后追问重写、被主代理加注与还原转义、模型档位被宿主环境变量悄悄覆盖。
- **改动**：子代理只返回、主代理逐字落盘，每轴每轮一个子代理不重派；qa-check 新增 `REVIEW_RAW_UNNUMBERED`、`FIX_UNVERIFIED`、`RECONCILIATION_STALE`；分流表加验证证据列；脚本内登录扫描（密码字面量、登录注册接口、`window.__*` 登录方法）；转录核验 NOTE（原文未匹配、缺转录、缺 Skill 调用、模型不一致只提示）。创建 ADR-0035，部分取代 ADR-0033。

### 17. `da6a755` 分流表与原文一致性校验（10-28，ADR-0035 增强）

- **解决什么**：分流表状态由执行方自填，可能与审查原文结论背离。
- **改动**：分流表最终状态必须与原文最后一次状态词一致，否则 `UNRESOLVED_FINDINGS`；localStorage/sessionStorage 写入纳入模拟输入提示。

### 18. `e525b39` 统一快/标准/慢车道路线与单一建议下一步（10-28）

- **解决什么**：各技能收口给出并列多选建议，车道判定口径不一。
- **改动**：车道在阶段 1 裁决一次，三车道判定表与路线固定（标准：grill → spec → planner → implement；慢：加 to-tickets 与 implement-spec）；每个技能收口只写一个建议下一步；交接归 handoff，与车道无关。

## 阶段四：降噪、唯一状态源与契约防漂移（10-29 ~ 10-30，6 次）

### 19. `5ddd8bf` 规划器收口补开工前基线（10-29）

- **解决什么**：qa-test-planner 收口没有提醒 init 建基线，规划与冻结之间容易漏步；静态证据写法带反引号导致解析歧义。
- **改动**：规划收口写入"init 之前跑 baseline-* 基线"的完整提醒；静态证据写法统一。

### 20. `8a1e043` 审查包标注混入提交、开工前跑基线与技能精简（10-29）

- **解决什么**：白名单内文件被开工后的其他提交改动时，审查者不知情；交付命令到阶段 7 才第一次跑，红灯发现太晚；技能内容冗余膨胀。
- **改动**：collect 在 diff 包头标注被开工后提交改过的文件；plan 通过后、init 前用 qa-run 跑交付命令基线；code-review 一个编号只报一处；qa-test-planner 删除与 Schema 4 冲突的上游模板；阶段技能收口统一四件套；用词统一（分流"核对"、审查包、就绪工单）；根规则门禁字段合并。

### 21. `de33ecd` 驳回与转专项交由下一轮审查者复核（10-29）

- **解决什么**：执行方可以自己改档（把硬违规改成驳回）绕过修复，利益冲突；截图取景问题反复占用审查轮次。
- **改动**：S-H/P-M/P-W 的驳回与转专项由下一轮审查者复核，关闭执行方自行改档放行；截图纳入 Spec 轴审查输入，按冻结断言原文核对。

### 22. `212b3f4` 分流表为唯一状态源、响应注入标注与原子断言（ADR-0040）

- **解决什么**：机器解析审查原文状态词误判频发，并直接诱发主代理改写原文（ADR-0040 背景中的二次回放）。
- **改动**：删除原文状态词解析比对，分流表"处置状态"成为唯一流程状态源，review 输出只读的"原文核对"段交人工；识别过程脚本中的响应注入（`window.fetch` 赋值、路由拦截、MSW 等），对账表标注；真实链路冒烟、原子断言、S-J 默认驳回、P-X 撤回越界、可见性几何断言等写入正本。创建 ADR-0040，部分取代 ADR-0035 决策 4。

### 23. `469dcb9` 修正流程技能衔接矛盾并加契约测试（10-30）

- **解决什么**：多块文档间规则互相矛盾（驳回须引 ADR 的档位、implement-spec 缺工单行为、trigger 无效字段等）。
- **改动**：矛盾逐条对齐；契约测试新增 Schema 示例结构比对与上述约束，把"文档不漂移"交给机器。

### 24. `a63914c` 证据过期前置拦截与审查降噪（ADR-0042）

- **解决什么**：agent-hitl-action 复盘：实现 47 分钟，验收加三轮审查修复约 2.5 小时，主要成本来自流程本身——过期证据只给 NOTE 而被审查者人肉发现、截图取景拖三轮、原文被加工、「无发现」被当编号、S-J 噪声占表。
- **改动**：acceptance 对行为证据 tree 不一致报 `STALE_EVIDENCE`（BLOCKED），备注「不重跑：<理由>」可放行、理由为空仍阻塞；视觉断言以几何硬断言为准；计划变更不得新增呈现要求；「无发现」不编号；S-J 默认驳回不必进表；qa-run 拒绝误用；非 PASS 输出阻塞原因行。创建 ADR-0042，效果以下一次真实需求 dogfood 为证据。

## 阶段五：车道升级与宿主适配（10-31，1 次）

### 25. `820a87e` 车道升级、检查器宿主适用范围与工作区数据存储扫描（ADR-0043、ADR-0044）

- **解决什么**：一份外部工作流评价的核查结论——①车道在阶段 1 裁决后无升级出口，快车道判错的大改动可能不经双轴审查交付；②检查器写死 Claude Code 目录，在 Kimi Code 完成的审查上转录核验必然误报；③防作弊扫描名单不含工作区包，过程脚本可经 `@repo/db` 直连数据库。
- **改动**（19 个文件，+959/-30）：
  - 车道升级：实现中事实不符车道判定时 Agent 停下报告、用户确认后只升不降，补齐新车道阶段（含 `baseline-upgrade-*` 基线、在途改动 init 后 add、已提交改动附 `<起点>..HEAD` diff 等细则）；正本、implement、to-spec/to-tickets/qa-test-planner 收口与安装模板同步，"沿用阶段 1"改为"沿用当前车道"；新增 3 条聚合契约测试。
  - 宿主适配：审查方式行以 `宿主=<宿主名>` 声明，非 Claude Code 跳过转录核验并给人工核对 NOTE，未声明沿用原检查；同名检测提示补充跨宿主说明。取代 ADR-0031 §5，修订 ADR-0033 决策 4，创建 ADR-0044。
  - 工作区扫描：从 `pnpm-workspace.yaml` / `package.json` workspaces 推导 dependencies 直接含数据库驱动的包，包名、子路径、相对与绝对路径导入均不可豁免 FAIL。
- **验证**：216 项测试全量通过（含新增 qa-check-host-scan 20 条），eslint 0，40 条冻结断言全过，r1 双轴审查无发现。已知局限（经应用源码间接导入、命令行客户端）记入待办 `QA-WF-04`。

## 阶段六：真实需求复盘与来源核验（11-03 ~ 11-05，1 次）

### 26. `0f2bf82` 审查来源核验、事件时间与分流唯一缺陷清单（ADR-0047，修订 ADR-0035/0040）

- **解决什么**：ARCH-CK-03～06 四次真实需求复盘发现：审查原文与子代理返回失真仍可能机器 PASS；对账表漏 FAIL/BLOCKED 与计划变更后的旧断言；Shell 包装使真正脚本逃过响应注入标注；mtime 合理纠偏触发重跑和 `touch`；占位编号、示例编号与 Markdown 写法制造空复审。本次实施中又发现同一编号“先是示例、后是真实缺陷”会污染首次文本出现锚点，而为区分格式继续补规则违背 ADR-0040。
- **改动**（17 个审查文件，工具测试 266 项）：
  - 创建 ADR-0047：按特性、轮次、轴绑定真实最终返回，已定位失真阻断、同轮可逐字纠偏；完全不读取、比较或提示模型；用可靠事件时间取代 mtime；有限跟随 Shell 标准输入重定向与静态相对导入；对账表覆盖 PASS/FAIL/BLOCKED 并并列冻结与当前断言；可证伪性责任留在 planner 与既有 Spec 轴。
  - 经 r4 后盘问，撤回 `isFindingLine`、TC14-4、`FINDING_NOT_TRIAGED` 与默认驳回自动统计；分流表成为唯一缺陷清单，检查器只核对已列编号有原文依据，漏抄由人工终审对照两轴原文发现；复审轮次与修复事件时间改用既有轮次轨迹，避免示例污染。
  - 同步正本、安装模板、指南、GLOSSARY、ADR-0035/0040/0047、spec 与冻结计划；示例编号不再建档复审，真实缺陷漏复审和时间倒挂证据仍被拦截。
- **验证**：30 条冻结断言通过，266 项工具测试与 ESLint 全过；r1～r5 共 10 个独立 reviewer，r5 判 P-W4 已修且无新发现；最终 `qa-check review` PASS。已知边界：Kimi Code 审查来源需按审查方式行人工核对，干净会话真实 `/implement` dogfood 仍待发布验收。

## 阶段七：宿主无关的审查来源凭据（11-09，1 次）

### 27. 审查来源凭据、强弱档分级与跨宿主交接（ADR-0048，待发布验收）

- **解决什么**：ADR-0047 的强核验只认识 Claude Code 私有转录，Kimi Code 等其他宿主只能得到人工 NOTE；主代理逐字转抄子代理返回又是已证实的失真来源。逐宿主增加转录适配器会持续扩大维护面，也覆盖不了 Codex 这类无子代理宿主。
- **改动**（审查包 19 个变更文件，含新增 ADR-0048）：
  - `review-package collect` 发放一次性 `_qa/review-challenge.json`，以 nonce 绑定特性、轮次、轴与审查包，并记录 treeDigest、packagedAt；再次 collect 更换 nonce，challenge 与 manifest 两项摘要在 seal、qa-check 两侧都校验。
  - 审查者自写 `review/r<n>-<axis>.md`，通过 `review-package seal` 生成同名 `.source.json`；凭据只含路径、宿主、哈希、事件时间等元数据，不含正文、模型或密钥，拒绝覆盖已有凭据；复审按输入顺序保存 pendingIds。新协议取消同轮原文纠偏，主代理不转抄、不改写、不代 seal。
  - `qa-check` 按产物分级：同 nonce 的 Claude 转录与哈希行一致为「转录（强）」，只有内部一致的凭据为「自述凭据（弱）」，两者都没有为「未核验（人工）」。哈希或结构矛盾 FAIL，nonce 过期 BLOCKED，凭据缺失、格式错误、自述时间早于 collect 只给 NOTE；弱档不新增 PASS-WEAK，机器 PASS 仍只表示结构与门禁校验通过。
  - 审查者必须具备写文件与执行命令权限；只读代理不能担任审查者。无子代理宿主由用户手动启动独立会话或终端，以 `external-session` 使用同一 nonce；主代理不得自动启动无头审查者。无 challenge 的旧轮次继续 Claude 全等比对与其他宿主人工 NOTE。
  - 正本、指南、根门禁、code-review 技能、GLOSSARY、安装模板与工具脚本同步；guide 开工前已有的几何断言、车道升级等在途改动按 spec 保留，不与本特性混为新增范围。
- **审查与追加修复**：
  - Claude Code r1 双轴共 29 条编号发现；含 r2 新增 P-W4 在内共 20 项本次修均已修，P-W1、P-W3、P-M5、P-X1 四项驳回经 r2 判改档成立，P-M2（Kimi 弱档真机）转专项。r2 发现单轴原文触发的 `INVALID_INPUT`，补双轴守卫后由 r3 判已修且无新发现；r1 真机还暴露带缩进/反引号的绑定行误降档，已补解析与回归测试。
  - 随后的 Kimi 主会话直接审查发现：非法 pendingIds 类型使弱档复审抛 `TypeError`（P-W5）；强档被额外依赖于 `.source.json` 有效（P-W6）；manifest 双字段负向证据各缺一半（P-M13）；TC01-1 绑定测试未实际使用冻结文字指定的 r2（P-M14）。
  - 经逐项拷问确认四项本次修：非法 pendingIds 整份判 malformed 并 NOTE；完整强转录不再受凭据缺失/malformed 影响，nonce 过期与哈希矛盾仍分别 BLOCKED/FAIL；seal 与 qa-check 均补齐 treeDigest、packagedAt 负向测试；TC01-1 真实覆盖 r2 并保留显式 r1。两项实现修复均先红后绿，最终主会话复核无新增发现；这些直接审查不冒充独立审查凭据。
- **设计边界与终审要点**：方案只防疏忽、不防对抗；弱档是自述证据，强档是 nonce + 哈希行而非全文重复，均不证明作者或独立性。nonce 不做会话 ID 级绑定，QA-WF-06 保持「已实现、待人工终审」。不做宿主转录适配器、HMAC/签名、防篡改、模型记录或自动无头审查；r2/r3 未重复调用 Skill 的 NOTE 不影响已有强转录证据。
- **验证**：追加修复后的 `final4-tooling-tests.log` 为 309 pass / 0 fail，`final4-tooling-eslint.log` 为 exit 0，42 条冻结断言 acceptance PASS，工具脚本与安装模板逐字一致；浏览器验收因不触 UI 与核心链路而豁免。Claude r1～r3 审查已完成，既有最终 r3 机器校验为 PASS、来源核验为转录强档。
- **当前状态**：本次提交包含上述改动，未 push；追加修复后的 r4 审查包已生成，但正式独立复审、Kimi Code 弱档真机 dogfood 与人工终审仍未完成，特性保持「待发布验收」。Codex 已有 external-session fixture 与文档验证，真机未执行。接力与产物入口为 `.scratch/qa-review-source-receipt/handoff.md`、`review-report.md` 和 `_qa/reconciliation.md`。

## 阶段八：减负、浏览器分流与通用性校准（11-17，主仓 1 次 + 通用仓 1 次）

### 28. ADR-0054 与人工审查通用性修复（主仓 `825d021` / 通用仓 `d1fc362`）

- **解决什么**：C1、C3、C6、C7 的真实闭环记录显示，说明文档连坐全量重跑、纯证据轮双轴陪跑、审查者重复执行测试、流程自检写成元用例、浏览器工具硬绑定与检查器误报，已使流程成本高于实际缺陷成本。随后的人工审查又发现：原生 Playwright 示例无法从 `.scratch/` 解析依赖，注释剥离会吞掉 JS 私有字段，浏览器 Helper 可绕过几何断言，中文 `code-review` 丢失普通审查路径，且存在前后台、宿主优先级与图像工具名冲突。
- **主要改动**（主仓 29 个文件，+1518/-244）：
  1. **双树与交付去重**：审查包树继续包含全部文档，行为证据树只豁免根 `GLOSSARY.md`、`CONTEXT.md`、各目录 `README.md`、`docs/adr/` 与 `docs/features/`；其他 Markdown 默认计入，避免运行时内容漏判。最终交付命令收敛到阶段 7，阶段 3B 基线与阶段 4 TDD 红绿证据不变；阶段 7 修码必须回阶段 6。
  2. **增量复审与来源降噪**：`r1` 保持双轴，`r2+` 仅在代码与实质审查输入未变时复用旧轴；执行记录、绑定、日志或截图变化由 Spec 复审，过程脚本变化仍双轴。审查者默认只读静态核对，支持 `no_final_message` 磁盘凭据认领；非 Claude 新协议跳过 Claude 转录扫描。
  3. **计划与分流边界**：`feature` 仅免修复前复现日志，TDD 红灯要求不削弱；禁止工作流元用例；默认驳回的 S-J 不进三档表，但须在 `## 默认驳回` 中列出编号与原文位置。
  4. **浏览器主链路可执行**：阶段 5 默认 1–3 条核心真实浏览器主链路与关键视口，先服从宿主工具优先级，再按登录态与人工接管需求分流 Playwright / `ego-browser`。根 `package.json` 新增 `playwright@^1.61.1` 直接开发依赖，锁文件只保留对应 importer；`dev-port` 增加首个 Next.js JS chunk 探活。
  5. **检查器精确修复**：密码正则不再误伤 `PASS_LABEL`；闭环编号不再反复要求复审；截图增加内容 SHA-256 去重；注释按扩展名分流，Python 保留 `#` 注释、JS 私有字段保留；`inPageSegment` 跳过字符串、注释与正则内部括号。
  6. **Helper 与技能通用性**：`captureMobileGeometry` 的 `assert` 改为必填并等待异步结果，缺失或拒绝均不截图且正确复位。`code-review` 内聚为中文，但普通审查保留用户固定点和 `git diff <fixed-point>...HEAD`，仅 QA 调用使用审查包、nonce、seal 与复审协议，前后台按宿主约束。
  7. **复盘与同步**：`/retro` 按全部关联产物时间检索会话，并用宿主图像读取工具抽查截图和过程脚本；ADR、正本、指南、技能、安装模板与工具实现同步更新。
- **通用仓同步边界**：`/Users/weixiaoyu/Desktop/practice/qa-workflow` 只修改 7 个文件，同步根级 Playwright 依赖前置检测、宿主优先级、普通/QA 审查路径兼容、前后台冲突修复与契约测试；不整批移植 ADR-0054，不引入宿主项目路径或修改宿主 `package.json`。发布 lint 跳过 `.workbuddy/` 本地状态目录，原记录未改动。
- **验证**：多组新增行为均先红后绿，含 Playwright 根级解析、JS 私有字段与 Python 注释分流、必填异步几何断言、普通/QA 审查双路径及跨宿主文档契约。最终 `final5-test.log` 为 **336 pass / 0 fail**，`final5-lint.log` 为 exit 0；当前仓 `qa-check plan` 与 `acceptance` 均 PASS，覆盖 TC01–TC09；真实 Playwright ESM 导入及 `chromium.launch` 检查通过。通用仓 **294 pass / 0 fail**，发布 lint PASS（20 个技能、96 个文本文件）。两仓 `git diff --check` 均通过，三个核心脚本与安装模板逐字一致。
- **提交与状态**：主仓提交为 `825d021 feat(qa): 优化工作流证据与浏览器验收`，通用仓提交为 `d1fc362 fix(qa): 提升浏览器依赖与审查兼容性`，均未 push。r1/r2 的七项既有发现已复核修复；后续按用户明确要求改为人工审查、跳过 r3 双轴并直接提交，因此未运行最终 `qa-check review`，独立复审、干净会话真实 `/implement` dogfood 与发布验收仍待完成。无关未跟踪文件与目录未纳入提交。

## 阶段九：C8/C9 语义证据与收口硬化（11-18，ADR-0057，在途）

### 29. Spec 对账覆盖、VisualTarget 与 GateEvidence（待独立审查）

- **真实证据**：C8 最终日志全绿且两轴“无发现”，Spec 原文却引用未进入审查包的 schema/迁移、不存在的 hook、错误 SSE 和另一套 TC 映射；C9 实际为 70 PASS + 4 BLOCKED，原文却写 76 PASS，并把可观察的 RRF 融合结果断言替换为向量召回。两次任务还将结果区/助手消息/对比区域的几何目标缩小为标题或状态卡。C9 的 `No projects matched` 基线 exit 0，两次最终命令均早于独立审查完成。
- **改动**：Schema 4 新计划声明 `QA Review Coverage: 1`；acceptance 生成版本化 SpecReviewChecklist，新 manifest 启用 `## 对账覆盖` 机械完整性、逐字绑定、真实源码位置与计划变更复核，旧包兼容。新增零依赖 `qa-spec-review.mjs` 并随安装器分发。
- **视觉与基线**：Helper 以显式 VisualTarget 绑定 probe、几何硬断言与裁剪矩形，移动视口统一复位；qa-run/qa-check 将空项目、无测试文件和 0 项测试的 exit 0 转为空证据失败；Schema 4 init 对当前/base 均不存在的路径要求 `## 计划新建路径`。
- **收口**：新协议交付日志不得早于当前双轴最晚 completedAt；plan/acceptance/review 经 qa-run 以 `gate-*` 落盘。Standards 无发现降噪，基础设施失败不自动换模型或同轮重派。
- **边界**：不升级 Schema 5，不新增 Hook、HMAC、语义正则裁判或实现代理；不修改 C8/C9 历史正文。结构化覆盖只能防漏行、错绑定和假引用，不能证明审查者语义判断正确。
- **验证与状态**：新增纯函数、真实 CLI、Helper 失败安全和真实 Playwright 目标裁剪证据；最终全量交付、独立双轴、人工终审及下一次干净会话 `/implement` dogfood 分开记录，未完成前保持待审查/待发布验收，不宣称节时收益。

### 30. 双模型审查与安装契约收敛（11-18，ADR-0057 后续）

- **审查输入**：C8/C9 两份真实 `retro-evidence`；r1 双轴由 GPT-5.6-terra（Standards）与 DeepSeek 4.1（Spec）独立完成并封存。Standards 无发现；Spec 报 TC07-5、TC02-7 两项回归保护缺口。
- **交叉质询**：Terra 证伪两项 P-M，确认属于“当前行为正确、未来回归可能静默通过”的测试保护问题；DeepSeek 反查 Standards 无发现，确认安装器与 README 的工具索引漂移，并指出 `pnpm qa:check` 与 gate 日志 argv 形状不一致。
- **修复**：新增 `templates/qa-browser-helper.mjs` 并纳入五脚本逐字同步；README 补 `qa-spec-review.mjs`、`captureTargetGeometry` 与 gate 直调说明；流程模板改为“helper 提供时使用，未提供时按同一契约自写”；新增 TC02-10、TC07-5 正向保护；修正 ADR-0057 决策 10 与 qa-plan 过期计数。
- **验证**：361/361 工具测试、69/69 文档契约、ESLint exit 0、acceptance PASS、真实 Chrome TC09 4/4、五个脚本与模板 `cmp` 全部一致；证据见 `impl-full-tooling-tests-audit.log`、`gate-acceptance-audit-2.log`、`tc09-visual-target-audit.log`。
- **状态**：r2 Spec 轴封存 `[P-M1] 已修`、`[P-M2] 已修`，TC07-5 判“变更成立”；按用户指令未再派 r2 Standards 子代理，主代理直接审查仅修正文档，不构成独立凭据。`qa-check review` 仍因 `REVIEW_RAW_MISSING`、`STALE_REVIEW_PACKAGE`、`MISSING_REVIEW_REPORT` 与 `MISSING_VERIFICATION` 阻塞；详细审计记录见 `docs/reports/2026-11-18-qa-workflow-audit-remediation.md`。

## 阶段十：双报告联合审计硬化与双栈闭环（11-22，2 次）

> 来源：结合主仓 Swarm 四路深度审计与外部独立仓审计报告，经源码逐项复核去伪存真与 7 轮 `/grill-me` 决策收敛，按标准车道分 **Phase 1（P0 止血）** 与 **Phase 2（P1 双栈/解析器/技能闭环）** 两批串行落地；P2 拆单体与 `QA-WF-07` 文档精简继续按 `docs/plans/qa-workflow-backlog.md` 暂缓至真实业务 dogfood 后推进。

### 31. `e4e9c0d` Phase 1：清理含凭据遗留脚本并修复门禁引擎与规则 P0 缺陷（11-22）

- **解决什么**：主仓仍跟踪 6 个含明文账号密码与真实 `refresh_token` 的早期一次性验收脚本；本地存储认证键扫描漏掉本项目 Zustand 认证键 `ai-app-auth`；r2+ 单轴复用时仍用当前轮 challenge 匹配复用轴转录导致「转录（强）」静默降级；`transcriptTimes` 未校验同 `binding` 唯一性存在覆盖风险；`bindingNamedBy` 依赖 Node 22.5+ 专有 `path.posix.matchesGlob` 破坏跨版本可移植；`setup-qa-workflow` 将 `triage-labels.md` 写死为必选造成初始化死锁；`qa-workflow-guide.md` 错标 `retro` 且漏列 `/to-tickets`；`qa-check.mjs` 提示残留不存在的 `qa:run`，`.claude/rules/` 残留不存在的 `security-reviewer` 智能体、未使用语言扩展名与错误大小写 `Agents.md`。
- **主要改动**（14 个文件，+314/-759，特性目录 `.scratch/qa-workflow-p0-hardening/`）：
  1. **安全清理（OPT-01）**：从仓库移除 6 个含明文凭据的历史验收脚本（不重写 Git 历史、不动 `.scratch/` 历史审计快照，凭据轮换列为人工安全动作）。
  2. **引擎止血与模板同步（OPT-02/03/04/05/08）**：`AUTH_BYPASS_PATTERNS` 本地存储键名扫描扩展至 `(?:token|auth|session)`；新增 `axisTranscriptTarget` 集中收口单轴转录核验上下文（复用轴按旧轮 `round`/`nonce` 核对且不被刷新后的当轮 `collect` 时间误杀）；`transcriptTimes` 按 `binding` 唯一性计数保护并回退 `.source.json`；新增零依赖 `matchPosixGlob` 替换 `path.posix.matchesGlob`；3 处 `qa:run` 提示改为 `node tooling/scripts/qa-run.mjs`；逐字同步 `templates/qa-check.mjs`。
  3. **死锁解除与文档/规则对齐（OPT-06/07/08）**：`setup-qa-workflow/SKILL.md` 将 `triage-labels.md` 改为仅安装 `triage` 时必选；尊重既有契约测试保持 `qa-test-planner` 允许模型调用，修正 `qa-workflow-guide.md` 人工独占表补入 `/to-tickets` 与 `/retro`；清理 `.claude/rules/security.md` 与 `git-workflow.md` 模板残留。
- **验证与审查**：先红后绿新增 8 条回归与契约测试（`369/369` 全绿，`delivery-01.log`）；Antigravity 宿主下完成 r1/r2 两轮独立子代理双轴审查（r1 捕获并闭环 `[S-J1]` 与 `[P-M1]`，r2 双轴零新发现）；`gate-review-01` 机器校验 `PASS`（来源核验：自述凭据（弱）），经人工终审确认后本地提交 `e4e9c0d`。

### 32. `9b51c32` Phase 2：浏览器双栈兼容、解析器词法加固与技能生态闭环（11-22）

- **解决什么**：`qa-browser-helper.mjs` 的 `captureMobileGeometry` 直接调用 `ego-browser` 专有 `page.cdp`，Playwright 侧无法复用；`splitMarkdownRow` 未支持转义 `\|` 与 `qa-spec-review.mjs` 实现分裂；`importedSpecifiers` 逐行扫描可被跨行动态 `import()`/`require()` 绕过；`pnpm-workspace.yaml` 解析不支持行尾 `#` 注释、多级 glob 与 `!` 排除项；`stripComments` 缺少 Python 三引号与 JS 模板字符串 `${...}` 嵌套注释/引号处理；`r4+` 超上限无提醒且 `WORKFLOW_SKILLS` 遗漏闭环技能；部分技能存在衔接与红线张力（`diagnosing-bugs`、`resolving-merge-conflicts`、`deploy-prod`、`ask-matt`、`to-tickets`、`code-review`）及 `docs/teach/qa-workflow/GLOSSARY.md` 残留 `CONTEXT.md` 旧口径。
- **主要改动**（17 个文件，+852/-132，特性目录 `.scratch/qa-workflow-p1-ergonomics/`）：
  1. **浏览器双栈兼容（OPT-09）**：`captureMobileGeometry` 按能力探测同时兼容 `ego-browser`（CDP）与原生 Playwright（`setViewportSize` + `viewportSize` 在成功与异常 `finally` 复位），均不支持时抛 `TypeError`；按决策维持 ADR-0054 简洁边界，暂不引入 `storageState`。
  2. **解析器加固与并发（OPT-11a~d）**：`qa-spec-review.mjs` 统一导出支持转义 `\|` 的 `splitMarkdownRow` 供 `qa-check.mjs` 复用；`importedSpecifiers` 改为全文匹配静态导入并复用 `maskStringLiterals` + `inPageSegmentEnd` 提取动态 `import(...)`/`require(...)` 括号参数（兼顾跨行与 `require(path.join(...))`）；`workspacePatterns` / `expandWorkspacePatterns` 支持行尾 `#` 注释、多级 glob、`!` 前缀/通配排除项与 `Promise.all` 并发目录扫描；抽取单一 `scanJsSegment` / `scanTemplateLiteral` 统一 JS 词法单次扫描，并为 Python 补齐三引号保护。
  3. **超上限提醒与技能闭环（OPT-12/13）**：`r4+` 轮次输出超自动复审上限强 `NOTE`（不新增硬阻断）；`WORKFLOW_SKILLS` 补全 `grill-me`、`domain-modeling`、`codebase-design`、`setup-qa-workflow`；`diagnosing-bugs` 与 `resolving-merge-conflicts` 尾部追加项目定制并同步 `templates/skill-customizations.md`；`deploy-prod` 预检增加终审状态核对；`ask-matt` 清理 3 个不存在上游技能并补列本仓核心技能；`to-tickets`/`code-review` 补齐上游升级保留标记；修正 `docs/teach/qa-workflow/GLOSSARY.md` 为 `GLOSSARY.md`；全部 5 个核心脚本与安装模板保持逐字节一致。
- **验证与审查**：先红后绿新增 12 条回归与契约测试，全套交付单测 `381/381` 全绿（`delivery-02.log`）；Antigravity 宿主下完成 r1/r2/r3 三轮独立子代理双轴审查（r1 捕获并闭环 `[S-H1]`、`[S-J1]`、`[P-W1]`、`[P-W2]`；`delivery-01` 暴露 `TC08-1` 路径拼接回归后修复并经 r3 双轴零发现闭环）；`gate-review-01` 机器校验 `PASS`（来源核验：自述凭据（弱）），经人工终审确认后提交。本阶段仅优化工具与技能，不冒充 `QA-WF-01` 干净会话业务核心链路 dogfood，发布验收债仍由下一次真实业务需求关闭。

## 阶段十一：真实业务复盘驱动的 v2.1 审查降负与防线闭环（11-25，ADR-0065）

### 33. `1b31f11` v2.1 Batch 1：静态预检前置、`seal` 同步阻断、v2 必审对账、双指纹与 0 子代理硬拦截（已随阶段十二 Phase 3 完成发布验收）

- **解决什么**：聚合四份真实业务试跑（`agent-eval-benchmark-dashboard`、`agent-runtime-resilience`、`agent-runtime-resilience-delivery-closure`、`mcp-integration-governance`）完成只读基线统计（`QA-WF-02`，见 `docs/reports/qa-wf-02-baseline-2026-11-25.md`：14 条唯一编号、40 处 `:1` 引用、1 处 `check(true)` 伪断言、170 条 `SPEC_REVIEW_SOURCE_INVALID`、113 条 `SPEC_PLAN_CHANGE_REVIEW_MISSING`、25 条 `VERIFICATION_BEFORE_REVIEW` 等），并经独立对抗审查与 5 轮 `/grill-me` 决策收敛（`docs/plans/2026-11-25-qa-workflow-v2-first-principles-redesign.md`、`docs/plans/2026-11-25-qa-workflow-v2-adversarial-review-and-ablation.md`），识别阶段 6 四类根因：① **计算与认知错配**：`mcp` 70 文件全量双轴 47.2m 仅抓出 3 处可 1 秒机检的样式与英文注释 S-H，且因漏改单行按钮 `h-10` 用尽 r3 上限；`closure` 出现 `check(true)` 伪断言；② **全量手抄表反噬与 `:1` 漏洞**：`mcp` r1 Spec 抄写 106 行五列表耗尽 70.0m / 282 次调用并在后半段幻觉；`eval` `r4-spec-axis.md` 40 行全填 `:1` 且 0 工作流子代理自签却 `PASS`；③ **先封存再检格式与四处机械误报**：「无新增审查发现」未命中 `hasNoFinding`、`.scratch/<feature>/` 前缀未剥离、只读诊断采集误报 `SYNTHETIC_INPUT`、`sh -c` 包装致命令不匹配；④ **`.scratch/` 盲区死锁**：`evidenceTree` 忽略 `.scratch/` 迫使审后无差别重跑全部交付命令，在 `resilience` 触发动态日志字符数漂移死锁。
- **主要改动**（创建 `ADR-0065` 修订并局部取代 `ADR-0057`，特性目录 `.scratch/qa-workflow-v2-batch1/`）：
  1. **1 秒本地静态预检（`tooling/scripts/qa-preflight.mjs`）**：在阶段 4 收尾与 `review-package collect` 默认执行（支持 `--skip-preflight` 应急与 `--strict`）：ERROR 级拦截 `scripts/` 字面永真伪断言（`check(true)`/`assert(true)`/`assert.ok(true)`/`expect(true).toBe(true)`/缺非零退出）及 `spec.md`/`qa-plan.md` 交付命令不一致或空操作占位；WARN 级提示 Diff 纯英文注释（剥离字符串字面量）、非 `DESIGN.md` 白名单十六进制色值（跳过单行注释）与同文件交互按钮 `<44px`（跨行 JSX 开标签追踪）全量行号。明确仅清场静态违规，不替代 Spec 语义与人工终审。
  2. **封存前同步校验、误报修复与 0 子代理硬拦截**：共享校验逻辑全部收敛至 `tooling/scripts/qa-spec-review.mjs` 供 `review-package.mjs seal` 在生成 `.source.json` 前同步阻断，消灭纯格式废轮；修复 `hasNoFinding` 中文否定变体、路径前缀归一化、`SYNTHETIC_INPUT` 放行只读诊断采集（含挂点初始化、`push` 与只读属性读取）及 `qa-run --script <path>`（仅截获前导入口参数，不劫持普通命令自带的 `--script`）；在 Claude Code 主会话目录可读且存在本项目主会话转录时，若未复用轴自称 Claude `subagent` 却既无 `code-review` 调用又无未复用轴同 nonce 子代理转录，升级为 `BLOCKED`（`REVIEW_PROVENANCE_UNVERIFIED`），对外部宿主与 `external-session` 保持零误伤。
  3. **`QA Review Coverage: 2` 分级对账与封堵 `:1`**：兼容 `v1` 五列表；`v2` 清单按 `changed=true`、`browser`/`api`、`status≠PASS` 或 `Priority=P0` 自动标注 `required` 必审行并由 `acceptance` 生成预填骨架 `_qa/spec-review-skeleton.md`，Spec 原文改为四列表仅核对必审项，存在常规通过项时要求真实填写 `## 抽检范围`（禁止空标题或保留骨架 `<请写出...>` 占位符）；全版本 `citationIsValid` 要求引用目标行前后 `±5` 行窗口（排除 `import` 与注释）命中真实测试或断言谓词及非零退出分支，彻底拦下 `:1` 敷衍。
  4. **`qaArtifactsDigest` 双指纹新鲜度与免重跑**：`review-package.json` 新增 `qaArtifactsDigest`（哈希 `scripts/`、`screenshots/` 与剔除 `## 交付验证` 段的 `qa-plan.md`）；仅 QA 产物变化报 `STALE_QA_ARTIFACTS`（`BLOCKED`）；新版 `evidenceTree` 与 `qaArtifactsDigest` 双指纹均未变时，既有同 tree、`exit 0` 且不早于基线的交付日志免除 `VERIFICATION_BEFORE_REVIEW` 重跑（不绕过门禁日志与人工时序提示）。
  5. **文档与模板同步**：更新正本（179 行 `<= 180`）、指南、`code-review` / `qa-test-planner` / `implement` / `setup-qa-workflow` 技能、`tooling/scripts/README.md`、`skill-customizations.md` 及安装模板 `qa-workflow.md`（180 行）与五个核心工具脚本，并保持与模板逐字节一致。
- **否决与暂缓边界**：明确否决「主代理高危快审制度化」与「429 自动续传」；将单轴分级豁免（`Level A/B/C`）、`OPT-10` Playwright `storageState`、`qa-browser-helper.mjs` DPR/原生截图修复、大特性拆审与 `/handoff` 版本化留待 Batch 2 / 专项 ADR 推进。
- **审查闭环与亲自复审补强**：
  - 标准车道内经 TDD 先红后绿完成 r1–r3 独立双轴审查闭环（r1 捕获并修复 `[S-H1]`、`[S-J1~S-J3]`、`[P-W1]`、`[P-W2]`，`[S-J4]` 默认驳回；r2 复核 `TC03-2`；r3 双轴判已修且无新发现；`gate-review-2` 机器校验 `PASS`，来源核验：自述凭据（弱））。
  - r3 后规划模型亲自对全部改动做拉网复审，进一步查出并补齐 7 项边界与索引漂移（`qa-run --script` 防误劫持、`qa-spec-review` 中文否定/`process.exitCode = 0` 正则回溯/`## 抽检范围` 防空标题绕过、`qa-check` 单轴复用防逃逸与诊断只读属性放行、`qa-preflight` 永真字面/注释色值/`extractOpeningTagWindow` 跨行按钮窗口，以及 `README.md`、`qa-workflow-guide.md`、`implement/SKILL.md` 与 `skill-customizations.md` 索引同步），补充对应回归测试至全量 **398/398 通过（fail 0）**、ESLint 通过、`qa-preflight` 0 ERROR / 0 WARN、模板与工具逐字节一致（本地提交 `1b31f11`；发布验收已于阶段十二 `v2.2` Phase 3 双对照 dogfood 一并闭环）。

## 阶段十二：真实事故驱动的 v2.2 治本闭环、单体拆分与 Phase 3 双对照发布验收（11-26，ADR-0066，4 次主仓提交）

> 来源：首个 `v2.1` 真实业务标准车道试跑（`.scratch/tools-workbench-ia-migration/`）发生 239.6 分钟阶段 6 耗时倒挂与 Spec 三轮 `seal` 失败，经一手源码与 11 份子代理 JSONL 深度复盘、融合 Kimi 对抗审查并经 8 轮 `/grill-me` 锁板，按 **Step 0（隔离封存 `b8da019`）→ Phase 1（`07ef09d`）→ Phase 2（`d463e90`）→ Phase 2.5（`9be2aa9`）→ Phase 3（双对照发布验收）** 串行收口。

### 34. `07ef09d` v2.2 Phase 1：不可变审查快照、冻结屏障、错误路由、`Coverage: 2` 增量继承、Rename 折叠与 `OPT-15`/`QA-WF-07`（11-26，ADR-0066）

- **解决什么**：根治审查中工作区三轮踩脏、`SCRIPT_DIR + BROWSER_SCRIPT` 变量闭包解析缺口致 Spec 三轮 `seal` 100% 失败、`Coverage v2` 退化 40/40 全必审与 r2 全量重填、577 KB 搬家 Diff 膨胀、`P-M5` 跨轮撞号、`DESIGN.md` 规范红线与视觉配方混为一谈、r3 上限与 `BLOCKED` 终态矛盾，以及 `qa-workflow.md` 180 行硬锁与 `CLAUDE.md` 臃肿。
- **主要改动**（新建 `ADR-0066` 修订 `ADR-0033`/`0054`/`0065`，特性目录 `.scratch/qa-workflow-v2-2-phase1/`）：
  1. **轻量不可变快照与冻结屏障（`P0-1`）**：`review-package collect` 生成 `_qa/round-snapshots/r<n>/` 与 SHA-256 `manifest.json`，`seal` 基于快照校验；双轴全部达终态前冻结全部代码与文档/QA 输入，变脏必判 `SUPERSEDED`（`BLOCKED`）。
  2. **原生 Executor、2 秒预检与三类错误路由（`P0-2`）**：`qa-run --executor ego-browser --script` 原生直驱，修补 Shell 变量闭包解析；删除无限重试提示，收口为 `REVIEWER_EDITABLE`（至多重试 1 次）、`PACKAGE_INVALID`（0 重试停手）与 `INFRA_UNAVAILABLE`（`WAITING_INFRA`）。
  3. **分组对账、哈希继承与 Rename/Delta 折叠（`P0-3`/`P0-4`）**：平滑扩展 `QA Review Coverage: 2` 引入 `reviewUnits` 分组与内容哈希 `unchanged` 继承；`git diff -M` Rename 折叠与相邻快照机器 `delta.diff` 正式取代 `HR-TC07-7`。
  4. **编号防撞、分层指引、`r2` 上限与文档瘦身（`P0-5`/`P0-6`/`OPT-15`/`OPT-17`/`QA-WF-07`）**：新增 `FINDING_ID_COLLISION` 校验与 `scaffold-report` 自动骨架；`DESIGN.md` 显式区分 `S-H` 阻断与 `S-J` 默认驳回；收紧自动上限为 `r1 → r2 → WAITING_HUMAN`（`r3+` 需 `--allow-manual-round`）；解除 `qa-workflow.md` 180 行硬锁并瘦身 `CLAUDE.md`。

### 35. `d463e90` v2.2 Phase 2：规划减负、`qa-preflight` 扩充、`/handoff` 强绑定、基础设施治本与 `OBS-1`（11-26）

- **解决什么**：压降阶段 5 浏览器重验税与历史反复碰壁的 6 类基础设施痛点，补齐 `/handoff` 历史防覆写与日志强绑定，并用零新增框架的字段级度量替代事后猜耗时。
- **主要改动**（特性目录 `.scratch/qa-workflow-v2-2-phase2/`）：
  1. **规划期减法与预检扩充（`P0-7`）**：`qa-preflight` 新增 `DESIGN.md §10` 路由登记、任意字体、重名样式常量与分流预检；`/implement` 阶段 5 前强制预检并提示局部切片编辑。
  2. **6 项基础设施治本（`INFRA-1~6`）**：`locator.screenshot()` + 弹层预清理 + `node:zlib` 跨平台裁剪、390px 移动视口 Playwright 分流、`resolveBaseUrl()` + `engines.node >= 22`、`createMarker` 429 拦截、`parseBinding` 单行修复，并修复存量红灯 `session-state-sync.test.ts`。
  3. **`/handoff` 强绑定与 `OBS-1` 字段级度量**：交接文档改为保留历史节并强绑定最新 `qa-check` 与单测原始日志；在 `review-challenge.json`、`.source.json`、`review-package.json`、`qa-run` 日志直接写入 `dispatchedAt / startedAt / completedAt`、`sealAttempts`、`diffBytes`、`reviewUnits`、`repairAndWaitMs` 等字段。

### 36. `9be2aa9` v2.2 Phase 2.5（`OPT-14`）：拆单体 `qa-check.mjs` 为六子模块、单源去重与日落旧双轨（11-26）

- **解决什么**：消除 3,000+ 行单体 `qa-check.mjs` 的维护瓶颈与无 `review-challenge.json` 历史旧双轨死代码，吸收 Phase 1 `S-J1~S-J3` 跨脚本重复定义。
- **主要改动**（特性目录 `.scratch/qa-workflow-v2-2-opt14/`）：
  1. **无环六模块重构 + 薄入口**：拆分为 `tooling/scripts/qa-check/` 下 6 个严格分层无环子模块（`plan`、`script-scan`、`provenance`、`spec-coverage`、`acceptance`、`review-triage`）+ 173 行薄入口 `qa-check.mjs`，100% 保持原导出与 CLI 兼容、零外部依赖。
  2. **日落旧双轨与单源去重**：移除无 `review-challenge.json` 的旧转录双轨死代码，缺失或损坏 challenge 一律阻断输出 `MISSING_REVIEW_CHALLENGE`（`BLOCKED`）；`PREDICATE_KEYWORDS`/`hasPredicateInText`/`REREVIEW_STATUS_PATTERN` 单源于 `qa-spec-review.mjs`，`sha256`/`sha256FileOrNull` 单源于 `review-package.mjs`；升级安装模板逐字节校验至 `templates/qa-check/` 目录级。

### 37. `12c3cce` Phase 3 干净会话双对照发布 Dogfood 与全仓摘标收口（11-26）

- **验收方式**：另开两场全新独立干净顶级会话，在两个隔离 worktree 中分别执行效率轨与质量防线轨双对照，并与原 `.scratch/tools-workbench-ia-migration/` 事故基线及 `blind-mutation-key.md` 逐项核验：
  - **对照 A（效率轨，`.scratch/tools-workbench-ia-migration-v2-2`，原分支 `phase3/control-a`）**：原题复验 `/tools` 工作台迁移。首轮双轴关键路径 **5.12 分钟**（Standards `3.25m` / 46 次调用 / `sealAttempts: 1`；Spec `5.12m` / 60 次调用 / `sealAttempts: 2` 即格式重试 1 次过、包错 `0` 重试），全流程活跃总耗时 **32.0 分钟**（含规划、搬迁、3 条真实浏览器验收截图、双轴审查与 9 项交付日志，较旧版仅阶段 6 `239.6 分钟` 压缩 **86.6%**）；18 对 Rename 文件压缩 **91.13%**（纯代码不含 28 KB 新增 `spec.md` 压缩 **82.4%**，全包 `121,979 B` 较旧基线压 **78.87%**，经 `/grill-me` 人工裁决确认达标）；`gate-acceptance-01`（139ms）与 `gate-review-01`（109ms）均一次 `PASS`，零工作区踩脏、零编号冲突。经人工终审确认后，业务代码已线性合入 `master_newjob`（`7ff16f1`）并推送远端，临时 worktree 已清理，完整审计证据归档至本机 `.scratch/tools-workbench-ia-migration-v2-2/`。
  - **对照 B（质量防线轨，`.scratch/profile-quick-nav-anchor`，原分支 `phase3/control-b`）**：零剧透植入 4 类历史高发变异（`M1` 移动锚点滚错宿主、`M2` 无语义按钮绑定、`M3` 空白 `VisualTarget` 截图、`M4` 减动效首读错误）。`r1` 独立双轴在无提示下 **`4/4` 全部阻断级独立检出**（`M1` `[S-H2]`/`[P-W5~6]`、`M2` `[P-W1~2]`、`M3` `[P-M1]`/`[P-W7]`、`M4` `[S-H1]`/`[P-W3~4]`），另捕获 2 条真实 `S-H`；`r2` 全修闭环并用 `ego-browser` 真实渲染 `390×844` 截图（`variance=559.4`），四次 `seal` 全部 `1` 次通过，`gate-review-01` `PASS`（86ms），全程活跃 **21.85 分钟**，零踩脏、未越界 `r2`。临时 worktree 已清理，原始审计证据归档至本机 `.scratch/qa-workflow-v2-2-phase3/control-b-archive/profile-quick-nav-anchor/`。
- **收口状态**：经 5 项 `/grill-me` 终审锁定，正式关闭 `QA-WF-01`、`QA-WF-05`、`QA-WF-07`，全仓摘除 `v2.2` 发布验收暂挂标注，形成摘标提交 `12c3cce` 并与 `/tools` 业务合入提交 `7ff16f1` 一并推送至 `origin/master_newjob`。

### 38. `c92f860` 真实慢车道复盘驱动的确定性审查工具修复（步骤 1）与发布 Dogfood（11-28）

- **解决什么**：针对 `.scratch/eval-real-execution-honest-scoping/` 真实慢车道复盘暴露的四类确定性工具缺陷（见 `docs/reports/2026-11-27-qa-workflow-real-slow-lane-optimization.md` §4 步骤 1），在不立 `v2.3`、不改 Schema 4 的前提下一次性修清工具回归问题。
- **主要改动**（特性目录 `.scratch/qa-workflow-v2-2-fix-1/`）：
  1. **单源行锚定 FindingId 解析与整局无发现语义**：`qa-spec-review.mjs` 统一支持 `## S-H1`、`## [S-H1]` 及历史行首 `[S-H1]`，正文引用与示例不参与新发现登记或撞号（既有方括号引用仍可作复审响应）；`hasNoFinding` 仅在零定义时接受整局声明，局部「无发现部分」与例外列表不再吞掉真实发现。
  2. **混合 changed 骨架按行拆组**：同一 `reviewUnit` 中 `changed` 与 `unchanged` 断言拆成独立复核行并分别预填待判值与「不适用」，消除首次 `seal` 矛盾阻断。
  3. **`seal` 写前保护与 `qa-run` 统一错误前缀**：`sealReview` 在写轴指标前检查 `.source.json` 是否已存在，后续失败不再将已 `returned` 终态覆盖为 `failed`；`qa-run` 自身错误统一输出 `[qa-run][ERROR]` 前缀，流程指引禁止管道过滤后读取旧日志 `exit 0`。
- **发布 Dogfood 验收**：2026-11-28 在 Antigravity 宿主下以最小真实非核心修复（`.scratch/agent-doc-tree-fix-1/`，修复 `formatOutlineTreeToMarkdown` 跳级标题深度与缩进，业务提交 `e212b11`）走完标准车道全闭环，r1 独立双轴并行封存且均无发现、`gate-review-final` 机器校验 PASS（来源核验为「自述凭据（弱）」）；未在本次 dogfood 自然触发的异常分支（如混合 changed 骨架拆行、重复 seal 保护、`qa-run` 重名错误等）均由 `470/470` 工具自动化回归与 `254` 份历史原文只读回放覆盖（不宣称全分支真机覆盖）。经人工终审确认后摘除步骤 1「待发布验收」标注。

### 39. `1f6569f` 只读新鲜度预检、WAITING_HUMAN 停手白名单与双轴分歧对照（步骤 2）与发布 Dogfood（11-28）

- **解决什么**：针对真实慢车道复盘暴露的旧验收/旧清单进入新审查包、`WAITING_HUMAN` 后手工改脏产出自造门禁错误、双轴分歧需翻全文以及后台认领真源不清问题（见 `docs/reports/2026-11-27-qa-workflow-real-slow-lane-optimization.md` §4 步骤 2）。
- **主要改动**（特性目录 `.scratch/qa-workflow-v2-2-fix-2/`）：
  1. **只读新鲜度预检**：`qa-spec-review.mjs` 与 `qa-check/spec-coverage.mjs` 在 `_qa/spec-review-checklist.json`（v1/v2）扩展记录 `evidenceTree` 与剔除 `## 交付验证` 后的 `qaPlanDigest`；`review-package.mjs` `checkSealability` 只读校验摘要与按时间+自然文件名序最新一条完整 `gate-acceptance-*.log`，放行合法 `ASSERTION_BLOCKED` 且不在 `collect` 内重跑验收覆写 `_qa/`，对旧树、旧计划、`FAIL` 或 `STALE_EVIDENCE` 一律 `PACKAGE_INVALID` 阻断；`writeAcceptanceArtifacts` 仅在可封存验收时写出清单与骨架。
  2. **`WAITING_HUMAN` 停手白名单与硬防**：不新增 `_qa/waiting-human.json` 或 ADR；`qa-check/review-triage.mjs` 拦截最新轮首次提出未经复审即标「已修」为 `UNREVIEWED_FIX_CLAIM`（`BLOCKED`）并纳入人工决策包；`scaffoldReport` 与 `qa-check` 支持 `## 双轴分歧对照` 并在决策包并列呈现。
  3. **`.source.json` 真源认领与薄入口**：同步文档与技能模板明确 `.source.json` 与原文 SHA-256 为封存真源（已有凭据禁止重派与手改 `_qa/`）；保持 `qa-check.mjs` 薄入口 153 行 ≤ 180 行，全量脚本测试 `483/483` 通过。
- **发布 Dogfood 验收**：2026-11-28 以步骤 3（`.scratch/qa-workflow-v2-2-fix-3/`，本地提交 `d1f0ff5`）走完标准车道全闭环实测验证：`gate-acceptance-1` 成功拦截微调后旧树日志（`STALE_EVIDENCE`），`gate-acceptance-2` 与 `gate-collect-1` 验证通过只读新鲜度预检；`r1` 双轴独立审查均 `sealAttempts: 1` 一次封存并经 `.source.json` 哈希认领；阶段 7 回填 `## 交付验证` 未触发 `STALE_QA_ARTIFACTS`。未在本次 dogfood 自然触发的异常分支（`WAITING_HUMAN`、`UNREVIEWED_FIX_CLAIM` 与合法 `ASSERTION_BLOCKED`）均由自动化回归覆盖（不宣称全分支真机覆盖）。经人工终审确认后摘除步骤 2「待发布验收」标注。

### 40. `d1f0ff5` 零代码规则与提示收口（步骤 3）（11-28）

- **解决什么**：在不修改核心 `.mjs` 工具脚本、不立 `v2.3` 且保留 `grilling` 一次一问协议与 `baseline-upgrade-*` 规则的前提下，落盘优化方案 §4 步骤 3 的五项规则与提示减负及三条停止条件（特性目录 `.scratch/qa-workflow-v2-2-fix-3/`）。
- **主要改动**：
  1. **基线默认只读、一次聚合汇报**：明确阶段 3B 无关既有红标注为既有失败后继续，修改 git tracked 文件离开本特性另起任务，不改变 tracked 文件的本机环境恢复经一次明确确认后可就地执行。
  2. **测试假绿定级与夹具边界**：`code-review` 等文件明确测试使用生产不存在事件或形状导致假绿（或实现声明代替真实可观测结果）归 `[P-W<n>]` 或 `[S-H<n>]`、不得归作 `S-J`；夹具优先共享强类型契约和有出处的生产形状样本，不跨 app 强引内部构造器，也不规定所有低风险测试都走真实工厂。
  3. **需求与规格减法**：保留 `.claude/skills/grilling/SKILL.md` 一次一问协议，选项涉及生产事件、持久化 schema 或公共契约时先读实现再问人；`to-spec` 明确删除实现步骤型 US；`qa-test-planner` 与工作流明确 `init` 冻结前自查断言互斥与可证伪性。
  4. **单批交付面、Advisor 边界与状态播报收口**：控制单批审查交付面不捆审多个高风险独立主题；`prompt-shortcuts.md` 等限定 Advisor 仅在设计冻结前寻找核心反例且截断、不可用或额度耗尽时不自动重取；`CLAUDE.md`（保持 61 行）等将推进中状态变化收口为只写一行中文。
  5. **模板同步与契约测试**：4 份安装模板同步更新且保持零本仓私货，在 `qa-workflow-contract.test.mjs` 新增 `S3-TC01-1` 至 `S3-TC05-1` 共 9 条契约测试（全量 `492/492` 通过，ESLint 0 错误，r1 双轴无发现）。

### 41. `5fe511a` 引入 `reviewUnits` 静态导入闭包继承实验与变异盲测（步骤 4，11-28，ADR-0068）

- **解决什么**：针对真实慢车道复盘中三轮 `reviewUnits` 均出现 `inherited: 0` 的问题——一方面日志改名即令精确 `evidenceHash` 失效，另一方面若只比对测试源码哈希又会在「只改实现、未改测试」时产生危险误继承。
- **主要改动**（14 个文件，`1797 insertions / 38 deletions`）：
  1. **双轨受控继承（ADR-0068）**：在保留轨道 A（既有三哈希一致继承）的基础上，新增轨道 B——在 `spec-coverage.mjs` 实现零外部依赖的 `analyzeStaticImportClosure()`，追踪相对路径、TS `.js`→`.ts`/`.tsx` 映射、`tsconfig.json` `paths`、工作区包与传递再导出，仅当低风险 `unit`/`integration` 单元的测试文件、实现闭包 `closureHash`、冻结断言均未变且当前树真实执行 `PASS` 时允许标为 `inherited`。
  2. **永不降级红线与 Fail-Closed**：安全/权限/隐私/计费、`changed`、`browser`/`api`、非 `PASS` 与「不重跑」永不进入轨道 B；闭包命中环境变量、动态 `import`/`require`、运行时注入、外部 `fs`/`child_process` I/O 或未解析模块时强制置 `closureHash: null` 并写入 `closureInvalidationReasons` 回退 `required`。
  3. **变异盲测与快照回放**：新增 `tooling/scripts/__tests__/qa-review-unit-inheritance.test.mjs`（653 行），以脱敏 r1–r3 快照回放与 `M1`–`M10` 变异盲测确立「零误继承」回退红线，并同步至安装模板与文档。

## 阶段十三：第一性原理正交双轴 `code-review` v3 重构与确定性门禁闭环（11-30，ADR-0069 + 修订 ADR-0068）

### 42. `cef4e13` QA 工作流 v3：正交 `Code`/`Verify` 双轴、预组装上下文、结构化 7 列分流与 ADR-0068 治本（11-30，ADR-0069）

- **解决什么**：针对 `.scratch/stream-event-applier/` 真实业务标准车道复盘与 6 份子代理 JSONL 转录暴露的五类结构性失配——仅 4 个源码文件变更却在阶段 6 消耗约 **5.1 小时**（代理总计 7.3 小时、556 次工具调用、600 万字思维链）、原 `Standards`/`Spec` 双轴越界产生 7 组重复编号与 9 条 `S-J` 默认驳回流水账、纯文本审查者误读 3 张共 1.38MB PNG 导致输入膨胀且旧 `startedAt` 伪装成 7ms、`r2+` 全量双轴陪跑与散文轨迹 4 轮返工、以及 ADR-0068 在多包业务仓中因 `import type`/`.exec(`/宽泛词表/桶文件与测试入口 `vi.mock` 退化为 0% 继承率（特性目录 `.scratch/qa-workflow-code-review-v3/`）。
- **主要改动**：
  1. **正交 `Code` / `Verify` 双轴与三车道路由（新建 ADR-0069，零旧协议包袱）**：正式日落旧 `Standards`/`Spec`、五前缀（`S-H`/`S-J`/`P-M`/`P-W`/`P-X`）与 `## 默认驳回`，建立职责零重叠的 **`Code` 轴**（`C<n>`：Spec 实现完备性、生产漏洞/竞态、明显冗余/死代码、成文规范与 ADR 红线；信息隔离不读测试谓词与 QA 日志）与 **`Verify` 轴**（`V<n>`：测试与过程脚本可证伪性、假绿/跳过与证据真实性），非阻断偏好收口至文末至多 3 条不编号 `## 可选建议（不阻断）`；快车道调整为默认走轻量单轴 `Code` 收尾（直审 diff、免审查包与封存）；非 QA 普通 `/code-review` 按 diff 是否含测试智能正交切换单/双轴；明文取消子代理自跑 `diff`/`shasum` 验快照。
  2. **上下文数据包、`-U8` 与真实墙钟 `wallClockMs`**：`collect` 在当轮不可变快照中预生成 `_qa/review-context/assertion-slices.md`（仅 `required` 未继承单元断言 + 精确源码切片 + PNG 机器元数据，单切片上限 120 行）与 `symbol-index.md`（基于 `git grep` 的变更符号生产/测试命中词法索引，上限 16KB），取消脆弱 `changed-functions.md`；基线与增量 diff 上下文放宽至 `-U8`；`seal` 与清单补齐真实墙钟耗时 `wallClockMs = completedAt - dispatchedAt`。
  3. **`Verify` 预锚骨架、结构化 7 列分流与 `requiredAxes` 精确增复审**：`acceptance` 在 `_qa/spec-review-skeleton.md` 为必审单元预填精确 `path:line`（含注释/import 过滤与 `±5` 行谓词窗口校验），`seal` 容错放行带括号备注结论仍拦截 `:1` 敷衍；`scaffold-report` 与校验器全面迁移为 7 列分流表（`编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由`）取代散文正则；`r2+` `collect` 硬拦截未闭环项（`INCOMPLETE_TRIAGE`），`computeRequiredAxesForFeature` 按生产变更/`spec.md` 与测试/QA 产物变更及待复核编号双向确定性计算 `requiredAxes` 并支持跨树沿用未变动轴。
  4. **确定性防线加厚与修订 ADR-0068 治本**：`qa-preflight` 泛化拦截任意 `assert*/check*/verify*/mark*(true)` 伪断言并告警 `if` 无失败分支静默跳过（`CONDITIONAL_MARKER_SKIP`）；`acceptance` 提取 PNG 宽高与空白方差，拦截空白图（`BLANK_SCREENSHOT`）及声明窄屏/移动断点的纯横屏大图缺失（`MISSING_NARROW_VIEWPORT`，放行 DPR=2 竖屏裁剪）；严格保持宿主无关，以 PNG 机器元数据 + 正面禁读大图引导纯文本模型；在工作流与技能确立「开工/`init` 前非本需求前置问题建议新开独立会话解决后再回本会话」，并在实战指南新增第十二章宿主思考档位建议。ADR-0068 修订补齐四处根因（跳过 `import type`/`export type`、修复 `.exec(` 误判并收窄高风险词表、纯桶文件按具名导出裁剪并防跨语句正则吞并、放行测试入口静态 `vi.mock`/`jest.mock`），基于 `stream-event-applier` 脱敏快照回放与变异盲测保持零误继承。
  5. **`code-review` 渐进式披露重构与全同步**：将 `.claude/skills/code-review/` 拆分为 31 行主路由 `SKILL.md` 与 3 份按需加载参考（`references/{code-axis,verify-axis,qa-protocol}.md`），保持 `CLAUDE.md`（61 行 `<= 65`）、`qa-check.mjs`（155 行 `<= 180`）、6 个无环子模块及零外部依赖，全部脚本、技能与文档同 `.claude/skills/setup-qa-workflow/templates/` 逐字节零私货同步，9 个既有测试套件全量迁移至 v3 契约并新增 `qa-v3-code-verify-protocol.test.mjs`、`qa-v3-context-bundle.test.mjs` 与 `C1`–`C3` 回归用例。
- **阶段 6 独立审查与首次真实业务表现（尚未 Dogfood）**：
  - 工具自身变更经 `r1`/`r2` 独立双轴审查修复 `C1`–`C3`、工具单测 `515/515` PASS 后已本地提交 `cef4e13`；
  - 随后在首个应用 v3 的真实业务特性（`.scratch/eval-dashboard-honesty/`，业务提交 `76f6274`，运行于本机锁定 `CLAUDE_CODE_EFFORT_LEVEL=max` 的 Claude Code 宿主）上，阶段 6 合计仍耗时约 **5 小时 17 分钟**（包含 26 条阻断/复审发现来回、未落盘早停作废重派、单轴先行抢跑与工具机制漏洞），暴露了正交于思维档位的机械短板并直接驱动阶段十四 v3.1（`ADR-0070`）；干净会话真实 `/implement` Dogfood 发布验收待合入后执行并补充对照实测。

## 阶段十四：v3.1 模块化护栏、精准校验与受控单次续传（12-01，1 次 · ADR-0070）

### 43. `84f8367` v3.1 阶段 6 提效防漏与工程左移全面优化（`ADR-0070`）

- **解决什么**：`.scratch/eval-dashboard-honesty/` 标准车道暴露出 `review-package.mjs` 单体臃肿（2,285 行）与旧协议兼容债、单轴先行返回引发抢跑改码、长耗时子代理一刀切禁续传导致成果作废、`extractUnitLeafSlice` 截断与 `buildSymbolIndex` 漏索引、非阻断风格建议占号、以及「只改文件头却原位零改动」假修复穿透等正交于模型思考档位的机制缺口。
- **核心改动**：
  1. **`ARCH-1` 七模块拆分与单轨退役**：将 `review-package.mjs` 拆为无环 7 子模块 `tooling/scripts/review-package/{core,snapshot,context-bundle,dispatch-bundle,delta-hunk,seal,triage-scaffold}.mjs` + `<= 180` 行薄入口，退役 v1 清单、`axis === 'spec'` 与裸行首 `[C1]` 定义（`Coverage: 1` 文档与模板同步清零）。
  2. **100% 宿主无关防抢跑、按轴首审与受控续传（`OPT-1`~`OPT-3`、`OPT-6`）**：严格保留 ADR-0069 宿主中立，新增 `check-ready` 与 `scaffold-report` 全必审轴齐备屏障（`AXES_NOT_READY`）、`seal` live `treeDigest` 漂移判定（`REVIEW_SUPERSEDED`）、`seal --nonce` 强制必填校验、按轴首审判定（`scanCompletedInitialAxes` + `INITIAL_REVIEW_MISSING`）、`record-dispatch`（输出总跨度与末次有效耗时 `effectiveWallClockMs`）及局部修订 ADR-0040/0054 的 `record-resume`（仅限正常结束未 `seal` 明确排除 `INFRA_UNAVAILABLE`，单轴每轮硬上限 1 次 + 固定只读模板 `r<n>-{code,verify}-resume.md` + 全宿主 `[NOTE] 受控续传`）。
  3. **派发包、`spec.md` 入口、预检与两件套修复（`OPT-4`、`OPT-5`）**：`collect` 生成标准化 `_qa/review-dispatch/r<n>-{code,verify}{,-resume}.md`（内置只读快照 `spec.md` 与引用 ADR/`GLOSSARY.md` 入口）与 `_qa/skeleton-{code,verify}.md`；新增毫秒级只读 `seal --dry-run`；修复 `extractUnitLeafSlice` 全切片合并与 `r1` 新测试紧凑锚点表，补齐 `buildSymbolIndex` `--untracked` 与 `deltaChangedFiles` 导出符号兜底。
  4. **结构化阻断校验与旧侧 Hunk 防线（`OPT-7`~`OPT-9`）**：`validateStructuredFindings` 基于历史已登记编号集合 `knownIds` 区分新发现与复审回应，校验合法 `阻断类别` 枚举与 `<path>:<line>` / `<path>（缺失/新建）` 锚点（零自由文本正则）；`r2+` 经 `delta-hunk.mjs` 检验旧侧 `±20` 窗口 hunk（拦截 `FIX_NOT_IN_DELTA`，缺历史定位锚点且无合法移位亦直接阻断，兼顾特性 `scripts/`），支持 `移位：<新path:line>（原因）` 跨文件透传与 `[移位核对]` 高亮；`r2+` 允许标明 `来源：r1 漏检` 的真实阻断发现入 `WAITING_HUMAN`。
  5. **左移规划、唯一 Spec 事实源与执行工程纪律（`OPT-10`~`OPT-13`）**：确立 `.scratch/<feature>/spec.md` 全程唯一事实源并完成 `to-spec` / `to-tickets` / `implement-spec` 契约对齐；`r1` 轻校验 `.scratch/<feature>/us-traceability.md`；仅禁阶段 5 浏览器验收期间并发执行 `build`、严禁无断言批量替换、新增 Playwright 专用 `withAnonymousContext()`（补齐 `ego-browser` 未登录指引），并引导正反双态反例测试与 CLI/术语前置对账。
- **状态标注**：**工具与模板已随 `84f8367` 提交（12-01）；两轴独立审查与干净会话 Dogfood 仍待执行（尚无 v3.1 耗时改善实测证据）**。

## 阶段十五：v4 审查上下文纠偏收口与四轮双轴独立审查（12-03，1 次 · ADR-0072）

### 44. `3bd724f` v4 审查上下文纠偏收口：Phase 0 止血 + 破坏式单路径 + 撤除有害机制（`ADR-0072`，**已通过四轮双轴独立审查**）

- **解决什么**：`.scratch/agent-plan-dag-fix-1/`（`S1`）与 `.scratch/eval-ablation-single-variable-contract/`（`M1`）两次真实需求复盘暴露阶段 6 耗时 96.8–168.9 分钟（子代理累计 143.8–264.1 分钟、单轴 20–55 分钟）、工具链 9 处确定性 Bug、10 次 `seal --dry-run` 失败中 7 次落在 Verify 对账表、以及「基线既有失败豁免」3 处 fail-open 与 `V2` 账本启发式定位冒充已校验事实等结构缺陷。详见 `docs/reports/2026-12-02-qa-workflow-v3.1-retro-and-code-review-latency-first-principles.md`。
- **核心改动**：
  1. **Phase 0：9 处确定性 Bug 与 4 项硬门禁**：`settledBefore` 兼容加粗 `**已修**`（根治 `FIX_NOT_IN_DELTA` 死锁）、`parsePrimaryLocationAnchor` 不按括号内中文分号截断、无发现变体识别、`INCOMPLETE_TRIAGE` 双向修复、日志头改 `# challengeRoundAtRun:`、`qa-plan.md` 等特性根文档纳入 delta 计算、非必审轴拦截（`AXIS_NOT_REQUIRED`）、Verify 对账表两处根因（`normalizeCoverageVerdict` 复用 + `未核实（见 V<n>）` 放行）、阶段 6/7 交付命令规则冲突；门禁补 `--human-approval` 审计留痕、`[WARN][OPTIONAL_SUGGESTIONS_LIMIT]`、`REVIEW_CONVERGED` 自动收敛；工程左移补 `tooling/eval/tsconfig.eval.json` 接入 `pnpm typecheck`、浏览器登录快失败与缩放校准、`qa-run` 防嵌套 `ego-browser`。
  2. **破坏式收口到单一 v4（不保留 legacy 与 `--context-mode` 回退开关）**：撤除「已知既有失败（基线锁定）」整个豁免机制，交付命令非零退出一律 `VERIFICATION_FAILED` 阻断；顺带修正 `extractFailedTestsFromLog` 在存在用例级失败时丢弃文件级失败的 fail-open。
  3. **删除 `V2` 账本 §3 启发式定位**：移除 `scanTestDeclarations` / `findPredicateLineNear` / `title.includes(rowId)` 子串兜底与 45 行谓词窗口，账本只保留活跃证据摘要（存在性 / `exitCode` / 树新鲜度 / 测试计数）与 `required`/`sampled`/`inherited` 分层；§1 标题由「机器校验通过」改为客观表述。
  4. **撤除两条有害协议指令**：取消「直接采信」与「严禁 `sampled` 单元展开写入 `## 对账覆盖`」——后者已实证有害（离线实验中一刀切压制 `sampled` 恰好漏掉历史 `V2`/`V3`）；改为「静态预定位仅作辅助、仍须自核断言谓词」与「`sampled` 中与变更紧密耦合的核心文件仍须做关键断言抽查」。
  5. **软预算口径统一与不设体积上限**：`V1_Balanced` 源码内联 90 KB 改为软预算（超出降级为结构大纲与变动窗口，**不截断 Code-only Diff**）——实测各离线运行 diff 仅占总包 3%–41%，「全量 diff 导致体积膨胀」不成立，截断审查对象会直接伤召回；因此**不设**任何包体或 diff 上限。
  6. **修复 `isVerifyDiffPath` 误判生产代码**：原 `/(?:^|\/)scripts\//` 规则会把 `tooling/scripts/`、`scripts/` 判为 Verify 侧并从 Code 轴 Code-only Diff 中物理剔除，导致 Code 轴完全看不到生产实现；已收紧为仅排除特性目录产物（`.scratch/**`），并新增回归用例锁定。
  7. **文档与模板纠偏**：`ADR-0072` 重写（撤回「100% 召回」「Stage C 7/7 sealed」「注意力 U 型最佳甜蜜区」等过度宣称，补「效果证据口径」段与 29 次运行明细）；指南档位表改为「建议档位、非工作流强制」并保留实发 `output_config.effort` 排查方法；`qa-workflow.md` / `README.md` / 安装模板同步；13 个生产脚本与模板逐字节一致，模板保持占位符与零本仓私货。
- **状态标注**：**已通过阶段 6 双轴独立审查 r1–r4 四轮，共 9 条阻断全部修复并经复审确认**（`qa-check review` 结果 PASS；仓库单测 562/562、`pnpm typecheck` 全绿）。其中 6 条缺陷出自主写测试的恒真断言与收窄谓词，而非生产代码——已沉淀为「每条新断言须做证伪推演」的纪律。v4 上下文架构**效果仍未经受控实验证明**，待真实业务 Dogfood 验证后定态。

## 阶段十六：存量单测红灯归零与 mock 接缝路径漂移治本（12-03，1 次）

### 45. `36b886c` 一元路由测试的配额会话 mock 接缝路径漂移修复（生产代码零改动）

- **解决什么**：v4 纠偏撤除「已知既有失败（基线锁定）」豁免机制后，`apps/web` 存量 5 项红灯（`voice/translate` 2 项、`video/optimize-prompt` 3 项）不再有任何豁免路径可用，必须真正修绿，否则所有跑全量测试的特性都会被卡死。
- **根因**：`withQuotaUnary` 下沉 `@repo/db`（ADR-0002 修订附录）后，管道内部以**包内相对路径**取 `QuotaSession`，而 Web 侧 `apps/web/src/lib/billing/{with-quota-unary,quota-session}.ts` 已退化为 re-export shim；两个路由测试 mock 的旧路径 `@/lib/billing/quota-session` **与真实实现不是同一个模块 → mock 完全不生效** → 真实 `reserveChatQuota` 连库 → 抛 `BillingError('QUOTA_INSUFFICIENT')` → 路由返回 402 而非预期的 200/500。
- **修复**：两个路由测试改从 `@repo/db` 导入真实类并 `spyOn(QuotaSession, 'reserve')`，删除失效的 `vi.mock('@/lib/billing/quota-session')`，按 ADR-0002 修订附录把普通用户 `userRole` 断言由 `'user'` 更正为 `undefined`，复用 `createFakeQuotaSession` 并补 `afterEach` 还原与 402 错误码断言。**生产代码零改动**。
- **共性风险（已报告未改）**：`rg -l "vi.mock\('@/lib/billing/quota-session'"` 命中 17 个测试文件，其中仅这 2 个为红——其余 15 个之所以绿，是因为额外 mock 了 `@/lib/billing/quota-service` 从 `reserveChatQuota` 层截断，属**侥幸生效**；其注释声称「mock 该接缝」但实际 mock 的是不生效的 Web shim，存在误导性。该项超出本次修复范围，另案跟踪。

## 阶段十七：v4.1 Worktree-First 治理收口与双指纹接缝修复（12-05，1 次）

### 46. `0af1ff0` v4.1 Worktree-First 六模块治理收口与双指纹接缝修复（12-05）

- **解决什么**：收口 `docs/plans/qa-workflow-v4-analysis-and-optimization-plan.md` 六大工程治理模块，并闭合独立审查复核发现的 4 处双指纹接缝假绿（原单测以手工常量掩盖 `treeDigest` 与 `evidenceTree` 口径不一致、历史指纹恒等自证、缺 `git fetch` 与 `worktree remove` 静默误删 ignored `.scratch/<other>/`）。
- **主要改动**：
  1. **六模块治理**：凭据正则与脱敏单源（`CREDENTIAL_PATTERNS`/`redactSensitiveText`，仅扫 `evidence/**/*.log` 报 `CREDENTIAL_LEAK_IN_EVIDENCE`）；新增 `qa-worktree.mjs`（`create`/`finish --apply` 只读预演 + `ff-only` + `merge-base` 预检 + 遗留 worktree 只读提醒）与 `MISSING_BUILD_COMMAND` 构建门禁；`init`/`add` 三态过滤 `.scratch/`；Code 轴无发现带核对范围、Verify 轴禁环境 BLOCKED 起假绿号、`reconciliationDocument` 头部 US 覆盖阻塞摘要；`qa-browser-helper` 双栈 `withFailureDiagnostics` 黑匣子统一脱敏落盘 `_qa/debug/`；明确客观车道判据、纯测试修复豁免阶段 5 与单 TC 熔断。
  2. **4 项双指纹接缝修复**：`readReuseFingerprints` 改从 `_qa/spec-review-checklist.json` 取 `computeEvidenceTreeDigest` 口径；`qa-run.mjs` 日志头补 `# qa-artifacts:` 并删除 `snapshotManifest` 恒等 fallback；`finish --apply` 仅在只读预检通过后补全量 `git fetch origin` 并经 `origin/HEAD` 解析远端主干（预演与失败零写）；`finishPreflight` 新增 `foreignScratch` 拦截 ignored `.scratch/<other>/` 防静默删除。
- **验证与关联清理**：重写 `V4.1-TC03-5` 为真调 `qa-run.mjs` 的端到端回归并新增 `V4.1-TC03-8~10`，全量工具单测 **608/608 通过**、改动脚本 ESLint 0 错误、`qa-run.mjs`/`qa-worktree.mjs` 与模板逐字节一致。同日另以 `6713ba8` 消除全量 `pnpm lint` 遗留的 2 处范围外预存 error（`packages/db/src/rag/faq-store.ts:73`、`packages/shared/src/rag-chunk-metadata.ts:88`），并以 `79c2fdf` 清理过期草稿 `docs/plans/2026-11-18-qa-review-integrity.md`（均不单列演进序号）。

## 阶段十八：vNext 四原语架构重构与对抗加固（12-06，4 次 · Schema 5 · ADR-0075，后由 ADR-0077 取代）

### 47. `f7f4388` 确立 vNext 四原语架构 ADR-0075 与 6 Phase 迁移清单（12-06）

- **解决什么**：对 `.scratch/` 9 次真实运行、Schema 4 现行 **13,123 LOC / 18 模块 / 825 条正则**及 45+ 次演进历史做定量审计，暴露出四大底层抽象债（Markdown 兼作关系型数据库、4,129 LOC 手写正则闭包继承实测 **0/62 = 0.0%** 收益、兆字节目录拷贝快照 + 5 重重叠指纹、30 个模板镜像累计 223 次触碰 / 30,951 行同步税）与 87.2% 重复命令税。
- **主要改动**：新增 `docs/adr/0075-qa-workflow-vnext-four-primitives-architecture.md` 与 `docs/plans/2026-12-06-qa-workflow-vnext-migration-plan.md`，确立四原语方向（`git-snapshot` 40 字节 `git write-tree` 双正交 OID、`qa-state` JSON SOT + 单向只读 Markdown 视图、`ts-ast-lint` 自动探测宿主 `typescript` AST + 非 TS 降级并退役 ADR-0068 Track B、`verify-dag` 内容寻址缓存与并行验证）及 4 项工程边界（`1-B` / `2-A` / `3-A` / `4-B`），并附三组隔离原型实测（JSON 校验提速 25.2×、快照压缩 >99.99%、命令回放节时 24.7%）。

### 48. `08deaae` 落地 Schema 5 六模块引擎并物理清理 Schema 4 遗留（12-06）

- **解决什么**：将 ADR-0075 四原语落地为单一运行引擎，彻底卸载 Schema 4 的历史包袱与双份模板镜像税。
- **主要改动**：落地 `tooling/scripts/qa-vnext/` 6 个严格无环核心模块（`git-snapshot`、`qa-state`、`ts-ast-lint`、`verify-dag`、`review-engine`、`cli`，初版 **2,964 LOC / 105 正则**，较旧版 13,123 LOC / 825 正则分别压降 **77.4%** 与 **87.3%**）；正式退役 ADR-0068 Track B 闭包继承；物理删除 Schema 4 全部 18 个旧运行模块、旧测试、4 个旧 v4 消融脚本及 `templates/` 下全部镜像 `.mjs`（旧版保留于 tag `0.1`）；34/34 单测通过，ESLint 0 错误。

### 49. `1a8fddb` 全仓活跃提示词、规则与技能同步切换至 Schema 5（12-06）

- **解决什么**：消除核心脚本升至 Schema 5 后与 `CLAUDE.md`、指南及各协作技能口径脱节的问题。
- **主要改动**：同步 15 个文件（`CLAUDE.md`、`docs/agents/qa-workflow-guide.md`、`code-review` 三份参考文档、`qa-test-planner`、`implement`、`implement-spec`、`setup-qa-workflow`、`handoff`、`retro`、`to-spec`、`pr`、`deploy-prod`、`diagnosing-bugs`），统一指向 `qa-vnext/cli.mjs` 与 JSON SOT 协议。

### 50. `a103587` 独立审查驱动的 Schema 5 加固与对抗测试补强（12-06）

- **解决什么**：独立审查者通过逐文件通读与 `/tmp` 沙仓探针实测（归档于 `docs/reviews/2026-12-06-qa-workflow-schema5-code-review.md`），在原 18/18 单测全绿的情况下复现出 **14 项实测缺陷**（S1 状态机 5 项含 `gate` 零审查产物竟 PASS、同轮 `collect` 烧毁 r2 预算与封存死锁、Verify 覆盖度校验死分支、同轮自证已修与 `seal` 不绑定轮次；S2 AST 凭据误报漏报与条件跳过绕过；S3 Git 快照基线吞脏与 `noRerunReason` 全量绕过；S4 CLI 子命令缺失与 `verify-dag` 未接线）。
- **主要改动**：逐项修复 `qa-vnext` 全部 6 个模块（补齐 `gate` 强制校验已封存双轴、幂等 `collect` 与轮次/规范文件名硬绑定、`SPEC_REVIEW_COVERAGE_MISSING` / `SELF_CERTIFIED_REREVIEW` / `FINDING_ID_SEQUENCE_INVALID` 拦截、AST 精确检测与 `verify-dag` 并行接线）；新增 `tooling/scripts/__tests__/qa-vnext-adversarial.test.mjs`（580 行）覆盖跨模块对抗路径，并顺带修正 5 处业务单测弱断言。
- **后续状态**：`qa-vnext`（经加固后 `wc -l` 实测 3,341 LOC / 132 正则）在首个中等真实特性 `.scratch/chat-history-batch-delete/` 上暴露阶段 6 仍耗 134.2 分钟、3.54 MB 账本膨胀与缓存 0% 命中，原 Phase 5.3 Dogfood 未完成即于次日由 ADR-0077（Schema 6）正式取代归档。

## 阶段十九：vNext² 极简架构（Schema 6）与自包含一键安装器（12-07，3 次 · ADR-0077）

### 51. `b0df9ce` 落地 QA 工作流 vNext² 极简架构（Schema 6，ADR-0077）并完成对抗审查加固（12-07）

- **解决什么**：`.scratch/chat-history-batch-delete/`（18 文件）实跑暴露 Schema 5 仍未突破范式天花板——特性目录膨胀至 3.54 MB（56 份日志、51 KB `qa-plan.json`、109 KB Verify 逐行对账），110 条 `coverage.units` 耗时 108 分钟产出 28 条 V 类发现且真实产品缺陷为 **0**，跨轮 `rereviews` 12 次「修错」反致 `r2` 耗时飙升至 `r1` 的 1.9×，中途授权弹窗阻塞 500+ 分钟，且 `_qa/run-cache.json` 命中率为 0%。
- **主要改动**（新建 `docs/adr/0077-qa-workflow-vnext2-radical-simplification.md` 与 `docs/plans/2026-12-06-qa-workflow-vnext2-migration-plan.md`，正式取代 ADR-0075/0069/0070）：
  1. **4 模块 3 原语极简核心 + 物理红线**：建立 `tooling/scripts/qa/{cli,core-git,falsify,review-once}.mjs`（实测 **1,580 LOC / 36 正则**，较 Schema 5 的 3,341 LOC / 132 正则分别压降 **52.7%** 与 **72.7%**，设硬红线 `≤2,000 LOC`、`<50 正则`、无环、本仓私货 0 处）；留档 tag `0.2-vnext` 并物理移除 `tooling/scripts/qa-vnext/` 与 6 个旧单测。
  2. **零台账与执行期证伪**：彻底废除 `qa-plan.json/md`、`coverage.units`、`triage.json` 与全量 Verify 轴，特性核心机器状态收口为 3 份小 JSON（`_qa/state.json`、`review.json`、`ship-receipt.json`）；`qa check` 并发跑 `typecheck || lint || affected_tests`、Diff-Scoped TS AST 预检与 `apps/web/src/**` 单包源码变异门禁（对 `packages/**` 标 `MUTATION_OUT_OF_SCOPE`、纯 UI/CSS 标 `UNCOVERED_BY_MUTATION`，禁止静默 fail-open），记录 `firstFail + latest` 双槽红→绿缓存。
  3. **单轮全量审查 + 三态核验 + 项目规则下沉**：全量独立审查严格封顶 1 轮（保留未截断 `code-only.diff` + 90 KB 软预算 + 关联 ADR 约束自动注入 + 活跃 `evidenceLogs` 白名单）；`qa ship` 执行三态核验（变异转红 / 浏览器探针 / `high-risk` 1 次 ≤5m 定点微复核）与防篡改 `receiptSha256` 落盘，0 次中途授权弹窗；本仓特定规则（`<44px` 触控、全局 `Esc`、Postgres/dev-port 探活）全部下沉至独立插件 `tooling/scripts/qa-rules.mjs`。
  4. **全量切换与验证**：完成 `CLAUDE.md`、`docs/agents/qa-workflow*.md`、活跃技能与模板切换，经两批对抗审查加固后 **55/55 工具单测全绿**，`eval-blind-vnext2.mjs --verify-static --runs 2` 退出码 0。

### 52. `2c93629` 补齐 K=2 实模盲测与靶 A 实测回填，ADR-0077 升态为已采纳（12-07）

- **解决什么**：按 ADR-0077 发布门槛以真模型实测替代估算，验证极简架构在不掉召回的前提下显著压降审查墙钟与产物膨胀。
- **实测证据与改动**：在隔离只读条件下完成 **靶 B · K=2 真模型（`pro`）新旧双引擎无剧透盲测**（6 处盲注 × K=2 = 12 项次，`vnext2` 与 `0.2-vnext` 均 **12/12 = 100%** 召回，`vnext2` 阶段 4 静态即前置拦截 3/6，定点微复核较全量复审耗时降 **29.3%**）与 **靶 A · 18 文件真实特性单轮实测**（`chat-history-batch-delete` `b32bfced`，单轮墙钟 **312.9s / 5.22 分钟**，较 Schema 5 的 134.2 分钟压降 **96.1%**，阶段 4 静态命中 10 处 + 单轮一次性检出 19 条真实阻断/高风险缺陷全覆盖全部产品故障，`_qa/state.json` 仅 **3.3 KB**，0 次中途弹窗）；回填至 ADR-0077 与迁移计划并将其状态正式升为「已采纳」。

### 53. `2e5fbe4` 升级 `setup-qa-workflow` 为自包含一键安装器并修复跨项目软链检测（12-07）

- **解决什么**：跨项目落地时需依赖宿主已安装全套外部技能与前置文档导致初始化易阻塞；同时无插件 pnpm monorepo 下原软链探测可能把 `.pnpm` 第三方依赖误判为本地 workspace 包。
- **主要改动**（23 个文件）：将 6 个通用脚本镜像（`templates/scripts/{qa/*.mjs,qa-browser-helper.mjs,qa-worktree.mjs}`）、规则插件骨架 `templates/qa-rules.template.mjs`、`templates/issue-tracker.md`、`templates/domain.md` 全部内置进 `setup-qa-workflow` 技能包，前置条件精简为「Git 仓库 + Node ≥ 20」，新增 `vNext2-Contract-5` 锁定 6 脚本逐字节同步；修复 `falsify.mjs` `detectWorkspacePackages` 使用 `realpath` 精确判定仓库内真实本地 workspace 包软链，并补充 `Falsify-10` 回归保护。

## 阶段二十：vNext² 零 fail-open 加固、CoW 并行变异与探针核验修订（12-09 ~ 12-10，2 次 · ADR-0081 / ADR-0085）

### 54. `cb14a2f` vNext² 零 fail-open 加固、安全 CoW 并行变异与 Co-Mutator 审查瘦身（12-09，ADR-0081）

- **解决什么**：基于 `tool-metrics-single-fetch` 与 `admin-user-batch-deletion` 两项真实特性产物与双审计报告，经隔离实验确认 8 处机制级 fail-open（浏览器探针 `exit 0` 含 `FAIL` 静默放行、`ship` 态 2 未绑定 `finding.id`、微复核树漂移覆盖 OID、`firstFail` 与 `dispatchedAt` 被覆写、`sh -c` `scriptSha` 退化、`--fresh-browser` 穿透全部缓存、作用域外测试导致变异漂移、`Checkbox`/`Switch` `<44px` 双盲区），并证伪了 Symlink Overlay 变异沙箱在 Vitest 4 下引发致命假击杀（`/@fs/...` 报错误判 100% 击杀）。
- **主要改动**（新建 `docs/adr/0081-qa-workflow-vnext2-hardening-and-acceleration.md` 增量修订 ADR-0077，采纳拍板组合 `1C + 2B + 3D + 4B + 5A + 6A`，经三轮交叉对抗审查收口）：
  1. **零 fail-open 全量封堵**：浏览器输出严格校验（含 `--and-run` 缺省 `kind: browser` fail-closed）、`finding.id` 显式绑定、`sh -c` 穿透脚本哈希（不可解析返 `'unresolved'` 禁复用）、`writeStateMerged` 并发防覆写、`MICRO_TREE_DRIFTED` 拦截、`firstFail` 日志保护、`nonProcessScriptPaths` 严格路径段边界（解决引擎自身触发 `CONDITIONAL_SKIP_IN_SCRIPT`）、`Checkbox`/`Switch`/`input[type="checkbox"]` 触控规则、`3D` 关联脏文件越界阻断与无关并发放行、`ship` 前校验 `lastCheck.relatedFileHashes`（含 3 跳传递依赖与新增测试防陈旧放行）。
  2. **安全提速与隔离构建**：改用 `fs.copyFile(..., COPYFILE_FICLONE)` CoW 零拷贝沙箱（目录权限 `mode 700`）并行变异 + 含 3 跳测试传递依赖哈希的 `_qa/mutation-cache.json`；`qa-rules.mjs` 注入 `NEXT_DIST_DIR=.next-qa-build`（联动 `next.config.ts`/`turbo.json`/`.gitignore`/`deploy.sh`/`clean.sh`）实现隔离构建、零 `next dev` 重启税与同 OID 跨阶段复用，非运行时改动自动 `AUTO_NON_RUNTIME_ONLY` 免构建。
  3. **审查瘦身与规则收口**：Co-Mutator Diff-Aware 兄弟切片取代 90 KB 整文件内联；微复核影响域未触及时增量复用（`4B`）；核心模块清零 `pnpm`/`.turbo`/`.next` 宿主私货并下沉插件；正式废除命中率为 0 的 `@spec(US-x)` 注释锚点（`5A`）。
- **验证与红线状态**：全量工具回归 **71/71 通过**，`eval-blind-vnext2.mjs --verify-static --runs 2` exit 0，6/6 脚本模板逐字节一致；但核心 4 模块增至 **1,999 LOC / 44 粗正则**，2,000 LOC 预算余量归零。

### 55. `781ad68` `browser-probe` 类发现支持无代码 delta 日志绑定核验（12-10，ADR-0085，随飞书推送业务提交附带）

- **解决什么**：飞书 Webhook 推送质量改造实跑中，`browser-probe` 审查发现指向 `.gitignore` 内的 `.scratch/<feature>/scripts/` 探针脚本，因永不出现在 git tree diff 中导致 `qa ship` 恒报 `FAKE_FIX_COMMENT_ONLY` 死锁。
- **主要改动**：新增 `docs/adr/0085-browser-probe-finding-fix-verification-without-git-delta.md` 并同步更新 `tooling/scripts/qa/review-once.mjs` 与其模板镜像——允许 `browser-probe` 类发现在当前 `codeTreeOid` 下凭 `exit 0`、无 fail-open 标记且 `PASS` 行显式绑定 `finding.id` 的探针日志判为 `VERIFIED`（`qa-vnext2-review-ship` 14/14 通过），同时如实记录放宽 delta 不变量的残余假修复风险。
- **连锁影响**：该热修一方面在同次业务提交中直接触碰了 QA 引擎，另一方面将核心 4 模块推至 **2,011 LOC** 击穿 `Contract-1` 2,000 LOC 红灯，并暴露纯文本 `\bPASS\b` 易被假修复击穿的缺口，直接催生次日的 Schema 7 结构性重构。

## 阶段二十一：vNext³（Schema 7）结构性重构与初始化技能合一（12-10，2 次 · ADR-0089）

### 56. `2ebd172` 升级 QA 工作流至 Schema 7（vNext³）：双树 OID、结构化探针契约、废除微复核与混改隔离（12-10，ADR-0089）

- **解决什么**：基于飞书推送（`feishu`）与单视觉系统（`svs`）两项真实特性产物与双方案对抗裁决（`docs/plans/2026-12-10-qa-workflow-vnext3-unified-redesign.md`），系统解决 Schema 6 暴露的五大结构性问题：① 核心膨胀至 2,011 LOC 触发红灯与 H6 文本正则自由文本绕过；② 6 类局部 fail-open（`init --add` 吸收脏态、`0-finding` 后偷改生产源码、`sh -c --root` 漏 `.tsx` 哈希、JSX 属性误变异、`qa-mutate-ignore` 隐藏逃逸变异且无升级路径）；③ 单一 `codeTreeOid` 对作用域外 `@repo/*` 跨包篡改零感知；④ 审查包重复内联与独立微复核失控摩擦（曾耗时 25m02s / 59 次调用）；⑤ 引擎与业务混改污染基线。
- **主要改动**（新建 `docs/adr/0089-qa-workflow-vnext3-unified-redesign.md`，采纳拍板 `Q1-A + Q2-A + Q3-A + Q4-A` 与终审策略 `H-6-A + N-1-A + H-4-A`；注：同提交亦含 ADR-0087/0088 等业务与 UI 改动，本条仅记 QA 工作流演进）：
  1. **双树 OID（`codeTreeOid` + `runtimeDepsOid`）与统一 `classifyFile`**：自动扫描根与子包 `node_modules` 软链并对本地与 `@repo/*` 跨包依赖做 3 跳闭合纳入 `runtimeDepsOid`（排除文档与 3D 并发脏文件），既拦跨包篡改又不误杀并发改动（1,587 文件仓实测 237–389 ms）。
  2. **结构化 `QA_PROBE` + 声明式 `probeContract`（Q3-A）**：彻底删除 H6 文本关键字正则与 `\bPASS\b` 匹配，要求浏览器探针经 `createMarker`/`emitQaProbe` 输出合法 `QA_PROBE` JSON 且全部 `ok: true`；`browser-probe` 审查发现强制携带零 `eval` 声明式 `probeContract`（`requiredKeys` / `equals` / `notEquals` / `sameAs` / `range`），逐字段机器验真。
  3. **单一自适应审查包 + 废除独立微复核（Q2-A）**：`qa review` 收口为唯一 `_qa/review-package.md`（`Unified-K1`：无损上下文折叠 `keep=1` + AST 未覆盖调用点索引 + 置顶 `suppressions[]` 豁免台账 + 仅留 ADR 引用清单 + 去除测试与文档 diff，6 组消融单包压降 44.2%–52.4%、较双份压降 69.6%–69.7%）；废除 `targeted-micro-review`/`--seal-micro` 与 `1C/B3` 免审分支，`human-verify` 与残余争议直通 `unresolvedForHuman[]` 交 `--accept-human` 签章。
  4. **全文件变异豁免升级（Q1-A）与工程守卫**：单文件 100% 变更行被 `qa-mutate-ignore` 豁免（`MUTATION_SUPPRESSED(N)`）或 `init --accept-dirty` 吸收脏基线且无后续 delta（`ACCEPT_DIRTY_BASELINE`）一律强制升级人类签章；新增 `verifyPostReviewScope`（拦 `0-finding` 后及 `findings[]` 外偷改）、全仓 `ENGINE_FEATURE_MIXED_COMMIT` 混改阻断（放行引擎伴随单测/技能/文档）、`init --add` 默认按 `baseCommit` 合并、修复核验失败前置早退不空跑构建、日志压缩（126 份历史日志回放 `feishu` 压降 96.6%）+ 失败签名去重 + append-only `_qa/events.jsonl`。
  5. **红线恢复、TS AST 正则计分与快捷脚本（Q4-A）**：核心 4 模块压回 **1,905 LOC**（`cli 143 / core-git 392 / falsify 809 / review-once 561`），`Contract-1` 升级为 TS AST 精确统计正则数（**34 条 < 50**）并锁定零反向插件依赖；`qa-rules.mjs` 为引擎改动自动挂载 `qa_engine_tests`；根 `package.json` 新增 `pnpm qa:test`；同步 6 份模板镜像、`docs/agents/qa-workflow*.md`、`CLAUDE.md` 与活跃技能。
- **验证**：新增 `tooling/scripts/__tests__/qa-vnext3-union.test.mjs` 覆盖全部对抗反例并集，`pnpm qa:test` **80/80 全绿**（耗时 ~6.8s）。

### 57. `fc728a1` 合并 `setup-matt-pocock-skills` 至 `setup-qa-workflow` 完成统一初始化（12-10）

- **解决什么**：新项目落地时仍需在 `setup-matt-pocock-skills` 与 `setup-qa-workflow` 两个初始化技能之间切换配置问题跟踪器、分诊标签与领域文档，增加心智与同步成本。
- **主要改动**（注：同提交亦含首页/聊天视觉与 `ChatInput` 升级，本条仅记 QA 工作流部分）：将 `setup-matt-pocock-skills` 的问题跟踪器三选一模板（`templates/issue-tracker-{github,gitlab,local}.md`）、分诊标签与领域文档配置完整并入 `setup-qa-workflow`（新项目一次初始化即完成工程约定与 Schema 7 QA 闭环）；物理删除 `.claude/skills/setup-matt-pocock-skills/`，更新 `ask-matt` 与 `claude-qa-directive.md` 引用，并在 `vNext2-Contract-3/4` 中新增旧技能名禁留守卫。

## 阶段二十二：Schema 7 双报告实测仲裁止血、存量红灯归零与对抗审查加固（12-11，2 次已提交 + 工作区待提交加固）

### 58. `ac0e9538` Schema 7 引擎止血补丁（+20 LOC）与审查/工作流协议对齐（12-11，轨道 A + B）

- **解决什么**：针对 `.scratch/knowledge-base-deletion/` 实跑后的两份冲突复盘报告（Gemini4NENO 含附录 A 与 hy4），以一手源码、运行产物、原始转录及 `/tmp` 隔离最小可证伪原型完成实测仲裁（归档于 `docs/reports/2026-12-11-qa-workflow-schema7-final-arbitration-and-action-plan.md`），系统修复 Schema 7 落地的 7 处引擎与协议缺口，并严格剥离无关规则膨胀与业务缺陷。
- **主要改动**（21 个文件，严格按 `1A (+ 1C) + 2A + 3A` 隔离落地；核心 4 模块 **1,905 → 1,925 LOC**、`+20 LOC / +0 正则`）：
  1. **引擎止血补丁（轨道 A）**：
     - **P0-1 单次封存硬锁 + 磁盘双守卫**：`review-once.mjs` 的 `sealReview` 同时校验 `state.review.sealedAt` 与磁盘 `review.source.json` 的 `prevSource?.sealedAt` 并拦截同 nonce 覆写（拒绝违背 ADR-0048 §9 的 `--reseal` 重封提案）；`ship` 校验 `source.sealedAt` 并在 `_qa/events.jsonl` 记录 `reviewSha256`。
     - **P0-2 双树 OID 消歧**：`falsify.mjs` 日志头与 `review-once.mjs` 审查包明确区分 `# runtimeDepsOid:` 与 `codeTreeOid`；`qa-worktree.mjs` `readReuseFingerprints` 优先匹配 `lastCheck.runtimeDepsOid || lastCheck.codeTreeOid` 并兼容匹配两类日志头，恢复 `qa-worktree finish` 绿灯复用命中。
     - **P0-3 / N2 跨包依赖闭合**：`state.review` 与 `review.source.json` 锚定 `runtimeDepsOid`，`verifyPostReviewScope` 对作用域外跨包依赖按 `M`/`D`/`A` 与提交基线做精确核验，拦住审后修改 `packages/*` 重跑 `check` 绕过 `ship`。
     - **P1-1 纯删除调用点、P1-2 stdout 瘦身与零散契约补齐**：`parseDiffCoveredLineMap` 纳入纯删除行位置以召回「纯删除鉴权守卫行」的同文件未覆盖调用点；`cli.mjs` `check` stdout 剥离 `relatedFileHashes` 改输出 `relatedFileCount`（完整哈希保留于 `_qa/state.json`）；`falsify.mjs` 落盘 `commandCacheHits` 与 `events.jsonl` 的 `cacheHits`（N8）；`sealReview` 补 `FINDING_INVALID` 强制检查 `f.category`（N9）；`qa-vnext2-contract.test.mjs` 两处 `legacyTokens` 追加 `@spec(` 防止旧注释锚点回潮（N1）；6 份安装模板脚本逐字节同步。
  2. **文档/协议对齐（轨道 B）与明确否决项**：
     - `.claude/skills/code-review/references/{code-axis,qa-protocol}.md` 及模板镜像明确禁翻 `node_modules/`（`1C`）与 `VisualTarget` 主链路断言缺失默认升级 `high-risk` `browser-probe`（`2A`），补充双 OID、单次不可逆封存与写失败 heredoc 兜底；`docs/agents/qa-workflow.md`（69 → 70 行）规范 `sh -c "ego-browser nodejs < <probe>.mjs"` 输入重定向传递（保证 `computeCommandScriptSha` 计算真实脚本哈希且不膨胀 `state.json`）及 `reusedFromCheck` 说明；`qa-test-planner` 与 `to-spec` 明确禁抄已废除的 `US-x` 注释锚点要求；明确否决 `P1-4` 测试清单、`--reseal`、硬编码宿主模型档位及规则膨胀项。
- **验证与先导验收**：新增 `vNext3-Union-9` 与 `QaWorktree-3`，`pnpm qa:test` **82/82 全绿**，核心 4 模块 **1,925 / 2,000 LOC**、**34 / 49** TS AST 正则；特征目录 `.scratch/qa-schema7-stopgap/` 跑通完整标准车道并经独立审查 0 findings 不可逆封存、`ship-receipt.json` 达 `READY`。

### 59. `25333d2d` 存量 Web 单测红灯归零与 `DESIGN.md §8.4` 删除弹窗例外对齐（12-11，轨道 D-1 快车道）

- **解决什么**：遵循 `ENGINE_FEATURE_MIXED_COMMIT` 与 ADR-0072「零既有红灯豁免」准则，独立清零全仓 `@repo/web` 遗留的 2 处存量单测红灯，并消除 `DESIGN.md §8.4` 与 `§8.7` 对删除确认轻弹窗的规范分叉。
- **主要改动**（3 个文件）：
  1. `apps/web/src/app/chat/chat-workspace.tsx`：将切入 Agent 模式直调原子 `useChatStore.getState().switchProvider('deepseek', 'deepseek-flash')` 收口至既有编排命令 `conversationOrchestrator.updateSessionModel('deepseek', 'deepseek-flash')`，补齐 `2ae4a99a` 遗漏的双快照同步并消除 `structural-constraints.test.ts` 违约。
  2. `apps/web/src/stores/hydration-recovery.test.ts`：对齐 `f24e3cbf` IndexedDB 迁移后的 `useConversationsStore.setState({ isLoaded: true })` 实现，精确定位 `onRehydrateStorage` 切片边界并补充动态触发持久化水合与 `loadConversation`/`loadComparison` spy 负向断言。
  3. `DESIGN.md`：在 `§8.4` 显式登记不可逆删除确认轻弹窗（对齐 `§8.7` `/history`、`/knowledge` 单删与批量删）在桌面与移动端统一采用居中圆角 Dialog（`rounded-2xl`）例外。
- **验证**：全量 `pnpm --filter @repo/web test` **239 文件 / 2,629 用例全部通过**、`pnpm typecheck` 与 `pnpm lint` 全绿，独立只读单轴审查 `PASS`。

### 附：首次全栈 Dogfood（`c8344c29`）与独立对抗审查后的工作区待提交加固（12-11，未提交）

- **首次全栈标准车道 Dogfood（`c8344c29`，纯业务修复不单列编号）**：以独立标准车道修复 `1f9c8608` 知识库硬删除 5 项业务缺陷 R1–R5（特性目录 `.scratch/knowledge-base-deletion-hardening/`），在真实 Next.js（端口 3030）+ Postgres 5432 + `ego-browser`（桌面主链路 9 项 `QA_PROBE` + 390px 移动视口热区与无水平溢出 7 项 `QA_PROBE`）下完整闭环，单轮独立审查 `0 findings` 封存，重跑并发交付将 `apps/worker` 测试暂限至 `src` 避开并发 `build` 写入 `dist/` 冲突后 `ship-receipt.json` 达 `READY`。
- **独立对抗审查发现与三轨工作区待提交加固补丁（尚未入库，留工作区待审 `git diff`）**：对上述 3 笔提交执行独立对抗性代码与红队实测审查（`docs/reports/2026-12-11-qa-schema7-execution-adversarial-audit.md`）并叠加 3 处复核补强，按 `1A + 2A + 3A` + Worker 配置治理形成以下三轨工作区改动：
  1. **轨道 1 · QA 引擎微补丁（5 文件，`+3 LOC / +0 正则` → 核心 `1,928 / 2,000 LOC`、`34 / 49` 正则）**：`review-once.mjs` 为 `verifyPostReviewScope` 补全 `git diff-tree -M` 的 `R`/`C`/`T` 状态校验（封堵 `0-finding` 跨包重命名注入后门并保持相似未修改既有跨包文件切换 0 误杀）、`FINDING_INVALID` 收紧纯空白 `category`、`prepareReview` 同步查磁盘 `prevSource?.sealedAt` 与 `shipFeature` 严格判等 `sealedAt` 彻底锁死双入口、P1-1 将纯删除行拆入 `deleted` 仅 `l > sLn` 命中消除删紧邻下函数上方注释误报；`core-git.mjs` 显式加 `stdio: ['pipe', 'pipe', 'pipe']` 消除 `allowFail: true` stderr 噪声；同步 2 份模板镜像，新增 `vNext3-Union-10`，`pnpm qa:test` **83/83 全绿**。
  2. **轨道 2 · 知识库硬删除 `1A + 2A` 加固与 `ADR-0090` 同步（5 文件）**：`route.ts` 将 `SELECT ... FOR UPDATE` 行锁、`document.findMany` 与 `knowledgeBase.delete` 合并入同一 `prisma.$transaction` 并映射重复删 `P2025 → 404`；`processor.ts` 升级为 `checkDocumentLiveness`（四态：存活/软删/硬删/DB 瞬断）+ `abortIfDocumentDeleted` + `safeMarkDocumentFailed`，将外层解析 `catch` 删除复查前置至 `DocumentParseError(isFatal)` 之前、严格区分硬删回收 `uploadedKeys` 与软删保留原件（取消落库前 `uploadedKeys.length > 0` 限制，防止 MD/TXT/PDF 软删回写 `ready`）、删除冗余内层 `catch` 并保证 DB 断连不吞原始主异常；补全 `route.test.ts` 与 `processor.test.ts` 7 条回归用例。
  3. **轨道 3 · `apps/worker` 构建与测试隔离治理（3 文件）**：新增 `apps/worker/vitest.config.ts`（限定 `include: ['src/**/*.{test,spec}.ts']`）与 `apps/worker/tsconfig.build.json`（构建排除测试且保留 `typecheck` 校验测试），将 `apps/worker/package.json` `build` 改为 `tsc -p tsconfig.build.json`。先 `build` 后裸跑 `pnpm --filter @repo/worker test` 验证 `dist/` 0 测试文件、`11 文件 / 76 用例` 全绿；全仓 `pnpm --filter @repo/web test`（2,634 passed）、`pnpm typecheck`、`pnpm lint` 与隔离 Web 构建均已通过。

## 阶段二十三：人工签章三态退出码对齐与同目录构建互斥（12-25，跨分支 cherry-pick 入库与契约适配）

### 60. `5908d8c7`（来源 `master_mingli` `2641b9f`）`--accept-human` 退出码三态对齐与交付构建目录互斥锁

- **解决什么**：
  1. **部分签章退出码语义不一致**：普通 `ship` 遇到 `NEEDS_HUMAN_DECISION` 返回退出码 `2`，而 `ship --accept-human` 在有多个待人工项、只签完一部分（verdict 仍为 `NEEDS_HUMAN_DECISION`）时却返回 `1`，调用方无法区分「被人拒绝/门禁失败（BLOCKED）」与「仍在等待人工裁决」。
  2. **交付命令盲目全并发导致同目录构建互踩产物**：`ship` 原先对所有 `## 交付命令` 一律 `Promise.all` 并发执行，同一包下 `typecheck` 与 `build`（或根级全量构建与子包构建）并发时会互相清理/覆写构建产物目录，偶发把本可绿的构建判为 `BLOCKED`。
- **主要改动**：
  1. **退出码三态统一（`cli.mjs` 及模板副本）**：`--accept-human` 分支改为按 `receipt.verdict` 映射 `READY → 0`、`NEEDS_HUMAN_DECISION → 2`、`BLOCKED → 1`，与普通 `ship` 完全对齐；底层 `recordHumanDecision` 在交付命令失败（`exitCode !== 0`）、`fixVerifications` 失败或任一决策为 `reject` 时优先判 `BLOCKED`，不会因签完所有待人工项把失败洗成 `READY`。
  2. **按目录互斥 key 串行、其余保持并发（`review-once.mjs` 及模板副本）**：新增 `resolveBuildLockKeys` / `runDeliveriesWithBuildLocks` 替换 `shipFeature` 中的裸 `Promise.all`：
     - 非构建/类型检查命令返回 `null`，保持全并发；
     - `--filter`（经包名→目录映射 `pkgMap` 解析，支持 `./dir` 目录式过滤）、`--dir|--cwd|-C`（取最后一个值）与 `cd <dir>` 均归一化为对应包目录 key；
     - 未指定子目录（根级全量构建）或任一 `--filter` 未命中时保守返回通配 key `['@all']`，与所有具体目录互斥，防止根级构建并发清理子包产物；
     - 任务仅等待所有索引更靠前且互斥 key 冲突的前序任务完成 Promise，单向依赖无环不死锁，`finally` 中释放锁（完整覆盖 `beforeDelivery` 快照恢复等收尾钩子），返回结果顺序严格保持输入顺序。
  3. **核心零私货契约适配（下沉 `readWorkspacePackageMap` 至插件层）**：原提交在 `master_mingli`（旧测试集）直接内置 `readWorkspacePackageMap`，同步到本分支后触发 `vNext2-Contract-1` 三道硬约束（`review-once.mjs` 不得出现 `apps/web` / `pnpm` / `.next` 等宿主私货标识、核心 4 模块 `LOC ≤ 2,000`、TS AST 正则 `< 50`）。为此保持原有签名与行为不变，将 `readWorkspacePackageMap` 原样下沉到本仓 `tooling/scripts/qa-rules.mjs` 及 `setup-qa-workflow` 的 `qa-rules.template.mjs` 插件骨架中，核心模块改为通过可选插件钩子 `loadedPlugin?.readWorkspacePackageMap?.(root)` 获取 `pkgMap`（未提供时回退 `{}`，`--filter` 自动归入 `@all` 保守互斥），并精简参数提取正则与注释。核心 4 模块最终 **1,993 LOC / 40 个 TS AST 正则**（低于 2,000 / 50 红线），宿主禁词 0 残留。
  4. **测试与文档同步**：新增 `tooling/scripts/__tests__/qa-schema7-engine.test.mjs`（8 条 `node:test` 用例，覆盖部分签章 `exit 2` / 全签完 `exit 0` / `reject` 与机器失败 `exit 1`、`--filter` 与 `--dir`/`cd` 归一化、同目录串行跨目录并发、`@all` 互斥、`init → check → review --seal → ship` 全链路集成防互踩产物、工作区与技能模板脚本逐字一致）；同步更新 `docs/agents/qa-workflow.md`、`docs/agents/qa-workflow-guide.md`、`tooling/scripts/README.md` 与 `implement` / `implement-spec` / `code-review`（`qa-protocol.md`）及模板对应说明。
- **验证**：本分支 `pnpm qa:test`（`qa_engine_tests` 同口径）**92/92 全绿**（含 `vNext2-Contract-1/3/4/5` 与新增 8 条引擎用例）；实测插件注入后 `@repo/web` 的 `--filter @repo/web typecheck` 与 `--dir apps/web build` 解析为同一互斥 key `['apps/web']`，与 `@repo/worker`（`['apps/worker']`）不冲突。

## 规律小结

1. **改动由真实运行驱动**：截至 12-11 全部 58 次已提交演进与对抗加固，绝大部分关键改造直接源自真实需求复盘、跨视角审计、定量基线统计与对照实测（本地 `.scratch/` 复盘、`QA-WF-02` 基线报告、Phase 3 实测、`S1`/`M1` 复盘，以及后续 `.scratch/chat-history-batch-delete/`、`tool-metrics-single-fetch`、`admin-user-batch-deletion`、`feishu`、`svs`、`knowledge-base-deletion` 等实跑与对抗审查驱动了 Schema 5 → Schema 6 → ADR-0081 → Schema 7 跃迁与止血加固）。
2. **文档、预检与门禁按计算/认知成本分层**：Schema 6/7 正式废除了散文计划与逐行对账台账，改为「执行期并发检查 + Diff-Scoped TS AST 静态预检 + CoW 单包精准变异 + 结构化 `QA_PROBE`/`probeContract`」的确定性机器证伪层，仅将真正的语义完备性与高风险取舍留给单轮无损折叠审查包与人工终审。
3. **降噪与防线必须双轨验证**：0033/0035 加门禁，0040/0042/0047/0054 做减法，ADR-0066/0068/0069 优化双轴，ADR-0075 虽压缩代码量却因未撤除账本范式而未通过实跑检验，ADR-0077 通过 K=2 实模无剧透盲测（12/12）与靶 A 单轮 5.22m 实测验证了零台账极简架构，ADR-0081 与 ADR-0089 则以隔离反例对抗测试集（`qa-vnext3-union.test.mjs` 等 83 项）守住零 fail-open、跨包闭合与 3D 零误报。
4. **通用性来自路径与依赖边界**：核心 4 模块（`tooling/scripts/qa/`）严格保持零宿主私货、零反向插件依赖，本仓定制规则集中在 `qa-rules.mjs` 与 `qa-browser-helper.mjs`；6 个通用脚本镜像经 `vNext2-Contract-5` 与自包含 `setup-qa-workflow` 逐字节同步，并已合并 `setup-matt-pocock-skills` 实现单入口一键初始化。
5. **遗留事项**：`QA-WF-01`、`QA-WF-05`、`QA-WF-07` 已于 2026-11-26 随 `v2.2` 关闭；v4.1 遗留的 2 处全量 `pnpm lint` error 已于 `6713ba8` 清零；早先的 `v4` / `ADR-0072` 上下文路径已被 Schema 6/7（`ADR-0077` / `0081` / `0089`）演进替代。`docs/plans/qa-workflow-backlog.md` 中的条件触发项（`QA-WF-03` 清理规则、`QA-WF-04` 命令行客户端识别、`QA-WF-08` CI 门禁）与历史标注的 `tooling/eval/runner.ts`、15 处旧路径 `@/lib/billing/quota-session` mock 共性风险仍保留跟踪；2026-12-11 已通过 `.scratch/knowledge-base-deletion-hardening/`（业务提交 `c8344c29`）在真实 Next.js + Postgres + `ego-browser`（桌面 + 390px 移动视口）下完成 Schema 7 首次全栈标准车道闭环（`ship-receipt.json` `verdict: READY`），并在并发交付中暴露并已在工作区完成 `apps/worker` `dist/` 竞态及跨包重命名 `R` 等对抗审查加固（待审阅 `git diff` 后按三轨提交）。
6. **审查者抓到的缺陷重心会从生产代码转向自写测试**：多次审查（如 v4 四轮 9 条中 6 条出自主写测试、Schema 5 对抗审查及 ADR-0081 `H4`/`M17`）表明，「让断言变绿」不等于「让断言能失败」——每条新断言须做证伪推演，且审查期间必须冻结工作区（由 Post-Review 守卫硬拦截）。
7. **「宿主拥有什么」的边界要先定，再谈优化**：思考档位与模型路由的所有权在用户与宿主一侧，通用工作流只做尊重与排查指引，不越权写死宿主配置或依赖宿主私有转录（守住「100% 宿主无关」红线）；同理，破坏式迭代的前提是新路径自身已形成自洽闭环与可证伪回归测试。
8. **先做范式减法，再用物理预算与混改隔离防熵增回潮**：从 Schema 4（13,123 LOC / 825 正则）→ Schema 5（3,341 LOC 仍受困于账本范式）→ Schema 6/7（1,905 → 1,925，含工作区待提交补丁 1,928 LOC / 34 TS AST 正则）的演进表明，仅重写底层存储而不撤除坏抽象无法打破耗时天花板；而 `ADR-0085` 一次热修即把核心推破 2,000 LOC 并暴露混改污染的经历也证明，必须依靠 `Contract-1` 物理预算红线与 `ENGINE_FEATURE_MIXED_COMMIT` 混改隔离门禁，防止日常业务迭代顺手叠补丁造成熵增回潮。

## 附：提交速查表

| # | 日期 | 提交 | 主题 | 关联 ADR |
| --- | --- | --- | --- | --- |
| 1 | 10-08 | `6179aee` | 初版七阶段闭环与 Agent 规范 | — |
| 2 | 10-09 | `f30406b` | 全景实战指南 | — |
| 3 | 10-10 | `b1ab043` | 止损线/终态验收/终审分流/减法法则 | — |
| 4 | 10-12 | `dc21935` | 双轴审查硬门禁 | — |
| 5 | 10-13 | `339f9dd` | 六键优化、技能随库分发、setup-qa-workflow | — |
| 6 | 10-15 | `9a6801f` | guide 重构与教学演练 | — |
| 7 | 10-16 | `66d5ac3` | ego-browser 可见窗口强制 | — |
| 8 | 10-25 | `b926686` | code-review 并行子代理与未提交覆盖 | 0023 |
| 9 | 10-25 | `ace1c80` | 术语单源、唯一后继、开工前快照 | 0024 |
| 10 | 10-26 | `5ec28d4` | qa-run 证据链与可移植 | 0023/0026 |
| 11 | 10-26 | `1dbfbf4` | 审查交接与完成语义 | 0026 |
| 12 | 10-27 | `72866c1` | code-review 纯审查边界 | 0026 |
| 13 | 10-27 | `3fc3f76` | 独立审查交接与合法暂停 | 0026 |
| 14 | 10-27 | `4711dd5` | 流程大优化与同名技能检测 | 0031 |
| 15 | 10-28 | `953ad60` | Schema 4 证据绑定与增量复审 | 0033 |
| 16 | 10-28 | `9799fda` | 审查闭环与修复验证 | 0035 |
| 17 | 10-28 | `da6a755` | 分流表与原文一致性 | 0035 |
| 18 | 10-28 | `e525b39` | 三车道统一与单一后继 | — |
| 19 | 10-29 | `5ddd8bf` | 规划器补基线提醒 | — |
| 20 | 10-29 | `8a1e043` | 混入提交标注、开工前基线、技能精简 | — |
| 21 | 10-29 | `de33ecd` | 改档复核与截图入 Spec 轴 | 0040 前奏 |
| 22 | 10-29 | `212b3f4` | 分流表唯一状态源与响应注入标注 | 0040 |
| 23 | 10-30 | `469dcb9` | 技能衔接矛盾修正与契约测试 | — |
| 24 | 10-30 | `a63914c` | 证据过期前置拦截与审查降噪 | 0042 |
| 25 | 10-31 | `820a87e` | 车道升级、宿主适配、工作区扫描 | 0043/0044 |
| 26 | 11-05 | `0f2bf82` | 审查来源核验、事件时间与分流唯一缺陷清单 | 0047（修订 0035/0040） |
| 27 | 11-09 | `d550e7e` | 宿主无关审查来源凭据、强弱档分级与跨宿主交接 | 0048（已随 Phase 3 验收） |
| 28 | 11-17 | `825d021` | 工作流减负、浏览器分流与通用性校准 | 0054（已随 Phase 3 验收） |
| 29-30 | 11-18 | `5d05aaa` | ADR-0057 语义证据硬化与双模型审计收敛 | 0057（已随 Phase 3 验收） |
| 31 | 11-22 | `e4e9c0d` | 双报告联合审计 Phase 1：含凭据脚本清理与 P0 门禁/规则止血 | — |
| 32 | 11-22 | `9b51c32` | 双报告联合审计 Phase 2：浏览器双栈、解析器加固与技能闭环 | — |
| 33 | 11-25 | `1b31f11` | v2.1 Batch 1：预检前置、`seal` 阻断、v2 必审对账、双指纹与 0 子代理硬拦截 | 0065（修订 0057，已随 Phase 3 验收） |
| 34 | 11-26 | `07ef09d` | v2.2 Phase 1：不可变快照、冻结屏障、错误路由、`Coverage: 2` 继承、Rename 折叠与 `OPT-15`/`QA-WF-07` | 0066（修订 0033/0054/0065） |
| 35 | 11-26 | `d463e90` | v2.2 Phase 2：规划减负、`qa-preflight` 扩充、`/handoff` 留痕强绑定、`INFRA-1~6` 与 `OBS-1` | 0066 |
| 36 | 11-26 | `9be2aa9` | v2.2 Phase 2.5（`OPT-14`）：拆 `qa-check.mjs` 为 6 子模块、单源去重与日落旧双轨 | 0066 |
| 37 | 11-26 | `12c3cce` | v2.2 Phase 3：干净会话双对照发布验收回填、关闭 `QA-WF-01`/`05`/`07` 与全仓摘标 | 0066（发布验收闭环） |
| 38 | 11-28 | `c92f860` | 真实慢车道复盘步骤 1：单源 FindingId 解析、混合骨架拆行、seal 写前保护与 qa-run 错误前缀（已随 `e212b11` dogfood 验收） | 0048/0065/0066 |
| 39 | 11-28 | `1f6569f` | 真实慢车道复盘步骤 2：只读新鲜度预检、WAITING_HUMAN 停手白名单、双轴分歧对照与真源认领（已随 `d1f0ff5` dogfood 验收） | 0048/0065/0066 |
| 40 | 11-28 | `d1f0ff5` | 真实慢车道复盘步骤 3：零代码规则与提示收口、假绿定级、需求与播报减法及 9 条契约测试 | 0043/0054/0066 |
| 41 | 11-28 | `5fe511a` | 真实慢车道复盘步骤 4：静态导入闭包双轨继承实验、`analyzeStaticImportClosure` 与零误继承变异盲测 | 0068（修订 0066） |
| 42 | 11-30 | `cef4e13` | QA 工作流 v3：正交 `Code`/`Verify` 双轴、两件套上下文、`requiredAxes` 单轴路由、7 列分流、ADR-0068 治本与技能重构 | 0069（取代旧双轴与五前缀）、修订 0068 |
| 43 | 12-01 | `84f8367` | QA 工作流 v3.1：7 模块拆分、防抢跑屏障、`--dry-run`、受控续传、结构化校验、旧侧 Hunk 防线、按轴首审与契约对齐（工具已提交，独立审查与 Dogfood 待执行） | 0070（修订 0040/0054/0065，保留 0069） |
| 44 | 12-03 | `3bd724f` | QA 工作流 v4 纠偏收口：Phase 0 九处确定性修复与硬门禁、撤除基线豁免、删除 `V2` 启发式定位、软预算口径统一、修 `isVerifyDiffPath` 误判生产代码、ADR-0072 重写（**已通过四轮双轴独立审查**） | 0072（修订 0069/0070） |
| 45 | 12-03 | `36b886c` | 一元路由测试的配额会话 mock 接缝路径漂移修复（生产代码零改动，存量 5 项红灯归零） | — |
| 46 | 12-05 | `0af1ff0` | v4.1 Worktree-First 六模块治理收口与 4 项双指纹接缝修复（608/608） | — |
| 47 | 12-06 | `f7f4388` | QA 工作流 vNext 四原语架构设计与 6 Phase 迁移清单（后由 0077 取代） | 0075（拟议→已取代） |
| 48 | 12-06 | `08deaae` | 重构 QA 工作流至 Schema 5 六模块引擎（2,964 LOC / 105 正则）并清理 Schema 4 旧模块 | 0075（退役 0068 Track B） |
| 49 | 12-06 | `1a8fddb` | 全仓活跃提示词、规则与技能（15 文件）同步切换至 Schema 5 | 0075 |
| 50 | 12-06 | `a103587` | 独立审查驱动的 Schema 5 状态机/AST/并发 14 项缺陷修复与对抗测试补强 | 0075 |
| 51 | 12-07 | `b0df9ce` | 落地 Schema 6 vNext² 极简架构（4 模块 1,580 LOC / 36 正则、零台账、单包变异、单轮审查、规则插件化） | 0077（取代 0075/0069/0070） |
| 52 | 12-07 | `2c93629` | 补齐 K=2 实模盲测（12/12）与靶 A 18 文件单轮实测（5.22m，-96.1%），ADR-0077 升态为已采纳 | 0077（已采纳） |
| 53 | 12-07 | `2e5fbe4` | 升级 `setup-qa-workflow` 为自包含一键安装器（内置 6 脚本镜像 + Contract-5）并修复跨项目软链检测 | 0077 |
| 54 | 12-09 | `cb14a2f` | vNext² 零 fail-open 加固、CoW 并行变异、3 跳传递依赖缓存、隔离构建与 Co-Mutator 瘦身（71/71，1,999 LOC） | 0081（修订 0077） |
| 55 | 12-10 | `781ad68` | `browser-probe` 类发现支持无代码 delta 日志绑定 PASS 核验（随飞书推送提交附带） | 0085 |
| 56 | 12-10 | `2ebd172` | 升级 Schema 7 vNext³：双树 OID、结构化 `QA_PROBE`/`probeContract`、单一折叠包、废除微复核、混改隔离与 AST 正则计分（1,905 LOC / 34 正则，80/80） | 0089（修订 0077/0081） |
| 57 | 12-10 | `fc728a1` | 合并 `setup-matt-pocock-skills` 至 `setup-qa-workflow`，统一工程约定与 Schema 7 初始化闭环 | 0089 |
| 58 | 12-11 | `ac0e9538` | Schema 7 双报告实测仲裁止血补丁（单次封存双守卫、双树消歧、跨包 N2、删除行调用点、stdout 瘦身、模板镜像）与协议对齐（1,925 LOC / 34 正则，82/82） | 0048/0077/0081/0089 |
| 59 | 12-11 | `25333d2d` | 存量 Web 单测红灯归零（`chat-workspace` 编排收口与 `hydration-recovery` 动态水合断言）及 `DESIGN.md §8.4` 删除弹窗例外对齐（2,629/2,629） | 0046 |
| 60 | 12-25 | `5908d8c7`（源自 `master_mingli` `2641b9f`） | `--accept-human` 退出码对齐 `READY=0/NEEDS_HUMAN_DECISION=2/BLOCKED=1` 三态；交付构建命令按目录互斥 key 串行、其余并发；包名映射下沉插件层守住零私货与 LOC/正则预算（1,993 LOC / 40 正则，92/92） | 0077/0089（修订既有 ship 交付与退出码语义） |

通用仓同步提交：`d1fc362 fix(qa): 提升浏览器依赖与审查兼容性`（不计入主仓演进序号）；混合业务提交（`781ad68`、`2ebd172`、`fc728a1`）仅记录其 QA 工作流演进部分；纯报告同步提交（`acf94bb` 等）、独立 lint/草稿清理提交（`6713ba8`、`79c2fdf`）与纯业务提交（`7ff16f1`、`c8344c29` 等）不单列工作流优化序号；12-11 独立对抗审查后的三轨加固补丁（引擎 `+3 LOC` 至 `1,928 LOC` / `83/83`、`1A+2A` 业务加固与 `apps/worker` 构建/测试隔离）目前留存工作区，待人工审阅 `git diff` 后按轨提交。
