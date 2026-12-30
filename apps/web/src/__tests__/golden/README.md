# 黄金样例（安卓离线命理应用 · 工单 01）

五个模块（八字、紫微斗数、奇门遁甲、星座寰宇、八字合盘）的固定输入与关键输出快照。
打包试验（工单 02）、代码搬迁（工单 07）和安卓端结果（工单 06）都拿这一份基准比对。

## 目录

```
apps/web/src/__tests__/golden/
├── README.md                 # 本文件：引擎版本、舍入规则、允许差异、重生成方式
├── inputs.ts                 # 固定输入样例（纯数据，不 import 引擎）
├── projection.ts             # 关键输出投影（纯变换，不 import 引擎）
├── golden-samples.test.ts    # 引擎调用 + 快照比对 + 覆盖点自检
└── snapshots/*.json          # 29 份黄金快照
```

放在 `apps/web` 是因为八字、奇门引擎在 `@repo/shared`，紫微、合盘、星座引擎在 `apps/web`，
只有 `apps/web` 能同时引用两边。工单 07 把引擎搬进 `packages/` 后只需改 import，样例位置不变。

## 参照时间

所有依赖当前时间的字段都固定到 `2026-09-16T12:00:00.000Z`（周三）：

| 模块 | 受影响的字段 | 固定方式 |
| --- | --- | --- |
| 八字 | 流年（`annualCycles`）、大运激活（`decadeFortunes[].active`）、断语库上下文 | `composeBaziReport({ referenceDate })` |
| 紫微 | 报告 `timeline`、当前农历年 | `composeZiweiReport({ referenceDate })` |
| 星座 | 本周行运窗口（出生城市当地自然周）、`calculatedAt` | `computeChartFactsAt(profile, at)` + `buildLocalAstrologyReport({ at })` |
| 合盘 | 双方八字的流年与大运激活、`createdAt` | `composeCompatibilityReport({ referenceDate })` |
| 奇门 | 无（输入自带 `datetime`） | — |

测试里另有一组「同输入两次运行输出完全一致」断言，防止任何隐藏的 `Date.now()` 漏进输出。

## 引擎与依赖版本

生成快照时的环境：Node v24.16.0、ICU 78.3、tzdata 2026b。

| 模块 | 实现 | 版本 |
| --- | --- | --- |
| 八字（节气、农历、真太阳时） | `tyme4ts` | 1.4.6 |
| 八字（农历换算） | `lunar-javascript` | 1.7.7 |
| 八字（判定层） | `zhiji-bazi` | 0.2.1 |
| 紫微斗数 | `iztro` | 2.5.8 |
| 奇门遁甲 | `@repo/shared/src/qimen` 自研纯 TS | 随仓库 |
| 星座寰宇 | `@astrologer/ephemera`（WASM） | 1.3.0 |
| 星座计算引擎 | `astro-engine-2.0.0+ephemera1.3.0` | 见 `ENGINE_VERSION` |
| 星座相位容许度表 | `2026-07-26-v1` | 见 `ORB_TABLE_VERSION` |

依赖版本与两个星座版本常量在测试里有断言，升级依赖会直接让测试失败并提示同步更新快照。

## 比对方式与舍入规则

快照比对是**逐字段精确相等**（`toEqual`），不做容差。浮点在进入快照前已按固定位数舍入：

| 字段 | 位数 |
| --- | --- |
| 八字 `correction.offsetMinutes` | 1 |
| 八字 `elementStats` / `tenGodStats` 的 `value`、`weight` | 2 |
| 星座行星度数、角点度数与黄经、宫头度数、相位 `orb` 与 `strength` | 4 |
| 星座行运 `minOrb` | 2 |
| 其余 | 整数或文本 |

舍入后为 0 的值统一成正零，避免 `-0` 与 `0` 在比对中被判为不同。
投影里出现非有限数值（`NaN` / `Infinity`）会直接报错并指出字段路径。

## 允许差异

**没有允许差异。** 快照内所有字段都要求跨端精确一致。

