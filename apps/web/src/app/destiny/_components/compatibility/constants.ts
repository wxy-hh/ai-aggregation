export const BAZI_COMPATIBILITY_ENABLED =
  process.env.NEXT_PUBLIC_BAZI_COMPATIBILITY_ENABLED !== 'false';

// 合盘引擎用的六维条目（DIMENSIONS_BY_RELATION）在 @repo/destiny-engine/compatibility（ADR-0096 决策 5），
// 关系视角、关注项与分档文案在 @repo/destiny-engine/compatibility/relation-copy（ADR-0098）。

export function createDefaultPartnerForm(): import('./types').PartnerProfileForm {
  const now = new Date();
  return {
    displayName: '',
    gender: 'unspecified',
    calendarType: 'solar',
    birthDate: {
      year: now.getFullYear() - 28,
      month: 6,
      day: 15,
      isLeapMonth: false,
    },
    birthTime: null,
    location: null,
    locationSkipped: false,
    consentConfirmed: false,
    focusTags: [],
  };
}
