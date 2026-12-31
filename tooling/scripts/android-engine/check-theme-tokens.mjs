/**
 * 安卓主题令牌 ↔ 定稿样式 色值逐项校验。
 *
 * 事实源（入库的定稿生成器源文件）：
 * - 填写与公共组件：`apps/android/design/tools/app.css` 的 `:root` → `object ShellTokens`
 * - 结果页：`classic.css` 里所有 `.classic { … }` 块（同名变量以最后一次声明为准），
 *   加 `classic.js` 的十四主星、庙旺落陷、行星色 → `object MingliTokens`
 *
 * 规则：
 * - CSS 变量名去掉 `--` 后按 `-` 分段转驼峰就是 Kotlin 名（`--panel-line` → `panelLine`）；
 * - `rgba()` 的 alpha 按四舍五入换算成 8 位（0.86 → 219 = 0xDB）；
 * - 非颜色的 CSS 变量（如 `--shadow`）不参与比对；
 * - 任何一侧多出令牌都算不一致。
 *
 * 用法：
 *   node tooling/scripts/android-engine/check-theme-tokens.mjs            # 校验
 *   node tooling/scripts/android-engine/check-theme-tokens.mjs --selftest # 自测：改错色值必须被报出来
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (file) => fs.readFileSync(path.join(REPO, file), 'utf8');

const DESIGN = 'apps/android/design/tools';
const TOKENS_FILE = 'apps/android/app/src/main/java/chunfen/mingli/design/Tokens.kt';

/* ────────────────────────── 样稿侧 ────────────────────────── */

/** 不是颜色的 CSS 值（阴影、字体栈等） */
const NOT_A_COLOR = null;

