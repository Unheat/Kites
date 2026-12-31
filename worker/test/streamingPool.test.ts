import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SharedPoolDO } from '../src/durable/SharedPoolDO';
import { PROVIDER_ROUTES, type ProviderRouteConfig } from '../src/config/providers';
import { Env, OpenAIChatRequest } from '../src/types';
import { RealSqlStorage } from './helpers/sqliteStore';

const ORIGINAL_ROUTES = [...PROVIDER_ROUTES];

const streamRequest: OpenAIChatRequest = {
  model: 'kites-translation',
  messages: [{ role: 'user', content: 'SOURCE:\n{"b0":"hello"}' }],
  stream: true,
  client_timeout_ms: 120_000,
};

function makeRoute(id: string, priority: number, overrides: Partial<ProviderRouteConfig> = {}): ProviderRouteConfig {
  return {
    id,
    name: `Stream ${id}`,
    enabled: true,
    priority,
    qualityTier: 'high',
    type: 'openai-compatible',
    baseUrl: `https://${id}.test/v1`,
    modelName: `model-${id}`,
    apiKeyEnvVar: 'GROQ_API_KEY',
    defaultTimeoutMs: 3500,
    outputCapability: 'prompt-only',
    verificationEvidence: 'probed',
    ...overrides,
  };
}

function setRoutes(routes: ProviderRouteConfig[]): void {
  PROVIDER_ROUTES.splice(0, PROVIDER_ROUTES.length, ...routes);
}

function createPool(env: Partial<Env> = { GROQ_API_KEY: 'test-key' }): SharedPoolDO {
  const store = new RealSqlStorage();
  const ctx = { storage: store } as unknown as DurableObjectState;
  return new SharedPoolDO(ctx, env as Env);
}

function chunk(
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  usage?: Record<string, number>
): string {
  return JSON.stringify({
    id: 'chatcmpl-stream',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'model-a',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  });
}

function sseResponse(events: string[]): Response {
  const body = events
    .map((event) => (event.startsWith('event:') ? `${event}\n\n` : `data: ${event}\n\n`))
    .join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function jsonCompletion(content: string, usage = { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 }): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-json',
      object: 'chat.completion',
      created: 1700000000,
      model: 'model-a',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

interface ParsedSse {
  event: string;
  data: string;
}

function parseSse(text: string): ParsedSse[] {
  return text
    .split(/\n\n/)
    .filter((frame) => frame.trim().length > 0)
    .map((frame) => {
      let event = 'message';
      const data: string[] = [];
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trim());
      }
      return { event, data: data.join('\n') };
    });
}

function dataChunks(events: ParsedSse[]): any[] {
  return events
    .filter((event) => event.event === 'message' && event.data !== '[DONE]')
    .map((event) => JSON.parse(event.data));
}

function streamContent(events: ParsedSse[]): string {
  return dataChunks(events)
    .map((payload) => payload.choices?.[0]?.delta?.content ?? '')
    .join('');
}

function errorEvents(events: ParsedSse[]): any[] {
  return events
    .filter((event) => event.event === 'error')
    .map((event) => JSON.parse(event.data).error);
}

function hangingFetch(): ReturnType<typeof vi.fn> {
  return vi.fn().mockImplementation((_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(new DOMException('The operation was aborted.', 'AbortError'))
      );
    })
  );
}

function controlledSse(): {
  stream: ReadableStream<Uint8Array>;
  send: (event: string) => void;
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
    send: (event) => controller.enqueue(encoder.encode(`data: ${event}\n\n`)),
    close: () => controller.close(),
    error: (err) => controller.error(err),
    cancelled: () => wasCancelled,
  };
}

async function settleWithFakeTimers<T>(promise: Promise<T>, stepMs = 1000, maxMs = 110_000): Promise<T> {
  let settled = false;
  promise.then(
    () => { settled = true; },
    () => { settled = true; }
  );
  for (let elapsed = 0; elapsed <= maxMs && !settled; elapsed += stepMs) {
    await vi.advanceTimersByTimeAsync(stepMs);
  }
  return promise;
}

