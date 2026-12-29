import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { parseTableBuffer, parseCsvString } from '../table-parser';
import { RAG_TABLE_CONFIG } from '@repo/shared';

describe('表格结构化解析与表头上下文注入器 (table-parser)', () => {
  it('正确解析 Excel (.xlsx) 包含多 Sheet 并为切片注入表头与工作表上下文', async () => {
    const wb = XLSX.utils.book_new();

    // Sheet 1: 研发团队
    const wsDev = XLSX.utils.aoa_to_sheet([
      ['工号', '姓名', '职位', '城市'],
      ['RD001', '张三', '前端架构师', '北京'],
      ['RD002', '李四', '后端工程师', '上海'],
    ]);
    XLSX.utils.book_append_sheet(wb, wsDev, '研发团队');

    // Sheet 2: 市场团队
    const wsMkt = XLSX.utils.aoa_to_sheet([
      ['工号', '姓名', '职位', '城市'],
      ['MK001', '王五', '运营总监', '深圳'],
    ]);
    XLSX.utils.book_append_sheet(wb, wsMkt, '市场团队');

    // Sheet 3: 纯空表（应该被跳过）
    const wsEmpty = XLSX.utils.aoa_to_sheet([]);
    XLSX.utils.book_append_sheet(wb, wsEmpty, '空表');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await parseTableBuffer(buffer, '公司人员花名册.xlsx');

    expect(result.chunks.length).toBeGreaterThanOrEqual(2);
    expect(result.fullMarkdown).toContain('### 表格: 公司人员花名册.xlsx (工作表: 研发团队)');
    expect(result.fullMarkdown).toContain('### 表格: 公司人员花名册.xlsx (工作表: 市场团队)');
    expect(result.fullMarkdown).not.toContain('工作表: 空表');

    // 检查切片 1 (研发团队)
    const devChunk = result.chunks.find((c) => c.headingPath?.includes('研发团队'));
    expect(devChunk).toBeDefined();
    expect(devChunk!.headingPath).toBe('公司人员花名册.xlsx > 研发团队');
    expect(devChunk!.content).toContain('> 工作簿: 公司人员花名册.xlsx | 工作表: 研发团队');
    expect(devChunk!.content).toContain('| 工号 | 姓名 | 职位 | 城市 |');
    expect(devChunk!.content).toContain('| :--- | :--- | :--- | :--- |');
    expect(devChunk!.content).toContain('| RD001 | 张三 | 前端架构师 | 北京 |');
    expect(devChunk!.contentSegmented).toContain('前端');

    // 检查切片 2 (市场团队)
    const mktChunk = result.chunks.find((c) => c.headingPath?.includes('市场团队'));
    expect(mktChunk).toBeDefined();
    expect(mktChunk!.headingPath).toBe('公司人员花名册.xlsx > 市场团队');
    expect(mktChunk!.content).toContain('| MK001 | 王五 | 运营总监 | 深圳 |');
  });

  it('正确处理 CSV 文本并注入表头自包含切块', async () => {
    const csvContent = `产品编号,产品名称,单价,库存数量
P-101,无线人体工学鼠标,199,500
P-102,机械键盘 (青轴),399,200`;

    const result = await parseCsvString(csvContent, '商品目录.csv');

    expect(result.chunks.length).toBe(1);
    const chunk = result.chunks[0]!;
    expect(chunk.headingPath).toBe('商品目录.csv');
    expect(chunk.content).toContain('> 工作簿: 商品目录.csv');
    expect(chunk.content).toContain('| 产品编号 | 产品名称 | 单价 | 库存数量 |');
    expect(chunk.content).toContain('| P-101 | 无线人体工学鼠标 | 199 | 500 |');
    expect(chunk.tokenCount).toBeGreaterThan(0);
  });

  it('单元格换行清洗与 16+ 列宽表保留（废除 15 列静默截断，第 16 列 ZX94 可核验）', async () => {
    const wb = XLSX.utils.book_new();
    const headers = Array.from({ length: 20 }, (_, i) => `字段${i + 1}`);
    const rowData = Array.from({ length: 20 }, (_, i) => {
      if (i === 0) return '首列内容\n换行测试';
      if (i === 4) return '区域-华东';
      if (i === 15) return 'ZX94';
      if (i === 17) return 'VALUE-R1-C18';
      return `数据${i + 1}`;
    });

    const ws = XLSX.utils.aoa_to_sheet([headers, rowData]);
    XLSX.utils.book_append_sheet(wb, ws, '宽表');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await parseTableBuffer(buffer, '宽表测试.xlsx');

    expect(result.chunks.length).toBeGreaterThanOrEqual(1);
    const allContent = result.chunks.map((c) => c.content).join('\n');

    // 验证换行符被清洗为空格
    expect(allContent).not.toContain('首列内容\n换行测试');
    expect(allContent).toContain('首列内容 换行测试');

    // 验证第 16 列 ZX94 与第 18 列取值均保留且未静默裁剪
    expect(allContent).toContain('字段16');
    expect(allContent).toContain('ZX94');
    expect(allContent).toContain('字段18');
    expect(allContent).toContain('VALUE-R1-C18');
    expect(result.chunks[0]!.sheetName).toBe('宽表');
    expect(result.chunks[0]!.rowRange).toBeTruthy();
    expect(result.chunks[0]!.columnRange).toBeTruthy();
    expect(result.coverage.status).toBe('full');
    expect(result.coverage.fullTableExtremumSafe).toBe(true);
  });

  it('跨列筛选（第 5 列）与取值（第 18 列）始终绑定同一行，超宽拆列也保留工作表名、行号与主键', async () => {
    const wb = XLSX.utils.book_new();
    const headers = Array.from({ length: 24 }, (_, i) => `列${i + 1}`);
    const row1 = Array.from({ length: 24 }, (_, i) => {
      if (i === 0) return 'KEY-ALPHA';
      if (i === 4) return 'FILTER-TARGET';
      if (i === 17) return 'VAL-ALPHA-18';
      return `A${i + 1}-` + '长文本内容'.repeat(8);
    });
    const row2 = Array.from({ length: 24 }, (_, i) => {
      if (i === 0) return 'KEY-BETA';
      if (i === 4) return 'FILTER-OTHER';
      if (i === 17) return 'VAL-BETA-18';
      return `B${i + 1}-` + '长文本内容'.repeat(8);
    });

    const ws = XLSX.utils.aoa_to_sheet([headers, row1, row2]);
    XLSX.utils.book_append_sheet(wb, ws, '跨列宽表');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await parseTableBuffer(buffer, '跨列核验.xlsx');

    // 验证包含第 18 列取值 VAL-ALPHA-18 的切片必须同时包含同一行身份 KEY-ALPHA 与行号
    const alphaC18Chunk = result.chunks.find((c) => c.content.includes('VAL-ALPHA-18'));
    expect(alphaC18Chunk).toBeDefined();
    expect(alphaC18Chunk!.content).toContain('跨列宽表');
    expect(alphaC18Chunk!.content).toContain('KEY-ALPHA');
    expect(alphaC18Chunk!.content).toContain('行 #1');
    expect(alphaC18Chunk!.content).toContain('列18');
    // 绝不把 BETA 行的值混入同一行
    const alphaLines = alphaC18Chunk!.content.split('\n').filter((l) => l.includes('VAL-ALPHA-18'));
    expect(alphaLines.length).toBeGreaterThanOrEqual(1);
    for (const line of alphaLines) {
      expect(line).toContain('KEY-ALPHA');
      expect(line).not.toContain('VAL-BETA-18');
    }
    expect(result.coverage.sheets[0]!.columnSplit).toBe(true);
    expect(result.coverage.sheets[0]!.includedColumns).toBe(24);
  });

  it('严格 RFC 4180 CSV 状态机：UTF-8 BOM、双引号内逗号、字段内换行、双引号转义与 CRLF', async () => {
    const csv =
      '\uFEFF编号,名称,备注,金额\r\n' +
      'R01,"项目A,含逗号","第一行\r\n第二行 ""重点""",1200\r\n' +
      'R02,"项目B","普通备注",3400\r\n';

    const result = await parseCsvString(csv, '合同台账.csv');
    expect(result.chunks.length).toBe(1);
    const content = result.chunks[0]!.content;

    // 去除 UTF-8 BOM 后首列标题必须是「编号」
    expect(content).toContain('| 编号 | 名称 | 备注 | 金额 |');
    // 双引号内逗号与转义引号必须保留在同一行
    const r01Line = content.split('\n').find((l) => l.includes('R01'));
    expect(r01Line).toBeDefined();
    expect(r01Line).toContain('项目A,含逗号');
    expect(r01Line).toContain('第一行 第二行 "重点"');
    expect(r01Line).toContain('1200');
    // 不能把字段内换行拆成新行错配到 R02
    const r02Line = content.split('\n').find((l) => l.includes('R02'));
    expect(r02Line).toBeDefined();
    expect(r02Line).toContain('项目B');
    expect(r02Line).toContain('3400');
    expect(r02Line).not.toContain('重点');
    expect(result.coverage.status).toBe('full');
  });

  it('超过 64 列时披露 partial 覆盖、遗漏列数并禁止宣称全表极值', async () => {
    const wb = XLSX.utils.book_new();
    const headers = Array.from({ length: 70 }, (_, i) => `C${i + 1}`);
    const row = Array.from({ length: 70 }, (_, i) => `V${i + 1}`);
    const ws = XLSX.utils.aoa_to_sheet([headers, row]);
    XLSX.utils.book_append_sheet(wb, ws, '超宽表');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    const result = await parseTableBuffer(buffer, '超宽.xlsx');
    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.fullTableExtremumSafe).toBe(false);
    expect(result.coverage.sheets[0]!.totalColumns).toBe(70);
    expect(result.coverage.sheets[0]!.includedColumns).toBe(64);
    expect(result.coverage.sheets[0]!.omittedColumns).toBe(6);
    expect(result.coverage.omissionReasons.length).toBeGreaterThan(0);
    expect(result.fullMarkdown).toContain('部分收录');
    expect(result.fullMarkdown).toContain('不得宣称全表极值');
  });

  it('超过 500 行截断防线生效：披露 partial 覆盖、遗漏行数与禁止宣称全表极值', async () => {
    const wb = XLSX.utils.book_new();
    const headers = ['ID', '指标名称', '数值'];
    // 构造 600 行数据
    const rows = [headers];
    for (let i = 1; i <= 600; i++) {
      rows.push([`ID-${i}`, `指标_${i}`, `${i * 10}`]);
    }

    const ws = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, '大数据表');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await parseTableBuffer(buffer, '指标监控.xlsx');

    // 检查所有切片中包含的数据行总数不超过 500 行
    const allContent = result.chunks.map((c) => c.content).join('\n');
    expect(allContent).toContain('ID-500');
    expect(allContent).not.toContain('ID-501');
    expect(allContent).not.toContain('ID-600');

    // 尾部包含截断提示与全表极值禁令
    expect(allContent).toContain('仅收录前 500 行');
    expect(allContent).toContain('不得宣称全表极值');
    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.fullTableExtremumSafe).toBe(false);
    expect(result.coverage.sheets[0]!.totalRows).toBe(600);
    expect(result.coverage.sheets[0]!.includedRows).toBe(500);
    expect(result.coverage.sheets[0]!.omittedRows).toBe(100);
  });

  it('超过单文件 50 切片上限时披露 partial 覆盖与切片遗漏统计', async () => {
    const wb = XLSX.utils.book_new();
    const headers = ['ID', '长文本说明'];
    const rows = [headers];
    for (let i = 1; i <= 200; i++) {
      rows.push([`ID-${i}`, `详情内容_${i}_`.repeat(40)]);
    }
    const ws = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, '长表');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    const result = await parseTableBuffer(buffer, '超片表.xlsx');
    expect(result.chunks.length).toBeLessThanOrEqual(RAG_TABLE_CONFIG.maxChunksPerDocument);
    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.fullTableExtremumSafe).toBe(false);
    expect(result.coverage.chunks.omitted).toBeGreaterThan(0);
    expect(result.coverage.omissionReasons.join('；')).toContain('切片');
    expect(result.fullMarkdown).toContain('不得宣称全表极值');
  });
});
