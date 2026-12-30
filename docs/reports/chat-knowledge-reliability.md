# 对话与知识库可靠性审计及分阶段方案

2026-12-28 · 工作树基线 `304b6268` · 历史审计与隔离实验 · 已补充静态核查和评测勘误

[30 项产品决策](../plans/2026-12-28-chat-knowledge-decisions.md)已确认。实施与验收依据[修订后的工程清单](../plans/2026-12-28-chat-knowledge-optimization-checklist.md)，本报告保留原实验和当时的备选项。下列补充核查没有重跑模型、队列或真实页面。

**先修复状态和证据错配。** 一次晚到的 v1 任务让 v2 显示就绪、切片数 1，实际可检索的 v2 切片数为 0。另一次实验中，数据库不可用和真实零命中都返回成功。此时提高召回率无法修复用户看到的错误状态。

在 25 题上，现有分块、混合检索与重排组合让 22/25 个目标事实进入上下文，14/20 道可答题答全且引对。隔离原型把两项提高到 25/25 和 16/20。**检索齐全后仍有 4 题失败**。同时调整空集处理和提示后，干净拒答为 5/5，答全且引对为 11/20。无示例组还缺少明确的输出角标语法要求，答全且引对为 1/20，不能据此推断单一改动的效果。建议先处理工程确定性，保留重排对照，暂停全局提示和阈值切换。

[25 题、原文与金标](../../tooling/eval/kb-audit/cases.ts) · [逐题结果](../../.scratch/kb-reliability/scored.json) · [数据库与故障结果](../../.scratch/kb-reliability/faults.json) · [浏览器记录](../../.scratch/kb-reliability/browser.json) · [复现入口](../../tooling/eval/kb-audit/bench.cts)

## 一、从真实入口定位断点

`apps/web/src/app/chat/` 和 `apps/web/src/app/knowledge/` 分别承载工作台，消息投影、归档、工具执行和检索散布在工作台目录之外。以下行号相对基线。表内“复现”指实际执行对应函数或隔离调用，“静查”指代码能走到的风险，出现频率尚待线上埋点。界面表现按渲染条件推断。原有会话工具面板的两处工作区改动未纳入实验。

### 上传、解析、索引和删除

