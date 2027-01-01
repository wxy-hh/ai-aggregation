# 安卓 AI 追问执行文档（M3）

- **日期**：2026-12-31
- **状态**：方案已定并做过一轮对抗审查，未写码
- **上游**：[安卓技术方案](2026-12-29-android-app-technical-selection.md) §9、§12 M3；排期 `.scratch/android-app/map.md`
- **关系**：本文与技术方案 §3.3、§9 不一致处以本文为准

## 1. 已定结论

| 事项 | 结论 | 来源 |
| --- | --- | --- |
| 覆盖范围 | 八字、紫微、奇门、星座、合盘五项一起上 | 负责人 |
| 断流恢复 | 切后台或断网后能取回完整回答，重试不重复扣费 | 负责人 |
| 对话保存 | 存手机，挂在命理档案下，不进备份文件 | 负责人 |
| 账号 | 账号密码登录和注册，加 QQ 快捷登录，与网页对齐；微信后续再做 | 负责人 |
| 登录时机 | 只有追问需要登录，排盘和历史照常离线可用 | 技术方案 §2 |
| 账号体系 | 与 Web 共用 | 技术方案 §3.3 |
| 网络与传输 | Ktor Client（OkHttp 引擎）、SSE，不用 WebSocket | 技术方案 §3.4 |
| 模型 | 服务端调 DeepSeek Flash，密钥不进客户端 | 技术方案 §3.4 |
| Web 追问 | 行为不变 | 技术方案 §9.3 |

### 执行默认值

以下是本文作者定的默认值，负责人可改，改动先改本节。

| 事项 | 默认值 |
| --- | --- |
| QQ 登录做法 | 打开手机浏览器走现有网页授权，再跳回应用；不接 QQ SDK |
| 生成在哪跑 | Web 进程内（生产是单个常驻容器），不交给 Worker；超时收割放 Worker |
| 点“停止”的计费 | 已出文字：按本地估算结算（估算偏低，对用户有利）。没出字：不扣。Web 现状是停止不扣 |
| 服务端原因中断 | 模型报错、超时、进程重启一律不扣，已收到的部分文字保留显示并注明“回答中断” |
| 流年按哪天算 | 按提问当天（与网页一致，用户说“今年”指现在） |
| 服务端回答保留 | 7 天后清空回答正文，保留状态记录 |
| 服务端存什么 | 状态、回答、请求内容的哈希。不单独存问题和生辰（回答正文里可能复述） |
| 追问频率 | 每个账号同时最多 2 条在生成，每分钟最多 10 条 |
| 追问入口 | 每个结果页一个「问一问」；紫微、奇门的宫位详情加「追问此宫」 |
| 星座引用 | 显示为文字标签，首版不做点击定位 |
| 退出登录 | 本机对话保留，但只对原账号显示 |

### 首版不做

八字的大运、流年、模块自由聚焦入口（预设问题自带的聚焦照做）、忘记密码页与应用内注销账号（都指引去网页）、微信登录、QQ 原生 SDK、账号绑定与合并、对话云同步、对话进备份、推送通知、分享回答。

## 2. 页面上会多什么

1. 结果页底部多一个「问一问」。未登录时进登录页，有账号密码、QQ 快捷登录和注册入口。
2. 首次使用弹一次说明：出生资料、问题和本页对话会发到服务器，由模型服务生成回答。合盘另提示包含对方资料。不同意则不发送。
3. 追问页：排盘日期与“回答按今天的流年”、常用问题、输入框、流式回答、停止按钮、剩余额度（管理员显示“不限”）。
4. 从后台回来或重新打开档案，之前没收完的回答自动取回；确实没送达的显示“重试”按钮。
5. 设置页多账号区：用户名、剩余额度、退出登录。现有文案“应用无需登录，在本机离线排盘，不联网”要改。

不能追问时，入口置灰并写明原因：

