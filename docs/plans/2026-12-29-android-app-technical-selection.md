# 命理工作台 Android 应用技术选型与实施方案

## 1. 文档状态

- 状态：已确认基线。首期范围和产品取舍于 2026-12-30 由负责人确认（见 1.3、2.2）
- 适用范围：`apps/android`、移动端 API、可替换的离线命理引擎、Android 本地优先数据层
- 首发平台：Android
- 后续平台：保留 iOS 复用 KMP 领域核心的空间
- 当前实现：尚未开始，本文件只记录方案与验收边界
- 方案确认：已确认采用原生 Android、全量 Jetpack Compose、SQLDelight、Ktor Client、本地优先同步和可替换的离线领域引擎

### 1.1 评审修订记录

本方案已吸收仓库现状评审，主要修订如下：

- 不再把“四学科立即全量 KMP 重写”作为首期硬前置，改为 `DestinyEngine` 接口、JS Bundle 可行性验证和按学科渐进迁移
- 把服务端命理记录、Web 云同步和 Dexie 历史迁移提前到 Android 同步之前
- 生辰档案改为整条记录版本冲突与副本保留，不使用字段级拼接
- 首期只使用 SSE，增加 `requestId` 状态查询和 AI 结果持久化，暂不引入 WebSocket
- Android 工程收敛为少量逻辑模块，KMP 只在验证通过的领域核心中使用
- 补充 `minSdk`、依赖注入边界、本地隐私威胁模型和首期分发策略
- M0 增加 `JavaScriptSandbox.isSupported()`、ROM、WebView 和星座 WASM 逐设备验证，并为星座保留 V1 缓存降级出口
- 服务端同步改为业务表 `changeSeq` + 客户端游标，加入 `deletedAt` 墓碑语义
- 补充 Android 构建隔离、Release Keystore 备份、APK SHA-256 和升级兼容纪律

### 1.2 二次评审修订记录（2026-12-30）

本次对照仓库代码复核，修订如下。与 1.1 冲突的条目以本节为准。

- 里程碑重排：离线 APK 先交付，登录与追问其次，云同步随后
- 追问断流恢复改为明确的改造项：生成过程与客户端连接解耦，结果持久化
- 生产部署基线更正为腾讯云 Docker + nginx
- 引擎验证补充代码搬迁前提、星历初始化方式、沙箱特性逐项检查，并增加隐藏 WebView 备用执行方式
- 同步游标改为按用户计数器分配 `changeSeq`，幂等记录独立成表，冲突规则统一为版本不匹配即拒绝
- 首期不做 Dexie 历史迁移和双写；生辰档案及其冲突处理后置
- 补充登录方式、刷新令牌、构建与分发、性能指标口径的约束
- 首期范围按负责人确认调整：纳入八字合盘和完整视觉效果，登录、AI 追问和云同步移出首期（见 2.2）

### 1.3 决定与待定事项

| 事项                    | 结论                                              |
| ----------------------- | ------------------------------------------------- |
| 换机与卸载后的记录      | 首期做备份文件的导出与导入（2026-12-30 确认）     |
| 分享图片                | 首期不做（2026-12-30 确认）                       |
| 专业与大众双模式（6.2） | 首期只做专业模式，沿用现有解释（2026-12-30 确认） |
| 投入与工期              | 待定，M0 结束时按里程碑给出                       |

## 2. 产品目标

将现有命理工作台扩展为一款面向家人和周边用户的专业 Android 应用，重点满足以下目标：

1. 八字、紫微、奇门、星座和八字合盘的排盘离线可用，安装后无需登录即可使用。若某台设备无法运行星座 WASM，其余模块照常可用，星座页提示本机暂不支持
2. 排盘结果、命理档案、已生成解读和设置具备本地优先体验
3. AI 命理顾问追问通过自有后端访问 DeepSeek Flash（后续阶段）
4. 使用专业命理视觉表达流金、夜幕、八卦、河图洛书、天干地支、九宫与周易元素
5. 复杂动效服务于仪式感、层级和反馈，保持中端设备稳定体验
6. 安卓与现有 Web 共享账号、历史档案和已生成内容（后续阶段：账号在 M3 打通，历史与内容在 M4 打通）
7. 领域规则与专业术语可版本化、可审阅、可做跨端一致性验证

### 2.1 当前仓库基线

以下事实是本方案的前置约束：

- `packages/db/prisma/schema.prisma` 当前只映射认证、AI 用量和配额模型，没有命理档案、排盘结果或解读业务表
- Web 命理历史的真值层当前是浏览器 Dexie，`history-store` 不执行服务端历史读取。整个历史列表存为一条键值记录，不按账号隔离，退出登录时不清理
- Web 没有可保存的生辰档案功能，只有排盘历史（生辰随 `formData` 保存）
- 引擎代码分散在两处：八字起盘和奇门在 `packages/shared`；八字断语组装、合盘、紫微、星座在 `apps/web` 内部
- 星座真实星历引擎 `@astrologer/ephemera` 含 WASM，并有客户端引用隔离守卫，只能由服务端代码引用。现用的 `createEphemeraSync` 只支持 Node 和 Deno
- Web 已有 Next.js Node.js Route Handlers 和 SSE 追问链路，配额使用 `requestId`、预留、结算和释放机制。客户端断开后服务端停止读取模型输出：已有输出按 `partial` 结算，没有输出按 `failed` 结算；回答全文不落库；同一 `requestId` 重试会被拒绝。admin 账号不做额度预留，没有这层幂等
- 追问接口由服务端按请求里的生辰参数重新排盘，不使用客户端盘面
- 刷新令牌通过 Cookie 传递，轮换时旧令牌立即删除。登录接口只接受用户名和密码；QQ、微信注册的账号初始没有密码和邮箱
- 生产部署是腾讯云 Docker + nginx（`DEPLOYMENT.md` §14），仓库里的 `vercel.json` 不是生产路径。移动端 API 继续放在现有 Node.js/Next.js 边界内
- 数据库变更必须手写增量 SQL，再用 `prisma migrate deploy`，禁止使用 `prisma migrate dev`
- 八字合盘同样由本地代码生成，一次给出恋爱、婚姻、朋友、合作四个视角。它要求双方时辰和出生地齐全、确认已获对方同意，只支持中国大陆和港澳台城市。组装代码反向引用了页面目录下的 `constants.ts` 和 `score.ts`
- 独立术语词表只有紫微一份（`packages/shared/src/ziwei-glossary.ts`）
- Web 星盘结果页用 WebGL 3D 场景，带 SVG 回退

