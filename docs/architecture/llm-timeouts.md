# LLM Tier Timeouts, Streaming Progress and Token Budgets

Agreed design for how every LLM tier bounds one request: a first-token (first-chunk) window, an
inter-chunk idle window and an absolute ceiling, driven by streamed progress. It also records the
pool's adaptive first-chunk budget, the token budgets each tier enforces, and the edge cases the
implementation and tests must cover.

Companion pages: [Translation waterfall](translation-waterfall.md) (engine chain and WebLLM request
path), [Backend worker](backend-worker.md) (pool routing, quota and provider waterfall), and
[ADR-016](../decisions/ADR-016-pool-timeout-budget-and-provider-thinking-defaults.md) (the previous
client-announced pool budget). The pool streaming path follows this document; until it lands, the
Cloud Shared Pool still uses the fixed non-streaming path described under "Current baseline".

## Principles

- **Measure progress, not permission.** A timeout fires when the model stops producing output or
  exceeds a hard ceiling — not when a batch merely takes longer than a guessed token rate.
- **One window per phase.** Time to first content, silence between chunks, and total time are
  separate bounds, so a slow prompt prefill does not consume the inter-token budget.
- **Streaming is how progress becomes observable.** Network tiers request SSE so the client and the
  Worker can see the first content chunk; a non-streaming response has only one observable event —
  the finished answer — so it gets one fixed timeout.
- **Nest the windows so the clean error wins.** Worker attempt bounds fit inside the Worker
  waterfall, the waterfall fits inside the client first-token window, and the client idle window sits
  above the Worker idle window. A client abort must never race ahead of a clean server error.
- **Fall back only when no content arrived.** A rejected stream may retry once non-streaming; a
  stream that dies after content arrived fails instead of duplicating work or switching providers.
- **Rollout is additive.** Unknown fields and `stream: true` degrade to the existing non-streaming
  path on older peers; deploy order does not matter.

## Definitions

- **First token / first chunk** — the first streamed delta that carries non-empty content **or**
  reasoning (the OR rule below). A wire chunk that carries only a role, a usage block, an empty
  delta, an SSE comment or a keep-alive is not a first chunk.
- **Idle** — the longest silence tolerated between two progress deltas. Re-armed only by the
  progress signal, not by transport activity.
- **Ceiling** — the longest total wall time for one generation or attempt, progress or not.
- **Non-streaming fallback** — a single fixed timeout for a request that does not stream: either the
  endpoint rejected streaming or the caller is a legacy client.

## Thresholds

| Tier | First token / first chunk | Idle between chunks | Ceiling | Non-streaming fallback | Pool-only: per-route first-chunk budget | Pool-only: waterfall deadline |
| --- | --- | --- | --- | --- | --- | --- |
| WebLLM local | 30 s | 15 s | 120 s | — | — | — |
| Custom API openai-compatible (SSE) | 60 s | 30 s | 120 s | 90 s fixed | — | — |
| Custom API Claude/Gemini (AI SDK) | 60 s (`firstChunkMs`) | 30 s (`chunkMs`) | 120 s (`totalMs`) | 90 s (`generateText totalMs`) | — | — |
| Pool client | 100 s | 35 s | 120 s | — | — | — |
| Pool worker (each provider attempt) | 60 s | 30 s | 120 s capped by remaining client budget; stream ceiling 115 s | 90 s fixed | no data → 60 s (full cap); with data → `EWMA + max(3×MAD, 25% of EWMA) + 500 ms`, floor 2 s, cap 60 s; on timeout → `max(predicted, EWMA × 2)`, cap 60 s | 95 s total across routes |

### Current baseline (before this design lands)

| Tier | Today |
| --- | --- |
| WebLLM | `ProgressWatchdog` idle 15 s re-armed on every streamed chunk + 120 s ceiling (`WEBLLM_IDLE_DEADLINE_MS`, `WEBLLM_MAX_GENERATION_MS`); model init is already outside the watchdog, prefill is inside the 15 s idle |
| Custom API | fixed 45 s per attempt (`REQUEST_TIMEOUT_MS`), `stream: false`, retry once on 408/429/5xx, AbortError not retried |
| Pool client | fixed 30 s abort (`POOL_CLIENT_TIMEOUT_MS`), announces `client_timeout_ms: 30000` |
| Pool worker | waterfall 25 s, per-route timeout 2–12 s (`MAX_TIMEOUT_MS` 12 s), `stream: false`; validator rejects `stream: true` with `stream_not_supported` |

## Per-tier notes

### WebLLM (local)

