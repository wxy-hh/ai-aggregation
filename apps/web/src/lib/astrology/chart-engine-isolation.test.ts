/**
 * chart-engine-isolation.test.ts —— 客户端包隔离守卫（验收项：星历库不进客户端 bundle）
 *
 * 星历库 @astrologer/ephemera（含 WASM 二进制）只能被服务端代码引用。星座引擎已下沉到
 * packages/destiny-engine（ADR-0096），星历内核单独放在服务端专用入口
 * `@repo/destiny-engine/astrology/engine`，客户端安全的入口是 `@repo/destiny-engine/astrology`。
 *
 * 本测试从 apps/web/src 下每个 'use client' 文件出发遍历 import 图（含静态 import /
 * export ... from / 动态 import()），并且**要能走进引擎包内部**：
 * 引擎包不在 apps/web/src 下，只解析仓库内路径的旧写法会把包名当「解析不到」而静默放行。
 * 一旦触达 chart-engine.ts、@astrologer/ephemera 或服务端专用入口即失败，并给出完整引用链。
 */

import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REPO_ROOT = path.resolve(SRC_ROOT, '../../..');
const ENGINE_PKG_DIR = path.join(REPO_ROOT, 'packages/destiny-engine');

/** 只允许服务端引用的模块（按文件名）与包 */
const SERVER_ONLY_MODULES = ['chart-engine.ts'];
const SERVER_ONLY_PACKAGES = ['@astrologer/ephemera'];
/** 只允许服务端引用的引擎包入口 */
const SERVER_ONLY_SPECIFIERS = ['@repo/destiny-engine/astrology/engine'];

/**
 * 引擎包的子路径导出直接读 package.json 的 exports（单一事实源）：
 * 手抄一份映射的话，新增子路径时守卫会静默放行（独立审查 F-3）。
 */
const ENGINE_EXPORTS = (
  JSON.parse(readFileSync(path.join(ENGINE_PKG_DIR, 'package.json'), 'utf8')) as {
    exports?: Record<string, string | { default?: string }>;
  }
).exports ?? {};

/** 引擎包子路径 → 包内源文件；包没有导出该子路径时返回 null */
function resolveEngineEntry(specifier: string): string | null {
  const key = specifier.replace('@repo/destiny-engine', '.');
  const entry = ENGINE_EXPORTS[key];
  if (!entry) return null;
  const file = typeof entry === 'string' ? entry : entry.default;
  return file ? path.join(ENGINE_PKG_DIR, file) : null;
}

function listSourceFiles(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      listSourceFiles(full, files);
    } else if (/\.(ts|tsx)$/.test(full) && !/\.test\.(ts|tsx)$/.test(full)) {
      files.push(full);
    }
  }
  return files;
}

/**
 * 取出文件里所有 import / export ... from / 动态 import() / require() 的引用字面量。
 *
 * 三种形态各扫一遍：把「静态 from 子句」和「动态 import」写进同一条正则时，
 * 出现在第一个静态 from 之前的动态 import 会被整段吞掉（独立审查 F-3 指出的漏检）。
 */
function importSpecifiersOf(source: string): string[] {
  const specifiers: string[] = [];
  const patterns = [
    /\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      if (match[1]) specifiers.push(match[1]);
    }
  }
  return specifiers;
}

/** 把引用字面量解析为源文件：仓库内别名、相对路径与引擎包子路径；包引用返回 null */
function resolveSpecifier(fromFile: string, specifier: string, srcRoot: string): string | null {
  if (specifier.startsWith('@repo/destiny-engine/')) return resolveEngineEntry(specifier);
  let base: string;
  if (specifier.startsWith('@/')) {
    base = path.join(srcRoot, specifier.slice(2));
  } else if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else {
    return null;
  }
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')];
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // 继续尝试下一个候选
    }
  }
  return null;
}

/**
 * 从一批入口文件出发遍历 import 图，返回触达服务端专用资源的引用链。
 * 入口文件可以来自任意目录（合成反例用临时目录），别名按 srcRoot 解析。
 */
