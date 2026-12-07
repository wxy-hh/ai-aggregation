# DESIGN.md — AI 聚合平台设计系统

> 本文档是全局视觉与交互主题的唯一标准。所有数值与代码一一对应：`apps/web/src/app/globals.css`、`apps/web/tailwind.config.ts`、`apps/web/src/styles/`（scrollbar.css / ziwei-theme.css）。
> 规则：新增 UI 必须先查本文档；文档与代码冲突时，改代码对齐文档或改文档记录新决策，二者不得长期分叉。

### 审查分级指引（对齐 ADR-0069）

在 `code-review` `Code` 轴评审 UI 改动时，严格区分两类问题：
- **`[C<n>]`（规范硬违规与真实缺陷 · 阻断编号，默认本次修）**：可用性、无障碍与明文硬红线（44px 触控热区、`prefers-reduced-motion` 减动效、禁用 eyebrow 小标签、非 §2.2/§2.3/§2.4 白名单硬编码色值、§10 新功能面漏登记、玻璃套玻璃）及已影响行为/生命周期的交互缺陷。
- **`## 可选建议（不阻断）`（视觉配方与品味建议 · 文末非阻断）**：背景环境光斑搭配、玻璃透明度档位微调、语义字体别名偏好（如 `font-[var(--font-...)]` 与 `font-heading`）与代码抽取偏好——均不作为阻断交付的 `C<n>` 提出，统一放入文末 `## 可选建议（不阻断）`（最多 3 条一句话），不编号、不进分流表、不触发复审；人工显式选修时正常验证闭环。

---

## 1. 设计愿景与原则

产品是一个「深空工作台」：AI 工具区（对话/绘图/视频/语音/简历/历史）是**轻盈通透的玻璃工作台面**，命理区（八字/紫微/奇门/星座寰宇）是**沉浸的夜幕宇宙**。四条原则贯穿全部界面：

1. **轻盈通透**：玻璃材质承载容器层级，背景保持干净，磨砂只出现在容器级元素上。
2. **深空沉浸**：命理域允许大面积的深空表面、星光与金色仪式感，但信息密度与可读性优先于氛围。
3. **克制秩序**：动效、光晕、渐变服务于层级与反馈，不做无信息量的装饰；一个页面只有一个主叙事动效时刻。
4. **白话先行**：文案先结论后术语，不用英文占星/命理术语面对用户，不虚构未计算的数据。

**模式判定**（新页面先定模式再动手）：

- **Operate**（完成任务）：chat / image / video / voice / resume / history —— 可扫读性、一致性优先。
- **Experience**（沉浸体验）：destiny 四柱（八字/紫微/奇门/星座）—— 器物与氛围优先，界面退后。
- **Read**（阅读理解）：结果解读区、文档页 —— 排版与结构优先。

---

## 2. 色彩系统

### 2.1 语义令牌层（shadcn 变量，`globals.css :root / .dark`）

组件统一引用语义类（`bg-background`、`text-foreground`、`border-border`、`bg-card`、`bg-primary`…），禁止在通用组件里硬编码灰色。

| 令牌 | 浅色（HSL） | 深色（HSL） | 用途 |
| --- | --- | --- | --- |
| `--background` / `--foreground` | 228 35% 97% / 225 35% 16% | 229 26% 11% / 223 38% 94% | 页面底 / 主文字 |
| `--card` | 0 0% 100% | 228 23% 14% | 实体卡片 |
| `--primary` | 228 78% 60% | 224 86% 74% | 主行动色 |
| `--secondary` / `--muted` / `--accent` | 226 50% 95% / 225 40% 95% / 232 63% 93% | 227 20% 21% / 227 18% 20% / 234 22% 24% | 次级表面 |
| `--destructive` | 355 76% 58% | 356 66% 52% | 危险/删除 |
| `--border` / `--input` / `--ring` | 228 36% 88% / 227 38% 89% / 228 78% 60% | 227 20% 24% / 227 18% 24% / 224 86% 74% | 描边/输入框/焦点环 |
| `--radius` | 0.5rem（8px，rounded-lg 基准） | 同左 | shadcn 圆角基准 |

`darkMode: 'class'`，`dark` 类由 `stores/settings-store.ts` 挂在 `<html>`，支持 light / dark / system（persist key：`ai-app-settings`）。

### 2.2 品牌色与功能色（硬编码值的使用白名单）

语义令牌之外的固定品牌色，仅限以下场景使用：

| 色值 | 用途 | 出现位置 |
| --- | --- | --- |
| `#4969E9` → `#7D91FF` | 品牌 Logo 渐变 | chat Logo 块、destiny 品牌 |
| `#5D7CFA` → `#7D91FF` | 激活态渐变（全局侧边栏激活项）、命理强调色 | global-sidebar、八字选中 ring/徽章/雷达 |
| `#4969E9` → `#7C5CF6` | 命理主 CTA 渐变 | destiny 表单/结果页主按钮 |
| `blue-600` → `indigo-600` | 工具域主 CTA 渐变 | image 生成按钮、voice 上传 |
| `blue-600` → `indigo-500` → `cyan-500` | 三色斜渐变（仅限首页 hero 标题、视频播放钮两类大焦点） | home-content、video preview |
| `#2F6BFF` | 简历域品牌蓝（得分环） | resume |
| `#E7C873` 鎏金 / `#A78BFA` 紫微紫 | 紫微夜幕主题双主色 | ziwei-theme.css |
| `#B47818`（白昼）/ `#F3D17A`（夜幕）琥珀金 | 星盘主轴金句（纯色实现——登记渐变色 `#D9A84E`/`#E7C873` 在白昼底仅 1.94:1/1.45:1 不可读，降深后 3.32:1 过大标题线）；术语小字白昼用 `text-amber-700`（≥4.5:1）、夜幕 `#E7C873` | astrology typewriter-headline、result-view |

**工具域色板（home / knowledge 双页共用）**：

| 色值 | 用途 | 出现位置 |
| --- | --- | --- |
| `#0F291E` 森墨 / `#164E35` 森绿（浅色）/ `#8EE0B5` 森亮（深色） | knowledge 双栏工作台的正文与强调色 | knowledge-workspace.tsx、knowledge-surface.css |
| `#93ACA3` | knowledge 深色模式次要文字（浅色模式用 `#0F291E/70`，不落此灰） | knowledge-workspace.tsx |
| `#2F7A59`（浅色）/ `#5CC495`（深色） | knowledge 主行动色（`--kb-accent`） | knowledge-surface.css |
| `#5E84FB` / `#347D5B` / `#D85289` | 首页快捷入口圆点（蓝/绿/玫红三色区分 chat/knowledge/image 目标） | home-content.tsx |
| `#7D91FF` / `#5D7CFA` | 首页 hero 与激活态渐变（沿用 §2.2 品牌渐变，不新增登记） | home-content.tsx |

shadcn `button.tsx` 已品牌化：default 变体 = `from-primary to-[#7B8FFF]` 渐变 + `shadow-[0_10px_24px_rgba(93,124,250,0.32)]`，`active:scale-[0.98]`。**直接引 `@/components/ui/button`，不要另写渐变按钮**。

### 2.3 深色表面层级（按场景选，不混用）

