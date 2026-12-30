import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, createEvent, waitFor } from '@testing-library/react';
import React from 'react';
import type { DocumentPreviewData } from '@/lib/rag/document-preview-contract';
import { DocumentPreviewDrawer, type DocumentPreviewDrawerProps } from './document-preview-drawer';

// 替换认证请求
const mockFetchWithAuth = vi.fn();
vi.mock('@/lib/api/client', () => ({
  fetchWithAuth: (...args: any[]) => mockFetchWithAuth(...args),
}));

// 替换 file-saver，验证同源下载经认证请求后由浏览器保存
const mockSaveAs = vi.hoisted(() => vi.fn());
vi.mock('file-saver', () => ({
  saveAs: mockSaveAs,
}));

// 替换 sonner，验证下载失败的用户可见提示
const mockToastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({
  toast: { error: mockToastError },
}));

// 替换代码块组件
vi.mock('@/components/chat/code-block', () => ({
  CodeBlock: ({ language, children }: any) => (
    <pre data-testid="mock-code-block" data-language={language}>
      {children}
    </pre>
  ),
}));

/** 构造最终 DTO；默认是一篇 ready Markdown */
function createPreviewData(overrides: Partial<DocumentPreviewData> = {}): DocumentPreviewData {
  return {
    id: 'doc_1',
    name: '测试文档.md',
    version: 1,
    chunkCount: 2,
    status: 'ready',
    errorMessage: null,
    sourceFormat: 'md',
    renderMode: 'markdown',
    content: '',
    chunks: [],
    originalUrl: null,
    sourceType: 'file',
    sourceUrl: null,
    ...overrides,
  };
}

function mockPreviewSuccess(data: DocumentPreviewData) {
  mockFetchWithAuth.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ success: true, data }),
  });
}

function mockPreviewFailure(error: string) {
  mockFetchWithAuth.mockResolvedValueOnce({
    ok: false,
    json: async () => ({ success: false, error }),
  });
}

function renderDrawer(props: Partial<DocumentPreviewDrawerProps> = {}) {
  return render(
    <DocumentPreviewDrawer
      open={true}
      onOpenChange={vi.fn()}
      knowledgeBaseId="kb_1"
      documentId="doc_1"
      {...props}
    />
  );
}

