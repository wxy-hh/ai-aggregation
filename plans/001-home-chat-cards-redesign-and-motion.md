# 001 — /home 与 /chat 卡片尺寸统一、头部重构与动效优化

- **Status**: DONE
- **Commit**: 9c5fb97d
- **Severity**: HIGH
- **Category**: Visual Hierarchy / Performance / Easing & Duration / Cohesion / Feedback Loop
- **Estimated scope**: 4 files（`home-surface.css`、`home-content.tsx`、`globals.css`、`chat-workspace.tsx`、`chat-input.tsx` 共 5 处局部修改）

## Design Spec（新卡片尺寸与头部统一方案）

| 维度 | Standard 档（`/home` 五大模块卡 + `/chat` Hero） | Compact 档（`/chat` 能力包 3 列卡 & 2×2 快捷卡） |
| --- | --- | --- |
| 外圆角 | `28px`（与外层容器 `rounded-[28px]` 同源） | `24px`（严格小于外层 `28px`，保持嵌套同心） |
| 内边距 | `p-5 lg:p-6`（`20px / 24px`） | `p-[18px] sm:p-5`（`18px / 20px`） |
| 头部语法 | **左** `36×36px` `rounded-[12px]` 浅底色相方图标 + **右** 中性玻璃胶囊标签 | **左** `36×36px` `rounded-[12px]` 浅底色相方图标 + **右** 中性玻璃胶囊标签 |
| 底部 CTA 胶囊 | `height: 42px`、`width: auto`（`px-4`）、`border-radius: 9999px` | `height: 40px`、`width: auto`（`px-4`）、`border-radius: 9999px` |
| 底部圆形箭头 | `42px × 42px`（图标 `16px`） | `40px × 40px`（图标 `15px`） |
| 浅色外描边 | `135deg` 跟光向高光边框 + `0 0 0 1px rgba(15, 23, 42, 0.07)` | `135deg` 跟光向高光边框 + `0 0 0 1px rgba(15, 23, 42, 0.07)` |
| 底部色场 | 双层 `radial-gradient`（零 `filter: blur()`） | 双层 `radial-gradient`（零 `filter: blur()`） |
| 悬停与按压 | Hover `translateY(-2px)`（`200ms var(--ease-out)`）；Active `translateY(-1px) scale(0.985)`（`140ms`） | Hover `translateY(-2px)`（`200ms var(--ease-out)`）；Active `translateY(-1px) scale(0.985)`（`140ms`） |

## Problem

1. **CTA 尺度倒挂**（`apps/web/src/styles/home-surface.css:206-251`、`apps/web/src/app/globals.css:1158-1203`）：`200px × 64px` 胶囊 + `64px × 64px` 圆箭头在 `/chat` 3 列卡中占去近半高度，在 `/home` 宽卡中拉出大片空洞。
2. **圆角同心度破坏**（`home-surface.css:82`、`globals.css:1065, 1093`）：外层舞台 `rounded-[28px]` 内嵌 `40px` 圆角卡片，内圆角大于外圆角；`/chat` 卡片 `18px` 边距配 `12px` 图标在 `40px` 转角处显挤压。
3. **跨页头部语法与 Hero 描边割裂**（`home-content.tsx:286-298`、`globals.css:1066`）：`/home` 用「左标签 + 右强阴影渐变球」，`/chat` 用「左浅底方图标 + 右标签」；`/chat` Hero 仍用均匀 `2px solid #ffffff` 描边。
4. **性能隐患：`filter: blur(55px)` 参与 hover 缩放**（`home-surface.css:104-119`、`globals.css:1120-1134`）：实时大半径模糊（>20px）在 Safari/WebKit 易掉帧，且 `transform 320ms` 超过 UI 动效 `300ms` 上限。
5. **悬停/按压手感不一致**：
   - `/chat` 卡片箭头 `chat-workspace.tsx:1429, 1506` 声明了 `transition-transform` 但缺失 `group-hover:translate-x-0.5`；
   - 圆形箭头背景/图标色 `0ms` 瞬切，与 `200ms` 位移割裂；
   - 大卡片 `:active` 使用 `scale(0.97)` 且丢弃 `translateY`，按下瞬间垂直跳落 3px 且缩放偏软。
6. **点击 `/chat` 卡片缺少目标聚焦视觉脉冲**（`apps/web/src/components/chat/chat-input.tsx:408-420`）：虽已有 `el.focus()`，但用户视线在屏幕中部卡片，底部输入坞缺乏瞬时脉冲反馈。

## Repo conventions to follow

