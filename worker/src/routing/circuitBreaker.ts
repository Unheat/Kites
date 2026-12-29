/**
 * Circuit Breaker and Proactive Rate Limiting Service
 *
 * Implements fixed-window RPS/RPM/RPD and token-budget counters plus the
 * CLOSED / OPEN / HALF-OPEN state machine. Enforces one time-bounded HALF-OPEN probe,
 * in-flight acquisition/release, maxInflight bounds, generation counters against stale outcomes,
 * failure-streak decay, and explicit account-level cooldown tracking.
 *
 * Provider counters and circuit state are intentionally best-effort burst state: authoritative
 * user/global quota lives in Durable Object SQLite. The upstream 429 remains the backstop after a
 * Durable Object eviction or deploy.
 */

import { ProviderRouteConfig } from '../config/providers';
import { Env, ProviderCircuitState } from '../types';
import {
  calculateRouteCooldown,
  COOLDOWN_ACCOUNT_MS,
  isExplicitAccountScopeError,
  type UpstreamErrorClass,
} from './errorTaxonomy';
import { MAX_TIMEOUT_MS } from './latencyHealth';
import { nextUtcMidnightMs } from '../shared/time';

/** A failure streak older than this no longer describes a contiguous outage. */
const FAILURE_STREAK_DECAY_MS = 10 * 60 * 1000;

/** A HALF-OPEN probe must be bounded by the longest adaptive timeout plus transport slack. */
export const HALF_OPEN_PROBE_LEASE_MS = MAX_TIMEOUT_MS + 2_000;

/** A route at its concurrency cap will usually free a slot quickly. */
const INFLIGHT_RETRY_HINT_MS = 1_000;

/** Why a route was not dispatched. */
export type RouteRejectionCategory =
  | 'disabled'
  | 'missing_credential'
  | 'account_cooldown'
  | 'max_inflight'
  | 'circuit_open'
  | 'probe_in_flight'
  | 'rps'
  | 'rpm'
  | 'rpd'
  | 'tpm'
  | 'tpd';

/** One fixed-window limit that currently blocks dispatch. */
interface ExhaustedWindow {
  category: Extract<RouteRejectionCategory, 'rps' | 'rpm' | 'rpd' | 'tpm' | 'tpd'>;
  reason: string;
  retryAt: number;
  daily: boolean;
}

/** Effective per-route recovery estimate used by the all-down response. */
export interface RouteRetryEstimate {
  retryAt: number;
  daily: boolean;
}

/** Result of a pre-dispatch eligibility check and lease acquisition. */
export interface RouteAcquisition {
  /** Whether the caller may dispatch this route. */
  acquired: boolean;
  /** Circuit generation captured at acquisition; pass back to recordOutcome. */
  generation: number;
  /** Human-readable rejection reason for server logs. */
  reason?: string;
  /** Machine-readable rejection category for logs and pool-failure resolution. */
  category?: RouteRejectionCategory;
  /** Earliest epoch timestamp the route may become eligible; Infinity means configuration. */
  retryAt?: number;
}

export class CircuitBreakerService {
  private circuits = new Map<string, ProviderCircuitState>();
  /** Shared cooldowns across routes sharing the same account API key */
  private accountCooldowns = new Map<string, number>();

  /**
   * Retrieves or initializes the circuit state for a provider route.
   *
   * @param routeId - Route unique identifier.
   * @param now - Current epoch timestamp.
   * @returns Mutable ProviderCircuitState.
   */
  getCircuit(routeId: string, now = Date.now()): ProviderCircuitState {
    let circuit = this.circuits.get(routeId);
    if (!circuit) {
      circuit = {
        state: 'CLOSED',
        cooldownUntil: 0,
        consecutiveFailures: 0,
        lastFailureAt: 0,
        generation: 0,
        halfOpenProbeAt: 0,
        inFlightCount: 0,
        currentSecondWindow: Math.floor(now / 1000),
        secondCount: 0,
        currentMinuteWindow: Math.floor(now / 60000),
        minuteCount: 0,
        currentDayWindow: new Date(now).toISOString().slice(0, 10),
        dayCount: 0,
        tokenMinuteWindow: Math.floor(now / 60000),
        tokenMinuteCount: 0,
        tokenDayWindow: new Date(now).toISOString().slice(0, 10),
        tokenDayCount: 0,
      };
      this.circuits.set(routeId, circuit);
    }
    return circuit;
  }

