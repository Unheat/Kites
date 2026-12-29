# Devlog 156: Classify provider safety refusals and guard non-finite pool output budgets

- **Date:** 2026-12-29
- **Feature/Task:** KITE-116 finding 7 and KITE-115 finding 5 (lane KITE-127), rebased onto `a315735d` (#168) after #172/#177/#178, starting from `a8cab618`.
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

- RED `7aada368`: `npm --prefix worker test -- test/provider-health.test.ts` → 1 failed | 14 passed
  (`expected 'request_rejected' to be 'invalid_output'`); `npx vitest run
  src/shared/translation/poolContract.test.ts` → 1 failed | 8 passed (`expected NaN to be 1024`).
- GREEN `e49e6fb0`: same commands → worker 15/15 passed; root 9/9 passed.
- `npm run worker:test` (Node v22.23.5, final rebased tree): 14 files, 203 tests passed.
- `npm test` (Node v22.23.5, run alone on the final rebased tree): 191 files, 4438 tests passed.
  An earlier parallel run alongside `worker:test`, lint and docs:check hit three 15 s timeouts in
  unrelated jsdom tests (`src/popup/index.test.tsx`,
  `src/offscreen/engines/ocr/DetectionResize.test.ts`); both files pass alone and in the sequential
  suite.
- `npm run lint`: 0 errors, 93 warnings (baseline, 705 files).
- `npm run docs:check`: undocumented 798 (baseline 880, delta -82); shape violations 0; legacy
  param-tag-missing 118 on 117 symbols (new 0, removed 0).
- `npm run docs:api`: exit 0.
- `npm run build`: exit 0.
- `npm run e2e:check`: passed; `npm run e2e`: 3/3 passed.
- Translation gate: after rebasing onto `a315735d` (#168 changed `PaddleOcrEngine.ts` and
  `TranslationManager.ts`, invalidating the earlier `b387dfb3696b` and `43861b948c99` receipts),
  `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2 --profile
  /tmp/kite127-webllm-profile` (11 combos, 2 repeats, 318.2 s) then `node
  scripts/translation-gate.mjs --record --from /tmp/kites-matrix-gate.json --repeats 2 --label
  gate` recorded `docs/dev-history/receipts/translation-gate/latest.json` (fingerprint
  `392c83ce7eb6` over 36 pipeline files, `dirty: false`, commit `ad89af6b`); `npm run
  gate:translation` passed: auto-en-ja 4/52 improved (-5.8%), auto-en-zh 0/36 improved,
  auto-en-zh-real 2/40 improved, auto-vi-ja 4/52 equal, auto-vi-zh 9/36 vs 2-11 band equal,
  fr-en-fr 2/36 improved, ja-en-ja 4/52 improved, zh-en-zh 1/36 equal, zh-ru-zh 1/36 vs 0-0 band
  (+1, 2.8%, equal within the 25% rate floor); short-en-zh 0/16 and short-vi-zh 3/16 skipped below
  36 slots.

## Decision

A terminal safety refusal is a content outcome, not a request-shape rejection: the health probe
classifies it as `invalid_output` with `detail: safety_refusal`, counts it under `unusable`, and
never retries it. Budget resolvers treat non-finite caller input as absent and fall back to their
documented defaults rather than propagating `NaN`.

## Roadblocks

- The `zh-ru-zh` combo measured 1/36 against the 0-0 baseline band; the gate treats it as equal
  because the 1-slot delta (2.8%) is below the 25% rate floor. The pool contract change only guards
  non-finite input and does not alter the budget for any finite caller.
- Each rebase onto a pipeline-changing merge invalidated the earlier receipt: `1307aefe` (#172,
  `PipelineStages.ts`), then `8b00ad71` (#177, docs-only for the pipeline), then `a315735d` (#168,
  `PaddleOcrEngine.ts` and `TranslationManager.ts`). The matrix was re-run on the final rebased
  tree and the fresh receipt recorded at `ad89af6b`; the `docs/fullplan.md` conflicts kept all
  sides' Phase entries (150–157).