- 全局缓动曲线 token 定义在 `apps/web/src/app/globals.css:86`：`--ease-out: cubic-bezier(0.23, 1, 0.32, 1);`
- 悬停态一律使用 `@media (hover: hover) and (pointer: fine)` 门控（防止触屏设备误触发）。
- 仅在 `apps/web/src/styles/home-surface.css` 与 `apps/web/src/app/globals.css` 维护对应页面的液态玻璃卡片样式；暂不跨文件抽离新 CSS 类。

## Steps

### Step 1 — 更新 `apps/web/src/styles/home-surface.css`

1. **补齐五大色相的前景/浅底 token**（lines 40–60）：为五个 `.home-card-*` 类新增 `--accent-fg` 与 `--accent-bg`（及 `.dark` 档），与 `/chat` 保持同一套图标配色：
   ```css
   .home-card-mist-blue {
     --glow-primary: 94, 132, 251;
     --tint: #a7b8f1;
     --accent-fg: #4a72f5;
     --accent-bg: rgba(94, 132, 251, 0.12);
   }
   .home-card-quiet-green {
     --glow-primary: 52, 125, 91;
     --tint: #a7f1ce;
     --accent-fg: #2f7a59;
     --accent-bg: rgba(52, 125, 91, 0.12);
   }
   .home-card-soft-peach {
     --glow-primary: 216, 82, 137;
     --tint: #f1a7c6;
     --accent-fg: #c83e77;
     --accent-bg: rgba(216, 82, 137, 0.12);
   }
   .home-card-dusk-violet {
     --glow-primary: 115, 96, 238;
     --tint: #b2a7f1;
     --accent-fg: #6d5ce7;
     --accent-bg: rgba(115, 96, 238, 0.12);
   }
   .home-card-quiet-amber {
     --glow-primary: 204, 94, 40;
     --tint: #f1c1a7;
     --accent-fg: #cc5e28;
     --accent-bg: rgba(204, 94, 40, 0.12);
   }
   .dark .home-card-mist-blue { --accent-fg: #7d98ff; --accent-bg: rgba(125, 152, 255, 0.16); }
   .dark .home-card-quiet-green { --accent-fg: #6ee7b7; --accent-bg: rgba(52, 211, 153, 0.15); }
   .dark .home-card-soft-peach { --accent-fg: #f48bb6; --accent-bg: rgba(244, 139, 182, 0.16); }
   .dark .home-card-dusk-violet { --accent-fg: #b8a5ff; --accent-bg: rgba(139, 92, 246, 0.17); }
   .dark .home-card-quiet-amber { --accent-fg: #fbb582; --accent-bg: rgba(245, 158, 11, 0.16); }
   ```
2. **调整 `.home-gradient-card` 圆角、外轮廓与过渡时长**（lines 78–102）：
   - `border-radius: 40px;` → `border-radius: 28px;`
   - 浅色 `box-shadow` 首行从 `0 0 0 1px rgba(15, 23, 42, 0.04)` 提亮为 `0 0 0 1px rgba(15, 23, 42, 0.07)`
   - `transition: transform 220ms var(--ease-out);` → `transition: transform 200ms var(--ease-out);`
3. **用 `radial-gradient` 替换 `.home-gradient-card::before` 的 `filter: blur(55px)` 并收紧时长**（lines 104–126）：
   ```css
   .home-gradient-card::before {
     content: '';
     position: absolute;
     inset: 0;
     z-index: -1;
     pointer-events: none;
     background:
       radial-gradient(120% 90% at 88% 108%, var(--tint, #a7b8f1) 0%, rgba(var(--glow-primary, 94, 132, 251), 0.18) 46%, transparent 78%),
       radial-gradient(90% 70% at 15% 110%, rgba(var(--glow-primary, 94, 132, 251), 0.22) 0%, transparent 72%);
     opacity: 0.78;
     transform: scale(1);
     transition:
       opacity 200ms var(--ease-out),
       transform 200ms var(--ease-out);
   }
   .dark .home-gradient-card::before {
     background:
       radial-gradient(120% 90% at 88% 108%, rgba(var(--glow-primary, 94, 132, 251), 0.42) 0%, rgba(var(--glow-primary, 94, 132, 251), 0.14) 48%, transparent 78%),
       radial-gradient(90% 70% at 15% 110%, rgba(var(--glow-primary, 94, 132, 251), 0.24) 0%, transparent 72%);
     opacity: 0.72;
   }
   ```
4. **调整 Hover 与 Active 手感**（lines 143–168）：
   - `.home-gradient-card:hover`：`transform: translateY(-2px);`，浅色阴影首行同步保持 `0 0 0 1px rgba(15, 23, 42, 0.08)`。
   - `.home-gradient-card:active`：`transform: translateY(-1px) scale(0.985); transition-duration: 140ms;`
