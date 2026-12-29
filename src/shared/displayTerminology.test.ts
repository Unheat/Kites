import { describe, expect, it } from 'vitest';
import { COLOR_TIER_CATALOG } from './colorTiers';
import { INPAINT_TIER_CATALOG } from './inpaintTiers';
import { OCR_TIER_CATALOG } from './ocrTiers';

/**
 * Locks the user-facing names of the "feature not applied" tiers and the OCR catalog.
 * The ids stay stable (`none`, `off`, `v6-small`); only the display contract is asserted.
 */
describe('display terminology', () => {
  it('names the disabled inpainting tier Off', () => {
    expect(INPAINT_TIER_CATALOG.find((tier) => tier.id === 'none')?.name).toBe('Off');
  });

  it('names the disabled colorization tier Off', () => {
    expect(COLOR_TIER_CATALOG.find((tier) => tier.id === 'none')?.name).toBe('Off');
  });

  it('does not bake a default marker into any OCR tier name', () => {
    for (const tier of OCR_TIER_CATALOG) {
      expect(tier.name).not.toMatch(/\(default\)/i);
    }
  });
});