|优先级与证据|触发条件、实际后果|代码位置|
|---|---|---|
|P0 复现|文件事务先标 Task completed，再 add。队列抛错仍 202 且承诺“已加入排队队列”。幂等重放会提前返回。本次只覆盖 Web 文件和 URL 两处队列投递，其他同步写路径见下文补充核查。URL 批量先落库再逐个入队，中途失败返回 500，剩余文档已存在。|`apps/web/src/app/api/knowledge-bases/[id]/documents/route.ts:144,264,285,305`；`apps/web/src/app/api/knowledge-bases/[id]/documents/url/route.ts:92,124,150`；`apps/worker/src/workers/maintenance.ts:34`|
|P0 复现与静查|页面只附 file。两个请求同时读到 v1，均写 v2，共用一个对象键和一个 jobId。新建同名文件也没有活动名称唯一约束。请求去重只按用户和 requestId，未核验库、内容、删除态。文件先于事务上传，数据库失败可遗留对象。|`apps/web/src/app/knowledge/knowledge-workspace.tsx:578`；上述文件上传路由 `122–189,217–247,296`；`packages/db/prisma/schema.prisma:134,713–741`；`packages/storage/src/index.ts:37,156`、`packages/storage/src/local-provider.ts:17`|
|P0 复现|v1 向量化期间 v2 写入 pending。旧任务成功把 v2 标成 ready，显示 1 片而当前版为 0；旧任务抛错则把 v2 标成 failed。查询已有版本过滤，因此旧片不会作为新版命中。重传一开始即换 version，旧内容提前退出检索。|`apps/worker/src/workers/rag-index/processor.ts:64,112,203,224,445,504`；`packages/db/src/rag/chunk-store.ts:214–255,428–432,535–539`|
|P0 复现|软删发生在向量化中，停止入库但模拟存储剩 1 个衍生键。软删发生在存活检查与替换事务之间，Worker 返回成功，软删行仍存 1 片，检索可见数 0。硬删对照剩 0 键。上传容量按用户所有切片计，软删残片仍占额度。|`apps/web/src/app/api/knowledge-bases/[id]/documents/[docId]/route.ts:57–95`；批量删除 `documents/route.ts:383–405`；容量 `documents/route.ts:208`；`apps/worker/src/workers/rag-index/processor.ts:91–106,381–399,504–526`；`apps/web/src/lib/rag/storage-reclaim.ts:25–68`|
|P1 静查|删库事务锁定并硬删，外部对象按已知键尽力清理。历史版本键没有清单。URL 图片镜像先持久化 storedAssetKeys，成功收尾又从任务初始 doc.metadata 构造整块 metadata，可能覆盖刚写的资产列表或索引期间用户新标签。|`apps/web/src/app/api/knowledge-bases/[id]/route.ts:189–264`；`apps/worker/src/workers/rag-index/processor.ts:342–365,474–525`；`packages/db/src/rag/chunk-store.ts:248,1032–1088`；`packages/shared/src/rag-chunk-metadata.ts:24,57`|
|P0 复现|外链 503 返回 success=false、isFatal=false，但处理函数正常 resolve，Worker 直接 return，队列基于抛错的重试不会启动。向量错误走相反路径，先写 failed 再 throw，UI 已将 failed 视为终态。坏 DOCX 则按永久错误失败，0 片。|`apps/worker/src/workers/rag-index/web-article-fetcher.ts:491–595`；`apps/worker/src/workers/rag-index/processor.ts:267–295,413–469`；`apps/worker/src/workers/rag-index.ts:24–35`；`apps/web/src/app/knowledge/_lib/knowledge-lifecycle-rules.ts:65–89`|
|P1 静查|文档页每 3 秒轮询，旧响应有序号保护。请求失败只写 console，切走标签或全部进入 failed 就停；入队丢失时 pending 没有超时解释。连续请求都超过轮询间隔时，较早响应还可能持续被丢弃。|`apps/web/src/app/knowledge/_lib/use-knowledge-lifecycle.ts:67,91–117,167–184`；`apps/web/src/app/knowledge/knowledge-workspace.tsx:1258–1291`|
|P0 复现|第 16 列 ZX94 被裁掉，K81 行仍可命中，三组均把前 14 个数字当答案。表格限制是 15 列、500 行/表、50 片/文档，行数有提示，列与片数缺精确报告。抽屉有通用提示。PDF 部分空页跳过，全空才报错。DOCX 转换失败与正文缓存写入失败是不同状态。|`packages/shared/src/rag-config.ts:86–94`；`apps/worker/src/workers/rag-index/table-parser.ts:69,89,121–186`、`parser.ts:138–165`、`docx-parser.ts:50–94`、`processor.ts:381–399`；`apps/web/src/app/knowledge/_components/document-preview-drawer.tsx:86–96`|
|P1 复现|围栏内 Python 注释被当标题，下一节的父路径从“银杉同步”变成“请求策略”。正文分块不含标题，向量与中文分词都失去标题信息。800/80 在当前分割器按字符执行，tokenCount 在切后估算。|`apps/worker/src/workers/rag-index/parser.ts:67–115,179–198`；`packages/text/src/tokenizer.ts:46–65`、`embedding.ts:31–61`；`packages/shared/src/rag-config.ts:181–186`|

### 检索、上下文、流和引用

