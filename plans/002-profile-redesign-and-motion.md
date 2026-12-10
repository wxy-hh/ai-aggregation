# 002 — /profile 个人中心布局重构（管理员 & 普通用户）与动效优化

- **Status**: DONE
- **Commit**: 673b7a1a
- **Severity**: HIGH
- **Category**: Visual Hierarchy / Layout Cohesion / Performance / Easing & Duration / Physicality / Interruptibility / Accessibility / Missed Opportunities
- **Estimated scope**: 5 files（`surface-styles.ts`、`profile-shell.tsx`、`profile-tools-entry-card.tsx`、`conversation-memory-card.tsx`、`switch.tsx`）

## Problem

1. **管理员底部网格孤岛留白**（`apps/web/src/app/profile/_components/profile-shell.tsx:1148-1231`）：下方 `md:grid-cols-2` 网格在普通用户下渲染 4 张卡（2×2 对称），管理员隐藏「危险区域」后只剩 3 张卡，「安全退出」孤立在第二行左侧，右侧留出大片空白。
2. **普通用户圆环图形语义反转 + 环内拥挤**（`profile-shell.tsx:266-331`）：`ResourceRing` 弧长按 `consumed / total`（已消耗比例）绘制，但环中心 `38px` 主数字展示「剩余额度」——用户消耗越少环越空、消耗越多环越满，与主数字方向相反；且 `208px` 环内塞入 4 行文字，长数字时贴边局促。
3. **管理员顶栏与圆环信息重复 + 色相割裂**（`profile-shell.tsx:1058, 286-315`）：顶栏胶囊写「文本/语音额度：无限额度」（蓝色 `#2563EB`），右侧 208px 圆环又用紫色（`#A78BFA`→`#7C3AED`）画静态永满圆环重复写「无限额度 · 管理员 · 无配额限制」。
4. **基本信息字段网格第二行右侧留白**（`profile-shell.tsx:1007-1135`）：`所属时区` 强制 `span: true`（`sm:col-span-2`）独占第三行，当其上方字段数为奇数（如「用户 ID」「用户名」「注册时间」共 3 项）时，第二行右列完全空置。
5. **「全部使用记录」行内严重挤压截断**（`profile-shell.tsx:1303-1330`）：单行内横排 `40×40` 图标 + 标题/副标题 + 长数字（如 `2,300,472 Tokens`）+「展开明细」按钮，导致左侧标题截断为 `智能对话...`、副标题被挤成两行（`按 Token 统 / 计`）。
6. **静态卡片假悬停抬升 + `transition-all` + 样式重复**（`apps/web/src/lib/constants/surface-styles.ts:20-25`、`apps/web/src/app/profile/_components/conversation-memory-card.tsx:29`）：
   - `SOLID_CARD` 含 `transition-all duration-200 hover:-translate-y-0.5` 且无 `@media (hover: hover)` 门控，被错误地用于 4 张**不可点击**的容器卡（邮箱绑定、会话记忆、安全退出、危险区域）。
   - `conversation-memory-card.tsx` 本地复制了一份 `SOLID_CARD` / `DIALOG_SHELL` / `DIALOG_OVERLAY` 常量，未复用 `surface-styles.ts`。
   - `GLASS_CARD` 在静态大卡上使用 `duration-300` 悬停阴影抬升且无 hover 门控。
7. **动效超预算 / 缺反馈 / 缺触屏与减弱动效适配**：
   - `HoverGlow`（`profile-shell.tsx:177-186`）对 `blur-3xl`（64px 实时模糊）做 `duration-500` 动画（超过 300ms UI 上限），且无 `@media (hover: hover)` 门控。
   - `ResourceRing`（`profile-shell.tsx:303`）使用 `duration-700 ease-out`（内置弱曲线，偏慢），缺少 `motion-reduce:transition-none`。
   - `AvatarEditor`（`profile-shell.tsx:460-472`）使用 `<div role="button">` 且仅有未门控的 `hover:scale-[1.03]`，缺少 `:active` 按压反馈（`active:scale-[0.97]`）。
   - `EmailBindingDialog` 移动端抽屉（`profile-shell.tsx:582-596`）未使用 `--ease-drawer`，且关闭态缺少 `slide-out-to-bottom-4`。
   - `ProfileToolsEntryCard` 右箭头（`profile-tools-entry-card.tsx:38`）缺少 `duration-200 ease-out-expo` 与 hover 门控；`Switch` 滑块（`apps/web/src/components/ui/switch.tsx:22`）未采用 `duration-fast ease-out-expo`。
