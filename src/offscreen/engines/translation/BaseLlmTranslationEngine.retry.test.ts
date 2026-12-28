/**
 * BaseLlmTranslationEngine.retry.test.ts
 *
 * Reproduces the "dropped lines" failure measured on a real 16-page run: 26 slots came back
 * untranslated because the model either skipped a key or echoed the source text, and the engine
 * logged the loss instead of recovering it.
 *
 * The guard is behavioural: a scripted model answers the first request badly and the second one
 * well, so these assertions only pass when the engine actually re-asks for the failed slots.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BaseLlmTranslationEngine,
  MAX_RETRY_REQUESTS,
  MAX_RETRY_SEGMENTS,
  type LlmChatMessage,
  type LlmRequestHints,
} from './BaseLlmTranslationEngine';

/** Engine whose completions come from a script, so a failure can be staged exactly. */
class ScriptedEngine extends BaseLlmTranslationEngine {
  public readonly requests: { messages: LlmChatMessage[] | undefined; maxTokens: number | undefined; hints: LlmRequestHints | undefined }[] = [];

  private readonly script: string[];
  private readonly responder?: (call: number) => string | undefined;

  /**
   * @param script - Canned completion payloads, consumed in call order.
   * @param batchSize - Segments per request; kept small so tests stage one chunk per case.
   * @param responder - Optional per-call override, for cases that need the call number.
   */
  constructor(script: string[], batchSize = 15, responder?: (call: number) => string | undefined) {
    super();
    this.script = script;
    this.batchSize = batchSize;
    this.responder = responder;
  }

  protected async requestLlm(
    _prompt: string,
    messages?: LlmChatMessage[],
    _schema?: Record<string, unknown>,
    _signal?: AbortSignal,
    maxTokens?: number,
    hints?: LlmRequestHints
  ): Promise<string> {
    this.requests.push({ messages, maxTokens, hints });
    const override = this.responder?.(this.requests.length);
    return override ?? this.script.shift() ?? '{}';
  }
}

/**
 * Reads the SOURCE object out of a request, to prove what the retry actually asked for.
 *
 * @param engine - Engine that recorded its requests.
 * @param index - Request index to inspect.
 * @returns The SOURCE mapping that request sent.
 */
function sourceOf(engine: ScriptedEngine, index: number): Record<string, string> {
  const user = engine.requests[index]?.messages?.find((m) => m.role === 'user')?.content ?? '';
  const json = user.slice(user.indexOf('SOURCE:') + 'SOURCE:'.length).trim();
  return JSON.parse(json);
}

