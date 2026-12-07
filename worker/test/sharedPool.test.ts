import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SharedPoolDO } from '../src/durable/SharedPoolDO';
import { PROVIDER_ROUTES } from '../src/config/providers';
import { Env, OpenAIChatRequest } from '../src/types';
import { RealSqlStorage } from './helpers/sqliteStore';

const request: OpenAIChatRequest = {
  model: 'kites-translation',
  messages: [{ role: 'user', content: 'SOURCE:\n{"b0":"hello"}' }],
};

function createPool(env: Partial<Env> = {}): SharedPoolDO {
  const store = new RealSqlStorage();
  const ctx = { storage: store } as unknown as DurableObjectState;
  return new SharedPoolDO(ctx, env as Env);
}

function configuredEnv(aiError: string): Record<string, unknown> {
  const env: Record<string, unknown> = {
    AI: { run: vi.fn().mockRejectedValue(new Error(aiError)) },
  };
  for (const route of PROVIDER_ROUTES) {
    if (route.apiKeyEnvVar) env[route.apiKeyEnvVar] = 'test-key';
  }
  return env;
}

function stubErrorFetch(status: number, message: string): void {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ error: { message } }), { status }))
    )
  );
}

function decodeLogs(spy: { mock: { calls: unknown[][] } }): Record<string, any>[] {
  return spy.mock.calls
    .map((call) => {
      try {
        return JSON.parse(String(call[0])) as Record<string, any>;
      } catch {
        return null;
      }
    })
    .filter((entry): entry is Record<string, any> => entry !== null);
}

describe('SharedPoolDO all-down behavior', () => {
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    log.mockRestore();
    vi.unstubAllGlobals();
  });

  it('returns unconfigured when every route lacks its credential or binding', async () => {
    const pool = createPool({});

    const result = await pool.handleTranslation('all-skip-user', request);
    expect(result.status).toBe(502);
    expect((result.body as any).error.code).toBe('all_providers_cooling_down');
    expect((result.body as any).error.cause).toBe('unconfigured');
    expect(result.retryAfterSeconds).toBeUndefined();

    const entries = decodeLogs(log);
    const skips = entries.filter((entry) => entry.event === 'skip');
    expect(skips).toHaveLength(PROVIDER_ROUTES.length);
    expect(
      skips.every(
        (entry) => entry.category === 'missing_credential' || entry.category === 'disabled'
      )
    ).toBe(true);
    expect(entries.find((entry) => entry.event === 'final')).toMatchObject({
      success: false,
      attempts: 0,
      skipped: PROVIDER_ROUTES.length,
      cause: 'unconfigured',
    });
  });

  it('returns a bounded Retry-After and skip logs when every circuit is open', async () => {
    stubErrorFetch(500, 'server error');
    const pool = createPool(configuredEnv('server error') as Partial<Env>);
    const first = await pool.handleTranslation('all-open-user', request);
    expect(first.status).toBe(502);
    expect((first.body as any).error.cause).toBe('cooling_down');
    const expectedAttempts = PROVIDER_ROUTES.filter((route) => route.enabled).length;
    const firstAttempts = first.providerMetadata?.attempts ?? [];
    expect(firstAttempts).toHaveLength(expectedAttempts);
    expect(firstAttempts.every((attempt) => attempt.errorType === 'upstream_error')).toBe(true);

    log.mockClear();
    const second = await pool.handleTranslation('all-open-user', request);
    expect(second.status).toBe(502);
    expect((second.body as any).error.cause).toBe('cooling_down');
    expect(second.retryAfterSeconds).toBeGreaterThan(0);
    expect(second.retryAfterSeconds).toBeLessThanOrEqual(10);

    const entries = decodeLogs(log);
    const skips = entries.filter((entry) => entry.event === 'skip');
    expect(skips).toHaveLength(PROVIDER_ROUTES.length);
    expect(skips.every((entry) => entry.category === 'circuit_open')).toBe(true);
    expect(entries.find((entry) => entry.event === 'final')).toMatchObject({
      success: false,
      attempts: 0,
      skipped: PROVIDER_ROUTES.length,
      cause: 'cooling_down',
    });
  });

  it('reports the shared account cooldown for auth failures with account evidence', async () => {
    stubErrorFetch(401, 'account suspended');
    const pool = createPool(configuredEnv('account suspended') as Partial<Env>);
    const result = await pool.handleTranslation('account-failure-user', request);
    expect(result.status).toBe(502);
    // The route circuit is 15 minutes; the shared account cooldown is one hour. The all-down hint
    // must advertise the longer, effective wait so the client does not retry into another 502.
    expect(result.retryAfterSeconds).toBe(3600);
  });

  it('reports a daily cause when every route is circuit- and day-exhausted', async () => {
    const savedLimits = PROVIDER_ROUTES.map((route) => route.rpdLimit);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-15T23:00:00Z'));
    for (const route of PROVIDER_ROUTES) route.rpdLimit = 1;

    try {
      stubErrorFetch(500, 'server error');
      const pool = createPool(configuredEnv('server error') as Partial<Env>);

      const first = await pool.handleTranslation('daily-open-user', request);
      expect(first.status).toBe(502);
      expect((first.body as any).error.cause).toBe('daily_exhausted');
      expect(first.retryAfterSeconds).toBe(3600);

      log.mockClear();
      const second = await pool.handleTranslation('daily-open-user', request);
      expect(second.status).toBe(502);
      expect((second.body as any).error.cause).toBe('daily_exhausted');
      expect(second.retryAfterSeconds).toBe(3600);

      const entries = decodeLogs(log);
      const skips = entries.filter((entry) => entry.event === 'skip');
      expect(skips).toHaveLength(PROVIDER_ROUTES.length);
      expect(skips.every((entry) => entry.category === 'circuit_open')).toBe(true);
      expect(entries.find((entry) => entry.event === 'final')).toMatchObject({
        success: false,
        attempts: 0,
        skipped: PROVIDER_ROUTES.length,
        cause: 'daily_exhausted',
        retryAfterSeconds: 3600,
      });
    } finally {
      PROVIDER_ROUTES.forEach((route, index) => {
        route.rpdLimit = savedLimits[index];
      });
      vi.useRealTimers();
    }
  });
});
