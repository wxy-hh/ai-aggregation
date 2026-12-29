# 四模块功能测试缺口 1–4 补充测试报告（配额计费 / 八字合盘 / 约时档 / 故障注入）

- **测试日期**：2026-12-29
- **对应报告**：[2026-12-28-four-modules-functional-test-report.md](./2026-12-28-four-modules-functional-test-report.md) 第六节「未覆盖范围与测试限制」第 1～4 项
- **基线提交**：`d6e6aac7`（分支 `master_mingli`，测试全程 **0 生产代码改动**）
- **总结论**：**前 4 项补测全部通过**（4/4 `QA_PROBE ok: true`）。测试过程中未发现新的扣费错误或首屏耦合缺陷；有两点产品口径值得记录知悉（见各节「口径观察」）。
- **剩余未覆盖项**：仅余第 5 项「390×844 移动端真机软键盘完整触屏链路」（需实体手机环境）。

---

## 一、测试环境与隔离纪律

为保证普通非管理员计费测试与故障注入**零风险、不污染日常开发环境**，采用完全隔离的测试拓扑：

| 组件 | 配置 | 隔离与清理措施 |
| --- | --- | --- |
| 被测 Next.js 实例 | 端口 `3035`（`apps/web/node_modules/.bin/next dev -p 3035`） | 使用 `NEXT_DIST_DIR=.next-test-gaps` 独立构建目录，不读写主开发实例（`3032`）的 `.next`；测试结束后已停止进程并删除 `.next-test-gaps`（被 dev 自动改写的 `next-env.d.ts`、`tsconfig.json` 已恢复原状） |
| 故障注入 Mock 上游 | 本地 `http://127.0.0.1:39999`（`/responses` 端点） | 测试实例通过环境变量 `DEEPSEEK_BASE_URL=http://127.0.0.1:39999` 指向它（**未修改仓库 `.env` 或 `.env.local`**）；支持 5 种模式：`normal`（返回合规 Responses SSE，含 `usage: {input_tokens:320, output_tokens:88, total_tokens:408}` 与星语问答要求的 JSON schema 正文）、`http429`、`http500`、`hang`（挂起不回包直到连接关闭）、`drop-mid-stream`（发半句后掐断 socket） |
| 测试账号 | 脚本经 SQL 现场创建一次性普通账号（`role='user'`, `status='active'`，非 `admin`） | 每个场景独立配额账户，测试通过真实 `refresh_token` 轮换获取 `accessToken`；Playwright 用独立无头 Chromium + 独立 `BrowserContext`（不碰桌面 ego-browser 登录态）；跑完 `finally` 中删除 `quota_ledger_entries` / `quota_reservations` / `ai_usage_records` / `users`（级联清 `quota_accounts` 与 `refresh_tokens`），数据库零残留 |
| 脚本与截图归档 | `.scratch/fill-test-gaps-1-4/scripts/`（`test-gap-1-quota.mjs` ~ `test-gap-4-fault-injection.mjs` 与 `lib-isolated.mjs`） | 截图在 `.scratch/fill-test-gaps-1-4/screenshots/` |

---

## 二、缺口 1：普通非管理员配额预扣、结算、并发防护与额度耗尽 402

### 测试步骤与实测数据

1. **额度充足 + 首屏零扣费验证**
   - 创建 `role='user'` 普通账号，初始 `grantedUnits = availableUnits = 80,000`。
   - 连续调用四个首屏本地报告接口：`/api/destiny/report`（八字）、`/api/destiny/ziwei-report`（紫微）、`/api/destiny/astrology/report`（星座）、`/api/destiny/qimen/analyze/start`（奇门）→ **全部 HTTP 200**，`availableUnits` / `reservedUnits` / `settledUnits` 前后完全不变。
   - 发起一次正常八字追问 `/api/destiny/copilot`（`discipline='bazi'`）→ HTTP 200 `text/event-stream`，流内正常输出 `text-delta`。结算落库后：
     - `quota_reservations` 出现 1 条 `status='settled'` 记录：`estimatedUnits = 4,778`，**实际 `settledUnits = 408`**（正好等于 mock 返回的 `total_tokens = 408`）；
     - `availableUnits` 从 `80,000` 降至 `79,592`（扣减 408），`reservedUnits` 从预扣回退为 **0**，预估多扣的 `4,370` 已退回可用余额。
