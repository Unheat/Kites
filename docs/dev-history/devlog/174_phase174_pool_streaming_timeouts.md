# Devlog 174: Pool streaming timeouts and commit-on-first-chunk waterfall

- **Date:** 2026-12-31
- **Feature/Task:** KITE-178 (Cloud Shared Pool streaming half of the LLM timeout design).
- **Status:** Completed on a PR against `main` (branch `kite-178-pool-streaming`).

## Objective

Make the Cloud Shared Pool observable while it works: every tier streams, the Worker commits a
response to the first provider that forwards content or reasoning, the client bounds first token,
idle gaps and total time, and a rejected stream still falls back once to non-streaming without
duplicating a partially delivered answer.

## Root causes

1. `validateChatCompletionRequest` rejected `stream: true` with `stream_not_supported`, every
   adapter sent `stream: false`, and `SharedPoolDO.handleTranslation` had one observable event —
   the finished JSON answer. A slow provider could only be bounded by one fixed per-route timeout.
2. The client (`CloudflareTranslateEngine.requestLlm`) wrapped the request in one fixed 30 s
   `AbortController` and announced `client_timeout_ms: 30000`; the Worker granted a 25 s waterfall
   and a 2–12 s per-route EMA budget learned from full answer duration, so a reasoning route could
   not be distinguished from a stalled one and the client aborted before the Worker's clean error.
3. `MAX_POOL_OUTPUT_TOKENS` gave thinking routes only 1024 reasoning tokens on top of the 1024
   answer budget, which the four `thinking: true` routes can exhaust before emitting keyed JSON.
   The provider-health probe's 12 s budget was shorter than the streamed 60 s per-route cap, and the
   workflow curl cap (90 s) did not cover a probe retry.

## Implementation

1. `src/shared/translation/sse.ts`: shared `SseEventDecoder`, `readSseEvents` and
   `SseBodyTooLargeError` — multi-line `data:` joined with `\n`, LF/CRLF/CR, comments and
   `event:`/`id:` fields, streaming UTF-8 decode across chunk splits, byte ceiling and abort-aware
   reader cancellation. `structuredOutputClient.ts` now uses the same reader.
2. `src/shared/translation/poolContract.ts`: client 120 s ceiling / 100 s first chunk / 35 s idle,
   legacy 30 s retry constant; stream waterfall 95 s, first chunk 60 s, idle 30 s, ceiling 115 s,
   fallback 90 s; `resolveStreamWaterfallBudgetMs` = `min(95 s, client_timeout_ms - 5 s)` (12.5 s
   only when the field is absent); `REASONING_OUTPUT_HEADROOM` raised 1024 → 2048
   (`MAX_POOL_OUTPUT_TOKENS` 3072).
3. `worker/src/adapters/httpStatus.ts` and `streaming.ts`: shared Retry-After/classification helpers
   and the normalized `AdapterStreamChunk` contract. `openai-compatible`, `gemini` and `workers-ai`
   gain streamed entry points: OpenAI-compatible SSE deltas and reasoning; Gemini
   `:streamGenerateContent?alt=sse` with thought parts as reasoning and JSON object/array fallback;
   Workers AI legacy `{response}` and OpenAI chunks with lease retention, capacity rejection and
   stream-rejection detection. A 200 JSON body for a stream request becomes one completion chunk; a
   400/404/422/501 rejection is flagged for one non-streaming retry. EOF is accepted only after
   `[DONE]` or a `finish_reason`, and only when output arrived.
4. `worker/src/durable/attemptWatchdog.ts`, `sseEncoding.ts`, `streamingWaterfall.ts` and
   `SharedPoolDO.handleStreamingTranslation`: the streamed waterfall. Per-attempt bounds are
   `min(EMA first-chunk budget, remaining waterfall)` and 30 s idle / 115 s ceiling capped by the
   client budget; the first content or reasoning chunk commits the SSE response (no failover after)
   and forwards `reasoning_content` without accumulating it. The final chunk carries `finish_reason`
   plus usage and `[DONE]`; mid-stream failure, idle/ceiling timeout, `length` truncation or
   post-commit `content_filter` close with an `event: error` frame and release the reservation.
   Fast pre-commit errors fall through; a stream rejection gets one non-streaming retry with
   `min(90 s, remaining waterfall, client ceiling)`. Quota settles once: success commits with the
   final usage or the request estimate (route token counters use the same reported-or-estimated
   value); errors and disconnects release. `cancelStreamingTranslation` plus the response stream's
   cancel handler abort the upstream fetch and settle the reservation.
5. `worker/src/http/handlers.ts`: routes `stream: true` to the DO with the stream waterfall, returns
   499 on a pre-aborted request, merges CORS and `X-Request-Id`, and wraps the DO body so a response
   cancel or reader error calls `cancelStreamingTranslation`. Requests without `stream: true` keep
   the legacy path unchanged.
6. `worker/src/routing/latencyHealth.ts`, `errorTaxonomy.ts`, `circuitBreaker.ts`: streamed EMA
   rules per route and workload bucket — 0 samples → 60 s; with samples
   `EWMA + max(3 × MAD, 25% of EWMA) + 500 ms` clamped to [2 s, 60 s]; timeout sets
   `EWMA = max(EWMA, elapsed)` and the next budget to at least `EWMA × 2` until a success clears the
   streak; 1 h stale buckets reset to the 60 s cap; legacy path keeps `EWMA + 2 × MAD` and the
   [2 s, 12 s] clamp. 408 cooldown becomes the 5/15/30/60/120/300 s ladder and
   `HALF_OPEN_PROBE_LEASE_MS` becomes 62 s (`MAX_TIMEOUT_MS` 60 s + 2 s).