- `init()` / model load stays outside the watchdog; prompt prefill is inside the 30 s first-token
  window, then each streamed chunk re-arms the 15 s idle window, with a 120 s ceiling.
- `WEBLLM_IDLE_DEADLINE_MS` stays 15 s and `WEBLLM_MAX_GENERATION_MS` stays 120 s; the new bound is
  `WEBLLM_FIRST_TOKEN_MS = 30_000`.
- On expiry the watchdog calls `interruptGenerate()`; the error names the bound that fired.
- Streaming is already requested with `stream_options: { include_usage: true }`.

### Custom API

- **openai-compatible SSE** (`structuredOutputClient.ts`): request `stream: true` with the same body
  (model, messages, `max_tokens`, `response_format`); accumulate `choices[].delta.content` and
  capture `finish_reason` and the final `usage` chunk. A `ProgressWatchdog` owns
  `CUSTOM_API_FIRST_TOKEN_MS = 60_000`, `CUSTOM_API_IDLE_MS = 30_000`,
  `CUSTOM_API_CEILING_MS = 120_000`.
- **Claude/Gemini via AI SDK** (`CustomApiEngine.requestViaAiSdk`): `streamText` with
  `timeout: { firstChunkMs: 60_000, chunkMs: 30_000, totalMs: 120_000 }`; if streaming is rejected,
  fall back to `generateText` with `timeout: { totalMs: 90_000 }`. The AI SDK counts reasoning
  deltas as output, so the OR rule needs no extra wiring there.
- **Fallback rules**:
  - Streaming rejected with 400/404/422/501 → retry that attempt once non-streaming with the fixed
    90 s fallback timeout (`CUSTOM_API_FALLBACK_TIMEOUT_MS = 90_000`).
  - A 200 response with a JSON body when `stream: true` was requested (endpoint ignored streaming) →
    parse it as a normal non-streaming completion, not a stream.
  - A stream that dies after content arrived → fail, no retry and no non-streaming fallback.
  - Transient retries (408/429/5xx, `MAX_ATTEMPTS = 2`) happen only before any content arrived;
    abort/timeout errors are not retried.

### Pool client

- Requests `stream: true` and announces `client_timeout_ms: 120000`; the client owns a first-token
  window of 100 s, an idle window of 35 s and a 120 s ceiling.
- The 100 s first-token window sits above the Worker's 95 s waterfall so the Worker's clean error
  arrives before the client aborts. The 35 s client idle window sits above the Worker's 30 s idle
  window for the same reason.
- New extension against an old Worker: the old validator rejects `stream: true` (400
  `stream_not_supported`) → the client retries once non-streaming with the legacy bounds (30 s
  client timeout, `client_timeout_ms: 30000`, 25 s waterfall). Old extension against a new Worker:
  no `stream: true` field → the legacy non-streaming path is unchanged.

### Pool worker

- Each provider attempt is a streamed upstream call with a 60 s first-chunk window, a 30 s idle
  window and a 120 s ceiling, capped by the remaining client budget (stream ceiling 115 s, leaving
  the 5 s client response buffer). A rejected stream may retry once non-streaming with the 90 s
  fallback timeout.
- **Commit on first chunk.** Once any content or reasoning chunk has been forwarded to the client,
  that route owns the response: no failover to another provider. A later failure closes the SSE
  stream with an error event. Fast errors before first chunk (connect failure, non-2xx, immediate
  408/429/5xx) fall through to the next route.
- **Waterfall deadline** is 95 s total across routes (90 s non-streaming fallback + 5 s buffer).
  Each route's attempt budget is `min(route budget, remaining waterfall)`. When the remaining
  waterfall drops below the 2 s floor (`MIN_TIMEOUT_MS`), the waterfall stops and returns the clean
  all-providers error.
- **Quota.** The reservation is settled exactly once on success, abort or error. A successful stream
  commits using the final chunk's reported `usage` when present, otherwise the request estimate;
  disconnect/error releases the reservation without consuming success quota.
- **Client disconnect** aborts the upstream fetch (and the upstream stream reader) and settles the
  reservation.
- **Legacy non-streaming path** is unchanged: no `stream: true` → existing non-streaming JSON path,
  3–12 s route defaults, clamp 2–12 s, legacy 12.5 s waterfall when no `client_timeout_ms` is
  announced (or `timeout - 5 s` clamped for an announced value).

### Pool per-route EMA learning rules

The adaptive first-chunk budget for streamed routes is learned per route and per workload bucket
(small / medium / large, selected by estimated tokens, as in `LatencyHealthTracker`):

