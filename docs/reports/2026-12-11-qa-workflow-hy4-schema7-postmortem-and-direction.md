# Schema 7 交付后复盘与方向裁决（知识库硬删除 = 首个真实需求）

- 日期：2026-12-11
- 对象特性：`knowledge-base-deletion`（Schema 7 引擎提交 `2ebd172a`）
- 结论一句话：**Schema 7 应予冻结，不立项 Schema 8；本轮只做 3 项 P0 + 10 项 P1 的止血，不新增引擎原语、不改契约形状。**
- 终审权威件：`/tmp/qa-schema7-retro/canonical-decisions.md` 与 `/tmp/qa-schema7-retro/canonical-decisions.json`（分类与止血方案的最终口径）；数字口径权威件：`/tmp/qa-schema7-retro/canonical-facts.md` 与 `canonical-facts.json`。

---

## 0. 方法与证据层级

### 0.1 证据层级（本报告所有数字的归属规则）

| 层级 | 材料 | 用法 |
|---|---|---|
| L1 原始产物 | `.scratch/knowledge-base-deletion/`（`_qa/state.json`、`_qa/events.jsonl`、`_qa/review-package.md`、`review.json`、`ship-receipt.json`、`_qa/logs/*.log`） | 可直接引用的事实 |
| L2 仓库源码 | `tooling/scripts/qa/{cli,core-git,falsify,review-once}.mjs`、`tooling/scripts/qa-rules.mjs`、`tooling/scripts/qa-browser-helper.mjs`、`tooling/scripts/__tests__/qa-vnext2-contract.test.mjs` | 机制与口径的唯一权威 |
| L3 一次性只读解析脚本 | `/tmp/qa-schema7-retro/parse_artifacts.py`（解析三特性原始产物）、`/tmp/qa-schema7-retro/build_comparison.py`（引擎 LOC/正则与跨特性对比）；T1/T2/T3 转录由 `/tmp/qa-retro-work/` 的时间复算脚本与 `/tmp/qa-schema7-retro/t3-analysis.json` 对应解析独立重建 | 重算口径，可复跑 |
| L4 `/tmp` 原型实测 | `prototype-{seal,stopgap,browser,gates,missing-gate,package,package-patch}.{md,json,mjs}` | 技术选择的代价证据（构造物，非交付物） |
| L5 历史一手来源转引 | `/tmp/qa-schema7-retro/history-primary-sources.md`（ADR-0075/0077/0081/0089 与演进报告的**带行号**转引） | 演进曲线与防倒车依据；不全文通读 |
| L6 线索 | `retro-evidence.md`（只作待证伪线索） | **不作为任何结论的事实来源** |

### 0.2 纪律与禁止项（已在本次复盘全程执行）

- 仓库唯一写入 = 本报告文件；未安装依赖、未启动浏览器、未执行破坏性 git 命令。
- **未将** `docs/reports/2026-12-11-qa-workflow-gemini4NENO-*` 作为证据；主线程仅读取其前 40 行确认是并行会话的未跟踪文件，本报告不引用其中的任何数字或结论。
- `retro-evidence.md` 的结论**不直接照搬**：所有与 retro 不符的项，均以 L1/L2/L3 复算结果改写（见 §1.6、§3.3）。
- 历史 ADR/演进史只经 L5 带行号转引使用。

### 0.3 复算命令索引（全部只读）

```bash
# 引擎 LOC / 正则（契约同口径）
git show 781ad682:tooling/scripts/qa/{cli,core-git,falsify,review-once}.mjs   # Schema 6 快照
node --test tooling/scripts/__tests__/qa-vnext2-contract.test.mjs             # 契约 5/5
# 三特性体积 / 条目 / 事件流
python3 /tmp/qa-schema7-retro/parse_artifacts.py
# 跨特性同口径对比与引擎版本账
python3 /tmp/qa-schema7-retro/build_comparison.py
# 封存凭据事实
grep -o '"type":"review_seal"[^}]*}' .scratch/knowledge-base-deletion/_qa/events.jsonl
python3 -c "import json;print(sorted(json.load(open('.scratch/knowledge-base-deletion/review.source.json'))))"
# 跨包覆盖
git ls-tree -r e59ab9d4247d68f1b831d398d11f591fc28cd325 | grep -c packages/    # → 0
```

### 0.4 被否决/不予采信的口径（避免旧数字回潮）

| 数字/说法 | 处置 | 依据 |
|---|---|---|
| 引擎占比 **2.15%** | **禁止引用**：允许证据语料内数值穷举显示唯一能凑出该值的分母 7,786 s / 12,051 s 在任何产物中都不存在且无语义 | `/tmp/qa-schema7-retro/canonical-facts.md:194-198` |
| `amdahl.md:97` 的 `64.2 = 36.9 + 38.7 + 8.7 + 24.4` | **拆解式作废**：加和为 108.7 s，与 64.2 s 矛盾；64.2 s 是 cmd 事件**时间窗并集**（窗口左端 = `at − durationMs`） | `canonical-facts.md:173-182`（F7） |
| **canonical-plan 的 `+17 → 1,922`** | **不是本报告的推荐方案**（被否决的中间版本）：它 = 封存 +9 + stdout 折叠 +8；其中 stdout 折叠被本终审判为 B（前提被自身实测证伪），且缺 N2/N8/N9 | `/tmp/qa-schema7-retro/canonical-plan.md:16,137-140`；本报告 §4/§6 |
| **canonical-facts 的 `1,973 / 36`** | **不是本报告的推荐方案**（反事实原型叠加）：它 = C3(+9) + 跨包证据白名单附录(+51/+2) + stdout 折叠(+8) **三补丁同时采纳**的叠加值；本报告只采纳 C3 + N2 + N8 + N9 | `canonical-facts.md:296-326`；本报告 §4/§6 |
| 「Schema 6 均值」当两基线 | 不可用均值：`781ad682` 与 `a41641d4` 的引擎 4 文件 blob **逐一相同**，是同一份快照登记两次 | `canonical-facts.md:105` |

---

## 1. Schema 6 → Schema 7 同口径量化对比

### 1.1 版本映射与引擎基线（`canonical-facts.md:93-99`）

| 特性 | Schema | 引擎提交 | 核心 4 模块 LOC | LOC 余量 | LOC 契约 | TS AST 正则 |
|---|---|---|---:|---:|---|---:|
| feishu-webhook-push-quality | Schema 6 | `781ad682` | 2,011 | **−11** | **失败**（实跑 `AssertionError: 核心代码量超 2000 LOC 预算：2011`） | 34 |
| single-visual-system | Schema 6 | `a41641d4` | 2,011 | −11 | 失败 | 34 |
| knowledge-base-deletion | Schema 7 | `2ebd172a` | **1,905** | **+95** | **通过**（5/5） | 34 |

- 2,011 是**契约红灯态**，不是健康态；与 ADR-0089 `docs/adr/0089-qa-workflow-vnext3-unified-redesign.md:9-10` 记载的「膨胀至 2,011/2,000 触发契约红灯」指同一现象（`split('\n').length-1` 与含尾随行口径指同一 4 文件集合）。
- 正则口径：Schema 6 契约用**旧启发式**（45），Schema 7 用 **TS AST**（34）。同口径重算后两代**都是 34**（未变）；旧口径下是 45 → 60 → **不可相减**（`canonical-facts.md:119-120`）。

### 1.2 绝对指标对比（选定可判定项）

| 指标 | feishu (S6) | svs (S6) | kb (S7) | 对 S6 均值 | 判定 |
|---|---:|---:|---:|---:|---|
| 审查包字节（`_qa/review-package.md`） | 85,870 | 180,482 | **23,509** | −82.35% | **真提效** |
| 审查材料去重字节（包 + 独立 diff） | 134,457 | 332,180 | 23,509 | −89.92% | **真提效** |
| 引擎核心 4 模块 LOC | 2,011 | 2,011 | 1,905 | −5.27% | **真提效** |
| 引擎 LOC 预算余量 | −11 | −11 | +95 | 绝对 +106 | **真提效** |
| 引擎 TS AST 正则 | 34 | 34 | 34 | ±0 | **未变** |
| 引擎 LOC 契约断言 | 失败 | 失败 | 通过 | — | 真提效（布尔） |
| `QA_PROBE` 结构化断言数 | 0 | 0 | **30**（30 ok / 0 fail） | — | **真提效** |
| 浏览器文本 FAIL 行 | 10 | 0 | 0 | −100% | **真提效** |
| 非零退出日志份数 | 39 | 0 | 0 | −100% | **真提效** |
| 未覆盖 UI 文件数 | 4 | 7 | 0 | −100% | **真提效** |
| 非 READY 回执份数 | 1 | 0 | 0 | −100% | **真提效** |
| 独立审查 findings | 2 | 0 | 3 | +200% | **真提效**（但审查强度与耗时同向耦合，不可单独读作质量提升） |
| 变异击杀 / 目标文件 | 18/4 | 2/1 | 20/4 | +53.85% | **真提效** |
| 末次变异缓存命中率 | 1.0 | 1.0 | 1.0 | ±0 | **未变** |
| 变异存活数 | 0 | 0 | 0 | ±0 | **未变** |

