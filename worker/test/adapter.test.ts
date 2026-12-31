import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { executeGemini } from '../src/adapters/gemini';
import { executeOpenAICompatible, parseRetryAfter } from '../src/adapters/openai-compatible';
import { executeWorkersAI, resetWorkersAiInFlightForTesting, getActiveWorkersAiInFlight } from '../src/adapters/workers-ai';
import { ProviderRouteConfig } from '../src/config/providers';
import { OpenAIChatRequest } from '../src/types';

/** Stubs fetch to return a 200 body that emits one chunk, then aborts when the adapter timer fires. */
function stubBodyReadAbort(): void {
  globalThis.fetch = vi.fn().mockImplementation((_url: string, init: any) => {
    const signal: AbortSignal = init.signal;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"partial":'));
        signal.addEventListener('abort', () => {
          controller.error(new DOMException('The operation was aborted.', 'AbortError'));
        });
      },
    });
    return Promise.resolve(new Response(stream, { status: 200 }));
  });
}

describe('Adapter Suite: Retry-After and Payload Parsing', () => {
  it('parses delta-seconds Retry-After headers', () => {
    expect(parseRetryAfter('120')).toBe(120);
    expect(parseRetryAfter('5')).toBe(5);
    expect(parseRetryAfter('0')).toBeUndefined();
    expect(parseRetryAfter('-1')).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('')).toBeUndefined();
  });

  it('parses HTTP-date Retry-After headers', () => {
    const futureDate = new Date(Date.now() + 45_000).toUTCString();
    const diff = parseRetryAfter(futureDate);
    expect(diff).toBeGreaterThan(40);
    expect(diff).toBeLessThanOrEqual(46);
  });
});

describe('Gemini Adapter Unit Tests', () => {
  const geminiRoute: ProviderRouteConfig = {
    id: 'gemma-4-26b',
    name: 'Gemma 4 26B',
    enabled: true,
    priority: 5,
    qualityTier: 'high',
    type: 'gemini',
    modelName: 'gemma-4-26b-a4b-it',
    apiKeyEnvVar: 'GEMINI_API_KEY',
    defaultTimeoutMs: 3000,
    outputCapability: 'prompt-only',
    verificationEvidence: 'documented',
  };

  const sampleRequest: OpenAIChatRequest = {
    model: 'kites',
    messages: [
      { role: 'system', content: 'Translate SOURCE.' },
      { role: 'user', content: 'SOURCE:\n{"b0":"こんにちは"}' },
    ],
  };

  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('sends x-goog-api-key header and keeps systemInstruction', async () => {
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: any = null;

    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      capturedHeaders = init.headers;
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: '{"b0":"Hello"}' }] },
              finishReason: 'STOP',
            },
          ],
        }),
        { status: 200 }
      );
    });

    const res = await executeGemini(geminiRoute, sampleRequest, 'secret-api-key', 2000);
    expect(res.success).toBe(true);
    expect(capturedHeaders['x-goog-api-key']).toBe('secret-api-key');
    expect(capturedBody.systemInstruction.parts[0].text).toBe('Translate SOURCE.');
  });

  it('configures responseMimeType and responseJsonSchema when route has json-schema capability', async () => {
    const schemaRoute: ProviderRouteConfig = {
      ...geminiRoute,
      outputCapability: 'json-schema',
    };
    const structuredRequest: OpenAIChatRequest = {
      ...sampleRequest,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'translation_response',
          strict: true,
          schema: { type: 'object', properties: { b0: { type: 'string' } } },
        },
      },
    };

    let capturedBody: any = null;
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init: any) => {
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: '{"b0":"Hello"}' }] },
              finishReason: 'STOP',
            },
          ],
        }),
        { status: 200 }
      );
    });

    const res = await executeGemini(schemaRoute, structuredRequest, 'secret-api-key', 2000);
    expect(res.success).toBe(true);
    expect(capturedBody.generationConfig.responseMimeType).toBe('application/json');
    expect(capturedBody.generationConfig.responseJsonSchema).toEqual({
      type: 'object',
      properties: { b0: { type: 'string' } },
    });
    expect(capturedBody.generationConfig).not.toHaveProperty('responseSchema');
  });

  it('detects promptFeedback safety block reason as terminal refusal', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          promptFeedback: { blockReason: 'SAFETY' },
        }),
        { status: 200 }
      );
    });

    const res = await executeGemini(geminiRoute, sampleRequest, 'key', 2000);
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(400);
    expect(res.isTerminalRefusal).toBe(true);
    expect(res.error).toBe('Generation refused by safety policy');
    expect(res.error).not.toContain('SAFETY');
  });

  it('returns a generic message for candidate content safety refusals', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          candidates: [{ finishReason: 'SAFETY' }],
        }),
        { status: 200 }
      );
    });

    const res = await executeGemini(geminiRoute, sampleRequest, 'key', 2000);
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(400);
    expect(res.isTerminalRefusal).toBe(true);
    expect(res.error).toBe('Generation refused by safety policy');
    expect(res.error).not.toContain('SAFETY');
  });

  it('returns 408 when the timeout aborts during the response body read', async () => {
    stubBodyReadAbort();

    const res = await executeGemini(geminiRoute, sampleRequest, 'key', 20);
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(408);
    expect(res.error).toContain('timeout after 20ms');
  });

  it('rejects thought-only responses with no final translation text', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ thought: true, text: 'Thinking about greeting...' }] },
              finishReason: 'STOP',
            },
          ],
        }),
        { status: 200 }
      );
    });

    const res = await executeGemini(geminiRoute, sampleRequest, 'key', 2000);
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(502);
    expect(res.error).toContain('thought reasoning');
  });

  it('enforces 64KB response body guard', async () => {
    const hugePayload = JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'A'.repeat(70_000) }] }, finishReason: 'STOP' }],
    });

    globalThis.fetch = vi.fn().mockImplementation(async () => {
      return new Response(hugePayload, { status: 200 });
    });

    const res = await executeGemini(geminiRoute, sampleRequest, 'key', 2000);
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(502);
    expect(res.error).toContain('maximum body guard');
  });
});

