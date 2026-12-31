import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildStructuredChatBody,
  CustomApiHttpError,
  isStreamingRejectionStatus,
  parseStructuredChatReply,
  parseStructuredChatStream,
  requestStructuredChatCompletion,
  StreamingUnsupportedError,
  StructuredOutputUnsupportedError,
  type StructuredChatRequest,
} from './structuredOutputClient';

const keyedSchema = {
  type: 'object',
  properties: { b0: { type: 'string' } },
  required: ['b0'],
  additionalProperties: false,
};

/**
 * Builds a complete structured request fixture.
 *
 * @param overrides - Request fields to replace.
 * @returns A request ready to hand to the transport.
 */
function createRequest(overrides: Partial<StructuredChatRequest> = {}): StructuredChatRequest {
  return {
    root: 'https://api.groq.com/openai/v1',
    apiKey: 'secret',
    model: 'llama-test',
    messages: [{ role: 'user', content: 'SOURCE:\n{"b0":"hello"}' }],
    mode: 'json-schema',
    schema: keyedSchema,
    maxTokens: 4096,
    requireSchemaParameters: false,
    ...overrides,
  };
}

/**
 * Creates a JSON response with a selected status.
 *
 * @param payload - Body returned by the endpoint.
 * @param status - HTTP status code.
 * @returns A fetch-compatible response.
 */
function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Creates an SSE response from raw event data payloads.
 *
 * @param events - `data:` payloads in arrival order.
 * @returns A fetch-compatible event-stream response.
 */
