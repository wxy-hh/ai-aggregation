import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { REREVIEW_STATUS_PATTERN } from '../qa-spec-review.mjs';
import {
  CHALLENGE_FILE,
  QA_DIR,
  computeTreeDigest,
  fileExists,
  readScope,
  resolveFeature,
  scanHistoricalFindingIds,
} from './core.mjs';
import { assertRequiredAxesReady, evaluateReviewConvergence } from './seal.mjs';

/** 根据 review/ 下全部原文自动生成无漏项结构化 7 列三档分流表 */
export async function scaffoldReport(repo, argument, args) {
  const { feature } = await resolveFeature(repo, argument);
  let host = 'Claude Code';
  let overwrite = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--overwrite') {
      overwrite = true;
    } else if (arg === '--host') {
      const val = args[i + 1];
      if (!val || val.startsWith('--')) throw new Error('scaffold-report 的 --host 缺少值');
      host = val.trim();
      i += 1;
    } else {
      throw new Error(`scaffold-report 不支持的参数：${arg}`);
    }
  }
  const reportPath = path.join(feature, 'review-report.md');
  if (!overwrite && await fileExists(reportPath)) {
    throw new Error('review-report.md 已存在；如需覆盖请传 --overwrite');
  }
  if (await fileExists(path.join(feature, QA_DIR, CHALLENGE_FILE))) {
    await assertRequiredAxesReady(feature);
  }
  const historical = await scanHistoricalFindingIds(feature);

  const triageRows = [];
  for (const record of historical.records.values()) {
    const lastOcc = record.occurrences.at(-1);
    const statusMatch = lastOcc.round > record.firstRound
      ? lastOcc.line.match(REREVIEW_STATUS_PATTERN)
      : null;
    const status = statusMatch ? statusMatch[0] : '待修';
    const reviewRound = lastOcc.round > record.firstRound ? `r${lastOcc.round}` : '—';
    triageRows.push(`| ${record.id} | ${record.axis} | r${record.firstRound} | 本次修 | ${status} | ${reviewRound} | |`);
  }
  const lines = [
    `审查方式：宿主=${host}；Code/Verify 双轴独立审查`,
    '',
    '## 三档分流',
    '> 档位合法值：本次修、转专项、驳回',
    '> 状态合法值：待修、已修、未修、修错、改档成立、改档不成立（改档时必须写明理由；「本次修」标「已修」须在「证据与理由」填反引号证据路径或「静态：<理由>」）',
  ];
  if (triageRows.length) {
    lines.push(
      '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...triageRows,
    );
  } else {
    lines.push('无发现');
  }
  const hasCode = [...historical.records.keys()].some((id) => id.startsWith('C'));
  const hasVerify = [...historical.records.keys()].some((id) => id.startsWith('V'));
  if (hasCode && hasVerify) {
    lines.push(
      '',
      '## 双轴分歧对照',
      '> 两轴对同一问题结论或前提冲突时，用下表并列呈现两轴依据与待人工裁决问题；无分歧时写「无」',
      '无',
    );
  }
  lines.push('');
  await writeFile(reportPath, lines.join('\n'));
  console.log(`已生成分流骨架：review-report.md（共 ${triageRows.length} 条阻断发现）`);
  const convergence = await evaluateReviewConvergence(feature);
  if (convergence.converged) {
    console.log(`REVIEW_CONVERGED：${convergence.round} 必审轴均已封存且零未决阻断项；冻结代码直进阶段 7 交付验证（可选建议仅归档交付摘要）。`);
  }
}

export async function printDigest(repo, argument) {
  const { root, feature } = await resolveFeature(repo, argument);
  const scope = await readScope(feature);
  console.log(`tree: ${await computeTreeDigest(root, scope.scopes)}`);
}
