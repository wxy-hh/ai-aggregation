# 0070. QA 工作流 v3.1：模块化护栏、精准结构化校验、旧侧 Hunk 防线与受控单次续传（显式修订 ADR-0040 / ADR-0054 禁止续传与 ADR-0065 v1 兼容条款；完整保留 ADR-0065 429 否决与 ADR-0069 宿主中立）

* **状态**：已采纳（待发布验收：工具回归与脚本单测完成后，真实耗时与检出收益须在合入后以同宿主同档位真实业务干净会话 Dogfood 实证，当前两轴均待独立审查）
* **日期**：2026-12-01
* **范围**：`tooling/scripts/review-package.mjs`、`tooling/scripts/review-package/*.mjs`、`tooling/scripts/qa-spec-review.mjs`、`tooling/scripts/qa-check/{provenance,review-triage,plan,acceptance}.mjs`、`tooling/scripts/qa-browser-helper.mjs`、`tooling/scripts/__tests__/*`、`.claude/skills/{code-review,implement,implement-spec,qa-test-planner,to-spec,to-tickets,setup-qa-workflow}/*`、`docs/agents/{qa-workflow,qa-workflow-guide,issue-tracker}.md`、`docs/reports/qa-workflow-evolution-report.md`、`tooling/scripts/README.md`
* **显式修订**：仅局部修订 **ADR-0040**（「明确不做：恢复或重派审查者重写结论」）与 **ADR-0054**（无需 `resume` 追问）中针对**正常结束但尚未完成有效 `seal` 封存**的续传限制，改为允许在未生成匹配 `nonce` `.source.json`（涵盖未落盘与已写原文未 `seal`）且当前宿主支持原会话续接时，强制先调用 `record-resume`（单轴每轮硬上限 1 次）再原样发送固定只读收尾模板 `_qa/review-dispatch/r<n>-{code,verify}-resume.md`（明确排除 **`INFRA_UNAVAILABLE`**：429 / 配额耗尽 / 服务不可用 / 用户取消一律立即停在 `WAITING_INFRA`，完整保留 **ADR-0065** 对 429 自动续传的否决）；同时修订 **ADR-0065** 中 `v1` 五列清单向后兼容条款，全面单轨收敛至 `QA Review Coverage: 2`。**完整保留 ADR-0069 的宿主中立与不强改宿主思考档位条款原样不动**。

## 背景与实证依据

在 `.scratch/eval-dashboard-honesty/` 标准车道实测与 v3（ADR-0069）演进复盘中，阶段 6 独立审查暴露出与思考档位正交的机械机制与左移短板：

1. **单体脚本与历史兼容债**：2,285 行的 `tooling/scripts/review-package.mjs` 耦合了基线初始化、Diff 组装、不可变快照、两件套上下文、封存凭据与分流骨架；同时脚本中仍残留 v1 五列清单、`axis === 'spec'` 与裸行首 `[C1]` 定义兼容分支。
2. **单轴先行返回抢跑改码与长耗时早停僵死**：缺乏 `requiredAxes` 全轴瞬时屏障与封存期 live 漂移检测，导致单轴返回后主代理动码踩脏工作树；另一方面，完全禁止原会话续接使耗时较长、仅差最终写入/封存的子代理成果被迫作废；若新增阻塞轮询 `wait` 或扫描 Claude 私有 JSONL 转录，又会陷入多宿主不兼容与私有格式耦合。
3. **两件套上下文漏洞与格式试错成本**：`extractUnitLeafSlice` 仅切第一个测试区间（`const first = ranges[0]`）并在 `r1` 新测试文件重复贴出已在 diff 中的源码；`buildSymbolIndex` 未传 `--untracked` 且在 `r2` `deltaDiffText` 仅改函数体时退化为空；缺少 `seal --dry-run` 与标准化派发包导致子代理多次逆向翻阅 `tooling/scripts/` 源码。
4. **结构化拦截缺口与伪修复穿透**：阻断发现缺少合法 `阻断类别` 枚举与精准 `定位` 校验，导致非阻断风格建议占位占号；`r2+` 缺乏相邻快照旧侧 unified diff Hunk 检查，允许只改文件头注释而原位行号零改动的假修复穿过复审；同时跨树 `_qa/prechange/files/` 运行局部切片易因缺依赖制造假红且无法覆盖新建模块与视口用例。

## 决策