### 2.2 首期范围

首期交付一个安装即用的离线排盘应用，对应 M0–M2。

纳入：

- 八字、紫微、奇门、星座和八字合盘的排盘与本地断语报告，内容与 Web 首屏一致
- 专业视觉系统、五个模块的盘面和仪式动效（第 6 节）
- 内置出生城市库和本地历史记录
- 备份文件导出与导入
- 私有 APK 分发和应用内版本检查

不纳入：登录、AI 追问、云同步、分享图片、大众模式。登录、追问和同步排在 M3、M4，相关设计（8.2–8.4、第 9 节）保留备用。

## 3. 已确认的关键决策

### 3.1 平台与 UI

- 首发只做 Android
- 未来 iOS 复用 KMP 领域核心
- 全量使用 Jetpack Compose
- 不新增 XML 页面
- 使用单 Activity、Navigation Compose 和状态驱动 UI
- 使用 Material 3 作为基础组件能力，自建专业命理 Design System
- 工具链版本基线（2026-12-31 依赖试探实测可行，负责人未单独确认）：Kotlin 2.0.21 + Compose 编译器插件 2.0.21 + Compose BOM 2024.10.01 + Navigation Compose 2.8.4 + SQLDelight 2.0.2。暂不升 Kotlin：最新 Compose 构件的 Kotlin metadata 版本高于 2.0.21 编译器能读的版本，升 Kotlin 可能连带升 Gradle / AGP

### 3.2 领域核心

- 首期五个模块的排盘必须离线，但不预先承诺立即全量迁移到 Kotlin Multiplatform
- 先定义稳定的 `DestinyEngine` 接口和版本化输入输出协议
- 首期先验证现有 TypeScript 核心能否打包为 Android 本地 JS Bundle，依次验证隔离 JavaScript 引擎、隐藏 WebView 和内置引擎
- 只有 JS Bundle 在某个学科用这些方式执行都不兼容、性能不达标或无法满足隐私边界时，才迁移该学科到 KMP 或 Android 原生实现
- KMP 只承载已经验证适合共享的纯计算、领域数据模型、规则版本、术语索引与跨端测试
- Android UI、Android 生命周期和 Android 图形 API 留在 Android 端
- 现有 TypeScript 结果作为黄金样例，迁移期间执行跨语言快照测试

### 3.3 离线和同步

- 即时排盘离线完成
- 历史档案、排盘结果、已生成解读和设置本地优先
- AI 追问需要网络连接
- 账号和云同步不在首期（见 2.2），下列账号与同步决策在 M3、M4 生效
- 安卓与 Web 使用同一账号体系，Android 只支持用户名和密码登录
- QQ、微信注册的账号先在 Web 个人页绑定邮箱，再用“忘记密码”设置密码（现有功能，依赖生产环境邮件通道可用）。Android 登录框只认用户名，用户名在个人页可见
- 排盘结果和解读使用不可变记录与幂等 ID
- 同步使用变更游标、版本号和幂等写入
- 生辰档案功能后置；立项后按整条记录比较版本，冲突时保留副本供用户选择

### 3.4 网络与模型

- Android 端使用 Ktor Client + Kotlin Serialization
- Android 端使用 OkHttp 引擎
- AI 输出使用 SSE 流式传输
- 首期不引入 WebSocket
- 每次 AI 请求使用幂等 `requestId`
- 移动端追问的生成过程与客户端连接解耦，断流后通过请求状态接口查询进行中状态或最终结果
- DeepSeek 密钥只保留在服务端
- Android 端只访问版本化移动端 API

### 3.5 性能档位

采用平衡档性能目标，并通过三级特效分级保留高级视觉效果：

- 冷启动 P95 ≤ 2 秒
- 首屏可交互 P95 ≤ 2.5 秒
- 本地排盘 P95 ≤ 200ms
- 关键页面 60fps 帧稳定率 ≥ 97%
- 高端设备允许启用 90Hz/120Hz 动效
- 中端设备优先保持稳定 60fps
- 温度、掉帧、内存压力和设备能力共同参与特效分级

### 3.6 Android 工程边界

- `minSdk 28` 作为首期候选，必须通过真实设备矩阵确认
- `compileSdk` 与 `targetSdk` 使用实施时的最新稳定版本
- Hilt 只用于 Android 壳层，KMP `commonMain` 使用构造注入和手写工厂
- 首期本地隐私基线为 Android 应用沙盒和设备锁；接入登录后用 Keystore 保护令牌。不宣称数据库字段已加密
- 需要更强的静态数据保护时，再以 SQLCipher 的启动、查询和包体基准决定是否接入
- 首期采用私有 APK 或内部测试分发，并提供应用内版本检查

## 4. 总体架构

