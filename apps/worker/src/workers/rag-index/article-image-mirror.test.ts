import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { LocalStorageProvider, type StorageProvider } from '@repo/storage';
import { mirrorArticleImagesToStorage, shouldMirrorArticleImageUrl } from './article-image-mirror';

/** 生成带 PNG 魔数的最小合法图片字节（>= 256 字节） */
function makePngBytes(size = 512, seedByte = 0x41): Buffer {
  const buf = Buffer.alloc(size, seedByte);
  // PNG 魔数头
  buf[0] = 0x89;
  buf[1] = 0x50;
  buf[2] = 0x4e;
  buf[3] = 0x47;
  buf[4] = 0x0d;
  buf[5] = 0x0a;
  buf[6] = 0x1a;
  buf[7] = 0x0a;
  return buf;
}

describe('文章配图持久化转存器与本地空目录清理 (方案 3)', () => {
  it('识别高防盗链图床域名，非高防站点普通外链不浪费对象存储空间', () => {
    expect(shouldMirrorArticleImageUrl('https://mmbiz.qpic.cn/mmbiz_png/abc/0?wx_fmt=png', 'generic')).toBe(true);
    expect(shouldMirrorArticleImageUrl('https://sns-img-qc.xhscdn.com/card.jpg', 'generic')).toBe(true);
    expect(shouldMirrorArticleImageUrl('https://picx.zhimg.com/v2-demo.png', 'generic')).toBe(true);
    expect(shouldMirrorArticleImageUrl('https://cdn.example.com/avatar.png', 'wechat')).toBe(false);
    expect(shouldMirrorArticleImageUrl('https://cdn.example.com/diagram.png', 'generic')).toBe(false);
  });

  it('转存微信配图至 @repo/storage 并改写 Markdown 为认证路径，保留非图片外链及去重上传', async () => {
    const uploads: Array<{ key: string; bytes: number; contentType?: string }> = [];
    const fakeStorage: Pick<StorageProvider, 'upload'> = {
      upload: vi.fn(async (key, data, contentType) => {
        uploads.push({ key, bytes: data.length, contentType });
        return `/${key}`;
      }),
    };

    const pngA = makePngBytes(600, 0x11);
    const pngB = makePngBytes(700, 0x22);
    const guardedFetchFn = vi.fn(async (url: string) => {
      if (url.includes('img-a')) {
        return {
          status: 200,
          finalUrl: url,
          contentType: 'image/png',
          text: '',
          buffer: pngA,
          isTruncated: false,
        };
      }
      if (url.includes('img-html-trap')) {
        return {
          status: 200,
          finalUrl: url,
          contentType: 'image/png',
          text: '<html><body>403 Forbidden</body></html>',
          buffer: Buffer.from(`<!doctype html><html><body>${'Forbidden '.repeat(40)}</body></html>`),
          isTruncated: false,
        };
      }
      return {
        status: 200,
        finalUrl: url,
        contentType: 'image/png',
        text: '',
        buffer: pngB,
        isTruncated: false,
      };
    });

    const markdown = [
      '# 测试微信文章',
      '[查看原文](https://mp.weixin.qq.com/s/test_1)',
      '![图1](https://mmbiz.qpic.cn/img-a)',
      '![图1重复](https://mmbiz.qpic.cn/img-a)',
      '![拦截陷阱](https://mmbiz.qpic.cn/img-html-trap)',
      '![图2](https://mmbiz.qpic.cn/img-b)',
    ].join('\n\n');

    const res = await mirrorArticleImagesToStorage({
      markdown,
      storageKey: 'docs/u1/url-100-abc/v1/content.md',
      storage: fakeStorage,
      platform: 'wechat',
      guardedFetchFn: guardedFetchFn as never,
    });

    // img-a 去重只上传 1 次；img-html-trap 被 HTML 魔数拦截不污染存储；共上传 2 张
    expect(res.storedAssetKeys).toHaveLength(2);
    expect(uploads).toHaveLength(2);
    expect(res.storedAssetKeys[0]).toMatch(/^docs\/u1\/url-100-abc\/v1\/assets\/img-1-[0-9a-f]{8}\.png$/);
    expect(res.markdown).toContain('[查看原文](https://mp.weixin.qq.com/s/test_1)');
    expect(res.markdown).toContain(
      `/api/knowledge-bases/assets?key=${encodeURIComponent(res.storedAssetKeys[0]!)}`
    );
    // 被拦截的图保留原 URL（不删图、不中断入库）
    expect(res.markdown).toContain('![拦截陷阱](https://mmbiz.qpic.cn/img-html-trap)');
  });

  it('严格遵守单篇总大小上限与单图体积上限，超出部分跳过转存', async () => {
    const fakeStorage: Pick<StorageProvider, 'upload'> = {
      upload: vi.fn(async (key) => `/${key}`),
    };

    const bigImg = makePngBytes(1500, 0x33);
    const hugeImg = makePngBytes(3000, 0x44);
    const guardedFetchFn = vi.fn(async (url: string) => ({
      status: 200,
      finalUrl: url,
      contentType: 'image/png',
      text: '',
      buffer: url.includes('huge') ? hugeImg : bigImg,
      isTruncated: false,
    }));

    const md = [
      '![超大](https://mmbiz.qpic.cn/huge)',
      '![图1](https://mmbiz.qpic.cn/p1)',
      '![图2](https://mmbiz.qpic.cn/p2)',
    ].join('\n');

    const res = await mirrorArticleImagesToStorage({
      markdown: md,
      storageKey: 'docs/u1/url-200-def/v1/content.md',
      storage: fakeStorage,
      platform: 'wechat',
      guardedFetchFn: guardedFetchFn as never,
      maxBytesPerImage: 2000,
      maxTotalBytes: 2000,
    });

    // 超大图 huge (>2000) 跳过；p1 (1500) 上传；p2 (1500+1500 > 2000) 跳过
    expect(res.storedAssetKeys).toHaveLength(1);
    expect(res.totalBytes).toBe(1500);
    expect(res.markdown).toContain('https://mmbiz.qpic.cn/huge');
    expect(res.markdown).toContain('https://mmbiz.qpic.cn/p2');
  });

  it('LocalStorageProvider.delete 删除文件后逐级回收已变空的子目录，并保留根目录', async () => {
    const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'ai-storage-reclaim-'));
    try {
      const local = new LocalStorageProvider(tmpBase);
      const mdKey = 'docs/u1/url-999-xyz/v1/content.md';
      const imgKey = 'docs/u1/url-999-xyz/v1/assets/img-1-deadbeef.png';

      await local.upload(mdKey, Buffer.from('# 标题\n正文'));
      await local.upload(imgKey, makePngBytes(300));

      expect(existsSync(path.join(tmpBase, imgKey))).toBe(true);
      await local.delete(mdKey);
      // 此时 assets 目录还存在因为有图片，v1 目录还非空
      expect(existsSync(path.join(tmpBase, 'docs/u1/url-999-xyz/v1/assets'))).toBe(true);

      await local.delete(imgKey);
      // 全部文件清理后，assets / v1 / url-999-xyz / u1 / docs 空目录均应被回收，根目录保留
      expect(existsSync(path.join(tmpBase, 'docs'))).toBe(false);
      expect(existsSync(tmpBase)).toBe(true);
    } finally {
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});
