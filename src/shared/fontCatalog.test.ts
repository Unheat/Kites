import { describe, expect, it } from 'vitest';
import { FONT_CATALOG, findCatalogEntryByFamily, isCjkCatalogFamily } from './fontCatalog';
import { CUSTOM_FONT_PREFIX, normalizeRenderFontPresetId, resolveRenderFontFamily, sanitizeLibraryFamily } from './renderFontPresets';
import { fontSpec } from '../offscreen/utils/typesetLayout';

/** One valid CSS family token: a quoted string or an identifier sequence. */
const CSS_FAMILY_TOKEN = /^(?:"[^"]+"|[A-Za-z][A-Za-z0-9 _-]*)$/;

/**
 * Checks the shape of the CSS font shorthand produced by `fontSpec()`.
 * @param spec - Candidate canvas font string.
 * @returns True when the weight/size prefix and every family token are valid.
 */
function isValidFontShorthand(spec: string): boolean {
  const match = spec.match(/^(?:bold )?\d+(?:\.\d+)?px (.+)$/);
  if (!match) return false;
  const families = match[1].split(',').map((part) => part.trim());
  return families.length > 0 && families.every((family) => CSS_FAMILY_TOKEN.test(family));
}

describe('fontCatalog integrity', () => {
  it('contains unique ids and families with verifiable entries', () => {
    const ids = new Set(FONT_CATALOG.map((entry) => entry.id));
    const families = new Set(FONT_CATALOG.map((entry) => entry.family));
    expect(ids.size).toBe(FONT_CATALOG.length);
    expect(families.size).toBe(FONT_CATALOG.length);
    for (const entry of FONT_CATALOG) {
      expect(entry.url.startsWith('https://')).toBe(true);
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.sizeBytes).toBeGreaterThan(0);
      expect(['OFL', 'Apache-2.0']).toContain(entry.license);
      expect(['latin', 'cjk']).toContain(entry.script);
    }
  });

  it('pins the KITE-88 Latin top picks to their measured bytes', () => {
    const topPicks = [
      { family: 'Comic Relief', id: 'comic-relief', license: 'OFL', sizeBytes: 12212, sha256: 'ed9df0a2789a50a0575a563ca5b25800bb7424e1d593d98be3e0b3a13636c1fb' },
      { family: 'Balsamiq Sans', id: 'balsamiq-sans', license: 'OFL', sizeBytes: 24868, sha256: 'b56e29d52f7eedc8652a3f4169f73200dd5a5bc57d096a5e9e14b202a4db6a49' },
      { family: 'Patrick Hand', id: 'patrick-hand', license: 'OFL', sizeBytes: 14224, sha256: '42156e008dd5fc3000679ff4e9ba9cbd3f417b6317c6dcbe11a12e9c87a09b28' },
      { family: 'Pangolin', id: 'pangolin', license: 'OFL', sizeBytes: 38700, sha256: 'd46813126f01478ffce3c1eae2d2af07610eb5b16c14d234e032cf0dfb5cdcd7' },
      { family: 'Nunito', id: 'nunito', license: 'OFL', sizeBytes: 16368, sha256: 'f13006d8d98974499a90d13e567600ab3fd9f6f9a65d34ef715516025ac3837d' },
      { family: 'Fredoka', id: 'fredoka', license: 'OFL', sizeBytes: 16140, sha256: '110ced7187e7f7dc6e73668f3271716ec1802e5ac77cd1fae5b074fc9d8007f9' },
      { family: 'Chewy', id: 'chewy', license: 'Apache-2.0', sizeBytes: 17292, sha256: 'cc67b3104c8098976c6a9e4275c54864e0628505086b5f01c8f231b9bdd4b0b2' },
    ];
    for (const pick of topPicks) {
      expect(findCatalogEntryByFamily(pick.family)).toMatchObject({ ...pick, script: 'latin' });
    }
  });

  it('admits Apache-2.0 entries and keeps the rest OFL', () => {
    const apache = FONT_CATALOG.filter((entry) => entry.license === 'Apache-2.0').map((entry) => entry.family).sort();
    expect(apache).toEqual(['Chewy', 'Special Elite']);
    expect(FONT_CATALOG.filter((entry) => entry.license === 'OFL')).toHaveLength(FONT_CATALOG.length - 2);
  });

  it('pins the CJK top picks to full google/fonts commit TTFs', () => {
    const cjk = [
      { family: 'Klee One', id: 'klee-one', sizeBytes: 8724204, sha256: 'bf4063f030cc2ae6adf0a11424a1888e5c0eb4438f1f6d02f52294af868e9b3a', file: 'ofl/kleeone/KleeOne-Regular.ttf' },
      { family: 'ZCOOL KuaiLe', id: 'zcool-kuaile', sizeBytes: 1514968, sha256: '812a6fc1fe54b6d73a419245c32dfeba8aa33104d5be90d1cf6af082007cb71d', file: 'ofl/zcoolkuaile/ZCOOLKuaiLe-Regular.ttf' },
      { family: 'Nanum Pen Script', id: 'nanum-pen-script', sizeBytes: 3201664, sha256: '6f0d1ab29c7894010dc88831fb7a0a51edb79136e450344183de5b1a8b52bd43', file: 'ofl/nanumpenscript/NanumPenScript-Regular.ttf' },
    ];
    for (const pick of cjk) {
      expect(findCatalogEntryByFamily(pick.family)).toMatchObject({
        id: pick.id,
        license: 'OFL',
        script: 'cjk',
        sizeBytes: pick.sizeBytes,
        sha256: pick.sha256,
        url: `https://raw.githubusercontent.com/google/fonts/d50d12f162efc7bde4ce60f64b03949c56c9f317/${pick.file}`,
      });
    }
    expect(FONT_CATALOG.filter((entry) => entry.script === 'cjk')).toHaveLength(3);
  });

  it('excludes KITE-88 flagged or avoided candidates', () => {
    for (const family of [
      'Grandstander', 'Delius', 'Anton', 'Gloria Hallelujah', 'Shadows Into Light',
      'Annie Use Your Telescope', 'Eater', 'Sriracha', 'Rammetto One', 'Bowlby One',
      'Knewave', 'Press Start 2P', 'Chango', 'Bungee', 'Playpen Sans',
    ]) {
      expect(findCatalogEntryByFamily(family)).toBeUndefined();
    }
  });

  it('does not collide with bundled preset families or generic families', () => {
    const bundled = [
      'CC Wild Words', 'WildWords', 'CCWildWords', 'Kites Comic', 'Anime Ace',
      'MTO Comic 1', 'MTO Comic 2', 'Patrick Hand SC', 'Comic Sans MS',
      'Georgia', 'Times New Roman', 'Courier New',
    ];
    const generic = [
      'sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
      'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong',
    ];
    for (const entry of FONT_CATALOG) {
      expect(bundled).not.toContain(entry.family);
      expect(generic).not.toContain(entry.family.toLowerCase());
    }
    expect(findCatalogEntryByFamily('Patrick Hand')?.id).toBe('patrick-hand');
    expect(findCatalogEntryByFamily('Patrick Hand SC')).toBeUndefined();
  });

  it('produces a valid CSS font shorthand for every catalog family', () => {
    for (const entry of FONT_CATALOG) {
      expect(sanitizeLibraryFamily(entry.family)).toBe(entry.family);
      const selection = `${CUSTOM_FONT_PREFIX}${entry.family}`;
      expect(normalizeRenderFontPresetId(selection)).toBe(selection);
      const resolved = resolveRenderFontFamily(selection);
      expect(resolved).toBe(entry.family);
      expect(isValidFontShorthand(fontSpec(16, resolved, 'Hello', undefined, false))).toBe(true);
      expect(isValidFontShorthand(fontSpec(16, resolved, 'こんにちは', undefined, true))).toBe(true);
    }
    // The devlog 078 failure mode: wrapping an already-quoted stack in quotes is invalid.
    expect(isValidFontShorthand('16px ""CC Wild Words", sans-serif"')).toBe(false);
  });

  it('identifies CJK catalog families from a family name or stack', () => {
    expect(isCjkCatalogFamily('Klee One')).toBe(true);
    expect(isCjkCatalogFamily('"ZCOOL KuaiLe", sans-serif')).toBe(true);
    expect(isCjkCatalogFamily('Nanum Pen Script')).toBe(true);
    expect(isCjkCatalogFamily('Comic Relief')).toBe(false);
    expect(isCjkCatalogFamily('sans-serif')).toBe(false);
    expect(isCjkCatalogFamily('')).toBe(false);
  });

  it('resolves catalog entries by family', () => {
    expect(findCatalogEntryByFamily('Bangers')?.id).toBe('bangers');
    expect(findCatalogEntryByFamily('Not A Font')).toBeUndefined();
  });

  it('matches catalog families case-sensitively without trimming', () => {
    expect(findCatalogEntryByFamily('bangers')).toBeUndefined();
    expect(findCatalogEntryByFamily(' Bangers ')).toBeUndefined();
  });
});