  /**
   * Rotates fixed time windows for a circuit based on the current timestamp.
   *
   * @param circuit - Circuit state to rotate.
   * @param now - Current epoch timestamp.
   */
  private rotateWindows(circuit: ProviderCircuitState, now: number): void {
    const sec = Math.floor(now / 1000);
    if (circuit.currentSecondWindow !== sec) {
      circuit.currentSecondWindow = sec;
      circuit.secondCount = 0;
    }

    const min = Math.floor(now / 60000);
    if (circuit.currentMinuteWindow !== min || circuit.tokenMinuteWindow !== min) {
      circuit.currentMinuteWindow = min;
      circuit.minuteCount = 0;
      circuit.tokenMinuteWindow = min;
      circuit.tokenMinuteCount = 0;
    }

    const day = new Date(now).toISOString().slice(0, 10);
    if (circuit.currentDayWindow !== day || circuit.tokenDayWindow !== day) {
      circuit.currentDayWindow = day;
      circuit.dayCount = 0;
      circuit.tokenDayWindow = day;
      circuit.tokenDayCount = 0;
    }
  }

  /**
   * Returns every fixed-window budget that is currently exhausted, in dispatch-precedence order.
   * Both acquisition and effective-retry reporting consume this one list so the conditions cannot
   * drift apart.
   *
   * @param route - Target provider route.
   * @param circuit - Rotated circuit state.
   * @param now - Current epoch timestamp.
   * @param estimatedTokens - Prompt estimate for the token-budget checks.
   * @returns Exhausted windows; empty when every guard has headroom.
   */
  private exhaustedWindows(
    route: ProviderRouteConfig,
    circuit: ProviderCircuitState,
    now: number,
    estimatedTokens: number
  ): ExhaustedWindow[] {
    const windows: ExhaustedWindow[] = [];

    if (route.rpsLimit && circuit.secondCount >= route.rpsLimit) {
      windows.push({
        category: 'rps',
        reason: 'RPS limit reached',
        retryAt: (circuit.currentSecondWindow + 1) * 1000,
        daily: false,
      });
    }

    if (route.rpmLimit && circuit.minuteCount >= route.rpmLimit) {
      windows.push({
        category: 'rpm',
        reason: 'RPM limit reached',
        retryAt: (circuit.currentMinuteWindow + 1) * 60000,
        daily: false,
      });
    }

    if (route.rpdLimit && circuit.dayCount >= route.rpdLimit) {
      windows.push({
        category: 'rpd',
        reason: 'RPD limit reached',
        retryAt: nextUtcMidnightMs(now),
        daily: true,
      });
    }

    // Token budgets are checked against consumed tokens PLUS this request's estimate, so a route
    // cannot overshoot TPM/TPD by dispatching a request whose prompt already eats the remainder.
    if (route.tpmLimit && circuit.tokenMinuteCount + estimatedTokens > route.tpmLimit) {
      windows.push({
        category: 'tpm',
        reason: 'TPM limit reached',
        retryAt: (circuit.currentMinuteWindow + 1) * 60000,
        daily: false,
      });
    }

    if (route.tpdLimit && circuit.tokenDayCount + estimatedTokens > route.tpdLimit) {
      windows.push({
        category: 'tpd',
        reason: 'TPD limit reached',
        retryAt: nextUtcMidnightMs(now),
        daily: true,
      });
    }

    return windows;
  }

