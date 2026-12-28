/**
 * Entry point for the on-demand hyphenation subsystem.
 */

export { WRAP_HYPHEN_MARKER } from './types';
export { parseHyphenationPatterns, hyphenationPoints, syllablesFromPoints } from './LiangEngine';
export { HyphenationService } from './HyphenationService';
export { hyphenation_lang_from_tag, hasHypherSupport } from './hypherCompat';

import { HyphenationService } from './HyphenationService';
import { HYPHEN_MIN_SIDE } from './types';

/**
 * Functional convenience helper to split a word into ordered syllables.
 *
 * @param word - Word to split.
 * @param targetLang - Target language code (default 'en').
 * @param minSide - Minimum characters required on either side.
 * @returns Ordered syllable array.
 */
export function syllables(
  word: string,
  targetLang: string = 'en',
  minSide: number = HYPHEN_MIN_SIDE
): string[] {
  return HyphenationService.getInstance().syllables(word, targetLang, minSide);
}

/**
 * Functional convenience helper to pre-load a language dictionary into memory.
 * Primes both legacy Liang dictionary and hypher trie (if available).
 *
 * @param targetLang - Target language code.
 */
export async function loadHyphenationLanguage(targetLang: string): Promise<void> {
  return HyphenationService.getInstance().loadLanguage(targetLang);
}