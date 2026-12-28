import { describe, expect, it } from 'vitest';
import {
  SFX_POLICIES,
  SFX_POLICY_STRATEGIES,
  isPreservedArtwork,
  isSfxPolicyId,
  resolveSfxPolicyStrategy,
} from './sfxPolicy';

describe('sfxPolicy catalog', () => {
  it('provides a strategy for every catalogued policy', () => {
    for (const policy of SFX_POLICIES) {
      expect(SFX_POLICY_STRATEGIES[policy.id].id, policy.id).toBe(policy.id);
    }
    expect(Object.keys(SFX_POLICY_STRATEGIES)).toHaveLength(SFX_POLICIES.length);
  });

  it('marks only the preserve policy as artwork-preserving', () => {
    expect(resolveSfxPolicyStrategy('preserve').preservesArtwork).toBe(true);
    expect(resolveSfxPolicyStrategy('translate-plainly').preservesArtwork).toBe(false);
  });

  it('rejects values outside the catalog', () => {
    expect(isSfxPolicyId('preserve')).toBe(true);
    expect(isSfxPolicyId('translate-plainly')).toBe(true);
    expect(isSfxPolicyId('translate')).toBe(false);
    expect(isSfxPolicyId(undefined)).toBe(false);
    expect(isSfxPolicyId(null)).toBe(false);
    expect(isSfxPolicyId('')).toBe(false);
    expect(isSfxPolicyId(42)).toBe(false);
    expect(isSfxPolicyId({})).toBe(false);
  });
});

describe('isPreservedArtwork', () => {
  const preserve = resolveSfxPolicyStrategy('preserve');
  const translatePlainly = resolveSfxPolicyStrategy('translate-plainly');

  it.each([
    // Under 'preserve' nothing is translated or erased, whatever the classifier called it.
    ['sound-effect', preserve, true],
    ['display-lettering', preserve, true],
    ['fragment', preserve, true],
    // 'translate-plainly' buys a translation for sound effects and display lettering...
    ['sound-effect', translatePlainly, false],
    ['display-lettering', translatePlainly, false],
    // ...but a fragment is a bare glyph pulled out of the drawing, not language. Translating it
    // returns noise, so no policy translates it, and the three consumers of this predicate must
    // agree on that or one of them erases art the others still paint.
    ['fragment', translatePlainly, true],
  ] as const)('preserves %s under %s as %s', (kind, strategy, expected) => {
    expect(isPreservedArtwork(kind, strategy)).toBe(expected);
  });
});
