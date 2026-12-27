# Devlog 134: ppu-paddle-ocr 6.12 recognition API migration

- **Date:** 2026-12-27
- **Feature/Task:** Fix the pre-existing CI failure where fresh `npm ci` installs `ppu-paddle-ocr` 6.12.0, which removed `recognizeTextViaContext`, while `PaddleOcrEngine` still called it.
- **Status:** Completed on `workflow/20261227-ppu-paddle-ocr-fix/ppu-paddle-ocr-fix`.

## Objective

OCR recognition must run against the lockfile's `ppu-paddle-ocr` 6.12.0 so the CPU Pipeline Smoke Matrix and fresh-install e2e pass without pinning the dependency back to 6.1.0.

## Root causes

1. **Removed recognition method** — Dependabot PR #105 (commit 593d839) bumped `ppu-paddle-ocr` from 6.1.0 to 6.12.0 in `package.json` and `package-lock.json`. 6.12.0 removed `BaseRecognitionService.recognizeTextViaContext` (present in 6.1.0, private in its `.d.ts`). `PaddleOcrEngine.recognizeCropBands` (`src/offscreen/engines/ocr/PaddleOcrEngine.ts`) still called it for every crop, so recognition threw `TypeError: recognitor.recognizeTextViaContext is not a function` before translation on a fresh install.
2. **Recognition context ownership changed** — 6.12.0's public replacement `BaseRecognitionService.readBoxes(canvas, boxes, charactersDictionary)` builds its own context through `this.buildContext()`, whose `runInference` delegates to `this.runInference`. The old tensor-disposal wrapper patched a context object returned by `recognitor.buildContext()`, which `readBoxes` never sees.

## Implementation

1. **`readBoxes` adapter** — `src/offscreen/engines/ocr/PaddleOcrEngine.ts` adds `recognizeCropCanvas(recognitor, cropCanvas, dictionary)`, which calls `recognitor.readBoxes(cropCanvas, [{ x: 0, y: 0, width: cropCanvas.width, height: cropCanvas.height }], dictionary)` and returns the single `{ text, confidence }` result. `recognizeCropBands` routes both the single-band and per-band paths through it, keeping the existing band concatenation and mean confidence.
2. **Tensor disposal preserved** — `scopeRecognizerForTensorDisposal(recognitor)` creates a per-call prototype view (`Object.create(recognitor)`) with an own `runInference` wrapper that disposes the previous output tensor before the next inference and the last one in `finally`. The shared recognizer instance is never mutated, so concurrent pages keep isolated disposal state.
3. **Tests** — `src/offscreen/engines/ocr/PaddleOcrEngine.test.ts` adds three tests against a recognizer double exposing only the 6.12 contract (`readBoxes`, `buildContext`, `runInference`): single-band recognition with dictionary pass-through, multi-band concatenation with mean confidence, and output-tensor disposal with the shared recognizer left untouched.
4. **Docs and gate receipt** — this devlog, a workaround note in `docs/development/workarounds.md`, and a fresh translation-gate receipt in `docs/dev-history/receipts/translation-gate/latest.json` (measured on `fd47f32` with the real WebLLM matrix, fingerprint `ac2427b1b63a` over 37 pipeline files).

## Evidence

**Before/after (2026-12-27, base 21c51fa):**

| Check | Before | After |
| --- | --- | --- |
| `npx vitest run src/offscreen/engines/ocr/PaddleOcrEngine.test.ts` | 3 failed, 5 passed (`recognizeTextViaContext is not a function`) | 8 passed |
| `npx tsx .workflow/repro-ocr.ts` (real 6.12.0 models, image1.jpg) | `RECOGNIZE_FAILED: recognitor.recognizeTextViaContext is not a function` | `OK texts=29` |
| Raw OCR probe, image1.jpg + image6.jpg, 6.1.0 vs 6.12.0 | — | 82 lines each; only 2 image1 lines differ by 6.12.0's new gap-space insertion (`ex. 夏休み(なつやすみ)` → `ex. 夏 休み (なつや すみ)`), same boxes and scores; image6 identical |
| `npm test` | — | 155 files, 1805 tests passed |
| `npm run lint` | 0 errors, 79 warnings | 0 errors, 79 warnings |
| `npm run build` | — | exit 0 |
| `npm run docs:check` / `npm run docs:api` | — | exit 0 |
| `npm run test:pipeline:smoke` (CPU Pipeline Smoke Matrix) | failed at OCR | exit 0, all 4 combos passed (90.9s) |
| `npm run test:visual:pipeline` | — | exit 0, all 8 images processed (31.7s) |
| `node scripts/translation-gate.mjs --base origin/main` | stale receipt (fingerprint `1d4ec3ccfbd9`) | passed with fresh receipt (fingerprint `ac2427b1b63a`, 37 files, 2 repeats, `Qwen3.5-0.8B-q4f16_1-MLC`; all combos within baseline bands) |

**Decision:** migrate to the 6.12.0 `readBoxes` API instead of pinning `ppu-paddle-ocr` to 6.1.0. `readBoxes` is the library's public replacement with the same per-crop semantics (one result per box, no grouping or confidence filtering), and the measured raw OCR parity is near-identical. Pinning would revert an already-merged dependency bump and leave the engine on a removed private API.

**Roadblocks:** none. The 6.12.0 `readBoxes` path adds a 2000px crop-source cap and vertical-crop rotation; `cropAndWarp` already normalizes vertical crops at the same 1.5 ratio, and the cap only resamples crops wider than 2000px before the fixed-height recognition resize, so the defaults were kept.
