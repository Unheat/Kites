import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GoogleTranslateEngine } from './GoogleTranslateEngine';

const GEMINI_URL_FRAGMENT = 'batchexecute?rpcids=MkEWBc';
const CLASSIC_URL_FRAGMENT = 'translate.googleapis.com/translate_a/single';

/**
 * Builds a batchexecute response body for the MkEWBc RPC.
 * Each segment is [translated text, needs separating space before it].
 */
function buildGeminiBody(segments: Array<[text: string, spaceBefore?: boolean]>): string {
  const segs = segments.map(([text, spaceBefore]) => [
    text,
    null,
    spaceBefore ? true : null,
    null,
    null,
    null,
    'source',
    1,
  ]);
  const inner = [null, [[[null, null, null, null, null, segs, null, null, null, []]], 'es', 1, 'en']];
  const frame = JSON.stringify([['wrb.fr', 'MkEWBc', JSON.stringify(inner), null, null, null, 'generic']]);
  return `)]}'\n\n${frame.length}\n${frame}\n25\n[["e",4,null,null,100]]\n`;
}

/** Builds a successful Gemini (Advanced) fetch response. */
function geminiResponse(segments: Array<[text: string, spaceBefore?: boolean]>): Response {
  return { ok: true, text: async () => buildGeminiBody(segments) } as Response;
}

/** Builds a successful classic translate_a/single fetch response. */
function classicResponse(translated: string): Response {
  return { ok: true, json: async () => [[[translated, '', null, null, 10]]] } as Response;
}

/** Decodes the MkEWBc payload from a recorded fetch call. */
function decodeGeminiPayload(call: unknown[]): { text: string; sl: string; tl: string; flag: number } {
  const init = call[1] as RequestInit;
  const fReq = new URLSearchParams(String(init.body)).get('f.req');
  const outer = JSON.parse(fReq as string);
  const inner = JSON.parse(outer[0][0][1]);
  return { text: inner[0][0], sl: inner[0][1], tl: inner[0][2], flag: inner[0][5] };
}