describe('OpenAI-Compatible Adapter Unit Tests', () => {
  const groqRoute: ProviderRouteConfig = {
    id: 'groq-gpt-oss-120b',
    name: 'Groq GPT OSS 120B',
    enabled: true,
    priority: 1,
    qualityTier: 'high',
    type: 'openai-compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    modelName: 'openai/gpt-oss-120b',
    apiKeyEnvVar: 'GROQ_API_KEY',
    defaultTimeoutMs: 3000,
    outputCapability: 'json-schema',
    verificationEvidence: 'documented',
    requestOptions: { includeReasoning: false, reasoningEffort: 'low' },
  };

  const sampleRequest: OpenAIChatRequest = {
    model: 'kites',
    messages: [
      { role: 'system', content: 'Translate.' },
      { role: 'user', content: 'SOURCE:\n{"b0":"こんにちは"}' },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'translation', strict: true, schema: { type: 'object' } },
    },
  };

  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('configures strict schema and model-specific reasoning controls for Groq GPT-OSS', async () => {
    let capturedBody: any = null;

    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init: any) => {
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          id: 'test-1',
          choices: [{ index: 0, message: { role: 'assistant', content: '{"b0":"Hello"}' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { status: 200 }
      );
    });

    const res = await executeOpenAICompatible(groqRoute, sampleRequest, 'secret', 2000);
    expect(res.success).toBe(true);
    expect(capturedBody.response_format.type).toBe('json_schema');
    expect(capturedBody.response_format.json_schema.strict).toBe(true);
    expect(capturedBody.include_reasoning).toBe(false);
    expect(capturedBody.reasoning_effort).toBe('low');
  });

  it('detects choice.message.refusal as terminal refusal', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          id: 'refusal-1',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: null, refusal: 'Safety policy violation' },
              finish_reason: 'content_filter',
            },
          ],
        }),
        { status: 200 }
      );
    });

    const res = await executeOpenAICompatible(groqRoute, sampleRequest, 'secret', 2000);
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(400);
    expect(res.isTerminalRefusal).toBe(true);
    expect(res.error).toBe('Generation refused by safety policy');
    expect(res.error).not.toContain('Safety policy violation');
  });

  it('returns 408 when the timeout aborts during the response body read', async () => {
    stubBodyReadAbort();

    const res = await executeOpenAICompatible(groqRoute, sampleRequest, 'secret', 20);
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(408);
    expect(res.error).toBe('Timeout after 20ms');
  });

  it('enforces 64KB response body guard', async () => {
    const hugePayload = JSON.stringify({
      choices: [{ index: 0, message: { role: 'assistant', content: 'A'.repeat(70_000) }, finish_reason: 'stop' }],
    });
    globalThis.fetch = vi.fn().mockImplementation(async () => new Response(hugePayload, { status: 200 }));

    const res = await executeOpenAICompatible(groqRoute, sampleRequest, 'secret', 2000);
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(502);
    expect(res.error).toContain('maximum body guard');
  });
});

