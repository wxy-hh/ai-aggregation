# UI & Animation Improvement Plans

| # | Title | Severity | Status | Dependencies |
| --- | --- | --- | --- | --- |
| [001](./001-home-chat-cards-redesign-and-motion.md) | `/home` 与 `/chat` 卡片尺寸统一、头部重构与动效优化 | HIGH | DONE | None |
| [002](./002-profile-redesign-and-motion.md) | `/profile` 个人中心布局重构（管理员 & 普通用户）与动效优化 | HIGH | DONE | None |

## Recommended Execution Order

1. `001-home-chat-cards-redesign-and-motion.md` — 一次性落地两页卡片的尺寸收敛、同心圆角、头部统一、色场去 `blur(55px)`、悬停/按压手感校准与 `/chat` 模板载入视线闭环。
2. `002-profile-redesign-and-motion.md` — 一次性修复个人中心管理员/普通用户布局与语义问题（孤岛留白、圆环方向反转、使用记录挤压折行）、剥离静态卡假悬停并补齐展开/状态/字段高亮等动效闭环。