2. **相同幂等键重放（防重复调用模型/双扣）**
   - 首次请求带请求头 `idempotency-key: <固定UUID>` 成功后，用**完全相同的 `idempotency-key`** 再发一次同一追问：
     - 第二次返回 **HTTP `409`**，错误码 `REQUEST_ALREADY_PROCESSED`（设计为冲突而非 402），`availableUnits` 保持 `79,592` 分毫未变，未产生第二条结算扣费。
3. **并发超额请求（原子预留防超扣）**
   - 账号配额设为 `7,149`（单次预留估算约 `4,766` 的 1.5 倍），同一瞬间并发发出 **6 条**不同问题的追问：
     - 实测结果：`[200, 402, 402, 402, 402, 402]` —— **恰好 1 笔成功进入模型，其余 5 笔全部在预扣阶段被 402 拦截**；
     - 结算完成后：`availableUnits = 6,741`（只扣了成功那 1 笔的 408），`reservedUnits = 0`，数据库中仅 1 条 `settled` 预留记录，`availableUnits >= 0` 从未出现负数或超额结算。
4. **余额为 0（402）与首屏不受影响、前端全局弹窗**
   - 创建 `availableUnits = 0` 普通账号：
     - 直接调 `/api/destiny/copilot`（八字追问）→ **HTTP 402**，`code = "QUOTA_INSUFFICIENT"`，`error = "当前额度不足以处理本次请求"`；
     - 直接调 `/api/destiny/astrology/copilot`（星语问答）→ **HTTP 402**，`code = "QUOTA_INSUFFICIENT"`（在模型调用前拦截，mock 上游未收到请求）；
     - 调 `/api/destiny/report`（八字首屏）→ **HTTP 200** 正常返回命盘数据，`availableUnits` 仍为 0、`reservedUnits` 为 0。
   - **真实浏览器 UI 走查**：用该 0 配额账号在 1440×900 下登录页面 → 填本人姓名、阳历日期、选「北京 · 东城区」→ 点「开始测算」→ **本地首屏报告正常渲染** → 点右栏「AI 追问」打开抽屉 → 输入「请问今年运势如何」点「发送」→ 页面中央弹出全局 **《命理额度不足》Dialog**（含「我知道了」「查看我的额度」按钮），深毛玻璃遮罩正常覆盖背景（截图：`.scratch/fill-test-gaps-1-4/screenshots/gap1-quota-exhausted-dialog.png`）。

### 口径观察（非缺陷，供测试与开发知悉）
- 追问错误响应中：额度不足（`QUOTA_INSUFFICIENT`）返回 **402**；重复幂等键（`REQUEST_ALREADY_PROCESSED`）返回 **409**（`billingErrorResponse` 专门映射）。自动化测试断言时不要误把重复请求当 402 测。
- 模型上游返回 **HTTP 429/500** 时，各追问 handler 是在流内输出 SSE `error` 帧（HTTP 状态 200），**不会**把上游 429 透传为 HTTP 状态码（只有预扣配额不足才返回 HTTP 402/429）。

---

## 三、缺口 2：八字合盘（`bazi-compatibility`）全流程走查

### 测试步骤与实测结果

1. **API 契约与正反校验**
   - 合法双方资料（男 1992-08-16 09:30 杭州 / 女 1995-04-21 14:30 苏州，`relationType='romance'`）POST `/api/destiny/compatibility-report` → **HTTP 200**，`schemaVersion: 2`，包含 `romance / marriage / friendship / partnership` **四个视角**的完整本地报告，**普通用户配额 0 扣减**。
   - 反态：`consentConfirmed: false` → **HTTP 400**（提示未获得对方同意/参数校验失败）；`birthDate: {1995, 2, 31}` 不存在的日期 → **HTTP 400** 拦截。
   - 合盘追问接口 `/api/destiny/copilot` 传 `discipline: 'bazi-compatibility'` + `self` / `partner` 生辰（不依赖前端 report）→ **HTTP 200 SSE 流式回答**，服务端重算双方盘并按次计费。
