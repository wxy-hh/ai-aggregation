# QA 工作流 v3.1 优化方案：code-review 耗时根因剖析与第一性原理改造（eval-dashboard-honesty 复盘）

> **日期**：2026-12-01  
> **状态**：实施中（`eval-dashboard-honesty` 已于提交 `76f6274` 入库；本方案经 `/grill-me` 逐分支拷问定稿，已跳过 Phase 0 单独旧版回放，按 QA 标准车道 `.scratch/qa-workflow-v3-1/` 串行推进 Phase 1 → Phase 4）  
> **取证依据**：`.scratch/eval-dashboard-honesty/` 全部产物（`review/*.md`、`.source.json`、`_qa/` 快照与上下文包、`retro-evidence.md`、`review-report.md`）、主会话与 8 个审查子代理 JSONL 转录、`~/.claude/settings.json`、`docs/reports/qa-workflow-evolution-report.md`、`docs/adr/0069-qa-workflow-v3-orthogonal-code-verify-review.md` 及 `tooling/scripts/{review-package,qa-spec-review,qa-check/*}.mjs`、`apps/web/Dockerfile` 源码。  
> **对照基线**：`qa-workflow-code-review-v3`（Antigravity / v3，55 文件 1.03 MB，单代理 1.6–4.6 min）、`eval-real-execution-honest-scoping-fix-1`（Claude Code / `workbuddy/hy4std:high` 对照，单代理 16.7–36.0 min）、`stream-event-applier`（Claude Code `:max` / v2.2，单代理 30.2–124.3 min）。

### 已拍板决策摘要

1. **100% 宿主无关、不干预思考档位（拍板 1）**：工作流面向 Claude Code / Codex / Kimi Code / Antigravity 通用设计。Agent 与脚本严禁触碰用户级配置，不控制、不探测宿主思考档位或模型；**不建 `.claude/agents/`**、**不设 Claude 专有 `maxTurns`**、**不新增任何 Claude 私有 JSONL 转录解析**、**不修订 [ADR-0069](docs/adr/0069-qa-workflow-v3-orthogonal-code-verify-review.md) 的宿主中立与不强改思考档位条款**；文档仅提供一条通用建议（“建议为审查子代理配置低/中思考档位”）。
2. **追求最佳架构、不背老版本兼容包袱（拍板 2）**：全量推进 Phase 1 → Phase 4；在 Phase 1 顺势将 2,285 行的 `tooling/scripts/review-package.mjs` 按职责域模块化拆分为 `tooling/scripts/review-package/*.mjs`（主文件退为薄 CLI 入口路由，参照 `qa-check/` 同步 `.claude/skills/setup-qa-workflow/templates/review-package/`），彻底单轨清理残留旧协议兼容分支（日落 v1 checklist、`axis === 'spec'` 与历史行首裸 `[C1]` 定义），并同步升级存量 `__tests__/*.test.mjs` 固件为 v3.1 唯一规范格式。
3. **跳过 Phase 0 旧版基线回放、直入标准车道实测验收（拍板 3）**：`:high` 单轮耗时已通过 `r4`–`r6` 实测确认（9.0–22.0s/轮），无需再跑已知有 Bug 的旧版重放。改用两条更扎实防线：① 将 `eval-dashboard-honesty` 踩过的全部真实坑位（47/51 丢切片、新文件符号索引为 0、`C9/C11` 非阻断占号、`V4` 假修复）固化为自动化回归单测永久留存；② 以本次 `.scratch/qa-workflow-v3-1/` 自身阶段 6 的真实双轴审查作为 v3.1 实网验收；已合入（`76f6274`）的 `.scratch/eval-dashboard-honesty/` 保留只读历史现场不动。干净会话 Dogfood 实证前不宣称具体耗时降幅。
4. **100% 通用受控单次 Resume（拍板 4）**：由 ADR-0070 仅修订 [ADR-0035](docs/adr/0035-qa-review-closure-and-fix-verification.md) / [ADR-0048](docs/adr/0048-qa-review-source-receipt.md) “不续传”条款。凡未完成封存（无匹配 `nonce` 的 `.source.json`，同时涵盖“原文完全未落盘”与“已写出原文但未完成 `seal`”）且当前宿主支持原会话续接（如 Antigravity `send_message`、Claude Code `resume`）时，主代理须先调用通用命令 `review-package.mjs record-resume`（在 `review-challenge.json` 写死硬上限 1 次并记录 `resumedAt`），再原样发送 `collect` 生成的固定续传模板；`seal` 将 `resumedAt` 继承进 `.source.json`，`qa-check` 在全宿主统一输出 `NOTE` 提醒人工终审抽查；不支持续接的宿主自然停在 `WAITING_INFRA`，仍严禁从头重派新子代理。

---

## 一、白话版速览

这次做新需求，写代码加测网页本身才花二三十分钟，但阶段 6 代码审查却拖了 **5 个多小时**。核心原因就 4 件事：