8. **缺失的平滑状态过渡（Missed Opportunities）**：
   - 「全部使用记录」展开/收起明细目前纯瞬切，导致右侧整栏高度跳变；
   - 「会话记忆检索」状态标签切换无过渡；
   - 「编辑资料 / 邮箱绑定」保存后对应字段静默刷新，缺少瞬时落位高亮反馈。

## Repo conventions to follow

- 全局动效 token 定义在 `apps/web/src/app/globals.css:86-94`（Tailwind 映射 `ease-out-expo`、`duration-fast`）：
  - `--ease-out: cubic-bezier(0.23, 1, 0.32, 1);`
  - `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);`
  - `--duration-fast: 160ms; --duration-normal: 220ms;`
- 悬停态一律使用 `[@media(hover:hover)_and_(pointer:fine)]` 门控。
- `Button` 组件（`apps/web/src/components/ui/button.tsx:7`）已内置 `active:scale-[0.97]` 与 `duration-fast ease-out-expo`，直接复用。
- 单元测试约束：`apps/web/src/app/profile/_components/profile-tools-entry-card.test.tsx` 断言 `ProfileToolsEntryCard` 为 `<Link href="/tools">` 且 `aria-label="前往我的工具工作台"`、纯静态无计数、文案保持不变。

## Steps

### Step 1 — 整理 `apps/web/src/lib/constants/surface-styles.ts`

1. **`GLASS_CARD`**（line 20）：移除静态大卡的悬停阴影抬升与 `duration-300` 过渡（避免静态容器卡制造假交互与不必要重绘）：
   ```ts
   export const GLASS_CARD =
     'relative overflow-hidden rounded-[24px] border border-white/60 bg-gradient-to-b from-white/60 via-white/20 to-transparent shadow-[inset_0_1px_0_0_rgba(255,255,255,0.7),0_12px_20px_-8px_rgba(15,23,42,0.08),0_4px_10px_-2px_rgba(15,23,42,0.04)] backdrop-blur-2xl backdrop-saturate-150 dark:border-white/10 dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.78),rgba(15,23,42,0.62))] dark:shadow-[0_18px_44px_-18px_rgba(0,0,0,0.4)]';
   ```
2. **拆分 `SOLID_CARD`（静态）与 `INTERACTIVE_SOLID_CARD`（整卡可点）**（line 24）：
   ```ts
   /** 次级操作卡（静态容器）：实体高对比（Z-2），无假悬停位移，用于邮箱绑定、会话记忆、安全退出、危险区域 */
   export const SOLID_CARD =
     'relative overflow-hidden rounded-[24px] border border-slate-900/[0.06] bg-white shadow-[0_4px_12px_-2px_rgba(15,23,42,0.04),0_2px_6px_-1px_rgba(15,23,42,0.03)] dark:border-white/10 dark:bg-white/[0.04] dark:shadow-none';

   /** 可点击次级入口卡（整卡跳转链接）：门控悬停微抬升 + 按压缩放 */
   export const INTERACTIVE_SOLID_CARD =
     'group relative overflow-hidden rounded-[24px] border border-slate-900/[0.06] bg-white shadow-[0_4px_12px_-2px_rgba(15,23,42,0.04),0_2px_6px_-1px_rgba(15,23,42,0.03)] transition-[transform,box-shadow,border-color] duration-200 ease-out-expo [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[0_12px_20px_-8px_rgba(15,23,42,0.08),0_4px_10px_-2px_rgba(15,23,42,0.04)] active:scale-[0.99] motion-reduce:transition-none dark:border-white/10 dark:bg-white/[0.04] dark:shadow-none [@media(hover:hover)_and_(pointer:fine)]:dark:hover:border-white/15';
   ```

### Step 2 — 更新 `apps/web/src/app/profile/_components/profile-tools-entry-card.tsx`

1. 将导入的 `SOLID_CARD` 替换为 `INTERACTIVE_SOLID_CARD`。
2. 标题字号从 `text-xl font-bold` 调为 `text-lg font-semibold`（与次级卡片层级对齐，不盖过「基本信息」「资源消耗」一级大卡），保留完全一致的文案、`href="/tools"` 和 `aria-label="前往我的工具工作台"`。
3. 右侧 `<ChevronRight>` 补齐门控与曲线：
   ```tsx
   <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-200 ease-out-expo [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5 motion-reduce:transition-none" />
   ```

