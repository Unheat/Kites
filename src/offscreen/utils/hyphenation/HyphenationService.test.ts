import { describe, it, expect, beforeEach } from 'vitest';
import {
  HyphenationService,
  parseHyphenationPatterns,
  hyphenationPoints,
  syllablesFromPoints,
  loadHyphenationLanguage,
  hyphenation_lang_from_tag,
  hasHypherSupport,
} from './index';
import { HYPHER_TRIE_LOADERS } from './hypherData';
import { getHypherBounds, getHypherHyphenationCharacter } from './hypherCompat';

describe('LiangEngine pattern parsing', () => {
  it('parses basic patterns with weights', () => {
    const raw = `
.a4
as3t3
.ab2r
`;
    const parsed = parseHyphenationPatterns(raw);
    expect(parsed.patterns.size).toBe(3);
    expect(parsed.longest).toBeGreaterThan(0);
    const ast = parsed.patterns.get('ast');
    expect(ast).toBeDefined();
    expect(ast?.values).toEqual([3, 3]);

    const pts = hyphenationPoints('testing', parsed, 2);
    const syls = syllablesFromPoints('testing', pts);
    expect(syls.join('')).toBe('testing');
  });

  it('ignores comments and blank lines', () => {
    const raw = `
# comment
    
.a1b
`;
    const parsed = parseHyphenationPatterns(raw);
    expect(parsed.patterns.size).toBe(1);
    expect(parsed.patterns.has('.ab')).toBe(true);
  });

  it('keeps the last definition for duplicate patterns', () => {
    const parsed = parseHyphenationPatterns('.a1b\n.a2b\n');
    expect(parsed.patterns.size).toBe(1);
    expect(parsed.patterns.get('.ab')?.values).toEqual([2]);
  });

  it('parses letter-only patterns with empty weights and reports the longest tag', () => {
    const parsed = parseHyphenationPatterns('abc\n.a4\nas3t3\n.ab2r\n');
    expect(parsed.patterns.get('abc')?.values).toEqual([]);
    expect(parsed.longest).toBe(4);
  });
});