来源：`/tmp/qa-schema7-retro/schema-comparison.md:25-73`；判定分布：**可判定 15 项（真提效 12 / 未变 3 / 退步 0），不可比 19 项**。

### 1.3 规模归一化（口径警告优先）

| 指标 | kb (S7) | feishu (S6) | svs (S6) |
|---|---:|---:|---:|
| 审查包字节 / scope 条目 | 4,701.8 | 2,602.1 | 12,032.1 |
| 审查包字节 / 测试文件 | 940.4 | 7,806.4 | 45,120.5 |
| 日志总字节 / 日志份数 | 6,956.3 | 218,547.8 | 5,536.4 |
| 审查子代理工具调用 / scope 条目 | 14.4 | 3.1 | 1.3 |
| 审查子代理工具调用 / 测试文件 | 2.88 | 9.36 | 4.75 |

> **口径警告**：kb 的 5 条 scope 是**目录**（覆盖 25 个测试文件），feishu 的 33 / svs 的 15 条 scope 是**单文件**（覆盖 11 / 4 个测试文件）→ 「per scope 条目」跨代不是同一计量单位，只作定位；「per 测试文件」粒度一致，可对齐（`schema-comparison.md:161`）。日志体积判「不可比」：feishu 的 96% 字节集中在 `affected_tests-*.log`（18.1 MB / 108 份），属 Vitest 全量输出，不是「引擎更啰嗦」（`canonical-facts.md:33`）。

### 1.4 ADR-0089 + 实施计划 46 条承诺兑现率

| 口径 | 分母 | 兑现 | 部分兑现 | 未兑现 | 加权兑现率 |
|---|---:|---:|---:|---:|---|
| **总计（ADR 25 + 计划 21 = 46）** | 46 | 35 | 5 | 6 | **81.5%**（严格全兑现 76.1%） |
| ADR-0089 自身条款 | 25 | 24 | 1 | 0 | **98.0%** |
| 计划可量化承诺 | 21 | 11 | 4 | 6 | **61.9%** |
| **首例真实需求实际行使率** | 25 | 12 | — | 13 条「场景未出现」 | **48.0%** |

来源：`/tmp/qa-schema7-retro/adr-fulfillment.md:12-19`。**机制层几乎全部兑现并被仓库内 88 项契约测试绿灯锁定；欠账在计划头条数字与两处真实零行使。**

### 1.5 关键部分兑现 / 未兑现项（必须随兑现率一起读）

| 项 | 判定 | 事实 | 出处 |
|---|---|---|---|
| P1/P2 单包 −44.2%~52.4% / 双份 −69.6%~69.7% | **未兑现（不可证实）** | 唯一原始来源 `/tmp/qa-vnext3-unified/`、`/tmp/qa-vnext3-proto/`、`/tmp/qa-proto-hy4/` 三个原型目录**已不存在**（`ls -d` 实测）；同族可核数只有跨特性 −82.35%，不同靶不同分母不能替代 | `adr-fulfillment.md:67-68,113`；计划 `:35,:92,:97` |
| P4 核心 LOC 预测 1,627 / 余量 373 | **部分兑现** | 实测 **1,905 / 余量仅 95**，比预测多 **278 行**；红线守住但「余量充足」不成立 | `adr-fulfillment.md:70`；`engine-budget.json` `budget.totalLoc` |
| P10 CI/lint 必跑门禁 | **未兑现** | `package.json` 的 `lint = "turbo lint"` **不含** `qa:test`；仓库**无** `.github/workflows/`；88/88 全绿完全依赖人工触发 | `adr-fulfillment.md:76,121` |
| P16 Q2-A「high-risk 无自动探针项并入人工通道」 | **部分兑现（口径冲突）** | 实现只对 `verificationMode === 'human-verify'` 升级（`review-once.mjs:465-468`）；kb 的 F2/F3 是 `high-risk` + `mutation` → 直接 `VERIFIED`，`unresolvedForHuman: []`。ADR :23 自身表述更窄且已兑现，**这是 ADR 与计划口径冲突，不是实现 bug** | `adr-fulfillment.md:82` |
| P17 Q3-A「强制附带 ≥1 条绑定 finding 的 QA_PROBE」 | **部分兑现** | kb 30 条 QA_PROBE 全 `ok:true` 但 **0 条带 `finding` 绑定**；`browser-probe` 类 finding 0 条 → 声明式契约通道真实端到端**零行使** | `adr-fulfillment.md:83,117` |
| D4a `qa-mutate-ignore` 豁免暴露 | **部分兑现** | 渲染路径实装（`review-once.mjs:229,395-397`）但首例 0 条豁免 → 真空；`report.md` 仅 664 B / 12 行，两段均未出现 | `adr-fulfillment.md:39,125` |
| D1c / D2b / D3c / D4b / D4d / D4e / D4g / D5d / I3 / S1 / S2 / S3 | **兑现（首例未行使）** | 13 条由契约沙箱代为兑现（如 Union-5「`@repo/shared` 篡改必拦」、ReviewShip-11「单文件 100% 豁免强制签章」），首例真实需求场景未出现 | `adr-fulfillment.md:33-55` |

### 1.6 retro 不符 / 归因偏差（合并去重后关键 12 条）

| # | retro 主张 | 复算结论 | 依据 |
|---:|---|---|---|
| 1 | kb `events.jsonl` 41 行 | **偏差 → 45 行**（check 12 / cmd 26 / init 1 / init_add 2 / review_prepare 1 / review_seal 2 / ship 1） | `_qa/events.jsonl` 全量枚举 |
| 2 | 两条 `review_seal` 各带 sha | **偏差**：字段仅 `['at','type','host','findings']`，**无 sha**；首封凭据在仓库内 0 命中 | `_qa/events.jsonl` 行 32/33；`review.source.json` |
| 3 | 同一代码树连跑 3 次 = 3 次全量跑 | **偏差**：第 14/15 行**零 cmd 事件 = 纯缓存空跑**；墙钟 18.636/9.486/7.032 s 本身成立 | `_qa/events.jsonl` 行 13/14/15；T1 转录 |
| 4 | `check 12 次 / 193 s` | **次数成立、耗时可证**（T1 转录父调用墙钟合计 193.45 s；`events.jsonl` 不记 check 耗时这一事实仍成立）；`init` 实为 **4 次 / 20.5 s** | `canonical-facts.md:374-375,444` |
| 5 | 工具耗时累计 2,323 s（89.0%） | **口径错误**：2,323.2 s 是**表面延迟求和**（含模型生成、并发重复计入）；bash 命令自身执行合计仅 **1.101 s** | `canonical-facts.md:381` |
| 6 | write 失败空转 127.6 s（5.5%） | **归因错误**：write **即时失败**、执行 ≈0 s；127.6 s 是该回合**模型生成**（18,540 output token） | `canonical-facts.md:382`；T3 转录 L104/L105 |
| 7 | 23.5 KB 折叠导致补读源码 | **证伪**：折叠无损（36 处标记 / 省略 241 行未变上下文 / 变更行 100% 完整）；外读真实原因是**包内不含测试与 `packages/` 的 diff** | `canonical-facts.md:384`；`_qa/review-package.md` |
| 8 | 四类归因权重（折叠 / 协议缺失 / 多次封存 / 模型行为） | **主因权重被误置**：时间几乎全在模型 API 生成（99.8%，外推口径）；多次封存净增 44.5 s（3.2%）；协议/工具缺失空转 0 s | `canonical-facts.md:385` |
| 9 | svs「无红日志」 | **成立**（`evidence.json` 的偏差判定错误，须删除）：18 份日志退出码全 0、无 FAIL 行；真实缺陷是 `state.commands[*].firstFail` **键根本不存在** | `canonical-facts.md:136-151` |
| 10 | feishu 只提 1 份 READY 回执 | **偏差 → 3 份**（2 READY + 1 **BLOCKED**，`_qa/ship-receipt-a32b3f98.json` 的 F2 = `FAKE_FIX_COMMENT_ONLY`） | `canonical-facts.md:386` |
| 11 | feishu 审查子代理 17 / 59 次 tool_use | **一致（17 与 59 正确）**：先前 26/77 是把 `api-request-blob` 的**同 id 回显副本**重复计入 | `canonical-facts.md:388` |
| 12 | 阶段 B call→result 871.5 s（85 次） | **不符**：实测 **96 次 / 943.5 s**；retro 自身明细合计 101 次亦与自述 85 次矛盾 | `canonical-facts.md:377` |

