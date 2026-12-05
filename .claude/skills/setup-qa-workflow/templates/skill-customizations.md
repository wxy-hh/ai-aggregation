# 技能定制注入清单（Skill Customizations）

本文件描述 `/setup-qa-workflow` 对既有技能和配置的定制。每项必须带 `项目定制` 标记；已存在相同标记时跳过，不重复注入。`{CORE_LINKS}` 必须替换为安装时确认的核心链路。

## 1. `to-spec` —— 后续动作与成本默认值

安装方式为整份复制 `templates/to-spec/SKILL.md`：上游原文中“US 列表极其详尽”“不写任何文件路径”“发布到工单系统并打标签”等句子与下列约定冲突，只追加段落无法消除。目标已带 `项目定制` 标记时不覆盖，按下列要点核对差异并报告：

```text
US 按外部可区分的行为完整覆盖，直接删除实现步骤型或内部接线型 US，不为实现步骤或参数变体拆条，一个 TC 可覆盖多条 US；每条 US 按 `1. **US-1**：...` 显式编号（UI 类须标明桌面端/移动端适用视口），`.scratch/<feature>/spec.md` 为全程唯一事实源（不建第二份活副本），`init` 后修改可在 `## 规格变更` 追加。控制单批审查交付面，不一次性捆审多个高风险独立主题；已确认的接缝直接引用，未确认时一次性向用户确认。新计划使用 Schema 4 并仅支持声明 `QA Review Coverage: 2`；视觉断言冻结 VisualTarget（语义区域与稳定定位器），计划新建白名单路径写入 `## 计划新建路径`。阶段 4 收尾可用 `qa-preflight` 清理字面静态问题。spec 必须包含 Testing Decisions、Out of Scope 和 ## 交付命令（放在 Testing Decisions 之后，用一个代码块逐行写出最终需要真实运行的完整命令，qa-check plan 会核对计划是否原样包含）；推翻既有 ADR、评测结论或默认值时写明被推翻项、依据与各选项代价，宣称质量或性能收益时写明所需效果证据。沿用当前车道，只写一个建议下一步：标准车道 /qa-test-planner，慢车道 /to-tickets，快车道 /implement。只有用户显式 --independent 才增加一个规划子代理，不自动指定或升级模型。仅 QA Kind: fix 要求修复前红灯复现日志；QA Kind: feature 不设修复前复现门禁，所有 QA Kind 的阶段 4 TDD 垂直切片红灯证据要求不变，qa-plan 只测产品外部可观察行为，禁止把 qa-check、截图独立性、review/ 或 handoff.md 合规性写成元用例或在 scripts/ 自写元校验脚本。
```

## 2. `implement` —— 基线、串行冲刺、验收与审查交接

在实现步骤中注入或更新项目段：

```text
已有 _qa/scope.json（规划收口时已 init）时不再 init；没有时在改代码前执行 node tooling/scripts/review-package.mjs init .scratch/<feature> -- <路径白名单> 固化快照并冻结 Schema 4 计划；阶段产物需要纳入时用 add 以 base 为前值扩大范围，禁止手改 _qa/。默认单会话串行完成就绪工单，不自动提交。开工/init 前若发现非本需求前置问题（如既有核心基线大面积失败或阻塞性环境/构建故障），停止在本会话推进并明确建议用户新开独立会话解决提交后再回本会话继续；阶段 3B 基线默认只读、一次聚合汇报：无关既有红标注为既有失败后继续，修改 git tracked 文件离开本特性另起任务，不改变 tracked 文件的本机环境恢复经一次明确确认后可就地执行；推进过程中状态变化只写一行中文。实现中发现改动已不符合当前车道的判定标准时停下，报告依据与建议车道，按 qa-workflow 车道升级处理。阶段 5 浏览器验收期间禁并发执行 build 破坏 .next（打包敏感改动可于阶段 4 收尾预跑 1 次并重启探活，交付 build 留待阶段 7）。命令证据经 node tooling/scripts/qa-run.mjs .scratch/<feature> <标签> -- <命令> 生成（过程脚本支持 `--script <path>`，`ego-browser` 过程脚本优先 `--executor ego-browser --script <path>`）；进入阶段 5 前必须完成一次 `qa-preflight` 并清除 ERROR（含伪断言 `PSEUDO_ASSERTION`、条件跳过 `CONDITIONAL_MARKER_SKIP`、7 列分流与交付命令错漏）；WARN 按规范处置，不能用跳过预检替代语义复核。触及 {CORE_LINKS} 时按 qa-workflow 阶段 5 inline 完成真实浏览器验收，过程脚本放在 scripts/ 并以脚本路径经 qa-run 运行，Playwright 孤立清存储或未登录态使用 withAnonymousContext()（ego-browser 严禁在管理员 TaskSpace 清存储，未登录重定向优先走 api 接缝或单写 Playwright 脚本），每条冻结断言硬断言后输出 [TC01-1] PASS 实测：<值>，失败输出 FAIL 标记并非零退出；unit/integration 的 PASS 行在绑定列写 `<测试文件>` › <用例标题>；登录在脚本外完成，过程脚本从已登录状态开始：已有会话直接用，否则由用户在可见窗口登录或用用户提供的专用测试账号在真实登录页登录一次，脚本内不得出现任何登录行为，不得注入 Cookie、直连数据库或签发令牌；环境无法验证 DOM、真实交互或移动几何时记 BLOCKED 或经计划变更转人工，不用低接缝证据替代；plan、acceptance、review 分别经 qa-run 以 gate-plan-*、gate-acceptance-*、gate-review-* 落盘；空项目或 0 项测试触发 EMPTY_EVIDENCE，不能作为绿证据。验收后按 qa-workflow 阶段 6 串联（快车道非核心小修走 `code-review` 轻量单轴 `Code` 收尾，直审 diff、无状态封存）：标准/慢车道先 collect（默认运行 `qa-preflight` 与 2s 预检，并在 r2+ 拦截缺证据 `INCOMPLETE_TRIAGE` 与旧侧 `FIX_NOT_IN_DELTA`）生成含快照 spec.md/ADR、assertion-slices.md 与 symbol-index.md 的审查包，再用 Skill 工具调用 code-review（参数写明特性目录与轮次，按 `requiredAxes` 派发 `Code` / `Verify`），审查子代理的派发、编号与落盘规则只在该技能内，不要用 Agent 工具自行派审查子代理，必审轴均达终态前冻结全部输入；必审轴落盘后可用 `scaffold-report` 生成结构化 7 列分流表骨架（`编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由`），文末 `## 可选建议（不阻断）` 不编号、不进表、不复审；先分流再修，`C<n>`、`V<n>` 驳回须引 ADR 或契约；遇三类错误按契约路由：`REVIEWER_EDITABLE`（格式/行号错，同轮最多修正重试 seal 1 次）、`PACKAGE_INVALID`（候选/快照/失鲜/`--nonce` 缺失或不匹配/漏首审包错，立即停止先重建包）、`INFRA_UNAVAILABLE`（配额/服务不可用/取消，停在 WAITING_INFRA 保持待独立审查，不续传、不换模型、不重派）；本次修或 `C<n>`、`V<n>` 改档后填齐 `证据与理由` 并按 `requiredAxes` 增量复审，自动上限 1 轮（r2，超限需 `--allow-manual-round` 人工授权；r2+ 允许标明 `来源：r1 漏检` 的真实阻断发现入 WAITING_HUMAN），判改档不成立的改为本次修、不得再次改档，用尽仍有未修、修错或改档不成立时停在 WAITING_HUMAN，照常完成交付验证交人工裁决（双轴结论冲突时在 review-report.md 写 ## 双轴分歧对照）；WAITING_HUMAN 停手白名单仅允许更新 qa-plan.md 的 ## 交付验证 与 review-report.md 的状态登记、人工裁决、范围说明及 ## 双轴分歧对照，禁止改源码、测试、## 执行记录 或把未复审发现标为已修。拿不到必审轴真实独立返回时保持待独立审查，不得凭空生成 review/ 原文或 review-report.md；宿主完全没有独立上下文能力时只交付审查包，不运行最终 qa-check review，由独立会话或人工接续。独立审查完成前不把 backlog、计划等文档写成完成态。阶段 7 若因交付命令失败修改代码或契约文档，必须回到阶段 6 复审并重跑受影响验收与全部交付命令；当前独立审查与必要复审完成后才执行最终交付命令，新版双指纹（`evidenceTree` 与 `qaArtifactsDigest`）均未变时既有同 tree 绿日志免除 VERIFICATION_BEFORE_REVIEW 重跑，仅 QA 产物变化报 `STALE_QA_ARTIFACTS`（旧包过早仍报 VERIFICATION_BEFORE_REVIEW）；gate-review-* 保存 qa-check review 输出；结果: PASS 只称机器校验通过，不证明独立来源、不判断证据语义、不构成交付授权，不替代独立审查与人工终审。
```

## 3. `implement-spec` —— 显式并行、合并回归与审查交接

在并发实现步骤中注入或更新项目段：

```text
慢车道由用户调用，按依赖图只对互不阻塞的工单并行，最多 2 个实现子代理，不自动指定模型；派发时随工单附上 qa-plan.md 中 Covers 与该工单 Covers US 有交集的冻结 TC。开工/init 前若发现非本需求前置问题（如既有核心基线大面积失败或阻塞性环境/构建故障），停止推进并明确建议用户新开独立会话解决提交后再回本会话继续。已有 _qa/scope.json 时不再 init。主 Agent 串行合并并逐次运行集成测试；合并遵循 Git 确认边界。Worktree 不隔离数据库、Redis、端口或上游额度，高耦合任务回退串行。核心链路验收由主编排 Agent inline 完成。随后在 integration 结果上按 qa-workflow 阶段 6 串联：先 collect（默认运行 `qa-preflight` 与 2s 预检，并在 r2+ 拦截缺证据 `INCOMPLETE_TRIAGE`）生成含快照 spec.md/ADR、assertion-slices.md 与 symbol-index.md 的完整改动范围审查包，再用 Skill 工具调用 code-review（参数写明特性目录与轮次，按 `requiredAxes` 派发 `Code` / `Verify`），审查子代理的派发、编号与落盘规则只在该技能内，不要用 Agent 工具自行派审查子代理，必审轴均达终态前冻结全部输入；必审轴落盘后可用 `scaffold-report` 生成结构化 7 列分流表骨架，先分流再修，`C<n>`、`V<n>` 驳回须引 ADR 或契约；遇三类错误按契约路由：`REVIEWER_EDITABLE`（格式/行号错，同轮最多修正重试 seal 1 次）、`PACKAGE_INVALID`（候选/快照/失鲜/`--nonce` 缺失或不匹配/漏首审包错，立即停止先重建包）、`INFRA_UNAVAILABLE`（配额/服务不可用/取消，停在 WAITING_INFRA 保持待独立审查，不续传、不换模型、不重派）；本次修或 `C<n>`、`V<n>` 改档后填齐 `证据与理由` 并按 `requiredAxes` 增量复审，自动上限 1 轮（r2，超限需 `--allow-manual-round` 人工授权；r2+ 允许标明 `来源：r1 漏检` 的真实阻断发现入 WAITING_HUMAN），判改档不成立的改为本次修、不得再次改档，用尽仍有未修、修错或改档不成立时停在 WAITING_HUMAN，照常完成交付验证交人工裁决。拿不到必审轴真实独立返回时保持待独立审查，不得凭空生成 review/ 原文或 review-report.md；宿主完全没有独立上下文能力时只交付审查包，不运行最终 qa-check review，由独立会话或人工接续。独立审查完成前不把 backlog、计划等文档写成完成态。阶段 7 若因交付命令失败修改代码或契约文档，必须回到阶段 6 复审并重跑受影响验收与全部交付命令；当前独立审查与必要复审完成后才执行最终交付命令，新版双指纹（`evidenceTree` 与 `qaArtifactsDigest`）均未变时既有同 tree 绿日志免除 VERIFICATION_BEFORE_REVIEW 重跑，仅 QA 产物变化报 `STALE_QA_ARTIFACTS`（旧包过早仍报 VERIFICATION_BEFORE_REVIEW）；gate-review-* 保存 qa-check review 输出；结果: PASS 只称机器校验通过，不证明独立来源、不判断证据语义、不构成交付授权，不替代独立审查与人工终审。
```

## 4. `to-tickets` —— 拆票后的下一步

安装方式为整份复制 `templates/to-tickets/SKILL.md`：上游的真实工单系统发布分支与不含 `Covers` 的工单模板需要整段替换，只追加段落无法消除。目标已带 `项目定制` 标记时不覆盖，按下列要点核对差异并报告：

```text
工单模板必填 Covers（对应 spec.md US 编号），Acceptance criteria 只写用户可见结果（测试断言归 qa-plan.md）；发布工单后报告当前已完成阶段 3A、车道（沿用当前车道，只写车道名）、本阶段产物（issues 目录与就绪工单）；建议下一步：/qa-test-planner，只写这一个命令。
```

## 5. `handoff` —— 工作区交接

在交接路径规范中注入或更新项目段：

```text
同机断点续接写入 .scratch/<feature>/handoff.md；写入前若同路径文件已存在，先按 YYYYMMDD-HHmmss 时间戳复制到同目录 history/ 历史快照，禁止覆写既有快照，连续两次交接必须保留两份独立历史快照且早期归因可读。处于 QA 工作流中时附 QA 续接快照：阶段与车道、最新 qa-check 与单测的实际命令、日志相对路径和原始结果行、审查轮次与待复审编号、_qa/scope.json 是否已 init；缺少任一项时不得宣称证据绑定完整，标记待补证据。跨人或跨机器交接写入 docs/handoff/<日期>-<slug>.md。只引用 spec、qa-plan、ADR 和 diff 路径，不复制大段正文，不写入 API Key、Token、Cookie 或个人隐私。
```

## 6. `code-review` —— 正交双轴渐进式披露、diff 来源与原文封存

`code-review` 采用渐进式披露结构（主路由 `SKILL.md` <=60 行 + `references/{code-axis,verify-axis,qa-protocol}.md`）并按下列项目规则调用；collect、7 列分流、增量复审上限与交付由 qa-workflow 阶段 6–7 负责：

```markdown
QA 工作流在审查前不提交代码，因此由它调用本技能时按正交双轴（`Code` / `Verify`）替换 diff 来源与原文落盘方式：