1. **`ARCH-1` `review-package/` 七子模块拆解与单轨清理**：
   - 将 `tooling/scripts/review-package.mjs` 重构为薄 CLI 入口与公共符号重导出（`<= 180` 行），内部拆分为零循环依赖的 7 个职责子模块：`core.mjs` ← `{snapshot, context-bundle, dispatch-bundle, delta-hunk, seal, triage-scaffold}.mjs`；
   - 彻底清理 `SPEC_REVIEW_CHECKLIST_VERSION = 1` 五列清单、`axis === 'spec'` 与裸行首 `[C1]` 定义兼容分支，统一为 v2 四列清单与 Markdown 标题主编号（`## [C1]` / `## C1`），同步升级全仓测试夹具与 `setup-qa-workflow` 模板。

2. **100% 宿主无关防抢跑、通用耗时观测与受控单次 Resume（`OPT-1` / `OPT-2` / `OPT-3` / `OPT-6`）**：
   - **不新增阻塞轮询 `wait`，不探测或强改宿主思考档位，不建 `.claude/agents/`，不新增任何 Claude 私有 JSONL 转录解析**；并行等待完全交还宿主原生子代理完成机制；
   - 新增瞬时门禁 `review-package.mjs check-ready`，并在 `scaffold-report` 内置相同硬屏障 `assertRequiredAxesReady`：仅当 `review-challenge.json` 中 `requiredAxes` 全部轴存在且 `nonce`/`round`/`axis` 完全匹配的 `.source.json` 时放行，否则 `AXES_NOT_READY` 非零拒封；
   - `seal` 时重算范围内 live `treeDigest` 并与快照 `challenge.treeDigest` 比对，不一致则写入 `liveDriftDetected: true` 并发强告警，`qa-check review` 据此判定 `REVIEW_SUPERSEDED`（`BLOCKED` + `暂停终态: SUPERSEDED`）；
   - 新增 `record-dispatch` 记录 `axes.<axis>.attempts[]` 与 `lastDispatchedAt`，在 `.source.json` 分列总跨度 `wallClockMs` 与末次有效派发至封存耗时 `effectiveWallClockMs`；
   - **显式修订 ADR-0040 / ADR-0054 禁止续传条款（保留 ADR-0065 429 否决）**：仅针对正常结束但未完成有效封存（无匹配 `nonce` 的 `.source.json`，涵盖未落盘与已写原文未 `seal`）且当前宿主支持原会话续接时，须先运行 `record-resume`（硬上限 1 次，超限抛 `RESUME_LIMIT_EXCEEDED`），再原样发送固定模板 `_qa/review-dispatch/r<n>-{code,verify}-resume.md`（禁止夹带主代理观点或增补上下文）；明确排除 `INFRA_UNAVAILABLE`（429/配额/服务不可用/取消一律停在 `WAITING_INFRA`）；`seal` 强制必填 `--nonce` 校验匹配并继承 `resumedAt`/`resumeCount` 至 `.source.json`，`qa-check review` 全宿主统一输出 `[NOTE] 受控续传：...`。按轴判定是否已完成有效首审（`scanCompletedInitialAxes`）：任一轴此前从未完成有效封存时，后续轮次强制纳入 `requiredAxes` 与 `initialReviewAxes` 并提供全量基线首审派发包，`qa-check` 对漏首审轴按 `INITIAL_REVIEW_MISSING` 阻断。

3. **标准化派发包、双轴骨架、`--dry-run` 与两件套修复（`OPT-4` / `OPT-5`）**：
   - `collect` 确定性生成 `_qa/review-dispatch/r<n>-{code,verify}.md`（内置只读快照 `spec.md` 唯一事实源入口及真实存在的引用 ADR 与 `GLOSSARY.md`）、固定续传模板 `r<n>-{code,verify}-resume.md` 与独立骨架 `_qa/skeleton-{code,verify}.md`（锁死快照只读路径、禁翻 `tooling/scripts/`、宿主无关按需读 `.claude/rules/`、10 行 `seal` 速查卡与按轴收敛规则）；新增毫秒级 `seal --dry-run` 预检，不写入 `.source.json` 也不计入 `sealAttempts`；
   - 修复 `extractUnitLeafSlice`（合并排序所有命中断言区间提取全部切片，单段 120 行、单文件 240 行上限）并在 `r1` 新建测试文件上仅输出紧凑 `TC → path:start-end` 锚点表不重复贴 diff；修复 `buildSymbolIndex` 启用 `git grep --untracked` 并在 `deltaChangedFiles` 仅改函数体时兜底扫描生产文件导出符号。