唯一不进入快照的环境相关字段是星座档案的 `tzdbVersion`（服务端写入 `node-icu-<版本>`），
它随运行环境的 ICU 版本变化，纳入快照会让换机器时误报。

跨端出现差异时的排查顺序：

1. 时区数据：先看「运行时 tzdb」那条断言（1988 年上海 +540、1995 年上海 +480、1990 年香港 +480）在目标端是否成立；
2. `Intl.DateTimeFormat` 的 `formatToParts` 行为；
3. 最后才怀疑引擎本身。

## 覆盖点

| 覆盖点 | 样例 |
| --- | --- |
| 子时前后 | 八字 `zi-late` / `zi-early`、紫微 `zi-late` / `zi-early`、奇门 `zi-late-chaibu`、合盘 `late-zi-x-dst` |
| 节气交接 | 八字 `lichun-before` / `lichun-after`（2000 年立春 02-04 20:40:24 前后）、奇门 `lichun-after-zhirun` / `lichun-after-maoshan` |
| 闰月 | 八字 `leap-month`、紫微 `leap-month`、合盘 `leap-x-true-solar`（农历 2023 年闰二月初十） |
| 中国 1986–1991 年夏令时 | 八字 `dst-1988-auto` / `dst-1988-standard` / `shanghai-1990`、紫微 `dst-1988`、奇门 `dst-1988-chaibu` / `dst-1988-standard`、星座 `dst-1988-shanghai` |
| 真太阳时开关 | 八字 `true-solar-on` / `true-solar-off`（仅经度不同）、紫微 `true-solar-urumqi`、奇门 `urumqi-chaibu` |
| 约时与未知时辰（星座） | 星座 `approximate-shanghai` / `unknown-shanghai` |
| 时区对照 | 八字 `shanghai-1990` vs `hongkong`（同一墙上时刻，上海扣夏令时、香港不扣） |

快照本身只证明「同输入同输出」，不证明样例真的走到了目标分支。
因此 `golden-samples.test.ts` 里另有一组「样例覆盖点自检」断言，直接检查实时引擎输出
（例如 1988 年夏令时样例确实扣了 60 分钟、晚子时样例确实落在子时）。
这组断言在开发本工单时抓到过一个真实缺陷：样例原本用 1990-05-15 23:30，
但该日落在中国夏令时内，23:30 被扣成 22:30 变成亥时，**根本没进子时**；现已改用 1995 年。

## 需要知道的口径

- **子时换日**：1995-05-15 23:30（晚子）与 1995-05-16 00:30（早子）四柱完全相同，都并入次日丁未日；
  八字农历文本按换算前的实际生辰生成，所以两例的农历日不同。
- **夏令时口径不同**：八字、紫微、奇门按「所填时刻是否处于夏令时」扣减（可用 `isStandardTime` 关闭）；
  星座不扣减，直接按出生城市时区的历史偏移换算 UTC。1988-07-15 10:00 上海在星座侧是 `01:00Z`。
- **约时档降级**：星座约时档在 3 小时区间内上升点移动过多，宫位无法全采样一致，
  整体降级为 `without-houses`（无上升、无宫位），只保留区间内稳定的星座与相位。
- **未知时辰档**：星座不计算上升、天顶、宫位和行运，只展示整日内稳定的星座与主要相位。

## 重新生成快照

只有在确认引擎输出变化是**预期行为**时才重生成：

```bash
cd apps/web && GOLDEN_UPDATE=1 npx vitest --run src/__tests__/golden/golden-samples.test.ts
```

默认模式只读：快照文件缺失会直接失败，不会静默生成。
重生成后请在同一个提交里说明变化原因，并同步更新本文件的版本记录。

## 跑测试

```bash
cd apps/web && npx vitest --run src/__tests__/golden/golden-samples.test.ts
```

本目录全部位于 `__tests__/` 下，生产代码零改动，按项目 QA 流程属快车道、豁免浏览器阶段。
