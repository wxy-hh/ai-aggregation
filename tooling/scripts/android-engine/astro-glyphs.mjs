/**
 * 星体与星座字形：取自 Web 端 `astrology-glyphs.tsx` 的同一组路径，安卓按路径自己画。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SOURCE = path.join(REPO, 'apps/web/src/app/destiny/_components/astrology/astrology-glyphs.tsx');

export function astroGlyphsJson() {
  const source = fs.readFileSync(SOURCE, 'utf8');
  const glyphs = {};
  for (const [, name, args] of source.matchAll(/export const (\w+)Glyph = createGlyph\(([\s\S]*?)\);\n/g)) {
    const [paths, dots = []] = Function(`return [${args}]`)();
    glyphs[name.toLowerCase()] = { paths, dots };
  }
  if (Object.keys(glyphs).length !== 22) {
    throw new Error(`字形应有 22 个（10 星体 + 12 星座），实际解析到 ${Object.keys(glyphs).length} 个`);
  }
  return `${JSON.stringify(glyphs)}\n`;
}
