import { describe, it, expect, beforeAll } from 'vitest';
import { loadHyphenationLanguage } from './hyphenation';
import { tokenizeDialogue } from './typography/tokenizer';
import { wrapRectangular } from './ellipseTypeset';
import { WRAP_HYPHEN_MARKER } from './typography/lineJoin';

describe('ellipseTypeset module', () => {
  beforeAll(async () => {
    await loadHyphenationLanguage('en');
  });

  describe('tokenizeDialogue', () => {
    it('binds leading punctuation to previous token', () => {
      const tokens = tokenizeDialogue('Wait , what ?');
      expect(tokens).toEqual(['Wait ,', 'what ?']);
    });

    it.each([
      { input: '', expected: [''] },
      { input: '   ', expected: ['   '] },
      { input: 'Wait    what', expected: ['Wait', 'what'] },
      { input: 'Wait\nwhat', expected: ['Wait', 'what'] },
      { input: '... !', expected: ['... !'] },
      { input: '! ...', expected: ['!', '...'] },
      { input: 'He said "stop"', expected: ['He', 'said', '"stop"'] },
    ])('tokenizes $input', ({ input, expected }) => {
      expect(tokenizeDialogue(input)).toEqual(expected);
    });
  });

  describe('wrapRectangular', () => {
    const measure = (s: string) => s.length * 8;

    it('wraps words into multiple lines with space-joined greedy fill', () => {
      const words = tokenizeDialogue('Short test dialogue that needs multiple lines');
      const lines = wrapRectangular(words, 80, measure);
      expect(lines.length).toBeGreaterThanOrEqual(2);
      for (const line of lines) {
        expect(measure(line)).toBeLessThanOrEqual(80 + 8);
      }
    });

    it('hyphenates overflowing long words via syllables', async () => {
      await loadHyphenationLanguage('en');
      const words = ['extraordinary'];
      // Width 50px allows ~6 chars (6 * 8 = 48px), so extraordinary (13 chars) must break into syllables
      const lines = wrapRectangular(words, 50, measure, 'en');
      expect(lines.length).toBeGreaterThan(1);
      expect(lines.some((l) => l.includes('-'))).toBe(true);
    });

    it('returns one empty line for no words', () => {
      expect(wrapRectangular([], 80, measure)).toEqual(['']);
    });

    it('keeps a single fitting word on one line', () => {
      expect(wrapRectangular(['hello'], 80, measure)).toEqual(['hello']);
    });

    it('leaves a word longer than targetWidth unbroken when its stem is four characters or fewer', () => {
      expect(wrapRectangular(['abcd'], 20, measure)).toEqual(['abcd']);
    });

    it('keeps trailing punctuation on the last hyphenated syllable', () => {
      const lines = wrapRectangular(['extraordinary!'], 50, measure, 'en');
      expect(lines.length).toBeGreaterThan(1);
      expect(lines[lines.length - 1].endsWith('!')).toBe(true);
      expect(lines.slice(0, -1).every((line) => line.endsWith(WRAP_HYPHEN_MARKER))).toBe(true);
      expect(lines.join('').split(WRAP_HYPHEN_MARKER).join('')).toBe('extraordinary!');
    });

    it('keeps an over-wide first syllable instead of emitting an empty line', () => {
      const lines = wrapRectangular(['extraordinary'], 10, measure, 'en');
      expect(lines[0]).toBe(`ex${WRAP_HYPHEN_MARKER}`);
      expect(lines[lines.length - 1]).toBe('nary');
      expect(lines.slice(0, -1).every((line) => line.endsWith(WRAP_HYPHEN_MARKER))).toBe(true);
    });

    it('defaults targetLang to en', () => {
      expect(wrapRectangular(['extraordinary'], 50, measure))
        .toEqual(wrapRectangular(['extraordinary'], 50, measure, 'en'));
    });
  });
});