1. **审查员思考深度被全局锁死在最高档（占了八九成时间）**：本机全局配置 `CLAUDE_CODE_EFFORT_LEVEL=max` 优先级高于子代理设置，所有审查员都跑在最高档。审查员极度纠结，光“让我再想想（`reconsider`）”就在一个任务里重复了 **404 遍**，哪怕只给 608 行小改动也要想 29.5 分钟。
2. **审查员干了大量无用功**：怕封存（`seal`）格式不过被打回，8 个审查员偷偷花了 **108 次** Bash 去翻“批卷脚本”源码；切片工具漏切了 47/51 条测试代码、符号索引对新文件失明，逼着审查员到处 `grep`/`sed`；审查员还违规调了 **15 次**外网/Context7 查文档、偷看了 **3 张** PNG 原图。
3. **主 AI 自己掉链子，把 1 轮拖成 3 轮**：r2 两个审查员思考了快 1 小时忘了写报告，主 AI 直接作废重派（白烧近 2 小时）；等交卷时主 AI 有意写成“任一轴封存即放行”，比 Code 轴早 **22 分钟**抢跑改码，直接踩脏快照并逼出 r3；修 bug 时用无断言 `python3 str.replace` 盲改，写错文件却打印“已修”，制造假修复（V4/V7）和回归（V10）。
4. **小建议乱拦着不让过**：自述“非阻断”的建议也被编成阻断号（C9/C11），按规矩必须再改再审一轮。

**怎么改（4 步走）**：
- **第 0 步（以实测与单测替代旧版重跑）**：`:high` 单轮耗时已在 `r4`–`r6` 实测确认，跳过单独旧版基线回放，直接按 QA 标准车道（`.scratch/qa-workflow-v3-1/`）推进改造，并用自动化回归测试固化本次踩过的全部坑位。
- **第 1 步（拆清底座 + 立硬规矩 + 消除无用功）**：把 `review-package.mjs` 按职责拆成模块化子脚本并彻底清掉 v1/裸方括号等老兼容包袱（同步升级存量测试固件）；废除手写轮询与盲等，改用原生子代理等待 + 瞬时全轴屏障（`check-ready` / `scaffold-report` 必须双轴交卷才放行）+ `seal` 漂移检测 + 派发包锁死只读不可变快照；`collect` 自动发宿主无关标准派发包、双轴骨架与 `seal --dry-run`（禁止翻脚本源码、禁止联网）；修好切片与新文件索引 2 个 Bug；未封存早停且宿主支持续接时允许用 `record-resume` 固定话术催 1 次。
- **第 2 步（防假修复 + 止住无限循环）**：`seal` 硬卡 `阻断类别`（枚举）和 `定位`（支持 `path:line` 与 `path（缺失/新建）`），`不变量/反证方式` 聚焦行为与假绿类不误卡简单死代码；送复审前按旧侧 unified diff Hunk（`±20` 行）核查“那一行附近到底改没改”，移位重构填新锚点并强制高亮透传给下轮复审员；机器只卡 `OPT-8` 原位真改 + 绿灯日志（避免误杀浏览器 `V8` 与原地收紧 `V5`），把“单测/集成测假绿优先补正反双态反例用例”落实在规范与下轮 Verify 复审清单中。
- **第 3 步（源头少出 bug + 少折腾环境）**：交审查前在特性根目录写 `us-traceability.md`（`collect r1` 轻校验 US 全覆盖与文件存在，不锁行号且 `r2+` 免维护）；落实阶段 7 才跑交付 `build`、浏览器匿名隔离与交付表去手写测试数。

---

## 二、核心结论、精确度量口径与根因拆解

### 2.1 精确时间线与度量口径

1. **时间线与阶段倒挂**：
   - **开发与验收侧**：自会话起点（`00:44` `/grill-with-docs`）至 r1 派发（`01:22:21` UTC）共 **38 分钟**；其中自 `gate-plan-1`（`01:04:25`）至 r1 派发仅 **18 分钟**（纯 TDD 编码、构建与浏览器验收）。
   - **审查侧（阶段 6）**：`01:22:21` → `06:40+` UTC 共约 **318 分钟**，其中审查子代理关键路径约 **232 分钟（73%）**（r1 60.2m + r2 含作废派发 142.5m + r3 Code 29.5m），与 v3 重构前的 `stream-event-applier`（约 5.1 小时）基本持平。
2. **度量口径修订（放弃不可靠的 `output_tokens`）**：
   - 抽样核验 4 个子代理转录，工具命令实际执行总时长仅占墙钟 **0.2%–4.2%**，而 **`thinkingDurationMs` 累计占比高达 81.8%–94.0%**：
     - `r1-code`：28.8m / 35.2m（81.8%）
     - `r1-verify`：52.8m / 60.1m（87.9%）
     - `r2-code`（首派）：52.5m / 58.1m（90.4%）
     - `r2-verify`（首派）：54.7m / 58.2m（94.0%）
   - 代理返回的 `usage.output_tokens` 在异常轮次存在失真（例如长段思考消息却报 `output_tokens: 497`、`thinking_tokens: 0`）。
   - **通用对照主指标**：后续实验与工作流观测统一以**有效墙钟耗时（`effectiveWallClockMs`）、工具调用数、逆向读 `tooling/scripts/` 次数、违规外网/读图数、`sealAttempts` 及分类召回率**为通用主指标；若运行宿主提供思考耗时遥测则仅作辅助观测，工作流本身不绑定任何 Claude 私有字段。
   - **指标污染修正**：`r2-code.source.json` 的 `wallClockMs = 8,547,648`（142.5 分钟）是从 02:35 `collect` 算起，把作废首派 59 分钟混进了有效审查耗时中。

### 2.2 八个子代理微观取证表（UTC）

