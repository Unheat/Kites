# Devlog 123: Model Install Recovery and YOLO Default

- **Date:** 2026-11-27
- **Feature/Task:** ONNX download integrity, startup install, deletion controls, bubble default
- **Status:** Implemented and verified on `fix/cleanroom-typography`

## Objective

Make first-install OCR and YOLO model downloads recover from transient network loss without retaining incomplete assets. Make YOLO the bubble default while preserving explicit `off`, and expose family-specific deletion for PaddleOCR/color models only.

## Root causes

1. `OcrCacheManager` checked only whether all three cache keys existed. Its stream progress path did not compare the final byte count against `Content-Length`; incomplete but successfully closed responses could be treated as installed.
2. `OcrCacheManager`, `BubbleCacheManager`, `ColorCacheManager` and `InpaintCacheManager` had independent download implementations with no retry. Popup-triggered errors were displayed, but boot-time OCR failure was only logged. Offscreen boot also invoked a download directly, bypassing the serialized queue.
3. Bubble default lived as `'off'` in `DEFAULT_POPUP_STATE`, while mode options were declared inside the popup. The neural initialization error could reach page ownership; the ownership service already degrades a failed tier to free text, but the bubble manager had no session-level failure latch.
4. `DELETE_MODEL` was WebLLM-only. The ONNX families have separate Cache API names and manager lifecycles; direct deletion under a live session would be unsafe.

## Implementation

1. `src/offscreen/services/OnnxModelCache.ts` is the common Cache API asset path: HTTP status validation, full body consumption, `Content-Length` validation, up to three attempts with bounded delay, progress reporting and exact-entry deletion. Committed responses retain normalized byte length for subsequent cached reads.
   - WORKAROUND (found in first live install): GitHub serves text assets (e.g. `ppocrv6_dict.txt`) with `content-encoding: gzip`; `Content-Length` is the compressed size (39654) while the fetch reader yields decoded bytes (74948). Strict equality must be skipped when `content-encoding` is present, and the cached entry stores the decoded byte count with the compression header stripped. Regression test + mutation check: removing the guard fails the compressed-response test (1 failed), restoring it passes (5/5).
2. OCR, bubble, color and inpaint cache managers call the shared download/read helper. OCR checks each of its three asset responses and evicts truncated entries. OCR and color cache managers provide family-specific deletion.
3. Startup and install requests for `v6-small` and `bubble-yolo` use the background's acknowledged offscreen route and existing serial download queue. The duplicate direct offscreen boot download was removed; queue failure broadcasts `MODEL_DOWNLOAD_ERROR`, and later startup rechecks availability.
4. `src/shared/bubbleTiers.ts` owns the bubble mode catalog and `neural` default. Normalization uses that catalog for invalid/missing values and retains explicit `'off'`. Popup retains the desired neural setting after download failure; ownership falls back to free-text behavior for the current run. A per-session neural failure latch prevents repeated initialization attempts after a known failure.
5. OCR and color delete UI reuses the inline confirmation pattern, sending category-aware `DELETE_MODEL`. Offscreen validates the family and registry id, refuses active/queued downloads, drains active OCR/color work and unloads before cache removal. YOLO deletion is rejected. The default OCR tier is also undeletable — it is re-downloaded at every startup and is the fallback selection after any deletion, so the UI hides its control and the route refuses it. WebLLM's lifecycle and sharing rules remain separate.
6. ADR-015 supersedes ADR-012 Decision 4 only for default mode; `off` remains explicit and no tier is silently substituted. Architecture pages and `fullplan.md` document current behavior.

## Evidence

- `npm test` — passed: 146 files, 1,687 tests.
- `npx tsc --noEmit`, `npm run build`, `npm run lint` — passed; lint emitted existing warnings, build emitted chunk-size warning.
- `npm run docs:check` — passed: undocumented count 874 (baseline 880), zero docstring-shape violations.
- `npm run docs:api` — generated successfully with zero warnings.
- `npm run lint` — passed with existing lint warnings; `npx tsc --noEmit` and `npm run build` — passed (build reports existing large-chunk warning).
- `npm run gate:translation` — passed after recording a fresh two-repeat browser benchmark. Receipt: `docs/dev-history/receipts/translation-gate/latest.json`; fingerprint `5856d5687589`. `auto-vi-zh` measured 11/36, matching baseline band maximum; all compared combos passed.
- Regression tests cover retry, HTTP errors, truncated data/no commit, corrupt-cache eviction, saved explicit bubble `off`, YOLO initialization fallback, and bubble engine lifecycle with cached-session mock.
- Online references reviewed: MDN Fetch API requires explicit `Response.ok` handling and notes body reading can fail after response headers; ONNX Runtime Web recommends persistent Cache API/OPFS/IndexedDB model storage. Links: [MDN Fetch API](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch), [ONNX Runtime large models](https://onnxruntime.ai/docs/tutorials/web/large-models.html).
- Popup visual verification not performed in a real browser.

## Decision

ONNX cache entries represent complete downloaded responses, not merely present URL keys. All four ONNX cache families use one download/integrity path. The default bubble engine is neural YOLO, but its failure degrades to `off` and later startup retries. User deletion stays limited to PaddleOCR and colorization; YOLO remains protected.