---

## 2. Amdahl 端到端账本与冻结架构裁决

### 2.1 两套分母（每个百分比都必须带窗口）

| 窗口 | 秒 | 定义 |
|---|---:|---|
| **活跃交付窗口** | **5,726.02**（95.43 min） | 五桶并集 5,154.021 + 用户指令间隔 572.0；不含跨夜空白与复盘轮 |
| **日历窗口** | **34,010.347**（566.84 min） | 23:14:39 → 2026-12-11 08:41:30 全量墙钟 |
| 交付跨度墙钟 | 5,775.863（96.26 min） | 23:14:39 → 00:50:55 交付汇报文本 |

闭合校验：5,726.02 + 27,805.482（跨夜）+ 337.377（复盘）= 33,868.879，与日历窗口差 **141.468 s（≈0.42%）**（压缩边界与工具并集外零散切换）。来源：`/tmp/qa-schema7-retro/amdahl.md:19-28`。

### 2.2 五桶互斥账本

| # | 桶 | 秒 | 调用数 | 占活跃窗 | 占日历窗 |
|---:|---|---:|---:|---:|---:|
| 1 | QA 引擎自身 | **259.094** | 18 | **4.525%** | 0.762% |
| 2 | 独立审查子代理 | **1,432.034** | 1 | **25.009%** | 4.211% |
| 3 | 实现 TDD | 1,452.801 | 184 | 25.372% | 4.272% |
| 4 | 需求对齐 | 1,590.125 | 167 | 27.770% | 4.675% |
| 5 | 浏览器构建 | 419.967 | 32 | 7.334% | 1.235% |
| — | **五桶合计** | **5,154.021** | 402 | **90.011%** | 15.154% |
| + | 用户指令间隔（用户真实等待） | 572.0 | 3 | 计入活跃窗分子 | 1.682% |
| — | 跨夜不可归因空白 | 27,805.482 | 1 | — | 81.756% |

引擎自身分解（父调用墙钟，`cli.mjs` 18 次）：`check` 12 次 193.45 s、`init` 4 次 20.48 s、`review` 1 次 8.01 s、`ship` 1 次 37.16 s = **259.09 s**；其中委派给 lint/typecheck/tests/build 的**真实工作量 91.901 s**，**引擎自耗 167.4 s**。`check` 的委派并集为 **64.2 s**（cmd 事件时间窗并集，窗口左端 = `at − durationMs`；`amdahl.md:97` 的加法拆解 108.7 s 已作废，见 §0.4）。来源：`canonical-facts.md:157-182`、`amdahl.md:48-99`。

### 2.3 Amdahl 上界与「引擎归零」的真实收益

| 口径 | 可省 | 活跃窗降幅 | 加速比上界 | 日历窗加速比 |
|---|---:|---:|---:|---:|
| 引擎**桶**归零（259.094 s） | 259.094 s | **4.525%** | **1.0474×** | 1.0077×（0.762%） |
| 仅消除引擎**自耗**（保守，保留委派工作） | 167.4 s | **2.924%** | **1.0301×** | — |

优化后独立审查仍占活跃窗 **26.19%**（串行残余）。来源：`amdahl.md:101-142`。

### 2.4 冻结架构裁决（范式级失败判据）

| 候选失败 | 裁定 | 依据 |
|---|---|---|
| C-1 引擎太慢/太大需换代 | **不成立** | 上界 1.0474×（活跃）/ 1.0077×（日历）；体积 1,905/2,000、34/49 契约绿 |
| C-2 审查包范围排除致外部读暴增需换范式 | **不成立** | 属单一自适应包内的内容增量（27/35 主因是范围排除，但同样只能靠包体增量解决）；历史「全量 diff 致体积膨胀」已实测不成立 |
| C-3 二次封存静默覆盖凭据需换封存模型 | **不成立** | 属既有事实源未用满；`+9 LOC` 可闭合（§6 P0-1） |
| C-4 缺失型缺陷对变异门禁不可见需换代 | **不成立** | 属算子集覆盖边界；历史上解法一律是加规则/插件层，不是换代（但本轮**连规则也不加**，见 §4 S1） |
| C-5 跨包失效需双树之外的新指纹模型 | **不成立** | 双树 OID 已存在；本轮发现的是**封存凭据未绑定 `runtimeDepsOid`**（§4 N2），属字段级补齐 |
| C-6 红灯证据未进最终回执 | **不成立** | 字段级可补；`feishu` 8 份红灯性质（迭代 or 逃逸）本次不可证实 |
| C-7 Schema 7 未在真实全栈重跑历史整需求 | **成立，但属验证缺口** | 登记为解冻触发条件 U5，不构成范式级失败 |

→ **裁定：不足以立项 Schema 8；冻结 Schema 7**。动作全部落在既有扩展点（插件层 / 契约字段 / 文档 / 模板），以**增量修订 ADR**（拟 ADR-0091，修订 ADR-0089；ADR-0090 已被知识库硬删除占用）承载，不新开代际（冻结判据 F6）。来源：`/tmp/qa-schema7-retro/strategic-verdict.md:52-62,88-97`。

---

## 3. T3「23.3 min / 72 calls」反常拆解

### 3.1 分解（回归外推值须标注）

T3 = 独立审查子代理会话，`…/2026/12/10/16-15-07-952-…/messages.jsonl`（118 行）。墙钟 **1,398.918 s = 23.32 min**，工具调用 **72**（read 28 / bash 43 / write 1），`toolCallId` 配对 **0 孤立**。

| 类别 | 秒 | 占比 | 口径 |
|---|---:|---:|---|
| A 模型 API 生成 | 1,396.8 | **99.8%** | **回归外推**：`gen = 3.1358 s + 0.006546 s/token`，**R² = 0.9949，n = 32**；其中每回合固定开销 140.8 s（3.13×45）内含**不可分离**的 API 排队与 prefill |
| B bash 真实执行（43 次） | **1.101** | 0.08% | 直接测量（`details.timing.commandTimerStartedAt`） |
| C read 真实执行（28 次） | **≤0.741** | ≤0.05% | 无埋点，只能写「≤」 |
| D 协议/工具缺失空转 | **0** | 0% | write 即时失败，执行 ≈0 s |
| E 真实并发重叠 | ≈0.1 | ~0% | 可 |
| F 多次封存净增 | **44.5** | 3.2% | **是 A 的用途拆分，不是并列项** |
| G 包体裁剪导致补读 | **不可归因** | — | 不可量化 |

B + C ≤ **1.842 s = 墙钟的 0.13%**。来源：`canonical-facts.md:223-243`。

### 3.2 为什么 23.5 KB 的审查包不是长耗时主因

1. **折叠无损**：kb 归档包内折叠标记 **36 处**、省略 **241 行**未变上下文、**变更行 100% 完整**，F1 关键两行在包内 `_qa/review-package.md:155-156` → 「包体裁剪导致补读」被证伪（`canonical-facts.md:291`）。
2. **35 条包外读的真实成因**：**范围排除 27 条（77.1%）**、折叠诱发 8 条（22.9%）。范围排除指包内不含测试文件与 `packages/` 的 diff——这是**范围口径**问题，不是包体大小问题；读工具单次交付上限实测 **24,571 B**，变体 A 包读取次数 2 → ≥3、B 2 → ≥12（`canonical-facts.md:290,292`）。
3. **时间不在读上**：72 次工具调用的真实执行合计 ≤1.842 s；把「包更大 → 读更多」折算成墙钟，需要先证明 prefill/生成随上下文线性增长——本次**无对照实验，不可证实**（§附录 C）。