| 表面 | 色值 | 场景 |
| --- | --- | --- |
| 全局深色底 | `#0A0B10` | app-layout 根（所有页面） |
| 通用深色卡 | `slate-950 / slate-900` | chat 抽屉、image/video 深色区、home 深卡 |
| 命理白昼层 | `linear-gradient(165deg,#F8FAFF→#EEF2F9→#E9EEF6)` | destiny 浅色氛围底 |
| 命理夜幕层 | dark: `#07080D→#0C0E16→#10131C`；入夜 radial: `#10152E→#0A0E20→#06081A` | destiny-ambient-background |
| 星盘深空 | `#0D1226`（玻璃 `/[0.88]`）、盘面 `#090E20`；玻璃底座透明度统一 `/[0.88]`、`/[0.92]` 两档（0.85/0.90/0.93/0.95 已归并）；登记特案值：`#0E1430`（移动抽屉底）、`#121832`（hover 档）、`#040711→#0C132B`（舞台渐变起讫）、`/80`、`/75`、`/[0.96]` | astrology 结果页/章节带 |
| 紫微夜幕面板 | `rgba(12,17,40,0.85)` | ziwei-theme.css |
| 首页三档画布 | 浅色 `rich #EDF2FA` / `mist #F4F7FB` / `corner #F8F9FB`；深色 `rich #070A14` / `mist #0A0C12` / `corner #0C0D12` | home-surface.css（`data-home-intensity` 驱动，默认 `mist`） |
| 知识库森雾面板 | 浅色 `底 #F4F7F6` / `卡 #FFFFFF` / `次级面 #F5F8F7`；深色 `底 #090C0E` / `卡 #12191E` / `次级面 rgba(10,14,17,0.72)` | knowledge-surface.css |

### 2.4 命理专用色板

**八字·五行五色**（orb 角光斑 `from-*-500/14 to-*-500/8 blur-2xl`）：金 amber/orange、木 emerald/teal、水 blue/slate、火 rose/orange、土 stone/amber；强调与选中统一 `#5D7CFA`。

**紫微·夜幕星宫**：鎏金 `#E7C873`（四化·权、金边、金钮 `.zw-gold-btn`）、紫微紫 `#A78BFA`（选中宫辉光）；四化语义色：禄=绿(pos)、权=金(gold)、科=蓝(info)、忌=红(danger)；白昼面板 `rgba(255,255,255,0.62)`。

**奇门·金局**：amber 金系（宫位卡 `border-amber-200 dark:border-amber-700/30`、选中 `from-amber-50` 加深），八门九星神煞用 violet/rose/indigo/emerald/amber 多彩区分。

**星座寰宇·十星宝珠**（`PLANET_ORB`，astrology-chart-wheel.tsx：core=高光色 / mid=主色 / edge=边缘色 / glyph=符号色 / glow=光晕色）：

| 星体 | mid 主色 | glow 光晕 |
| --- | --- | --- |
| 太阳 | `#F5D491` 鎏金 | `#F0C96A` |
| 月亮 | `#C9E4F5` 银青 | `#8FD8F0` |
| 水星 | `#C4B5FD` 紫罗兰 | `#A78BFA` |
| 金星 | `#F6C3D8` 玫瑰 | `#F0A6C6` |
| 火星 | `#F6A89D` 珊瑚红 | `#F0856F` |
| 木星 | `#F3D9A8` 琥珀 | `#E0B45E` |
| 土星 | `#D8CEB0` 沙金 | `#C9BC8E` |
| 天王星 | `#9BD8D3` 青碧 | `#66C9C0` |
| 海王星 | `#AEC6F6` 湛蓝 | `#7FA3EC` |
| 冥王星 | `#CDB4E8` 堇紫 | `#AB8BD4` |

**黄道四元素**（星座环扇区与符号同色，低透明度）：火 rose、土 emerald、风 sky、水 blue。

### 2.5 渐变使用规则

- 渐变只允许三种职能：**品牌识别**（Logo）、**主行动**（CTA 按钮）、**仪式焦点**（hero 标题/金句/播放钮）。装饰性渐变文本禁止扩散。
- 渐变文字（`bg-clip-text text-transparent`）全项目白名单仅 **3 处**：`global-sidebar.tsx` 的 Logo、`video/_components/preview-player.tsx` 的播放键、`destiny/_components/visualization/core-tone-card.tsx` 的主基调卡。新增需评审。**当前为纯色实现、未占用 `bg-clip-text` 的登记项**：astrology 主轴金句与分享卡为纯色琥珀金（白昼 `#B47818`，登记渐变色白昼对比度不足，见 §2.2）；home 原 hero 渐变大标题已随首页改版为纯色问候语标题，**从白名单移除**——二者改回渐变实现都需重新评审并过对比度。
- **氛围层渐变（ambient layer）不属于渐变文本**：首页 `home-surface.css` 的三档弥散光晕以径向渐变 + 低透明度呈现，无文字承载，不占 §2.5 渐变文字白名单。三档浓度由 `data-home-intensity` 切换（`rich` 饱和参考 / `mist` 轻雾克制·默认 / `corner` 顶角微融），选择持久化到 `localStorage`（key `ai-home-surface-intensity`）；光晕 hover 采用无 `blur` 的柔边径向渐显，避免大模糊的层叠开销。
- **页面级专属画布色不并入全局语义令牌**：`--home-canvas` / `--kb-canvas` 等只在各自 CSS 作用域内生效，通用组件仍走 §2.1 语义令牌，不得引用页面级变量。

### 2.6 对比度与文字调色

- 正文/占位文本对比度 ≥ 4.5:1，大标题 ≥ 3:1。
- 玻璃上的正文：浅色玻璃用 `slate-700` 以上，深色玻璃用 `slate-200` 以上；重要文字 Semibold 以上。
- **彩色/深空表面上的次要文字从该表面色相调色，不落中性灰**：深空蓝紫表面用夜幕令牌 `dark:text-night-muted`（`#A6AED2`，次要）/ `dark:text-night-faint`（`#828BB0`，微弱与占位符），定义于 tailwind.config.ts `colors.night`；夜幕金局用 amber 调。`dark:text-slate-400` 只允许在中性 slate 表面上使用。
- 浅色白昼表面的次要文字用 `text-day-muted`（`#64748B`，slate-500 档，白底对比度 ≈4.7:1，过 WCAG AA），定义于 tailwind.config.ts `colors.day`；与夜幕侧 `dark:text-night-faint` 配对使用，替代浅色模式下的 `text-slate-400` 次要文字（白底仅 ≈2.5:1，不达 AA）。
- **knowledge 森雾色板的实测对比度**（登记值，供后续调整时复核）：浅色底 `#F4F7F6` 上正文 `#0F291E` 达 14.36:1、`#0F291E/70` 合成后 5.59:1、强调 `#164E35` 达 8.96:1；深色底 `#090C0E` 上次要 `#93ACA3` 达 8.10:1、强调 `#8EE0B5` 达 12.59:1。均过 AA（≥4.5:1）。
- **home 深色画布上的夜幕令牌**：三档画布（`#070A14`/`#0A0C12`/`#0C0D12`）上 `dark:text-night-muted`（`#A6AED2`）为 8.88–9.04:1、`dark:text-night-faint`（`#828BB0`）为 5.79–5.90:1，均过 AA；这三档底比全局深色底 `#0A0B10` 更暗，用夜幕令牌而非 `dark:text-slate-*` 是为了不从该底色相偏离中性灰。

---

## 3. 排版系统

### 3.1 字体栈（三个，全部系统字，零加载成本）

