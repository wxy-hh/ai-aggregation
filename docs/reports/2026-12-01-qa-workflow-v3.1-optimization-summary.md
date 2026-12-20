# QA 工作流 v3.1 优化完整记录（人工审阅版）

> **生成日期**：2026-12-01  
> **特性目录**：`.scratch/qa-workflow-v3-1/`（标准车道，纯工具链与规范改造豁免阶段 5 浏览器验收）  
> **上游依据**：`docs/plans/2026-12-01-qa-workflow-v3.1-code-review-optimization.md`（基于 `.scratch/eval-dashboard-honesty/` 实战复盘）  
> **架构决策**：`docs/adr/0070-qa-workflow-v3-1-modular-guards-and-controlled-resume.md`（显式局部修订 `ADR-0040` / `ADR-0054`（正常结束未封存单次受控续传，明确排除 `INFRA_UNAVAILABLE`）与 `ADR-0065`（`v1` 五列清单兼容退役）；完整保留 `ADR-0065` 的 429 否决与 `ADR-0069` 的宿主中立条款）  
> **当前审查与提交状态**：`538/538` 工具单测全绿、ESLint 0 错误、`gate-acceptance-4` 为 `PASS`；**两轴均待独立审查**（`18:37:57` 封存的 `r1-verify` 仅覆盖修改前旧快照，因 `19:42:53` 及本轮交叉审查多处源码与契约修复已失效，当前代码在 `Code`/`Verify` 两轴均无最新独立审查覆盖；尚无 v3.1 耗时改善实测证据；已按用户指示跳过技能双轴子代理审查、由主会话亲自全面自查，未执行 `qa-check review`，工作区未自动 commit）

---

## 1. 概览与设计红线

### 1.1 问题背景（来自 `eval-dashboard-honesty` 实战复盘）

在上次真实需求中，阶段 4 编码加浏览器验收本身只耗时约 18–38 分钟，但阶段 6 `code-review` 拖到 5 个多小时。剥离“本机全局思考档位被锁在最高档”这一宿主因素后，工作流自身在工具链和机制上暴露出四类刚性缺陷：

1. **单体脚本与历史债务**：`tooling/scripts/review-package.mjs` 膨胀到 2,285 行且耦合了打包、快照、上下文、封存、分流骨架逻辑；代码与测试仍背负 `v1` 五列清单、`axis === 'spec'`、裸行首 `[C1]` 定义兼容包袱。
2. **单轴抢跑、漂移与无效重派**：缺乏 `requiredAxes` 全齐备门禁，单轴先返回后主代理提前 22 分钟抢跑改码踩脏工作树；子代理长耗时未封存早停时受限于“禁止一切续传”只能作废重派；`wallClockMs` 把前序作废耗时混入有效耗时。
3. **审查者无用功与上下文 Bug**：8 个子代理共花 108 次 Bash 逆向翻看 `tooling/scripts/` 源码只为规避 `seal` 格式失败；`extractUnitLeafSlice` 只切 `ranges[0]` 丢弃 47/51 条断言，且对 `r1` 新测试文件与 diff 重复贴代码；`buildSymbolIndex` 未传 `--untracked` 且在 `r2+` 仅改函数体时退化为空。
4. **结构化校验缺失与假修复穿透**：非阻断风格建议被编为 `C9/C11` 阻断号拖出额外轮次；`r2+` 缺少旧侧 unified diff Hunk 核验，允许 `V4` 这类“只改文件头注释、原位行号零改动”的假修复穿过复审；`us-traceability` 缺失、阶段 6 违规跑 `build`、匿名清理误清管理员会话等问题反复制造噪音。

### 1.2 必须坚守的架构红线

- **100% 宿主无关**：不修改/不探测 `~/.claude/settings.json` 或宿主思考档位、不建 `.claude/agents/`、不设 Claude 专有 `maxTurns`、不新增任何 Claude 私有 JSONL 转录解析、不修改 `docs/adr/0069-qa-workflow-v3-orthogonal-code-verify-review.md` 原文（仅在文档附带通用建议）。
- **单轨化、零循环、薄入口、零外部依赖**：核心脚本只允许 `node:*` 与仓内相对导入；`qa-check/` 与 `review-package/` 子模块均无环；入口文件控制在 180 行内。
- **全量同步安装模板**：所有脚本、子模块与 `code-review` 技能同步至 `.claude/skills/setup-qa-workflow/templates/` 并逐字节校验。
- **不新增自由文本语义正则或 Hooks**：封存校验与假修复防线只基于枚举、锚点和 git/diff 物理事实，不做脆弱关键词裁判。

### 1.3 `/grill-me` 拷问明确否决的设想（避免走回头路）