  /**
   * Pre-dispatch eligibility and lease acquisition.
   * Checks route enablement, credentials, AI bindings, maxInflight limits,
   * account-level cooldowns, circuit state machine, and fixed-window rate limits.
   *
   * @param route - Target provider route.
   * @param env - Worker environment bindings.
   * @param now - Current epoch timestamp.
   * @param estimatedTokens - Prompt estimate for the token-budget check.
   * @returns Acquisition status, circuit generation, and the rejection category/retry hint.
   */
  acquireRoute(
    route: ProviderRouteConfig,
    env: Env,
    now = Date.now(),
    estimatedTokens = 0
  ): RouteAcquisition {
    if (!route.enabled) {
      return {
        acquired: false,
        generation: 0,
        reason: 'Route disabled',
        category: 'disabled',
        retryAt: Number.POSITIVE_INFINITY,
      };
    }

    if (route.apiKeyEnvVar && !env[route.apiKeyEnvVar]) {
      return {
        acquired: false,
        generation: 0,
        reason: 'Missing API key',
        category: 'missing_credential',
        retryAt: Number.POSITIVE_INFINITY,
      };
    }

    if (route.type === 'workers-ai' && !env.AI) {
      return {
        acquired: false,
        generation: 0,
        reason: 'Missing env.AI binding',
        category: 'missing_credential',
        retryAt: Number.POSITIVE_INFINITY,
      };
    }

    // Check shared explicit account-level cooldown
    if (route.apiKeyEnvVar) {
      const accountCooldownUntil = this.accountCooldowns.get(route.apiKeyEnvVar) || 0;
      if (now < accountCooldownUntil) {
        return {
          acquired: false,
          generation: 0,
          reason: 'Account-level suspension cooldown active',
          category: 'account_cooldown',
          retryAt: accountCooldownUntil,
        };
      }
    }

    const circuit = this.getCircuit(route.id, now);

    // Concurrency limit check
    if (route.maxInflight && circuit.inFlightCount >= route.maxInflight) {
      return {
        acquired: false,
        generation: circuit.generation,
        reason: 'Max in-flight concurrency reached',
        category: 'max_inflight',
        retryAt: now + INFLIGHT_RETRY_HINT_MS,
      };
    }

    // Layer 2: Circuit Breaker State Transition Check
    if (circuit.state === 'OPEN') {
      if (now >= circuit.cooldownUntil) {
        circuit.state = 'HALF-OPEN';
        circuit.generation += 1;
        circuit.halfOpenProbeAt = 0;
      } else {
        return {
          acquired: false,
          generation: circuit.generation,
          reason: 'Circuit OPEN in cooldown',
          category: 'circuit_open',
          retryAt: circuit.cooldownUntil,
        };
      }
    }

    // Critical constraint: single, time-bounded HALF-OPEN probe. The timestamp is the only owner:
    // 0 means no probe; a nonzero value is the acquisition time.
    if (circuit.state === 'HALF-OPEN') {
      const probeActive = circuit.halfOpenProbeAt > 0;
      const probeExpired =
        probeActive && now - circuit.halfOpenProbeAt >= HALF_OPEN_PROBE_LEASE_MS;

      if (probeActive && !probeExpired) {
        return {
          acquired: false,
          generation: circuit.generation,
          reason: 'HALF-OPEN probe already in flight',
          category: 'probe_in_flight',
          retryAt: circuit.halfOpenProbeAt + HALF_OPEN_PROBE_LEASE_MS,
        };
      }

      if (probeExpired) {
        // Abandon the overdue probe. Bumping the generation makes its eventual outcome stale so
        // it cannot close or re-open the circuit under the next probe's feet.
        circuit.halfOpenProbeAt = 0;
        circuit.generation += 1;
      }

      circuit.halfOpenProbeAt = now;
    }

    // Layer 1: fixed-window rate limits. A rejected HALF-OPEN probe releases its lease.
    this.rotateWindows(circuit, now);

    const reject = (
      reason: string,
      category: RouteRejectionCategory,
      retryAt: number
    ): RouteAcquisition => {
      if (circuit.state === 'HALF-OPEN') {
        circuit.halfOpenProbeAt = 0;
      }
      return { acquired: false, generation: circuit.generation, reason, category, retryAt };
    };

    const [exhausted] = this.exhaustedWindows(route, circuit, now, estimatedTokens);
    if (exhausted) {
      return reject(exhausted.reason, exhausted.category, exhausted.retryAt);
    }

    // Acquire in-flight reservation
    circuit.secondCount += 1;
    circuit.minuteCount += 1;
    circuit.dayCount += 1;
    circuit.inFlightCount += 1;

    return { acquired: true, generation: circuit.generation };
  }

