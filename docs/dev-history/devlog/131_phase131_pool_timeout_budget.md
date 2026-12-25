# Devlog 131: Pool timeout budget raised to 30 s client / 25 s worker

**Date:** 2026-12-15

**Feature/Task:** Community pool timeout budget, backward-compatible client announcement, per-route attempt ceiling, provider-default thinking on the Custom API path.

**Status:** Implemented and verified locally on `main`; uncommitted and not deployed.

## Objective

Give slow reasoning routes enough time to answer. Keep the clean whole-pool error ahead of the client abort. Confirm the Custom API (Vercel AI SDK) path needs no per-model thinking parameter.

## Root causes

1. **The client timeout was shorter than a slow reasoning route can use.** `CloudflareTranslateEngine` aborted at 15 s and `SharedPoolDO` bounded the whole waterfall to 12.5 s. Routes with `thinking: true` in `PROVIDER_ROUTES` are slow by design.
2. **The per-route cap was tighter than the health probe.** `MAX_TIMEOUT_MS` in `latencyHealth.ts` was 6 s, while `PROBE_TIMEOUT_MS` in `provider-health.ts` already allowed a single route 12 s.
3. **A larger Worker budget would break released clients.** Extensions up to v1.5.7 abort at 15 s; the 12.5 s bound existed so they still get the JSON error (Devlog 021).
4. **Thinking parameters differ per provider and model.** Newer Claude models reject `budget_tokens`; Gemini 2.5 uses `thinkingBudget` and Gemini 3 uses `thinkingLevel`; OpenAI `reasoning_effort` value sets vary; Grok accepts `none` only on grok-4.3. One shared field would return 400 on some models.

## Implementation

1. **Shared budget contract** in `src/shared/translation/poolContract.ts`: `POOL_CLIENT_TIMEOUT_MS = 30_000`, `POOL_CLIENT_RESPONSE_BUFFER_MS = 5_000`, `POOL_WATERFALL_LEGACY_MS = 12_500`, `POOL_WATERFALL_MAX_MS = 25_000`, validator bounds 10 000–120 000 ms, and `resolveWaterfallBudgetMs()`.
2. **Client** (`CloudflareTranslateEngine.ts`): aborts at the shared 30 s constant and adds `client_timeout_ms` to the request body. Older Workers ignore the unknown field.
3. **Worker boundary**: `types.ts` adds optional `client_timeout_ms`; `request-validator.ts` accepts only an integer in range and rejects other values with `invalid_client_timeout_ms`; `handlers.ts` resolves the budget and passes it to the Durable Object.
4. **Durable Object and routing**: `handleTranslation` takes `waterfallBudgetMs` (default 12.5 s for legacy clients) and uses it for the waterfall deadline; `MAX_TIMEOUT_MS` becomes 12 s, so the HALF-OPEN probe lease becomes 14 s automatically.
5. **No Custom API change**: `CustomApiEngine` keeps its 45 s timeout and sends no thinking parameter. Reasoning models already work there: temperature is omitted, a 400 falls back to a request without `max_tokens`, and `<think>` tags are stripped.
6. **Tests and docs**: helper, validator, handler forwarding, Durable Object budget with fake timers, and a client 20 s reply test. `backend-worker.md` updated, ADR-016 added.

## Evidence

- `npm --prefix worker test`: **200 tests / 14 files passed** (195 before this change).
- `npx --prefix worker tsc -p worker/tsconfig.json --noEmit`: 0 errors.
- `npx vitest run src/shared/translation/poolContract.test.ts src/offscreen/engines/translation/CloudflareTranslateEngine.test.ts`: **22 tests passed** (6 + 16).
- `npx tsc -b`: exit 0.
- `npm run build` (copy-wasm, `tsc -b`, Vite build): exit 0.
- `npm run docs:api`: exit 0, HTML generated with no warnings.
- `npm run docs:check`: exit 0, 874 undocumented symbols against the 880 baseline, 0 docstring shape violations.
- Not verified: live provider latency, staging and production worker behavior, and a real Chrome request. Unit tests prove the timeout contract only.

## Decision

The client owns the timeout and announces it in `client_timeout_ms`. The Worker never runs its waterfall longer than the announced timeout minus a 5 s response buffer, and falls back to 12.5 s for clients that do not announce one. Per-route attempts may use up to 12 s, matching the health probe. Per-model thinking options stay provider defaults on the Custom API path and catalog fields on the Worker; no shared thinking field is sent.

See [ADR-016](../../decisions/ADR-016-pool-timeout-budget-and-provider-thinking-defaults.md) and [backend-worker.md](../../architecture/backend-worker.md).
