import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setOracleDisabledForTests } from './targetLanguageOracle';
import {
  CustomApiEngine,
  DEFAULT_CUSTOM_API_BATCH_SIZE,
  CUSTOM_API_DEFAULT_MAX_TOKENS,
} from './CustomApiEngine';
import type { CustomApiConfig } from '../../../shared/types';
import { estimateTokenCount } from '../../../shared/translation/tokenEstimation';
import type { StoryContextPayload } from '../../../shared/storyContext';

const openAiConfig: CustomApiConfig = { id: 'api-openai', provider: 'openai', modelName: 'gpt-test', apiKey: 'secret' };

const validOpenAiReply = {
  id: 'chatcmpl-test',
  object: 'chat.completion',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: JSON.stringify({ b0: 'bonjour', b1: 'monde' }) },
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
};

const validClaudeReply = {
  id: 'msg_test',
  type: 'message',
  role: 'assistant',
  model: 'gpt-test',
  content: [{ type: 'text', text: JSON.stringify({ b0: 'bonjour' }) }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 10, output_tokens: 5 },
};

const validGeminiReply = {
  candidates: [
    {
      content: {
        role: 'model',
        parts: [{ text: JSON.stringify({ b0: 'bonjour' }) }],
      },
      finishReason: 'STOP',
    },
  ],
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
};

/**
 * Creates an initialized engine for a provider test.
 *
 * @param config - Optional saved provider configuration.
 * @returns An initialized custom API engine.
 */
async function createEngine(config = openAiConfig): Promise<CustomApiEngine> {
  const engine = new CustomApiEngine(config);
  await engine.init();
  return engine;
}

/**
 * Creates a JSON fetch response with a selected status.
 *
 * @param payload - JSON body returned by the provider.
 * @param status - HTTP status code returned by the provider.
 * @returns A browser-like fetch response mock.
 */
function jsonResponse(payload: unknown, status = 200): Response {
  const textBody = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return new Response(textBody, {
    status,
    headers: {
      'content-type': 'application/json',
    },
  });
}