- **三路由触发**：快车道走轻量单轴 `Code` 收尾（直审 diff、无状态封存）；标准/慢车道经 `collect` 后读 `_qa/review-challenge.json` 中的 `requiredAxes`（`r1` 必为 `["code", "verify"]`，`r2+` 按生产/测试变更面与待复核编号精确路由）并行派发可写审查子代理；普通手动代码审查默认执行 `Code` 轴，按需补充 `Verify` 轴。
- `Code` 轴规范来源：根及改动所在子目录的 `CLAUDE.md`、`.claude/rules/` 下与改动相关的规则文件；改动 UI 时加设计规范，改动 QA 工作流自身时加 `docs/agents/qa-workflow.md`（符号链接不重复提供）；按需查阅 `_qa/review-context/symbol-index.md`。
- 不得为满足字数限制省略、截断或合并编号发现；非阻断建议统一放文末 `## 可选建议（不阻断）`（最多 3 条一句话，不编号、不进分流表、不复审）。
- 审查子代理默认只读静态核对，不重跑测试套件、`typecheck`、`lint` 或启动服务，**取消自跑 `diff`/`shasum` 验快照**（完整性由 `seal` 校验）；不得读取同轮另一轴原文，也不得跨特性读取其他 `.scratch/` 目录。
- 封存前必须定稿，不再允许同轮原文纠偏（缺或损坏 `_qa/review-challenge.json` 时阻断为 `MISSING_REVIEW_CHALLENGE`），禁止封存后删除 `.source.json` 重封；子代理报超时或 `no_final_message` 时，以 `review/` 原文与同名 `.source.json` 凭据中的 SHA-256 哈希匹配当前 nonce 作为唯一封存真源认领，齐全一致即认领，禁止重派；仅当正常结束但未完成有效 `seal` 封存（明确排除 `INFRA_UNAVAILABLE`）且当前宿主支持原会话续接时，允许按 ADR-0070 先执行 `record-resume`（硬上限 1 次）再原样发送固定只读模板 `r<n>-{code,verify}-resume.md`，超限、遇 `INFRA_UNAVAILABLE` 或不支持续接则保留已有内容并停在 `WAITING_INFRA`；发现已有凭据时禁止重派，禁止手改 `_qa/`。
- `r1` 必须双轴齐全；`r2+` 按 `requiredAxes` 增量复审，且按轴跟踪首审完成状态（从未完成有效首审的轴在 `r2+` 强制按全量基线首审模式运行，不适用增量收敛）；已完成首审的轴允许同 `treeDigest` 复审单轴沿用，也支持双向跨树沿用（仅改生产源码且测试/`verify` 产物未变、无待复核 `V<n>` 时沿用 `r1` `verify`；仅改测试或 `verify` 产物且生产源码与 `spec.md` 未变、无待复核 `C<n>` 时沿用 `r1` `code`；过程脚本变化仅触发 `verify` 必复审），并允许在 `r2+` 为标明 `来源：r1 漏检` 的真实阻断缺陷起新号交 `WAITING_HUMAN`（严禁升格 r1 可选建议）。必审轴均达终态前冻结全部输入，若 live 工作区偏离快照，允许基于快照 `seal` 留证并由 `qa-check` 判 `SUPERSEDED`。
- diff 与预组装上下文：优先传 `_qa/review-brief.md`、唯一事实源快照 `spec.md`（及引用 ADR 与 `GLOSSARY.md`）、`-U8` 全量 diff `_qa/review-package.diff`（`r2+` 配 `-U8` `_qa/review-package-delta.diff`）及 `_qa/review-context/{assertion-slices.md,symbol-index.md}`，代替 `git diff <base>...HEAD`（`changedFiles` 为空且无 `unreviewed` 时视为空 diff）；可用不可变快照 `_qa/round-snapshots/r<n>/`（含 `--executor` 驱动脚本）回查。
- `Verify` 轴对账：读 `_qa/spec-review-checklist.json` 与预锚精准 `path:line` 的 `_qa/spec-review-skeleton.md`，仅按分组 `reviewUnits` 用极简一句话反证响应 `required` 未继承单元（沿绑定查看叶子测试的实际断言、过程脚本的硬断言；`seal` 放行 `已核实（...）` 等带备注结论，仍阻断 `:1` 敷衍与未命中 `±5` 行真实谓词，夹具优先使用共享强类型契约和有出处的生产形状样本，不强制跨 app 引入内部构造器，也不泛化要求低风险测试走真实工厂；未核实且对应 spec US 或冻结断言的须形成 `[V<n>]`）；`inherited`/`sampled` 免重填并补 `## 抽检范围`。
- **宿主无关 PNG 核查（严禁探测宿主能力）**：原生视觉模型按需目检关键截图与 VisualTarget；**纯文本模型不得尝试读取二进制 PNG 大图**，直接依据 `_qa/review-context/assertion-slices.md` 与 `spec-review-checklist.json` 中的机器 PNG 元数据核验并声明「纯文本模型未目检原图，已依据机器元数据核验」。只按冻结断言原文核对截图：截图只是取景不全且脚本已几何硬断言时不编号；目标被替换或虚假通过报 `[V<n>]`。
- 错误路由与模型中立：`REVIEWER_EDITABLE`（含 `FINDING_ID_COLLISION` 撞号、行号或对账错，同轮最多修正重试 1 次 `seal`）、`PACKAGE_INVALID`（立刻停交主代理重建包）、`INFRA_UNAVAILABLE`（立刻停交用户，禁换模型禁重派）；不读取、比较或提示模型差异；无独立子代理宿主由用户另开外部会话并用同一 nonce 运行 `--reviewer-kind external-session`，主代理不得自动启动 `codex exec` 等无头审查者；派发审查子代理前先选定具备写文件与执行命令权限的 profile（只读探索型代理如 `explore` 不得担任审查者，需选可写如 `coder`），不重派替代代理。
- 每个子代理 prompt 写入两行：`QA_REVIEW_BINDING: .scratch/<feature>|r<n>|code`（或 `verify`）与 `QA_REVIEW_NONCE: <nonce>`，附 `nextIds`、可复制 `seal` 命令（**`--nonce` 强制必填**）及宿主名；子代理将最终原文直接写入 `review/r<n>-{code,verify}.md` 并执行 `review-package.mjs seal` 打印 `QA_REVIEW_RECEIPT: <nonce>|<sha256>`（`.source.json` 同步记录 `wallClockMs`、`effectiveWallClockMs` 与 `resumedAt`）。主代理须先用 `check-ready` 确认全必审轴封存齐备，再用 `scaffold-report` 生成结构化 7 列分流表骨架，主代理不转抄、不改写、不重算、不得在原文中加头注、还原转义或做任何加工（说明写进 `review-report`），未封存超限、遇 `INFRA_UNAVAILABLE` 或无法续接时按原样保留并保持待独立审查，严禁追问、丢弃重派或让子代理重写。
- 编号规则：`Code` 轴阻断 `[C<n>]`、`Verify` 轴阻断 `[V<n>]`，Markdown 标题主编号优先（`## C1` / `## [C1]`、`## V1` / `## [V1]`），测试假绿（用生产不存在事件/形状或实现声明冒充结果，含实现错误而谓词仍会通过）归 `[V<n>]`、不得降级到可选建议；无发现写「无发现」（不带编号）。审查期间禁 `git add`、`git add -N`、commit、stash、reset 或 checkout。
```

## 7. `tdd` —— 复用已确认接缝

在技能末尾追加项目段：

```text
spec 的 Testing Decisions 与已冻结 qa-plan 的 Seam 视为已确认的 Seam，直接在其上写测试；只有找不到、与计划冲突或需要新增 Seam 时才停下确认，确认后在 qa-plan 的 ## 计划变更 记录。
```

## 8. `pr` —— 遗留事项

在 Evidence 段的项目约定后追加：

```text
走过 QA 工作流的 PR 在 Merge Danger 之后追加 ## 遗留事项：原样引用 node tooling/scripts/qa-check.mjs review 的结果行（未运行写“待独立审查”及原因），列出分流表中的待人工裁决编号与未验证项，没有则写“无”。
```

## 9. `docs/agents/issue-tracker.md` —— 跨人交接

若无 `## 跨人交接` 小节则追加：

