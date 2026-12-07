# Devlog 130: Worker fallback error evidence and circuit recovery

**Date:** 2026-12-07

**Feature/Task:** Community pool fallback correctness — error classification, cooldown policy, HALF-OPEN lease, Workers AI capacity/refusal, all-down diagnostics, quota reset metadata.

**Status:** Implemented and verified locally on branch `fix/engine-list-horizontal-scroll`; uncommitted and not deployed. Staging/production promotion remains a separate authorized step per [CI/CD](../../development/ci-cd.md).

## Objective

Make the worker's fallback decisions follow the provider's actual error evidence instead of the HTTP status alone, stop a rate-limit burst from inflating the 5xx ladder, give a wedged HALF-OPEN probe a bounded life, and tell the caller when the whole pool can retry. No change to the 250/day attempt policy, the 10,000/day global cap, the 12.5 s waterfall, static route order, or terminal safety refusals.

## Root causes

1. **The error body was read and then discarded.** `adapters/responseBody.ts` already contained a `classifyUpstreamError` helper, but nothing called it. The OpenAI-compatible and Gemini adapters returned `Provider … returned HTTP status N` and the circuit breaker received that status string, so a per-second burst, a per-minute limit, a daily exhaustion, and an exhausted account all looked identical. Gemini compensated with a hardcoded 60 s 429 value. This was the root cause of most of the misclassification, not a missing cooldown table.
2. **The failure streak counted every failure.** `CircuitBreakerService.recordOutcome` incremented `consecutiveFailures` for 429s and 4xx request rejections, and there was no timestamp to decay it. A burst of rate limits pushed the next 5xx straight to the 300 s step, and a quiet recovery never reset the ladder.
3. **Recovery was not observable or bounded.** `acquireRoute` returned only a boolean, so the waterfall could not log why a route was skipped or when it might return. The all-down 502 had no `Retry-After` and no cause, and nothing distinguished "every route is cooling down" from "every key or binding is missing".
4. **HALF-OPEN was a boolean with no expiry.** A probe whose adapter never called `recordOutcome` — a thrown path, a safety refusal, or a capacity rejection — left `halfOpenInFlight = true` forever. The route then never received another probe.
5. **Workers AI capacity looked like provider failure.** The adapter's own concurrency limit returned an unflagged 429, so `SharedPoolDO` opened the route's circuit for a local capacity rejection. The binding's in-flight lease was retained until the underlying promise settled, with no hard ceiling, and a `content_filter` completion hit the "non-string payload" path before any refusal check.
6. **Quota reset metadata was wrong even when accounting was right.** The global-cap rejection returned `now + 1 h` as `resetsAt` although the window resets at UTC midnight. `commitSuccess` for a token from a previous user window correctly refused to charge the new window but returned `token.windowStart + 24 h`, a timestamp in the past.
7. **Malformed 2xx JSON was reported as a connection problem.** `JSON.parse` ran outside a guard, so a provider returning HTML or a truncated body surfaced as a generic 500 rather than a 502 invalid provider body.

## Implementation

