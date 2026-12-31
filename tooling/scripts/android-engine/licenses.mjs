/**
 * 应用内「开源许可」：打进引擎脚本的依赖（从 bundle 的模块注释里认出来），加字体与构建依赖。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Android 侧依赖按组列出（版本见 app/build.gradle.kts），均为 Apache-2.0 */
const ANDROID_LIBRARIES = [
  'AndroidX（Core、Activity、Lifecycle、Compose、Navigation、JavaScriptEngine）',
  'Kotlin 标准库与 kotlinx.coroutines、kotlinx.serialization',
  'SQLDelight',
  'Guava',
];

export function licensesJson(bundleFiles) {
  const found = new Map();
  for (const file of bundleFiles) {
    const text = fs.readFileSync(file, 'utf8');
    for (const [, modulePath] of text.matchAll(/\/\/ (?:\.\.\/)*(node_modules\/\.pnpm\/[^\n]+)/g)) {
      const match = /^(node_modules\/\.pnpm\/[^/]+\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(modulePath);
      if (match) found.set(match[2], path.join(REPO, match[1]));
    }
  }
  if (found.size === 0) throw new Error('bundle 里认不出任何第三方依赖，许可清单会是空的');
  const engine = [...found.entries()].sort().map(([name, dir]) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const licenseFile = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
    if (!licenseFile) throw new Error(`${name} 没有许可文件`);
    return { name, version: pkg.version, license: pkg.license, text: fs.readFileSync(path.join(dir, licenseFile), 'utf8').trim() };
  });
  const font = fs.readFileSync(path.join(REPO, 'apps/android/app/src/main/res/raw/ofl_noto_serif_sc.txt'), 'utf8').trim();
  return `${JSON.stringify({
    entries: [
      { name: '思源宋体简体中文子集', version: '', license: 'SIL OFL 1.1', text: font },
      ...engine,
    ],
    androidLibraries: ANDROID_LIBRARIES,
  })}\n`;
}