| 原设想 | 否决原因 | 最终替代方案 |
| --- | --- | --- |
| 脚本探测或强制切换宿主思考档位、建 `.claude/agents/`、设 P95 `maxTurns` | 绑定 Claude Code 专有字段且越权干预用户本机配置，破坏多宿主通用性 | 100% 宿主无关；仅在文档附带低/中思考档位实践建议 |
| 新增 `review-package wait --timeout 1800` 阻塞轮询命令 | 遇到子代理早停或配额耗尽会盲等 30 分钟，且与各宿主命令超时冲突 | 保留宿主原生并发等待 + 0ms 确定性 `check-ready` / `scaffold-report` 瞬时门禁 |
| `provenance.mjs` 新增 Claude 私有 JSONL 转录解析（续传正文比对、重复派发扫描） | 加重私有转录耦合，破坏对 Codex / Kimi / Antigravity 的对称性 | 通用 `record-dispatch` / `record-resume`（硬上限 1 次）+ `.source.json` 留痕 + 全宿主统一 `NOTE` |
| 跨树在 `_qa/prechange/files/` 跑出 `red-fix-*.log` + `反例:path:line` 硬语法门禁 | 局部切片目录缺 `node_modules`/`tsconfig` 必致假红，覆盖回工作区风险高，且易误杀浏览器与原地收紧断言 | `OPT-8` 旧侧 Hunk 原位真改卡控 + 测试内正/反双态反例规范引导与 `Verify` 复审清单把关 |
| 把人工编写的 `us-traceability.md` 放进 `_qa/` 或 `qa-plan.md` | 破坏 `_qa/` 纯机控禁手改铁律，或触发 `qa-plan.md` 冻结变更误报 | 放在特性根目录 `.scratch/<feature>/us-traceability.md`，仅在 `r1` 轻校验、`r2+` 免维护 |

---

## 2. 逐项优化明细（`ARCH-1` + `OPT-1` ~ `OPT-13` + `ADR-0070`）

### `ARCH-1`：`review-package/` 七模块拆解与单轨退役
- **改了什么问题**：`tooling/scripts/review-package.mjs` 单文件 2,285 行难以维护；v1 五列清单、`axis === 'spec'` 与裸行首 `[C1]` 定义兼容分支制造了大量分支复杂度和历史债务。
- **采用了什么方案**：
  - 将主体拆分为 7 个有向无环子模块（`core.mjs` ← `{snapshot, context-bundle, dispatch-bundle, delta-hunk, seal, triage-scaffold}.mjs`），主入口 `tooling/scripts/review-package.mjs` 退为 **125 行**薄 CLI 路由与公共符号兼容重导出。
  - 删除 `SPEC_REVIEW_CHECKLIST_VERSION = 1`、`axis === 'spec'` 分支与裸行首 `[C1]` 定义识别，全面单轨收敛为 v2 四列清单 + Markdown 标题主编号（`## [C1]` / `## C1`），同步升级 9 个存量测试文件夹具与 `.claude/skills/setup-qa-workflow/templates/review-package/`。
- **为什么这么改**：清零双轨历史债并防止后期修改在单个 2,000+ 行文件内互相缠绕；代价是旧格式测试夹具须一次性随同升级。
- **落盘文件与验证**：`tooling/scripts/review-package.mjs`、`tooling/scripts/review-package/*.mjs`、`tooling/scripts/qa-spec-review.mjs`、`tooling/scripts/qa-check/*.mjs`；回归断言 `[TC01-1]`、`TC01`、`v3-T07-1`。

### `OPT-1`：原生并发等待 + 瞬时全轴屏障（`check-ready` & `scaffold-report`）
- **改了什么问题**：缺少“全部必审轴均完成有效封存”的硬检查，导致一方先完成后主代理抢跑动码，踩脏工作树。
- **采用了什么方案**：
  - 新增 `assertRequiredAxesReady(feature, { expectedRound })` 与 CLI 命令 `review-package.mjs check-ready <feature> [--round r<n>]`；
  - 将相同硬门禁内置进 `scaffold-report`：只有当 `review-challenge.json` 的 `requiredAxes` 每一轴都存在且 `nonce`/`round`/`axis` 与当前 challenge 完全匹配的 `.source.json` 时才放行，缺任一轴立即抛出 `AXES_NOT_READY` 非零失败。
- **为什么这么改**：用瞬时确定性检查取代脆弱的轮询等待脚本，在 `scaffold-report` 入口形成硬拦截，并配合 `OPT-2` 事后 `SUPERSEDED` 兜底（非物理文件写锁）。
- **落盘文件与验证**：`tooling/scripts/review-package/seal.mjs`、`tooling/scripts/review-package/triage-scaffold.mjs`、`tooling/scripts/review-package.mjs`；回归断言 `[TC02-1]`。

### `OPT-2`：封存期工作区漂移检测（`liveDriftDetected` → `SUPERSEDED`）
- **改了什么问题**：即便工作区在审查途中已被修改，旧实现仍能封存出表面有效的 `.source.json` 并绕过门禁。
- **采用了什么方案**：
  - `seal` 时重新计算范围 `liveTree = computeTreeDigest(root, scope.scopes)` 并与快照 `challenge.treeDigest` 比对；若不一致则在 `.source.json` 與 `review-challenge.json` 写入 `liveDriftDetected: true` 并打印强告警；
  - `qa-check/provenance.mjs` 检查到 `liveDriftDetected === true` 时强制发出 `REVIEW_SUPERSEDED`（`BLOCKED`），`qa-check/review-triage.mjs` 将本轮暂停终态设为 `SUPERSEDED`。
