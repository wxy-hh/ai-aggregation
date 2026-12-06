# 0069. QA 工作流 v3：正交 `Code` / `Verify` 双轴审查、结构化分流与 `requiredAxes` 增量路由（取代 ADR-0035 / 0040 / 0054 / 0065 / 0066 部分条款）

* **状态**：已采纳（待发布验收：工具回归、变异盲测与快照回放完成后，真实耗时与首轮检出率收益仍须在交付后经干净会话 Dogfood 实证后补录）
* **日期**：2026-11-30
* **范围**：`tooling/scripts/{qa-spec-review,review-package,qa-preflight,qa-check}.mjs`、`tooling/scripts/qa-check/{plan,spec-coverage,provenance,review-triage}.mjs`、`tooling/scripts/__tests__/*`、`.claude/skills/code-review/*`、`.claude/skills/setup-qa-workflow/templates/*` 及工作流指南文档
* **取代**：正式取代 ADR-0035、ADR-0040、ADR-0054、ADR-0065 与 ADR-0066 中关于旧 `Standards` / `Spec` 双轴命名、五前缀编号体系（`S-H` / `S-J` / `P-M` / `P-W` / `P-X`）、`S-J` 默认驳回机制、中文散文轨迹正则解析、无预锚严苛四列表以及「仅整树哈希未变方可沿用单轴」的全部旧条款；保持 `QA Schema: 4` 与 `QA Review Coverage: 2`（不升 Schema 5）

## 背景与实证依据

在 `.scratch/stream-event-applier/` 真实业务标准车道复盘与 6 份审查子代理原始 JSONL 转录分析中，仅 4 个源码文件变更的需求在阶段 6 `code-review` 上消耗了约 **5.1 小时**（代理总计 7.3 小时、556 次工具调用中 420 次为 Bash、600 万字思维链），暴露出四类结构性失配：

1. **双轴职责高度重叠与空转**：静态规范、英文注释与色值热区下沉至 `qa-preflight` 后，原 `Standards` 轴越界审生产行为与测试真伪，与原 `Spec` 轴产生 **7 组跨轴同点位重复编号**；`S-J` 坏味道默认驳回机制生成 9 条流水账跨轮空转。
2. **`Spec` 轴认知过载与格式摩擦**：单轴同时背负需求核对、测试可证伪性审计、浏览器目检与 40 行手工对账填表，导致 `r1` 漏掉状态机边界缺陷，`r2`/`r3` 反复触发表格格式失败（`sealAttempts` 分别达 3 次和 2 次）；散文轨迹正则先后导致 4 轮分流返工。
3. **无上下文冷启动与大图撑爆 Pure-Text 代理**：缺少预组装上下文切片与符号索引迫使审查者全仓盲搜；纯文本审查子代理在没有 PNG 机器元数据兜底时直接读取 3 张共 1.38MB 的 PNG 原图，引发输入体积与推理耗时暴涨；而旧 `startedAt` 误记首次 `seal` 时刻，把实际数小时墙钟耗时掩盖为 7ms。
4. **`r2+` 全量陪跑与漏修放行**：即使主对话只修生产冗余或只补测试，只要 `treeDigest` 改变就强迫双轴重跑；同时缺乏 `r2+` 打包前漏修检查，允许未填修复证据的条目直接送入复审轮。

## 决策

1. **重构职责零重叠的正交 `Code` / `Verify` 双轴（零旧协议兼容包袱）**：
   - **`Code` 轴**（`--axis code`、`review/r<n>-code.md`，阻断编号 `C1, C2...`）：专责核对 Spec 需求实现完整性与正确性、生产代码漏洞/竞态/状态机一致性、明显的代码冗余与死代码（同文件细碎问题可归并）及成文规范与 ADR 红线；**不读取**测试谓词、QA 执行记录、对账表与过程脚本证据。
   - **`Verify` 轴**（`--axis verify`、`review/r<n>-verify.md`，阻断编号 `V1, V2...`）：专责核对所有必审测试、过程脚本与截图证据的真实性及可证伪性（含 `RealLinkSmoke` 与 `ResponseInjection` 口径核验），不承担生产架构设计审计。
   - **可选建议不入分流**：两轴文末均允许至多 3 条不编号的一句话 `## 可选建议（不阻断）`，不分配编号、不入分流表、不跨轮复审。
   - **三车道与普通手动审查路由**：标准/慢车道 `r1` 并行双轴 `Code` + `Verify`，`r2+` 按 `requiredAxes` 增量路由；快车道增加轻量化单轴 `Code` 审查（直审基线 `git diff`，不走审查包/凭据仪式，涉及核心小改时兼顾核对精简 P0 断言）；非 QA 普通手动 `/code-review` 根据 diff 是否含测试文件自动走双轴或单轴 `Code` 且零加载 QA 凭据协议。

