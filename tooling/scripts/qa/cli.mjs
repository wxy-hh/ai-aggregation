#!/usr/bin/env node
import path from 'node:path';
import { initFeatureState, readState, resolveFeatureDir, resolveRepoRoot } from './core-git.mjs';
import { runCheck } from './falsify.mjs';
import { prepareReview, recordHumanDecision, sealMicroReview, sealReview, shipFeature } from './review-once.mjs';

function printHelp() {
  console.log([
    '用法：node tooling/scripts/qa/cli.mjs <init|check|review|ship> ...',
    '',
    '四个正交原语（Schema 6）：',
    '  init <featureDir> [--from-base <ref>|--accept-dirty|--add] -- <scope...>',
    '      初始化或扩展特性作用域基线，生成 _qa/state.json',
    '  check <featureDir> [--run <label> -- <cmd...>] [--kind <check|browser|build>] [--fresh-browser] [--worktree-mutate] [--skip-mutation] [--json]',
    '      多探针：--run <label> -- <cmd...> --and-run <label> [--kind <check|browser|build>] -- <cmd...>（--and-run 缺省按 browser 严格校验）',
    '      执行 Diff-Scoped AST、项目插件、单包变异门禁与双槽并发检查',
    '  review <featureDir> [--seal --nonce <uuid> --host <host> [--file <rel>]] [--json]',
    '      生成不截断 Code-only Diff 审查包，或校验并封存单轮 review.json',
    '  ship <featureDir> [--seal-micro <id> --nonce <uuid> --host <host> --verdict <fixed|unresolved> --reason "..."]',
    '                   [--accept-human <id> --decision <accept|waive|reject> --reason "..."] [--skip-env-probe] [--json]',
    '      三态修复核验、high-risk 定点微复核、环境探活与最终交付核验',
  ].join('\n'));
}

const BOOLEAN_FLAGS = new Set([
  'accept-dirty', 'add', 'fresh-browser', 'worktree-mutate', 'skip-mutation', 'json', 'seal', 'skip-env-probe',
]);

