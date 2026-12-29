# Devlog 150: Classify provider safety refusals and guard non-finite pool output budgets

- **Date:** 2026-12-29
- **Feature/Task:** KITE-116 finding 7 and KITE-115 finding 5 (lane KITE-127) on base `a8cab618`.
- **Status:** Completed on a PR against `main`.

## Objective

Make the provider-health probe report an adapter safety refusal as unusable output
(`invalid_output` / `safety_refusal`) instead of a rejected request, and make
`outputBudgetForRoute` fall back to the default answer budget for non-finite input instead of
propagating `NaN`.

## Root causes

1. **Refusal check ordered after generic failure.** `worker/src/http/provider-health.ts:223-227`
   returned `classifyVerdict(result.statusCode ?? null)` for every `!result.success` result before
   the `result.isTerminalRefusal` branch at `:230`. All three adapters report a safety refusal as
   `success: false, statusCode: 400, isTerminalRefusal: true` (`openai-compatible.ts:166-172`,
   `gemini.ts:150-172`, `workers-ai.ts:170-178`), so the refusal was classified `request_rejected`
   (`configIssue`) and the `safety_refusal` detail was lost.
2. **Nullish coalescing misses `NaN`.** `src/shared/translation/poolContract.ts:60` used
   `answerTokens ?? MAX_POOL_ANSWER_TOKENS`; `NaN` is not nullish, so `Math.min(NaN, 1024)`
   propagated `NaN` through the answer and reasoning budget. `resolveWaterfallBudgetMs` at `:113`
   already guards non-finite timeout input.

## Implementation

1. **Terminal refusal branch first** — `probeRoute` in `worker/src/http/provider-health.ts` handles
   `result.isTerminalRefusal` before `!result.success`, logs the diagnostic, and returns
   `verdict: 'invalid_output'`, `detail: 'safety_refusal'`, the adapter status (400), and
   `attempts: 1` with no retry. The now-unreachable success-path refusal ternary and
   `!result.isTerminalRefusal` retry guard are removed.
2. **Non-finite answer budget** — `outputBudgetForRoute` treats `undefined` and non-finite
   `answerTokens` as `MAX_POOL_ANSWER_TOKENS` before the existing `[0, MAX_POOL_ANSWER_TOKENS]`
   clamp; TSDoc updated to state the contract.
3. **Docs** — `docs/development/ci-cd.md` §4.1 documents the refusal outcome and updates the
   `unusable` gate semantics.
4. **Tests** — `worker/test/provider-health.test.ts` adds a refusal probe test asserting
   `invalid_output`, `safety_refusal`, status 400, `attempts: 1`, summary `unusable: 1` /
   `configIssue: 0`, and one fetch; `src/shared/translation/poolContract.test.ts` adds NaN and
   ±Infinity cases.

## Evidence

- RED `0ee6f9f8`: `npm --prefix worker test -- test/provider-health.test.ts` → 1 failed | 14 passed
  (`expected 'request_rejected' to be 'invalid_output'`); `npx vitest run
  src/shared/translation/poolContract.test.ts` → 1 failed | 8 passed (`expected NaN to be 1024`).
- GREEN targeted: same commands → worker 15/15 passed; root 9/9 passed.
- `npm run worker:test` (Node v22.23.5): 14 files, 203 tests passed.
- `npm test` (Node v22.23.5, run alone): 186 files, 4367 tests passed. A parallel run alongside
  `worker:test`, lint and docs:check hit three 15 s timeouts in unrelated jsdom tests
  (`src/popup/index.test.tsx`, `src/offscreen/engines/ocr/DetectionResize.test.ts`); both files
  pass alone and in the sequential suite.
- `npm run lint`: 0 errors, 93 warnings (baseline).
- `npm run docs:check`: undocumented 794 (baseline 880, delta -86); shape violations 0; legacy
  param-tag-missing 118 on 117 symbols (new 0, removed 5).
- `npm run docs:api`: exit 0.
- `npm run build`: exit 0.
- `npm run e2e:check`: OK — 10 registered tests follow the e2e convention.
- `npm run e2e`: 3/3 passed (smoke-load 1.4 s, gg-translate 13.6 s, settings-matrix 36.1 s).
- Translation gate: `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2` (11 combos, 2
  repeats, 529.8 s) then `node scripts/translation-gate.mjs --record --from
  /tmp/kites-matrix-gate.json --repeats 2 --label gate` recorded
  `docs/dev-history/receipts/translation-gate/latest.json` (fingerprint `b387dfb3696b` over 36
  pipeline files, `dirty: false`); `npm run gate:translation` passed: auto-en-ja 4/52 improved,
  auto-en-zh 2/36 vs 0-0 band (+2, 5.6%, equal within the 25% rate floor), auto-en-zh-real 3/40
  improved, auto-vi-ja 4/52 equal, auto-vi-zh 12/36 vs 2-11 band (+1, 2.8%, equal), fr-en-fr 6/36
  improved, ja-en-ja 4/52 improved, zh-en-zh 1/36 equal, zh-ru-zh 0/36 improved; short-en-zh 1/16
  and short-vi-zh 1/16 skipped below 36 slots.

## Decision

A terminal safety refusal is a content outcome, not a request-shape rejection: the health probe
classifies it as `invalid_output` with `detail: safety_refusal`, counts it under `unusable`, and
never retries it. Budget resolvers treat non-finite caller input as absent and fall back to their
documented defaults rather than propagating `NaN`.

## Roadblocks

- The `auto-en-zh` combo measured 2/36 against the 0-0 baseline band; the gate treats it as equal
  because the 2-slot delta (5.6%) is below the 25% rate floor. The pool contract change only guards
  non-finite input and does not alter the budget for any finite caller.
