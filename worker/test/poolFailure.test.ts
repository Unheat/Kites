import { describe, it, expect } from 'vitest';
import {
  resolvePoolFailure,
  DAILY_RETRY_HINT_MS,
  MAX_POOL_RETRY_AFTER_SECONDS,
} from '../src/routing/poolFailure';

const NOW = 1_700_000_000_000;

describe('Whole-pool failure resolution', () => {
  it('reports unconfigured when no route was dispatched and every skip is config', () => {
    expect(
      resolvePoolFailure({
        skipped: [{ category: 'disabled' }, { category: 'missing_credential' }],
        hasAttempts: false,
        now: NOW,
      })
    ).toEqual({ cause: 'unconfigured' });
  });

  it('reports cooling_down with the earliest short effective retry', () => {
    expect(
      resolvePoolFailure({
        skipped: [],
        routeRetries: [{ retryAt: NOW + 30_000 }, { retryAt: NOW + 1_000 }],
        hasAttempts: false,
        now: NOW,
      })
    ).toEqual({ cause: 'cooling_down', retryAfterSeconds: 1 });
  });

  it('uses the effective retry for dispatched failures', () => {
    expect(
      resolvePoolFailure({
        skipped: [],
        routeRetries: [{ retryAt: NOW + 60_000 }],
        hasAttempts: true,
        now: NOW,
      })
    ).toEqual({ cause: 'cooling_down', retryAfterSeconds: 60 });
  });

  it('keeps daily_exhausted when the daily reset is soon', () => {
    expect(
      resolvePoolFailure({
        skipped: [{ category: 'rpd' }],
        routeRetries: [{ retryAt: NOW + 30 * 60_000, daily: true }],
        hasAttempts: false,
        now: NOW,
      })
    ).toEqual({ cause: 'daily_exhausted', retryAfterSeconds: 1800 });
  });

  it('prefers a transient route over a daily one that is still exhausted', () => {
    expect(
      resolvePoolFailure({
        skipped: [],
        routeRetries: [
          { retryAt: NOW + 12 * 60 * 60_000, daily: true },
          { retryAt: NOW + 10_000 },
        ],
        hasAttempts: false,
        now: NOW,
      })
    ).toEqual({ cause: 'cooling_down', retryAfterSeconds: 10 });
  });

  it('reports daily_exhausted for a day-scale wait and caps the header', () => {
    expect(
      resolvePoolFailure({
        skipped: [],
        routeRetries: [{ retryAt: NOW + DAILY_RETRY_HINT_MS + 1, daily: true }],
        hasAttempts: false,
        now: NOW,
      })
    ).toEqual({
      cause: 'daily_exhausted',
      retryAfterSeconds: Math.ceil((DAILY_RETRY_HINT_MS + 1) / 1000),
    });

    expect(
      resolvePoolFailure({
        skipped: [],
        routeRetries: [{ retryAt: NOW + 48 * 60 * 60_000, daily: true }],
        hasAttempts: false,
        now: NOW,
      })
    ).toEqual({ cause: 'daily_exhausted', retryAfterSeconds: MAX_POOL_RETRY_AFTER_SECONDS });
  });

  it('does not let a skip category shorten the effective retry', () => {
    // The route is skipped as circuit_open, but its own day budget runs to midnight. The effective
    // retry, not the skip's first-cause time, must decide the hint and the daily cause.
    expect(
      resolvePoolFailure({
        skipped: [{ category: 'circuit_open' }],
        routeRetries: [{ retryAt: NOW + 12 * 60 * 60_000, daily: true }],
        hasAttempts: true,
        now: NOW,
      })
    ).toEqual({ cause: 'daily_exhausted', retryAfterSeconds: 12 * 3600 });
  });

  it('reports upstream_failed when nothing identifies a recovery time', () => {
    expect(resolvePoolFailure({ skipped: [], hasAttempts: true, now: NOW })).toEqual({
      cause: 'upstream_failed',
    });
  });

  it('includes a capacity retry hint', () => {
    expect(
      resolvePoolFailure({
        skipped: [],
        capacityRetryAt: NOW + 2_000,
        hasAttempts: true,
        now: NOW,
      })
    ).toEqual({ cause: 'cooling_down', retryAfterSeconds: 2 });
  });
});