### Step 3 — 更新 `apps/web/src/app/profile/_components/conversation-memory-card.tsx`

1. 删除本地重复定义的 `SOLID_CARD` 与 `DIALOG_OVERLAY`，改为从 `@/lib/constants/surface-styles` 导入 `SOLID_CARD`、`DIALOG_OVERLAY`。
2. 状态胶囊容器补齐轻量过渡（`transition-opacity duration-fast ease-out-expo`），给状态标签加上 `key={isEnabled ? 'enabled' : 'disabled'}` 与 `animate-in fade-in-0 duration-150 motion-reduce:animate-none`，消除硬切感。

### Step 4 — 更新 `apps/web/src/components/ui/switch.tsx`

1. 为 `SwitchPrimitive.Thumb`（line 22）补齐统一缓动与时长：
   ```tsx
   className={cn(
     'pointer-events-none block h-5 w-5 rounded-full bg-background shadow-lg ring-0 transition-transform duration-fast ease-out-expo data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0 motion-reduce:transition-none'
   )}
   ```

### Step 5 — 重构 `apps/web/src/app/profile/_components/profile-shell.tsx`

1. **移除静态大卡的 `HoverGlow`**（lines 177-186 及所有 `<HoverGlow />` 调用点）：删除 `blur-3xl` + `duration-500` 的实时大模糊悬停层，保持静态容器卡干净克制。
2. **修复 `ResourceRing`（管理员与普通用户差异化与语义修正）**（lines 266-331）：
   - **普通用户**：
     - 弧长改按**剩余比例**计算：`const remainPercent = total > 0 ? Math.max(0, Math.min(100, (remaining / total) * 100)) : 0;`，`const offset = circumference * (1 - remainPercent / 100);`。
     - 低额度预警：当 `total > 0 && remainPercent < 20` 时，渐变色切换为琥珀预警（`#F59E0B` → `#EA580C`），常规为蓝（`#3B82F6` → `#2563EB`）。
     - 进度条过渡改为 `transition-[stroke-dashoffset] duration-500 ease-out-expo motion-reduce:transition-none`。
     - 环内仅保留「剩余额度」标签 + `36px` 主数字；将「已结算」与「总额度」移至圆环下方做成紧凑双列信息条（`mt-4 grid grid-cols-2 gap-2 rounded-2xl bg-slate-900/[0.03] px-3 py-2.5 dark:bg-white/[0.04]`），彻底释放环内空间。
   - **管理员**：
     - 不再绘制 208px 的紫色静态永满圆环；改为紧凑的管理员状态头部卡（`rounded-2xl border border-blue-500/15 bg-blue-500/[0.05] px-4 py-4 dark:border-blue-400/15 dark:bg-blue-400/[0.08]`），统一使用主蓝色相，展示「管理员 · 无限额度」徽章 + 核心指标「累计 Token 消耗」（大字 `tabular-nums`），避免与顶栏重复并提升右侧首屏信息密度。
3. **精简顶栏状态胶囊**（lines 1054-1064）：
   - 管理员显示「身份权限：**管理员 · 无限额度**」，普通用户维持「文本/语音额度：**{remaining}**」，消除「文本/语音额度 无限额度」的冗余措辞。
4. **修复「基本信息」两列网格第二行右侧留白**（lines 1004-1014, 1126-1138）：
   - 将 `timezone` 展示文案精简为 `GMT+8 北京时间`（去掉 `span: true`），不再强行把时区踢到第三行；仅在总字段数为奇数时由最后一项自动 `sm:col-span-2` 补齐整行。
   - 为 `ProfileStatField` 增加 `highlighted?: boolean` 属性：当通过「编辑资料」或「绑定邮箱」保存成功时，对变更的字段名（`昵称`/`用户名`/`邮箱`）触发一次 `320ms` 淡蓝高亮脉冲（`bg-blue-500/[0.08] ring-1 ring-blue-500/20`），提供清晰的落位确认。
5. **修复管理员底部网格「安全退出」孤岛空位**（lines 1196-1231）：
   - 管理员模式下（`isAdminUser`），「安全退出」卡片挂载 `md:col-span-2`，内部布局自动切换为横向一排（`md:flex-row md:items-center md:justify-between`），与上方「我的工具」形成对称视觉节奏；普通用户保持原有 2×2 卡片形态。