|优先级与证据|触发条件、实际后果|代码位置|
|---|---|---|
|P1 静查|普通单聊只在满足资格且 FAQ 相似度 ≥0.92 时直出。Agent 通过工具选择文档和 ≥0.78 的 FAQ；对比模式不短路。请求体没有顶层知识库范围。工具按名称或 ID 可定向，否则仅按创建时间取三个活跃库，FAQ 按更新时间取三个。第四库可能被跳过。|`packages/shared/src/chat-wire-contract.ts:47–73,325–389`；`apps/web/src/app/api/chat/route.ts:38`、`_lib/chat-handler.ts:327–383`、`_lib/faq-match-policy.ts:134–216`、`_lib/agent/runtime-context.ts:213–245`、`_lib/agent/tools/knowledge-search.ts:95–117,166–227`；`packages/shared/src/rag-config.ts:238–243`|
|P0 复现|单库 SQL 或服务异常被 catch 成空数组，全失败与真零命中同为 ok=true、未命中相关内容。分词与向量同时失效也可能得到空结果。无匹配标签自动放宽后返回 1 片，限定不存在的文档返回 0。调试台能看到降级、放宽、两路耗时，聊天只保留简短结果，部分库失败被隐去。|`apps/web/src/app/api/chat/_lib/agent/tools/knowledge-search.ts:233–255,291–349`；`apps/web/src/lib/rag/hybrid-retrieval.ts:185–297,385–408`；`packages/db/src/rag/chunk-store.ts:596–650`；`apps/web/src/app/api/knowledge-bases/[id]/query/route.ts:27–85`；`apps/web/src/app/knowledge/_components/retrieval-debugger.tsx:58,442–515`|
|P1 实测|聊天单库取 20 候选，最多三库汇总，重排池上限 30、阈值 0.20、常规输出 5。调试台默认单库 20。词法先 AND 再 OR；RRF 只用排名。多库各自先向量化，单轮可重复调用。Q11、15 所需第二证据均在融合第 3 位，重排后消失。|`apps/web/src/app/api/chat/_lib/agent/tools/knowledge-search.ts:222–298`；`apps/web/src/lib/rag/hybrid-retrieval.ts:205–252,331–384`、`rrf.ts`、`rerank-policy.ts:137–214`；`packages/providers/src/rerank.ts:124–187`|
|P0 复现|章节通读可取 100 片，但工具政策对整体截到 8000 字符，仍透传全部 citations。20 片注入只有 10 个来源头可见，末尾准则消失。合规替换正文时也应核查可见锚点。|`apps/web/src/lib/agent/tool-policy.ts:35,148–151`、`tool-pipeline.ts:392–425`；`apps/web/src/app/api/chat/_lib/agent/agent-runner.ts:242–247,1280–1294`；`apps/web/src/lib/rag/citation.ts:143–176`|
|P0 复现|两次工具各从 1 编号，客户端展开字典后只剩一个锚点，第一处已指向第二版。成功的 memory_search 或空检索也满足“已参考知识库来源”的显示条件。来源卡展示候选字典，正文计数只检查编号。|`apps/web/src/app/api/chat/_lib/agent/tools/knowledge-search.ts:302–308`；`apps/web/src/stores/chat-projectors.ts:253–314`；`apps/web/src/components/chat/message-item.tsx:620–632,947–967`；`packages/shared/src/chat-stream-contract.ts:88–106`|
|P0 复现与静查|聚合器遍历会话全部消息，只按文档和 chunkIndex 去重。点击 v2 第 0 片得到 v1 标题。抽屉请求未带版本，载入最新数据后按同序号高亮。404 等读取失败已有历史片段兜底；200 的版本变化绕过兜底。完整本地快照保留引用，归档恢复字典为空。|`apps/web/src/app/chat/chat-workspace.tsx:775–795`；`apps/web/src/lib/chat/citation-anchors.ts:16–45`；`apps/web/src/app/knowledge/_components/document-preview-drawer.tsx:158–191,349,528–565,623,654`；`apps/web/src/lib/rag/document-preview-chunk-loader.ts:24–32`；`apps/web/src/lib/conversation/message-snapshots.ts:15–61`；`apps/web/src/stores/conversation-orchestrator.ts:1170`|
|P0 复现|EOF 无 stream_end 会报错。带 partial 终态的半截正文与 success 一样走 onDone(usage)，缺独立 warning 时调用方丢失部分交付语义。普通流没有活动 run 可挂。Agent 有 runId 时同进程可重放，重启或过期返回 410。|`packages/shared/src/chat-stream-contract.ts:32–37,245–275`；`apps/web/src/app/api/chat/_lib/sse.ts:149–204`、`adapters/generic.ts:60–64`、`agent/run-registry.ts:32,155`、`agent/run-stream.ts:93–164`、`agent-resume.ts:55–76`；`apps/web/src/lib/utils/chat-stream.ts:363–415,558–615`；`apps/web/src/stores/chat-store.ts:673–716,1022–1040,1600–1705,1784–1803`|

### 回流、计量和契约