describe('HyphenationService multi-language integration', () => {
  beforeEach(() => {
    HyphenationService.resetInstance();
  });

  it('never hyphenates words shorter than 6 letters', async () => {
    await loadHyphenationLanguage('en');
    const service = HyphenationService.getInstance();
    expect(service.findHyphenationPoints('tea', 'en')).toEqual([]);
    expect(service.findHyphenationPoints('apple', 'en')).toEqual([]);
    expect(service.syllables('apple', 'en')).toEqual(['apple']);
  });

  it.each([
    { lang: 'en', word: 'extraordinary' },
    { lang: 'de', word: 'Geschwindigkeit' },
    { lang: 'es', word: 'desafortunadamente' },
    { lang: 'fr', word: 'inconstitutionnel' },
    { lang: 'ru', word: 'достопримечательность' },
  ])('correctly splits $lang words into syllables', async ({ lang, word }) => {
    await loadHyphenationLanguage(lang);
    const service = HyphenationService.getInstance();
    const points = service.findHyphenationPoints(word, lang);
    expect(points.length).toBeGreaterThan(0);
    const syls = service.syllables(word, lang);
    expect(syls.join('')).toBe(word);
    expect(syls.length).toBeGreaterThan(1);
  });

  it('handles unknown or unloaded languages gracefully with fallback', () => {
    const service = HyphenationService.getInstance();
    const syls = service.syllables('supercalifragilistic', 'unknown_lang');
    expect(syls).toEqual(['supercalifragilistic']);
  });

  it('keeps the legacy Liang path authoritative for languages without vendored tries', () => {
    const service = HyphenationService.getInstance();
    // Deliberately different from any TeX pattern: proves the legacy dictionary
    // path still owns id/ms/ro, the languages with no hypher trie chunk, while
    // the trie-backed languages resolve through the shared patterns instead.
    service.registerPatterns('id_ID', 'ext1ensive');
    expect(service.isLoaded('id')).toBe(true);
    expect(service.findHyphenationPoints('extensive', 'id', 2)).toEqual([3]);
    expect(service.findContourHyphenationPoints('extensive', 'id', 2, 2)).toEqual([]);
  });

  it('falls back to syllable rules for languages without vendored tries', () => {
    const service = HyphenationService.getInstance();
    // Nepali (Devanagari) has no hypher trie: akshara rules stay synchronous.
    const syls = service.syllables('सहयोगी', 'ne');
    expect(syls.join('')).toBe('सहयोगी');
    expect(syls.length).toBeGreaterThan(1);
    expect(service.isLoaded('ne')).toBe(true);
  });

  it('routes all trie-backed languages through the same patterns as the contour route', async () => {
    const service = HyphenationService.getInstance();
    // en 'international'/'community', de 'Verkehrsinfrastruktur' and pt
    // 'extraordinariamente' diverge between the legacy dict path (symmetric
    // minSide, older patterns) and the hypher trie path (per-language bounds,
    // current TeX patterns); the parity contract pins them together.
    const cases: Array<[string, string]> = [
      ['en', 'extensive'],
      ['en', 'extraordinary'],
      ['en', 'international'],
      ['en', 'community'],
      ['de', 'Verkehrsinfrastruktur'],
      ['pt', 'extraordinariamente'],
      ['nb', 'hyphenation'],
      ['ta', 'பரிசோதனை'],
    ];
    for (const [lang, word] of cases) {
      await loadHyphenationLanguage(lang);
      const { left, right } = getHypherBounds(lang);
      const mainPoints = service.findHyphenationPoints(word, lang);
      const contourPoints = service.findContourHyphenationPoints(word, lang, left, right);
      expect(mainPoints, `${lang}:${word}`).toEqual(contourPoints);
    }
    // Words proven to split by the invariant tests must still split on the unified path.
    expect(service.findHyphenationPoints('extraordinary', 'en').length).toBeGreaterThan(0);
    expect(service.findHyphenationPoints('Geschwindigkeit', 'de').length).toBeGreaterThan(0);
    expect(service.isLoaded('ta')).toBe(true);
    expect(service.syllables('பரிசோதனை', 'ta').join('')).toBe('பரிசோதனை');
  });

  it('loads every explicit trie chunk and resolves Norwegian aliases to the same data', async () => {
    const service = HyphenationService.getInstance();
    const entries = Object.entries(HYPHER_TRIE_LOADERS);
    for (const [language, loader] of entries) {
      const { default: base64 } = await loader();
      const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
      service.registerHypherTrie(language, bytes);
      expect(service.isContourReady(language), language).toBe(true);
    }
    for (const alias of ['no', 'nb', 'nn']) {
      expect(service.resolveHypherKey(alias)).toBe('no');
      expect(service.isContourReady(alias)).toBe(true);
      expect(service.contourSyllables('hyphenation', alias, 2, 2))
        .toEqual(service.contourSyllables('hyphenation', 'no', 2, 2));
    }
  });

  // REGRESSION TESTS FOR FIXES

  it('REGRESSION: query before load does not permanently cache empty array', async () => {
    const service = HyphenationService.getInstance();
    
    // 1. Query before load - should return []
    const pointsPreLoad = service.findHyphenationPoints('extraordinary', 'en');
    expect(pointsPreLoad).toEqual([]);
    
    // 2. Load language now
    await service.loadLanguage('en');
    
    // 3. Query same word again - MUST return hyphenation points, NOT cached empty array!
    // Prior bug: wordPointsCache retained the pre-load [] indefinitely.
    const pointsPostLoad = service.findHyphenationPoints('extraordinary', 'en');
    expect(pointsPostLoad.length).toBeGreaterThan(0);
    expect(pointsPostLoad).not.toEqual(pointsPreLoad);
  });

  it('REGRESSION: load error clears pending state allowing retry', async () => {
    const service = HyphenationService.getInstance();
    
    // Setup custom loader that fails first time then succeeds
    let attempts = 0;
    HyphenationService.setCustomLoader(async (_dictName: string) => {
      attempts++;
      if (attempts === 1) {
        throw new Error('Network error simulated');
      }
      return '.ex1tra2or3di4na5ry.';
    });

    try {
      // Use a legacy-only language (id has no hypher trie) so a dictionary failure
      // is a genuine total failure rather than being masked by a successful trie load.
      await expect(service.loadLanguage('id')).rejects.toThrow('Network error simulated');
      expect(service.isLoaded('id')).toBe(false);

      // Second attempt should succeed because pending state was cleared
      await expect(service.loadLanguage('id')).resolves.not.toThrow();
      expect(service.isLoaded('id')).toBe(true);
    } finally {
      // Restore the filesystem loader installed by test.setup.ts (do not leave undefined).
      HyphenationService.setCustomLoader(async (dictName: string) => {
        const fs = await import('fs');
        const path = await import('path');
        const candidatePaths = [
          path.resolve(process.cwd(), 'public/assets/hyphenation', `${dictName}.txt`),
          path.resolve(process.cwd(), 'dist/assets/hyphenation', `${dictName}.txt`),
        ];
        for (const p of candidatePaths) {
          if (fs.existsSync(p)) {
            return fs.readFileSync(p, 'utf-8');
          }
        }
        return null;
      });
    }
  });

  it('REGRESSION: isLoaded reflects actual state accurately', async () => {
    const service = HyphenationService.getInstance();
    
    // Unloaded trie-backed languages wait for their vendored patterns
    expect(service.isLoaded('en')).toBe(false);
    expect(service.isLoaded('de')).toBe(false);

    // Trie-backed rule-class languages wait for their hypher data
    expect(service.isLoaded('hi')).toBe(false); // Indic, trie-capable
    expect(service.isLoaded('tr')).toBe(false); // Vowel-syllable, trie-capable
    await service.loadLanguage('hi');
    expect(service.isLoaded('hi')).toBe(true);
    expect(service.isLoaded('tr')).toBe(false);

    // Dict-only languages (no trie) wait for their Liang dictionary
    expect(service.isLoaded('id')).toBe(false);
    expect(service.isLoaded('ro')).toBe(false);

    // Rule-fallback languages ship no trie data -> always ready
    expect(service.isLoaded('ne')).toBe(true); // Indic fallback
    expect(service.isLoaded('az')).toBe(true); // Vowel fallback
    expect(service.isLoaded('ja')).toBe(true); // CJK

    // Load English
    await service.loadLanguage('en');
    expect(service.isLoaded('en')).toBe(true);
    expect(service.isLoaded('de')).toBe(false);
  });

  it('REGRESSION: malformed dictionary fails instead of silently disabling', async () => {
    const service = HyphenationService.getInstance();
    const restoreLoader = async (dictName: string) => {
      const fs = await import('fs');
      const path = await import('path');
      const candidate = path.resolve(process.cwd(), 'public/assets/hyphenation', `${dictName}.txt`);
      return fs.existsSync(candidate) ? fs.readFileSync(candidate, 'utf-8') : null;
    };

    try {
      HyphenationService.setCustomLoader(async () => 'not a pattern file');
      await expect(service.loadLanguage('id')).rejects.toThrow(/Malformed hyphenation dictionary/);
      expect(service.isLoaded('id')).toBe(false);

      // A valid retry must still work after the malformed failure.
      HyphenationService.setCustomLoader(async () => '.ex1tra2or3di4na5ry.');
      await expect(service.loadLanguage('id')).resolves.not.toThrow();
      expect(service.isLoaded('id')).toBe(true);
    } finally {
      HyphenationService.setCustomLoader(restoreLoader);
    }
  });

  it('rejects malformed hypher trie and pattern registration', () => {
    const service = HyphenationService.getInstance();
    expect(() => service.registerHypherTrie('en', new Uint8Array(2))).toThrow(/Malformed hypher trie/);
    expect(() => service.registerPatterns('xx', 'no weights here')).toThrow(/Malformed hyphenation dictionary/);
  });

  it('returns no points for empty or over-long words', async () => {
    await loadHyphenationLanguage('en');
    const service = HyphenationService.getInstance();
    expect(service.findHyphenationPoints('', 'en')).toEqual([]);
    expect(service.findHyphenationPoints('a'.repeat(65), 'en')).toEqual([]);
  });

  it('applies a non-default minSide to legacy dictionary points', () => {
    const service = HyphenationService.getInstance();
    service.registerPatterns('id_ID', 'ext1ensive');
    expect(service.findHyphenationPoints('extensive', 'id', 2)).toEqual([3]);
    expect(service.findHyphenationPoints('extensive', 'id', 4)).toEqual([]);
  });

  it('evicts the word points cache once it reaches 2000 entries', async () => {
    await loadHyphenationLanguage('en');
    const service = HyphenationService.getInstance();
    for (let i = 0; i < 2000; i++) {
      service.findHyphenationPoints(`w${i}`, 'en');
    }
    expect((service as any).wordPointsCache.size).toBe(2000);
    service.findHyphenationPoints('overflow', 'en');
    expect((service as any).wordPointsCache.size).toBe(1);
  });

  it('resolves legacy dictionary names for composite tags and rejects empty tags', () => {
    const service = HyphenationService.getInstance();
    expect(service.resolveDictionaryName('id-ID')).toBe('id_ID');
    expect(service.resolveDictionaryName('ms-MY')).toBe('id_ID');
    expect(service.resolveDictionaryName('ro-RO')).toBe('ro_RO');
    expect(service.resolveDictionaryName('')).toBeUndefined();
    expect(service.resolveDictionaryName('en')).toBeUndefined();
  });

  it('resolves hypher keys and returns undefined for unknown languages', () => {
    const service = HyphenationService.getInstance();
    expect(service.resolveHypherKey('en-US')).toBe('en');
    expect(service.resolveHypherKey('nb')).toBe('no');
    expect(service.resolveHypherKey('xx')).toBeUndefined();
    expect(service.resolveHypherKey('ja')).toBeUndefined();
  });

  it('returns no syllables for an empty word', () => {
    const service = HyphenationService.getInstance();
    expect(service.syllables('')).toEqual([]);
  });

  it('reports contour readiness for trie and non-trie languages', async () => {
    const service = HyphenationService.getInstance();
    expect(service.isContourReady('ja')).toBe(true);
    expect(service.isContourReady('en')).toBe(false);
    await service.loadLanguage('en');
    expect(service.isContourReady('en')).toBe(true);
  });

  it.each([
    { name: 'valid five-byte trie at the root boundary', bytes: [0, 0, 0, 4, 0], valid: true },
    { name: 'root below four', bytes: [0, 0, 0, 3, 0], valid: false },
    { name: 'root at the byte length', bytes: [0, 0, 0, 5, 0], valid: false },
    { name: 'four-byte header only', bytes: [0, 0, 0, 4], valid: false },
  ])('validates hypher trie bytes: $name', ({ bytes, valid }) => {
    const service = HyphenationService.getInstance();
    if (valid) {
      expect(() => service.registerHypherTrie('en', new Uint8Array(bytes))).not.toThrow();
      expect(service.isContourReady('en')).toBe(true);
    } else {
      expect(() => service.registerHypherTrie('en', new Uint8Array(bytes))).toThrow(/Malformed hypher trie/);
    }
  });

  it('shares one in-flight load between concurrent callers', async () => {
    const service = HyphenationService.getInstance();
    let calls = 0;
    HyphenationService.setCustomLoader(async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return '.ex1tra2or3di4na5ry.';
    });
    try {
      await Promise.all([service.loadLanguage('id'), service.loadLanguage('id')]);
      expect(calls).toBe(1);
      expect(service.isLoaded('id')).toBe(true);
    } finally {
      HyphenationService.setCustomLoader(async (dictName: string) => {
        const fs = await import('fs');
        const path = await import('path');
        const candidatePaths = [
          path.resolve(process.cwd(), 'public/assets/hyphenation', `${dictName}.txt`),
          path.resolve(process.cwd(), 'dist/assets/hyphenation', `${dictName}.txt`),
        ];
        for (const p of candidatePaths) {
          if (fs.existsSync(p)) {
            return fs.readFileSync(p, 'utf-8');
          }
        }
        return null;
      });
    }
  });

  it('returns no contour points and keeps the word whole before the trie loads', () => {
    const service = HyphenationService.getInstance();
    expect(service.findContourHyphenationPoints('extraordinary', 'en', 2, 3)).toEqual([]);
    expect(service.contourSyllables('extraordinary', 'en', 2, 3)).toEqual(['extraordinary']);
  });

  it.each(['', '   \n  ', 'abc'])('rejects unusable pattern text %j', (text) => {
    const service = HyphenationService.getInstance();
    expect(() => service.registerPatterns('xx', text)).toThrow(/Malformed hyphenation dictionary/);
  });
});