```text
┌─────────────────────────────────────────────────────────────┐
│ Android App                                                 │
│                                                             │
│  Compose UI                                                 │
│  ├── feature-auth                                           │
│  ├── feature-destiny                                        │
│  ├── feature-history                                        │
│  └── feature-profile                                        │
│                                                             │
│  Android adapters                                            │
│  ├── Navigation Compose                                     │
│  ├── WorkManager                                            │
│  ├── Android Keystore                                       │
│  └── OkHttp engine                                          │
│                                                             │
│  DestinyEngine                                               │
│  ├── JsBundleEngine（首期可行性候选）                        │
│  ├── WebViewEngine（沙箱不可用时的备用候选）                 │
│  ├── EmbeddedJsEngine（不依赖设备 WebView 的备用候选）       │
│  ├── KmpEngine（验证通过后按学科接入）                       │
│  └── AndroidNativeEngine（必要时的 Android 适配）            │
│                                                             │
│  SQLDelight local database                                  │
└───────────────────────────────┬─────────────────────────────┘
                                │ Ktor REST / SSE
                                ▼
┌─────────────────────────────────────────────────────────────┐
│ Existing Node.js backend                                    │
│                                                             │
│  Mobile API BFF                                              │
│  ├── authentication                                          │
│  ├── destiny records and history sync                       │
│  ├── destiny validation                                      │
│  ├── AI advisor SSE                                          │
│  ├── AI request status and result                            │
│  └── quota and audit                                         │
│                                                             │
│  Existing shared services                                   │
│  ├── PostgreSQL                                             │
│  ├── Redis                                                  │
│  ├── BullMQ worker                                          │
│  └── DeepSeek Flash                                         │
└─────────────────────────────────────────────────────────────┘
```

## 5. Android 工程结构

安卓工程与现有 pnpm Monorepo 共存，目录建议如下：

```text
apps/android/
├── app/
│   ├── src/main/
│   └── build.gradle.kts
├── core/
│   ├── design-system/
│   ├── destiny-engine/
│   ├── data/
│   └── platform/
├── feature/
│   ├── auth/
│   ├── destiny/
│   ├── history/
│   └── settings/
├── benchmark/
├── build.gradle.kts
├── settings.gradle.kts
└── gradle/
```

### 5.1 模块职责

| 模块                  | 职责                                                                      |
| --------------------- | ------------------------------------------------------------------------- |
| `app`                 | 应用入口、依赖注入装配、全局导航、进程级配置                              |
| `core/design-system`  | 色彩、字体、形状、组件、动效曲线、特效等级                                |
| `core/destiny-engine` | `DestinyEngine` 接口、JS Bundle（沙箱与 WebView）适配、KMP 适配和黄金样例 |
| `core/data`           | SQLDelight schema、Ktor API、SSE、同步和本地数据映射                      |
| `core/platform`       | Android Keystore、设备能力、温度、刷新率和图形能力探测                    |
| `feature/*`           | 页面状态、用户操作、页面组合和领域用例调用                                |
| `benchmark`           | Macrobenchmark、启动基准、滚动基准、排盘基准和帧稳定性测试                |

首期优先使用少量 Gradle 模块和清晰的包边界。只有当依赖关系稳定、构建时间和团队协作确实需要时，再拆分更多独立模块。

## 6. UI 与视觉系统

### 6.1 视觉方向

Android 使用独立的专业命理视觉系统，Web 端保持现有产品视觉。安卓视觉重点包括：

- 墨黑与深夜蓝作为主要背景
- 鎏金用于主轴、规则重点、仪式性 CTA 和重要结果
- 朱砂、青玉、月白用于五行、九宫和状态语义
- 八卦、河图洛书、天干地支、九宫和周易纹样作为结构化装饰
- 使用线条、刻度、印章、牌面和卷轴感组织信息层级
- 装饰密度服从阅读和操作，不覆盖命盘数据

### 6.2 术语模式

首期只做专业模式，大众模式后置。完整设计提供两种模式：

- 专业模式为默认模式，展示完整术语、格局、判断依据和规则来源
- 大众模式展示白话结论，保留术语解释入口

两种模式使用同一套排盘结果和规则，差异集中在文案投影层。术语解释来自版本化本地知识库，AI 只负责补充解读。

### 6.3 动效策略

#### Compose 原生动效

- 页面层级、卡片展开、抽屉、分段切换和手势反馈
- 入场采用短距离位移、透明度和裁剪变化
- 共享元素转场只用于命盘揭示、重要结果和跨页面上下文保持

#### Canvas 与 Shader

- 八卦旋转、九宫高亮、五行流动、星盘环层和仪式性粒子
- AGSL Shader 负责渐变、光晕、噪声、金属流光和星尘
- Android 13 以上启用更完整的 RuntimeShader 能力
- 低版本提供 Canvas、渐变和静态纹理回退

#### Lottie

只用于少量设计师制作的仪式动效，例如：

- 起盘揭示
- 流金扫光
- 星尘聚合
- 结果完成印章

数据驱动图形仍由 Compose 和 Canvas 负责，以便跟随真实排盘结果、适配特效等级和控制性能。

### 6.4 特效等级

| 等级   | 适用场景                     | 策略                                                   |
| ------ | ---------------------------- | ------------------------------------------------------ |
| 高品质 | 高端设备、低温、稳定高刷新率 | 启用完整光晕、粒子、Shader、较高采样和 120Hz 动效      |
| 平衡   | 主流中端设备                 | 降低粒子数量、模糊半径和 Shader 采样，保持主要仪式动效 |
| 省电   | 低电量、高温、持续掉帧       | 关闭持续粒子和高成本模糊，只保留关键反馈与状态变化     |

用户可以手动覆盖自动等级，界面需要提示发热与耗电影响。

### 6.5 盘面呈现

盘面是首期视觉的主体，动效排在它之后。内容以 Web 现有结果页为准。

