import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamOpenAICompatible } from '../src/adapters/openai-compatible';
import { streamGemini } from '../src/adapters/gemini';
import {
  getActiveWorkersAiInFlight,
  resetWorkersAiInFlightForTesting,
  streamWorkersAI,
} from '../src/adapters/workers-ai';
import type { AdapterStreamChunk, AdapterStreamResult } from '../src/adapters/streaming';
import type { ProviderRouteConfig } from '../src/config/providers';
import type { OpenAIChatRequest } from '../src/types';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetWorkersAiInFlightForTesting();
});

function makeRoute(overrides: Partial<ProviderRouteConfig> = {}): ProviderRouteConfig {
  return {
    id: 'stream-route',
    name: 'Stream Route',
    enabled: true,
    priority: 1,
    qualityTier: 'high',
    type: 'openai-compatible',
    baseUrl: 'https://provider.test/v1',
    modelName: 'provider-model',
    apiKeyEnvVar: 'GROQ_API_KEY',
    defaultTimeoutMs: 3500,
    outputCapability: 'prompt-only',
    verificationEvidence: 'probed',
    ...overrides,
  };
}

const request: OpenAIChatRequest = {
  model: 'kites-translation',
  messages: [
    { role: 'system', content: 'Translate SOURCE.' },
    { role: 'user', content: 'SOURCE:\n{"b0":"こんにちは"}' },
  ],
  max_tokens: 128,
  stream: true,
};

function sseResponse(events: string[], headers: Record<string, string> = {}): Response {
  const body = events
    .map((event) => (event.startsWith(':') || event.startsWith('event:') ? `${event}\n\n` : `data: ${event}\n\n`))
    .join('');
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', ...headers },
  });
}

function streamChunk(
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  usage?: Record<string, number>
): string {
  return JSON.stringify({
    id: 'chatcmpl-stream',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'provider-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  });
}

async function collect(result: AdapterStreamResult): Promise<AdapterStreamChunk[]> {
  if (result.kind !== 'stream') {
    throw new Error(`expected stream, got failure ${result.statusCode}: ${result.error}`);
  }
  const chunks: AdapterStreamChunk[] = [];
  for await (const chunk of result.chunks) chunks.push(chunk);
  return chunks;
}

function controlledStream(): {
  stream: ReadableStream<Uint8Array>;
  send: (text: string) => void;
  close: () => void;
  error: (err: Error) => void;
  cancelled: () => boolean;
} {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let wasCancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      wasCancelled = true;
    },
  });
  return {
    stream,
    send: (text) => controller.enqueue(encoder.encode(text)),
    close: () => controller.close(),
    error: (err) => controller.error(err),
    cancelled: () => wasCancelled,
  };
}

