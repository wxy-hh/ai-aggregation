# `/tools`（「我的工具」）最终优化清单与分窗口开发路线图

> **文档状态**：已确认最终方案（2026-12-22）
> **当前进度（2026-12-25 核查）**：**Phase 1 及 Phase 2 的 T5 已全量收口**——**T0**（3 个 QA 遗留死桩已删除并复核归零）、**T1**（`9bb4ac35`，`ship-receipt.json` `verdict: READY`）、**T2**（`ae257f64`，含 3 项审查建议补改，`ship-receipt.json` `verdict: READY`）、**T3 / T4 及 T5 面板项**（已提交本地 `master_agent` `8e8c00a1`，含 3 项快车道补改与直审修复，主包 `ship-receipt.json` `verdict: READY`）及 **T5 剩余项（cURL / AI 草稿 / `/chat` `@工具` 快捷点名）**（已提交本地 `master_agent` `6adf1cd5`，零 Prisma Migration，含 3 项审查建议补改，主包 `ship-receipt.json` `verdict: READY`）均已完成；**T6（语雀）已搁置、T7（飞书云文档）需求已对齐**（[ADR-0101](../adr/0101-feishu-docs-connector-first-and-ownership-transfer.md)，`spec.md` 待产出）；T7b、T8–T10 尚未开始。
> **架构基准**：已通过 `/grill-with-docs` 10 轮拷问对齐，跨任务硬边界以 [ADR-0100](../adr/0100-tools-workbench-evolution-and-boundary-alignment.md) 为准。
> **数据来源**：基于 `/swarm` 对 `http://localhost:3030/tools` 全部 5 项存量工具（4 个 Webhook + 1 个 MCP）、创建四入口及 `/chat` 可用工具面板的只读代码审计与 `ego-browser` 真实界面实测。
> **使用方式**：单独开开发窗口时，直接引用本文件 `@docs/plans/2026-12-22-tools-workbench-optimization-roadmap.md` 并粘贴文末对应任务的「启动 Prompt」。

---

## 一、 产品定位与边界（先定调，再动工）

为避免与现有能力互相打架，平台三类外部/工具能力明确分工如下：

| 模块 | 职责定位 | 典型能力 / 代码锚点 | 不做什么 |
| :--- | :--- | :--- | :--- |
| **内置工具** | 公开互联网信息检索与站内知识库读写 | `web_search`、`web_fetch`、`image_generate`、`knowledge_*` | 不再让用户在 `/tools` 重复配置天气/汇率等公开查询 |
| **`/channels`（消息渠道）** | 人与 AI 的**双向消息管道** | 飞书飞轮聊天、定时简报、远程审批、随手转发入库（见 [channels-workspace.tsx](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/channels/_components/channels-workspace.tsx)） | 不承载文档库写入、研发仓库读写等工作台工具 |
| **`/tools`（我的工具）** | **`web_search` 查不到、做不到的「私有系统读取 + 外部工作台写入」** | **语雀知识库**、**飞书云文档 / 多维表格**、**GitHub / Gitee**、**飞书/钉钉/企微富文本卡片**、自定义 Webhook / MCP | 不做低配 Postman，不与 `/channels` 重复造双向机器人轮子 |

### 用户主力生态锁定
- **知识沉淀双主力**：**语雀**（个人 `X-Auth-Token` 原生 Markdown，零审批最先落地） + **飞书云文档 / 多维表格**（复用 `/channels` 现有 [feishu-client.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/api/channels/_lib/feishu-client.ts)）。
- **团队协作与研发**：**飞书 / 钉钉 / 企业微信富文本卡片** + **GitHub / Gitee**。

---

## 二、 优先级与依赖拓扑总览（`T0` → `T10`）

```mermaid
flowchart TD
    T0["T0 前置清理 (人工 5min)<br/>删除/停用 3 个 QA 死桩"]

    subgraph P1["Phase 1：止血恢复信任 + 第一个高频爽点 (0 → 75分)"]
        T1["T1 [P0] Webhook 协议引擎修复<br/>bodyTemplate + 业务错误码守卫 + 三平台卡片/加签"]
        T2["T2 [P0] 可信反馈重塑<br/>带参 Dry-Run + 永久红标修复 + 日志/统计口径统一"]
        T3["T3 [P0+P1] 解除飞书短消息劫持<br/>+ MCP 假在线治理 / 死代码 / readOnlyHint / 日志抽屉"]
        T4["T4 [P1提前] Artifact 右上角<br/>「一键发送到我的工具」确定性直发动作栏"]
    end

    subgraph P2["Phase 2：主力私有读写生态 + 无感唤起 (75 → 90分)"]
        T5["T5 [P1] 创建流修复 (cURL/AI草稿)<br/>+ /chat @工具快捷点名 (单聊无感升维)"]
        T6["T6 [P2] 官方连接器 #1：语雀知识库<br/>已搁置（ADR-0101）"]
        T7["T7 [P2] 官方连接器 #2：飞书云文档<br/>复用 feishu-client 突破私密文档读写"]
        T8["T8 [P2] 官方连接器 #3：GitHub / Gitee<br/>+ 精选远程 MCP 目录"]
    end

    subgraph P3["Phase 3：主动高频场景飞轮 (90 → 100分)"]
        T9["T9 [P3] 扩展既有 CapabilityPack<br/>新增 3 个高频工作流能力包（不造新概念）"]
        T10["T10 [P3] 扩展既有 ChannelSubscription<br/>定时巡检 + 飞书远程审批闭环"]
    end

    T0 --> T1
    T0 --> T3
    T1 --> T2
    T1 --> T4
    T1 --> T5
    T7 -.->|T6 搁置| T6
    T7 --> T8
    T4 --> T7
    T3 --> T8
    T7 --> T9
    T8 --> T9
    T9 --> T10
```

### 执行排期与 QA 车道总表