- **为什么这么改**：双保险切断“审查期间改脏现场后强行收口”的隐患，同时仍允许子代理基于当轮不可变快照完成留证（不丢审计轨迹）。
- **落盘文件与验证**：`tooling/scripts/review-package/seal.mjs`、`tooling/scripts/qa-check/provenance.mjs`、`tooling/scripts/qa-check/review-triage.mjs`；回归断言 `[TC02-2]`。

### `OPT-3`：通用派发尝试记录（`record-dispatch`）与真实 `effectiveWallClockMs`
- **改了什么问题**：此前 `wallClockMs` 从 `collect` 时刻开始累计，子代理早停作废后重派会把前序失败耗时全算在有效审查时长上。
- **采用了什么方案**：
  - 新增 `review-package.mjs record-dispatch <feature> --axis <code|verify> [--round r<n>]`（无 Claude JSONL 依赖），在 `review-challenge.json` / `review-package.json` 记录 `axes.<axis>.attempts[]` 与 `lastDispatchedAt`，并将前序未终态尝试标为 `superseded`；
  - `seal` 与失败记录统一产出 `wallClockMs`（总跨度）与 `effectiveWallClockMs`（末次有效派发至封存耗时）。
- **为什么这么改**：100% 通用命令行记账即可把作废尝试耗时与单轮有效审查耗时拆分清楚，无需读取宿主私有日志文件。
- **落盘文件与验证**：`tooling/scripts/review-package/seal.mjs`、`tooling/scripts/qa-check/provenance.mjs`；回归断言 `[TC03-1]`。

### `OPT-4`：宿主无关标准派发包、预锚双轴独立骨架与 `seal --dry-run`
- **改了什么问题**：子代理因怕写错格式被退回而高频（108 次）逆向翻看 `tooling/scripts/` 源码；Prompt 靠主代理临场手写容易漏掉关键规则、混入跨轴信息或让纯文本模型违规读图。
- **采用了什么方案**：
  - `collect` 确定性生成 `_qa/review-dispatch/r<n>-{code,verify}.md`（顶置 `QA_REVIEW_BINDING` / `QA_REVIEW_NONCE`、锁死只读快照路径、内置判定准则表与禁翻工具/禁外网红线、按需读 `.claude/rules/` 的宿主无关指引、按轴过滤的移位高亮块、10 行 `seal` 速查卡）及固定续传模板 `r<n>-{code,verify}-resume.md`；
  - 确定性生成独立双轴骨架 `_qa/skeleton-{code,verify}.md`，其中 Verify 骨架直接输出标准四列表并复用 `reviewUnits[].anchor` 预锚真实行号、预填 `## 抽检范围` 与 `## 截图机器元数据参考`；
  - `seal` 新增 `--dry-run` 无副作用预检开关，毫秒级返回全套格式校验结果而不写 `.source.json`、不递增 `sealAttempts`。
- **为什么这么改**：给审查子代理确定性“防错护栏”和免费试跑口，显著压低逆向探索工具源码的无效轮次。
- **落盘文件与验证**：`tooling/scripts/review-package/dispatch-bundle.mjs`、`tooling/scripts/review-package/seal.mjs`、`.claude/skills/code-review/SKILL.md` & `references/qa-protocol.md`；回归断言 `[TC04-1]`、`[TC04-2]`。

### `OPT-5`：修复上下文包 2 处源码缺陷并去重（`assertion-slices` & `symbol-index`）
- **改了什么问题**：`extractUnitLeafSlice` 写死 `const first = ranges[0]` 丢弃同文件其余命中断言（实盘丢失 47/51），且对 `r1` 新测试文件与 `review-package.diff` 重复贴代码；`buildSymbolIndex` 调 `git grep` 未带 `--untracked` 致未跟踪测试命中归零，且 `r2+` 只改函数体时 `extractCandidateSymbolsFromDiff` 提取不到导出声明直接变空。
- **采用了什么方案**：
  - `extractUnitLeafSlice` 排序并合并全部命中用例断言区间（单切片 120 行、单文件 240 行上限）；当 `roundNum === 1` 且测试文件为 `newFiles` 时仅输出紧凑 `| 断言 | 源码锚点 |`（`path:start-end`）表，不重复内联已全量存在于 diff 中的正文；
  - `buildSymbolIndex` 启用 `git grep --untracked`、排除 `.claude/skills/setup-qa-workflow/templates/` 镜像、明确拆列「跨文件生产命中」与「同文件命中」；当 diff 未命中新 `export` 声明时，兜底扫描 `deltaChangedFiles` 内生产文件的导出符号，并在 `extractCandidateSymbolsFromDiff` 中优先收集 `export` 声明（防止内部 helper 挤占 30 符号额度）。
- **为什么这么改**：直接修复两个可验证的源码 Bug 并削减冗余上下文体积。
- **落盘文件与验证**：`tooling/scripts/review-package/context-bundle.mjs`；回归断言 `[TC05-1]`、`[TC05-2]`。

