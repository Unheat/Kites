import { describe, it, expect } from 'vitest';
import { CircuitBreakerService, HALF_OPEN_PROBE_LEASE_MS } from '../src/routing/circuitBreaker';
import {
  calculateRouteCooldown,
  COOLDOWN_ACCOUNT_MS,
  isExplicitAccountScopeError,
} from '../src/routing/errorTaxonomy';
import { LatencyHealthTracker, getWorkloadBucket, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS } from '../src/routing/latencyHealth';
import { ProviderRouteConfig } from '../src/config/providers';
import { Env } from '../src/types';

describe('Production CircuitBreakerService and ErrorTaxonomy', () => {
  const testRoute: ProviderRouteConfig = {
    id: 'test-groq',
    name: 'Test Groq',
    enabled: true,
    priority: 1,
    qualityTier: 'high',
    type: 'openai-compatible',
    modelName: 'test-model',
    apiKeyEnvVar: 'GROQ_API_KEY',
    rpsLimit: 2,
    rpmLimit: 5,
    rpdLimit: 100,
    maxInflight: 2,
    defaultTimeoutMs: 3000,
    outputCapability: 'json-schema',
    verificationEvidence: 'documented',
  };

  const testEnv: Env = {
    SHARED_POOL: {} as any,
    GROQ_API_KEY: 'test-secret-key',
  };

  it('correctly calculates cooldown based on explicit error taxonomy', () => {
    // 1. Retry-After header takes highest precedence
    expect(calculateRouteCooldown(429, 'unknown', 15)).toBe(15_000);

    // 2. HTTP 408 Timeout: escalating ladder across consecutive timeouts, clamped at 300s
    expect(calculateRouteCooldown(408, 'unknown', undefined, 1)).toBe(5_000);
    expect(calculateRouteCooldown(408, 'unknown', undefined, 2)).toBe(15_000);
    expect(calculateRouteCooldown(408, 'unknown', undefined, 3)).toBe(30_000);
    expect(calculateRouteCooldown(408, 'unknown', undefined, 4)).toBe(60_000);
    expect(calculateRouteCooldown(408, 'unknown', undefined, 5)).toBe(120_000);
    expect(calculateRouteCooldown(408, 'unknown', undefined, 6)).toBe(300_000);
    expect(calculateRouteCooldown(408, 'unknown', undefined, 9)).toBe(300_000);

    // 3. HTTP 429: burst 2s cooldown if error explicitly specifies per-second/concurrency
    expect(calculateRouteCooldown(429, 'burst')).toBe(2_000);

    // 4. HTTP 429: standard 60s cooldown if generic rate limit
    expect(calculateRouteCooldown(429, 'unknown')).toBe(60_000);

    // 5. HTTP 5xx: exponential backoff steps [10s, 30s, 120s, 300s]
    expect(calculateRouteCooldown(500, 'unknown', undefined, 1)).toBe(10_000);
    expect(calculateRouteCooldown(503, 'unknown', undefined, 2)).toBe(30_000);
    expect(calculateRouteCooldown(502, 'unknown', undefined, 3)).toBe(120_000);
    expect(calculateRouteCooldown(500, 'unknown', undefined, 4)).toBe(300_000);
  });

  it('detects explicit account-scope errors without confusing generic 429s', () => {
    expect(isExplicitAccountScopeError(402, 'unknown')).toBe(true);
    expect(isExplicitAccountScopeError(403, 'account')).toBe(true);
    expect(isExplicitAccountScopeError(400, 'account')).toBe(true);

    // Generic 429 or daily quota message is NOT an account suspension
    expect(isExplicitAccountScopeError(429, 'daily')).toBe(false);
    expect(isExplicitAccountScopeError(429, 'unknown')).toBe(false);
  });

  it('enforces predispatch rate limits (RPS, RPM) and max in-flight bounds', () => {
    const service = new CircuitBreakerService();
    const t0 = 1700000000000;

    // First request: acquired
    const req1 = service.acquireRoute(testRoute, testEnv, t0);
    expect(req1.acquired).toBe(true);

    // Second request: acquired (rpsLimit is 2, maxInflight is 2)
    const req2 = service.acquireRoute(testRoute, testEnv, t0);
    expect(req2.acquired).toBe(true);

    // Third request at same second: rejected by both rpsLimit and maxInflight
    const req3 = service.acquireRoute(testRoute, testEnv, t0);
    expect(req3.acquired).toBe(false);

    // Release one in-flight lease
    service.releaseRoute(testRoute.id);

    // Advance 1 second: RPS resets, in-flight is 1 -> can acquire
    const req4 = service.acquireRoute(testRoute, testEnv, t0 + 1000);
    expect(req4.acquired).toBe(true);
  });

  it('refunds a fixed-window attempt when the dispatch never reached the provider', () => {
    const service = new CircuitBreakerService();
    const t0 = 1700000000000;
    const route: ProviderRouteConfig = { ...testRoute, id: 'refund-route' };

    const acquired = service.acquireRoute(route, testEnv, t0);
    expect(acquired.acquired).toBe(true);
    service.releaseRoute(route.id);
    let circuit = service.getCircuit(route.id, t0);
    expect([circuit.secondCount, circuit.minuteCount, circuit.dayCount]).toEqual([1, 1, 1]);

    service.refundAttempt(route, t0);
    circuit = service.getCircuit(route.id, t0);
    expect([circuit.secondCount, circuit.minuteCount, circuit.dayCount]).toEqual([0, 0, 0]);

    // Clamps at zero instead of going negative.
    service.refundAttempt(route, t0);
    circuit = service.getCircuit(route.id, t0);
    expect([circuit.secondCount, circuit.minuteCount, circuit.dayCount]).toEqual([0, 0, 0]);
  });

  it('enforces single HALF-OPEN probe guard and circuit state transitions', () => {
    const service = new CircuitBreakerService();
    const t0 = 1700000000000;

    // Acquire and record failure
    const req1 = service.acquireRoute(testRoute, testEnv, t0);
    service.releaseRoute(testRoute.id);
    service.recordOutcome(testRoute, false, 500, req1.generation, 'unknown', undefined, t0);

    const circuit = service.getCircuit(testRoute.id, t0);
    expect(circuit.state).toBe('OPEN');
    expect(circuit.cooldownUntil).toBe(t0 + 10_000);

    // While OPEN during cooldown: acquisition rejected
    const blockedReq = service.acquireRoute(testRoute, testEnv, t0 + 5_000);
    expect(blockedReq.acquired).toBe(false);

    // After cooldown expires (t0 + 10_000): transitions to HALF-OPEN for single probe
    const probeReq1 = service.acquireRoute(testRoute, testEnv, t0 + 10_001);
    expect(probeReq1.acquired).toBe(true);
    expect(circuit.state).toBe('HALF-OPEN');
    expect(circuit.halfOpenProbeAt).toBeGreaterThan(0);

    // Concurrent second request during HALF-OPEN probe is REJECTED
    const probeReq2 = service.acquireRoute(testRoute, testEnv, t0 + 10_002);
    expect(probeReq2.acquired).toBe(false);
    expect(probeReq2.reason).toContain('HALF-OPEN');

    // Probe succeeds: circuit closes
    service.releaseRoute(testRoute.id);
    service.recordOutcome(testRoute, true, 200, probeReq1.generation, undefined, undefined, t0 + 10_100);
    expect(circuit.state).toBe('CLOSED');
    expect(circuit.consecutiveFailures).toBe(0);
    expect(circuit.halfOpenProbeAt).toBe(0);
  });

  it('blocks on TPM/TPD before overshooting, whichever limit trips first', () => {
    const service = new CircuitBreakerService();
    const tokenRoute: ProviderRouteConfig = { ...testRoute, id: 'test-tokens', tpmLimit: 1000, tpdLimit: 5000 };
    const t0 = 1700000000000;

    // Spend 900 of the 1000-token minute on one completed attempt.
    service.recordTokenUsage(tokenRoute, 900, t0);
    service.releaseRoute(tokenRoute.id);

    // A request whose prompt estimate alone exceeds the remainder must not be dispatched.
    const tooBig = service.acquireRoute(tokenRoute, testEnv, t0, 200);
    expect(tooBig.acquired).toBe(false);
    expect(tooBig.reason).toContain('TPM');

    // A request that still fits is allowed.
    const fits = service.acquireRoute(tokenRoute, testEnv, t0, 50);
    expect(fits.acquired).toBe(true);
    service.releaseRoute(tokenRoute.id);

    // Minute window rolls over: the budget is available again.
    const nextMinute = service.acquireRoute(tokenRoute, testEnv, t0 + 61_000, 200);
    expect(nextMinute.acquired).toBe(true);
    service.releaseRoute(tokenRoute.id);

    // Day budget is independent of the minute window, so it needs a route whose minute budget is
    // wide enough for the minute check not to win first — "whichever limit trips first" applies.
    const dayRoute: ProviderRouteConfig = { ...testRoute, id: 'test-day-tokens', tpmLimit: 1_000_000, tpdLimit: 5000 };
    service.recordTokenUsage(dayRoute, 5000, t0);
    service.releaseRoute(dayRoute.id);
    const dayBlocked = service.acquireRoute(dayRoute, testEnv, t0 + 1000, 1);
    expect(dayBlocked.acquired).toBe(false);
    expect(dayBlocked.reason).toContain('TPD');

    // And the same spend on a TPM-only route surfaces as TPM, proving the order is data-driven.
    service.releaseRoute(tokenRoute.id);
    service.recordTokenUsage(tokenRoute, 5000, t0 + 61_500);
    expect(service.acquireRoute(tokenRoute, testEnv, t0 + 62_000, 1).reason).toContain('TPM');
  });

  it('ignores token spend for routes that declare no token budget', () => {
    const service = new CircuitBreakerService();
    const t0 = 1700000000000;
    service.recordTokenUsage(testRoute, 10_000_000, t0);
    service.releaseRoute(testRoute.id);
    expect(service.acquireRoute(testRoute, testEnv, t0, 1_000_000).acquired).toBe(true);
    expect(service.getCircuit(testRoute.id, t0).tokenMinuteCount).toBe(0);
  });

  it('rejects stale outcomes from an older generation', () => {
    const service = new CircuitBreakerService();
    const t0 = 1700000000000;

    const req = service.acquireRoute(testRoute, testEnv, t0);
    const staleGen = req.generation;

    // Simulate circuit state transition incrementing generation
    service.getCircuit(testRoute.id).generation += 1;

    // Stale outcome reported: ignored without corrupting new circuit state
    service.recordOutcome(testRoute, false, 500, staleGen, 'unknown', undefined, t0);
    expect(service.getCircuit(testRoute.id).state).toBe('CLOSED');
  });

  it('decays the failure streak after a quiet period', () => {
    const service = new CircuitBreakerService();
    const t0 = 1700000000000;
    const circuit = service.getCircuit(testRoute.id, t0);
    circuit.consecutiveFailures = 4;
    circuit.lastFailureAt = t0;

    const t1 = t0 + 11 * 60_000;
    const req = service.acquireRoute(testRoute, testEnv, t1);
    expect(req.acquired).toBe(true);
    service.releaseRoute(testRoute.id);
    service.recordOutcome(testRoute, false, 500, req.generation, 'unknown', undefined, t1);

    const after = service.getCircuit(testRoute.id, t1);
    expect(after.consecutiveFailures).toBe(1);
    expect(after.cooldownUntil).toBe(t1 + 10_000);
  });

  it('does not inflate the 5xx streak with 429 or 4xx failures', () => {
    const service = new CircuitBreakerService();
    const t0 = 1700000000000;

    service.recordOutcome(testRoute, false, 429, 0, 'minute', undefined, t0);
    expect(service.getCircuit(testRoute.id, t0).consecutiveFailures).toBe(0);

    const genAfterRateLimit = service.getCircuit(testRoute.id, t0).generation;
    service.recordOutcome(testRoute, false, 401, genAfterRateLimit, 'unknown', undefined, t0 + 1000);
    expect(service.getCircuit(testRoute.id, t0 + 1000).consecutiveFailures).toBe(0);

    const genAfterAuth = service.getCircuit(testRoute.id, t0 + 1000).generation;
    service.recordOutcome(testRoute, false, 500, genAfterAuth, 'unknown', undefined, t0 + 2000);

    const after = service.getCircuit(testRoute.id, t0 + 2000);
    expect(after.consecutiveFailures).toBe(1);
    expect(after.cooldownUntil).toBe(t0 + 2000 + 10_000);
  });

  it('sizes the HALF-OPEN probe lease above the 60 s streamed per-route first-chunk cap', () => {
    expect(MAX_TIMEOUT_MS).toBe(60_000);
    expect(HALF_OPEN_PROBE_LEASE_MS).toBe(62_000);
  });

  it('expires a stale HALF-OPEN probe lease instead of wedging the route', () => {
    const service = new CircuitBreakerService();
    const t0 = 1700000000000;
    const first = service.acquireRoute(testRoute, testEnv, t0);
    service.releaseRoute(testRoute.id);
    service.recordOutcome(testRoute, false, 500, first.generation, 'unknown', undefined, t0);

    const probe = service.acquireRoute(testRoute, testEnv, t0 + 10_001);
    expect(probe.acquired).toBe(true);
    expect(service.getCircuit(testRoute.id).state).toBe('HALF-OPEN');

    const stillLocked = service.acquireRoute(testRoute, testEnv, t0 + 10_002);
    expect(stillLocked.acquired).toBe(false);
    expect(stillLocked.category).toBe('probe_in_flight');

    const afterLease = service.acquireRoute(
      testRoute,
      testEnv,
      t0 + 10_001 + HALF_OPEN_PROBE_LEASE_MS
    );
    expect(afterLease.acquired).toBe(true);
    expect(afterLease.generation).not.toBe(probe.generation);

    // The abandoned probe's eventual outcome is stale and must not close the new probe.
    service.recordOutcome(
      testRoute,
      false,
      500,
      probe.generation,
      'unknown',
      undefined,
      t0 + 10_001 + HALF_OPEN_PROBE_LEASE_MS
    );
    const state = service.getCircuit(testRoute.id);
    expect(state.state).toBe('HALF-OPEN');
    expect(state.halfOpenProbeAt).toBeGreaterThan(0);
  });

  it('releases a HALF-OPEN probe on a safety refusal without opening the circuit', () => {
    const service = new CircuitBreakerService();
    const t0 = 1700000000000;
    const first = service.acquireRoute(testRoute, testEnv, t0);
    service.releaseRoute(testRoute.id);
    service.recordOutcome(testRoute, false, 500, first.generation, 'unknown', undefined, t0);

    const probe = service.acquireRoute(testRoute, testEnv, t0 + 10_001);
    expect(probe.acquired).toBe(true);
    service.recordSafetyRefusal(testRoute, probe.generation);

    const circuit = service.getCircuit(testRoute.id);
    expect(circuit.state).toBe('HALF-OPEN');
    expect(circuit.halfOpenProbeAt).toBe(0);

    const next = service.acquireRoute(testRoute, testEnv, t0 + 10_002);
    expect(next.acquired).toBe(true);
  });

  it('returns a category and retry hint for pre-dispatch rejections', () => {
    const service = new CircuitBreakerService();
    const t0 = 1700000000000;

    const rpsRoute: ProviderRouteConfig = {
      ...testRoute,
      id: 'rps-route',
      rpsLimit: 1,
      rpmLimit: undefined,
      rpdLimit: undefined,
    };
    expect(service.acquireRoute(rpsRoute, testEnv, t0).acquired).toBe(true);
    const rps = service.acquireRoute(rpsRoute, testEnv, t0);
    expect(rps.category).toBe('rps');
    expect(rps.retryAt).toBe((Math.floor(t0 / 1000) + 1) * 1000);
    service.releaseRoute(rpsRoute.id);

    const rpdRoute: ProviderRouteConfig = {
      ...testRoute,
      id: 'rpd-route',
      rpsLimit: undefined,
      rpmLimit: undefined,
      rpdLimit: 1,
    };
    expect(service.acquireRoute(rpdRoute, testEnv, t0).acquired).toBe(true);
    const rpd = service.acquireRoute(rpdRoute, testEnv, t0);
    expect(rpd.category).toBe('rpd');
    expect(rpd.retryAt).toBe(Date.UTC(2023, 10, 15));
    service.releaseRoute(rpdRoute.id);

    const rpmRoute: ProviderRouteConfig = {
      ...testRoute,
      id: 'rpm-route',
      rpsLimit: undefined,
      rpmLimit: 1,
    };
    expect(service.acquireRoute(rpmRoute, testEnv, t0).acquired).toBe(true);
    const rpm = service.acquireRoute(rpmRoute, testEnv, t0);
    expect(rpm.category).toBe('rpm');
    expect(rpm.retryAt).toBe((Math.floor(t0 / 60_000) + 1) * 60_000);
    service.releaseRoute(rpmRoute.id);

    const tpmRoute: ProviderRouteConfig = {
      ...testRoute,
      id: 'tpm-route',
      rpsLimit: undefined,
      rpmLimit: undefined,
      tpmLimit: 100,
    };
    const tpm = service.acquireRoute(tpmRoute, testEnv, t0, 101);
    expect(tpm.category).toBe('tpm');
    expect(tpm.retryAt).toBe((Math.floor(t0 / 60_000) + 1) * 60_000);

    const tpdRoute: ProviderRouteConfig = {
      ...testRoute,
      id: 'tpd-route',
      rpsLimit: undefined,
      rpmLimit: undefined,
      tpdLimit: 100,
    };
    const tpd = service.acquireRoute(tpdRoute, testEnv, t0, 101);
    expect(tpd.category).toBe('tpd');
    expect(tpd.retryAt).toBe(Date.UTC(2023, 10, 15));

    const disabled = service.acquireRoute({ ...testRoute, id: 'disabled-route', enabled: false }, testEnv, t0);
    expect(disabled.category).toBe('disabled');
    expect(disabled.retryAt).toBe(Number.POSITIVE_INFINITY);

    const missing = service.acquireRoute(
      { ...testRoute, id: 'missing-route', apiKeyEnvVar: 'NO_SUCH_KEY' },
      testEnv,
      t0
    );
    expect(missing.category).toBe('missing_credential');
    expect(missing.retryAt).toBe(Number.POSITIVE_INFINITY);
  });

  it('shares the account cooldown only on explicit account evidence', () => {
    const service = new CircuitBreakerService();
    const t0 = 1700000000000;
    const sharedEnv: Env = { ...testEnv, SHARED_KEY: 'secret' };
    const routeA: ProviderRouteConfig = { ...testRoute, id: 'account-a', apiKeyEnvVar: 'SHARED_KEY' };
    const routeB: ProviderRouteConfig = { ...testRoute, id: 'account-b', apiKeyEnvVar: 'SHARED_KEY' };

    const req = service.acquireRoute(routeA, sharedEnv, t0);
    service.releaseRoute(routeA.id);
    service.recordOutcome(routeA, false, 429, req.generation, 'account', undefined, t0);

    const blocked = service.acquireRoute(routeB, sharedEnv, t0 + 1000);
    expect(blocked.acquired).toBe(false);
    expect(blocked.category).toBe('account_cooldown');
  });

  it('reports the effective route retry across account, circuit, and exhausted windows', () => {
    const service = new CircuitBreakerService();
    const t0 = 1700000000000;
    const env: Env = { ...testEnv, AUTH_KEY: 'secret' };
    const authRoute: ProviderRouteConfig = { ...testRoute, id: 'retry-auth', apiKeyEnvVar: 'AUTH_KEY' };

    const authReq = service.acquireRoute(authRoute, env, t0);
    service.releaseRoute(authRoute.id);
    service.recordOutcome(authRoute, false, 401, authReq.generation, 'account', undefined, t0);

    // 401 keeps the 15-minute route circuit, but the shared account cooldown is one hour.
    expect(service.getCircuit(authRoute.id, t0).cooldownUntil).toBe(t0 + 15 * 60_000);
    expect(service.getRouteRetry(authRoute, t0)).toEqual({
      retryAt: t0 + COOLDOWN_ACCOUNT_MS,
      daily: false,
    });

    const rpdRoute: ProviderRouteConfig = {
      ...testRoute,
      id: 'retry-rpd',
      rpsLimit: undefined,
      rpmLimit: undefined,
      rpdLimit: 1,
    };
    expect(service.acquireRoute(rpdRoute, testEnv, t0).acquired).toBe(true);
    service.releaseRoute(rpdRoute.id);
    expect(service.getRouteRetry(rpdRoute, t0)).toEqual({
      retryAt: Date.UTC(2023, 10, 15),
      daily: true,
    });

    // A prompt that would not fit the remaining minute budget is blocked before the window ends.
    const tpmRoute: ProviderRouteConfig = {
      ...testRoute,
      id: 'retry-tpm',
      rpsLimit: undefined,
      rpmLimit: undefined,
      tpmLimit: 100,
    };
    service.recordTokenUsage(tpmRoute, 90, t0);
    expect(service.getRouteRetry(tpmRoute, t0, 20)).toEqual({
      retryAt: (Math.floor(t0 / 60_000) + 1) * 60_000,
      daily: false,
    });

    // A circuit failure does not hide a longer day-budget exhaustion on the same route.
    const bothRoute: ProviderRouteConfig = {
      ...testRoute,
      id: 'retry-both',
      rpsLimit: undefined,
      rpmLimit: undefined,
      rpdLimit: 1,
    };
    const bothReq = service.acquireRoute(bothRoute, testEnv, t0);
    expect(bothReq.acquired).toBe(true);
    service.releaseRoute(bothRoute.id);
    service.recordOutcome(bothRoute, false, 500, bothReq.generation, 'unknown', undefined, t0);
    expect(service.getRouteRetry(bothRoute, t0)).toEqual({
      retryAt: Date.UTC(2023, 10, 15),
      daily: true,
    });

    // Concurrency is part of the effective retry even when no circuit or window is exhausted.
    const inflightRoute: ProviderRouteConfig = {
      ...testRoute,
      id: 'retry-inflight',
      rpsLimit: undefined,
      rpmLimit: undefined,
      rpdLimit: undefined,
      maxInflight: 1,
    };
    expect(service.acquireRoute(inflightRoute, testEnv, t0).acquired).toBe(true);
    expect(service.getRouteRetry(inflightRoute, t0)).toEqual({
      retryAt: t0 + 1000,
      daily: false,
    });
    service.releaseRoute(inflightRoute.id);
  });
});

