# 0096. 命理引擎下沉到 @repo/destiny-engine

* **编号**：ADR-0096
* **状态**：已接受
* **日期**：2026-12-30
* **决策者**：位笑雨（产品负责人）与 AI 结对收敛（经 grill-with-docs 逐项问答确认）
* **范围**：八字断语组装、紫微斗数、八字合盘、星座寰宇的排盘与断语代码位置；引擎包的入口形状；`@repo/shared` 子路径导出；星历包替身；客户端隔离守卫；安卓打包脚本位置

## 背景

- 引擎代码分散在两处：八字起盘与奇门在 `packages/shared`；八字断语组装、合盘、紫微、星座在 `apps/web`（方案 §2.1）。
- 方案 §7.2 第 3 条：真机验证通过后，才把 `apps/web` 内的排盘与断语代码搬到 `packages/`。工单 06a / 06b 已验证（五个模块 29/29 与黄金样例一致、断网可出盘）。
- ADR-0095 §12 曾决定星座断语库留在 `apps/web/src/lib/astrology/`、不迁 `packages/shared`，理由是避免 `runtimeDepsOid` 跨包闭合变动与大量路径搬家。
- 工单 02 实测（`.scratch/android-app/spike/README.md`）：`@repo/shared` 根 barrel 的 `export * from './birthplace'` 会把 490K 出生城市库（bundle 内 619K）拖进每个 bundle，esbuild 剔不掉；剔除后各省约 600K（八字 1950K→1331K、奇门 1736K→1117K、合盘 1878K→1258K、紫微 2829K→2209K）。这些是工单 02 的数，07 搬迁后须重测确认，不预先当作已证实的新数字。

## 决策

1. **新建 `packages/destiny-engine`（`@repo/destiny-engine`），不搬进 `packages/shared`。** ADR-0095 §12「不迁 `packages/shared`」的字面仍成立；被取代的是「断语库留在 `apps/web`」这一位置决策。
2. **搬什么。** 八字断语组装（`api/destiny/_lib/bazi/` 5 个文件）、紫微（`ziwei-chart.ts` + `ziwei/` 8 个文件）、合盘（`compatibility-chart.ts` + `compatibility/` 3 个文件 + 页面目录的 `score.ts` 与 `DIMENSIONS_BY_RELATION`）、星座 16 个文件（排盘与断语）。不搬：追问链路（`copilot.ts`、prompt）、API 请求校验、客户端请求 / 历史 / 展示、示例盘、表单预览、追问事件。
3. **入口。** 五个模块各一个显式窄入口（`@repo/destiny-engine/bazi` 等），原样再导出现有函数、签名不变；其中 `./qimen` 只是对 `@repo/shared/qimen` 的再导出，奇门源码不搬（八字起盘、奇门、出生时刻留在 `@repo/shared`）。07 不新增统一门面，`DestinyEngine` 统一接口留到工单 08 在安卓侧定义。
4. **引擎包不出现 `@repo/shared` 根导入。** `packages/shared` 按现有风格补子路径导出（`./bazi-chart`、`./lunar-calendar`、`./decade-fortune`、`./birth-time`、`./ziwei-glossary`、`./destiny-report`、`./compatibility-contract`、`./qimen`，以实际 import 为准），搬过去的文件全部改引子路径。Web 其余引用点不动。
5. **合盘页面目录的 `constants.ts` 拆开。** 只有 `DIMENSIONS_BY_RELATION` 进引擎包；功能开关 `BAZI_COMPATIBILITY_ENABLED`（模块顶层读 `process.env.NEXT_PUBLIC_BAZI_COMPATIBILITY_ENABLED`）、表单选项、报告文案与 `createDefaultPartnerForm` 留在页面目录。引擎路径上不再有 `process.env`，安卓打包不需要 define 内联。
6. **星座星历。** 引擎源码不改（仍 import `@astrologer/ephemera`）；安卓打包脚本用 esbuild 插件把它别名到引擎包内的替身文件，替身从 `@astrologer/ephemera/ephemeris.mjs` 取 `Body` / `HouseSystem` / `fromWasmSync`，自己实现 `createEphemeraSync` 读宿主注入的 WASM 字节。
7. **客户端隔离守卫留在 `apps/web`。** 扩展为能解析 `@repo/destiny-engine/*` 并走进引擎包，撞到 `chart-engine.ts` 或 `@astrologer/ephemera` 即失败。改完须验红一次（临时加一条违规 import，确认守卫会失败）—— 现在的守卫遇到包名会「解析不到」而静默放行。
8. **安卓打包脚本入库放 `tooling/scripts/android-engine/`**，`esbuild` 提为根 devDependency；验证入口（要引 `apps/web` 的黄金样例）放这里，不放引擎包。
9. **依赖归属（由第 1 条推导，负责人未单独确认；实测后已走退路）。** `iztro`、`@astrologer/ephemera` 声明在引擎包，版本范围照抄 `apps/web` 现有字符串（`^2.5.8`、`1.3.0`）。**实测结论**：星历包必须**两边都声明** —— 从 `apps/web` 移除后，Next 无法按 `serverExternalPackages` 把它外部化（外部化要求包能在 app 的 node_modules 里解析），只能打进服务端 bundle，`import.meta.url` 不再是 file: 协议，星座首屏直接 500（`createEphemeraSync requires a file: runtime`）。因此 `apps/web` 保留 `@astrologer/ephemera` 声明，`iztro` 仍只由引擎包声明（紫微链路实测正常）。黄金样例的依赖版本断言锚点改到引擎包（盯住真正声明依赖的包，引擎包升级才会红）。

