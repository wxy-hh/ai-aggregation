# DESIGN.md — AI 聚合平台设计系统

> 本文档是全局视觉与交互主题的唯一标准。所有数值与代码一一对应：`apps/web/src/app/globals.css`、`apps/web/tailwind.config.ts`、`apps/web/src/styles/`（scrollbar.css / home-surface.css / knowledge-surface.css / history-surface.css）。
> 规则：新增 UI 必须先查本文档；文档与代码冲突时，改代码对齐文档或改文档记录新决策，二者不得长期分叉。

### 审查分级指引（对齐 ADR-0069）

在 `code-review` `Code` 轴评审 UI 改动时，严格区分两类问题：
- **`[C<n>]`（规范硬违规与真实缺陷 · 阻断编号，默认本次修）**：可用性、无障碍与明文硬红线（44px 触控热区、`prefers-reduced-motion` 减动效、禁用 eyebrow 小标签、非 §2.2/§2.3/§2.4 白名单硬编码色值、§10 新功能面漏登记、玻璃套玻璃）及已影响行为/生命周期的交互缺陷。
- **`## 可选建议（不阻断）`（视觉配方与品味建议 · 文末非阻断）**：背景环境光斑搭配、玻璃透明度档位微调、语义字体别名偏好（如 `font-[var(--font-...)]` 与 `font-heading`）与代码抽取偏好——均不作为阻断交付的 `C<n>` 提出，统一放入文末 `## 可选建议（不阻断）`（最多 3 条一句话），不编号、不进分流表、不触发复审；人工显式选修时正常验证闭环。

---

## 1. 设计愿景与原则

产品是一个「深空工作台」：AI 工具区（对话/绘图/视频/语音/简历/历史）是**轻盈通透的玻璃工作台面**。三条原则贯穿全部界面：

1. **轻盈通透**：玻璃材质承载容器层级，背景保持干净，磨砂只出现在容器级元素上。
2. **克制秩序**：动效、光晕、渐变服务于层级与反馈，不做无信息量的装饰；一个页面只有一个主叙事动效时刻。
3. **白话先行**：文案先结论后术语，不虚构未计算的数据。

**模式判定**（新页面先定模式再动手）：

- **Operate**（完成任务）：chat / image / video / voice / resume / history / knowledge / tools —— 可扫读性、一致性优先。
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
| `#4969E9` → `#7D91FF` | 品牌 Logo 渐变 | chat Logo 块 |
| `#5D7CFA` → `#7D91FF` | 激活态渐变（`/history` 批量管理「完成」态） | history-workspace |
| `blue-600` → `indigo-600` | 工具域主 CTA 渐变 | image 生成按钮、voice 上传 |
| `blue-600` → `indigo-500` → `cyan-500` | 三色斜渐变（仅限首页 hero 标题、视频播放钮两类大焦点） | home-content、video preview |
| `#2F6BFF` | 简历域品牌蓝（得分环） | resume |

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
| 工作台画布（Canvas） | 浅 `#F7F8FA` / 深 `#0B0C10` | 首页 / 对话页 / `/history` 页面底色（`--home-canvas` / `--chat-canvas` / `--history-canvas`） |
| 知识库森雾面板 | 浅色 `底 #F4F7F6` / `卡 #FFFFFF` / `次级面 #F5F8F7`；深色 `底 #090C0E` / `卡 #12191E` / `次级面 rgba(10,14,17,0.72)` | knowledge-surface.css |

#### 四层表面 Token（单一视觉系统 · 每层唯一取色来源 · ADR-0084）

首页 / 全局侧栏 / 对话页 / `/history` 四个表面共用下表。**容器层（画布、导航容器、命令坞）恒中性；业务色相只允许出现在内容层。**

| 层 | 浅色 | 深色 | 承载 |
| --- | --- | --- | --- |
| Canvas 画布 | `#F7F8FA` | `#0B0C10` | 三个页面的页面底色 |
| Rail 导航容器 | `rgba(255,255,255,0.92)` + 边框 `rgba(15,23,42,0.06)` | `rgba(18,21,28,0.92)` + 边框 `rgba(255,255,255,0.08)` | 全局侧栏容器 `.global-rail-island` |
| Card 内容表面 | `#FFFFFF` + 边框 `rgba(15,23,42,0.07)` | `#12151C` + 边框 `rgba(255,255,255,0.08)` | 功能卡、命令坞、对话页 hero 面与快捷卡、`/history` 列表容器 |
| Interactive Accent 交互强调 | `#4A72F5` | `#7D98FF` | 侧栏激活、卡片箭头、可操作态响应 |

- **色相分层与封顶**：业务色相只出现在内容层 —— 卡片色雾与卡外光晕、图标徽标、侧栏激活指示。**色相封顶 5 个**：蓝 `94,132,251` / 绿 `52,125,91` / 玫红 `216,82,137` / 紫 `115,96,238` / 琥珀 `204,94,40`；新模块复用既有色相、不得新增，同屏色相恒 ≤ 5。取值登记在 `home-surface.css` 的 `--glow-primary` 与 `global-sidebar.tsx` 的 `MODULE_THEMES[*].rgb`，**两处必须同步**。
- **Card 层的液态玻璃实现（ADR-0087）**：上表 Card 内容表面仍是基色，但首页功能卡与对话页快捷卡不再画实色卡面，而是「基色 `#E6E6E6` + 色场（`::before`，模糊 55px，收在卡内）+ 玻璃层（`::after`，左上 80% 白 → 右下渐隐 35%）+ 2px 白描边」；命令坞与对话页 Hero 面为无色相的中性液态玻璃（无色场）。容器层（画布、导航容器）不受影响，仍恒中性。
- **深色四值为推导值**（未纳入原型实验），改动须以深色实况复核。

### 2.4 渐变使用规则