- **0 samples → 60 s full cap.** No data means the route gets the full first-chunk window on first
  contact, so a genuinely slow provider (e.g. 30 s) can succeed and be measured.
- **≥1 sample →** `EWMA + max(3 × MAD, 25% of EWMA) + 500 ms`, clamped to `[2 s, 60 s]`, with
  EWMA smoothing α = 0.3. The 25% proportional floor keeps a margin when MAD is 0 or tiny, so a
  single fast or uniform sample cannot collapse the budget.
- **First success at 30 s** → EWMA 30 s, MAD 0 → `30 + 7.5 + 0.5 = 38 s`.
- **Timeout at budget B** → `EWMA = max(EWMA, elapsed)` and
  `predicted = max(predicted, EWMA × 2)`, capped at 60 s: a route cut at 38 s gets 60 s on the next
  attempt, so a slightly slow route recovers instead of being cut forever. A cold route climbs
  60 s immediately; the legacy path keeps its 3–12 s baseline and clamp.
- **Samples record TTFT** (time to first content or reasoning chunk), not total answer time.
- **Stale decay (1 h).** A bucket with no sample for an hour decays confidence, so an idle route
  relearns from fresh observations (back to the 60 s no-data cap on the streamed path).
- **408 cooldown ladder:** 5 s → 15 s → 30 s → 60 s → 120 s → 300 s across consecutive timeouts,
  so a dead route is probed rarely instead of consuming the 95 s waterfall.
- A route's attempt budget is always clamped by the remaining waterfall:
  `min(route budget, remaining waterfall)`; below 2 s remaining, the waterfall stops.

## The OR rule

Any non-empty streamed delta counts as progress — content **or** reasoning:

- Progress: non-empty `delta.content`; `delta.reasoning_content`; `delta.reasoning`; `<think>`-bearing
  content deltas; AI SDK reasoning deltas; Gemini thought parts.
- Not progress: role-only deltas, empty deltas, usage-only chunks, SSE comments and keep-alives
  (`: ...`), transport bytes or headers. Otherwise a keep-alive stream could hold the idle window
  open forever.
- Only `delta.content` accumulates into the final translation text; reasoning is never returned to
  the keyed-JSON parser.

## Token budgets

| Tier | Request limits | Completion budget | Notes |
| --- | --- | --- | --- |
| WebLLM local | 1024-token planner window, 550 input tokens (`DEFAULT_WEBLLM_MAX_INPUT_TOKENS`), 8 segments per batch | `maxTokensForBatch` clamped to 1024 | XGrammar keyed-JSON schema; story context is Custom API only |
| Custom API | default window 8192, input 4000, output 4096; configurable per profile | `completionTokenFloor` from the window (reserve `min(4096, window / 2)`, min 512) or explicit overrides | Input + output + framing always clamped to the configured window; story context opt-in with its own budget |
| Pool (client + worker) | 2048 total message characters, 32 KB request body, 20 messages, `max_tokens` ≤ 2048 | answer 1024 + thinking headroom 1024 = 2048 cap (`MAX_POOL_ANSWER_TOKENS`, `REASONING_OUTPUT_HEADROOM`, `MAX_POOL_OUTPUT_TOKENS`) | `maxTokensForBatch` clamps to 1024; headroom added only on `thinking: true` routes; validator and adapter defaults enforce the cap; upstream response body bounded at 64 KB |

## Evidence for the numbers

- **Measured slow tail:** a direct curl of the captured `custom-api-story-context` page-2 request to
  Kilo's free gateway returned HTTP 200 in 56.5 s / 21.3 s / 14.1 s across three runs; the old fixed
  45 s `REQUEST_TIMEOUT_MS` aborted the 56.5 s run. Gemini thinking models can take ~43 s to first
  text.
- **60 s first token** covers that measured tail and the ~43 s thinking prefill; **30 s idle** is
  roughly 30× normal chunk gaps; **120 s ceilings** are several times a typical small batch.
- **Local WebLLM** keeps the fast 15 s stall detector for streaming tokens and adds a 30 s prefill
  window because a working local model emits a token well within a second once prefill finishes.