| 子代理 | 时段（UTC） | 墙钟 | 工具执行耗时 | 轮次 / 工具数（均值/轮） | `thinkingDurationMs` 占比 / 异常关键行为 |
| --- | --- | ---: | ---: | ---: | --- |
| `r1-code` | 01:22 → 01:57 | 35.2m | 9.3s (0.4%) | 75 / 111 (1.50) | 28.8m (81.8%)；seal 1 次过；读 3 个测试文件 + 12 次翻脚本源码 |
| `r1-verify` | 01:22 → 02:22 | 60.1m | 17.9s (0.5%) | 90 / 139 (1.56) | 52.8m (87.9%)；seal 1 次过；**28 次**翻 `tooling/scripts/` 源码 |
| `r2-code`（首派） | 02:35 → 03:34 | 58.1m | 146.7s (4.2%) | 62 / 102 (1.70) | 52.5m (90.4%)；**无产物早停**；`reconsider` 404 次；读 3 张 PNG + 8 次外网 |
| `r2-verify`（首派） | 02:36 → 03:34 | 58.2m | 6.6s (0.2%) | 63 / 92 (1.51) | 54.7m (94.0%)；**无产物早停**；单轮思维链峰值 104,169 字 |
| `r2b-verify`（重派） | 03:35 → 04:36 | 61.9m | 7.9s (0.2%) | 73 / 110 (1.53) | **`sealAttempts: 3`**；23 次翻脚本源码；主代理提前 22 分钟抢跑改码 |
| `r2b-code`（重派） | 03:34 → 04:58 | 83.3m | 48.5s (1.0%) | 82 / 106 (1.31) | 再调 7 次外网；工作树已漂移；非阻断项编成 C9/C11 |
| `r3-code`（限时快审） | 06:10 → 06:40 | 29.5m | 5.2s (0.3%) | 47 / 74 (1.61) | 限读 608 行 delta 仍扫全仓 47 轮，新提 C12 |
| `r3-verify`（限时快审） | 06:11 → 未封存 | 29.0m+ | 3.9s (0.2%) | 32+ / 48+ (1.50) | 已翻 13 次脚本源码并在探测 V16 候选 |

### 2.3 第一性原理耗时方程与四类根因

$$
T_{\text{stage6}} = \sum_{r=1}^{R} \left( \max_{\text{axis}} \sum_{i=1}^{N_{r,\text{axis}}} \text{thinkingDurationMs}_i + T_{\text{repair},r} \right) + T_{\text{wasted\_dispatch}} + T_{\text{human}}
$$

v3 重构（ADR-0069）有效改善了格式与 seal 通过率（6 次 seal 中 5 次一次通过、消除了散文轨迹返工），但没有触及真正占时间的四类根因：

1. **单轮思考过重（主因）**：`~/.claude/settings.json` 配有 `CLAUDE_CODE_EFFORT_LEVEL=max`，全部 8 个子代理以 `launchedWithDefaults: true` 运行在 `workbuddy/minimax-m3.1-flash:xhigh[1m]` 且 `api-request.params.output_config.effort = "max"`。ADR-0069 明确写了「不强改宿主思考档位」。在 max 档下，模型对每个小判定反复自我推演（`r2` 首派 Code 仅 `reconsider` 就达 **404 次**、`Wait,` 147 次），导致即使只给 608 行 delta 的 `r3-code` 也有 **29.5 分钟**的下限。
2. **无效轮次偏多（副因，且每增 1 轮都连带触发 1 次长思考）**：
   - 8 个子代理共花 **108 次 Bash（~15%）逆向阅读 `tooling/scripts/` 源码**以规避黑盒 `seal` 失败；
   - `extractUnitLeafSlice`（`tooling/scripts/review-package.mjs:1399`）写死 `const first = ranges[0]`，51 条断言只切出 4 段代码，丢弃 47/51 条，逼着 Verify 逐条手工翻完 4 个测试文件；
   - `buildSymbolIndex`（`tooling/scripts/review-package.mjs:1621`）调 `git grep -n -w -F` 未带 `--untracked`（QA 流程禁止 `git add -N`），导致未跟踪新测试文件中的引用全被错报为「无测试命中」，且 `2043` 行在 r2/r3 传 `deltaDiffText` 导致直接变空；
   - `r2-code` 两轮共发起 **15 次 `WebSearch`/`WebFetch`/`context7`**，且首派违规 `Read` 了 **3 张 PNG 原图**；r1 Prompt 重复要求读宿主已自动加载的 `CLAUDE.md` 与 `.claude/rules/*.md`。
3. **作废派发与冻结击穿**：
   - `r2` 首派双代理在 ~58 分钟因长思考后零可见文本触发早停（03:33:49 宿主注入无可见输出提示后，03:34:01 仍仅输出 thinking 并 `end_turn` 退出），白烧约 116 代理分钟；主代理既未 Resume 也未暂停，违规从头重派且手写与协议不一致的 Prompt。
   - 主代理在 `Monitor` 中**有意写成**「任一轴封存即放行」（`until [ -f ...code.source.json ] || [ -f ...verify.source.json ]`），`r2-verify` 于 `04:36` 封存后主代理立即抢跑改写 `page.tsx` 与 3 个测试文件（比 `r2-code` 结束早 **22 分钟**），造成 live 工作树与 r2 快照漂移，`r2-code` 基于旧快照判 C3/C4「修错」并新提 C8，人为逼出 r3。
