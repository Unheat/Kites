# LLM Tier Timeouts, Streaming Progress and Token Budgets

Agreed design (2026-12-31) for how every LLM tier bounds one request: a first-token (first-chunk)
window, an inter-chunk idle window and an absolute ceiling, driven by streamed progress. It also
records the pool's adaptive first-chunk budget, the token budgets each tier enforces, and the edge
cases the implementation and tests must cover.

**Status:** design agreed 2026-12-31; both lanes have landed. The WebLLM + Custom API lane landed
in #214 (WebLLM 30 s first-token / 15 s idle / 120 s ceiling; Custom API SSE 60 s / 30 s / 120 s
with a 90 s non-streaming fallback; Claude/Gemini AI SDK `streamText` timeouts). The Cloud Shared
Pool streaming lane is implemented on a PR against `main` (devlog 174): Worker SSE adapters for every route type,
commit-on-first-chunk Durable Object waterfall, streamed TTFT EMA rules, client
`ProgressWatchdog` with one legacy fallback, 2048-token reasoning headroom (3072 cap), 60 s
provider-health probe and the 180 s key-health curl bound. Released clients that do not send
`stream: true` keep the legacy non-streaming path under "Current baseline".

Companion pages: [Translation waterfall](translation-waterfall.md) (engine chain and WebLLM request
path), [Backend worker](backend-worker.md) (pool routing, streaming contract, quota and provider
waterfall), and
[ADR-016](../decisions/ADR-016-pool-timeout-budget-and-provider-thinking-defaults.md) (the previous
client-announced pool budget). The pool streaming path follows this document; released clients that
do not send `stream: true` still use the fixed non-streaming path described under "Current
baseline".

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
- **Retry only transient failures before content.** Only 408/429/5xx are retried, and only before
  any content arrived; timeout aborts (AbortError) are not retried, and nothing is retried after
  content arrived.
- **Rollout is additive.** Unknown fields and `stream: true` degrade to the existing non-streaming
  path on older peers; deploy order does not matter.

## Definitions

- **First token vs first chunk** — a token is a unit of model output; a chunk is one SSE wire event
  (`data: {...}`) that may carry one or more tokens, or zero content tokens (a role-only delta, a
  usage chunk, a reasoning delta). Operationally the first-token and first-chunk windows mean the
  same thing: the first chunk that carries non-empty content **or** reasoning (the OR rule below).
  A wire chunk that carries only a role, a usage block, an empty delta, an SSE comment or a
  keep-alive is not a first chunk.
- **Idle** — the longest silence tolerated between two progress deltas. Re-armed only by the
  progress signal, not by transport activity.
- **Ceiling** — the longest total wall time for one generation or attempt, progress or not.
- **Non-streaming fallback** — a single fixed timeout for a request that does not stream: the
  endpoint rejected `stream: true` (HTTP 400/404/422/501), or the caller is a legacy client. A 200
  response with a JSON body for a stream request is accepted as a normal non-streaming completion,
  not a fallback.
- **Waterfall** — the Worker's ordered sequence of provider attempts for one pool request; the
  waterfall deadline is the total time budget shared across routes.
- **EMA budget** — the per-route, per-workload-bucket adaptive first-chunk window learned from
  time-to-first-chunk samples (pool streaming path only).

## Thresholds

| Tier | First token / first chunk | Idle between chunks | Ceiling | Non-streaming fallback | Pool-only: per-route first-chunk budget | Pool-only: waterfall deadline |
| --- | --- | --- | --- | --- | --- | --- |
| WebLLM local | 30 s | 15 s | 120 s | — | — | — |
| Custom API openai-compatible | 60 s | 30 s | 120 s | 90 s fixed | — | — |
| Custom API Claude/Gemini (AI SDK) | 60 s (`firstChunkMs`) | 30 s (`chunkMs`) | 120 s (`totalMs`) | 90 s (`generateText totalMs`) | — | — |
| Pool client | 100 s | 35 s | 120 s | — | — | — |
| Pool worker (each provider attempt) | 60 s | 30 s | 120 s (capped by remaining client budget; stream ceiling 115 s) | 90 s fixed | no data → 60 s (full cap); with data → `EWMA + max(3×MAD, 25% of EWMA) + 500 ms`, floor 2 s, cap 60 s; on timeout → `max(predicted, EWMA × 2)`, cap 60 s | 95 s total across routes |

### Current baseline

