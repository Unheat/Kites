import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateText, streamText } from 'ai';
import { setOracleDisabledForTests } from './targetLanguageOracle';
import {
  CustomApiEngine,
  CustomApiTimeoutError,
  CUSTOM_API_CEILING_MS,
  CUSTOM_API_FALLBACK_TIMEOUT_MS,
  CUSTOM_API_FIRST_TOKEN_MS,
  CUSTOM_API_IDLE_MS,
} from './CustomApiEngine';
import { StreamingUnsupportedError } from './structuredOutputClient';
import type { CustomApiConfig } from '../../../shared/types';
import { estimateTokenCount } from '../../../shared/translation/tokenEstimation';
import type { StoryContextPayload } from '../../../shared/storyContext';

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    generateText: vi.fn(actual.generateText),
    streamText: vi.fn(actual.streamText),
  };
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

/**
 * Converts a non-streaming chat-completion fixture into the SSE stream the transport now reads.
 *
 * @param payload - Completion fixture carrying `choices[0].message.content` and finish reason.
 * @returns An event-stream response with the content split across two deltas.
 */
function sseFromCompletion(payload: any): Response {
  const choice = payload?.choices?.[0];
  const content = typeof choice?.message?.content === 'string' ? choice.message.content : '';
  const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : 'stop';
  const events: string[] = [];
  if (content) {
    const midpoint = Math.max(1, Math.floor(content.length / 2));
    events.push(JSON.stringify({ choices: [{ index: 0, delta: { content: content.slice(0, midpoint) }, finish_reason: null }] }));
    events.push(JSON.stringify({ choices: [{ index: 0, delta: { content: content.slice(midpoint) }, finish_reason: finishReason }] }));
  } else {
    events.push(JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }] }));
  }
  events.push('[DONE]');
  return sseResponse(events);
}

/**
 * Builds the Anthropic Messages SSE stream for one text answer.
 *
 * @param text - Assistant text to stream as one text block.
 * @param stopReason - Anthropic stop reason reported in `message_delta`.
 * @returns An event-stream response the Anthropic provider parser accepts.
 */