4. **轮次膨胀与非收敛螺旋**：
   - 实现阶段仅约 18 分钟且无 US 自查对照（Code 轴 7 条中 C1/C2/C5/C6/C7 均属「spec 写了、代码漏了」）；
   - 无断言 `python3 str.replace` 盲改直接制造 2 条假修复（V4 写错文件却打印已修、V7 漏改 TC04-4）与 1 条阻断级行为回归（V10）；
   - r1 症状式修复引发 `V11–V15` 二次加强拉锯；
   - `r2-code` 将自述「非阻断」与 r1 可选建议编为阻断号（C9/C11）；双轴仍存 4 组跨轴重叠（`C1/V3`、`C5/V2`、`C3+C4+C8/V10`、`C12/V16` 候选）；ADR-0068 在本次高风险每轮改测试的特性上自然保持 0% 继承。

---

## 三、非审查侧全流程暴露的其他问题

1. **阶段 6 违规每轮跑 `pnpm build` 踩踏 dev server**：主代理每轮修复后均执行 `green-r2/r2b/r3/r4-build`，违反「最终交付命令在浏览器验收与独立审查完成后统一执行」的现行规则，覆盖 `apps/web/.next` 致运行中 dev server 静态 chunk 404，导致重启 dev server **4 次**、`rm -rf apps/web/.next` **2 次**（每次约 35s）。
2. **`TC08-5` 清 origin 存储破坏管理员会话**：引发 **3 次「重跑 TC08 → 登录失效 → 动态匹配 ref 重登」循环**。
3. **Spec 事实与负向断言缺乏左移**：`--full --confirm-real-run` 不被 CLI 支持（C5/V2）到审查才暴露；禁止值漏项（V6/V13）、宽松子串（V2/V14）、`overflow-x-hidden` 测溢出（V8）、正则与输出形状不符（V5）均源自缺乏对照反例校验与命令前置实跑。
4. **现行产物状态不一致**：`eval-dashboard-honesty/review-report.md` 仍将 16 条未经复审编号标为「已修」（违背 `UNREVIEWED_FIX_CLAIM` 且与 `retro-evidence.md §4.4` 矛盾）；`qa-plan.md` 交付验证表手写「11 测试全绿」与 `evidence/green-r4-page.log`（12 passed）不符。

---

## 四、分阶段实施方案（按控制变量与依赖顺序）

### Phase 0：启动前提与基线口径（已跳过旧版重放）

> **说明**：基于 `r4`–`r6` 已取得的 `:high` 实测对照数据与已知脚本缺陷事实，跳过单独的旧版 `r1` 基线重跑，直接启动 `.scratch/qa-workflow-v3-1/` QA 标准车道（纯工具链改造豁免阶段 5 浏览器验收，保留阶段 6 双轴独立审查）。Agent 严禁触碰任何用户级配置、**不建 `.claude/agents/`**、**不做多档位矩阵**。

---

### Phase 1：模块化底座、机械护栏与零逆向通用派发

1. **`ARCH-1` `tooling/scripts/review-package/` 模块化重构与去旧兼容**：
   - 借 v3.1 改造顺势将 2,285 行的 `tooling/scripts/review-package.mjs` 按职责域拆分为 `tooling/scripts/review-package/*.mjs`（建议划分：`core.mjs`、`snapshot.mjs`、`context-bundle.mjs`、`dispatch-bundle.mjs`、`delta-hunk.mjs`、`seal.mjs`、`triage-scaffold.mjs`），`tooling/scripts/review-package.mjs` 退化为薄 CLI 入口与主导出路由；
   - 清理历史遗留的过时旧协议兼容分支（`axis === 'spec'`、v1 checklist 5 列兼容、历史裸行首 `[C1]` 定义等），彻底单轨化并同步升级存量 `__tests__/*.test.mjs` 测试固件，不背负老版本兼容包袱；
   - 参照 `qa-check/` 模式同步更新 `.claude/skills/setup-qa-workflow/templates/review-package/`、`setup-qa-workflow/SKILL.md` 与契约清单。
2. **`OPT-1` 取消长轮询阻塞，改为“原生子代理等待 + 瞬时全轴屏障”**：
   - 废除主代理手写 `Monitor`/轮询脚本，也**不新增**长超时轮询等待命令（避免子代理早停时盲等超时，以及与各宿主命令超时冲突）；并行等待完全交还各宿主原生的子代理完成机制；
   - 新增瞬时命令 `node tooling/scripts/review-package.mjs check-ready .scratch/<f> --round r<n>`，并在 `scaffold-report` 内置硬门禁：仅当 `review-challenge.json` 中 **`requiredAxes` 全部轴**的 `.source.json` 均存在且 `nonce` 匹配时返回 0 放行，缺任一轴立即非零失败。
3. **`OPT-2` `seal` 检测 live 工作区漂移 + 派发包锁死只读快照**：
   - `seal` 时比对 live 工作区与当轮快照 `treeDigest`，不一致即在 `.source.json` 写入 `liveDriftDetected: true` 并输出强告警，`qa-check review` 据此强制判 **`SUPERSEDED`**（`BLOCKED`）；
   - 标准派发包明确强制指令子代理仅从 `_qa/round-snapshots/r<n>/` 读取源码与契约，切断子代理读取 live 工作树被改脏的风险。
