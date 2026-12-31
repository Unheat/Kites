/**
 * Upstream Error Taxonomy and Cooldown Calculation
 *
 * One allowlisted signal catalog classifies a bounded upstream error body into a scope
 * (`burst`, `minute`, `daily`, `account`) and derives the route cooldown from that scope.
 *
 * Raw provider text is consumed only inside {@link classifyUpstreamError}; it is never retained,
 * logged, or returned to a client. Only the allowlisted class/signal leaves this module.
 */

/** Coarse scope of an upstream failure, used to choose a cooldown instead of guessing from status. */
export type UpstreamErrorClass = 'burst' | 'minute' | 'daily' | 'account' | 'unknown';

/** One allowlisted signal and the scope it proves. */
export interface UpstreamErrorSignal {
  /** Stable id for tests/logs; never provider prose. */
  id: string;
  /** Cooldown scope this signal establishes. */
  errorClass: Exclude<UpstreamErrorClass, 'unknown'>;
  /** Lowercase substrings that identify the signal inside a bounded error body. */
  matches: readonly string[];
}

/**
 * Canonical error-signal catalog.
 *
 * Order is precedence: account exhaustion wins over a rate window, and a per-second/concurrency
 * signal wins over a broader minute/day mention in the same body.
 */
export const UPSTREAM_ERROR_SIGNALS: readonly UpstreamErrorSignal[] = [
  // The credential/account itself is unusable. Sharing the cooldown across routes on one key is
  // justified only by these explicit signals (or HTTP 402).
  { id: 'account_deactivated', errorClass: 'account', matches: ['account_deactivated'] },
  { id: 'billing_not_active', errorClass: 'account', matches: ['billing_not_active'] },
  { id: 'insufficient_funds', errorClass: 'account', matches: ['insufficient_funds'] },
  { id: 'insufficient_quota', errorClass: 'account', matches: ['insufficient_quota'] },
  { id: 'credit_balance', errorClass: 'account', matches: ['credit balance'] },
  { id: 'organization_restricted', errorClass: 'account', matches: ['organization_restricted'] },
  { id: 'account_suspended', errorClass: 'account', matches: ['account suspended'] },
  { id: 'billing_hard_limit_reached', errorClass: 'account', matches: ['billing_hard_limit_reached'] },

  // A short per-second/concurrency window. Re-probing after two seconds is safe and cheap.
  {
    id: 'burst_limit',
    errorClass: 'burst',
    matches: ['per second', 'per-second', 'concurrency limit', 'too many concurrent'],
  },

  // A daily request/token budget. Do not hammer the route every minute for the rest of the day.
  {
    id: 'daily_limit',
    errorClass: 'daily',
    matches: ['per day', 'per-day', 'daily limit', 'daily request limit', 'daily token limit', 'daily quota'],
  },

  // A minute request/token budget (also the safe default for a generic 429).
  {
    id: 'minute_limit',
    errorClass: 'minute',
    matches: ['per minute', 'per-min'],
  },
];

/** Short burst cooldown for an explicit per-second/concurrency rejection. */
export const COOLDOWN_BURST_MS = 2_000;
/** Standard rate-limit cooldown (one minute window). */
export const COOLDOWN_RATE_LIMIT_MS = 60_000;
/** Daily-budget cooldown: long enough to stop probing every minute, short enough to recover. */
export const COOLDOWN_DAILY_MS = 5 * 60_000;
/** Credential/config rejection: stop re-probing a dead key every few seconds. */
export const COOLDOWN_AUTH_MS = 15 * 60_000;
/** Request/model rejection: the route is reachable but this request shape is wrong. */
export const COOLDOWN_REQUEST_REJECTED_MS = 5 * 60_000;
/** Explicit account-scope exhaustion: do not spend calls on the credential for an hour. */
export const COOLDOWN_ACCOUNT_MS = 60 * 60_000;
/**
 * Escalating 408 cooldown ladder across consecutive timeouts.
 *
 * A dead route is probed rarely instead of consuming the 95 s waterfall on every request.
 */
export const TIMEOUT_COOLDOWN_STEPS_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000] as const;
/** First gateway/connection timeout. */
export const COOLDOWN_TIMEOUT_FIRST_MS = TIMEOUT_COOLDOWN_STEPS_MS[0];
/** Second consecutive gateway/connection timeout. */
export const COOLDOWN_TIMEOUT_CONSECUTIVE_MS = TIMEOUT_COOLDOWN_STEPS_MS[1];
/** Fallback when a cooldown step is somehow unavailable. */
export const COOLDOWN_DEFAULT_MS = 30_000;
/** Hard ceiling for an upstream `Retry-After`, so a bad header cannot bench a route indefinitely. */
export const MAX_RETRY_AFTER_MS = 60 * 60_000;
/** Escalating 5xx/network backoff steps. */
export const BACKOFF_5XX_STEPS_MS = [10_000, 30_000, 120_000, 300_000] as const;

/** Relative retry hint carried by provider 429 bodies such as Google's `Please retry in 42.7s`. */
const RETRY_IN_SECONDS_PATTERN = /retry in (\d+(?:\.\d+)?)\s*s/;