| 角色 | 栈 | 使用域 |
| --- | --- | --- |
| 正文 `font-sans` | `--font-dm-sans` → Inter → 系统 sans | 全局默认 |
| 标题 `font-heading` | `--font-space-grotesk` → Inter → 系统 sans（当前与正文同源，靠字重/字距区分层级） | 产品页标题、chat 标题与 markdown 标题、destiny 全系标题 |
| 展示宋体 `font-song` | `--font-song`：Songti SC → Noto Serif SC → SimSun | **仅限紫微**星曜名与盘面标题（东方器物感） |

> 实现机制：`font-sans` / `font-heading` 定义于 `tailwind.config.ts` 的 `fontFamily`；`font-song` 是 `globals.css` 里的 utility 类（`.font-song`），不在 `fontFamily` 中，不要去 tailwind.config 里找。

### 3.2 字号与字重阶梯

| 层级 | 规格 | 用途 |
| --- | --- | --- |
| 展示金句 | `text-2xl sm:text-3xl` Bold，行高 1.3 内 | 星盘主轴金句、仪式页标题 |
| 页面标题 | `text-xl~2xl` Bold `font-heading` | 各页主标题 |
| 章节标题 | `text-lg` Bold `font-heading` + 右侧 `text-xs` 副注（items-baseline 同行） | 结果页章节带 |
| 卡片标题 | `text-sm~base` Semibold/Bold | 卡片、面板 |
| 正文 | `text-sm`（14px）Regular/Medium，`leading-relaxed` | 段落、解读文本 |
| 辅助微字 | `text-xs`（12px）/`text-[11px]` | 副注、徽章、元信息 |
| 数据数字 | 加 `tabular-nums`（星盘度数、计时、统计数据强制） | 度数标签、倒计时 |

- 标题字距下限 `-0.03em`，不超收；H1 级才允许 `tracking-tighter`。
- 标题上方**禁止 eyebrow/kicker 小标签**，标题自己说话；副注放标题右侧或下方。
- 标题间距遵守「上宽下窄」：标题上方间距 > 下方间距（章节间距 `mt-12`，标题到内容 `mt-4/mt-6`）。
- 导出物豁免：分享海报/分享卡是导出图片物（`astrology-share-card` 等），其 eyebrow 小标签与 8–10px 微字不受本节 eyebrow 禁令与微字下限约束；页面内排印仍全部适用。

---

## 4. 材质与深度

### 4.1 玻璃三级（容器级使用，内容区不实心玻璃）

| 档 | 参数 | 用途 |
| --- | --- | --- |
| G-1 轻量 | `bg-white/40 dark:bg-slate-900/40 backdrop-blur-md backdrop-saturate-150` + 1px 半透边 | 工具按钮、小面板 |
| G-2 标准 | `bg-white/60 dark:bg-slate-900/60 backdrop-blur-xl backdrop-saturate-150` + `border-white/50 dark:border-white/10` | 卡片、输入坞、抽屉 |
| G-3 深度 | `from-white/60 via-white/20 to-transparent backdrop-blur-2xl backdrop-saturate-150`（dark: `slate-900/60→/20`）+ 顶部 1px 高光线 | hero 大卡、主容器壳、Modal |

通用工具类：`.glass` / `.glass-dark`（globals.css）；ds-* 组件类（`.ds-card-glass`、`.ds-modal` 等）供营销/工作台页复用。

规则：
- **玻璃不套玻璃**：G-3 壳内的子卡用实色/半透色，不再开 blur。
- **玻璃公式 = blur + saturate(150%)**：只 blur 不 saturate 时，底色被白罩+模糊压成白板（「改了没变化」的物理原因）；saturate 让玻璃后的色彩透出来，是材质对比度的主来源，比继续拔底色透明度有效且不脏。压暗遮罩（`bg-slate-900/x + blur-[2px]` 一类，为白色浮字压对比度）**不是玻璃面**，不加 saturate；折叠/禁用态要清玻璃时用 `!backdrop-saturate-100` 归零（Tailwind 按字母序输出，裸 `backdrop-saturate-100` 排在 150 前会被覆盖，必须带 important）。
- **明度阶梯**：同一页面的玻璃面按职能取档拉开层次——导航/侧栏 G-2 最实 → 内容区实卡（§8.3）居中 → hero/主容器 G-3 最透；不在档外自造中间值（`white/45`、`white/[0.58]` 这类野值禁止）。
- **边缘高光**：G-2/G-3 壳层带 1px 顶部高光线（绝对定位渐变线或 inset box-shadow；参照 home `.home-command-dock` 与 global-sidebar 壳的实现），让玻璃边缘「利」起来；实卡深色面同样补 1px 捕光线（`via-white/15` 渐变线，参照 home `.home-gradient-card`）。
- **折射内容统一**：每个玻璃面后方都要有一团色可磨，玻璃才透得出内容。当前口径：/home 的全页氛围底改由 `home-surface.css` 的 `.home-ambient-layer` 承担（三档浓度各自一组径向渐变，透明度恒定，不用 `animate-pulse` 呼吸——明暗闪烁会破坏均匀）；旧的全页静态极光底 `.home-aurora-base` 与 `home-aurora-drift` 漂移动画已停用（globals.css 仅余定义，无页面引用），回归时勿再引用。其余域若用玻璃面，同样按「左缘一团纵贯侧栏、右上一团垫主容器、中下一团垫内容区」布色（参考值 `26% 58% at 5% 46%` / `88% 16%` / `58% 72%`，透明度 10%~14%）。
- 大面积滚动区、长文阅读区**不开** `backdrop-blur`（性能 + 可读性）。
- 玻璃边框是材质高光边缘（`border-white/60` 方向），不与厚重阴影叠加宣告海拔——阴影/边框二选一为主。

### 4.2 命理环境光系统（`app/destiny/_components/layout/destiny-ambient-background.tsx`）

destiny 全域共享：白昼/夜幕双层底 + 3 档漂浮光斑（tone: blue / violet / indigo / cosmos）+ 48px 网格纹（radial mask 淡出）。700ms 交叉渐变完成「入夜」。新命理页面**必须复用**此底座，不自造背景。

命理域玻璃面统一走 §4.1 玻璃公式（blur + saturate(150%)，2026-09 全域补齐），集中配方只维护三处：`destiny-result-header.tsx` 的 `destinyG3ShellClass` / `destinyG3ContentShellClass`、`glass-card.tsx` 的 variant 表——新页面引用这三处即自动合规，不手写玻璃类。

登记例外：astrology 结果页 7 处玻璃面为模块手写配方（夜空专用渐变底，集中配方的白系渐变不适用）——护照头、本周入口、移动抽屉（result-view）、interpretation-notice、night-toggle、share-entry、deep-dive sticky 条；均已按 §4.1 公式带 saturate(150%)，改造时保持公式同步，不回引集中配方。

### 4.3 阴影哲学

阴影是 Z 轴高度，不是装饰。偏移与模糊正比于悬浮高度；避免高透明度「脏黑」单层阴影，深色表面上的阴影加深不加大。常用档位：

- 卡片静置：`shadow-[0_4px_12px_-2px_rgba(15,23,42,0.04)]` 级
- 悬浮/磁吸：`shadow-[0_12px_20px_-8px_rgba(15,23,42,0.08)]` 级
- 主 CTA/聚焦：`shadow-[0_10px_24px_rgba(93,124,250,0.32)]`（品牌蓝发光）
- 深空域登记档（astrology 结果页）：深空蓝紫面上的静置卡阴影用 `rgba(30,41,82,0.25~0.35)`（蓝紫面吃光，通用 0.04–0.08 档在深空底上等于没有），深色面允许 `rgba(0,0,0,0.85)` 单层加深；工具域仍守上表。
- 命理夜幕：阴影换为辉光（`box-shadow: 0 0 Npx rgba(231,200,115,…)` 鎏金 / `rgba(167,139,250,…)` 紫微紫）

