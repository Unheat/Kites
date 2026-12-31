/**
 * poolContract.test.ts
 *
 * Guards the split between the answer-estimate budget and the hard output ceiling. Collapsing those
 * two constants is the regression this file exists to catch: with one constant, raising the ceiling
 * to give reasoning room silently doubles the answer estimate, and a reasoning route given only the
 * answer estimate spends it all thinking and returns a truncated object.
 */

import { describe, expect, it } from 'vitest';
import {
  MAX_POOL_ANSWER_TOKENS,
  MAX_POOL_OUTPUT_TOKENS,
  POOL_CLIENT_FIRST_CHUNK_MS,
  POOL_CLIENT_IDLE_MS,
  POOL_CLIENT_RESPONSE_BUFFER_MS,
  POOL_CLIENT_TIMEOUT_MAX_MS,
  POOL_CLIENT_TIMEOUT_MIN_MS,
  POOL_CLIENT_TIMEOUT_MS,
  POOL_LEGACY_CLIENT_TIMEOUT_MS,
  POOL_STREAM_CEILING_MS,
  POOL_STREAM_FALLBACK_TIMEOUT_MS,
  POOL_STREAM_FIRST_CHUNK_MS,
  POOL_STREAM_IDLE_MS,
  POOL_STREAM_WATERFALL_MS,
  POOL_WATERFALL_LEGACY_MS,
  POOL_WATERFALL_MAX_MS,
  REASONING_OUTPUT_HEADROOM,
  outputBudgetForRoute,
  resolveStreamWaterfallBudgetMs,
  resolveWaterfallBudgetMs,
} from './poolContract';

describe('pool timeout contract', () => {
  it('pins the client windows, worker stream bounds and reasoning headroom from the timeout design', () => {
    expect(POOL_CLIENT_TIMEOUT_MS).toBe(120_000);
    expect(POOL_CLIENT_FIRST_CHUNK_MS).toBe(100_000);
    expect(POOL_CLIENT_IDLE_MS).toBe(35_000);
    expect(POOL_LEGACY_CLIENT_TIMEOUT_MS).toBe(30_000);
    expect(POOL_CLIENT_RESPONSE_BUFFER_MS).toBe(5_000);
    expect(POOL_STREAM_WATERFALL_MS).toBe(95_000);
    expect(POOL_STREAM_FIRST_CHUNK_MS).toBe(60_000);
    expect(POOL_STREAM_IDLE_MS).toBe(30_000);
    expect(POOL_STREAM_CEILING_MS).toBe(115_000);
    expect(POOL_STREAM_FALLBACK_TIMEOUT_MS).toBe(90_000);
    expect(POOL_WATERFALL_MAX_MS).toBe(115_000);
    expect(POOL_CLIENT_TIMEOUT_MAX_MS).toBe(120_000);
    expect(REASONING_OUTPUT_HEADROOM).toBe(2048);
    expect(MAX_POOL_OUTPUT_TOKENS).toBe(3072);
  });
});

describe('outputBudgetForRoute', () => {
  it('never asks for more than the answer budget on a route that does not think', () => {
    expect(outputBudgetForRoute(undefined, undefined)).toBe(MAX_POOL_ANSWER_TOKENS);
    expect(outputBudgetForRoute(500, false)).toBe(500);
    // A caller asking for more than the answer estimate is clamped, not trusted.
    expect(outputBudgetForRoute(9999, false)).toBe(MAX_POOL_ANSWER_TOKENS);
  });

  it('adds reasoning headroom on a thinking route so thinking cannot eat the answer', () => {
    expect(outputBudgetForRoute(MAX_POOL_ANSWER_TOKENS, true)).toBe(MAX_POOL_OUTPUT_TOKENS);
    expect(outputBudgetForRoute(64, true)).toBe(64 + REASONING_OUTPUT_HEADROOM);
    expect(outputBudgetForRoute(undefined, true)).toBe(MAX_POOL_OUTPUT_TOKENS);
  });

  it('clamps zero and negative answer budgets to zero before adding headroom', () => {
    expect(outputBudgetForRoute(0, false)).toBe(0);
    expect(outputBudgetForRoute(0, true)).toBe(REASONING_OUTPUT_HEADROOM);
    expect(outputBudgetForRoute(-5, false)).toBe(0);
    expect(outputBudgetForRoute(-5, true)).toBe(REASONING_OUTPUT_HEADROOM);
  });

  it('falls back to the default answer budget for a non-finite answer budget', () => {
    expect(outputBudgetForRoute(Number.NaN, false)).toBe(MAX_POOL_ANSWER_TOKENS);
    expect(outputBudgetForRoute(Number.NaN, true)).toBe(MAX_POOL_OUTPUT_TOKENS);
    expect(outputBudgetForRoute(Number.POSITIVE_INFINITY, false)).toBe(MAX_POOL_ANSWER_TOKENS);
    expect(outputBudgetForRoute(Number.NEGATIVE_INFINITY, false)).toBe(MAX_POOL_ANSWER_TOKENS);
  });
});

