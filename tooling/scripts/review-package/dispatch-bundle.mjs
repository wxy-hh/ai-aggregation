import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  BRIEF_MAX_BYTES,
  CODE_PACKET_FILE,
  QA_DIR,
  REVIEW_DIR,
  VERIFY_MACHINE_FACTS_FILE,
  fileExists,
} from './core.mjs';

export const DISPATCH_DIR = path.posix.join(QA_DIR, 'review-dispatch');
export const SKELETON_CODE_FILE = path.posix.join(QA_DIR, 'skeleton-code.md');
export const SKELETON_VERIFY_FILE = path.posix.join(QA_DIR, 'skeleton-verify.md');

/** 从 spec.md 提取唯一事实源状态以及仓库内真实存在的引用 ADR 与术语表 */
export async function collectSpecContextRefs(root, feature) {
  const specText = await readFile(path.join(feature, 'spec.md'), 'utf8').catch(() => null);
  if (specText === null) return { hasSpec: false, hasGlossary: false, adrPaths: [] };
  const adrCandidates = new Set();
  for (const match of specText.matchAll(/docs\/adr\/[^\s`'")\]】}）>,，;；]+?\.md/g)) {
    adrCandidates.add(path.posix.normalize(match[0].replaceAll('\\', '/')));
  }
  const adrPaths = [];
  if (root) {
    for (const rel of [...adrCandidates].sort()) {
      if (await fileExists(path.join(root, rel))) {
        adrPaths.push(rel);
        if (adrPaths.length >= 8) break;
      }
    }
  }
  const hasGlossary = root ? await fileExists(path.join(root, 'GLOSSARY.md')) : false;
  return { hasSpec: true, hasGlossary, adrPaths };
}

function formatSpecContractSuffix(specRefs) {
  if (!specRefs) return '';
  const items = [];
  if (specRefs.hasGlossary) items.push('术语 `GLOSSARY.md`');
  if (specRefs.adrPaths?.length) {
    items.push(`引用 ADR：${specRefs.adrPaths.map((p) => `\`${p}\``).join('、')}`);
  }
  return items.length ? `（另附 ${items.join('；')}）` : '';
}

/** 构造控制在 3KB 内的结构化审查简报，指向权威产物而非内联冗余正文 */
export function buildReviewBrief({ round, treeDigest, manifest, deltaDiffRel, reservedIds, specRefs = null }) {
  const lines = [
    '# 本轮审查简报（review-brief）',
    '',
    `- 轮次：${round} | tree：${treeDigest.slice(0, 12)} | 快照：\`${manifest.snapshotDir}\``,
    `- 变更规模：${manifest.changedFiles.length} 个文件（Rename 折叠 ${manifest.renames?.length ?? 0} 个），范围外 ${manifest.outOfScope.length} 个`,
  ];
  if (specRefs?.hasSpec) {
    lines.push(`- 规格入口（唯一事实源快照）：\`${manifest.snapshotDir}/feature/spec.md\`${formatSpecContractSuffix(specRefs)}`);
  }
  const hasPendingInitial = Array.isArray(manifest.initialReviewAxes) && manifest.initialReviewAxes.length > 0 && round !== 'r1';
  lines.push(
    deltaDiffRel
      ? (hasPendingInitial
          ? `- Diff 入口：优先看 \`${deltaDiffRel}\`（相邻快照增量，-U8）；未首审轴（${manifest.initialReviewAxes.join('、')}）按全量基线 \`${QA_DIR}/review-package.diff\` 审查`
          : `- Diff 入口：\`${deltaDiffRel}\`（相邻快照增量，-U8；增量聚焦：禁回扫全量基线 diff）`)
      : `- Diff 入口：\`${QA_DIR}/review-package.diff\`（首轮基线，-U8）`,
  );
  if (Array.isArray(manifest.initialReviewAxes) && manifest.initialReviewAxes.length && round !== 'r1') {
    lines.push(`- 全量首审轴（initialReviewAxes）：${manifest.initialReviewAxes.join('、')}（此前未完成有效首审，按全量基线审查）`);
  }
  if (Array.isArray(manifest.requiredAxes) && manifest.requiredAxes.length) {
    const skipped = ['code', 'verify'].filter((axis) => !manifest.requiredAxes.includes(axis));
    lines.push(skipped.length
      ? `- 本轮必审轴（requiredAxes）：${manifest.requiredAxes.join('、')}（${skipped.join('、')} 自动沿用上轮已封存结果）`
      : `- 本轮必审轴（requiredAxes）：${manifest.requiredAxes.join('、')}`);
  }
  if (manifest.contextBundle) {
    const bundleParts = [
      `断言切片 \`${manifest.contextBundle.assertionSlices}\``,
      `符号引用索引 \`${manifest.contextBundle.symbolIndex}\``,
      manifest.contextBundle.verifyMachineFacts ? `Verify 预核验账本 \`${manifest.contextBundle.verifyMachineFacts}\`` : null,
      manifest.contextBundle.codePacket ? `Code 单文件审查包 \`${manifest.contextBundle.codePacket}\`` : null,
    ].filter(Boolean);
    lines.push(`- 预组装数据包：${bundleParts.join(' | ')}`);
  }
  if (manifest.specReviewChecklist) {
    lines.push(`- Spec 清单：\`${manifest.specReviewChecklist.path}\`${manifest.specReviewChecklist.skeleton ? `（骨架 \`${manifest.specReviewChecklist.skeleton}\`）` : ''}`);
  }
  if (reservedIds.length) {
    const shown = reservedIds.slice(0, 30).join('、');
    const suffix = reservedIds.length > 30 ? ` 等共 ${reservedIds.length} 条` : '';
    lines.push(`- 历史已占用编号：${shown}${suffix}`);
  }
  lines.push('');
  let text = lines.join('\n');
  while (Buffer.byteLength(text, 'utf8') > BRIEF_MAX_BYTES && lines.length > 4) {
    lines.splice(lines.length - 2, 1);
    text = lines.join('\n');
  }
  return text;
}

function buildAxisSkeleton({ axis, round, nextId, pendingIds, checklist }) {
  const isCode = axis === 'code';
  const title = isCode ? `# Code 轴审查报告(${round})` : `# Verify 轴审查报告(${round})`;
  const categoryEnum = isCode
    ? 'Spec缺失 | 行为缺陷/竞态 | 安全/权限 | 明显冗余/死代码 | 规范/ADR红线'
    : '假绿/不可证伪 | 证据失真/跳过 | 缺失覆盖';
  const lines = [
    title,
    '',
    '<!-- 无发现时写「无发现」；有阻断问题时用二级标题起号如下，禁止跨轮占用历史编号 -->',
    `<!-- ## [${nextId}] 问题一句话摘要`,
    `- 阻断类别：${categoryEnum}`,
    `- 定位：\`<relative/path.ext>:<line>\`（仓库文件写仓库相对路径如 \`src/app.ts:12\`，特性目录文件写相对特性目录的路径如 \`scripts/tc01.mjs:12\`，不写快照路径；Spec/覆盖缺失类可写 \`<relative/path.ext>（缺失/新建）\`，禁裸行号）`,
    isCode
      ? '- 不变量（行为缺陷/竞态类填写，死代码/文案漏项可略）：被打破的状态不变式或边界条件'
      : '- 反证方式（假绿/不可证伪类填写，缺失覆盖可略）：最小复现步骤或缺失断言描述',
    '- 证据：基于快照只读副本的实测/静态定位依据',
    '-->',
    '',
  ];
  if (pendingIds.length) {
    lines.push('## 复审结论（逐条回应待复核编号）');
    for (const id of pendingIds) {
      lines.push(`- [${id}] 已修 | 未修 | 修错 | 改档成立 | 改档不成立（简述最新复核依据）`);
    }
    lines.push('');
  }
  if (!isCode && checklist) {
    const rowMap = new Map((checklist.rows ?? []).map((row) => [row.id, row]));
    const units = Array.isArray(checklist.reviewUnits) && checklist.reviewUnits.length ? checklist.reviewUnits : null;
    const requiredUnits = units
      ? units.filter((u) => u.verificationStatus === 'required')
      : (checklist.rows ?? [])
          .filter((r) => r.required !== false)
          .map((r) => ({ rowIds: [r.id], sourceCandidates: r.sourceCandidates ?? [], anchor: r.anchor ?? null }));
    const optionalRows = units
      ? (checklist.rows ?? []).filter((r) => new Set(units.filter((u) => u.verificationStatus === 'sampled').flatMap((u) => u.rowIds ?? [])).has(r.id))
      : (checklist.rows ?? []).filter((r) => r.required === false);

    lines.push(
      '## 对账覆盖',
      '> 仅填清单内 TCxx-n 行（严禁混入汇总文字或规格标题行）；源码位置保留完整仓库相对路径（勿省略目录前缀）。',
      '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
      '| --- | --- | --- | --- |',
    );
    for (const unit of requiredUnits) {
      const groups = [
        { changed: true, rowIds: (unit.rowIds ?? []).filter((id) => rowMap.get(id)?.changed) },
        { changed: false, rowIds: (unit.rowIds ?? []).filter((id) => !rowMap.get(id)?.changed) },
      ].filter((group) => group.rowIds.length > 0);
      for (const group of groups) {
        const unitRows = group.rowIds.map((id) => rowMap.get(id)).filter(Boolean);
        const candidates = unit.sourceCandidates?.length
          ? unit.sourceCandidates
          : [...new Set(unitRows.flatMap((row) => row.sourceCandidates ?? []))];
        const sourceHint = unit.anchor
          ? `\`${unit.anchor}\` 一句话反证`
          : candidates.length ? `\`${candidates[0]}:<line>\` 断言谓词摘要` : '`path/to/test:<line>` 断言谓词摘要';
        const changeHint = group.changed ? '变更成立 | 变更不成立' : '不适用';
        lines.push(`| ${group.rowIds.join('、')} | 已核实 | ${sourceHint} | ${changeHint} |`);
      }
    }
    lines.push('');

    if (optionalRows.length) {
      const sampleFiles = [...new Set(optionalRows.flatMap((row) => row.sourceCandidates ?? []))];
      lines.push(
        '## 抽检范围',
        `- 抽检 ${optionalRows.length} 条常规通过项（${optionalRows.map((row) => row.id).join('、')}）：${sampleFiles.map((file) => `\`${file}\``).join('、') || '按执行记录抽检'} — 无异常`,
        '',
      );
    }

    const screenshotEntries = Object.entries(checklist.screenshots ?? {});
    if (screenshotEntries.length) {
      lines.push(
        '## 截图机器元数据参考（纯文本模型只读此表与 assertion-slices.md，禁读 PNG）',
        '| 截图路径 | 尺寸 | 空白判定 | 亮度方差 | SHA-256（前12位） |',
        '| --- | --- | --- | --- | --- |',
      );
      for (const [imgRel, meta] of screenshotEntries) {
        const dims = meta?.width && meta?.height ? `${meta.width}×${meta.height}` : (meta?.format ?? '未知');
        const blankText = meta?.blank ? '空白（FAIL）' : '非空白';
        const varText = typeof meta?.variance === 'number' ? String(Number(meta.variance.toFixed(2))) : '未知';
        const hashText = meta?.sha256 ? `\`${meta.sha256.slice(0, 12)}\`` : '未知';
        lines.push(`| \`${imgRel}\` | ${dims} | ${blankText} | ${varText} | ${hashText} |`);
      }
      lines.push('');
    }
  }
  lines.push('## 可选建议（不阻断）', '- 无（纯代码品味或非阻断优化建议放此处，不分配 C/V 编号）', '');
  return lines.join('\n');
}

/** 从已有或基础派发文本提取内置规范段落与 seal 速查卡，供单文件审查包复用 */
export function extractDispatchMeta(dispatchText) {
  const text = String(dispatchText ?? '');
  return {
    binding: text.match(/^QA_REVIEW_BINDING:\s*(.+)$/m)?.[1]?.trim() ?? '',
    nonce: text.match(/^QA_REVIEW_NONCE:\s*(.+)$/m)?.[1]?.trim() ?? '',
    sealBlock: text.match(/## seal 封存速查卡[\s\S]*$/)?.[0]?.trim() ?? '',
    rulesSection: text.match(/## 判定准则与红线（必遵）[\s\S]*?(?=\n## )/)?.[0]?.trim() ?? '',
    numberingSection: text.match(/## 编号约束、收敛规则与待复核任务[\s\S]*?(?=\n## )/)?.[0]?.trim() ?? '',
    relocationSection: text.match(/## ⚠️ 锚点移位重点核对[\s\S]*?(?=\n## )/)?.[0]?.trim() ?? '',
  };
}

function buildAxisDispatchDoc({
  axis,
  featureRel,
  round,
  nonce,
  treeDigest,
  snapshotDirRel,
  deltaDiffRel,
  required,
  isInitialReview = false,
  pendingIds,
  nextId,
  reservedIds,
  skeletonRel,
  specChecklistRel,
  specRefs = null,
  relocations = [],
  codePacketRel = CODE_PACKET_FILE,
  verifyFactsRel = VERIFY_MACHINE_FACTS_FILE,
  codeClosureSummaryLines = [],
}) {
  const isCode = axis === 'code';
  const rawRel = `${REVIEW_DIR}/${round}-${axis}.md`;
  const pendingFlag = pendingIds.length ? ` --pending-ids "${pendingIds.join(',')}"` : '';
  const snapshotRepoRel = `${featureRel}/${snapshotDirRel}/repo/`;
  const snapshotFeatureRel = `${featureRel}/${snapshotDirRel}/feature/`;
  const sealBaseCmd = `node tooling/scripts/review-package.mjs seal ${featureRel} --axis ${axis} --round ${round} --nonce ${nonce} --host <当前宿主名称> --reviewer-kind subagent --file ${rawRel}${pendingFlag}`;
  const diffEntry = isInitialReview
    ? `${featureRel}/${QA_DIR}/review-package.diff（-U8 全量首审基线）`
    : deltaDiffRel
      ? `${featureRel}/${deltaDiffRel}（增量聚焦，-U8；禁止回扫全量基线 diff）`
      : `${featureRel}/${QA_DIR}/review-package.diff（-U8）`;

  const lines = [
    `# ${isCode ? `Code 轴独立审查派发包（${round} · V1_Balanced 去重闭合单文件包）` : `Verify 轴独立审查派发包（${round}）`}`,
    '',
    `QA_REVIEW_BINDING: ${featureRel}|${round}|${axis}`,
    `QA_REVIEW_NONCE: ${nonce}`,
    '',
    `- **特性目录**：\`${featureRel}\` | **轮次**：\`${round}\` | **Nonce**：\`${nonce}\` | **Tree**：\`${treeDigest.slice(0, 12)}\``,
    `- **必审状态**：${required ? (isInitialReview && round !== 'r1' ? '本轮必审（首次完整独立审查）' : '本轮必审（required）') : '本轮可沿用（仅按需参考）'}`,
    `- **快照只读锁定**：代码一律读取 \`${snapshotRepoRel}\`，QA 产物一律读取 \`${snapshotFeatureRel}\`；严禁读取 live 工作区猜测状态。`,
    '',
    '## 判定准则与红线（必遵）',
    '- **内置判定准则表**：部分修复一律写「未修」；修复引入新问题另起新号；不在「修错/已修」间自我辩论；每条复审判定 1–2 句直给证据。',
    `- **严禁行为**：非工作流改造任务严禁翻阅 \`tooling/scripts/\` 源码；严禁外网检索（WebSearch/WebFetch）或调用文档 MCP（context7 等）；${isCode ? '严禁读取二进制 PNG 图片；' : '纯文本模型严禁读取二进制 PNG 大图（直接依据 assertion-slices.md 与清单机器 PNG 元数据核验并声明）；'}严禁读取同轮另一轴 \`review/\` 原文；严禁改动源码/测试或执行 Git 写操作。`,
    round !== 'r1' && !isInitialReview
      ? '- **宿主无关规则指引（r2+ 增量）**：若当前宿主未自动注入项目规则，仅按改动领域按需核对对应 `.claude/rules/`（不重复通读宿主已注入规范，不重读 `DESIGN.md`/ADR 全文，仅核对 r1 原文与 Spec 引用的具体条款）。'
      : '- **宿主无关规则指引**：若当前宿主未自动注入项目规则，仅按改动领域按需读取对应 `.claude/rules/`（UI 类改动核对根目录 `DESIGN.md`），勿重复通读宿主已自动注入的全局规范。',
    '',
  ];

  if (isCode) {
    const specRefPart = specRefs?.hasSpec
      ? `规格 \`${snapshotFeatureRel}spec.md\`${formatSpecContractSuffix(specRefs)} | `
      : '';
    lines.push(
      '## 唯一权威入口（一步直达 · V1_Balanced）',
      `1. **直接完整读取本轴单文件自包含审查包**：\`${featureRel}/${codePacketRel}\``,
      '   - 该包已按去重控体积策略闭合组装简报、`spec.md`、Code-only Diff（含新增文件全文）、核心改动源码、大文件结构大纲与变动窗口、1 跳被调依赖定义、去测试化的 1 跳 Caller 微切片及输出骨架。',
      '   - **严格收敛作用域、防循环核验与守卫全字段审计**：① 严禁重读已内联源码或 Diff 已全展示的新增文件，亦无需手动跑 `diff` / `shasum` 重验快照；② 对 Spec 声明的 Out-of-Scope 条目与未改动层，除非当前 Diff 直接修改其调用契约，否则不做全链路深挖，确需核对跨层背景前提时**每条最多合并并查 1 次、严禁反复追查**；③ 核查每个守卫与早期 `return` 分支时，须逐一核对条件本身与返回对象全部属性取值；④ 跑 `seal` 前确保处于仓库根目录。',
      `   - 只读快照参考索引：${specRefPart}Diff \`${diffEntry}\` | 骨架 \`${featureRel}/${skeletonRel}\``,
      ...(codeClosureSummaryLines.length ? codeClosureSummaryLines : []),
      `2. 核完全部 US 与不变量后立即将完整审查原文写入 \`${featureRel}/${rawRel}\`，并按下方速查卡先 \`--dry-run\` 预检再正式 \`seal\`。`,
      '',
    );
  } else {
    lines.push(
      '## 推荐读序（从活跃证据摘要与轻量数据包起步）',
      `0. **Verify 活跃证据摘要与单元分层（必先读取）：日志存在性、exitCode、树哈希与测试计数均由脚本解析得出，可直接采信**：\`${featureRel}/${verifyFactsRel}\``,
      '   - **禁止**遍历 `evidence/` 目录或手工统计已屏蔽的中间日志；把精力集中在 `required` 单元断言谓词的可证伪性与假绿反证上。',
      '   - **断言谓词行号不在本摘要内**：账本只给源码规模与单元分层，断言定位以 `_qa/review-context/assertion-slices.md` 为准，且须由你自行核对谓词真实性（静态预定位仅作辅助，不构成已校验事实）。',
      '   - **`sampled` 单元**：在 `## 抽检范围` 写明抽检文件名与结果；其中与本次变更逻辑紧密耦合的核心文件，仍须做关键断言真实性抽查（不要机械全量重核，也不要整体跳过）。`## 对账覆盖` 只接受清单内 `TCxx-n` 行，不要写入 `sampled` 条目或任何汇总文字行。',
      `1. 审查简报：\`${featureRel}/${QA_DIR}/review-brief.md\``,
    );
    let stepNo = 2;
    if (specRefs?.hasSpec) {
      lines.push(`${stepNo}. 规格与契约入口（对照 US 与冻结断言）：\`${snapshotFeatureRel}spec.md\`${formatSpecContractSuffix(specRefs)}`);
      stepNo += 1;
    }
    lines.push(
      `${stepNo}. 变更 Diff：\`${diffEntry}\``,
      `${stepNo + 1}. 断言切片与截图元数据：\`${featureRel}/${QA_DIR}/review-context/assertion-slices.md\`${specChecklistRel ? ` 与 \`${featureRel}/${specChecklistRel}\`` : ''}`,
      `${stepNo + 2}. 输出骨架（先读结构要求再写 \`${featureRel}/${rawRel}\`）：\`${featureRel}/${skeletonRel}\``,
      '',
    );
  }

  lines.push(
    '## 编号约束、收敛规则与待复核任务',
    `- 新发现起号起点：\`${nextId}\`（历史占用编号禁止复用：${reservedIds.length ? reservedIds.slice(0, 25).join('、') : '无'}）`,
    '- 阻断发现必含「阻断类别」合法枚举与「定位」精确锚点；非阻断意见一律放入文末「## 可选建议（不阻断）」且严禁编号。',
    isInitialReview
      ? (round !== 'r1'
          ? `- **首审全量模式（${round}）**：本轴此前尚未完成有效首审，虽当前轮次为 \`${round}\`，仍须按完整基线 diff 全量审查并核对 Spec 全部 US，不受 \`r2+\` 增量收敛限制。`
          : '- **范围专注**：专注当前增量变更与 Spec 要求边界。')
      : [
          '- **r2+ 收敛规则**：只允许对上轮待复核项与本轮 delta 直接引入的新回归/安全漏洞/假绿断言起新号，或对上轮漏检的真实阻断缺陷起新号并标明「来源：r1 漏检」（统一进 WAITING_HUMAN 由人裁决）；严禁将 r1 可选建议或非阻断品味建议升格编号。',
          '- **增量聚焦约束（V5）**：仅围绕 `_qa/review-package-delta.diff` 与本轮待复核编号（`pendingIds`）做精准增量审查，禁止回扫未变动的全量基线 diff；仅当审 delta 时自然撞见真实阻断缺陷，才允许起新号并标明 `来源：r1 漏检`。',
        ].join('\n'),
    isCode
      ? '- **正交边界**：Code 轴专注生产实现与需求完备性，不审查测试谓词与验收日志。'
      : '- **正交边界**：Verify 轴不对生产实现或 Spec 文案单独开业务编号，只针对测试断言为何未能证伪缺陷或断言为何假绿报 `V<n>`。\n- **阶段 6/7 交付验证边界（ADR-0054）**：最终交付命令统一收敛到阶段 7 执行；阶段 6 首审时 `qa-plan.md` 的 `## 交付验证` 处于「待执行」属合法设计，不得据此报阻断 `[V<n>]`。',
    pendingIds.length
      ? `- 本轮必复核编号（须逐条写 \`[编号] 已修/未修/修错/改档成立/改档不成立\`）：${pendingIds.join('、')}`
      : '- 本轮无待复核历史编号。',
    '',
  );
  if (relocations.length) {
    lines.push('## ⚠️ 锚点移位重点核对（严禁跳过）');
    for (const item of relocations) {
      lines.push(`- **[${item.id}]** 原位 \`${item.oldAnchor}\` → 移位 \`${item.newAnchor}\`（原因：${item.reason}）；请复审员重点核对原位是否已真正解决，而非仅做表层搬迁。`);
    }
    lines.push('');
  }
  lines.push(
    '## seal 封存速查卡（10 行内）',
    '```bash',
    '# 1) 先把完整审查结果写入（严禁输出到对话气泡代替落盘）：',
    `#    ${featureRel}/${rawRel}`,
    '# 2) 先跑静态预检（--dry-run 不落凭据不计失败次数，有错直接改原文重跑）：',
    `${sealBaseCmd} --dry-run`,
    '# 3) 预检通过后正式封存（必须保留返回的 QA_REVIEW_RECEIPT 行回传主代理）：',
    sealBaseCmd,
    '```',
    '',
  );
  return lines.join('\n');
}

function buildAxisResumeDoc({ axis, featureRel, round, nonce, pendingIds }) {
  const rawRel = `${REVIEW_DIR}/${round}-${axis}.md`;
  const pendingFlag = pendingIds.length ? ` --pending-ids "${pendingIds.join(',')}"` : '';
  const sealCmd = `node tooling/scripts/review-package.mjs seal ${featureRel} --axis ${axis} --round ${round} --nonce ${nonce} --host <当前宿主名称> --reviewer-kind subagent --file ${rawRel}${pendingFlag}`;
  return [
    `# ${axis === 'code' ? 'Code' : 'Verify'} 轴受控单次续传模板（${round}）`,
    '',
    `上一轮会话尚未完成 \`${featureRel}/${rawRel}\` 的落盘与 \`seal\` 封存。请基于你当前会话上下文直接收尾（**单次续传上限，禁止修改任何源码或重新探索仓库**）：`,
    '',
    `1. 检查并将完整审查正文写入 \`${featureRel}/${rawRel}\`（勿漏必填字段与 \`## 对账覆盖\`）。`,
    '2. 先运行格式预检：',
    '```bash',
    `${sealCmd} --dry-run`,
    '```',
    '3. 修复任何格式提示后运行正式封存并返回 `QA_REVIEW_RECEIPT:` 行：',
    '```bash',
    sealCmd,
    '```',
    '',
  ].join('\n');
}

/** 构建 Code 轴基础文本所需的派发元信息与骨架，供先生成单文件审查包 */
export function buildCodeDispatchPreview({
  featureRel,
  round,
  nonce,
  treeDigest,
  snapshotDirRel,
  deltaDiffRel,
  required,
  isInitialReview = false,
  pendingIds,
  nextId,
  reservedIds,
  specRefs = null,
  relocations = [],
}) {
  const previewDispatch = buildAxisDispatchDoc({
    axis: 'code',
    featureRel,
    round,
    nonce,
    treeDigest,
    snapshotDirRel,
    deltaDiffRel,
    required,
    isInitialReview,
    pendingIds,
    nextId,
    reservedIds,
    skeletonRel: SKELETON_CODE_FILE,
    specChecklistRel: null,
    specRefs,
    relocations: relocations.filter((item) => !item.axis || item.axis === 'code'),
  });
  const codeSkeletonText = buildAxisSkeleton({
    axis: 'code',
    round,
    nextId,
    pendingIds,
    checklist: null,
  });
  return { dispatchMeta: extractDispatchMeta(previewDispatch), codeSkeletonText };
}

/** 确定性生成 _qa/skeleton-{code,verify}.md 与 _qa/review-dispatch/r<n>-{code,verify}{,-resume}.md */
export async function buildDispatchBundle({
  root = null,
  feature,
  featureRel,
  round,
  nonce,
  treeDigest,
  snapshotDirRel,
  deltaDiffRel,
  requiredAxes,
  initialReviewAxes = null,
  pendingCodeIds,
  pendingVerifyIds,
  nextIds,
  reservedIds,
  checklist,
  specRefs = null,
  relocations = [],
  codePacketRel = CODE_PACKET_FILE,
  verifyFactsRel = VERIFY_MACHINE_FACTS_FILE,
  codeClosureSummaryLines = [],
}) {
  await mkdir(path.join(feature, DISPATCH_DIR), { recursive: true });
  const requiredSet = new Set(requiredAxes);
  const initialSet = new Set(initialReviewAxes ?? (round === 'r1' ? ['code', 'verify'] : []));
  const resolvedSpecRefs = specRefs ?? await collectSpecContextRefs(root, feature);

  const codeSkeletonText = buildAxisSkeleton({
    axis: 'code',
    round,
    nextId: nextIds.C,
    pendingIds: pendingCodeIds,
    checklist: null,
  });
  const verifySkeletonText = buildAxisSkeleton({
    axis: 'verify',
    round,
    nextId: nextIds.V,
    pendingIds: pendingVerifyIds,
    checklist,
  });

  const codeDispatchRel = path.posix.join(DISPATCH_DIR, `${round}-code.md`);
  const verifyDispatchRel = path.posix.join(DISPATCH_DIR, `${round}-verify.md`);
  const codeResumeRel = path.posix.join(DISPATCH_DIR, `${round}-code-resume.md`);
  const verifyResumeRel = path.posix.join(DISPATCH_DIR, `${round}-verify-resume.md`);

  const codeDispatchText = buildAxisDispatchDoc({
    axis: 'code',
    featureRel,
    round,
    nonce,
    treeDigest,
    snapshotDirRel,
    deltaDiffRel,
    required: requiredSet.has('code'),
    isInitialReview: initialSet.has('code'),
    pendingIds: pendingCodeIds,
    nextId: nextIds.C,
    reservedIds,
    skeletonRel: SKELETON_CODE_FILE,
    specChecklistRel: null,
    specRefs: resolvedSpecRefs,
    relocations: relocations.filter((item) => !item.axis || item.axis === 'code'),
    codePacketRel,
    verifyFactsRel,
    codeClosureSummaryLines,
  });
  const verifyDispatchText = buildAxisDispatchDoc({
    axis: 'verify',
    featureRel,
    round,
    nonce,
    treeDigest,
    snapshotDirRel,
    deltaDiffRel,
    required: requiredSet.has('verify'),
    isInitialReview: initialSet.has('verify'),
    pendingIds: pendingVerifyIds,
    nextId: nextIds.V,
    reservedIds,
    skeletonRel: SKELETON_VERIFY_FILE,
    specChecklistRel: checklist ? `${QA_DIR}/spec-review-checklist.json` : null,
    specRefs: resolvedSpecRefs,
    relocations: relocations.filter((item) => !item.axis || item.axis === 'verify'),
    codePacketRel,
    verifyFactsRel,
  });
  const codeResumeText = buildAxisResumeDoc({
    axis: 'code',
    featureRel,
    round,
    nonce,
    pendingIds: pendingCodeIds,
  });
  const verifyResumeText = buildAxisResumeDoc({
    axis: 'verify',
    featureRel,
    round,
    nonce,
    pendingIds: pendingVerifyIds,
  });

  await Promise.all([
    writeFile(path.join(feature, SKELETON_CODE_FILE), codeSkeletonText),
    writeFile(path.join(feature, SKELETON_VERIFY_FILE), verifySkeletonText),
    writeFile(path.join(feature, codeDispatchRel), codeDispatchText),
    writeFile(path.join(feature, verifyDispatchRel), verifyDispatchText),
    writeFile(path.join(feature, codeResumeRel), codeResumeText),
    writeFile(path.join(feature, verifyResumeRel), verifyResumeText),
  ]);

  return {
    dispatchDir: DISPATCH_DIR,
    codeDispatch: codeDispatchRel,
    verifyDispatch: verifyDispatchRel,
    codeResume: codeResumeRel,
    verifyResume: verifyResumeRel,
    codeSkeleton: SKELETON_CODE_FILE,
    verifySkeleton: SKELETON_VERIFY_FILE,
    files: [
      SKELETON_CODE_FILE,
      SKELETON_VERIFY_FILE,
      codeDispatchRel,
      verifyDispatchRel,
      codeResumeRel,
      verifyResumeRel,
    ],
  };
}