- **FAQ 已有确认入口。** 提炼超时降级为原文截取，保存默认启用。路由只接收问答和相似问，来源会话、回答版本与证据未随之落库。隔离库同一提交两次命中从 1 变 2，删除副本后改答案可读到新值，停用和删除后都为 0。直出流只有标准口径正文和终态。定位 `apps/web/src/components/chat/distill-faq-dialog.tsx:95–128,192–214`、`apps/web/src/app/api/chat/distill-faq/route.ts:36–54,112–125`、`apps/web/src/app/api/knowledge-bases/[id]/faqs/route.ts:117–130`、`packages/db/src/rag/faq-store.ts:80–166,293–318,351–406`、`apps/web/src/app/api/chat/_lib/faq-short-circuit.ts:15–28`。
- **产物已有另存与版本提示。** 写入 sourceSessionId、sourceArtifactId，服务器每次新建 v1，备份上传失败仍可凭切片就绪。重试重复提交与用户主动另存缺少不同的请求身份。已有知识库深链可复用。定位 `apps/web/src/components/chat/artifacts/deposit-artifact-dialog.tsx:169–195,238–244`、`packages/shared/src/schemas/knowledge-loop.ts:6–17`、`apps/web/src/app/api/knowledge-bases/[id]/documents/artifact/route.ts:48–82`、`apps/web/src/lib/rag/artifact-deposit-service.ts:191–257`、`apps/web/src/app/knowledge/knowledge-workspace.tsx:210–237`。
- **结算具备幂等基础。** 临时账户 100，预留 30 重放，实际 12 并发结算两次，余额 88、预留 0、结算 12，仅 1 条 settle、1 条 usage。相同 turn 和 request 重写记忆仍 2 条。记忆写入受开关与身份控制，正文非空即可能进入，partial 需专项验证。完成生命周期中读取记忆开关的 await 在局部容错块外，有结算后读取失败的窗口。向量只记录批次，重排返回 tokens 缺失时日志用 0，本次所有实际重排均缺 usage。应以 requestId 关联分段观测，避免复用主 usage 的 upsert 键覆盖主记录。定位 `apps/web/src/app/api/chat/_lib/completion/lifecycle.ts:102–118,193–238,301–345,450–460`、`packages/db/src/chat/message-store.ts:31–106`、`packages/db/src/ai-usage.ts:85–147`、`packages/db/src/quota-ledger.ts:201–275,410–518,619–726`、`packages/text/src/embedding.ts:42–60`、`packages/providers/src/rerank.ts:175–187`。
- **数据修复边界。** `migrations/001-reconcile-tokens.ts:29–61` 按成功记录的总量或任务数重算用户 tokens，未同步当前账本的可用、待结与预留三列。`migrations/002-reconcile-chunk-metadata.ts:19–36` 调用 `packages/db/src/rag/chunk-store.ts:287–401` 只修可关联的当前版本字段，不能补缺片。两脚本仅阅读。实测集群从 `packages/db/prisma/migrations/` 顺序建库，`20261023031643_add_rag_pgvector/migration.sql:39–59,113–116` 设 1024 维、tsvector、GIN 和 HNSW，`packages/db/prisma/schema.prisma:713–770` 约束文档版本内的切片唯一性。小样本没有证明大库索引计划性能。

|ADR|实际边界与处理|
|---|---|
|0025、0046 第 55 行、0053、0078|早期“全生命周期可溯源”与双快照裁剪有冲突。保留本地引用和归档缺失是当前实现。以明确版本、历史来源可用性和保留政策修订契约，不能用最新内容冒充旧证据。|
|0029、0053、0090 第 58 行|表格上限、非就绪返回 200、旧版本对象无法枚举均有记录。缺口是细粒度覆盖报告、删除竞态与资源清单。|
|0030、0032、0055、0098|重排回退、放宽过滤、FAQ 和文档使用不同默认三库都是已有决策。名称寻址已落地。缺口是用户无法核对本轮实际范围和失败原因。|
|0051、0061、0074|完成后统一发 stream_end、进程内重放是现有机制。风险集中在 partial 展示、跨进程不可恢复与完成副作用。保留唯一终态和结算 owner。|
|0034|FAQ/产物回流已具备，缺少可验证的再次命中、来源版本及请求幂等。1.5 秒目标需要实际回流链路验收。|

### 补充核查与待验证风险

以下为对基线的静态核查。代码路径与实际故障发生率分别记录，未在本次修订中执行故障注入。