describe('GoogleTranslateEngine', () => {
  let engine: GoogleTranslateEngine;
  let originalFetch: typeof global.fetch;

  beforeEach(() => {
    engine = new GoogleTranslateEngine();
    originalFetch = global.fetch;
    vi.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('returns an empty array when empty or invalid input is provided', async () => {
    await engine.init();
    await expect(engine.translate([])).resolves.toEqual([]);
    await expect(engine.translate(null as any)).resolves.toEqual([]);
  });

  it('translates a single text through the Gemini (Advanced) endpoint first', async () => {
    await engine.init();

    global.fetch = vi.fn().mockResolvedValue(geminiResponse([['Hello']]));

    const result = await engine.translate(['こんにちは'], 'ja', 'en');

    expect(result).toEqual(['Hello']);
    expect(global.fetch).toHaveBeenCalledTimes(1);

    const call = (global.fetch as any).mock.calls[0];
    expect(String(call[0])).toContain(GEMINI_URL_FRAGMENT);
    expect((call[1] as RequestInit).method).toBe('POST');
    expect(decodeGeminiPayload(call)).toEqual({ text: 'こんにちは', sl: 'ja', tl: 'en', flag: 1 });
  });

  it('sends auto source language to the Gemini endpoint', async () => {
    await engine.init();

    global.fetch = vi.fn().mockResolvedValue(geminiResponse([['Hello']]));

    await engine.translate(['こんにちは'], 'auto', 'en');

    const call = (global.fetch as any).mock.calls[0];
    expect(decodeGeminiPayload(call).sl).toBe('auto');
  });

  it('joins Gemini segments using the separator flag', async () => {
    await engine.init();

    global.fetch = vi.fn()
      .mockResolvedValueOnce(geminiResponse([['Hola Mundo.'], ['Esta es una prueba.', true]]))
      .mockResolvedValueOnce(geminiResponse([['こんにちは世界。'], ['これはテストです。']]));

    await expect(engine.translate(['Hello world. This is a test.'], 'en', 'es'))
      .resolves.toEqual(['Hola Mundo. Esta es una prueba.']);
    await expect(engine.translate(['Hello world. This is a test.'], 'en', 'ja'))
      .resolves.toEqual(['こんにちは世界。これはテストです。']);
  });

  it('batches multiple text blocks through the Gemini endpoint using delimiters', async () => {
    await engine.init();

    const inputTexts = ['こんにちは', 'これはテストです', 'さようなら'];
    global.fetch = vi.fn().mockResolvedValue(
      geminiResponse([['Hello\n\n⟦1⟧\n\nThis is a test\n\n⟦2⟧\n\nGoodbye']])
    );

    const results = await engine.translate(inputTexts, 'ja', 'en');

    expect(results).toEqual(['Hello', 'This is a test', 'Goodbye']);
    expect(global.fetch).toHaveBeenCalledTimes(1);

    const call = (global.fetch as any).mock.calls[0];
    expect(String(call[0])).toContain(GEMINI_URL_FRAGMENT);
    expect(decodeGeminiPayload(call).text).toContain('⟦1⟧');
  });

  it.each([
    ['network error', () => Promise.reject(new Error('Network offline'))],
    ['non-200 response', () => Promise.resolve({ ok: false, status: 503, statusText: 'Service Unavailable' } as Response)],
    ['malformed body', () => Promise.resolve({ ok: true, text: async () => 'not a batchexecute response' } as Response)],
    ['missing MkEWBc record', () => Promise.resolve({ ok: true, text: async () => ")]}'\n\n10\n[[\"di\",1]]\n" } as Response)],
    ['empty translation', () => Promise.resolve(geminiResponse([['']]))],
  ])('falls back to the classic endpoint when Gemini fails with %s', async (_label, geminiFailure) => {
    await engine.init();

    global.fetch = vi.fn()
      .mockImplementationOnce(geminiFailure)
      .mockResolvedValueOnce(classicResponse('Hello'));

    const result = await engine.translate(['こんにちは'], 'ja', 'en');

    expect(result).toEqual(['Hello']);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    const urls = (global.fetch as any).mock.calls.map((call: any[]) => String(call[0]));
    expect(urls[0]).toContain(GEMINI_URL_FRAGMENT);
    expect(urls[1]).toContain(CLASSIC_URL_FRAGMENT);
  });

  it('falls back to the classic endpoint when Gemini drops delimiters', async () => {
    await engine.init();

    const inputTexts = ['Text 1', 'Text 2'];
    global.fetch = vi.fn()
      .mockResolvedValueOnce(geminiResponse([['Merged Text Without Delimiters']]))
      .mockResolvedValueOnce(classicResponse('Translated 1\n\n⟦1⟧\n\nTranslated 2'));

    const results = await engine.translate(inputTexts, 'en', 'es');

    expect(results).toEqual(['Translated 1', 'Translated 2']);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    const urls = (global.fetch as any).mock.calls.map((call: any[]) => String(call[0]));
    expect(urls[0]).toContain(GEMINI_URL_FRAGMENT);
    expect(urls[1]).toContain(CLASSIC_URL_FRAGMENT);
  });

  it('falls back defensively to individual translations if delimiter matching fails on both endpoints', async () => {
    await engine.init();

    const inputTexts = ['Text 1', 'Text 2'];
    global.fetch = vi.fn()
      .mockResolvedValueOnce(geminiResponse([['Merged Text Without Delimiters']]))
      .mockResolvedValueOnce(classicResponse('Merged Text Without Delimiters'))
      .mockResolvedValueOnce(classicResponse('Translated Text 1'))
      .mockResolvedValueOnce(classicResponse('Translated Text 2'));

    const results = await engine.translate(inputTexts, 'en', 'es');

    expect(results).toEqual(['Translated Text 1', 'Translated Text 2']);
    // 1 Gemini batch + 1 classic batch + 2 classic individual fallbacks
    expect(global.fetch).toHaveBeenCalledTimes(4);
  });

  it('skips Gemini for later chunks after the first Gemini failure', async () => {
    await engine.init();

    const longText1 = 'A'.repeat(1000);
    const longText2 = 'B'.repeat(1000);
    global.fetch = vi.fn()
      .mockRejectedValueOnce(new Error('Gemini down'))
      .mockResolvedValueOnce(classicResponse('Translated 1'))
      .mockResolvedValueOnce(classicResponse('Translated 2'));

    const results = await engine.translate([longText1, longText2], 'en', 'es');

    expect(results).toEqual(['Translated 1', 'Translated 2']);
    expect(global.fetch).toHaveBeenCalledTimes(3);
    const urls = (global.fetch as any).mock.calls.map((call: any[]) => String(call[0]));
    expect(urls[0]).toContain(GEMINI_URL_FRAGMENT);
    expect(urls[1]).toContain(CLASSIC_URL_FRAGMENT);
    expect(urls[2]).toContain(CLASSIC_URL_FRAGMENT);
  });

  it('falls back to the gtx classic client when dict-chrome-ex fails', async () => {
    await engine.init();

    global.fetch = vi.fn()
      .mockRejectedValueOnce(new Error('Gemini down'))
      .mockResolvedValueOnce({ ok: false, status: 429, statusText: 'Too Many Requests' } as Response)
      .mockResolvedValueOnce(classicResponse('Hello'));

    const result = await engine.translate(['こんにちは'], 'ja', 'en');

    expect(result).toEqual(['Hello']);
    const urls = (global.fetch as any).mock.calls.map((call: any[]) => String(call[0]));
    expect(urls[1]).toContain('client=dict-chrome-ex');
    expect(urls[2]).toContain('client=gtx');
  });

  it.each([
    ['multiple texts', ['こんにちは', 'さようなら']],
    ['a single text', ['こんにちは']],
  ])('returns original texts gracefully when the network request fails for %s', async (_label, inputTexts) => {
    await engine.init();
    global.fetch = vi.fn().mockRejectedValue(new Error('Network offline / HTTP 429'));

    const results = await engine.translate(inputTexts, 'ja', 'en');

    expect(results).toEqual(inputTexts);
    // 1 Gemini attempt + 2 classic client attempts
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it('splits chunks only when combined text exceeds the 1800-character limit', async () => {
    await engine.init();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(geminiResponse([['First\n\n⟦1⟧\n\nSecond']]))
      .mockResolvedValueOnce(geminiResponse([['First']]))
      .mockResolvedValueOnce(geminiResponse([['Second']]));
    global.fetch = fetchMock as any;

    await expect(engine.translate(['A'.repeat(900), 'B'.repeat(893)], 'en', 'fr'))
      .resolves.toEqual(['First', 'Second']);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await expect(engine.translate(['A'.repeat(900), 'B'.repeat(894)], 'en', 'fr'))
      .resolves.toEqual(['First', 'Second']);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('uses POST for classic texts longer than 600 characters', async () => {
    await engine.init();
    const longText = 'A'.repeat(700);
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('Gemini down'))
      .mockResolvedValueOnce({ ok: true, json: async () => [[['Long']]] } as Response);
    global.fetch = fetchMock as any;

    const results = await engine.translate([longText], 'en', 'fr');

    expect(results).toEqual(['Long']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, options] = fetchMock.mock.calls[1];
    expect(url).toContain('translate_a/single');
    expect(options.method).toBe('POST');
    expect(decodeURIComponent(String(options.body))).toContain(longText);
  });

  it('returns the original text when both classic clients return non-ok HTTP responses', async () => {
    await engine.init();
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('Gemini down'))
      .mockResolvedValue({ ok: false, status: 500, statusText: 'Server Error' } as Response);
    global.fetch = fetchMock as any;

    const results = await engine.translate(['こんにちは'], 'ja', 'en');

    expect(results).toEqual(['こんにちは']);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('returns the original text for an empty or malformed JSON body', async () => {
    await engine.init();
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('Gemini down'))
      .mockResolvedValue({ ok: true, json: async () => [] } as Response);
    global.fetch = fetchMock as any;

    const results = await engine.translate(['こんにちは'], 'ja', 'en');

    expect(results).toEqual(['こんにちは']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns original texts when the individual fallback translation also fails', async () => {
    await engine.init();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(geminiResponse([['Merged without delimiters']]))
      .mockResolvedValueOnce(classicResponse('Merged without delimiters'))
      .mockRejectedValue(new Error('fallback failed'));
    global.fetch = fetchMock as any;

    const results = await engine.translate(['Text 1', 'Text 2'], 'en', 'es');

    expect(results).toEqual(['Text 1', 'Text 2']);
    // One Gemini batch, one classic batch, then each text tries both classic clients.
    expect(fetchMock).toHaveBeenCalledTimes(1 + 1 + 2 * 2);
  });

  it('falls back to the classic endpoint when the Gemini attempt times out', async () => {
    vi.useFakeTimers();
    try {
      global.fetch = vi.fn((url, options) => {
        if (String(url).includes(GEMINI_URL_FRAGMENT)) {
          return new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          });
        }
        return Promise.resolve(classicResponse('Hello'));
      }) as typeof fetch;

      const translation = engine.translate(['こんにちは'], 'ja', 'en');
      await vi.advanceTimersByTimeAsync(8_000);

      await expect(translation).resolves.toEqual(['Hello']);
      expect(global.fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts stalled client attempts before returning the original text', async () => {
    vi.useFakeTimers();
    try {
      global.fetch = vi.fn((_url, options) => new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      })) as typeof fetch;

      const translation = engine.translate(['こんにちは'], 'ja', 'en');
      await vi.advanceTimersByTimeAsync(24_000);

      await expect(translation).resolves.toEqual(['こんにちは']);
      expect(global.fetch).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