describe('Workers AI Adapter Concurrency and Lease Tests', () => {
  const cfRoute: ProviderRouteConfig = {
    id: 'cf-granite-4-micro',
    name: 'CF Granite 4.0 Micro',
    enabled: true,
    priority: 8,
    qualityTier: 'emergency',
    type: 'workers-ai',
    modelName: '@cf/ibm-granite/granite-4.0-h-micro',
    defaultTimeoutMs: 3000,
    outputCapability: 'prompt-only',
    verificationEvidence: 'documented',
  };

  const sampleRequest: OpenAIChatRequest = {
    model: 'kites',
    messages: [{ role: 'user', content: 'Translate SOURCE.' }],
  };

  beforeEach(() => {
    resetWorkersAiInFlightForTesting();
  });

  it('retains in-flight lease across timeout race until underlying promise settles', async () => {
    let resolveUnderlying: () => void;
    const slowRun = new Promise((resolve) => {
      resolveUnderlying = () => resolve({ response: '{"b0":"Delayed"}' });
    });

    const mockAi = {
      run: vi.fn().mockImplementation(() => slowRun),
    };

    // Execute with a tiny 20ms timeout
    const resPromise = executeWorkersAI(cfRoute, sampleRequest, mockAi, 20);
    const res = await resPromise;

    // Timeout returns HTTP 408
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(408);

    // But underlying in-flight lease is STILL retained (1) because underlying run is still active!
    expect(getActiveWorkersAiInFlight()).toBe(1);

    // Now resolve the background task
    resolveUnderlying!();
    // Allow microtasks to settle
    await new Promise((r) => setTimeout(r, 10));

    // Lease is cleanly released to 0
    expect(getActiveWorkersAiInFlight()).toBe(0);
  });

  it('enforces max concurrent in-flight limit of 2 and rejects 3rd request until one settles', async () => {
    let resolve1: () => void;
    let resolve2: () => void;
    const pending1 = new Promise((r) => { resolve1 = () => r({ response: '{"b0":"1"}' }); });
    const pending2 = new Promise((r) => { resolve2 = () => r({ response: '{"b0":"2"}' }); });

    const mockAi = {
      run: vi.fn()
        .mockImplementationOnce(() => pending1)
        .mockImplementationOnce(() => pending2)
        .mockImplementationOnce(() => Promise.resolve({ response: '{"b0":"3"}' })),
    };

    // Dispatch 2 hanging executions
    const p1 = executeWorkersAI(cfRoute, sampleRequest, mockAi, 5000);
    const p2 = executeWorkersAI(cfRoute, sampleRequest, mockAi, 5000);
    expect(getActiveWorkersAiInFlight()).toBe(2);

    // 3rd execution rejected immediately by concurrency guard (429)
    const p3 = await executeWorkersAI(cfRoute, sampleRequest, mockAi, 5000);
    expect(p3.success).toBe(false);
    expect(p3.statusCode).toBe(429);
    expect(p3.isCapacityReject).toBe(true);
    expect(p3.error).toContain('capacity reached');

    // Settle 1st task
    resolve1!();
    await p1;
    expect(getActiveWorkersAiInFlight()).toBe(1);

    // 4th execution can now acquire and proceed
    const p4 = await executeWorkersAI(cfRoute, sampleRequest, mockAi, 5000);
    expect(p4.success).toBe(true);

    // Clean up 2nd task
    resolve2!();
    await p2;
    expect(getActiveWorkersAiInFlight()).toBe(0);
  });

  it('forwards response_format and accepts object payload from Workers AI JSON Mode', async () => {
    let capturedOptions: any = null;
    const mockAi = {
      run: vi.fn().mockImplementation((_model: string, options: any) => {
        capturedOptions = options;
        return Promise.resolve({
          response: { b0: 'Translated Object' },
          finish_reason: 'stop',
        });
      }),
    };

    const schemaRoute: ProviderRouteConfig = {
      ...cfRoute,
      outputCapability: 'json-schema',
    };
    const structuredReq: OpenAIChatRequest = {
      ...sampleRequest,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'translation_response',
          strict: true,
          schema: { type: 'object', properties: { b0: { type: 'string' } } },
        },
      },
    };

    const res = await executeWorkersAI(schemaRoute, structuredReq, mockAi, 2000);
    expect(res.success).toBe(true);
    expect(capturedOptions.response_format).toEqual({
      type: 'json_schema',
      json_schema: { type: 'object', properties: { b0: { type: 'string' } } },
    });
    expect(res.data?.choices[0].message.content).toBe('{"b0":"Translated Object"}');
  });

  it('parses the OpenAI-compatible chat.completion envelope current Workers AI models return', async () => {
    // Verified live 2026-11-29 on @cf/ibm-granite/granite-4.0-h-micro: the binding returns a full
    // chat.completion instead of the legacy `{response}` field. Without this branch every
    // current-model request answered 502 "non-string and non-object response payload".
    const mockAi = {
      run: vi.fn().mockResolvedValue({
        id: 'chatcmpl-probe',
        object: 'chat.completion',
        created: 1795984210,
        model: '@cf/ibm-granite/granite-4.0-h-micro',
        choices: [
          { index: 0, message: { role: 'assistant', content: '{"b0":"Hello."}' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 57, completion_tokens: 20, total_tokens: 77 },
      }),
    };

    const res = await executeWorkersAI(cfRoute, sampleRequest, mockAi, 2000);
    expect(res.success).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(res.data?.choices[0].message.content).toBe('{"b0":"Hello."}');
    expect(res.data?.choices[0].finish_reason).toBe('stop');
    expect(res.data?.usage?.total_tokens).toBe(77);
  });

  it('treats a content_filter finish reason as a terminal refusal', async () => {
    const mockAi = {
      run: vi.fn().mockResolvedValue({
        choices: [
          { index: 0, message: { role: 'assistant', content: null }, finish_reason: 'content_filter' },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 0, total_tokens: 5 },
      }),
    };

    const res = await executeWorkersAI(cfRoute, sampleRequest, mockAi, 2000);
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(400);
    expect(res.isTerminalRefusal).toBe(true);
    expect(res.error).toBe('Generation refused by safety policy');
    expect(getActiveWorkersAiInFlight()).toBe(0);
  });

  it('maps a binding daily-limit message to a 429 daily classification', async () => {
    const dailyAi = { run: vi.fn().mockRejectedValue(new Error('Daily request limit reached')) };
    const daily = await executeWorkersAI(cfRoute, sampleRequest, dailyAi, 2000);
    expect(daily.success).toBe(false);
    expect(daily.statusCode).toBe(429);
    expect(daily.errorClass).toBe('daily');

    const accountAi = { run: vi.fn().mockRejectedValue(new Error('insufficient_quota')) };
    const account = await executeWorkersAI(cfRoute, sampleRequest, accountAi, 2000);
    expect(account.statusCode).toBe(402);
    expect(account.errorClass).toBe('account');
  });

  it('force-releases a hung background lease after the timeout grace ceiling', async () => {
    vi.useFakeTimers();
    try {
      const never = new Promise(() => {});
      const mockAi = { run: vi.fn().mockReturnValue(never) };

      const pending = executeWorkersAI(cfRoute, sampleRequest, mockAi, 20);
      await vi.advanceTimersByTimeAsync(20);
      const res = await pending;

      expect(res.statusCode).toBe(408);
      expect(getActiveWorkersAiInFlight()).toBe(1);

      // The binding never settles; the hard ceiling must still free the route's capacity.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(getActiveWorkersAiInFlight()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Upstream Error Evidence', () => {
  const errorRoute: ProviderRouteConfig = {
    id: 'error-route',
    name: 'Error Route',
    enabled: true,
    priority: 1,
    qualityTier: 'medium',
    type: 'openai-compatible',
    baseUrl: 'https://example.test/v1',
    modelName: 'test-model',
    apiKeyEnvVar: 'TEST_KEY',
    outputCapability: 'prompt-only',
    verificationEvidence: 'documented',
  };

  const errorGeminiRoute: ProviderRouteConfig = {
    ...errorRoute,
    id: 'gemini-error-route',
    type: 'gemini',
    baseUrl: 'https://example.test/v1beta',
  };

  const request: OpenAIChatRequest = {
    model: 'kites-translation',
    messages: [{ role: 'user', content: 'SOURCE:\n{"b0":"hi"}' }],
  };

  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('classifies a per-second 429 body without exposing its text', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'Rate limit: 2 requests per second' } }), {
        status: 429,
      })
    );

    const res = await executeOpenAICompatible(errorRoute, request, 'secret', 2000);
    expect(res.success).toBe(false);
    expect(res.errorClass).toBe('burst');
    expect(res.error).not.toContain('per second');
  });

  it('classifies daily and account 429 bodies', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'Daily request limit reached' } }), {
        status: 429,
      })
    );
    expect((await executeOpenAICompatible(errorRoute, request, 'secret', 2000)).errorClass).toBe('daily');

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'insufficient_quota' } }), { status: 429 })
    );
    expect((await executeOpenAICompatible(errorRoute, request, 'secret', 2000)).errorClass).toBe('account');
  });

  it('degrades oversized and invalid UTF-8 error bodies to unknown', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('x'.repeat(5000), { status: 429 }));
    expect((await executeOpenAICompatible(errorRoute, request, 'secret', 2000)).errorClass).toBe('unknown');

    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response(new Uint8Array([0xff, 0xfe]), { status: 429 }));
    expect((await executeOpenAICompatible(errorRoute, request, 'secret', 2000)).errorClass).toBe('unknown');
  });

  it('returns 502 invalid provider body for malformed success JSON', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('not-json', { status: 200 }));

    const res = await executeOpenAICompatible(errorRoute, request, 'secret', 2000);
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(502);
    expect(res.error).toContain('invalid JSON body');
  });

  it('returns 502 invalid provider body for malformed Gemini success JSON', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('not-json', { status: 200 }));

    const res = await executeGemini(errorGeminiRoute, request, 'secret', 2000);
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(502);
    expect(res.error).toContain('invalid JSON body');
  });

  it('returns 502 invalid provider body for invalid UTF-8 success bodies', async () => {
    const invalidUtf8 = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);

    globalThis.fetch = vi.fn().mockResolvedValue(new Response(invalidUtf8, { status: 200 }));
    const openAi = await executeOpenAICompatible(errorRoute, request, 'secret', 2000);
    expect(openAi.success).toBe(false);
    expect(openAi.statusCode).toBe(502);
    expect(openAi.error).toContain('invalid JSON body');
    expect(openAi.error).not.toContain('connection error');

    globalThis.fetch = vi.fn().mockResolvedValue(new Response(invalidUtf8, { status: 200 }));
    const gemini = await executeGemini(errorGeminiRoute, request, 'secret', 2000);
    expect(gemini.success).toBe(false);
    expect(gemini.statusCode).toBe(502);
    expect(gemini.error).toContain('invalid JSON body');
    expect(gemini.error).not.toContain('connection error');
  });

  it('classifies Gemini 429 bodies and does not force a 60s Retry-After', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'Daily limit reached' } }), { status: 429 })
    );

    const res = await executeGemini(errorGeminiRoute, request, 'secret', 2000);
    expect(res.errorClass).toBe('daily');
    expect(res.retryAfterSeconds).toBeUndefined();
  });

  it('honors a bounded retry-in hint from a Gemini 429 body when Retry-After is absent', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            message:
              'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 30. Please retry in 42.7s',
          },
        }),
        { status: 429 }
      )
    );

    const res = await executeGemini(errorGeminiRoute, request, 'secret', 2000);
    expect(res.errorClass).toBe('unknown');
    expect(res.retryAfterSeconds).toBe(43);
  });
});