describe('resolveWaterfallBudgetMs', () => {
  it('keeps the legacy 12.5 s budget for clients that announce no timeout', () => {
    expect(resolveWaterfallBudgetMs(undefined)).toBe(POOL_WATERFALL_LEGACY_MS);
  });

  it('leaves the response buffer free for the current 120 s client', () => {
    expect(resolveWaterfallBudgetMs(POOL_CLIENT_TIMEOUT_MS)).toBe(POOL_WATERFALL_MAX_MS);
    expect(resolveWaterfallBudgetMs(POOL_CLIENT_TIMEOUT_MS)).toBe(115_000);
  });

  it('clamps announced timeouts that are too small or too large', () => {
    expect(resolveWaterfallBudgetMs(POOL_CLIENT_TIMEOUT_MIN_MS)).toBe(POOL_WATERFALL_LEGACY_MS);
    expect(resolveWaterfallBudgetMs(POOL_CLIENT_TIMEOUT_MAX_MS)).toBe(POOL_WATERFALL_MAX_MS);
    expect(resolveWaterfallBudgetMs(20_000)).toBe(15_000);
  });

  it('clamps at the exact legacy and maximum boundaries', () => {
    expect(resolveWaterfallBudgetMs(POOL_WATERFALL_LEGACY_MS + POOL_CLIENT_RESPONSE_BUFFER_MS)).toBe(POOL_WATERFALL_LEGACY_MS);
    expect(resolveWaterfallBudgetMs(POOL_WATERFALL_MAX_MS + POOL_CLIENT_RESPONSE_BUFFER_MS)).toBe(POOL_WATERFALL_MAX_MS);
  });

  it('falls back to the legacy budget for a non-finite timeout', () => {
    expect(resolveWaterfallBudgetMs(Number.NaN)).toBe(POOL_WATERFALL_LEGACY_MS);
    expect(resolveWaterfallBudgetMs(Number.POSITIVE_INFINITY)).toBe(POOL_WATERFALL_MAX_MS);
  });
});

describe('resolveStreamWaterfallBudgetMs', () => {
  it('caps the streamed waterfall at 95 s for the current 120 s client', () => {
    expect(resolveStreamWaterfallBudgetMs(POOL_CLIENT_TIMEOUT_MS)).toBe(POOL_STREAM_WATERFALL_MS);
    expect(resolveStreamWaterfallBudgetMs(POOL_CLIENT_TIMEOUT_MAX_MS)).toBe(95_000);
  });

  it('keeps the client budget minus the 5 s buffer when it is tighter than 95 s', () => {
    expect(resolveStreamWaterfallBudgetMs(60_000)).toBe(55_000);
    expect(resolveStreamWaterfallBudgetMs(30_000)).toBe(25_000);
    expect(resolveStreamWaterfallBudgetMs(10_000)).toBe(5_000);
  });

  it('keeps the legacy 12.5 s deadline for clients that announce no timeout', () => {
    expect(resolveStreamWaterfallBudgetMs(undefined)).toBe(POOL_WATERFALL_LEGACY_MS);
    expect(resolveStreamWaterfallBudgetMs(Number.NaN)).toBe(POOL_WATERFALL_LEGACY_MS);
  });
});
