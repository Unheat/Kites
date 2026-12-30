import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleHttpRequest } from '../src/http/router';
import { authManager } from '../src/auth/manager';
import { E2eBearerVerifier, isE2eAuthEnabled } from '../src/auth/e2e';
import { ipRateLimiter } from '../src/security/rate-limiter';
import { tokenCache } from '../src/auth/token-cache';
import { Env, TranslationResult } from '../src/types';

const E2E_TOKEN = 'e2e-test-token-0123456789abcdef0123456789abcdef0123456789abcdef0123456789ab';
const GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';

const dummyCtx = {
  waitUntil: vi.fn(),
  passThroughOnException: vi.fn(),
} as unknown as ExecutionContext;

let ipCounter = 0;

/**
 * Allocate a fresh client IP per request so burst limits and the bad-actor jail
 * from one assertion cannot leak into another.
 *
 * @returns Unique IPv4 address in the documentation range.
 */
function nextIp(): string {
  ipCounter += 1;
  return `198.51.100.${(ipCounter % 200) + 10}`;
}

interface MockDO {
  handleTranslation: ReturnType<typeof vi.fn>;
  getQuota: ReturnType<typeof vi.fn>;
}

/**
 * Build a mocked Durable Object stub with OpenAI-shaped translation and quota answers.
 *
 * @returns Mock stub and spies.
 */
function makeMockDO(): MockDO {
  return {
    handleTranslation: vi.fn().mockResolvedValue({
      status: 200,
      body: {
        id: 'chatcmpl-e2e-test',
        object: 'chat.completion',
        created: 1700000000,
        model: 'deepseek-v4.1-flash-free',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: '{"b0":"Hello."}' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
      },
      quota: { remaining: 98, limit: 100, resetsAt: 1700086400000 },
      providerMetadata: { routeId: 'hms-deepseek-v4.1-flash', model: 'deepseek-v4.1-flash-free' },
    } as TranslationResult),
    getQuota: vi.fn().mockResolvedValue({ remaining: 99, limit: 100, resetsAt: 1700086400000 }),
  };
}

/**
 * Build a Worker env with optional overrides.
 *
 * @param overrides - Env fields to override.
 * @returns Env and the mocked Durable Object stub.
 */
function makeEnv(overrides: Partial<Env> = {}): { env: Env; doMock: MockDO } {
  const doMock = makeMockDO();
  const env: Env = {
    SHARED_POOL: {
      idFromName: vi.fn().mockReturnValue('mock-pool-id'),
      get: vi.fn().mockReturnValue(doMock),
    } as any,
    GOOGLE_CLIENT_ID,
    JWT_SALT: 'test-salt-secret',
    ENVIRONMENT: 'staging',
    E2E_BEARER_TOKEN: E2E_TOKEN,
    ...overrides,
  };
  return { env, doMock };
}

/**
 * Build a request to the staging or production worker.
 *
 * @param path - Request path.
 * @param options - Method, bearer token, raw body and extra headers.
 * @returns Request with a fresh client IP.
 */
function makeRequest(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: string;
    headers?: Record<string, string>;
  } = {}
): Request {
  const headers: Record<string, string> = {
    'cf-connecting-ip': nextIp(),
    ...(options.headers ?? {}),
  };
  if (options.token !== undefined) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  return new Request(`https://kites-translate-pool-staging.example.workers.dev${path}`, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body !== undefined ? { body: options.body } : {}),
  });
}

const VALID_TRANSLATION_BODY = JSON.stringify({
  model: 'kites-translation',
  messages: [{ role: 'user', content: 'SOURCE:\n{"b0":"こんにちは。"}' }],
});

