#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  addScope,
  computeCodeTreeOid,
  computeQaTreeOid,
  computeReviewTreeOid,
  diffTreeOids,
  initScope,
  readScope,
  resolveFeature,
} from './git-snapshot.mjs';
import {
  decideTriage,
  freezeQaPlan,
  parseSpecDeliveryCommands,
  renderQaPlanMd,
  scaffoldTriage,
  validateQaPlan,
} from './qa-state.mjs';
import {
  checkReady,
  checkReviewGate,
  collectRound,
  recordDispatch,
  recordResume,
  sealRoundAxis,
} from './review-engine.mjs';
import { runAstLint } from './ts-ast-lint.mjs';
import { runCommandWithEvidence } from './verify-dag.mjs';

function printHelp() {
  console.log([
    '用法：node tooling/scripts/qa-vnext/cli.mjs <command> ...',
    '',
    '快照与基线命令：',
    '  init <featureDir> -- <scope...>   初始化 Schema 5 开工基线（40 字节 baseTreeOid）',
    '  add  <featureDir> -- <scope...>   以 baseCommit 为前值扩大范围并重建 baseTreeOid',
    '  tree <featureDir>                 输出当前 codeTreeOid 与 qaTreeOid（JSON）',
    '  diff <featureDir>                 输出相对 baseTreeOid 的原生 git diff-tree -M -U8 补丁',
    '',
    'JSON 事实源与单向渲染命令：',
    '  plan freeze <featureDir>          冻结 qa-plan.json 断言并渲染只读 qa-plan.md',
    '  plan verify <featureDir>          校验 qa-plan.json 与 spec.md 交付命令并渲染 qa-plan.md',
    '  review seal <featureDir> --axis <code|verify> --round <rN> --nonce <uuid> --host <host> --file <rel>',
    '  triage scaffold <featureDir> [--host <host>] [--mode <mode>]',
    '  triage decide <featureDir> <id> [--tier ...] [--status ...] [--reason ...] [--evidence <log>]',
    '  lint <featureDir> [--strict] [--json]   运行 TS AST 静态预检（认证绕过/伪断言/弱断言/孤立导出）',
    '  run <featureDir> <label> [--no-cache] -- <cmd...>  内容寻址执行并落盘 v5 日志',
    '  collect <featureDir> [--round rN] [--allow-manual-round --human-approval "..."]',
    '  dispatch <featureDir> <code|verify>     记录派发并拦截非必审轴',
    '  resume <featureDir> <code|verify>       受控单次续传（硬上限 1 次）',
    '  check-ready <featureDir>                双轴终态屏障检查与 REVIEW_CONVERGED 判定',
    '  gate <featureDir>                       阶段 7 最终交付门禁校验',
  ].join('\n'));
}

function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        if (flags[key] !== undefined) {
          flags[key] = Array.isArray(flags[key]) ? [...flags[key], next] : [flags[key], next];
        } else {
          flags[key] = next;
        }
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