| 顺位 | 任务 | 当前状态 | 阶段 | 优先级 | QA 车道 | Migration | 阶段 5 浏览器验收 | 前置依赖 | 可并行项 |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **T0** | 清理 3 个 QA 遗留死桩 | ✅ 已完成 | 前置 | **P0** | 零代码人工 | 否 | 否 | 无 | — |
| **T1** | Webhook 协议引擎修复、业务错误守卫与三平台卡片/加签 | ✅ 已完成 | Phase 1 | **P0** | 标准车道 | **是** | **是** | T0 | 可与 T3 并行 |
| **T2** | 带参试运行（Dry-Run）+ 永久红标修复 + 日志统计口径统一 | ✅ 已完成 | Phase 1 | **P0** | 标准车道 | 否 | **是** | T1 | 可与 T3 并行 |
| **T3** | 解除飞书短消息摘要劫持 + MCP 假在线治理与死代码/日志抽屉 | ✅ 已完成 | Phase 1 | **P0+P1** | 标准车道 | 否 | **是** | T0 | 可与 T1/T2 并行 |
| **T4** | Artifact 工作台右上角「一键发送到我的工具」动作栏 | ✅ 已完成 | Phase 1 | **P1（提前）** | 标准车道 | 否 | **是** | T1 | 可与 T2/T3 并行 |
| **T5** | cURL / AI 草稿修复 + `/chat` `@工具` 快捷点名 & 面板修整 | ✅ 已完成 | Phase 2 | **P1** | 标准车道 | 否（多 Header / 参数位置已暂缓） | **是** | T1 | 可与 T6 并行 |
| **T6** | 官方连接器 #1：**语雀知识库**（原生 Markdown 双向读写） | ⏸️ 搁置（ADR-0101） | Phase 2 | — | 标准车道 | 是 | **是** | T7 | — |
| **T7** | 官方连接器 #2：**飞书云文档**（接手定型连接器底座） | ✅ 已完成 | Phase 2 | **P2（首上）** | 标准车道 | **是** | **是** | T4 | — |
| **T7b** | 飞书**多维表格**追加记录（自 T7 拆出） | ⬜ 未开始 | Phase 2 | **P2** | 标准车道 | 待定 | **是** | T7 | 可与 T8 并行 |
| **T8** | 官方连接器 #3：**GitHub / Gitee** + 精选远程 MCP 目录 | ⬜ 未开始 | Phase 2 | **P2** | 标准车道 | 待定（需加凭证列） | **是** | T3、T7 | 可与 T7b 并行 |
| **T9** | 扩展既有 `CapabilityPack`（`ADR-0014`，新增 3 个高频场景） | ⬜ 未开始 | Phase 3 | **P3** | 标准车道 | 可选 | **是** | T7、T8 | — |
| **T10** | 扩展既有 `ChannelSubscription` & `channel-briefing`（`ADR-0095`） | ⬜ 未开始 | Phase 3 | **P3** | **慢车道** | **是** | **是** | T9 | — |

> **关键顺序逻辑说明**：
> 1. **T1 与 T3 无共享文件强冲突**，如你想加速可开 2 个窗口并行；
> 2. **T4（Artifact 一键发送）特意提前到 Phase 1**：它先定义统一的 `ArtifactDispatcher` 分发接口，Phase 2 的 T6（语雀）与 T7（飞书云文档）直接插拔注册即可；
> 3. **T6（语雀）排在 T7（飞书云文档）之前**：语雀用个人 `X-Auth-Token` 免企业审批且原生 Markdown 零格式损耗，最适合用来先定型「官方连接器」统一存储表与前端配置卡片，T7/T8 直接复用底座。
>    **（2026-12-25 已被 ADR-0101 取代）**：语雀个人 Token 为超级会员专享权益，用户决定不开通，T6 搁置，由 T7 定型底座。

---

## 三、 `T0`–`T10` 逐项实施规格（含精确代码落点与避坑点）

### T0：前置清理（人工 5 分钟 · 零代码）
- **操作**：登录 `http://localhost:3030/tools`，停用或删除以下 3 个 QA 遗留测试桩：
  1. `QA 回显工具`（`wh_qa_hitl_echo`，`cmvud9bpb000bziu4atgbdah6`）
  2. `cURL 导入工具`（`wh_repos`，`cmv248hff0023zixokp1ri72t`）
  3. `MCP · 受控测试服务`（`127.0.0.1:53918`，`cmwvtbr1700091yq85aexpvy1`）
- **价值**：立刻净化 `/tools` 页面与 `/chat` Agent 上下文中的无效噪声，避免测试桩抢占每轮 `AGENT_MAX_WEBHOOK_CALLS = 3` 配额。
- **当前状态（2026-12-22 已完成）**：已直接从本地数据库删除上述 3 个 QA 遗留测试桩（`WEBHOOK_DELETED: 2`、`MCP_DELETED: 1`），二次复核剩余数为 `0`。

---

