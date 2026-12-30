import { describe, expect, it } from 'vitest';
import type { FaqEligibilityCandidate, RetrievedChunk } from '@repo/shared';
import {
  buildDepositTargetUrl,
  buildDepositVerificationQuery,
  evaluateArtifactVerificationResult,
  evaluateFaqVerificationResult,
} from './deposit-verification-rules';

function makeFaqCandidate(overrides: Partial<FaqEligibilityCandidate> = {}): FaqEligibilityCandidate {
  return {
    faqId: 'faq_new',
    knowledgeBaseId: 'kb_1',
    question: '退款期限是多少天？',
    answer: '购买后 7 天内可申请退款（仅限未拆封商品）。',
    matchedQuestionText: '退款期限是多少天？',
    similarity: 0.94,
    isIndependent: true,
    sourceDocumentId: null,
    sourceDocumentVersion: null,
    sourceMetadataSnapshot: null,
    ...overrides,
  };
}

function makeChunk(overrides: Partial<RetrievedChunk> = {}): RetrievedChunk {
  const documentId = overrides.documentId ?? 'doc_new';
  const documentName = overrides.documentName ?? '售后标准手册';
  const documentVersion = overrides.documentVersion ?? 1;
  const content = overrides.content ?? '| 项目 | 标准 |\n| 退款期限 | 7 天（仅限未拆封商品） |';
  return {
    chunkId: 'chunk_1',
    documentId,
    documentName,
    documentVersion,
    content,
    contentSegmented: content,
    score: 0.92,
    denseRank: 1,
    lexicalRank: 1,
    citationAnchor: {
      knowledgeBaseId: 'kb_1',
      documentId,
      documentName,
      documentVersion,
      chunkIndex: 0,
      pageNumber: 1,
      headingPath: null,
    },
    ...overrides,
  };
}

describe('buildDepositTargetUrl 知识库深链约定', () => {
  it('构造文档深链与 FAQ 深链，按需附带 conversationId', () => {
    expect(
      buildDepositTargetUrl({
        assetKind: 'document',
        knowledgeBaseId: 'kb_1',
        targetDocumentId: 'doc_9',
        conversationId: 'conv_2',
      })
    ).toBe('/knowledge?kbId=kb_1&docId=doc_9&fromChat=1&conversationId=conv_2');

    expect(
      buildDepositTargetUrl({
        assetKind: 'faq',
        knowledgeBaseId: 'kb_1',
        targetFaqId: 'faq_3',
      })
    ).toBe('/knowledge?kbId=kb_1&tab=faqs&faqId=faq_3&fromChat=1');
  });
});