describe('DocumentPreviewDrawer 组件', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('open=false 时不渲染抽屉正文', () => {
    renderDrawer({ open: false, documentName: '测试文档.md', documentVersion: 1 });

    expect(screen.queryByTestId('document-preview-drawer-content')).not.toBeInTheDocument();
  });

  it('open=true 时展示加载状态，随后渲染文档标题与 Markdown 正文', async () => {
    mockPreviewSuccess(
      createPreviewData({
        name: '测试文档.md',
        chunkCount: 8,
        content: '# 知识库设计\n\n这是用于测试文档预览的正文内容。',
      })
    );

    renderDrawer({ documentName: '测试文档.md', documentVersion: 1 });

    // 验证调用了正确的获取接口（工单 08：显式透传 ?version=N）
    expect(mockFetchWithAuth).toHaveBeenCalledWith('/api/knowledge-bases/kb_1/documents/doc_1/content?version=1');

    // 验证标题与元信息最终呈现
    await waitFor(() => {
      expect(screen.getByText('测试文档.md')).toBeInTheDocument();
      expect(screen.getByText(/v1/)).toBeInTheDocument();
      expect(screen.getByText(/8.*切片/)).toBeInTheDocument();
      expect(screen.getByText('知识库设计')).toBeInTheDocument();
    });
  });

  it('TC09-1 DOCX 徽标与源资产下载语义', async () => {
    const originalUrl = 'https://storage.example.com/failed.docx?token=abc';
    const externalUrl = 'https://example.com/quarterly-report';
    mockPreviewSuccess(
      createPreviewData({
        id: 'doc_failed',
        name: '损坏文档.docx',
        chunkCount: null,
        status: 'failed',
        errorMessage: 'DOCX 文件结构损坏，无法完成解析',
        sourceFormat: 'docx',
        renderMode: undefined,
        content: '',
        chunks: [],
        originalUrl,
        sourceUrl: externalUrl,
      })
    );

    renderDrawer({
      documentId: 'doc_failed',
      documentName: '损坏文档.docx',
      initialStatus: 'failed',
      initialErrorMessage: 'DOCX 文件结构损坏，无法完成解析',
    });

    await waitFor(() => {
      expect(screen.getByText('文档解析或切片失败')).toBeInTheDocument();
      expect(screen.getByText('DOCX 文件结构损坏，无法完成解析')).toBeInTheDocument();
      const formatBadge = screen.getByTestId('document-format-badge');
      expect(formatBadge).toHaveTextContent('Word');
      expect(formatBadge).toHaveClass('rounded-full');
      expect(formatBadge).toHaveClass('text-xs');
      // 徽标不得位于 <p> 内，避免 div 徽章制造非法 DOM
      expect(formatBadge.closest('p')).toBeNull();
      expect(screen.queryByText('Markdown')).not.toBeInTheDocument();
      expect(screen.queryByText(/个切片/)).not.toBeInTheDocument();

      const downloadLink = screen.getByTestId('document-download-link');
      expect(downloadLink).toHaveAttribute('href', originalUrl);
      expect(downloadLink).not.toHaveAttribute('href', externalUrl);
      expect(downloadLink).toHaveTextContent('下载原文件');
      // 窄屏隐藏可见文案时，中文可访问名仍可朗读
      expect(downloadLink).toHaveAttribute('aria-label', '下载原文件');
      expect(downloadLink).toHaveAttribute('title', '下载原文件');
      expect(downloadLink).toHaveClass('min-h-[44px]');
      expect(downloadLink).toHaveClass('min-w-[44px]');
    });
  });

  it('TC09-2 renderMode 驱动 PDF 切片与原版入口', async () => {
    const originalUrl = 'https://storage.example.com/test.pdf';
    mockPreviewSuccess(
      createPreviewData({
        id: 'doc_pdf',
        name: '产品白皮书.pdf',
        version: 2,
        chunkCount: 1,
        sourceFormat: 'pdf',
        renderMode: 'pdf-chunks',
        content: '连续全文不应作为 PDF 主视图',
        chunks: [
          {
            chunkIndex: 0,
            content: '第一页提取文本',
            headingPath: '第一章 架构设计',
            pageNumber: 1,
          },
        ],
        originalUrl,
      })
    );

    renderDrawer({
      documentId: 'doc_pdf',
      documentName: '产品白皮书.pdf',
      documentVersion: 2,
    });

    await waitFor(() => {
      expect(screen.getByText('产品白皮书.pdf')).toBeInTheDocument();
      expect(screen.getByText('第一页提取文本')).toBeInTheDocument();
      expect(screen.getByText('P1')).toBeInTheDocument();
      expect(screen.queryByText('连续全文不应作为 PDF 主视图')).not.toBeInTheDocument();

      const openPdfBtn = screen.getByText('查看原版 PDF');
      expect(openPdfBtn.closest('a')).toHaveAttribute('href', originalUrl);
      expect(openPdfBtn.closest('a')).toHaveAttribute('aria-label', '查看原版 PDF');
      expect(openPdfBtn.closest('a')).toHaveAttribute('title', '查看原版 PDF');
    });
  });

  it('TC09-3 chunks 优先并高亮 focusedAnchor', async () => {
    mockPreviewSuccess(
      createPreviewData({
        id: 'doc_md',
        name: '规格文档.md',
        chunkCount: 2,
        sourceFormat: 'md',
        renderMode: 'markdown',
        content: '完整连续全文不应作为主视图',
        chunks: [
          {
            chunkIndex: 0,
            content: '切片 0 的 Markdown 文本内容',
            headingPath: '第一节',
            pageNumber: null,
          },
          {
            chunkIndex: 1,
            content: '切片 1 的命中切片正文内容',
            headingPath: '第二节 重点',
            pageNumber: null,
          },
        ],
      })
    );

    renderDrawer({
      documentId: 'doc_md',
      documentName: '规格文档.md',
      documentVersion: 1,
      focusedAnchor: { chunkIndex: 1, headingPath: '第二节 重点' },
    });

    await waitFor(() => {
      expect(screen.getByText('规格文档.md')).toBeInTheDocument();
      expect(screen.getByText('切片 1 的命中切片正文内容')).toBeInTheDocument();
      expect(screen.queryByText('完整连续全文不应作为主视图')).not.toBeInTheDocument();
    });

    // Portal 挂载在 document.body 上，按切片索引断言高亮
    const chunk0 = document.querySelector('[data-chunk-index="0"]');
    const chunk1 = document.querySelector('[data-chunk-index="1"]');

    expect(chunk0).toBeInTheDocument();
    expect(chunk1).toBeInTheDocument();
    expect(chunk0).toHaveClass('border-border/50');
    expect(chunk0).not.toHaveClass('border-primary');
    expect(chunk1).toHaveClass('border-primary');
    expect(chunk1).toHaveClass('bg-primary/10');
  });

  it('TC09-4 null 切片计数不显零或旧值', async () => {
    mockPreviewSuccess(
      createPreviewData({
        id: 'doc_no_count',
        name: '无计数文档.md',
        chunkCount: null,
        status: 'ready',
        sourceFormat: 'md',
        renderMode: 'markdown',
        content: '正文可用但计数不适用。',
        chunks: [],
      })
    );

    renderDrawer({ documentId: 'doc_no_count', documentName: '无计数文档.md' });

    await waitFor(() => {
      expect(screen.getByText('无计数文档.md')).toBeInTheDocument();
      expect(screen.getByText('正文可用但计数不适用。')).toBeInTheDocument();
      expect(screen.queryByText(/个切片/)).not.toBeInTheDocument();
      expect(screen.queryByText('0 个切片')).not.toBeInTheDocument();
      expect(screen.queryByText('12 个切片')).not.toBeInTheDocument();
    });
  });

  it('TC09-5 外部原文与源资产下载链接不互换', async () => {
    const sourceUrl = 'https://mp.weixin.qq.com/s/article_target_123';
    const originalUrl = 'https://storage.example.com/url-abc/content.md?token=snapshot';
    mockPreviewSuccess(
      createPreviewData({
        id: 'doc_url',
        name: '微信架构深度实战.md',
        sourceType: 'url',
        sourceFormat: 'md',
        renderMode: 'markdown',
        content: '# 微信架构深度实战\n\n正文内容...',
        originalUrl,
        sourceUrl,
      })
    );

    renderDrawer({
      documentId: 'doc_url',
      documentName: '微信架构深度实战.md',
      sourceUrl,
    });

    await waitFor(() => {
      expect(screen.getByText('微信架构深度实战.md')).toBeInTheDocument();

      const sourceLink = screen.getByTestId('document-source-link');
      expect(sourceLink).toHaveAttribute('href', sourceUrl);
      expect(sourceLink).toHaveAttribute('target', '_blank');
      expect(sourceLink).toHaveAttribute('rel', 'noopener noreferrer');
      expect(sourceLink).toHaveTextContent('跳转原文');
      expect(sourceLink).toHaveAttribute('aria-label', '跳转原文');
      expect(sourceLink).toHaveAttribute('title', '跳转原文');

      const downloadLink = screen.getByTestId('document-download-link');
      expect(downloadLink).toHaveAttribute('href', originalUrl);
      expect(downloadLink).toHaveTextContent('下载原文件');
      expect(downloadLink).toHaveAttribute('aria-label', '下载原文件');

      expect(sourceLink).not.toHaveAttribute('href', originalUrl);
      expect(downloadLink).not.toHaveAttribute('href', sourceUrl);
    });
  });

  it('同源下载进行中禁用并显示加载，成功后恢复且不重复下载', async () => {
    const originalUrl = '/api/knowledge-bases/kb_1/documents/doc_1/download';
    const blob = new Blob(['源资产字节'], { type: 'application/octet-stream' });
    mockPreviewSuccess(
      createPreviewData({
        name: '季度报告.docx',
        sourceFormat: 'docx',
        renderMode: 'markdown',
        content: '# 季度报告',
        originalUrl,
      })
    );

    let resolveDownload: (response: unknown) => void = () => {};
    mockFetchWithAuth.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDownload = resolve;
        })
    );

    renderDrawer({ documentName: '季度报告.docx' });

    await waitFor(() => {
      expect(screen.getByText('季度报告.docx')).toBeInTheDocument();
    });

    const downloadLink = screen.getByTestId('document-download-link');
    fireEvent.click(downloadLink);

    await waitFor(() => {
      expect(screen.getByText('下载中')).toBeInTheDocument();
      expect(downloadLink).toHaveAttribute('aria-disabled', 'true');
      expect(downloadLink).toHaveAttribute('aria-busy', 'true');
      expect(downloadLink).toHaveAttribute('aria-label', '下载中');
      expect(downloadLink).toHaveClass('pointer-events-none');
    });

    // 进行中再次点击不得发起第二次下载
    fireEvent.click(downloadLink);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);

    resolveDownload({ ok: true, blob: async () => blob });

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenNthCalledWith(2, originalUrl);
      expect(mockSaveAs).toHaveBeenCalledWith(blob, '季度报告.docx');
      expect(screen.getByText('下载原文件')).toBeInTheDocument();
      expect(downloadLink).toHaveAttribute('aria-label', '下载原文件');
      expect(downloadLink).not.toHaveAttribute('aria-disabled', 'true');
      expect(downloadLink).not.toHaveClass('pointer-events-none');
    });

    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
    expect(mockSaveAs).toHaveBeenCalledTimes(1);
  });

  it('同源下载失败以中文 toast 提示并恢复可点击', async () => {
    const originalUrl = '/api/knowledge-bases/kb_1/documents/doc_1/download';
    mockPreviewSuccess(
      createPreviewData({
        name: '季度报告.docx',
        sourceFormat: 'docx',
        renderMode: 'markdown',
        content: '# 季度报告',
        originalUrl,
      })
    );
    mockFetchWithAuth.mockResolvedValueOnce({ ok: false, status: 503 });

    renderDrawer({ documentName: '季度报告.docx' });

    await waitFor(() => {
      expect(screen.getByText('季度报告.docx')).toBeInTheDocument();
    });

    const downloadLink = screen.getByTestId('document-download-link');
    fireEvent.click(downloadLink);

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith('下载失败（HTTP 503）');
      expect(screen.getByText('下载原文件')).toBeInTheDocument();
      expect(downloadLink).not.toHaveAttribute('aria-disabled', 'true');
    });

    expect(mockSaveAs).not.toHaveBeenCalled();
  });

  it('TC09-6 请求失败时不再回退展示聊天历史引用原文快照（ADR-0106）', async () => {
    mockPreviewFailure('文档已被删除或无权访问');

    renderDrawer({
      documentId: 'doc_deleted',
      documentName: '已删除文档.md',
      documentVersion: 1,
      fallbackSnippet: '这是当时问答时保存的切片快照正文内容。',
    });

    await waitFor(() => {
      expect(screen.queryByTestId('citation-snapshot-fallback')).not.toBeInTheDocument();
      expect(screen.queryByText(/这是当时问答时保存的切片快照正文内容/)).not.toBeInTheDocument();
      expect(screen.getByText('文档已被删除或无权访问')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /重新加载/ })).toBeInTheDocument();
    });
  });

  it('离线事件发生时立即隐藏已展开切片内容，并提示暂时无法核验而非已删除（ADR-0106）', async () => {
    mockPreviewSuccess(
      createPreviewData({
        id: 'doc_online',
        name: '在线核验文档.md',
        version: 1,
        chunkCount: 1,
        sourceFormat: 'md',
        renderMode: 'markdown',
        chunks: [
          {
            chunkIndex: 0,
            content: '必须被离线隐藏的引用片段正文',
            headingPath: '第一章',
            pageNumber: 1,
          },
        ],
      })
    );

    renderDrawer({
      documentId: 'doc_online',
      documentName: '在线核验文档.md',
      documentVersion: 1,
      fallbackSnippet: '离线时也不得展示的历史原文快照',
    });

    await waitFor(() => {
      expect(screen.getByText('必须被离线隐藏的引用片段正文')).toBeInTheDocument();
    });

    const originalOnLine = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    try {
      fireEvent(window, new Event('offline'));

      await waitFor(() => {
        expect(screen.queryByText('必须被离线隐藏的引用片段正文')).not.toBeInTheDocument();
        expect(screen.queryByText('离线时也不得展示的历史原文快照')).not.toBeInTheDocument();
        expect(screen.queryByText(/已被删除/)).not.toBeInTheDocument();
        expect(screen.getByText('暂时无法核验来源，请联网后重试')).toBeInTheDocument();
      });
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true });
    }
  });

  it('网络异常或请求超时时提示暂时无法核验且不误报已删除（ADR-0106）', async () => {
    mockFetchWithAuth.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    renderDrawer({
      documentId: 'doc_net_err',
      documentName: '网络异常文档.md',
      documentVersion: 1,
      fallbackSnippet: '超时也不得展示的原文快照',
    });

    await waitFor(() => {
      expect(screen.getByText('暂时无法核验来源，请联网后重试')).toBeInTheDocument();
      expect(screen.queryByText(/已被删除/)).not.toBeInTheDocument();
      expect(screen.queryByText('超时也不得展示的原文快照')).not.toBeInTheDocument();
    });
  });

  it('引用位置不明（缺少 documentVersion 或标记 unverifiable）时提示来源无法核验，不发起同名文档请求', async () => {
    renderDrawer({
      documentId: 'doc_missing_ver',
      documentName: '同名文档.md',
      documentVersion: 0,
      focusedAnchor: {
        chunkIndex: 0,
        headingPath: '概述',
        locatorStatus: 'unverifiable',
      } as DocumentPreviewDrawerProps['focusedAnchor'],
    });

    await waitFor(() => {
      expect(screen.getByText('来源无法核验')).toBeInTheDocument();
    });
    expect(mockFetchWithAuth).not.toHaveBeenCalled();
  });

  it('TC09-7 知识库请求失败显示错误与重新加载', async () => {
    mockPreviewFailure('文档已被删除或无权访问');

    renderDrawer({
      documentId: 'doc_err',
      documentName: '错误文档.md',
      documentVersion: 1,
    });

    await waitFor(() => {
      expect(screen.getByText('文档已被删除或无权访问')).toBeInTheDocument();
      expect(screen.getByText('重新加载')).toBeInTheDocument();
      expect(screen.queryByTestId('citation-snapshot-fallback')).not.toBeInTheDocument();
    });
  });

  it('TC10-1 DOCX 归一化披露', async () => {
    mockPreviewSuccess(
      createPreviewData({
        id: 'doc_docx',
        name: '季度报告.docx',
        sourceFormat: 'docx',
        renderMode: 'markdown',
        content: '# 季度报告\n\n归一化正文。',
      })
    );

    renderDrawer({ documentId: 'doc_docx', documentName: '季度报告.docx' });

    const notice = await screen.findByTestId('document-normalized-notice');
    expect(notice).toHaveTextContent('图片与原始版式可能未保留');
    expect(notice).toHaveTextContent('完整事实');
    expect(notice).toHaveTextContent('原件');
  });

  it('TC10-2 表格归一化披露决策表', async () => {
    const cases = [
      { id: 'doc_xlsx', name: '经营报表.xlsx', sourceFormat: 'xlsx' as const },
      { id: 'doc_csv', name: '明细.csv', sourceFormat: 'csv' as const },
    ];

    for (const testCase of cases) {
      mockPreviewSuccess(
        createPreviewData({
          id: testCase.id,
          name: testCase.name,
          sourceFormat: testCase.sourceFormat,
          renderMode: 'markdown',
          content: '# 表格正文\n\n归一化内容。',
        })
      );

      const { unmount } = renderDrawer({
        documentId: testCase.id,
        documentName: testCase.name,
      });

      const notice = await screen.findByTestId('document-normalized-notice');
      expect(notice).toHaveTextContent('可能未展示全部工作表、行或列');
      expect(notice).toHaveTextContent('完整事实');
      expect(notice).toHaveTextContent('原件');
      // 披露不虚构精确行列数
      expect(notice.textContent).not.toMatch(/\d/);

      unmount();
    }
  });

  it('TC10-3 其他格式与非 ready 不显示披露', async () => {
    const cases: Array<Partial<DocumentPreviewData>> = [
      {
        id: 'doc_md',
        name: '规范.md',
        sourceFormat: 'md',
        sourceType: 'file',
        renderMode: 'markdown',
      },
      {
        id: 'doc_txt',
        name: '说明.txt',
        sourceFormat: 'txt',
        sourceType: 'file',
        renderMode: 'markdown',
      },
      {
        id: 'doc_pdf',
        name: '白皮书.pdf',
        sourceFormat: 'pdf',
        sourceType: 'file',
        renderMode: 'pdf-chunks',
        content: '',
        chunks: [
          { chunkIndex: 0, content: 'PDF 提取正文', headingPath: null, pageNumber: 1 },
        ],
      },
      {
        id: 'doc_url',
        name: '网页文章.md',
        sourceFormat: 'md',
        sourceType: 'url',
        renderMode: 'markdown',
        sourceUrl: 'https://example.com/article',
      },
      {
        id: 'doc_artifact',
        name: '对话产物.md',
        sourceFormat: 'md',
        sourceType: 'chat_artifact',
        renderMode: 'markdown',
        originalUrl: 'https://storage.example.com/artifact/content.md',
      },
      {
        id: 'doc_docx_pending',
        name: '索引中.docx',
        sourceFormat: 'docx',
        sourceType: 'file',
        status: 'pending',
        renderMode: undefined,
        content: '',
        chunks: [],
      },
      {
        id: 'doc_xlsx_failed',
        name: '失败.xlsx',
        sourceFormat: 'xlsx',
        sourceType: 'file',
        status: 'failed',
        errorMessage: '表格解析失败',
        renderMode: undefined,
        content: '',
        chunks: [],
      },
      {
        id: 'doc_csv_processing',
        name: '处理中.csv',
        sourceFormat: 'csv',
        sourceType: 'file',
        status: 'processing',
        renderMode: undefined,
        content: '',
        chunks: [],
      },
    ];

    for (const testCase of cases) {
      mockPreviewSuccess(createPreviewData(testCase));

      const { unmount } = renderDrawer({
        documentId: testCase.id,
        documentName: testCase.name,
      });

      await screen.findByText(testCase.name!);
      expect(screen.queryByTestId('document-normalized-notice')).not.toBeInTheDocument();

      unmount();
    }
  });

  it('点击关闭按钮触发 onOpenChange(false)', async () => {
    const onOpenChange = vi.fn();
    mockPreviewSuccess(
      createPreviewData({
        name: '测试文档.md',
        chunkCount: 1,
        content: '简单的文档内容',
      })
    );

    renderDrawer({ onOpenChange, documentName: '测试文档.md', documentVersion: 1 });

    await waitFor(() => {
      expect(screen.getByText('测试文档.md')).toBeInTheDocument();
    });

    const closeBtn = screen.getByLabelText('关闭预览');
    fireEvent.click(closeBtn);

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('多切片命中时展示 ChunkNavigator，点击“下一个/上一个”触发 onSelectAnchor', async () => {
    const onSelectAnchor = vi.fn();
    mockPreviewSuccess(
      createPreviewData({
        name: '多切片文档.md',
        chunkCount: 10,
        content: '# 第一章\n\n正文 1\n\n# 第二章\n\n正文 2',
      })
    );

    const mockAnchors = [
      { chunkIndex: 0, headingPath: '第一章' },
      { chunkIndex: 3, headingPath: '第二章' },
    ];

    renderDrawer({
      documentName: '多切片文档.md',
      documentVersion: 1,
      focusedAnchor: mockAnchors[0],
      allMatchedAnchors: mockAnchors,
      onSelectAnchor,
    });

    // 验证导航控制器呈现
    await waitFor(() => {
      expect(screen.getByText(/命中切片 1 \/ 2/)).toBeInTheDocument();
      expect(screen.getByText('(第一章)')).toBeInTheDocument();
    });

    // 点击“下一个”按钮
    const nextBtn = screen.getByRole('button', { name: /下一个/ });
    expect(nextBtn).toHaveClass('min-h-[44px]');
    fireEvent.click(nextBtn);

    expect(onSelectAnchor).toHaveBeenCalledWith(mockAnchors[1]);
  });

  it('文档处于索引中（processing）状态时展示专属状态提示面板 (US-12)', async () => {
    mockPreviewSuccess(
      createPreviewData({
        id: 'doc_proc',
        name: '待处理文件.md',
        chunkCount: null,
        status: 'processing',
        sourceFormat: 'md',
        renderMode: undefined,
        content: '',
        chunks: [],
      })
    );

    renderDrawer({
      documentId: 'doc_proc',
      documentName: '待处理文件.md',
      initialStatus: 'processing',
    });

    await waitFor(() => {
      expect(screen.getByText('文档正在切片索引中')).toBeInTheDocument();
      expect(screen.getByText(/该文档正在后台进行智能切片与向量化构建/)).toBeInTheDocument();
      expect(screen.getByText('索引中')).toBeInTheDocument();
      expect(screen.queryByText(/个切片/)).not.toBeInTheDocument();
      expect(screen.queryByTestId('document-normalized-notice')).not.toBeInTheDocument();
    });
  });

  it('modal=false 时隐藏全局遮罩实现非模态边看边聊 (TC02 / ADR-0025)', async () => {
    mockPreviewSuccess(createPreviewData({ content: '正文' }));

    renderDrawer({ modal: false });

    await waitFor(() => {
      const content = screen.getByTestId('document-preview-drawer-content');
      expect(content).toBeInTheDocument();
      // 在 modal=false 时 DialogOverlay 应被隐藏
      const overlay = document.querySelector('.bg-black\\/40');
      expect(overlay).toBeNull();
    });
  });

  it.each(['//evil.example.com/file', '/\\evil.example.com/file'])(
    '协议相对或反斜杠逃逸的下载地址 %s 被直接阻断且不发起认证请求 (S-J6)',
    async (originalUrl) => {
      mockPreviewSuccess(createPreviewData({ originalUrl }));

      renderDrawer({ documentName: '测试文档.md' });

      const link = await screen.findByTestId('document-download-link');
      const clickEvent = createEvent.click(link, { bubbles: true, cancelable: true });
      fireEvent(link, clickEvent);

      expect(clickEvent.defaultPrevented).toBe(true);
      // 仅内容加载发起过一次认证请求，非法下载地址不得触发第二次
      expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
      expect(mockFetchWithAuth).not.toHaveBeenCalledWith(originalUrl);
    }
  );

  it('预览抽屉渲染微信老文章外链图片携带 no-referrer，渲染内部转存图片走认证拉取并释放 ObjectURL', async () => {
    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:http://localhost/mock-img-1');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const internalUrl = `/api/knowledge-bases/assets?key=${encodeURIComponent(
      'docs/user_1/url-1/v1/assets/img-1-aabbccdd.png'
    )}`;

    mockPreviewSuccess(
      createPreviewData({
        id: 'doc_img_preview',
        name: '公众号图文.md',
        sourceType: 'url',
        content: [
          '![历史微信图](https://mmbiz.qpic.cn/mmbiz_png/legacy/0)',
          `![持久化图](${internalUrl})`,
        ].join('\n\n'),
      })
    );
    mockFetchWithAuth.mockResolvedValueOnce({
      ok: true,
      blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    });

    const { unmount } = renderDrawer({ documentId: 'doc_img_preview', documentName: '公众号图文.md' });

    const legacyImg = (await screen.findByAltText('历史微信图')) as HTMLImageElement;
    expect(legacyImg.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(legacyImg.getAttribute('src')).toBe('https://mmbiz.qpic.cn/mmbiz_png/legacy/0');

    const mirroredImg = (await screen.findByAltText('持久化图')) as HTMLImageElement;
    expect(mirroredImg.getAttribute('src')).toBe('blob:http://localhost/mock-img-1');
    expect(mockFetchWithAuth).toHaveBeenCalledWith(
      internalUrl,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );

    unmount();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:http://localhost/mock-img-1');
    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
  });
});

describe('DocumentPreviewDrawer 工单 08 原版依据与重新联网核验', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
  });

  it('请求 /content 透传 ?version=N 参数并展示工作表与行列定位', async () => {
    mockPreviewSuccess(
      createPreviewData({
        version: 2,
        chunks: [
          { chunkIndex: 3, content: '表格单元格值 128', headingPath: '预算表', pageNumber: 4 },
        ],
      })
    );

    renderDrawer({
      documentVersion: 2,
      focusedAnchor: {
        chunkIndex: 3,
        headingPath: '预算表',
        pageNumber: 4,
        sheetName: 'Q4预算',
        rowRange: '5-5',
        columnRange: 'A-F',
      },
    });

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        '/api/knowledge-bases/kb_1/documents/doc_1/content?version=2'
      );
    });
    expect(await screen.findByText(/Q4预算/)).toBeInTheDocument();
    expect(screen.getByText(/第 5-5 行/)).toBeInTheDocument();
    expect(screen.getByText(/A-F 列/)).toBeInTheDocument();
  });

  it('chunksOnly=true 时提示「全文暂不可用，仅展示同版授权片段」', async () => {
    mockPreviewSuccess(
      createPreviewData({
        version: 1,
        chunksOnly: true,
        isHistoricalVersion: true,
        currentServingVersion: 2,
        chunks: [{ chunkIndex: 0, content: '同版授权切片内容', headingPath: '概览', pageNumber: 1 }],
      })
    );

    renderDrawer({ documentVersion: 1 });
    expect(await screen.findByText('全文暂不可用，仅展示同版授权片段')).toBeInTheDocument();
    expect(screen.getByText('同版授权切片内容')).toBeInTheDocument();
  });

  it('VERSION_RECLAIMED 时提示原版已回收，点击「查看最新版」切版本并清除原高亮', async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          success: false,
          code: 'VERSION_RECLAIMED',
          error: '原版本 v1 已回收',
          details: {
            requestedVersion: 1,
            currentServingVersion: 3,
            latestVersion: 3,
            canViewLatest: true,
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: createPreviewData({
            version: 3,
            chunks: [{ chunkIndex: 0, content: '最新版第 0 片', headingPath: '新版章节', pageNumber: 1 }],
          }),
        }),
      });

    renderDrawer({
      documentVersion: 1,
      focusedAnchor: { chunkIndex: 0, headingPath: '旧章节', pageNumber: 1 },
    });

    const latestBtn = await screen.findByRole('button', { name: /查看最新版（v3）/ });
    expect(latestBtn.className).toContain('min-h-[44px]');
    expect(latestBtn.className).toContain('min-w-[44px]');

    fireEvent.click(latestBtn);

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenLastCalledWith(
        '/api/knowledge-bases/kb_1/documents/doc_1/content?version=3'
      );
    });
    expect(
      await screen.findByText('当前正在查看最新版 v3，已取消原版本同序号高亮')
    ).toBeInTheDocument();
    const chunkCard = document.querySelector('[data-chunk-index="0"]');
    expect(chunkCard?.className).not.toContain('ring-primary/40');
  });

  it('SOURCE_ARCHIVED 提示知识库已归档且不误报删除；5xx 提示暂时无法核验来源', async () => {
    mockFetchWithAuth.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({
        success: false,
        code: 'SOURCE_ARCHIVED',
        error: '该知识库已归档',
      }),
    });

    const { unmount } = renderDrawer({ documentVersion: 1 });
    expect(await screen.findByText(/该知识库已归档/)).toBeInTheDocument();
    expect(screen.queryByText(/已删除/)).not.toBeInTheDocument();
    unmount();

    mockFetchWithAuth.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => ({
        success: false,
        error: '服务繁忙',
      }),
    });
    renderDrawer({ documentVersion: 1 });
    expect(await screen.findByText('暂时无法核验来源，请稍后重试')).toBeInTheDocument();
    expect(screen.queryByText(/已删除/)).not.toBeInTheDocument();
  });

  it('online 恢复联网重新核验返回 SOURCE_DELETED 时清掉残留片段并触发 onSourceInvalidated', async () => {
    const onSourceInvalidated = vi.fn();
    mockPreviewSuccess(
      createPreviewData({
        version: 1,
        chunks: [{ chunkIndex: 0, content: '将被清除的旧切片原文', headingPath: null, pageNumber: 1 }],
      })
    );

    renderDrawer({
      documentVersion: 1,
      onSourceInvalidated,
    });

    expect(await screen.findByText('将被清除的旧切片原文')).toBeInTheDocument();

    mockFetchWithAuth.mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: async () => ({
        success: false,
        code: 'SOURCE_DELETED',
        error: '文档不存在或已被删除',
      }),
    });

    fireEvent(window, new Event('online'));

    await waitFor(() => {
      expect(onSourceInvalidated).toHaveBeenCalledWith({
        knowledgeBaseId: 'kb_1',
        documentId: 'doc_1',
        reason: 'deleted',
      });
    });
    expect(screen.queryByText('将被清除的旧切片原文')).not.toBeInTheDocument();
    expect(screen.getByText(/已被删除/)).toBeInTheDocument();
  });

  it('从聊天打开时渲染「前往知识库」链接并保存返回位置', async () => {
    mockPreviewSuccess(createPreviewData({ version: 2 }));
    renderDrawer({
      documentVersion: 2,
      conversationId: 'conv-chat-7',
      messageId: 'msg-chat-9',
      getReturnScrollTop: () => 512,
    });

    const link = await screen.findByRole('link', { name: /前往知识库/ });
    expect(link.getAttribute('href')).toBe(
      '/knowledge?kbId=kb_1&docId=doc_1&fromChat=1&conversationId=conv-chat-7'
    );
    expect(link.className).toContain('min-h-[44px]');
    fireEvent.click(link);

    const saved = JSON.parse(
      window.sessionStorage.getItem('ai-agg:citation-return-state:v1') || '{}'
    );
    expect(saved).toMatchObject({
      conversationId: 'conv-chat-7',
      messageId: 'msg-chat-9',
      scrollTop: 512,
    });
  });

  it('覆盖离线 navigator.onLine=false、AbortError/TimeoutError 临时错误判定与空表格锚点', async () => {
    const origOnLine = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });

    mockFetchWithAuth.mockRejectedValue(new Error('任意错误'));
    const { rerender, unmount } = renderDrawer({
      documentVersion: 1,
      focusedAnchor: { chunkIndex: 0 },
    });

    await waitFor(() => {
      expect(screen.getByTestId('citation-unverifiable-notice')).toBeInTheDocument();
      expect(screen.queryByTestId('spreadsheet-locator-notice')).not.toBeInTheDocument();
    });

    if (origOnLine) {
      Object.defineProperty(navigator, 'onLine', origOnLine);
    } else {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    }

    // TimeoutError 也应被识别为临时网络/超时错误
    const timeoutErr = new Error('请求被取消');
    timeoutErr.name = 'TimeoutError';
    mockFetchWithAuth.mockRejectedValue(timeoutErr);
    rerender(
      <DocumentPreviewDrawer
        open={true}
        onOpenChange={vi.fn()}
        knowledgeBaseId="kb_1"
        documentId="doc_timeout"
        documentVersion={1}
      />
    );
    await waitFor(() => {
      expect(screen.getByTestId('citation-unverifiable-notice')).toBeInTheDocument();
    });

    // AbortError 也应被识别为临时网络/超时错误
    const abortErr = new Error('中止');
    abortErr.name = 'AbortError';
    mockFetchWithAuth.mockRejectedValue(abortErr);
    rerender(
      <DocumentPreviewDrawer
        open={true}
        onOpenChange={vi.fn()}
        knowledgeBaseId="kb_1"
        documentId="doc_abort"
        documentVersion={1}
      />
    );
    await waitFor(() => {
      expect(screen.getByTestId('citation-unverifiable-notice')).toBeInTheDocument();
    });
    unmount();
  });

  it('缺少有效知识库或文档 ID（含纯空白）时直接展示无法核验且不请求正文', async () => {
    mockFetchWithAuth.mockClear();
    const { rerender, unmount } = renderDrawer({
      open: true,
      knowledgeBaseId: 'kb_1',
      documentId: '   ',
      documentVersion: 1,
    });

    await waitFor(() => {
      expect(screen.getByTestId('citation-unverifiable-notice')).toBeInTheDocument();
      expect(screen.getByText('来源无法核验')).toBeInTheDocument();
    });
    expect(mockFetchWithAuth).not.toHaveBeenCalled();

    rerender(
      <DocumentPreviewDrawer
        open={true}
        onOpenChange={vi.fn()}
        knowledgeBaseId={null}
        documentId="doc_1"
        documentVersion={1}
      />
    );
    await waitFor(() => {
      expect(screen.getByTestId('citation-unverifiable-notice')).toBeInTheDocument();
      expect(screen.getByText('来源无法核验')).toBeInTheDocument();
    });
    expect(mockFetchWithAuth).not.toHaveBeenCalled();
    unmount();
  });
});
