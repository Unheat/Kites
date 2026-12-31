# Devlog 173: Two-bound streaming timeouts for WebLLM and Custom API

- **Date:** 2026-12-31
- **Feature/Task:** KITE-176 (two-bound streaming timeouts across every LLM tier).
- **Status:** Completed on a PR against `main` (branch `kite-176-streaming-timeouts`).

## Objective

Every LLM tier that streams a completion must give up within a bounded time when it stops producing output or exceeds a total ceiling, instead of holding a batch slot forever. Custom API must stream by default, surface a timeout error that names the bound that fired, and still work against endpoints that reject streaming.

## Root causes

1. `ProgressWatchdog` (`src/offscreen/engines/translation/ProgressWatchdog.ts`) had one window (`idleMs`) for both the first token and inter-token silence. `WebLLMEngine.requestLlm` armed it at 15 s from the start, so prompt prefill of a full batch on a slow GPU was interrupted before any token existed.
2. `CustomApiEngine.requestLlm` wrapped every provider call in one fixed 45 s `REQUEST_TIMEOUT_MS` AbortController around non-streaming requests (`generateText` for Claude/Gemini, `stream: false` JSON in `structuredOutputClient`). A slow-but-progressing answer past 45 s was aborted, a silent connection still waited the full 45 s, and the failure was a generic AbortError with no bound named.
3. Because nothing streamed, the retry classifier could not tell a transient failure before any output from one after content arrived, so a retry could duplicate an answer that was already partially delivered.

## Implementation

1. `ProgressWatchdog`: optional fourth constructor argument `firstTokenMs` (defaults to `idleMs`); `start()` arms the first-token window, the first `touch()` switches to `idleMs`, and `stop()` clears both timers.
2. `WebLLMEngine.ts`: `WEBLLM_FIRST_TOKEN_MS = 30_000`, `WEBLLM_IDLE_DEADLINE_MS = 15_000`, `WEBLLM_MAX_GENERATION_MS = 120_000`. `collectCompletion` reports the first token through a callback so the expiry log names first-token, idle or ceiling. `watchdog.stop()` and the abort-listener removal both live in `finally`, so no timer survives a finished or failed generation.
3. `structuredOutputClient.ts`: requests default to `stream: true`. `parseStructuredChatStream` follows SSE framing: `data:` with or without a leading space, multi-line events joined with `\n` until the blank line, `event:`/`id:`/`retry:`/`:` lines ignored, CRLF, LF or CR (including a CRLF split across chunks), optional BOM, chunk splits inside a line or a multi-byte UTF-8 character via the streaming `TextDecoder`, `[DONE]` termination, and clean EOF without `[DONE]` (partial content is returned, not discarded). Only `choices[0].delta.content` accumulates; progress is reported for non-empty content or reasoning deltas (`reasoning_content`, `reasoning`, or `<think>`-bearing content), while role-only, empty, usage-only and comment events do not re-arm the watchdog. HTTP 400/404/422/501 on a stream request raise `StreamingUnsupportedError`; a 200 whose content type is not `text/event-stream` is parsed as a normal non-streaming JSON completion and accepted as-is.
4. `CustomApiEngine.ts`: `CustomApiTimeoutError` carries `bound` (`first-token` | `idle` | `ceiling` | `fallback`) and `timeoutMs`, and is non-transient. Bounds are 60 s first-token, 30 s idle, 120 s ceiling, 90 s fallback. `runAttempt` owns one AbortController and one `ProgressWatchdog` per attempt for every provider, checks a pre-aborted caller signal before fetching, stops the watchdog and clears the fallback timer in `finally`, and removes its abort listener. A streaming rejection gets exactly one non-streaming retry under the 90 s fallback timer; a stream that dies after content fails without retrying or falling back. The single 408/429/5xx retry runs only when no progress arrived and uses a fresh AbortController.
5. Claude and Gemini (`requestViaAiSdk`): `streamText` with `timeout: { firstChunkMs: 60_000, chunkMs: 30_000, totalMs: 120_000 }`, `onChunk` marks progress for non-empty `text-delta`/`reasoning-delta`, `onError` keeps the real provider error, and `toStreamingRejection` (unwrapping `RetryError.lastError`) maps a 400/404/422/501 rejection to `StreamingUnsupportedError` → `generateText` with `timeout: { totalMs: 90_000 }`. The engine watchdog stays armed because `@ai-sdk/anthropic` v4 `doStream` awaits the first two chunks before returning, so the SDK's `firstChunkMs` timer only starts after the first chunk exists.
6. `scripts/e2e/custom-api-story-context.mjs`: `responseContent` reads SSE deltas, and gateway capture uses `Network.streamResourceContent` because canceling the reader after `[DONE]` aborts the request before CDP `loadingFinished` delivers a body.
7. Docs: `docs/architecture/translation-waterfall.md`, `docs/architecture/models-and-runtimes.md` and `docs/architecture/llm-timeouts.md` describe the bounds, fallback rule, current baseline and 200-JSON behaviour.