function spyPool(pool: SharedPoolDO): {
  quota: any;
  commitSpy: ReturnType<typeof vi.spyOn>;
  releaseSpy: ReturnType<typeof vi.spyOn>;
  tokenSpy: ReturnType<typeof vi.spyOn>;
  latencySpy: ReturnType<typeof vi.spyOn>;
  timeoutSpy: ReturnType<typeof vi.spyOn>;
  refusalSpy: ReturnType<typeof vi.spyOn>;
} {
  const quota = (pool as any).quotaService;
  const circuit = (pool as any).circuitBreaker;
  const latency = (pool as any).latencyTracker;
  return {
    quota,
    commitSpy: vi.spyOn(quota, 'commitSuccess'),
    releaseSpy: vi.spyOn(quota, 'releaseReservation'),
    tokenSpy: vi.spyOn(circuit, 'recordTokenUsage'),
    latencySpy: vi.spyOn(latency, 'recordSuccess'),
    timeoutSpy: vi.spyOn(latency, 'recordTimeout'),
    refusalSpy: vi.spyOn(circuit, 'recordSafetyRefusal'),
  };
}

describe('SharedPoolDO streaming waterfall', () => {
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    log.mockRestore();
    PROVIDER_ROUTES.splice(0, PROVIDER_ROUTES.length, ...ORIGINAL_ROUTES);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('streams reasoning and content deltas, emits final usage, and commits quota exactly once', async () => {
    setRoutes([makeRoute('stream-a', 1)]);
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([
      chunk({ reasoning_content: 'thinking' }),
      chunk({ content: '{"b0":' }),
      chunk({ content: '"Hello"}' }, 'stop', { prompt_tokens: 7, completion_tokens: 3, total_tokens: 15 }),
      '[DONE]',
    ]));
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);

    const response = await pool.handleStreamingTranslation('user-success', streamRequest, 'req-success', 95_000);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('x-provider')).toBe('stream-a');
    expect(response.headers.get('x-ratelimit-remaining')).toBe('99');

    const events = parseSse(await response.text());
    expect(streamContent(events)).toBe('{"b0":"Hello"}');
    expect(dataChunks(events).some((payload) => payload.choices?.[0]?.delta?.reasoning_content === 'thinking')).toBe(true);
    const finalChunk = dataChunks(events).at(-1);
    expect(finalChunk.choices[0].finish_reason).toBe('stop');
    expect(finalChunk.usage).toEqual({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 15 });
    expect(events.at(-1)?.data).toBe('[DONE]');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(spies.commitSpy).toHaveBeenCalledTimes(1);
    expect(spies.releaseSpy).not.toHaveBeenCalled();
    expect(spies.tokenSpy).toHaveBeenCalledWith(expect.objectContaining({ id: 'stream-a' }), 15);
    expect(spies.latencySpy).toHaveBeenCalledTimes(1);
    expect(spies.latencySpy.mock.calls[0][1]).toBeGreaterThanOrEqual(0);
    expect(spies.latencySpy.mock.calls[0][3]).toBe(15);
    expect((await pool.getQuota('user-success')).remaining).toBe(99);
  });

  it('records TTFT (time to first content) rather than total stream duration', async () => {
    vi.useFakeTimers();
    setRoutes([makeRoute('stream-a', 1)]);
    const encoder = new TextEncoder();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              setTimeout(() => {
                controller.enqueue(encoder.encode(`data: ${chunk({ content: '{"b0":"Hi"}' })}\n\n`));
              }, 5_000);
              setTimeout(() => {
                controller.enqueue(encoder.encode(`data: ${chunk({}, 'stop')}\n\ndata: [DONE]\n\n`));
                controller.close();
              }, 20_000);
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        )
      )
    );
    const pool = createPool();
    const spies = spyPool(pool);

    let response: Response | null = null;
    const pending = pool.handleStreamingTranslation('user-ttft', streamRequest, 'req-ttft', 95_000);
    pending.then((res) => { response = res; });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(response).not.toBeNull();
    await vi.advanceTimersByTimeAsync(15_000);
    const events = parseSse(await response!.text());

    expect(streamContent(events)).toBe('{"b0":"Hi"}');
    expect(spies.latencySpy).toHaveBeenCalledTimes(1);
    expect(spies.latencySpy.mock.calls[0][1]).toBe(5_000);
    expect(spies.commitSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['HTTP 500', () => new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500 })],
    ['connection error', () => Promise.reject(new TypeError('fetch failed'))],
  ])('falls through to the next route on a fast %s before the first chunk', async (_label, firstResponse) => {
    setRoutes([makeRoute('stream-a', 1), makeRoute('stream-b', 2)]);
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('stream-a.test')) return firstResponse();
      return sseResponse([
        chunk({ content: '{"b0":"From B"}' }, 'stop', { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 }),
        '[DONE]',
      ]);
    });
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);

    const response = await pool.handleStreamingTranslation('user-failover', streamRequest, 'req-failover', 95_000);
    const events = parseSse(await response.text());

    expect(response.status).toBe(200);
    expect(response.headers.get('x-provider')).toBe('stream-b');
    expect(streamContent(events)).toBe('{"b0":"From B"}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(spies.commitSpy).toHaveBeenCalledTimes(1);
    expect((await pool.getQuota('user-failover')).remaining).toBe(99);
  });

  it('caps each attempt at 60 s and the waterfall at 95 s, then stops below the 2 s floor', async () => {
    vi.useFakeTimers();
    setRoutes([makeRoute('stream-a', 1), makeRoute('stream-b', 2)]);
    const fetchMock = hangingFetch();
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);
    const startedAt = Date.now();

    const response = await settleWithFakeTimers(
      pool.handleStreamingTranslation('user-waterfall', streamRequest, 'req-waterfall', 95_000),
      1000,
      100_000
    );
    const elapsed = Date.now() - startedAt;

    expect(response.status).toBe(502);
    expect(response.headers.get('content-type')).toBe('application/json');
    const body = (await response.json()) as any;
    expect(body.error.code).toBe('all_providers_cooling_down');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(elapsed).toBe(95_000);
    expect(spies.timeoutSpy).toHaveBeenCalledTimes(2);
    expect(spies.timeoutSpy.mock.calls[0][2]).toBe(60_000);
    expect(spies.timeoutSpy.mock.calls[1][2]).toBe(35_000);
    expect(spies.releaseSpy).toHaveBeenCalledTimes(1);
    expect(spies.commitSpy).not.toHaveBeenCalled();
    expect((await pool.getQuota('user-waterfall')).remaining).toBe(100);

    const circuitA = (pool as any).circuitBreaker.getCircuit('stream-a');
    expect(circuitA.state).toBe('OPEN');
    expect(circuitA.cooldownUntil - (startedAt + 60_000)).toBe(5_000);
    for (const call of fetchMock.mock.calls) {
      expect((call[1] as RequestInit).signal?.aborted).toBe(true);
    }
  });

  it('caps the stream waterfall by the announced client budget minus the 5 s buffer', async () => {
    vi.useFakeTimers();
    setRoutes([makeRoute('stream-a', 1), makeRoute('stream-b', 2)]);
    const fetchMock = hangingFetch();
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);
    const startedAt = Date.now();

    const response = await settleWithFakeTimers(
      pool.handleStreamingTranslation(
        'user-budget',
        { ...streamRequest, client_timeout_ms: 60_000 },
        'req-budget'
      ),
      1000,
      70_000
    );

    expect(response.status).toBe(502);
    expect(Date.now() - startedAt).toBe(55_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(spies.timeoutSpy).toHaveBeenCalledWith('stream-a', expect.any(Number), 55_000);
    expect(spies.releaseSpy).toHaveBeenCalledTimes(1);
  });

  it('retries once non-streaming with the 90 s fallback after a streaming rejection and emits one content chunk', async () => {
    setRoutes([makeRoute('stream-a', 1)]);
    const sentBodies: any[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sentBodies.push(body);
      if (body.stream) {
        return new Response(JSON.stringify({ error: { message: 'no streaming here' } }), { status: 400 });
      }
      return jsonCompletion('{"b0":"Fallback"}', { prompt_tokens: 4, completion_tokens: 5, total_tokens: 9 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);

    const response = await pool.handleStreamingTranslation('user-fallback', streamRequest, 'req-fallback', 95_000);
    const events = parseSse(await response.text());

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(streamContent(events)).toBe('{"b0":"Fallback"}');
    const finalChunk = dataChunks(events).at(-1);
    expect(finalChunk.choices[0].finish_reason).toBe('stop');
    expect(finalChunk.usage.total_tokens).toBe(9);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sentBodies[0].stream).toBe(true);
    expect(sentBodies[1].stream).toBe(false);
    expect(spies.commitSpy).toHaveBeenCalledTimes(1);
    expect(spies.tokenSpy).toHaveBeenCalledWith(expect.objectContaining({ id: 'stream-a' }), 9);
  });

  it('bounds the non-streaming fallback by the remaining waterfall budget', async () => {
    vi.useFakeTimers();
    setRoutes([makeRoute('stream-a', 1)]);
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.stream) {
        return Promise.resolve(new Response(JSON.stringify({ error: { message: 'no streaming' } }), { status: 400 }));
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError'))
        );
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);
    const startedAt = Date.now();

    const response = await settleWithFakeTimers(
      pool.handleStreamingTranslation('user-fallback-timeout', streamRequest, 'req-fallback-timeout', 20_000),
      1000,
      30_000
    );

    expect(response.status).toBe(502);
    expect(Date.now() - startedAt).toBe(20_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(spies.timeoutSpy).toHaveBeenCalledWith('stream-a', expect.any(Number), 20_000);
    expect(spies.releaseSpy).toHaveBeenCalledTimes(1);
  });

  it('treats a 200 JSON body for a stream request as a normal one-chunk completion', async () => {
    setRoutes([makeRoute('stream-a', 1)]);
    const fetchMock = vi.fn().mockResolvedValue(jsonCompletion('{"b0":"JsonBody"}'));
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);

    const response = await pool.handleStreamingTranslation('user-json', streamRequest, 'req-json', 95_000);
    const events = parseSse(await response.text());

    expect(streamContent(events)).toBe('{"b0":"JsonBody"}');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(spies.commitSpy).toHaveBeenCalledTimes(1);
  });

  it('closes a committed stream with an SSE error event on a mid-stream failure and releases quota', async () => {
    setRoutes([makeRoute('stream-a', 1), makeRoute('stream-b', 2)]);
    const controlled = controlledSse();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(controlled.stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    );
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);

    const pending = pool.handleStreamingTranslation('user-midfail', streamRequest, 'req-midfail', 95_000);
    controlled.send(chunk({ content: '{"b0":"partial' }));
    const response = await pending;
    controlled.error(new Error('socket reset'));
    const events = parseSse(await response.text());

    expect(response.status).toBe(200);
    expect(streamContent(events)).toBe('{"b0":"partial');
    expect(errorEvents(events)).toEqual([
      expect.objectContaining({ code: 'stream_error' }),
    ]);
    expect(events.some((event) => event.data === '[DONE]')).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(spies.releaseSpy).toHaveBeenCalledTimes(1);
    expect(spies.commitSpy).not.toHaveBeenCalled();
    expect((await pool.getQuota('user-midfail')).remaining).toBe(100);
  });

  it('closes a committed stream on the 30 s idle timeout without failing over', async () => {
    vi.useFakeTimers();
    setRoutes([makeRoute('stream-a', 1), makeRoute('stream-b', 2)]);
    const controlled = controlledSse();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(controlled.stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    );
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);

    const pending = pool.handleStreamingTranslation('user-idle', streamRequest, 'req-idle', 95_000);
    controlled.send(chunk({ content: '{"b0":"slow' }));
    const response = await pending;
    await vi.advanceTimersByTimeAsync(30_000);
    const events = parseSse(await response.text());

    expect(streamContent(events)).toBe('{"b0":"slow');
    expect(errorEvents(events)).toEqual([expect.objectContaining({ code: 'timeout' })]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(spies.releaseSpy).toHaveBeenCalledTimes(1);
    expect(spies.commitSpy).not.toHaveBeenCalled();
  });

  it('aborts the upstream fetch and releases quota when the client disconnects after commit', async () => {
    setRoutes([makeRoute('stream-a', 1)]);
    const controlled = controlledSse();
    let upstreamSignal: AbortSignal | undefined;
    const fetchMock = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      upstreamSignal = init.signal ?? undefined;
      return Promise.resolve(new Response(controlled.stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);

    const pending = pool.handleStreamingTranslation('user-disconnect', streamRequest, 'req-disconnect', 95_000);
    controlled.send(chunk({ content: '{"b0":"first"}' }));
    const response = await pending;
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();

    expect(upstreamSignal?.aborted).toBe(true);
    expect(controlled.cancelled()).toBe(true);
    expect(spies.releaseSpy).toHaveBeenCalledTimes(1);
    expect(spies.commitSpy).not.toHaveBeenCalled();
    expect((await pool.getQuota('user-disconnect')).remaining).toBe(100);
  });

  it('cancels an in-flight pre-commit translation and releases its reservation', async () => {
    setRoutes([makeRoute('stream-a', 1)]);
    const fetchMock = hangingFetch();
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);

    const pending = pool.handleStreamingTranslation('user-precancel', streamRequest, 'req-precancel', 95_000);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const signal = (fetchMock.mock.calls[0][1] as RequestInit).signal!;
    await pool.cancelStreamingTranslation('req-precancel');
    const response = await pending;

    expect(response.status).toBe(499);
    expect(signal.aborted).toBe(true);
    expect(spies.releaseSpy).toHaveBeenCalledTimes(1);
    expect(spies.commitSpy).not.toHaveBeenCalled();
    expect((await pool.getQuota('user-precancel')).remaining).toBe(100);
  });

  it('treats a content_filter finish before commit as a terminal refusal without failing over', async () => {
    setRoutes([makeRoute('stream-a', 1), makeRoute('stream-b', 2)]);
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([
      chunk({}, 'content_filter'),
      '[DONE]',
    ]));
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);

    const response = await pool.handleStreamingTranslation('user-refusal', streamRequest, 'req-refusal', 95_000);

    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toBe('application/json');
    const body = (await response.json()) as any;
    expect(body.error.code).toBe('content_filter');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(spies.refusalSpy).toHaveBeenCalledTimes(1);
    expect(spies.releaseSpy).toHaveBeenCalledTimes(1);
    expect(spies.commitSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['content_filter', 'content_filter'],
    ['length', 'truncated_output'],
  ])('closes a committed stream with an error event on finish_reason %s', async (finishReason, expectedCode) => {
    setRoutes([makeRoute('stream-a', 1), makeRoute('stream-b', 2)]);
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([
      chunk({ content: '{"b0":"partial"}' }, finishReason),
      '[DONE]',
    ]));
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);

    const response = await pool.handleStreamingTranslation('user-finish', streamRequest, 'req-finish', 95_000);
    const events = parseSse(await response.text());

    expect(response.status).toBe(200);
    expect(errorEvents(events)).toEqual([expect.objectContaining({ code: expectedCode })]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(spies.releaseSpy).toHaveBeenCalledTimes(1);
    expect(spies.commitSpy).not.toHaveBeenCalled();
  });

  it('removes finished pre-commit streams from the active-stream map', async () => {
    setRoutes([makeRoute('stream-a', 1)]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'no' } }), { status: 400 })
    ));
    const pool = createPool();

    const response = await pool.handleStreamingTranslation('user-cleanup', streamRequest, 'req-cleanup', 95_000);
    expect(response.status).toBe(502);
    await Promise.resolve();
    expect((pool as any).activeStreams.has('req-cleanup')).toBe(false);
  });

  it('uses the request estimate for quota accounting when the final chunk omits usage', async () => {
    setRoutes([makeRoute('stream-a', 1)]);
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([
      chunk({ content: '{"b0":"NoUsage"}' }, 'stop'),
      '[DONE]',
    ]));
    vi.stubGlobal('fetch', fetchMock);
    const pool = createPool();
    const spies = spyPool(pool);

    const response = await pool.handleStreamingTranslation('user-estimate', streamRequest, 'req-estimate', 95_000);
    await response.text();

    expect(spies.latencySpy).toHaveBeenCalledTimes(1);
    const estimated = spies.latencySpy.mock.calls[0][2];
    expect(spies.latencySpy.mock.calls[0][3]).toBe(estimated);
    expect(estimated).toBeGreaterThan(0);
    expect(spies.tokenSpy).toHaveBeenCalledWith(expect.objectContaining({ id: 'stream-a' }), estimated);
    expect(spies.commitSpy).toHaveBeenCalledTimes(1);
  });
});