function claudeSseResponse(text: string, stopReason = 'end_turn'): Response {
  const midpoint = Math.max(1, Math.floor(text.length / 2));
  const events: Array<[string, unknown]> = [
    ['message_start', {
      type: 'message_start',
      message: {
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        model: 'gpt-test',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(0, midpoint) } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(midpoint) } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: 5 },
    }],
    ['message_stop', { type: 'message_stop' }],
  ];
  const body = events
    .map(([event, payload]) => `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
    .join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/**
 * Builds the Gemini streamGenerateContent SSE stream for one text answer.
 *
 * @param text - Model text to stream as candidate parts.
 * @returns An event-stream response the Google provider parser accepts.
 */
function geminiSseResponse(text: string): Response {
  const midpoint = Math.max(1, Math.floor(text.length / 2));
  const events = [
    { candidates: [{ content: { role: 'model', parts: [{ text: text.slice(0, midpoint) }] } }] },
    {
      candidates: [{
        content: { role: 'model', parts: [{ text: text.slice(midpoint) }] },
        finishReason: 'STOP',
      }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
    },
  ];
  return sseResponse(events.map((event) => JSON.stringify(event)));
}

/**
 * Creates an async iterable that fails before yielding any text.
 *
 * @param error - Error rejected by the first `next()` call.
 * @returns An async iterable usable as a mocked `streamText` result's `textStream`.
 */
function failingStream(error: unknown): AsyncIterable<string> {
  return {
    [Symbol.asyncIterator]() {
      return {
        next: () => Promise.reject(error),
      };
    },
  };
}

/**
 * Answers an AI SDK provider request with its streaming wire format.
 *
 * @param provider - Provider whose SSE dialect to emit.
 * @param text - Assistant text to stream.
 * @returns An event-stream response.
 */
function providerSseResponse(provider: 'claude' | 'gemini', text: string): Response {
  return provider === 'claude' ? claudeSseResponse(text) : geminiSseResponse(text);
}

/**
 * Creates an SSE response that emits initial events and then stalls until the request is aborted.
 *
 * @param signal - Abort signal whose abort errors the stream, as a real fetch body would.
 * @param initialEvents - Raw `data:` payloads emitted before the stall.
 * @returns An event-stream response that never completes on its own.
 */
function stalledSseResponse(signal: AbortSignal | undefined, initialEvents: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of initialEvents) controller.enqueue(encoder.encode(`data: ${event}\n\n`));
      signal?.addEventListener('abort', () => {
        controller.error(new DOMException('The operation was aborted.', 'AbortError'));
      });
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/**
 * Creates an SSE response that emits events on a timer schedule, then closes.
 *
 * @param signal - Abort signal whose abort errors the stream, as a real fetch body would.
 * @param events - Raw `data:` payloads with their arrival offsets in milliseconds.
 * @returns An event-stream response that closes shortly after the last event.
 */
function scheduledSseResponse(
  signal: AbortSignal | undefined,
  events: Array<{ atMs: number; data: string }>
): Response {
  const encoder = new TextEncoder();
  const timers: ReturnType<typeof setTimeout>[] = [];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        timers.push(
          setTimeout(() => controller.enqueue(encoder.encode(`data: ${event.data}\n\n`)), event.atMs)
        );
      }
      timers.push(
        setTimeout(() => controller.close(), Math.max(...events.map((event) => event.atMs)) + 10)
      );
      signal?.addEventListener('abort', () => {
        for (const timer of timers) clearTimeout(timer);
        controller.error(new DOMException('The operation was aborted.', 'AbortError'));
      });
    },
    cancel() {
      for (const timer of timers) clearTimeout(timer);
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/**
 * Creates an SSE response that keeps trickling content chunks until aborted, never finishing.
 *
 * @param signal - Abort signal whose abort errors the stream, as a real fetch body would.
 * @returns An event-stream response that outlives any single idle window.
 */
function tricklingSseResponse(signal: AbortSignal | undefined): Response {
  const encoder = new TextEncoder();
  const event = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '.' }, finish_reason: null }] })}\n\n`;
  let interval: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (interval !== null) clearInterval(interval);
    interval = null;
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(event));
      interval = setInterval(() => controller.enqueue(encoder.encode(event)), 10_000);
      signal?.addEventListener('abort', () => {
        stop();
        controller.error(new DOMException('The operation was aborted.', 'AbortError'));
      });
    },
    cancel() {
      stop();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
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
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion(validOpenAiReply));
    const engine = await createEngine(row.config);

    const result = await engine.translate(['hello', 'world'], 'en', 'fr');

    expect(result).toEqual(['bonjour', 'monde']);
    expect(fetchMock).toHaveBeenCalledWith(row.expectedUrl, expect.objectContaining({
      headers: expect.objectContaining(row.expectedHeaders),
    }));
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.stream).toBe(true);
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
      expectedUrl: expect.stringContaining('generativelanguage.googleapis.com/v1beta/models/gpt-test:streamGenerateContent?alt=sse'),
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
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      providerSseResponse(row.provider, JSON.stringify({ b0: 'bonjour' }))
    );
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
      readUserText: (body: any) => body.contents?.[0]?.parts?.[0]?.text,
      readSystemText: (body: any) => body.systemInstruction?.parts?.[0]?.text,
    },
    {
      provider: 'claude' as const,
      readUserText: (body: any) => body.messages?.[0]?.content?.[0]?.text,
      readSystemText: (body: any) => body.system?.[0]?.text,
    },
  ])('forwards glossary through $provider payload', async (row) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      providerSseResponse(row.provider, JSON.stringify({ b0: 'bonjour' }))
    );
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
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(claudeSseResponse('{"b0":"bonjour"}'));
    const engine = await createEngine({ ...openAiConfig, provider: 'claude' });
    vi.mocked(streamText).mockClear();

    await engine.translate(['hello'], 'en', 'fr');

    const options = vi.mocked(streamText).mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(options.instructions).toContain('Return only one JSON object');
    expect(options).not.toHaveProperty('system');
  });

  it.each(['claude', 'gemini'] as const)(
    'streams %s with first-chunk, inter-chunk and total timeouts',
    async (provider) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        providerSseResponse(provider, JSON.stringify({ b0: 'bonjour' }))
      );
      const engine = await createEngine({ ...openAiConfig, provider });
      vi.mocked(streamText).mockClear();
      vi.mocked(generateText).mockClear();

      await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);

      const options = vi.mocked(streamText).mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(options.timeout).toEqual({
        firstChunkMs: CUSTOM_API_FIRST_TOKEN_MS,
        chunkMs: CUSTOM_API_IDLE_MS,
        totalMs: CUSTOM_API_CEILING_MS,
      });
      expect(options.timeout).toEqual({ firstChunkMs: 60_000, chunkMs: 30_000, totalMs: 120_000 });
      expect(options.abortSignal).toBeInstanceOf(AbortSignal);
      expect(generateText).not.toHaveBeenCalled();
    }
  );

  it.each([
    { label: 'HTTP 400 rejection', error: Object.assign(new Error('bad request'), { statusCode: 400 }) },
    { label: 'unsupported-streaming message', error: new Error('streaming is not supported by this endpoint') },
    {
      label: 'retried HTTP 501 rejection',
      error: {
        name: 'AI_RetryError',
        message: 'Failed after 3 attempts. Last error: not implemented',
        lastError: Object.assign(new Error('not implemented'), { statusCode: 501 }),
      },
    },
  ])('falls back to generateText with the fixed timeout on a $label', async ({ error }) => {
    vi.mocked(streamText).mockReturnValueOnce({
      textStream: failingStream(error),
      finishReason: Promise.resolve('stop'),
    } as any);
    vi.mocked(generateText).mockResolvedValueOnce({
      text: JSON.stringify({ b0: 'bonjour' }),
      finishReason: 'stop',
    } as any);
    const engine = await createEngine({ ...openAiConfig, provider: 'claude' });
    vi.mocked(generateText).mockClear();

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);

    const options = vi.mocked(generateText).mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(options.timeout).toEqual({ totalMs: CUSTOM_API_FALLBACK_TIMEOUT_MS });
    expect(options.timeout).toEqual({ totalMs: 90_000 });
    expect(options.instructions).toContain('Return only one JSON object');
    expect(options.abortSignal).toBeInstanceOf(AbortSignal);
  });

  it('falls back to non-streaming generateText when the real Claude request is rejected with HTTP 400', async () => {
    const nonStreamingReply = {
      id: 'msg_test',
      type: 'message',
      role: 'assistant',
      model: 'gpt-test',
      content: [{ type: 'text', text: JSON.stringify({ b0: 'bonjour' }) }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({
        type: 'error',
        error: { type: 'invalid_request_error', message: 'streaming not supported' },
      }, 400))
      .mockResolvedValueOnce(jsonResponse(nonStreamingReply));
    const engine = await createEngine({ ...openAiConfig, provider: 'claude' });

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string).stream).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls[1][1]?.body as string).stream).not.toBe(true);
  });

  it('aborts a stalled Claude stream at the first-token bound without falling back', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) =>
      stalledSseResponse(init?.signal ?? undefined, [])
    );
    const engine = await createEngine({ ...openAiConfig, provider: 'claude' });
    vi.mocked(generateText).mockClear();
    vi.useFakeTimers();
    try {
      const pending = engine.translate(['hello'], 'en', 'fr').catch((caught) => caught);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(CUSTOM_API_FIRST_TOKEN_MS + 1);
      const error = await pending;

      expect(error).toBeInstanceOf(CustomApiTimeoutError);
      expect((error as CustomApiTimeoutError).bound).toBe('first-token');
      expect((error as CustomApiTimeoutError).timeoutMs).toBe(CUSTOM_API_FIRST_TOKEN_MS);
      expect(generateText).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts AI SDK reasoning deltas as progress for the attempt watchdog', async () => {
    vi.mocked(streamText).mockImplementationOnce(((options: any) => {
      const stream = (async function* () {
        const abortError = () => new DOMException('The operation was aborted.', 'AbortError');
        for (let index = 0; index < 5; index += 1) {
          await new Promise<void>((resolve, reject) => {
            const onAbort = () => {
              clearTimeout(timer);
              reject(abortError());
            };
            const timer = setTimeout(() => {
              options.abortSignal?.removeEventListener('abort', onAbort);
              resolve();
            }, 20_000);
            options.abortSignal?.addEventListener('abort', onAbort, { once: true });
            if (options.abortSignal?.aborted) onAbort();
          });
          options.onChunk?.({ chunk: { type: 'reasoning-delta', id: 'r', text: 'thinking' } });
        }
        options.onChunk?.({ chunk: { type: 'text-delta', id: 't', text: '{"b0":"bonjour"}' } });
        yield '{"b0":"bonjour"}';
      })();
      return {
        textStream: stream,
        finishReason: Promise.resolve('stop'),
      };
    }) as any);
    const engine = await createEngine({ ...openAiConfig, provider: 'claude' });
    vi.useFakeTimers();
    try {
      const pending = engine.translate(['hello'], 'en', 'fr').catch((caught) => caught);
      await vi.advanceTimersByTimeAsync(101_000);
      const result = await pending;

      expect(result).toEqual(['bonjour']);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not fall back to generateText when the stream fails after text arrived', async () => {
    const streamFailure = (async function* () {
      yield '{"b0":';
      throw Object.assign(new Error('stream broke mid-answer'), { statusCode: 400 });
    })();
    vi.mocked(streamText).mockReturnValueOnce({
      textStream: streamFailure,
      finishReason: Promise.resolve('stop'),
    } as any);
    const engine = await createEngine({ ...openAiConfig, provider: 'claude' });
    vi.mocked(generateText).mockClear();

    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toThrow('stream broke mid-answer');
    expect(generateText).not.toHaveBeenCalled();
  });

  it('does not fall back to generateText on a stream timeout', async () => {
    vi.mocked(streamText).mockReturnValueOnce({
      textStream: failingStream(new DOMException('Chunk timeout of 30000ms exceeded', 'TimeoutError')),
      finishReason: Promise.resolve('stop'),
    } as any);
    const engine = await createEngine({ ...openAiConfig, provider: 'claude' });
    vi.mocked(generateText).mockClear();

    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toThrow('Chunk timeout of 30000ms exceeded');
    expect(generateText).not.toHaveBeenCalled();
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

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion(thinkingReply));
    const engine = await createEngine();

    const result = await engine.translate(['hello', 'world'], 'en', 'fr');
    expect(result).toEqual(['bonjour', 'monde']);
  });

  it('throws error when provider response cannot match expected line count', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion({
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
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion({
      id: 'chatcmpl-test',
      choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }));
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toThrow('Keyed parsing failed');
  });

  it('retries on transient failure before any content arrived', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'upstream unavailable' } }, 503))
      .mockResolvedValueOnce(sseFromCompletion({
        id: 'chatcmpl-test',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ b0: 'bonjour' }) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }));
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1]?.body as string).stream).toBe(true);
  });

  it('rejects invalid compatible URLs before fetching', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const engine = new CustomApiEngine({ ...openAiConfig, provider: 'openai-compatible', baseUrl: 'http://example.com' });
    await expect(engine.init()).rejects.toThrow('must be HTTPS');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the 4096 token floor as max_tokens', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion(validOpenAiReply));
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
      return sseFromCompletion({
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
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion(validOpenAiReply));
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
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion(validOpenAiReply));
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
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { response_format?: unknown; stream?: boolean };
      if (body.response_format) {
        return jsonResponse({ error: { message: 'This response_format type is unavailable now' } }, 400);
      }
      return body.stream ? sseFromCompletion(validOpenAiReply) : jsonResponse(validOpenAiReply);
    });
    const engine = await createEngine({
      ...openAiConfig, provider: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1',
    });

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    const sentBodies = fetchMock.mock.calls.map((call) => JSON.parse(call[1]?.body as string));
    // Streaming structured attempt rejected -> non-streaming structured retry rejected -> prompt-only.
    expect(sentBodies.map((body) => [body.response_format !== undefined, body.stream])).toEqual([
      [true, true],
      [true, false],
      [false, false],
    ]);
    const degradedBody = sentBodies[2];
    expect(degradedBody).not.toHaveProperty('response_format');
    // The rejection may have been caused by the token parameter itself (reasoning models), so the
    // degraded request must not re-send it.
    expect(degradedBody).not.toHaveProperty('max_tokens');

    // The downgrade is memoized on the engine instance: later batches skip the doomed attempt.
    await expect(engine.translate(['world'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const laterBody = JSON.parse(fetchMock.mock.calls[3][1]?.body as string);
    expect(laterBody).not.toHaveProperty('response_format');
    expect(laterBody.stream).toBe(true);
  });

  it('reports echoed slots separately from missing ones instead of implying data loss', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion({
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
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion({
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
    [new CustomApiTimeoutError('first-token', 60_000), false],
    [new StreamingUnsupportedError(501, 'no streaming'), false],
    [{ message: 'HTTP 503' }, true],
    [{ message: 'bad request' }, false],
  ])('classifies transient failure %j as %s', (error, expected) => {
    const engine = new CustomApiEngine(openAiConfig);
    expect((engine as any).isTransientFailure(error)).toBe(expected);
  });

  it.each([408, 429])('retries a transient HTTP %i failure once with a fresh abort controller', async (status) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'retry me' } }, status))
      .mockResolvedValueOnce(sseFromCompletion(validOpenAiReply));
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstSignal = fetchMock.mock.calls[0][1]?.signal;
    const secondSignal = fetchMock.mock.calls[1][1]?.signal;
    expect(firstSignal).toBeInstanceOf(AbortSignal);
    expect(secondSignal).toBeInstanceOf(AbortSignal);
    expect(secondSignal).not.toBe(firstSignal);
  });

  it('cancels the fetch and clears watchdog timers when the caller aborts', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      })
    );
    const engine = await createEngine();
    const caller = new AbortController();
    vi.useFakeTimers();
    try {
      const pending = (engine as any).requestLlm(
        'prompt',
        [{ role: 'user', content: 'prompt' }],
        undefined,
        caller.signal
      );
      const expectation = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      caller.abort();
      await expectation;
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not send a request when the caller signal is already aborted', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const engine = await createEngine();
    const caller = new AbortController();
    caller.abort();

    await expect(
      (engine as any).requestLlm('prompt', [{ role: 'user', content: 'prompt' }], undefined, caller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not retry an AbortError', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValue(new DOMException('The operation was aborted.', 'AbortError'));
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('aborts with a first-token timeout error when no content chunk arrives in time', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      })
    );
    const engine = await createEngine();
    vi.useFakeTimers();
    try {
      const pending = engine.translate(['hello'], 'en', 'fr').catch((caught) => caught);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(CUSTOM_API_FIRST_TOKEN_MS + 1);
      const error = await pending;

      expect(error).toBeInstanceOf(CustomApiTimeoutError);
      expect((error as CustomApiTimeoutError).bound).toBe('first-token');
      expect((error as CustomApiTimeoutError).timeoutMs).toBe(CUSTOM_API_FIRST_TOKEN_MS);
      expect((error as Error).message).toContain('first-token bound');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts with an idle timeout error when the stream goes silent between chunks', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) =>
      stalledSseResponse(init?.signal ?? undefined, [
        JSON.stringify({ choices: [{ index: 0, delta: { content: '{"b0":' }, finish_reason: null }] }),
      ])
    );
    const engine = await createEngine();
    vi.useFakeTimers();
    try {
      const pending = engine.translate(['hello'], 'en', 'fr').catch((caught) => caught);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(CUSTOM_API_IDLE_MS + 1);
      const error = await pending;

      expect(error).toBeInstanceOf(CustomApiTimeoutError);
      expect((error as CustomApiTimeoutError).bound).toBe('idle');
      expect((error as CustomApiTimeoutError).timeoutMs).toBe(CUSTOM_API_IDLE_MS);
      expect((error as Error).message).toContain('idle bound');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts reasoning-only deltas as progress past the first-token window', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) =>
      scheduledSseResponse(init?.signal ?? undefined, [
        { atMs: 20_000, data: JSON.stringify({ choices: [{ delta: { reasoning_content: '', reasoning: 'think' }, finish_reason: null }] }) },
        { atMs: 40_000, data: JSON.stringify({ choices: [{ delta: { reasoning: 'think more' }, finish_reason: null }] }) },
        { atMs: 60_000, data: JSON.stringify({ choices: [{ delta: { reasoning_content: 'still thinking' }, finish_reason: null }] }) },
        { atMs: 80_000, data: JSON.stringify({ choices: [{ delta: { content: '<think>plan</think>' }, finish_reason: null }] }) },
        { atMs: 90_000, data: JSON.stringify({ choices: [{ delta: { content: '{"b0":"bonjour"}' }, finish_reason: 'stop' }] }) },
        { atMs: 90_000, data: '[DONE]' },
      ])
    );
    const engine = await createEngine();
    vi.useFakeTimers();
    try {
      const pending = engine.translate(['hello'], 'en', 'fr').catch((caught) => caught);
      await vi.advanceTimersByTimeAsync(100_000);
      const result = await pending;

      expect(result).toEqual(['bonjour']);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts with a ceiling timeout error when chunks keep trickling past the ceiling', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) =>
      tricklingSseResponse(init?.signal ?? undefined)
    );
    const engine = await createEngine();
    vi.useFakeTimers();
    try {
      const pending = engine.translate(['hello'], 'en', 'fr').catch((caught) => caught);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(CUSTOM_API_CEILING_MS + 1);
      const error = await pending;

      expect(error).toBeInstanceOf(CustomApiTimeoutError);
      expect((error as CustomApiTimeoutError).bound).toBe('ceiling');
      expect((error as CustomApiTimeoutError).timeoutMs).toBe(CUSTOM_API_CEILING_MS);
      expect((error as Error).message).toContain('ceiling bound');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([400, 404, 422, 501])(
    'retries once without streaming when the endpoint answers %i to a stream request',
    async (status) => {
      const fetchMock = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(jsonResponse({ error: { message: 'streaming not supported' } }, status))
        .mockResolvedValueOnce(jsonResponse(validOpenAiReply));
      const engine = await createEngine();

      await expect(engine.translate(['hello', 'world'], 'en', 'fr')).resolves.toEqual(['bonjour', 'monde']);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const firstBody = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
      const secondBody = JSON.parse(fetchMock.mock.calls[1][1]?.body as string);
      expect(firstBody.stream).toBe(true);
      expect(secondBody.stream).toBe(false);
      expect(secondBody.response_format).toEqual(firstBody.response_format);
      expect(secondBody.max_tokens).toBe(firstBody.max_tokens);
    }
  );

  it('accepts a 200 JSON completion when the endpoint ignores stream: true', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(validOpenAiReply));
    const engine = await createEngine();

    await expect(engine.translate(['hello', 'world'], 'en', 'fr')).resolves.toEqual(['bonjour', 'monde']);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string).stream).toBe(true);
  });

  it('accepts a stream that closes cleanly without [DONE] or finish_reason', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: '{"b0":"bon' }, finish_reason: null }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'jour"}' } }] })}\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      )
    );
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).resolves.toEqual(['bonjour']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails a stream that closes with partial content without retrying or falling back', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: '{"b0":"bon' }, finish_reason: null }] })}\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      )
    );
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toThrow(/Keyed parsing failed/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('aborts with a fallback timeout error when the non-streaming retry stalls', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'streaming rejected' } }, 400))
      .mockImplementationOnce((_url, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      }));
    const engine = await createEngine();
    vi.useFakeTimers();
    try {
      const pending = engine.translate(['hello'], 'en', 'fr').catch((caught) => caught);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(CUSTOM_API_FALLBACK_TIMEOUT_MS + 1);
      const error = await pending;

      expect(error).toBeInstanceOf(CustomApiTimeoutError);
      expect((error as CustomApiTimeoutError).bound).toBe('fallback');
      expect((error as CustomApiTimeoutError).timeoutMs).toBe(CUSTOM_API_FALLBACK_TIMEOUT_MS);
      expect((error as Error).message).toContain('fallback bound');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails a stream that dies after content arrived without falling back or retrying', async () => {
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) {
          controller.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '{"b0":' }, finish_reason: null }] })}\n\n`
            )
          );
          return;
        }
        controller.error(new Error('stream interrupted (503)'));
      },
    });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    );
    const engine = await createEngine();

    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toThrow('stream interrupted (503)');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws when the AI SDK returns non-string text', async () => {
    const stream = (async function* () {
      yield undefined;
    })();
    vi.mocked(streamText).mockReturnValueOnce({
      textStream: stream,
      finishReason: Promise.resolve('stop'),
    } as any);
    const engine = await createEngine({ ...openAiConfig, provider: 'claude' });

    await expect(engine.translate(['hello'], 'en', 'fr')).rejects.toThrow('did not contain text content');
  });

  it.each([
    ['content_filter', 'warn', 'content filter'],
    ['error', 'error', 'upstream error'],
  ] as const)('logs finish_reason %s', async (finishReason, method, expectedText) => {
    const spy = vi.spyOn(console, method).mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion({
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
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => sseFromCompletion(validOpenAiReply));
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
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => sseFromCompletion(validOpenAiReply));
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
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion(validOpenAiReply));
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
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion(validOpenAiReply));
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
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => sseFromCompletion({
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
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => sseFromCompletion({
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
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion(validOpenAiReply));
    const engine = await createEngine({ ...openAiConfig, maxInputTokens: 2000, maxOutputTokens: 1024 });

    expect((engine as any).maxContextWindow).toBe(8192);
    expect((engine as any).maxInputTokens).toBe(2000);
    expect((engine as any).completionTokenFloor).toBe(1024);

    await engine.translate(['hello'], 'en', 'fr');
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.max_tokens).toBe(1024);
  });

  it('caps explicit maxOutputTokens below the per-batch estimate', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion(validOpenAiReply));
    const engine = await createEngine({ ...openAiConfig, maxOutputTokens: 256 });

    await engine.translate(['word '.repeat(200).trim()], 'en', 'fr');
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.max_tokens).toBe(256);
  });

  it('clamps explicit budgets against the context window', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseFromCompletion(validOpenAiReply));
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
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => sseFromCompletion({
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