describe('hypherCompat language bounds and metadata', () => {
  it.each([
    { tag: 'en-US', key: 'en', left: 2, right: 3, hyphenationCharacter: '\u00ad' },
    { tag: 'de-DE', key: 'de', left: 2, right: 2, hyphenationCharacter: '\u00ad' },
    { tag: 'el', key: 'el', left: 1, right: 1, hyphenationCharacter: '\u00ad' },
    { tag: 'hi-IN', key: 'hi', left: 2, right: 2, hyphenationCharacter: null },
  ])('maps $tag to hypher key $key and bounds', ({ tag, key, left, right, hyphenationCharacter }) => {
    const mapped = hyphenation_lang_from_tag(tag);
    expect(mapped).not.toBeNull();
    expect(mapped?.key).toBe(key);
    expect(mapped?.bounds.left).toBe(left);
    expect(mapped?.bounds.right).toBe(right);
    expect(mapped?.bounds.hyphenationCharacter).toBe(hyphenationCharacter);
  });

  it('normalizes tag case and whitespace and rejects unsupported or empty tags', () => {
    expect(hyphenation_lang_from_tag('EN-us')?.key).toBe('en');
    expect(hyphenation_lang_from_tag(' en ')?.key).toBe('en');
    expect(hyphenation_lang_from_tag('ja-JP')).toBeNull();
    expect(hyphenation_lang_from_tag('invalid')).toBeNull();
    expect(hyphenation_lang_from_tag('')).toBeNull();
    expect(hyphenation_lang_from_tag('   ')).toBeNull();
  });

  it('returns the hyphenation character or null for Indic languages', () => {
    expect(getHypherHyphenationCharacter('hi-IN')).toBeNull();
    expect(getHypherHyphenationCharacter('en-US')).toBe('\u00ad');
  });

  it('covers all Koharu-supported hypher languages', () => {
    // Check key languages from donor segment.rs tests
    const donorCases = [
      'af', 'sq', 'as', 'be', 'bn', 'bg', 'ca', 'hr', 'cs', 'da',
      'nl', 'en-US', 'et', 'fi', 'fr-FR', 'gl', 'ka', 'de-DE', 'el',
      'gu', 'hi', 'hu', 'is', 'it-IT', 'kn', 'ku', 'la', 'lt', 'ml',
      'mr', 'mn', 'no', 'nb', 'nn', 'or', 'pa', 'pl', 'pt-BR', 'ru',
      'sa', 'sr', 'sk', 'sl', 'es-ES', 'sv', 'ta', 'te', 'tr', 'tk', 'uk'
    ];

    for (const tag of donorCases) {
      expect(hasHypherSupport(tag), `Expected support for ${tag}`).toBe(true);
    }
  });
});