### `OPT-6`：受控单次 Resume 协议（`ADR-0070` 修订禁止续传条款）
- **改了什么问题**：子代理耗费数十分钟推理后仅因未写盘或写了原文未 `seal` 而早停时，一刀切禁止续传导致全部推理沉没作废。
- **采用了什么方案**：
  - 由 `ADR-0070` 仅局部修订 `ADR-0040` / `ADR-0054`（正常结束未封存单次受控续传，明确排除 `INFRA_UNAVAILABLE` / 429），改为：**仅当未完成有效 `seal`（无匹配 `nonce` 的 `.source.json`，同时涵盖未落盘与已写未封存）且当前宿主支持原会话续接时**，主代理须先运行 `review-package.mjs record-resume <feature> --axis <code|verify> --round r<n>`（在 `review-challenge.json` 写死硬上限 `1` 次，第 2 次抛 `RESUME_LIMIT_EXCEEDED`），然后**原样发送** `collect` 生成的固定只读收尾模板 `_qa/review-dispatch/r<n>-{code,verify}-resume.md`（严禁夹带主代理观点）；
  - `seal` 自动继承 `resumedAt` / `resumeCount` 写入 `.source.json`，`qa-check/provenance.mjs` 对全宿主统一输出 `[NOTE] 受控续传：...` 提示人工重点抽查。超限或不支持原会话续接的宿主保留已落盘内容并停在 `WAITING_INFRA`。
- **为什么这么改**：用通用硬上限与只读固定模板在多宿主上救回半成品审查成果，且零侵入 Claude 私有转录。代价是通用层不针对宿主转录做文本比对校验，由全宿主 `NOTE` 交人工终审兜底。
- **落盘文件与验证**：`tooling/scripts/review-package/seal.mjs`、`tooling/scripts/qa-check/provenance.mjs`、`docs/adr/0070-...md`、`.claude/skills/code-review/references/qa-protocol.md`；回归断言 `[TC03-2]`、`[ADR-0070]` 取代 `[HR-TC07-5]`。

### `OPT-7`：精准结构化枚举与定位锚点硬校验（零自由文本正则）
- **改了什么问题**：Review 子代理把非阻断命名/品味建议编为 `C9/C11` 占号触发无谓复审；早期曾考虑卡死 `不变量`/`反证方式` 却会误伤简单的死导出或 Spec 文案漏项。
- **采用了什么方案**：
  - 在 `qa-spec-review.mjs` 新增 `CODE_BLOCKING_CATEGORIES`（`Spec缺失 | 行为缺陷/竞态 | 安全/权限 | 明显冗余/死代码 | 规范/ADR红线`）、`VERIFY_BLOCKING_CATEGORIES`（`假绿/不可证伪 | 证据失真/跳过 | 缺失覆盖`）、`parsePrimaryLocationAnchor`（支持 `<path>:<line>` 含合理后置说明与 `<path>（缺失/新建）`，禁止裸行号与行号后无空白粘连非法字符）、`parseStructuredFindings`、`validateStructuredFindings`，接入 `validateReviewReportForSeal`；
  - 将 `FINDING_CATEGORY_INVALID` 与 `FINDING_LOCATION_INVALID` 纳入 `REVIEWER_EDITABLE_CODES`；不合法/选不出枚举的建议一律放进文末 `## 可选建议（不阻断）`（每轴最多 3 条一句话，不编号不入表）；`不变量` 聚焦 `行为缺陷/竞态`、`反证方式` 聚焦 `假绿/不可证伪`，简单死代码/缺失项不强制填写。
- **为什么这么改**：不写任何脆弱的自由文本风格正则，用极简可机检结构化边界精准挡住非阻断占号，同时保持简单阻断项零误杀。
- **落盘文件与验证**：`tooling/scripts/qa-spec-review.mjs`、`tooling/scripts/review-package/core.mjs`、`.claude/skills/code-review/references/{code,verify}-axis.md`；回归断言 `[TC06-1]`、`[TC06-2]`。

### `OPT-8`：旧侧 Unified Diff Hunk 级 `FIX_NOT_IN_DELTA` 与移位高亮透传
- **改了什么问题**：修复轮可能发生“改了文件头第 1 行注释却原位 L276 零改动”（`V4` 类假修复），再写 `静态：<理由>` 或跑其它文件测试敷衍过关；或跨文件抽函数重构后原位确实没改但未告知复审员。
- **采用了什么方案**：
  - 新增 `tooling/scripts/review-package/delta-hunk.mjs`，在 `collect --round r2+` 解析相邻快照 `delta.diff`（包含仓库代码和特性 `scripts/` 过程脚本，逐行跟踪 `-`/`+` 精确行号并排除 `-U8` 纯上下文行）；
  - 对上轮待复核的 `本次修` 条目，核验原锚点在旧文件侧（`-oldStart,oldCount`）`±20` 行窗口内存在真实改动 hunk（`静态：<理由>` 不能绕过源码/测试类的 delta 核验；`<path>（缺失/新建）` 检查目标文件存在改动或新增 hunk），未命中立即拦截 `FIX_NOT_IN_DELTA`；
  - 跨文件重构允许在分流表证据列写 `` 移位：`<新path:line>`（原因） `` + 配套证据（经 `stripRelocationPrefix` 剥离后仍核验日志或静态理由），经核实新锚点在 `delta.diff` 改动行内后放行，并在下轮 `review-dispatch` 生成 `## ⚠️ 锚点移位重点核对` 及在 `qa-check review` 输出 `[移位核对]` NOTE 提示。