→ **裁定：23.5 KB 包既不是长耗时的主因，也不是可忽略的项；它的问题在「包内不含审查必需文件」这一范围口径上，而修复该口径的补丁收益未证实（§5）。**

### 3.3 三处归因修正（必须随数字一起引用）

| 反常 | 修正后结论 | 依据 |
|---|---|---|
| write 缺失「127.6 s 空转」 | **归因错误**：write **即时失败**（`Tool write not found`，执行 ≈0 s），127.6 s 是该回合**模型生成**（18,540 output token，含 65,839 字符思考）；模型下一回合改用 bash heredoc（6,733 字符，40.3 s）成功产出 → **零协议空转、流程未中断** | `canonical-facts.md:382`；`/tmp/qa-schema7-retro/review-bottleneck.md:48-53` |
| 「工具耗时 2,323 s（89.0%）」 | **口径错误**：2,323.2 s 是表面延迟求和（并发重复计入），并集为 1,398.1 s | `canonical-facts.md:381` |
| 「主会话推理时间整体不可测」 | **表述过宽，应收窄**：带 `details.timing` 的 **285 次**调用可拆出模型侧 dispatch 延迟 **2,017.3 s**；真正不可还原的是**无埋点的 179 次**调用（T1 131 + T2 48，非 177） | `canonical-facts.md:245-255` |

### 3.4 四类反常的可省量与 Amdahl 投影

| 口径 | 秒 | 占 T3 墙钟 |
|---|---:|---:|
| 上界（A 400.3 + B 40.3 + C 143.8 + D 44.6 − 重叠 35.9） | **593.0** | 42.4% |
| 下界（结构上确定消失的调用） | **85.4** | 6.1% |
| 最大残余（含 3 条真阳性的取证与推理） | **805.9** | 57.6% |

全局投影：活跃窗 5,726.0 → **5,133.0–5,640.7 s**，加速比 **1.0151×–1.1155×**（对活跃窗的影响仅 **1.4%–10.4%**，不是 42%）。**工具执行的可省量合计 0.55 s（0.04%）→「让审查子代理更快」=「让它少生成 token」，不是「让工具更快」。** 来源：`review-bottleneck.md:70-78`。

---

## 4. 四类分诊完整矩阵（29 条）

### 4.1 口径与计数

| 类 | 定义 | 条数 |
|---|---|---|
| **A/P0** | 机制级 fail-open / 凭据防篡改缺口：存在可复现逃逸放行路径，须改核心 4 模块 | **3** |
| **A/P1** | 文档、规格、Skill、契约漂移与高频摩擦：只改文本/契约字段/测试 token | **10** |
| **B** | 明确拒绝的规则膨胀：不新增门禁/规则/台账，或其前提已被实测证伪，或违反冻结判据 | **9** |
| **C** | 宿主/工具链外部坑：根因在宿主工具集/模型侧/外部 CLI，仓库无法自修根因 | **3** |
| **D** | 技术机理固有边界：算子集、几何、缓存、范式的天然限制 | **4** |
| — | 合计 | **29** |

**P0/P1 门槛统一**：P0 只留给凭据/防篡改/机制级 fail-open；文档、规格、契约 token、插件能力补齐一律 P1。计数口径：C 类 S2 的兜底文档行随 P1 文档批次落地，不单独计为 P1 条目；M1（缺失型缺陷盲区）计入 D。

### 4.2 矩阵

