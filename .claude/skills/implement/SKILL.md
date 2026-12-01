---
name: implement
description: "依据技术规格或任务工单串行实现功能，在代码接缝处驱动 TDD，并完成验收与审查。"
disable-model-invocation: true
---

依据用户提供的 spec 或工单实现功能，默认在单会话中连续串行推进，不默认派发实现子代理。

## 1. 固化范围、基线与冻结计划

- 阅读 spec、工单依赖和 `docs/agents/qa-workflow.md`，先查看 `git status`，区分既有改动与本任务改动；开工/`init` 前若发现非本需求前置问题（如既有核心基线大面积失败或与本特性无关的阻塞性环境/构建故障），停止在本会话推进并明确建议用户新开独立会话解决提交后再回本会话继续；阶段 3B 基线默认只读、一次聚合汇报：无关既有红标注为既有失败后继续，确需修改 git tracked 文件时离开本特性另起任务，不改变 tracked 文件的本机环境恢复（如 `pnpm install --offline`）经一次明确确认后可就地执行；推进过程中状态变化只写一行中文。
- 已有 `_qa/scope.json`（规划收口时已 init）时不再 init；没有时在改第一行代码前执行 `node tooling/scripts/review-package.mjs init .scratch/<feature> -- <路径白名单>`，固化 HEAD、开工前内容和 `_qa/prechange/qa-plan.md`。禁止重复 init 或手改 `_qa/`。
- 阶段 1–2 产物和流程工具修复需要纳入时，执行 `node tooling/scripts/review-package.mjs add .scratch/<feature> -- <路径...>`，以 base 为前值扩大范围，不修改 Git index。
- 禁止为实现自动切换分支或提交代码。

## 2. 串行实现与测试

- 在预先确认的公共接缝调用 `tdd`，遵循一次一个失败测试、一个最小实现的红绿循环；代码编辑优先使用结构化 `Edit` 工具，严禁无断言的 `python3 str.replace` 等批量替换脚本。对「不出现 / 禁止 / 假绿修复」类单元测试，优先在测试内补齐**正/反双态反例用例**永久自证（取消跨树运行残缺 `_qa/prechange/`）。
- 实现中发现改动已不符合当前车道在正本判定表中的标准时停下，向用户报告依据与建议车道，按正本「车道升级」处理；用户确认前不继续扩大改动。
- 单文件测试使用 `pnpm --filter @repo/web test "<相对 apps/web 的路径>"`；含 `[id]` 的路径必须加引号，避免 shell 通配。阶段 5 浏览器验收进行期间严禁并发执行 `build` 破坏 `.next`（也不每次微调反复跑）；涉及路由/RSC/打包边界改动时，允许在阶段 4 收尾（进入阶段 5 前）预跑 1 次 `build` 并随后重启探活；阶段 7 终态保留 1 次正式交付 `build` 落盘。
- 显式指定单张工单时，完成该工单及其测试后停下汇报；无工单参数或用户要求连续冲刺时，按依赖顺序承接全部就绪工单，不逐票询问。
- 修复已交付特性时使用独立修复目录和 `QA Kind: fix`；先用同一命令保存修复前红日志，再实现并保存绿日志，确保红日志更早且 tree 不同。
- 命令证据统一经 `node tooling/scripts/qa-run.mjs .scratch/<feature> <标签> -- <命令>` 生成（过程脚本支持 `--script <path> [-- <args...>]`，`ego-browser` 过程脚本优先使用 `--executor ego-browser --script <path>` 淘汰双包装），同名日志不得覆盖，失败或旧证据换新标签。进入阶段 5 前必须完成一次 `node tooling/scripts/qa-preflight.mjs .scratch/<feature>` 并清除 ERROR（含伪断言 `PSEUDO_ASSERTION`、条件跳过 `CONDITIONAL_MARKER_SKIP`、7 列分流与交付命令错漏）；WARN 按规范处置，不能用跳过预检替代语义复核。
- `collect r1` 之前在特性根目录 `.scratch/<feature>/us-traceability.md` 写入精简 US 实现映射表（`US 编号 | 实现文件 | 实现要点`，不锁死精确行号、`r2+` 免维护；不要写进 `_qa/`）。
- unit/integration 的 PASS 行在执行记录「绑定」列写 `` `<测试文件>` › <用例标题> ``；绑定写错只改执行记录，不重跑证据。

## 3. 验收

- 计划使用 Schema 4；plan、acceptance 分别经 qa-run 以 `gate-plan-*`、`gate-acceptance-*` 落盘，保留对账表和新协议 Spec 审查清单。
- 先用 `node tooling/scripts/dev-port.mjs --probe --wait 90` 探活；未就绪时后台运行 `pnpm dev:web`，不得关闭标题不匹配的其他进程。
- 触及核心链路时按 `docs/agents/qa-workflow.md` 阶段 5 完成真实浏览器验收，遵守真实入口、真实输入事件、独立截图和数值严格断言规则；非核心改动按 spec 运行单元、集成和静态检查。
- 过程脚本放在 `scripts/`，需清理存储的未登录用例仅在 Playwright 下使用 `qa-browser-helper.mjs` 的 `withAnonymousContext`（独立无痕上下文）；使用 `ego-browser` 时严禁在复用管理员登录态的同一 TaskSpace 内清存储，纯未登录重定向/鉴权校验优先走 `api` 接缝（`fetch(url, { redirect: 'manual' })` 断言 `307`→`/login` 或 `401`），需渲染未登录界面时单独写 Playwright 脚本调 `withAnonymousContext()`；每条冻结断言先硬断言再输出 `[TC01-1] PASS 实测：<观察值>`，失败输出 `[TC01-1] FAIL <原因>` 并非零退出，不能只打印成功文本；调试截图写入 `_qa/debug/`。环境无法验证 DOM、真实交互或移动几何时记 BLOCKED 或经计划变更转人工，不用低接缝证据替代。
- 登录在脚本外完成，过程脚本从已登录状态开始：已有会话直接用；没有时由用户在可见窗口登录，或用用户在对话中提供的专用测试账号在真实登录页登录一次；都没有时打开登录页并在终端提示用户登录，无人值守记 BLOCKED。脚本内不得出现任何登录行为，禁止签发令牌、写库造会话或改密码、注入 Cookie，凭据不得进入命令行、日志或证据。
- 未执行或证据不足只能记 BLOCKED，不得宣称 PASS。