| 模块 | 盘面与核心内容                             | 手机端要解决的问题                                                     |
| ---- | ------------------------------------------ | ---------------------------------------------------------------------- |
| 八字 | 四柱（含藏干）、五行分布、大运、分析与总结 | 四柱并排的信息密度，大运横向滑动                                       |
| 紫微 | 十二宫盘、中央命盘信息、三方四正连线、四化 | 360dp 宽时 4×4 盘每格约 90dp，星曜多的宫位需要缩写、点宫放大或缩放查看 |
| 奇门 | 九宫盘、态势定调、图例                     | 单格内的信息层级                                                       |
| 星座 | 本命星盘、三要素、生活模块                 | 星体聚集时的避让                                                       |
| 合盘 | 双方命盘对照、四种关系视角、六维档位       | 窄屏上两人信息的排布                                                   |

### 6.6 视觉定稿

- 起点用 Web 已有的紫微夜幕主题（鎏金、深空底）和星盘配色（`DESIGN.md` 2.4），与 6.1 方向一致
- 写 Compose 页面前，用真实排盘数据按手机尺寸出五个模块关键页面的静态样稿，负责人确认后开发
- 仪式动效默认用 Compose、Canvas 和 AGSL 实现；有设计师素材时才用 Lottie
- 星盘首期做 2D，不做 Web 那样的 WebGL 3D 场景
- 盘面固定术语使用开源授权的宋体（如思源宋体）子集，随 APK 内置，不依赖各家系统字体；占星符号沿用 Web 的自绘图形
- 跟随系统的减弱动画设置

## 7. 离线命理引擎与 KMP 边界

### 7.1 `DestinyEngine` 契约

Android 首屏依赖统一的 `DestinyEngine` 接口，不直接依赖某一种计算实现。接口至少需要包含：

- 输入标准化
- 时区和历法参数
- 学科与规则版本
- 命盘结果
- 确定性断语结果
- 术语引用
- 引擎版本和计算耗时
- 可序列化错误模型

页面只依赖 `DestinyEngine`，不直接知道结果来自 JS、KMP 还是 Android 原生实现。

### 7.2 首期 JS Bundle 可行性验证

前置工作按以下顺序进行：

1. 为现有 TypeScript 引擎固定黄金样例
2. 打包试验：用 esbuild 直接从现有路径打包五个模块，在没有 Node 和浏览器 API 的纯 JS 环境里运行并对比黄金样例，不改生产代码。星座引擎需要把 `createEphemeraSync` 换成包内的 `fromWasmSync`，自行传入 WASM 字节
3. 真机验证通过后，才把 `apps/web` 内的排盘与断语代码搬到 `packages/`，抽出可测试的引擎入口。搬迁改动的是 Web 命理推演生产代码，按项目 QA 流程执行。合盘依赖的 `score.ts` 与 `constants.ts` 里的 `DIMENSIONS_BY_RELATION` 移出页面目录（`constants.ts` 其余 UI 常量与功能开关留在页面目录），星座的客户端引用隔离守卫留在 `apps/web` 并扩展为能解析引擎包（2026-12-30 细化，见 ADR-0096）

执行方式按以下顺序验证：

1. AndroidX JavaScriptEngine 沙箱
2. 隐藏 WebView：用 `WebViewAssetLoader` 加载应用内资源，运行同一份 JS Bundle。它能否在不挂载界面时稳定执行需要实测
3. 随 APK 内置的 JS 引擎（如 QuickJS）：行为不随设备变化；默认不支持 WASM，预计只能覆盖八字、紫微、奇门和合盘

验证以“安装即用”为准，不能要求使用者升级 WebView 或系统组件。

验证范围包括：

1. 八字、紫微、奇门、星座和合盘是否都能启动
2. 在每台目标设备上记录 `JavaScriptSandbox.isSupported()`、系统版本、ROM、WebView 版本和失败原因
3. `isSupported()` 通过后逐项检查沙箱特性：`JS_FEATURE_WASM_COMPILATION`、`JS_FEATURE_PROVIDE_CONSUME_ARRAY_BUFFER`、`JS_FEATURE_PROMISE_RETURN`。脚本或结果超过 Binder 事务限制时还需要 `JS_FEATURE_EVALUATE_FROM_FD` 或 `JS_FEATURE_EVALUATE_WITHOUT_TRANSACTION_LIMIT`
4. `iztro`、历法依赖和奇门规则是否依赖 Node 或浏览器 API
5. `Intl.DateTimeFormat` 的时区换算在各设备上是否与黄金样例一致，样例包含中国 1986–1991 年夏令时
6. 星座 `@astrologer/ephemera` WASM 是否能在目标环境加载
7. QuickJS 等替代引擎不默认具备 WASM 能力，若作为回退必须单独验证星座引擎
8. 引擎启动、单次排盘、连续排盘和异常恢复的耗时
9. Bundle 体积、内存占用、线程隔离和数据传输成本
10. Android 真实中端设备上的 P95 是否满足 10.3 的排盘目标

以上执行方式都只是可行性候选。验证通过前，不把任何一种视为已确定的生产方案，也不预先承诺 20–50ms 排盘耗时。

#### 7.2.1 验证结论（2026-12-30，工单 02 / 06a / 06b）

**首期五个模块统一走「JS Bundle + AndroidX JavaScriptSandbox」。**
不需要隐藏 WebView，不需要内置 JS 引擎，不需要为任何模块重写 Kotlin。

