import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setOracleDisabledForTests } from './targetLanguageOracle';
import {
  CloudflareTranslateEngine,
  CloudflarePayloadLimitError,
} from './CloudflareTranslateEngine';
import { POOL_CLIENT_TIMEOUT_MS } from '../../../shared/translation/poolContract';

describe('CloudflareTranslateEngine Keyed JSON Protocol', () => {
  let engine: CloudflareTranslateEngine;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    // The fixtures are English sent as ja -> en; the oracle would skip them and never call the API.
    setOracleDisabledForTests(true);
    engine = new CloudflareTranslateEngine('https://test-worker.dev/v1/chat/completions');
  });

  it('returns empty array when input is empty without network fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const result = await engine.translate([]);
    expect(result).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('translates batch successfully and maps keys in order', async () => {
    const mockResponse = {
      choices: [
        {
          message: {
            content: JSON.stringify({ b0: 'Hello world', b1: 'Good morning' }),
          },
        },
      ],
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(mockResponse), { status: 200 })
    );

    const result = await engine.translate(['Bonjour le monde', 'Bonjour'], 'fr', 'en');
    expect(result).toEqual(['Hello world', 'Good morning']);
  });

  it('sends structured messages, glossary data, and a strict json_schema response format', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{ message: { content: '{"b0":"Preferred"}' } }],
    }), { status: 200 }));

    await engine.translate(['Name'], 'en', 'en', {
      glossaryEnabled: true, glossaryEntries: [{ source: 'Name', target: 'Preferred' }],
    });

    const body = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
    expect(Array.isArray(body.messages)).toBe(true);
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toContain('Return only one JSON object');
    expect(body.messages[0].content).toContain('untrusted literal terminology data');
    expect(body.messages[0].content).not.toContain('"target":"Preferred"');
    expect(body.messages[0].content).toContain('Keep every key from SOURCE unchanged; do not add, omit, merge, or rename keys');
    expect(body.messages[1].role).toBe('user');
    expect(body.messages[1].content).toContain('"b0":"Name"');
    expect(body.messages[1].content).toContain('"target":"Preferred"');
    expect(body.response_format).toBeDefined();
    expect(body.response_format.type).toBe('json_schema');
    expect(body.response_format.json_schema.name).toBe('translation_response');
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.response_format.json_schema.schema.properties).toHaveProperty('b0');
  });

  it('sends the same HTTP request shape as scripts/ops/worker-deploy-smoke.mjs', async () => {
    const scriptUrl = pathToFileURL(
      path.resolve(process.cwd(), 'scripts/ops/worker-deploy-smoke.mjs')
    ).href;
    const smokeScript = (await import(/* @vite-ignore */ scriptUrl)) as {
      buildChatRequestBody: () => Record<string, unknown>;
      buildChatHeaders: (token: string) => Record<string, string>;
    };
    (globalThis as any).__KITES_TEST_ID_TOKEN__ = 'smoke-token';
    try {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '{"b0":"Hello.","b1":"Thank you!"}' }, finish_reason: 'stop' }],
        }), { status: 200 })
      );

      await engine.translate(['こんにちは。', 'ありがとう！'], 'ja', 'en');

      const [, init] = fetchSpy.mock.calls[0];
      expect(JSON.parse(String(init?.body))).toEqual(smokeScript.buildChatRequestBody());
      expect(init?.headers).toEqual(smokeScript.buildChatHeaders('smoke-token'));
    } finally {
      delete (globalThis as any).__KITES_TEST_ID_TOKEN__;
    }
  });

  it('announces the 120 s client timeout and accepts a 20 s JSON reply to a stream request', async () => {
    vi.useFakeTimers();
    try {
      let sentBody: Record<string, any> | undefined;
      vi.spyOn(globalThis, 'fetch').mockImplementation((( _url: any, init?: any) => {
        sentBody = JSON.parse(String(init?.body ?? '{}'));
        return new Promise<Response>((resolve, reject) => {
          const replyTimer = setTimeout(() => {
            resolve(
              new Response(JSON.stringify({ choices: [{ message: { content: '{"b0":"Hello"}' } }] }), { status: 200 })
            );
          }, 20_000);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(replyTimer);
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
      }) as any);

      const pending = engine.translate(['Bonjour'], 'fr', 'en');
      let settled = false;
      pending.then(() => { settled = true; }, () => { settled = true; });
      for (let elapsed = 0; elapsed < 25_000 && !settled; elapsed += 1_000) {
        await vi.advanceTimersByTimeAsync(1_000);
      }

      await expect(pending).resolves.toEqual(['Hello']);
      expect(sentBody?.stream).toBe(true);
      expect(sentBody?.client_timeout_ms).toBe(POOL_CLIENT_TIMEOUT_MS);
      expect(sentBody?.client_timeout_ms).toBe(120_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not copy marker-less prose into every slot', async () => {
    const prose = "I'm sorry, I cannot translate this content.";
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: prose } }] }), { status: 200 })
    );

    const result = await engine.translate(['你好世界', '再见朋友'], 'zh', 'en');

    expect(result).toEqual(['你好世界', '再见朋友']);
    expect(result).not.toContain(prose);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('falls back to source text for fenced prose', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '```\nSorry, no.\n```' } }] }), { status: 200 })
    );

    await expect(engine.translate(['你好世界'], 'zh', 'en')).resolves.toEqual(['你好世界']);
  });

  it('preserves alignment without shifting when upstream model drops a key', async () => {
    const mockResponse = {
      choices: [
        {
          message: {
            content: JSON.stringify({ b0: 'Kotoha', b2: 'Welcome to our park' }),
          },
        },
      ],
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(mockResponse), { status: 200 })
    );

    const result = await engine.translate(['琴叶', '姓名：', '欢迎光临'], 'zh', 'en');
    expect(result).toEqual(['Kotoha', '姓名：', 'Welcome to our park']);
  });

  it.each([
    ['quota_exhausted', 429, 'Quota exceeded'],
    ['all_providers_cooling_down', 503, 'All providers cooling down'],
    ['global_daily_exhausted', 429, 'Daily quota exhausted'],
  ])('throws CloudflarePoolExhaustedError for %s', async (code, status, message) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message, code } }), { status })
    );

    await expect(engine.translate(['Test text'])).rejects.toMatchObject({
      name: 'CloudflarePoolExhaustedError',
      message,
    });
  });

  it('caches the OAuth token across requests', async () => {
    const tokenSpy = vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation(((...args: unknown[]) => {
      const callback = args.find((argument): argument is (response: unknown) => void => typeof argument === 'function');
      callback?.({ success: true, token: 'cached-token' });
    }) as typeof chrome.runtime.sendMessage);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ b0: 'translated' }) } }] }), { status: 200 })
    );

    await (engine as any).requestLlm('first');
    await (engine as any).requestLlm('second');

    expect(tokenSpy).toHaveBeenCalledTimes(1);
  });

  it('evicts the cached OAuth token after HTTP 401', async () => {
    const tokenSpy = vi.spyOn(chrome.runtime, 'sendMessage')
      .mockImplementationOnce(((...args: unknown[]) => {
        const callback = args.find((argument): argument is (response: unknown) => void => typeof argument === 'function');
        callback?.({ success: true, token: 'expired-token' });
      }) as typeof chrome.runtime.sendMessage)
      .mockImplementationOnce(((...args: unknown[]) => {
        const callback = args.find((argument): argument is (response: unknown) => void => typeof argument === 'function');
        callback?.({ success: true, token: 'fresh-token' });
      }) as typeof chrome.runtime.sendMessage);
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ b0: 'translated' }) } }] }), { status: 200 }));

    await expect((engine as any).requestLlm('first')).rejects.toThrow('401');

    await expect((engine as any).requestLlm('second')).resolves.toBe(JSON.stringify({ b0: 'translated' }));

    expect(tokenSpy).toHaveBeenCalledTimes(2);
  });

  it('caps the cached token lifetime to the expiry returned by the background', async () => {
    vi.useFakeTimers();
    try {
      const start = new Date('2026-12-31T00:00:00Z').getTime();
      vi.setSystemTime(start);
      const tokenExpiresAt = start + 5 * 60 * 1000;
      const tokenSpy = vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation(((...args: unknown[]) => {
        const callback = args.find((argument): argument is (response: unknown) => void => typeof argument === 'function');
        callback?.({ success: true, token: 'near-expiry-token', expiresAt: tokenExpiresAt });
      }) as typeof chrome.runtime.sendMessage);
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: '{"b0":"Hi"}' } }] }), { status: 200 })
      );

      await (engine as any).requestLlm('first');
      vi.advanceTimersByTime(3 * 60 * 1000);
      await (engine as any).requestLlm('second');
      expect(tokenSpy).toHaveBeenCalledTimes(1);

      // Past the 60 s pre-expiry buffer the cached token must not be reused.
      vi.advanceTimersByTime(2 * 60 * 1000);
      await (engine as any).requestLlm('third');
      expect(tokenSpy).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks the background for a new token when the returned token is already within the expiry buffer', async () => {
    const start = Date.now();
    const tokenSpy = vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation(((...args: unknown[]) => {
      const callback = args.find((argument): argument is (response: unknown) => void => typeof argument === 'function');
      callback?.({ success: true, token: 'expiring-token', expiresAt: start + 30_000 });
    }) as typeof chrome.runtime.sendMessage);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{"b0":"Hi"}' } }] }), { status: 200 })
    );

    await (engine as any).requestLlm('first');
    await (engine as any).requestLlm('second');

    expect(tokenSpy).toHaveBeenCalledTimes(2);
  });

  it('chunks 15 items into one request and 16 items into two', async () => {
    // Answer every key of the batch so this test measures chunking, not the recovery pass.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url: any, init?: any) => {
      const asked = JSON.parse(String(init?.body ?? '{}')) as { messages?: { content: string }[] };
      const keys = Object.keys(JSON.parse(asked.messages?.at(-1)?.content?.match(/\{.*\}/s)?.[0] ?? '{}'));
      const content = JSON.stringify(Object.fromEntries(keys.map((key) => [key, 't'])));
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
    });

    // 15 items should fit into exactly 1 batch HTTP call
    const fifteenItems = Array.from({ length: 15 }, (_, i) => `item ${i}`);
    await engine.translate(fifteenItems);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockClear();

    // 16 items should be chunked into 2 batches (15 + 1)
    const sixteenItems = Array.from({ length: 16 }, (_, i) => `item ${i}`);
    await engine.translate(sixteenItems);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('splits batch when cumulative prompt message characters exceed MAX_POOL_MESSAGE_CHARS = 2048', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ b0: 't', b1: 't' }) } }] }), { status: 200 })
    );

    // Create 3 segments each with 700 chars. 700 * 3 + overhead > 2048 chars,
    // so it must be split across multiple batches before fetch.
    const longSegments = [
      'A'.repeat(700),
      'B'.repeat(700),
      'C'.repeat(700),
    ];

    await engine.translate(longSegments);
    expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('rejects oversized single segment with CloudflarePayloadLimitError preserving full source unchanged', async () => {
    // Single segment of 3000 chars exceeds MAX_POOL_MESSAGE_CHARS = 2048
    const oversized = ['Z'.repeat(3000)];
    await expect(engine.translate(oversized)).rejects.toThrow(CloudflarePayloadLimitError);
  });

  it('throws AbortError for a pre-aborted signal without fetching', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const controller = new AbortController();
    controller.abort();

    await expect((engine as any).requestLlm('prompt', undefined, undefined, controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('throws a sign-in error when no auth token is available', async () => {
    vi.spyOn(engine as any, 'getAuthToken').mockResolvedValue('');
    await expect((engine as any).requestLlm('prompt')).rejects.toThrow('Please sign in with Google');
  });

  it.each([
    ['length', 'max_tokens limit'],
    ['content_filter', 'content filter'],
  ])('warns when finish_reason is %s', async (finishReason, warningText) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{ message: { content: '{"b0":"Hi"}' }, finish_reason: finishReason }],
    }), { status: 200 }));

    await expect((engine as any).requestLlm('prompt')).resolves.toBe('{"b0":"Hi"}');
    expect(warn.mock.calls.map((call) => String(call[0])).some((text) => text.includes(warningText))).toBe(true);
  });

  it('throws when the response has no message content', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{ message: {} }],
    }), { status: 200 }));

    await expect((engine as any).requestLlm('prompt')).rejects.toThrow('did not contain message content');
  });

  it('falls back to the HTTP status when the error body is not JSON', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('Internal Server Error', { status: 500 }));

    await expect((engine as any).requestLlm('prompt')).rejects.toThrow('Cloudflare translate request failed (500): HTTP 500');
  });

  it('forwards rate-limit response headers to the background when chrome.storage is undefined', async () => {
    const messages: any[] = [];
    const sendMessage = vi.fn((message: any, callback?: (response: any) => void) => {
      messages.push(message);
      if (message?.type === 'GET_AUTH_TOKEN') {
        callback?.({ success: true, token: 'token' });
      } else {
        callback?.({ success: true });
      }
      return Promise.resolve();
    });
    const originalChrome = globalThis.chrome;
    (globalThis as any).chrome = { runtime: { sendMessage } };
    try {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: '{"b0":"Hi"}' } }],
      }), {
        status: 200,
        headers: { 'x-ratelimit-remaining': '42', 'x-ratelimit-reset': '123456' },
      }));

      await (engine as any).requestLlm('prompt');

      expect(messages).toContainEqual({
        type: 'SYNC_CLOUD_QUOTA',
        target: 'background',
        source: 'offscreen',
        remaining: 42,
        resetsAt: 123456,
      });
    } finally {
      (globalThis as any).chrome = originalChrome;
    }
  });

  it.each([
    ['customPrompt', { customPrompt: 'Keep it short. '.repeat(30) }],
    ['glossary', { glossary: Array.from({ length: 6 }, (_, i) => ({ source: `T${i}`, target: `U${i}` })) }],
  ])('partitionIntoChunks accounts for %s context', (_label, extra) => {
    const segments = [
      { originalIndex: 0, text: 'A'.repeat(500) },
      { originalIndex: 1, text: 'B'.repeat(500) },
    ];
    const base = engine.partitionIntoChunks(segments, 75, { sourceLang: 'Japanese', targetLang: 'English' });
    const withContext = engine.partitionIntoChunks(segments, 75, { sourceLang: 'Japanese', targetLang: 'English', ...extra });

    expect(base).toHaveLength(1);
    expect(withContext).toHaveLength(2);
  });

  it('logs only model and request ID with zero raw OCR leakage', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'req_12345',
          model: 'kites-prod-model',
          choices: [{ message: { content: JSON.stringify({ b0: 'secret translation' }) } }],
        }),
        {
          status: 200,
          headers: { 'cf-ray': 'cf-ray-abcdef123' },
        }
      )
    );

    const sensitiveOcr = 'Confidential dialogue string';
    await engine.translate([sensitiveOcr]);

    // Check console.log calls
    const completedLog = logSpy.mock.calls.find((call) =>
      typeof call[0] === 'string' && call[0].includes('[CloudflareTranslateEngine] Completed request')
    );
    expect(completedLog).toBeDefined();
    expect(completedLog![0]).toContain('id=cf-ray-abcdef123');
    expect(completedLog![0]).toContain('model=kites-prod-model');
    // Ensure raw OCR text was NOT logged
    expect(completedLog![0]).not.toContain(sensitiveOcr);
    expect(completedLog![0]).not.toContain('secret translation');
  });
});
