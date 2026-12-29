# Devlog 154: WebLLM serial-stage guard resolves the engine kind instead of the literal `'webllm'`

- **Date:** 2026-12-29
- **Feature/Task:** KITE-118 (KITE-116 audit finding 1) on base `a8cab618` (PR against `main`).
- **Status:** Completed on a PR against `main`.

## Objective

Make local WebLLM translation run sequentially before colorization and inpainting, as
`docs/architecture/overview.md` and `docs/architecture/pipeline.md` already promise, while
network engines keep overlapping translation with local vision work.

## Root causes

1. **The guard compared a kind name to a model id.** `PipelineStages.ts` defined
   `SERIAL_TRANSLATION_ENGINE_ID = 'webllm'` and checked
   `config.translationEngineId === SERIAL_TRANSLATION_ENGINE_ID`. In production
   `translationEngineId` is `popupState.activeEngineId`, which for local translation is a
   bundled registry id from `src/shared/models-registry.json` (e.g.
   `Llama-3.2-1B-Instruct-q4f16_1-MLC`, `Llama-3.1-8B-Instruct-q4f16_1-MLC-1k`); no registry
   entry has id `'webllm'`. `isLocalTranslation` was always false, so the network branch ran
   `executeTranslation()` concurrently with colorization/inpainting on the offscreen thread.
2. **The test used the same fake id.** `PipelineOrchestrator.test.ts` stubbed
   `activeEngineId: 'webllm'`, so the sequential branch was exercised only by a value that
   cannot occur in production. The bug pre-dates the `PipelineStages` extraction (v1.5.6
   `PipelineOrchestrator.ts` had the same `=== 'webllm'` comparison).
3. **A suffix check alone would still miss `-MLC-1k`.** Several registry ids end in `-MLC-1k`,
   not `-MLC`; only the registry entry's `engine: 'webllm'` classifies them.

## Implementation

1. **Stage guard** — `src/offscreen/services/pipeline/PipelineStages.ts` drops
   `SERIAL_TRANSLATION_ENGINE_ID`, looks up the registry entry for `config.translationEngineId`,
   and calls
   `resolveTranslationEngineKind(translationEngineId, config.popupState?.customApis, registryEntry) === 'webllm'`,
   mirroring `TranslationManager.ts:343-346`. The shared resolver checks Custom APIs first, then
   `registryEntry?.engine === 'webllm' || engineId.endsWith('-MLC')`, so `-MLC-1k` ids resolve
   through the registry and a Custom API id ending in `-MLC` stays network-concurrent.
2. **Orchestrator test** — `src/offscreen/services/PipelineOrchestrator.test.ts` converts the
   WebLLM sequential test to `it.each` over `Llama-3.2-1B-Instruct-q4f16_1-MLC` and
   `Llama-3.1-8B-Instruct-q4f16_1-MLC-1k`.
3. **Direct stage test** — new `src/offscreen/services/pipeline/PipelineStages.test.ts` calls
   `resolvePipelineStages` with real managers: translation must finish before colorization and
   inpainting for both WebLLM ids; `gg-translate` and a Custom API id ending in `-MLC` must
   still overlap translation with colorization/inpainting.
4. **Translation gate** — `src/offscreen/services/pipeline/` is fingerprinted by
   `scripts/translation-gate.mjs`, so a fresh receipt was recorded from a real WebLLM matrix run
   on the built extension.

## Evidence

- RED (commit `cb004f46`, tests only on base `a8cab618`):
  `npx vitest run src/offscreen/services/pipeline/PipelineStages.test.ts src/offscreen/services/PipelineOrchestrator.test.ts`
  -> 4 failed | 34 passed, exit 1. Both WebLLM cases in each file failed with
  `translation-start, color-start/inpaint-start, translation-end`; the two network/custom-API
  cases passed.
- GREEN (same command after the fix): 38 passed, exit 0.
- `npm test`: 187 files, 4371 tests passed (Node v22.23.5).
- `npm run lint`: 0 errors, 93 warnings (baseline).
- `npm run docs:check`: undocumented 794 (baseline 880, delta -86); shape violations 0; legacy
  param-tag-missing 118 on 117 symbols (new 0).
- `npm run docs:api`: exit 0.
- `npm run build`: exit 0.
- Translation gate: `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2 --out-dir
  /tmp/kite118-matrix` (11 combos, 2 repeats, 537.4s) then `node scripts/translation-gate.mjs
  --record --from /tmp/kite118-matrix/kites-matrix-gate.json --repeats 2 --label gate` recorded
  `docs/dev-history/receipts/translation-gate/latest.json` (fingerprint `1cf082466ddf` over 36
  pipeline files, commit `393b6e0a`, dirty false). Compared combos: auto-en-ja 4/52 (band 5-7,
  improved), auto-en-zh-real 2/40 (band 3-3, improved), auto-vi-ja 2/52 (band 3-6, improved),
  auto-en-zh 1/36 (band 0-0, equal), auto-vi-zh 7/36 (band 2-11, equal), fr-en-fr 9/36 (band
  7-8, equal), ja-en-ja 5/52 (band 4-5, equal), zh-en-zh 2/36 (band 0-6, equal), zh-ru-zh 1/36
  (band 0-0, equal); short-en-zh 0/16 and short-vi-zh 6/16 skipped (16 slots < 36);
  `node scripts/translation-gate.mjs --base origin/main` passed.

## Decision

The offscreen pipeline classifies the translation engine through the shared
`resolveTranslationEngineKind` resolver plus the bundled registry entry, never by comparing the
configured id to a literal kind name. Tests that exercise provider-dependent scheduling use real
registry model ids (`-MLC` and `-MLC-1k`) and assert both branches: WebLLM serializes, network
engines overlap.
