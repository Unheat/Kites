# Devlog 160: Worker body-read timeout classification, capacity refunds, generic refusals, probe budget, and error taxonomy

- **Date:** 2026-12-29
- **Feature/Task:** KITE-131 findings F4, F6, F7, F8, F9 (lane KITE-134), starting from `e0e7ca52` (rebased onto `cb8c1391`).
- **Status:** Completed on a PR against `main`.

## Objective

Fix five worker adapter, circuit, probe and taxonomy defects from the KITE-131 audit while keeping the free-tier tuning intact: 99,000/day global cap, batched flush, 12 s route ceiling, 25 s/30 s waterfall, route priorities, and circuit/latency thresholds.

## Root causes

1. **Body-read abort misclassified (F4).** `readUpstreamBody` threw a plain `Error` for the 64 KB limit and let the stream's `AbortError` reject; both HTTP adapters caught everything in one inner `catch` and returned 502 body-guard. A timeout while the provider streamed its body skipped `latencyTracker.recordTimeout` (only called for 408) and used the 5xx cooldown ladder.
2. **Capacity reject burned route budget (F6).** `acquireRoute` incremented `secondCount`/`minuteCount`/`dayCount` before dispatch, while `SharedPoolDO`'s `isCapacityReject` branch (Workers AI concurrency guard) and a thrown `dispatchAdapter` never refunded them, silently shrinking e.g. `cf-granite-4-micro`'s 4,500 RPD.
3. **Provider refusal text leaked (F7).** The OpenAI-compatible adapter put `choice.message.refusal` in `result.error`, Gemini put `blockReason`/`finishReason` enums in `result.error`, and `SharedPoolDO` forwarded `result.error` as the client message.
4. **Probe budget below live budget (F8).** `provider-health.ts` sent `max_tokens: 512` for every route while live traffic grants `outputBudgetForRoute(undefined, route.thinking)` = 1024 plain / 2048 thinking; reasoning routes could truncate and report `invalid_output`.
5. **Taxonomy gaps (F9).** `UPSTREAM_ERROR_SIGNALS` matched only space-separated phrases, so OpenRouter's `free-models-per-day`/`-per-min` bodies classified `unknown` (60 s cooldown instead of daily 5 min), and Google's `Please retry in 42.7s` hint was ignored when no `Retry-After` header was present.

## Implementation

1. `worker/src/adapters/responseBody.ts` exports typed `UpstreamBodyTooLargeError` and throws it on overflow; transport aborts propagate. Both HTTP adapters (`openai-compatible.ts`, `gemini.ts`) return the 502 body-guard result only for the typed size error, return 408 timeout on `AbortError`/`controller.signal.aborted`, and rethrow other read errors to the outer catch (which now also treats an aborted signal as a timeout).
2. `CircuitBreakerService.refundAttempt(route, now)` rotates fixed windows then decrements second/minute/day counts clamped at 0 (token counters untouched). `SharedPoolDO` calls it in the `isCapacityReject` branch and in a `catch` around `dispatchAdapter` before rethrowing.
3. All adapters return the shared `TERMINAL_SAFETY_REFUSAL_MESSAGE` (`'Generation refused by safety policy'`) for terminal refusals, and `SharedPoolDO` returns that same fixed message for adapter and validation refusal paths. Route/status diagnostics stay in `attempt` and provider-health server logs.
4. `provider-health.ts` builds a per-route probe request with `max_tokens: outputBudgetForRoute(undefined, route.thinking)`; the probe-only 512 constant is removed.
5. `errorTaxonomy.ts` adds `per-day`, `per-min`, `per-second` matches and extracts `/retry in (\d+(?:\.\d+)?)\s*s/` (rounded up, capped at 3600 s) into optional `retryAfterSeconds`; both HTTP adapters use `parseRetryAfter(header) ?? classification.retryAfterSeconds`.
6. Tests: `worker/test/adapter.test.ts`, `errorTaxonomy.test.ts`, `router.test.ts`, `sharedPool.test.ts`, `provider-health.test.ts`; docs: `docs/architecture/backend-worker.md`, `docs/fullplan.md` Phase 160.

## Evidence

- RED `1327e84d0`: `npm run worker:test` (Node v22.23.5) -> 5 failed | 9 passed files, 12 failed | 200 passed tests: body-read abort returned 502 instead of 408 (both adapters), refusal errors carried provider/enum text, `service.refundAttempt is not a function`, capacity reject left `attempts` without the cf route, probe sent 512 instead of 1024, hyphen body classified `unknown`, Google retry-in returned no hint.
- GREEN `117bd0749`: `npm run worker:test` -> 14 files / 213 tests passed; `npm --prefix worker exec -- tsc --project worker/tsconfig.json --noEmit` -> exit 0.
- Refactor `f35a7001a`: centralized `TERMINAL_SAFETY_REFUSAL_MESSAGE` across all three adapters and `SharedPoolDO`; `npm run worker:test` -> 14 files / 213 tests passed, worker tsc -> exit 0.
- Rebased onto `cb8c1391` (includes #180, #181, #182): `npm run worker:test` -> 14 files / 226 tests passed; worker tsc -> exit 0; `npm run docs:check` unchanged (798 undocumented, 0 shape violations); `npm run lint` -> 0 errors, 93 baseline warnings.
- Root checks on the fix commit: `npm run docs:check` -> undocumented 798 (baseline 880, delta -82), shape violations 0, legacy param-tag-missing 118/117 (new 0, removed 0); `npm run docs:api` -> exit 0; `npm run lint` -> 0 errors, 93 warnings (baseline); `npm run build` -> exit 0; `npm test` -> 191 files / 4438 tests passed.
- Judge gates (manual mode, read-only subagent on shared machine): judge-plan accepted 4/4 before implementation.

## Decision

A timeout abort is a timeout whether it fires before headers or mid-body, so it must feed 408 cooldown/lower-bound learning rather than the 502 body-guard path. An attempt that never reached a provider must not consume fixed-window route budget. Client-facing refusal errors are one fixed generic message while route/status stay server-side. The health probe uses the same route-aware budget helper as live traffic, and error classification accepts provider spelling variants plus a bounded body retry hint under the existing one-hour cap.
