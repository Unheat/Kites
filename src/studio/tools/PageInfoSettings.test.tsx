import { describe, expect, it } from 'vitest';
import { COLOR_TIER_CATALOG } from '../../shared/colorTiers';
import { resolveBubbleLabel } from './PageInfoSettings';

describe('PageInfoSettings Color Label Resolution', () => {
  function resolveColorLabel(id?: string): string {
    if (!id || id === 'none') {
      return 'Off (Original B&W)';
    }
    const found = COLOR_TIER_CATALOG.find((t) => t.id === id);
    return found ? found.name : id;
  }

  it('resolves none or undefined to Off (Original B&W)', () => {
    expect(resolveColorLabel(undefined)).toBe('Off (Original B&W)');
    expect(resolveColorLabel('none')).toBe('Off (Original B&W)');
    expect(resolveColorLabel('')).toBe('Off (Original B&W)');
  });

  it('resolves manga-colorization-v2 to Manga Colorizer (AI)', () => {
    expect(resolveColorLabel('manga-colorization-v2')).toBe('Manga Colorizer (AI)');
  });

  it('falls back to raw id when unknown tier is passed', () => {
    expect(resolveColorLabel('custom-color-v3')).toBe('custom-color-v3');
  });
});

describe('PageInfoSettings Bubble Label Resolution', () => {
  it('labels the off tier as Off', () => {
    expect(resolveBubbleLabel('off')).toBe('Off (Cotrans Box)');
    expect(resolveBubbleLabel(undefined)).toBe('Off (Cotrans Box)');
  });

  it('keeps the named bubble strategies', () => {
    expect(resolveBubbleLabel('neural')).toBe('Neural Balloon (YOLO)');
    expect(resolveBubbleLabel('heuristic')).toBe('Heuristic Geometry');
  });
});