| Tier | Today |
| --- | --- |
| WebLLM | `ProgressWatchdog` first-token 30 s (`WEBLLM_FIRST_TOKEN_MS`) → 15 s idle re-armed on every streamed chunk (`WEBLLM_IDLE_DEADLINE_MS`) → 120 s ceiling (`WEBLLM_MAX_GENERATION_MS`); model init is outside the watchdog and prompt prefill is covered by the first-token window; expiry calls `interruptGenerate()` |
| Custom API | streaming SSE by default under 60 s first-token / 30 s idle / 120 s ceiling (`CUSTOM_API_FIRST_TOKEN_MS`, `CUSTOM_API_IDLE_MS`, `CUSTOM_API_CEILING_MS`); one non-streaming retry under the 90 s `CUSTOM_API_FALLBACK_TIMEOUT_MS` when streaming is rejected with 400/404/422/501; a 200 JSON body is accepted as a normal completion; the fixed 45 s `REQUEST_TIMEOUT_MS` is removed; retry once on 408/429/5xx only before content; AbortError/timeout not retried; Claude/Gemini use AI SDK `streamText` timeouts with a 90 s `generateText` fallback |
| Pool client | streams by default (`stream: true`) under 120 s ceiling (`POOL_CLIENT_TIMEOUT_MS`), 100 s first-token (`POOL_CLIENT_FIRST_CHUNK_MS`) and 35 s idle (`POOL_CLIENT_IDLE_MS`), announces `client_timeout_ms: 120000`; a 200 JSON body is accepted as a completion; one legacy non-streaming retry (`stream: false`, `client_timeout_ms: 30000`, 30 s abort) only when an older Worker rejects streaming with 400 `stream_not_supported` |
| Pool worker | streamed waterfall 95 s (`POOL_STREAM_WATERFALL_MS`), per-route first-chunk EMA 2–60 s (`MAX_TIMEOUT_MS` 60 s; 0 samples → 60 s), 30 s idle (`POOL_STREAM_IDLE_MS`), 115 s stream ceiling (`POOL_STREAM_CEILING_MS`), 90 s non-streaming fallback (`POOL_STREAM_FALLBACK_TIMEOUT_MS`), commit on first content/reasoning chunk, 408 cooldown ladder 5/15/30/60/120/300 s, `HALF_OPEN_PROBE_LEASE_MS` 62 s, provider-health probe 60 s (`PROBE_TIMEOUT_MS`; `worker-key-health.yml` curl `--max-time 180`); a request without `stream: true` keeps the legacy non-streaming path (waterfall 25 s, per-route timeout 2–12 s, probe budget unchanged) |

## Per-tier notes

### WebLLM (local)

- `init()` / model load stays outside the watchdog; the 30 s first-token window covers prompt
  prefill; `collectCompletion` touches the watchdog on every streamed chunk to re-arm the 15 s idle
  window; the 120 s ceiling bounds each generation.
- `ProgressWatchdog` gains an optional first-token phase (defaulting to the idle window for
  existing callers). `WEBLLM_IDLE_DEADLINE_MS` stays 15 s and `WEBLLM_MAX_GENERATION_MS` stays
  120 s; the new bound is `WEBLLM_FIRST_TOKEN_MS = 30_000`.
- On expiry the watchdog calls `interruptGenerate()`; the error names the bound that fired.
- Streaming is already requested with `stream_options: { include_usage: true }`.

### Custom API

- **openai-compatible SSE** (`structuredOutputClient.ts`): request `stream: true` with the same body
  (model, messages, `max_tokens`, `response_format`); accumulate `choices[].delta.content`, capture
  `finish_reason`, ignore non-content chunks (only the final `usage` chunk is read for accounting).
  Keep the non-streaming parser as the 90 s fallback. A `ProgressWatchdog` owns
  `CUSTOM_API_FIRST_TOKEN_MS = 60_000`, `CUSTOM_API_IDLE_MS = 30_000`,
  `CUSTOM_API_CEILING_MS = 120_000`.