### 4.4 圆角档位（按容器大小取档，不凭感觉）

| 档位 | 值 | 用途 |
| --- | --- | --- |
| `rounded-lg` | 10px（`--radius` 基准） | 小控件、标签、缩略图 |
| `rounded-xl` / `rounded-2xl` | 12–16px | 按钮、输入框、标准卡片（全项目主力档） |
| `rounded-[24px]`→`[28px]` | 24–28px | G-2 大卡片、命理 standard 卡（响应式升档） |
| `rounded-[28px]`→`[32px]` | 28–32px | G-3 壳层：chat 主容器、命理 hero、首页 hero（lg 可至 48px） |
| `rounded-full` | 胶囊 | 主 CTA、徽章、分段控件、头像（全项目用量最大） |

---

## 5. 间距与布局

- **8px 网格**：padding/margin/gap/组件高度取 8 的倍数（4px 半档仅限图标-文字微距）。
- **容器**：通用 `container` 居中（2xl=1400px）；命理结果页 `max-w-6xl xl:max-w-7xl`；阅读列宽控制在 65–75 字符。
- **断点**：sm 640 / md 768 / lg 1024（侧边栏↔底部导航切换点）/ xl 1280。
- **移动优先**：先手机布局再增强；底部区域优先于侧边栏（底部导航、底部抽屉、fixed 操作条）；热区 ≥ 44px；底部输入区/录音钮/浮层必须适配 `env(safe-area-inset-bottom)`；长列表不嵌套滚动，输入框与操作栏保持稳定。
- **页面级画布壳**：`home-surface.css` 与 `knowledge-surface.css` 提供各自页面的画布与表面变量（`--home-canvas` / `--kb-canvas` 等），壳类分别是 `.home-surface-shell` 与 `.kb-surface-shell`。壳层负责画布底色与氛围层；内容卡片仍走 §2.1 语义令牌与 §4.1 玻璃三档。knowledge 的左右两栏各自是 G-2 级玻璃面板（`.kb-glass-panel`，`blur(22px) saturate(150%)`），二者为**兄弟关系而非嵌套**（无玻璃套玻璃）；面板内的文档卡、导航项走实色/半透色。

---

## 6. 动效语言

### 6.1 原则

- **一个页面一个主叙事时刻**（星盘的仪式揭示、紫微的入夜、视频预览的播放），其余动效做反馈不做表演。
- 入场动画用「指数缓出 + 已近可见的起点」（opacity 0→1 + y 4~12px），不做全屏飞入。
- 优先 transform/opacity；需要更丰富质感时可上 blur / clip-path / mask / shadow，前提是保持 60fps。

### 6.2 缓动与时长

| 场景 | 时长 | 曲线 |
| --- | --- | --- |
| 微交互（hover/active/开关） | 180–200ms | `cubic-bezier(0.2, 0.8, 0.2, 1)` |
| 容器展开/抽屉/Modal | 300ms | `cubic-bezier(0.4, 0, 0.2, 1)` |
| 共享元素转场（layoutId） | 500ms | `[0.32, 0.72, 0, 1]` |
| 弹簧（framer） | — | 面板：stiffness 400 / damping 40；视差倾斜：110/18；宝珠点亮：260/16 |
| **页面氛围层过渡（home / knowledge）** | 200–600ms | `cubic-bezier(0.16, 1, 0.3, 1)`（长尾指数缓出，用于弥散光晕淡入淡出与画布换色；工具域内以 `--home-ease` / `--kb-ease` 局部变量声明，不外溢到通用组件） |

### 6.3 keyframes 注册表（新增动画先入册，命名带域前缀）

| 前缀/名称 | 时长 | 用途 |
| --- | --- | --- |
| 全局 `gradient` / `loading` / `accordion-*` / `avatar-glow-breathe` | 3s / 1.5s / 0.2s / 3.4s | 渐变文字流动、进度条、手风琴、头像光晕 |
| ~~`home-aurora-drift`~~ | 18s/24s 错相位 | **已停用**：/home 改用 `home-surface.css` 氛围层后无页面引用，globals.css 仅余定义；如需光斑漂移重新启用，须先在此登记再用 |
| `acw-cta-shine` | ~4s 一次 | 星座主 CTA 星光扫过（仪式时刻） |
| `acw-float3d` + `.acw-wheel-float` | 14s | 星盘 3D 舞台悬浮公转（±3.5°/±4.5°） |
| `acw-breathe` | 4.6s | 星体光晕呼吸（错峰 i*0.7s） |
| `acw-orbit-cw / ccw` | 220s / 340s 反向 | 星盘仪器表圈公转（`transform-box: fill-box`） |
| `acw-dash-flow` + `.acw-aspect-flow` | 8s | 相位能量流光（pathLength 500，亮段 26，错峰 i*-1.15s） |
| `acw-soft-breathe` + `.acw-skeleton-breathe` / `.acw-thinking-dot` | 2.4s / 1.2s | 异步等待态呼吸（解读分区骨架块、问答思考三点；仅透明度变化，reduce-motion 下静态定格 0.7） |
| `ziwei-twinkle / spin-slow / spin-rev / dash-flow` | — | 紫微星闪、刻度环缓旋、星轨流光 |
| `ziwei-palace-enter / fade-up` | — | 宫位 staggered 入场、内容揭示 |
| `ziwei-breathe / related-glow / active-glow` | — | 星云呼吸、三方四正鎏金辉光、选中宫紫微紫辉光 |
| `astrology-nebula-breathe` | 16s/20s/24s 错相位 | 「夜幕观星」紫金双调星云呼吸（透明度 ≤0.14，reduce-motion 静止） |
| `astrology-invite-pulse` | 1.8s | 「夜幕观星」首访邀请鎏金脉冲（仅一次，reduce-motion 静止） |
| `astrology-twinkle` + `.animate-astrology-twinkle` | 默认 8s，组件错峰 | 星野星点闪烁（opacity 0.35↔0.7 窄带呼吸，不做 0↔1 全闪烁——替代曾滥用的 `animate-pulse`，reduce-motion 静止） |
| `acw-ring-spin` + `.animate-acw-spin-slow` / `-slower` / `-slowest-reverse` | 18s / 36s / 48s 反向 | 星盘 HTML 环层自转（wheel-3d 双环、chart-wheel 环；`acw-orbit-cw/ccw` 是 SVG `fill-box` 专用，勿混用到 HTML 层） |
| `acw-meteor` | 3s 亮痕 / 9s 归零 | 星野流星（自组件内联 `<style>` 收编进 globals.css，参数原样） |
| `agent-pulse` | 1.8s | 运行态 AgentTrace 瞬态状态条微动效（工单 P0a-02：窄带透明度+缩放呼吸，reduce-motion 静止） |

### 6.4 动效技术选型