- **为什么这么改**：锚定 **旧侧**行号天生免疫同文件前序增删行导致的新侧行号顺延，精确拦截原位完全没改的假修复（同时诚实注明不宣称替代 V7 类“改得够不够彻底”的语义复审）。
- **落盘文件与验证**：`tooling/scripts/review-package/delta-hunk.mjs`、`tooling/scripts/review-package/snapshot.mjs`、`tooling/scripts/review-package/core.mjs`、`tooling/scripts/qa-check/review-triage.mjs`；回归断言 `[TC07-1]`、`[TC07-2]`。

### `OPT-9`：`r2+` 增量收敛规则与 `Verify` 正交再收紧
- **改了什么问题**：`r2+` 复审容易演变成无止境范围扩张（把 `r1` 可选建议或未改动存量问题升格开新号），且双轴边界在 `r2` 仍偶发越界重报。
- **采用了什么方案**：在派发包、`qa-protocol.md`、`code-axis.md` 与 `verify-axis.md` 明文写死：`r2+` 仅允许针对 **(a) 上轮待复核项** 与 **(b) 本轮 delta 直接引入的新回归 / 安全漏洞 / 假绿断言** 开具新号，或允许对上轮漏检的真实阻断缺陷起新号并标明「来源：r1 漏检」（统一进 `WAITING_HUMAN` 由人裁决）；严禁将 `r1` 可选建议或非阻断品味建议升格编号。Verify 不对生产实现或 Spec 文案单独开业务编号，只针对“测试断言为何未能证伪或为何假绿”报 `V<n>`。
- **为什么这么改**：以最低认知成本遏制复审轮次发散与跨轴重复编号，同时不掩盖真实的 `r1` 漏检阻断问题。
- **落盘文件与验证**：`tooling/scripts/review-package/dispatch-bundle.mjs`、`.claude/skills/code-review/references/{code-axis,verify-axis,qa-protocol}.md`。

### `OPT-10` ~ `OPT-13`：左移规划与执行工程纪律
- **`OPT-10`（正/反双态反例 + 禁无断言盲改）**：彻底放弃在残缺 `_qa/prechange/` 跑 `red-fix` 及易误杀的 `反例:path:line` 语法锁；在 `implement`、`qa-test-planner`、`verify-axis` 中明确：单测/集成测假绿与负向断言须在测试内补齐可控正/反双态反例用例自证，严禁使用无断言 `python3 str.replace` 等批量替换脚本。
- **`OPT-11`（根目录 `us-traceability.md` 与 `r1` 轻校验）**：`to-spec` 默认要求 `1. **US-1**：...` 显式编号，涉及 UI 类须标明桌面端/移动端适用视口（旧纯数字列表仍 `[INFO]` 兼容）；实现者在 `collect r1` 前于特性根目录 `.scratch/<feature>/us-traceability.md` 编写精简 3 列 US 实现映射表；`collect r1` 校验声明的 US 全部覆盖且映射路径真实存在，不锁行号、`r2+` 免维护，且随 snapshots 归档供 `Code` 轴核对。
- **`OPT-12`（CLI 与术语事实前置核对）**：在 `to-spec` 与 `qa-test-planner` 落地规定——规划或 `baseline-*` 前，Spec 引用的 CLI 命令与开关必须以无副作用方式（`--help` / `--dry-run`）实跑确认支持，DB 列名与 `GLOSSARY.md` 同名术语须先 grep 对账。
- **`OPT-13`（阶段 5 期间禁并发构建、浏览器匿名隔离、统计解析）**：
  - 将 `build` 禁令收窄为仅禁**阶段 5 浏览器验收进行期间**并发执行 `build` 破坏 `.next`（打包敏感改动允许在阶段 4 收尾进阶段 5 前预跑 1 次并随后重启探活；阶段 7 终态保留交付 `build`）；
  - `qa-browser-helper.mjs` 新增并导出 `withAnonymousContext(browser, fn, contextOptions)`（**仅适用 Playwright**，`try/finally` 自动创建并关闭无 `storageState` 的无痕上下文）；使用 `ego-browser` 时严禁在管理员 TaskSpace 内清存储，未登录/纯重定向链路优先下沉 `api` 接缝或单写 Playwright 过程脚本；
  - `qa-check/acceptance.mjs` 新增 `summarizeLogTestCounts(logBody)`（兼容 ANSI 控制符与 Node/Vitest 输出），自动从有效证据与交付日志解析真实 `pass/fail` 统计写入 `NOTE`，并对交付表手写括号数字提示纠偏。