5. **新增统一头部图标类 `.home-card-icon`**（可替换不再使用的 `.home-card-orb-*` 规则，lines 170–194）：
   ```css
   .home-card-icon {
     background: var(--accent-bg, rgba(94, 132, 251, 0.12));
     color: var(--accent-fg, #4a72f5);
     border: 1px solid rgba(var(--glow-primary, 94, 132, 251), 0.14);
   }
   .dark .home-card-icon {
     border-color: rgba(255, 255, 255, 0.1);
   }
   ```
6. **收敛 `.home-card-cta` 与 `.home-card-arrow` 尺寸并补齐颜色过渡**（lines 206–259）：
   - `.home-card-cta`：删除 `width: 200px; height: 64px;`，改为 `width: auto; height: 42px; padding-inline: 16px;`
   - `.home-card-arrow`：`width: 42px; height: 42px;`，并增加：
     ```css
     transition:
       transform 200ms var(--ease-out),
       background-color 160ms ease,
       color 160ms ease;
     ```

### Step 2 — 更新 `apps/web/src/components/home/home-content.tsx`

1. **统一 `FeatureCard` 头部顺序为「左 36×36 浅底色相方图标 + 右中性胶囊标签」**（lines 285–300）：
   ```tsx
   <div className="mb-3 flex items-center justify-between gap-3 sm:mb-3.5">
     <span
       className="home-card-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] transition-transform duration-200 ease-out-expo [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-105"
       aria-hidden="true"
     >
       <Icon className="h-[18px] w-[18px]" />
     </span>
     <span className="home-card-pill inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold">
       {item.pill}
     </span>
   </div>
   ```
2. **微调底部 CTA 文字与箭头图标尺寸**（lines 313–323）：
   - `.home-card-cta` 内去掉多余 `px-5`（由 CSS `padding-inline: 16px` 控制），文字改为 `text-[13px] font-semibold whitespace-nowrap`。
   - `<ArrowRight className="h-4 w-4" />`（由 `h-5 w-5` 调为 `16px` 以匹配 `42px` 圆环）。

### Step 3 — 更新 `apps/web/src/app/globals.css`

1. **统一 `.chat-hero-surface` 圆角与跟光向高光描边**（lines 1061–1079）：
   - `border-radius: 40px;` → `border-radius: 28px;`
   - `border: 2px solid #ffffff;` → `border: 2px solid transparent;`
   - 浅色 `background` 改为双层 `padding-box` + `border-box`：
     ```css
     background:
       linear-gradient(55deg, rgba(255, 255, 255, 0.9) 0%, rgba(255, 255, 255, 0.78) 100%) padding-box,
       linear-gradient(135deg, rgba(255, 255, 255, 0.92) 0%, rgba(255, 255, 255, 0.22) 100%) border-box;
     box-shadow:
       0 0 0 1px rgba(15, 23, 42, 0.06),
       0 16px 34px rgba(15, 23, 42, 0.05);
     ```
   - `.dark .chat-hero-surface` 同步改用 `border-color: transparent;` 与 `padding-box` + `border-box` 双层渐变。
2. **调整 `.chat-gs-card` 圆角、外轮廓、色场与动效**（lines 1089–1265）：
   - `border-radius: 40px;` → `border-radius: 24px;`
   - 浅色 `box-shadow` 首行提亮为 `0 0 0 1px rgba(15, 23, 42, 0.07)`
   - `transition: transform 220ms var(--ease-out);` → `transition: transform 200ms var(--ease-out);`
   - `.chat-gs-card::before`：用双层 `radial-gradient` 替换 `filter: blur(55px)`（同 Step 1，变量名使用 `--glow` 与 `--tint`），并将过渡收紧为 `opacity 200ms var(--ease-out), transform 200ms var(--ease-out)`。
   - `.chat-gs-cta`：删除 `width: 200px; height: 64px; flex-shrink: 0;`，改为 `width: auto; height: 40px; padding-inline: 16px;`
   - `.chat-gs-arrow`：`width: 40px; height: 40px;`，增加 `transition: transform 200ms var(--ease-out), background-color 160ms ease, color 160ms ease;`
   - `.chat-gs-card:hover`：`transform: translateY(-2px);`
   - `.chat-gs-card:active`：`transform: translateY(-1px) scale(0.985); transition-duration: 140ms;`