- 渐变只允许三种职能：**品牌识别**（Logo）、**主行动**（CTA 按钮）、**仪式焦点**（hero 标题/金句/播放钮）。装饰性渐变文本禁止扩散。
- 渐变文字（`bg-clip-text text-transparent`）全项目白名单仅 **2 处**：`global-sidebar.tsx` 的 Logo、`video/_components/preview-player.tsx` 的播放键。新增需评审。home 原 hero 渐变大标题已随首页改版为纯色问候语标题，**从白名单移除**——改回渐变实现需重新评审并过对比度。
- **卡片色场不属于渐变文本**：首页功能卡与对话页快捷卡的色场写在 `::before` 上（`linear-gradient(165deg, #E6E6E6, var(--tint))` + `blur(55px)`，静止态 `opacity 0.75`），Hover 时以 `opacity` + `transform` 变浓（`1` / `scale(1.06)`）；色场越界部分由卡片 `overflow: hidden` 裁掉，**不外溢到卡外**。色场无文字承载，不占 §2.4 渐变文字白名单。**已无整页氛围层，也无材质档位切换器**（ADR-0084）：`data-home-intensity` / `data-chat-intensity` / `data-history-intensity` 三个属性与全部 `[data-*-intensity]` 分支已删除，`localStorage` 键 `ai-home-surface-intensity` / `chat-surface-intensity` 不读取、不写入、不清理。
- **页面级专属画布色不并入全局语义令牌**：`--home-canvas` / `--kb-canvas` 等只在各自 CSS 作用域内生效，通用组件仍走 §2.1 语义令牌，不得引用页面级变量。

### 2.5 对比度与文字调色

- 正文/占位文本对比度 ≥ 4.5:1，大标题 ≥ 3:1。
- 玻璃上的正文：浅色玻璃用 `slate-700` 以上，深色玻璃用 `slate-200` 以上；重要文字 Semibold 以上。
- **彩色/深空表面上的次要文字从该表面色相调色，不落中性灰**：深空蓝紫表面用夜幕令牌 `dark:text-night-muted`（`#A6AED2`，次要）/ `dark:text-night-faint`（`#828BB0`，微弱与占位符），定义于 tailwind.config.ts `colors.night`。`dark:text-slate-400` 只允许在中性 slate 表面上使用。
- 浅色白昼表面的次要文字用 `text-day-muted`（`#64748B`，slate-500 档，白底对比度 ≈4.7:1，过 WCAG AA），定义于 tailwind.config.ts `colors.day`；与夜幕侧 `dark:text-night-faint` 配对使用，替代浅色模式下的 `text-slate-400` 次要文字（白底仅 ≈2.5:1，不达 AA）。
- **knowledge 森雾色板的实测对比度**（登记值，供后续调整时复核）：浅色底 `#F4F7F6` 上正文 `#0F291E` 达 14.36:1、`#0F291E/70` 合成后 5.59:1、强调 `#164E35` 达 8.96:1；深色底 `#090C0E` 上次要 `#93ACA3` 达 8.10:1、强调 `#8EE0B5` 达 12.59:1。均过 AA（≥4.5:1）。
- **home 深色画布上的夜幕令牌**：三档画布已收敛为单一 `#0B0C10`；其上 `dark:text-night-muted`（`#A6AED2`，用于 `.dark .home-card-desc` / `.dark .home-metric-key`）按 WCAG 相对亮度公式计算为 8.94:1、`dark:text-night-faint`（`#828BB0`）为 5.84:1，均过 AA。深色四层 Token 为推导值（未纳入原型实验），改动须以深色实况复核。
- **卡片内次要文字的档位**（ADR-0084 决策 8 → ADR-0087 修订）：原结论为卡片内次要文字保持 `#64748B`，依据是实测 `.home-metric-key` 文字中心到微融中心的归一化距离 d ≈ 1.79–1.89、完全落在微融区外。**该失效条件已成立**：色场覆盖卡片下半部，指标文字落入染色区，故 `.home-metric-key` 下调到 `#5B677D`。按图层 alpha 合成估算（非像素采样）：指标行底色上为 4.80–5.14:1，过 AA；色场最深处只承载 CTA 胶囊与圆形按钮，其文字 `#0F172A` 为 10.0–13.1:1。其余卡片内次要文字仍为 `#64748B`。
- **四个表面的对比度登记值**（样式表计算 + 灰阶条目视比色，非像素采样）：次要文字 / 白底 4.76 ✓ AA（`.home-metric-key` 已按 ADR-0087 下调为 `#5B677D`，白底 5.70、叠 80% 白玻璃后 4.95–5.43）；卡片描述 7.13 ✓；动作条文字 17.06 ✓；侧栏激活文字 17.71 ✓；侧栏未激活图标 4.72 ✓；侧栏激活图标 4.19 ✓（非文本 ≥3:1，WCAG 1.4.11）；卡片箭头 3.81 ✓（非文本，浅色；深色按 ADR-0087 改用提亮前景色，像素采样 5.03–7.96:1 ✓）。
- **已知缺口：直接压在画布上的次要文字未过 AA**。画布 `#F7F8FA` 上 `#64748B`（`text-slate-500` / `text-day-muted`）按公式计算为 **4.48:1**，低于 AA 的 4.5:1（差 0.02）。涉及位置：首页「选择专项工具开启深层次处理」副标题、`/history` 列表分组头的「N 条」与列头。改动前三档画布下为 `mist` 4.43:1（默认档，同样不过）/ `corner` 4.52:1（过）—— **既有不足，非本次引入**；新画布对默认档改善 +0.05、对 `corner` 档回落 0.04。候选修法：画布上的次要文字下调到 `#5B677D`（画布 5.37:1 / 白底 5.70:1），卡片内保持 `#64748B`；**本次未改**，留作后续决策。

---

## 3. 排版系统