- **落盘文件与验证**：`tooling/scripts/review-package/context-bundle.mjs`、`tooling/scripts/qa-browser-helper.mjs`、`tooling/scripts/qa-check/acceptance.mjs`、`.claude/skills/{implement,qa-test-planner,to-spec}/SKILL.md`、`docs/agents/qa-workflow.md`；回归断言 `[TC08-1]`、`[TC08-2]`。

### 文档、`ADR-0070` 与模板一致性收敛
- 新增 `docs/adr/0070-qa-workflow-v3-1-modular-guards-and-controlled-resume.md`，严格界定范围，完整保留 `ADR-0069` 原貌；
- 同步更新 `docs/agents/qa-workflow.md`、`docs/agents/qa-workflow-guide.md`（含第十二章《宿主思考档位配置建议》）、`tooling/scripts/README.md`、`docs/reports/qa-workflow-evolution-report.md`、`setup-qa-workflow/SKILL.md` 与 `templates/*`（零本仓业务私货）；
- 在 `qa-workflow-contract.test.mjs` 新增 `[TC09-1]`（全部运行时脚本、7 个 `review-package/` 子模块、`code-review` 4 文件逐字节同步且清单零遗漏）与 `[TC09-2]`（ADR-0070 与 ADR-0069 边界），并将 `[HR-TC07-5]` 演进为 `[ADR-0070] 取代 HR-TC07-5` 契约断言。

---

## 3. 主会话亲自全面审查并修复的 12 处隐藏 Bug 与遗漏

在切片 1–4 实施及后续全量审查阶段，对照优化计划与源码共发现并亲自修复了 **12 处细节遗漏与隐藏缺陷**（时间线：`#1–#7` 与 `#11–#12` 修复于首轮 `collect` 前或测试收尾阶段，`#8–#10` 修复于 `18:37:57` `r1-verify` 封存之后、`19:42:53` 使旧 `r1-verify` 失效）：

1. **真实 Bug — `r3` 复审回应轨迹丢失（`core.mjs`）**：单轨化将 `parseFindingDefinitions` 收敛为只认 `##` 标题后，`scanHistoricalFindingIds` 忘记同步调用 `parseFindingResponses`，导致 `r2` 列表回应 `- [C1] 已修：...` 未进入 `record.occurrences`。已修并严守不借回应行新建编号或递增 `nextIds`。
2. **真实 Bug — 中文标点前 `\b` 失效（`snapshot.mjs:739`）**：`settledBefore` 原正则 `/(?:^|\s|\])(?:已修|改档成立)\b/` 在遇到 `- [C1] 已修：...` 时因为汉字与中文冒号之间没有 ASCII 词边界 `\b` 而恒判假。已改为显式结束/中英文标点前瞻 `(?=$|[\s：:，,。.;；）)）])`。
3. **真实 Bug — `r3+` 未过滤历史已结案条目的 Hunk 校验（`delta-hunk.mjs` + `snapshot.mjs`）**：已接入 `pendingIds` 过滤，避免在人工追加 `r3` 轮次时对 `r2` 已核实 `已修` 的条目误报 `FIX_NOT_IN_DELTA`，同时移除了未使用的导入与 `categoriesChecked` 字段。
4. **真实 Bug — `evidenceReferences` / `evidenceLocation` 返回类型误用（`acceptance.mjs`）**：已修正为解构 `.paths` 与判空 `!loc`，并增强 `summarizeLogTestCounts` 去除 ANSI 颜色控制符后再匹配计数。
5. **契约与范围漏登记（`scope.json` + 11 条历史契约对齐）**：将遗漏的 `tooling/scripts/qa-check.mjs` 纳入特性白名单；补齐重构时精简掉的历史契约关键短语，确保全部工作流契约测试绿灯。
6. **`check-ready --round` 参数未透传（`review-package.mjs` & `seal.mjs`）**：补齐 `--round` 解析与跟 `challenge.round` 的一致性阻断校验。
7. **派发包与 Verify 骨架缺项（`dispatch-bundle.mjs`）**：补齐标准 `QA_REVIEW_BINDING` / `QA_REVIEW_NONCE`、`## 判定准则与红线`、按轴过滤移位提示，以及 Verify 骨架复用真实 `unit.anchor` 与附带 `## 截图机器元数据参考`。
8. **`symbol-index` 镜像污染与导出优先（`context-bundle.mjs`）**：排除 `.claude/skills/setup-qa-workflow/templates/` 防止同一符号被模板双倍计入跨文件命中；区分「跨文件」与「同文件」生产命中；优先收集 `export` 符号防被私有 helper 挤占额度。
9. **数字列表 `User Stories` 追溯覆盖（`context-bundle.mjs`）**：当特性根存在 `us-traceability.md` 且 Spec 使用 `1. ...` 数字列表时同步核验全部编号覆盖（保持无文件时兼容存量夹具）。
10. **`parsePrimaryLocationAnchor` 尾随非法粘连字符 & JSDoc 错位（`qa-spec-review.mjs`）**：将 `lineMatch` 尾随收紧为仅容错空白或括号附加说明（拦截 `:12abc` 粘连非法后缀），并把错位的 `validateReviewReportForSeal` JSDoc 归位。
11. **正本与模板漏写目录/建议/去手写数声明（`qa-workflow.md` Live + Template）**：补全 `us-traceability.md`、`_qa/review-dispatch/`、`skeleton-{code,verify}.md`、低/中思考档位实践建议及阶段 7 不手写括号测试数声明。
12. **测试子进程 `NODE_TEST_CONTEXT` 递归跳过（`qa-v3-1-leftshift-and-browser.test.mjs`）**：在测试内 `runCli` 中清除继承的 `NODE_TEST_CONTEXT`，让嵌套 `node --test` 真实执行并产出 `pass/fail` 统计供 `acceptance.mjs` 端到端断言验证。