1. **One typed signal catalog** in `worker/src/routing/errorTaxonomy.ts`: classes `burst | minute | daily | account`, stable signal ids, and `classifyUpstreamError(raw) => { errorClass, signal }`. The duplicate list and the dead `responseBody` classifier were removed. Raw text exists only inside the classifier; callers retain the class and signal id.
2. **Bounded error evidence.** `worker/src/adapters/responseBody.ts` adds a 4 KiB `readUpstreamErrorBody` that degrades oversized or invalid-UTF-8 bodies to `unknown`. The OpenAI-compatible and Gemini adapters read it only on `!response.ok`, return a generic error plus `errorClass`, and Gemini's forced 60 s value is gone. A non-2xx path never logs or returns the body.
3. **Class-aware cooldowns.** `calculateRouteCooldown` now orders Retry-After (capped at one hour) → 402 → 408 (5 s / 15 s) → 401/403 (15 min; account evidence also sets the shared one-hour cooldown) → other explicit account exhaustion (1 h) → other 4xx (5 min) → 429 (`burst` 2 s, `minute`/unknown 60 s, `daily` 5 min) → 5xx ladder (10/30/120/300 s). `isExplicitAccountScopeError` uses 402 or the `account` class, so a generic 429 is not shared across the key.
4. **Circuit correctness** in `worker/src/routing/circuitBreaker.ts`: `lastFailureAt` and a 10-minute quiet decay; only 408/5xx (including the synthetic 502 for invalid output) increment the streak; 429/4xx open their own cooldown without advancing the ladder. The HALF-OPEN boolean is now `halfOpenProbeAt` with an 8 s lease (`MAX_TIMEOUT_MS + 2 s`); an expired lease increments the generation, so the abandoned outcome is stale. Success, safety refusals, capacity rejections, and expired leases all clear it.
5. **Workers AI evidence.** `worker/src/adapters/workers-ai.ts` returns `isCapacityReject` for its own concurrency guard, classifies the binding's message server-side, adds a hard `timeoutMs + 10 s` lease ceiling with an exactly-once release, and treats `finish_reason: content_filter` or an explicit refusal as a terminal 400 before inspecting nullable content.
6. **Recovery API and diagnostics.** `acquireRoute` returns `{ acquired, generation, category?, retryAt? }` for every rejection (config, account, concurrency, circuit, probe, RPS/RPM/RPD/TPM/TPD). `getRouteRetry` returns the effective recovery time and a `daily` flag — the maximum of the shared account cooldown, the open circuit/probe lease, concurrency, and any exhausted rate window, with day budgets marked. `SharedPoolDO` collects skips, logs a `skip` event, and logs the circuit cooldown decision; the pure `worker/src/routing/poolFailure.ts` resolves the all-down cause and Retry-After from those effective times, not the first skip reason. The 502 keeps `all_providers_cooling_down` for compatibility and adds `cause` and `Retry-After` with no route ids. This matters for a 401/403 carrying account evidence (the circuit is 15 minutes but the shared account cooldown is an hour) and for a route whose day budget is exhausted behind a short circuit: both advertise the true wait, and the latter reports `daily_exhausted` even when midnight is close.
7. **Reset times.** `worker/src/shared/time.ts` provides `nextUtcMidnightMs`; the global-cap rejection and the provider day windows share it. `commitSuccess` reports the current record's `windowStart` reset while still refusing to charge the new window.
8. **Tests and docs.** Added `errorTaxonomy.test.ts` and `poolFailure.test.ts`, extended `router`, `adapter`, `quota`, and `http` tests, documented the cooldown table and recovery contract in `docs/architecture/backend-worker.md`, and corrected the circuit header from "sliding" to fixed-window.

## Evidence

- `npm --prefix worker test`: **195 tests / 14 files passed**. New coverage includes realistic 429 bodies for per-second, per-minute, per-day and `insufficient_quota`; oversized and invalid-UTF-8 bodies; Retry-After precedence and the one-hour cap; 10-minute streak decay; 4xx policy; the HALF-OPEN lease expiry; the shared account cooldown; Workers AI capacity, content-filter, and hard-lease behavior; all-down cause/Retry-After; global-cap reset; and the rollover response.
- `npx --prefix worker tsc --noEmit`: **0 errors**.
- `npm run docs:check`: **0 violations**, 874 undocumented symbols against a 880 baseline (delta -6), 0 docstring shape violations.
- `npm run docs:api`: **0**, no generated diff.
- Not verified: live provider responses, Workers Logs/tail output, staging, and production. Unit tests prove the contracts above; they do not establish that any provider currently returns these bodies or that the deployment is healthy.

## Decision

Provider health decisions must use bounded, allowlisted evidence from the upstream error body; HTTP status alone is not enough, and raw provider text must not reach logs or clients. A generic 429 cools one route, not every model on the key; only 402 or explicit account signals may share a cooldown. The 5xx ladder counts only gateway/server failures, decays after ten quiet minutes, and never starts from a rate-limit burst. HALF-OPEN recovery is a lease, not a flag: one probe, bounded by the longest request plus transport slack, with generation bumps so an abandoned probe cannot change the next probe's outcome. When the whole pool is unavailable, report the coarse cause and the earliest known retry time, not route ids or upstream prose.

See [backend architecture](../../architecture/backend-worker.md), [ADR-011](../../decisions/ADR-011-community-pool-validation-and-health-routing.md), [Devlog 021](021_phase21_cloudflare_fallback_timing_and_custom_api_resilience.md), and [Devlog 091](091_phase91_community_pool_hardening.md).