| 情况 | 提示 |
| --- | --- |
| 八字记录没选出生地（现有追问接口要求经纬度） | 补选出生地重新排盘后可追问 |
| 八字、紫微记录是农历 1899 年（服务端年份下限 1900） | 1900 年以前暂不支持追问 |
| 旧版格式记录 | 重新排盘后可追问 |

断网不置灰，发送时提示“追问需要联网”（省掉网络状态权限）。

## 3. 服务端

### 3.1 账号接口

前缀 `/api/mobile/v1`，刷新令牌走请求体和响应体，不用 Cookie。

| 接口 | 说明 |
| --- | --- |
| `POST /auth/register` | 字段和校验同 `registerSchema`（邮箱选填，填了必须带验证码），送 `REGISTERED_FREE_TOKENS` |
| `POST /auth/login` | 复用现有限流与失败锁定 |
| `POST /auth/refresh` | 轮换，60 秒内重试返回同一个新令牌 |
| `POST /auth/logout` | 删除当前刷新令牌 |
| `POST /auth/oauth/exchange` | QQ 授权码换令牌 |
| `GET /me` | 用户名、角色、剩余额度（取配额账户可用值） |

- 发验证码直接用现有 `POST /api/auth/email/send-code`。生产邮件通道没配置时它返回 503，工单 A 先确认。
- 注册和登录的业务逻辑抽到 `apps/web/src/lib/auth/`，Web 与移动路由共用，限流键前缀相同。
- 追问接口沿用 `Authorization: Bearer`。账号被停用返回 403。

**刷新宽限**：不能靠“延长旧记录有效期”实现，现有 Web 刷新接口接受任何未过期记录，旧令牌拿过去会换成一个新的 30 天令牌。做法：

- 新令牌由 `HMAC-SHA256(AUTH_SECRET, "mobile-refresh:" + 旧令牌)` 派生。
- 先在 Redis 写 `旧令牌摘要 → userId`（60 秒），再按现有方式在事务里删旧记录、建新记录。
- 旧令牌再次到达时（含并发时事务冲突的一方），库里查不到就看 Redis，并确认派生出的新记录仍在库里，返回同一个新令牌。
- Web 接口不读 Redis，旧令牌在那边立即失效。不改表。

#### QQ 快捷登录

沿用网页的 QQ 应用 ID 和回调地址，安卓和网页登到同一个账号。

1. 应用生成 `codeVerifier` 并存到本地，用浏览器打开 `/api/auth/oauth/qq?client=android&code_challenge=<值>`。`code_challenge = base64url(SHA-256(verifier))`，无填充。
2. 现有入口路由照旧写 `oauth_state` Cookie，另在 Redis 记 `state → code_challenge`（10 分钟）。
3. 现有回调路由的 Cookie state 校验保持不放宽。通过后取出并删除 Redis 记录；有记录走移动分支：查找或建号逻辑不变，**不签发网页令牌、不写 Cookie**，生成授权码，Redis 存 `授权码摘要 → {userId, codeChallenge}`（60 秒）。
4. 移动分支返回单独的简单页面：跳 `chunfen.mingli://oauth?code=…`，带一个“返回应用”按钮。不走现有页面里的 `window.opener` 分支。失败时带错误码跳回。
5. 应用调 `POST /auth/oauth/exchange {code, codeVerifier}`。服务端用 `GETDEL` 原子取出授权码，比对校验值，重新检查账号状态。限流单独配一项（每分钟每 IP 20 次）。

需要 `codeVerifier` 是因为自定义链接协议任何应用都能注册，授权码可能被截走。网页 QQ 登录行为不变。应用按 `GET /api/auth/oauth/config` 的 `qq` 字段决定是否显示按钮。

### 3.2 追问接口

| 接口 | 说明 |
| --- | --- |
| `POST /ai/presets` | 传学科和 `input`，返回常用问题（可带 `focus`） |
| `POST /ai/requests` | 创建追问，返回 SSE |
| `GET /ai/requests/{requestId}` | 状态、已有文本、最终结果 |
| `POST /ai/requests/{requestId}/cancel` | 停止生成 |