describe('buildDepositVerificationQuery 核验问题构造', () => {
  it('FAQ 自动取标准问且绝不拼入答案，过短或无语义问法返回 no_reliable_question', () => {
    const ok = buildDepositVerificationQuery({
      assetKind: 'faq',
      question: '退款期限是多少？',
      answer: '7 天内可退（仅限未拆封商品）。',
    });
    expect(ok.status).toBe('ready');
    if (ok.status === 'ready') {
      expect(ok.query).toBe('退款期限是多少？');
      expect(ok.query).not.toContain('7 天');
      expect(ok.query).not.toContain('未拆封');
      expect(ok.source).toBe('faq_question');
      expect(ok.expectedFact.value).toBe('7');
      expect(ok.expectedFact.unit).toBe('天');
    }

    const tooShort = buildDepositVerificationQuery({
      assetKind: 'faq',
      question: '好？',
      answer: '可以。',
    });
    expect(tooShort.status).toBe('no_reliable_question');

    const vague = buildDepositVerificationQuery({
      assetKind: 'faq',
      question: '怎么办',
      answer: '联系客服处理。',
    });
    expect(vague.status).toBe('no_reliable_question');
  });

  it('支持用户补充问题，但拒绝空白问题或把预期答案拼进问题', () => {
    const empty = buildDepositVerificationQuery({
      assetKind: 'faq',
      question: '退款期限是多少？',
      answer: '7 天内可退',
      customQuery: '   ',
    });
    expect(empty.status).toBe('invalid_custom_query');

    const leakedFaq = buildDepositVerificationQuery({
      assetKind: 'faq',
      question: '退款期限是多少？',
      answer: '7 天内可退',
      customQuery: '退款期限是不是 7 天内可退？',
    });
    expect(leakedFaq.status).toBe('invalid_custom_query');

    const leakedArtifact = buildDepositVerificationQuery({
      assetKind: 'artifact',
      content: '报销上限：500 元/天',
      customQuery: '报销上限是不是 500 元',
      expectedFact: { value: '500', unit: '元' },
    });
    expect(leakedArtifact.status).toBe('invalid_custom_query');

    const customOk = buildDepositVerificationQuery({
      assetKind: 'faq',
      question: '退款期限是多少？',
      answer: '7 天内可退',
      customQuery: '买完商品多久内支持退款？',
    });
    expect(customOk.status).toBe('ready');
    if (customOk.status === 'ready') {
      expect(customOk.source).toBe('custom');
      expect(customOk.query).toBe('买完商品多久内支持退款？');
    }

    // 长度 >= 2 的预期值出现在自定义问题中必须被拦截；长度 1 且无单位则不误拦
    const leakedLen2 = buildDepositVerificationQuery({
      assetKind: 'artifact',
      content: '审批级别：12',
      customQuery: '审批级别是不是 12 级？',
      expectedFact: { value: '12' },
    });
    expect(leakedLen2.status).toBe('invalid_custom_query');

    const safeLen1 = buildDepositVerificationQuery({
      assetKind: 'artifact',
      content: '评分等级：7',
      customQuery: '第 7 项指标怎么算？',
      expectedFact: { value: '7' },
    });
    expect(safeLen1.status).toBe('ready');
  });

  it('产物从 Markdown 表格抽取不含预期答案的行标识+列名问题与核对点', () => {
    const plan = buildDepositVerificationQuery({
      assetKind: 'artifact',
      title: '差旅制度',
      content: [
        '# 差旅标准',
        '',
        '| 职级 | 住宿上限 |',
        '| --- | --- |',
        '| 正式员工 | 500 元（一线城市） |',
      ].join('\n'),
    });

    expect(plan.status).toBe('ready');
    if (plan.status === 'ready') {
      expect(plan.source).toBe('table_row');
      expect(plan.query).toContain('正式员工');
      expect(plan.query).toContain('住宿上限');
      expect(plan.query).not.toContain('500');
      expect(plan.expectedFact.value).toBe('500');
      expect(plan.expectedFact.unit).toBe('元');
      expect(plan.expectedFact.condition).toContain('一线城市');
    }
  });

  it('产物从结构化键值/条款及代码定义抽取核对问题，严禁仅凭标题构造问题', () => {
    const kvPlan = buildDepositVerificationQuery({
      assetKind: 'artifact',
      title: '熔断说明',
      content: '# 熔断说明\n\n- 熔断阈值：3 次（连续失败时触发）',
    });
    expect(kvPlan.status).toBe('ready');
    if (kvPlan.status === 'ready') {
      expect(kvPlan.source).toBe('key_value');
      expect(kvPlan.query).toContain('熔断阈值');
      expect(kvPlan.query).not.toContain('3');
      expect(kvPlan.expectedFact.value).toBe('3');
      expect(kvPlan.expectedFact.unit).toBe('次');
    }

    const codePlan = buildDepositVerificationQuery({
      assetKind: 'artifact',
      title: '重试配置',
      content: '```ts\nexport const MAX_RETRY_COUNT = 5;\n```',
    });
    expect(codePlan.status).toBe('ready');
    if (codePlan.status === 'ready') {
      expect(codePlan.source).toBe('code_symbol');
      expect(codePlan.query).toContain('MAX_RETRY_COUNT');
      expect(codePlan.query).not.toContain('5');
      expect(codePlan.expectedFact.value).toBe('5');
    }

    const headingOnly = buildDepositVerificationQuery({
      assetKind: 'artifact',
      title: '年度总结',
      content: '# 年度总结\n\n本报告梳理了今年的主要方向。',
    });
    expect(headingOnly.status).toBe('no_reliable_question');

    // 表格单元格仅为占位符（如「待定」）时不应提取为有效 expectedFact.value
    const placeholderTable = buildDepositVerificationQuery({
      assetKind: 'artifact',
      title: '费用表',
      content: '| 项目 | 标准 |\n| --- | --- |\n| 餐饮补贴 | 待定（以通知为准） |',
    });
    if (placeholderTable.status === 'ready') {
      expect(placeholderTable.expectedFact.value).toBeUndefined();
      expect(placeholderTable.expectedFact.condition).toContain('以通知为准');
    } else {
      expect(placeholderTable.status).toBe('no_reliable_question');
    }

    // expectedFact 仅含 unit 时仍被保留而非视为空
    const unitOnly = buildDepositVerificationQuery({
      assetKind: 'artifact',
      content: '响应时限：15 分钟',
      customQuery: '响应时限是多少？',
      expectedFact: { unit: '分钟' },
    });
    expect(unitOnly.status).toBe('ready');
    if (unitOnly.status === 'ready') {
      expect(unitOnly.expectedFact).toEqual({ unit: '分钟' });
    }
  });
});

