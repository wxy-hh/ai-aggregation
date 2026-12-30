/**
 * 本文件移植自开源项目 Renhuai123/ziwei-doushu（提交 048daec），遵循 MIT License。
 * 原版权声明：Copyright (c) 2026 紫微研究 (MIT License)。
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files...
 * 本项目保留原判定算法与表格结构；面向用户的展示文案另行原创编写（ADR-0091）。
 */
export type SiHua = '禄' | '权' | '科' | '忌';
export type StarBrightness = '庙' | '旺' | '得' | '利' | '平' | '不' | '闲' | '陷' | '地';

export interface Star {
  name: string;
  type: 'major' | 'minor' | 'lucky' | 'sha';
  siHua?: SiHua;
  brightness?: 'bright' | 'normal' | 'dim';
  brightnessRaw?: StarBrightness;
}

export interface Palace {
  branch: number;
  stem: number;
  name: string;
  stars: Star[];
  daXianAge?: [number, number];
  isMingGong?: boolean;
  isShenGong?: boolean;
  oppositeBranch?: number;
  isEmpty?: boolean;
  borrowedFromBranch?: number;
  borrowedFromName?: string;
  borrowedStars?: string[];
}

export interface ZiweiChart {
  mingGongBranch: number;
  shenGongBranch: number;
  palaces: Palace[];
}