function parseArgs(argv) {
  const sep = argv.indexOf('--');
  const head = sep >= 0 ? argv.slice(0, sep) : argv;
  const tail = sep >= 0 ? argv.slice(sep + 1) : [];
  const positionals = [];
  const flags = {};
  for (let i = 0; i < head.length; i += 1) {
    const token = head[i];
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const key = token.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
      continue;
    }
    const next = head[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { positionals, flags, tail };
}

function printResult(data, asJson) {
  if (asJson) console.log(JSON.stringify(data, null, 2));
  else console.log(JSON.stringify(data, null, 2));
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args[0] === '--help' || args[0] === '-h') {
    printHelp();
    return 0;
  }

  const cmd = args[0];
  const { positionals, flags, tail } = parseArgs(args.slice(1));
  const featureArg = positionals[0];
  if (!featureArg) throw new Error(`命令 ${cmd} 缺少 <featureDir> 参数`);

  const root = resolveRepoRoot(process.cwd());
  const { abs: featureDir } = resolveFeatureDir(root, featureArg);
  const asJson = Boolean(flags.json);

  if (cmd === 'init') {
    const scopes = tail.length ? tail : positionals.slice(1);
    const state = await initFeatureState(root, featureDir, scopes, {
      fromBase: typeof flags['from-base'] === 'string' ? flags['from-base'] : undefined,
      acceptDirty: Boolean(flags['accept-dirty']),
      add: Boolean(flags.add),
    });
    printResult({ status: 'OK', featureDir: path.relative(root, featureDir), state }, asJson);
    return 0;
  }

  if (cmd === 'check') {
    const state = await readState(featureDir);
    if (!state) throw new Error('尚未初始化 _qa/state.json，请先运行 init');
    const runLabel = typeof flags.run === 'string' ? flags.run : undefined;
    const rawTail = runLabel ? (tail.length ? tail : positionals.slice(1)) : [];
    const runArgv = [];
    const extraRuns = [];
    let curTarget = runArgv;
    for (let i = 0; i < rawTail.length; i += 1) {
      if (rawTail[i] === '--and-run' && rawTail[i + 1]) {
        let j = i + 2;
        let kind = 'browser';
        if (rawTail[j] === '--kind' && rawTail[j + 1]) { kind = rawTail[j + 1]; j += 2; }
        if (rawTail[j] !== '--') throw new Error('--and-run <label> [--kind <check|browser|build>] 之后必须用 -- 分隔命令');
        if (!['check', 'browser', 'build'].includes(kind)) throw new Error(`无效的 --kind 值「${kind}」（仅支持 check、browser 或 build）`);
        const nextArr = [];
        extraRuns.push({ label: rawTail[i + 1], argv: nextArr, kind });
        curTarget = nextArr;
        i = j;
        continue;
      }
      curTarget.push(rawTail[i]);
    }
    if (runLabel && !runArgv.length) throw new Error('--run <label> 必须在 -- 之后提供要执行的命令');
    if (extraRuns.some((r) => !r.argv.length)) throw new Error('--and-run <label> 必须在 -- 之后提供要执行的命令');
    const rawKind = typeof flags.kind === 'string' ? flags.kind : undefined;
    if (rawKind && !['check', 'browser', 'build'].includes(rawKind)) {
      throw new Error(`无效的 --kind 值「${rawKind}」（仅支持 check、browser 或 build）`);
    }
    const result = await runCheck(root, featureDir, state, {
      runLabel,
      runArgv,
      extraRuns,
      kind: rawKind,
      freshBrowser: Boolean(flags['fresh-browser']),
      worktreeMutate: Boolean(flags['worktree-mutate']),
      skipMutation: Boolean(flags['skip-mutation']),
    });
    printResult(result, asJson);
    return result.passed ? 0 : 1;
  }

  if (cmd === 'review') {
    if (flags.seal) {
      const res = await sealReview(root, featureDir, {
        nonce: typeof flags.nonce === 'string' ? flags.nonce : '',
        host: typeof flags.host === 'string' ? flags.host : '',
        fileRel: typeof flags.file === 'string' ? flags.file : 'review.json',
      });
      printResult(res, asJson);
      return 0;
    }
    const pkg = await prepareReview(root, featureDir);
    printResult(pkg, asJson);
    return 0;
  }

  if (cmd === 'ship') {
    if (typeof flags['seal-micro'] === 'string') {
      const src = await sealMicroReview(root, featureDir, {
        id: flags['seal-micro'],
        nonce: typeof flags.nonce === 'string' ? flags.nonce : '',
        host: typeof flags.host === 'string' ? flags.host : '',
        verdict: typeof flags.verdict === 'string' ? flags.verdict : '',
        reason: typeof flags.reason === 'string' ? flags.reason : '',
      });
      printResult(src, asJson);
      return 0;
    }
    if (typeof flags['accept-human'] === 'string') {
      const receipt = await recordHumanDecision(featureDir, {
        id: flags['accept-human'],
        decision: typeof flags.decision === 'string' ? flags.decision : 'accept',
        reason: typeof flags.reason === 'string' ? flags.reason : '',
      });
      printResult(receipt, asJson);
      return receipt.verdict === 'READY' ? 0 : 1;
    }
    const outcome = await shipFeature(root, featureDir, {
      skipEnvProbe: Boolean(flags['skip-env-probe']),
    });
    printResult(outcome, asJson);
    if (outcome.status === 'READY') return 0;
    if (outcome.status === 'NEEDS_MICRO_REVIEW' || outcome.status === 'NEEDS_HUMAN_DECISION') return 2;
    return 1;
  }

  throw new Error(`未知命令「${cmd}」；仅支持 init / check / review / ship`);
}

main()
  .then((code) => { process.exitCode = code ?? 0; })
  .catch((err) => {
    console.error(`[qa] 错误：${err?.message || String(err)}`);
    process.exitCode = 1;
  });
