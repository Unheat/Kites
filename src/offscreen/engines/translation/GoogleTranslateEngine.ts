import type { ITranslationEngine } from './BaseEngine';

/**
 * Maximum character limit for a single Google Translate request chunk.
 * Keeps payloads safely below Google Translate's ~2000 character web limit.
 */
const MAX_CHUNK_CHAR_LIMIT = 1800;

/** Maximum wait before one Google Translate attempt yields to fallback handling. */
const GOOGLE_TRANSLATE_TIMEOUT_MS = 8_000;

/**
 * Prefix format for text block delimiters.
 * Uses special bracket symbols '⟦' and '⟧' which Google Translate preserves during translation.
 */
const DELIMITER_PREFIX = '\n\n⟦';
const DELIMITER_SUFFIX = '⟧\n\n';

/**
 * Regex pattern used to split translated combined response back into individual block strings.
 */
const DELIMITER_SPLIT_REGEX = /⟦\d+⟧/;

/** Internal RPC id used by Google Translate's web Advanced (Gemini) text translation mode. */
const GEMINI_RPC_ID = 'MkEWBc';

/** Batchexecute endpoint that serves the MkEWBc RPC. */
const GEMINI_TRANSLATE_URL = `https://translate.google.com/_/TranslateWebserverUi/data/batchexecute?rpcids=${GEMINI_RPC_ID}`;

/** Model flag in the MkEWBc payload: 1 = Advanced (Gemini), 2 = Classic. */
const GEMINI_ADVANCED_MODEL_FLAG = 1;

/** Fixed fourth field the web app sends in the MkEWBc payload. */
const GEMINI_REQUEST_CONSTANT = 1;

/** Channel name the web app sends in the outer batchexecute record. */
const GEMINI_RPC_CHANNEL = 'generic';

/** Per-call fallback state: once Gemini fails, the rest of the page uses the classic endpoint. */
interface TranslationAttemptState {
  geminiUnavailable: boolean;
}

/**
 * Translation engine implementation for the Google Translate tier.
 * Tries the Advanced (Gemini) MkEWBc endpoint first and falls back in-tier to the classic
 * translate_a/single endpoint when it fails. Batches multiple text blocks into single combined
 * HTTP requests to prevent 429 rate limits and maintain translation context across manga
 * panels/text boxes.
 */
export class GoogleTranslateEngine implements ITranslationEngine {
  /**
   * Initializes the Google Translate Engine.
   * Stateless cloud endpoint requires no initialization steps.
   * 
   * @returns {Promise<void>} Resolves immediately.
   */
  async init(): Promise<void> {
    console.log('[GoogleTranslateEngine] Initializing Google Translate Engine...');
  }

  /**
   * Translates multiple text blocks by batching them into chunked requests.
   * 
   * @param {string[]} texts - Array of original text strings to translate.
   * @param {string} [sourceLang='auto'] - Source language code or 'auto'.
   * @param {string} [targetLang='en'] - Target language code.
   * @returns {Promise<string[]>} Array of translated strings matching input array indices.
   */
  async translate(texts: string[], sourceLang: string = 'auto', targetLang: string = 'en'): Promise<string[]> {
    if (!texts || texts.length === 0) return [];

    console.log(`[GoogleTranslateEngine] Translating ${texts.length} text blocks from ${sourceLang} to ${targetLang}...`);

    const state: TranslationAttemptState = { geminiUnavailable: false };

    // Handle single text block directly without delimiter overhead
    if (texts.length === 1) {
      try {
        const singleResult = await this.translateSingle(texts[0], sourceLang, targetLang, state);
        return [singleResult];
      } catch (err) {
        console.error('[GoogleTranslateEngine] Single translation failed:', err);
        return [texts[0]];
      }
    }

    // Group texts into chunks that respect the maximum character limit per request
    const chunks: { indices: number[]; combinedText: string }[] = [];
    let currentIndices: number[] = [];
    let currentCombinedText = '';

    texts.forEach((text, index) => {
      const delimiterTag = `${DELIMITER_PREFIX}${index}${DELIMITER_SUFFIX}`;
      const segmentToAdd = currentIndices.length === 0 ? text : `${delimiterTag}${text}`;

      if ((currentCombinedText + segmentToAdd).length > MAX_CHUNK_CHAR_LIMIT && currentIndices.length > 0) {
        chunks.push({ indices: currentIndices, combinedText: currentCombinedText });
        currentIndices = [index];
        currentCombinedText = text;
      } else {
        currentIndices.push(index);
        currentCombinedText += segmentToAdd;
      }
    });

    if (currentIndices.length > 0) {
      chunks.push({ indices: currentIndices, combinedText: currentCombinedText });
    }

    console.log(`[GoogleTranslateEngine] Formatted ${texts.length} texts into ${chunks.length} batch HTTP chunk(s).`);

    const finalResults: string[] = new Array(texts.length);

    // Process each chunk
    for (const chunk of chunks) {
      try {
        const translatedCombinedText = await this.translateChunk(
          chunk.combinedText,
          chunk.indices.length,
          sourceLang,
          targetLang,
          state
        );
        
        // Split translated response back into individual block strings
        const parts = translatedCombinedText.split(DELIMITER_SPLIT_REGEX).map((str) => str.trim());

        if (parts.length === chunk.indices.length) {
          chunk.indices.forEach((originalIndex, partIndex) => {
            finalResults[originalIndex] = parts[partIndex];
          });
        } else {
          // Defensive Fallback: If Google dropped or modified delimiters, translate each text individually
          console.warn('[GoogleTranslateEngine] Delimiter mismatch in response. Executing individual fallback translation...');
          for (const idx of chunk.indices) {
            try {
              finalResults[idx] = await this.translateSingle(texts[idx], sourceLang, targetLang, state);
            } catch (fallbackErr) {
              console.error('[GoogleTranslateEngine] Fallback translation failed:', fallbackErr);
              finalResults[idx] = texts[idx];
            }
          }
        }
      } catch (err) {
        console.error('[GoogleTranslateEngine] Chunk translation failed:', err);
        // Fallback: Retain original text strings for failed chunk indices
        chunk.indices.forEach((idx) => {
          finalResults[idx] = texts[idx];
        });
      }
    }

    return finalResults;
  }

