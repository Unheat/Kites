import { describe, expect, it } from 'vitest';
import { hasRunawayRepetition } from './degeneration';

/**
 * Repeats a phrase the way a degenerating model does.
 *
 * @param phrase - Phrase to repeat.
 * @param times - Repetition count.
 * @returns The repeated string.
 */
const repeat = (phrase: string, times: number): string => phrase.repeat(times);

describe('hasRunawayRepetition', () => {
  it.each([
    ['the word loop observed in the browser log', `{"b0":"Eyes, don't you dare make a ${repeat('squeaky ', 180)}"}`],
    ['the phrase loop that truncated the second page', `{"b2":"But when it comes down to it, I'll say, ${repeat("'I'm the one who's being caught', or ", 29)}"}`],
  ])('catches %s', (_label, looped) => {
    expect(hasRunawayRepetition(looped)).toBe(true);
  });

  it.each([
    ['ordinary translated dialogue', JSON.stringify({
      b0: 'What are you doing?',
      b1: 'Let go',
      b2: 'Where are you going?',
      b3: 'That is not supposed to be happening',
      b4: 'Help me!',
      b5: 'Too late',
      b6: 'Why...',
      b7: 'I cannot believe it',
    })],
    ['a long varied Chinese page', JSON.stringify({
      b0: '殷想題以限C的人啊',
      b1: '所说被抓住的时候还是孤身一',
      b2: '不过从造成这种规模的破坏来看，老实交代，你的同伙都在哪？',
      b3: '即公，你似的哦修吗？',
      b4: '再说了，我可是客人呐，你得对我更客气点才行啊',
    })],
  ])('leaves %s alone', (_label, page) => {
    expect(hasRunawayRepetition(page)).toBe(false);
  });

  it('leaves a page of short repeated exclamations alone', () => {
    // Real pages repeat short lines across bubbles; that is dialogue, not degeneration.
    const page = JSON.stringify({ b0: '……', b1: 'はい', b2: 'はい', b3: 'はい', b4: 'はい', b5: 'はい' });
    expect(hasRunawayRepetition(page)).toBe(false);
  });

  it('does not call four identical sound-effect characters a loop', () => {
    // `ドドドド`, `ああああ`, `！！！！` are ordinary manga lettering. The detector exists for loops
    // measured at 29-200 repeats; with `minRepeats = 4` and period 1 it flagged a four-character run
    // and then discarded every translation in the batch.
    for (const text of ['{"b0":"ドドドド","b1":"ああああ"}', '{"b0":"！！！"}']) {
      expect(hasRunawayRepetition(text)).toBe(false);
    }
  });

  it('still catches a real single-character loop', () => {
    expect(hasRunawayRepetition(`{"b0":"${'あ'.repeat(40)}"}`)).toBe(true);
  });

  it('flags the exact 12-character span floor and ignores 11 characters', () => {
    expect(hasRunawayRepetition('あ'.repeat(11))).toBe(false);
    expect(hasRunawayRepetition('あ'.repeat(12))).toBe(true);
  });

  it('flags four back-to-back copies and ignores three', () => {
    expect(hasRunawayRepetition('abcabcabc')).toBe(false);
    expect(hasRunawayRepetition('abcabcabcabc')).toBe(true);
  });

  it('honors custom minRepeats and maxPeriod parameters', () => {
    expect(hasRunawayRepetition('abcdabcdabcd', 40, 3)).toBe(true);
    expect(hasRunawayRepetition('abcdabcdabcd', 40, 4)).toBe(false);
    const block41 = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDE';
    expect(block41).toHaveLength(41);
    expect(hasRunawayRepetition(block41.repeat(4))).toBe(false);
    expect(hasRunawayRepetition(block41.repeat(4), 41)).toBe(true);
  });

  it('returns false for minRepeats below two and for empty text', () => {
    expect(hasRunawayRepetition('あ'.repeat(40), 40, 1)).toBe(false);
    expect(hasRunawayRepetition('')).toBe(false);
  });
});