| # | ID | 议题 | 裁决 | 优先级 | 唯一动作 | 证据与拒绝依据 |
|---:|---|---|---|---|---|---|
| 1 | **I7** | 封存凭据被静默覆盖 | **A** | **P0** | `review_seal` 事件记 `reviewSha256` + `supersedes`；`events.jsonl` 升为凭据事实源 | `_qa/events.jsonl` 45 行、2 条 `review_seal` 字段仅 `type/host/findings`；`review-once.mjs:269`；`review-once.mjs:248-271` `sealReview` 无 `sealedAt` 前置检查 |
| 2 | **S3** | `--seal` 改单次有效 | **A** | **P0** | 与 I7 同批：`cli.mjs --reseal` + 以事件流为事实源 | `review-once.mjs:188` 只拦重生成包；C2 绝对单次使真实序列**不可 READY**（`REVIEW_INTEGRITY_FAILED`），故否决 C2 |
| 3 | **N2** | 封存凭据只锚定 `codeTreeOid`，不锚定 `runtimeDepsOid` | **A** | **P0** | 凭据增记 `runtimeDepsOid`；ship 阶段比对 review 侧与 final 侧运行时依赖树 | `review.source.json` 键集无 `runtimeDepsOid`；`review-once.mjs:266` `sourceDoc` 同；`git ls-tree` 该树 58 文件、`packages/**` = **0**；`review-once.mjs:296-309` 作用域守卫只 diff 作用域树 → 审查后改跨包运行时依赖并重跑 check 可直达 ship（可复现逃逸路径） |
| 4 | **I1** | spec 承诺的「检索范围」断言缺失 | **A** | P1 | 修法 b：承诺移入 `## Out of Scope` 并登记不可观测原因 | `spec.md:201`；探针对「检索/范围/retrieval/search」命中 0 次；临时库 `documents:0` → 修法 a 退化为空断言且需真实浏览器（`/tmp/qa-schema7-retro/prototype-stopgap.md:79,101`） |
| 5 | **I3** | 「原生 Playwright」描述失准 | **A** | P1 | 改为引用 `tooling/scripts/qa-browser-helper.mjs:670` 的 `page.evaluate` 实现 | `spec.md:169,199`；helper 实为 `page.evaluate` |
| 6 | **I5** | 交付命令「复用」语义未标注 | **A** | P1 | qa-workflow 阶段 7 增 1 行：`reusedFromCheck=true` + `durationMs=0` = 交付阶段未重跑 | `ship-receipt.json` `deliveries[3][4]`；命令槽命中率 0.3158 |
| 7 | **I9** | 探针断言条数口径与 spec 不一致 | **A** | P1 | spec 阶段 5 补记「桌面 9 + 移动 6 条 QA_PROBE，合计 30，ok=true」 | 4 份 browser 日志实测 9/9/6/6 = 30 条；spec 中「探针」1 次、TC 0 次 |
| 8 | **S9** | 探针脚本调用形态未入文档 | **A** | P1 | 两处阶段 5 补可复制示例 `--run browser-main -- "$(cat .scratch/<feature>/scripts/tc.mjs)"` | `grep -rn '$(cat' docs/agents/ .claude/skills/` → **0 命中**；`ego-browser nodejs <file>` → `SyntaxError: Invalid regular expression flags` |
| 9 | **N1** | 已交付 spec 与生成模板仍写 `@spec(US-x)` | **A** | P1 | 删 spec 锚点列；两份 to-spec 模板 + `skill-customizations.md` 补禁止条款；`qa-test-planner` 表头约束；契约 `legacyTokens` 补 `'@spec('` ×2 | `grep -rn '@spec(' .claude/skills/ templates/ docs/agents/ tooling/scripts/README.md` → **0 命中**；`spec.md` 11 行/16 处；源码 5 文件 3,061 行 → 0；契约 `legacyTokens` 无该 token（`qa-vnext2-contract.test.mjs:83-89,148-152`） |
| 10 | **N3** | 插件层 AST findings 无 `qa-lint-ignore` 抑制通道 | **A** | P1（**本轮延后**） | 记录为解冻前置；补通道（≈+5 LOC）排下一迭代 | `falsify.mjs:265-266` 插件 findings 直接 push；引擎自身抑制分支 6 处（`:120,185,222,226,257,286`）；当前语料 0 误报 → 0 暴露面，先让位预算 |
| 11 | **N4** | spec 悬空「见下方 VisualTarget」+ 移动探针保留被证伪根因注释 | **A** | P1 | spec:168 改引用；`tc-kb-delete-mobile.mjs:73` 注释改为已证实根因 | `spec.md:168`（全文 1 处且无该小节）；注释称「不会把指针事件投递」已被证伪（事件**有投递**，坐标被缩放 0.9） |
| 12 | **N8** | `cacheHit` 审计字段从未落地 | **A** | P1 | `falsify.mjs` 把 `cacheHit` 写入 `lastCheck`（≈3 行），保持 stdout ↔ `state.json.$.lastCheck` 同构 | `falsify.mjs:735-737` 的 `cacheHit` 只在返回值里，`runCheck`（`:786/:794`）丢弃；5 个命令槽与 `$.lastCheck` 均无该字段 |
| 13 | **N9** | `findings[].category` 契约必填但封存校验不查 | **A** | P1 | `review-once.mjs:261` 的 `FINDING_INVALID` 条件补 `!f.category`（≈2 LOC） | `.claude/skills/code-review/references/code-axis.md:24` 必填 `category`；`review-once.mjs:261` 只校验 id/severity/verificationMode/path/invariant/evidence |
| 14 | **I2** | `@spec(US-x)` 锚点 0 处 | **B** | — | 不动作（引擎与实现层）；残余归 N1 | ADR-0081 拍板 5A 已**明文废除**（`history-primary-sources.md` A2 #16）；锚点规则必需要求 12/命中 0/漏报 12 → 做成门禁即 100% 与实现质量无关的误报 |
| 15 | **S1** | 缺失型缺陷的单点 AST 规则补丁 | **B** | — | **不做通用规则**；冻结新增 ERROR 级插件 AST 规则；盲区按 M1 由独立审查兜底 | 规则 152 LOC + 单测 80–120 ≈ 307 LOC；误放核心 1,905+152 = **2,057 > 2,000**；RB-A/RB-B 两类改写即失明；插件层无抑制通道；AC-8 规则级单测**未落地**（不满足冻结判据 F5）；510 文件语料中前置成立文件仅 1 个；历史同类 ADR-0068 静态导入闭包 **0/62** 被证伪退役；ADR-0085 曾把核心推到 2,011 击穿红线 |
| 16 | **S5** | spec↔实现机器一致性门禁 | **B** | — | 不做门禁；残余并入 N1 | 同 I2；朴素解析 2 行「同上」不可解析 + 1 条 falseRequirements |
| 17 | **S6** | 「check 默认输出是可读文本、需再跑 `--json`」 | **B** | — | 不改默认输出形态；残余转 P1（文档输出契约 + N8） | `cli.mjs:102` 默认即打印**单个 JSON 文档**；`cli.mjs:22` 的 `--json` 全引擎 **0 处读取**（no-op）→ 提案前提被实测证伪 |
| 18 | **S7** | 未纳入命令的全量套件基线证明机制 | **B** | — | 不复活已撤除机制；不落引擎能力 | 基线锁定豁免机制在破坏式收口时被**整个撤除**（`history-primary-sources.md` A2 #19）→ 复活即规则膨胀 |
| 19 | **S8** | `init` 从接缝表自动推导作用域 | **B** | — | 不做自动推导；残余为 qa-test-planner 阶段 3B 文档 1 行 | 接缝表 10 行含「同上」2 行 + 非测试行 1 行 → 朴素解析即崩；本次 init **4 次 / 20.5 s**（活跃窗 0.36%），现状成本极低 |
| 20 | **S10** | 零台账「例外声明」 | **B** | — | 不设例外门禁、不造例外清单；只保留「覆盖证据三来源」事实陈述 | 散文台账已被 Schema 6/7 废除（A2 #24）；写成覆盖断言门禁 = 新门禁且该方向实测 100% 误报；与 **I4**（零台账范式本身 = D）按动作拆分 |
| 21 | **N6** | `qa check` stdout 折叠补丁 | **B** | — | 不采纳；改由零代码取数约定 + 文档契约 + N8 | 折叠后 stdout 2,519 B/78 行，但 `head -45` 仍不可解析、仍只捞回 **6/13** 键 → 前提被其自身实测证伪；破坏 stdout ↔ `state.json.$.lastCheck` 同构（而「读 sidecar 0.195 ms」正建立在其上）；零代码的「一次捕获完整输出」已回收 **16.518 s（47%）** |
| 22 | **N7** | 跨包证据白名单附录（审查包扩容） | **B** | — | **不纳入当前冻结止血**；降为未来审查子代理优化候选（触发条件见 §7.3） | 实测 **+51 LOC / +2 正则** → 违反冻结判据 F3（≤ +20 LOC 且正则 +0）；白名单生产者在真实落地前**不存在** → 补丁 **0 收益**；墙钟收益与「包体 ×2.7 对漏检率影响」均未证实 |
| 23 | **I8** | 摘要回执路径写错（已纠正） | **C** | — | 不动作（模型侧路径假设，已纠正无残余） | 实际回执在特性根目录，已纠正 |
| 24 | **S2** | 审查子代理缺 `write` 工具 | **C** | — | 不改引擎；附带：`qa-protocol.md` 补 1 行兜底说明 | write **即时失败**、执行 ≈0 s；模型下一回合自改 bash heredoc 成功产出 → 零协议空转、流程未中断；且 write 版 findings 缺 `category`，**兜底反而换来契约合规** |
| 25 | **S4** | ego-browser 仿真视口 0.9× 触控坐标缩放 | **C** | — | **不把 `inputMode`/`hitTarget` 写入核心 `probeContract`**；机械标定留在 `qa-browser-helper.mjs`；仓库侧唯一缺陷是被证伪的根因注释（归 N4） | 桌面 scale 1.0 / 仿真 390px scale 0.9，派发 (200,240) → client (180,216)；宿主 `setWindowBounds` 静默不生效（innerWidth 仍 1811）→ 宿主无法自证坐标系；缩放依赖窗口几何，禁止硬编码；未标定触控 **4/4 未命中**，其中 1 例落在**不可逆**的「确认删除知识库」 |
| 26 | **I4** | 无独立 `qa-plan` / 逐行对账台账 | **D** | — | 不动作（零台账范式的机理取舍） | Schema 5 账本 3.54 MB / 缓存 0% 命中 / r2 1.9×；ADR-0069 散文对账 108 min → 28 条 V 类发现、真实缺陷 0；零台账换来活跃窗 5,726.0 s 完成 7 切片+审查+READY |
| 27 | **I6** | 审查原文与证据树文档侧漂移 | **D** | — | 不动作（可在 `report.md` 一行注明） | DIFF 2 个文档文件、代码树 5 文件全部 SAME；`review-once.mjs:301,306` 对 doc/test 放行 |
| 28 | **N5** | 核心预算与引擎耗时硬上限 | **D** | — | 不动作（记为裁决约束：新增核心能力先做减法） | 核心 1,905/2,000（余 95）、正则 34/49（余 15）；引擎归零上界 1.0474× |
| 29 | **M1** | 变异门禁对缺失型缺陷结构性不可见（= 用户指令中的 F1） | **D** | — | **接受现状**：由现有单轮独立审查兜底；**不新增审查轮次** | 算子仅 3 类（`falsify.mjs:336-378`）；pre-fix 与 post-fix 各 8 变异、**守卫行上 0 个**；F1 在 `qa check` 全绿 + 变异 20/20 击杀下仍存活，独立审查 3 条 findings 真阳性 3/3、自动门禁先发现率 **0/3**；微复核已由 ADR-0089 废除，再开一轮即复活已废除机制 |

### 4.3 被本终审翻转的 5 个局部原型建议

| # | 条目 | 前轮口径 | 终审口径 | 翻转依据 |
|---:|---|---|---|---|
| **F1** | **S1** | prototype-missing-gate「接受为插件层新规则」；action-plan P0-B | **B 拒绝**；盲区归 D（M1），由独立审查兜底并接受现状 | 用户硬约束 + F5（AC-8 未落地）+ RB-A/RB-B 失明 + 插件层无抑制通道 + ADR-0068 前车 + 2,011 击穿红线 |
| **F2** | **S4** | prototype-browser「归入 QA 核心契约」；action-plan P1-C | **C 宿主/工具链外部坑**，不写核心契约字段 | 0.9 为宿主坐标空间/窗口几何产物；宿主无法自证坐标系；写进引擎契约 = 用规则断言宿主行为 |
| **F3** | **N7** | prototype-package-patch「纳入 P1 止血」；action-plan P1-A | **B 拒绝纳入当前冻结止血**，降为未来候选 | 违反 F3（+51/+2）；生产者不存在 → 0 收益；墙钟与漏检率影响未证实 |
| **F4** | **N6** | prototype-stopgap「采用 P1 折叠补丁」；action-plan P1-B | **B 拒绝**；改用零代码取数约定 + 文档契约 + N8 | 折叠后截断仍破坏 JSON（前提自证失败）；破坏 stdout↔state.json 同构；零代码方案已回收 47% |
| **F5** | **S10** | triage 判 D；strategic-verdict「降级接受为字段级例外」 | **B 拒绝**，与 I4 按动作拆分 | 散文台账已废除；字段级例外 = 新载体/新门禁；该方向实测 100% 误报 |