### 3.1 字体栈（全部系统字，零加载成本）

| 角色 | 栈 | 使用域 |
| --- | --- | --- |
| 正文 `font-sans` | `--font-dm-sans` → Inter → 系统 sans | 全局默认 |
| 标题 `font-heading` | `--font-space-grotesk` → Inter → 系统 sans（当前与正文同源，靠字重/字距区分层级） | 产品页标题、chat 标题与 markdown 标题 |

> 实现机制：`font-sans` / `font-heading` 定义于 `tailwind.config.ts` 的 `fontFamily`。

### 3.2 字号与字重阶梯

| 层级 | 规格 | 用途 |
| --- | --- | --- |
| 展示金句 | `text-2xl sm:text-3xl` Bold，行高 1.3 内 | 仪式页标题 |
| 页面标题 | `text-xl~2xl` Bold `font-heading` | 各页主标题 |
| 章节标题 | `text-lg` Bold `font-heading` + 右侧 `text-xs` 副注（items-baseline 同行） | 结果页章节带 |
| 卡片标题 | `text-sm~base` Semibold/Bold | 卡片、面板 |
| 正文 | `text-sm`（14px）Regular/Medium，`leading-relaxed` | 段落、解读文本 |
| 辅助微字 | `text-xs`（12px）/`text-[11px]` | 副注、徽章、元信息 |
| 数据数字 | 加 `tabular-nums`（计时、统计数据强制） | 倒计时 |

- 标题字距下限 `-0.03em`，不超收；H1 级才允许 `tracking-tighter`。
- 标题上方**禁止 eyebrow/kicker 小标签**，标题自己说话；副注放标题右侧或下方。
- 标题间距遵守「上宽下窄」：标题上方间距 > 下方间距（章节间距 `mt-12`，标题到内容 `mt-4/mt-6`）。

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
- **边缘高光**：G-2/G-3 壳层带 1px 顶部高光线（绝对定位渐变线或 inset box-shadow；参照 `.global-rail-island::before`），让玻璃边缘「利」起来；实卡深色面同样补 1px 捕光线（`via-white/15` 渐变线）。**首页功能卡、命令坞与对话页 Hero 面 / 快捷卡为液态玻璃（ADR-0087）：边缘靠 2px 白描边（深色 `rgba(255,255,255,0.14)`）+ 1px 中性外环把色场「框住」，不使用 `backdrop-filter`**。
- **折射内容统一**：每个玻璃面后方都要有一团色可磨，玻璃才透得出内容。**首页功能卡与对话页快捷卡的「可磨内容」由卡内色场承担**（`::before` 绘制在玻璃层之下、模糊 55px 并被卡片裁切，ADR-0087）；首页命令坞与对话页 Hero 面为中性液态玻璃，其后方无色相。首页 / 全局侧栏 / `/history` 的命令坞与列表容器仍无 `backdrop-filter`、无氛围底；旧的全页静态极光底 `.home-aurora-base` 与 `home-aurora-drift` 漂移动画的**定义已从 `globals.css` 删除、全仓零引用**，回归时勿再引用。**对话页主壳与左侧会话面板仍为 G-2 玻璃**（`backdrop-blur-[22px] backdrop-saturate-150`，规格决策 6 未点名、本次未改），其后方已无氛围底 —— 玻璃仍在但无可磨内容，属后续收敛项。其余域若用玻璃面，同样按「左缘一团纵贯侧栏、右上一团垫主容器、中下一团垫内容区」布色（参考值 `26% 58% at 5% 46%` / `88% 16%` / `58% 72%`，透明度 10%~14%）。
- 大面积滚动区、长文阅读区**不开** `backdrop-blur`（性能 + 可读性）。
- 玻璃边框是材质高光边缘（`border-white/60` 方向），不与厚重阴影叠加宣告海拔——阴影/边框二选一为主。

### 4.2 阴影哲学

阴影是 Z 轴高度，不是装饰。偏移与模糊正比于悬浮高度；避免高透明度「脏黑」单层阴影，深色表面上的阴影加深不加大。常用档位：

- 卡片静置：`shadow-[0_4px_12px_-2px_rgba(15,23,42,0.04)]` 级
- 悬浮/磁吸：`shadow-[0_12px_20px_-8px_rgba(15,23,42,0.08)]` 级
- 主 CTA/聚焦：`shadow-[0_10px_24px_rgba(93,124,250,0.32)]`（品牌蓝发光）

### 4.3 圆角档位（按容器大小取档，不凭感觉）

| 档位 | 值 | 用途 |
| --- | --- | --- |
| `rounded-lg` | 10px（`--radius` 基准） | 小控件、标签、缩略图 |
| `rounded-xl` / `rounded-2xl` | 12–16px | 按钮、输入框、标准卡片（全项目主力档） |
| `rounded-[24px]`→`[28px]` | 24–28px | G-2 大卡片（响应式升档） |
| `rounded-[28px]`→`[32px]` | 28–32px | G-3 壳层：chat 主容器、首页 hero（lg 可至 48px） |
| `rounded-full` | 胶囊 | 主 CTA、徽章、分段控件、头像（全项目用量最大） |

---

## 5. 间距与布局

