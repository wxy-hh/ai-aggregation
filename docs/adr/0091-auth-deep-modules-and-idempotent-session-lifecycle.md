# 0091. 认证全链路深模块收口与幂等会话生命周期

* **状态**：已接受
* **日期**：2026-12-15
* **关联**：补充并局部修订 [ADR-0007](./0007-auth-hardening.md)，取代 [ADR-0008](./0008-oauth-popup-postmessage-flow.md)，延续 [ADR-0018](./0018-decommission-anonymous-auth.md)；跨标签页同步与认证门禁由 [ADR-0109](./0109-local-work-data-ownership-and-session-identity.md) 及[优化方案第 05 项](../plans/2026-12-31-auth-chat-knowledge-optimization.md)补充

## 背景

在执行认证全链路架构评审时发现：双令牌架构在多层增量补丁下演化出身份真相源分裂（`localStorage` 伪快照 + 内存令牌 + Cookie）、每次刷新无家族吊销机制却强行轮换引发并发抹除新 Cookie 竞态、客户端引导期盲发 401、业务组件直接订阅 `accessToken` 导致 15 分钟闪刷、9 个业务页漏护、服务端鉴权每请求重复查 `users` 表 2–3 次，以及 OAuth 双端协议脱节。

## 决策

1. **移除 `localStorage` 认证持久化，确立内存唯一前端真相**：延续 ADR-0007「内存 `accessToken` + `httpOnly refresh_token` Cookie」，物理删除 `zustand/persist` 的 `ai-app-auth` 持久化快照。`login` / `register` 原子置 `status = 'ready'`；`/api/auth/refresh` 一步返回 `{ user, accessToken }`，硬刷新从 2 RTT 降为 1 RTT；客户端请求层在引导期先等就绪，严格区分「确定失效（401/403）」与「瞬态故障（超时/断网/5xx）」，瞬态故障绝不清 Cookie 或强踢登出；跨标签页通过 `BroadcastChannel` 同步登出与身份更新。
2. **刷新令牌改为「幂等刷新 + 滑动续期」**：`refresh_token` 已受 `httpOnly + Secure + SameSite=Lax` 与数据库 SHA-256 摘要保护；刷新时不再删除旧令牌或更换明文值，剩余有效期不足 15 天时滑动延长同一条记录与 Cookie 过期时间，彻底消灭并发刷新竞态、Web Locks 依赖与 `P2025` 补偿逻辑；仅在登录、注册、显式登出、密码重置与账号停用时签发或吊销。
3. **工作台门禁统一收口进 `AppLayout`，默认落地页收敛至 `/chat`**：所有工作台页面由 `AppLayout` 统一承载 **AuthGate（认证门禁）**，移除业务页重复包裹的 `<AuthGuard>` 双层加载壳并补齐漏护页面；无显式 `?redirect=` 来源意图时全站默认落地 `/chat`；全站共用同一安全 Origin 推导（尊重 `x-forwarded-proto` 与 `host`，本地 HTTP 不强拼 `https://`）。
4. **服务端鉴权合并为单次查库深模块，对外保留稳定导出路径**：`requireAuth`、`getCurrentUser`、`requireAdmin`、`withAuth` 内部收敛至单次查库深模块（DB 实时核验 `status` 与 `role`，消除管理员提权 15 分钟延迟），保留既有 4 个导入路径以控制爆炸半径；5 处会话签发收口为单一深模块并彻底清除 ADR-0018 废弃的 `auth_kind` Cookie。
5. **第三方 OAuth 全端统一标准 HTTP 302 整页重定向（取代 ADR-0008）**：QQ 与微信收敛为同一 OAuth 编排深模块下的两个轻量适配器，按渠道隔离 State Cookie 并透传安全 `redirect`，放弃弹窗授权与 `postMessage`。
6. **风控原子化与邮箱唯一约束**：验证码发码维持「日配额前置防探测 + 保留清晰 `EMAIL_EXISTS` 提示」，验证码消费、日配额与登录锁定改为 Redis Lua 原子脚本，同时补充 `User.email @unique` 与 `RefreshToken.expiresAt` 索引，并将非认证限流移出 `lib/auth/`。

## 备选方案及否决理由

- **迁移至全 httpOnly Cookie 会话（推翻 ADR-0007）**：虽可取消内存 `accessToken`，但需重构全站写接口 CSRF 防护、50+ API 鉴权契约与 `worker-rtasr` 握手协议，改造成本与回归风险显著高于深模块收口。
- **保留每次刷新轮换并补齐 30 秒宽限期 + 家族吊销**：需额外引入 `familyId` / `revokedAt` 字段迁移与并发家族状态机，在同源 `httpOnly` 前提下收益远低于幂等滑动续期。
- **物理合并 4 个服务端鉴权导出并全仓改写 80+ 业务路由**：仅清理导入路径的净收益不抵触及全仓业务路由与测试的爆炸半径。
- **邮箱发码一律返回模糊成功文案**：虽能消除存在性侧信道，但对真实误输已注册邮箱的用户体验伤害过大，前置日配额 + 限流已有效封堵批量探测。