- **Claude/Gemini via AI SDK** (`CustomApiEngine.requestViaAiSdk`): `streamText` with
  `timeout: { firstChunkMs: 60_000, chunkMs: 30_000, totalMs: 120_000 }`; `generateText` ignores
  `firstChunkMs`/`chunkMs` (vercel/ai#18255), so the fallback uses `timeout: { totalMs: 90_000 }`.
  The engine `ProgressWatchdog` also wraps the AI SDK call because `@ai-sdk/anthropic` v4
  `doStream` awaits the first two chunks before returning, delaying the SDK's `firstChunkMs`
  timer; `onChunk` marks non-empty text or reasoning deltas as progress.
- **Fallback rules**:
  - Streaming rejected with 400/404/422/501 → retry that attempt once non-streaming with the fixed
    90 s fallback timeout (`CUSTOM_API_FALLBACK_TIMEOUT_MS = 90_000`).
  - A 200 response with a JSON body when `stream: true` was requested (endpoint ignored streaming) →
    parse it as a normal non-streaming completion, not a stream.
  - A stream that dies after content arrived → fail, no retry and no non-streaming fallback.
  - Transient retries (408/429/5xx, `MAX_ATTEMPTS = 2`) happen only before any content arrived;
    abort/timeout errors are not retried.

### Pool client

- Requests `stream: true` and announces `client_timeout_ms = 120_000`; the client owns a
  first-token window of 100 s, an idle window of 35 s and a 120 s ceiling.
- The 100 s first-token window is the Worker's 95 s waterfall plus a 5 s buffer, so the Worker's
  clean error arrives before the client aborts. The 35 s client idle window is the Worker's 30 s
  stream idle plus 5 s for the same reason. The Worker's stream ceiling is 115 s (client 120 s
  ceiling minus the 5 s buffer).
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
- **Waterfall deadline** is 95 s total across routes for a first chunk (90 s non-streaming fallback
  + 5 s buffer). Each route's attempt budget is `min(route budget, remaining waterfall)`. When the
  remaining waterfall drops below the 2 s floor (`MIN_TIMEOUT_MS`), the waterfall stops and returns
  the clean all-providers error.
- **Quota.** The reservation is settled exactly once on success, abort or error. A successful stream
  commits using the final chunk's reported `usage` when present, otherwise the request estimate;
  disconnect/error releases the reservation without consuming success quota.
- **Client disconnect** aborts the upstream fetch (and the upstream stream reader) and settles the
  reservation.
- **Legacy non-streaming path** (released clients, no `stream: true`) is unchanged: the EMA uses
  route `defaultTimeoutMs` before 3 samples and `EWMA + 2 × MAD` after, clamped to [2 s, 12 s]
  (`LEGACY_MAX_TIMEOUT_MS`); waterfall = client timeout − 5 s clamped to [12.5 s, 115 s] (25 s for
  the released 30 s client), and 12.5 s when `client_timeout_ms` is unannounced.

### Engine chain (`TranslationManager`)

The chain is additive: each engine attempt starts its own bounds fresh, and there is no shared
page-level deadline today. A page can therefore outlive any single tier's ceiling when several
engines are slow in turn (see Open questions).

### Provider health probe

- `GET /internal/provider-health` (`worker/src/http/provider-health.ts`) probes every catalog route
  through the same adapters with `PROBE_TIMEOUT_MS`, raised from 12 s to 60 s to match the pool's
  per-route first-chunk cap: a route allowed 60 s in production must not be reported broken by a
  12 s probe (the 2026-12-30 run measured `typhoon-30b-a3b` at 9.6 s against the 12 s cap).
- One retry on `invalid_output`, so the worst case is 2 × 60 s.
- The `worker-key-health.yml` curl `--max-time` is raised 90 s → 180 s to cover that worst case.
- The latency tracker's `MAX_TIMEOUT_MS` (60 s) stays aligned with the probe budget; the old
  "matches the 12 s ceiling the provider-health probe already allows" comment becomes 60 s.

### Pool per-route EMA learning rules

The adaptive first-chunk budget for streamed routes is learned per route and per workload bucket
(small < 50 estimated tokens, medium 50–200, large > 200, selected as in `LatencyHealthTracker`):

- **0 samples → 60 s full cap.** No data means the route gets the full first-chunk window on first
  contact, so a genuinely slow provider (e.g. 30 s) can succeed and be measured.
- **≥1 sample →** `EWMA + max(3 × MAD, 25% of EWMA) + 500 ms`, clamped to `[2 s, 60 s]`, with
  EWMA smoothing α = 0.3 and MAD = EWMA of `|sample − EWMA|` (α = 0.3). The 25% proportional floor
  keeps a margin when MAD is 0 or tiny, so a single fast or uniform sample cannot collapse the
  budget.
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

| Budget | Custom API | Pool | WebLLM local |
| --- | --- | --- | --- |
| Input | default 4000 tokens (default context window 8192); configurable: window 2048–131072, input 512–131072 | 2048 chars total across all messages, 32 KB request body (also 20 messages, `max_tokens` ≤ 3072) | 1024-token planner window, 550 input tokens (`DEFAULT_WEBLLM_MAX_INPUT_TOKENS`), 8 segments per batch |
| Output | default 4096 tokens (configurable 64–65536); thinking tokens count inside | answer 1024 + thinking headroom 2048 = 3072 hard cap (`MAX_POOL_ANSWER_TOKENS` 1024, `REASONING_OUTPUT_HEADROOM` 2048, `MAX_POOL_OUTPUT_TOKENS` 3072) | `maxTokensForBatch` clamped to 1024 |

