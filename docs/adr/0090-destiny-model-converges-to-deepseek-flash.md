# 0090. 命理模型收敛为 DeepSeek Flash，删除豆包链路

* **编号**：ADR-0090
* **状态**：已接受
* **日期**：2026-12-26
* **决策者**：位笑雨（产品负责人）与 AI 结对收敛（经 grill-with-docs 逐项问答确认）
* **范围**：`master_mingli` 分支四学科的全部模型调用（报告生成与追问），含 `apps/web`、`apps/worker`、`packages/shared`

## 背景

ADR-0060 第 1 条把模型上游收敛为豆包（火山方舟）与 DeepSeek，各接口默认走豆包。代码里 DeepSeek 的默认模型名 `deepseek-v4-flash` 已被官方下线，目前由服务端临时路由到 `deepseek-flash`。产品负责人决定本分支此后只用 DeepSeek Flash。

## 决策

1. 唯一模型为 `deepseek-flash`，用于解读生成与全部追问，不向用户提供模型选择。
2. 调用走 DeepSeek 的 `/responses`。它支持 `json_schema` 结构化输出与 `reasoning.effort: none`。现有的 `/chat/completions` 适配只支持 `json_object`，并且可能返回空内容，撑不起现有报告接口依赖的结构约束。
3. 物理删除豆包链路：协议实现、`provider` 参数与字段、模型切换按钮、浏览器持久化项 `destiny-provider`、`ARK_*` 环境变量与相关文档表述。账本和用量记录里的历史模型名保留，不改数据库。

## 取代

* ADR-0060 第 1 条中「模型上游收敛为豆包（火山方舟）与 DeepSeek」，以及第 8 条中「模型供应商只写豆包和 DeepSeek」。
* `CLAUDE.md`、`PRODUCT.md`、`README.md` 里的同一表述，随实现一起改写。

依据：2026-12-26 产品负责人明确决策。

## 备选方案与代价

* **保留豆包代码、默认固定 DeepSeek**：留着无人调用的代码与测试，接口仍接受 `provider: 'doubao'`。放弃。
* **继续用 `/chat/completions`**：需要把 schema 写进提示词并处理空内容重试。放弃。
* **接受的代价**：以后换回或接第二家模型要重写；上线后某学科质量变差时只能回退代码。

## 后果

* `/responses` 尚未实际调用验证。实现的第一步是验证 `json_schema`、流式事件和 `reasoning.effort`。
* DeepSeek 把 `reasoning.effort: minimal` 映射为 `low`，思考模式仍然开启。星座报告与星盘问答现在靠 `minimal` 关闭思考，迁移时须改传 `none`。
* 换模型后的解读质量尚无证据。需要对四个学科做切换前后的对照评测才能下结论。