| 验证项 | 结果 |
| --- | --- |
| 引擎是否依赖 Node 或浏览器 API | **零依赖**。打包产物 `node:` 引用 0 处，`process`/`require`/`Buffer`/`window`/`document` 全为 0 |
| 纯 JS 沙箱能否算出与 Web 一致的结果 | **能**。`node:vm` 空上下文里五模块 29/29 与黄金快照逐字段一致 |
| 真实安卓沙箱能否算出与 Web 一致的结果 | **能**。真机（OPPO PHZ110 / Android 17 / WebView 159）29/29 一致 |
| 飞行模式能否端到端出盘 | **能**。真机完全断网（`Active default network: none`）下 29/29 一致 |
| 沙箱特性支持情况 | 真机八项 `JS_FEATURE_*` **全部支持**，含 `EVALUATE_WITHOUT_TRANSACTION_LIMIT`（紫微 2829K bundle 不撞 Binder 上限） |
| 20–50ms 排盘目标 | **未达成**。真机单次排盘：奇门 39ms、八字 67ms、紫微 163ms、星座 197ms、合盘 156ms |

**已确认的运行前提**：

- `Intl`（完整 ICU + IANA tzdb）是五个模块的硬依赖。夏令时与真太阳时口径全靠它，缺了直接算错
- 安卓沙箱**不提供 `TextEncoder` / `TextDecoder`**，星座的 `ephemeris.mjs` 需要它们
  → 已写纯 JS 垫片（`apps/android/app/src/main/java/chunfen/mingli/engine/JsPolyfills.kt`）。
  这不是安卓独有，任何精简 JS 运行时（含 QuickJS）都要补
- 星座的 WASM 走 `fromWasmSync` + 宿主注入字节（254KB），随包带一个 `.wasm` 即可，
  不需要额外的 `.bin` 数据文件

**仍待补的设备覆盖**：目前只测了一台 WebView 159 的国产 ROM 旗舰机。
`minSdk 28`（Android 9）设备、中端真机、长期未更新 WebView 的机器都还没测 ——
WebView 旧的机器才是 `JS_FEATURE_*` 缺失的高发区。工单 06b 继续跟进。

**执行环境选型**：`javascriptengine` 稳定版（1.0.0–1.1.1）只提供
`createConnectedInstanceAsync`；`createSharedSandboxAsync` / `createDedicatedSandboxAsync`
是 1.2.0-alpha01 新增的。首期用稳定版，因此没有 API 29+/28 的通道差异
（`createConnectedInstanceAsync` 在 API 26+ 都可用），代价是同一应用只能有一个沙箱实例。

### 7.3 KMP 与原生迁移策略

- JS Bundle 能稳定运行的学科，首期优先复用同源实现
- 目标设备不支持 JavaScript 沙箱时，先用已验证的隐藏 WebView 或内置引擎
- 各种 JS 执行方式都不兼容或性能不达标的学科，单独迁移到 KMP 或 Android 原生实现
- 任何情况下都不能静默退回在线计算
- 若某台设备无法运行星座 WASM，星座页面提示本机暂不支持，不能阻塞其他模块交付。首期没有后端，不存在联网兜底
- KMP 只承载纯计算、领域模型、规则版本、术语索引与跨端测试
- Compose UI、Android 生命周期、网络、本地数据库和图形 API 留在 Android 端
- 未来 iOS 只复用已经通过快照测试的 KMP 模块，不为预期平台提前重写全部规则

### 7.4 黄金样例

1. 为现有 TypeScript 排盘逻辑建立固定输入样例
2. 固化四学科和合盘的关键输出为黄金快照
3. 记录允许差异、舍入规则和引擎版本
4. JS、KMP 和服务端结果都与同一份样例比较
5. 不用人工肉眼判断跨端结果一致性

奇门规则迁移优先建立更多基准样例。现有 BullMQ Worker 继续服务 Web 与 AI 追问，Android 离线结果必须经过同一套契约校验。

## 8. 本地优先数据与同步

### 8.1 SQLDelight 数据边界

当前 Web 只把命理档案保存在浏览器 Dexie，服务端还没有命理业务真值表。因此云端数据底座必须先于 Android 跨端同步落地。离线排盘不依赖云端，排在同步之前交付。

首版服务端建议使用少量稳定实体，报告主体保留 JSONB，避免一开始把四学科差异过大的载荷过度规范化。服务端不为每台设备单独维护同步游标，客户端保存自己的游标：

- `ai_runs`（M3）
- `destiny_records`（M4）
- `sync_counters`：每个用户一行，分配 `changeSeq`（M4）
- `sync_mutations`：记录已处理的 `clientMutationId` 及结果（M4）
- `destiny_profiles`（后置，随生辰档案功能立项）

移动端 SQLDelight 建议包含以下本地实体：

- `DestinyRecord`、`GlossaryEntry`、`AppSettings`（M1）
- `UserProfile`、`AiRun`（M3）
- `SyncMutation`、`SyncCursor`（M4）
- `BirthProfile`（后置）

`DestinyRecord` 从 M1 起使用稳定 ID，并保存 `discipline`、`recordType`、`schemaVersion`、`engineVersion` 和 `payload`。M4 通过 SQLDelight 迁移追加 `revision`、`changeSeq`、`deletedAt` 和归属用户。M1 未登录时产生的本地记录如何归属到账号，在 M4 设计时确定，默认由用户确认后上传。确定性报告与 AI 追问记录分开标记，便于隐私设置、迁移和版本升级。`ai_runs` 接入同步时同样需要 `changeSeq` 和 `deletedAt`。

生辰、地点、盘面和追问内容属于敏感数据。首期明确依赖 Android 应用沙盒和设备锁，不宣称 SQLDelight 默认提供数据库加密。SQLCipher 只有在威胁模型确认需要时再评估，并以真实设备基准决定是否接入。

### 8.2 同步规则（M4）

