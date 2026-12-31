/**
 * relation-copy 单测：合盘关系视角、关注项与分档文案是网页与安卓共用的唯一来源（ADR-0098）。
 */
import { describe, expect, it } from 'vitest';
import { RELATION_HERO_TITLE, RELATION_LABEL, RELATION_OPTIONS, SCORE_BAND_COPY } from './relation-copy';

describe('合盘关系文案', () => {
  it('四种关系各有四个关注项，名称与标题齐全', () => {
    expect(RELATION_OPTIONS.map((o) => o.key)).toEqual(['romance', 'marriage', 'friendship', 'partnership']);
    for (const option of RELATION_OPTIONS) {
      expect(option.focusTags).toHaveLength(4);
      expect(RELATION_LABEL[option.key]).toBe(option.label);
      expect(RELATION_HERO_TITLE[option.key]).not.toBe('');
    }
  });

  it('三个分档各有标题与说明', () => {
    for (const band of ['high', 'mid', 'low'] as const) {
      expect(SCORE_BAND_COPY[band].title).not.toBe('');
      expect(SCORE_BAND_COPY[band].hint).not.toBe('');
    }
  });
});
