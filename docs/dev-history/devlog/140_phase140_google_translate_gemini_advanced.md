# Devlog 140: Google Translate Advanced (Gemini) endpoint with in-tier fallback

- **Date:** 2026-12-28
- **Feature/Task:** Google Translate Advanced (Gemini) mode endpoint with in-tier fallback on base `139faac1` (draft PR against `main`).
- **Status:** Completed on `feat/gg-translate-gemini-advanced`.

## Objective

Inside the `gg-translate` tier, try Google Translate's Advanced (Gemini) endpoint first and fall
back in-tier to the existing `translate_a/single` path when it fails, so users get the Advanced
model when Google serves it without losing the current zero-configuration translation path. The
outer waterfall is unchanged.

## Root causes

1. **The tier only called Classic NMT.** `GoogleTranslateEngine` sent every request to
   `translate.googleapis.com/translate_a/single` (`dict-chrome-ex`, then `gtx`). That endpoint
   ignores model parameters; the web app's Advanced mode is a different internal RPC, `MkEWBc`
   (`POST https://translate.google.com/_/TranslateWebserverUi/data/batchexecute?rpcids=MkEWBc`),
   with model flag `1` = Advanced and `2` = Classic in the payload.
2. **Advanced is A/B-gated for anonymous sessions.** The KITE-39 probe (2026-12-27, anonymous US
   IP) showed flag `1` and flag `2` returning identical Classic-quality output across en→es/ja/de/
   fr/hi/zh-CN/vi, vi→en and auto→en. A successful `MkEWBc` response can therefore still be
   Classic quality; the in-tier fallback is about availability and transport, not a guarantee that
   every request is served by Gemini.
3. **No failure isolation.** A Gemini attempt that hangs or errors must not cost the page its
   translation or repeat the timeout on every chunk.

## Implementation

1. **Gemini request** — `src/offscreen/engines/translation/GoogleTranslateEngine.ts` adds
   `translateViaGemini()`, which POSTs the minimal `f.req` form
   (`[[["MkEWBc","[[text,sl,tl,1,null,1],[]]",null,"generic"]]]`) with no cookies, `f.sid`, `bl` or
   `_reqid`, under the existing 8 s abort timeout.
2. **Response parsing** — `parseGeminiResponse()` strips the `)]}'` prefix, scans batchexecute
   frames for the `wrb.fr` / `MkEWBc` record, parses the inner JSON, and `extractGeminiTranslation()`
   joins segments using the observed separator rule (`segment[2] === true` inserts a space before
   the segment). Missing records and empty translations throw so the fallback runs.
3. **In-tier fallback** — `tryGemini()` runs first for single texts and delimited chunks. A chunk
   result is accepted only when its `⟦n⟧` split count matches the expected block count. Network
   errors, non-200 responses, malformed or empty payloads, and delimiter mismatches fall back to
   `translateViaClassic()` (the existing `dict-chrome-ex` → `gtx` path). Once Gemini fails, a
   per-call `geminiUnavailable` flag skips it for the remaining chunks of that `translate()` call;
   the next page retries Gemini.
4. **Unchanged behavior** — 1,800-character chunking, `⟦n⟧` delimiters, the single-text path and
   the individual-translation fallback when both endpoints drop delimiters are preserved.
5. **Tests** — `GoogleTranslateEngine.test.ts` grows from 8 to 19 tests: Gemini request shape and
   `sl=auto`, segment joining with and without the separator flag, delimiter batching, five Gemini
   failure modes, delimiter-mismatch fallback, double-mismatch individual fallback, per-call
   short-circuit, `gtx` fallback, network failure, timeout fallback and stalled-attempt aborts.
6. **Docs** — `docs/architecture/models-and-runtimes.md`, `translation-waterfall.md` and
   `pipeline.md` describe the in-tier fallback and the A/B-gating caveat.

## Evidence

**Run 2026-12-28 on `feat/gg-translate-gemini-advanced` (Node v26.13.1):**

| Check | Result |
| --- | --- |
| `npx vitest run src/offscreen/engines/translation/GoogleTranslateEngine.test.ts` | 1 file, 19 tests passed |
| `npm test` | 174 files, 2211 tests passed |
| `npm run lint` | 0 errors, 87 warnings (no new warnings in touched files) |
| `npm run build` | exit 0 |
| `npm run docs:check` | exit 0; undocumented symbols 852 (baseline 880, delta -28); docstring shape violations 0; legacy `param-tag-missing` 122 on 121 symbols (baseline 122, new 0, removed 1) |
| `npm run docs:api` | exit 0 |
| `npm run e2e` | 3/3 passed (smoke-load 2.1 s, gg-translate 15.2 s, settings-matrix 33.5 s) |
| `npm run e2e -- --only=gg-translate` | passed in 13.5 s; 17 text blocks in 1 chunk, no Gemini fallback warning in the log |
| Live probe 2026-12-28 | `MkEWBc` HTTP 200 for en→es, en→ja, ja→en with `⟦1⟧`/`⟦2⟧` delimiters and auto→en (detected `vi`); separator flag observed (`true` for en→es, `null` for en→ja) |
| `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2` | `/tmp/kites-matrix-gate.json`; 11 combos, 0 truncations |
| `node scripts/translation-gate.mjs --record --from /tmp/kites-matrix-gate.json --repeats 2 --label gate` | receipt written; fingerprint `53ea3cc5f422` over 37 files; `dirty: false` |
| `node scripts/translation-gate.mjs` | passed; `auto-vi-zh` 11/36 at the 2–11 band edge, all other combos within band |

The WebLLM matrix runs the local WebLLM engine, not Google Translate; it is required because
`GoogleTranslateEngine.ts` is in `PIPELINE_PATHS` and proves the pipeline fingerprint was measured.
The Gemini path itself is covered by the unit tests, the live probe and the real-browser
`gg-translate` e2e run.

## Decision

The `gg-translate` tier tries the Advanced (Gemini) `MkEWBc` endpoint first and falls back in-tier
to `translate_a/single` on any failure or delimiter mismatch; the outer waterfall stays unchanged.
A per-call flag stops retrying Gemini after the first failure so a slow or blocked endpoint costs
one timeout per page, not one per chunk. Because Google A/B-gates Advanced for anonymous web
sessions, a successful `MkEWBc` response may still be Classic quality; the fallback is for
availability and transport, not a guarantee of Gemini output.

## Roadblocks

- **Research recommended "watch", user asked to ship now.** KITE-39 recommended waiting for wider
  Advanced rollout because anonymous flag `1` matched Classic output. Implemented as an in-tier
  fallback so the classic path remains the safety net and the tier can pick up Gemini output when
  Google serves it.
- **`sl=auto` disables the web picker.** The web UI forces Classic when the source is Detect
  language, but the `MkEWBc` RPC accepts `sl=auto` with flag `1` and returns a translation (probe
  2026-12-28). The engine still sends flag `1` with `auto`; Google may answer with Classic output.
- **No multi-slot batching.** `MkEWBc` supports multiple RPC entries per `f.req`, but the engine
  keeps the existing one-request-per-chunk `⟦n⟧` delimiter flow to avoid changing chunking and
  fallback behavior in the same change.