/** Classification result for one bounded upstream error body. */
export interface UpstreamErrorClassification {
  /** Coarse cooldown scope. */
  errorClass: UpstreamErrorClass;
  /** Allowlisted signal id, or `unknown`. */
  signal: string;
  /** Bounded retry hint extracted from the body, when present. */
  retryAfterSeconds?: number;
}

/**
 * Extracts a whole-second retry hint from a lowercased bounded error body.
 *
 * @param lower - Lowercased error body text.
 * @returns Seconds to wait, rounded up and capped at one hour, or undefined when absent/invalid.
 */
function extractRetryInSeconds(lower: string): number | undefined {
  const match = RETRY_IN_SECONDS_PATTERN.exec(lower);
  if (!match) return undefined;
  const seconds = Math.ceil(Number(match[1]));
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.min(seconds, MAX_RETRY_AFTER_MS / 1000);
}

/**
 * Classifies a bounded upstream error body without retaining the provider text.
 *
 * @param raw - Bounded error body text. Missing/empty input classifies as `unknown`.
 * @returns The first matching allowlisted scope, or `unknown`, plus a bounded body retry hint.
 */
export function classifyUpstreamError(raw: string): UpstreamErrorClassification {
  if (typeof raw !== 'string' || raw.length === 0) {
    return { errorClass: 'unknown', signal: 'unknown' };
  }
  const lower = raw.toLowerCase();
  const retryAfterSeconds = extractRetryInSeconds(lower);
  const hint = retryAfterSeconds === undefined ? {} : { retryAfterSeconds };
  for (const signal of UPSTREAM_ERROR_SIGNALS) {
    if (signal.matches.some((match) => lower.includes(match))) {
      return { errorClass: signal.errorClass, signal: signal.id, ...hint };
    }
  }
  return { errorClass: 'unknown', signal: 'unknown', ...hint };
}

/**
 * Checks whether a failure proves the whole account/credential is suspended or exhausted.
 * Generic 429s and daily wording alone are not account evidence.
 *
 * @param statusCode - Upstream HTTP status.
 * @param errorClass - Allowlisted class from the adapter.
 * @returns True when the shared account cooldown applies.
 */
export function isExplicitAccountScopeError(
  statusCode: number,
  errorClass?: UpstreamErrorClass
): boolean {
  return statusCode === 402 || errorClass === 'account';
}

/**
 * Calculates the route cooldown from status plus the allowlisted error scope.
 *
 * Precedence: upstream `Retry-After` (capped) → 402 → timeout → auth → other account-class
 * exhaustion → other 4xx → rate-limit scope → escalating 5xx ladder. A 401/403 keeps the shorter
 * route cooldown even with account evidence; the shared account cooldown is applied separately.
 *
 * @param statusCode - Upstream HTTP status, or a synthetic 502 for invalid output.
 * @param errorClass - Allowlisted class from the adapter; raw provider text never reaches here.
 * @param retryAfterSeconds - Explicit upstream Retry-After, if any.
 * @param consecutiveFailures - Current 5xx/408 streak after decay.
 * @returns Cooldown duration in milliseconds.
 */
export function calculateRouteCooldown(
  statusCode: number,
  errorClass?: UpstreamErrorClass,
  retryAfterSeconds?: number,
  consecutiveFailures = 1
): number {
  // 1. Upstream Retry-After wins, but never trust an unbounded value.
  if (retryAfterSeconds && retryAfterSeconds > 0) {
    return Math.min(retryAfterSeconds * 1000, MAX_RETRY_AFTER_MS);
  }

  // 2. Payment required is unambiguously account-scope.
  if (statusCode === 402) {
    return COOLDOWN_ACCOUNT_MS;
  }

  // 3. Gateway / connection timeout: escalating ladder across consecutive timeouts.
  if (statusCode === 408) {
    const stepIdx = Math.min(
      Math.max(0, consecutiveFailures - 1),
      TIMEOUT_COOLDOWN_STEPS_MS.length - 1
    );
    return TIMEOUT_COOLDOWN_STEPS_MS[stepIdx] ?? COOLDOWN_TIMEOUT_CONSECUTIVE_MS;
  }

  // 4. Authentication rejection: 15 minutes for the route. Account evidence additionally sets the
  //    shared 1-hour cooldown in CircuitBreakerService, which is the longer constraint.
  if (statusCode === 401 || statusCode === 403) {
    return COOLDOWN_AUTH_MS;
  }

  // 5. Other explicit account exhaustion (e.g. a 400/429 carrying insufficient_quota).
  if (errorClass === 'account') {
    return COOLDOWN_ACCOUNT_MS;
  }

  // 6. Other request rejections: model retired, wrong request shape, broken catalog entry.
  if (statusCode >= 400 && statusCode < 500 && statusCode !== 429) {
    return COOLDOWN_REQUEST_REJECTED_MS;
  }

  // 7. Rate limits: only the allowlisted scope decides the window.
  if (statusCode === 429) {
    if (errorClass === 'burst') return COOLDOWN_BURST_MS;
    if (errorClass === 'daily') return COOLDOWN_DAILY_MS;
    return COOLDOWN_RATE_LIMIT_MS;
  }

  // 8. Server errors / network exceptions.
  const stepIdx = Math.min(Math.max(0, consecutiveFailures - 1), BACKOFF_5XX_STEPS_MS.length - 1);
  return BACKOFF_5XX_STEPS_MS[stepIdx] ?? COOLDOWN_DEFAULT_MS;
}