function sseResponse(events: string[]): Response {
  return new Response(events.map((event) => `data: ${event}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

/**
 * Builds the SSE chunks an OpenAI-compatible endpoint emits for one streamed answer.
 *
 * @param content - Assistant content to split across deltas.
 * @param finishReason - Finish reason carried by the final chunk.
 * @returns Raw `data:` payloads ending with `[DONE]`.
 */
function streamedAnswer(content: string, finishReason = 'stop'): string[] {
  const midpoint = Math.max(1, Math.floor(content.length / 2));
  return [
    JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }),
    JSON.stringify({ choices: [{ index: 0, delta: { content: content.slice(0, midpoint) }, finish_reason: null }] }),
    JSON.stringify({ choices: [{ index: 0, delta: { content: content.slice(midpoint) }, finish_reason: finishReason }] }),
    '[DONE]',
  ];
}

/** Minimal successful chat-completions body matching the keyed protocol. */
const successReply = {
  id: 'chatcmpl-1',
  choices: [{ index: 0, message: { role: 'assistant', content: '{"b0":"bonjour"}' }, finish_reason: 'stop' }],
};

/**
 * Starts a throwaway chat-completions endpoint on an ephemeral localhost port, so the transport
 * is exercised through real sockets instead of a mocked `fetch`.
 *
 * @param status - HTTP status the endpoint answers with.
 * @param reply - Body the endpoint answers with; objects are JSON-encoded.
 * @param contentType - Response content type.
 * @returns The API root, every request it received, and a closer.
 */
async function startLocalEndpoint(
  status: number,
  reply: unknown,
  contentType = 'application/json'
): Promise<{
  root: string;
  received: Array<{ url: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }>;
  close: () => Promise<void>;
}> {
  const received: Array<{ url: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }> = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      received.push({
        url: request.url ?? '',
        headers: request.headers,
        body: raw ? JSON.parse(raw) as Record<string, unknown> : {},
      });
      response.writeHead(status, { 'content-type': contentType });
      response.end(typeof reply === 'string' ? reply : JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    root: `http://localhost:${port}/v1`,
    received,
    close: () => new Promise((resolve) => {
      // undici keeps sockets alive, so drop them before waiting for the handle to release.
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

describe('structuredOutputClient', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('serializes a bare json_object response_format', () => {
    const body = buildStructuredChatBody(createRequest({ mode: 'json-object' }));
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('requests streaming by default and disables it only when asked', () => {
    expect(buildStructuredChatBody(createRequest()).stream).toBe(true);
    expect(buildStructuredChatBody(createRequest({ stream: false })).stream).toBe(false);
  });

  it('omits response_format and the token ceiling when nothing can be sent', () => {
    const body = buildStructuredChatBody(createRequest({ mode: 'prompt-only', maxTokens: undefined }));
    expect(body).not.toHaveProperty('response_format');
    expect(body).not.toHaveProperty('max_tokens');
  });

  it('asks OpenRouter to require downstream schema parameters only for schema requests', () => {
    const schemaBody = buildStructuredChatBody(
      createRequest({ root: 'https://openrouter.ai/api/v1', requireSchemaParameters: true })
    );
    expect(schemaBody.provider).toEqual({ require_parameters: true });

    const objectBody = buildStructuredChatBody(
      createRequest({ mode: 'json-object', requireSchemaParameters: true })
    );
    expect(objectBody).not.toHaveProperty('provider');
  });

  it('carries non-400 statuses on the thrown error so retries can classify them', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: { message: 'upstream down' } }, 503));

    const error = await requestStructuredChatCompletion(createRequest()).catch((caught) => caught);
    expect(error).toBeInstanceOf(CustomApiHttpError);
    expect((error as CustomApiHttpError).status).toBe(503);
    expect((error as Error).message).toContain('upstream down');
  });

  it('rejects a non-SSE reply without assistant content instead of returning an empty batch', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }] })
    );

    await expect(requestStructuredChatCompletion(createRequest())).rejects.toThrow(/did not contain message content/);
  });

  it('rejects a non-JSON response body', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>gateway</html>', { status: 200 }));

    await expect(requestStructuredChatCompletion(createRequest())).rejects.toThrow(/not valid JSON/);
  });

  it('posts the strict schema to the resolved root and parses the SSE reply', async () => {
    const endpoint = await startLocalEndpoint(200, streamedAnswer('{"b0":"bonjour"}').map((event) => `data: ${event}\n\n`).join(''), 'text/event-stream');
    try {
      const reply = await requestStructuredChatCompletion(createRequest({ root: endpoint.root }));

      expect(reply).toEqual({ text: '{"b0":"bonjour"}', finishReason: 'stop' });
      expect(endpoint.received).toHaveLength(1);
      expect(endpoint.received[0].url).toBe('/v1/chat/completions');
      expect(endpoint.received[0].headers.authorization).toBe('Bearer secret');
      expect(endpoint.received[0].body).toEqual({
        model: 'llama-test',
        messages: [{ role: 'user', content: 'SOURCE:\n{"b0":"hello"}' }],
        stream: true,
        max_tokens: 4096,
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'translation_response', strict: true, schema: keyedSchema },
        },
      });
    } finally {
      await endpoint.close();
    }
  });

  it('parses a non-streaming JSON completion when stream is disabled', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(successReply));

    const reply = await requestStructuredChatCompletion(createRequest({ stream: false }));

    expect(reply).toEqual({ text: '{"b0":"bonjour"}', finishReason: 'stop' });
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string).stream).toBe(false);
  });

  it('accumulates delta content across SSE chunks and ignores non-content events', async () => {
    const onProgress = vi.fn();
    const body = [
      ': OPENROUTER PROCESSING',
      '',
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })}`,
      '',
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: 'thinking' }, finish_reason: null }] })}`,
      '',
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '{"b0":' }, finish_reason: null }] })}`,
      '',
      `data: ${JSON.stringify({ choices: [], usage: { completion_tokens: 3 } })}`,
      '',
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '"bonjour"}' }, finish_reason: 'stop' }] })}`,
      '',
      'data: [DONE]',
      '',
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'trailing' } }] })}`,
      '',
    ].join('\n');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    );

    const reply = await requestStructuredChatCompletion(createRequest({ onProgress }));

    expect(reply).toEqual({ text: '{"b0":"bonjour"}', finishReason: 'stop' });
    // Reasoning delta + two content deltas are progress; role-only, usage-only and [DONE] are not.
    expect(onProgress).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string).stream).toBe(true);
  });

  it('reads CR-only SSE line endings', async () => {
    const response = new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: '{"b0":"bonjour"}' }, finish_reason: 'stop' }] })}\r\rdata: [DONE]\r\r`,
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    );

    await expect(parseStructuredChatStream(response.body!)).resolves.toEqual({
      text: '{"b0":"bonjour"}',
      finishReason: 'stop',
    });
  });

  it('handles a CRLF split across network chunks', async () => {
    const encoder = new TextEncoder();
    const event = `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}`;
    const payload = `${event}\r\n\r\ndata: [DONE]\r\n\r\n`;
    const split = encoder.encode(`${event}\r`).length;
    const bytes = encoder.encode(payload);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, split));
        controller.enqueue(bytes.slice(split));
        controller.close();
      },
    });

    await expect(parseStructuredChatStream(stream)).resolves.toEqual({ text: 'ok', finishReason: 'stop' });
  });

  it('reads CRLF-delimited SSE lines and defaults a missing finish_reason to unknown', async () => {
    const response = new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: '{"b0":"bonjour"}' } }] })}\r\n\r\ndata: [DONE]\r\n\r\n`,
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    );

    await expect(parseStructuredChatStream(response.body!)).resolves.toEqual({
      text: '{"b0":"bonjour"}',
      finishReason: 'unknown',
    });
  });

  it('rejects a malformed SSE data chunk', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse(['{"choices":', '[DONE]']));

    await expect(requestStructuredChatCompletion(createRequest())).rejects.toThrow(/malformed chunk/);
  });

  it('rejects an SSE stream that carries no content', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      sseResponse([
        JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] }),
        JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] }),
        '[DONE]',
      ])
    );

    await expect(requestStructuredChatCompletion(createRequest())).rejects.toThrow(
      /did not contain message content \(finish_reason: length\)/
    );
  });

  it('propagates a mid-stream failure after content arrived', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content: '{"b0":' } }] })}\n\n`
          )
        );
        controller.error(new Error('socket reset'));
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    );

    await expect(requestStructuredChatCompletion(createRequest())).rejects.toThrow('socket reset');
  });

  it('treats a 200 JSON completion on a stream request as a normal completion', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(successReply));

    const reply = await requestStructuredChatCompletion(createRequest());

    expect(reply).toEqual({ text: '{"b0":"bonjour"}', finishReason: 'stop' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string).stream).toBe(true);
  });

  it('parses multi-line data events, fields without a space, CRLF and ignored SSE fields', async () => {
    const onProgress = vi.fn();
    const pretty = JSON.stringify(
      { choices: [{ index: 0, delta: { content: '{"b0":"bonjour"}' }, finish_reason: 'stop' }] },
      null,
      2
    ).split('\n');
    const body = [
      '\uFEFF: keep-alive',
      'event: message',
      'id: 1',
      ...pretty.map((line, index) => `${index === 0 ? 'data:' : 'data: '}${line}`),
      '',
      'event: done',
      'data:[DONE]',
      '',
    ].join('\r\n');
    const stream = new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }).body!;

    await expect(parseStructuredChatStream(stream, onProgress)).resolves.toEqual({
      text: '{"b0":"bonjour"}',
      finishReason: 'stop',
    });
    expect(onProgress).toHaveBeenCalledTimes(1);
  });

  it('reassembles a line and a multi-byte UTF-8 character split across network chunks', async () => {
    const encoder = new TextEncoder();
    const payload =
      `data: ${JSON.stringify({ choices: [{ delta: { content: '你好' }, finish_reason: 'stop' }] })}\n\n` +
      'data: [DONE]\n\n';
    const bytes = encoder.encode(payload);
    const multiByteStart = encoder.encode(payload.slice(0, payload.indexOf('你'))).length;
    const splitPoints = [12, multiByteStart + 1, bytes.length - 4];
    const chunks: Uint8Array[] = [];
    let cursor = 0;
    for (const point of splitPoints) {
      chunks.push(bytes.slice(cursor, point));
      cursor = point;
    }
    chunks.push(bytes.slice(cursor));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });

    await expect(parseStructuredChatStream(stream)).resolves.toEqual({ text: '你好', finishReason: 'stop' });
  });

  it('returns accumulated content when the stream closes without [DONE] or a trailing blank line', async () => {
    const response = new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: '{"b0":' }, finish_reason: null }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ delta: { content: '"bonjour"}' }, finish_reason: 'stop' }] })}`,
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    );

    await expect(parseStructuredChatStream(response.body!)).resolves.toEqual({
      text: '{"b0":"bonjour"}',
      finishReason: 'stop',
    });
  });

  it('returns partial content when the stream closes mid-answer', async () => {
    const response = new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: '{"b0":"bon' }, finish_reason: null }] })}\n\n`,
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    );

    await expect(parseStructuredChatStream(response.body!)).resolves.toEqual({
      text: '{"b0":"bon',
      finishReason: 'unknown',
    });
  });

  it('reports progress for a populated reasoning field when reasoning_content is empty', async () => {
    const onProgress = vi.fn();
    const events = [
      JSON.stringify({ choices: [{ delta: { reasoning_content: '', reasoning: 'thinking' }, finish_reason: null }] }),
      JSON.stringify({ choices: [{ delta: { reasoning_content: 'more', reasoning: '' }, finish_reason: null }] }),
      JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
      '[DONE]',
    ];
    const body = events.map((event) => `data: ${event}\n\n`).join('');

    const reply = await parseStructuredChatStream(
      new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }).body!,
      onProgress
    );

    expect(reply.text).toBe('ok');
    expect(onProgress).toHaveBeenCalledTimes(3);
  });

  it('does not report progress for empty, role-only, usage-only or comment events', async () => {
    const onProgress = vi.fn();
    const events = [
      JSON.stringify({ choices: [{ delta: { role: 'assistant', content: '' } }] }),
      JSON.stringify({ choices: [{ delta: { content: '', reasoning_content: '', reasoning: '' } }] }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: null }] }),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 1 } }),
      JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
      '[DONE]',
    ];
    const body = [': ping\n', ...events.map((event) => `data: ${event}\n\n`)].join('');

    const reply = await parseStructuredChatStream(
      new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }).body!,
      onProgress
    );

    expect(reply.text).toBe('ok');
    expect(onProgress).toHaveBeenCalledTimes(1);
  });

  it.each([400, 404, 422, 501])('classifies HTTP %i on a stream request as a streaming rejection', async (status) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: { message: 'no streaming here' } }, status));

    const error = await requestStructuredChatCompletion(createRequest()).catch((caught) => caught);

    expect(error).toBeInstanceOf(StreamingUnsupportedError);
    expect((error as StreamingUnsupportedError).httpStatus).toBe(status);
    expect(isStreamingRejectionStatus(status)).toBe(true);
  });

  it('classifies a real HTTP 400 rejection from a live endpoint on the non-streaming path', async () => {
    const endpoint = await startLocalEndpoint(400, { error: { message: 'This response_format type is unavailable now' } });
    try {
      const error = await requestStructuredChatCompletion(
        createRequest({ root: endpoint.root, stream: false })
      ).catch((caught) => caught);

      expect(error).toBeInstanceOf(StructuredOutputUnsupportedError);
      expect((error as Error).message).toContain('response_format type is unavailable');
    } finally {
      await endpoint.close();
    }
  });

  it.each([
    ['null payload', null, /not a JSON object/],
    ['array payload', [], /not a JSON object/],
    ['empty choices', { choices: [] }, /no completion choices/],
    ['non-string content', { choices: [{ message: { content: 42 }, finish_reason: 'stop' }] }, /did not contain message content/],
  ])('rejects a reply with %s', (_label, payload, message) => {
    expect(() => parseStructuredChatReply(payload)).toThrow(message);
  });

  it('parses a valid reply', () => {
    expect(parseStructuredChatReply(successReply)).toEqual({ text: '{"b0":"bonjour"}', finishReason: 'stop' });
  });

  it('defaults a missing finish_reason to unknown', () => {
    expect(parseStructuredChatReply({ choices: [{ message: { content: '{"b0":"bonjour"}' } }] })).toEqual({
      text: '{"b0":"bonjour"}',
      finishReason: 'unknown',
    });
  });

  it('throws for an unsupported structured output mode', () => {
    expect(() => buildStructuredChatBody(createRequest({ mode: 'bogus' as any }))).toThrow(
      /Unsupported structured output mode: bogus/
    );
  });

  it('includes a zero token ceiling instead of omitting it', () => {
    const body = buildStructuredChatBody(createRequest({ maxTokens: 0 }));
    expect(body.max_tokens).toBe(0);
  });

  it('forwards the caller abort signal to fetch', async () => {
    const controller = new AbortController();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse(streamedAnswer('{"b0":"bonjour"}')));

    await requestStructuredChatCompletion(createRequest({ signal: controller.signal }));

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.groq.com/openai/v1/chat/completions',
      expect.objectContaining({ signal: controller.signal })
    );
  });

  it('clips a non-JSON error body to 300 characters', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('x'.repeat(400), { status: 500 }));

    const error = await requestStructuredChatCompletion(createRequest()).catch((caught) => caught);

    expect(error).toBeInstanceOf(CustomApiHttpError);
    expect((error as Error).message).toBe(`Custom API request failed (500): ${'x'.repeat(300)}`);
  });

  it('falls back to the status text when the error body cannot be read', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      text: () => Promise.reject(new Error('stream broken')),
    } as unknown as Response);

    const error = await requestStructuredChatCompletion(createRequest()).catch((caught) => caught);

    expect(error).toBeInstanceOf(CustomApiHttpError);
    expect((error as Error).message).toBe('Custom API request failed (502): Bad Gateway');
  });
});