2. **浏览器真实 UI 全流程（1440×900）**
   - 在八字表单填本人（小陈、阳历、杭州）→ 点「开始测算」出个人八字报告（0 配额消耗）→ 页面出现合盘入口卡「和 TA 测算缘分 · 开启八字合盘」。
   - 点击「开启八字合盘」进入「补充 TA 的出生信息」页 → 未填完时「生成你们的八字合盘」按钮正确置灰禁用（`disabled = true`）。
   - 填入 TA 称呼「小林」、公历 1995-04-21、手动展开出生时间填 `14时 30分`（注意：**合盘表单分钟只提供 `00 / 15 / 30 / 45` 四个刻钟选项**）、城市从弹层选「苏州」、勾选「我确认已获得对方同意」checkbox → 按钮变为可点，点击提交。
   - 合盘报告成功渲染：顶部显示双方姓名（小陈 × 小林）、「八字合盘」标题、`data-testid="compat-open-copilot"` 追问按钮可见（截图：`gap2-compat-report-ready.png`）。
   - 点击合盘追问按钮打开共享抽屉（顶栏自动带入「小陈 × 小林 · 当前聚焦：恋爱视角」，预设问题含「如何靠近 / 为什么误会 / 相处节奏 / 关系下一步 / 吵架怎么哄」）→ 输入「我们日常怎么相处更合拍？」发送 → 流式出字并完成回答（截图：`gap2-compat-copilot-answer.png`）。
   - 本地统一历史（IndexedDB `ai-history-db`）中**新增 1 条 `subType === 'bazi-compatibility'`、`schemaVersion: 2` 的档案**，可在命理档案中持久回看。
   - 全程该普通账号共发起 2 次有效模型追问（1 次 API + 1 次 UI），`settled` 预留恰为 **2 条**，累计扣减 `816` units，`reservedUnits` 归零。

---

## 四、缺口 3：星座「大约时段」区间采样稳定性实测

### 测试步骤与实测结果

1. **8 个约时档全矩阵接口验证**
   - 固定出生日期 1992-03-20、城市北京，遍历全部 8 个时段（`00:00-03:00` 至 `21:00-24:00`）调用 `/api/destiny/astrology/report` → **8 档全部 HTTP 200**，全部走本地星历区间采样返回确定性 JSON。
2. **采样稳定性与隐藏规则逐字段断言（含 3 次并发重算一致性）**
   - 选两类代表样本各**并发请求 3 次**：
     - **普通约时样本（`09:00-12:00`）**：3 次返回的核心 facts（行星落座、stability、四轴显隐、宫位显隐）**逐字节完全一致**（`identicalAcross3Runs: true`）；
     - **含行星跨星座时段（`15:00-18:00`，太阳在区间内跨过星座边界）**：3 次返回亦完全一致。其中 `sun` 被判定为 `stability: 'unstable'`，**`sign` 与 `degree` 均严格为 `null`（整颗隐藏，不取中点、不硬报某个星座）**；另有 2 颗行星为 `stability: 'signOnly'`（区间内跨整度但未跨星座），表现为 **`sign` 保留、`degree === null`（只报星座不报度数）**。
   - 对两组样本共同验证的结构安全约束全部通过：
     - `dataCompleteness === 'without-houses'`、`angles.ascendant.degree === null`、`midheaven.degree === null`、`factStability.angles.displayable === false`、`houses` 为空数组；
     - 全部 10 颗行星的 `house` **全部为 `null`**（不泄露伪宫位）；
     - `unstable` 行星 `sign` 和 `degree` 均 `null`；`signOnly` 行星 `sign` 非空且 `degree` 为 `null`。
   - 非法时段（`approximateSlot: '99:00-99:00'`）→ **HTTP 400** 拦截。
   - **配额零消耗**：以上全部接口请求前后账号 `availableUnits` 完全不变（首屏本地计算 0 AI 0 计费）。
3. **前端单屏表单 UI 走查**
   - 在合并后的单屏表单中：选日期 1992-03-20 → 精度点「大约时段」→ 点时段胶囊「15:00–18:00」→ 城市搜索并点选「北京」→ 点「绘制我的星盘」提交。
   - 报告页正常出盘，宇宙护照明确标注「约时 · 部分盘面范围不稳定 / **1992 年 3 月 20 日 · 约 15:00–18:00 · 北京 · 东城区**」（截图：`gap3-approximate-form-filled.png` 与 `gap3-approximate-result.png`），核心要素上方明示诚实边界提示：**「所选时段内四轴与宫位不稳定，已按无宫位范围展示——以下结论只基于区间内稳定的事实，不取中点、不补算。」**

### 口径观察（重要的产品行为事实）
- 对 23 天 × 8 档 = **184 个约时样本**做的离线预扫描显示，`dataCompleteness === 'with-houses'` 的数量为 **0**。原因是 `placementStability` 对四轴（上升、天顶）的「稳定」判据是**区间首尾落在同一个 1° 整数度数桶内**，而上升点每 3 小时走过约 30°～50°，因此 3 小时粒度的约时档在当前设计下**几乎恒为无宫位降级盘**（即使某些宫头恰好不换星座也过不了整度桶校验）。这与 ADR-0095 第 21/22 条「全采样一致才展示」的设计一致、行为诚实且稳定，但报告文案中「宫位仅当全采样一致才显示」在 3 小时档粒度下实际触发保留宫位的概率趋近于 0。本次仅记录事实供产品知悉，未改代码。