describe('library font selection passthrough', () => {
  it('normalizes and resolves font: selections to the registered family', () => {
    const value = `${CUSTOM_FONT_PREFIX}Bangers`;
    expect(normalizeRenderFontPresetId(value)).toBe(value);
    expect(resolveRenderFontFamily(value)).toBe('Bangers');
  });

  it('strips unsafe characters that could corrupt the canvas font shorthand', () => {
    expect(sanitizeLibraryFamily('Bad "Font"; drop{}table')).toBe('Bad Font droptable');
    expect(normalizeRenderFontPresetId(`${CUSTOM_FONT_PREFIX}Bad "Font"`))
      .toBe(`${CUSTOM_FONT_PREFIX}Bad Font`);
  });

  it('falls back to Standard when a font: selection has no usable family', () => {
    expect(normalizeRenderFontPresetId(`${CUSTOM_FONT_PREFIX}  `)).toBe('standard');
    expect(normalizeRenderFontPresetId(`${CUSTOM_FONT_PREFIX}""`)).toBe('standard');
    expect(normalizeRenderFontPresetId(`${CUSTOM_FONT_PREFIX};{}`)).toBe('standard');
    expect(resolveRenderFontFamily(`${CUSTOM_FONT_PREFIX}`)).toBe('sans-serif');
  });

  it('sanitizes the family when resolving a font: selection', () => {
    expect(resolveRenderFontFamily(`${CUSTOM_FONT_PREFIX}Bad "Font"`)).toBe('Bad Font');
  });

  it('keeps preset resolution untouched', () => {
    expect(resolveRenderFontFamily('comic')).toContain('Kites Comic');
    expect(normalizeRenderFontPresetId('nonexistent-preset')).toBe('standard');
  });
});