  /**
   * Translates one text block, trying the Advanced (Gemini) endpoint before the classic endpoint.
   *
   * @param {string} text - Payload string to translate.
   * @param {string} sourceLang - Source language code or 'auto'.
   * @param {string} targetLang - Target language code.
   * @param {TranslationAttemptState} state - Per-call fallback state shared across chunks.
   * @returns {Promise<string>} Translated string result.
   */
  private async translateSingle(
    text: string,
    sourceLang: string,
    targetLang: string,
    state: TranslationAttemptState
  ): Promise<string> {
    const geminiResult = await this.tryGemini(text, sourceLang, targetLang, state);
    return geminiResult ?? this.translateViaClassic(text, sourceLang, targetLang);
  }

  /**
   * Translates one combined chunk, accepting the Gemini result only when its delimiter count matches.
   *
   * @param {string} combinedText - Delimited text blocks combined into one request payload.
   * @param {number} expectedParts - Number of text blocks the response must split back into.
   * @param {string} sourceLang - Source language code or 'auto'.
   * @param {string} targetLang - Target language code.
   * @param {TranslationAttemptState} state - Per-call fallback state shared across chunks.
   * @returns {Promise<string>} Translated combined string result.
   */
  private async translateChunk(
    combinedText: string,
    expectedParts: number,
    sourceLang: string,
    targetLang: string,
    state: TranslationAttemptState
  ): Promise<string> {
    const geminiResult = await this.tryGemini(combinedText, sourceLang, targetLang, state, expectedParts);
    return geminiResult ?? this.translateViaClassic(combinedText, sourceLang, targetLang);
  }

  /**
   * Attempts the Advanced (Gemini) MkEWBc endpoint and validates the result.
   * Any failure marks Gemini unavailable for the rest of the current translate() call so later
   * chunks go straight to the classic endpoint instead of paying the timeout again.
   *
   * @param {string} text - Payload string to translate.
   * @param {string} sourceLang - Source language code or 'auto'.
   * @param {string} targetLang - Target language code.
   * @param {TranslationAttemptState} state - Per-call fallback state shared across chunks.
   * @param {number} [expectedParts] - Required delimiter split count for combined chunks.
   * @returns {Promise<string | null>} Translated text, or null when the classic fallback should run.
   */
  private async tryGemini(
    text: string,
    sourceLang: string,
    targetLang: string,
    state: TranslationAttemptState,
    expectedParts?: number
  ): Promise<string | null> {
    if (state.geminiUnavailable) return null;

    try {
      const geminiResult = await this.translateViaGemini(text, sourceLang, targetLang);
      if (expectedParts === undefined || geminiResult.split(DELIMITER_SPLIT_REGEX).length === expectedParts) {
        return geminiResult;
      }
      state.geminiUnavailable = true;
      console.warn('[GoogleTranslateEngine] Gemini response delimiter mismatch; falling back to Classic endpoint.');
    } catch (err) {
      state.geminiUnavailable = true;
      console.warn('[GoogleTranslateEngine] Gemini (Advanced) translation failed; falling back to Classic endpoint:', err);
    }

    return null;
  }

  /**
   * Calls Google Translate's Advanced (Gemini) MkEWBc batchexecute RPC.
   * Sends the minimal form POST (no cookies, f.sid, bl or _reqid) with model flag 1.
   *
   * @param {string} text - Payload string to translate.
   * @param {string} sourceLang - Source language code or 'auto'.
   * @param {string} targetLang - Target language code.
   * @returns {Promise<string>} Translated string result.
   */
  private async translateViaGemini(text: string, sourceLang: string, targetLang: string): Promise<string> {
    const sl = sourceLang === 'auto' ? 'auto' : sourceLang;
    const innerPayload = JSON.stringify([
      [text, sl, targetLang, GEMINI_REQUEST_CONSTANT, null, GEMINI_ADVANCED_MODEL_FLAG],
      [],
    ]);
    const fReq = JSON.stringify([[[GEMINI_RPC_ID, innerPayload, null, GEMINI_RPC_CHANNEL]]]);
    const body = new URLSearchParams({ 'f.req': fReq });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GOOGLE_TRANSLATE_TIMEOUT_MS);

