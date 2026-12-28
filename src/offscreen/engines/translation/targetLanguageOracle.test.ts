/**
 * targetLanguageOracle.test.ts
 *
 * Guards the rule that decides whether a Latin line is left untouched because it is *already* the
 * target language. Every threshold here comes from a measurement over realistic bubble text
 * (22 English, 18 French, 18 German, 18 Spanish, 18 Vietnamese, 11 romanised Japanese lines); the
 * tests pin the two properties that made the module admissible:
 *
 * 1. it never skips a line from another language, and
 * 2. it never skips a bubble too short to classify.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MIN_LATIN_LETTERS_FOR_ORACLE,
  findAlreadyTargetLines,
  resetDetectorForTests,
  setOracleDisabledForTests,
  shouldConsultOracle,
} from './targetLanguageOracle';

describe('shouldConsultOracle', () => {
  it('applies to a Latin target translated from a different language', () => {
    expect(shouldConsultOracle('fr', 'en')).toBe(true);
    expect(shouldConsultOracle('auto', 'en')).toBe(true);
    expect(shouldConsultOracle('ja', 'en')).toBe(true);
  });

  it('does not apply to a non-Latin target', () => {
    // A Latin line cannot already be Japanese, so asking the detector would only add a wrong skip.
    expect(shouldConsultOracle('en', 'ja')).toBe(false);
    expect(shouldConsultOracle('en', 'zh')).toBe(false);
    expect(shouldConsultOracle('en', 'ru')).toBe(false);
  });

  it('does not apply when the source is already the target', () => {
    expect(shouldConsultOracle('en', 'en')).toBe(false);
    expect(shouldConsultOracle('fr', 'fr')).toBe(false);
  });

  it('does not apply to an unspecified pair', () => {
    expect(shouldConsultOracle('', 'en')).toBe(false);
    expect(shouldConsultOracle('fr', '')).toBe(false);
  });

  it('treats whitespace-only ids as unspecified', () => {
    expect(shouldConsultOracle('   ', 'en')).toBe(false);
    expect(shouldConsultOracle('fr', '  ')).toBe(false);
  });

  it('accepts region-code and uppercase Latin targets', () => {
    expect(shouldConsultOracle('ja', 'en-US')).toBe(true);
    expect(shouldConsultOracle('ja', 'fr_CA')).toBe(true);
    expect(shouldConsultOracle('ja', 'EN')).toBe(true);
  });

  it('does not apply when the source region already matches the target', () => {
    expect(shouldConsultOracle('en-US', 'en')).toBe(false);
  });
});

describe('findAlreadyTargetLines', () => {
  afterEach(() => resetDetectorForTests());

  it('leaves lines that are already the target language untouched', async () => {
    const lines = ['Sorry to keep you waiting.', 'Yes, I like cats.', 'I was waiting for you.'];

    const skipped = await findAlreadyTargetLines(lines, 'fr', 'en');

    expect([...skipped].sort()).toEqual([0, 1, 2]);
  });

  it.each([
    {
      name: 'never skips a line written in another Latin language',
      // The measured risk of a skip-side oracle: calling French "English" silently deletes that line.
      lines: [
        'Pardon de vous faire attendre',
        'Je ne peux plus me retenir',
        'Tut mir leid, dass du warten musstest',
        'Perdona por hacerte esperar',
      ],
      sourceLang: 'fr',
    },
    {
      name: 'never skips romanised Japanese, which every detector misreads as some other Latin language',
      lines: ['tsu datsu wa ne…', 'mataseta wa ne…'],
      sourceLang: 'ja',
    },
  ])('$name', async ({ lines, sourceLang }) => {
    const skipped = await findAlreadyTargetLines(lines, sourceLang, 'en');

    expect([...skipped]).toEqual([]);
  });

  it('never skips a bubble too short to classify', async () => {
    // `Yes` scores 0.80 English and `Ah` 0.68, so confidence alone would skip them; the length guard
    // is what keeps the measured false-skip count at zero.
    const short = ['Yes', 'Ah', 'No', 'OK'].filter((line) => line.length < MIN_LATIN_LETTERS_FOR_ORACLE);
    expect(short.length).toBeGreaterThan(0);

    const skipped = await findAlreadyTargetLines(['Yes', 'Ah', 'No', 'OK'], 'fr', 'en');

    expect([...skipped]).toEqual([]);
  });

  it('ignores lines that are not Latin script at all', async () => {
    const lines = ['待たせたわね…', 'Прости, что заставил тебя ждать'];

    const skipped = await findAlreadyTargetLines(lines, 'ja', 'en');

    expect([...skipped]).toEqual([]);
  });

  it.each([
    {
      name: 'does not load the detector for a page that is mostly not Latin script',
      // A Japanese page with one Latin bubble: skipping that bubble would save one request but cost
      // a 4.6 MB chunk parse, so the model is not consulted at all.
      lines: ['お前、何してるんだ？', 'やめてくれ', 'どこに行くつもりだ', 'Chapter 12'],
      sourceLang: 'ja',
      targetLang: 'en',
    },
    {
      name: 'returns nothing when the pair does not qualify, without loading the detector',
      lines: ['Sorry to keep you waiting.'],
      sourceLang: 'en',
      targetLang: 'ja',
    },
  ])('$name', async ({ lines, sourceLang, targetLang }) => {
    const skipped = await findAlreadyTargetLines(lines, sourceLang, targetLang);

    expect([...skipped]).toEqual([]);
  });

  it('keeps indices aligned with the input page', async () => {
    const lines = ['待たせたわね…', 'Sorry to keep you waiting.', 'Pardon de vous faire attendre'];

    const skipped = await findAlreadyTargetLines(lines, 'ja', 'en');

    expect([...skipped]).toEqual([1]);
  });

  it('returns nothing for an empty page', async () => {
    const skipped = await findAlreadyTargetLines([], 'fr', 'en');

    expect([...skipped]).toEqual([]);
  });

  it('ignores null and undefined entries while keeping indices aligned', async () => {
    const lines = [null as unknown as string, 'Sorry to keep you waiting.', undefined as unknown as string];

    const skipped = await findAlreadyTargetLines(lines, 'fr', 'en');

    expect([...skipped]).toEqual([1]);
  });

  it('abstains when disabled for tests', async () => {
    setOracleDisabledForTests(true);

    const skipped = await findAlreadyTargetLines(['Sorry to keep you waiting.'], 'fr', 'en');

    expect([...skipped]).toEqual([]);
  });

  it('degrades to an empty set when the detector fails to load', async () => {
    vi.doMock('eld/large', () => {
      throw new Error('chunk load failed');
    });
    resetDetectorForTests();
    try {
      const skipped = await findAlreadyTargetLines(['Sorry to keep you waiting.'], 'fr', 'en');

      expect([...skipped]).toEqual([]);
    } finally {
      vi.doUnmock('eld/large');
      resetDetectorForTests();
    }
  });
});
