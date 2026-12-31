/**
 * 安卓主题令牌 ↔ 视觉样稿 色值逐项校验（工单 08）。
 *
 * 事实源：入库的样稿生成器 `apps/android/design/tools/build-mockups.mjs`
 * （夜幕 CSS 变量 + 十四主星 + 庙旺落陷）与 `mockup-rest.mjs`（占星行星）。
 * 被校验方：`apps/android/app/src/main/java/chunfen/mingli/design/Tokens.kt`。
 *
 * 规则：
 * - CSS 变量名去掉 `--` 后按 `-` 分段转驼峰就是 Kotlin 名（`--panel-line` → `panelLine`）；
 * - `rgba()` 的 alpha 按四舍五入换算成 8 位（0.86 → 219 = 0xDB）；
 * - 非颜色的 CSS 变量（如 `--shadow`）不参与比对，Kotlin 侧也不许有同名令牌；
 * - 任何一侧多出令牌都算不一致。
 *
 * 用法：
 *   node tooling/scripts/android-engine/check-theme-tokens.mjs           # 校验
 *   node tooling/scripts/android-engine/check-theme-tokens.mjs --selftest # 自测：改错一个色值必须被报出来
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BRI_NIGHT, STAR_COLORS_NIGHT, themeVars } from '../../../apps/android/design/tools/build-mockups.mjs';
import { PLANET_COLOR } from '../../../apps/android/design/tools/mockup-rest.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const TOKENS_FILE = path.join(REPO, 'apps/android/app/src/main/java/chunfen/mingli/design/Tokens.kt');

/* ────────────────────────── 样稿侧 ────────────────────────── */

/** 解析 CSS 变量表：--名字: 值 */
function parseCssVars(css) {
  const vars = new Map();
  for (const match of css.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    vars.set(match[1], match[2].trim());
  }
  return vars;
}

/** CSS 颜色 → 8 位 ARGB 大写十六进制；不是颜色就返回 null */
function cssColorToArgb(value) {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const raw = hex[1].length === 3 ? hex[1].replace(/(.)/g, '$1$1') : hex[1];
    return `FF${raw.toUpperCase()}`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(value);
  if (rgb) {
    const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]);
    const a = Math.round(alpha * 255);
    const hexPart = [rgb[1], rgb[2], rgb[3]]
      .map((part) => Number(part).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
    return `${a.toString(16).padStart(2, '0').toUpperCase()}${hexPart}`;
  }
  return null;
}

/** --panel-line → panelLine */
function cssVarToTokenName(varName) {
  return varName
    .split('-')
    .map((part, index) => (index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('');
}

/* ────────────────────────── Kotlin 侧 ────────────────────────── */

/** 解析 Tokens.kt：顶层色值令牌 + 三组映射表 */
function parseKotlinColors(source) {
  const scalars = new Map();
  for (const match of source.matchAll(/^\s*val (\w+) = Color\(0x([0-9A-Fa-f]{8})\)\s*$/gm)) {
    scalars.set(match[1], match[2].toUpperCase());
  }
  const maps = new Map();
  for (const match of source.matchAll(/val (\w+): Map<String, Color> = mapOf\(([\s\S]*?)\n\s*\)/g)) {
    const entries = new Map();
    for (const entry of match[2].matchAll(/"([^"]+)" to Color\(0x([0-9A-Fa-f]{8})\)/g)) {
      entries.set(entry[1], entry[2].toUpperCase());
    }
    maps.set(match[1], entries);
  }
  return { scalars, maps };
}

/* ────────────────────────── 比对 ────────────────────────── */

/** 期望的令牌表：名字 → ARGB 十六进制 */
function expectedTokens() {
  const expected = new Map();
  const vars = parseCssVars(themeVars('night'));
  for (const [name, value] of vars) {
    const argb = cssColorToArgb(value);
    if (argb) expected.set(cssVarToTokenName(name), argb);
  }
  return { expected, vars };
}

function compare(expected, actual) {
  const problems = [];
  for (const [name, value] of expected) {
    if (!actual.has(name)) problems.push(`缺少令牌 ${name}（期望 ${value}）`);
    else if (actual.get(name) !== value) problems.push(`色值不一致 ${name}：样稿 ${value}，Kotlin ${actual.get(name)}`);
  }
  for (const [name, value] of actual) {
    if (!expected.has(name)) problems.push(`多出令牌 ${name}（Kotlin ${value}，样稿没有这一项）`);
  }
  return problems;
}

function compareMaps(expected, actual) {
  const problems = [];
  for (const [mapName, expectedEntries] of expected) {
    const actualEntries = actual.get(mapName);
    if (!actualEntries) {
      problems.push(`缺少映射表 ${mapName}`);
      continue;
    }
    for (const [key, value] of expectedEntries) {
      if (!actualEntries.has(key)) problems.push(`映射表 ${mapName} 缺少 ${key}`);
      else if (actualEntries.get(key) !== value) {
        problems.push(`映射表 ${mapName} 的 ${key} 不一致：样稿 ${value}，Kotlin ${actualEntries.get(key)}`);
      }
    }
    for (const [key, value] of actualEntries) {
      if (!expectedEntries.has(key)) problems.push(`映射表 ${mapName} 多出 ${key}（Kotlin ${value}）`);
    }
  }
  return problems;
}

/* ────────────────────────── 主流程 ────────────────────────── */

const selftest = process.argv.includes('--selftest');
const source = fs.readFileSync(TOKENS_FILE, 'utf8');
const parsed = parseKotlinColors(source);
const { expected, vars } = expectedTokens();

const expectedMaps = new Map([
  ['starColors', new Map(Object.entries(STAR_COLORS_NIGHT).map(([k, v]) => [k, cssColorToArgb(v)]))],
  ['briColors', new Map(Object.entries(BRI_NIGHT).map(([k, v]) => [k, cssColorToArgb(v)]))],
  ['planetColors', new Map(Object.entries(PLANET_COLOR).map(([k, v]) => [k, cssColorToArgb(v)]))],
]);

const problems = [...compare(expected, parsed.scalars), ...compareMaps(expectedMaps, parsed.maps)];

if (selftest) {
  // 自测：故意改错一个色值，必须被报出来 —— 证明比对不是空过
  const broken = new Map(parsed.scalars);
  broken.set('bg', 'FFFFFFFF');
  const detected = compare(expected, broken);
  if (detected.length === 0) {
    console.error('❌ 自测失败：改错 bg 竟然没被报出来');
    process.exit(1);
  }
  console.log(`✅ 自测通过：改错一个色值会被报出来（${detected[0]}）`);
}

if (problems.length > 0) {
  console.error(`❌ 令牌与样稿不一致（${problems.length} 项）：`);
  for (const problem of problems.slice(0, 40)) console.error(`   - ${problem}`);
  if (problems.length > 40) console.error(`   …还有 ${problems.length - 40} 项`);
  process.exit(1);
}

const nonColorVars = [...vars.entries()].filter(([, value]) => cssColorToArgb(value) === null).map(([name]) => name);
console.log(
  `✅ 令牌与样稿逐项一致：${expected.size} 个色值令牌 + ` +
    `${expectedMaps.get('starColors').size} 主星 + ${expectedMaps.get('briColors').size} 庙旺 + ` +
    `${expectedMaps.get('planetColors').size} 行星` +
    (nonColorVars.length ? `（样稿里另有非颜色变量：${nonColorVars.join('、')}，不参与比对）` : ''),
);
