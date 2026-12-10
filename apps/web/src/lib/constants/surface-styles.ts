/**
 * 页面材质与浮层共享样式常量
 *
 * 抽出的原因：个人中心与「我的工具」工作台要用同一套容器材质与弹窗遮罩，
 * 常量留在个人中心组件里会迫使新页面跨路由 import 个人中心组件，
 * 把个人中心主体拉进新页面首屏分包。
 *
 * 材质分级对齐 DESIGN.md：
 * - 玻璃质感只保留在容器层，内层元素一律不用 backdrop-blur，避免「玻璃套玻璃」发糊。
 * - 阴影即 Z 轴高度：主卡 Z-3、次级操作卡 Z-2、页头扁平无阴影。
 */

/**
 * 主容器卡：玻璃质感（G-3），用于基本信息卡、资源消耗卡、工具与 MCP 板块卡
 *
 * 取值对齐 DESIGN.md §4.1 的 G-3 档：`from-white/60 via-white/20 to-transparent` +
 * `backdrop-blur-2xl` + `backdrop-saturate-150`（玻璃公式 = blur + saturate(150%)，
 * 只 blur 不 saturate 会把底色压成白板），并带顶部 1px 捕光线。
 * 页面底色需另配环境光斑，保证玻璃面后方「有色可磨」（同 §4.1「折射内容统一」）。
 */
export const GLASS_CARD =
  'relative overflow-hidden rounded-[24px] border border-slate-900/[0.08] bg-white/95 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.9),0_10px_24px_-12px_rgba(15,23,42,0.08),0_2px_6px_-1px_rgba(15,23,42,0.04)] backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/80 dark:shadow-[0_18px_44px_-18px_rgba(0,0,0,0.4)]';

/** 次级操作卡（静态容器）：实体高对比（Z-2），无假悬停位移，用于邮箱绑定、会话记忆、安全退出、危险区域 */
export const SOLID_CARD =
  'relative overflow-hidden rounded-[24px] border border-slate-900/[0.06] bg-white shadow-[0_4px_12px_-2px_rgba(15,23,42,0.04),0_2px_6px_-1px_rgba(15,23,42,0.03)] dark:border-white/10 dark:bg-white/[0.04] dark:shadow-none';

/** 可点击次级入口卡（整卡跳转链接）：门控悬停微抬升 + 按压缩放 */
export const INTERACTIVE_SOLID_CARD =
  'group relative overflow-hidden rounded-[24px] border border-slate-900/[0.06] bg-white shadow-[0_4px_12px_-2px_rgba(15,23,42,0.04),0_2px_6px_-1px_rgba(15,23,42,0.03)] transition-[transform,box-shadow,border-color] duration-200 ease-out-expo [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[0_12px_20px_-8px_rgba(15,23,42,0.08),0_4px_10px_-2px_rgba(15,23,42,0.04)] active:scale-[0.99] motion-reduce:transition-none dark:border-white/10 dark:bg-white/[0.04] dark:shadow-none [@media(hover:hover)_and_(pointer:fine)]:dark:hover:border-white/15';

/** 描边操作按钮：次级操作的统一形态（高 44px，满足移动端触控热区） */
export const OUTLINE_BUTTON =
  'h-11 w-full rounded-xl border-slate-200/90 bg-white text-sm font-semibold text-[#475569] shadow-sm transition-colors hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-100 dark:hover:bg-white/10';

/** 发丝分隔线 */
export const HAIRLINE = 'border-slate-900/[0.06] dark:border-white/[0.08]';

/** 弹窗遮罩：统一压暗与背景模糊 */
export const DIALOG_OVERLAY = 'bg-slate-950/45 backdrop-blur-md dark:bg-slate-950/65';