- **8px 网格**：padding/margin/gap/组件高度取 8 的倍数（4px 半档仅限图标-文字微距）。
- **容器**：通用 `container` 居中（2xl=1400px）；阅读列宽控制在 65–75 字符。
- **断点**：sm 640 / md 768 / lg 1024（侧边栏↔底部导航切换点）/ xl 1280。
- **移动优先**：先手机布局再增强；底部区域优先于侧边栏（底部导航、底部抽屉、fixed 操作条）；热区 ≥ 44px；底部输入区/录音钮/浮层必须适配 `env(safe-area-inset-bottom)`；长列表不嵌套滚动，输入框与操作栏保持稳定。
- **页面级画布壳**：`home-surface.css` 与 `knowledge-surface.css` 提供各自页面的画布与表面变量（`--home-canvas` / `--kb-canvas` 等），壳类分别是 `.home-surface-shell` 与 `.kb-surface-shell`。壳层负责画布底色；**首页 / 对话页 / `/history` 的整页氛围层已移除**（ADR-0084），其内容卡片走 §2.3 四层表面 Token 的 Card 表面；knowledge 仍保留 `.kb-ambient-bg` 氛围底，其左右两栏各自是 G-2 级玻璃面板（`.kb-glass-panel`，`blur(22px) saturate(150%)`），二者为**兄弟关系而非嵌套**（无玻璃套玻璃）；面板内的文档卡、导航项走实色/半透色。

---

## 6. 动效语言

### 6.1 原则

- **一个页面一个主叙事时刻**（视频预览的播放、生成结果的揭示），其余动效做反馈不做表演。
- 入场动画用「指数缓出 + 已近可见的起点」（opacity 0→1 + y 4~12px），不做全屏飞入。
- 优先 transform/opacity；需要更丰富质感时可上 blur / clip-path / mask / shadow，前提是保持 60fps。

### 6.2 缓动与时长

| 场景 | 时长 | 曲线 |
| --- | --- | --- |
| 微交互（hover/active/开关） | 180–200ms | `cubic-bezier(0.2, 0.8, 0.2, 1)` |
| 容器展开/抽屉/Modal | 300ms | `cubic-bezier(0.4, 0, 0.2, 1)` |
| 共享元素转场（layoutId） | 500ms | `[0.32, 0.72, 0, 1]` |
| 弹簧（framer） | — | 面板：stiffness 400 / damping 40；视差倾斜：110/18；宝珠点亮：260/16 |
| **页面氛围层过渡（knowledge）** | 200–600ms | `cubic-bezier(0.16, 1, 0.3, 1)`（长尾指数缓出，用于弥散光晕淡入淡出与画布换色；工具域内以 `--kb-ease` 局部变量声明，不外溢到通用组件。首页 / 对话页 / `/history` 已无氛围层，`--home-ease` 已删除） |

- **高频工作台表面白名单**（ADR-0084 决策 9；范围 = 首页功能卡与命令坞、全局侧栏、对话页画布 / Hero 面 / 快捷卡、`/history` 画布 / 命令坞 / 列表容器与列表行）：过渡属性**仅 `transform` + `opacity`**；时长 150–200ms；曲线一律 `var(--ease-out)`（`cubic-bezier(0.23, 1, 0.32, 1)`；Tailwind 类写法为 `ease-out-expo`，二者同值。**禁用 `ease-[var(--ease-out)]` 这类任意值写法**——Tailwind v3 不生成该规则，会静默退化为 `cubic-bezier(0.4, 0, 0.2, 1)`）。`background-color` / `border-color` / `box-shadow` / `color` / `fill-opacity` 的变化**瞬时生效、不写 transition**（触发重绘而非合成层）；Hover 的「响应感」由 `transform`（位移）与 `opacity`（微融层淡入）承担。禁 `transition: all`；按压反馈统一 `:active { transform: scale(0.97) }`；Hover 规则一律包进 `@media (hover: hover) and (pointer: fine)`；`prefers-reduced-motion` 下过渡与按压位移全部静止（三个 CSS 文件各有域内特判块）。**范围外继续适用 §6.1 通用许可** —— 含 `/chat` 输入坞聚焦环（`.chat-composer-box`）、顶栏与弹层控件、`/history` 筛选控件与全屏预览层的 `transition-all` / `transition-colors` / `transition-[…]`，待后续收敛。

### 6.3 keyframes 注册表（新增动画先入册，命名带域前缀）

| 前缀/名称 | 时长 | 用途 |
| --- | --- | --- |
| 全局 `gradient` / `loading` / `accordion-*` / `avatar-glow-breathe` | 3s / 1.5s / 0.2s / 3.4s | 渐变文字流动、进度条、手风琴、头像光晕 |
| ~~`home-aurora-drift`~~ | 18s/24s 错相位 | **已移除**：`.home-aurora-base` / `.dark .home-aurora-base` / `@keyframes home-aurora-drift` / `.animate-home-aurora-drift` 的定义已从 `globals.css` 一并删除，全仓零引用；如需光斑漂移重新启用，须先在此登记再用 |
| `agent-pulse` | 1.8s | 运行态 AgentTrace 瞬态状态条微动效（工单 P0a-02：窄带透明度+缩放呼吸，reduce-motion 静止） |

### 6.4 动效技术选型

- **framer-motion** 仅限：video 面板、resume、global-sidebar。布局级共享元素转场用 `layoutId`。
- 其余域用 `tailwindcss-animate` 入场类（`animate-in fade-in slide-in-from-bottom-4` 等）+ CSS keyframes。
- **可复用 SVG 组件的 defs id 必须实例唯一**（`useId()` 前缀）：同页多实例时 `url(#id)` 解析到文档首个匹配，若首个匹配位于 `display:none` 实例内（如移动端隐藏实例），Chrome 不绘制其渐变/滤镜，可见实例整块透明洗白。

### 6.5 reduce-motion 规则

全局兜底（globals.css）：动画/过渡时长归零。域内额外要求：

- **knowledge 域内额外静止**：`.kb-nav-item` / `.kb-cta-btn` / `.kb-doc-surface` / `.kb-doc-row` 在 reduce-motion 下 `transition: none !important` + `transform: none !important`（局部覆盖全局兜底，避免状态切换残影）。
- **首页 / 全局侧栏 / 对话页 / `/history` 四个表面**：无循环 keyframes（仅 opacity / transform 过渡），由 globals.css 全局兜底（`transition-duration: 0.01ms !important`）覆盖；**按压位移需域内特判** —— `home-surface.css`、`history-surface.css` 与 `globals.css`（侧栏段、对话段）各有 reduce-motion 块，把 `:active` 的 `transform` 归零。
- SMIL/JS 驱动动画不受 CSS 时长约束，必须单独判 `useReducedMotion()`。
- 功能反馈（选中、展开）保留瞬时状态切换，不留 0.3s 残影。