四个接口都要求 `Authorization: Bearer`。

请求体：

```json
{
  "requestId": "客户端生成的 UUID",
  "discipline": "bazi | ziwei | qimen | astrology | compatibility",
  "engineVersion": "档案里存的值",
  "input": { "档案 inputJson 原样解析后的对象": true },
  "question": "……",
  "history": [{ "role": "user", "content": "……" }],
  "focus": { "palace": "紫微用宫名，奇门用洛书数 1–9", "year": 2027 }
}
```

安卓原样发 `inputJson`，字段转换全部在服务端适配层做，Kotlin 不写学科分支。适配后交给现有各学科的校验和重算，服务端不接收客户端盘面。

| 学科 | 适配规则 | 现有链路 |
| --- | --- | --- |
| 八字 | `input` 包成 `birth`；称呼为空填“未署名”；经纬度为 null 返回 400 `CITY_REQUIRED`；`focus.year` → `focusYear` | `_lib/bazi/copilot.ts` |
| 紫微 | 同上包法和称呼兜底；经纬度允许 null | `_lib/ziwei/copilot.ts` |
| 奇门 | 组成 `qimenContext`（`input` 里没有地点名，`location` 填占位文字，提示词不使用它）；`category` 提到外层 | `_lib/qimen/copilot.ts` |
| 合盘 | `discipline` 映射为 `bazi-compatibility`，取 `self`、`partner`、`relationType`、`focusTags` | `_lib/compatibility/copilot.ts` |
| 星座 | schema 是 `.strict()`：只用 `input` 各字段加 `question`、`history` 组装，不带其他外层字段 | `astrology/copilot/route.ts` |

长度：问题 1000 字（星座 200），超长返回 400。历史先丢空条，取最近 20 条，单条超过 4000 字（星座 2000）截断。现有 schema 超过 20 条会直接报错，裁剪必须在校验之前。

常用问题由服务端给，应用不抄文案、不改引擎包：八字与合盘复用网页现有预设（`ai-copilot-drawer.tsx`、`compat-copilot-config.ts`），紫微、奇门的预设现在写在组件里，抽成服务端可引用的模块；星座调 `buildAstrologyGuideQuestions`。

SSE 事件：

| 事件 | 内容 |
| --- | --- |
| `started` | `requestId`、`engineMismatch` |
| `text-delta` | 增量文字 |
| `done` | 完整文本、`kind`（`answer` 或 `blocked`）、`citations` |
| `error` | 错误码、中文文案、是否可重试 |

每 15 秒发一条 SSE 注释保活。错误返回：400 参数错误、401 未登录、402 额度不足、403 账号停用、409 `REQUEST_EXISTS`（附当前状态）或 `REQUEST_CONFLICT`（同一编号内容不同）、429 超过频率。

`engineMismatch`：五个学科的引擎版本各自不同。`run.mjs --write-assets` 生成一个按学科索引的 TS 常量文件（放 `apps/web/src/lib/mobile/`，静态 import，不在运行时读 JSON），按请求的学科比较。不一致时只显示“这条记录的排盘版本与服务器不同，回答以服务器重算为准”。不提示升级：服务器比应用旧时也会不一致。

### 3.3 生成与连接解耦

改造步骤：

1. 从五个现有处理函数里抽出 `prepare`：校验、重算、拼消息，返回 `messages`、温度、超时和可选的 `finalizeAnswer`。Web 路由改为调用它，行为不变。各学科的消息顺序不同，不要强行统一。
2. 星座的 `finalizeAnswer` 负责从模型返回的 JSON 里取正文和引用；流式增量同样经现有的正文扫描器。落库的必须是正文，不能是原始 JSON。
3. `streamModel` 增加可选 `signal`：与内部超时合并（`AbortSignal.any`），`finally` 里 `reader.cancel()` 真正断开上游。
4. 移动端运行器的登记表（`AbortController`、已生成文本、订阅者）挂在 `globalThis` 上。不同路由的打包产物不保证共享模块变量，否则停止接口找不到正在生成的任务。客户端断开只移除订阅。