2. **两件套上下文数据包、`-U8` 与 `wallClockMs`**：
   - `collect` 在当轮不可变快照中确定性预组装 `_qa/review-context/assertion-slices.md`（仅 `required` 未继承单元的断言、带精确行号的叶子源码切片与零依赖提取 PNG 元数据）及 `_qa/review-context/symbol-index.md`（基于 `git grep` 的新增/改动导出符号生产 vs 测试词法引用索引，上限 16KB）；delta 与基线 diff 统一放宽至 `-U8`；明确取消审查子代理自跑快照哈希比对命令；在凭据与清单中追加真实墙钟耗时 `wallClockMs = completedAt - dispatchedAt`。

3. **`Verify` 轴机器预锚骨架与宽容封存**：
   - `acceptance` 为每个 `required` 单元计算精确 `anchor`（`path:line`）并预填至 `_qa/spec-review-skeleton.md`，彻底消灭手工查行号。
   - `Verify` 轴采用极简一行反证响应；`seal` 校验采用宽容词法解析（允许结论列附括号备注如 `已核实（见 V1）`），同时严防 `:1` 敷衍与漏响应。

4. **结构化 7 列三档分流与 `r2+` `INCOMPLETE_TRIAGE` 硬拦截**：
   - 分流表统一改为结构化 7 列：`编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由`（档位保留 `本次修` / `转专项` / `驳回`，状态采用枚举 `待修` / `已修` / `未修` / `修错` / `改档成立` / `改档不成立`），彻底移除散文轨迹正则与 `## 默认驳回`。
   - `r2+` `collect` 打包前强制校验上轮分流表：任一 `本次修` 仍为 `待修`/空状态或缺有效 `FixVerification`，或 `转专项`/`驳回` 缺理由依据时，直接以 `INCOMPLETE_TRIAGE` 阻断；保留 `r2` 自动止损进入 `WAITING_HUMAN` 决策包机制（需手工加轮次时须显式 `--allow-manual-round`）。

5. **`requiredAxes` 确定性轴级增量路由**：
   - `r2+` 由 `collect` 根据相邻快照增量与待复核编号确定性算出 `requiredAxes`，并由 `qa-check review` 独立复算核验：
     - 触发 `code`：`pendingCodeIds > 0` 或相邻快照存在非测试源码/配置/文档变更或 `spec.md` 变更；
     - 触发 `verify`：`pendingVerifyIds > 0` 或相邻快照存在测试文件、`scripts/`/`screenshots/` 或 `qa-plan.md` 断言与执行绑定语义变更（忽略纯重跑换新 `.log` 文件名）；
   - 未被触发的轴在当轮已由 `acceptance` 确认新代码树上既有受影响测试全部真实重跑 `exit 0` 的前提下，跨树自动沿用最近已封存原文。

## 已评估代价与限制

1. **旧审查包跨版本重跑终止**：日落旧 `standards`/`spec` 与五前缀体系，意味着旧特性目录以归档日志保留，不再双轨维护，换取核心脚本架构清晰、低复杂度与长期零双轨债务。
2. **单轴沿用的兜底前提**：`requiredAxes` 在未修改测试时不强迫 `Verify` 轴重跑，前提依赖 `acceptance` 已完成新树重跑 `exit 0` 与 ADR-0068 静态闭包校验；若后续实测发现跨文件测试失效未被捕获，可随时通过调整触发规则退回双轴。
3. **宿主无关约束**：所有工作流与技能均不探测宿主模型视觉支持能力，也不强改宿主思考档位；PNG 视觉目检与纯文本降级通过机器元数据 + 正面提示词由各自运行宿主自主遵循。
4. **机制描述与效果核验边界**：两件套上下文、单轴增量与结构化分流属于机制改造，实际耗时降幅与缺陷首轮检出率须在合并发布后通过干净会话对照实证后补录，当前保持「待发布验收」标注。