---

## 7. 图标与图形

- 图标统一 **lucide-react**，同一场景内 stroke 宽度一致；不用 emoji/Unicode 字符充当功能图标。
- 雷达、得分环等数据图形用精确 SVG 几何（ crisp vector ），不用 SVG 模仿照片/插画。

---

## 8. 组件规范

### 8.1 按钮

- 首选 `@/components/ui/button`（已品牌化：主变体渐变+发光阴影、`active:scale-[0.98]`、destructive 粉渐变、outline 白玻璃）。
- 状态齐全：hover（上浮 -1px 或 scale 1.02）/ active（scale 0.98）/ focus-visible（2px ring）/ disabled（opacity-40，无动效）/ loading（Spinner + pointer-events-none）。
- 生成中主 CTA 的功能切换例外（chat 输入坞，2026-10-01）：AI 回复进行中，主按钮**不再呈现 loading 态**，而是切换为可点击的「停止生成」操作按钮（Square 图标 + `aria-label="停止生成"`，样式沿用发送 CTA 不变暗）。loading 态规范仍适用于表单提交类按钮；对「流式生成可中断」的场景，停止操作优先于 loading 展示。
- 尺寸：大 52px / 中 44px / 小 32px；移动端主操作不小于 44px。

### 8.2 输入框

- 实体高对比底（不开 blur）：浅色 `bg-white/80`、深色 `bg-slate-900/80`；聚焦 `border-blue-500/50` + 4px 外发光 ring；错误 `border-rose-500/60` + 文案说明问题与恢复方式。
- 标签在上方 8px（`text-xs font-semibold`），辅助/错误文在下方 6px。

### 8.3 卡片

- 工具域：`bg-white dark:bg-slate-800 rounded-2xl border` 实卡为主（滚动性能）。
- hover：上浮 2px + 阴影升一档；卡片内不写「大数字+小标签」的 hero-metric 模板。
- **可点击卡片必须整卡是链接**（不允许只有内部按钮可点、卡面 hover 却点不动）；**功能卡 hover 默认只做「静默抬升」**：位移 ≤2px + 投影升一档 + 中性描边微亮，160ms（`duration-fast`），装饰性光晕只微调不透明度（±10% 量级）、不做整块点亮。**不做斜切扫光掠过**（2026-09 判定其在白色卡面上过于刻意，原 `via-white/35`、700ms 扫光已从 home `FeatureCard` 移除；LiquidGlass 折射暗示交由静止态的 1px 顶部捕光线与弥散光晕承担）。首页功能卡与对话页快捷卡的 hover 走下方登记例外（ADR-0087）。卡内 CTA 芯片深色态用玻璃芯片（`dark:bg-white/10 dark:border-white/15 dark:backdrop-blur-sm`），不用 `slate-800` 实色趴在 `slate-900` 卡面上（只隔半档发闷）。
- **登记例外（首页功能卡 `.home-gradient-card` 与对话页快捷卡 / 能力包卡 `.chat-gs-card`，2026-12-10 用户明确要求 · ADR-0087）**：卡片为**液态玻璃** —— 圆角 40px、基色 `#E6E6E6`、2px 跟光向高光描边（见下）、阴影 `0 20px 40px` 同色相 5%；`::before`（`z-index:-1`）为色场（`linear-gradient(165deg, #E6E6E6, var(--tint))` + `blur(55px)`，静止态 `opacity 0.75`），越界部分由卡片 `overflow: hidden` 裁掉、**不外溢**；`::after`（`z-index:0`）为玻璃层（左上 80% 白 → 右下渐隐到 35%，CSS `135deg`；整卡均匀 80% 白会把色场洗到只剩 20%）。Hover：抬升 3px + 色场变浓（`opacity 1` / `scale(1.06)`，260–320ms）+ 圆形箭头按钮填充卡片色相；阴影升一档**瞬时生效**。**无 `backdrop-filter`**。**色相仍由 CSS 变量承载**：首页 `--glow-primary` / 对话页 `--glow`（蓝 `94,132,251`、绿 `52,125,91`、玫红 `216,82,137`、紫 `115,96,238`、琥珀 `204,94,40`，两处必须与 `MODULE_THEMES[*].rgb` 同步）；浅色调 `--tint` 为同档 HSL（饱和度 72% / 亮度 80%）：`#A7B8F1` / `#A7F1CE` / `#F1A7C6` / `#B2A7F1` / `#F1C1A7`。首页的 `--glow-secondary` 与旧 `--card-glow` 机制已删除，勿再引用；`/history` 列表行 hover 微光仍保留 `--glow-secondary` 作左侧次色相（既有值，本次未改）。星芒纹理已删除；斜切扫光禁令不变。**CTA 为 200 × 64 胶囊 + 64 × 64 圆形箭头按钮，二者为兄弟节点**，箭头贴卡片右缘（行容器 `justify-between`）（箭头不再使用全站 Interactive Accent 蓝色，改取卡片色相）。**CTA 描边是跟光向的半透明高光而非均匀白环（2026-12-10）**：原 `2px solid #ffffff` 在近白卡面上形成亮度尖峰——1811px 桌面实测描边 `#FFFFFF`(亮度 1.000) 比卡表面 `#F0F0F6`(0.875) 与填充 `#DCDEF6`(0.741) 都亮，且「描边→填充」落差 ΔRGB 35 是「卡表面→描边」ΔRGB 15 的 2.3 倍，描边视觉上归到卡片一侧、读成「卡片上套了个白环」。改为 `135deg` 白色渐变 `rgba(255,255,255,.9) → rgba(255,255,255,.18)`（深色档 `0.34 → 0.08`，均值与原 0.16 均匀描边同档），左上亮、右下淡出，读成光打在玻璃边上。**实现必须用 `::before` + `mask-composite: exclude` 只画环**：双层 `background` + `background-clip: border-box` 对 0.14 半透明填充不成立——border-box 那层白色渐变会从填充下面透出来把填充整体提亮（实测 ΔRGB 8–10，按钮与卡表面的区分度从 18 掉到 8）。`border` 保留 2px 透明占位，内容盒尺寸与改前一致。
- **卡片自身描边同步改为跟光向高光（2026-12-10 补记）**：`.home-gradient-card` / `.chat-gs-card` 原为均匀 `2px solid #ffffff`，与卡内 CTA 胶囊描边叠成「两道白环」。改为与 CTA 同光向同参数的 `135deg` 白色渐变（浅色 `.9 → .18` / 深色 `.34 → .08`），两道环方向一致、亮度拉近（实测卡片描边 254→252 与 CTA 描边 251→246 落在同一亮度带），读成一整块玻璃的边缘而非两个独立亮圈。**实现用「双层 `background` + 各自 `background-clip`」**：上层不透明基色限 `padding-box`、下层渐变限 `border-box`，只有 2px 边框环露出渐变——卡片填充不透明故成立（CTA 的 0.14 半透明填充不成立，见上条）。**不得用 `border-image`**：它与 `border-radius` 不兼容，40px 圆角会被裁成方角（已实测）。像素采样（1440px / 浅色 + 深色）确认四边沿光向单调递减：浅色卡片描边 254→252（左→右）、255→254（上→下）；深色 95→81、102→92；CTA 胶囊直边段浅色 251→247、深色 103→85，两端圆头左亮右暗（252 vs 239 / 111 vs 65）。
- 非链接型可点卡（点击触发页内定位等动作、不跳转）用「兄弟节点 `absolute inset-0` 按钮 + `aria-label`」模式，不用 `role="button"` 包裹正文（保住读屏正文流）；无动作的卡片不得加 hover 位移（假交互）。