---

## 5. `/tmp` 原型实测矩阵与技术选择的唯一推荐

| 原型 | 被测问题 | 唯一推荐 | 关键实测 | 本报告是否采纳 |
|---|---|---|---|---|
| `prototype-seal` | 二次封存静默覆盖 | **C3：`--reseal` + `supersedes`** | C1 旧 sha 0 处可追溯 / C2 真实序列**不可 READY** / C3 READY、旧 sha **2 处**；+9 LOC / +0 正则 | **采纳（P0）** |
| `prototype-stopgap` | stdout 折叠 + I1 两修法 | **I1 取修法 b；stdout 折叠不采纳** | 折叠后 head/tail 仍破坏 JSON（6/13 键）；修法 b：spec +1 LOC / +531 B、无需浏览器 | **部分采纳**（折叠被否） |
| `prototype-gates` | check 输出契约 + spec↔实现扫描 | **默认输出本就是 JSON**；S5/S10 不门禁化 | `--json` 0 处读取；`relatedFileHashes` 占 84.5%；锚点必需要求 12/命中 0/漏报 12 | **采纳** |
| `prototype-missing-gate` | 缺失型缺陷 AST 门禁可证伪性 | **不做通用规则** | 字面 S1 对 pre-fix 命中 **0**；改写后命中 1 / post-fix 0 / 510 文件误报 0；规则 152 LOC；RB-A/RB-B 失明；AC-8 未落地 | **不采纳（判 B）** |
| `prototype-browser` | 真实触控缩放是否入核心契约 | **归宿主/工具链外部坑**；机械标定留 helper | 缩放 0.9；未标定 4/4 未命中、1 例不可逆误命中；契约字段成本 0 但无绑定点（0 条 browser-probe finding） | **不采纳核心契约（判 C）** |
| `prototype-package` / `prototype-package-patch` | 审查包扩容 | **仅未来候选**，不纳入本轮止血 | 变体 A 71,024 B（2.44 KB/读）、B 278,495 B（9.58 KB/读）、补丁包 64,454 B 静态解析 / 65,461 B 实跑；补丁 +51/+2；生产者不存在 → 0 收益 | **不采纳（判 B）** |

---

## 6. 精确止血改动清单、验收命令与预算净影响

### 6.1 P0 批（一个补丁，核心 +14 LOC / +0 正则）

| ID | 落点 | 行为 | ΔLOC |
|---|---|---|---|
| **P0-1（I7 + S3）** | `tooling/scripts/qa/review-once.mjs:248`（签名加 `reseal`）、`:265` 后插 7 行（读事件流 → 取最后一条 `reviewSha256` → 无 `--reseal` 且已有凭据则抛 `RESEAL_REQUIRED` → 算 `supersedes`）、`:266` 后插 1 行（`sourceDoc.supersedes`）、`:269`（事件追加 `reviewSha256`/`supersedes`）；`tooling/scripts/qa/cli.mjs:16`（help）、`:22`（`BOOLEAN_FLAGS` 加 `'reseal'`）、`:111` 后 1 行（透传） | 二次封存必须显式声明；凭据链落在 append-only 事件流 | **+9**（rev +8 / cli +1） |
| **P0-2（N2）** | `review-once.mjs:266` `sourceDoc` 增 `runtimeDepsOid`；`state.review` 同步；ship 侧（`:424` 已有 drift 语义）比对 review 侧与 final 侧运行时依赖树 | 封存凭据从「只锚定代码树」升级为「双树锚定」，关闭跨包运行时依赖的审查后逃逸路径 | **+5** |

### 6.2 P1 批（核心 +5 LOC / +0 正则，其余为文档与契约）

| ID | 落点 | 动作 | ΔLOC |
|---|---|---|---|
| **P1-1（N8）** | `tooling/scripts/qa/falsify.mjs:786/:794`（`runCheck`） | 把 `runCommandCached` 返回的 `cacheHit` 写入 `lastCheck` | **+3** |
| **P1-2（N9）** | `tooling/scripts/qa/review-once.mjs:261` | `FINDING_INVALID` 条件补 `!f.category` | **+2** |
| **P1-3（I1）** | `.scratch/knowledge-base-deletion/spec.md:201` | 「该库文档不再出现在检索范围」移入 `## Out of Scope` 并登记不可观测原因（检索范围 UI 0 命中、临时库文档数 0）；覆盖证据改由 `route.test.ts`（7/7）与 `processor.test.ts`（8/8）承担 | 0（spec +1 LOC / +531 B） |
| **P1-4（N1）** | `spec.md:155-170`；`.claude/skills/to-spec/SKILL.md:83`；`.claude/skills/setup-qa-workflow/templates/to-spec/SKILL.md:83`；`templates/skill-customizations.md:10`；`.claude/skills/qa-test-planner/SKILL.md:25`；`qa-vnext2-contract.test.mjs:83-89` 与 `:148-152` | 删锚点要求 + 补「不得要求 `// @spec(US-x)` 锚点」正向条款 + 契约 `legacyTokens` 各补 `'@spec('` | 0（测试 +2 token） |
| **P1-5（N4）** | `spec.md:168`；`scripts/tc-kb-delete-mobile.mjs:73` | 修悬空「见下方 VisualTarget」；把被证伪的根因注释改为已证实根因 | 0 |
| **P1-6（I3/I5/I9/S9 + S2/S8 残余）** | `spec.md:169,199`；`docs/agents/qa-workflow.md`（阶段 4 输出契约 + 阶段 5 调用形态 + 阶段 7 复用语义）；`templates/qa-workflow.md`（镜像）；`qa-protocol.md`（write 兜底）；`qa-test-planner/SKILL.md`（阶段 3B 作用域说明） | 文档事实订正 | 0 |

### 6.3 核心 4 模块 LOC / 正则净影响（契约同口径）

口径：`qa-vnext2-contract.test.mjs:42`（`src.split('\n').length - 1`）、`:20-30`（TS AST 正则）、`:60-61`（`totalLoc <= 2000`、`totalRegex < 50` ⇒ 上限 49）。

| 模块 | 基线 LOC | 基线正则 | 改动后 LOC | 改动后正则 |
|---|---:|---:|---:|---:|
| `tooling/scripts/qa/cli.mjs` | 143 | 0 | 144 | 0 |
| `tooling/scripts/qa/core-git.mjs` | 392 | 5 | 392 | 5 |
| `tooling/scripts/qa/falsify.mjs` | 809 | 21 | 812 | 21 |
| `tooling/scripts/qa/review-once.mjs` | 561 | 8 | 576 | 8 |
| **合计** | **1,905** | **34** | **1,924** | **34** |
| **净影响** | | | **+19** | **+0** |
| **对红线余量** | 95 / 15 | | **76 / 15** | — |

冻结判据 F3 校验：净增 **+19 ≤ +20**、新增正则 **0** → **满足**。其中封存补丁 **+9** 为原型实测合成，N2/N8/N9 合计 **+10** 是按落点的最小估算；F3 缓冲仅 **1 LOC**，实施期必须同时用 A1 的 `totalLoc <= 2000` 与 F3 双门禁复核。延后项 N3（≈+5）不计入本轮。

> **被否决的两个对照值**：canonical-plan 的 `+17 → 1,922`（= C3 + stdout 折叠，折叠已被否且缺 N2/N8/N9）；canonical-facts 的 `1,973 / 36`（= C3 + 附录 + stdout 折叠三补丁同时采纳的**反事实叠加**）。二者都不是本报告的推荐方案。

### 6.4 自动验收标准（实施期执行）