  /**
   * Releases an in-flight execution lease exactly once.
   *
   * @param routeId - Route unique identifier.
   */
  releaseRoute(routeId: string): void {
    const circuit = this.circuits.get(routeId);
    if (circuit && circuit.inFlightCount > 0) {
      circuit.inFlightCount -= 1;
    }
  }

  /**
   * Returns one fixed-window request slot when an admitted attempt never reached the provider.
   * Only the RPS/RPM/RPD counters charged by {@link acquireRoute} are decremented; token counters
   * and circuit state are untouched because no provider spend or outcome occurred.
   *
   * @param route - Target provider route.
   * @param now - Current epoch timestamp.
   */
  refundAttempt(route: ProviderRouteConfig, now = Date.now()): void {
    const circuit = this.getCircuit(route.id, now);
    this.rotateWindows(circuit, now);
    circuit.secondCount = Math.max(0, circuit.secondCount - 1);
    circuit.minuteCount = Math.max(0, circuit.minuteCount - 1);
    circuit.dayCount = Math.max(0, circuit.dayCount - 1);
  }

  /**
   * Records outcome of a dispatch attempt and updates circuit breaker state.
   * Rejects stale outcomes whose generation no longer matches the live circuit.
   * Does NOT release the route lease; caller must invoke releaseRoute in a finally block.
   *
   * @param route - Target provider route.
   * @param success - Whether execution succeeded and passed validation.
   * @param statusCode - HTTP status code.
   * @param generation - Generation id captured at pre-dispatch acquisition.
   * @param errorClass - Allowlisted class from the adapter; raw text never reaches the circuit.
   * @param retryAfterSeconds - Upstream Retry-After value.
   * @param now - Current timestamp.
   */
  recordOutcome(
    route: ProviderRouteConfig,
    success: boolean,
    statusCode: number,
    generation: number,
    errorClass?: UpstreamErrorClass,
    retryAfterSeconds?: number,
    now = Date.now()
  ): void {
    const circuit = this.getCircuit(route.id, now);

    // Reject stale outcomes from a previous generation
    if (generation !== circuit.generation) {
      return;
    }

    if (success) {
      circuit.state = 'CLOSED';
      circuit.consecutiveFailures = 0;
      circuit.lastFailureAt = 0;
      circuit.halfOpenProbeAt = 0;
      return;
    }

    const resolvedErrorClass = errorClass ?? 'unknown';

    // Only gateway/connection and server failures describe a contiguous provider-health outage.
    // A 429 or a 4xx is a different failure class and must not inflate the 5xx ladder.
    const countsTowardHealthStreak = statusCode === 408 || statusCode >= 500;
    if (countsTowardHealthStreak) {
      if (circuit.lastFailureAt > 0 && now - circuit.lastFailureAt > FAILURE_STREAK_DECAY_MS) {
        circuit.consecutiveFailures = 0;
      }
      circuit.consecutiveFailures += 1;
      circuit.lastFailureAt = now;
    }

    if (route.apiKeyEnvVar && isExplicitAccountScopeError(statusCode, resolvedErrorClass)) {
      this.accountCooldowns.set(route.apiKeyEnvVar, now + COOLDOWN_ACCOUNT_MS);
    }

    const cooldownMs = calculateRouteCooldown(
      statusCode,
      resolvedErrorClass,
      retryAfterSeconds,
      circuit.consecutiveFailures
    );

    circuit.state = 'OPEN';
    circuit.cooldownUntil = now + cooldownMs;
    circuit.generation += 1;
    circuit.halfOpenProbeAt = 0;

    // Cooldown decisions are part of the documented diagnostics contract. No provider text.
    console.log(JSON.stringify({
      event: 'circuit',
      routeId: route.id,
      statusCode,
      errorClass: resolvedErrorClass,
      cooldownMs,
      consecutiveFailures: circuit.consecutiveFailures,
    }));
  }