创建顺序：

1. 校验参数（`requestId` 必须是 UUID）。
2. 插入 `ai_runs`。撞唯一键就重读：哈希一致返回 409 `REQUEST_EXISTS`，不一致返回 `REQUEST_CONFLICT`。
3. 星座敏感话题：直接把这行置 `completed`、`kind=blocked` 并返回 `done`，不调模型、不扣费。必须落库，否则客户端掉线后查不到。
4. `prepare`，再预留额度。计费用的请求号取 `ai_runs.id`。只有这两步失败才删除该行，让同一 `requestId` 可重试。
5. 写入 `reservationId`，启动生成。**预留成功之后的任何失败都置 `failed` 并释放预留，不删行。** 行保留着，同一 `requestId` 重试会拿到 409 和当前状态，要重新提问就换新编号。

模型输出上限：网页的八字、紫微、奇门、合盘不设上限，移动端保持一致；只有余额不足以覆盖 2048 时传 `maxTokens = session.outputLimit`。星座沿用现有传法。

终态只由一个收尾函数写：`UPDATE … WHERE id = ? AND status = 'running'`，抢到的一方负责结算，停止接口和运行器的 catch 分支不会各算各的。停止接口只发中断信号；登记表里找不到任务时，它自己走收尾函数。

| 终态 | 触发 | 计费 |
| --- | --- | --- |
| `completed` | 正常完成 | 按模型返回用量 |
| `cancelled` | 停止接口 | 有输出 `finalize('partial', { usage: null })`，无输出释放。`usage` 必须显式传 `null`，省略会变成全额退还 |
| `failed` | 模型错误、超时、空回答、进程中断 | 释放预留 |

**超时收割**：生成中每 10 秒更新 `heartbeatAt`，超过 150 秒未更新视为中断。收割函数放 `@repo/db`，接入 Worker 现有的 60 秒对账循环（`apps/worker/src/index.ts`），状态查询时对单条也调一次。150 秒远小于预留的 10 分钟有效期，所以会在现有任务把它锁成待补账之前释放。万一 Worker 停了，现有逻辑约 24 小时后退还。同一循环里清空超过 7 天的回答正文，查询返回 `expired: true`。

管理员不做额度预留，幂等靠 `ai_runs` 唯一约束。

### 3.4 数据库

手写增量 SQL，禁止 `db:migrate`。

`ai_runs` 列名与现有表一致，用带引号的 camelCase：`"id"`、`"userId"`（级联删除）、`"requestId"`、`"requestHash"`、`"discipline"`、`"status"`、`"answerText"`、`"answerMeta"`（JSONB）、`"errorCode"`、`"reservationId"`、`"heartbeatAt"`、`"createdAt"`（`DEFAULT CURRENT_TIMESTAMP`）、`"updatedAt"`。唯一约束 `("userId","requestId")`，索引 `("status","heartbeatAt")`。

`schema.prisma` 映射模型从 7 个变 8 个，同步改 `CLAUDE.md` 里的描述，并写一篇 ADR 记录移动端接口、解耦生成、这张表和安卓 QQ 登录。

### 3.5 部署

- 走 `deploy-prod` 技能的流程，分支 `master_mingli`。不要直接跑 `infra/docker/deploy-prod.sh`，它写死了 `master`。
- `apps/web/Dockerfile` 和 `apps/worker/Dockerfile` 的依赖预拷贝清单里没有 `packages/destiny-engine/package.json`。部署前补上并验证镜像能构建。
- 迁移在服务器宿主机源码目录执行 `pnpm --filter @repo/db migrate:deploy`，运行镜像里没有迁移文件。
- web 和 worker 两个镜像都要重建。
- nginx 新增下面的块，改前核对服务器上的实际配置：

