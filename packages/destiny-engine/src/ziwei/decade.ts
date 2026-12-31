/**
 * 紫微大限状态判定（首屏流年与追问共用）。
 *
 * iztro 在起运前返回「童限」，此时 `decadal.index` 指向当年小限所看的宫位，
 * 该宫自身的 `decadal.range` 是几十年后的岁数，不能当作当前大限展示。
 */

type DecadeAstrolabe = {
  palaces: ReadonlyArray<{ decadal: { range: readonly number[] } }>;
};

type DecadeHoroscope = {
  decadal: { index: number; name: string; heavenlyStem: string; earthlyBranch: string };
  age: { nominalAge: number };
};

export type ZiweiDecadeState =
  | { kind: 'decade'; stemBranch: string; palaceIndex: number; startAge: number; endAge: number }
  /** 尚未起运（虚岁 0 或童限） */
  | { kind: 'childhood' }
  /** 超过末步大限 */
  | { kind: 'beyond' };

export function describeZiweiDecade(astrolabe: DecadeAstrolabe, horoscope: DecadeHoroscope): ZiweiDecadeState {
  const { index, name, heavenlyStem, earthlyBranch } = horoscope.decadal;
  if (name === '童限') return { kind: 'childhood' };

  const range = index >= 0 ? astrolabe.palaces[index]?.decadal.range : undefined;
  if (range) {
    return {
      kind: 'decade',
      stemBranch: `${heavenlyStem}${earthlyBranch}`,
      palaceIndex: index,
      startAge: range[0],
      endAge: range[1],
    };
  }

  // index 为负有两种情况：虚岁 0（还没起运）或已超过末步大限
  const lastAge = Math.max(...astrolabe.palaces.map((p) => p.decadal.range[1]));
  return horoscope.age.nominalAge > lastAge ? { kind: 'beyond' } : { kind: 'childhood' };
}