4. **`OPT-3` 100% 通用派发尝试记录与真实耗时观测**：
   - `review-challenge.json` / `.source.json` 增加 `axes.<axis>.attempts[]`（记录 `spawnedAt`、终态），分列 `wallClockMs`（总跨度）与 `effectiveWallClockMs`（最后一次有效派发至封存）；
   - 新增通用命令 `review-package.mjs record-dispatch` 由 `code-review` 技能在派发时调用；**不新增任何 Claude 私有 JSONL 转录扫描**，保持全宿主行为一致。
5. **`OPT-4` 宿主无关标准派发包 + 双轴可填骨架 + `seal --dry-run`**：
   - `collect` 确定性生成 `_qa/review-dispatch/r<n>-{code,verify}.md` 与固定续传模板 `_qa/review-dispatch/r<n>-{code,verify}-resume.md`（技能要求原样传入、禁止手写）：
     - 含绑定、nonce、快照读取清单、内置判定准则表（部分修复一律写「未修」、修复引入新问题另起新号、不在「修错/已修」间自我辩论、每条判定 1–2 句）、**10 行《seal 语法速查卡》**、非工作流改造任务**禁读 `tooling/scripts/` 源码**、禁外网检索/文档 MCP、Code 轴严禁读 PNG、完整 `seal` 命令；
     - **规则加载保持宿主无关**：不假设所有宿主均自动加载 `.claude/rules/*.md`，指引“若当前宿主未自动注入项目规则，则仅按改动领域读取对应 `.claude/rules/`，勿重读宿主已自动注入的全局规范”；`r2+` 不要求重读 `DESIGN.md`/ADR 全文，仅摘录 r1 原文引用条款。
   - `collect` 预生成 `_qa/skeleton-code.md` 与 `_qa/skeleton-verify.md`（预填 `pendingIds` 合法标题、`nextIds`、四列表 `## 对账覆盖` 与 PNG 元数据表）。
   - 新增 `review-package.mjs seal --dry-run` 毫秒级格式预检，不消耗 `sealAttempts`，彻底消除代理逆向读源码的焦虑。
6. **`OPT-5` 修复上下文包 2 处源码 Bug 并去重**：
   - **修 `buildSymbolIndex`（现行 `review-package.mjs:1621, 2043` 迁移后对应 `context-bundle.mjs`）**：`git grep` 增加 `--untracked`（或补扫 `scope` 内未跟踪文件），区分跨文件引用与同文件调用；r2+ 对 `deltaChangedFiles` 内被改动的生产文件保留全量导出符号检查，不再变空。
   - **修 `extractUnitLeafSlice`（现行 `review-package.mjs:1399` 迁移后对应 `context-bundle.mjs`）并避免与新文件 diff 双倍重复**：移除 `const first = ranges[0]`；对 **r1 新建测试文件**（其全文已在 diff 中）仅输出紧凑 **TC → `path:start-end` 锚点表** + PNG 元数据，不重复贴代码；对 **已有文件改动与 r2+ 待复核/delta 单元**，提取所有相关断言的完整代码块并设行数上限。
   - **PNG 政策**：保持宿主无关（不探测模型能力），Code 轴严禁读 PNG；Verify 轴沿用 [ADR-0069](docs/adr/0069-qa-workflow-v3-orthogonal-code-verify-review.md)（视觉模型按需看图、纯文本模型只读机器元数据）。
7. **`OPT-6` 100% 通用受控单次 Resume 协议（需 ADR-0070 显式修订 `qa-protocol.md:39`）**：
   - **触发边界**：凡未完成封存（无匹配 `nonce` 的 `.source.json`，同时包含“原文完全未落盘”和“已写出原文但未完成 `seal`”）且当前宿主支持原会话续接（如 Antigravity `send_message`、Claude Code `resume`）时，允许执行至多 **1 次**受控 Resume；不支持原会话续接的宿主自然停在 `WAITING_INFRA`。
   - **流程与核验**：主代理须先调用 `review-package.mjs record-resume`（在 `review-challenge.json` 写死硬上限 1 次并记录 `resumedAt`），再原样发送 `collect` 生成的固定续传模板 `r<n>-{code,verify}-resume.md`（严禁夹带任何主代理观点或补充上下文）；`seal` 自动将 `resumedAt` 继承写入 `.source.json`，`qa-check` 在全宿主统一输出醒目 `NOTE` 提醒人工终审抽查；仍严禁丢弃上下文从头重派新子代理。

---

### Phase 2：精准结构化校验、旧侧 Hunk 防假修复与测试内反例自证

> **架构红线**：延续 ADR-0040 / 0047 / 0057 边界——**不新增自由文本语义正则裁判、不新增 Hooks、不给主代理留自我批准逃生口**。