describe('Production LatencyHealthTracker and Workload Buckets', () => {
  const trackerRoute: ProviderRouteConfig = {
    id: 'tracker-route',
    name: 'Tracker Route',
    enabled: true,
    priority: 1,
    qualityTier: 'high',
    type: 'openai-compatible',
    modelName: 'tracker-model',
    defaultTimeoutMs: 3500,
    outputCapability: 'json-schema',
    verificationEvidence: 'documented',
  };

  it('maps tokens to workload buckets correctly', () => {
    expect(getWorkloadBucket(20)).toBe('small');
    expect(getWorkloadBucket(49)).toBe('small');
    expect(getWorkloadBucket(50)).toBe('medium');
    expect(getWorkloadBucket(200)).toBe('medium');
    expect(getWorkloadBucket(201)).toBe('large');
    expect(getWorkloadBucket(500)).toBe('large');
  });

  it('uses default timeout during warm-up (< 3 samples)', () => {
    const tracker = new LatencyHealthTracker();
    expect(tracker.calculateTimeout(trackerRoute, 30)).toBe(3500);

    tracker.recordSuccess(trackerRoute.id, 1200, 30);
    expect(tracker.calculateTimeout(trackerRoute, 30)).toBe(3500);

    tracker.recordSuccess(trackerRoute.id, 1300, 30);
    expect(tracker.calculateTimeout(trackerRoute, 30)).toBe(3500);
  });

  it('predicts adaptive timeout using EWMA and deviation once trained (>= 3 samples)', () => {
    const tracker = new LatencyHealthTracker();
    const now = 1700000000000;

    tracker.recordSuccess(trackerRoute.id, 1000, 30, undefined, now);
    tracker.recordSuccess(trackerRoute.id, 1100, 30, undefined, now + 1000);
    tracker.recordSuccess(trackerRoute.id, 1050, 30, undefined, now + 2000);

    // Legacy path: once trained, calculateTimeout reflects bucket EWMA + 2*deviation (clamped [2000, 12000])
    const timeout = tracker.calculateTimeout(trackerRoute, 30, now + 3000);
    expect(timeout).toBeGreaterThanOrEqual(MIN_TIMEOUT_MS);
    expect(timeout).toBeLessThanOrEqual(MAX_TIMEOUT_MS);
  });

  it('treats timeouts as censored lower bounds to directly inflate timeout floor', () => {
    const tracker = new LatencyHealthTracker();
    const now = 1700000000000;

    // Train with 3 samples
    tracker.recordSuccess(trackerRoute.id, 1500, 30, undefined, now);
    tracker.recordSuccess(trackerRoute.id, 1500, 30, undefined, now + 1000);
    tracker.recordSuccess(trackerRoute.id, 1500, 30, undefined, now + 2000);

    const baselineTimeout = tracker.calculateTimeout(trackerRoute, 30, now + 3000);

    // Record censored timeout at 3000ms
    tracker.recordTimeout(trackerRoute.id, 30, 3000, now + 4000);

    const inflatedTimeout = tracker.calculateTimeout(trackerRoute, 30, now + 5000);
    expect(inflatedTimeout).toBeGreaterThan(baselineTimeout);
  });

  it('decays sample confidence when last observation is stale (> 1 hour)', () => {
    const tracker = new LatencyHealthTracker();
    const now = 1700000000000;

    tracker.recordSuccess(trackerRoute.id, 1000, 30, undefined, now);
    tracker.recordSuccess(trackerRoute.id, 1000, 30, undefined, now + 1000);
    tracker.recordSuccess(trackerRoute.id, 1000, 30, undefined, now + 2000);

    const stats = tracker.getStats(trackerRoute.id);
    expect(stats.buckets.small.sampleCount).toBe(3);

    // 2 hours later
    const staleNow = now + 2 * 3600_000;
    tracker.calculateTimeout(trackerRoute, 30, staleNow);
    expect(stats.buckets.small.sampleCount).toBe(2); // Decayed back to warm-up
  });

  it('gives a cold streamed route the full 60 s first-chunk cap while legacy keeps route defaults', () => {
    const tracker = new LatencyHealthTracker();
    expect(tracker.calculateTimeout(trackerRoute, 30, undefined, true)).toBe(60_000);
    expect(tracker.calculateTimeout(trackerRoute, 100, undefined, true)).toBe(60_000);
    expect(tracker.calculateTimeout(trackerRoute, 300, undefined, true)).toBe(60_000);

    // Legacy non-streaming path is unchanged: warm-up uses route defaultTimeoutMs.
    expect(tracker.calculateTimeout(trackerRoute, 30)).toBe(3500);
    expect(tracker.calculateTimeout(trackerRoute, 100)).toBe(3500);
    expect(tracker.calculateTimeout(trackerRoute, 300)).toBe(3500);
  });

  it('computes the streamed budget from the first TTFT sample with the 25% margin floor', () => {
    const tracker = new LatencyHealthTracker();
    const now = 1700000000000;

    tracker.recordSuccess(trackerRoute.id, 30_000, 30, undefined, now);
    // EWMA 30 s, MAD 0 -> 30 + max(0, 7.5) + 0.5 = 38 s
    expect(tracker.calculateTimeout(trackerRoute, 30, now + 1000, true)).toBe(38_000);

    // Uniform samples keep MAD at 0, so the 25% proportional floor still holds.
    tracker.recordSuccess(trackerRoute.id, 10_000, 100, undefined, now + 2000);
    expect(tracker.calculateTimeout(trackerRoute, 100, now + 3000, true)).toBe(13_000);
    tracker.recordSuccess(trackerRoute.id, 10_000, 100, undefined, now + 4000);
    expect(tracker.calculateTimeout(trackerRoute, 100, now + 5000, true)).toBe(13_000);
  });

  it('doubles the streamed budget after a timeout, caps it at 60 s, and resets on success', () => {
    const tracker = new LatencyHealthTracker();
    const now = 1700000000000;

    tracker.recordSuccess(trackerRoute.id, 30_000, 30, undefined, now);
    expect(tracker.calculateTimeout(trackerRoute, 30, now + 1000, true)).toBe(38_000);

    // Cut at the 38 s budget: EWMA becomes 38 s, predicted doubles to 76 s -> capped at 60 s.
    tracker.recordTimeout(trackerRoute.id, 30, 38_000, now + 2000);
    expect(tracker.calculateTimeout(trackerRoute, 30, now + 3000, true)).toBe(60_000);

    // A success clears the timeout streak: EWMA 38*0.7 + 35*0.3 = 37.1 s,
    // MAD 0.3*3 s = 0.9 s -> 37.1 + max(2.7, 9.275) + 0.5 = 46.875 s.
    tracker.recordSuccess(trackerRoute.id, 35_000, 30, undefined, now + 4000);
    expect(tracker.calculateTimeout(trackerRoute, 30, now + 5000, true)).toBe(46_875);
  });

  it('escalates repeated streamed timeouts up to the 60 s cap and keeps a cold timeout at 60 s', () => {
    const tracker = new LatencyHealthTracker();
    const now = 1700000000000;

    // Cold route timed out at the 60 s cap stays at the cap.
    tracker.recordTimeout(trackerRoute.id, 30, 60_000, now);
    expect(tracker.calculateTimeout(trackerRoute, 30, now + 1000, true)).toBe(60_000);

    // Repeated timeouts double 13 s -> 26 s -> 52 s -> capped 60 s.
    const fresh = new LatencyHealthTracker();
    fresh.recordSuccess(trackerRoute.id, 10_000, 30, undefined, now);
    expect(fresh.calculateTimeout(trackerRoute, 30, now + 1000, true)).toBe(13_000);
    fresh.recordTimeout(trackerRoute.id, 30, 13_000, now + 2000);
    expect(fresh.calculateTimeout(trackerRoute, 30, now + 3000, true)).toBe(26_000);
    fresh.recordTimeout(trackerRoute.id, 30, 26_000, now + 4000);
    expect(fresh.calculateTimeout(trackerRoute, 30, now + 5000, true)).toBe(52_000);
    fresh.recordTimeout(trackerRoute.id, 30, 52_000, now + 6000);
    expect(fresh.calculateTimeout(trackerRoute, 30, now + 7000, true)).toBe(60_000);
  });

  it('learns streamed TTFT per workload bucket independently', () => {
    const tracker = new LatencyHealthTracker();
    const now = 1700000000000;

    tracker.recordSuccess(trackerRoute.id, 30_000, 30, undefined, now);

    expect(tracker.calculateTimeout(trackerRoute, 30, now + 1000, true)).toBe(38_000);
    expect(tracker.calculateTimeout(trackerRoute, 100, now + 1000, true)).toBe(60_000);
    expect(tracker.calculateTimeout(trackerRoute, 300, now + 1000, true)).toBe(60_000);
  });

  it('resets a stale streamed bucket back to the 60 s no-data cap after an hour', () => {
    const tracker = new LatencyHealthTracker();
    const now = 1700000000000;

    tracker.recordSuccess(trackerRoute.id, 30_000, 30, undefined, now);
    tracker.recordTimeout(trackerRoute.id, 30, 38_000, now + 1000);
    expect(tracker.calculateTimeout(trackerRoute, 30, now + 2000, true)).toBe(60_000);

    const staleNow = now + 1000 + 60 * 60 * 1000 + 1;
    expect(tracker.calculateTimeout(trackerRoute, 30, staleNow, true)).toBe(60_000);

    const bucket = tracker.getStats(trackerRoute.id).buckets.small;
    expect(bucket.sampleCount).toBe(0);
    expect(bucket.ewmaLatencyMs).toBe(0);
    expect(bucket.meanDeviationMs).toBe(0);
    expect(bucket.consecutiveTimeouts).toBe(0);
    expect(bucket.lastSampleAt).toBe(0);

    // Fresh observations relearn from scratch.
    tracker.recordSuccess(trackerRoute.id, 5_000, 30, undefined, staleNow + 1000);
    expect(tracker.calculateTimeout(trackerRoute, 30, staleNow + 2000, true)).toBe(6_750);
  });

  it('keeps the legacy non-streaming path clamped to [2 s, 12 s]', () => {
    const tracker = new LatencyHealthTracker();
    const now = 1700000000000;

    // Before 3 samples the legacy path returns the route default.
    tracker.recordSuccess(trackerRoute.id, 20_000, 300, undefined, now);
    tracker.recordSuccess(trackerRoute.id, 20_000, 300, undefined, now + 1000);
    expect(tracker.calculateTimeout(trackerRoute, 300, now + 2000)).toBe(3500);

    // Three slow samples clamp to the 12 s legacy ceiling even though MAX_TIMEOUT_MS is 60 s.
    tracker.recordSuccess(trackerRoute.id, 20_000, 300, undefined, now + 2000);
    expect(tracker.calculateTimeout(trackerRoute, 300, now + 3000)).toBe(12_000);

    // Fast samples clamp to the 2 s floor.
    tracker.recordSuccess('fast-legacy', 100, 30, undefined, now);
    tracker.recordSuccess('fast-legacy', 100, 30, undefined, now + 1000);
    tracker.recordSuccess('fast-legacy', 100, 30, undefined, now + 2000);
    expect(tracker.calculateTimeout({ ...trackerRoute, id: 'fast-legacy' }, 30, now + 3000)).toBe(2_000);
  });
});