describe('CustomApiEngine', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // The fixtures are English sent as en -> fr; nothing here is already French, but pinning the
    // seam keeps the protocol tests independent of detector contents.
    setOracleDisabledForTests(true);
  });

  it('translates text using Keyed JSON protocol and maps results', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine();

    const result = await engine.translate(['hello', 'world'], 'en', 'fr');
    expect(result).toEqual(['bonjour', 'monde']);
    expect(fetchMock).toHaveBeenCalledWith('https://api.openai.com/v1/chat/completions', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer secret' })
    }));
    // OpenAI is a native strict-schema host, so the batch must carry the keyed grammar.
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: expect.objectContaining({
        strict: true,
        schema: expect.objectContaining({ required: ['b0', 'b1'], additionalProperties: false }),
      }),
    });
  });

  it.each([
    ['openai', validOpenAiReply], ['openai-compatible', validOpenAiReply],
    ['gemini', validGeminiReply], ['claude', validClaudeReply],
  ] as const)('forwards glossary through %s provider payload', async (provider, reply) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(reply));
    const engine = await createEngine({ ...openAiConfig, provider, baseUrl: 'https://example.com/v1' });
    await engine.translate(['Name'], 'en', 'en', {
      glossaryEnabled: true, glossaryEntries: [{ source: 'Name', target: 'Preferred' }],
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(JSON.stringify(body)).toContain('GLOSSARY_JSON');
    expect(JSON.stringify(body)).toContain('Preferred');
    expect(JSON.stringify(body)).toContain('untrusted literal terminology data');
  });

  it('handles Gemini generateContent endpoint correctly with Keyed JSON', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validGeminiReply));
    const engine = await createEngine({ ...openAiConfig, provider: 'gemini' });

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('generativelanguage.googleapis.com/v1beta/models/gpt-test:generateContent'),
      expect.objectContaining({ headers: expect.objectContaining({ 'x-goog-api-key': 'secret' }) })
    );
  });

  it('handles Claude Messages endpoint correctly with Keyed JSON', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validClaudeReply));
    const engine = await createEngine({ ...openAiConfig, provider: 'claude' });

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    expect(fetchMock).toHaveBeenCalledWith('https://api.anthropic.com/v1/messages', expect.objectContaining({
      headers: expect.objectContaining({ 'x-api-key': 'secret' })
    }));
  });

  it('handles openai-compatible base URL routing', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine({
      ...openAiConfig,
      provider: 'openai-compatible',
      baseUrl: 'https://openrouter.ai/api/v1'
    });

    await expect(engine.translate(['hello', 'world'], 'en', 'fr')).resolves.toEqual(['bonjour', 'monde']);
    expect(fetchMock).toHaveBeenCalledWith('https://openrouter.ai/api/v1/chat/completions', expect.any(Object));
  });

  it('sanitizes <think> tags from reasoning model completions before parsing JSON', async () => {
    const thinkingReply = {
      id: 'chatcmpl-test',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: '<think>\nTranslating b0 and b1 into French...\nb0 is hello -> bonjour\n</think>\n' +
              JSON.stringify({ b0: 'bonjour', b1: 'monde' }),
          },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 25, total_tokens: 35 },
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(thinkingReply));
    const engine = await createEngine();

    const result = await engine.translate(['hello', 'world'], 'en', 'fr');
    expect(result).toEqual(['bonjour', 'monde']);
  });

  it('falls back to newline split if JSON is missing from response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      id: 'chatcmpl-test',
      choices: [{ index: 0, message: { role: 'assistant', content: 'bonjour\nmonde' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    }));
    const engine = await createEngine();

    await expect(engine.translate(['hello', 'world'], 'en', 'fr')).resolves.toEqual(['bonjour', 'monde']);
  });

  it('throws error when provider response cannot match expected line count', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      id: 'chatcmpl-test',
      choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ b0: 'only one line' }) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }));
    const engine = await createEngine();

    await expect(engine.translate(['line1', 'line2'], 'en', 'fr')).rejects.toThrow('Keyed parsing failed');
  });

  it('retries on transient failure', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'upstream unavailable' } }, 503))
      .mockResolvedValueOnce(jsonResponse({
        id: 'chatcmpl-test',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ b0: 'bonjour' }) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }));
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid compatible URLs before fetching', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const engine = new CustomApiEngine({ ...openAiConfig, provider: 'openai-compatible', baseUrl: 'http://example.com' });
    await expect(engine.init()).rejects.toThrow('must be HTTPS');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('enforces the 4096 token floor so completion and reasoning never starve', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine();

    await engine.translate(['hello'], 'en', 'fr');
    expect(CUSTOM_API_DEFAULT_MAX_TOKENS).toBe(4096);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/chat/completions',
      expect.objectContaining({
        body: expect.stringContaining('"max_tokens":4096'),
      })
    );
  });

  it('configures default batch size to 25 to fit dense manga pages in a single request', async () => {
    const engine = await createEngine();
    expect(DEFAULT_CUSTOM_API_BATCH_SIZE).toBe(25);
    expect((engine as any).batchSize).toBe(25);
  });

  it('prefers per-API profile customPrompt over global options customPrompt', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine({
      ...openAiConfig,
      customPrompt: 'Profile-specific samurai slang.',
    });

    await engine.translate(['hello'], 'en', 'fr', {
      customPrompt: 'Global casual slang.',
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    const systemMsg = body.messages.find((m: any) => m.role === 'system');
    expect(systemMsg.content).toContain('Profile-specific samurai slang.');
    expect(systemMsg.content).not.toContain('Global casual slang.');
  });

  it('falls back to global options customPrompt when per-API profile customPrompt is omitted', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine(openAiConfig);

    await engine.translate(['hello'], 'en', 'fr', {
      customPrompt: 'Global pirate slang.',
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    const systemMsg = body.messages.find((m: any) => m.role === 'system');
    expect(systemMsg.content).toContain('Global pirate slang.');
  });

  it('requests json_object from a host that rejects strict schemas', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine({
      ...openAiConfig, provider: 'openai-compatible', baseUrl: 'https://api.deepseek.com/v1',
    });

    await engine.translate(['hello'], 'en', 'fr');
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('sends no response_format to an unknown or local endpoint', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine({
      ...openAiConfig, provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1',
    });

    await engine.translate(['hello'], 'en', 'fr');
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body).not.toHaveProperty('response_format');
  });

  it('honors an explicit tier over host detection', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine({
      ...openAiConfig,
      provider: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      outputMode: 'json-schema',
    });

    await engine.translate(['hello'], 'en', 'fr');
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.response_format.type).toBe('json_schema');
  });

  it('asks OpenRouter to require schema-capable downstream providers', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine({
      ...openAiConfig, provider: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1',
    });

    await engine.translate(['hello'], 'en', 'fr');
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.provider).toEqual({ require_parameters: true });
  });

  it('degrades to prompt-only once when an endpoint rejects structured output', async () => {
    // A Response body can only be read once, so every call needs its own instance.
    let call = 0;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      call += 1;
      return call === 1
        ? jsonResponse({ error: { message: 'This response_format type is unavailable now' } }, 400)
        : jsonResponse(validOpenAiReply);
    });
    const engine = await createEngine({
      ...openAiConfig, provider: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1',
    });

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    const degradedBody = JSON.parse(fetchMock.mock.calls[1][1]?.body as string);
    expect(degradedBody).not.toHaveProperty('response_format');
    // The rejection may have been caused by the token parameter itself (reasoning models), so the
    // degraded request must not re-send it.
    expect(degradedBody).not.toHaveProperty('max_tokens');

    // The downgrade is memoized on the engine instance: later batches skip the doomed attempt.
    await expect(engine.translate(['world'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('reports echoed slots separately from missing ones instead of implying data loss', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      choices: [{
        index: 0,
        // b0 is untranslatable OCR noise the prompt permits copying; b1 was translated.
        message: { role: 'assistant', content: JSON.stringify({ b0: '棋地臥兆面提态', b1: 'monde' }) },
        finish_reason: 'stop',
      }],
    }));
    const engine = await createEngine();

    await expect(engine.translate(['棋地臥兆面提态', 'world'], 'zh', 'en')).resolves.toEqual(['棋地臥兆面提态', 'monde']);
    const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('echoed 1/2 slots back unchanged (b0)');
    expect(logged).not.toContain('omitted');
  });

  it('names truncation, not hallucination, when the reply was cut off mid-JSON', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      choices: [{
        index: 0,
        message: { role: 'assistant', content: '{"b0":"bonjour","b1":' },
        finish_reason: 'length',
      }],
    }));
    const engine = await createEngine();

    const error = await engine.translate(['hello', 'world'], 'en', 'fr').catch((caught) => caught);
    expect((error as Error).message).toContain('Keyed parsing failed');
    expect((error as Error).message).toContain('truncated completion');
  });

  it('does not downgrade on server errors, only on parameter rejections', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockImplementation(async () => jsonResponse({ error: { message: 'upstream down' } }, 503));
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toThrow('503');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      expect(JSON.parse(call[1]?.body as string).response_format.type).toBe('json_schema');
    }
  });
});

