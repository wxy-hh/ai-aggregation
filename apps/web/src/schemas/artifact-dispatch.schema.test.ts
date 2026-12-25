import { describe, expect, it } from 'vitest';
import {
  MAX_ARTIFACT_DISPATCH_CONTENT_BYTES,
  artifactDispatchSchema,
} from './artifact-dispatch.schema';

describe('artifactDispatchSchema 无状态直发校验', () => {
  it('允许合法 markdown / table / code 与可选 overrides', () => {
    const ok = artifactDispatchSchema.safeParse({
      artifactId: 'art-1',
      title: '竞品调研',
      content: '# 结论\n\n内容足够清晰',
      type: 'markdown',
      targetKind: 'webhook',
      targetId: 'wh-1',
      overrides: { title: '微调标题', body: '微调正文' },
    });
    expect(ok.success).toBe(true);

    expect(
      artifactDispatchSchema.safeParse({
        artifactId: 'art-2',
        title: '代码',
        content: 'console.log(1)',
        type: 'code',
        targetKind: 'connector',
        targetId: 'conn-1',
      }).success
    ).toBe(true);
  });

  it('显式拒绝 image 类型、空正文、超 512 KB 正文与空标识', () => {
    expect(
      artifactDispatchSchema.safeParse({
        artifactId: 'art-img',
        title: '图片',
        content: 'https://example.com/a.png',
        type: 'image',
        targetKind: 'webhook',
        targetId: 'wh-1',
      }).success
    ).toBe(false);

    expect(
      artifactDispatchSchema.safeParse({
        artifactId: '',
        title: '标题',
        content: '内容',
        type: 'markdown',
        targetKind: 'webhook',
        targetId: 'wh-1',
      }).success
    ).toBe(false);

    expect(
      artifactDispatchSchema.safeParse({
        artifactId: 'art-1',
        title: '超大正文',
        content: 'a'.repeat(MAX_ARTIFACT_DISPATCH_CONTENT_BYTES + 1),
        type: 'markdown',
        targetKind: 'webhook',
        targetId: 'wh-1',
      }).success
    ).toBe(false);

    expect(
      artifactDispatchSchema.safeParse({
        artifactId: 'art-1',
        title: '空正文',
        content: '   ',
        type: 'table',
        targetKind: 'webhook',
        targetId: 'wh-1',
      }).success
    ).toBe(false);

    // 边界：恰等于 512 KB 通过；overrides.body 为空或超 512 KB 拒绝
    expect(
      artifactDispatchSchema.safeParse({
        artifactId: 'art-exact',
        title: '恰好上限',
        content: 'a'.repeat(MAX_ARTIFACT_DISPATCH_CONTENT_BYTES),
        type: 'markdown',
        targetKind: 'webhook',
        targetId: 'wh-1',
        overrides: { body: 'b'.repeat(MAX_ARTIFACT_DISPATCH_CONTENT_BYTES) },
      }).success
    ).toBe(true);

    expect(
      artifactDispatchSchema.safeParse({
        artifactId: 'art-ov-empty',
        title: '标题',
        content: '合法正文',
        type: 'markdown',
        targetKind: 'webhook',
        targetId: 'wh-1',
        overrides: { body: '   ' },
      }).success
    ).toBe(false);

    expect(
      artifactDispatchSchema.safeParse({
        artifactId: 'art-ov-over',
        title: '标题',
        content: '合法正文',
        type: 'markdown',
        targetKind: 'webhook',
        targetId: 'wh-1',
        overrides: { body: 'b'.repeat(MAX_ARTIFACT_DISPATCH_CONTENT_BYTES + 1) },
      }).success
    ).toBe(false);
  });
});