describe('evaluateFaqVerificationResult 标准问答核验判定', () => {
  it('命中本次 FAQ 且答案值/单位/条件一致时返回 verified', () => {
    const target = makeFaqCandidate();
    const res = evaluateFaqVerificationResult({
      query: '退款期限是多少天？',
      targetFaqId: 'faq_new',
      expectedAnswer: target.answer,
      expectedFact: { value: '7', unit: '天', condition: '未拆封' },
      overallStatus: 'ok',
      eligibleFaqs: [target],
      chunks: [],
    });
    expect(res.verificationStatus).toBe('verified');
    expect(res.reasonCode).toBe('verified');
  });

  it('查询失败、未命中、旧条目排首位分别返回对应失败原因', () => {
    const failed = evaluateFaqVerificationResult({
      query: '退款期限是多少天？',
      targetFaqId: 'faq_new',
      expectedAnswer: '7 天',
      overallStatus: 'all_failed',
      eligibleFaqs: [],
      chunks: [],
      errorReason: '向量库超时',
    });
    expect(failed.verificationStatus).toBe('verification_failed');
    expect(failed.reasonCode).toBe('query_failed');

    const notHit = evaluateFaqVerificationResult({
      query: '退款期限是多少天？',
      targetFaqId: 'faq_new',
      expectedAnswer: '7 天',
      overallStatus: 'empty',
      eligibleFaqs: [],
      chunks: [],
    });
    expect(notHit.reasonCode).toBe('not_hit');

    const oldWins = evaluateFaqVerificationResult({
      query: '退款期限是多少天？',
      targetFaqId: 'faq_new',
      expectedAnswer: '购买后 7 天内可申请退款（仅限未拆封商品）。',
      overallStatus: 'ok',
      eligibleFaqs: [
        makeFaqCandidate({ faqId: 'faq_old', similarity: 0.96 }),
        makeFaqCandidate({ faqId: 'faq_new', similarity: 0.94 }),
      ],
      chunks: [],
    });
    expect(oldWins.verificationStatus).toBe('verification_failed');
    expect(oldWins.reasonCode).toBe('hit_stale_or_other');
  });

  it('存在同题未决冲突返回 unresolved_conflict 与冲突摘要；命中其他一致条目不误报冲突', () => {
    const conflict = evaluateFaqVerificationResult({
      query: '退款期限是多少天？',
      targetFaqId: 'faq_new',
      expectedAnswer: '7 天内可退款。',
      overallStatus: 'ok',
      eligibleFaqs: [
        makeFaqCandidate({ faqId: 'faq_new', answer: '7 天内可退款。' }),
        makeFaqCandidate({ faqId: 'faq_old', answer: '15 天内可退款。' }),
      ],
      chunks: [],
    });
    expect(conflict.verificationStatus).toBe('verification_failed');
    expect(conflict.reasonCode).toBe('unresolved_conflict');
    expect(conflict.conflictSummary?.status).toBe('unresolved');
    expect(conflict.reason).toContain('暂不自动直出');

    const consistentOther = evaluateFaqVerificationResult({
      query: '退款期限是多少天？',
      targetFaqId: 'faq_new',
      expectedAnswer: '7 天内可退款。',
      overallStatus: 'ok',
      eligibleFaqs: [
        makeFaqCandidate({ faqId: 'faq_other', answer: '7 天内可退款。' }),
      ],
      chunks: [],
    });
    expect(consistentOther.reasonCode).toBe('hit_stale_or_other');
    expect(consistentOther.conflictSummary).toBeUndefined();
  });

  it('答案值/单位/否定词/适用条件或来源文档版本不符，或与正文冲突时核验失败', () => {
    const negated = evaluateFaqVerificationResult({
      query: '退款期限是多少天？',
      targetFaqId: 'faq_new',
      expectedAnswer: '购买后 7 天内可申请退款（仅限未拆封商品）。',
      overallStatus: 'ok',
      eligibleFaqs: [
        makeFaqCandidate({ answer: '购买后 7 天内不允许申请退款。' }),
      ],
      chunks: [],
    });
    expect(negated.reasonCode).toBe('answer_mismatch');

    const wrongSourceVersion = evaluateFaqVerificationResult({
      query: '退款期限是多少天？',
      targetFaqId: 'faq_new',
      expectedAnswer: '7 天内可退款。',
      expectedSourceDocumentVersion: 3,
      overallStatus: 'ok',
      eligibleFaqs: [
        makeFaqCandidate({
          answer: '7 天内可退款。',
          isIndependent: false,
          sourceDocumentId: 'doc_src',
          sourceDocumentVersion: 2,
        }),
      ],
      chunks: [],
    });
    expect(wrongSourceVersion.reasonCode).toBe('answer_mismatch');

    const docConflict = evaluateFaqVerificationResult({
      query: '退款期限是多少天？',
      targetFaqId: 'faq_new',
      expectedAnswer: '7 天内可退款。',
      overallStatus: 'ok',
      eligibleFaqs: [makeFaqCandidate({ answer: '7 天内可退款。' })],
      chunks: [
        makeChunk({
          documentId: 'doc_other',
          documentName: '旧售后制度',
          content: '退款期限为 15 天内可办理。',
        }),
      ],
    });
    expect(docConflict.reasonCode).toBe('unresolved_conflict');
    expect(docConflict.conflictSummary?.kind).toBe('faq_vs_doc');
  });
});