- **framer-motion** 仅限：星盘（3D 舞台/轮盘/揭示序列）、destiny 结果页内容卡入场（astrology 结果视图等）、video 面板、resume、global-sidebar、destiny 桌面导航。布局级共享元素转场用 `layoutId`。
- **WebGL 场景用 react-three-fiber + drei + @react-three/postprocessing**（仅限星座结果页「星渊」深空星盘，`astrology-wheel-scene.tsx`）：动效全部走 `useFrame` 帧循环（相机/悬浮/闪烁/流光），不进 CSS keyframes 注册表；场景代码 `next/dynamic ssr:false` 按需分包，WebGL 探测失败或加载中一律回退 SVG 轮。
- 其余域用 `tailwindcss-animate` 入场类（`animate-in fade-in slide-in-from-bottom-4` 等）+ CSS keyframes。
- **3D 变换链必须全链 `preserve-3d`**：perspective 容器到 translateZ 子层之间任何一层缺 `[transform-style:preserve-3d]` 都会压扁 3D 并破坏 hit-test（真实点击错位事故已发生一次，见 astrology-ritual wheelSlot 修复）。
- **R3F Canvas 在 transform 祖先内必须 `resize.offsetSize:true` + 尺寸守卫**：R3F 经 react-use-measure 以 `getBoundingClientRect` 测量容器（受祖先 transform 影响），`acw-wheel-float` 这类 3D 倾斜动画会让测量值随姿态透视压缩（实测 425→402×389）；且 CanvasImpl 的 layout effect 无依赖数组，组件每次重渲染（悬停 setState 即触发）都重放脏尺寸 → 整盘瞬缩后由守卫拉回（即「鼠标移入先放大又恢复」实证根因）。`offsetSize:true` 改读 offsetWidth/Height（布局值，免疫 transform），是源头修复；`astrology-wheel-scene.tsx` 的 `SizeGuard` 作为第二道防线仍是标配，新增 WebGL 场景两者必须同时具备。守卫要点：① 必须直接比对 R3F 内部 `state.size` 与容器布局盒——`setSize` 不保证改到 canvas CSS，只比 `clientWidth` 会漏检（实测 ±5px 漂移持续数秒不自愈）；② ResizeObserver 常驻监听 + 1s 心跳兜底，不能只靠挂载后的定时器窗口。
- **指针驱动的 3D 场景必须 clamp pointer**：R3F 用 `offsetY ÷ state.size.height` 算指针，size 一旦被污染成矮值（实测 518×15.5），`pointer.y` 爆到 ±30+，任何乘在指针上的旋转/位移都会把场景转出视锥（即「鼠标移入黑屏」实证根因）。所有 `state.pointer` 参与的姿态计算必须先 `clamp(-1, 1)`，这是症状层最后防线（星渊 `SceneRig` 为参照实现）。
- **framer 动画 SVG `d` 属性必须把 `d` 放进 `initial`**，否则首帧写入字符串 `"undefined"` 触发浏览器告警（astrology-chart-wheel 相位弧修复实例）。
- **可复用 SVG 组件的 defs id 必须实例唯一**（`useId()` 前缀）：同页多实例时 `url(#id)` 解析到文档首个匹配，若首个匹配位于 `display:none` 实例内（如移动端横条轮的 `xl:hidden`），Chrome 不绘制其渐变/滤镜，可见实例整盘透明洗白（浅色主题下盘心变页面底色，实证于表单页预览轮）。`astrology-chart-wheel.tsx` 的 `gid()` 为参照实现。

### 6.5 reduce-motion 规则

全局兜底（globals.css）：动画/过渡时长归零。域内额外要求：

- 装饰性循环动画**显式关闭或静止**（`.acw-wheel-float` 静止、`.acw-breathe` 定格 0.7 亮度、`.acw-aspect-flow` 隐藏、`.ziwei-comet` display:none）。
- **knowledge 域内额外静止**：`.kb-nav-item` / `.kb-cta-btn` / `.kb-doc-surface` / `.kb-doc-row` 在 reduce-motion 下 `transition: none !important` + `transform: none !important`（局部覆盖全局兜底，避免状态切换残影）。
- **home 域**：氛围层与光晕无循环 keyframes（仅 opacity/transform 过渡），由 globals.css 全局兜底（`transition-duration: 0.01ms !important`）覆盖，reduce-motion 下自然静止，无需域内特判。
- SMIL/JS 驱动动画不受 CSS 时长约束，必须单独判 `useReducedMotion()`。
- **WebGL 场景在 reduce-motion 下输出静态构图**：无入场推近/无漂浮/无视差/无闪烁/无流星，星体与相位保持完整可读（星渊场景 `reduceMotion` 分支为参照实现）。
- 功能反馈（选中、展开）保留瞬时状态切换，不留 0.3s 残影。

---

## 7. 图标与图形

- 图标统一 **lucide-react**，同一场景内 stroke 宽度一致；不用 emoji/Unicode 字符充当功能图标。
- 占星/命理符号（星座、行星、宫位、星曜）**必须自绘 SVG**（`astrology-glyphs.tsx` 等），因为 Unicode 占星字符在部分系统字体缺字形。
- 星盘、雷达、得分环等数据图形用精确 SVG 几何（ crisp vector ），不用 SVG 模仿照片/插画。

---

## 8. 组件规范

### 8.1 按钮

- 首选 `@/components/ui/button`（已品牌化：主变体渐变+发光阴影、`active:scale-[0.98]`、destructive 粉渐变、outline 白玻璃）。
- 命理主 CTA 用胶囊：`rounded-full bg-gradient-to-r from-blue-600 to-indigo-600`（或 `#4969E9→#7C5CF6`），hover `scale-[1.02]`，active `scale-[0.98]`。星座寰宇模块统一引 `app/destiny/_components/astrology/astrology-cta-button.tsx` 的 `<AstrologyCtaButton>`（按钮）与 `ASTROLOGY_CTA_GRADIENT_CLASS`（选中态胶囊等装饰渐变），不再手写色值。
- 状态齐全：hover（上浮 -1px 或 scale 1.02）/ active（scale 0.98）/ focus-visible（2px ring）/ disabled（opacity-40，无动效）/ loading（Spinner + pointer-events-none）。
- 生成中主 CTA 的功能切换例外（chat 输入坞，2026-10-01）：AI 回复进行中，主按钮**不再呈现 loading 态**，而是切换为可点击的「停止生成」操作按钮（Square 图标 + `aria-label="停止生成"`，样式沿用发送 CTA 不变暗）。loading 态规范仍适用于表单提交类按钮；对「流式生成可中断」的场景，停止操作优先于 loading 展示。
- 尺寸：大 52px / 中 44px / 小 32px；移动端主操作不小于 44px。

### 8.2 输入框

- 实体高对比底（不开 blur）：浅色 `bg-white/80`、深色 `bg-slate-900/80`；聚焦 `border-blue-500/50` + 4px 外发光 ring；错误 `border-rose-500/60` + 文案说明问题与恢复方式。
- 标签在上方 8px（`text-xs font-semibold`），辅助/错误文在下方 6px。

### 8.3 卡片