---

## 3.5 Opus 交叉审查闭环修复与契约对齐明细

在采纳 Opus 交叉审查建议并锁定用户决策（`1A–6A`）后，本轮继续补齐并验证了以下核心防线、上下游衔接与文档契约修复：

1. **3 处工具防线漏洞闭环**：
   - **`knownIds` 精准区分复审标题与新发现（`qa-spec-review.mjs` + `delta-hunk.mjs`）**：`parseStructuredFindings` 与 `validateStructuredFindings` 支持传入历史编号集合 `knownIds`，传入时按编号集合而非标题状态词排除复审回应，彻底封堵 `## C8 修错（...）` 通过标题关键词伪装复审绕过结构化字段校验与锚点提取的漏洞。
   - **缺失历史锚点的 `本次修` 强制阻断 `FIX_NOT_IN_DELTA`（`delta-hunk.mjs`）**：`validateFixesInDelta` 在 `pendingIds` 命中历史锚点缺失的 `本次修` 条目时不再静默 `continue`，强制抛出 `FIX_NOT_IN_DELTA`（除非在证据列写明合法 `移位：\`<新path:line>\`（原因）` 且命中相邻快照 `delta.diff`）。
   - **`seal --nonce` 强制必填与按轴首审守卫（`seal.mjs` + `core.mjs` + `dispatch-bundle.mjs` + `snapshot.mjs` + `review-triage.mjs`）**：`seal` 强制校验 `--nonce` 非空且与 `challenge.nonce` 严格一致（缺省或失配一律报 `PACKAGE_INVALID`），同步补全 9 个存量测试；新增 `scanCompletedInitialAxes`，在 `r2+` 对从未完成有效首审封存的轴强制写入 `initialReviewAxes`、切回全量基线 diff 并豁免 `r2+` 收敛限制，若未按全量首审派发则阻断 `INITIAL_REVIEW_MISSING`。
2. **2 处上下游衔接修复**：
   - **唯一 Spec 事实源收敛（`docs/agents/issue-tracker.md` + `to-spec` + `qa-workflow.md`）**：明确 `.scratch/<feature-slug>/spec.md` 为开发与交付全程唯一事实源，取消 `docs/agents/features/` 第二份活副本并清理历史误写的 `docs/features/` 路径条款。
   - **派发包与简报补齐 Spec 与契约入口（`dispatch-bundle.mjs` + `snapshot.mjs` + `qa-protocol.md`）**：`buildReviewBrief` 与 `buildAxisDispatchDoc` 新增 `collectSpecContextRefs` 自动植入只读快照 `spec.md` 路径，以及仓库内真实存在的 `GLOSSARY.md` 和 `docs/adr/*.md` 引用路径。
3. **3 处 ADR/文档纠偏与技能契约对齐**：
   - **ADR 与文档精准修订**：修正 `ADR-0070` 显式修订对象为 `ADR-0040` / `ADR-0054`（续传，排除 `INFRA_UNAVAILABLE`）与 `ADR-0065`（v1 兼容退役），补足 `r3+` 跨轮锚点边界与 `check-ready` 非物理写锁限制；全仓清理 `Coverage: 1` 兼容残留；演进报告校准 `#42`（`cef4e13`）并补录 `eval-dashboard-honesty`（`76f6274`）阶段 6 约 5h17m 实测数据及 `#43` 说明。
   - **技能就地契约对齐**：保留 `to-spec` / `to-tickets` 上游骨架并就地消除冲突原文（移除 `/setup-matt-pocock-skills` 与 `<issue-template>`，确立 `1. **US-1**：...` 与 UI 视口要求、允许保留机检路径并核查先例、新增可选 `## 规格变更`、`to-tickets` 必填 `**Covers:**` 与用户可见验收口径、`implement-spec` 派发补附交集 TC），同步更新 `setup-qa-workflow/templates/skill-customizations.md`，并在 `qa-workflow-guide.md` 第十二章增补 `CLAUDE_CODE_EFFORT_LEVEL` 环境变量优先级提醒。

---

## 4. 改动文件全景索引

