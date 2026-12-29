import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { RagIndexJobData } from '@repo/queue';
import { buildChunkInheritedMetadata, deriveParsedContentKey } from '@repo/shared';
import { processRagIndexJob } from '../processor';

describe('RAG 索引处理器单元测试 (processRagIndexJob)', () => {
  const dummyJobData: RagIndexJobData = {
    documentId: 'doc_test_123',
    knowledgeBaseId: 'kb_test_456',
    userId: 'user_test_789',
    version: 1,
    storageKey: 'docs/user_test_789/doc_test_123/v1/test.md',
    fileName: 'test.md',
  };

  let mockDoc: {
    id: string;
    status: string;
    version?: number;
    servingVersion?: number | null;
    deletedAt: Date | null;
    errorMessage: string | null;
    tags?: string[];
    sourceType?: string;
    sourceUrl?: string | null;
    storageKey?: string;
    metadata?: Record<string, unknown>;
  } | null;

  let updateCalls: Array<{ where: { id: string }; data: Record<string, unknown> }>;
  let replaceCalls: Array<{
    documentId: string;
    version: number;
    chunks: any[];
    metadata?: any;
    inheritance?: any;
  }>;
  const mockEmbeddingModel = {
    specificationVersion: 'v1',
    modelId: 'mock-bge-m3',
    maxEmbeddingsPerCall: 64,
    supportsParallelCalls: true,
    doEmbed: vi.fn(),
  } as any;

  beforeEach(() => {
    mockDoc = {
      id: dummyJobData.documentId,
      status: 'pending',
      deletedAt: null,
      errorMessage: null,
    };
    updateCalls = [];
    replaceCalls = [];
  });

  const createMockDb = () => ({
    document: {
      findUnique: vi.fn(async () => mockDoc),
      update: vi.fn(async ({ where, data }: any) => {
        updateCalls.push({ where, data });
        if (mockDoc) {
          mockDoc = { ...mockDoc, ...data };
        }
        return mockDoc;
      }),
    },
  } as any);

  const asEmbedTexts = (embedManyFn: any) =>
    vi.fn(async (values: string[]) => {
      const result = await embedManyFn({ values });
      return result.embeddings;
    });

  /**
   * 构造模板化处理器依赖：默认 Markdown 正文、1024 维向量与事务替换桩。
   * 特殊用例通过 download / embedMany / replaceChunks 覆盖，避免每处重复装配。
   */
  const createDefaultDeps = (
    options: {
      download?: () => Promise<Buffer>;
      embedMany?: any;
      replaceChunks?: any;
    } = {}
  ) => {
    const storage = {
      upload: vi.fn(),
      download: vi.fn(
        options.download ?? (async () => Buffer.from('# 默认正文\n默认内容。', 'utf-8'))
      ),
      delete: vi.fn(),
      getUrl: vi.fn(),
    };
    const embedManyFn =
      options.embedMany ??
      vi.fn(async ({ values }: any) => ({
        embeddings: values.map(() => new Array(1024).fill(0.123)),
        usage: { tokens: values.length * 10 },
      }));
    const embedTextsFn = asEmbedTexts(embedManyFn);
    const replaceChunksFn =
      options.replaceChunks ??
      vi.fn(async (params: any) => {
        replaceCalls.push(params);
        return { chunkCount: params.chunks.length };
      });

    return {
      deps: {
        prismaClient: createMockDb(),
        storage: storage as any,
        embedTextsFn: embedTextsFn as any,
        replaceChunksFn: replaceChunksFn as any,
      },
      storage,
      embedTextsFn,
      replaceChunksFn,
    };
  };

  it('成功全流程：下载 → 解析 → 分词 → 批量向量化 → 事务原子入库', async () => {
    const { deps, embedTextsFn } = createDefaultDeps({
      download: async () => Buffer.from('# 知识库架构\n本项目基于 RAG 混合检索。', 'utf-8'),
    });

    const result = await processRagIndexJob(dummyJobData, deps);

    expect(result.success).toBe(true);
    expect(result.chunkCount).toBeGreaterThan(0);

    // 状态流转断言：先更新为 processing
    expect(updateCalls[0].data.status).toBe('processing');

    // 向量化调用断言
    expect(embedTextsFn).toHaveBeenCalled();

    // 事务替换断言：入参包含 version=1，切片含有 1024 维向量与空格分词
    expect(replaceCalls.length).toBe(1);
    expect(replaceCalls[0].version).toBe(1);
    expect(replaceCalls[0].chunks[0].headingPath).toBe('知识库架构');
    expect(replaceCalls[0].chunks[0].embedding.length).toBe(1024);
    expect(replaceCalls[0].chunks[0].contentSegmented).toContain('混合 检索');
    expect(replaceCalls[0].chunks[0].contentSegmented).toMatch(/\s+/);
  });

  it('重传版本化删旧插新：version=2 时切片正确带入新版本并在事务中替换', async () => {
    const v2JobData = { ...dummyJobData, version: 2 };
    const { deps } = createDefaultDeps({
      download: async () => Buffer.from('# 知识库更新版本\n更新后的技术规范。', 'utf-8'),
    });

    const result = await processRagIndexJob(v2JobData, deps);

    expect(result.success).toBe(true);
    expect(result.version).toBe(2);
    expect(replaceCalls[0].version).toBe(2);
    expect(replaceCalls[0].chunks[0].documentVersion).toBe(2);
  });

  it('损坏 PDF 文件：更新为 failed 态与中文原因，不向外抛错以避免 BullMQ 死循环重试 (QA-016)', async () => {
    // SourceFormat 从 storageKey 派生，损坏夹具必须同时维护 fileName 与 storageKey 为 .pdf
    const corruptedJob = {
      ...dummyJobData,
      fileName: 'corrupted.pdf',
      storageKey: 'docs/user_test_789/doc_test_123/v1/corrupted.pdf',
    };
    const { deps } = createDefaultDeps({
      download: async () => Buffer.from('corrupted-pdf-invalid-header'),
    });

    const result = await processRagIndexJob(corruptedJob, deps);

    // 致命错误应当直接返回结果，而不是抛出异常让队列无限死等
    expect(result.success).toBe(false);
    expect(result.isFatal).toBe(true);
    expect(result.errorMessage).toContain('PDF 文件损坏或格式不正确');

    // 数据库状态落盘为 failed 且记录中文原因
    const lastUpdate = updateCalls[updateCalls.length - 1];
    expect(lastUpdate.data.status).toBe('failed');
    expect(lastUpdate.data.errorMessage).toContain('PDF 文件损坏或格式不正确');
  });

  it('瞬态网络或接口异常：更新文档 failed 并向外抛出异常供 BullMQ 退避重试', async () => {
    const { deps } = createDefaultDeps({
      download: async () => Buffer.from('# 普通内容\n正文。'),
      embedMany: vi.fn(async () => {
        throw new Error('503 Service Unavailable upstream network spike');
      }),
    });

    await expect(processRagIndexJob(dummyJobData, deps)).rejects.toThrow(
      '503 Service Unavailable'
    );

    const lastUpdate = updateCalls[updateCalls.length - 1];
    expect(lastUpdate.data.status).toBe('failed');
    expect(lastUpdate.data.errorMessage).toContain('向量化失败: 503 Service Unavailable');
  });

  it('软删除文档直接跳过索引，不执行后续下载与向量化', async () => {
    mockDoc = {
      id: dummyJobData.documentId,
      status: 'pending',
      deletedAt: new Date(), // 已被软删除
      errorMessage: null,
    };

    const mockStorage = {
      upload: vi.fn(),
      download: vi.fn(),
      delete: vi.fn(),
      getUrl: vi.fn(),
    };

    const result = await processRagIndexJob(dummyJobData, {
      prismaClient: createMockDb(),
      storage: mockStorage as any,
    });

    expect(result.success).toBe(false);
    expect(mockStorage.download).not.toHaveBeenCalled();
  });

  it('知识库被硬删除后文档行已消失：索引任务直接跳过，不下载、不上传、不写切片', async () => {
    // 知识库硬删除会物理级联清除文档行，此时 findUnique 返回 null
    mockDoc = null;

    const mockStorage = {
      upload: vi.fn(),
      download: vi.fn(),
      delete: vi.fn(),
      getUrl: vi.fn(),
    };

    const result = await processRagIndexJob(dummyJobData, {
      prismaClient: createMockDb(),
      storage: mockStorage as any,
    });

    expect(result.success).toBe(false);
    expect(result.errorMessage).toContain('文档不存在');
    expect(mockStorage.download).not.toHaveBeenCalled();
    expect(mockStorage.upload).not.toHaveBeenCalled();
    // 不得落下任何切片
    expect(replaceCalls).toHaveLength(0);
  });

  it('外链与微信文章全流程：拉取 HTML → 提纯 Markdown → 上传 Storage → 切片入库', async () => {
    const urlJobData: RagIndexJobData = {
      ...dummyJobData,
      sourceType: 'url',
      sourceUrl: 'https://mp.weixin.qq.com/s/sample_article_123',
    };

    const mockStorage = {
      upload: vi.fn(),
      download: vi.fn(),
      delete: vi.fn(),
      getUrl: vi.fn(),
    };

    const mockGuardedFetch = vi.fn(async () => ({
      status: 200,
      finalUrl: 'https://mp.weixin.qq.com/s/sample_article_123',
      contentType: 'text/html; charset=utf-8',
      text: '<html><body><h1 id="activity-name">微信架构实战</h1><div id="js_content"><p>本文详细介绍分布式切片架构实践。</p></div></body></html>',
      buffer: Buffer.from('test'),
      isTruncated: false,
    }));

    const mockExtractContent = vi.fn(() => ({
      title: '微信架构实战',
      markdown: '# 微信架构实战\n\n本文详细介绍分布式切片架构实践。',
      contentLength: 60,
    }));

    const mockEmbedMany = vi.fn(async ({ values }: any) => ({
      embeddings: values.map(() => new Array(1024).fill(0.111)),
      usage: { tokens: values.length * 10 },
    }));

    const mockReplaceChunks = vi.fn(async (params: any) => {
      replaceCalls.push(params);
      return { chunkCount: params.chunks.length };
    });

    const result = await processRagIndexJob(urlJobData, {
      prismaClient: createMockDb(),
      storage: mockStorage as any,
      guardedFetchFn: mockGuardedFetch as any,
      extractContentFn: mockExtractContent as any,
      embedTextsFn: asEmbedTexts(mockEmbedMany),
      replaceChunksFn: mockReplaceChunks as any,
    });

    expect(result.success).toBe(true);
    expect(mockGuardedFetch).toHaveBeenCalledWith('https://mp.weixin.qq.com/s/sample_article_123');
    expect(mockExtractContent).toHaveBeenCalled();
    // 应当将清洗出的 Markdown 上传至对象存储
    expect(mockStorage.upload).toHaveBeenCalledWith(
      dummyJobData.storageKey,
      expect.any(Buffer),
      'text/markdown'
    );
    // 数据库标题应更新为真实网页标题
    const titleUpdate = updateCalls.find((c) => c.data.name === '微信架构实战');
    expect(titleUpdate).toBeDefined();
    expect(replaceCalls.length).toBe(1);
  });

  it('外链抓取触发 SSRF 拦截：记录 failed 态与中文原因，不向外抛错以避免死循环重试', async () => {
    const ssrfJobData: RagIndexJobData = {
      ...dummyJobData,
      sourceType: 'url',
      sourceUrl: 'http://127.0.0.1:8080/internal',
    };

    const mockStorage = {
      upload: vi.fn(),
      download: vi.fn(),
      delete: vi.fn(),
      getUrl: vi.fn(),
    };

    const result = await processRagIndexJob(ssrfJobData, {
      prismaClient: createMockDb(),
      storage: mockStorage as any,
    });

    expect(result.success).toBe(false);
    expect(result.isFatal).toBe(true);
    expect(result.errorMessage).toContain('内部私有网络');

    const lastUpdate = updateCalls[updateCalls.length - 1];
    expect(lastUpdate.data.status).toBe('failed');
    expect(lastUpdate.data.errorMessage).toContain('安全拦截');
  });

  it('表格与结构化文档：解析切片成功，并将提纯后的 content.md 缓存写入 Storage (ADR-0029)', async () => {
    const csvJobData: RagIndexJobData = {
      ...dummyJobData,
      fileName: 'inventory.csv',
      storageKey: 'docs/user_test_789/doc_test_123/v1/inventory.csv',
    };

    const csvContent = '编号,商品,价格\n1,苹果,5.5\n2,西瓜,18.0';
    const mockStorage = {
      upload: vi.fn(),
      download: vi.fn(async () => Buffer.from(csvContent, 'utf-8')),
      delete: vi.fn(),
      getUrl: vi.fn(),
    };

    const mockEmbedMany = vi.fn(async ({ values }: any) => ({
      embeddings: values.map(() => new Array(1024).fill(0.222)),
      usage: { tokens: values.length * 10 },
    }));

    const mockReplaceChunks = vi.fn(async (params: any) => {
      replaceCalls.push(params);
      return { chunkCount: params.chunks.length };
    });

    const result = await processRagIndexJob(csvJobData, {
      prismaClient: createMockDb(),
      storage: mockStorage as any,
      embedTextsFn: asEmbedTexts(mockEmbedMany),
      replaceChunksFn: mockReplaceChunks as any,
    });

    expect(result.success).toBe(true);
    expect(result.chunkCount).toBeGreaterThan(0);

    // 验证 content.md 缓存被上传至对象存储
    expect(mockStorage.upload).toHaveBeenCalledWith(
      'docs/user_test_789/doc_test_123/v1/content.md',
      expect.any(Buffer),
      'text/markdown'
    );

    // 验证切片经继承事实构造后含 parsedContentKey（C1：processor 不再自行拼继承层 metadata，
    // 仅透传表格切片级定位元信息 rowRange / columnRange，继承层由共享构造规则在 chunk-store 层统一拼装）
    expect(replaceCalls.length).toBe(1);
    expect(replaceCalls[0].chunks[0].metadata).toEqual({
      rowRange: '1-2',
      columnRange: 'C1-C3',
    });
    expect(replaceCalls[0].inheritance.storageKey).toBe(
      'docs/user_test_789/doc_test_123/v1/inventory.csv'
    );
    const inherited = buildChunkInheritedMetadata(replaceCalls[0].inheritance);
    expect(inherited.parsedContentKey).toBe('docs/user_test_789/doc_test_123/v1/content.md');
  });

  it('P-W7 验证：存量文档重建索引时，旧 outline 不会污染切片 metadata，且 Document 大纲元数据被干净覆盖', async () => {
    // 模拟存量文档的 metadata 中残留有旧大纲
    const oldOutline = {
      version: 1,
      totalHeadings: 1,
      maxDepth: 1,
      tree: [
        {
          title: '旧章节大纲',
          level: 1,
          headingPath: '旧章节大纲',
          chunkRange: [0, 0],
          tokenCount: 50,
          children: [],
        },
      ],
    };

    const mockDbWithOldOutline = {
      document: {
        findUnique: vi.fn(async () => ({
          ...mockDoc,
          tags: ['安全'],
          sourceType: 'file',
          metadata: {
            author: 'alice',
            outline: oldOutline,
          },
        })),
        update: vi.fn(async (params: any) => {
          updateCalls.push(params);
          return mockDoc;
        }),
      },
    };

    const newMdContent = '# 新章节标题\n全新的技术说明文本。';
    const mockStorage = {
      upload: vi.fn(),
      download: vi.fn(async () => Buffer.from(newMdContent, 'utf-8')),
      delete: vi.fn(),
      getUrl: vi.fn(),
    };

    const mockEmbedMany = vi.fn(async ({ values }: any) => ({
      embeddings: values.map(() => new Array(1024).fill(0.123)),
      usage: { tokens: values.length * 10 },
    }));

    const mockReplaceChunks = vi.fn(async (params: any) => {
      replaceCalls.push(params);
      return { chunkCount: params.chunks.length };
    });

    const result = await processRagIndexJob(dummyJobData, {
      prismaClient: mockDbWithOldOutline as any,
      storage: mockStorage as any,
      embedTextsFn: asEmbedTexts(mockEmbedMany),
      replaceChunksFn: mockReplaceChunks as any,
    });

    expect(result.success).toBe(true);
    expect(replaceCalls.length).toBe(1);
    const insertedChunk = replaceCalls[0].chunks[0];

    // 断言 1（C1 新契约）：processor 不再自行拼切片 metadata，改传文档继承事实；
    // outline 由共享构造规则剔除，根除切片数据膨胀 (P-W7 / S-J3)
    expect(insertedChunk.metadata).toBeUndefined();
    expect(replaceCalls[0].inheritance.metadata.author).toBe('alice');
    const inherited = buildChunkInheritedMetadata(replaceCalls[0].inheritance);
    expect(inherited).not.toHaveProperty('outline');
    expect(inherited.author).toBe('alice');
    expect(inherited.sourceType).toBe('file');
    expect(inherited.fileName).toBe('test.md');
    expect(inherited.tags).toEqual(['安全']);

    // 断言 2：Document 的新 metadata 成功更新为新解析出的大纲，不再残留旧大纲
    expect(replaceCalls[0].metadata.outline.tree[0].title).toBe('新章节标题');
  });

  describe('SourceFormat 派生与衍生写入 (TC03)', () => {
    it('TC03-1 任务与主表 key 不一致时以任务版本为准', async () => {
      mockDoc = {
        ...mockDoc!,
        sourceType: 'file',
        // 主表可能已指向重传后的 v2 PDF，但本次任务处理的仍是 v1 Markdown
        storageKey: 'docs/user_test_789/doc_test_123/v2/archive.pdf',
      };
      const jobData: RagIndexJobData = {
        ...dummyJobData,
        version: 1,
        storageKey: 'docs/user_test_789/doc_test_123/v1/spec.md',
        fileName: 'spec.md',
      };

      const mockStorage = {
        upload: vi.fn(),
        download: vi.fn(async () => Buffer.from('# v1 规范\n任务同源正文。', 'utf-8')),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const mockEmbedMany = vi.fn(async ({ values }: any) => ({
        embeddings: values.map(() => new Array(1024).fill(0.123)),
        usage: { tokens: values.length * 10 },
      }));
      const mockReplaceChunks = vi.fn(async (params: any) => {
        replaceCalls.push(params);
        return { chunkCount: params.chunks.length };
      });

      const result = await processRagIndexJob(jobData, {
        prismaClient: createMockDb(),
        storage: mockStorage as any,
        embedTextsFn: asEmbedTexts(mockEmbedMany),
        replaceChunksFn: mockReplaceChunks as any,
      });

      expect(result.success).toBe(true);
      expect(mockStorage.download).toHaveBeenCalledTimes(1);
      expect(mockStorage.download).toHaveBeenCalledWith(jobData.storageKey);
      expect(mockStorage.download).not.toHaveBeenCalledWith(
        'docs/user_test_789/doc_test_123/v2/archive.pdf'
      );
      expect(replaceCalls[0].inheritance.storageKey).toBe(jobData.storageKey);
      expect(replaceCalls[0].chunks[0].headingPath).toBe('v1 规范');
      expect(mockStorage.upload).not.toHaveBeenCalled();
    });

    it('TC03-2 旧 file 任务缺 sourceType 仍兼容', async () => {
      mockDoc = { ...mockDoc!, sourceType: 'file' };
      const legacyJobData: RagIndexJobData = {
        documentId: dummyJobData.documentId,
        knowledgeBaseId: dummyJobData.knowledgeBaseId,
        userId: dummyJobData.userId,
        version: 1,
        storageKey: 'docs/user_test_789/doc_test_123/v1/legacy.txt',
        fileName: 'legacy.txt',
      };
      expect('sourceType' in legacyJobData).toBe(false);

      const mockStorage = {
        upload: vi.fn(),
        download: vi.fn(async () => Buffer.from('旧任务纯文本内容。', 'utf-8')),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const mockEmbedMany = vi.fn(async ({ values }: any) => ({
        embeddings: values.map(() => new Array(1024).fill(0.124)),
        usage: { tokens: values.length * 10 },
      }));
      const mockReplaceChunks = vi.fn(async (params: any) => {
        replaceCalls.push(params);
        return { chunkCount: params.chunks.length };
      });

      const result = await processRagIndexJob(legacyJobData, {
        prismaClient: createMockDb(),
        storage: mockStorage as any,
        embedTextsFn: asEmbedTexts(mockEmbedMany),
        replaceChunksFn: mockReplaceChunks as any,
      });

      expect(result.success).toBe(true);
      expect(mockStorage.download).toHaveBeenCalledWith(legacyJobData.storageKey);
      expect(replaceCalls[0].chunks[0].headingPath).toBeNull();
      expect(mockStorage.upload).not.toHaveBeenCalled();
    });

    it('来源类型按 Document.sourceType、jobData.sourceType、file-like 顺序回退', async () => {
      const mockEmbedMany = vi.fn(async ({ values }: any) => ({
        embeddings: values.map(() => new Array(1024).fill(0.129)),
        usage: { tokens: values.length * 10 },
      }));
      const mockReplaceChunks = vi.fn(async (params: any) => {
        replaceCalls.push(params);
        return { chunkCount: params.chunks.length };
      });

      // 场景 1：主表已记录 file，即使任务携带 url 也以主表为准（不抓取网页，按 csv key 解析并写衍生件）
      mockDoc = {
        id: dummyJobData.documentId,
        status: 'pending',
        deletedAt: null,
        errorMessage: null,
        sourceType: 'file',
      };
      const fileStorage = {
        upload: vi.fn(),
        download: vi.fn(async () => Buffer.from('编号,名称\n1,苹果', 'utf-8')),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const unexpectedFetch = vi.fn();
      const fileResult = await processRagIndexJob(
        {
          ...dummyJobData,
          sourceType: 'url',
          sourceUrl: 'https://example.com/should-not-fetch',
          storageKey: 'docs/user_test_789/doc_test_123/v1/inventory.csv',
          fileName: 'inventory.csv',
        },
        {
          prismaClient: createMockDb(),
          storage: fileStorage as any,
          guardedFetchFn: unexpectedFetch as any,
          embedTextsFn: asEmbedTexts(mockEmbedMany),
          replaceChunksFn: mockReplaceChunks as any,
        }
      );
      expect(fileResult.success).toBe(true);
      expect(unexpectedFetch).not.toHaveBeenCalled();
      expect(fileStorage.download).toHaveBeenCalledWith(
        'docs/user_test_789/doc_test_123/v1/inventory.csv'
      );
      expect(fileStorage.upload).toHaveBeenCalledWith(
        deriveParsedContentKey('docs/user_test_789/doc_test_123/v1/inventory.csv'),
        expect.any(Buffer),
        'text/markdown'
      );

      // 场景 2：主表来源缺失时回退任务携带的 url，走网页抓取并解析归一化 Markdown
      updateCalls = [];
      replaceCalls = [];
      mockDoc = {
        id: dummyJobData.documentId,
        status: 'pending',
        deletedAt: null,
        errorMessage: null,
      };
      const urlStorage = {
        upload: vi.fn(),
        download: vi.fn(),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const guardedFetch = vi.fn(async () => ({
        status: 200,
        finalUrl: 'https://example.com/fallback',
        contentType: 'text/html; charset=utf-8',
        text: '<html><body><h1>回退标题</h1><p>回退正文。</p></body></html>',
        buffer: Buffer.from('test'),
        isTruncated: false,
      }));
      const urlResult = await processRagIndexJob(
        {
          ...dummyJobData,
          sourceType: 'url',
          sourceUrl: 'https://example.com/fallback',
          storageKey: 'docs/user_test_789/url-1700000000001-fallback/v1/content.md',
          fileName: 'example.com/fallback.md',
        },
        {
          prismaClient: createMockDb(),
          storage: urlStorage as any,
          guardedFetchFn: guardedFetch as any,
          extractContentFn: vi.fn(() => ({
            title: '回退标题',
            markdown: '# 回退标题\n\n回退正文。',
            contentLength: 20,
          })) as any,
          embedTextsFn: asEmbedTexts(mockEmbedMany),
          replaceChunksFn: mockReplaceChunks as any,
        }
      );
      expect(urlResult.success).toBe(true);
      expect(guardedFetch).toHaveBeenCalledWith('https://example.com/fallback');
      expect(urlStorage.download).not.toHaveBeenCalled();

      // 场景 3：主表与任务都没有 sourceType 时按 file-like 从 storageKey 派生，不默认 Markdown
      updateCalls = [];
      replaceCalls = [];
      const defaultStorage = {
        upload: vi.fn(),
        download: vi.fn(async () => Buffer.from('编号,名称\n2,香蕉', 'utf-8')),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const defaultResult = await processRagIndexJob(
        {
          documentId: dummyJobData.documentId,
          knowledgeBaseId: dummyJobData.knowledgeBaseId,
          userId: dummyJobData.userId,
          version: 1,
          storageKey: 'docs/user_test_789/doc_test_123/v1/default.csv',
          fileName: 'default.csv',
        },
        {
          prismaClient: createMockDb(),
          storage: defaultStorage as any,
          embedTextsFn: asEmbedTexts(mockEmbedMany),
          replaceChunksFn: mockReplaceChunks as any,
        }
      );
      expect(defaultResult.success).toBe(true);
      expect(defaultStorage.download).toHaveBeenCalledWith(
        'docs/user_test_789/doc_test_123/v1/default.csv'
      );
      expect(defaultStorage.upload).toHaveBeenCalledWith(
        deriveParsedContentKey('docs/user_test_789/doc_test_123/v1/default.csv'),
        expect.any(Buffer),
        'text/markdown'
      );
    });

    it('TC03-3 URL 含点标题无需合成 Markdown 后缀', async () => {
      const sourceUrl = 'https://example.com/release/1.5';
      mockDoc = { ...mockDoc!, sourceType: 'url', sourceUrl };
      const urlJobData: RagIndexJobData = {
        ...dummyJobData,
        sourceType: 'url',
        sourceUrl,
        fileName: 'example.com/release.md',
      };

      const mockStorage = {
        upload: vi.fn(),
        download: vi.fn(),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const mockGuardedFetch = vi.fn(async () => ({
        status: 200,
        finalUrl: sourceUrl,
        contentType: 'text/html; charset=utf-8',
        text: '<html><body><h1>版本 1.5 发布说明</h1><p>本次更新内容。</p></body></html>',
        buffer: Buffer.from('test'),
        isTruncated: false,
      }));
      const mockExtractContent = vi.fn(() => ({
        title: '版本 1.5 发布说明',
        markdown: '# 版本 1.5 发布说明\n\n本次更新内容。',
        contentLength: 40,
      }));
      const mockEmbedMany = vi.fn(async ({ values }: any) => ({
        embeddings: values.map(() => new Array(1024).fill(0.125)),
        usage: { tokens: values.length * 10 },
      }));
      const mockReplaceChunks = vi.fn(async (params: any) => {
        replaceCalls.push(params);
        return { chunkCount: params.chunks.length };
      });

      const result = await processRagIndexJob(urlJobData, {
        prismaClient: createMockDb(),
        storage: mockStorage as any,
        guardedFetchFn: mockGuardedFetch as any,
        extractContentFn: mockExtractContent as any,
        embedTextsFn: asEmbedTexts(mockEmbedMany),
        replaceChunksFn: mockReplaceChunks as any,
      });

      expect(result.success).toBe(true);
      expect(updateCalls.find((call) => call.data.name === '版本 1.5 发布说明')).toBeDefined();
      expect(updateCalls.every((call) => !String(call.data.name ?? '').endsWith('.md'))).toBe(true);
      expect(replaceCalls[0].chunks[0].headingPath).toBe('版本 1.5 发布说明');
      expect(mockStorage.upload).toHaveBeenCalledTimes(1);
      expect(mockStorage.upload).toHaveBeenCalledWith(
        urlJobData.storageKey,
        expect.any(Buffer),
        'text/markdown'
      );
    });

    it('TC03-4 unknown 永久失败且不瞬态重试', async () => {
      mockDoc = { ...mockDoc!, sourceType: 'file' };
      const unknownJobData: RagIndexJobData = {
        ...dummyJobData,
        storageKey: 'docs/user_test_789/doc_test_123/v1/payload.bin',
        fileName: 'payload.bin',
      };

      const mockStorage = {
        upload: vi.fn(),
        download: vi.fn(async () => Buffer.from('unknown-binary-payload')),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const mockEmbedMany = vi.fn();

      const result = await processRagIndexJob(unknownJobData, {
        prismaClient: createMockDb(),
        storage: mockStorage as any,
        embedTextsFn: asEmbedTexts(mockEmbedMany),
      });

      expect(result.success).toBe(false);
      expect(result.isFatal).toBe(true);
      expect(result.errorMessage).toContain('不支持的文件格式');
      expect(mockEmbedMany).not.toHaveBeenCalled();
      expect(mockStorage.upload).not.toHaveBeenCalled();

      const lastUpdate = updateCalls[updateCalls.length - 1];
      expect(lastUpdate.data.status).toBe('failed');
      expect(lastUpdate.data.errorMessage).toContain('不支持的文件格式');
    });

    it('TC03-5 MD/TXT 新索引与重传不写额外衍生件', async () => {
      mockDoc = { ...mockDoc!, sourceType: 'file' };
      const cases: Array<{ job: RagIndexJobData; buffer: Buffer }> = [
        {
          job: {
            ...dummyJobData,
            version: 1,
            storageKey: 'docs/user_test_789/doc_test_123/v1/new-index.md',
            fileName: 'new-index.md',
          },
          buffer: Buffer.from('# 新索引标题\n新索引正文。', 'utf-8'),
        },
        {
          job: {
            ...dummyJobData,
            version: 2,
            storageKey: 'docs/user_test_789/doc_test_123/v2/reupload.md',
            fileName: 'reupload.md',
          },
          buffer: Buffer.from('# 重传 Markdown 标题\n重传 Markdown 正文。', 'utf-8'),
        },
        {
          job: {
            ...dummyJobData,
            version: 1,
            storageKey: 'docs/user_test_789/doc_test_123/v1/new-index.txt',
            fileName: 'new-index.txt',
          },
          buffer: Buffer.from('新索引纯文本正文。', 'utf-8'),
        },
        {
          job: {
            ...dummyJobData,
            version: 2,
            storageKey: 'docs/user_test_789/doc_test_123/v2/reupload.txt',
            fileName: 'reupload.txt',
          },
          buffer: Buffer.from('重传纯文本正文。', 'utf-8'),
        },
      ];

      let downloadIndex = 0;
      const mockStorage = {
        upload: vi.fn(),
        download: vi.fn(async () => cases[downloadIndex++]!.buffer),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const mockEmbedMany = vi.fn(async ({ values }: any) => ({
        embeddings: values.map(() => new Array(1024).fill(0.126)),
        usage: { tokens: values.length * 10 },
      }));
      const mockReplaceChunks = vi.fn(async (params: any) => {
        replaceCalls.push(params);
        return { chunkCount: params.chunks.length };
      });

      const deps = {
        prismaClient: createMockDb(),
        storage: mockStorage as any,
        embedTextsFn: asEmbedTexts(mockEmbedMany),
        replaceChunksFn: mockReplaceChunks as any,
      };

      for (const testCase of cases) {
        const result = await processRagIndexJob(testCase.job, deps);
        expect(result.success).toBe(true);
      }

      expect(mockStorage.upload).not.toHaveBeenCalled();
      expect(replaceCalls).toHaveLength(cases.length);
      expect(replaceCalls[0].chunks.length).toBeGreaterThan(0);
      expect(replaceCalls[0].metadata.outline.tree[0].title).toBe('新索引标题');
      expect(replaceCalls[1].version).toBe(2);
      expect(replaceCalls[1].metadata.outline.tree[0].title).toBe('重传 Markdown 标题');
      expect(replaceCalls[2].chunks[0].headingPath).toBeNull();
      expect(replaceCalls[3].chunks[0].content).toContain('重传纯文本正文');
    });

    it('TC03-6 结构化文档经共享派生写入 content.md', async () => {
      mockDoc = { ...mockDoc!, sourceType: 'file' };
      const mammothSpy = vi.spyOn(mammoth, 'convertToHtml').mockResolvedValue({
        value: '<h1>Word 标题</h1><p>Word 正文。</p>',
        messages: [],
      });

      try {
        const xlsxWorkbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(
          xlsxWorkbook,
          XLSX.utils.aoa_to_sheet([
            ['编号', '名称'],
            ['1', '苹果'],
          ]),
          '数据表'
        );
        const xlsxBuffer = XLSX.write(xlsxWorkbook, {
          type: 'buffer',
          bookType: 'xlsx',
        }) as Buffer;

        const structuredJobs: Array<{ job: RagIndexJobData; buffer: Buffer }> = [
          {
            job: {
              ...dummyJobData,
              version: 1,
              storageKey: 'docs/user_test_789/doc_test_123/v1/report.docx',
              fileName: 'report.docx',
            },
            buffer: Buffer.from('mock-docx-data'),
          },
          {
            job: {
              ...dummyJobData,
              version: 2,
              storageKey: 'docs/user_test_789/doc_test_123/v2/book.xlsx',
              fileName: 'book.xlsx',
            },
            buffer: xlsxBuffer,
          },
          {
            job: {
              ...dummyJobData,
              version: 3,
              storageKey: 'docs/user_test_789/doc_test_123/v3/data.csv',
              fileName: 'data.csv',
            },
            buffer: Buffer.from('编号,名称\n1,苹果', 'utf-8'),
          },
        ];

        const mockStorage = {
          upload: vi.fn(),
          download: vi
            .fn()
            .mockResolvedValueOnce(structuredJobs[0].buffer)
            .mockResolvedValueOnce(structuredJobs[1].buffer)
            .mockResolvedValueOnce(structuredJobs[2].buffer),
          delete: vi.fn(),
          getUrl: vi.fn(),
        };
        const mockEmbedMany = vi.fn(async ({ values }: any) => ({
          embeddings: values.map(() => new Array(1024).fill(0.127)),
          usage: { tokens: values.length * 10 },
        }));
        const mockReplaceChunks = vi.fn(async (params: any) => {
          replaceCalls.push(params);
          return { chunkCount: params.chunks.length };
        });

        const deps = {
          prismaClient: createMockDb(),
          storage: mockStorage as any,
          embedTextsFn: asEmbedTexts(mockEmbedMany),
          replaceChunksFn: mockReplaceChunks as any,
        };

        for (const { job } of structuredJobs) {
          const result = await processRagIndexJob(job, deps);
          expect(result.success).toBe(true);
        }

        expect(mockStorage.upload).toHaveBeenCalledTimes(structuredJobs.length);
        for (const { job } of structuredJobs) {
          expect(mockStorage.upload).toHaveBeenCalledWith(
            deriveParsedContentKey(job.storageKey),
            expect.any(Buffer),
            'text/markdown'
          );
        }

        const uploadedTexts = mockStorage.upload.mock.calls.map((call: any[]) =>
          (call[1] as Buffer).toString('utf-8')
        );
        expect(uploadedTexts[0]).toContain('Word 标题');
        expect(uploadedTexts[1]).toContain('| 编号 | 名称 |');
        expect(uploadedTexts[2]).toContain('| 1 | 苹果 |');
      } finally {
        mammothSpy.mockRestore();
      }
    });

    it('TC03-7 URL 仅写自身源资产而不重复衍生上传', async () => {
      const sourceUrl = 'https://example.com/articles/one';
      mockDoc = { ...mockDoc!, sourceType: 'url', sourceUrl };
      const urlJobData: RagIndexJobData = {
        ...dummyJobData,
        sourceType: 'url',
        sourceUrl,
        storageKey: 'docs/user_test_789/url-1700000000000-abcd1234/v1/content.md',
        fileName: 'example.com/articles.md',
      };

      const mockStorage = {
        upload: vi.fn(),
        download: vi.fn(),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const mockGuardedFetch = vi.fn(async () => ({
        status: 200,
        finalUrl: sourceUrl,
        contentType: 'text/html; charset=utf-8',
        text: '<html><body><h1>单篇归档</h1><p>归档正文。</p></body></html>',
        buffer: Buffer.from('test'),
        isTruncated: false,
      }));
      const mockExtractContent = vi.fn(() => ({
        title: '单篇归档',
        markdown: '# 单篇归档\n\n归档正文。',
        contentLength: 30,
      }));
      const mockEmbedMany = vi.fn(async ({ values }: any) => ({
        embeddings: values.map(() => new Array(1024).fill(0.128)),
        usage: { tokens: values.length * 10 },
      }));
      const mockReplaceChunks = vi.fn(async (params: any) => {
        replaceCalls.push(params);
        return { chunkCount: params.chunks.length };
      });

      const result = await processRagIndexJob(urlJobData, {
        prismaClient: createMockDb(),
        storage: mockStorage as any,
        guardedFetchFn: mockGuardedFetch as any,
        extractContentFn: mockExtractContent as any,
        embedTextsFn: asEmbedTexts(mockEmbedMany),
        replaceChunksFn: mockReplaceChunks as any,
      });

      expect(result.success).toBe(true);
      expect(mockStorage.upload).toHaveBeenCalledTimes(1);
      expect(mockStorage.upload).toHaveBeenCalledWith(
        urlJobData.storageKey,
        expect.any(Buffer),
        'text/markdown'
      );
    });
  });

  describe('并发删除知识库/文档时的孤儿存储防护 (ADR-0090 / R2)', () => {
    it('URL 抓取期间文档被硬删除：上传前复查中止并阻止写入对象存储', async () => {
      const sourceUrl = 'https://example.com/articles/race';
      mockDoc = { ...mockDoc!, sourceType: 'url', sourceUrl };
      const urlJobData: RagIndexJobData = {
        ...dummyJobData,
        sourceType: 'url',
        sourceUrl,
        storageKey: 'docs/user_test_789/url-race/v1/content.md',
        fileName: 'example.com/race.md',
      };

      const mockStorage = {
        upload: vi.fn(),
        download: vi.fn(),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const mockGuardedFetch = vi.fn(async () => {
        // 模拟抓取外链期间知识库被并发硬删除
        mockDoc = null;
        return {
          status: 200,
          finalUrl: sourceUrl,
          contentType: 'text/html; charset=utf-8',
          text: '<html><body><h1>竞态文章</h1><p>正文内容。</p></body></html>',
          buffer: Buffer.from('test'),
          isTruncated: false,
        };
      });
      const mockExtractContent = vi.fn(() => ({
        title: '竞态文章',
        markdown: '# 竞态文章\n\n正文内容。',
        contentLength: 20,
      }));
      const mockReplaceChunks = vi.fn();

      const result = await processRagIndexJob(urlJobData, {
        prismaClient: createMockDb(),
        storage: mockStorage as any,
        guardedFetchFn: mockGuardedFetch as any,
        extractContentFn: mockExtractContent as any,
        replaceChunksFn: mockReplaceChunks as any,
      });

      expect(result.success).toBe(false);
      expect(result.errorMessage).toBe('文档不存在或已删除');
      expect(mockStorage.upload).not.toHaveBeenCalled();
      expect(mockReplaceChunks).not.toHaveBeenCalled();
    });

    it('结构化文档解析期间文档被硬删除：中止衍生 content.md 上传', async () => {
      const csvJobData: RagIndexJobData = {
        ...dummyJobData,
        fileName: 'race.csv',
        storageKey: 'docs/user_test_789/doc_race/v1/race.csv',
      };
      const mockStorage = {
        upload: vi.fn(),
        download: vi.fn(async () => {
          // 模拟下载原件后解析阶段知识库被并发硬删除
          mockDoc = null;
          return Buffer.from('列A,列B\n1,2', 'utf-8');
        }),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const mockReplaceChunks = vi.fn();

      const result = await processRagIndexJob(csvJobData, {
        prismaClient: createMockDb(),
        storage: mockStorage as any,
        replaceChunksFn: mockReplaceChunks as any,
      });

      expect(result.success).toBe(false);
      expect(result.errorMessage).toBe('文档不存在或已删除');
      expect(mockStorage.upload).not.toHaveBeenCalled();
      expect(mockReplaceChunks).not.toHaveBeenCalled();
    });

    it('衍生 content.md 上传后向量化阶段文档被硬删除：立即回收刚上传的孤儿衍生对象', async () => {
      const csvJobData: RagIndexJobData = {
        ...dummyJobData,
        fileName: 'orphan.csv',
        storageKey: 'docs/user_test_789/doc_orphan/v1/orphan.csv',
      };
      const expectedDerivedKey = deriveParsedContentKey(csvJobData.storageKey);
      const mockStorage = {
        upload: vi.fn(),
        download: vi.fn(async () => Buffer.from('列A,列B\n1,2', 'utf-8')),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const mockEmbedTexts = vi.fn(async () => {
        // 衍生正文上传已完成，向量化期间知识库被并发硬删除
        mockDoc = null;
        return [[0.1, 0.2]];
      });
      const mockReplaceChunks = vi.fn();

      const result = await processRagIndexJob(csvJobData, {
        prismaClient: createMockDb(),
        storage: mockStorage as any,
        embedTextsFn: mockEmbedTexts as any,
        replaceChunksFn: mockReplaceChunks as any,
      });

      expect(result.success).toBe(false);
      expect(result.errorMessage).toBe('文档不存在或已删除');
      expect(mockStorage.upload).toHaveBeenCalledWith(
        expectedDerivedKey,
        expect.any(Buffer),
        'text/markdown'
      );
      expect(mockStorage.delete).toHaveBeenCalledTimes(1);
      expect(mockStorage.delete).toHaveBeenCalledWith(expectedDerivedKey);
      expect(mockReplaceChunks).not.toHaveBeenCalled();
    });

    it('URL 源资产上传后更新标题时文档已被并发硬删：回收刚上传的源资产并跳过索引', async () => {
      const sourceUrl = 'https://example.com/articles/url-orphan';
      mockDoc = { ...mockDoc!, sourceType: 'url', sourceUrl };
      const urlJobData: RagIndexJobData = {
        ...dummyJobData,
        sourceType: 'url',
        sourceUrl,
        storageKey: 'docs/user_test_789/url-orphan/v1/content.md',
        fileName: 'example.com/url-orphan.md',
      };

      const mockStorage = {
        upload: vi.fn(async () => {
          // 上传刚完成后文档被硬删
          mockDoc = null;
        }),
        download: vi.fn(),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const mockGuardedFetch = vi.fn(async () => ({
        status: 200,
        finalUrl: sourceUrl,
        contentType: 'text/html; charset=utf-8',
        text: '<html><body><h1>孤儿防护</h1><p>正文。</p></body></html>',
        buffer: Buffer.from('test'),
        isTruncated: false,
      }));
      const mockExtractContent = vi.fn(() => ({
        title: '孤儿防护',
        markdown: '# 孤儿防护\n\n正文。',
        contentLength: 18,
      }));
      const mockDb = {
        document: {
          findUnique: vi.fn(async () => mockDoc),
          update: vi.fn(async (params: any) => {
            if (params?.data?.name && !mockDoc) {
              throw new Error('Record to update not found');
            }
            updateCalls.push(params);
            return mockDoc;
          }),
        },
      } as any;

      const result = await processRagIndexJob(urlJobData, {
        prismaClient: mockDb,
        storage: mockStorage as any,
        guardedFetchFn: mockGuardedFetch as any,
        extractContentFn: mockExtractContent as any,
      });

      expect(result.success).toBe(false);
      expect(result.errorMessage).toBe('文档不存在或已删除');
      expect(mockStorage.delete).toHaveBeenCalledTimes(1);
      expect(mockStorage.delete).toHaveBeenCalledWith(urlJobData.storageKey);
    });

    it('URL 源资产上传后遭遇致命解析错误且文档已被硬删：回收源资产且不抛 P2025', async () => {
      const sourceUrl = 'https://example.com/articles/empty-fatal';
      mockDoc = { ...mockDoc!, sourceType: 'url', sourceUrl };
      const urlJobData: RagIndexJobData = {
        ...dummyJobData,
        sourceType: 'url',
        sourceUrl,
        storageKey: 'docs/user_test_789/url-fatal/v1/content.md',
        fileName: 'example.com/empty-fatal.md',
      };

      const mockStorage = {
        upload: vi.fn(),
        download: vi.fn(),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const mockGuardedFetch = vi.fn(async () => ({
        status: 200,
        finalUrl: sourceUrl,
        contentType: 'text/html; charset=utf-8',
        text: '<html><body></body></html>',
        buffer: Buffer.from('test'),
        isTruncated: false,
      }));
      // 提取正文为空白，使后续 parseDocument 抛出 DocumentParseError(isFatal=true)
      const mockExtractContent = vi.fn(() => ({
        title: '空页',
        markdown: '   ',
        contentLength: 0,
      }));
      const mockDb = {
        document: {
          findUnique: vi.fn(async () => mockDoc),
          update: vi.fn(async (params: any) => {
            if (params?.data?.name) {
              // 标题刚落库完成，文档随即被并发硬删
              mockDoc = null;
              return { id: dummyJobData.documentId };
            }
            if (!mockDoc) {
              throw Object.assign(new Error('Record to update not found.'), { code: 'P2025' });
            }
            updateCalls.push(params);
            return mockDoc;
          }),
        },
      } as any;

      const result = await processRagIndexJob(urlJobData, {
        prismaClient: mockDb,
        storage: mockStorage as any,
        guardedFetchFn: mockGuardedFetch as any,
        extractContentFn: mockExtractContent as any,
      });

      expect(result.success).toBe(false);
      expect(result.errorMessage).toBe('文档不存在或已删除');
      expect(mockStorage.upload).toHaveBeenCalledTimes(1);
      expect(mockStorage.delete).toHaveBeenCalledTimes(1);
      expect(mockStorage.delete).toHaveBeenCalledWith(urlJobData.storageKey);
    });

    it('向量化失败且数据库复查与回写均断连：必须抛出原始向量化异常而非吞错', async () => {
      let findCalls = 0;
      const mockDb = {
        document: {
          findUnique: vi.fn(async () => {
            findCalls += 1;
            if (findCalls === 1) return mockDoc;
            throw new Error('ECONNREFUSED postgres');
          }),
          update: vi.fn(async (params: any) => {
            if (params?.data?.status === 'failed') {
              throw new Error('ECONNREFUSED postgres');
            }
            return mockDoc;
          }),
        },
      } as any;
      const { storage } = createDefaultDeps();
      const mockEmbedTexts = vi.fn(async () => {
        throw new Error('Embedding 503 Upstream Timeout');
      });

      await expect(
        processRagIndexJob(dummyJobData, {
          prismaClient: mockDb,
          storage: storage as any,
          embedTextsFn: mockEmbedTexts as any,
        })
      ).rejects.toThrow('Embedding 503 Upstream Timeout');
    });

    it('URL 文档向量化期间被文档级软删除：中止索引但不物理销毁源资产 (ADR-0090)', async () => {
      const sourceUrl = 'https://example.com/articles/soft-delete';
      mockDoc = { ...mockDoc!, sourceType: 'url', sourceUrl };
      const urlJobData: RagIndexJobData = {
        ...dummyJobData,
        sourceType: 'url',
        sourceUrl,
        storageKey: 'docs/user_test_789/url-soft/v1/content.md',
        fileName: 'example.com/soft.md',
      };
      const mockStorage = {
        upload: vi.fn(),
        download: vi.fn(),
        delete: vi.fn(),
        getUrl: vi.fn(),
      };
      const mockGuardedFetch = vi.fn(async () => ({
        status: 200,
        finalUrl: sourceUrl,
        contentType: 'text/html; charset=utf-8',
        text: '<html><body><h1>软删保留</h1><p>正文内容。</p></body></html>',
        buffer: Buffer.from('test'),
        isTruncated: false,
      }));
      const mockExtractContent = vi.fn(() => ({
        title: '软删保留',
        markdown: '# 软删保留\n\n正文内容。',
        contentLength: 20,
      }));
      const mockEmbedTexts = vi.fn(async () => {
        // 向量化期间发生文档级软删除（仅标记 deletedAt，保留对象存储原件）
        mockDoc = { ...mockDoc!, deletedAt: new Date() };
        return [[0.1, 0.2]];
      });
      const mockReplaceChunks = vi.fn();

      const result = await processRagIndexJob(urlJobData, {
        prismaClient: createMockDb(),
        storage: mockStorage as any,
        guardedFetchFn: mockGuardedFetch as any,
        extractContentFn: mockExtractContent as any,
        embedTextsFn: mockEmbedTexts as any,
        replaceChunksFn: mockReplaceChunks as any,
      });

      expect(result.success).toBe(false);
      expect(result.errorMessage).toBe('文档不存在或已删除');
      expect(mockReplaceChunks).not.toHaveBeenCalled();
      expect(mockStorage.delete).not.toHaveBeenCalled();
    });

    it('MD 文档（无新上传键）在向量化期间被软删除：落库前拦截，不得回写 ready 状态', async () => {
      const { storage } = createDefaultDeps({
        download: async () => Buffer.from('# 软删文档\n正文内容。', 'utf-8'),
      });
      const mockEmbedTexts = vi.fn(async () => {
        mockDoc = { ...mockDoc!, deletedAt: new Date() };
        return [[0.1, 0.2]];
      });
      const mockReplaceChunks = vi.fn();

      const result = await processRagIndexJob(dummyJobData, {
        prismaClient: createMockDb(),
        storage: storage as any,
        embedTextsFn: mockEmbedTexts as any,
        replaceChunksFn: mockReplaceChunks as any,
      });

      expect(result.success).toBe(false);
      expect(result.errorMessage).toBe('文档不存在或已删除');
      expect(mockReplaceChunks).not.toHaveBeenCalled();
    });

    it('并发硬删回收孤儿对象时存储 delete 失败：记录警告并安全中止，不抛异常重试', async () => {
      const csvJobData: RagIndexJobData = {
        ...dummyJobData,
        fileName: 'cleanup-fail.csv',
        storageKey: 'docs/user_test_789/doc_cleanup_fail/v1/cleanup-fail.csv',
      };
      const expectedDerivedKey = deriveParsedContentKey(csvJobData.storageKey);
      const mockStorage = {
        upload: vi.fn(),
        download: vi.fn(async () => Buffer.from('列A,列B\n1,2', 'utf-8')),
        delete: vi.fn(async () => {
          throw new Error('S3 503');
        }),
        getUrl: vi.fn(),
      };
      const mockEmbedTexts = vi.fn(async () => {
        mockDoc = null;
        return [[0.1, 0.2]];
      });
      const mockReplaceChunks = vi.fn();

      const result = await processRagIndexJob(csvJobData, {
        prismaClient: createMockDb(),
        storage: mockStorage as any,
        embedTextsFn: mockEmbedTexts as any,
        replaceChunksFn: mockReplaceChunks as any,
      });

      expect(result.success).toBe(false);
      expect(result.errorMessage).toBe('文档不存在或已删除');
      expect(mockStorage.delete).toHaveBeenCalledTimes(1);
      expect(mockStorage.delete).toHaveBeenCalledWith(expectedDerivedKey);
    });

    it('CSV 写入衍生正文后向量化抛错且并发硬删：向量化 catch 回收衍生对象并中止', async () => {
      const csvJobData: RagIndexJobData = {
        ...dummyJobData,
        fileName: 'embed-race.csv',
        storageKey: 'docs/user_test_789/doc_embed_race/v1/embed-race.csv',
      };
      const expectedDerivedKey = deriveParsedContentKey(csvJobData.storageKey);
      const { storage } = createDefaultDeps({
        download: async () => Buffer.from('列A,列B\n1,2', 'utf-8'),
      });
      const mockEmbedTexts = vi.fn(async () => {
        mockDoc = null;
        throw new Error('Embedding 接口失败');
      });

      const result = await processRagIndexJob(csvJobData, {
        prismaClient: createMockDb(),
        storage: storage as any,
        embedTextsFn: mockEmbedTexts as any,
      });

      expect(result.success).toBe(false);
      expect(result.errorMessage).toBe('文档不存在或已删除');
      expect(storage.delete).toHaveBeenCalledTimes(1);
      expect(storage.delete).toHaveBeenCalledWith(expectedDerivedKey);
    });

    it('CSV 写入衍生正文后切片事务抛 P2025 且并发硬删：落库 catch 回收衍生对象并中止', async () => {
      const csvJobData: RagIndexJobData = {
        ...dummyJobData,
        fileName: 'replace-race.csv',
        storageKey: 'docs/user_test_789/doc_replace_race/v1/replace-race.csv',
      };
      const expectedDerivedKey = deriveParsedContentKey(csvJobData.storageKey);
      const { storage, embedTextsFn } = createDefaultDeps({
        download: async () => Buffer.from('列A,列B\n1,2', 'utf-8'),
      });
      const mockReplaceChunks = vi.fn(async () => {
        mockDoc = null;
        throw Object.assign(new Error('Foreign key or record not found'), { code: 'P2025' });
      });

      const result = await processRagIndexJob(csvJobData, {
        prismaClient: createMockDb(),
        storage: storage as any,
        embedTextsFn: embedTextsFn as any,
        replaceChunksFn: mockReplaceChunks as any,
      });

      expect(result.success).toBe(false);
      expect(result.errorMessage).toBe('文档不存在或已删除');
      expect(storage.delete).toHaveBeenCalledTimes(1);
      expect(storage.delete).toHaveBeenCalledWith(expectedDerivedKey);
    });
  });

  describe('投递执行权、租约防覆写与故障分级 (ADR-0108)', () => {
    it('投递意图已为 ready 时直接返回 success=true，不重复下载、向量化或写切片', async () => {
      const { deps, storage, embedTextsFn, replaceChunksFn } = createDefaultDeps();
      const claimDispatchFn = vi.fn(async () => ({
        status: 'already_ready' as const,
        intent: { id: 'intent_1', deliveryStage: 'ready' } as any,
      }));

      const result = await processRagIndexJob(dummyJobData, {
        ...deps,
        claimDispatchFn,
      });

      expect(result.success).toBe(true);
      expect(claimDispatchFn).toHaveBeenCalledTimes(1);
      expect(storage.download).not.toHaveBeenCalled();
      expect(embedTextsFn).not.toHaveBeenCalled();
      expect(replaceChunksFn).not.toHaveBeenCalled();
    });

    it('租约被其他活跃执行者持有时直接跳过，不下载或向量化', async () => {
      const { deps, storage, embedTextsFn, replaceChunksFn } = createDefaultDeps();
      const claimDispatchFn = vi.fn(async () => ({
        status: 'busy' as const,
        intent: { id: 'intent_1', deliveryStage: 'processing' } as any,
      }));

      const result = await processRagIndexJob(dummyJobData, {
        ...deps,
        claimDispatchFn,
      });

      expect(result.success).toBe(false);
      expect(result.errorMessage).toContain('其他执行者');
      expect(storage.download).not.toHaveBeenCalled();
      expect(embedTextsFn).not.toHaveBeenCalled();
      expect(replaceChunksFn).not.toHaveBeenCalled();
    });

    it('成功领取租约后将 leaseToken 传递给 replaceDocumentChunksInTransaction 原子发布', async () => {
      const { deps, replaceChunksFn } = createDefaultDeps();
      const claimDispatchFn = vi.fn(async () => ({
        status: 'claimed' as const,
        leaseToken: 'lease_token_abc',
        leaseExpiresAt: new Date(Date.now() + 60_000),
        intent: { id: 'intent_1', deliveryStage: 'processing', attemptCount: 1, maxAttempts: 3 } as any,
      }));

      const result = await processRagIndexJob(dummyJobData, {
        ...deps,
        claimDispatchFn,
      });

      expect(result.success).toBe(true);
      expect(replaceChunksFn).toHaveBeenCalledWith(
        expect.objectContaining({
          documentId: dummyJobData.documentId,
          version: dummyJobData.version,
          leaseToken: 'lease_token_abc',
        })
      );
    });

    it('致命解析错误调用 recordDispatchFailure(isFatal=true) 并返回中文修复提示', async () => {
      const corruptedJob = {
        ...dummyJobData,
        fileName: 'bad.pdf',
        storageKey: 'docs/user_test_789/doc_test_123/v1/bad.pdf',
      };
      const { deps } = createDefaultDeps({
        download: async () => Buffer.from('not-a-pdf'),
      });
      const claimDispatchFn = vi.fn(async () => ({
        status: 'claimed' as const,
        leaseToken: 'lease_fatal_1',
        leaseExpiresAt: new Date(Date.now() + 60_000),
        intent: { id: 'intent_1', deliveryStage: 'processing', attemptCount: 1, maxAttempts: 3 } as any,
      }));
      const recordDispatchFailureFn = vi.fn(async () => ({
        updated: true,
        exhausted: true,
        intent: null,
      }));

      const result = await processRagIndexJob(corruptedJob, {
        ...deps,
        claimDispatchFn,
        recordDispatchFailureFn,
      });

      expect(result.success).toBe(false);
      expect(result.isFatal).toBe(true);
      expect(recordDispatchFailureFn).toHaveBeenCalledWith(
        expect.objectContaining({
          documentId: corruptedJob.documentId,
          documentVersion: corruptedJob.version,
          leaseToken: 'lease_fatal_1',
          isFatal: true,
        }),
        expect.anything()
      );
    });

    it('暂时向量化故障调用 recordDispatchFailure(isFatal=false) 且不提前将文档置为 failed', async () => {
      const { deps } = createDefaultDeps({
        embedMany: vi.fn(async () => {
          throw new Error('503 Service Unavailable');
        }),
      });
      const claimDispatchFn = vi.fn(async () => ({
        status: 'claimed' as const,
        leaseToken: 'lease_temp_1',
        leaseExpiresAt: new Date(Date.now() + 60_000),
        intent: { id: 'intent_1', deliveryStage: 'processing', attemptCount: 1, maxAttempts: 3 } as any,
      }));
      const recordDispatchFailureFn = vi.fn(async () => ({
        updated: true,
        exhausted: false,
        intent: null,
      }));

      await expect(
        processRagIndexJob(dummyJobData, {
          ...deps,
          claimDispatchFn,
          recordDispatchFailureFn,
        })
      ).rejects.toThrow('503 Service Unavailable');

      expect(recordDispatchFailureFn).toHaveBeenCalledWith(
        expect.objectContaining({
          leaseToken: 'lease_temp_1',
          isFatal: false,
        }),
        expect.anything()
      );
      // 未直接调用 db.document.update 置 failed（由 recordDispatchFailure 统一判定是否耗尽）
      const failedUpdates = updateCalls.filter((c) => c.data.status === 'failed');
      expect(failedUpdates).toHaveLength(0);
    });

    it('发布阶段遇到租约失效异常时不覆写文档为 failed 也不向外重抛', async () => {
      const { DispatchLeaseLostError } = await import('@repo/db');
      const { deps } = createDefaultDeps({
        replaceChunks: vi.fn(async () => {
          throw new DispatchLeaseLostError(dummyJobData.documentId, dummyJobData.version);
        }),
      });
      const claimDispatchFn = vi.fn(async () => ({
        status: 'claimed' as const,
        leaseToken: 'lease_stale_1',
        leaseExpiresAt: new Date(Date.now() + 60_000),
        intent: { id: 'intent_1', deliveryStage: 'processing', attemptCount: 1, maxAttempts: 3 } as any,
      }));
      const recordDispatchFailureFn = vi.fn();

      const result = await processRagIndexJob(dummyJobData, {
        ...deps,
        claimDispatchFn,
        recordDispatchFailureFn,
      });

      expect(result.success).toBe(false);
      expect(recordDispatchFailureFn).not.toHaveBeenCalled();
      const failedUpdates = updateCalls.filter((c) => c.data.status === 'failed');
      expect(failedUpdates).toHaveLength(0);
    });
  });

  describe('双版本与迟到任务保护 (ADR-0108 · 工单 03)', () => {
    it('迟到旧任务（job.version < doc.version）直接跳过，绝不修改文档状态或发布切片', async () => {
      mockDoc = {
        id: dummyJobData.documentId,
        status: 'ready',
        version: 3,
        servingVersion: 1,
        deletedAt: null,
        errorMessage: null,
      };
      const replaceChunksFn = vi.fn();
      const downloadFn = vi.fn();

      const result = await processRagIndexJob(
        { ...dummyJobData, version: 2 },
        {
          prismaClient: createMockDb(),
          storage: { download: downloadFn, upload: vi.fn(), delete: vi.fn(), getUrl: vi.fn() } as any,
          embedTextsFn: vi.fn() as any,
          replaceChunksFn: replaceChunksFn as any,
        }
      );

      expect(result.success).toBe(false);
      expect(result.errorMessage).toContain('过期');
      expect(downloadFn).not.toHaveBeenCalled();
      expect(replaceChunksFn).not.toHaveBeenCalled();
      expect(updateCalls).toHaveLength(0);
    });

    it('已有 servingVersion 服务时，处理新版 v2 不将 Document.status 改为 processing', async () => {
      mockDoc = {
        id: dummyJobData.documentId,
        status: 'ready',
        version: 2,
        servingVersion: 1,
        deletedAt: null,
        errorMessage: null,
      };
      const replaceChunksFn = vi.fn(async (params: any) => {
        replaceCalls.push(params);
        return { chunkCount: params.chunks.length };
      });

      const result = await processRagIndexJob(
        {
          ...dummyJobData,
          version: 2,
          storageKey: 'docs/user_test_789/doc_test_123/v2/test.md',
        },
        {
          prismaClient: createMockDb(),
          storage: {
            download: vi.fn(async () => Buffer.from('# 第二版\n\n新正文内容。', 'utf-8')),
            upload: vi.fn(),
            delete: vi.fn(),
            getUrl: vi.fn(),
          } as any,
          embedTextsFn: vi.fn(async (texts: string[]) => texts.map(() => new Array(1024).fill(0.1))) as any,
          replaceChunksFn: replaceChunksFn as any,
        }
      );

      expect(result.success).toBe(true);
      const processingUpdates = updateCalls.filter((c) => c.data.status === 'processing');
      expect(processingUpdates).toHaveLength(0);
      expect(replaceChunksFn).toHaveBeenCalledWith(
        expect.objectContaining({
          documentId: dummyJobData.documentId,
          version: 2,
          storageKey: 'docs/user_test_789/doc_test_123/v2/test.md',
        })
      );
    });

    it('发布阶段抛出 StaleDocumentVersionError 时安全跳过，不标记失败也不抛异常', async () => {
      const { StaleDocumentVersionError } = await import('@repo/db');
      mockDoc = {
        id: dummyJobData.documentId,
        status: 'ready',
        version: 2,
        servingVersion: 1,
        deletedAt: null,
        errorMessage: null,
      };
      const recordDispatchFailureFn = vi.fn();

      const result = await processRagIndexJob(
        {
          ...dummyJobData,
          version: 2,
          storageKey: 'docs/user_test_789/doc_test_123/v2/test.md',
        },
        {
          prismaClient: createMockDb(),
          storage: {
            download: vi.fn(async () => Buffer.from('# 第二版\n\n新正文。', 'utf-8')),
            upload: vi.fn(),
            delete: vi.fn(),
            getUrl: vi.fn(),
          } as any,
          embedTextsFn: vi.fn(async (texts: string[]) => texts.map(() => new Array(1024).fill(0.1))) as any,
          replaceChunksFn: vi.fn(async () => {
            throw new StaleDocumentVersionError(dummyJobData.documentId, 2, 3, 1);
          }) as any,
          recordDispatchFailureFn,
        }
      );

      expect(result.success).toBe(false);
      expect(recordDispatchFailureFn).not.toHaveBeenCalled();
      expect(updateCalls.filter((c) => c.data.status === 'failed')).toHaveLength(0);
    });

    it('所属知识库已归档时直接跳过索引，不下载、不上传、不写切片且不标记失败', async () => {
      mockDoc = {
        id: dummyJobData.documentId,
        status: 'pending',
        version: 1,
        servingVersion: null,
        deletedAt: null,
        errorMessage: null,
        knowledgeBase: { status: 'archived' },
      } as any;
      const download = vi.fn();
      const replaceChunksFn = vi.fn();

      const result = await processRagIndexJob(dummyJobData, {
        prismaClient: createMockDb(),
        storage: {
          download,
          upload: vi.fn(),
          delete: vi.fn(),
          getUrl: vi.fn(),
        } as any,
        embedTextsFn: vi.fn() as any,
        replaceChunksFn: replaceChunksFn as any,
      });

      expect(result.success).toBe(false);
      expect(result.errorMessage).toContain('归档');
      expect(download).not.toHaveBeenCalled();
      expect(replaceChunksFn).not.toHaveBeenCalled();
      expect(updateCalls).toHaveLength(0);
    });

    it('衍生对象上传后并发软删且存在 storageReclaimTask 表时登记 late_worker_orphan 回收任务', async () => {
      const csvKey = 'docs/user_test_789/doc_csv/v1/table.csv';
      const derivedKey = 'docs/user_test_789/doc_csv/v1/content.md';
      mockDoc = {
        id: dummyJobData.documentId,
        status: 'pending',
        version: 1,
        servingVersion: null,
        deletedAt: null,
        errorMessage: null,
      };
      const createdReclaimTasks: Array<Record<string, unknown>> = [];
      const mockDb = {
        ...createMockDb(),
        storageReclaimTask: {
          findFirst: vi.fn(async () => null),
          create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
            const row = { id: `reclaim_${createdReclaimTasks.length + 1}`, ...data };
            createdReclaimTasks.push(row);
            return row;
          }),
          findMany: vi.fn(async () => createdReclaimTasks),
          update: vi.fn(async () => ({})),
        },
        $queryRaw: vi.fn(async () => []),
      };
      const mockStorage = {
        download: vi.fn(async () => Buffer.from('col1,col2\na,b\n', 'utf-8')),
        upload: vi.fn(async () => {}),
        delete: vi.fn(async () => {}),
        getUrl: vi.fn(),
      };
      const result = await processRagIndexJob(
        {
          ...dummyJobData,
          storageKey: csvKey,
          fileName: 'table.csv',
        },
        {
          prismaClient: mockDb as any,
          storage: mockStorage as any,
          embedTextsFn: vi.fn(async () => {
            mockDoc = { ...mockDoc!, deletedAt: new Date() };
            return [[0.1, 0.2]];
          }) as any,
          replaceChunksFn: vi.fn() as any,
        }
      );

      expect(result.success).toBe(false);
      expect(createdReclaimTasks.length).toBeGreaterThanOrEqual(1);
      expect(createdReclaimTasks[0]).toMatchObject({
        storageKey: derivedKey,
        reason: 'late_worker_orphan',
      });
    });

    it('工单 20: 表格解析覆盖统计写入 metadata.parseCoverage 且切片元数据透传 sheetName/rowRange/columnRange', async () => {
      const csvKey = 'docs/user_test_789/doc_csv_cov/v1/wide.csv';
      mockDoc = {
        id: dummyJobData.documentId,
        status: 'pending',
        version: 1,
        servingVersion: null,
        deletedAt: null,
        errorMessage: null,
      };
      const replaceChunksFn = vi.fn(async () => ({ chunkCount: 1 }));
      const headers = Array.from({ length: 16 }, (_, i) => `C${i + 1}`).join(',');
      const row = Array.from({ length: 16 }, (_, i) => (i === 15 ? 'ZX94' : `V${i + 1}`)).join(',');
      const csvBuffer = Buffer.from(`${headers}\n${row}\n`, 'utf-8');

      const result = await processRagIndexJob(
        {
          ...dummyJobData,
          storageKey: csvKey,
          fileName: 'wide.csv',
        },
        {
          prismaClient: createMockDb(),
          storage: {
            download: vi.fn(async () => csvBuffer),
            upload: vi.fn(async () => {}),
            delete: vi.fn(async () => {}),
            getUrl: vi.fn(),
          } as any,
          embedTextsFn: vi.fn(async () => [[0.1, 0.2]]) as any,
          replaceChunksFn: replaceChunksFn as any,
        }
      );

      expect(result.success).toBe(true);
      expect(replaceChunksFn).toHaveBeenCalledTimes(1);
      const callArg = (replaceChunksFn as any).mock.calls[0][0];
      expect(callArg.metadata.parseCoverage).toBeDefined();
      expect(callArg.metadata.parseCoverage.status).toBe('full');
      expect(callArg.chunks[0].metadata).toMatchObject({
        rowRange: expect.any(String),
        columnRange: expect.any(String),
      });
    });
  });
});

