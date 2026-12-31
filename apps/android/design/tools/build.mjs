import { build } from 'esbuild';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync as read, writeFileSync as write, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const base = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(base);
const root = resolve('../../..'),
  web = root + '/apps/web/src',
  native = root + '/apps/android/app/src/main';
const options = {
  bundle: true,
  logLevel: 'silent',
  write: false,
  minify: true,
  charset: 'utf8',
  target: 'es2021',
  platform: 'browser',
  define: { 'process.env.NEXT_PUBLIC_BAZI_COMPATIBILITY_ENABLED': '"true"' },
  alias: {
    '@repo/destiny-engine': root + '/packages/destiny-engine/src',
    '@repo/shared': root + '/packages/shared/src',
    '@repo/shared/birth-time': root + '/packages/shared/src/birthplace/birth-time.ts',
    '@': web,
    '@astrologer/ephemera': root + '/packages/destiny-engine/android/ephemera-shim.mjs',
    '@astrologer/ephemera/ephemeris.mjs': createRequire(
      root + '/packages/destiny-engine/package.json'
    ).resolve('@astrologer/ephemera/ephemeris.mjs'),
  },
};
async function bundle(f, opt = {}) {
  try {
    return (await build({ ...options, entryPoints: ['tools/' + f + '.js'], ...opt })).outputFiles[0]
      .text;
  } catch (e) {
    console.log(e.errors?.map((x) => x.text).slice(0, 6));
    process.exit(1);
  }
}
const [engine, model] = await Promise.all([
  bundle('compute', { globalName: 'Local' }),
  bundle('model', { globalName: 'Model' }),
]);
const bytes = read(native + '/assets/ephemeris-1as-chiron.wasm').toString('base64');
const worker =
  `globalThis.__SPIKE_EPHEMERA_WASM__={'1as-chiron':Uint8Array.from(atob('${bytes}'),c=>c.charCodeAt(0))};` +
  engine;
const { compute } = Function(worker + ';return Local')(),
  M = Function(model + ';return Model')();
let samples = {};
for (const [m, k] of [
  [0, ''],
  [1, ''],
  [2, ''],
  [3, ''],
  [4, ''],
  [1, 'dense'],
  [0, 'shift'],
  [0, 'raw'],
  [3, 'approx'],
  [3, 'unknown'],
  [3, 'polar'],
]) {
  const f = M.prepare(m, M.sample(m, k)),
    at = Date.parse('2026-09-16T12:00:00Z');
  if (m === 4) f.agree = true;
  const payload = compute({ m, f, at });
  samples[k || m] = { m, f, at, payload, id: 'sample-' + (k || m) };
  console.log(
    k || M.titles[m],
    payload.facts?.dataCompleteness ?? payload.r.schemaVersion ?? payload.r.stance.label,
    payload.scores
      ? Object.values(payload.scores)
          .map((t) => t.score)
          .join('/')
      : '',
    payload.correct ? M.clock(payload.correct) : ''
  );
}
if (!existsSync('tools/ui.js')) process.exit();
const glyphs = {};
for (const m of read(
  web + '/app/destiny/_components/astrology/astrology-glyphs.tsx',
  'utf8'
).matchAll(/export const (\w+)Glyph = createGlyph\(([\s\S]*?)\);\n/g))
  glyphs[m[1].toLowerCase()] = Function(`return [${m[2]}]`)();
if (Object.keys(glyphs).length !== 22) throw Error('星体字形不全');
const wind = read('tools/wind.svg', 'utf8')
  .trim()
  .replace(/^<svg[^>]+>|<\/svg>$/g, '');
const logo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="1024" height="1024"><defs><linearGradient id="night" x2=".35" y2="1"><stop stop-color="#243658"/><stop offset="1" stop-color="#090F1D"/></linearGradient><linearGradient id="gold" x1="0" y1="0" x2=".6" y2="1"><stop stop-color="#FFF0C8"/><stop offset=".55" stop-color="#EFD099"/><stop offset="1" stop-color="#D6A365"/></linearGradient></defs><rect width="128" height="128" rx="30" fill="url(#night)"/><g transform="translate(16 16)" fill="url(#gold)">${wind}</g></svg>`;
write('mockups/logo.svg', logo);
const css = ['app', 'classic'].map((file) => read('tools/' + file + '.css', 'utf8')).join('\n');
const ui = ['icons', 'forms', 'results', 'classic', 'pages', 'ui']
  .map((file) => read('tools/' + file + '.js', 'utf8'))
  .join('\n');
const assets = [0, 1, 2, 3, 4]
  .map(
    (i) => `--pic${i}:url(data:image/webp;base64,${read('art/' + i + '.webp').toString('base64')});`
  )
  .join('');
write(
  'art/characters.txt',
  [
    ...new Set(
      (ui + JSON.stringify(samples) + read('tools/model.js', 'utf8') + '0123456789').match(
        /[\u3400-\u9fff0-9]/g
      )
    ),
  ].join('')
);
execFileSync('uv', [
  'run',
  '--offline',
  '--with',
  'fonttools',
  'pyftsubset',
  native + '/res/font/mingli_serif_sc_bold.otf',
  '--text-file=art/characters.txt',
  '--output-file=art/title.otf',
  '--name-IDs=*',
  '--no-hinting',
]);
const font = read('art/title.otf').toString('base64');
const code =
  `${model}\nconst wind=${JSON.stringify(wind)}, samples=${JSON.stringify(samples)}, glyphs=${JSON.stringify(glyphs)}, workerSrc=${JSON.stringify(worker)};\n` +
  ui;
const shell = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content"><meta name="theme-color" content="#090f1d"><title>问春风 · 安卓交互原型 · 界面定稿</title><link rel="icon" href="data:image/svg+xml;base64,${Buffer.from(logo).toString('base64')}"><style>@font-face{font-family:Song;src:url(data:font/otf;base64,${font});font-weight:700;font-display:swap}:root{${assets}}${css}</style></head><body><aside id="lab"></aside><div id="frame"><div id="phone"><div id="page"></div><div id="layer"></div><div id="toast" role="status"></div></div></div><script>${code.replace(/<\/script/gi, '<\\/script')}</script><!-- ${read(native + '/res/raw/ofl_noto_serif_sc.txt', 'utf8').replaceAll('--', '—')} --></body></html>`;
write('mockups/app.html', shell);
console.log('原型大小', Math.round(Buffer.byteLength(shell) / 1024) + ' KB');