1. **`OPT-7` 精准最小刚性结构 + 枚举阻断校验（零自由文本正则）**：
   - `code-axis.md` 与 `verify-axis.md` 规定阻断发现采用结构化字段：
     - **`阻断类别：<枚举值>`**（`seal` **硬校验**）：
       - Code 轴合法枚举：`Spec缺失 | 行为缺陷/竞态 | 安全/权限 | 明显冗余/死代码 | 规范/ADR红线`
       - Verify 轴合法枚举：`假绿/不可证伪 | 证据失真/跳过 | 缺失覆盖`
       - 选不出合法类别的意见一律放入文末 `## 可选建议（不阻断）`，严禁编号。
     - **`定位：<锚点>`**（`seal` **硬校验**）：
       - 默认要求 `<path>:<line>`（首项为主锚点，取代 `:197-214` 简写）；
       - 针对全文件或整个功能漏写的 `Spec缺失` / `缺失覆盖`，允许显式写 **`<path>（缺失/新建）`**，避免逼迫审查员伪造 `:1` 行号。
     - **`不变量` 与 `反证方式`**：保留在模板与规范中，聚焦于 **`行为缺陷/竞态`** 与 **`假绿/不可证伪`** 类别填写；不作为简单死代码/文案漏项的 `seal` 硬阻断，避免增加无谓思考税与 `seal` 误拒封。
   - **`seal` 纯结构校验（`REVIEWER_EDITABLE`）**：只校验 `阻断类别` 枚举合法性与 `定位` 语法合法性，完全不做自由文本关键词匹配（合法放行 `C10` 死代码，直接拒封 `C9`/`C11` 类非阻断占号）。
2. **`OPT-8` 旧侧 Unified Diff Hunk 级 `FIX_NOT_IN_DELTA` + 移位高亮透传**：
   - `collect --round r2+` 读取上轮原文每条「本次修」的结构化 `定位` 与相邻快照 `delta.diff` 做校验：
     - 对 `<path>:<line>` 锚点：使用 `delta.diff` **旧文件侧行号区间（`-oldStart,oldCount`）** 做 **`±20` 行窗口交集检查**（免疫同文件前序编辑导致的新侧行号顺延）；
     - 对 `<path>（缺失/新建）` 锚点：校验目标文件在 `delta.diff` 中存在真实新增或改动 hunk；
     - 目标文件零改动，或所有改动 hunk 均未落入引用行旧侧 `±20` 窗口 → 硬阻断 **`FIX_NOT_IN_DELTA`**（精准拦截类似 `V4` 改了 `page.test.tsx` L1–21 文件头注释而 L276 未动的情况）；
   - **跨文件重构/移位处理（防静默绕过）**：若修复确因抽函数/重构移位到别处，分流表证据列须填写 **`移位：<新path:line>（原因）`**，机器验证该新锚点确实落在 `delta.diff` 改动行内，**并在 `qa-check` 与下轮复审派发 Prompt 中自动强制高亮标注「该项发生锚点移位，请复审员重点核对原位 `oldPath:oldLine` 是否真修」**；
   - **`静态：<理由>` 边界**：`静态：<理由>` 仅用于免除行为运行日志，**不能绕过源码/测试类缺陷的 `delta.diff` 命中检查**（不开放无锚点万能逃生口）。
   - **明示能力边界**：该检查精准拦截「目标点位根本没改到」（V4 类），不宣称抓「改了但不够彻底」（V7 类）。
3. **`OPT-9` `r2+` 收敛规则与 Verify 正交二次收紧**：
   - `r2+` 仅允许对 **(a) 上轮待复核项** 与 **(b) 本轮 delta 直接引入的新回归 / 安全漏洞 / 假绿断言** 开具新阻断号；禁止把 r1 可选建议或未改动区域的存量非安全问题在 `r2+` 升格。
   - Verify 轴不对生产实现或 Spec 文案单独开业务编号，只针对“测试断言为何未能证伪该缺陷 / 断言本身为何假绿”报 `V<n>`。
4. **`OPT-10` 测试内正/反双态反例用例自证 + 禁无断言盲改**：
   - **取消跨树 `_qa/prechange/` 运行机制**：`_qa/prechange/files/` 仅保留变更文件静态切片，缺少 `node_modules`、`tsconfig` 与同级依赖，在残缺目录强跑 Vitest 极易因 `Cannot find module` 制造假红，覆写回 live 工作区又存在丢代码风险，且无法覆盖新建模块、新增导出、浏览器视口测试（`V8`）与多禁令漏项（`V6`/`V13`）。
   - **改为规范引导 + `OPT-8` 真改卡控（不做 `反例:path:line` 语法门禁）**：考虑到浏览器测试（如 `V8`）与原地收紧断言（如 `V5`）不存在独立“反例行”，机器侧仅卡 `OPT-8` 原位 Hunk 真改 + 常规绿灯 `qa-run` 日志（`exit 0`），避免硬卡语法导致误杀与凑数假反例；同时在 `implement`、`qa-test-planner`、`verify-axis.md` 规定单测/集成测遇到 `假绿/不可证伪` 时优先补齐可控正/反双态反例用例，并纳入 r2 Verify 复审清单做语义把关。
   - `implement` 技能明确优先使用结构化 `Edit` 工具，严禁无断言 `python3 str.replace` 批量替换。
5. **`WAITING_HUMAN` 保持原铁律**：人工裁决不通过主代理在 `review-report.md` 写文本行清除 `BLOCKED`，保持由人决定是否提交或显式授权 `--allow-manual-round`。

---

### Phase 3：规划与实现左移