    try {
      const response = await fetch(GEMINI_TRANSLATE_URL, {
        method: 'POST',
        body,
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Google Translate Gemini API error: ${response.status} ${response.statusText}`);
      }

      const raw = await response.text();
      const translated = this.parseGeminiResponse(raw);
      if (!translated) {
        throw new Error('Google Translate Gemini API returned an empty translation');
      }
      return translated;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Parses a batchexecute response body and extracts the MkEWBc translation text.
   * Handles the `)]}'` prefix, byte-count lines, multiple frames and the segment separator flag.
   *
   * @param {string} raw - Raw batchexecute response body.
   * @returns {string} Extracted translated text, or an empty string when no translation is present.
   * @throws {Error} When the response contains no MkEWBc record.
   */
  private parseGeminiResponse(raw: string): string {
    const body = raw.replace(/^\)\]\}'(?:\r?\n)?/, '');

    for (const line of body.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('[')) continue;

      let records: unknown;
      try {
        records = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!Array.isArray(records)) continue;

      for (const record of records) {
        if (
          !Array.isArray(record) ||
          record[0] !== 'wrb.fr' ||
          record[1] !== GEMINI_RPC_ID ||
          typeof record[2] !== 'string'
        ) {
          continue;
        }

        let payload: unknown;
        try {
          payload = JSON.parse(record[2]);
        } catch {
          continue;
        }

        return this.extractGeminiTranslation(payload);
      }
    }

    throw new Error('Google Translate Gemini API returned no MkEWBc translation');
  }

  /**
   * Joins the translated segments from a parsed MkEWBc payload.
   * A segment with its third field set to true needs a separating space before it.
   *
   * @param {unknown} payload - Parsed inner MkEWBc JSON payload.
   * @returns {string} Joined translation, or an empty string when the payload shape is unexpected.
   */
  private extractGeminiTranslation(payload: unknown): string {
    const translationGroups = Array.isArray(payload) ? payload[1] : undefined;
    const firstGroup = Array.isArray(translationGroups) ? translationGroups[0] : undefined;
    const firstTranslation = Array.isArray(firstGroup) ? firstGroup[0] : undefined;
    const segments = Array.isArray(firstTranslation) ? firstTranslation[5] : undefined;
    if (!Array.isArray(segments)) return '';

    let translated = '';
    for (const segment of segments) {
      if (!Array.isArray(segment) || typeof segment[0] !== 'string') continue;
      const text = segment[0];
      if (translated.length > 0 && segment[2] === true && text.length > 0 && !/^\s/.test(text)) {
        translated += ' ';
      }
      translated += text;
    }
    return translated;
  }

  /**
   * Executes a single HTTP fetch request to the classic Google Translate endpoint.
   * Uses dict-chrome-ex as the primary client token with fallback to gtx.
   * 
   * @param {string} text - Payload string to translate.
   * @param {string} sourceLang - Source language code or 'auto'.
   * @param {string} targetLang - Target language code.
   * @returns {Promise<string>} Translated string result.
   */
  private async translateViaClassic(text: string, sourceLang: string, targetLang: string): Promise<string> {
    const sl = sourceLang === 'auto' ? 'auto' : sourceLang;
    const clients = ['dict-chrome-ex', 'gtx'];
    let lastError: Error | null = null;

    for (const client of clients) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), GOOGLE_TRANSLATE_TIMEOUT_MS);

      try {
        let response: Response;
        if (text.length > 600) {
          // Use POST for longer texts to avoid URL length constraints
          const postUrl = `https://translate.googleapis.com/translate_a/single?client=${client}&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(targetLang)}&dt=t`;
          const body = new URLSearchParams({ q: text });
          response = await fetch(postUrl, {
            method: 'POST',
            body,
            signal: controller.signal,
          });
        } else {
          const url = new URL('https://translate.googleapis.com/translate_a/single');
          url.searchParams.append('client', client);
          url.searchParams.append('sl', sl);
          url.searchParams.append('tl', targetLang);
          url.searchParams.append('dt', 't');
          url.searchParams.append('q', text);
          response = await fetch(url.toString(), { signal: controller.signal });
        }

        if (!response.ok) {
          throw new Error(`Google Translate API error (${client}): ${response.status} ${response.statusText}`);
        }

        const data = await response.json();
        
        // Google Translate endpoint returns a nested array structure: [[[ "Translated", "Original", ... ]]]
        let translatedText = '';
        if (data && data[0]) {
          for (const chunk of data[0]) {
            if (chunk[0]) {
              translatedText += chunk[0];
            }
          }
        }
        return translatedText || text;
      } catch (err: any) {
        lastError = err;
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError || new Error('Google Translate failed');
  }

  /**
   * Destroys the engine and cleans up resources.
   * 
   * @returns {Promise<void>} Resolves immediately.
   */
  async destroy(): Promise<void> {
    // No-op for cloud API
  }
}