async function resolveStateFeatureDir(cwd, featureArg) {
  try {
    const { feature } = await resolveFeature(cwd, featureArg);
    return feature;
  } catch {
    return path.resolve(cwd, featureArg);
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    printHelp();
    return;
  }

  const cwd = process.cwd();

  if (command === 'init') {
    const [featureArg, ...scopes] = rest;
    if (!featureArg) throw new Error('缺少特性目录参数（如 .scratch/<feature>）');
    const { scope } = await initScope(cwd, featureArg, scopes);
    console.log(
      `已记录 Schema 5 基线 ${scope.baseCommit.slice(0, 7)}（baseTreeOid ${scope.baseTreeOid.slice(0, 12)}），范围 ${scope.scopes.length} 项，跳过 ${scope.skipped.length} 项。`,
    );
    return;
  }

  if (command === 'add') {
    const [featureArg, ...scopes] = rest;
    if (!featureArg) throw new Error('缺少特性目录参数（如 .scratch/<feature>）');
    const { scope } = await addScope(cwd, featureArg, scopes);
    console.log(
      `已扩大范围至 ${scope.scopes.length} 项（baseTreeOid ${scope.baseTreeOid.slice(0, 12)}），fromBase ${scope.fromBase.length} 项。`,
    );
    return;
  }

  if (command === 'tree') {
    const [featureArg] = rest;
    if (!featureArg) throw new Error('缺少特性目录参数（如 .scratch/<feature>）');
    const { root, feature } = await resolveFeature(cwd, featureArg);
    const scope = await readScope(feature);
    const [codeTreeOid, qaTreeOid] = await Promise.all([
      computeCodeTreeOid(root, scope.scopes),
      computeQaTreeOid(root, feature),
    ]);
    console.log(JSON.stringify({ codeTreeOid, qaTreeOid }, null, 2));
    return;
  }

  if (command === 'diff') {
    const [featureArg] = rest;
    if (!featureArg) throw new Error('缺少特性目录参数（如 .scratch/<feature>）');
    const { root, feature } = await resolveFeature(cwd, featureArg);
    const scope = await readScope(feature);
    const liveReviewOid = await computeReviewTreeOid(root, scope.scopes);
    const result = await diffTreeOids(root, scope.baseTreeOid, liveReviewOid);
    process.stdout.write(result.patch);
    return;
  }

  if (command === 'plan') {
    const [sub, featureArg] = rest;
    if (!featureArg) throw new Error('缺少特性目录参数（如 .scratch/<feature>）');
    const featureDir = await resolveStateFeatureDir(cwd, featureArg);
    if (sub === 'freeze') {
      await freezeQaPlan(featureDir);
      console.log('已冻结 qa-plan.json 并渲染只读 qa-plan.md。');
      return;
    }
    if (sub === 'verify') {
      const plan = JSON.parse(await readFile(path.join(featureDir, 'qa-plan.json'), 'utf8'));
      const specText = await readFile(path.join(featureDir, 'spec.md'), 'utf8').catch(() => null);
      const specCommands = specText ? parseSpecDeliveryCommands(specText).commands : null;
      const checked = validateQaPlan(plan, { specCommands });
      if (!checked.ok) {
        throw new Error(checked.issues.map((i) => `${i.code}: ${i.message}`).join('\n'));
      }
      await writeFile(path.join(featureDir, 'qa-plan.md'), renderQaPlanMd(plan));
      console.log('qa-plan.json 校验通过，已同步渲染 qa-plan.md。');
      return;
    }
    throw new Error(`未知 plan 子命令：${sub}`);
  }

  if (command === 'review') {
    const [sub, featureArg, ...flagArgs] = rest;
    if (sub !== 'seal' || !featureArg) throw new Error('用法：review seal <featureDir> --axis ... --round ... --nonce ... --host ... --file ...');
    const resolved = await resolveFeature(cwd, featureArg).catch(() => ({ root: null, feature: path.resolve(cwd, featureArg) }));
    const { flags } = parseFlags(flagArgs);
    const res = await sealRoundAxis(resolved.root, resolved.feature, {
      axis: flags.axis,
      round: flags.round,
      nonce: flags.nonce,
      host: flags.host ?? 'unknown',
      reviewerKind: flags['reviewer-kind'] ?? 'subagent',
      fileRel: flags.file,
    });
    console.log(res.receiptLine);
    return;
  }

  if (command === 'triage') {
    const [sub, featureArg, ...subArgs] = rest;
    if (!featureArg) throw new Error('缺少特性目录参数（如 .scratch/<feature>）');
    const featureDir = await resolveStateFeatureDir(cwd, featureArg);
    if (sub === 'scaffold') {
      const { flags } = parseFlags(subArgs);
      const triage = await scaffoldTriage(featureDir, { host: flags.host ?? 'unknown', mode: flags.mode ?? 'subagent' });
      console.log(`已生成 triage.json 与只读 review-report.md（共 ${triage.items.length} 条分流项）。`);
      return;
    }
    if (sub === 'decide') {
      const [id, ...flagArgs] = subArgs;
      if (!id) throw new Error('缺少分流编号（如 C1 / V1）');
      const { flags } = parseFlags(flagArgs);
      const evidenceLogs = flags.evidence
        ? (Array.isArray(flags.evidence) ? flags.evidence : [flags.evidence])
        : undefined;
      await decideTriage(featureDir, id, {
        tier: flags.tier,
        status: flags.status,
        reason: flags.reason,
        reviewRound: flags['review-round'],
        evidenceLogs,
        staticReason: flags['static-reason'],
        mutationCheck: flags['mutation-check'],
      });
      console.log(`已更新分流项 ${id} 并重渲染 review-report.md。`);
      return;
    }
    throw new Error(`未知 triage 子命令：${sub}`);
  }

  if (command === 'lint') {
    const [featureArg, ...flagArgs] = rest;
    if (!featureArg) throw new Error('缺少特性目录参数（如 .scratch/<feature>）');
    const { flags } = parseFlags(flagArgs);
    const { root, feature } = await resolveFeature(cwd, featureArg);
    const scope = await readScope(feature).catch(() => null);
    let prodFiles = [];
    let testFiles = [];
    if (scope) {
      const liveReviewOid = await computeReviewTreeOid(root, scope.scopes);
      const diff = await diffTreeOids(root, scope.baseTreeOid, liveReviewOid);
      for (const rel of diff.changedFiles) {
        if (!/\.[cm]?[jt]sx?$/.test(rel)) continue;
        if (/(?:\.test|\.spec)\.[cm]?[jt]sx?$|__tests__\//.test(rel)) testFiles.push(rel);
        else prodFiles.push(rel);
      }
    }
    const report = await runAstLint(root, feature, { prodFiles, testFiles });
    const passed = report.ok && (!flags.strict || report.warnings.length === 0);
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`[qa-vnext lint][${report.mode}] errors=${report.errors.length} warnings=${report.warnings.length}`);
      for (const e of report.errors) console.log(`  [ERROR] ${e.code} ${e.file}:${e.line} ${e.message}`);
      for (const w of report.warnings) console.log(`  [WARN]  ${w.code} ${w.file}:${w.line} ${w.message}`);
    }
    if (!passed) process.exitCode = 1;
    return;
  }

  if (command === 'run') {
    const dashIdx = rest.indexOf('--');
    if (dashIdx < 2) throw new Error('用法：run <featureDir> <label> [--no-cache] -- <cmd...>');
    const [featureArg, label, ...optArgs] = rest.slice(0, dashIdx);
    const argv = rest.slice(dashIdx + 1);
    const { flags } = parseFlags(optArgs);
    const { root, feature } = await resolveFeature(cwd, featureArg);
    const res = await runCommandWithEvidence(root, feature, { label, argv, useCache: !flags['no-cache'] });
    console.log(JSON.stringify(res));
    if (res.exit !== 0) process.exitCode = res.exit;
    return;
  }

  if (command === 'collect') {
    const [featureArg, ...flagArgs] = rest;
    const { flags } = parseFlags(flagArgs);
    const { root, feature } = await resolveFeature(cwd, featureArg);
    const { state } = await collectRound(root, feature, {
      roundInput: flags.round ?? null,
      skipLint: Boolean(flags['skip-lint']),
      allowManualRound: Boolean(flags['allow-manual-round']),
      humanApproval: flags['human-approval'] ?? '',
    });
    console.log(JSON.stringify({ round: state.round, nonce: state.nonce, requiredAxes: state.requiredAxes, codeTreeOid: state.codeTreeOid, qaTreeOid: state.qaTreeOid }));
    return;
  }

  if (command === 'dispatch') {
    const [featureArg, axis] = rest;
    const featureDir = await resolveStateFeatureDir(cwd, featureArg);
    console.log(JSON.stringify(await recordDispatch(featureDir, axis)));
    return;
  }

  if (command === 'resume') {
    const [featureArg, axis] = rest;
    const featureDir = await resolveStateFeatureDir(cwd, featureArg);
    console.log(JSON.stringify(await recordResume(featureDir, axis)));
    return;
  }

  if (command === 'check-ready') {
    const [featureArg] = rest;
    const { root, feature } = await resolveFeature(cwd, featureArg);
    console.log(JSON.stringify(await checkReady(root, feature)));
    return;
  }

  if (command === 'gate') {
    const [featureArg] = rest;
    const { root, feature } = await resolveFeature(cwd, featureArg);
    const res = await checkReviewGate(root, feature);
    console.log(JSON.stringify(res, null, 2));
    if (res.status !== 'PASS') process.exitCode = 1;
    return;
  }

  throw new Error(`未知子命令：${command}`);
}

main().catch((error) => {
  console.error(`[qa-vnext][ERROR] ${error?.message ?? error}`);
  process.exitCode = 1;
});