- 每个本地实体使用稳定 ID
- 每次写入带 `updatedAt`、`baseRevision` 和 `deviceId`
- `changeSeq` 从该用户在 `sync_counters` 的计数器行分配，递增与业务写入处于同一事务。行锁让同一用户的写入串行提交，避免后分配的号先可见、游标越过尚未提交的记录。不能直接用数据库序列
- 同一用户的所有同步表共用这个计数器，每条变更分配独立的 `changeSeq`，增量拉取游标就是一个数值。客户端 SQLDelight 保存上次拉取游标，服务端不维护设备游标表
- 写入携带全局唯一 `clientMutationId`，记入 `sync_mutations` 并建立唯一约束，重复提交直接返回上次结果
- `baseRevision` 与服务端当前版本不一致时拒绝写入，客户端保留副本供用户处理
- 排盘结果、报告和追问记录保持不可变
- 同步失败进入本地队列，由 WorkManager 在满足网络与电量条件时重试
- 冲突保留审计信息，禁止静默删除用户历史内容

生辰档案功能立项后追加：`BirthProfile` 按整条记录比较版本，不拼接出生日期、时间、地点和时区；昵称、备注和标签是否按字段合并届时再定。

### 8.3 删除同步（墓碑，M4）

- `destiny_records` 和 `ai_runs`（以及后置的 `destiny_profiles`）使用 `deletedAt` 软删除，不直接物理删除
- 删除操作递增 `changeSeq`，并通过增量拉取下发墓碑记录
- 客户端收到墓碑后删除或隐藏本地记录，同时记录已应用的 `changeSeq`
- 墓碑保留到约定的清理窗口结束，清理前必须支持过期游标回退到全量快照
- 删除与恢复都必须校验用户归属、版本和 `clientMutationId`

### 8.4 Web 历史（M4）

首期不做 Dexie 到云端的历史迁移，也不做双写。M4 起 Web 的新记录直接读写云端。

前提是产品尚无真实用户（2026-12-27 确认）。M4 开工前复核一次；若那时已有需要保留的浏览器历史，重新评估迁移方案。

无论是否迁移：

- Web 接入云端读写时，本地历史缓存必须按账号隔离，退出登录后不向下一个账号展示
- 不在用户未确认的情况下静默上传浏览器中的生辰和追问内容

## 9. 移动端 API（M3、M4）

### 9.1 API 原则

- 使用独立版本前缀，例如 `/api/mobile/v1`
- 请求和响应模型使用 Kotlin Serialization 对应的稳定 schema
- API 不直接暴露页面组件状态
- 所有错误使用统一错误码、用户文案和可重试标记
- API 支持幂等键、变更游标和客户端版本号
- 服务端继续负责认证、配额、审计、模型调用和最终权限校验
- 移动端 API 运行在现有 Node.js/Next.js 服务边界内，不另起 WebSocket 服务
- 需要长时间运行的任务继续由 Worker 处理，移动端通过状态接口获取结果
- 同步拉取使用 `GET /api/mobile/v1/sync/pull?cursor=<changeSeq>`，响应包含数据变更与墓碑记录

### 9.2 首批 API 范围

M3：

- 移动端专用的登录、刷新令牌、退出登录接口。刷新令牌在请求体和响应体中传递，不依赖 Cookie
- 刷新令牌轮换给旧令牌留一个短宽限期，响应丢失后重试不掉线。宽限期时长和重放处理在 M3 设计时确定
- 用户档案读写
- AI 顾问追问 SSE
- AI 请求状态、最终结果、断流恢复查询和主动取消
- 配额状态查询
- 设备与应用版本上报

M4：

- 命理记录同步
- 排盘结果上传与拉取
- 术语库版本检查与增量更新

### 9.3 AI 追问断流契约

现有链路在客户端断开时停止生成并结算（见 2.1），不能满足本节要求。M3 需要单独改造，先只用于移动端接口，Web 现有链路不动：

- 生成过程与客户端连接解耦：连接断开后服务端继续读取模型输出，完成后落库并按实际用量结算
- 用户点“停止”走显式取消接口，服务端据此终止生成并结算
- 生产是常驻 Node 进程，可在 Web 进程内继续生成；是否改交给 Worker 在 M3 设计时确定
- 进程重启等原因中断的运行记录要能转为失败终态并释放预留

接口契约：

- 客户端在首次请求时生成稳定 `requestId`
- 服务端用 `requestId` 绑定 AI 运行记录、配额预留和最终结果
- 幂等以 `ai_runs` 的 `(userId, requestId)` 唯一约束为准，不依赖额度预留，admin 账号同样生效
- 请求携带客户端 `engineVersion`。与服务端不一致时，响应标明追问基于服务端重算的盘面，客户端提示升级
- SSE 发送 `started`、`text-delta`、`done`、`error` 等事件
- 客户端断流后先请求 `/ai/requests/{requestId}`
- 已完成时直接恢复最终结果，进行中时显示可恢复状态，失败时读取服务端终态
- 使用同一 `requestId` 重试不得重复调用模型或重复扣费
- AI 运行记录保存结果状态和必要的最终文本，不保存无意义的中间片段

### 9.4 部署边界

- 移动端 API 直接落在现有 Next.js Route Handlers，使用 Node.js Runtime
- 生产是自建 Docker，`maxDuration` 不起限制作用，超时由 nginx 决定
- nginx 需要为 `/api/mobile/` 单独配置 location，读超时对齐 `/api/destiny/` 的 300 秒；默认 60 秒没有数据就断开。该 location 要设置 `X-Real-IP` 和 `X-Forwarded-For`（现有 `/api/destiny/` 块没有设置）：认证限流按这两个头取客户端 IP，缺失时客户端可以伪造，没带头的请求会共用一个限流桶。仓库里的 `infra/docker/nginx.conf` 是模板，改动前核对服务器上的实际配置
- SSE 响应沿用 `SSE_HEADERS`（含 `X-Accel-Buffering: no`），不能假设连接无限时长
- 需要长时间处理的任务必须拆成 Worker 任务和状态查询，不通过 WebSocket 绕过部署约束（追问生成见 9.3）
- 移动端 Bearer Access Token 与现有 RefreshToken 的摘要存储和吊销策略保持一致，轮换按 9.2 调整
- 新增命理业务表时遵守当前 Prisma 部分映射纪律，手写增量 SQL 后执行 `prisma migrate deploy`