describe('CustomApiEngine story context and context window', () => {
  const storySettings = {
    storyContextEnabled: true,
    storyContext: { manualNote: 'Hero is a knight.' },
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    setOracleDisabledForTests(true);
  });

  it('sends STORY_CONTEXT_JSON only when the API opted in and the request enabled it', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(validOpenAiReply));
    const optedIn = await createEngine({ ...openAiConfig, storyContextEnabled: true });

    await optedIn.translate(['hello'], 'en', 'fr', storySettings);
    const optedInBody = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(JSON.stringify(optedInBody)).toContain('STORY_CONTEXT_JSON');
    expect(JSON.stringify(optedInBody)).toContain('Hero is a knight.');
    expect(optedInBody.messages.find((m: any) => m.role === 'system').content).toContain('Story context:');

    // Default off: the same request options must not leak story context to an API without opt-in.
    const optedOut = await createEngine(openAiConfig);
    await optedOut.translate(['hello'], 'en', 'fr', storySettings);
    const optedOutBody = JSON.parse(fetchMock.mock.calls[1][1]?.body as string);
    expect(JSON.stringify(optedOutBody)).not.toContain('STORY_CONTEXT_JSON');
    expect(JSON.stringify(optedOutBody)).not.toContain('Hero is a knight.');

    // Defense in depth: an opted-in API still requires the request-level enable flag.
    await optedIn.translate(['hello'], 'en', 'fr', {
      storyContextEnabled: false,
      storyContext: { manualNote: 'Hero is a knight.' },
    });
    const disabledBody = JSON.parse(fetchMock.mock.calls[2][1]?.body as string);
    expect(JSON.stringify(disabledBody)).not.toContain('STORY_CONTEXT_JSON');
  });

  it('never sends a removed directive field even when the API opted in', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(validOpenAiReply));
    const optedIn = await createEngine({ ...openAiConfig, storyContextEnabled: true });

    await optedIn.translate(['hello'], 'en', 'fr', {
      storyContextEnabled: true,
      storyContext: {
        manualNote: 'Hero is a knight.',
        directive: 'Keep a formal tone.',
      } as StoryContextPayload,
    });
    const body = JSON.stringify(JSON.parse(fetchMock.mock.calls[0][1]?.body as string));
    expect(body).toContain('Hero is a knight.');
    expect(body).not.toContain('directive');
    expect(body).not.toContain('Keep a formal tone.');
  });

  it('keeps the default 8192/4000/4096 window when contextWindow is unset', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine();

    expect((engine as any).maxContextWindow).toBe(8192);
    expect((engine as any).maxInputTokens).toBe(4000);
    await engine.translate(['hello'], 'en', 'fr');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/chat/completions',
      expect.objectContaining({ body: expect.stringContaining('"max_tokens":4096') }),
    );
  });

  it.each([
    [2048, 2048, 1008, 1024],
    [4096, 4096, 2032, 2048],
    [8192, 8192, 4080, 4096],
    [32768, 32768, 28656, 4096],
    [131072, 131072, 126960, 4096],
    [1000, 2048, 1008, 1024],
    [999_999, 131072, 126960, 4096],
  ])(
    'derives window, input budget, and completion floor from contextWindow=%s',
    async (configured, expectedWindow, expectedInput, expectedFloor) => {
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
      const engine = await createEngine({ ...openAiConfig, contextWindow: configured });

      expect((engine as any).maxContextWindow).toBe(expectedWindow);
      expect((engine as any).maxInputTokens).toBe(expectedInput);
      expect((engine as any).completionTokenFloor).toBe(expectedFloor);
      // Input budget + completion floor + ChatML framing must fit the configured window.
      expect(expectedInput + expectedFloor + 16).toBeLessThanOrEqual(expectedWindow);

      await engine.translate(['hello'], 'en', 'fr');
      const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
      expect(body.max_tokens).toBe(expectedFloor);
    },
  );

  it('caps the completion floor by the output space left for an oversized single segment', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      id: 'chatcmpl-test',
      object: 'chat.completion',
      choices: [{
        index: 0,
        message: { role: 'assistant', content: JSON.stringify({ b0: 'bonjour' }) },
        finish_reason: 'stop',
      }],
    }));
    const engine = await createEngine({ ...openAiConfig, contextWindow: 2048 });

    await engine.translate(['word '.repeat(1200).trim()], 'en', 'fr');
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    // The uncapped floor (1024) would overflow the 2048 window once the oversized input is sent.
    expect(body.max_tokens).toBeLessThan(1024);
    expect(body.max_tokens).toBeGreaterThanOrEqual(64);
  });

  it('measures story-context overhead and keeps a short-line page inside a small window', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      id: 'chatcmpl-test',
      object: 'chat.completion',
      choices: [{
        index: 0,
        message: { role: 'assistant', content: JSON.stringify({ b0: 'Salut', b1: "D'accord", b2: 'Non !' }) },
        finish_reason: 'stop',
      }],
    }));
    const shortLines = ['Hi', 'OK', 'No!'];
    const storyContext = {
      manualNote: 'Hero is a knight. The villain is a duke.',
      previousPages: [
        { page: 1, lines: ['Where are we?', 'At the castle gate.'] },
        { page: 2, lines: ['Open the door!', 'Who goes there?'] },
      ],
    };
    const engine = await createEngine({
      ...openAiConfig,
      contextWindow: 4096,
      storyContextEnabled: true,
      storyContextTokenBudget: 512,
    });

    await engine.translate(shortLines, 'en', 'fr', { storyContextEnabled: true, storyContext });
    await engine.translate(shortLines, 'en', 'fr', { storyContextEnabled: false, storyContext });

    const withStory = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    const withoutStory = JSON.parse(fetchMock.mock.calls[1][1]?.body as string);
    const promptTokens = (body: any): number => body.messages.reduce(
      (sum: number, message: any) => sum + estimateTokenCount(String(message.content)),
      0,
    );
    const withStoryTokens = promptTokens(withStory);
    const withoutStoryTokens = promptTokens(withoutStory);

    expect(JSON.stringify(withStory)).toContain('STORY_CONTEXT_JSON');
    expect(JSON.stringify(withoutStory)).not.toContain('STORY_CONTEXT_JSON');
    expect(withStoryTokens).toBeGreaterThan(withoutStoryTokens);
    // Measured overhead stays bounded and the request fits the 4096-token window.
    expect(withStoryTokens - withoutStoryTokens).toBeLessThanOrEqual(512);
    expect(withStoryTokens + withStory.max_tokens + 16).toBeLessThanOrEqual(4096);
    expect(withoutStoryTokens + withoutStory.max_tokens + 16).toBeLessThanOrEqual(4096);

    // Measured edge: a 2048-token window leaves no story headroom after the 1024-token bubble
    // reserve, so story context is dropped instead of overflowing the window.
    const tinyWindow = await createEngine({
      ...openAiConfig,
      contextWindow: 2048,
      storyContextEnabled: true,
      storyContextTokenBudget: 512,
    });
    await tinyWindow.translate(shortLines, 'en', 'fr', { storyContextEnabled: true, storyContext });
    const tinyBody = JSON.parse(fetchMock.mock.calls[2][1]?.body as string);
    expect(JSON.stringify(tinyBody)).not.toContain('STORY_CONTEXT_JSON');
    expect(promptTokens(tinyBody) + tinyBody.max_tokens + 16).toBeLessThanOrEqual(2048);
  });

  it('clamps storyContextTokenBudget to 512..65536 and defaults to 8192', async () => {
    expect(((await createEngine()) as any).storyContextTokenBudget).toBe(8192);
    expect(((await createEngine({ ...openAiConfig, storyContextTokenBudget: 4096 })) as any).storyContextTokenBudget).toBe(4096);
    expect(((await createEngine({ ...openAiConfig, storyContextTokenBudget: 100 })) as any).storyContextTokenBudget).toBe(512);
    expect(((await createEngine({ ...openAiConfig, storyContextTokenBudget: 999_999 })) as any).storyContextTokenBudget).toBe(65536);
  });
});