describe('Staging-only e2e machine credential', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    tokenCache.clear();
    ipRateLimiter.cleanup(Date.now() + 1000 * 60 * 60);
  });

  describe('isE2eAuthEnabled', () => {
    it('enables the credential only in staging with a non-empty token', () => {
      expect(
        isE2eAuthEnabled({ SHARED_POOL: {} as any, ENVIRONMENT: 'staging', E2E_BEARER_TOKEN: E2E_TOKEN })
      ).toBe(true);
      expect(
        isE2eAuthEnabled({ SHARED_POOL: {} as any, ENVIRONMENT: 'production', E2E_BEARER_TOKEN: E2E_TOKEN })
      ).toBe(false);
      expect(isE2eAuthEnabled({ SHARED_POOL: {} as any, E2E_BEARER_TOKEN: E2E_TOKEN })).toBe(false);
      expect(isE2eAuthEnabled({ SHARED_POOL: {} as any, ENVIRONMENT: 'staging' })).toBe(false);
      expect(
        isE2eAuthEnabled({ SHARED_POOL: {} as any, ENVIRONMENT: 'staging', E2E_BEARER_TOKEN: '   ' })
      ).toBe(false);
    });
  });

  describe('E2eBearerVerifier', () => {
    it('returns a stable e2e identity for the exact staging token', async () => {
      const verifier = new E2eBearerVerifier();
      const { env } = makeEnv();

      const first = await verifier.verify(E2E_TOKEN, env);
      const second = await verifier.verify(E2E_TOKEN, env);

      expect(first).toEqual({ provider: 'e2e', sub: 'e2e-smoke' });
      expect(second).toEqual(first);
    });

    it('rejects a wrong token and rejects the same token outside staging', async () => {
      const verifier = new E2eBearerVerifier();
      const { env } = makeEnv();

      await expect(verifier.verify(`${E2E_TOKEN}x`, env)).rejects.toThrow('Invalid E2E bearer token');
      await expect(
        verifier.verify(E2E_TOKEN, { ...env, ENVIRONMENT: 'production' })
      ).rejects.toThrow('E2E authentication is not enabled');
      await expect(
        verifier.verify(E2E_TOKEN, { ...env, E2E_BEARER_TOKEN: undefined })
      ).rejects.toThrow('E2E authentication is not enabled');
    });
  });

  describe('AuthManager env-conditional registration', () => {
    it('verifies the e2e token in staging but not in production or when the secret is unset', async () => {
      const { env } = makeEnv();

      await expect(authManager.verifyToken(E2E_TOKEN, env)).resolves.toEqual({
        provider: 'e2e',
        sub: 'e2e-smoke',
      });
      await expect(
        authManager.verifyToken(E2E_TOKEN, { ...env, ENVIRONMENT: 'production' })
      ).rejects.toThrow();
      await expect(
        authManager.verifyToken(E2E_TOKEN, { ...env, E2E_BEARER_TOKEN: '' })
      ).rejects.toThrow();
    });
  });

  describe('Staging gate', () => {
    it('staging GET /health without a token returns 401', async () => {
      const { env } = makeEnv();
      const res = await handleHttpRequest(makeRequest('/health'), env, dummyCtx);

      expect(res.status).toBe(401);
      const json = (await res.json()) as any;
      expect(json.error.code).toBe('missing_token');
    });

    it('staging GET /health with the e2e token returns 200', async () => {
      const { env } = makeEnv();
      const res = await handleHttpRequest(makeRequest('/health', { token: E2E_TOKEN }), env, dummyCtx);

      expect(res.status).toBe(200);
      const json = (await res.json()) as any;
      expect(json.status).toBe('ok');
    });

    it('staging GET /health rejects a wrong e2e token with 401', async () => {
      const { env } = makeEnv();
      const res = await handleHttpRequest(
        makeRequest('/health', { token: `${E2E_TOKEN}-wrong` }),
        env,
        dummyCtx
      );

      expect(res.status).toBe(401);
    });

    it('staging GET /health accepts a valid Google token', async () => {
      const { env } = makeEnv();
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            sub: 'google-subject-1',
            email: 'user@example.com',
            issued_to: GOOGLE_CLIENT_ID,
            expires_in: 3600,
          }),
          { status: 200 }
        )
      );

      const res = await handleHttpRequest(
        makeRequest('/health', { token: 'ya29.valid-staging-google-token' }),
        env,
        dummyCtx
      );

      expect(res.status).toBe(200);
    });

    it('staging GET /v1/quota with the e2e token returns 200 with quota shape and stable user hash', async () => {
      const { env, doMock } = makeEnv();

      const first = await handleHttpRequest(
        makeRequest('/v1/quota', { token: E2E_TOKEN }),
        env,
        dummyCtx
      );
      const second = await handleHttpRequest(
        makeRequest('/v1/quota', { token: E2E_TOKEN }),
        env,
        dummyCtx
      );

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      const body = (await first.json()) as any;
      expect(body).toMatchObject({ remaining: 99, limit: 100, resetsAt: 1700086400000 });
      expect(typeof body.remaining).toBe('number');
      expect(typeof body.limit).toBe('number');
      expect(typeof body.resetsAt).toBe('number');

      expect(doMock.getQuota).toHaveBeenCalledTimes(2);
      const firstHash = doMock.getQuota.mock.calls[0][0];
      const secondHash = doMock.getQuota.mock.calls[1][0];
      expect(firstHash).toBe(secondHash);
      expect(firstHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('staging POST /v1/chat/completions with the e2e token reaches the pool', async () => {
      const { env, doMock } = makeEnv();

      const res = await handleHttpRequest(
        makeRequest('/v1/chat/completions', {
          method: 'POST',
          token: E2E_TOKEN,
          body: VALID_TRANSLATION_BODY,
        }),
        env,
        dummyCtx
      );

      expect(res.status).toBe(200);
      expect(doMock.handleTranslation).toHaveBeenCalledTimes(1);
    });

    it('staging protected routes without a token return 401', async () => {
      const { env, doMock } = makeEnv();

      const quota = await handleHttpRequest(makeRequest('/v1/quota'), env, dummyCtx);
      const completions = await handleHttpRequest(
        makeRequest('/v1/chat/completions', { method: 'POST', body: VALID_TRANSLATION_BODY }),
        env,
        dummyCtx
      );

      expect(quota.status).toBe(401);
      expect(completions.status).toBe(401);
      expect(doMock.getQuota).not.toHaveBeenCalled();
      expect(doMock.handleTranslation).not.toHaveBeenCalled();
    });

    it('staging GET /internal/provider-health requires a credential', async () => {
      const { env } = makeEnv({ PROVIDER_HEALTH_TOKEN: 'diag-token' });

      const unauthenticated = await handleHttpRequest(
        makeRequest('/internal/provider-health'),
        env,
        dummyCtx
      );
      expect(unauthenticated.status).toBe(401);

      const credentialWithoutDiagnosticHeader = await handleHttpRequest(
        makeRequest('/internal/provider-health', { token: E2E_TOKEN }),
        env,
        dummyCtx
      );
      expect(credentialWithoutDiagnosticHeader.status).toBe(401);

      const credentialed = await handleHttpRequest(
        makeRequest('/internal/provider-health', {
          token: E2E_TOKEN,
          headers: { 'x-provider-health-token': 'diag-token' },
        }),
        env,
        dummyCtx
      );
      expect(credentialed.status).toBe(200);
    });

    it('staging gate covers unknown paths: 401 without credential, 404 with credential', async () => {
      const { env } = makeEnv();

      const unauthenticated = await handleHttpRequest(makeRequest('/unknown-path'), env, dummyCtx);
      expect(unauthenticated.status).toBe(401);

      const credentialed = await handleHttpRequest(
        makeRequest('/unknown-path', { token: E2E_TOKEN }),
        env,
        dummyCtx
      );
      expect(credentialed.status).toBe(404);
    });
  });

  describe('Production stays closed to the e2e credential', () => {
    it('production + e2e token on GET /v1/quota returns 401', async () => {
      const { env, doMock } = makeEnv({ ENVIRONMENT: 'production' });

      const res = await handleHttpRequest(
        makeRequest('/v1/quota', { token: E2E_TOKEN }),
        env,
        dummyCtx
      );

      expect(res.status).toBe(401);
      expect(doMock.getQuota).not.toHaveBeenCalled();
    });

    it('production + e2e token on POST /v1/chat/completions returns 401', async () => {
      const { env, doMock } = makeEnv({ ENVIRONMENT: 'production' });

      const res = await handleHttpRequest(
        makeRequest('/v1/chat/completions', {
          method: 'POST',
          token: E2E_TOKEN,
          body: VALID_TRANSLATION_BODY,
        }),
        env,
        dummyCtx
      );

      expect(res.status).toBe(401);
      expect(doMock.handleTranslation).not.toHaveBeenCalled();
    });

    it('production keeps GET /health public and ignores the staging gate', async () => {
      const { env } = makeEnv({ ENVIRONMENT: 'production' });

      const res = await handleHttpRequest(makeRequest('/health'), env, dummyCtx);

      expect(res.status).toBe(200);
      const json = (await res.json()) as any;
      expect(json.status).toBe('ok');
    });

    it('treats an unset ENVIRONMENT as production', async () => {
      const { env } = makeEnv({ ENVIRONMENT: undefined });

      const health = await handleHttpRequest(makeRequest('/health'), env, dummyCtx);
      const quota = await handleHttpRequest(
        makeRequest('/v1/quota', { token: E2E_TOKEN }),
        env,
        dummyCtx
      );

      expect(health.status).toBe(200);
      expect(quota.status).toBe(401);
    });

    it('production GET /internal/provider-health still gates on its diagnostic token', async () => {
      const { env } = makeEnv({ ENVIRONMENT: 'production', PROVIDER_HEALTH_TOKEN: 'diag-token' });

      const res = await handleHttpRequest(makeRequest('/internal/provider-health'), env, dummyCtx);
      expect(res.status).toBe(401);
    });
  });

  describe('Token confidentiality', () => {
    it('never logs the e2e token or a submitted token on rejection', async () => {
      const { env } = makeEnv();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const submitted = 'definitely-not-the-e2e-token-value';

      const res = await handleHttpRequest(
        makeRequest('/v1/quota', { token: submitted }),
        env,
        dummyCtx
      );

      expect(res.status).toBe(401);
      const logged = errorSpy.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).not.toContain(submitted);
      expect(logged).not.toContain(E2E_TOKEN);
    });
  });
});