1. **`OPT-11` 特性根目录 `us-traceability.md` 与 `collect r1` 轻量硬校验**：
   - 阶段 4 收尾、`collect r1` 之前，实现者在 **`.scratch/<feature>/us-traceability.md`**（守住 `_qa/` 纯机控禁手改边界，避免与 `qa-plan.md` 冻结比对冲突）编写精简映射表：`US 编号 | 实现文件（函数/组件名，可选 :行号） | 实现要点`（耗时 2–3 分钟）；
   - `collect r1` 轻量硬校验 `spec.md` 中声明的 `US` 编号无遗漏（非标 spec 退化为检非空映射表）且引用文件真实存在，自动打包进快照供 Code 轴按图索骥，当场消灭类似 `C1/C2/C5/C6/C7` 的漏实现；不锁死精确行号，`r2+` 免维护。
2. **`OPT-12` 负向断言反例左移与 Spec 事实左移**：
   - `qa-test-planner` 与阶段 4 TDD 规定所有「不出现 / 禁止 / 恒为 0」负向断言须在测试内配对可控反例/变异输入用例自证（与 `OPT-10` 统一）；
   - `/to-spec` 与阶段 3B `baseline-*` 规定：spec 引用的 CLI 命令须以无副作用方式（如 `--dry-run` 或参数校验）实跑一次，引用的 DB 列名与 `GLOSSARY.md` 同名术语须先 grep 对账。
3. **`OPT-13` 落实现行阶段 7 构建纪律与浏览器匿名隔离**：
   - 在 `/implement` 与 `qa-workflow.md` 强约束既定规则：**交付 `build` 只在阶段 7（浏览器验收与独立审查全部完成后）执行一次**，阶段 4–6 只跑 `typecheck` / `lint` / 单测；
   - `qa-browser-helper.mjs` 与阶段 5 指南明确：会清理存储的未登录用例必须使用独立无痕上下文 / 独立 TaskSpace，严禁在管理员已登录会话中清 origin 存储；
   - `qa-plan.md` 交付验证表去手写括号测试数（改由 `qa-check acceptance` 直接解析日志展示）。

---

### Phase 4：回归单测固化、ADR-0070 与全仓收口

1. **老坑回归固化与本特性阶段 6 实网验收**：将 `eval-dashboard-honesty` 踩过的全部真实坑位（47/51 丢切片、新文件符号索引为 0、`C9/C11` 非阻断占号、`V4` 假修复）固化为自动化回归单测永久留存；以本次 `.scratch/qa-workflow-v3-1/` 自身阶段 6 的真实 `Code` + `Verify` 双轴独立审查作为 v3.1 实网验收，不再额外重跑老需求 `r1` 快照。
2. **ADR-0070 与全仓同步**：
   - 起草范围纯净的 ADR-0070（仅显式修订 ADR-0035/0048「禁止续传」条款并记录 v3.1 模块化重构与协议升级，**不动 ADR-0069 宿主中立与不强改思考档位条款**）；
   - 在 `qa-workflow.md` 等文档附一句通用建议（「建议为审查子代理配置低/中思考档位」）；
   - 全套脚本（含 `review-package/*.mjs`）与技能同 `.claude/skills/setup-qa-workflow/templates/` 逐字节 `cmp` 同步；全量工具单测与 ESLint 全绿；更新 `docs/reports/qa-workflow-evolution-report.md` 并保持「待干净会话 Dogfood 发布验收」标注。
3. **历史现场保留**：已合入（`76f6274`）且 gitignored 的 `.scratch/eval-dashboard-honesty/` 保持原始取证现场只读不动。

---

## 五、明确移入 Backlog 与 `/grill-me` 拷问否决项（本轮不做）

### 5.1 移入 Backlog 项

| 暂缓项 | 暂缓理由 | 触发条件 |
| --- | --- | --- |
| ADR-0068 `vi.mock()` 静态闭包剪枝 | 本特性 4 个单元全标高风险红线且每轮改测试，剪枝在本案零收益；且现有 `spec-coverage.mjs:397-398` 已放行入口静态 `vi.mock` | 后续出现多测试文件且 `r2+` 大量低风险未改单元被 `process.env` 误杀时启动 |
| Verify >30 断言拆 2 个子代理并行 | 4 个测试文件共仅 45 KB，慢因在过高思考档位 + 47/51 丢切片 + 28 次翻源码；分片割裂跨文件对齐检查（如 `V13`） | 仅当 Phase 0–3 全部落地且 r1 回放单 Verify 仍 >15 分钟时再评估 |
| `next.config` 独立 `distDir` | `apps/web/Dockerfile:43-44` 写死 `.next/standalone` 与 `.next/static`；根因是阶段 6 违规每轮跑 `build`，先落实现有阶段 7 顺序 | 仅当未来确有在阶段 5 期间并发运行 `dev` 与 `build` 的刚需时再评估 |

### 5.2 `/grill-me` 拷问明确否决项（避免走回头路）