## 代价与后果

- 接受 ADR-0095 §12 当初要避免的两项代价：跨包依赖闭合变动（`runtimeDepsOid` 多一跳）、大量路径搬家（星座引擎相关约 35 个生产文件改 import）。
- 搬迁后的引擎代码落在 QA 变异门禁外（`packages/**` 判 `MUTATION_OUT_OF_SCOPE`，与 `@repo/shared` 现状相同）。把引擎包纳入变异作用域要单独改 `tooling/scripts/qa-rules.mjs`，不在本工单。
- `apps/web` 仍保留 `@astrologer/ephemera` 依赖声明（原因见决策 9）；`next.config.ts` 的 `serverExternalPackages` 与 `outputFileTracingIncludes` 不动。
- `apps/web` 仍需开启 `allowImportingTsExtensions`：引擎包随 import 图进入 web 的类型检查程序，里面的 `chart-engine.ts` / `zodiac-geometry.ts` 用显式 `.ts` 扩展名导入本地模块。
- 工单 12（安卓合盘页）若要复用 `RELATION_LABEL`、`SCORE_BAND_COPY`、`RELATION_HERO_TITLE` 等报告文案，需再搬一次或复制。
- 07 会用新脚本重新生成入库的安卓 bundle（四个模块各应减约 600K，以重测为准）并在模拟器上复验 29/29；`globalThis.__spike` 与 `__SPIKE_EPHEMERA_WASM__` 两个名字沿用，安卓侧不改 Kotlin。

## 考虑过的其他做法

- 搬进 `packages/shared`：shared 被 47 个生产文件引用（其中 9 个是客户端组件），引擎依赖会进 shared 的依赖树，barrel 污染面更大。
- 每个模块一个包：pnpm / turbo / tsconfig 维护成本乘 5。
- 07 就加统一门面或改 Web 调用面：突破「只搬不改」，且 08 的安卓接口还没定。
- 打包脚本里给 `@repo/shared` 做别名：同一包名在 Web 与安卓解析到不同文件，「不引 barrel」只活在打包脚本里。
- 合盘 `constants.ts` 整文件搬、开关移进函数或构建期注入：UI 开关与表单默认值进引擎包，或引擎源码里留一行顶层 `process.env`。
- 隔离守卫搬进引擎包：包测试反向依赖 app 的目录结构。