```nginx
location /api/mobile/ {
    proxy_pass http://web:3000;
    proxy_http_version 1.1;
    proxy_set_header Connection '';
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 300s;
}
```

## 4. 安卓

| 部分 | 做法 |
| --- | --- |
| 依赖 | Ktor **3.0.3**（它用 Kotlin 2.0.21 和 coroutines 1.9.0 编译）。3.1.3 已要求 Kotlin 2.1，不升 |
| 权限 | Manifest 加 `INTERNET`，改掉“首期完全离线”的注释 |
| 服务地址 | release 固定 `https://www.chunfen.ink`；debug 可指向 `http://10.0.2.2:3000`，明文放开只写在 `src/debug` |
| 令牌 | AndroidKeystore 的 AES-GCM 密钥加密刷新令牌；访问令牌只放内存。刷新请求串行执行。只有刷新接口返回 401 才退出登录，网络错误不退出 |
| QQ 登录 | 系统 `ACTION_VIEW` 打开授权页；`MainActivity` 加 `chunfen.mingli://oauth` 的 intent-filter，`launchMode` 设 `singleTask`，冷启动和 `onNewIntent` 都处理，同一链接只处理一次。`codeVerifier` 和返回目标页落盘。用户不授权直接切回应用时解除加载状态 |
| 本地库 | 新表 `aiMessage`（`id`、`userId`、`recordId`、`requestId`、`role`、`content`、`status`、`citationsJson`、`requestBody`、`createdAt`） |
| 账号隔离 | 只显示和发送当前账号的对话，只查询当前账号的未完成请求 |
| 历史 | 只带成对的已完成问答；失败、拦截、未完成的不带。一条档案同时只允许一个进行中的提问 |
| 迁移 | 写 `1.sqm`，跑 `./gradlew syncDatabaseSchema`，新的 `2.db` 入库 |
| 删除 | 删单条和清空档案时一起删对话；清空档案不退出登录 |
| 备份 | `BackupCodec` 不改，加测试确认导出内容不含对话和令牌 |
| 页面 | 追问做成独立整页，不用抽屉，避免键盘遮挡。回答按 Markdown 子集渲染（段落、加粗、列表），链接只留文字 |

**恢复规则**：发送前先落 `pending` 消息和完整请求体。回到前台或打开追问页时查状态：

- 查到终态：按终态更新。
- 查到 `running`：继续轮询。
- 404：请求可能还在服务端准备中，**不能直接判失败**。隔几秒再查 3 次，仍没有就显示“未送达”和“重试”按钮，用原 `requestId` 和原请求体。不自动重发，避免事后意外扣费。

## 5. 分步执行

走慢车道：跨包契约和表结构变更，工单有依赖。一个会话一张。

**开工条件**：工作区干净。2026-12-31 有另一个会话在改八字、紫微（含 `ziwei/copilot.ts`、引擎 bundle、黄金快照），它提交之前不开 B，也不跑 `--write-assets`。

| 工单 | 内容 | 依赖 | 验收 |
| --- | --- | --- | --- |
| A 移动端账号接口 | §3.1；修两个 Dockerfile；部署账号接口和 nginx | 无 | 接口测试覆盖注册、登录、刷新宽限（旧令牌重试和两个并发刷新拿到同一个新令牌、Web 接口拒绝旧令牌）、退出、限流、授权码（错校验值、过期、重复使用都拒绝）；浏览器复验 Web 登录、注册、QQ 登录 |
| B 追问接口与解耦 | §3.2–3.4 | A | 见下方服务端验收；浏览器复验网页五项追问 |
| C 页面样稿 | 登录、注册、说明弹窗、追问页、置灰入口 | 无 | 负责人看图确认后入库，同步改 `.scratch/android-app/proposal/app-spec.md`（现写着没有追问） |
| D 安卓账号 | 网络层、Keystore、登录注册、QQ 登录、设置账号区 | A、C | 模拟器注册、登录、杀进程后仍登录、退出；真机对生产环境走通 QQ 登录 |
| E 安卓追问 | 追问页、本地表、恢复、停止 | B、D | 模拟器五项各问一次，含断网、切后台、杀进程、换账号；从 0.1.0 覆盖安装后档案还在 |
| F 联调与发布 | 迁移、部署、`versionCode` 递增、同一签名密钥出包 | E | 生产环境真机走通一次 |