describe('evaluateArtifactVerificationResult 产物文档核验判定', () => {
  it('命中本次文档与对应版本且值、单位与条件一致才返回 verified', () => {
    const res = evaluateArtifactVerificationResult({
      query: '「退款期限」的标准是什么？',
      targetDocumentId: 'doc_new',
      expectedVersion: 2,
      expectedTitle: '售后标准手册',
      expectedFact: { value: '7', unit: '天', condition: '未拆封' },
      overallStatus: 'ok',
      chunks: [makeChunk({ documentId: 'doc_new', documentVersion: 2 })],
    });
    expect(res.verificationStatus).toBe('verified');
    expect(res.reasonCode).toBe('verified');
  });

  it('区分查询失败、零命中、仅同名或旧版、被旧文档压住以及答案不符', () => {
    expect(
      evaluateArtifactVerificationResult({
        query: '退款期限？',
        targetDocumentId: 'doc_new',
        expectedVersion: 2,
        expectedFact: { value: '7', unit: '天' },
        overallStatus: 'all_failed',
        chunks: [],
      }).reasonCode
    ).toBe('query_failed');

    expect(
      evaluateArtifactVerificationResult({
        query: '退款期限？',
        targetDocumentId: 'doc_new',
        expectedVersion: 2,
        expectedFact: { value: '7', unit: '天' },
        overallStatus: 'empty',
        chunks: [],
      }).reasonCode
    ).toBe('not_hit');

    expect(
      evaluateArtifactVerificationResult({
        query: '退款期限？',
        targetDocumentId: 'doc_new',
        expectedVersion: 2,
        expectedTitle: '售后标准手册',
        expectedFact: { value: '7', unit: '天' },
        overallStatus: 'ok',
        chunks: [makeChunk({ documentId: 'doc_new', documentVersion: 1 })],
      }).reasonCode
    ).toBe('hit_wrong_version_or_name_only');

    expect(
      evaluateArtifactVerificationResult({
        query: '退款期限？',
        targetDocumentId: 'doc_new',
        expectedVersion: 2,
        expectedTitle: '售后标准手册',
        expectedFact: { value: '7', unit: '天' },
        overallStatus: 'ok',
        chunks: [
          makeChunk({ documentId: 'doc_same_name', documentName: '售后标准手册', documentVersion: 2 }),
        ],
      }).reasonCode
    ).toBe('hit_wrong_version_or_name_only');

    expect(
      evaluateArtifactVerificationResult({
        query: '退款期限？',
        targetDocumentId: 'doc_new',
        expectedVersion: 2,
        expectedTitle: '售后标准手册',
        expectedFact: { value: '7', unit: '天' },
        overallStatus: 'ok',
        chunks: [
          makeChunk({ documentId: 'doc_old', documentName: '旧版制度', documentVersion: 1 }),
          makeChunk({ documentId: 'doc_new', documentVersion: 2 }),
        ],
      }).reasonCode
    ).toBe('hit_stale_or_other');

    expect(
      evaluateArtifactVerificationResult({
        query: '退款期限？',
        targetDocumentId: 'doc_new',
        expectedVersion: 2,
        expectedFact: { value: '7', unit: '天', condition: '一线城市' },
        overallStatus: 'ok',
        chunks: [
          makeChunk({
            documentId: 'doc_new',
            documentVersion: 2,
            content: '| 项目 | 标准 |\n| 退款期限 | 15 天（二线城市） |',
          }),
        ],
      }).reasonCode
    ).toBe('answer_mismatch');
  });
});