## 4. 审查与交付

- 阶段 5 验收后按 `docs/agents/qa-workflow.md` 阶段 6 串联（快车道非核心小修走 `code-review` 轻量单轴 `Code` 收尾，直审 diff、不做状态封存）：标准/慢车道先在特性根完成 `us-traceability.md` 后运行 `node tooling/scripts/review-package.mjs collect .scratch/<feature> -- <路径白名单>`（默认挂载 `qa-preflight`，并在 `r2+` 拦截 `本次修` 缺少证据的 `INCOMPLETE_TRIAGE` 与未改到原位旧侧 `±20` 行的 `FIX_NOT_IN_DELTA`），再用 Skill 工具调用 `code-review`（技能内先 `record-dispatch`、传入 `_qa/review-dispatch/r<n>-{code,verify}.md`，再用宿主原生等待配合 `check-ready`）；审查子代理的派发、编号与落盘规则只在该技能内，不要用 Agent 工具自行派审查子代理。
- `check-ready` 验证必审轴均已 `seal` 齐备后再运行 `review-package.mjs scaffold-report` 预生成结构化 7 列分流表骨架（`编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由`），随后写审查方式行（以 `宿主=<宿主名>；` 开头）、逐条核对的 `## 三档分流` 表与范围说明，不改写 `review/` 原文；必审轴均达终态前冻结全部代码与文档/QA 输入，禁止一方先回即抢跑动码（漂移必报 `REVIEW_SUPERSEDED` / `SUPERSEDED`）。
- 仅当正常结束但未完成封存（未落盘或已写原文未 `seal`，明确排除 `INFRA_UNAVAILABLE`）且宿主支持原会话续接时，允许调用 `record-resume`（硬上限 1 次，ADR-0070）并原样发送固定 `*-resume.md`；未实际调用 `code-review` 或拿不到必审轴真实独立返回时保持“待独立审查”，不得凭空生成 `review/` 原文、`review-report.md` 或填写“独立审查”，宿主无独立上下文能力时只交付审查包并合法暂停，不运行最终 `qa-check review`；遇三类错误按契约路由：`REVIEWER_EDITABLE`（鼓励先 `--dry-run`，同轮最多重试 `seal` 1 次）、`PACKAGE_INVALID`（重建审查包）、`INFRA_UNAVAILABLE`（停在 `WAITING_INFRA`）。
- 先分流再修（文末 `## 可选建议（不阻断）` 不编号、不进表、不复审）。本次修由实现者真实修改原定位旧侧 `±20` 行内代码（跨文件重构需声明 `移位：\`<新path:line>\`（原因）` 并经派发包与 `qa-check` 高亮透传；`静态：<理由>` 不豁免源码 delta 核验），填齐 `证据与理由` 并重跑受影响验证后重新 `collect --round r2`，**自动上限 1 轮（`r2`，超限需 `--allow-manual-round` 人工授权）**；`C<n>`、`V<n>` 被驳回或转专项须引 ADR 或契约且同样进入对应轴复审，判改档不成立的改为本次修、不得再次改档；用尽后仍有未修、修错或改档不成立时停止自动修复，照常完成交付验证，进入正式暂停终态 **`WAITING_HUMAN`** 由 `qa-check review` 输出 BLOCKED 交人工裁决（遇双轴结论冲突时在 `review-report.md` 写入 `## 双轴分歧对照` 并列呈现）。`WAITING_HUMAN` 停手白名单仅允许更新 `qa-plan.md` 的 `## 交付验证` 与 `review-report.md` 的状态登记、人工裁决、范围说明及 `## 双轴分歧对照`，禁止改源码、测试、`## 执行记录` 或把最新轮未复审发现标为已修。测试结论必须与最后一次实际运行一致。
- 独立审查完成前不得把 backlog、计划等文档写成完成态，状态回填放在人工终审之后。
- QA 工作流负责最终交付：全部浏览器验收、当前独立审查与必要复审完成后，才在最终代码上统一执行包含交付 `build` 在内的全部交付命令；新版双指纹（`evidenceTree` 与 `qaArtifactsDigest`）均未变时既有同 tree 绿日志免除 `VERIFICATION_BEFORE_REVIEW` 重跑，仅 QA 产物变化报 `STALE_QA_ARTIFACTS`。随后经 qa-run 以 `gate-review-*` 运行 `node tooling/scripts/qa-check.mjs review .scratch/<feature>`，保存真实输出；`结果: PASS` 只称机器校验通过，不证明独立来源、不判断证据语义、不构成交付授权，不替代人工终审。
- 报告实际修改、测试输出、未验证项和新增 Agent 次数，如实区分独立审查完成与待人工终审，并附人工终审入口路径（`_qa/reconciliation.md` 对账表与 `review-report.md` 分流表），清单按正本阶段 7 执行，不重贴。不要自动 commit、push 或合并；是否提交由用户按 `.claude/rules/git-workflow.md` 决定。