- **SDK defaults:** OpenAI and Anthropic SDKs default to a 10-minute total timeout and recommend
  streaming for long requests. Vercel AI SDK `streamText` exposes
  `timeout: { firstChunkMs, chunkMs, totalMs }`; `generateText` ignores `firstChunkMs`/`chunkMs`
  (vercel/ai#18255), which is why its fallback uses `totalMs` only.
- **Cloudflare Workers** have no wall-clock limit while streaming, so the Worker can relay SSE for
  the length of the 95 s waterfall; Workers AI supports `stream: true` SSE, and Gemini supports
  `streamGenerateContent?alt=sse`.
- **Pool nesting:** worker non-stream fallback 90 s → waterfall 95 s (90 + 5 s buffer) → client
  first-token 100 s (95 + 5 s buffer) → client ceiling 120 s; client idle 35 s sits above worker
  idle 30 s. The 60 s worker per-attempt first-chunk cap matches the Custom API tier.

## Edge cases and invariants

- **SSE parsing**
  - Accept `data:` with or without a space after the colon, LF, CRLF and CR line endings; a blank
    line dispatches the event.
  - Ignore comment/keep-alive lines starting with `:`; parse or ignore `event:` lines and unknown
    fields without treating them as data.
  - Join multiple `data:` lines in one event with `\n` before parsing JSON.
  - Buffer across network chunks: a chunk may split an event mid-line, mid-field or mid-UTF-8
    character. Decode with `TextDecoder` `{ stream: true }` and flush the decoder at stream end.
  - `[DONE]` terminates the stream cleanly. EOF without `[DONE]` is accepted when complete content
    was accumulated; a stream that closes after partial content fails (no retry/fallback).
- **Progress signal**
  - Only non-empty content or reasoning deltas re-arm the idle timer; role-only deltas, empty
    deltas, usage chunks, SSE comments/keep-alives and transport activity do not.
  - Only `delta.content` accumulates into the final text.
- **Non-streaming fallbacks**
  - A 200 response with a JSON body when `stream: true` was requested is treated as a normal
    non-streaming completion, not a stream.
  - Rejection of streaming (400/404/422/501) → one non-streaming retry with the 90 s fallback
    timeout.
  - A stream that dies after content arrived fails with no retry and no fallback.
- **Rollout compatibility**
  - New extension + old worker: worker rejects `stream: true` → client retries once non-streaming
    with the legacy bounds.
  - Old extension + new worker: no `stream: true` → legacy non-streaming path unchanged.
- **Timers and abort**
  - Stop the watchdog in `finally` on every exit path (success, throw, abort, timeout), including
    WebLLM, so a stale timer can never fire into the next generation.
  - External abort cancels the fetch (and interrupts WebLLM) and clears all timers; abort listeners
    are removed in `finally`.
  - Never reuse an aborted `AbortController` across retries; each attempt owns a fresh controller
    and watchdog.
  - The timeout error names which bound fired: first-token, idle or ceiling.
- **Pool**
  - Commit on the first content/reasoning chunk: no failover after content is forwarded.
  - Fast errors before first chunk fall through to the next route.
  - Route budget = `min(route budget, remaining waterfall)`; remaining budget below the 2 s floor
    stops the waterfall.
  - A mid-stream failure closes the response with an SSE error event.
  - The quota reservation is settled exactly once on success, abort or error; success uses usage
    from the final chunk when present, otherwise the estimate.
  - Client disconnect aborts the upstream fetch and settles the reservation.
  - The legacy non-streaming path is unchanged.
- **EMA**
  - MAD can be 0; the 25% proportional floor keeps a margin.
  - 0 samples → 60 s full cap.
  - First success at 30 s → EWMA 30 s (MAD 0 → predicted 38 s).
  - Timeout doubling is capped at 60 s; per-bucket stats; stale decay after 1 h.

## Open questions

- **Pool thinking headroom:** keep 1024 or raise `REASONING_OUTPUT_HEADROOM` to 2048 (total cap
  3072)? The current 2048 cap leaves 1024 for reasoning; a reasoning-heavy route may need more.
- **Engine-chain page deadline:** the engine chain is additive (each engine gets its own attempt
  bounds), so a page with several slow engines can outlive any single tier's ceiling. A page-level
  deadline has not been decided.
- **Custom API ceiling for long outputs:** 120 s may be tight for a full 4096-token output on a slow
  provider; the first-token window and 30 s idle still catch stalls, but a steadily slow provider
  could hit the ceiling.

## References

- [Translation waterfall](translation-waterfall.md)
- [Backend worker](backend-worker.md)
- [ADR-016: Client-announced pool timeout budget and provider-default thinking](../decisions/ADR-016-pool-timeout-budget-and-provider-thinking-defaults.md)
- [ADR-011: Community pool validation and health-aware routing](../decisions/ADR-011-community-pool-validation-and-health-routing.md)
- [Devlog 022: Token-normalized EMA adaptive timeout](../dev-history/devlog/022_phase22_token_normalized_ema_adaptive_timeout.md)
- [Devlog 131: Pool timeout budget](../dev-history/devlog/131_phase131_pool_timeout_budget.md)