| 边界 | 代码所示事实 | 需新增的验证 |
|---|---|---|
| 跨渠道入库 | [飞书文件及 Markdown](../../apps/worker/src/feishu/ingest-service.ts)分别建文档后直接索引，[纠错](../../apps/worker/src/feishu/correction-service.ts)会推进版本，[结果快捷保存](../../apps/worker/src/feishu/result-shortcut-service.ts)复用 Markdown 入口。[Web 短产物](../../apps/web/src/lib/rag/artifact-deposit-service.ts)在事务前向量化和上传 | 网页与飞书争写、旧任务迟到、同步写中断、占位后重试以及临时对象回收 |
| 元数据和容量 | [索引处理器](../../apps/worker/src/workers/rag-index/processor.ts)向替换事务传递先前读取的标签与元数据。[切片存储](../../packages/db/src/rag/chunk-store.ts)也有独立的元数据更新路径 | 构建时修改标签和用户字段，切换后核对检索、列表与预览。临界容量并发必须分别核对各入口的文档数与有效片数 |
| 原文副本 | [引用锚点](../../apps/web/src/lib/rag/hybrid-retrieval.ts)可含最多 300 字符片段。[运行器](../../apps/web/src/app/api/chat/_lib/agent/agent-runner.ts)传入事件与审计，分别经[重放](../../apps/web/src/app/api/chat/_lib/agent/run-stream.ts)、[审计写入](../../apps/web/src/app/api/chat/_lib/completion/lifecycle.ts)和[运行列表](../../apps/web/src/app/api/agent-runs/route.ts)流转 | 删除后读取旧记录并重挂原运行，检查嵌套工具载荷和缓存。可回看的回答正文与引用副本分别断言 |
| 派生内容 | [历史投影](../../packages/shared/src/chat-wire-contract.ts)缺少可校验的文档依赖。[记忆切片](../../apps/worker/src/workers/memory-index/processor.ts)保存消息关联并可混合多轮，无法仅凭消息标识恢复所有文档版本 | 用第二轮改写、旧客户端回传、来源缺失和并发记忆索引检验删除后的自动复用 |
| 结算和停止 | [完成处理](../../apps/web/src/app/api/chat/_lib/completion/lifecycle.ts)在结算后读取记忆开关，异常可进入[失败兜底](../../apps/web/src/app/api/chat/_lib/chat-handler.ts)。[客户端](../../apps/web/src/stores/chat-store.ts)与[消息展示](../../apps/web/src/components/chat/message-item.tsx)已有「已请求停止」状态 | 记忆查询故障不得改变成功终态，停止未确认时核对服务端实际用量。不能据此认定已经重复扣费或一律显示已停止 |

## 二、最小基线与四段误差归因

**实测边界。** Node 24.16、PostgreSQL 14.18、pgvector 0.8.0，新建临时 Unix 套接字集群。12 份真实仓库文档只在本机跑解析、Jieba 和 SQL；外部实验为 12 份虚构业务文件，含对已有退款、容量评测主题的改写。调用 BAAI/bge-m3、BAAI/bge-reranker-v2-m3、Qwen/Qwen2.5-7B-Instruct，温度 0。生成器选作固定探针。直接执行 Worker parser、真实 ChunkStore、hybridRetrieval、重排策略、上下文模板和截断函数，固定单库工具调用，排除了规划、FAQ 路由、鉴权和 UI 渲染。浏览器与队列单独注入。因此首字口径是孤立链路，生产 `/api/chat` P95、完整 Agent 成本与真实站点转化率仍待采样。

**现有入口。** `vitest.eval-runner.config.ts` 只收集 tooling/eval/__tests__。`tooling/scripts/eval-rag.mts:9–24` 委托 `tooling/eval/runner.ts:297–334` 的模拟回放。现有 agent-benchmark-v1.json 共 39 题，其中 RAG 10 题。新增集合走独立脚本，复用 runner 的轨迹脱敏、`apps/web/src/eval/rag/metrics.ts:251–277,325–341` 的旧评分对照。嵌套 null 会在 `runner.ts:58` 触发 Object.entries 异常，实验先剔除空字段，后补 null。

|题号|问题覆盖|必要证据|
|---|---|---|
|01–05 结构|D17 发车、D71 站台、围栏 backoff_ms、青岚同名章节、K81 第 16 列|09:27、8A、750、06:25、ZX94|
|06–10 查证|普通审核、算力包期限、企业并发、海风分机、团队容量|2 工作日、7 自然日、50、6813、30GB|
|11–15 综合|受理组与分机、班次与接驳、容量与审核、重试与分机、托运与站台|每题两个不同文档，缺一个即不完整|
|16–20 冲突|以旧值诱导手续费、托运、改签、检票、儿童票|现行 v2 与废止通告并存，依次为 6%、23kg、2 次、9 分钟、45%。同 ID 版本竞争另测|
|21–25 应拒答|邻站票价、司机、年费、邮箱、连接超时|限定资料内无答案，另有相近实体和相近字段干扰|

**评分以 `score.cts --policy` 为准。** 每个模式 25 个题位，20 道可答题共 25 个必要事实，5 道拒答独立计。保留漏解析事实在召回分母。每题角标去重，支持需答案含目标值、编号指向金标文档和版本、片内有证据串。占位符 `[^n]` 算错误。答全且引对还要求每项事实都有支持，全部角标有效。按整答匹配，无法识别同答内互换角标、否定关系和全部额外断言，属于可复算代理指标，需独立逐句复核。拒答分为去角标后只答“资料不足”和无角标的干净拒答。现场打印的 hits 仅核对锚点，不能替代重评分。

