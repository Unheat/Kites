/**
 * Production deploy smoke authentication.
 *
 * A dedicated production-only bearer secret unlocks the normal protected routes for automated
 * post-deploy verification. It is verified in constant time, maps to its own quota bucket with a
 * 5-requests/hour policy, and counts every authenticated smoke request toward a rolling hourly
 * edge limit so a leaked credential cannot be used to probe or spend provider allowance.
 */

import type { Env } from '../types';
import type { QuotaPolicy } from '../durable/quotaService';
import { hashUserSubject } from '../auth/google';
import { constantTimeTokenMatches } from './token-match';

/** Maximum authenticated smoke requests allowed per rolling hour. */
export const DEPLOY_SMOKE_MAX_REQUESTS_PER_HOUR = 5;

/** Rolling hourly quota policy for the deploy smoke identity's own bucket. */
export const DEPLOY_SMOKE_QUOTA_POLICY: QuotaPolicy = {
  limit: DEPLOY_SMOKE_MAX_REQUESTS_PER_HOUR,
  windowMs: 60 * 60 * 1000,
  attemptLimit: DEPLOY_SMOKE_MAX_REQUESTS_PER_HOUR,
  attemptFlushEvery: 1,
  period: 'hour',
};

/** Namespaced subject hashed into the deploy smoke quota bucket. */
export const DEPLOY_SMOKE_SUBJECT = 'deploy-smoke:production';

const DEPLOY_SMOKE_WINDOW_MS = 60 * 60 * 1000;

/** Timestamps of authenticated smoke requests in the current rolling hour (best-effort isolate state). */
let recentSmokeRequests: number[] = [];

/**
 * Reports whether this deployment is production.
 *
 * Staging and any other named environment fail closed for the deploy smoke token. Undefined keeps
 * the historical production config (which sets no environment variable) working; an explicit
 * `production` value is accepted too.
 *
 * @param env - Worker environment bindings.
 * @returns True when the deploy smoke token may be accepted.
 */
export function isProductionEnvironment(env: Env): boolean {
  return env.ENVIRONMENT === undefined || env.ENVIRONMENT === 'production';
}

/**
 * Checks and records one authenticated smoke request against the rolling hourly edge limit.
 *
 * This complements the Durable Object bucket: it also covers read-only `/v1/quota` requests and
 * is intentionally best-effort per isolate, while the DO quota policy enforces the durable
 * completion/attempt cap.
 *
 * @param now - Clock used for the rolling window.
 * @returns Whether the request is allowed, plus Retry-After seconds when refused.
 */
export function checkDeploySmokeRateLimit(now = Date.now()): {
  allowed: boolean;
  retryAfterSeconds?: number;
} {
  recentSmokeRequests = recentSmokeRequests.filter(
    (timestamp) => now - timestamp < DEPLOY_SMOKE_WINDOW_MS
  );
  if (recentSmokeRequests.length >= DEPLOY_SMOKE_MAX_REQUESTS_PER_HOUR) {
    const retryAt = recentSmokeRequests[0] + DEPLOY_SMOKE_WINDOW_MS;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((retryAt - now) / 1000)),
    };
  }
  recentSmokeRequests.push(now);
  return { allowed: true };
}

/** Clears the in-memory rolling window between tests. */
export function resetDeploySmokeRateLimitForTesting(): void {
  recentSmokeRequests = [];
}

/** Result of trying to authenticate a bearer token as the deploy smoke identity. */
export type DeploySmokeAuthResult =
  | { kind: 'none' }
  | { kind: 'rate_limited'; retryAfterSeconds?: number }
  | { kind: 'match'; userHash: string; quotaPolicy: QuotaPolicy };

/**
 * Authenticates a bearer token as the production deploy smoke identity.
 *
 * Returns `none` when the secret is unset, the deployment is not production, the token does not
 * match in constant time, or the salt is missing, so the caller falls through to normal Google
 * verification.
 *
 * @param token - Bearer token extracted from the Authorization header.
 * @param env - Worker environment bindings and secrets.
 * @returns Match with smoke identity and policy, rate_limited, or none.
 */
export async function authenticateDeploySmokeToken(
  token: string,
  env: Env
): Promise<DeploySmokeAuthResult> {
  const configured = env.DEPLOY_SMOKE_TOKEN;
  if (typeof configured !== 'string' || configured.length === 0) return { kind: 'none' };
  if (!isProductionEnvironment(env)) return { kind: 'none' };
  if (!(await constantTimeTokenMatches(token, configured))) return { kind: 'none' };

  const salt = env.JWT_SALT;
  if (typeof salt !== 'string' || salt.trim() === '') return { kind: 'none' };

  const rate = checkDeploySmokeRateLimit();
  if (!rate.allowed) {
    return { kind: 'rate_limited', retryAfterSeconds: rate.retryAfterSeconds };
  }

  const userHash = await hashUserSubject(DEPLOY_SMOKE_SUBJECT, salt);
  return { kind: 'match', userHash, quotaPolicy: DEPLOY_SMOKE_QUOTA_POLICY };
}