- 工具域：`bg-white dark:bg-slate-800 rounded-2xl border` 实卡为主（滚动性能）。
- 命理域：G-3 三档——hero `rounded-[28px]→[32px]`、standard `[24px]→[28px]`、compact `rounded-2xl bg-white/85`。
- hover：上浮 2px + 阴影升一档；卡片内不写「大数字+小标签」的 hero-metric 模板。
- **可点击卡片必须整卡是链接**（不允许只有内部按钮可点、卡面 hover 却点不动）；**功能卡 hover 只做「静默抬升」**：位移 ≤2px + 投影升一档 + 中性描边微亮，160ms（`duration-fast`），装饰性光晕只微调不透明度（±10% 量级）、不做整块点亮。**不做斜切扫光掠过**（2026-09 判定其在白色卡面上过于刻意，原 `via-white/35`、700ms 扫光已从 home `FeatureCard` 移除；LiquidGlass 折射暗示交由静止态的 1px 顶部捕光线与弥散光晕承担）。卡内 CTA 芯片深色态用玻璃芯片（`dark:bg-white/10 dark:border-white/15 dark:backdrop-blur-sm`），不用 `slate-800` 实色趴在 `slate-900` 卡面上（只隔半档发闷）。
- **登记例外（home `FeatureCard` 玻璃拟态，2026-09-30 用户明确要求；2026-12 首页改版后机制更新）**：功能卡为玻璃拟态——卡面半透承接外层氛围底（玻璃不套玻璃，卡面自身不开 blur）、亮玻璃描边 `border-white/68`、分层柔影含 `inset 0 1px 0 rgba(255,255,255,0.84)` 玻璃缘高光；hover 抬升 4px（`translateY(-4px)`）+ 描边染品牌色 + 环境辉光升一档 + `::after` 角部光晕 `scale(1.04)` 渐显。**辉光颜色改由 CSS 变量 `--glow-primary` / `--glow-secondary` 承载（RGB 三元组），按 variant 绑定**：mist-blue `94,132,251`/`127,228,232`、quiet-green `52,125,91`/`154,212,173`、soft-peach `216,82,137`/`249,164,155`、dusk-violet `115,96,238`/`178,155,249`、quiet-amber `204,94,40`/`247,189,101`（旧 `--card-glow` 机制已废弃，勿再引用）。斜切扫光禁令不变。
- 口径登记：astrology 结果页内容卡统一取 compact 档（`rounded-2xl`，32 处）——结果页信息密度优先，不升 standard 档。
- 非链接型可点卡（点击触发页内定位等动作、不跳转）用「兄弟节点 `absolute inset-0` 按钮 + `aria-label`」模式（参照 astrology 三要素卡），不用 `role="button"` 包裹正文（保住读屏正文流）；无动作的卡片不得加 hover 位移（假交互，生活模块卡已按此收敛）。

### 8.4 浮层（Modal / Drawer / 底部抽屉）

- 遮罩 `bg-slate-950/50 backdrop-blur-md`；主体 G-3 玻璃；入场 scale 0.95→1 + fade，200ms。
- 移动端表单类弹层**一律底部抽屉**（`rounded-t-[28px]`、顶部抓手、安全区内边距），不用居中 Modal。
- **决策记录（命理域信息型弹层）**：`lg`（1024）起用居中 Modal、`lg` 以下用底部抽屉——640-1023 的触屏平板保持抽屉形态（与 §5 的形态切换点一致）。居中断点的入场动效必须把居中位移烘进关键帧（`data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%]` + `zoom-in-95`，同 shadcn dialog 标准模式），否则关键帧的 transform 会覆盖 `-translate-x/y-1/2`，弹层从右下偏半屏滑入再落位。
- ESC 关闭 + 背景滚锁；焦点进入抽屉，关闭归还触发元素。

### 8.5 导航

- 桌面全局导航（global-sidebar）：**悬浮卡**——`fixed` 覆盖在页面左缘之上（不占文档流），卡体四周留白（上/下 16px、左/右 10px）、四角 `rounded-[28px]` 全圆角、整圈 `border-white/50 dark:border-white/10` 描边 + 顶部 1px 高光切割线；**不写单边 `border-r` 切分、不留直角贴边**，否则与相邻面板形成「两层边框」割裂感（2026-09 修正）。材质 G-2 均匀玻璃 `bg-white/60 dark:bg-slate-900/60 backdrop-blur-xl backdrop-saturate-150`，图标按钮 G-1（`bg-white/40 backdrop-blur-md`），激活项 `#5D7CFA→#7D91FF` 渐变 + `shadow-indigo-500/35`。
- 全局导航宽度单一来源：`--app-global-nav-w`（100px，定义于 `app-layout.tsx` 根节点）；内容让位由 `main` 的 `lg:pl-[var(--app-global-nav-w)]` 承担。命理页页面级环境底（`DestinyAmbientBackground`）在桌面端改取视口级定位（`lg:fixed`）铺到导航下方，使悬浮玻璃后有色可磨、页面底色不在导航右缘断一刀；**入夜（夜幕）态保持 `absolute` 不铺**（全局导航未随夜幕联动，维持亮玻璃底与既有分界，见 §10.2 联动面）。
- 移动端 chrome 让位单一来源：`--app-mobile-chrome-top`（`env(safe-area-inset-top)+4.5rem`）与 `--app-mobile-chrome-bottom`（`env(safe-area-inset-bottom)+5.5rem`），同样定义于 `app-layout.tsx` 根节点；`main` 的 pt/pb 与「应用壳」页面（chat、video 的 `100dvh - 两偏移` 固定高度根节点）共用此口径——移动端 `main` 只有 `min-h-screen` 无确定高度，`h-full` 百分比链在 chat/video 内会解析失效、壳体被内容撑爆（2026-09 实证：对话页无法滚动到消息底部、输入坞出屏；视频页预览区塌陷）。长文档页（home/history/voice 等）保持文档流滚动，不需要确定高度。
- 移动底部导航（mobile-bottom-nav）：`bg-white/[0.94] dark:bg-[#111218]/[0.94] backdrop-blur-xl`，激活色带渐变，安全区内边距。
- 斜杠透明度只能写刻度值（5 的倍数，如 `/90`、`/95`）或方括号任意值（如 `/[0.94]`）：裸写 `/94`、`/92` 这类非刻度值 Tailwind v3 不生成 CSS，样式静默丢失（本条由底栏 `bg-white/94` 的实际失效证实）。
- 移动顶栏：fixed + blur-xl；紫微夜幕联动时变 `bg-[#0C1128]/85` + 金边（页级主题联动的唯一先例）。

### 8.6 网格视图与列表视图

- **等高网格**：文本与混合类视图（全部 / 对话 / 语音 / 命理）用原生 CSS Grid `grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-stretch`，卡片内容区统一 `line-clamp-3`，行高由最高卡片决定；**不使用 JS 绝对定位瀑布流**（绝对定位 + 尺寸观察的重排在批量删除时会触发剩余卡片跨列跳动）。
- **媒体卡在等高网格内的预览区**：改用**固定高度 + `object-cover`**，不用 `aspect-*` 比例容器——比例容器在等高行内高度不可控，会留下填不满的空档；裁切本身是既有行为，改比例不新增失真先例。媒体比例容器只保留给瀑布流视图。
- **瀑布流仅限媒体视图**：图片 / 视频视图保留按最短列顺铺的瀑布流以适配多比例媒体；重排曲线 `200ms var(--ease-out)`（`cubic-bezier(0.23, 1, 0.32, 1)`），严格控制在 300ms 以内。
- **列表视图**：单行紧凑条目，由**一套通用行组件**覆盖全部类型（字段集：类型图标 + 标题 + 摘要片段 + 模型 + 时间 + 单删按钮）；不为单个类型另立专用行。行在网格视图与列表视图下共用同一套选择与删除行为。
- **视图切换是页面级状态**：与既有搜索词一致，以 URL 查询参数承载（如 `?view=list`），刷新后保持；切到图片 / 视频视图时**强制瀑布流并隐藏视图切换按钮**，切回其他视图时恢复用户上次选择。
- **视图切换按钮位置**：页头右侧，与「批量管理」同组；智能体视图下二者均隐藏。

### 8.7 批量选择与删除