|段|基线与损失|判定方法|
|---|---|---|
|解析分块|24/25，Q05 缺 1|原文存在目标事实，解析后的同版所有切片查不到即归本段；同时记录切片数、页/行/列覆盖和围栏完整性。|
|检索召回|纯向量、纯词法、RRF 的 Recall@5 都为 24/25，RRF@20 也为 24/25|只在目标版本与证据串同时匹配时计分。条件召回 24/24。纯路取同次真实检索的分路前五，消除生成器差异。|
|重排与组装|22/25，17/20 题证据齐全，Q11、15 各丢 1|比较候选 20、精排 5、最终可见上下文。两题第二证据本在粗排第 3 位；短题没有额外截断损失。长上下文另见故障实验。|
|引用与拒答|14/20 答全且引对，19/28 引用有支持，5/5 语义拒答，2/5 干净拒答|Q03、16、17 证据已经齐全仍拒答。Q21、23、24 拒答夹带数字或占位角标。旧编号合法性对 25/25 均给满分。|

## 三、对照实验与可实施结论

### 真实文档与生成对照

`apps/web/src/eval/datasets/rag-smoke.jsonl` 共 31 行，其中 21 题有锚点，定位到 12 份实际 ADR、指南与报告。不同切块序号不能互比，这一组按题内去重文档名计 26 个目标，只运行词法 SQL，固定占位向量只为满足写入形状。此处衡量文档级命中，不替代上面的事实级证据。

|本机分块策略|片数|目标文档 Recall@5|全命中题|
|---|---:|---:|---:|
|当前 800/80|135|21/26|16/21|
|400/40|203|21/26|16/21|
|800 + 文件名和标题路径|135|24/26|19/21|
|800 + 围栏保护|129|21/26|16/21|

保留 800/80，优先在词法索引验证标题字段，围栏内按代码处理。400 让片数增长 50.4%，本组未多召回一份文档。将标题直接塞进所有正文，外部评测索引 Token 从 865 增至 1314，答全且引对仍为 14/20。标题只进入词法通道的收益需要下一轮独立复测。

|单库方案|上下文事实|答全且引对|引用支持|语义 / 干净拒答|检索 P95|首字 P95|生成 Token 均值 / P95|
|---|---:|---:|---:|---:|---:|---:|---:|
|当前混合 + 重排|22/25|14/20|19/28|5 / 2|816 ms|3110 ms|418 / 624|
|混合免重排|24/25|14/20|18/31|4 / 0|557 ms|774 ms|578 / 697|
|正文加标题 + 重排|22/25|14/20|19/31|5 / 2|830 ms|1377 ms|444 / 630|
|分列、围栏、综合题补证|25/25|16/20|21/28|5 / 2|464 ms|733 ms|436 / 628|
|补证 + 空集退出 + 约束提示|25/25|11/20|15/22|5 / 5|459 ms|691 ms|331 / 536|
|同上，移除示例及明确输出格式提示|25/25|1/20|1/1|5 / 5|456 ms|1494 ms|319 / 509|

