import { describe, it, expect } from 'vitest';
import {
  calculateRouteCooldown,
  classifyUpstreamError,
  isExplicitAccountScopeError,
  COOLDOWN_ACCOUNT_MS,
  COOLDOWN_AUTH_MS,
  COOLDOWN_BURST_MS,
  COOLDOWN_DAILY_MS,
  COOLDOWN_RATE_LIMIT_MS,
  COOLDOWN_REQUEST_REJECTED_MS,
  MAX_RETRY_AFTER_MS,
} from '../src/routing/errorTaxonomy';

describe('Upstream error taxonomy', () => {
  it('classifies per-second, per-minute, per-day and account signals', () => {
    expect(classifyUpstreamError('Rate limit: 2 requests per second').errorClass).toBe('burst');
    expect(classifyUpstreamError('Too many concurrent requests').errorClass).toBe('burst');
    expect(classifyUpstreamError('Rate limit reached on requests per minute (RPM)').errorClass).toBe('minute');
    expect(classifyUpstreamError('Daily request limit reached').errorClass).toBe('daily');
    expect(classifyUpstreamError('requests per day (RPD): Limit 1000').errorClass).toBe('daily');
    expect(classifyUpstreamError('{"error":{"code":"insufficient_quota"}}').errorClass).toBe('account');
    expect(classifyUpstreamError('Your credit balance is too low').errorClass).toBe('account');
    expect(classifyUpstreamError('something else').errorClass).toBe('unknown');
    expect(classifyUpstreamError('').errorClass).toBe('unknown');
  });

  it('classifies hyphenated per-day, per-min and per-second rate-limit bodies', () => {
    expect(classifyUpstreamError('Rate limit exceeded: free-models-per-day').errorClass).toBe('daily');
    expect(classifyUpstreamError('Rate limit exceeded: free-models-per-min').errorClass).toBe('minute');
    expect(classifyUpstreamError('Rate limit exceeded: free-models-per-second').errorClass).toBe('burst');
  });

  it('extracts a bounded retry-in hint from Google-style 429 bodies', () => {
    const googleBody =
      'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 30. Please retry in 42.7s';
    expect(classifyUpstreamError(googleBody)).toEqual({
      errorClass: 'unknown',
      signal: 'unknown',
      retryAfterSeconds: 43,
    });
    expect(classifyUpstreamError('Please retry in 99999s').retryAfterSeconds).toBe(3600);
  });

  it('applies scope-specific 429 cooldowns', () => {
    expect(calculateRouteCooldown(429, 'burst')).toBe(COOLDOWN_BURST_MS);
    expect(calculateRouteCooldown(429, 'minute')).toBe(COOLDOWN_RATE_LIMIT_MS);
    expect(calculateRouteCooldown(429, 'daily')).toBe(COOLDOWN_DAILY_MS);
    expect(calculateRouteCooldown(429, 'account')).toBe(COOLDOWN_ACCOUNT_MS);
  });

  it('honors Retry-After above the scope and caps an unbounded value', () => {
    expect(calculateRouteCooldown(429, 'daily', 15)).toBe(15_000);
    expect(calculateRouteCooldown(429, 'burst', 999_999)).toBe(MAX_RETRY_AFTER_MS);
  });

  it('uses long cooldowns for auth and request rejections', () => {
    expect(calculateRouteCooldown(401, 'unknown')).toBe(COOLDOWN_AUTH_MS);
    expect(calculateRouteCooldown(403, 'unknown')).toBe(COOLDOWN_AUTH_MS);
    expect(calculateRouteCooldown(400, 'unknown')).toBe(COOLDOWN_REQUEST_REJECTED_MS);
    expect(calculateRouteCooldown(410, 'unknown')).toBe(COOLDOWN_REQUEST_REJECTED_MS);
    expect(calculateRouteCooldown(422, 'unknown')).toBe(COOLDOWN_REQUEST_REJECTED_MS);
    // An auth failure keeps the short route cooldown even when account evidence is present; the
    // shared 1-hour account cooldown is applied by the circuit service on top.
    expect(calculateRouteCooldown(401, 'account')).toBe(COOLDOWN_AUTH_MS);
    expect(calculateRouteCooldown(400, 'account')).toBe(COOLDOWN_ACCOUNT_MS);
  });

  it('keeps the timeout and 5xx ladders', () => {
    expect(calculateRouteCooldown(408, 'unknown', undefined, 1)).toBe(5_000);
    expect(calculateRouteCooldown(408, 'unknown', undefined, 2)).toBe(15_000);
    expect(calculateRouteCooldown(408, 'unknown', undefined, 3)).toBe(30_000);
    expect(calculateRouteCooldown(408, 'unknown', undefined, 4)).toBe(60_000);
    expect(calculateRouteCooldown(408, 'unknown', undefined, 5)).toBe(120_000);
    expect(calculateRouteCooldown(408, 'unknown', undefined, 6)).toBe(300_000);
    expect(calculateRouteCooldown(408, 'unknown', undefined, 9)).toBe(300_000);
    expect(calculateRouteCooldown(500, 'unknown', undefined, 1)).toBe(10_000);
    expect(calculateRouteCooldown(503, 'unknown', undefined, 2)).toBe(30_000);
    expect(calculateRouteCooldown(502, 'unknown', undefined, 3)).toBe(120_000);
    expect(calculateRouteCooldown(500, 'unknown', undefined, 4)).toBe(300_000);
  });

  it('separates account scope from generic 429 and daily wording', () => {
    expect(isExplicitAccountScopeError(402, 'unknown')).toBe(true);
    expect(isExplicitAccountScopeError(401, 'account')).toBe(true);
    expect(isExplicitAccountScopeError(429, 'daily')).toBe(false);
    expect(isExplicitAccountScopeError(429, 'unknown')).toBe(false);
  });
});