- **显式管理态**：批量选择必须由显式入口进入（页头「批量管理」按钮），进入后勾选控件常驻、按钮切换为「完成」，`Esc` 立即退出（0ms 无动画）。**不做 hover 浮现勾选框**——hover 浮现会让同屏十余张卡片同时冒出勾选框，且触屏端没有 hover，会导致两端进入路径不一致。
- **管理态下的列表项**：身份图标**原位**让位给选择控件（宽度与原图标一致，标题零横向位移）；跳转与常规删除入口在管理态收起；单条删除按钮仍保留在原位并阻止事件冒泡，避免与「整项可点」争夺语义。
- **可见项作用域**：批量操作只作用于**当前可见**的条目；被筛选或搜索隐藏的已选项保留在选择集合中但不参与本次操作；「全选」与「全选本组」的作用域同为可见项。删除确认弹窗展示的条数必须等于实际将删除的条数。
- **分组选择**：以时间分组为单位的全选 / 取消，必须区分**全选 / 部分选中 / 未选**三态（半选用原生 `indeterminate` 表达）；该标题行是唯一可点区域，热区 ≥44×44。
- **批量操作条**：底部悬浮胶囊条，承载「已选 N · 全选当前 · 取消 · 删除」；仅在存在**可见的已选项**时出现，取消最后一项可见选择后即消失。
  - 层级：`z-50`（移动端底部导航 `z-40` 之上、确认弹窗 `z-60` 之下），**不得低于 `z-40`**。
  - 位置：`<lg` 时底部偏移取 `var(--app-mobile-chrome-bottom)` 避开移动端底部导航；`lg` 起取常规底部间距。
  - 入场 `translateY(100%) → 0` + 淡入 `200ms var(--ease-out)`；退场 `150ms`（退场快于入场）；`prefers-reduced-motion` 下只保留淡入淡出，移除位移。
- **删除确认弹窗**：单删与批量删共用同一个圆角 Dialog（`rounded-2xl`）；批量删展示数量、涉及类型摘要与前 3 条标题预览（超出显示「等共 N 条」）；确认按钮带 `删除中...` 态防重入；删除完成后以 Toast 回报条数并退出管理态。
- **分类 Tab 激活范式**：激活项用**白卡抬升 + 左侧 3px 强调竖条 + 品牌色文字**（对齐 `/chat` 侧栏与 `/knowledge` 导航项）；**不得使用 framer-motion `layoutId`**（§6.4 白名单不含本域），改用纯 CSS `background-color / color` 过渡 `160ms var(--ease-out)`。
- **登记例外（批量选择范式在 `/history` 与 `/knowledge` 不同）**：`/knowledge` 的勾选框常驻、无模式态；`/history` 采用显式管理态。理由：`/history` 是长滚动网格页，管理态让整张卡片成为大命中区，批量勾选效率高于逐个瞄准卡片角落的小控件；两者共用同一套「选中即浮出操作条 + 二次确认弹窗」主轴。

---

## 9. 浏览器表面（页面没画的部分也归设计管）

| 表面 | 标准 | 现状 |
| --- | --- | --- |
| 焦点环 | `focus-visible` 2px 实色描边 + offset；ds-focusable 用 `--ds-accent-blue` | ✅ 已覆盖 |
| 文本选区 `::selection` | 品牌靛蓝底（`rgba(99,102,241,0.24)` 浅色 / `rgba(129,140,248,0.36)` 深色），文字保持高对比 | ✅ 已实施（globals.css base 层） |
| 输入光标 `caret-color` | 表单域 `#4969E9`（dark `#8B9DFF`） | ✅ 已实施（globals.css base 层） |
| 滚动条 | `styles/scrollbar.css`：custom-scrollbar / sidebar-scrollbar / hide-scrollbar / ziwei-night-scrollbar；滚动容器必须引用其一 | ✅ 已有体系且全量覆盖（四类齐备于 scrollbar.css，滚动容器引用覆盖率 100%） |
| 数字 | 表格/度数/计时强制 `tabular-nums` | ✅ 星盘/语音已覆盖 |
| 链接下划线 | 链接/文字按钮统一 `underline-offset: 4px` + 装饰色 40% 透明度 | ✅ 已全局统一（globals.css base 层兜底 `a`/`button`，组件可用工具类覆盖） |

---

## 10. 功能面设计简报

| 域 | 模式 | 一句话基调 | 标志装置 |
| --- | --- | --- | --- |
| 首页 home | Operate | 命令坞门户 | 问候语标题（`text-xl~lg:text-[28px]`，非渐变文字）+ `.home-command-dock` G-2 玻璃输入坞（`rounded-[24px]→lg:p-7`）+ 五张 variant 功能卡（mist-blue / quiet-green / soft-peach / dusk-violet / quiet-amber，`rounded-[24px]→lg:rounded-[32px]`，`min-h-[224px]→lg:min-h-[276px]`）；画布底色走 §2.3「首页三档画布」，浓度由 `data-home-intensity` 切换（rich/mist·默认/corner），氛围层 `.home-ambient-layer` 为无 `blur` 柔边径向渐显（hover 径显）——**旧的 `.home-aurora-base` 极光底、`home-aurora-drift` 漂移动画与渐变大标题已停用**（globals.css 仅余定义，无页面引用），回归时勿再引用 |
| 知识库 knowledge | Operate | 森雾工作台 | 森雾双栏（浅色 `#F4F7F6` 底 / 深色 `#090C0E` 底，左右栏各自 G-2 玻璃面板）、`#2F7A59`→`#5CC495` 主行动色、就绪=柔绿点 / 失败=柔红胶囊 / 索引中=柔琥珀脉冲（去蓝降噪）、`flex-col` 单栏 → `lg` 断点转 `grid-cols-[268px_minmax(0,1fr)]` 双栏、无玻璃套玻璃（左右栏为兄弟面板） |
| 对话 chat | Operate | 通透工作台 | 28px 玻璃主壳、流式光标（蓝条 pulse）、快捷动作四色图标卡 |
| 绘图 image | Operate | 画廊工具台 | indigo/blue ambient 底 + 双光斑 0.14（紫斑纵贯配置栏、蓝斑垫画布）、玻璃面统一 saturate(150%)、风格九宫格渐变卡、底部 sticky 生成栏 |
| 视频 video | Operate | 演播预览间 | 三色渐变播放钮、时间轴+缩略图序列、spring 侧栏 |
| 语音 voice | Operate | 录音棚 | 录音 ping 圆点+红色计时横幅、波形条、上传进度流光 |
| 历史 history | Operate | 档案馆 | 瀑布流卡、全屏黑玻璃预览层 |
| 简历 resume | Operate | 浅色工作台 | `#2F6BFF` 得分环、AI 抽屉、移动 tab 表单 |
| 我的工具 tools | Operate | 扩展配置台 | 页头无 eyebrow（标题自承担层级）、两块 G-3 玻璃配置卡纵向并列（Webhook 工具 / MCP 服务）、卡片计数徽标 + 44px 触控热区操作按钮、锚点分区直达（`#webhook` / `#mcp`） |
| 八字 | Experience | 五行命盘 | 五行 orb 角光斑卡、`#5D7CFA` 雷达与选中、IO 揭示 |
| 紫微 | Experience | 夜幕星宫 | 页级入夜、鎏金+紫微紫、宋体星曜、专属滚动条 |
| 奇门 | Experience | 金色局盘 | amber 金系宫卡、多彩门星神煞 |
| 星座寰宇 astrology | Experience | 悬浮天象仪 | 「星渊」WebGL 深空星盘（星云/星野/宝珠溢光/相位流光）、仪式揭示、金句主轴 |

