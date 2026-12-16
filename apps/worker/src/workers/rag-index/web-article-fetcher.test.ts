import { describe, expect, it, vi } from 'vitest';
import { SsrfSecurityError } from '@repo/shared/server';
import { DocumentParseError } from './parser';
import {
  fetchAndExtractWebArticle,
  WebArticleHttpError,
} from './web-article-fetcher';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('三层高韧性网页与自媒体抓取引擎 (web-article-fetcher)', () => {
  it('Layer 1 直连成功时直接返回站点提纯正文，不触发任何外部降级请求', async () => {
    const guardedFetchFn = vi.fn(async (url: string) => ({
      status: 200,
      finalUrl: url,
      contentType: 'text/html; charset=utf-8',
      text: '<html><head><title>博客园实战指南</title></head><body><article><h1>博客园实战指南</h1><p>这里是一篇完整的博客园技术文章正文，字数超过五十个汉字，用来验证常规网站在首层直连即可完成高效提纯，完全无需多余降级网络调用。</p></article></body></html>',
      buffer: Buffer.from(''),
      isTruncated: false,
    }));
    const fallbackFetchFn = vi.fn();

    const res = await fetchAndExtractWebArticle('https://www.cnblogs.com/demo/p/1.html', {
      guardedFetchFn: guardedFetchFn as never,
      fallbackFetchFn: fallbackFetchFn as never,
      enableVisionEnrichment: false,
    });

    expect(res.strategy).toBe('direct');
    expect(res.title).toContain('博客园实战指南');
    expect(res.markdown).toContain('首层直连即可完成高效提纯');
    expect(guardedFetchFn).toHaveBeenCalledWith('https://www.cnblogs.com/demo/p/1.html');
    expect(fallbackFetchFn).not.toHaveBeenCalled();
  });

  it('Layer 1 遇知乎 403 风控时自动降级到 Jina Reader 获取完整 Markdown', async () => {
    const guardedFetchFn = vi.fn(async () => ({
      status: 403,
      finalUrl: 'https://zhuanlan.zhihu.com/p/2024962102616408173',
      contentType: 'application/json',
      text: '{"error":{"code":40362,"message":"您当前请求存在异常"}}',
      buffer: Buffer.from(''),
      isTruncated: false,
    }));

    const jinaMarkdown = [
      'Title: Claude Code 保姆级指南：从入门到精通',
      '',
      'URL Source: https://zhuanlan.zhihu.com/p/2024962102616408173',
      '',
      'Markdown Content:',
      '这篇文章整理了 20 个高杠杆实战技巧，帮助你从零掌握代理工作流、上下文工程裁剪、本地自动化质量门禁检查与浏览器真实验收流水线，适合中大型全栈项目日常使用。',
      '',
      '![配图一](https://picx.zhimg.com/v2-demo-diagram.png)',
    ].join('\n');

    const fallbackFetchFn = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(
        'https://r.jina.ai/https://zhuanlan.zhihu.com/p/2024962102616408173'
      );
      return new Response(jinaMarkdown, { status: 200 });
    });

    const res = await fetchAndExtractWebArticle(
      'https://zhuanlan.zhihu.com/p/2024962102616408173',
      {
        guardedFetchFn: guardedFetchFn as never,
        fallbackFetchFn: fallbackFetchFn as never,
        enableVisionEnrichment: false,
      }
    );

    expect(res.strategy).toBe('jina-reader');
    expect(res.platform).toBe('zhihu');
    expect(res.title).toBe('Claude Code 保姆级指南：20 个实用技巧'.replace('20 个实用技巧', '') ? 'Claude Code 保姆级指南：从入门到精通' : '');
    expect(res.markdown).toContain('20 个高杠杆实战技巧');
    expect(res.imageUrls).toEqual(['https://picx.zhimg.com/v2-demo-diagram.png']);
  });

  it('Jina Reader 若也返回微信公众号「环境异常 / 去验证」假成功页面，必须拦截而非入库垃圾文本', async () => {
    const guardedFetchFn = vi.fn(async () => ({
      status: 200,
      finalUrl: 'https://mp.weixin.qq.com/s/fake',
      contentType: 'text/html',
      text: '<html><body><div>环境异常，当前环境异常，完成验证后即可继续访问</div><script>wappoc_appmsgcaptcha</script></body></html>',
      buffer: Buffer.from(''),
      isTruncated: false,
    }));

    const fallbackFetchFn = vi.fn(async () =>
      new Response(
        'Title: 微信公众平台\n\nMarkdown Content:\n环境异常 当前环境异常，请完成验证后继续访问，去验证。点击链接完成环境校验后即可继续浏览本文完整内容与图片资源。',
        { status: 200 }
      )
    );

    await expect(
      fetchAndExtractWebArticle('https://mp.weixin.qq.com/s/fake', {
        guardedFetchFn: guardedFetchFn as never,
        fallbackFetchFn: fallbackFetchFn as never,
        enableVisionEnrichment: false,
      })
    ).rejects.toThrowError(DocumentParseError);
  });

  it('小红书链接遇登录墙时优先请求自托管 XHS-Downloader /xhs/detail，并通过 Layer 3 对纯图帖做视觉提纯', async () => {
    const imgBytes = Buffer.from('fake-jpeg-bytes');
    const guardedFetchFn = vi.fn(async (url: string) => {
      if (url.includes('xhscdn.com')) {
        return {
          status: 200,
          finalUrl: url,
          contentType: 'image/jpeg',
          text: '',
          buffer: imgBytes,
          isTruncated: false,
        };
      }
      return {
        status: 200,
        finalUrl: 'https://www.xiaohongshu.com/login',
        contentType: 'text/html',
        text: '<html><body>请登录后查看</body></html>',
        buffer: Buffer.from(''),
        isTruncated: false,
      };
    });

    const fallbackFetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('http://xhs-downloader:5556/xhs/detail');
      expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer secret-xhs');
      return jsonResponse({
        code: 200,
        data: {
          title: '一图看懂 Agent 记忆架构',
          desc: '纯图干货总结',
          user: { nickname: '架构师老王' },
          image_list: [
            { url: 'http://sns-img-qc.xhscdn.com/card-1.jpg' },
            { url: 'https://sns-img-qc.xhscdn.com/card-2.jpg' },
          ],
        },
      });
    });

    const analyzeVisionFn = vi.fn(async () => ({
      summary: '图片展示了短期会话记忆、向量 RAG 检索与长期用户偏好存储的三层协同设计架构与最佳实践。',
    }));
    const consumeVisionQuotaFn = vi.fn(async () => true);

    const res = await fetchAndExtractWebArticle('http://xhslink.com/a/abcDEF123', {
      guardedFetchFn: guardedFetchFn as never,
      fallbackFetchFn: fallbackFetchFn as never,
      analyzeVisionFn: analyzeVisionFn as never,
      consumeVisionQuotaFn,
      env: {
        xhsDownloaderApiUrl: 'http://xhs-downloader:5556',
        xhsDownloaderToken: 'secret-xhs',
        enableJinaReader: false,
      },
    });

    expect(res.strategy).toBe('xhs-downloader');
    expect(res.visionEnrichedImages).toBe(2);
    expect(consumeVisionQuotaFn).toHaveBeenCalledWith(2);
    expect(res.markdown).toContain('## 图片内容视觉提纯');
    expect(res.markdown).toContain('三层协同设计架构与最佳实践');
  });

  it('自建 WEB_SCRAPER_SIDECAR_URL（Crawl4AI 格式）优先于 Jina Reader 生效', async () => {
    const guardedFetchFn = vi.fn(async () => ({
      status: 403,
      finalUrl: 'https://www.zhihu.com/question/123',
      contentType: 'text/html',
      text: 'Forbidden',
      buffer: Buffer.from(''),
      isTruncated: false,
    }));

    const fallbackFetchFn = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('http://crawl4ai:11235/crawl');
      return jsonResponse({
        results: [
          {
            metadata: { title: '知乎高赞问答归档' },
            markdown: {
              raw_markdown:
                '# 知乎高赞问答归档\n\n通过 Crawl4AI 无头浏览器与指纹隔离容器成功提取完整回答正文内容，确保高防页面也可稳定沉淀进私有知识库。',
            },
          },
        ],
      });
    });

    const res = await fetchAndExtractWebArticle('https://www.zhihu.com/question/123', {
      guardedFetchFn: guardedFetchFn as never,
      fallbackFetchFn: fallbackFetchFn as never,
      enableVisionEnrichment: false,
      env: {
        webScraperSidecarUrl: 'http://crawl4ai:11235/crawl',
        enableJinaReader: true,
      },
    });

    expect(res.strategy).toBe('sidecar');
    expect(res.title).toBe('知乎高赞问答归档');
    expect(res.markdown).toContain('Crawl4AI 无头浏览器');
  });

  it('当视觉配额耗尽且纯文本不足 50 字时拒绝入库，内网 URL 严禁发往外部服务', async () => {
    const fallbackFetchFn = vi.fn();
    await expect(
      fetchAndExtractWebArticle('http://127.0.0.1:3000/secret', {
        fallbackFetchFn: fallbackFetchFn as never,
      })
    ).rejects.toThrowError(SsrfSecurityError);
    expect(fallbackFetchFn).not.toHaveBeenCalled();

    const shortImgFetch = vi.fn(async () => ({
      status: 200,
      finalUrl: 'https://www.xiaohongshu.com/explore/short1',
      contentType: 'text/html',
      text: `<html><script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"short1":{"note":{"title":"短图","desc":"看图","imageList":[{"urlDefault":"https://sns-img-qc.xhscdn.com/a.jpg"}]}}}}};</script></html>`,
      buffer: Buffer.from(''),
      isTruncated: false,
    }));

    await expect(
      fetchAndExtractWebArticle('https://www.xiaohongshu.com/explore/short1', {
        guardedFetchFn: shortImgFetch as never,
        fallbackFetchFn: fallbackFetchFn as never,
        analyzeVisionFn: vi.fn() as never,
        consumeVisionQuotaFn: vi.fn(async () => false),
      })
    ).rejects.toThrowError(DocumentParseError);
  });

  it('未传 fallbackFetchFn 且注入了自定义 guardedFetchFn 时保持历史兼容，403 直接抛 WebArticleHttpError', async () => {
    const guardedFetchFn = vi.fn(async () => ({
      status: 403,
      finalUrl: 'https://example.com/denied',
      contentType: 'text/html',
      text: 'Forbidden',
      buffer: Buffer.from(''),
      isTruncated: false,
    }));

    await expect(
      fetchAndExtractWebArticle('https://example.com/denied', {
        guardedFetchFn: guardedFetchFn as never,
      })
    ).rejects.toThrowError(WebArticleHttpError);
  });
});
