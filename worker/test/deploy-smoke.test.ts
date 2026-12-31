import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleHttpRequest } from '../src/http/router';
import {
  DEPLOY_SMOKE_MAX_REQUESTS_PER_HOUR,
  DEPLOY_SMOKE_QUOTA_POLICY,
  DEPLOY_SMOKE_SUBJECT,
  isProductionEnvironment,
  resetDeploySmokeRateLimitForTesting,
} from '../src/security/deploy-smoke';
import { hashUserSubject } from '../src/auth/google';
import { authManager } from '../src/auth/manager';
import { ipRateLimiter } from '../src/security/rate-limiter';
import { tokenCache } from '../src/auth/token-cache';
import { constantTimeTokenMatches } from '../src/security/token-match';
import { QuotaAccountingService } from '../src/durable/quotaService';
import { RealSqlStorage } from './helpers/sqliteStore';
import { Env } from '../src/types';
import { POOL_CLIENT_TIMEOUT_MS, POOL_WATERFALL_MAX_MS } from '../../src/shared/translation/poolContract';

const SMOKE_TOKEN = 'deploy-smoke-secret-token-1234567890';
const JWT_SALT = 'test-salt-secret';
const GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';

const EXTENSION_HEADERS = {
  'Content-Type': 'application/json',
  'HTTP-Referer': 'https://kites.ai',
  'X-Title': 'Kites Manga Translator',
};

/** Legacy non-streaming extension body for two keyed slots, exercising the released-client path (streaming shape is pinned in worker-deploy-smoke-script.test.ts). */
function extensionChatBody() {
  return {
    model: 'kites-translation',
    messages: [
      {
        role: 'system',
        content:
          'You translate manga/comic OCR text from Japanese into natural English.\n\n' +
          'Return only one JSON object with the exact same keys as SOURCE, mapping each key to its translated text.',
      },
      {
        role: 'user',
        content: 'Translate SOURCE from Japanese to English.\n\nSOURCE:\n{"b0":"こんにちは。","b1":"ありがとう！"}',
      },
    ],
    temperature: 0,
    max_tokens: 94,
    stream: false,
    client_timeout_ms: POOL_CLIENT_TIMEOUT_MS,
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'translation_response',
        strict: true,
        schema: {
          type: 'object',
          properties: { b0: { type: 'string' }, b1: { type: 'string' } },
          required: ['b0', 'b1'],
          additionalProperties: false,
        },
      },
    },
  };
}

