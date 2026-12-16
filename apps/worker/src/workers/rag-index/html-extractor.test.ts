import { describe, it, expect } from 'vitest';
import { AntiCrawlDetectedError, extractContentFromHtml } from './html-extractor';
import { DocumentParseError } from './parser';

describe('HTML 网页与微信文章提纯降噪器 (TC02 & TC03)', () => {
  describe('TC02: 微信公众号文章专用 DOM 提取与图片转换', () => {
    const sampleWechatHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <title>微信旧标头</title>
        </head>
        <body id="activity-detail">
          <div class="rich_media_header">
            <h1 class="rich_media_title" id="activity-name">深度解析：AI 聚合架构最佳实践</h1>
            <div id="meta_content" class="rich_media_meta_list">
              <span id="js_name" class="rich_media_meta rich_media_meta_text">技术架构团队</span>
            </div>
          </div>
          <div class="rich_media_content" id="js_content">
            <p>在本文中，我们将深入探讨现代企业 RAG 系统的构建与落地方案。</p>
            <p>
              <img data-src="https://mmbiz.qpic.cn/mmbiz_png/abc12345/0?wx_fmt=png" alt="架构流程图" />
            </p>
            <h2>一、核心设计原则</h2>
            <p>采用分层架构设计，确保核心链路高内聚低耦合。</p>
            <div id="js_profile_qrcode">请长按识别二维码关注公众号</div>
          </div>
          <div class="rich_media_area_extra">底部其他广告推荐与版权信息</div>
        </body>
      </html>
    `;

    it('断言 1: 正确提取微信文章标题并剥离二维码关注噪音', () => {
      const result = extractContentFromHtml(sampleWechatHtml, 'https://mp.weixin.qq.com/s/sample_article_123');
      expect(result.title).toBe('深度解析：AI 聚合架构最佳实践');
      expect(result.markdown).toContain('在本文中，我们将深入探讨现代企业 RAG 系统的构建与落地方案。');
      expect(result.markdown).toContain('一、核心设计原则');
      expect(result.markdown).not.toContain('请长按识别二维码关注公众号');
      expect(result.markdown).not.toContain('底部其他广告推荐与版权信息');
    });

    it('断言 2: 将微信 data-src 懒加载图片转换为标准 Markdown 图片', () => {
      const result = extractContentFromHtml(sampleWechatHtml, 'https://mp.weixin.qq.com/s/sample_article_123');
      expect(result.markdown).toMatch(/!\[(.*?)\]\(https:\/\/mmbiz\.qpic\.cn\/mmbiz_png\/abc12345\/0\?wx_fmt=png\)/);
    });
  });

  describe('TC03: 通用网页 Readability 降噪提纯与异常状态兜底', () => {
    const sampleBlogHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>技术周刊 - 云原生与分布式数据库设计精要</title>
        </head>
        <body>
          <header>
            <nav>
              <ul>
                <li><a href="/">首页</a></li>
                <li><a href="/login">登录注册</a></li>
              </ul>
            </nav>
          </header>
          <aside class="sidebar-ads">
            <div>最新特惠云服务器 99 元起！点击购买</div>
          </aside>
          <main>
            <article>
              <h1>云原生与分布式数据库设计精要</h1>
              <p>分布式数据库在海量数据分析场景下有着广泛的应用，其一致性协议与高可用方案至关重要。</p>
              <p>我们将重点分析 Raft 协议在分布式选主与日志同步过程中的网络边界处理。</p>
              <p>通过多副本地理分布容灾，可以确保金融级交易系统在单机房断电情况下平滑切换零丢数据。</p>
            </article>
          </main>
          <footer>
            <p>Copyright 2026 技术周刊团队保留所有权利。ICP备案号：京ICP备12345678号</p>
          </footer>
        </body>
      </html>
    `;

    it('断言 1: 通用技术博客剥离导航、页脚与广告，提纯主体 Markdown', () => {
      const result = extractContentFromHtml(sampleBlogHtml, 'https://example.com/blog/distributed-db');
      expect(result.title).toContain('云原生与分布式数据库');
      expect(result.markdown).toContain('分布式数据库在海量数据分析场景下有着广泛的应用');
      expect(result.markdown).toContain('Raft 协议');
      expect(result.markdown).not.toContain('首页');
      expect(result.markdown).not.toContain('登录注册');
      expect(result.markdown).not.toContain('最新特惠云服务器');
      expect(result.markdown).not.toContain('京ICP备12345678号');
    });

    it('断言 2: 提取文本过短或正文为空时，抛出 DocumentParseError 致命中文异常', () => {
      const emptyHtml = `<html><head><title>空白页</title></head><body><div>404 Not Found</div></body></html>`;
      expect(() => {
        extractContentFromHtml(emptyHtml, 'https://example.com/empty');
      }).toThrowError(DocumentParseError);

      try {
        extractContentFromHtml(emptyHtml, 'https://example.com/empty');
      } catch (err) {
        expect(err).toBeInstanceOf(DocumentParseError);
        expect((err as DocumentParseError).isFatal).toBe(true);
        expect((err as Error).message).toContain('网页正文提取失败或内容过短');
      }
    });
  });

  describe('TC04: 微信公众号验证拦截、小绿书图文、小红书 __INITIAL_STATE__ 与知乎 #js-initialData 提取', () => {
    it('微信公众号命中「环境异常 / 去验证」时抛出 AntiCrawlDetectedError 触发降级', () => {
      const verifyHtml = `
        <!DOCTYPE html>
        <html>
          <head><title>微信公众平台</title></head>
          <body>
            <div class="weui-msg"><h2>环境异常</h2><p>当前环境异常，完成验证后即可继续访问</p><a id="js_verify">去验证</a></div>
            <script>var cgi = 'wappoc_appmsgcaptcha';</script>
          </body>
        </html>
      `;
      expect(() =>
        extractContentFromHtml(verifyHtml, 'https://mp.weixin.qq.com/s/test_verify')
      ).toThrowError(AntiCrawlDetectedError);
    });

    it('微信公众号小绿书缺乏 #js_content 时，从 content_noencode 与 picture_page_info_list 补全图文', () => {
      const greenBookHtml = `
        <!DOCTYPE html>
        <html>
          <head>
            <meta property="og:title" content="AI 提示词工程图解清单" />
            <meta property="og:description" content="一份适用于日常研发的系统化提示词模板合集。" />
          </head>
          <body>
            <script>
              var title = 'AI 提示词工程图解清单';
              var content_noencode = JsDecode('这一组工程化提示词模板涵盖需求拆解、架构评审、代码纠偏与自动化验收四大环节，建议直接收藏复用。\\n包含六个常用核心骨架，开箱即用。');
              var picture_page_info_list = [
                { cdn_url: 'https://mmbiz.qpic.cn/mmbiz_jpg/pic1/0?wx_fmt=jpeg' },
                { cdn_url: 'https://mmbiz.qpic.cn/mmbiz_jpg/pic2/0?wx_fmt=jpeg' }
              ];
            </script>
          </body>
        </html>
      `;
      const res = extractContentFromHtml(greenBookHtml, 'https://mp.weixin.qq.com/s/green_book_1');
      expect(res.platform).toBe('wechat');
      expect(res.title).toBe('AI 提示词工程图解清单');
      expect(res.markdown).toContain('需求拆解、架构评审');
      expect(res.imageUrls).toEqual([
        'https://mmbiz.qpic.cn/mmbiz_jpg/pic1/0?wx_fmt=jpeg',
        'https://mmbiz.qpic.cn/mmbiz_jpg/pic2/0?wx_fmt=jpeg',
      ]);
    });

    it('小红书无 Cookie HTML 静态安全解析 window.__INITIAL_STATE__（清洗 undefined）并输出正文与配图', () => {
      const xhsHtml = `
        <!DOCTYPE html>
        <html>
          <head><title>小红书笔记</title></head>
          <body>
            <script>
              window.__INITIAL_STATE__={"user":{"loggedIn":false,"extra":undefined},"note":{"noteDetailMap":{"66abc123":{"note":{"noteId":"66abc123","title":"Claude Code 工作流实战笔记","desc":"把需求先拆成规格文档再交给编码代理执行，能把返工率压低 80% 以上。附完整检查清单与模板目录，适合中大型全栈仓库日常开发。","user":{"nickname":"效率实验室"},"tagList":[{"name":"ClaudeCode"},{"name":"AI编程"}],"imageList":[{"urlDefault":"http://sns-img-qc.xhscdn.com/note1.jpg"},{"urlDefault":"https://sns-img-qc.xhscdn.com/note2.jpg"}]}}}}};
            </script>
          </body>
        </html>
      `;
      const res = extractContentFromHtml(xhsHtml, 'https://www.xiaohongshu.com/explore/66abc123');
      expect(res.platform).toBe('xiaohongshu');
      expect(res.title).toBe('Claude Code 工作流实战笔记');
      expect(res.markdown).toContain('作者：效率实验室');
      expect(res.markdown).toContain('#ClaudeCode');
      expect(res.markdown).toContain('返工率压低 80% 以上');
      expect(res.imageUrls).toEqual([
        'https://sns-img-qc.xhscdn.com/note1.jpg',
        'https://sns-img-qc.xhscdn.com/note2.jpg',
      ]);
    });

    it('知乎 HTML 从 #js-initialData 提取专栏正文，遇 40362 风控抛出 AntiCrawlDetectedError', () => {
      const zhihuHtml = `
        <!DOCTYPE html>
        <html>
          <head><title>知乎专栏</title></head>
          <body>
            <script id="js-initialData" type="text/json">${JSON.stringify({
              initialState: {
                entities: {
                  articles: {
                    '2024962102616408173': {
                      title: 'Claude Code 保姆级指南：20 个实用技巧',
                      content:
                        '<p>熟练使用工作区上下文裁剪与分层验证流水线，可以让大仓库下的代码变更稳定通过自动化测试与门禁检查。</p><p>第二部分介绍并行多终端协作技巧。</p>',
                    },
                  },
                },
              },
            })}</script>
          </body>
        </html>
      `;
      const okRes = extractContentFromHtml(
        zhihuHtml,
        'https://zhuanlan.zhihu.com/p/2024962102616408173'
      );
      expect(okRes.platform).toBe('zhihu');
      expect(okRes.title).toBe('Claude Code 保姆级指南：20 个实用技巧');
      expect(okRes.markdown).toContain('分层验证流水线');

      const blockedZhihu = '{"error":{"message":"您当前请求存在异常，暂时限制本次访问。","code":40362}}';
      expect(() =>
        extractContentFromHtml(blockedZhihu, 'https://zhuanlan.zhihu.com/p/2024962102616408173')
      ).toThrowError(AntiCrawlDetectedError);
    });
  });
});