## Evidence

- RED at `946e6544` on base `b2750c478`: targeted suite failed 5 tests (ProgressWatchdog 2, WebLLMEngine 2, CustomApiEngine streaming test with "Custom API response was not valid JSON.").
- GREEN: targeted four files `npx vitest run ...` -> 173/173 passed. Full `npm test` (Node v22.23.5, device Mac, 2026-12-31) -> 206 files / 4723 tests passed.
- `npm run lint` -> 0 errors, 95 warnings (baseline 95). `npm run docs:check` -> exit 0 (undocumented symbols 798 vs baseline 880, delta -82; shape violations 0; legacy param-tag 118/117 symbols, new 0). `npm run docs:test` -> 5/5. `npm run docs:api` -> exit 0. `npm run build` -> exit 0.
- Translation gate on the final build: `npm run gate:translation:matrix -- --label gate --repeats 2` -> 11 combos, 0 truncations; receipt `docs/dev-history/receipts/translation-gate/latest.json` fingerprint `28b354094468` over 36 files, recorded from the clean tree at `f1444083` (`dirty: false`); `npm run gate:translation` -> passed (auto-en-ja 4/52 vs 5-7/52 improved, auto-vi-zh 7/36 vs 2-11/36 equal, ja-en-ja 5/52 vs 4-5/52 equal, zh-en-zh 0/36 vs 0-6/36 improved, zh-ru-zh 2/36 vs 0-0/36 equal under the 25% rate floor; short combos skipped below 36 slots).
- Live e2e `KITES_RUN_LIVE_GATEWAY=1 node scripts/e2e/run.mjs --only=custom-api-story-context` -> PASS 40.4 s against `https://api.kilo.ai/api/gateway` (`kilo-auto/free`): both pages translated from SSE `chat.completion.chunk` responses, story context assertions passed; evidence in `/tmp/kites-kilo-story-context-run3`.
- Judge-pr (mode=manual, subagent, two rounds): round 1 rejected with `reasoning_content: ''` masking a populated `reasoning` delta and an AI SDK reasoning-progress test that ignored `abortSignal`; round 2 rejected because `docs/architecture/llm-timeouts.md` still described the pre-design baseline and the receipt recorded a dirty tree. Fixed all: either reasoning field non-empty re-arms progress, the mock stream rejects on abort, `llm-timeouts.md` Status/current-baseline rows match the code, and the receipt was re-recorded from the clean tree.
- Final head rebased onto `09847a786` (#213); the `docs/architecture/translation-waterfall.md` conflict kept both the `llm-timeouts.md` link and these timeout notes.
- Unit tests prove the timeout/fallback/SSE contracts with fake timers and stubbed streams; the live e2e proves the real gateway SSE path end to end. No visual UI change was made.

## Decision

Every streamed LLM attempt is bounded by three windows: a first-token window long enough for prefill or queueing, an inter-token idle window re-armed only by non-empty content or reasoning output, and an absolute ceiling. Expiry aborts the attempt and raises a non-transient error naming the bound. An endpoint that rejects streaming with HTTP 400/404/422/501 gets one non-streaming retry under a fixed fallback timeout; a 200 JSON completion is accepted as a normal completion, and transient retries only run before any output arrived.

## Roadblocks

- Treating a 200 JSON body on a `stream: true` request as a streaming rejection would have cost a duplicate request; it is accepted as a normal completion instead, and only explicit rejection statuses trigger the fallback.
- The AI SDK's `firstChunkMs` timer starts when `streamText` returns, which for `@ai-sdk/anthropic` v4 is after the provider has awaited the first two chunks; keeping the engine `ProgressWatchdog` armed is what actually enforces the 60 s first-token bound.
- A line-by-line SSE reader broke multi-line `data:` events; the parser accumulates data lines until the blank line event boundary and joins them with `\n`.
