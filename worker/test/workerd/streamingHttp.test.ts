import { describe, expect, it } from 'vitest';
import {
  EXTENSION_STREAM_CHAT_REQUEST,
  EXTENSION_SUCCESS_CONTENT,
  clientIp,
  createOutboundStub,
  createWorkerHarness,
  getQuotaHttp,
  postExtensionChat,
  readJsonBody,
} from './harness';
import type { QuotaResponseBody } from './harness';

/** Parses an SSE body into its `data:` payload strings. */
function parseSseData(body: string): string[] {
  return body
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim());
}

describe('Worker streaming path in workerd', () => {
  it('streams OpenAI-compatible SSE chunks and commits quota on success', async () => {
    const providerBodies: any[] = [];
    const mf = await createWorkerHarness({
      bindings: { GROQ_API_KEY: 'test-groq-key' },
      outboundService: createOutboundStub({
        providerStream: true,
        onProviderBody: (body) => providerBodies.push(body),
      }),
    });
    try {
      const response = await postExtensionChat(mf, {
        userKey: 'stream-user',
        clientIp: clientIp(1),
        body: EXTENSION_STREAM_CHAT_REQUEST,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-ratelimit-remaining')).toBe('99');
      expect(response.headers.get('x-provider')).toBe('groq-gpt-oss-120b');

      const events = parseSseData(await response.text());
      expect(events.at(-1)).toBe('[DONE]');
      const chunks = events.slice(0, -1).map((payload) => JSON.parse(payload));
      const content = chunks
        .map((chunk) => chunk.choices?.[0]?.delta?.content ?? '')
        .join('');
      expect(content).toBe(EXTENSION_SUCCESS_CONTENT);
      const finalChunk = chunks.at(-1);
      expect(finalChunk.choices[0].finish_reason).toBe('stop');
      expect(finalChunk.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });

      expect(providerBodies[0].stream).toBe(true);

      const quota = await getQuotaHttp(mf, { userKey: 'stream-user', clientIp: clientIp(2) });
      expect((await readJsonBody<QuotaResponseBody>(quota)).remaining).toBe(99);
    } finally {
      await mf.dispose();
    }
  });

  it('keeps the legacy JSON path for requests without stream: true', async () => {
    const mf = await createWorkerHarness({
      bindings: { GROQ_API_KEY: 'test-groq-key' },
      outboundService: createOutboundStub({ providerStream: true }),
    });
    try {
      const response = await postExtensionChat(mf, {
        userKey: 'legacy-user',
        clientIp: clientIp(3),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/json');
      const body = (await response.json()) as any;
      expect(body.object).toBe('chat.completion');
      expect(body.choices[0].message.content).toBe(EXTENSION_SUCCESS_CONTENT);
    } finally {
      await mf.dispose();
    }
  });

  it('returns a clean JSON all-providers error when streaming fails before any chunk', async () => {
    const mf = await createWorkerHarness({
      bindings: { GROQ_API_KEY: 'test-groq-key' },
      outboundService: (request) => {
        if (request.url.startsWith('https://oauth2.googleapis.com/tokeninfo')) {
          const token = new URL(request.url).searchParams.get('access_token') ?? '';
          const userKey = token.startsWith('ya29.workerd-test-')
            ? token.slice('ya29.workerd-test-'.length)
            : '';
          return new Response(
            JSON.stringify({ sub: userKey, aud: 'test-client-id.apps.googleusercontent.com', expires_in: 3600 }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ error: { message: 'bad request' } }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        );
      },
    });
    try {
      const response = await postExtensionChat(mf, {
        userKey: 'stream-fail-user',
        clientIp: clientIp(4),
        body: EXTENSION_STREAM_CHAT_REQUEST,
      });
      expect(response.status).toBe(502);
      expect(response.headers.get('content-type')).toBe('application/json');
      const body = (await response.json()) as any;
      expect(body.error.code).toBe('all_providers_cooling_down');
    } finally {
      await mf.dispose();
    }
  });
});
