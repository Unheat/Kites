import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CloudflarePoolTimeoutError,
  CloudflareTranslateEngine,
} from './CloudflareTranslateEngine';
import { setOracleDisabledForTests } from './targetLanguageOracle';

const ENDPOINT = 'https://test-worker.dev/v1/chat/completions';
const SSE_HEADERS = { 'content-type': 'text/event-stream; charset=utf-8' };

function chunk(delta: Record<string, unknown>, finishReason: string | null = null, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    id: 'chatcmpl-test',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'pool-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...extra,
  });
}

function sseResponse(events: string[], headers: Record<string, string> = SSE_HEADERS): Response {
  const body = events
    .map((event) => {
      if (event === '') return '';
      if (event.startsWith('data:') || event.startsWith(':') || event.startsWith('event:')) {
        return `${event}\n\n`;
      }
      return `data: ${event}\n\n`;
    })
    .join('');
  return new Response(body, { status: 200, headers });
}

function streamResponse(stream: ReadableStream<Uint8Array>, headers: Record<string, string> = SSE_HEADERS): Response {
  return new Response(stream, { status: 200, headers });
}

function encoder(): TextEncoder {
  return new TextEncoder();
}

/** Creates a controllable SSE stream whose chunks are pushed by the test. */
function controllableStream(): {
  stream: ReadableStream<Uint8Array>;
  send: (text: string) => void;
  close: () => void;
  error: (err: Error) => void;
} {
  const enc = encoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    stream,
    send: (text) => controller.enqueue(enc.encode(text)),
    close: () => controller.close(),
    error: (err) => controller.error(err),
  };
}