| 已否决原设想 | 否决原因 | 替代方案 |
| --- | --- | --- |
| 宿主思考档位控制、`.claude/agents/` 与 P95 `maxTurns` | 绑定 Claude Code 专有字段且越权干预用户本机配置，违背多宿主通用工作流定位 | 100% 宿主无关；仅在文档附通用低/中思考档位建议 |
| `review-package wait --timeout 1800` 阻塞轮询 | 无法感知子代理早停/额度耗尽会盲等 30 分钟，且与各宿主命令超时冲突 | 回归宿主原生并行等待 + 瞬时 `check-ready` / `scaffold-report` 硬屏障 |
| `provenance.mjs` 新增 Claude 私有转录解析（续传正文比对、`DUPLICATE_SUBAGENT_DISPATCH`） | 持续加重对 Claude 私有 JSONL 格式的耦合，破坏通用工作流对称性 | 通用 `record-dispatch` / `record-resume` 硬上限 + `.source.json` 留痕 + 全宿主统一 `NOTE` |
| 基于 `_qa/prechange/files/` 跑出 `red-fix-*.log` | 局部切片副本缺依赖易产生 `Cannot find module` 假红，且无法覆盖新建模块、浏览器与多禁令漏项 | 测试内正/反双态反例用例永久自证 + `OPT-8` 旧侧 Hunk 级改码检查 |
| 将人工编写的 `us-traceability.md` 放进 `_qa/` | 破坏 `_qa/` 纯机控产物禁手改红线，或并入 `qa-plan.md` 引发冻结比对冲突 | 放特性根目录 `.scratch/<feature>/us-traceability.md` + `collect r1` 轻量校验 |

---

## 六、任务总表与验收门禁（T0–T8）

| 阶段 | Task | 交付物 | 可证伪验收标准 |
| --- | --- | --- | --- |
| **Phase 0** | **T0**：跳过单独旧版基线回放 | — | 已通过 `r4`–`r6` 取得 `:high` 耗时依据；直接以标准车道 `.scratch/qa-workflow-v3-1/` 开工并把老坑固化进回归单测 |
| **Phase 1** | **T1**：`review-package/` 模块拆解、单轨去旧兼容 + 瞬时屏障 + 漂移检测 + `record-dispatch` | `tooling/scripts/review-package/*.mjs`、`review-package.mjs`、`qa-spec-review.mjs`、`qa-check/*`、`qa-protocol.md` | 日落 v1/裸方括号等旧兼容分支并升级存量测试固件；单轴缺席时 `check-ready`/`scaffold-report` 失败、双轴放行；改脏工作树 `qa-check` 判 `SUPERSEDED`；`attempts[]` 与 `effectiveWallClockMs` 准确分离作废时长，零新增 Claude 私有转录代码 |
| **Phase 1** | **T2**：宿主无关派发包 + 双轴骨架 + `--dry-run` + 通用受控 Resume | `dispatch-bundle.mjs`、`seal.mjs`、`qa-spec-review.mjs`、`code-review` 技能 | 派发包锁死读取快照、含速查卡/判定准则且宿主无关规则按需指引；`--dry-run` 不增 `sealAttempts`；未封存续接认 `record-resume` 硬上限 1 次并写 `resumedAt` 与全宿主 `NOTE` |
| **Phase 1** | **T3**：修 `symbol-index`（`--untracked` + r2 防空）与 `assertion-slices`（去 `ranges[0]` + 新文件锚点去重） | `context-bundle.mjs` + 回归单测 | 回归单测验证新文件测试引用 >0；r1 新测试文件零重复粘贴、旧文件完整切片（覆盖 47/51 全量切片） |
| **Phase 2** | **T4**：精准结构化字段校验（`阻断类别` 枚举 + `定位` 含缺失/新建支持） | `qa-spec-review.mjs`、`seal.mjs`、`code-axis.md`、`verify-axis.md` | 回归单测验证 C9/C11 类无合法阻断类别被拒，C10（`明显冗余/死代码`）与缺失类锚点正常放行，零自由文本正则 |
| **Phase 2** | **T5**：旧侧 Unified Diff Hunk 级 `FIX_NOT_IN_DELTA` + 移位高亮透传 + `r2+` 收敛规则 | `delta-hunk.mjs`、`dispatch-bundle.mjs`、`qa-protocol.md` | 回归单测**精准拦下 V4**（L1–21 改注释但 L276 旧侧窗口无 hunk）；跨文件移位提供新锚点放行并在 `qa-check` 与下轮 Prompt 强制高亮标注 |
| **Phase 2** | **T6**：假绿修复门禁收敛（`OPT-8` 真改 + 绿灯日志）+ 正反反例规范 + 禁无断言盲改 | `qa-check/review-triage.mjs`、`verify-axis.md`、`implement/SKILL.md` | 机器不强卡易误杀的 `反例:path:line` 语法，仅卡原位真改 + 绿灯日志；规范与 r2 Verify 清单明确单测补正反反例；无跨树 `prechange` 跑测残留 |
| **Phase 3** | **T7**：根目录 `us-traceability.md` + 规划左移 + 阶段 7 build 顺序与匿名浏览隔离 | `review-package/`、`implement`、`qa-test-planner`、`to-spec`、`qa-browser-helper.mjs`、`qa-workflow.md` | `collect r1` 核验 `us-traceability.md` 无遗漏 US 且路径存在；契约测试全绿；`qa-browser-helper.mjs` 匿名上下文辅助有单测覆盖 |
| **Phase 4** | **T8**：老坑回归单测 + 纯净版 ADR-0070 + 全模板同步 + 本特性阶段 6 实网验收 | `docs/adr/0070-*.md`、模板 `cmp`、演进报告、`.scratch/qa-workflow-v3-1/` 阶段 6 | 全量工具单测与 ESLint 全绿；`review-package/` 模板逐字节一致；完成 `.scratch/qa-workflow-v3-1/` 阶段 6 双轴独立审查（`.scratch/eval-dashboard-honesty/` 保留只读现场） |