3. **新增 `.chat-composer-box.is-draft-pulse` 视线引导光环**（紧接 `.dark .chat-composer-box:focus-within` 之后，line 1299 附近）：
   ```css
   .chat-composer-box.is-draft-pulse {
     border-color: rgba(74, 114, 245, 0.62);
     box-shadow:
       0 0 0 4px rgba(94, 132, 251, 0.2),
       0 16px 34px -14px rgba(74, 114, 245, 0.28),
       inset 0 1px 0 rgba(255, 255, 255, 0.96);
   }
   .dark .chat-composer-box.is-draft-pulse {
     border-color: rgba(125, 152, 255, 0.68);
     box-shadow:
       0 0 0 4px rgba(125, 152, 255, 0.24),
       0 18px 36px -14px rgba(0, 0, 0, 0.72),
       inset 0 1px 0 rgba(255, 255, 255, 0.1);
   }
   ```

### Step 4 — 更新 `apps/web/src/app/chat/chat-workspace.tsx`

1. **补齐 `/chat` 两处卡片的头部图标细节与箭头 hover 位移**（Agent 能力包卡 lines 1396–1443；常规快捷卡 lines 1485–1520）：
   - 卡片容器内边距微调为 `p-[18px] sm:p-5`。
   - 左侧图标容器改为 `h-9 w-9 rounded-[12px] border border-[rgba(var(--glow,94,132,251),0.14)] dark:border-white/10`，与 `/home` 完全一致。
   - 右侧 `.chat-gs-cta` 去掉 `px-5`（由 CSS `padding-inline: 16px` 控制），文字改为 `text-[12.5px] font-semibold whitespace-nowrap`。
   - `.chat-gs-arrow` 补齐 `[@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5`，内部 `<svg>` 尺寸改为 `width="15" height="15"`。

### Step 5 — 更新 `apps/web/src/components/chat/chat-input.tsx`

1. **为外部草稿注入补齐光标落尾 + `280ms` 光环脉冲**（lines 118、408–420、1230）：
   - 新增状态 `const [isDraftPulsing, setIsDraftPulsing] = useState(false);` 与 `pulseTimerRef`。
   - 在消费 `externalDraft` 的 `useEffect`（line 408）中：
     ```tsx
     if (el) {
       el.focus();
       const len = externalDraft.text.length;
       el.setSelectionRange(len, len);
     }
     setIsDraftPulsing(true);
     if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
     pulseTimerRef.current = setTimeout(() => setIsDraftPulsing(false), 280);
     ```
     并在组件卸载 `useEffect` 中清理 `pulseTimerRef`。
   - 在 line 1230 的 `.chat-composer-box` 上挂载 `isDraftPulsing && 'is-draft-pulse'`。

## Boundaries

- **Do NOT touch** 侧边栏 `.global-rail-island`、消息流 `MessageItem`、顶栏 `ModeSegmentedControl` 或任何非 `/home` / `/chat` 卡片的样式。
- **Do NOT** 添加 Agent 切换时的卡片错峰入场（Stagger）动画。
- **Do NOT** 跨文件抽象新的公共 CSS 类或引入新的 npm 依赖。
- **Do NOT** 改动卡片点击后的路由跳转或 `conversationOrchestrator` 业务逻辑。
- 若执行时发现行号或类名已漂移，请先停下核对再修改，勿自行发挥。

## Verification

- **Mechanical**：
  - `pnpm --filter @repo/web typecheck`（0 error）
  - `pnpm --filter @repo/web lint`（0 error）
- **Feel & Visual Check**（浅色 + 深色模式均需检查）：
  1. `/home` 与 `/chat` 并排对比：两页卡片头部均为「左 `36×36` 浅底色相方图标 + 右中性标签胶囊」，底部均为紧凑 `40–42px` 胶囊 + 圆形箭头，无大块空洞或臃肿感。
  2. 检查 `/chat` 嵌套圆角：外层舞台 `28px` > Hero `28px` > 能力包卡 `24px`，左上角无挤压感；Hero 与下方卡片描边光向一致。
  3. 在 Chrome DevTools Rendering 开启 Paint Flashing / Animations 放慢至 25%：悬停 `/home` 与 `/chat` 卡片时，无 `blur` 引起的整卡掉帧，色场与卡片 `200ms` 同步响应，圆形箭头变色与右移协调无瞬闪，按下卡片呈紧致的 `scale(0.985)` 无垂直跳落。
  4. 在 `/chat` 点击「深度调研」或「生成周报框架」：底部输入框自动获焦、光标位于模板末尾，且输入坞闪烁一次 `280ms` 雾蓝光环脉冲。
- **Done when**：typecheck 与 lint 全绿，且上述 4 项视觉与体感检查全部通过。