| ID | 命令 / 断言 | 期望 |
|---|---|---|
| A1 | `node --test tooling/scripts/__tests__/qa-vnext2-contract.test.mjs` | **5/5 pass**，核心 1,924 LOC / 34 正则 |
| A2 | `node --test tooling/scripts/__tests__/qa-vnext3-union.test.mjs` | **8/8 pass**（仓库根原位基线即 8/8；`/tmp` 隔离副本的 1 条失败是环境差异） |
| A3 | `qa cli.mjs review <feature> --seal --nonce <uuid> --host <host> --file review.json`（已有凭据、无 `--reseal`） | 退出码 **1**，stderr 含 `RESEAL_REQUIRED` |
| A4 | 同上追加 `--reseal` | 退出码 **0**，stdout 含 `QA_REVIEW_RECEIPT:<codeTreeOid>:<sha12>` |
| A5 | `jq -r '.supersedes' <feature>/review.source.json` | = 首次封存的 `reviewSha256` |
| A6 | `jq -r 'select(.type=="review_seal")\|.reviewSha256' <feature>/_qa/events.jsonl \| wc -l` | **2**（两条均带 sha，第二条带 `supersedes`） |
| A7 | 篡改 `review.json` 后 `qa cli.mjs ship <feature>` | `REVIEW_INTEGRITY_FAILED` |
| A8 | `jq -r '.runtimeDepsOid' <feature>/review.source.json` | **非空**，且与 ship 时 `finalRuntimeDepsOid` 一致 |
| A9 | 审查后修改 `packages/storage/src/index.ts` → 重跑 check → `ship` | **阻断**（运行时依赖树漂移不得静默 READY） |
| A10 | `jq -e '.lastCheck.cacheHit != null' <feature>/_qa/state.json` | `true` |
| A11 | 提交一份**缺 `category`** 的 `review.json` → `--seal` | 退出码非 0，stderr 含 `FINDING_INVALID` |
| B1 | `awk '/主链路断言/{f=1} f&&/检索范围/{print}' <feature>/spec.md \| wc -l` | **0** |
| B2 | `awk '/## Out of Scope/{f=1} f' <feature>/spec.md \| grep -c '检索范围'` | **≥1**（含登记原因） |
| B3 | `grep -c '@spec(' <feature>/spec.md` | **0** |
| B4 | `grep -c '见下方 VisualTarget' <feature>/spec.md` | **0** |
| B5 | `grep -c '不会把指针事件投递' <feature>/scripts/tc-kb-delete-mobile.mjs` | **0** |
| B6 | `grep -c "'@spec('" tooling/scripts/__tests__/qa-vnext2-contract.test.mjs` | **2** |
| B7 | `grep -c '^QA_PROBE ' <feature>/_qa/logs/browser-kb-delete-*.log` | 桌面 9 / 移动 6，**日志字节不变** |
| B8 | `route.test.ts` / `processor.test.ts` 变异击杀 | 仍为 **7/7** 与 **8/8**（服务端覆盖未被削弱） |
| B9 | **负向验证**：临时在任一 `.claude/skills/` 写入 `'@spec('` → 重跑 A1 | 必须 **FAIL**，随后回滚 |
| C1 | `qa cli.mjs check <feature> \| jq -e 'type=="object" and (keys\|length)==13'` | `true`（**不做 stdout 折叠**，保持单个合法 JSON） |
| C2 | `qa cli.mjs check <feature>`（一次捕获完整输出，禁止 `head`/`tail` 截断后解析） | 13/13 顶层键可解析 |

---

## 7. 跨代演进曲线、历史防倒车与解冻触发条件

### 7.1 跨代曲线（核心 4 模块体量 / 关键代价）

| 节点 | 形态 | 核心引擎 | 关键代价或失效点 |
|---|---|---:|---|
| Schema 4 | 18 模块证据绑定 | **13,123 LOC / 825 正则** | 阶段 6 占活跃墙钟 50%–85%；87.2% 重复命令税 |
| Schema 5 | 四原语（ADR-0075） | 3,341 LOC / 132 正则 | **未验收即被取代**：实跑 134.2 min、账本 3.54 MB、缓存 0% 命中 |
| Schema 6 | 零台账（ADR-0077） | 1,580 LOC / 36 正则 | 靶 A 单轮 5.22 min（−96.1%）；`_qa/state.json` 3.3 KB |
| Schema 6 + ADR-0081 | 加固修订 | 1,999 LOC | **2,000 余量归零** |
| Schema 6 + ADR-0085 | 热修 | **2,011 LOC** | **击穿 2,000 契约红灯**（同 `781ad682` 快照） |
| **Schema 7** | ADR-0089 双树 OID + 声明式探针 + 单一折叠包 + 废除微复核 | **1,905 LOC / 34 正则** | 唯一显式缺口：未在真实全栈重跑历史整需求 |
| **Schema 7 + 本轮止血** | 增量修订（拟 ADR-0091） | **1,924 LOC / 34 正则** | 余量 76 / 15 |

出处：`/tmp/qa-schema7-retro/history-primary-sources.md` §3（曲线 1）、`canonical-facts.md:93-99`。

### 7.2 历史防倒车清单（不得回潮的已证伪做法）

| 做法 | 历史处置 | 出处 |
|---|---|---|
| 加门禁但未撤除坏抽象（Schema 5 账本范式） | **未验收即被取代**；3.54 MB 账本 / 缓存 0% / r2 1.9× | A1 #6 |
| 散文计划与逐行对账台账 | Schema 6/7 **正式废除** | A2 #24 |
| `@spec(US-x)` 注释锚点要求 | ADR-0081 拍板 5A **明文废除**（全仓命中率 0） | A2 #16 |
| 基线锁定豁免机制 | 破坏式收口时**整个撤除** | A2 #19 |
| 独立微复核（`--seal-micro`） | 收益倒挂（25m02s / 59 次调用）→ Schema 7 废除 | A1 #15 |
| 静态导入闭包继承（ADR-0068） | 实测 **0/62** 命中 → 退役 | A1 #1 |
| 复活基线豁免 / 新造例外台账 / 把宿主怪癖写进引擎契约 | 本轮 B 类判定 | 本报告 §4 |

### 7.3 解冻触发条件（量化、机验；任一成立即**重新评估**，不自动立项）

| ID | 触发条件 | 阈值 | 当前值 |
|---|---|---|---|
| U1 | 同类缺陷跨 ≥2 个真实特性复现，且修复需改**事实源/存储/执行模型** | ≥2 特性 | 未观测 |
| U2 | 同等改动规模下独立审查墙钟 > 60 min 且**不可归因于模型生成** | >60 min | 23.3 min，99.8% 为模型生成，R²=0.9949 |
| U3 | 命令槽缓存命中率 < 0.5 **且** 同树重跑 > 3 次 | 命中率 <0.5 | 0.3158（38 请求 / 12 命中） |
| U4 | 审查包外部读率 > 35% **且** 扩大包体被证明不可行 | >35% | 27/35 源于范围排除（77.1%） |
| U5 | 引擎自耗占活跃窗 > 15% 或引擎桶 > 10% | >15% / >10% | 2.924% / 4.525% |
| U6 | 同一特性 ≥5 份红灯证据但回执 READY 且不汇总红灯 | ≥5 份 | `feishu` 8 份 browser 日志 exit=1（性质不可证实） |
| U7 | 引擎预算余量连续两个迭代为负 | 连续 2 次 | 未观测（本轮后余量 76） |
| U8（新增） | Schema 7 在真实 Next.js + `ego-browser` + DB 全栈下重跑历史整需求暴露端到端失败 | 真实特性重放 | 未做（唯一显式验证缺口） |

**N7（跨包证据白名单附录）转为未来候选的三条触发条件**：① 出现**前瞻性**（非 hindsight）的有界片段白名单生产者；② 真实二次审查证明 3/3 真阳性不回退（只读包最坏推演为 3/3 → 1/3）；③ 评估「包体 ×2.7 对漏检率/注意力」的影响。三条全满足才重新评估。

---

## 8. 仅两项待用户拍板（实验无法裁决的产品/投入偏好）

### U1 · 是否保留独立审查（20+ 分钟）换 3/3 真阳性