## 10. 性能工程

### 10.1 构建优化

- 配置 Baseline Profiles
- 使用 R8 和资源压缩
- 按功能延迟初始化非首屏模块
- 大型动效资产按功能拆分
- 对高成本图形效果提供 API 级回退
- 让本地排盘核心避免主线程阻塞

### 10.2 测量工具

- Macrobenchmark 测量冷启动、热启动和首屏交互
- JankStats 记录真实帧抖动
- Perfetto 分析主线程、渲染线程、数据库和网络时序
- Android Studio Profiler 分析内存、CPU、功耗和 GPU
- 真实中端设备作为性能基线

### 10.3 首批性能验收

- 冷启动 P95 ≤ 2 秒
- 首屏可交互 P95 ≤ 2.5 秒
- 本地排盘 P95 ≤ 200ms（引擎已就绪时）。首次启动引擎单独计量，目标值由 M0 实测后给出
- 关键页面 60fps 帧稳定率 ≥ 97%。帧稳定率指帧耗时不超过 16.7ms 的帧占比，测试场景和采集工具在 M0 固定
- 进入后台后停止持续粒子和持续 Shader 动画
- 长列表使用稳定滚动策略，避免嵌套滚动容器

## 11. 安全与隐私

- 模型供应商密钥只保留在服务端
- Android 使用短期访问令牌与安全刷新令牌
- Android Keystore 只保护刷新令牌、访问令牌和未来启用的数据库加密密钥，本地数据库记录依赖应用沙盒与设备锁保护
- 作为引擎的隐藏 WebView 只加载应用内资源，禁止访问网络和外部页面
- 明确配置 `android:allowBackup` 和数据提取规则：云备份排除本地数据库，设备间迁移保留。换机主要靠备份文件导出与导入，导出前提示文件包含生辰信息
- 分享卡默认脱敏精确出生时间和地点
- 追问接口服务端重新校验当前用户与命盘归属
- 日志禁止记录完整生辰、地点、令牌和完整追问内容
- 专业术语和解读内容保留来源与版本，便于审阅和追溯

### 11.1 Android 构建与分发纪律

- `apps/android` 的 Gradle 产物、`.gradle`、`build` 和 APK 输出不得进入 Docker 构建上下文和 Vercel 部署上下文
- M0 同步检查 `.dockerignore`（仓库目前没有，Web 与 Worker 的 Dockerfile 都执行 `COPY . .`）、`.vercelignore`、ESLint 忽略规则和 Turbo 过滤范围，避免 Android 目录污染 Web 构建
- 生成任何签名密钥前，先在 `.gitignore` 排除 `*.jks`、`*.keystore`、`keystore.properties` 和 `*.apk`。`git-sync.sh` 会执行 `git add .` 并推送
- Release Keystore 固定离线备份，禁止提交仓库或写入日志
- 私有 APK 下载页提供版本号、`versionCode` 和 SHA-256 校验值
- 应用内版本检查只允许单向升级，升级前保留本地 SQLDelight 数据
- 为 Android 9 及以上设备（与 `minSdk 28` 一致）提供未知来源安装权限引导
- 丢失签名密钥视为发布阻断事件，不能用新密钥覆盖安装旧版本

## 12. 实施阶段与交付物

里程碑编号即执行顺序。M0–M2 是首期，M3、M4 是后续阶段。

### M0 引擎可行性验证与视觉定稿

引擎和视觉两条线可以并行。

交付物：

- 四学科和合盘的 TypeScript 黄金样例
- `apps/web` 内排盘与断语代码搬到 `packages/`，Web 行为不变
- Android 工程最小骨架
- `DestinyEngine` 接口和版本化输入输出协议
- JS Bundle Engine POC（沙箱、隐藏 WebView、内置引擎）
- 星座 WASM 以及紫微、八字、奇门、合盘运行兼容性报告
- 真实中端设备和 `minSdk` 验证矩阵，包含 `JavaScriptSandbox.isSupported()`、沙箱特性检查、国产定制 ROM、长期未更新 WebView 和 WASM 结果
- 五个模块关键页面的静态视觉样稿
- Android 构建隔离清单，覆盖 `.dockerignore`、`.gitignore`、`.vercelignore`、ESLint 忽略规则和 Turbo 过滤范围
- 各里程碑工作量估计

验收：工程可编译，至少完成一个学科端到端离线排盘。五个模块逐一给出“JS Bundle + 沙箱、JS Bundle + WebView、JS Bundle + 内置引擎、迁移 KMP 或迁移 Android 原生”的明确结论，不能凭假设进入大规模重写。视觉样稿经负责人确认。

### M1 离线排盘与盘面

交付物：

- Compose 应用壳层、导航和 Design System
- 五个模块的录入、排盘、盘面（6.5）和本地断语报告
- 内置出生城市库
- 合盘的对方同意确认和四种关系视角
- SQLDelight 本地历史与报告恢复
- 备份文件导出与导入
- Release Keystore 生成与离线备份，第一个发给家人的试用包就用它签名（换密钥只能卸载重装，记录会丢）

验收：全新安装后在飞行模式下即可完成五个模块排盘并查看历史，排盘结果与黄金样例一致，360dp 宽的手机上盘面可读。某学科未通过 JS 执行验证时，使用已计划的 KMP 或原生替代实现，不得把在线调用伪装成离线。

### M2 仪式动效、性能收口与首期发布

交付物：

- 流金、星尘、八卦、九宫和星盘动效
- 起盘揭示等仪式动画
- 高品质、平衡、省电三档校准
- Baseline Profile、Macrobenchmark 和 JankStats 基线
- 真实中端设备验收记录
- APK SHA-256、安装引导和私有分发流程
- 应用内版本检查（联网时执行，失败不影响离线使用）

