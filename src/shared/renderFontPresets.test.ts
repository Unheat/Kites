import { describe, it, expect } from 'vitest';
import {
  DEFAULT_RENDER_FONT_PRESET_ID,
  RENDER_FONT_PRESETS,
  fontRegistry,
  normalizeRenderFontPresetId,
  resolveRenderFontFamily,
  type RenderFontPresetId
} from './renderFontPresets';

describe('renderFontPresets', () => {
  it('derives RENDER_FONT_PRESETS from fontRegistry with matching ids', () => {
    expect(RENDER_FONT_PRESETS).toEqual(Object.values(fontRegistry));
    for (const [key, preset] of Object.entries(fontRegistry)) {
      expect(preset.id).toBe(key);
    }
    expect(fontRegistry[DEFAULT_RENDER_FONT_PRESET_ID]).toBeDefined();
  });

  it('normalizes valid, aliased, and invalid preset identifiers', () => {
    const validIds: RenderFontPresetId[] = ['standard', 'comic', 'anime-ace', 'comic-hand', 'serif', 'monospace'];
    for (const id of validIds) {
      expect(normalizeRenderFontPresetId(id)).toBe(id);
    }

    // Aliases
    expect(normalizeRenderFontPresetId('wild-words')).toBe('comic');
    expect(normalizeRenderFontPresetId('wildwords')).toBe('comic');
    expect(normalizeRenderFontPresetId('manga')).toBe('comic');
    expect(normalizeRenderFontPresetId('animeace')).toBe('anime-ace');

    // Unknown and invalid
    expect(normalizeRenderFontPresetId('unknown-preset')).toBe('standard');
    expect(normalizeRenderFontPresetId('')).toBe('standard');
    expect(normalizeRenderFontPresetId(null)).toBe('standard');
    expect(normalizeRenderFontPresetId(undefined)).toBe('standard');
    expect(normalizeRenderFontPresetId(42)).toBe('standard');
    expect(normalizeRenderFontPresetId(true)).toBe('standard');
    expect(normalizeRenderFontPresetId({})).toBe('standard');
  });

  it('resolves font family stacks with safe fallback', () => {
    expect(resolveRenderFontFamily('comic')).toBe('"CC Wild Words", "WildWords", "CCWildWords", "Kites Comic", sans-serif');
    expect(resolveRenderFontFamily('wild-words')).toBe('"CC Wild Words", "WildWords", "CCWildWords", "Kites Comic", sans-serif');
    expect(resolveRenderFontFamily('anime-ace')).toBe('"Anime Ace", "MTO Comic 2", cursive, sans-serif');
    expect(resolveRenderFontFamily('comic-hand')).toBe('"Patrick Hand SC", "Comic Sans MS", cursive, sans-serif');
    expect(resolveRenderFontFamily('serif')).toBe('Georgia, "Times New Roman", serif');
    expect(resolveRenderFontFamily('monospace')).toBe('"Courier New", Courier, monospace');
    expect(resolveRenderFontFamily('standard')).toBe('sans-serif');
    expect(resolveRenderFontFamily('invalid-id')).toBe('sans-serif');
    expect(resolveRenderFontFamily(undefined)).toBe('sans-serif');
    expect(resolveRenderFontFamily(null)).toBe('sans-serif');
  });
});
