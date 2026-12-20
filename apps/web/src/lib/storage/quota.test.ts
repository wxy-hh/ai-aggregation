import { describe, it, expect } from 'vitest';
import type { Artifact } from '@repo/shared';
import { isQuotaError, dropOneVersion } from './quota';

function chain(id: string, n: number): Artifact {
  const versions = Array.from({ length: n }, (_, i) => ({
    id: `v${i + 1}`,
    seq: i + 1,
    content: `${id}-版本${i + 1}-` + 'x'.repeat(100),
    createdAt: i,
    source: { kind: 'generated' as const },
  }));
  return {
    id,
    type: 'markdown',
    title: id,
    content: versions[n - 1].content,
    status: 'complete',
    versions,
  };
}

describe('quota 配额错误识别（ADR-0037）', () => {
  it('识别各浏览器/封装层的配额错误', () => {
    expect(isQuotaError(new DOMException('quota', 'QuotaExceededError'))).toBe(true);
    expect(isQuotaError(new DOMException('quota', 'NS_ERROR_DOM_QUOTA_REACHED'))).toBe(true);
    expect(isQuotaError(Object.assign(new Error('quota'), { code: 22 }))).toBe(true);
    expect(isQuotaError(Object.assign(new Error('quota'), { code: 1014 }))).toBe(true);
  });

  it('跨 realm 的配额错误（不是 Error 实例但有 name/code）也能识别', () => {
    // iframe 里的 DOMException 不满足 instanceof，只能按 name/code 判断
    expect(isQuotaError({ name: 'QuotaExceededError' })).toBe(true);
    expect(isQuotaError({ code: 22 })).toBe(true);
  });

  it('Dexie 包装后外层是普通 Error、inner 保留配额错误时仍能识别', () => {
    const inner = new DOMException('quota', 'QuotaExceededError');
    const wrapped = Object.assign(new Error('Dexie write failed'), { inner });
    expect(isQuotaError(wrapped)).toBe(true);
  });

  it('非配额类错误不拦截', () => {
    expect(isQuotaError(new Error('其他错误'))).toBe(false);
    expect(isQuotaError('quota')).toBe(false);
    expect(isQuotaError(null)).toBe(false);
  });
});

describe('quota 产物版本淘汰', () => {
  it('淘汰最旧会话产物的最旧中间版本，保留首版与当前版', () => {
    const payload = {
      state: {
        conversations: [
          { id: 'old', updatedAt: 1, artifacts: [chain('a', 5)] },
          { id: 'new', updatedAt: 9, artifacts: [chain('b', 5)] },
        ],
      },
    };

    expect(dropOneVersion(payload)).toBe(true);

    const oldVersions = payload.state.conversations[0].artifacts[0].versions!;
    const newVersions = payload.state.conversations[1].artifacts[0].versions!;
    expect(oldVersions.length).toBeLessThan(5);
    expect(oldVersions[0].seq).toBe(1);
    expect(oldVersions[oldVersions.length - 1].seq).toBe(5);
    // 会话列表其他内容未丢失，较新的会话暂不被淘汰
    expect(payload.state.conversations).toHaveLength(2);
    expect(newVersions).toHaveLength(5);
  });

  it('只要还能淘汰就继续淘汰；只剩首版与当前版时返回 false', () => {
    const payload = {
      state: {
        conversations: [{ id: 'c1', updatedAt: 1, artifacts: [chain('a', 5)] }],
      },
    };

    let dropped = 0;
    while (dropOneVersion(payload)) dropped++;

    expect(dropped).toBe(3);
    const versions = payload.state.conversations[0].artifacts[0].versions!;
    expect(versions.map((v) => v.seq)).toEqual([1, 5]);
  });

  it('无会话或无产物时返回 false', () => {
    expect(dropOneVersion({})).toBe(false);
    expect(dropOneVersion({ state: {} })).toBe(false);
    expect(dropOneVersion({ state: { conversations: [{ updatedAt: 1 }] } })).toBe(false);
  });
});
