/**
 * Whole-pool failure resolution.
 *
 * The waterfall knows why each route was skipped or how long each failed route is cooling down.
 * This module turns that evidence into one coarse client-safe cause and a bounded Retry-After hint.
 * It is pure and never receives provider text, secrets, or route ids.
 */

import type { RouteRejectionCategory } from './circuitBreaker';

/** Coarse, client-safe reason the whole pool could not serve a request. */
export type PoolFailureCause = 'cooling_down' | 'daily_exhausted' | 'unconfigured' | 'upstream_failed';

/** Waits longer than this are treated as day-scale exhaustion rather than a short cooldown. */
export const DAILY_RETRY_HINT_MS = 60 * 60_000;

/** Upper bound for the pool-level Retry-After header. */
export const MAX_POOL_RETRY_AFTER_SECONDS = 24 * 60 * 60;

/** One route rejected before dispatch. */
export interface PoolSkipEvidence {
  /** Why the route was rejected. */
  category?: RouteRejectionCategory;
}

/** Effective recovery evidence for one route, whether skipped or dispatched. */
export interface PoolRouteRetry {
  /** Earliest time every known constraint on this route has cleared. */
  retryAt: number;
  /** Whether the binding constraint is a UTC day budget. */
  daily?: boolean;
}

/** Inputs collected by the waterfall when no route produced a usable answer. */
export interface PoolFailureInput {
  /** Routes rejected before dispatch. */
  skipped: readonly PoolSkipEvidence[];
  /** Effective recovery evidence for every route, skipped or dispatched. */
  routeRetries?: readonly PoolRouteRetry[];
  /** Earliest time a capacity-rejected adapter could accept work again. */
  capacityRetryAt?: number;
  /** Whether at least one route was dispatched. */
  hasAttempts: boolean;
  /** Current epoch timestamp. */
  now: number;
}

/** Structured skip diagnostic. No provider text, secret, or prompt content. */
export interface PoolSkipLogEntry {
  event: 'skip';
  routeId: string;
  category?: RouteRejectionCategory;
  reason?: string;
}

/**
 * Builds the documented per-route skip log entry.
 *
 * @param routeId - Route that was not dispatched.
 * @param category - Machine-readable rejection category.
 * @param reason - Static local reason; never upstream text.
 * @returns Log-safe skip evidence.
 */
export function buildPoolSkipLog(
  routeId: string,
  category: RouteRejectionCategory | undefined,
  reason: string | undefined
): PoolSkipLogEntry {
  return { event: 'skip', routeId, category, reason };
}

/** Resolution used by the all-providers-down response. */
export interface PoolFailureResolution {
  /** Coarse cause safe to expose to a client. */
  cause: PoolFailureCause;
  /** Whole seconds until the earliest known recovery, when known. */
  retryAfterSeconds?: number;
}

/**
 * Resolves the whole-pool failure cause and retry hint from the collected evidence.
 *
 * @param input - Skip/cooldown evidence and the current time.
 * @returns Coarse cause plus an optional bounded Retry-After value.
 */
export function resolvePoolFailure(input: PoolFailureInput): PoolFailureResolution {
  let earliestRetryAt = Number.POSITIVE_INFINITY;
  let earliestIsDaily = false;

  const consider = (retryAt: number | undefined, isDaily: boolean): void => {
    if (typeof retryAt !== 'number' || !Number.isFinite(retryAt) || retryAt <= input.now) return;
    if (retryAt < earliestRetryAt) {
      earliestRetryAt = retryAt;
      earliestIsDaily = isDaily;
    }
  };

  for (const route of input.routeRetries ?? []) {
    consider(route.retryAt, route.daily === true);
  }
  consider(input.capacityRetryAt, false);

  const allUnconfigured =
    !input.hasAttempts &&
    input.skipped.length > 0 &&
    input.skipped.every(
      (entry) => entry.category === 'disabled' || entry.category === 'missing_credential'
    );

  if (allUnconfigured) {
    return { cause: 'unconfigured' };
  }

  if (!Number.isFinite(earliestRetryAt)) {
    return { cause: 'upstream_failed' };
  }

  const waitMs = Math.max(0, earliestRetryAt - input.now);
  return {
    // A daily-budget recovery is daily_exhausted even when midnight is close; the retry hint
    // still reflects the real wait. A transient route that can retry sooner wins the cause.
    cause:
      earliestIsDaily || waitMs > DAILY_RETRY_HINT_MS ? 'daily_exhausted' : 'cooling_down',
    retryAfterSeconds: Math.min(
      Math.max(Math.ceil(waitMs / 1000), 1),
      MAX_POOL_RETRY_AFTER_SECONDS
    ),
  };
}