### 8.4 浮层（Modal / Drawer / 底部抽屉）

- 遮罩 `bg-slate-950/50 backdrop-blur-md`；主体 G-3 玻璃；入场 scale 0.95→1 + fade，200ms。
- 移动端表单类弹层**一律底部抽屉**（`rounded-t-[28px]`、顶部抓手、安全区内边距），不用居中 Modal。
- **决策记录（信息型弹层）**：`lg`（1024）起用居中 Modal、`lg` 以下用底部抽屉——640-1023 的触屏平板保持抽屉形态（与 §5 的形态切换点一致）。居中断点的入场动效必须把居中位移烘进关键帧（`data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%]` + `zoom-in-95`，同 shadcn dialog 标准模式），否则关键帧的 transform 会覆盖 `-translate-x/y-1/2`，弹层从右下偏半屏滑入再落位。
- ESC 关闭 + 背景滚锁；焦点进入抽屉，关闭归还触发元素。

### 8.5 导航

- 桌面全局导航（global-sidebar）：**悬浮卡**——`fixed` 覆盖在页面左缘之上（不占文档流），卡体四周留白（上/下 16px、左/右 10px）、四角 `rounded-[28px]` 全圆角、整圈中性描边；**不写单边 `border-r` 切分、不留直角贴边**，否则与相邻面板形成「两层边框」割裂感（2026-09 修正）。**容器层恒中性（ADR-0084）**：Rail Token `rgba(255,255,255,0.92)`（深 `rgba(18,21,28,0.92)`）+ 1px 边框 `rgba(15,23,42,0.06)`（深 `rgba(255,255,255,0.08)`）+ 中性阴影，**无 `backdrop-filter`、无光晕节点、背景不随路由换色**；`::before` 顶部 1px 高光线保留（材质边缘，不带色相）。未激活磁贴透明底 + `#64748B` 图标；**激活态 = 白磁贴 + 1px 中性边框 + 中性阴影 + 左侧 3px 指示条 + 图标色**，指示条与图标色取**当前模块业务色**（`MODULE_THEMES[activeNavId]`，内容层）；**指示条仅在存在 `is-active` 项时渲染**（`/profile`、`/admin/*` 等无匹配路由下不渲染，避免指示条落在未激活项旁）。品牌标识副弧固定 Interactive Accent（浅 `#4A72F5` / 深 `#7D98FF`，深色档由 `.dark .global-rail-island .brand-mark-accent` 限定在侧栏内提亮），不随路由换色。
- 全局导航宽度单一来源：`--app-global-nav-w`（100px，定义于 `app-layout.tsx` 根节点）；内容让位由 `main` 的 `lg:pl-[var(--app-global-nav-w)]` 承担。
- 移动端 chrome 让位单一来源：`--app-mobile-chrome-top`（`env(safe-area-inset-top)+4.5rem`）与 `--app-mobile-chrome-bottom`（`env(safe-area-inset-bottom)+5.5rem`），同样定义于 `app-layout.tsx` 根节点；`main` 的 pt/pb 与「应用壳」页面（chat、video 的 `100dvh - 两偏移` 固定高度根节点）共用此口径——移动端 `main` 只有 `min-h-screen` 无确定高度，`h-full` 百分比链在 chat/video 内会解析失效、壳体被内容撑爆（2026-09 实证：对话页无法滚动到消息底部、输入坞出屏；视频页预览区塌陷）。长文档页（home/history/voice 等）保持文档流滚动，不需要确定高度。
- 移动底部导航（mobile-bottom-nav）：`bg-white/[0.94] dark:bg-[#111218]/[0.94] backdrop-blur-xl`，激活色带渐变，安全区内边距。
- 斜杠透明度只能写刻度值（5 的倍数，如 `/90`、`/95`）或方括号任意值（如 `/[0.94]`）：裸写 `/94`、`/92` 这类非刻度值 Tailwind v3 不生成 CSS，样式静默丢失（本条由底栏 `bg-white/94` 的实际失效证实）。
- 移动顶栏：fixed + blur-xl。
- **对话页顶栏窄屏让位（2026-12-10）**：顶栏单行要装「会话列表按钮 44 + 模式分段控件 164 + 模型胶囊 + 间距 18」，模型名按 `max-w-[100px]` 封顶时胶囊最宽 148px，合计最宽 374px；而 360/375/390px 视口的实测可用宽度只有 306/321/336px。左段是 `flex-1 min-w-0`，被压到 13px 后会话按钮会溢出压住分段控件（实测重叠 12–44px）。**因此 `<420px` 模型胶囊只留图标**（`min-h-11 min-w-11` 保住 44×44 热区，`aria-label="打开模型选择"` 不变），`≥420px` 恢复完整模型名。420px 的推导：可用宽度 = 视口 − 54px（顶栏 inset 22 + `px-4` 32），在最宽胶囊 148px 下仍余 2px 不重叠；改动分段控件宽度或胶囊 `max-w` 时必须重算该断点。
- **对话页顶栏窄屏两行布局（2026-12-10 补记）**：仅靠「模型胶囊只留图标」仍不够——360px 下固定控件 379px（会话按钮 44 + 分段控件 164 + 模型胶囊 143 + 间距 30）已超出可用 306px，左段标题被压到 26px（读成「新..」）、420px 缩到 0px。**故 `<600px` 顶栏换行**：左段（会话按钮 + 标题）独占第一行、右段（分段控件 + 模型胶囊）独占第二行右对齐；标题独占一行后可获 252px（360px 实测），截断读数恢复正常。600px 的推导：单行可用宽度 = 视口 − 54px，固定控件 379px + 标题设计上限 160px = 539px → 视口 ≥593px，取 600px 留余量。**换行段必须同时归零 `grow` / 收掉 `shrink`**（`basis-full` + `grow-0` + `shrink-0`），否则 `flex-1` 简写的 `basis:0%` 与 `basis-full` 打架，两段会挤在同一行。
- **对话页顶栏产物态加宽断点（2026-12-10 补记）**：产物页签只在 `<lg`（1024px）显示，出现后右段最宽 = 页签 155 + 分段控件 164 + 模型胶囊 141 + 间距 16 = 476px，与左段标题抢空间会把标题压成 0px（实测 600px 宽 0、640px 宽 1）。**故有产物页签时换行断点放宽到 `<1024px`**（`hasArtifacts` 条件类），标题独占一行后可获 492px（600px 实测）；`≥1024px` 桌面形态单行可容纳，不换行。**产物态的标题宽度上限必须用 `min-[1024px]:max-w-[200px]`，不得用 `sm:max-w-[200px]`**：`sm:`（`min-width:640px`）与 `max-[1023px]` 在 640–1023px 区间同时命中，而 Tailwind v3 把命名 `sm:` 排在任意 `max-` 变体之后，会反压 `max-w-none` 把标题截回 200px（实测 768px 产物态标题宽 200px、两行布局下白占一行；改用 `min-[1024px]:` 后同一视口实测 652px、不截断）。无产物态仍用 `max-w-[160px] sm:max-w-[200px]`，`<600px` 换行段取消上限交由 `truncate` 兜底。
- **对话页空态 Hero 窄屏隐藏（2026-12-10 补记）**：`<640px` 下空态 Hero 面（`.chat-hero-surface`）整体 `hidden`。窄屏可用高度被「app 顶栏 83px + 顶栏 119px + 输入坞 193px」三段占去，360×640 视口留给滚动区的只有 265px，Hero 面（205px）会把首卡 CTA 整体推到折线以下（基线实测 CTA 可见 0px）。Hero 属说明性内容，窄屏隐藏后首屏直接是能力包卡（移动端细则「移动端首屏只保留当前任务最关键的输入、结果和操作，弱化说明性内容」）。`≥640px` 保持 Hero 完整显示、22px 标题不变。**验证须按「滚动区真实可视高度」而非视口高度判定**：输入坞在流内占位，视口口径会误报「可见」。
- **对话页顶栏内边距自适应（2026-12-10）**：消息滚动容器的顶部内边距由顶栏实测高度驱动（`headerHeight + 16px`），用**回调 ref + state** 测量、ResizeObserver 跟踪后续变化。**不得退回 `useRef` + 依赖 `[]` 的 effect**——组件首帧因 `isLoaded` 未就绪走加载态分支、顶栏不渲染，effect 会在 ref 为 null 时早退，ResizeObserver 永不挂载，`headerHeight` 恒为 0、内联内边距从未生效（回归测试见 `chat-workspace.header-padding.test.tsx`）。静态 `pt-[81px]` / `pt-[116px]` / `sm:pt-[124px]` 只作首帧兜底。