A 要先部署，因为 QQ 回调地址是生产域名，本地联调走不通。每次部署和发包都要负责人明确同意。

QQ 审核如果仍未通过（见 §6），QQ 相关验收记为受阻，不挡账号密码部分交付。

### 服务端验收

- 用 Kotlin `EngineInputBuilders` 生成的五类样例 JSON 作为共享夹具（做法同城市搜索夹具），经适配层后都通过现有校验；八字无城市返回 `CITY_REQUIRED`。
- 客户端中途断开，之后查询能拿到完整回答，额度按实际用量结算。
- 同一 `requestId` 重试和两个并发请求都只调一次模型、只扣一次费，管理员账号同样成立。
- 停止后上游请求确实断开，按 §3.3 计费；停止与正常完成同时发生只结算一次。
- 模拟进程中断，由真实的 Worker 定时循环置 `failed` 并释放预留。
- 星座拦截的回答断线后能查到。
- 用别人的 `requestId` 查询或停止返回 404。
- 现有 Web 追问测试全部通过。

自动化和浏览器复验用本地假模型服务：把 `DEEPSEEK_BASE_URL` 指过去，不花额度。上线前做一次真实模型冒烟，先征得同意。

### 交付命令

各工单 `spec.md` 的 `## 交付命令` 一行一条：

```bash
pnpm --filter @repo/web build
node tooling/scripts/android-engine/run.mjs
cd apps/android && JAVA_HOME=/opt/homebrew/opt/temurin@21/Contents/Home ./gradlew build
```

工单 A 只需第一条。工单 B 第二条加 `--write-assets`（生成版本常量），并加 `pnpm --filter @repo/worker build`。安卓独有问题在独立审查里标 `human-verify`。涉及认证、计费、追问和命理推演，浏览器验收阶段不可跳过。

## 6. 风险与未验证项

| 风险 | 处理 |
| --- | --- |
| QQ 互联应用审核：部署记录 2026-10-09 显示返回 100008（审核未通过），之后无更新记录 | 工单 A 开工先在网页上试一次 |
| 手机浏览器里的 QQ 授权页能否唤起 QQ 应用，未验证 | 工单 D 真机确认；不能唤起时用户要在网页里输 QQ 账号或扫码 |
| 安卓和网页 QQ 登录得到同一账号，依据是同一应用 ID 返回同一用户标识，未查到官方文档 | 工单 D 真机登录时核对 |
| 签名密钥两份备份都未做（`.scratch/android-app/signing-status.txt`） | 发包前备份。丢了就无法覆盖安装，档案和对话随卸载丢失 |
| 新账号 20000 额度大约只够问 3–5 次 | 管理后台加额度；是否提高默认值另议 |
| 中文回答的本地估算明显低于实际用量 | 只影响“停止”时的扣费，偏向用户，接受 |
| 容器重启打断正在生成的回答 | 按中断处理并退还，用户重问 |
| 进程内登记表只适用单实例 | 扩容前要改 |
| 先用账号密码注册、又用 QQ 登录会得到两个账号（网页现状相同） | 额度和记录各算各的 |
| 注册不填邮箱的人忘记密码无法自助找回 | 注册页写明 |
| 应用从“完全离线”变为会联网传生辰 | 首次说明、设置页文案更新、日志不记生辰和问题 |