describe('recovery of slots the model skipped or echoed', () => {
  afterEach(() => vi.restoreAllMocks());

  it('re-asks for an omitted slot instead of leaving its source text on the page', async () => {
    const engine = new ScriptedEngine([
      '{"b0":"I like cats."}',
      '{"b0":"I like dogs."}',
    ]);

    const out = await engine.translate(['猫が好き', '犬が好き'], 'ja', 'en');

    expect(out).toEqual(['I like cats.', 'I like dogs.']);
    expect(engine.requests).toHaveLength(2);
    // The retry must ask for the lost slot only, re-keyed from zero, not re-send the whole batch.
    expect(sourceOf(engine, 1)).toEqual({ b0: '犬が好き' });
  });

  it('re-asks when the model echoes the source text back unchanged', async () => {
    const engine = new ScriptedEngine([
      '{"b0":"この野郎","b1":"Thank you."}',
      '{"b0":"You bastard."}',
    ]);

    const out = await engine.translate(['この野郎', 'ありがとう'], 'ja', 'en');

    expect(out).toEqual(['You bastard.', 'Thank you.']);
    expect(engine.requests).toHaveLength(2);
    expect(sourceOf(engine, 1)).toEqual({ b0: 'この野郎' });
  });

  it.each([
    {
      label: 'an echoed slot',
      script: ['{"b0":"I like cats.","b1":"犬が好き"}', '{"b0":"犬が好き"}'],
      batchSize: 2,
      sources: ['猫が好き', '犬が好き'],
      sourceLang: 'ja',
      targetLang: 'en',
      expected: ['I like cats.', '犬が好き'],
    },
    {
      label: 'a transliterated slot',
      script: ['{"b0":"tsu datsu wa ne…"}', '{"b0":"mataseta wa ne…"}'],
      batchSize: 15,
      sources: ['待たせたわね…'],
      sourceLang: 'ja',
      targetLang: 'en',
      expected: ['待たせたわね…'],
    },
    {
      label: 'a non-CJK line answered in its own script',
      script: ['{"b0":"بلا، لأنني سأحزن"}', '{"b0":"بلا، لأنني سأحزن"}'],
      batchSize: 15,
      sources: ['آسف لأنني جعلتك تنتظر'],
      sourceLang: 'ar',
      targetLang: 'vi',
      expected: ['آسف لأنني جعلتك تنتظر'],
    },
  ])('stops after one recovery request when the model repeats $label', async (row) => {
    const engine = new ScriptedEngine(row.script, row.batchSize);

    const out = await engine.translate(row.sources, row.sourceLang, row.targetLang);

    expect(out).toEqual(row.expected);
    expect(engine.requests).toHaveLength(2);
  });

  it('costs nothing when every slot survived', async () => {
    const engine = new ScriptedEngine(['{"b0":"Hello.","b1":"Bye."}']);

    await engine.translate(['こんにちは', 'さようなら'], 'ja', 'en');

    expect(engine.requests).toHaveLength(1);
  });

  it.each([
    {
      label: 'a page that lost every slot',
      sources: ['殷想題以限C的人啊', '所说被抓住的时候还是孤身一', '不过从造成这种规模的破坏来看'],
      batchSize: 3,
      script: (sources: string[]) => [
        JSON.stringify(Object.fromEntries(sources.map((text, i) => [`b${i}`, text]))),
        '{"b0":"a","b1":"b","b2":"c"}',
      ],
      expectedOut: ['a', 'b', 'c'],
      expectedRetryKeys: 3,
    },
    {
      label: 'a 20-slot loss',
      sources: Array.from({ length: 20 }, (_, i) => `台詞${i}`),
      batchSize: 20,
      script: (sources: string[]) => {
        const echoAll = JSON.stringify(Object.fromEntries(sources.map((text, i) => [`b${i}`, text])));
        return [echoAll, echoAll, echoAll];
      },
      expectedOut: undefined,
      expectedRetryKeys: MAX_RETRY_SEGMENTS,
    },
    {
      label: 'a minority loss',
      sources: Array.from({ length: 4 }, (_, i) => `台詞${i}`),
      batchSize: 4,
      script: () => ['{"b0":"first","b1":"second","b2":"third"}', '{"b0":"fourth"}'],
      expectedOut: ['first', 'second', 'third', 'fourth'],
      expectedRetryKeys: 1,
    },
  ])('spends exactly one capped follow-up for $label', async (row) => {
    const engine = new ScriptedEngine(row.script(row.sources), row.batchSize);

    const out = await engine.translate(row.sources, 'ja', 'en');

    expect(engine.requests).toHaveLength(1 + MAX_RETRY_REQUESTS);
    expect(Object.keys(sourceOf(engine, 1))).toHaveLength(row.expectedRetryKeys);
    if (row.expectedOut) expect(out).toEqual(row.expectedOut);
  });

  it('recovers a whole tail chunk, the shape a real local model produced', async () => {
    // A 0.8B model translated eight of twelve lines and echoed the four-line tail chunk back
    // unchanged (measured). Four of twelve is a minority, so it must be worth one follow-up.
    const sources = Array.from({ length: 12 }, (_, i) => `台詞${i}`);
    const firstPass = Object.fromEntries(sources.slice(0, 8).map((_, i) => [`b${i}`, `line ${i}`]));
    const engine = new ScriptedEngine([JSON.stringify(firstPass), ''], 12, (call) => {
      // The second page-less call answers the four lost slots.
      if (call === 2) return JSON.stringify({ b0: 'run!', b1: 'damn', b2: 'well done', b3: 'not next time' });
      return undefined;
    });

    const out = await engine.translate(sources, 'ja', 'en');

    expect(Object.keys(sourceOf(engine, 1))).toHaveLength(4);
    expect(out.slice(8)).toEqual(['run!', 'damn', 'well done', 'not next time']);
  });

  it('re-asks when the model transliterates Japanese into romaji instead of translating it', async () => {
    // Observed from Qwen3.5-0.8B on a real page: "待たせたわね…" came back as
    // "tsu datsu wa ne…" and was baked in, because no check measured the answer against the
    // source's kana. A recovery pass that gets real English must replace it.
    const engine = new ScriptedEngine([
      '{"b0":"tsu datsu wa ne…"}',
      '{"b0":"Sorry to keep you waiting."}',
    ]);

    const out = await engine.translate(['待たせたわね…'], 'ja', 'en');

    expect(out).toEqual(['Sorry to keep you waiting.']);
    expect(engine.requests).toHaveLength(2);
    expect(sourceOf(engine, 1)).toEqual({ b0: '待たせたわね…' });
  });

  it('names the real cause in the page summary instead of calling everything an echo', async () => {
    // The transliteration check resets the value to the source text, so a value comparison reported
    // it as "the model echoed" - which points the reader at the wrong behaviour. Measured need: a
    // real page logged romaji failures as echoes.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const engine = new ScriptedEngine([
      '{"b0":"tsu datsu wa ne…"}',
      '{"b0":"mataseta wa ne…"}',
    ]);

    await engine.translate(['待たせたわね…'], 'ja', 'en');

    const messages = warn.mock.calls.map((call) => String(call[0]));
    expect(messages.some((text) => text.includes('transliterated 1/1 slots'))).toBe(true);
    expect(messages.some((text) => text.includes('Model echoed'))).toBe(false);
  });

  it('does not spend a retry on a slot that holds no source-language text', async () => {
    // Latin junk from OCR is not translatable: re-asking invites the model to invent a meaning.
    const engine = new ScriptedEngine(['{"b1":"Hi."}']);

    const out = await engine.translate(['P-/M M.', 'こんにちは'], 'ja', 'en');

    expect(out).toEqual(['P-/M M.', 'Hi.']);
    expect(engine.requests).toHaveLength(1);
  });

  it('keeps the first pass when the recovery request throws', async () => {
    const engine = new ScriptedEngine([], 2, (call) => {
      if (call === 1) return '{"b0":"I like cats.","b1":"犬が好き"}';
      throw new Error('malformed recovery');
    });

    const out = await engine.translate(['猫が好き', '犬が好き'], 'ja', 'en');

    expect(out).toEqual(['I like cats.', '犬が好き']);
    expect(engine.requests).toHaveLength(2);
  });

  it.each(['{}', '{"b0":"wrong","b1":"extra"}'])(
    'does not assign a recovery answer with mismatched keys (%s) positionally',
    async (recoveryAnswer) => {
      const engine = new ScriptedEngine(['{"b0":"I like cats."}', recoveryAnswer], 2);

      const out = await engine.translate(['猫が好き', '犬が好き'], 'ja', 'en');

      expect(out).toEqual(['I like cats.', '犬が好き']);
      expect(engine.requests).toHaveLength(2);
    }
  );

  it('passes the recovery hint to requestLlm on the retry', async () => {
    const engine = new ScriptedEngine(['{"b0":"I like cats."}', '{"b0":"I like dogs."}'], 2);

    await engine.translate(['猫が好き', '犬が好き'], 'ja', 'en');

    expect(engine.requests[0].hints?.recovery).toBeUndefined();
    expect(engine.requests[1].hints?.recovery).toBe(true);
    expect(engine.requests[1].hints?.recoveryAttempt).toBe(1);
  });

  it('recovers a blank answer through the recovery path', async () => {
    const engine = new ScriptedEngine(['{"b0":"I like cats.","b1":"   "}', '{"b0":"I like dogs."}'], 2);

    const out = await engine.translate(['猫が好き', '犬が好き'], 'ja', 'en');

    expect(out).toEqual(['I like cats.', 'I like dogs.']);
    expect(engine.requests).toHaveLength(2);
    expect(sourceOf(engine, 1)).toEqual({ b0: '犬が好き' });
  });

  it('recovers a JSON skeleton value through the recovery path', async () => {
    const engine = new ScriptedEngine(['{"b0":"I like cats.","b1":"{}"}', '{"b0":"I like dogs."}'], 2);

    const out = await engine.translate(['猫が好き', '犬が好き'], 'ja', 'en');

    expect(out).toEqual(['I like cats.', 'I like dogs.']);
    expect(engine.requests).toHaveLength(2);
    expect(sourceOf(engine, 1)).toEqual({ b0: '犬が好き' });
  });

  it('discards a runaway repetition answer and recovers the page', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const looped = '{"b0":"' + 'squeaky'.repeat(10) + '"}';
    const engine = new ScriptedEngine([looped, '{"b0":"I like cats.","b1":"I like dogs."}'], 2);

    const out = await engine.translate(['猫が好き', '犬が好き'], 'ja', 'en');

    expect(out).toEqual(['I like cats.', 'I like dogs.']);
    expect(engine.requests).toHaveLength(2);
    expect(warn.mock.calls.map((call) => String(call[0])).some((text) => text.includes('Model looped'))).toBe(true);
  });
});