### 8.6 网格视图与列表视图

- **等高网格**：文本与混合类视图（全部 / 对话 / 语音）用原生 CSS Grid `grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-stretch`，卡片内容区统一 `line-clamp-3`，行高由最高卡片决定；**不使用 JS 绝对定位瀑布流**（绝对定位 + 尺寸观察的重排在批量删除时会触发剩余卡片跨列跳动）。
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
| 滚动条 | `styles/scrollbar.css`：custom-scrollbar / sidebar-scrollbar / hide-scrollbar；滚动容器必须引用其一 | ✅ 已有体系且全量覆盖（三类齐备于 scrollbar.css，滚动容器引用覆盖率 100%） |
| 数字 | 表格/计时强制 `tabular-nums` | ✅ 语音已覆盖 |
| 链接下划线 | 链接/文字按钮统一 `underline-offset: 4px` + 装饰色 40% 透明度 | ✅ 已全局统一（globals.css base 层兜底 `a`/`button`，组件可用工具类覆盖） |

---

## 10. 功能面设计简报

| 域 | 模式 | 一句话基调 | 标志装置 |
| --- | --- | --- | --- |
| 首页 home | Operate | 命令坞门户 | 问候语标题（`text-xl~lg:text-[28px]`，非渐变文字）+ `.home-command-dock` **中性液态玻璃**输入坞（`rounded-[24px]→lg:p-7`，基色 `#E6E6E6` + 55° 白 80% 玻璃 + 2px 白描边，无色场、无 `backdrop-filter`）+ 五张 variant 功能卡（mist-blue / quiet-green / soft-peach / dusk-violet / quiet-amber，`min-h-[224px]→lg:min-h-[276px]`，**液态玻璃 + 卡内色场**，圆角 40px，ADR-0087）；画布底色走 §2.3「工作台画布（Canvas）」单一 Token（`#F7F8FA` / 深 `#0B0C10`），卡片色场见 §2.4——**三档画布、`data-home-intensity` 切换器、`.home-ambient-bg` / `.home-ambient-layer--*` 整页氛围层、`.home-aurora-base` 极光底与 `home-aurora-drift` 漂移动画均已移除**，回归时勿再引用 |
| 知识库 knowledge | Operate | 森雾工作台 | 森雾双栏（浅色 `#F4F7F6` 底 / 深色 `#090C0E` 底，左右栏各自 G-2 玻璃面板）、`#2F7A59`→`#5CC495` 主行动色、就绪=柔绿点 / 失败=柔红胶囊 / 索引中=柔琥珀脉冲（去蓝降噪）、`flex-col` 单栏 → `lg` 断点转 `grid-cols-[268px_minmax(0,1fr)]` 双栏、无玻璃套玻璃（左右栏为兄弟面板） |
| 对话 chat | Operate | 通透工作台 | 28px 玻璃主壳、流式光标（蓝条 pulse）、快捷动作四色图标卡；空态 Hero 面为**中性液态玻璃**（`.chat-hero-surface`，无色场），快捷卡与能力包卡为**液态玻璃 + 卡内色场**（`.chat-gs-card`，圆角 40px，ADR-0087，对比视图复用同一材质） |
| 绘图 image | Operate | 画廊工具台 | indigo/blue ambient 底 + 双光斑 0.14（紫斑纵贯配置栏、蓝斑垫画布）、玻璃面统一 saturate(150%)、风格九宫格渐变卡、底部 sticky 生成栏 |
| 视频 video | Operate | 演播预览间 | 三色渐变播放钮、时间轴+缩略图序列、spring 侧栏 |
| 语音 voice | Operate | 录音棚 | 录音 ping 圆点+红色计时横幅、波形条、上传进度流光 |
| 历史 history | Operate | 档案馆 | 瀑布流卡、全屏黑玻璃预览层 |
| 简历 resume | Operate | 浅色工作台 | `#2F6BFF` 得分环、AI 抽屉、移动 tab 表单 |
| 我的工具 tools | Operate | 扩展配置台 | 页头无 eyebrow（标题自承担层级）、两块 G-3 玻璃配置卡纵向并列（Webhook 工具 / MCP 服务）、卡片计数徽标 + 44px 触控热区操作按钮、锚点分区直达（`#webhook` / `#mcp`） |

