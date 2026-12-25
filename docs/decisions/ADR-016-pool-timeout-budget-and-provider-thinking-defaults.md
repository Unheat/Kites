# ADR-016: Client-Announced Pool Timeout Budget and Provider-Default Thinking

## Status

Accepted and implemented on 2026-12-15. Not yet deployed.

## Context

- The extension aborted Community Pool requests at 15 s (`CloudflareTranslateEngine`), while the Worker kept the whole provider waterfall under 12.5 s (`SharedPoolDO`) so the server could answer before the client aborted (Devlog 021, ADR-011).
- That budget gave slow reasoning routes little room. The per-route adaptive timeout was capped at 6 s (`MAX_TIMEOUT_MS`), below the 12 s the provider-health probe already allows a single route, and routes that declare `thinking: true` spend completion tokens on private reasoning and can be slow.
- Released extensions up to v1.5.7 still abort at 15 s. A Worker that runs longer for them turns the clean "all providers cooling down" error into a client-side network abort.
- The Custom API path uses the Vercel AI SDK and raw chat-completions with the user's own keys. Thinking controls differ per provider and model: newer Claude models reject `budget_tokens`, Gemini 2.5 uses `thinkingBudget` while Gemini 3 uses `thinkingLevel`, OpenAI `reasoning_effort` value sets vary by model, and Grok accepts `none` only on grok-4.3. Sending no thinking field lets every provider use its own default.

## Decision

- The client abort timeout is 30 s, owned by `POOL_CLIENT_TIMEOUT_MS` in `src/shared/translation/poolContract.ts`.
- The client announces it in the optional body field `client_timeout_ms`. The Worker validator accepts only integers in [10000, 120000] and rejects other values with `invalid_client_timeout_ms`.
- The Worker resolves the waterfall deadline with `resolveWaterfallBudgetMs`: a missing field means a legacy client and gets 12.5 s; an announced value gets `timeout - 5 s`, clamped to [12.5 s, 25 s]. Old Workers ignore the unknown field, so deploy order does not matter.
- The per-route adaptive timeout cap is 12 s (`MAX_TIMEOUT_MS`), matching the health probe's single-route ceiling, and the remaining waterfall budget still clamps it. Route `defaultTimeoutMs` baselines are unchanged.
- The Custom API path sends no thinking parameter. The Worker keeps thinking configuration per route in the `PROVIDER_ROUTES` catalog (`requestOptions`, `thinking`) and grants `thinking: true` routes the reasoning output headroom.

## Consequences

- Current clients let a slow provider attempt use up to 12 s and give the waterfall 25 s, while still receiving the clean JSON error ahead of the 30 s abort.
- Older clients keep the 12.5 s Worker answer until they update.
- A pool request can now run up to 25 s in the Worker before the final 502. The background job stall window (60 s of silence) is unaffected.
- If per-model thinking control is ever needed on the Custom API path, it must be a per-provider, per-model catalog mapping with explicit user opt-in, not one shared field.

## References

- [ADR-011: Community pool validation and health-aware routing](ADR-011-community-pool-validation-and-health-routing.md)
- [ADR-013: Config-driven provider routes](ADR-013-config-driven-provider-routes.md)
- [Devlog 021: Cloudflare fallback timing](../dev-history/devlog/021_phase21_cloudflare_fallback_timing_and_custom_api_resilience.md)
- [Devlog 131: Pool timeout budget](../dev-history/devlog/131_phase131_pool_timeout_budget.md)
- [Backend worker architecture](../architecture/backend-worker.md)
