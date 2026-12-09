# browser-probe 类审查发现可用日志绑定 PASS 作为修复证据

QA Schema 6 的 `qa ship` 三态核验中，`browser-probe` 类发现的修复核验不再强制要求 `finding.path` 在 git tree diff 中有有效代码变更；只要当前 `codeTreeOid` 下存在 exit 0、无 `failOpenBlocked` 标记的浏览器探针日志，且其中 `PASS` 行显式绑定该 `finding.id`，即判为 `VERIFIED`。

理由：浏览器探针脚本按项目约定位于 gitignore 的 `.scratch/<feature>/scripts/` 中，永远无法出现在 `git diffTreeOids` 的结果里。此前 `ship` 对所有 finding 一律先检查 `hasEffectiveDelta`，导致这类发现的修复无论多充分都恒报 `FAKE_FIX_COMMENT_ONLY`，形成结构性死锁。真实案例：深链探针可证伪性发现的修复同时包含生产代码（产物池校验）与探针脚本（反态断言），但因审查把 `path` 标注为探针脚本，ship 无法核验。

代价与残余风险（明确接受）：
- 放宽了一条真实不变量：`browser-probe` 类发现不再需要任何有效代码 delta。严格绑定条件（日志必须来自最终 `codeTreeOid`、exit 0、无 fail-open 拦截、PASS 行点名 finding.id）成为反假修复的唯一承载。
- 探针脚本本身可被改成打印绑定行而没有对应生产修复——这与「假修复」的风险接近。缓解：审查者应优先把发现指向生产文件，仅当缺陷本质在探针可证伪性时才指向探针脚本；绑定 PASS 必须来自最终代码树的真实探针运行，不得复用旧 OID 日志。
- 此改动作用于全部后续特性，不只是本次特性。已在 `tooling/scripts/qa/review-once.mjs` 与同步模板 `.claude/skills/setup-qa-workflow/templates/scripts/qa/review-once.mjs` 中同步实现，并由 `qa-vnext2-review-ship` 契约测试（14/14）验证未破坏既有反假修复行为。