7. `src/offscreen/engines/translation/CloudflareTranslateEngine.ts`: streams by default under a
   100 s first-token / 35 s idle / 120 s ceiling `ProgressWatchdog`, names the bound in
   `CloudflarePoolTimeoutError`, applies the OR progress rule (content or reasoning/thought),
   accumulates only content, accepts 200 JSON, and retries once non-streaming
   (`stream: false`, `client_timeout_ms: 30000`, 30 s abort) only on 400
   `stream_not_supported`/`invalid_stream` from an older Worker.
8. `worker/src/http/provider-health.ts`, `.github/workflows/worker-key-health.yml`,
   `scripts/ops/worker-deploy-smoke.mjs`: probe budget 60 s (worst case 2 × 60 s) with curl
   `--max-time 180`; the production deploy smoke sends the streaming request shape and reads SSE
   (accepting 200 JSON too). The staging smoke keeps the released legacy shape so it still proves
   the backward-compatible path.
9. Docs: `docs/architecture/llm-timeouts.md` status/baseline rows, `backend-worker.md` streaming
   contract and updated numbers, `models-and-runtimes.md`, `docs/development/ci-cd.md`.

## Evidence

- Worker unit tests: `npm --prefix worker test` → 23 files / 354 tests passed, including
  `streamingAdapters.test.ts` (31), `streamingPool.test.ts` (18), router EMA/lease tests (28),
  HTTP wrapper cancellation (24) and deploy-smoke script parity (streaming shape + SSE error).
- Workerd: `npm --prefix worker run test:workerd` → 4 files / 10 tests passed; `streamingHttp.test.ts`
  proves real DO RPC streaming `Response`, quota commit/persistence and the legacy JSON path.
- Worker typecheck: `npx tsc --project worker/tsconfig.json --noEmit` → exit 0.
- Root: `npm test` → 208 files / 4753 tests passed (Node v22.23.5, device Mac, 2026-12-31).
- `npm run lint` → 0 errors, 95 warnings (baseline 95). `npm run docs:check` → exit 0
  (undocumented symbols 798 vs baseline 880, delta -82; shape violations 0; legacy param-tag 117
  symbols, new 0). `npm run docs:test` → 5/5. `npm run docs:api` → exit 0. `npm run build` → exit 0.
- `npm run e2e:check` → 10 registered tests OK; `npm run e2e` → 3/3 passed (smoke-load 2.2 s,
  gg-translate 14.4 s, settings-matrix 33.5 s).
- Translation gate on the final build: `npm run gate:translation:matrix -- --label gate --repeats 2`
  → 11 combos, 0 truncations. Receipt
  `docs/dev-history/receipts/translation-gate/latest.json` fingerprint `3928edd4771b` over 37 files,
  recorded from the clean tree at `9fee3612e` (`dirty: false`); `npm run gate:translation` → passed
  (auto-en-ja 4/52 vs 5-7 improved; fr-en-fr 4/36 vs 7-8 improved; auto-vi-zh 5/36 vs 2-11 equal;
  zh-en-zh 1/36 vs 0-6 equal; auto-vi-ja 6/52 vs 3-6 equal; ja-en-ja 6/52 vs 4-5 equal; zh-ru-zh
  0/36 vs 0-0 equal; auto-en-zh-real 3/40 vs 3-3 equal; auto-en-zh 1/36 vs 0-0 equal under the
  rate floor; short combos skipped below 36 slots).
- Unit tests prove the SSE, fallback, commit, quota and watchdog contracts with fake timers and
  stubbed streams; workerd proves the Durable Object RPC streaming path. No live provider call or
  Worker deploy was made. The post-commit client-disconnect path is proven at the handler wrapper
  and DO unit tests rather than through Miniflare HTTP (see Roadblocks).

## Decision

The Cloud Shared Pool streams SSE by default under nested windows: client 100 s first-token / 35 s
idle / 120 s ceiling, Worker 95 s waterfall with per-attempt 60 s first chunk / 30 s idle / 115 s
ceiling and a 90 s non-streaming fallback, and a per-route first-chunk EMA budget learned from TTFT
with a 60 s cap. The first content or reasoning chunk commits the response to that route; later
failures end the SSE stream with an error event and release quota instead of failing over. Released
clients without `stream: true` keep the unchanged non-streaming path, and an older Worker's
`stream_not_supported` rejection gets one legacy non-streaming retry.

## Roadblocks

- Treating a 200 JSON body on a stream request as a rejection would duplicate a completed request;
  it is accepted as a one-chunk completion and only 400/404/422/501 trigger the fallback.
- `resolveStreamWaterfallBudgetMs` initially delegated to the legacy resolver, which floors at
  12.5 s; an announced 10 s client budget would have let the Worker run past the client abort. It
  now applies the 12.5 s floor only when `client_timeout_ms` is absent.
- `streamWorkersAI` awaited `env.AI.run` with no signal race, so a hung binding could stall the
  waterfall until DO eviction; the binding call is now raced against the attempt signal and the
  lease is released on abort. `onDone` cleanup is deferred one microtask so a synchronous
  pre-commit finish cannot leave a stale `activeStreams` entry.
- Miniflare's `dispatchFetch` response-body cancel did not reach the Worker response stream in
  workerd, so a workerd HTTP disconnect test could not distinguish a cancelled stream from a
  committed one; the cancel wrapper is covered by `http.test.ts` and the DO cancel by
  `streamingPool.test.ts` instead.