- **Custom API:** input + output + ChatML framing are always clamped to the configured context
  window; the completion floor derives from the window (reserve `min(4096, window / 2)`, min 512)
  unless the profile sets explicit overrides. Story context is opt-in with its own budget.
- **Pool:** `maxTokensForBatch` clamps the answer estimate to 1024; the Durable Object adds the
  2048-token headroom only on routes that declare `thinking: true`; the validator and adapter
  defaults enforce the 3072 cap; the upstream response body is bounded at 64 KB.
- **Pool thinking headroom decision (2026-12-31):** raised from 1024 to 2048. The four
  `thinking: true` routes — `groq-gpt-oss-120b`, `groq-qwen-3.8`, `groq-gpt-oss-20b` and
  `openrouter-free` — share `max_tokens` between private reasoning and the answer, so 1024 tokens
  could be spent thinking before any keyed JSON is emitted. Unused room is free because providers
  bill generated tokens, not the ceiling, and each route's TPM/TPD windows bound spend; 3072 stays
  below the Custom API default of 4096.
- **WebLLM:** XGrammar keyed-JSON schema; story context is Custom API only.

## Evidence for the numbers

- **Measured slow tail:** a direct curl of the captured `custom-api-story-context` page-2 request to
  Kilo's free gateway returned HTTP 200 in 56.5 s / 21.3 s / 14.1 s across three runs; the old fixed
  45 s `REQUEST_TIMEOUT_MS` aborted the 56.5 s run. Gemini free-tier thinking models measured
  ~43 s to first text.
- **60 s first token** covers that measured tail and the ~43 s thinking prefill; **30 s idle** is
  roughly 30× normal chunk gaps; **120 s ceilings** are several times a typical batch. Our batches
  are small: WebLLM has a 1024-token context, the pool allows at most 1024 answer + 2048 reasoning
  tokens (3072 cap), and Custom API answers are a few hundred tokens of keyed JSON.
- **Local WebLLM** keeps the fast 15 s stall detector for streaming tokens and adds a 30 s prefill
  window because a working local model emits a token well within a second once prefill finishes.
- **SDK defaults:** OpenAI and Anthropic SDKs default to a 10-minute total timeout and both
  recommend streaming for long requests. Vercel AI SDK `streamText` exposes
  `timeout: { firstChunkMs, chunkMs, totalMs }`; `generateText` ignores `firstChunkMs`/`chunkMs`
  (vercel/ai#18255), which is why its fallback uses `totalMs` only.
- **Cloudflare Workers** have no wall-clock limit for HTTP-triggered invocations while the client
  is connected, so the Worker can relay SSE for the length of the 95 s waterfall; Workers AI
  `stream: true` returns SSE, and Gemini supports `streamGenerateContent?alt=sse`.
- **Pool nesting:** worker non-stream fallback 90 s → waterfall 95 s (90 + 5 s buffer) → client
  first-token 100 s (95 + 5 s buffer) → client ceiling 120 s; client idle 35 s sits above worker
  idle 30 s; worker stream ceiling 115 s is the client ceiling minus the 5 s buffer. The 100 s
  pool-client window exists only because the Worker's worst first-chunk path is 95 s; the
  model-facing number is the 60 s per-provider bound.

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

Not decided:

- **Engine-chain page deadline:** add a page-level deadline across the engine chain? The chain is
  additive today, so a page with several slow engines can outlive any single tier's ceiling.
- **Custom API ceiling for long outputs:** 120 s may be tight for a full 4096-token output on a slow
  provider — should the ceiling be `max(120 s, max_tokens ÷ 20 tok/s)`? The first-token window and
  30 s idle still catch stalls, but a steadily slow provider could hit the ceiling.

## References

- [Translation waterfall](translation-waterfall.md)
- [Backend worker](backend-worker.md)
- [ADR-016: Client-announced pool timeout budget and provider-default thinking](../decisions/ADR-016-pool-timeout-budget-and-provider-thinking-defaults.md)
- [ADR-011: Community pool validation and health-aware routing](../decisions/ADR-011-community-pool-validation-and-health-routing.md)
- [Devlog 022: Token-normalized EMA adaptive timeout](../dev-history/devlog/022_phase22_token_normalized_ema_adaptive_timeout.md)
- [Devlog 131: Pool timeout budget](../dev-history/devlog/131_phase131_pool_timeout_budget.md)
- [Devlog 173: Two-bound streaming timeouts for WebLLM and Custom API](../dev-history/devlog/173_phase173_two_bound_streaming_timeouts.md)
- [Devlog 174: Pool streaming timeouts and commit-on-first-chunk waterfall](../dev-history/devlog/174_phase174_pool_streaming_timeouts.md)