describe('OpenAI-compatible streaming adapter', () => {
  it('requests stream: true upstream and normalizes content, reasoning, finish_reason and usage', async () => {
    let sentBody: any;
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init: any) => {
      sentBody = JSON.parse(init.body);
      return sseResponse([
        streamChunk({ role: 'assistant' }),
        streamChunk({ reasoning_content: 'think-1', reasoning: 'think-2' }),
        streamChunk({ content: '{"b0":' }),
        streamChunk({ content: '"Hello"}' }, 'stop', { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 }),
        '[DONE]',
      ]);
    }) as any;

    const chunks = await collect(await streamOpenAICompatible(makeRoute(), request, 'key', new AbortController().signal));

    expect(sentBody.stream).toBe(true);
    expect(sentBody.max_tokens).toBe(128);
    expect(sentBody.messages).toEqual(request.messages);
    expect(chunks).toEqual([
      { reasoning: 'think-1' },
      { content: '{"b0":' },
      { content: '"Hello"}', finishReason: 'stop', usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } },
    ]);
  });

  it('handles comments, event:/id: fields, CRLF, multi-line data and split UTF-8 chunks', async () => {
    const encoder = new TextEncoder();
    const pretty = JSON.stringify(
      { choices: [{ delta: { content: '你好' }, finish_reason: 'stop' }] },
      null,
      2
    ).split('\n');
    const raw = [
      ': keep-alive',
      'event: message',
      'id: 7',
      ...pretty.map((line, index) => `${index === 0 ? 'data:' : 'data: '}${line}`),
      '',
      'data: [DONE]',
      '',
    ].join('\r\n');
    const bytes = encoder.encode(raw);
    const splitAtChar = encoder.encode(raw.slice(0, raw.indexOf('你'))).length + 1;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 9));
        controller.enqueue(bytes.slice(9, splitAtChar));
        controller.enqueue(bytes.slice(splitAtChar));
        controller.close();
      },
    });
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })) as any;

    const chunks = await collect(await streamOpenAICompatible(makeRoute(), request, 'key', new AbortController().signal));
    expect(chunks).toEqual([{ content: '你好', finishReason: 'stop' }]);
  });

  it('reports a refusal delta as an explicit refusal and never accumulates reasoning as content', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(sseResponse([
      streamChunk({ reasoning: 'private' }),
      streamChunk({ refusal: 'cannot comply' }),
      '[DONE]',
    ])) as any;

    const chunks = await collect(await streamOpenAICompatible(makeRoute(), request, 'key', new AbortController().signal));
    expect(chunks).toEqual([{ reasoning: 'private' }, { refusal: true }]);
  });

  it.each([
    ['EOF without [DONE] after finish_reason', [streamChunk({ content: 'ok' }, 'stop')], true],
    ['partial content EOF without finish_reason', [streamChunk({ content: 'partial' })], false],
  ])('handles %s', async (_label, events, accepted) => {
    const body = events.map((event) => `data: ${event}\n\n`).join('');
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })) as any;

    const pending = streamOpenAICompatible(makeRoute(), request, 'key', new AbortController().signal);
    if (accepted) {
      await expect(collect(await pending)).resolves.toEqual([{ content: 'ok', finishReason: 'stop' }]);
    } else {
      const result = await pending;
      await expect(collect(result)).rejects.toThrow('closed before completion');
    }
  });

  it.each([
    ['malformed JSON chunk', ['{"choices":', '[DONE]'], 'malformed chunk'],
    ['error SSE event', ['event: error\ndata: {"error":{"message":"boom"}}'], 'error event'],
    ['error payload in data', ['{"error":{"message":"boom"}}'], 'error event'],
  ])('throws on %s', async (_label, events, message) => {
    globalThis.fetch = vi.fn().mockResolvedValue(sseResponse(events)) as any;
    const result = await streamOpenAICompatible(makeRoute(), request, 'key', new AbortController().signal);
    await expect(collect(result)).rejects.toThrow(message);
  });

  it('bounds the streamed body at 64 KB', async () => {
    const big = 'x'.repeat(40_000);
    globalThis.fetch = vi.fn().mockResolvedValue(sseResponse([
      streamChunk({ content: big }),
      streamChunk({ content: big }),
      '[DONE]',
    ])) as any;
    const result = await streamOpenAICompatible(makeRoute(), request, 'key', new AbortController().signal);
    await expect(collect(result)).rejects.toMatchObject({ name: 'SseBodyTooLargeError' });
  });

  it('accepts a 200 JSON body as a one-chunk completion and preserves terminal refusals', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      id: 'chatcmpl-json',
      object: 'chat.completion',
      model: 'provider-model',
      choices: [{ index: 0, message: { role: 'assistant', content: '{"b0":"Hi"}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as any;

    const chunks = await collect(await streamOpenAICompatible(makeRoute(), request, 'key', new AbortController().signal));
    expect(chunks).toEqual([{
      content: '{"b0":"Hi"}',
      finishReason: 'stop',
      usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
    }]);

    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ index: 0, message: { content: null, refusal: 'nope' }, finish_reason: 'stop' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as any;
    const refused = await streamOpenAICompatible(makeRoute(), request, 'key', new AbortController().signal);
    expect(refused).toMatchObject({ kind: 'failure', statusCode: 400, isTerminalRefusal: true });
  });

  it.each([400, 404, 422, 501])('flags HTTP %i as a streaming rejection', async (status) => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ error: { message: 'no stream' } }),
      { status }
    )) as any;
    const result = await streamOpenAICompatible(makeRoute(), request, 'key', new AbortController().signal);
    expect(result).toMatchObject({ kind: 'failure', statusCode: status, isStreamRejected: true });
  });

  it('classifies non-rejection HTTP failures with Retry-After and allowlisted error class', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(
      'Rate limit: requests per minute exceeded',
      { status: 429, headers: { 'Retry-After': '42' } }
    )) as any;
    const result = await streamOpenAICompatible(makeRoute(), request, 'key', new AbortController().signal);
    expect(result).toMatchObject({
      kind: 'failure',
      statusCode: 429,
      errorClass: 'minute',
      retryAfterSeconds: 42,
    });
  });

  it('maps connection errors to 500 and rethrows when the attempt signal aborts', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed')) as any;
    const failed = await streamOpenAICompatible(makeRoute(), request, 'key', new AbortController().signal);
    expect(failed).toMatchObject({ kind: 'failure', statusCode: 500 });

    const controller = new AbortController();
    controller.abort();
    globalThis.fetch = vi.fn().mockRejectedValue(new DOMException('The operation was aborted.', 'AbortError')) as any;
    await expect(streamOpenAICompatible(makeRoute(), request, 'key', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

describe('Gemini streaming adapter', () => {
  const geminiRoute = makeRoute({
    id: 'gemini-stream',
    type: 'gemini',
    baseUrl: 'https://gemini.test/v1beta',
    modelName: 'gemini-model',
    apiKeyEnvVar: 'GEMINI_API_KEY',
    outputCapability: 'json-schema',
    schemaParam: 'responseJsonSchema',
  });

  function geminiEvent(candidates: unknown[], extra: Record<string, unknown> = {}): string {
    return JSON.stringify({ candidates, ...extra });
  }

  it('uses streamGenerateContent?alt=sse, keeps thought parts as reasoning and normalizes finish/usage', async () => {
    let capturedUrl = '';
    let sentBody: any;
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      capturedUrl = url;
      sentBody = JSON.parse(init.body);
      return sseResponse([
        geminiEvent([{ content: { parts: [{ text: 'private thought', thought: true }] } }]),
        geminiEvent([{ content: { parts: [{ text: '{"b0":' }] } }]),
        geminiEvent(
          [{ content: { parts: [{ text: '"Hello"}' }] }, finishReason: 'STOP' }],
          { usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 } }
        ),
      ]);
    }) as any;

    const structuredRequest: OpenAIChatRequest = {
      ...request,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'translation_response',
          strict: true,
          schema: { type: 'object', properties: { b0: { type: 'string' } } },
        },
      },
    };
    const chunks = await collect(await streamGemini(geminiRoute, structuredRequest, 'gem-key', new AbortController().signal));

    expect(capturedUrl).toBe('https://gemini.test/v1beta/models/gemini-model:streamGenerateContent?alt=sse');
    expect(sentBody.systemInstruction.parts[0].text).toBe('Translate SOURCE.');
    expect(sentBody.generationConfig.responseMimeType).toBe('application/json');
    expect(sentBody.generationConfig.responseJsonSchema).toBeDefined();
    expect(chunks).toEqual([
      { reasoning: 'private thought' },
      { content: '{"b0":' },
      {
        content: '"Hello"}',
        finishReason: 'stop',
        usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      },
    ]);
  });

  it('maps safety finish reasons to content_filter and promptFeedback to a refusal chunk', async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(sseResponse([
        geminiEvent([{ content: { parts: [{ text: '{"b0":"x"}' }] }, finishReason: 'SAFETY' }]),
      ]))
      .mockResolvedValueOnce(sseResponse([
        JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }),
      ])) as any;

    const safety = await collect(await streamGemini(geminiRoute, request, 'key', new AbortController().signal));
    expect(safety).toEqual([{ content: '{"b0":"x"}', finishReason: 'content_filter' }]);

    const blocked = await collect(await streamGemini(geminiRoute, request, 'key', new AbortController().signal));
    expect(blocked).toEqual([{ refusal: true }]);
  });

  it('throws on a malformed chunk, an error event, an unrecognized finishReason and an early close', async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(sseResponse(['{"bad":']))
      .mockResolvedValueOnce(sseResponse(['event: error\ndata: {"error":{"message":"boom"}}']))
      .mockResolvedValueOnce(sseResponse([geminiEvent([{ content: { parts: [{ text: 'x' }] }, finishReason: 'WHAT' }])]))
      .mockResolvedValueOnce(sseResponse([geminiEvent([{ content: { parts: [{ text: 'partial' }] } }])])) as any;

    for (const expected of ['malformed chunk', 'error event', 'unrecognized finishReason', 'closed before completion']) {
      const result = await streamGemini(geminiRoute, request, 'key', new AbortController().signal);
      await expect(collect(result)).rejects.toThrow(expected);
    }
  });

  it('accepts a 200 JSON object or array (endpoint ignored SSE) and rejects empty JSON', async () => {
    const fragment = { candidates: [{ content: { parts: [{ text: '{"b0":"Hi"}' }] }, finishReason: 'STOP' }] };
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(fragment), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify([fragment]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as any;

    const single = await collect(await streamGemini(geminiRoute, request, 'key', new AbortController().signal));
    expect(single[0].content).toBe('{"b0":"Hi"}');
    expect(single[0].finishReason).toBe('stop');

    const array = await collect(await streamGemini(geminiRoute, request, 'key', new AbortController().signal));
    expect(array[0].content).toBe('{"b0":"Hi"}');

    const empty = await streamGemini(geminiRoute, request, 'key', new AbortController().signal);
    expect(empty).toMatchObject({ kind: 'failure', statusCode: 502 });
  });

  it.each([400, 404, 422, 501])('flags HTTP %i as a streaming rejection', async (status) => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('{}', { status })) as any;
    const result = await streamGemini(geminiRoute, request, 'key', new AbortController().signal);
    expect(result).toMatchObject({ kind: 'failure', statusCode: status, isStreamRejected: true });
  });
});

