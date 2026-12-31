/**
 * 表单用到的静态选项：合盘关系与关注项、星座出生时段。
 *
 * 取自引擎包同一份源码（ADR-0098），安卓不另抄。
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const esbuild = createRequire(import.meta.url)('esbuild');

export async function formOptionsJson() {
  const result = await esbuild.build({
    stdin: {
      contents: `
        export { RELATION_OPTIONS } from './compatibility/relation-copy';
        export { APPROXIMATE_SLOTS } from './astrology/form-profile';
      `,
      resolveDir: path.join(REPO, 'packages/destiny-engine/src'),
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
  });
  const source = Buffer.from(result.outputFiles[0].text).toString('base64');
  const { RELATION_OPTIONS, APPROXIMATE_SLOTS } = await import(`data:text/javascript;base64,${source}`);
  return `${JSON.stringify({
    relations: RELATION_OPTIONS.map(({ key, label, focusTags }) => ({ key, label, focusTags })),
    slots: APPROXIMATE_SLOTS.map(({ value, label }) => ({ value, label })),
  })}\n`;
}