6. **修复「全部使用记录」行内挤压与明细展开动效**（lines 1303-1399）：
   - 每条记录头部重构为清晰的上下两行结构，并使整条头部为 `<button type="button">`（支持键盘与点击整行展开）：
     - 第一行：左侧 `36×36` 图标 + 功能名称（`text-sm font-semibold` 不被截断）+ 右侧数值（`tabular-nums text-sm font-semibold`）；
     - 第二行（左对齐与标题齐平）：左侧统计方式（`text-xs whitespace-nowrap`）+ 右侧「展开明细 / 收起」文字与旋转 `ChevronDown` 图标（`transition-transform duration-200 ease-out-expo`，展开态 `rotate-180`）。
   - 明细面板使用 CSS Grid 可打断折叠动画包裹：
     ```tsx
     <div
       className={cn(
         'grid transition-[grid-template-rows,opacity] duration-200 ease-out-expo motion-reduce:transition-none',
         isExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
       )}
     >
       <div className="overflow-hidden">{/* 明细内容 */}</div>
     </div>
     ```
7. **升级 `AvatarEditor` 按钮语义与按压手感**（lines 460-472）：
   - `<div role="button">` 改为原生 `<button type="button" aria-label="更换头像">`。
   - 悬停与按压类改为：`transition-transform duration-fast ease-out-expo [@media(hover:hover)_and_(pointer:fine)]:hover:scale-[1.03] active:scale-[0.97] motion-reduce:transition-none`。
8. **校准 `EmailBindingDialog` 移动端抽屉曲线与退场**（lines 582-596）：
   - 将 `duration-300` 调整为入场 `data-[state=open]:duration-[260ms]`、退场 `data-[state=closed]:duration-200`，使用 `ease-[var(--ease-drawer)]`，并补齐 `data-[state=closed]:slide-out-to-bottom-4`。

## Boundaries

- **Do NOT touch** `/home`、`/chat` 样式文件，或 `/tools` 页面内部业务逻辑。
- **Do NOT** 改动任何 API 请求路径、权限判断（`user?.role === 'admin'`）或隐私确认弹窗的业务流程。
- **Do NOT** 破坏 `profile-tools-entry-card.test.tsx` 的所有既有测试断言。
- **Do NOT** 引入新 npm 依赖，也**不要执行 `git commit`**。
- 若行号有微小漂移，先核对上下文再精准替换。

## Verification

- **Mechanical**：
  - `pnpm --filter @repo/web typecheck`（0 error）
  - `pnpm --filter @repo/web lint`（0 error）
  - `pnpm --filter @repo/web test -- profile-tools-entry-card`（全绿，若项目配置了 vitest 脚本）
- **Feel & Visual Check**（浅色 + 深色模式，管理员 + 普通用户均需核对）：
  1. **管理员视图**：顶部右侧胶囊精简无重复；左下角「安全退出」横跨两列无孤岛留白；右侧顶部展示紧凑蓝色管理员状态块 + 累计消耗，无 208px 静态紫圈。
  2. **普通用户视图**：圆环弧长与「剩余额度」同向（剩余越多环越满，剩余 < 20% 变琥珀预警），已结算/总额移至环下双列不拥挤；下方 4 张次级卡呈 2×2 对称网格。
  3. **基本信息 & 使用记录**：基本信息无第二行右侧空洞；「全部使用记录」中 `2,300,472 Tokens` 等长数字不再把标题压成 `智能对话...` 或把副标题挤成两行；点击展开/收起明细在 25% 慢放（DevTools Animations）下平滑展开、快速连点可顺滑打断。
  4. **悬停与按压**：鼠标划过「基本信息」「邮箱绑定」「安全退出」等静态卡无假上浮；划过「我的工具」整卡微抬升 + 箭头右移且点击有 `0.99` 按压感；点击头像有 `0.97` 按压回弹；编辑资料或绑定邮箱保存后对应字段闪烁一次 `320ms` 淡蓝高亮。
  5. **减弱动效**：在 DevTools Rendering 开启 `prefers-reduced-motion: reduce`，所有位移/展开动画瞬间收敛，但透明度与交互反馈仍清晰可用。
- **Done when**：typecheck、lint、单测全绿，且上述 5 项视觉与体感检查通过。