async function settleWithFakeTimers<T>(promise: Promise<T>, stepMs = 1000, maxMs = 130_000): Promise<T> {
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

describe('CloudflareTranslateEngine streaming client', () => {
  let engine: CloudflareTranslateEngine;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    setOracleDisabledForTests(true);
    engine = new CloudflareTranslateEngine(ENDPOINT);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('requests stream: true with client_timeout_ms 120000 and accumulates SSE content deltas', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      sseResponse([
        chunk({ role: 'assistant' }),
        chunk({ content: '{"b0":' }),
        chunk({ reasoning_content: 'private thought' }),
        chunk({ content: '"Hello"}' }, 'stop', { usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } }),
        '[DONE]',
      ])
    );
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const result = await (engine as any).requestLlm('prompt');

    expect(result).toBe('{"b0":"Hello"}');
    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(body.stream).toBe(true);
    expect(body.client_timeout_ms).toBe(120_000);
    expect(logSpy.mock.calls.map((call) => String(call[0])).join('\n')).toContain(
      '[CloudflareTranslateEngine] Completed request id=chatcmpl-test model=pool-model'
    );
  });

  it('accepts a 200 JSON body when streaming was requested', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ model: 'json-model', choices: [{ message: { content: '{"b0":"Hi"}' }, finish_reason: 'stop' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    await expect((engine as any).requestLlm('prompt')).resolves.toBe('{"b0":"Hi"}');
  });

  it('handles events and UTF-8 split across network reads, CRLF endings and comments', async () => {
    const enc = encoder();
    const full = `: keep-alive\r\n\r\ndata: ${chunk({ content: '{"b0":"你好"}' })}\r\n\r\ndata: ${chunk({}, 'stop')}\r\n\r\ndata: [DONE]\r\n\r\n`;
    const bytes = enc.encode(full);
    const splitAtChar = enc.encode(full.slice(0, full.indexOf('你'))).length + 1;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 12));
        controller.enqueue(bytes.slice(12, splitAtChar));
        controller.enqueue(bytes.slice(splitAtChar));
        controller.close();
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(streamResponse(stream));

    await expect((engine as any).requestLlm('prompt')).resolves.toBe('{"b0":"你好"}');
  });

  it('accepts EOF without [DONE] when a finish_reason arrived, and ignores trailing events after [DONE]', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        sseResponse([chunk({ content: '{"b0":"A"}' }, 'stop')])
      )
      .mockResolvedValueOnce(
        sseResponse([
          chunk({ content: '{"b0":"B"}' }, 'stop'),
          '[DONE]',
          'event: error\ndata: {"error":{"message":"late"}}',
        ])
      );

    await expect((engine as any).requestLlm('prompt')).resolves.toBe('{"b0":"A"}');
    await expect((engine as any).requestLlm('prompt')).resolves.toBe('{"b0":"B"}');
  });

  it('fails a stream that closes after partial content without retrying or falling back', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      sseResponse([chunk({ content: '{"b0":"Hel' })])
    );

    await expect((engine as any).requestLlm('prompt')).rejects.toThrow('closed before completion');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('fails on an SSE error event without retrying', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        `data: ${chunk({ content: '{"b0":"Hel' })}\n\nevent: error\ndata: {"error":{"message":"Upstream model timed out","code":"timeout"}}\n\n`,
        { status: 200, headers: SSE_HEADERS }
      )
    );

    await expect((engine as any).requestLlm('prompt')).rejects.toThrow('Upstream model timed out');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('fails a stream that carries no content', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      sseResponse([chunk({ role: 'assistant' }), chunk({}, 'stop'), '[DONE]'])
    );

    await expect((engine as any).requestLlm('prompt')).rejects.toThrow(
      'did not contain message content (finish_reason: stop)'
    );
  });

  it('times out at the 100 s first-token window when no chunk arrives', async () => {
    vi.useFakeTimers();
    let aborted = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(((_url: any, init?: any) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      })) as any);

    const pending = (engine as any).requestLlm('prompt');
    const outcome = await settleWithFakeTimers(pending.catch((err: unknown) => err));

    expect(outcome).toBeInstanceOf(CloudflarePoolTimeoutError);
    expect((outcome as CloudflarePoolTimeoutError).bound).toBe('first-token');
    expect((outcome as CloudflarePoolTimeoutError).timeoutMs).toBe(100_000);
    expect(aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not re-arm the 35 s idle window on role-only, usage-only or keep-alive events', async () => {
    vi.useFakeTimers();
    const controlled = controllableStream();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(streamResponse(controlled.stream));

    const pending = (engine as any).requestLlm('prompt').catch((err: unknown) => err);
    controlled.send(`data: ${chunk({ content: '{"b0":' })}\n\n`);
    await vi.advanceTimersByTimeAsync(20_000);
    controlled.send(`: keep-alive\n\ndata: ${chunk({ role: 'assistant' })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1 } })}\n\n`);
    const outcome = await settleWithFakeTimers(pending, 1000, 40_000);

    expect(outcome).toBeInstanceOf(CloudflarePoolTimeoutError);
    expect((outcome as CloudflarePoolTimeoutError).bound).toBe('idle');
    expect((outcome as CloudflarePoolTimeoutError).timeoutMs).toBe(35_000);
  });

  it('counts reasoning and thought deltas as progress and re-arms the idle window', async () => {
    vi.useFakeTimers();
    const controlled = controllableStream();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(streamResponse(controlled.stream));

    const pending = (engine as any).requestLlm('prompt');
    await vi.advanceTimersByTimeAsync(70_000);
    controlled.send(`data: ${chunk({ reasoning_content: 'thinking' })}\n\n`);
    await vi.advanceTimersByTimeAsync(20_000);
    controlled.send(`data: ${chunk({ thought: 'more thinking' })}\n\n`);
    await vi.advanceTimersByTimeAsync(20_000);
    controlled.send(`data: ${chunk({ content: '{"b0":"Ok"}' }, 'stop')}\n\ndata: [DONE]\n\n`);
    controlled.close();

    await expect(pending).resolves.toBe('{"b0":"Ok"}');
  });

  it('times out at the 120 s ceiling even while content keeps arriving', async () => {
    vi.useFakeTimers();
    const controlled = controllableStream();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(streamResponse(controlled.stream));

    const pending = (engine as any).requestLlm('prompt').catch((err: unknown) => err);
    for (let i = 0; i < 13; i++) {
      try {
        controlled.send(`data: ${chunk({ content: 'x' })}\n\n`);
      } catch {
        break;
      }
      await vi.advanceTimersByTimeAsync(10_000);
    }
    const outcome = await pending;

    expect(outcome).toBeInstanceOf(CloudflarePoolTimeoutError);
    expect((outcome as CloudflarePoolTimeoutError).bound).toBe('ceiling');
    expect((outcome as CloudflarePoolTimeoutError).timeoutMs).toBe(120_000);
  });

  it.each(['stream_not_supported', 'invalid_stream'])(
    'retries once non-streaming with legacy bounds when an old Worker rejects streaming (%s)',
    async (code) => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: { message: 'Streaming is not supported', code } }), { status: 400 })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ choices: [{ message: { content: '{"b0":"Legacy"}' }, finish_reason: 'stop' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );

      await expect((engine as any).requestLlm('prompt')).resolves.toBe('{"b0":"Legacy"}');

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const firstBody = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
      const secondBody = JSON.parse(String(fetchSpy.mock.calls[1][1]?.body));
      expect(firstBody.stream).toBe(true);
      expect(firstBody.client_timeout_ms).toBe(120_000);
      expect(secondBody.stream).toBe(false);
      expect(secondBody.client_timeout_ms).toBe(30_000);
      expect(secondBody.messages).toEqual(firstBody.messages);
      expect(secondBody.response_format).toEqual(firstBody.response_format);
    }
  );

  it('times out the legacy fallback at 30 s when the old Worker never answers', async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'Streaming is not supported', code: 'stream_not_supported' } }), { status: 400 })
      )
      .mockImplementationOnce(((_url: any, init?: any) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          );
        })) as any);

    const pending = (engine as any).requestLlm('prompt').catch((err: unknown) => err);
    const outcome = await settleWithFakeTimers(pending, 1000, 40_000);

    expect(outcome).toBeInstanceOf(CloudflarePoolTimeoutError);
    expect((outcome as CloudflarePoolTimeoutError).bound).toBe('legacy');
    expect((outcome as CloudflarePoolTimeoutError).timeoutMs).toBe(30_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not fall back on a non-streaming-rejection error or a mid-stream timeout', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'boom', code: 'internal' } }), { status: 500 }))
      .mockResolvedValueOnce(
        new Response(
          `data: ${chunk({ content: '{"b0":' })}\n\nevent: error\ndata: {"error":{"message":"Upstream model timed out","code":"timeout"}}\n\n`,
          { status: 200, headers: SSE_HEADERS }
        )
      );

    await expect((engine as any).requestLlm('prompt')).rejects.toThrow('Cloudflare translate request failed (500): boom');
    await expect((engine as any).requestLlm('prompt')).rejects.toThrow('Upstream model timed out');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('propagates an external abort as AbortError and clears timers', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const controlled = controllableStream();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(streamResponse(controlled.stream));

    const pending = (engine as any).requestLlm('prompt', undefined, undefined, controller.signal).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort();
    const outcome = await settleWithFakeTimers(pending, 1000, 5000);

    expect(outcome).toMatchObject({ name: 'AbortError' });
    expect(vi.getTimerCount()).toBe(0);
  });
});