新功能面加入时，先在此表登记模式与基调，再动手。认证/账号/管理/调试类系统页（login / register / forgot-password / reset-password / profile / admin / feedback / debug-history）不入册，默认按 Operate 模式执行。

### 10.1 星座结果页「星渊」WebGL 深空星盘（`app/destiny/_components/astrology/astrology-wheel-scene.tsx`）

**设计立意**：星盘不是一张平面图，而是一扇圆形舷窗——用户凑近看自己那片深空。浅色主题下深空圆窗与亮页形成「舷窗对比」，是有意的视觉锚点，不要把它调亮。

**七层纵深**（从底到顶，装饰层永不参与事实表达）：

1. 深渊底色 `#040713` + 压暗窗盘（Vignette 收拢视线）
2. FBM 星云气（自定义 shader，低频缓慢涌动）
3. 三层视差星野（mulberry32 种子确定性排布，独立闪烁相位，帧间/端间一致）
4. 黄道玻璃蚀刻环（四元素扇区着色 + 自绘 SVG 符号）
5. 相位能量弧（几何与 SVG 轮同口径，流光点循环）
6. 十星自发光宝珠（ORB_PALETTE 十色色谱 + 光晕精灵 + 错峰呼吸，Bloom 真实溢光）
7. 盘心星核 + 涟漪；偶发流星（13s 周期）

**动效编排**：入场相机推近 17.5→14.2（影院揭幕，1.35s ease-out）→ 指针视差（±0.05rad）+ 14s 悬浮呼吸 → 点选星体触发超新星冲击波 + 寻星雷达环 + Html 胶囊标签。键盘可达：←→ 循环星体、Enter 选中、Esc 取消，契约与 SVG 轮一致（`selectedBody`/`onSelectBody` 不变）。

**事实纪律**：行星角度/相位/宫位几何全部来自 `lib/astrology/wheel-scene-layout.ts`（纯函数，单测覆盖），与 SVG 轮同一映射口径（screenTheta=180-(lon-ascLon)）；装饰层（星野/星云/流星）只是氛围，永不编码事实。

**降级链**（`astrology-wheel-scene-switch.tsx`）：SSR/首帧 → SVG 轮；WebGL 探测失败 → 永久 SVG；three chunk 加载中 → SVG 原地接管。三级之间无闪烁、无可访问性空洞。移动端 compact 档：粒子减半 + dpr 收敛 + 关闭 MSAA。

### 10.2 星座结果页「夜幕观星」暗夜模式（`.astrology-night`）

**设计立意**：星盘属于夜空。白昼是「阅读报告」，夜幕是「凝视星盘」——同一份事实，两种观看姿态。视觉语言保持星座寰宇自己的深空基因，不引入紫微的 zw-* 宋体星宫体系。

**机制与硬边界**（为什么是嵌套 `dark` 而不是第二套主题变量）：Tailwind `darkMode: 'class'`，结果页容器嵌套 `dark` 类即可让全部 `dark:` 样式局部翻转——星野自动切午夜深空、流星自动出现，零组件改动。`.astrology-night` 标记类只做「夜幕降临」的增量氛围，不重写已有深色样式。代价是 `dark:` 为祖先级联：全局暗色时 `<html>` 自带 `.dark`，页内无法局部撤销，**白昼视图在全局暗色下不可交付**——因此契约是「全局暗 → 恒夜幕（且为增强版），切换钮不渲染；手动偏好仅在全局亮时生效」，与紫微 zw-* 变量体系（暗全局下仍可白昼）是有意的能力差。

**增量氛围三层**（globals.css `.astrology-night` 作用域，全部克制在底色层）：

1. 紫金双调星云：紫微 / 恒星金 / 靛蓝三处呼吸光斑（16s/20s/24s 错相位，透明度 ≤0.14），暮色不是均匀的黑，是有远近的天；
2. `night-card` 鎏金描边卡：暗夜纯黑阴影不可读，用「`rgba(231,200,115,0.14)` 描边色温 + 深空下沉阴影 + 顶部微光内边」让卡片浮在星幕上——只覆盖护照头与生活模块卡，大三要素卡已有日金/靛紫双色阴影体系，不抹平；
3. `night-wheel-glow` 底盘金辉：轮盘像悬在观星台上，底盘泛暖金星轨余晖。

**纪律**：切换钮热区 ≥44px、aria-label 中文；星云/邀请脉冲在 reduce-motion 下静止；作用范围仅结果相位与失败恢复卡，表单/仪式相位不夜幕化（填写是日光下的事）；星渊 WebGL 场景本体不随开关变化（它始终是深空，是舷窗不是皮肤）。

**入夜联动面**（夜幕不是内容区自己的事，周边 chrome 必须同步，否则亮玻璃浮在夜底上文字不可读）：桌面左导航（`destiny-desktop-nav.tsx` 的 `night` 条件并入星座结果态）、移动端分段控件（`destiny-page-client.tsx` 的 `isResultNight`）、移动端全局顶栏/底栏（`mobile-header.tsx` / `mobile-bottom-nav.tsx`）——与紫微入夜同一联动面，但星座侧必须经 `resolveAstrologyNightTheme` 判定（白昼态结果页是亮玻璃，chrome 不得入夜；紫微侧 chrome 不看偏好是既有口径，未动）。

---

## 11. 设计禁忌

1. **玻璃套玻璃**：G-3 壳内不再开 blur；性能与视觉双输。
2. **深色表面落中性灰**：次要文字从表面色相调色（见 2.6）。
3. **emoji/Unicode 凑图标**：图标 lucide，命理符号自绘 SVG。
4. **生硬单层重阴影**（`rgba(0,0,0,0.5)` 级）：玻璃瞬间变塑料板。
5. **线性缓动与同款入场**：禁止 linear；禁止每个 section 复制同一个入场动画。
6. **eyebrow/kicker 标签、章节编号（01/02/03）**：标题自己承担层级。
7. **渐变文字扩散**：3 处白名单之外不新增（见 2.5）。
8. **长滚动容器开 `backdrop-blur`**；`<1024px` 非必要组件去 blur 换高遮罩实色。
9. **不稳定数据上盘**：星盘/命盘不绘制未计算的宫位、轴线与度数（宁缺毋假）。
10. **3D 链断节**：perspective 与 translateZ 之间必须全链 preserve-3d（见 6.4）。

---

## 12. 交付一致性检查清单

UI 交付前逐项自检（对应章节）：

- [ ] 语义令牌引用，无硬编码灰色（2.1）
- [ ] 深浅两色主题都过一遍截图，深色表面次要文字非中性灰（2.3/2.6）
- [ ] 对比度：正文 ≥4.5:1，大标题 ≥3:1（2.6）
- [ ] 标题无 eyebrow，间距上宽下窄（3.2）
- [ ] 圆角/玻璃/阴影取档正确，无玻璃套玻璃（4）
- [ ] 8px 网格；移动端热区 ≥44、安全区适配（5）
- [ ] 动效：一个主叙事时刻；reduce-motion 下装饰动画全部静止且功能反馈保留（6）
- [ ] 图标 lucide/自绘 SVG，无 emoji 图标（7）
- [ ] 按钮/输入框状态五件套齐全（8.1/8.2）
- [ ] 焦点环可见；数字 tabular-nums；选区/光标若已全局实施则无需重复（9）
- [ ] 新增 keyframes 已注册入册（6.3）；新功能面已登记（10）
- [ ] 网格/列表视图与批量选择符合 8.6/8.7（等高网格无空档、显式管理态、可见项作用域、批量操作条层级 z-50）