### T1 [P0]：Webhook 协议引擎修复、业务错误码守卫与三平台卡片/加签
- **解决痛点**：钉钉官方模板协议 100% 必败；飞书官方模板（`plain_text`）同样必触发 `19002`；钉钉/企微 HTTP 200 包裹 `errcode !== 0` 全被误判为成功；缺飞书/钉钉加签与企业微信模板。
- **核心代码落点**：
  - [schema.prisma](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/packages/db/prisma/schema.prisma#L443-L467)：`UserWebhookTool` 新增可选字段 `bodyTemplate String? @db.Text`、`signingMode String?`（`'none' | 'feishu_hmac' | 'dingtalk_hmac'`）、`signingSecretEnc String? @db.Text`、`requiredKeyword String?`。
  - [agent-tool.schema.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/schemas/agent-tool.schema.ts)：补齐上述字段的 Zod 校验与模板 DTO。
  - [executor.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/lib/webhook/executor.ts#L411-L443)：
    - 支持 `bodyTemplate` 合法 **JSON AST 模板**渲染（保存时必过 `JSON.parse` 校验为 JSON 对象；执行期递归遍历节点，字符串叶子中的 `{{param}}` 按类型安全替换，整串恰为 `"{{param}}"` 且参数为 `number`/`boolean` 时保留原类型，否则经 `JSON.stringify` 统一转义，严禁裸拼字符串）；
    - `requiredKeyword` 采用**出站前本地校验阻断**（未命中时直接拦截并返回明确中文错误，绝不静默篡改正文，守住 `ADR-0041` 预览实发同源；同时在工具描述中提示模型主动包含关键词）；
    - 出站前按 `signingMode` 动态计算并注入飞书/钉钉 HMAC-SHA256 `timestamp` + `sign`；
    - 对 `isFeishuWebhookHost` 在 `bodyTemplate` 为空时统一输出飞书 v2 标准对象 `{"msg_type":"text","content":{"text":"..."}}`（兼容存量双重序列化字符串 `content` 自动 `JSON.parse` 解包）。
  - [feishu-digest.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/lib/webhook/feishu-digest.ts#L252-L294) & 新建通用 `webhook-provider-guard.ts`：
    - 抽离 `parseWebhookBusinessError(hostname, rawText)`，覆盖飞书 `code/StatusCode !== 0`（补齐 `19001`/`19002` 中文映射）、钉钉 `oapi.dingtalk.com` `errcode !== 0`（含 `310000` 关键词/加签/IP 错误、`300001/300005` Token 无效）、企业微信 `qyapi.weixin.qq.com` `errcode !== 0`；
    - 审计记录区分 `errorKind: 'business_error'` 与 `'http_error'`。
  - [tool-templates.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/tools/_components/tool-templates.ts#L14-L117)：放开模板字面量类型，修复 `feishu_bot` / `dingtalk_bot` 协议模板并升级支持 Markdown 富文本卡片，新增 `wecom_bot`（企业微信群机器人），显式声明 `requiresApproval: true`。
  - [tool-entry-modal.tsx](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/tools/_components/tool-entry-modal.tsx#L448-L470)：修复统一写死 `<Bot />` 图标与硬编码 `(string/必填)` 参数徽章，补充钉钉/飞书安全设置引导提示。
- **关键避坑点**：
  - `bodyTemplate` 绝不可裸拼字符串（防止引号/换行破坏 JSON 或注入字段），须先校验为合法 JSON 对象并在 AST 上做值级替换；
  - `signingSecretEnc` 复用现有 `encryptWebhookSecret` / `decryptWebhookSecret`，永不回显；
  - 必须在 `tool-templates.test.ts` 与 `executor.test.ts` 增加真实发包 Body 快照、`requiredKeyword` 缺失阻断与 `HTTP 200 + errcode: 310000` 判失败回归测试。
- **当前状态（2026-12-22 已完成）**：
  - 已提交本地 `master_agent`（`9bb4ac35`，未 push）：含 Prisma 迁移 `20261222120000_add_webhook_protocol_fields`（已同步本地库）、纯模块 `body-template.ts` / `webhook-provider-guard.ts`、协议 Schema / API / 执行器 / 三平台模板与抽屉 UI、14 组单测（219/219 PASS）、`qa check`（63/63 变异击杀、AST 0 问题）、阶段 5 `ego-browser` `B1`（5/5 核心探针通过）、单轮独立审查与 `F1`/`F2` 修复及全量交付构建；
  - 独立修复 QA 引擎 `review-once.mjs:479`（`7cf62ed8`）后，已重跑 `qa ship`（6/6 交付命令 PASS）并完成 `F3` 人工终审签章，`.scratch/tools-t1-webhook-protocol/ship-receipt.json` `verdict: "READY"`（`receiptSha256: e9e28b7c04dc066a51cf1ffb85386e5de4a9e2ad154ded26e33be487b8a0a6ac`）；
  - 提示：本地长驻 `localhost:3030` dev 进程需重启后才能加载新版 Prisma Client。

---

### T2 [P0]：可信反馈重塑（Dry-Run 试运行 + 永久红标修复 + 日志统计口径统一）
- **解决痛点**：`HTTP 405`/无效 Token 全绿报「连通成功」；两个月前的单次 500 永久亮红警；卡片顶部 `100%`，点开日志满屏 20 条红字「失败（调用失败）」。
- **核心代码落点**：
  - [executor.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/lib/webhook/executor.ts#L232-L277) 与 [test/route.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/api/agent-tools/%5Bid%5D/test/route.ts)：探测保留握手级语义，但分级返回状态——`2xx` 无业务错才标绿、`401/403/405` 标琥珀色警示（提示改用带参试运行）、`404/5xx` 标红。
  - 新增 `apps/web/src/app/api/agent-tools/dry-run/route.ts`：沿用配置期测试纪律，**不落 `WebhookToolCall` 审计表（`T2` 零 Migration）**，独立走 `agentToolsTest` 限流（10 次/分钟）；接收未保存草稿或已保存 `toolId`（编辑态可复用服务端密文凭证）+ 示例参数，复用 `executeWebhookTool` 全量 SSRF/加签/业务错误守卫，返回脱敏请求体预览、HTTP 状态码、耗时、业务错误判据与截断响应正文。
  - [tool-metrics.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/api/agent-tools/_lib/tool-metrics.ts#L82-L148)（局部修订 `ADR-0080 §2`，见 `ADR-0100`）：以向后兼容增量字段新增 `settledCalls`、`pendingCount`、`lastFailureAt`、`lastSuccessAt`；将 `skipped`（达单轮调用上限）移出失败率分子与告警判据；仅当 `lastFailureAt > lastSuccessAt` 时标记当前故障告警。
  - [tool-card.tsx](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/tools/_components/tool-card.tsx#L224-L254)：红/琥珀/绿状态诚实分级；统计拆显「已执行 X 次（另有 Y 次待确认）」；历史已恢复故障不再常驻亮红灯。
  - [tool-drawer.tsx](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/tools/_components/tool-drawer.tsx)：新增「带参试运行」面板，做到**眼见消息进群再保存**。
  - [tool-logs-drawer.tsx](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/tools/_components/tool-logs-drawer.tsx#L255-L313)：修复仅区分 `success`/`blocked` 的缺陷——`pending_approval` 渲染琥珀色「待确认（未出站）」，`skipped` 渲染灰色「已跳过（达上限）」。
- **验收标准**：`POST httpbin` 探测 `405` 不再显示绿色「连通成功」；钉钉/飞书试运行错误 Token 显式提示业务错误原因；`wh_feishu_bot` 连续成功后卡片无红警；`skipped` 不拉低成功率或误亮红灯；日志抽屉零误标红叉。
- **当前状态（2026-12-25 已完成）**：
  - 已提交本地 `master_agent`（`ae257f64`，未 push）：含纯模块 `tool-metrics-view.ts`、零落库 `POST /api/agent-tools/dry-run`（独立限流与同 Origin 密文复用守卫）、握手三态分级、局部修订 `ADR-0080 §2` 指标聚合与日志/卡片/抽屉 UI、以及交付后快车道 3 项审查建议补改（`payload_too_large` 中文映射、`tool-drawer.tsx` 头部注释同步、`tool-metrics.ts` `${SKIPPED}` 参数化）；
  - 验收记录：13 组 Vitest 单测（196/196 PASS）、`typecheck` 与 `lint` 0 错误；T2 主包 `qa check`（62/62 变异击杀、AST 0 问题）、阶段 5 `ego-browser` `B1`（9/9 探针通过）、单轮独立审查 `0 finding`，`.scratch/tools-t2-dryrun-metrics/ship-receipt.json` `verdict: "READY"`（对应补改前快照 `f3969d08`，`receiptSha256: dccee8e41f15526f2225821840d1301744ed335e37b536174dff218e0d27e153`），交付后 3 项补改已走快车道独立直审 `0 缺陷`。

---

### T3 [P0+P1]：解除飞书短消息摘要劫持 + MCP 假在线治理、死代码补齐与日志抽屉
- **解决痛点**：用户发一句精确待办/告警被飞书强制改写成「3~5 条摘要」且无上文直接拒发；离线 MCP 仍绿标「发现成功」混入 `/chat`；MCP 卡片缺开关/清除凭证/日志；工具抽屉安全警告重复 7 遍。
- **核心代码落点**：
  - [user-webhook.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/api/chat/_lib/agent/tools/user-webhook.ts#L35-L129) 与 [agent-runner.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/api/chat/_lib/agent/agent-runner.ts#L534-L625)（局部修订 `ADR-0088`，见 `ADR-0100`）：
    - **受控双模分流**：更新工具提示词引导短通知/告警直填原话、转发长报告或工作台产物时留空正文；当模型传入非空短文本（`<= 500` 字）且通过 `SENDER_SIDE_TERMS`、悬空配图语与非极简占位符守卫时，**保留精准原话**直入审批预览（依托 `ADR-0092` 预览与发前就地编辑把关；跳过额外非流式 `generateText` 往返的延迟改善按机制描述，留待实现期对照用例验证）；正文留空、超 500 字或命中内部词且存在 `feishuPushSource` 时走 `generateFeishuDigest`，两者皆无才硬阻止；兼容 `T1` `bodyTemplate` 卡片载体。
  - [tools-workspace.tsx](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/tools/_components/tools-workspace.tsx) 与 [channels-workspace.tsx](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/channels/_components/channels-workspace.tsx)：增加简洁互导文案（单向推送外部协作群用 `/tools`；个人双向助手、扫码绑定、定时简报用 `/channels`）。
  - [mcp-servers-section.tsx](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/tools/_components/mcp-servers-section.tsx#L163-L235)：
    - 卡片绑定已写好却未接线的 `handleToggleEnabled`（`isActive` Switch）；
    - 编辑抽屉补齐注释已承诺的「清除凭证」按钮；
    - 列表返回并展示 `已启用 X / Y 个工具`；
    - 新增服务器并完成首次发现成功后，**自动滑出 `McpToolsDrawer`** 引导勾选白名单。
  - [mount.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/lib/agent/mcp/mount.ts#L65-L97) & [serializer.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/api/mcp-servers/_lib/serializer.ts#L34-L84)（严守 `ADR-0064 §5`）：聚合最近发现/调用健康态，失败/离线在工作台与 `SessionToolsPanel` 诚实标红「连接异常」并提供一键重测与 `isActive` 开关；**不做跨运行自动熔断屏蔽**。
  - [mcp-tools-drawer.tsx](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/tools/_components/mcp-tools-drawer.tsx#L161-L241)（严守 `ADR-0064 §2–§3`）：渲染已入库的 `annotations.readOnlyHint` / `destructiveHint` 徽章并注明「服务方声明」；将重复 7 遍的警告合并为顶部单条说明；「一键启用全部只读工具」**仅批量加入白名单（受全局 8 工具上限约束，超限显式提示），绝不联动打开 `allowAutoExecute`**；免审仍须用户逐工具显式授权。
  - 新增 `apps/web/src/app/api/mcp-servers/[id]/logs/route.ts`：复用已落库的 `McpAuditRecord` 与现成零调用的 `sanitizeMcpAudit`（`serializer.ts:51-84`），补齐 MCP 调用统计、日志抽屉与受控单工具试运行。
- **当前状态（2026-12-25 已完成）**：
  - 已随 Phase 1 合并收口包提交本地 `master_agent`（`8e8c00a1`，未 push，零 Prisma Migration，未修改 `mount.ts`）：含 T3a 飞书短消息受控双模分流（局部修订 `ADR-0088`）、T3b `/tools` ↔ `/channels` 页头跨页互导、T3c MCP 健康态与计数聚合（`mcp-metrics.ts`）、`isActive` Switch、「清除凭证」、首次发现自动弹出工具抽屉、`readOnlyHint`/`destructiveHint` 服务方声明徽章与单条顶部安全警示、原子校验全局 8 工具上限的「一键启用全部只读工具」（绝不联动 `allowAutoExecute`）、`McpLogsDrawer` 日志抽屉与零落库受控单工具试运行（`dry-run/route.ts`，200 KB 超限 fail-closed）；
  - 交付后同步完成 3 项非阻断补改与快车道直审修复：刷新按钮 `44×44` 热区与 `pr-10` 防关闭按钮重叠避让、`dry-run` 透传 `signal: req.signal`、指标查询近 30 天时间窗口及按单台 `serverId` 并发独立 `take: 200` 配额（消除多服务器饥饿，单服概览 `take: 1000`）；
  - 验收记录：主包 23 组 Vitest（289/289 PASS）、`qa check`（`128/0` 变异击杀、AST 0 问题）、`ego-browser` `B1`/`B2` 双链路实测通过、单轮独立审查 `F1`/`F2` 修复 `VERIFIED`，`.scratch/tools-phase1-t3-t4-panel/ship-receipt.json` `verdict: "READY"`（对应补改前快照 `ecc24ce4`，`receiptSha256: 15e40275e660ee39c72d3babf664dffb382f874a04a3603ec6bb1bb5c9ac9061`）；3 项补改后 8 组单测（68/68 PASS）、`typecheck`、`lint` 与隔离 `.next-qa-build` 构建全部通过。

---

### T4 [P1 提前]：Artifact 工作台右上角「一键发送到我的工具」动作栏
- **解决痛点**：用户产出报告/表格/代码 Artifact 后，还要回到输入框打字求大模型调工具并走审批暂停；没有确定性高频出口导致 `/tools` 形同虚设。
- **核心代码落点**：
  - [artifact-workspace.tsx](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/components/chat/artifacts/artifact-workspace.tsx#L343-L405)：紧邻现有「沉淀至知识库」（ADR-0034）新增 **「发送到…」** 按钮/下拉菜单。
  - 新增 `apps/web/src/components/chat/artifacts/artifact-send-tool-dialog.tsx`：选中目标工具（飞书/钉钉/企微卡片，后续 Phase 2 自动出现语雀/飞书云文档）后展示渲染预览、支持微调标题/摘要，**弹窗确认即显式人审**，一键确定性直发。
  - 新增 `apps/web/src/lib/artifacts/dispatcher.ts`（统一分发注册表抽象，供 T6/T7 零改造插入）与**无状态** `apps/web/src/app/api/artifacts/dispatch/route.ts`（现网无服务端 `Artifact` 表，对齐 `ADR-0034` / `ADR-0046` / `ADR-0078`：客户端提交 `{ artifactId, title, content, type, targetKind, targetId, overrides }`，服务端校验**目标工具/连接器归属与启用态**、限流与载荷上限，并写目标审计）。
  - **正文分流策略**：文档类连接器（T6/T7）投递完整 Markdown；群机器人 Webhook（飞书/钉钉/企微）在弹窗中用纯确定性规则（标题 + 章节/首段安全字节裁剪 + 发前可编辑）生成预览，超目标字节上限前硬拦截，坚守 0 LLM Token。
- **核心价值**：**0 额外大模型 Token、确定性直发、不中断对话流**；每次生成交付物都能自然拉动 `/tools` 的高频使用。
- **当前状态（2026-12-25 已完成）**：
  - 已随 Phase 1 合并收口包提交本地 `master_agent`（`8e8c00a1`，未 push）：含 `artifact-dispatch.schema.ts`、纯客户端安全模块 `dispatch-preview.ts`、服务端统一注册表 `dispatcher.ts`、无状态 `POST /api/artifacts/dispatch`（不新建服务端表、校验归属与启用态、0 Token 确定性裁剪与平台硬字节拦截、复用 `executeWebhookTool` 审计）、`ArtifactSendToolDialog` 预览编辑弹窗及 `ArtifactWorkspace` 右上角「发送到…」按钮（窄屏已补 `min-h-11 min-w-11` 热区并通过 `F1` 浏览器实测 `44×44`）；
  - 验收记录：同上合并包 `.scratch/tools-phase1-t3-t4-panel/ship-receipt.json` `verdict: "READY"`，`ego-browser` `B2` 实测覆盖桌面端预填/实时字节计数/超限禁发/真实直发及移动 390px 热区与零横向溢出。

---

### T5 [P1]：创建流进阶修复（cURL / AI 草稿）+ `/chat` `@工具` 快捷点名
- **解决痛点**：cURL 导入硬编码垃圾字段绕过非空校验且丢弃嵌套 JSON 与多 Header；AI 草稿丢弃 `headersGuide`；默认单聊看不见工具；`SessionToolsPanel` 仅露 2.2 项且截断名称。
- **核心代码落点**：
  - [parse-curl.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/lib/agent/parse-curl.ts#L27-L65)：取消硬编码 `'cURL 导入工具'` / `'由 cURL 命令导入自动生成'`；在预览区展示并要求语义化名称/描述（提供「一键 AI 补全描述」）；解除 `tool-drawer.tsx:189` `isManualCallName` 误锁死；嵌套 JSON 自动生成 `bodyTemplate` + 提取叶子参数；收紧 Header 优先级避免 `X-Idempotency-Key` 抢占 `Authorization`；支持 `--json`/`-G`/`--data-urlencode` 及提取 URL Query 参数。
  - [draft/route.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/api/agent-tools/draft/route.ts) & [tool-drawer.tsx](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/tools/_components/tool-drawer.tsx#L71)：接收并渲染 `headersGuide`；识别 `api.example.com` 等占位 URL 醒目提示替换；统一 `params` 上限为 20；补 Zod 校验、大小写 `method` 归一化与 LLM 失败降级提示。
  - 可选增强：Webhook 参数支持 `in: 'body' | 'query' | 'path'`（解决 `url-guard.ts:63` 将 `{owner}` 编成 `%7Bowner%7D`）与多 Header 加密数组。
  - [session-tools-panel.tsx](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/components/chat/session-tools-panel.tsx#L395-L540)：放宽限高消除 2.2 项局促滚动条；补齐 Webhook `(X/Y)` 计数与 `需审批` 徽标；修复 MCP `write_val...` 名称截断（双行布局）。
  - `apps/web/src/components/chat/chat-input.tsx`：在 `/chat`（**含默认单聊模式**）支持输入 `@工具名`——未敲 `@` 不预拉工具列表（守住 `ADR-0080` 限流余量），首次键入 `@` 懒加载已全局启用的 Webhook / MCP / 官方连接器工具；选中后**显式切换本会话进入 Agent 模式**（与 `ADR-0012` 一致）并附加强调用意图提示（仅可恢复本会话内被临时关掉的工具，绝不绕过全局停用、MCP 白名单或审批策略）；若 `AgentAdmission` 失败须显式报错，**禁止经 `x-agent-fallback` 静默降级普通对话**。
- **当前状态（2026-12-25 已完成）**：
  - **Phase 1 面板项**（已提交本地 `master_agent` `8e8c00a1`，未 push）：`session-tools-panel.tsx` 放宽分组限高、Webhook `(X/Y)` 计数与 `需审批` 徽标、MCP 双行防截断与「连接异常」红标（已通过 `session-tools-panel.test.tsx` 与 `ego-browser` `B2` 实测）；
  - **Phase 2 剩余 3 项**（已提交本地 `master_agent` `6adf1cd5`，未 push，零 Prisma Migration）：完成 cURL 导入修复（`parse-curl.ts` + `tool-prefill.ts`：去硬编码垃圾默认值、预览区语义必填与脱敏 AI 补全、解除 `isManualCallName` 误锁、嵌套 JSON AST `bodyTemplate` 与叶子提取、伪鉴权头黑名单与 3 级优先级、`--json`/`-G`/`--data-urlencode`/等号粘连与安全 GET Query 提取）、AI 草稿修复（`draft/route.ts`：Zod 校验、`method` 大小写归一化、参数上限统一 20、显式降级提示、`headersGuide` 透传渲染与实时占位 URL 琥珀警示）及 `/chat` `@工具` 快捷点名（`tool-mentions.ts` + `chat-input.tsx` + `chat-wire-contract.ts`：单聊未敲 `@` 零预拉、首次 `@` 懒加载并切 Agent 复用缓存、显式升维 Agent、上限 3 芯片与 `44×44` 热区、准入期硬拒绝且禁止经 `x-agent-fallback` 静默降级、预留前校验零扣费），并一并落实 3 项审查建议补改（候选点击解耦至 `onClick`、`fallbackRuleExtractor` 识别脱敏摘要、初始 Agent 模式挂载单测）；
  - **验收记录**：主包 `qa check`（`64/64` 变异击杀、AST 0 问题）、`ego-browser` `B1`/`B2` 双链路实测通过、单轮独立审查 `0 finding`，`.scratch/tools-t5-entry-at-mention/ship-receipt.json` `verdict: "READY"`（对应补改前快照 `d6873379`，`receiptSha256: 46943fd54826e34775c958ee44559c85bb9999079fb2b804bf9e2d134d6142d3`）；交付后 3 项补改已通过 `@repo/shared` 单测 `40/40`、`@repo/web` 4 组相关单测 `66/66`、`typecheck`、`lint`、`.next-qa-build` 隔离构建、`ego-browser` 真实鼠标点击冒烟及快车道独立单轴审查（`0 阻塞缺陷`）；
  - **暂缓项（2026-12-25 确认）**：可选增强（参数位置 `in: 'body' | 'query' | 'path'` 与多 Header 加密数组）已暂缓，留待 T6–T8 官方连接器原生承接。

---

### T6 [P2 · 首上]：官方连接器 #1 —— 语雀知识库（个人 Token 零审批 · 原生 Markdown）
> **已搁置（2026-12-25，[ADR-0101](../adr/0101-feishu-docs-connector-first-and-ownership-transfer.md)）**：[语雀官方文档](https://www.yuque.com/yuque/developer/api)写明个人 Token 是超级会员专享权益。以下规格保留备用，重启时需按 T7 落地的底座重新对齐。
- **为什么最先上**：用户主力之一；个人 `X-Auth-Token` 免企业审批；语雀 API v2（`https://www.yuque.com/api/v2`）原生支持 `format: 'markdown'`，无格式转换损耗；且负责定型 `/tools` 第三分区一级实体 **`OfficialConnector`（统一 `UserConnector` 存储表 + 审计 + `ArtifactDispatcher` 适配器，独立于 MCP 全局 8 工具白名单上限）**，后续 T7/T8 直接复用。
- **核心能力**：
  1. **极简配置**：在 `/tools` 新增「官方连接器」第三分区，粘贴个人 Token → 自动调 `GET /api/v2/user` 验证身份并拉取 `GET /api/v2/users/{login}/repos` 供勾选默认知识库（Token AES-256-GCM 加密存储，永不回显）；
  2. **Agent 双向工具**（`yq_*`）：
     - `yuque_search_docs`（检索个人知识库文档，默认只读免审）；
     - `yuque_read_doc`（读取私有文档 Markdown 全文，默认只读免审）；
     - `yuque_create_doc`（新建/更新文档，默认需审批）；
  3. **Artifact 直发**：自动挂载到 T4 右上角「发送到 → 语雀知识库」，支持选目标库与标题一键归档。
- **避坑点**：处理语雀 `429` 频控中文提示；文档 `slug` 唯一冲突自动追加短后缀；安全遵循 `url-guard` / 固定可信域名 `www.yuque.com`（支持可选企业空间自定义二级域名但须过 SSRF 校验）。

---

### T7 [P2]：官方连接器 #2 —— 飞书云文档 & 多维表格
> **当前状态（2026-12-25 已完成）**：已按 ADR-0101 完成实现与真机验收，独立审查 6 项缺陷修复并全部 `VERIFIED`，F7 人工终审已签章，`.scratch/tools-t7-feishu-docs/ship-receipt.json` `verdict: "READY"`（`receiptSha256: fce6b8d3d8c6ac960c72486a17a135cc6cf70fe402d3a8d02915b3eaaa9b1d3c`）。
> **以 [ADR-0101](../adr/0101-feishu-docs-connector-first-and-ownership-transfer.md) 为准（2026-12-25）**：本期接手定型连接器底座；只做读取与新建文档，多维表格拆为 T7b；只复用 `/channels` 绑定，不单独填凭证；新建文档转移所有权给本人；对话建文档正文留空时服务端取原文。下文与之冲突处作废。
- **核心复用**：复用仓库现有 [feishu-client.ts](file:///Users/weixiaoyu/Desktop/practice/AI-aggregation/apps/web/src/app/api/channels/_lib/feishu-client.ts)（`FeishuAppCredentials`、`tenant_access_token`、个人版租户 `21001` 与待审批状态校验），支持**直接复用 `/channels` 已绑定的飞书应用凭证**（亦可单独填凭证）。
- **权限边界（`ADR-0100`，采用 `tenant_access_token` 协作授权模型，不自建用户态 OAuth）**：
  - 读取私密飞书文档需用户先将该文档/知识空间共享给机器人（否则显式提示无权限）；
  - 新建/导入 `docx` 后，服务端须自动向绑定者 `open_id` 授予 `full_access` 权限（或写入用户指定的共享文件夹），避免应用名下文档用户自己打不开；
  - 配置界面须明确指引用户回飞书开放平台补勾 Scope（`docx:document`、`drive:drive`、`bitable:app`）并重新发布应用版本。
- **核心能力**：
  1. `feishu_read_doc`（在已共享给机器人的前提下读取私有飞书文档正文，默认只读免审）；
  2. `feishu_create_doc`（将 Markdown 创建为飞书云文档 —— 优先走官方 `docx` 转换/导入 API `import_tasks` 导入 `.md` 为 `docx`，**严禁手写脆弱 Markdown AST 转换器**，创建后自动给本人 `open_id` 赋权，默认需审批）；
  3. `feishu_bitable_append`（将结构化表格/论文卡片/待办线索追加写入多维表格，默认需审批）；
  4. 自动挂载至 T4 Artifact 右上角「发送到 → 飞书云文档 / 多维表格」。
- **避坑点**：保留个人版租户 `21001` 与缺权限错误码中文指引。

---

### T8 [P2]：官方连接器 #3 —— GitHub / Gitee 研发连接器 + 精选远程 MCP 目录（静态预设模板）
- **核心能力**：
  1. PAT 一键接入 GitHub / Gitee：读 Repo 文件 / PR Diff / Issue / Commit 列表（默认只读免审）；创建 Issue / 追加评论（默认需审批）；
  2. 在 MCP 板块引入**客户端静态配置预设模板**形式的「精选远程 MCP 目录」（严守 `ADR-0064 §1`：不含共享密钥、不做在线市场，仅收录支持 Streamable HTTP + 静态鉴权头的服务，完整走 SSRF/快照/8 工具白名单/默认审批门禁）；
  3. **协议边界锁定（`ADR-0100`）**：手填旧版 HTTP+SSE 端点握手失败时仅做精准中文协议不兼容识别提示，**不引入 SSE 传输桥接层，暂缓 OAuth 2.1**。

---

### T9 [P3]：扩展既有 `CapabilityPack`（`ADR-0014` · 不另造 `ToolRecipe` 平行概念）
> **待重新对齐（2026-12-25）**：场景 1、3 的语雀归档出口随 T6 搁置，T9 开工时再定替代出口。
- 扩展既有 `CapabilityPack`（支持声明推荐官方连接器前置状态引导 + 产物完成后的推荐 `ArtifactDispatcher` 出口），将 3 个围绕主力工具栈的新高频场景并入统一能力包矩阵：
  1. **网页 / 论文深读 → 语雀归档**：粘贴链接 → `web_fetch` 深度精读提取核心结论 → 一键写入语雀指定知识库；
  2. **深度调研成文 → 飞书云文档**：联网检索 + 多源综合生成 Artifact → 一键创建飞书云文档并推送群卡片通知；
  3. **GitHub / Gitee 本周动态 → 团队周报**：拉取本周 Commit/PR/Issue → 生成研发周报 Artifact → 同步群卡片与语雀归档。

---

### T10 [P3]：扩展既有 `ChannelSubscription` 与 `channel-briefing`（`ADR-0095`）
- **复用底座**：直接扩展仓库现有 `ChannelSubscription` 表与 `apps/worker` `channel-briefing` BullMQ 引擎（沿用结构化每日/工作日/每周周期、Postgres `nextRunAt` CAS 抢占、单用户 5 条上限与连续 3 次失败自动暂停），**不另建第二套定时调度表或 Worker**。
- **核心能力与安全红线（`ADR-0100`）**：允许订阅挂载 T9 能力包与只读连接器（如本周 GitHub/Gitee 动态）；**凡涉及外部写操作（归档语雀/飞书文档/发外部群），仍严守 `ADR-0041` & `ADR-0095`：定时产成结果后下发飞书远程审批卡，由用户在手机点击「批准执行」落盘/发群，不做无人值守静默外写**。

---

## 四、 单独开窗口开发：各任务直接可用的启动 Prompt

> 提示：每个新窗口开场只需复制对应段落粘贴发送，Agent 会自动按 `AGENTS.md` 的 QA 闭环先写 `spec.md` 与测试基线再编码。

### T1 启动 Prompt
```text
请读取 @docs/plans/2026-12-22-tools-workbench-optimization-roadmap.md 中的 T1 章节与 @docs/adr/0100-tools-workbench-evolution-and-boundary-alignment.md（决策 1），执行「Webhook 协议引擎修复、业务错误码守卫与飞书/钉钉/企微富文本卡片升级」。
先按 AGENTS.md 标准车道流程完成对齐并产出 .scratch/tools-t1-webhook-protocol/spec.md（含 Prisma Migration 方案、合法 JSON AST bodyTemplate 插值、requiredKeyword 本地阻断及真实发包 Body 快照测试接缝），等我确认后再编码。
```

### T2 启动 Prompt
```text
请读取 @docs/plans/2026-12-22-tools-workbench-optimization-roadmap.md 中的 T2 章节与 @docs/adr/0100-tools-workbench-evolution-and-boundary-alignment.md（决策 2），执行「带参试运行（Dry-Run，不落业务审计表）+ 永久红标修复 + 日志与统计口径统一（局部修订 ADR-0080）」。
先核实 T1 是否已合入，再按 AGENTS.md 标准车道流程产出 .scratch/tools-t2-dryrun-metrics/spec.md 并等我确认后编码。
```

### T3 启动 Prompt
```text
请读取 @docs/plans/2026-12-22-tools-workbench-optimization-roadmap.md 中的 T3 章节与 @docs/adr/0100-tools-workbench-evolution-and-boundary-alignment.md（决策 3、4），执行「飞书短消息受控双模分流（局部修订 ADR-0088）+ MCP 假在线诚实标红、死代码补齐与日志抽屉（严守 ADR-0064 双红线）」。
先按 AGENTS.md 标准车道流程产出 .scratch/tools-t3-feishu-mcp-ux/spec.md 并等我确认后编码。
```

### T4 启动 Prompt
```text
请读取 @docs/plans/2026-12-22-tools-workbench-optimization-roadmap.md 中的 T4 章节与 @docs/adr/0100-tools-workbench-evolution-and-boundary-alignment.md（决策 5），执行「Artifact 工作台右上角一键发送到我的工具动作栏」。
采用无状态 POST /api/artifacts/dispatch（不新建服务端 Artifact 表，校验目标归属），文档发全文、群机器人 0 Token 确定性安全裁剪，先设计好可扩展的 ArtifactDispatcher 抽象层；先按 AGENTS.md 标准车道产出 .scratch/tools-t4-artifact-dispatch/spec.md。
```

### T5 启动 Prompt
```text
请读取 @docs/plans/2026-12-22-tools-workbench-optimization-roadmap.md 中的 T5 章节与 @docs/adr/0100-tools-workbench-evolution-and-boundary-alignment.md（决策 6），执行「cURL / AI 草稿修复 + /chat 输入框 @工具快捷点名（懒加载 + 显式切换 Agent 模式，准入失败不降级）」。
注：SessionToolsPanel 面板修整项已随 Phase 1（8e8c00a1）完成，本窗口聚焦剩余 3 项；先按 AGENTS.md 标准车道产出 .scratch/tools-t5-entry-at-mention/spec.md 并等我确认后编码。
```

### T6 启动 Prompt（语雀）
```text
请读取 @docs/plans/2026-12-22-tools-workbench-optimization-roadmap.md 中的 T6 章节与 @docs/adr/0100-tools-workbench-evolution-and-boundary-alignment.md（决策 7），接入「官方连接器 #1：语雀知识库（个人 Token 原生 Markdown 双向读写 + Artifact 一键归档）」。
同时定型 /tools 第三分区 OfficialConnector（UserConnector 统一底座，独立于 MCP 8 工具上限）；先按 AGENTS.md 标准车道产出 .scratch/tools-t6-yuque-connector/spec.md。
```

### T7 启动 Prompt（飞书云文档 & 多维表格）
```text
请读取 @docs/plans/2026-12-22-tools-workbench-optimization-roadmap.md 中的 T7 章节与 @docs/adr/0100-tools-workbench-evolution-and-boundary-alignment.md（决策 7）以及 @docs/adr/0101-feishu-docs-connector-first-and-ownership-transfer.md，接入「官方连接器 #2：飞书云文档」（定型 UserConnector 底座与 /tools 第三分区；多维表格不在本期）。
复用 apps/web/src/app/api/channels/_lib/feishu-client.ts 的 tenant_access_token 协作授权边界（读取须先在文档里添加应用、建文档后转移所有权给本人、启用时申请并检查权限）并挂载 ArtifactDispatcher；先按 AGENTS.md 标准车道产出 .scratch/tools-t7-feishu-docs/spec.md。
```

### T8 启动 Prompt（GitHub / Gitee + MCP 目录）
```text
请读取 @docs/plans/2026-12-22-tools-workbench-optimization-roadmap.md 中的 T8 章节与 @docs/adr/0100-tools-workbench-evolution-and-boundary-alignment.md（决策 8），接入「官方连接器 #3：GitHub / Gitee 研发连接器 + 静态配置预设模板型精选远程 MCP 目录（严守 ADR-0064 §1：仅 Streamable HTTP + 静态鉴权头，SSE 仅报错提示，暂缓 OAuth 2.1）」。
先按 AGENTS.md 标准车道产出 .scratch/tools-t8-git-mcp-catalog/spec.md。
```
