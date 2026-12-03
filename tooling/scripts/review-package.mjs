#!/usr/bin/env node

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  QA_DIR,
  RECEIPT_LINE_PATTERN,
  computeEvidenceTreeDigest,
  computeQaArtifactsDigest,
  computeTreeDigest,
  formatReceiptLine,
  inScope,
  isNonContractDoc,
  listFiles,
  readScope,
  resolveFeature,
  scanCompletedInitialAxes,
  scanHistoricalFindingIds,
  sha256,
  sha256FileOrNull,
  stripDeliverySection,
} from './review-package/core.mjs';
import { extractChangedFilesFromDiff } from './review-package/context-bundle.mjs';
import {
  addReviewScopes,
  collectReviewPackage,
  computeRequiredAxesForFeature,
  initReviewBase,
  inspectVerifyArtifactsChanged,
} from './review-package/snapshot.mjs';
import { parseRelocationEvidence, stripRelocationPrefix } from './review-package/delta-hunk.mjs';
import {
  assertRequiredAxesReady,
  checkReady,
  recordDispatch,
  recordResume,
  recordSealFailure,
  sealReview,
} from './review-package/seal.mjs';
import { printDigest, scaffoldReport } from './review-package/triage-scaffold.mjs';

export {
  QA_DIR,
  RECEIPT_LINE_PATTERN,
  assertRequiredAxesReady,
  computeEvidenceTreeDigest,
  computeQaArtifactsDigest,
  computeRequiredAxesForFeature,
  computeTreeDigest,
  extractChangedFilesFromDiff,
  formatReceiptLine,
  inScope,
  inspectVerifyArtifactsChanged,
  isNonContractDoc,
  listFiles,
  parseRelocationEvidence,
  readScope,
  resolveFeature,
  scanCompletedInitialAxes,
  scanHistoricalFindingIds,
  sha256,
  sha256FileOrNull,
  stripDeliverySection,
  stripRelocationPrefix,
};

/** 从 collect 参数中分离 --round、--skip-preflight、--allow-manual-round 与 --human-approval */
function splitCollectFlags(args) {
  const paths = [];
  let round;
  let skipPreflight = false;
  let allowManualRound = false;
  let humanApproval = '';
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--round') {
      const value = args[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error('collect 的 --round 缺少值');
      round = value;
      index += 1;
    } else if (args[index] === '--human-approval') {
      const value = args[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error('collect 的 --human-approval 缺少值');
      humanApproval = value;
      index += 1;
    } else if (args[index] === '--skip-preflight') {
      skipPreflight = true;
    } else if (args[index] === '--allow-manual-round') {
      allowManualRound = true;
    } else {
      paths.push(args[index]);
    }
  }
  return { round, skipPreflight, allowManualRound, humanApproval, paths };
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  const [command, feature, ...rest] = args;
  const usage = '用法: review-package <init|add|collect|digest|seal|scaffold-report|check-ready|record-dispatch|record-resume> <feature-dir> [--round r<n>] [--skip-preflight] [--allow-manual-round --human-approval "<授权摘要>"] [-- <path...>]';
  if (command === '--help' || command === 'help' || !command) {
    console.log(usage);
    return;
  }
  if (!feature || !['init', 'add', 'collect', 'digest', 'seal', 'scaffold-report', 'check-ready', 'record-dispatch', 'record-resume'].includes(command)) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }

  try {
    const repo = process.cwd();
    if (command === 'init') await initReviewBase(repo, feature, rest);
    else if (command === 'add') await addReviewScopes(repo, feature, rest);
    else if (command === 'collect') {
      const { round, skipPreflight, allowManualRound, humanApproval, paths } = splitCollectFlags(rest);
      await collectReviewPackage(repo, feature, paths, round, { skipPreflight, allowManualRound, humanApproval });
    } else if (command === 'seal') await sealReview(repo, feature, rest);
    else if (command === 'scaffold-report') await scaffoldReport(repo, feature, rest);
    else if (command === 'check-ready') await checkReady(repo, feature, rest);
    else if (command === 'record-dispatch') await recordDispatch(repo, feature, rest);
    else if (command === 'record-resume') await recordResume(repo, feature, rest);
    else await printDigest(repo, feature);
  } catch (error) {
    if (command === 'seal') await recordSealFailure(path.resolve(process.cwd(), feature), rest, error).catch(() => {});
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
