/**
 * 奇门分析 schema 层（ADR-0094 契约 expand 版）。
 * 注：QIMEN_*_SCHEMA JSON Schema 常量仅供旧 Worker 模型调用链在工单 04 前兼容编译，首屏零 AI 不使用。
 */
import { z } from 'zod';
import { isChinaTimeZone } from './birthplace/birth-time';

/** 首屏与追问共用的起局上下文 schema */
export const qimenContextSchema = z.object({
  datetime: z.string().min(1, '起局时间不能为空'),
  location: z.string().min(1, '请选择起局地点'),
  longitude: z.number({ required_error: '请从城市列表选择起局地点以获取经度', invalid_type_error: '经度必须为有效数字' }),
  timezone: z.string().refine((v) => isChinaTimeZone(v), '仅支持中国大陆、香港、澳门、台湾的城市时区').optional(),
  isStandardTime: z.boolean().optional(),
  juMethod: z.enum(['chaibu', 'zhirun', 'maoshan']).default('chaibu'),
});

export const qimenAnalyzeRequestSchema = z.object({
  context: qimenContextSchema,
  question: z.object({
    category: z.enum(['career', 'wealth', 'love', 'health', 'decision', 'study', 'other']),
    description: z.string().trim().min(10, '问题描述至少 10 字').max(300, '问题描述最多 300 字'),
    outputLength: z.enum(['brief', 'detailed']).default('detailed'),
  }),
});

export const qimenStrategyOverviewSchema = z.object({
  overallAssessment: z.string().trim().min(1),
  riskAlerts: z.array(z.string().trim().min(1)).min(3).max(6),
  actionSuggestions: z.array(z.string().trim().min(1)).min(3).max(6),
});

export const qimenTimingWindowsSchema = z.array(
  z.object({
    period: z.string().trim().min(1),
    guidance: z.string().trim().min(1),
  })
);

export type JsonSchemaConfig = { name: string; schema: Record<string, unknown> };

export { qimenContextSchema as qimenBaseContextSchema };