/** CSS 颜色 → 8 位 ARGB 大写十六进制；不是颜色就返回 NOT_A_COLOR */
function cssColorToArgb(value) {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
  if (hex) {
    let raw = hex[1];
    if (raw.length === 3) raw = raw.replace(/(.)/g, '$1$1');
    // CSS 的 8 位写法是 RRGGBBAA，Kotlin 要 AARRGGBB
    if (raw.length === 8) return (raw.slice(6) + raw.slice(0, 6)).toUpperCase();
    return `FF${raw.toUpperCase()}`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(value);
  if (!rgb) return NOT_A_COLOR;
  const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]);
  return [Math.round(alpha * 255), rgb[1], rgb[2], rgb[3]]
    .map((part) => Number(part).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

/** --panel-line → panelLine */
function cssVarToTokenName(varName) {
  return varName.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
}

/** 取某个选择器的全部声明块，按出现顺序合并（后声明覆盖先声明） */
function colorVarsOf(css, selector) {
  const escaped = selector.replace(/[.:]/g, '\\$&');
  const blocks = [...css.matchAll(new RegExp(`^${escaped} \\{([\\s\\S]*?)^\\}`, 'gm'))];
  if (blocks.length === 0) throw new Error(`样稿里找不到选择器 ${selector}`);
  const vars = new Map();
  for (const [, body] of blocks) {
    for (const [, name, value] of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
      const argb = cssColorToArgb(value.trim());
      if (argb) vars.set(cssVarToTokenName(name), argb);
    }
  }
  return vars;
}

/** 取 classic.js 里 `const 名 = { 键: '#色' }` 的颜色表 */
function colorMapOf(js, name) {
  const block = new RegExp(`const ${name} = \\{([\\s\\S]*?)\\};`).exec(js);
  if (!block) throw new Error(`样稿里找不到颜色表 ${name}`);
  const map = new Map();
  for (const [, key, value] of block[1].matchAll(/['"]?([\p{L}\w]+)['"]?:\s*['"](#[0-9a-fA-F]+)['"]/gu)) {
    map.set(key, cssColorToArgb(value));
  }
  if (map.size === 0) throw new Error(`颜色表 ${name} 是空的`);
  return map;
}

/* ────────────────────────── Kotlin 侧 ────────────────────────── */

/** 解析一个 object 里的色值令牌与映射表 */
function kotlinObject(source, objectName) {
  const block = new RegExp(`^object ${objectName} \\{([\\s\\S]*?)^\\}`, 'm').exec(source);
  if (!block) return { scalars: new Map(), maps: new Map() };
  const scalars = new Map();
  for (const [, name, value] of block[1].matchAll(/^\s*val (\w+) = Color\(0x([0-9A-Fa-f]{8})\)\s*$/gm)) {
    scalars.set(name, value.toUpperCase());
  }
  const maps = new Map();
  for (const [, mapName, body] of block[1].matchAll(/val (\w+): Map<String, Color> = mapOf\(([\s\S]*?)\n\s*\)/g)) {
    const entries = new Map();
    for (const [, key, value] of body.matchAll(/"([^"]+)" to Color\(0x([0-9A-Fa-f]{8})\)/g)) {
      entries.set(key, value.toUpperCase());
    }
    maps.set(mapName, entries);
  }
  return { scalars, maps };
}

/* ────────────────────────── 比对 ────────────────────────── */

function compare(label, expected, actual) {
  const problems = [];
  for (const [name, value] of expected) {
    if (!actual.has(name)) problems.push(`${label} 缺少 ${name}（期望 ${value}）`);
    else if (actual.get(name) !== value) problems.push(`${label} 的 ${name} 不一致：样稿 ${value}，Kotlin ${actual.get(name)}`);
  }
  for (const [name, value] of actual) {
    if (!expected.has(name)) problems.push(`${label} 多出 ${name}（Kotlin ${value}，样稿没有这一项）`);
  }
  return problems;
}

/* ────────────────────────── 主流程 ────────────────────────── */

const source = read(TOKENS_FILE);
const classicCss = read(`${DESIGN}/classic.css`);
const classicJs = read(`${DESIGN}/classic.js`);

const groups = [
  { object: 'ShellTokens', expected: colorVarsOf(read(`${DESIGN}/app.css`), ':root'), maps: new Map() },
  {
    object: 'MingliTokens',
    expected: colorVarsOf(classicCss, '.classic'),
    maps: new Map([
      ['starColors', colorMapOf(classicJs, 'STAR_COLORS_NIGHT')],
      ['briColors', colorMapOf(classicJs, 'BRI_NIGHT')],
      ['planetColors', colorMapOf(classicJs, 'PLANET_COLOR')],
    ]),
  },
];

const problems = [];
for (const group of groups) {
  const actual = kotlinObject(source, group.object);
  problems.push(...compare(group.object, group.expected, actual.scalars));
  for (const [mapName, expected] of group.maps) {
    problems.push(...compare(`${group.object}.${mapName}`, expected, actual.maps.get(mapName) ?? new Map()));
  }
}

if (process.argv.includes('--selftest')) {
  // 自测：两组各故意改错一个色值，必须都被报出来 —— 证明比对不是空过
  for (const group of groups) {
    const [name] = group.expected.keys();
    const broken = new Map(group.expected);
    broken.set(name, '00000000');
    const detected = compare(group.object, group.expected, broken);
    if (detected.length !== 1) {
      console.error(`❌ 自测失败：改错 ${group.object}.${name} 没有被准确报出来`);
      process.exit(1);
    }
    console.log(`✅ 自测通过：${detected[0]}`);
  }
}

if (problems.length > 0) {
  console.error(`❌ 令牌与样稿不一致（${problems.length} 项）：`);
  for (const problem of problems.slice(0, 40)) console.error(`   - ${problem}`);
  if (problems.length > 40) console.error(`   …还有 ${problems.length - 40} 项`);
  process.exit(1);
}

const [shell, result] = groups;
console.log(
  `✅ 令牌与样稿逐项一致：填写 ${shell.expected.size} 个；结果 ${result.expected.size} 个 + ` +
    [...result.maps.entries()].map(([name, map]) => `${name} ${map.size}`).join(' + '),
);