4. **精准结构化字段、旧侧 Hunk 防假修复与移位透传（`OPT-7` / `OPT-8` / `OPT-9`）**：
   - `validateStructuredFindings` 基于历史已登记编号集合 `knownIds` 区分新发现与复审回应（不依赖标题是否含「修错/未修」等字眼），仅基于结构化枚举校验 `阻断类别`（Code 轴 5 项：`Spec缺失 | 行为缺陷/竞态 | 安全/权限 | 明显冗余/死代码 | 规范/ADR红线`；Verify 轴 3 项：`假绿/不可证伪 | 证据失真/跳过 | 缺失覆盖`）与 `定位`（支持 `<path>:<line>` 与 `<path>（缺失/新建）`，禁裸行号），**零自由文本关键词正则**，不对简单死代码或文案漏项强卡 `不变量`/`反证方式`；非阻断建议一律进文末 `## 可选建议（不阻断）`；
   - `collect --round r2+` 由 `delta-hunk.mjs` 逐行解析相邻快照 unified diff（兼顾仓库代码与特性 `scripts/` 过程脚本，排除 `-U8` 未改上下文行），核验上轮「本次修」原定位旧侧行号 `±20` 窗口内存在真实改动 hunk（`静态：<理由>` 不豁免源码/测试 delta 核验；缺历史定位锚点且无合法 `移位：` 同样直接阻断），失败阻断 `FIX_NOT_IN_DELTA`；跨文件重构允许在证据列声明 `移位：<新path:line>（原因）`（先经 `stripRelocationPrefix` 剥离再核验配套日志/静态理由），通过新锚点 `±20` 校验后在 `review-dispatch` 与 `qa-check review` 强制高亮透传 `[移位核对]`；
   - `r2+` 收敛规则明文规定：严禁将 `r1` 可选建议或非阻断品味升格编号；允许对上轮待复核项、本轮 delta 直接引入的新回归/安全漏洞/假绿断言，以及上轮漏检的真实阻断缺陷起新号（后者标明 `来源：r1 漏检`，统一进 `WAITING_HUMAN` 由人裁决）；Verify 不对生产实现或 Spec 文案单独开业务编号。

5. **左移规划与执行工程纪律（`OPT-10` / `OPT-11` / `OPT-12` / `OPT-13`）**：
   - 取消跨树 `_qa/prechange/files/` 运行 `red-fix`，也不引入易误杀浏览器/原地断言的 `反例:path:line` 硬语法门禁；改为在规范与 Verify 清单指导单测补齐正/反双态反例用例；
   - 确立 `.scratch/<feature>/spec.md` 为开发与交付全程唯一事实源（不再维护 `docs/agents/features/` 第二份活副本），并在 `to-spec` 默认以 `1. **US-1**：...` 显式编号（UI 类须标明适用视口）；`collect r1` 轻校验特性根目录 `.scratch/<feature>/us-traceability.md`（显式 `US-n` 强制，并兼容存量数字列表 `[INFO]` 提示；核验全 US 覆盖与映射路径真实存在，不锁死行号且 `r2+` 免维护）；
   - 仅禁 `ego-browser`/Playwright 浏览器验收进行期间并发执行 `build` 破坏 `.next`（打包敏感改动允许在阶段 4 收尾、进入阶段 5 前预跑 1 次并随后重启探活，阶段 7 终态保留交付 `build`）；严禁无断言批量替换；`qa-browser-helper.mjs` 新增 `withAnonymousContext()`（Playwright 专用；`ego-browser` 严禁在管理员 TaskSpace 清存储，纯重定向走 `api` 接缝或单写 Playwright 脚本）；`to-spec` / `qa-test-planner` 落地 CLI 无副作用实跑与 `GLOSSARY.md`/DB 列名对账，`to-tickets` 必填 `Covers` 且验收标准只写用户可见结果，`implement-spec` 派发附交集 `TC`。

## 已评估代价与限制

1. **老版本双轨兼容终止**：v1 清单与裸方括号定义的日落意味着极其陈旧的测试夹具与缺 `--nonce` 调用须同步升级，换取脚本复杂度大幅下降与防线零绕过。
2. **受控续传与抢跑屏障的客观边界**：`check-ready` / `scaffold-report` 属于门禁入口阻断 + 事后 `SUPERSEDED` 兜底（非操作系统文件写锁）；受控续传严格遵守 100% 宿主无关红线，通用层仅靠固定只读 `r<n>-{code,verify}-resume.md` 模板、`resumeCount <= 1` 硬上限及 `.source.json` 继承留痕配合全宿主 `NOTE` 交人工终审兜底。
3. **`FIX_NOT_IN_DELTA` 与 `r3+` 行号坐标边界**：`±20` 行旧侧窗口检查在默认 `r1→r2` 自动轮次天然免疫前序插行顺延，但极少数人工授权 `--allow-manual-round` 进入 `r3+` 且同文件前轮增删超 20 行时，锚点仍锚定历史首次定义轮次坐标（暂不引入跨轮 diff 链式投影），此时通过现有 `移位：<新path:line>（原因）` 声明即可；该检查仍不可替代 V7 类语义彻底性复审。