验收：达到平衡档性能门槛，关键流程无明显掉帧，视觉效果在三档设备上保持完整信息层级，可以分发给首批家人和周边用户。

### M3 登录与 AI 追问（后续阶段）

交付物：

- Ktor Client
- 移动端登录、刷新令牌和退出登录接口
- Android 登录页、Keystore 令牌存储和断网状态提示
- 追问生成与连接解耦、`ai_runs` 增量 SQL、结果持久化、状态查询和主动取消
- SSE 流式追问和断流恢复
- 配额幂等结算和错误状态展示
- nginx `/api/mobile/` 配置

验收：生成过程中切后台或断网，重连后能取回完整回答。同一 `requestId` 重试不重复调用模型、不重复扣费，admin 账号同样成立。主动取消后停止生成并按实际用量结算。Web 现有追问行为不变。

### M4 云端数据底座与同步（后续阶段）

交付物：

- `destiny_records`、`sync_counters` 和 `sync_mutations` 的增量 SQL，`ai_runs` 追加 `changeSeq` 和 `deletedAt`
- 客户端 SQLDelight 的 `SyncCursor` 与 `SyncMutation` 表及本地表迁移
- Web 端云端读写和增量拉取，本地缓存按账号隔离
- Android 同步与 WorkManager 重试
- 删除墓碑下发、过期游标回退和本地删除应用

验收：安卓与 Web 可以访问同一账号的历史数据。同一用户并发写入时增量拉取不漏记录。重复提交不产生重复记录。删除记录可以跨端传播，离线设备同步后不会让已删除记录复活。

## 13. 风险与处理方式

| 风险                                                | 影响                    | 处理方式                                                                                                                   |
| --------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 现有 JavaScript 排盘库无法直接用于 Android 本地运行 | 可能被迫迁移复杂规则    | 先做 `DestinyEngine` + JS Bundle POC，按学科选择 JS、KMP 或原生实现                                                        |
| JavaScriptSandbox 或星座 WASM 不受目标设备支持      | 某个学科无法离线        | M0 逐设备测量，依次用隐藏 WebView、内置引擎、KMP/原生实现；星座仍不可用时提示本机暂不支持                                  |
| 四学科 KMP 重写成本过高                             | M1 长期停滞             | 不把全量 KMP 作为首期前置，只有验证失败或性能不达标的学科才迁移                                                            |
| Web 没有命理服务端真值表                            | 安卓无法与 Web 共享历史 | M4 补服务端记录表和 Web 云端读写                                                                                           |
| 奇门规则复杂                                        | 结果偏差风险高          | 增加基准样例，先迁移纯计算核心，再接 UI                                                                                    |
| 高成本 Shader 影响中端设备                          | 掉帧与发热              | 三级特效分级、运行时探测和 API 回退                                                                                        |
| 同步游标漏记录                                      | 某条历史永远拉不到      | `changeSeq` 由用户计数器行在写入事务内分配                                                                                 |
| SSE 断流丢失已扣费回答                              | 用户体验和配额错误      | 生成与连接解耦、结果持久化、`requestId` 幂等和状态查询                                                                     |
| 专业术语表达不稳定                                  | 用户信任下降            | 本地术语库、人工审核、来源和版本管理                                                                                       |
| KMP 生态增加构建复杂度                              | 开发效率下降            | KMP 只承载领域核心和可共享数据，不把 Android UI 强行放入共享层                                                             |
| 本地数据库保护边界模糊                              | 形成错误安全承诺        | 首期明确沙盒 + 设备锁威胁模型，SQLCipher 以基准决定                                                                        |
| 分发和命理内容合规不确定                            | 无法顺利交给家人使用    | 首期私有 APK/内部测试，商店上架与合规作为独立发布阶段；Google 开发者验证计划 2027 年推向全球，分发前复核认证设备的安装限制 |
| 客户端与服务端引擎版本不一致                        | 追问解读的盘与屏幕不同  | 请求携带 `engineVersion`，不一致时标注并提示升级                                                                           |
| 移动网络丢失刷新响应                                | 用户被迫重新登录        | 刷新令牌轮换保留短宽限期                                                                                                   |
| 紫微十二宫在窄屏放不下                              | 盘面难读                | M0 样稿用星曜最密的真实命盘验证                                                                                            |
| 视觉做完才发现不满意                                | 返工                    | 样稿经负责人确认后再写 Compose 页面                                                                                        |

## 14. 明确不纳入首期的内容

- 全局真 3D 宇宙工作台
- Android 端直连 DeepSeek
- 完整离线 AI 追问
- 大量 Lottie 或 Rive 动效资产
- Web 端视觉系统同步重做
- 为了跨平台而引入 Compose Multiplatform UI
- 首期直接全量重写四学科 KMP 核心
- 首期 WebSocket 长连接
- Dexie 历史迁移与双写
- 生辰档案功能及其跨端冲突处理
- Android 端的 QQ、微信原生登录
- 登录、AI 追问和云同步（M3、M4）
- 星盘 WebGL 3D 场景

## 15. 后续实现入口

排期和工单在 `.scratch/android-app/map.md`（本机目录，不入库）。顺序原则：

1. P0 先消除风险：黄金样例、打包试验、视觉样稿、真机验证，之后才搬迁生产代码
2. P1 先打通八字一个模块并发出试用包，再做紫微、合盘、奇门、星座和备份
3. P2 做仪式动效、性能收口和正式发布

后续每个里程碑都需要独立的 `spec.md`、测试证据和性能记录。涉及认证、历史、追问、计费或命理推演的生产代码时，按项目 QA 流程执行真实浏览器和 Android 真机验证。
