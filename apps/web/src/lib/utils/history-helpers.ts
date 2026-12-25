/**
 * 命理档案辅助函数（仅保留命理报告档案组装与相对时间格式化）
 */

import type { DestinyHistoryItem, DestinySubType } from '@/types/history';
import { generateUUID } from '@/lib/utils/uuid';

export function formatRelativeTime(date: Date | string | null | undefined): string {
  if (!date) return '未知时间';
  const now = new Date();
  const targetDate = typeof date === 'string' ? new Date(date) : date;
  if (!(targetDate instanceof Date) || Number.isNaN(targetDate.getTime())) {
    return '未知时间';
  }
  const diffMs = now.getTime() - targetDate.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return '刚刚';
  if (diffMins < 60) return `${diffMins}分钟前`;
  if (diffHours < 24) return `${diffHours}小时前`;
  if (diffDays === 1) return '昨天';
  if (diffDays < 7) return `${diffDays}天前`;

  return targetDate.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

/**
 * 创建命理历史记录项（返回完整对象，包含 id 和时间戳）
 * @param id - 可选的外部 ID，用于防止重复保存；不传则生成新 UUID
 */
export function createDestinyHistoryItem(
  subType: DestinySubType,
  formData: Record<string, unknown>,
  reportData: Record<string, unknown> | null,
  model: string,
  options?: {
    title?: string;
    preview?: string;
    coreTone?: string;
    id?: string;
  }
): DestinyHistoryItem {
  const now = new Date();
  const id = options?.id || generateUUID();
  const timestamp = now.toISOString();

  // 根据不同命理类型提取人物概要信息
  let name = '未知';
  let genderLabel = '未知';
  let birthDateText = '未知';

  if (subType === 'qimen') {
    const qf = formData as { datetime?: string; location?: { name?: string }; description?: string };
    name = qf.location?.name || '奇门遁甲';
    genderLabel = '';
    birthDateText = qf.datetime
      ? new Date(qf.datetime).toLocaleDateString('zh-CN', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        })
      : '未知';
  } else if (subType === 'bazi-compatibility') {
    const cf = formData as {
      self?: { name?: string };
      partner?: {
        name?: string;
        birthDate?: { year: number; month: number; day: number };
        gender?: string | null;
      };
      relationType?: string;
    };
    const partnerName = cf.partner?.name?.trim() || 'TA';
    const selfName = cf.self?.name?.trim() || '我';
    name = `${selfName} × ${partnerName}`;
    const birthDate = cf.partner?.birthDate;
    birthDateText = birthDate
      ? `${birthDate.year}年${birthDate.month}月${birthDate.day}日`
      : '未知';
    const g = cf.partner?.gender;
    genderLabel = g === 'male' ? '男' : g === 'female' ? '女' : '合盘';
  } else if (subType === 'astrology') {
    // 星座寰宇：隐私规格要求历史卡不得出现出生日期——gender 槽位复用为时间精度标签，
    // birthDate 槽位复用为「生成日期」（历史卡展示「精度 · 生成日期」）
    const af = formData as {
      name?: string;
      timePrecision?: string;
    };
    name = af.name?.trim() || '星盘主人';
    genderLabel =
      af.timePrecision === 'accurate' ? '准确到分钟' : af.timePrecision === 'approximate' ? '大约时段' : '时间未知';
    birthDateText = `${now.getMonth() + 1}月${now.getDate()}日生成`;
  } else {
    name = (formData as { name?: string }).name || '未知';
    const birthDate =
      (formData as { birthDate?: { year: number; month: number; day: number } }).birthDate;
    birthDateText = birthDate
      ? `${birthDate.year}年${birthDate.month}月${birthDate.day}日`
      : '未知';
    const gender = (formData as { gender?: string }).gender || 'male';
    genderLabel = gender === 'male' ? '男' : '女';
  }

  const subTypeLabel =
    subType === 'bazi'
      ? '八字'
      : subType === 'ziwei'
        ? '紫微斗数'
        : subType === 'astrology'
          ? '星座寰宇'
          : subType === 'bazi-compatibility'
            ? '八字合盘'
            : '奇门遁甲';
  const title =
    options?.title ||
    (subType === 'astrology'
      ? `星座寰宇 · ${name}的本命星盘`
      : subType === 'bazi-compatibility'
        ? `${name} · 合盘`
        : `${name}的${subTypeLabel}命理报告`);
  const preview =
    options?.preview ||
    (subType === 'bazi-compatibility'
      ? '八字合盘关系观察'
      : name !== '未知'
        ? `姓名：${name}，出生：${birthDateText}`
        : `起局时间：${birthDateText}`);
  const coreTone = options?.coreTone || (subType === 'bazi-compatibility' ? '八字合盘' : '命理分析');

  return {
    id,
    type: 'destiny',
    subType,
    title,
    preview,
    date: formatRelativeTime(now),
    createdAt: timestamp,
    updatedAt: timestamp,
    model,
    formData,
    reportData,
    profileSummary: {
      name,
      gender: genderLabel,
      birthDate: birthDateText,
    },
    coreTone,
  };
}
