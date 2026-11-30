# QA 标准/慢车道审查协议（不可变快照、`seal` 与冻结屏障）

本参考仅在 **QA 标准车道或慢车道（阶段 6）**加载，定义子代理边界、不可变快照、`seal` 封存与主代理冻结闭环规则。

## 1. 审查输入与环境约束（必须写入派发 Prompt）

- **固定点与范围**：基线为 `_qa/scope.json` 的 `base`；提交列表用 `git log <base>..HEAD --oneline`。若 `_qa/review-package.json` 的 `changedFiles` 为空且 `unreviewed` 为空，可直接结束不派发。
- **权威读取入口**：`_qa/review-brief.md`、`_qa/review-package-delta.diff`（`r2+`）或 `_qa/review-package.diff`（`r1`）、`_qa/review-context/{assertion-slices.md,symbol-index.md}` 与不可变快照 `_qa/round-snapshots/r<n>/`。**取消子代理自跑 `diff` / `shasum` 验快照**（快照完整性由 `collect` 与 `seal` 单源保证）。
- **只读静态核对**：不得重跑测试套件、`typecheck`、`lint` 或启动服务（测试结果以 `qa-run` 日志与阶段 7 `qa-check` 为准）；不得修改源码或执行 `git add`/`git add -N`/commit/stash/reset/checkout；严禁读取同轮另一轴的 `review/` 原文；严禁跨特性读取其他 `.scratch/` 目录。
- **权限与宿主独立性**：
  - 派发审查子代理前先选定具备写文件与执行命令权限的 profile（如 `coder`），**只读探索型代理（如 `explore`）不得担任审查者**。
  - 无子代理能力或无内部上下文的宿主（如部分终端 CLI），由用户手动另开独立会话完成审查并传 `--reviewer-kind external-session` 运行 `seal`；主代理不得自动启动 `codex exec` 等无头审查者。
  - **每轴每轮只派发 1 个子代理**，不重派替代代理，不读取、比较或提示模型差异，也不自动换模型；遇 `quota`/配额耗尽、无效模型别名、语言服务不可用、用户取消或无返回时，按 **`INFRA_UNAVAILABLE`** 立即暂停并保留已落盘内容，保持「待独立审查」。

## 2. 绑定、`seal` 封存与三类错误路由

1. **Prompt 必含绑定信息**：
   - `QA_REVIEW_BINDING: .scratch/<feature>|r<n>|code`（或 `verify`）
   - `QA_REVIEW_NONCE: <nonce>`（取自 `_qa/review-challenge.json`，不得复用旧轮次）
   - 可用快照 `_qa/round-snapshots/r<n>/`（若驱动了自定义 `--executor` 脚本一并在快照核对）、登记器当前 `nextIds`、宿主名称与完整可执行 `seal` 命令；`r2+` 另附本轮变更文件、QA 产物变化及全量待复核编号与理由（**不传入实现者的修复尝试记录**）。
2. **落盘与 `seal`**：
   - 子代理将最终审查原文直接写入 `.scratch/<feature>/review/r<n>-code.md` 或 `review/r<n>-verify.md`（不得在原文中加头注、还原转义或做任何加工，说明写进 `review-report.md`）。
   - 子代理自行执行（`r2+` 必加 `--pending-ids "<编号,...>"`）：
     ```bash
     node tooling/scripts/review-package.mjs seal .scratch/<feature> --round r<n> --axis <code|verify> --file review/r<n>-<code|verify>.md --reviewer-kind subagent --host "<宿主名>" [--pending-ids "..."]
     ```
   - 封存成功后在最终返回输出 `QA_REVIEW_RECEIPT: <nonce>|<sha256>`。
3. **封存错误三类路由**：
   - **`REVIEWER_EDITABLE`**（格式、预锚行号、`FINDING_ID_COLLISION` 撞号或漏响应错误）：同轮子代理最多直接修正自己原文并重试 **`seal` 1 次**。
   - **`PACKAGE_INVALID`**（候选缺失、快照缺件或包失鲜）：子代理立即停止并交回主代理重建审查包。
   - **`INFRA_UNAVAILABLE` / `SUPERSEDED`**：前者停在 `WAITING_INFRA`；若审查期间 live 工作区被修改，子代理仍可针对快照完成 `seal` 留证，交由 `qa-check` 判定 **`SUPERSEDED`**。
   - 不得绕过单轨 `seal` 凭据（缺或损坏 `_qa/review-challenge.json` 时 `qa-check` 直接阻断 `MISSING_REVIEW_CHALLENGE`）；不再允许同轮原文纠偏或封存后删除 `.source.json` 重封。

## 3. 主代理职责、单轴复用与 `WAITING_HUMAN`

- **双轴终态冻结屏障**：派发后至全部必审轴到达明确终态（`returned`/`failed`/`cancelled`）前，主代理**冻结全部代码、测试、`spec.md`、`scope.json`、`qa-plan.md`、术语及脚本/截图**，禁止一方先回即抢跑动码。
- **真实返回认领与禁止代写**：
  - 后台/子代理超时或 `no_final_message` 时，先检查 `review/` 原文与同名 `.source.json` 的 SHA-256 与当前 nonce——匹配即作为唯一封存真源认领（`axes` 仅辅助观测），禁止重派，禁止手改 `_qa/`。
  - 返回截断或不完整时按原样保留，在 `review-report.md` 的审查方式行注明该轴不完整并保持「待独立审查」，不追问、续传或让子代理重写；未拿齐有效独立返回时不运行最终 `qa-check review`，主代理不得代写、不转抄、不改写、不重算原文或代 `seal`。
- **结构化分流与 `r2` 增量闭环**：
  - 全部必审轴落盘后，先运行 `node tooling/scripts/review-package.mjs scaffold-report .scratch/<feature>` 生成 **结构化 7 列分流表**（`编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由`），再补写 `审查方式：宿主=<宿主名>；...`、`## 范围说明`（若有范围外改动）与分流判定，不改写 `review/` 原文。
  - 所有 `C<n>` / `V<n>` 默认 `本次修`；改档为 `转专项` / `驳回` 必须填写实质依据（**驳回须引 ADR 或契约**）。
  - 主对话先修齐全部 `本次修`、重跑受影响验收并填写 `证据与理由`（`evidence/...` 或 `静态：<理由>`）后再运行 `collect --round r2`（缺漏直接被 **`INCOMPLETE_TRIAGE`** 硬拦截）。
  - **`requiredAxes` 精准单轴/双轴复审**：`r2` 由 `collect` 自动计算并校验 `requiredAxes`（只改生产代码且无待复核 `V<n>` 仅重跑 `code`；只改测试/QA 产物且无待复核 `C<n>` 仅重跑 `verify`；另一轴在新树全量测试通过前提下自动沿用已封存结果）。
  - **自动上限 1 轮（`r2`）**：`r2` 复审后若仍存 `未修`、`修错`、`改档不成立` 或新增阻断编号，停止自动修复并进入 **`WAITING_HUMAN`**（`qa-check review` 输出 `BLOCKED` 与人工决策包，若有两轴结论冲突在 `review-report.md` 写入 `## 双轴分歧对照`），仅人工在理由列写裁决或显式授权 `--allow-manual-round` 追加轮次。