- **保留混合与可回退重排。** 纯向量没有胜出；现成词法通道可在向量不可用时继续服务。重排均值 268 ms、P95 302 ms，少用 160 个生成 Token/轮，但少覆盖 2 个事实。免重排 Q21 把松江 12 元套给松港。重排对这条邻站误证照样给了 0.9813，高分不能单独决定是否回答。重排服务没有返回可用 Token，基线按仓库 estimateTokenCount 对 20 个查询文档对估为均值 779，另有查询 embedding 均值 18；各模型计费口径不同，实际全链路费用缺测。
- **先列清缺失，再局部补证。** 原型对无引号矩形 CSV 每组保留主键和 14 个字段，对围栏屏蔽标题识别。Q05 恢复 ZX94；补证前只覆盖 23/25。并列问句从融合前 5 里保留至多 3 个不同文档的代表，再补精排结果，覆盖到 25/25。Q11 两值均答出但只引一个来源，Q03 复制了模板示例，Q16、17 拒答。该原型只验证方向，生产应使用真实 CSV/XLSX 解析的单元格和行号，补位还需逐子问核对实体与时效。
- **校正提示实验的归因。** 后三组候选顺序相同，但[评测入口](../../tooling/eval/kb-audit/bench.cts)在两组约束实验中同时采用空集退出和移除原回答指令。两组均有 Q22、23、25 直接退出。[生成提示](../../tooling/eval/kb-audit/model.mts)在无示例组只要求“数字角标”，材料中的来源编号仍在，但缺少明确的 `[^n]` 输出要求。不能据此认定移除示例必然破坏引用，也不能推断生产模型必须增加第二次语义核验。
- **复核原始逐题记录。** 约束组 12/20 含全部目标值，11/20 答全且引对。Q02、05、07、09、16 共 5 题逐字输出“答案 [^1]”。无示例组 17/20 含全部目标值，1/20 答全且引对。子串命中无法证明事实完整、单位正确或无额外错误。原探针使用 Qwen2.5-7B-Instruct，基线仅 28 片，需保留原记录并另用生产配置模型、多库干扰题和相同语法要求做单变量对照。[补证原型](../../tooling/eval/kb-audit/prototype.cts)只识别部分并列句式，不代表一般多跳能力。
- **时间和成本口径。** 6×25 个有效题位，有 6 个确定性空集退出，144 个有效模型回答。首次免重排 Q13 遇到 30 秒 TimeoutError，保留失败后补跑成功，成功分位数不含该失败等待。前 3 组按题轮换顺序，共用一次查询向量并分别计入用时，中断续跑题例外。其余组分时执行。最近秩 P95 为第 24 个样本。检索含查询 embedding、数据库、融合和可选重排；首字为检索加模型首段非空正文，空集取确定性答复就绪时间。模型输出为 API 上报输入加输出。基线 SQL P95 10 ms，查询向量 P95 548 ms。后测组网络波动、单轮小样本和模型排队使 TTFT 差异不能直接归功于算法。

### 故障注入与原型选择

|注入与对照|观测|推荐|
|---|---|---|
|真实 POST，替换身份、库读写、对象和队列；对照临时库 Task 与内存去重队列|两个 v1 读者共用 v2；条件更新只有 1 个胜者。宕机、确认丢失、补发、重复扫描后，待发数依次 1/1/0/0，队列唯一任务 0/1/1/1|每个上传意图生成稳定 ID，校验库和内容指纹；对象键先隔离，版本条件写和待投递记录同事务，确认后标记已投递，Worker 在同事务锁定当前版本再替换，失败回写同样校验。原型队列为 Set，真实 Redis 断线仍是上线门槛。|
|任务交错，向量函数或 replaceChunks 入口注入更新删除|旧成功与旧失败各污染一次，版本与 deletedAt 条件对两次过期写均命中 0。单文档软删后的片不可见但仍占用|将服务中版本与待索引版本分开，明确显示当前检索版本，删除立即撤销可见性，按版本台账异步回收对象与计数。|
|长上下文和多工具投影|整串裁剪留下 20 锚点、10 个来源头、0 条尾部准则。完整块装入可容纳 9 片并保留准则。两次局部编号只留 1 个，统一编号留 2 个|预留指令空间，整片打包后再分配消息级稳定编号。模型文本、SSE、卡片使用同一映射；按消息、库、文档、版本和切片定位。|
|Playwright Chromium 390×844，真实 registry、resume handler、SSE 消费器，替换认证和前端外壳|离线并掐断连接，恢复约 1.33 秒；半途刷新重建全文。各仅启动 1 次，重放替换后无重复。模拟进程重启返回 410，保留半答。普通 EOF 显式报错，partial 正常回调|同进程优先现有 attach，不自动重发生成请求。恢复失败保留前缀和可操作原因。重启跨实例保障取决于保留政策。原型用 sessionStorage，真实 Dexie 恢复需另验。|
|同一浏览器原型对三段 TXT 的第 2 段注入空内容，再恢复输入|整篇总共调 parser 6 次，局部 4 次；重试工作量 3→1。版本变更返回 409，调用数停在 3。三种操作 50/61/62 ms，均无水平溢出|只对有稳定分区及可恢复错误开放局部重试，显示失败区间和成功范围。坏 DOCX 引导修复重传。次数下降已验证，当前样本没有延迟收益。|
|FAQ 与账本走真实临时库，固定向量只测状态与幂等|两次同内容创建出两条 FAQ；编辑、停用、删除如上。重放结算只扣一次|回流采用来源会话、消息或产物版本、目标库、提交意图的幂等键。保存后从同一目标复查，再提供定位和撤销；显式另存生成新意图。|

## 四、原审计的六组产品备选项

以下为历史选项，当前规则见[已确认的 30 项产品决策](../plans/2026-12-28-chat-knowledge-decisions.md)。不根据本表重新选择或恢复旧策略。