新功能面加入时，先在此表登记模式与基调，再动手。认证/账号/管理/调试类系统页（login / register / forgot-password / reset-password / profile / admin / feedback / debug-history）不入册，默认按 Operate 模式执行。

---

## 11. 设计禁忌

1. **玻璃套玻璃**：G-3 壳内不再开 blur；性能与视觉双输。
2. **深色表面落中性灰**：次要文字从表面色相调色（见 2.5）。
3. **emoji/Unicode 凑图标**：图标统一 lucide-react。
4. **生硬单层重阴影**（`rgba(0,0,0,0.5)` 级）：玻璃瞬间变塑料板。
5. **线性缓动与同款入场**：禁止 linear；禁止每个 section 复制同一个入场动画。
6. **eyebrow/kicker 标签、章节编号（01/02/03）**：标题自己承担层级。
7. **渐变文字扩散**：2 处白名单之外不新增（见 2.4）。
8. **长滚动容器开 `backdrop-blur`**；`<1024px` 非必要组件去 blur 换高遮罩实色。
9. **不稳定数据上盘**：不绘制未计算的数据（宁缺毋假）。

---

## 12. 交付一致性检查清单

UI 交付前逐项自检（对应章节）：

- [ ] 语义令牌引用，无硬编码灰色（2.1）
- [ ] 深浅两色主题都过一遍截图，深色表面次要文字非中性灰（2.3/2.5）
- [ ] 对比度：正文 ≥4.5:1，大标题 ≥3:1（2.5）
- [ ] 标题无 eyebrow，间距上宽下窄（3.2）
- [ ] 圆角/玻璃/阴影取档正确，无玻璃套玻璃（4）
- [ ] 8px 网格；移动端热区 ≥44、安全区适配（5）
- [ ] 动效：一个主叙事时刻；reduce-motion 下装饰动画全部静止且功能反馈保留（6）
- [ ] 图标 lucide，无 emoji 图标（7）
- [ ] 按钮/输入框状态五件套齐全（8.1/8.2）
- [ ] 焦点环可见；数字 tabular-nums；选区/光标若已全局实施则无需重复（9）
- [ ] 新增 keyframes 已注册入册（6.3）；新功能面已登记（10）
- [ ] 网格/列表视图与批量选择符合 8.6/8.7（等高网格无空档、显式管理态、可见项作用域、批量操作条层级 z-50）