describe('Production deploy smoke token authentication', () => {
  const dummyCtx = {
    waitUntil: vi.fn(),
    passThroughOnException: vi.fn(),
  } as unknown as ExecutionContext;

  let mockDO: {
    handleTranslation: ReturnType<typeof vi.fn>;
    getQuota: ReturnType<typeof vi.fn>;
  };

  function makeEnv(overrides: Record<string, unknown> = {}): Env {
    return {
      SHARED_POOL: {
        idFromName: vi.fn().mockReturnValue('mock-pool-id'),
        get: vi.fn().mockReturnValue(mockDO),
      } as any,
      GOOGLE_CLIENT_ID,
      JWT_SALT,
      DEPLOY_SMOKE_TOKEN: SMOKE_TOKEN,
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    tokenCache.clear();
    ipRateLimiter.cleanup(Date.now() + 1000 * 60 * 60);
    resetDeploySmokeRateLimitForTesting();
    mockDO = {
      handleTranslation: vi.fn().mockResolvedValue({
        status: 200,
        body: {
          id: 'chatcmpl-smoke',
          object: 'chat.completion',
          created: 1700000000,
          model: 'smoke-model',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '{"b0":"Hello.","b1":"Thank you!"}' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 },
        },
        quota: { remaining: 4, limit: 5, resetsAt: 1700003600000 },
        providerMetadata: { routeId: 'groq-gpt-oss-120b', model: 'smoke-model' },
      }),
      getQuota: vi.fn().mockResolvedValue({
        remaining: 4,
        limit: 5,
        resetsAt: 1700003600000,
      }),
    };
  });

  it('compares tokens in constant time without short-circuiting on a prefix match', async () => {
    await expect(constantTimeTokenMatches('same-token', 'same-token')).resolves.toBe(true);
    await expect(constantTimeTokenMatches('same-token', 'same-tokeX')).resolves.toBe(false);
    await expect(constantTimeTokenMatches('short', 'a-much-longer-token')).resolves.toBe(false);
    await expect(constantTimeTokenMatches('', '')).resolves.toBe(false);
    await expect(constantTimeTokenMatches('token', '')).resolves.toBe(false);
  });

  it('treats only production (unset or explicit) as eligible for the deploy smoke token', () => {
    const env = (overrides: Record<string, unknown> = {}): Env => ({
      SHARED_POOL: {} as any,
      ...overrides,
    });
    expect(isProductionEnvironment(env())).toBe(true);
    expect(isProductionEnvironment(env({ ENVIRONMENT: 'production' }))).toBe(true);
    expect(isProductionEnvironment(env({ ENVIRONMENT: 'staging' }))).toBe(false);
    expect(isProductionEnvironment(env({ ENVIRONMENT: 'development' }))).toBe(false);
  });

  it('maps the smoke token to its own 5/hour quota bucket on GET /v1/quota', async () => {
    const verifySpy = vi.spyOn(authManager, 'verifyToken');
    const expectedHash = await hashUserSubject(DEPLOY_SMOKE_SUBJECT, JWT_SALT);

    const response = await handleHttpRequest(
      new Request('https://api.12094852.xyz/v1/quota', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${SMOKE_TOKEN}`,
          'cf-connecting-ip': '203.0.113.61',
        },
      }),
      makeEnv(),
      dummyCtx
    );

    expect(response.status).toBe(200);
    expect(verifySpy).not.toHaveBeenCalled();
    expect(mockDO.getQuota).toHaveBeenCalledTimes(1);
    expect(mockDO.getQuota).toHaveBeenCalledWith(expectedHash, DEPLOY_SMOKE_QUOTA_POLICY);
    expect(DEPLOY_SMOKE_QUOTA_POLICY.limit).toBe(DEPLOY_SMOKE_MAX_REQUESTS_PER_HOUR);
    expect(DEPLOY_SMOKE_QUOTA_POLICY.limit).toBe(5);
    expect(DEPLOY_SMOKE_QUOTA_POLICY.windowMs).toBe(60 * 60 * 1000);
    expect(response.headers.get('X-RateLimit-Limit')).toBe('5');
  });

  it('accepts the real extension chat request shape with the smoke token and forwards the hourly policy', async () => {
    const verifySpy = vi.spyOn(authManager, 'verifyToken');
    const expectedHash = await hashUserSubject(DEPLOY_SMOKE_SUBJECT, JWT_SALT);

    const response = await handleHttpRequest(
      new Request('https://api.12094852.xyz/v1/chat/completions', {
        method: 'POST',
        headers: {
          ...EXTENSION_HEADERS,
          Authorization: `Bearer ${SMOKE_TOKEN}`,
          'cf-connecting-ip': '203.0.113.62',
        },
        body: JSON.stringify(extensionChatBody()),
      }),
      makeEnv(),
      dummyCtx
    );

    expect(response.status).toBe(200);
    expect(verifySpy).not.toHaveBeenCalled();
    expect(mockDO.handleTranslation).toHaveBeenCalledTimes(1);
    const args = mockDO.handleTranslation.mock.calls[0];
    expect(args[0]).toBe(expectedHash);
    expect(args[1].model).toBe('kites-translation');
    expect(args[1].response_format.type).toBe('json_schema');
    expect(args[1].response_format.json_schema.schema).toEqual({
      type: 'object',
      properties: { b0: { type: 'string' }, b1: { type: 'string' } },
      required: ['b0', 'b1'],
      additionalProperties: false,
    });
    expect(args[3]).toBe(POOL_WATERFALL_MAX_MS);
    expect(args[4]).toEqual(DEPLOY_SMOKE_QUOTA_POLICY);

    const body = (await response.json()) as any;
    expect(JSON.parse(body.choices[0].message.content)).toEqual({ b0: 'Hello.', b1: 'Thank you!' });
  });

  it('rejects the smoke token in staging and falls through to Google verification', async () => {
    const verifySpy = vi.spyOn(authManager, 'verifyToken').mockRejectedValue(new Error('Invalid token'));

    const response = await handleHttpRequest(
      new Request('https://api.12094852.xyz/v1/quota', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${SMOKE_TOKEN}`,
          'cf-connecting-ip': '203.0.113.63',
        },
      }),
      makeEnv({ ENVIRONMENT: 'staging' }),
      dummyCtx
    );

    expect(response.status).toBe(401);
    expect(verifySpy).toHaveBeenCalledWith(SMOKE_TOKEN, expect.objectContaining({ ENVIRONMENT: 'staging' }));
    expect(mockDO.getQuota).not.toHaveBeenCalled();
  });

  it('falls through to Google verification when the bearer token does not match the smoke secret', async () => {
    const verifySpy = vi.spyOn(authManager, 'verifyToken').mockRejectedValue(new Error('Invalid token'));

    const response = await handleHttpRequest(
      new Request('https://api.12094852.xyz/v1/quota', {
        method: 'GET',
        headers: {
          Authorization: 'Bearer not-the-smoke-token',
          'cf-connecting-ip': '203.0.113.64',
        },
      }),
      makeEnv(),
      dummyCtx
    );

    expect(response.status).toBe(401);
    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(mockDO.getQuota).not.toHaveBeenCalled();
  });

  it('rate-limits the smoke identity to 5 authenticated requests per rolling hour across IPs', async () => {
    const verifySpy = vi.spyOn(authManager, 'verifyToken');

    for (let index = 0; index < 5; index += 1) {
      const response = await handleHttpRequest(
        new Request('https://api.12094852.xyz/v1/quota', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${SMOKE_TOKEN}`,
            'cf-connecting-ip': `203.0.113.${70 + index}`,
          },
        }),
        makeEnv(),
        dummyCtx
      );
      expect(response.status).toBe(200);
    }

    const blocked = await handleHttpRequest(
      new Request('https://api.12094852.xyz/v1/quota', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${SMOKE_TOKEN}`,
          'cf-connecting-ip': '203.0.113.99',
        },
      }),
      makeEnv(),
      dummyCtx
    );

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBeDefined();
    const body = (await blocked.json()) as any;
    expect(body.error.code).toBe('rate_limit_error');
    expect(body.error.message).toContain('Deploy smoke rate limit exceeded');
    expect(mockDO.getQuota).toHaveBeenCalledTimes(5);
    expect(verifySpy).not.toHaveBeenCalled();
  });

  it('does not accept any smoke token when DEPLOY_SMOKE_TOKEN is not configured', async () => {
    const verifySpy = vi.spyOn(authManager, 'verifyToken').mockRejectedValue(new Error('Invalid token'));

    const response = await handleHttpRequest(
      new Request('https://api.12094852.xyz/v1/quota', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${SMOKE_TOKEN}`,
          'cf-connecting-ip': '203.0.113.65',
        },
      }),
      makeEnv({ DEPLOY_SMOKE_TOKEN: undefined }),
      dummyCtx
    );

    expect(response.status).toBe(401);
    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(mockDO.getQuota).not.toHaveBeenCalled();
  });
});

describe('Deploy smoke hourly quota policy', () => {
  let store: RealSqlStorage;
  let quotaService: QuotaAccountingService;
  const hourStart = Date.UTC(2026, 0, 15, 12, 0, 0);

  beforeEach(() => {
    store = new RealSqlStorage();
    quotaService = new QuotaAccountingService();
    quotaService.initSchema(store);
  });

  it('caps the smoke bucket at 5 successes per rolling hour without touching a normal user bucket', () => {
    const smokeUser = 'smoke-bucket-user';
    for (let index = 0; index < 5; index += 1) {
      const reservation = quotaService.reserveQuota(smokeUser, store, hourStart + index, DEPLOY_SMOKE_QUOTA_POLICY);
      expect(reservation.allowed).toBe(true);
      expect(reservation.quota.limit).toBe(5);
      quotaService.commitSuccess(reservation.token!, store, hourStart + index);
    }

    expect(quotaService.getQuota(smokeUser, store, hourStart + 10, DEPLOY_SMOKE_QUOTA_POLICY)).toEqual({
      remaining: 0,
      limit: 5,
      resetsAt: hourStart + DEPLOY_SMOKE_QUOTA_POLICY.windowMs,
    });

    const blocked = quotaService.reserveQuota(smokeUser, store, hourStart + 20, DEPLOY_SMOKE_QUOTA_POLICY);
    expect(blocked.allowed).toBe(false);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.quota.limit).toBe(5);

    const afterHour = hourStart + DEPLOY_SMOKE_QUOTA_POLICY.windowMs + 1;
    expect(quotaService.reserveQuota(smokeUser, store, afterHour, DEPLOY_SMOKE_QUOTA_POLICY).allowed).toBe(true);

    const normalUser = 'normal-google-user';
    const normalReservation = quotaService.reserveQuota(normalUser, store, hourStart + 30);
    expect(normalReservation.allowed).toBe(true);
    expect(normalReservation.quota.limit).toBe(100);
    expect(quotaService.getQuota(normalUser, store, hourStart + 30).remaining).toBe(99);
  });

  it('persists failed smoke attempts so the hourly cap survives a DO restart', () => {
    const smokeUser = 'smoke-failed-attempts';
    for (let index = 0; index < 5; index += 1) {
      const reservation = quotaService.reserveQuota(smokeUser, store, hourStart + index, DEPLOY_SMOKE_QUOTA_POLICY);
      expect(reservation.allowed).toBe(true);
      quotaService.releaseReservation(reservation.token!);
    }

    const restarted = new QuotaAccountingService();
    restarted.initSchema(store);
    restarted.loadPersistedState(store, hourStart);

    const blocked = restarted.reserveQuota(smokeUser, store, hourStart + 100, DEPLOY_SMOKE_QUOTA_POLICY);
    expect(blocked.allowed).toBe(false);
    expect(blocked.errorCode).toBe('attempt_limit_exceeded');
    expect(blocked.quota.limit).toBe(5);

    const afterHour = hourStart + DEPLOY_SMOKE_QUOTA_POLICY.windowMs + 1;
    expect(restarted.reserveQuota(smokeUser, store, afterHour, DEPLOY_SMOKE_QUOTA_POLICY).allowed).toBe(true);
  });
});