### 4.1 核心工具脚本与模块（已全量逐字节同步至安装模板）
- 入口路由与共享校验：`tooling/scripts/review-package.mjs`（125 行）、`tooling/scripts/qa-spec-review.mjs`、`tooling/scripts/qa-browser-helper.mjs`、`tooling/scripts/qa-check.mjs`（154 行）
- `tooling/scripts/review-package/` 7 个无环子模块：`core.mjs`、`snapshot.mjs`、`context-bundle.mjs`、`dispatch-bundle.mjs`、`delta-hunk.mjs`、`seal.mjs`、`triage-scaffold.mjs`
- `tooling/scripts/qa-check/` 受影响子模块：`plan.mjs`、`provenance.mjs`、`review-triage.mjs`、`spec-coverage.mjs`、`acceptance.mjs`

### 4.2 技能、规则文档、ADR 与报告
- 技能目录（`.claude/skills/`）：`code-review/SKILL.md`（31 行）& `references/{code-axis,verify-axis,qa-protocol}.md`、`implement/SKILL.md`、`implement-spec/SKILL.md`、`qa-test-planner/SKILL.md`、`to-spec/SKILL.md`、`to-tickets/SKILL.md`、`setup-qa-workflow/SKILL.md`
- 同步模板目录（`.claude/skills/setup-qa-workflow/templates/`）：核心脚本、`qa-check/`、`review-package/` 7 子模块、`code-review/` 4 文件、`qa-workflow.md`、`skill-customizations.md`
- ADR 与文档：`docs/adr/0070-qa-workflow-v3-1-modular-guards-and-controlled-resume.md`、`docs/agents/issue-tracker.md`、`docs/agents/qa-workflow.md`、`docs/agents/qa-workflow-guide.md`、`docs/reports/qa-workflow-evolution-report.md`、`docs/reports/2026-12-01-qa-workflow-v3.1-optimization-summary.md`（本报告）、`tooling/scripts/README.md`

### 4.3 新增与升级的测试套件
- 新建 3 个 v3.1 专项回归套件：`tooling/scripts/__tests__/qa-v3-1-guards-and-resume.test.mjs`（含 `[TC02-3]`/`[TC02-4]`/`[TC04-3]`）、`qa-v3-1-structured-and-hunk.test.mjs`（含 `[TC06-3]`/`[TC07-3]`）、`qa-v3-1-leftshift-and-browser.test.mjs`
- 扩充与单轨升级 10 个套件：`qa-v3-context-bundle.test.mjs`（新增 `TC05-1`/`TC05-2`）、`qa-workflow-contract.test.mjs`（新增 `TC09-1`/`TC09-2`/`TC09-3` 与 `[ADR-0070]` 取代 `[HR-TC07-5]`）、`review-package.test.mjs`（新增 `[TC01-1]`）、`qa-spec-review.test.mjs`、`qa-check-schema4.test.mjs`、`qa-check-host-scan.test.mjs`、`qa-review-unit-inheritance.test.mjs`、`qa-v2-2-opt14.test.mjs`、`qa-v2-2-regressions.test.mjs`、`qa-v3-code-verify-protocol.test.mjs`

---

## 5. 实测验证证据与待办状态

- **Node 原生全套单测**：`node --test 'tooling/scripts/__tests__/*.test.mjs'` → **`538/538` PASS（`fail: 0`, `skipped: 0`）**（`.scratch/qa-workflow-v3-1/evidence/delivery-tests-3.log`）
- **ESLint 检查**：`pnpm exec eslint tooling/scripts` → **0 错误**（`.scratch/qa-workflow-v3-1/evidence/delivery-lint-3.log`）
- **验收与预检门禁**：`qa-preflight` 0 ERROR，`node tooling/scripts/qa-check.mjs acceptance .scratch/qa-workflow-v3-1` → **`结果: PASS`**，并真实输出 `[NOTE] 测试日志统计：evidence/delivery-tests-3.log（pass 538 / fail 0）`（`.scratch/qa-workflow-v3-1/evidence/gate-acceptance-4.log`）
- **文件行数约束**：`CLAUDE.md` = 61 行（≤65）、`code-review/SKILL.md` = 31 行（≤60）、`qa-check.mjs` = 154 行（≤180）、`review-package.mjs` = 125 行（≤180）
- **阶段 6 独立审查真实状态**：
  - **两轴均待独立审查**：早先 `18:37:57` 封存的 `r1-verify`（`.scratch/qa-workflow-v3-1/review/r1-verify.md` 与 `.source.json`）仅覆盖修改前旧快照，因 `19:42:53` 及本轮交叉审查多处源码与契约修改均已失效，目前最新工作区在 `Code` 与 `Verify` 两轴均无最新独立审查覆盖；尚无 v3.1 耗时改善实测证据。
  - **交付模式**：已按用户指示跳过技能双轴子代理审查、由主会话亲自逐项全面自查；未运行 `qa-check review`，工作区未自动 commit。如需补跑完整双轴机器闭环，可在当前分支重新 `collect` 触发 `code-review` 并执行 `qa-check review`；干净会话 `/implement` Dogfood 发布验收按惯例在合入后执行。