function findReachabilityViolations(entries: string[], srcRoot: string): string[] {
  const violations: string[] = [];
  for (const entry of entries) {
    const queue: Array<{ file: string; chain: string[] }> = [{ file: entry, chain: [path.relative(srcRoot, entry)] }];
    const visited = new Set<string>([entry]);
    while (queue.length > 0) {
      const { file, chain } = queue.shift()!;
      const source = readFileSync(file, 'utf8');
      for (const specifier of importSpecifiersOf(source)) {
        if (SERVER_ONLY_SPECIFIERS.includes(specifier)) {
          violations.push([...chain, specifier].join(' → '));
          continue;
        }
        if (SERVER_ONLY_PACKAGES.some((pkg) => specifier === pkg || specifier.startsWith(`${pkg}/`))) {
          violations.push([...chain, specifier].join(' → '));
          continue;
        }
        const target = resolveSpecifier(file, specifier, srcRoot);
        if (!target) {
          // 引擎包子路径解析不到 = 引用了引擎包没有导出的入口：保守判违规（fail-closed），
          // 不让新增子路径时守卫静默放行（独立审查 F-3）
          if (specifier.startsWith('@repo/destiny-engine/')) {
            violations.push([...chain, `${specifier}（引擎包未导出该子路径，按违规处理）`].join(' → '));
          }
          continue;
        }
        if (visited.has(target)) continue;
        const relative = path.relative(srcRoot, target);
        if (SERVER_ONLY_MODULES.includes(path.basename(target))) {
          violations.push([...chain, relative].join(' → '));
          continue;
        }
        visited.add(target);
        queue.push({ file: target, chain: [...chain, relative] });
      }
    }
  }
  return violations;
}

describe('星历库隔离：客户端 import 图不得触达星历内核', () => {
  const allFiles = listSourceFiles(SRC_ROOT);
  const clientEntries = allFiles.filter((file) => /^['"]use client['"]/m.test(readFileSync(file, 'utf8').slice(0, 400)));

  it('至少能找到客户端组件（守卫本身有效）', () => {
    expect(clientEntries.length).toBeGreaterThan(10);
  });

  it('不存在从客户端组件到星历内核或星历库的引用链', () => {
    const violations = findReachabilityViolations(clientEntries, SRC_ROOT);
    expect(violations, `客户端引用链：\n${violations.join('\n')}`).toEqual([]);
  });

  it('示例盘消费的是预冻结数据（不 import 计算引擎）', () => {
    const relative = 'lib/astrology/sample-chart.ts';
    const source = readFileSync(path.join(SRC_ROOT, relative), 'utf8');
    for (const specifier of importSpecifiersOf(source)) {
      expect(SERVER_ONLY_MODULES, `${relative} 不应 import ${specifier}`).not.toContain(path.basename(specifier));
      expect(SERVER_ONLY_PACKAGES, `${relative} 不应 import ${specifier}`).not.toContain(specifier);
      expect(SERVER_ONLY_SPECIFIERS, `${relative} 不应 import ${specifier}`).not.toContain(specifier);
    }
  });
});

describe('守卫自证：正反双态', () => {
  it('合成一个触达星历内核的客户端组件时，守卫必须报错（反例不能被静默放行）', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'qa-isolation-'));
    const offender = path.join(dir, 'offender.tsx');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      offender,
      [
        "'use client';",
        "import { computeChartFactsAt } from '@repo/destiny-engine/astrology/engine';",
        'export const value = computeChartFactsAt;',
        '',
      ].join('\n'),
      'utf8',
    );
    const violations = findReachabilityViolations([offender], dir);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.join('\n')).toContain('@repo/destiny-engine/astrology/engine');
  });

  it('动态 import 写在静态 import 之前也要被抓到（旧正则会把它整段吞掉）', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'qa-isolation-dyn-'));
    const offender = path.join(dir, 'offender.tsx');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      offender,
      [
        "'use client';",
        "const load = () => import('@astrologer/ephemera');",
        "import { PLANET_CN } from '@repo/destiny-engine/astrology';",
        'export const value = [PLANET_CN, load];',
        '',
      ].join('\n'),
      'utf8',
    );
    const violations = findReachabilityViolations([offender], dir);
    expect(violations.join('\n')).toContain('@astrologer/ephemera');
  });

  it('引用引擎包未导出的子路径按违规处理（fail-closed，不因解析不到而放行）', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'qa-isolation-unexported-'));
    const offender = path.join(dir, 'offender.tsx');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      offender,
      [
        "'use client';",
        "import { anything } from '@repo/destiny-engine/not-exported';",
        'export const value = anything;',
        '',
      ].join('\n'),
      'utf8',
    );
    const violations = findReachabilityViolations([offender], dir);
    expect(violations.join('\n')).toContain('未导出该子路径');
  });

  it('只引用客户端安全入口的组件不应报错（正例不误伤）', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'qa-isolation-ok-'));
    const safe = path.join(dir, 'safe.tsx');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      safe,
      [
        "'use client';",
        "import { PLANET_CN } from '@repo/destiny-engine/astrology';",
        'export const value = PLANET_CN;',
        '',
      ].join('\n'),
      'utf8',
    );
    const violations = findReachabilityViolations([safe], dir);
    expect(violations).toEqual([]);
  });
});