describe('Workers AI streaming adapter', () => {
  const aiRoute = makeRoute({
    id: 'cf-stream',
    type: 'workers-ai',
    baseUrl: undefined,
    modelName: '@cf/test/model',
    apiKeyEnvVar: undefined,
    outputCapability: 'json-object',
    maxInflight: 2,
  });

  function aiRawStream(raw: string): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(raw));
        controller.close();
      },
    });
  }

  function aiStream(events: string[]): ReadableStream<Uint8Array> {
    return aiRawStream(events.map((event) => `data: ${event}\n\n`).join(''));
  }

  it('passes stream: true to env.AI.run and parses legacy response SSE plus usage trailer', async () => {
    let sentOptions: any;
    const aiBinding = {
      run: vi.fn().mockImplementation(async (_model: string, options: any) => {
        sentOptions = options;
        return aiStream([
          JSON.stringify({ response: '{"b0":' }),
          JSON.stringify({ response: '"Hello"}' }),
          JSON.stringify({ response: '', usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }),
          '[DONE]',
        ]);
      }),
    };

    const chunks = await collect(await streamWorkersAI(aiRoute, request, aiBinding, new AbortController().signal, 60_000));

    expect(sentOptions.stream).toBe(true);
    expect(sentOptions.messages).toEqual(request.messages);
    expect(sentOptions.response_format).toEqual({ type: 'json_object' });
    expect(chunks).toEqual([
      { content: '{"b0":' },
      { content: '"Hello"}' },
      { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } },
    ]);
    expect(getActiveWorkersAiInFlight()).toBe(0);
  });

  it('parses OpenAI-compatible chunks with content, reasoning, finish_reason and usage', async () => {
    const aiBinding = {
      run: vi.fn().mockResolvedValue(aiStream([
        streamChunk({ reasoning: 'thinking' }),
        streamChunk({ content: '{"b0":"Hi"}' }, 'stop', { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 }),
        '[DONE]',
      ])),
    };
    const chunks = await collect(await streamWorkersAI(aiRoute, request, aiBinding, new AbortController().signal));
    expect(chunks).toEqual([
      { reasoning: 'thinking' },
      { content: '{"b0":"Hi"}', finishReason: 'stop', usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } },
    ]);
    expect(getActiveWorkersAiInFlight()).toBe(0);
  });

  it('treats a plain object result as a one-chunk completion and releases the lease', async () => {
    const aiBinding = {
      run: vi.fn().mockResolvedValue({
        choices: [{ message: { content: '{"b0":"Hi"}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    };
    const chunks = await collect(await streamWorkersAI(aiRoute, request, aiBinding, new AbortController().signal));
    expect(chunks).toEqual([{
      content: '{"b0":"Hi"}',
      finishReason: 'stop',
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }]);
    expect(getActiveWorkersAiInFlight()).toBe(0);
  });

  it('flags a binding error mentioning unsupported streaming and classifies other errors', async () => {
    const rejected = {
      run: vi.fn().mockRejectedValue(new Error('streaming is not supported for this model')),
    };
    const unsupported = await streamWorkersAI(aiRoute, request, rejected, new AbortController().signal);
    expect(unsupported).toMatchObject({ kind: 'failure', statusCode: 500, isStreamRejected: true });

    const rateLimited = {
      run: vi.fn().mockRejectedValue(new Error('Rate limit: too many requests per minute')),
    };
    const limited = await streamWorkersAI(aiRoute, request, rateLimited, new AbortController().signal);
    expect(limited).toMatchObject({ kind: 'failure', statusCode: 429, errorClass: 'minute' });
    expect(getActiveWorkersAiInFlight()).toBe(0);
  });

  it('rejects over capacity with isCapacityReject and releases leases on stream errors', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const hanging = {
      run: vi.fn().mockImplementation(async () => {
        const encoder = new TextEncoder();
        return new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ response: 'a' })}\n\n`));
            await gate;
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          },
        });
      }),
    };
    const first = await streamWorkersAI(aiRoute, request, hanging, new AbortController().signal, 60_000);
    const second = await streamWorkersAI(aiRoute, request, hanging, new AbortController().signal, 60_000);
    expect(first.kind).toBe('stream');
    expect(second.kind).toBe('stream');
    const third = await streamWorkersAI(aiRoute, request, hanging, new AbortController().signal);
    expect(third).toMatchObject({ kind: 'failure', statusCode: 429, isCapacityReject: true, retryAfterSeconds: 2 });
    // Draining both streams releases both leases.
    release();
    await collect(first);
    await collect(second);
    expect(getActiveWorkersAiInFlight()).toBe(0);
  });

  it('rejects a hanging binding when the attempt signal aborts and releases the lease', async () => {
    const never = new Promise<never>(() => {});
    const aiBinding = { run: vi.fn().mockReturnValue(never) };
    const abort = new AbortController();
    const pending = streamWorkersAI(aiRoute, request, aiBinding, abort.signal, 60_000);
    await vi.waitFor(() => expect(aiBinding.run).toHaveBeenCalledTimes(1));
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(getActiveWorkersAiInFlight()).toBe(0);
  });

  it('throws on malformed/error chunks and cancels the reader on abort', async () => {
    const malformed = {
      run: vi.fn().mockResolvedValue(aiStream(['{"bad":'])),
    };
    const badResult = await streamWorkersAI(aiRoute, request, malformed, new AbortController().signal);
    await expect(collect(badResult)).rejects.toThrow('malformed chunk');

    const errorEvent = {
      run: vi.fn().mockResolvedValue(aiRawStream('event: error\ndata: {"error":{"message":"boom"}}\n\n')),
    };
    const errorResult = await streamWorkersAI(aiRoute, request, errorEvent, new AbortController().signal);
    await expect(collect(errorResult)).rejects.toThrow('error event');

    const controlled = controlledStream();
    const abort = new AbortController();
    const streaming = {
      run: vi.fn().mockResolvedValue(controlled.stream),
    };
    const result = await streamWorkersAI(aiRoute, request, streaming, abort.signal, 60_000);
    expect(result.kind).toBe('stream');
    const pending = collect(result);
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(controlled.cancelled()).toBe(true);
    expect(getActiveWorkersAiInFlight()).toBe(0);
  });
});
