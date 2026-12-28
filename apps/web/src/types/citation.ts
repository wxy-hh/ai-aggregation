/**
 * 引用预览的通用锚点类型。
 *
 * 同时服务于对话引用聚合与知识库文档预览抽屉，避免知识库组件反向依赖对话域。
 */

/** 匹配到的文档切片锚点 */
export interface MatchedCitationAnchor {
  chunkIndex: number;
  headingPath?: string | null;
  pageNumber?: number | null;
  score?: number;
  /** 表格工作表名（可选，工单 08） */
  sheetName?: string | null;
  /** 表格行范围（如 "5-5"，可选） */
  rowRange?: string | null;
  /** 表格列范围（如 "A-F"，可选） */
  columnRange?: string | null;
  /** 引用定位可核验状态（ADR-0106） */
  locatorStatus?: 'verifiable' | 'unverifiable';
}

/** 预览抽屉当前聚焦的锚点 */
export type FocusedCitationAnchor = Pick<
  MatchedCitationAnchor,
  | 'chunkIndex'
  | 'headingPath'
  | 'pageNumber'
  | 'sheetName'
  | 'rowRange'
  | 'columnRange'
  | 'locatorStatus'
>;