---

## 五、缺口 4：DeepSeek 超时 / 429 / 5xx / 断网故障注入与首屏降级

### 测试步骤与实测结果

| 故障模式 | 首屏本地报告（四模块 + 合盘共 5 个端点） | 追问接口表现（八字 / 紫微 / 奇门 / 星座） | 配额表现 |
| --- | --- | --- | --- |
| **上游 HTTP 429（限流）** | **5/5 全部 HTTP 200**，正常返回本地排盘结果；Mock 上游**命中次数 = 0**（首屏完全不调模型） | 四学科追问均收到流内中文错误帧 `{"type":"error","error":"模型服务暂时不可用，请稍后重试"}`（星语问答精确透传「**请求过于频繁，请稍后重试**」） | 4 家预扣记录**全部 `status = 'released'`、`settledUnits = 0`**，`availableUnits` 100% 退回故障前水平，`reservedUnits` 归零 |
| **上游 HTTP 500（服务异常）** | **5/5 全部 HTTP 200**，Mock 上游 **0 命中**，配额 **0 变动** | 四家追问均收到中文错误帧「模型服务暂时不可用，请稍后重试」（不透传上游英文堆栈或内部报错） | 全部 `released` 且 `settledUnits = 0`，余额完全退回 |
| **SSE 中途断流（模拟断网）**（先推 18 字再掐断 socket） | 本地报告不受影响（同属零模型链路） | - 八字：客户端先收到部分 `text-delta`（「根据你的盘面，当前阶段适合稳中求进，」），随后收到 `error` 帧与 `done`；<br>- 星座：收到部分 `text-delta`（「你的节奏更适合先稳」），随后收到 `error` 帧「问答失败，请稍后重试」 | 两路中断的预留记录均为 **`released`、`settledUnits = 0`、`quotaDelta = 0`**（已产出的半截文字也没有向用户收费） |
| **超时（`streamModel` 超时参数层）** | - | Mock 设为 `hang`（永不返回），直接调用生产 `streamModel({ timeoutMs: 400 })`：**耗时 403ms 准时抛出 `AbortError`**（AbortController 定时中断 fetch 生效） | 超时走同一条 catch `failed` 路径释放预留（与下方主动取消同源验证） |
| **客户端点击「停止生成」（在途慢/挂起请求主动取消）** | 主动停止前刚出的八字首屏报告正常（首屏 0 配额） | 上游 `hang` 时发起追问：抽屉正确出现 **`aria-label="停止生成"` 高对比按钮**；点击后请求中止、**发送按钮恢复可点**，不把半截空状态伪装成正常完成 | 该次预扣 `estimatedUnits: 4742` 最终记录为 **`status: 'released'`、`settled: 0`**，`availableUnits` 保持 `80,000` 分文未扣、`reservedUnits = 0`（截图：`gap4-stop-under-hang.png`） |
| **浏览器真实离线（`context.setOffline(true)`）** | 已加载的报告页在离线期间继续可读（四柱、乾造内容正常显示，不白屏不跳转） | 离线时不发起新的后台排盘崩溃 | 无配额变动 |

### 补充说明
- 八字追问路由超时上限写死为常量 `100,000ms`（星座 55,000ms），本轮按测试前与你确认的口径，**流超时直接测 `streamModel` 的真实 AbortController 超时机制**（403ms 实测 `AbortError`），路由层超时取消链路与失败释放则通过「客户端停止取消」和「上游中途断流」在完整路由上实测覆盖，未在测试里空等 100 秒。
- 八字流内错误帧后紧跟 `done` 帧的协议（见 `bazi/copilot.ts`），前端 `consumeChatResponse` 遇到 `error` 会抛错进入 `catch` 展示失败提示；即使后端流关了，本次额度也已由后端 `control.finish({ outcome: 'failed' })` 释放，用户不会为失败请求买单。

---

## 六、剩余未覆盖项（需真机环境）

- **功能报告第六节第 5 项**：`390×844` 移动端下四模块「触屏填表 → 出报告 → 开抽屉提问 → **手机原生软键盘弹起时输入框不被顶出屏幕/被遮挡**」完整链路。本轮已在此前验证 390×844 几何尺寸下表单吸底条与底部抽屉贴底均正确，但浏览器仿真无法模拟 iOS/Android 原生虚拟键盘的 `visualViewport` 挤压行为，建议安排在真机上做一次 5–10 分钟的手动验收。