| | 实测 |
|---|---|
| 收益 | 独立审查 1 次 3 条 findings（1 blocking + 2 high-risk），双向可证伪后真阳性 **3/3**、假阳性 0（`ship-receipt.json → fixVerifications`：F1/F2 变异击杀 7/7、F3 8/8，`unresolvedForHuman: []`，`verdict: READY`）。同期 `qa check` 全绿 + 变异 20/20 击杀时，F1（DELETE 返回 500、库根本删不掉）仍完整存活 → **自动门禁对这 3 条的先发现率 0/3** |
| 代价 | `task` 阻塞 **1,432.034 s（23.9 min）**，占活跃窗 **25.009%**；其中 **99.8%** 是模型生成（`gen = 3.1358 s + 0.006546 s/token`，R²=0.9949，n=32），**工具真实执行 ≤1.842 s（0.13%）** |
| 取舍 | 保留 → 接受 25% 活跃窗占用；放弃 → 接受「3 条 findings 先发现率归零」，且缺失型缺陷**无任何自动兜底**（本轮已拒绝新增单点 AST 规则） |
| 上限 | 四类反常全消的全局 Amdahl 投影仅 **1.0151×–1.1155×**（对活跃窗影响 1.4%–10.4%） |

### U2 · 是否专项投入优化审查子代理（而非 QA 引擎）

| | 实测 |
|---|---|
| 收益（可归因部分） | 即使 QA 引擎压到 0，独立审查仍占 **26.19%**，是真正的串行残余；子代理内可归因浪费 = `review.json` 整段重写 **212.4 s（15.2%）** + 双 OID 追查 **143.8 s（10.3%）** = **356.2 s（25.5%）** |
| 代价/风险 | ① 注入 `write` 工具**有质量代价**：write 版 findings 缺 `category`，而契约要求必填、`seal` 又不校验 → 反而封存一份契约不符且抓不到的产物；② 子代理侧**无可注入的机械杠杆**（99.8% 是模型生成），无对照实验，收益上界**未证实**；③ 对照地，QA 引擎自耗 167.4 s 的加速比上界仅 **1.0301×**（全压到 0 也只有 1.0474×） |
| 建议顺序 | 先做本轮 P1-4/P1-6（协议与文档侧，0 核心预算，直接命中 212.4 s + 143.8 s 两项浪费的**成因**），再评估是否值得为审查子代理做专项优化；**不建议**把预算投在 QA 引擎自身耗时优化上 |

---

## 附录 A · 证据文件清单

| 用途 | 路径 |
|---|---|
| 终审分类与止血方案（权威） | `/tmp/qa-schema7-retro/canonical-decisions.md`、`canonical-decisions.json` |
| 数字口径（权威） | `/tmp/qa-schema7-retro/canonical-facts.md`、`canonical-facts.json` |
| 并行会话的**被否决**中间方案 | `/tmp/qa-schema7-retro/canonical-plan.md`（+17→1,922）、`action-plan.md`（1,964，§0.4 已裁决） |
| 一次性只读解析脚本 | `/tmp/qa-schema7-retro/parse_artifacts.py`、`build_comparison.py` |
| 原始测量 | `/tmp/qa-schema7-retro/evidence.json`、`engine-budget.json`、`amdahl.json`、`t3-analysis.json`、`drift-findings.json` |
| 跨代对比 / 兑现率 / 历史 | `/tmp/qa-schema7-retro/schema-comparison.md`、`adr-fulfillment.md`、`history-primary-sources.md` |
| 分诊与战略 | `/tmp/qa-schema7-retro/triage.md`、`strategic-verdict.md`、`review-bottleneck.md` |
| 原型实测 | `/tmp/qa-schema7-retro/prototype-{seal,stopgap,browser,gates,missing-gate,package,package-patch}.md` + 同名 `.json`/`.mjs` |
| 仓库原始产物 | `.scratch/knowledge-base-deletion/{_qa/state.json,_qa/events.jsonl,_qa/review-package.md,review.json,ship-receipt.json,_qa/logs/*.log}` |
| 仓库源码（机制权威） | `tooling/scripts/qa/{cli,core-git,falsify,review-once}.mjs`、`tooling/scripts/qa-rules.mjs`、`tooling/scripts/qa-browser-helper.mjs`、`tooling/scripts/__tests__/qa-vnext2-contract.test.mjs` |
| 历史一手来源（带行号转引） | `docs/adr/0089-qa-workflow-vnext3-unified-redesign.md`、`docs/plans/2026-12-10-qa-workflow-vnext3-unified-redesign.md`（仅条款行） |

## 附录 B · 口径白名单（引用时必须带口径）

| 量 | 口径 | 值 |
|---|---|---|
| 引擎 LOC | `src.split('\n').length - 1`（契约 `qa-vnext2-contract.test.mjs:42`） | 1,905（基线）/ 1,924（推荐方案） |
| 引擎正则 | TS AST `isRegularExpressionLiteral` + `new RegExp`（`:20-30`） | 34（上限 49，余量 15）；**旧启发式 45→60 不可相减** |
| 引擎桶耗时 | `cli.mjs` 父调用墙钟，18 次调用 | 259.094 s（活跃 4.525% / 日历 0.762%） |
| 引擎自耗 | 父调用墙钟 − 委派命令时间窗**并集** | 167.4 s（活跃 2.924%）；委派真实工作量 91.901 s |
| `check` 委派并集 | cmd 事件窗口 `[at − durationMs, at]` 的并集 | 64.2 s（**不得使用 108.7 s 的加法拆解**） |
| 活跃交付窗口 | 五桶并集 + 用户指令间隔 | 5,726.02 s |
| 日历窗口 | 23:14:39 → 2026-12-11 08:41:30 | 34,010.347 s |
| T3 模型生成 | 回归外推（`gen = 3.1358 s + 0.006546 s/token`，R²=0.9949，n=32） | 1,396.8 s（99.8%） |
| T3 工具执行 | 直接测量（bash）/ 上界（read） | 1.101 s / ≤0.741 s |
| 审查包字节 | 各自特性**归档**的 `_qa/review-package.md` | kb 23,509 / feishu 85,870 / svs 180,482 |
| 命令槽缓存命中率 | 命中 = 槽位请求但未产生 cmd 事件 | kb 0.3158（38/12）；**跨特性不可重建** |
| 外部读成因 | 35 条真实读请求 | 范围排除 27（77.1%）/ 折叠诱发 8（22.9%） |

## 附录 C · 未证实清单（不得以推测补齐）

1. **计划头条效率数字**（−44.2%~52.4%、−69.6%~69.7%、−96.6%、14.1×/7.7×、2/10→8/10、388.8/237.3 ms）：唯一原始来源 `/tmp/qa-vnext3-unified/`、`/tmp/qa-vnext3-proto/`、`/tmp/qa-proto-hy4/` 三个原型目录**已不存在**（`ls -d` 实测），今天既不可复现也不可证伪。
2. **kb 单次 `check` 总耗时**：`check` 事件不记 durationMs；可证替代量为 T1 转录父调用墙钟合计 193.45 s 与 cmd 事件耗时合计 108.8 s。
3. **模型 API 服务端排队 / 限流与本地生成时间不可分离**（每回合 3.13 s 固定开销内含排队与 prefill；回归仅 32 回合）。
4. **主会话 179 次无埋点调用的模型生成时间**不可还原（另有 2 次 `task_output` 的 dispatch 延迟为负值 −65.33 s，属记录异常）。
5. **跨夜 27,805.482 s（占日历窗 81.756%）的性质**不可判定（会话关闭 / 用户离开 / 休眠三者不可区分）。
6. **0.9 缩放是否为 ego-browser/Chrome 版本稳定常量**：仅 1 会话 1 窗口尺寸（1811×940）测得；信箱内嵌 fit 模型残差 0.002 未独立复测。**不影响 S4 归类**（归类依据是「根因在宿主坐标空间与窗口几何」）。
7. **N7 的前瞻性白名单覆盖度、墙钟节省、以及更大包体对漏检率/注意力的影响**：未证实。
8. **N6 折叠对人工取数效率的实际改善**：未做对照实验（其自身已证明不能消除截断破坏）。
9. **独立审查 3/3 真阳性**为单特性单样本，不可外推为命中率；**U2 的可干预比例**无对照实验。
10. **`feishu` 8 份红灯 browser 日志**是迭代历史还是逃逸放行：不可证实；I6 中「doc/test 放行是否有意豁免」的规范依据亦未在可读文档中证实。
11. **历史 ADR/演进史结论**均为 `history-primary-sources.md` 的转引层级（该文件自述为关键词检索式核查、非全文通读）。
12. **引擎占比 2.15%**：无可复现来源，**不予采信**（§0.4）。