  /**
   * Releases the single HALF-OPEN probe without changing provider health state.
   * Used for safety refusals and adapter-level capacity rejections, which say nothing about the
   * provider's availability.
   *
   * @param route - Target provider route.
   * @param generation - Acquisition generation id.
   */
  releaseHalfOpenProbe(route: ProviderRouteConfig, generation: number): void {
    const circuit = this.getCircuit(route.id);
    if (generation === circuit.generation) {
      circuit.halfOpenProbeAt = 0;
    }
  }

  /**
   * Earliest timestamp at which a route can actually serve again, considering every long-lived
   * constraint the dispatcher checks: the shared account cooldown, an open circuit or active
   * HALF-OPEN probe, and any exhausted fixed rate window.
   *
   * Unlike `acquireRoute`'s rejection `retryAt` for one specific cause, this is the effective
   * recovery time and is what the all-down response should advertise.
   *
   * @param route - Target provider route.
   * @param now - Current epoch timestamp.
   * @param estimatedTokens - Prompt estimate for the next request's token-budget check.
   * @returns Effective retry timestamp (0 when none) and whether the binding limit is a day budget.
   */
  getRouteRetry(
    route: ProviderRouteConfig,
    now = Date.now(),
    estimatedTokens = 0
  ): RouteRetryEstimate {
    let retryAt = 0;
    let daily = false;

    const consider = (candidate: number, isDaily: boolean): void => {
      if (!Number.isFinite(candidate) || candidate <= now) return;
      if (candidate > retryAt || (candidate === retryAt && isDaily)) {
        retryAt = candidate;
        daily = isDaily;
      }
    };

    if (route.apiKeyEnvVar) {
      consider(this.accountCooldowns.get(route.apiKeyEnvVar) || 0, false);
    }

    const circuit = this.getCircuit(route.id, now);
    if (circuit.state === 'OPEN') consider(circuit.cooldownUntil, false);
    if (circuit.state === 'HALF-OPEN' && circuit.halfOpenProbeAt > 0) {
      consider(circuit.halfOpenProbeAt + HALF_OPEN_PROBE_LEASE_MS, false);
    }
    if (route.maxInflight && circuit.inFlightCount >= route.maxInflight) {
      consider(now + INFLIGHT_RETRY_HINT_MS, false);
    }

    this.rotateWindows(circuit, now);
    for (const window of this.exhaustedWindows(route, circuit, now, estimatedTokens)) {
      consider(window.retryAt, window.daily);
    }

    return { retryAt, daily };
  }

  /**
   * Resets half-open probe lock on request-specific safety refusals without penalizing provider health.
   *
   * @param route - Target provider route.
   * @param generation - Acquisition generation id.
   */
  recordSafetyRefusal(route: ProviderRouteConfig, generation: number): void {
    this.releaseHalfOpenProbe(route, generation);
  }

  /**
   * Records tokens a completed attempt actually consumed (upstream `usage.total_tokens`).
   *
   * Separate from `recordOutcome` on purpose: token spend is provider budget, not provider health,
   * and a truncated or schema-invalid answer still burned budget.
   *
   * @param route - Target provider route.
   * @param tokensUsed - Tokens reported by the provider for this attempt.
   * @param now - Current timestamp.
   */
  recordTokenUsage(route: ProviderRouteConfig, tokensUsed: number, now = Date.now()): void {
    if (!route.tpmLimit && !route.tpdLimit) return;
    if (!Number.isFinite(tokensUsed) || tokensUsed <= 0) return;
    const circuit = this.getCircuit(route.id, now);
    this.rotateWindows(circuit, now);
    circuit.tokenMinuteCount += tokensUsed;
    circuit.tokenDayCount += tokensUsed;
  }
}