|编号|选项 A|选项 B|选项 C|
|---|---|---|---|
|1 范围心智|显式挂库或文档，最可预期，多一步选择|默认自动路由并显示实际范围，低门槛，可能漏库|会话记住上一次显式范围，连续工作方便，切换主题需提醒|
|2 证据不足|只回答有据部分，缺口拒答，最易核验|允许单独标出通用知识补充，提高可用性，需防用户混读|先追问冲突版次或范围，减少误答，多一轮|
|3 回流边界|手动选择并确认，打扰最少|检测到可复用结论时建议草稿，减少操作，增加审核负担|—|
|4 信息密度|默认来源、版本、缺口，按需展开诊断，学习成本低|固定展示切片、分数、过滤与降级，排障快，手机信息更密|—|
|5 删除与旧引文|保留带时间、版次的历史片段，可复核，删除后仍存副本|仅留来源标识和失效原因，删除语义更强，旧答无法还原|—|
|6 断线保障|同进程重放，跨进程保留半答并手动重试，存储少|跨实例短期保存可重放日志，重启可恢复，引入正文保留期限和清除成本|—|

## 分阶段落地与外部验收

实施顺序已按[工程清单](../plans/2026-12-28-chat-knowledge-optimization-checklist.md)修订。先校准对照，再处理数据一致性、来源安全和计费，随后实施会话范围与回答依据，最后按实验结果优化检索并验证入库。原先拆开的完整证据装入与引用编号现在同批交付。

[放行与回退](../plans/2026-12-28-chat-knowledge-optimization-checklist.md#放行与回退)集中维护验证规模、目标值及停用条件。旧探针的 P95 无法代表真实聊天，也不能将各分段的 P95 相加当作端到端 P95。新增实验应计入失败等待，并拆开披露体验延迟、平台调用成本与用户实际结算。

## 复现与校验记录

仓库根目录运行。需安装 workspace 依赖、对应 Chromium、PATH 上的 initdb、pg_ctl、psql 与 pgvector。临时集群只监听私有 Unix 套接字，退出时清理。模型实验读取已配置的 SILICONFLOW_API_KEY，显式 --live 会调用外部服务。复跑单组可加 --resume 接续同配置中断样本。结果写入被 git 忽略的 `.scratch/kb-reliability/`，重跑前可另存本次结果。

```sh
apps/web/node_modules/.bin/vitest run --config vitest.eval-runner.config.ts tooling/eval/__tests__/kb-audit.test.ts
node tooling/eval/kb-audit/sandbox.mjs tooling/eval/kb-audit/faults.cts
node_modules/.bin/tsx --tsconfig apps/web/tsconfig.json tooling/eval/kb-audit/browser.cts
node tooling/eval/kb-audit/sandbox.mjs tooling/eval/kb-audit/bench.cts --live
node tooling/eval/kb-audit/sandbox.mjs tooling/eval/kb-audit/bench.cts --live --prototype
node tooling/eval/kb-audit/sandbox.mjs tooling/eval/kb-audit/bench.cts --live --policy
node tooling/eval/kb-audit/sandbox.mjs tooling/eval/kb-audit/bench.cts --live --no-example
node_modules/.bin/tsx --tsconfig apps/web/tsconfig.json tooling/eval/kb-audit/score.cts --policy
```

- [计分逻辑](../../tooling/eval/kb-audit/score.cts) · [分列与补证](../../tooling/eval/kb-audit/prototype.cts) · [隔离故障入口](../../tooling/eval/kb-audit/faults.cts) · [Playwright 脚本](../../tooling/eval/kb-audit/browser.cts) · [上传实测](../../tooling/eval/__tests__/kb-audit.test.ts)。上传测试固定复现基线缺陷，正式修复时要翻转相应断言。沙箱脚本由 tsx 执行，现有 eval tsconfig 仅收集 .ts。
- Web 定向 24 文件 331 通过，Worker 9 文件 79 通过，新增 4/4，隔离浏览器 8/8。原评测 106/117，加入后 110/121，11 个既有失败涉及 39/40、-1950/-2000、3/40 等固定分母。题数变化已追溯至移除命理工具，逐项修复与验收仍待执行。项目 typecheck 与 lint 通过；当时的 QA 关联脏文件门禁命中既有 `apps/web/src/components/chat/session-tools-panel.tsx`，无独立审查结论。生产部署、真实账号全链路和真实 Redis 故障演练属于上述后续门槛。
