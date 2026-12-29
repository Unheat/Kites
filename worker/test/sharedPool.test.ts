import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SharedPoolDO } from '../src/durable/SharedPoolDO';
import { PROVIDER_ROUTES } from '../src/config/providers';
import { executeWorkersAI, resetWorkersAiInFlightForTesting } from '../src/adapters/workers-ai';
import { Env, OpenAIChatRequest } from '../src/types';
import { RealSqlStorage } from './helpers/sqliteStore';
import { POOL_WATERFALL_LEGACY_MS } from '../../src/shared/translation/poolContract';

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

/** Stubs a fetch that never resolves until its AbortSignal fires, like a slow provider. */
function stubHangingFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError'))
        );
      })
    )
  );
}

/** Advances fake timers in steps until the given promise settles, then returns it. */
async function settleWithFakeTimers<T>(promise: Promise<T>, stepMs = 500, maxMs = 30_000): Promise<T> {
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  for (let elapsed = 0; elapsed <= maxMs && !settled; elapsed += stepMs) {
    await vi.advanceTimersByTimeAsync(stepMs);
  }
  return promise;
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

  it('returns a generic message for terminal safety refusals without provider text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: null,
                  refusal: 'Provider-specific refusal: cannot translate this panel',
                },
                finish_reason: 'content_filter',
              },
            ],
          }),
          { status: 200 }
        )
      )
    );
    const pool = createPool(configuredEnv('server error') as Partial<Env>);

    const result = await pool.handleTranslation('refusal-user', request);
    expect(result.status).toBe(400);
    const error = (result.body as any).error;
    expect(error.code).toBe('content_filter');
    expect(error.message).toBe('Generation refused by safety policy');
    expect(error.message).not.toContain('Provider-specific');
    expect(error.message).not.toContain('Groq');
  });

  it('does not consume the emergency route rate budget on a capacity reject', async () => {
    const cfRoute = PROVIDER_ROUTES.find((route) => route.id === 'cf-granite-4-micro')!;
    const savedRpd = cfRoute.rpdLimit;
    cfRoute.rpdLimit = 1;

    let releaseA: () => void = () => {};
    let releaseB: () => void = () => {};
    const hangingAi = {
      run: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              releaseA = () => resolve({ response: '{"b0":"a"}' });
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              releaseB = () => resolve({ response: '{"b0":"b"}' });
            })
        ),
    };

    // Fill both Workers AI concurrency slots so the adapter rejects with isCapacityReject.
    const fillA = executeWorkersAI(cfRoute, request, hangingAi, 5000);
    const fillB = executeWorkersAI(cfRoute, request, hangingAi, 5000);

    try {
      stubErrorFetch(500, 'server error');
      const pool = createPool(configuredEnv('server error') as Partial<Env>);

      const first = await pool.handleTranslation('capacity-user-1', request);
      const second = await pool.handleTranslation('capacity-user-2', request);

      expect(first.status).toBe(502);
      expect(second.status).toBe(502);
      for (const result of [first, second]) {
        const cfAttempt = result.providerMetadata?.attempts?.find(
          (attempt) => attempt.routeId === 'cf-granite-4-micro'
        );
        expect(cfAttempt?.errorType).toBe('capacity_reject');
      }
    } finally {
      releaseA();
      releaseB();
      await Promise.all([fillA, fillB]);
      cfRoute.rpdLimit = savedRpd;
      resetWorkersAiInFlightForTesting();
    }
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

  it('sizes the waterfall from the announced budget and keeps the legacy budget when absent', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-15T12:00:00Z'));
      stubHangingFetch();

      const announcedPool = createPool(configuredEnv('server error') as Partial<Env>);
      const announcedStart = Date.now();
      const announced = await settleWithFakeTimers(
        announcedPool.handleTranslation('budget-announced-user', request, undefined, 8_000)
      );
      const announcedElapsed = Date.now() - announcedStart;

      expect(announced.status).toBe(502);
      expect(announcedElapsed).toBeLessThanOrEqual(8_000);
      expect(announced.providerMetadata?.attempts).toHaveLength(2);

      const legacyPool = createPool(configuredEnv('server error') as Partial<Env>);
      const legacyStart = Date.now();
      const legacy = await settleWithFakeTimers(legacyPool.handleTranslation('budget-legacy-user', request));
      const legacyElapsed = Date.now() - legacyStart;

      expect(legacy.status).toBe(502);
      expect(legacyElapsed).toBeLessThanOrEqual(POOL_WATERFALL_LEGACY_MS);
      expect(legacyElapsed).toBeGreaterThan(8_000);
      expect(legacy.providerMetadata?.attempts).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
