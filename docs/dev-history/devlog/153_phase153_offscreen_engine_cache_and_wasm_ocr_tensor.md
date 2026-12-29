# Devlog 153: Reinitialize edited Custom API engines and serialize WASM OCR crops

- **Date:** 2026-12-29
- **Feature/Task:** KITE-122 (KITE-116 audit findings 4 and 5) on base `bbba17263`; rebased onto `origin/main` `a8cab618` (AI SDK v7 migration) and then `1307aefe` (#172 PipelineStages serial-stage guard) before recording the final gate receipt (PR against `main`).
- **Status:** Completed on a PR against `main`.

## Objective

Make two offscreen engine paths honor their contracts: editing the active Custom API configuration
must take effect on the next translation, and multi-crop WASM OCR must not share one output tensor
across concurrent crops.

## Root causes

1. **Engine cache keyed by id only.** `TranslationManager.acquireEngine`
   (`src/offscreen/services/TranslationManager.ts`) reused `activeEngine` whenever
   `activeEngineId === engineId`. `CustomApiEngine` captures its `CustomApiConfig` in the
   constructor, and `ApiManagerPanel` saves edits under the same API `id`, so the offscreen storage
   listener (which only evicts on `activeEngineId` changes) never unloaded the old engine. Rotated
   keys, corrected base URLs, and changed models were ignored until an engine switch or reload.
2. **One `activeOutputTensor` shared by concurrent WASM crops.** `PaddleOcrEngine.recognizeCropsFromCanvas`
   created one `scopeRecognizerForTensorDisposal` view with a single `activeOutputTensor`, then ran
   the WASM branch through `polygons.map(async ...)` + `Promise.all`. Concurrent crops overwrote
   `activeOutputTensor` without disposing the previous tensor (leak) or disposed a tensor another
   crop was still consuming, and a rejection disposed the active tensor mid-flight.

## Implementation

1. **Config fingerprint in the engine cache** — `TranslationManager` now stores
   `activeEngineConfigKey` alongside `activeEngineId`, computed by `customApiConfigKey` as
   `JSON.stringify(customApi)` (or `null` without a Custom API config). `acquireEngine` reinitializes
   when the id or key differs, `initializeEngine` records the key after successful init, and
   `unloadCurrentEngine` clears it.
2. **Sequential OCR crops on both backends** — `PaddleOcrEngine.recognizeCropsFromCanvas` replaces
   the WASM `polygons.map` + `Promise.all` branch with the same sequential `for` loop used by the
   WebGPU path, keeping the per-crop error log (now labeled by backend) and the `finally` scoped
   recognizer disposal.
3. **Tests** — `TranslationManager.test.ts` records constructor configs in the `CustomApiEngine`
   mock and asserts an edited active API constructs a second engine with the new base URL/model/key,
   destroys the first, and reuses the second when the config is unchanged. `PaddleOcrEngine.test.ts`
   adds a multi-crop WASM test whose fake recognizer yields between inference calls and asserts no
   tensor is disposed while in use and each output tensor is disposed exactly once.
4. **Docs** — `docs/architecture/translation-waterfall.md` documents the config fingerprint;
   `docs/architecture/models-and-runtimes.md` and `docs/development/workarounds.md` document
   sequential crop recognition and single-owner tensor disposal; `docs/fullplan.md` adds Phase 153.

## Evidence

- RED `004fd963` (original `82e36a39`): `npx vitest run src/offscreen/services/TranslationManager.test.ts
  src/offscreen/engines/ocr/PaddleOcrEngine.test.ts` → 2 failed / 70 passed (72): custom API engine
  constructed once with the old config; first WASM crop output tensor never disposed.
- GREEN `ede5ea68` (original `4bae6826`): same command → 2 files, 72 tests passed.
- `npm test` (Node v22.23.5, rebased onto `1307aefe`): 187 files, 4406 tests passed.
- `npm run lint`: 0 errors, 93 warnings (baseline; no new warnings in changed files).
- `npm run docs:check`: undocumented 798 (baseline 880, delta -82); shape violations 0; legacy
  param-tag-missing 118 on 117 symbols (new 0).
- `npm run docs:api`: exit 0; HTML generated at `docs/api`.
- `npm run build`: exit 0.
- `npm run e2e`: 3/3 passed (smoke-load 2.2s, gg-translate 14.4s, settings-matrix 33.7s on the rebased tree).
- Translation gate: `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2` (11 combos, 2
  repeats, 268.1s headless on the rebased tree) then `node scripts/translation-gate.mjs --record --from
  /tmp/kites-matrix-gate.json --repeats 2 --label gate` recorded
  `docs/dev-history/receipts/translation-gate/latest.json` (fingerprint `f53c47b0f549` over 36 pipeline
  files, `dirty: false`); `npm run gate:translation` passed: auto-en-zh 1/36 vs 0-0 band (delta +1,
  2.8%, equal), auto-vi-zh 7/36 vs 2-11 band (improved), fr-en-fr 5/36 vs 7-8 band (improved),
  zh-en-zh 0/36 vs 0-6 band (improved), every other compared combo equal or improved;
  short-en-zh (0/16) and short-vi-zh (5/16) skipped below 36 slots.

## Decision

The resident translation engine is keyed by engine id plus the serialized Custom API configuration
it was built from, so any caller passing a fresh config (pipeline, Studio, preload) gets a matching
engine without relying on the storage listener. OCR crop recognition runs sequentially on both
WebGPU and WASM: the scoped recognizer owns one output tensor, and a single ORT WASM session does
not gain real parallelism from overlapping `session.run` calls.

## Roadblocks

- Per-crop scoped recognizers were considered to preserve WASM concurrency, but rejected: the
  underlying recognizer and ORT session are shared, and sequential crops remove both the tensor
  race and concurrent `session.run` calls on one WASM session.
- Eager eviction in `offscreen/index.ts`'s storage listener was rejected in favor of the
  `TranslationManager` fingerprint because the fingerprint also covers `preload()` and callers that
  pass popup state directly, and it reinitializes lazily on the next translation.
- `main` moved twice while the lane was open (`a8cab618` AI SDK v7, then `1307aefe` including
  `PipelineStages.ts` from #172). Each rebase re-recorded the translation-gate receipt because the
  pipeline fingerprint includes `PipelineStages.ts`; the devlog was renumbered from 149 to 153
  after sibling lanes claimed 150-152.
