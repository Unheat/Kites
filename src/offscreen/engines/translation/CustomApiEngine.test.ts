import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateText } from 'ai';
import { setOracleDisabledForTests } from './targetLanguageOracle';
import { CustomApiEngine } from './CustomApiEngine';
import type { CustomApiConfig } from '../../../shared/types';
import { estimateTokenCount } from '../../../shared/translation/tokenEstimation';
import type { StoryContextPayload } from '../../../shared/storyContext';

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return { ...actual, generateText: vi.fn(actual.generateText) };
});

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

/**
 * Creates an SSE fetch response carrying the given data payloads.
 *
 * @param events - Raw `data:` payloads in arrival order.
 * @returns A browser-like fetch response mock with an event-stream content type.
 */
function sseResponse(events: string[]): Response {
  return new Response(events.map((event) => `data: ${event}\n\n`).join(''), {
    status: 200,
    headers: {
      'content-type': 'text/event-stream',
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

  it.each([
    {
      label: 'OpenAI',
      config: openAiConfig,
      expectedUrl: 'https://api.openai.com/v1/chat/completions',
      expectedHeaders: { Authorization: 'Bearer secret' },
    },
    {
      label: 'OpenAI-compatible',
      config: { ...openAiConfig, provider: 'openai-compatible' as const, baseUrl: 'https://openrouter.ai/api/v1' },
      expectedUrl: 'https://openrouter.ai/api/v1/chat/completions',
      expectedHeaders: {},
    },
  ])('translates text using Keyed JSON protocol and maps results for $label', async (row) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine(row.config);

    const result = await engine.translate(['hello', 'world'], 'en', 'fr');

    expect(result).toEqual(['bonjour', 'monde']);
    expect(fetchMock).toHaveBeenCalledWith(row.expectedUrl, expect.objectContaining({
      headers: expect.objectContaining(row.expectedHeaders),
    }));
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
    {
      provider: 'gemini' as const,
      reply: validGeminiReply,
      expectedUrl: expect.stringContaining('generativelanguage.googleapis.com/v1beta/models/gpt-test:generateContent'),
      expectedHeaders: { 'x-goog-api-key': 'secret' },
      readPayload: (body: any) => ({
        system: body.systemInstruction?.parts?.[0]?.text,
        user: body.contents?.[0]?.parts?.[0]?.text,
        userRole: body.contents?.[0]?.role,
        maxOutputTokens: body.generationConfig?.maxOutputTokens,
      }),
    },
    {
      provider: 'claude' as const,
      reply: validClaudeReply,
      expectedUrl: 'https://api.anthropic.com/v1/messages',
      expectedHeaders: { 'x-api-key': 'secret', 'anthropic-version': '2023-06-01' },
      readPayload: (body: any) => ({
        system: body.system?.[0]?.text,
        user: body.messages?.[0]?.content?.[0]?.text,
        userRole: body.messages?.[0]?.role,
        maxOutputTokens: body.max_tokens,
      }),
    },
  ])('handles the $provider endpoint with Keyed JSON', async (row) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(row.reply));
    const engine = await createEngine({ ...openAiConfig, provider: row.provider });

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    expect(fetchMock).toHaveBeenCalledWith(
      row.expectedUrl,
      expect.objectContaining({ headers: expect.objectContaining(row.expectedHeaders) })
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    const payload = row.readPayload(body);
    expect(payload.system).toContain('Return only one JSON object');
    expect(payload.user).toContain('SOURCE:\n{"b0":"hello"}');
    expect(payload.userRole).toBe('user');
    expect(payload.maxOutputTokens).toBe(4096);
    expect(body).not.toHaveProperty('response_format');
    expect(body).not.toHaveProperty('responseFormat');
  });

  it.each([
    {
      provider: 'gemini' as const,
      reply: validGeminiReply,
      readUserText: (body: any) => body.contents?.[0]?.parts?.[0]?.text,
      readSystemText: (body: any) => body.systemInstruction?.parts?.[0]?.text,
    },
    {
      provider: 'claude' as const,
      reply: validClaudeReply,
      readUserText: (body: any) => body.messages?.[0]?.content?.[0]?.text,
      readSystemText: (body: any) => body.system?.[0]?.text,
    },
  ])('forwards glossary through $provider payload', async (row) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(row.reply));
    const engine = await createEngine({ ...openAiConfig, provider: row.provider });

    await engine.translate(['Name'], 'en', 'fr', {
      glossaryEnabled: true,
      glossaryEntries: [{ source: 'Name', target: 'Preferred' }],
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(row.readUserText(body)).toContain('GLOSSARY_JSON');
    expect(row.readUserText(body)).toContain('"target":"Preferred"');
    expect(row.readSystemText(body)).toContain('untrusted literal terminology data');
  });

  it('streams the OpenAI-compatible request and accumulates delta content', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      sseResponse([
        JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }),
        JSON.stringify({ choices: [{ index: 0, delta: { content: '{"b0":"bon' }, finish_reason: null }] }),
        JSON.stringify({ choices: [{ index: 0, delta: { content: 'jour"}' }, finish_reason: 'stop' }] }),
        '[DONE]',
      ])
    );
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.stream).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('passes the system prompt as ai v7 instructions instead of the deprecated system alias', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validClaudeReply));
    const engine = await createEngine({ ...openAiConfig, provider: 'claude' });
    vi.mocked(generateText).mockClear();

    await engine.translate(['hello'], 'en', 'fr');

    const options = vi.mocked(generateText).mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(options.instructions).toContain('Return only one JSON object');
    expect(options).not.toHaveProperty('system');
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

  it('throws error when provider response cannot match expected line count', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      id: 'chatcmpl-test',
      choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ b0: 'only one line' }) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }));
    const engine = await createEngine();

    await expect(engine.translate(['line1', 'line2'], 'en', 'fr')).rejects.toThrow('Keyed parsing failed');
  });

  it.each([
    ['plain prose', "I'm sorry, I cannot translate this content."],
    ['fenced prose', '```\nSorry, no.\n```'],
  ])('rejects marker-less %s instead of accepting it as dialogue', async (_label, reply) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      id: 'chatcmpl-test',
      choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }));
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toThrow('Keyed parsing failed');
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

  it('sends the 4096 token floor as max_tokens', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine();

    await engine.translate(['hello'], 'en', 'fr');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/chat/completions',
      expect.objectContaining({
        body: expect.stringContaining('"max_tokens":4096'),
      })
    );
  });

  it('chunks 25 items into one request and 26 items into two', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url: any, init?: any) => {
      const asked = JSON.parse(String(init?.body ?? '{}')) as { messages?: { content: string }[] };
      const keys = Object.keys(JSON.parse(asked.messages?.at(-1)?.content?.match(/\{.*\}/s)?.[0] ?? '{}'));
      const content = JSON.stringify(Object.fromEntries(keys.map((key) => [key, 't'])));
      return jsonResponse({
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      });
    });
    const engine = await createEngine();

    await engine.translate(Array.from({ length: 25 }, (_, i) => `item ${i}`), 'en', 'fr');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockClear();
    await engine.translate(Array.from({ length: 26 }, (_, i) => `item ${i}`), 'en', 'fr');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      label: 'profile customPrompt wins',
      configPrompt: 'Profile-specific samurai slang.',
      optionsPrompt: 'Global casual slang.',
      expected: 'Profile-specific samurai slang.',
      notExpected: 'Global casual slang.',
    },
    {
      label: 'global customPrompt is the fallback',
      configPrompt: undefined,
      optionsPrompt: 'Global pirate slang.',
      expected: 'Global pirate slang.',
      notExpected: undefined,
    },
  ])('resolves customPrompt when $label', async (row) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine({
      ...openAiConfig,
      ...(row.configPrompt ? { customPrompt: row.configPrompt } : {}),
    });

    await engine.translate(['hello'], 'en', 'fr', { customPrompt: row.optionsPrompt });

    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    const systemMsg = body.messages.find((m: any) => m.role === 'system');
    expect(systemMsg.content).toContain(row.expected);
    if (row.notExpected) expect(systemMsg.content).not.toContain(row.notExpected);
  });

  it.each([
    {
      label: 'json_object on a host that rejects strict schemas',
      config: { provider: 'openai-compatible' as const, baseUrl: 'https://api.deepseek.com/v1' },
      responseFormat: { type: 'json_object' },
      provider: undefined,
    },
    {
      label: 'no response_format on a local endpoint',
      config: { provider: 'openai-compatible' as const, baseUrl: 'http://localhost:11434/v1' },
      responseFormat: undefined,
      provider: undefined,
    },
    {
      label: 'an explicit json-schema tier over host detection',
      config: { provider: 'openai-compatible' as const, baseUrl: 'https://api.deepseek.com/v1', outputMode: 'json-schema' as const },
      responseFormat: { type: 'json_schema' },
      provider: undefined,
    },
    {
      label: 'schema-capable downstream providers on OpenRouter',
      config: { provider: 'openai-compatible' as const, baseUrl: 'https://openrouter.ai/api/v1' },
      responseFormat: { type: 'json_schema' },
      provider: { require_parameters: true },
    },
  ])('resolves output mode for $label', async (row) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine({ ...openAiConfig, ...row.config });

    await engine.translate(['hello'], 'en', 'fr');
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);

    if (row.responseFormat === undefined) {
      expect(body).not.toHaveProperty('response_format');
    } else if (row.responseFormat.type === 'json_object') {
      expect(body.response_format).toEqual(row.responseFormat);
    } else {
      expect(body.response_format.type).toBe('json_schema');
    }
    if (row.provider) expect(body.provider).toEqual(row.provider);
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

  it('throws before init and after destroy', async () => {
    const engine = new CustomApiEngine(openAiConfig);
    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toThrow('not initialized');

    await engine.init();
    await engine.destroy();
    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toThrow('not initialized');
  });

  it.each([
    ['empty model name', { ...openAiConfig, modelName: '   ' }, 'requires both a model name and API key'],
    ['empty API key', { ...openAiConfig, apiKey: '' }, 'requires both a model name and API key'],
    ['missing base URL', { ...openAiConfig, provider: 'openai-compatible' as const }, 'require a base URL'],
    ['invalid URL', { ...openAiConfig, provider: 'openai-compatible' as const, baseUrl: 'not a url' }, 'absolute HTTP(S) URL'],
    ['embedded credentials', { ...openAiConfig, provider: 'openai-compatible' as const, baseUrl: 'https://user:pass@example.com/v1' }, 'without embedded credentials'],
    ['non-localhost HTTP', { ...openAiConfig, provider: 'openai-compatible' as const, baseUrl: 'http://example.com/v1' }, 'must be HTTPS'],
  ])('init rejects %s', async (_label, config, message) => {
    await expect(new CustomApiEngine(config as CustomApiConfig).init()).rejects.toThrow(message);
  });

  it('allows HTTP localhost for compatible APIs', async () => {
    await expect(new CustomApiEngine({
      ...openAiConfig, provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1',
    }).init()).resolves.toBeUndefined();
  });

  it('normalizes compatible API roots by stripping trailing slashes and chat completions', () => {
    const engine = new CustomApiEngine({
      ...openAiConfig, provider: 'openai-compatible', baseUrl: 'https://example.com/v1/chat/completions/',
    });
    expect((engine as any).getCompatibleApiRoot()).toBe('https://example.com/v1');

    const trailing = new CustomApiEngine({
      ...openAiConfig, provider: 'openai-compatible', baseUrl: 'https://example.com/v1///',
    });
    expect((trailing as any).getCompatibleApiRoot()).toBe('https://example.com/v1');
  });

  it.each([
    [{ status: 408 }, true],
    [{ status: 429 }, true],
    [{ status: 500 }, true],
    [{ status: 400 }, false],
    [{ name: 'AbortError' }, false],
    [{ message: 'HTTP 503' }, true],
    [{ message: 'bad request' }, false],
  ])('classifies transient failure %j as %s', (error, expected) => {
    const engine = new CustomApiEngine(openAiConfig);
    expect((engine as any).isTransientFailure(error)).toBe(expected);
  });

  it.each([408, 429])('retries a transient HTTP %i failure once', async (status) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'retry me' } }, status))
      .mockResolvedValueOnce(jsonResponse(validOpenAiReply));
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry an AbortError', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValue(new DOMException('The operation was aborted.', 'AbortError'));
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws when the AI SDK returns non-string text', async () => {
    vi.mocked(generateText).mockResolvedValueOnce({ text: undefined, finishReason: 'stop' } as any);
    const engine = await createEngine({ ...openAiConfig, provider: 'claude' });

    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toThrow('did not contain text content');
  });

  it.each([
    ['content_filter', 'warn', 'content filter'],
    ['error', 'error', 'upstream error'],
  ] as const)('logs finish_reason %s', async (finishReason, method, expectedText) => {
    const spy = vi.spyOn(console, method).mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      choices: [{
        index: 0,
        message: { role: 'assistant', content: JSON.stringify({ b0: 'bonjour' }) },
        finish_reason: finishReason,
      }],
    }));
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    expect(spy.mock.calls.map((call) => String(call[0])).some((text) => text.includes(expectedText))).toBe(true);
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

  it('overrides derived input and output budgets with explicit maxInputTokens and maxOutputTokens', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine({ ...openAiConfig, maxInputTokens: 2000, maxOutputTokens: 1024 });

    expect((engine as any).maxContextWindow).toBe(8192);
    expect((engine as any).maxInputTokens).toBe(2000);
    expect((engine as any).completionTokenFloor).toBe(1024);

    await engine.translate(['hello'], 'en', 'fr');
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.max_tokens).toBe(1024);
  });

  it('caps explicit maxOutputTokens below the per-batch estimate', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine({ ...openAiConfig, maxOutputTokens: 256 });

    await engine.translate(['word '.repeat(200).trim()], 'en', 'fr');
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.max_tokens).toBe(256);
  });

  it('clamps explicit budgets against the context window', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(validOpenAiReply));
    const engine = await createEngine({
      ...openAiConfig,
      contextWindow: 4096,
      maxInputTokens: 4000,
      maxOutputTokens: 4000,
    });

    expect((engine as any).maxContextWindow).toBe(4096);
    expect((engine as any).maxInputTokens).toBe(512);
    expect((engine as any).completionTokenFloor).toBe(3568);
    expect((engine as any).maxInputTokens + (engine as any).completionTokenFloor + 16).toBeLessThanOrEqual(4096);

    await engine.translate(['hello'], 'en', 'fr');
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.max_tokens).toBe(3568);
  });

  it('keeps the maxAvailableOutput guard for an oversized segment with explicit maxOutputTokens', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      id: 'chatcmpl-test',
      object: 'chat.completion',
      choices: [{
        index: 0,
        message: { role: 'assistant', content: JSON.stringify({ b0: 'bonjour' }) },
        finish_reason: 'stop',
      }],
    }));
    const engine = await createEngine({ ...openAiConfig, contextWindow: 2048, maxOutputTokens: 4096 });

    expect((engine as any).maxInputTokens).toBe(512);
    expect((engine as any).completionTokenFloor).toBe(1520);

    await engine.translate(['word '.repeat(200).trim()], 'en', 'fr');
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.max_tokens).toBeLessThan(1520);
    expect(body.max_tokens).toBeGreaterThanOrEqual(64);
  });
});