```markdown
## 跨人交接

`.scratch/` 是单机工作区且被 `.gitignore` 排除——工单、spec、qa-plan、截图、执行记录均不出本机。跨人交接时：

- 正式载体为已入库的 `docs/handoff/<日期>-<slug>.md` 和 PR 描述，由交接方提炼关键决策、状态快照与验收证据，而非直接共享工作区；
- Epic 级特性需要共享看板时，在交接文档附工单清单与状态快照；
- 同机会话续接仍直接读写 `.scratch/`。
```

## 10. `diagnosing-bugs` —— 衔接修复轮红灯复现

在技能末尾追加项目定制段（上游升级时保留本节）：

```text
在 QA 工作流内修复已交付特性（QA Kind: fix）时，将 Phase 1 构造出的最小红灯复现命令经 node tooling/scripts/qa-run.mjs .scratch/<feature>-fix-<n> red-<标签> -- <命令> 落盘，并绑定到 qa-plan.md 对应 TC 的 ## 修复前复现 行；修复后用完全相同的命令参数再跑绿灯验证，确保红绿日志 argv 全等、红日志更早且代码树不同。
```

## 11. `resolving-merge-conflicts` —— 遵守提交确认边界

在技能末尾追加项目定制段（上游升级时保留本节）：

```text
遵守 .claude/rules/git-workflow.md 的提交与推送边界：完成冲突解决与自动化检查后，先向用户展示变更文件、检查结果与建议提交说明，须经用户确认后再执行 git add / git commit 或 git rebase --continue 提交；不得未经确认自动 commit 或 push。
```
