# Devlog 148: Pin PaddleOCR model URLs and add Hugging Face mirror fallback

- **Date:** 2026-12-29
- **Feature/Task:** KITE-111 on base `4773f5b1` (merged `origin/main` `2f1db129` before recording the gate receipt; PR against `main`).
- **Status:** Completed on a PR against `main`.

## Objective

Make every OCR model and dictionary download immutable and resilient: pin all registry URLs to a
fixed upstream commit, fall back to the byte-identical Hugging Face mirror when GitHub fails, and
make the architecture table and tier size estimates match the registry.

## Root causes

1. **Moving `main` URLs.** `src/offscreen/engines/ocr/ocrRegistry.ts` built all 30 asset URLs from
   `PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models/main`. `OcrCacheManager` keys the Cache API store
   (`kites-ocr-models-v1`) by exact URL, so an upstream `main` change silently gives new users
   different bytes while cached users keep the old bytes.
2. **Single-host download.** `OnnxModelCache.downloadOnnxAsset` fetched only the primary URL (three
   attempts, 4xx non-retryable). GitHub LFS bandwidth is a monthly budget that can cut off every
   version at once; the byte-identical Hugging Face mirror (`snowfluke/ppu-paddle-ocr-models`) was
   never tried.
3. **Stale docs table.** `docs/architecture/models-and-runtimes.md` listed 6 rows (one nonexistent
   `v3-multilingual`), omitted 5 registry tiers (`v5-mobile`, `v4-mobile`, `v4-server`, `v3-mobile`,
   `v3-japanese-mobile`), and showed the wrong detection file for the two v3 tiers (the registry
   uses `PP-OCRv5_mobile_det_infer.onnx`).
4. **Wrong size estimates.** `src/shared/ocrTiers.ts` advertised `~2–20 MB` per tier; actual
   detection + recognition + dictionary downloads are 6.3–204 MB.

## Implementation

1. **Pinned registry and mirror mapping** — `ocrRegistry.ts` exports `OCR_MODEL_COMMIT`
   (`60c7c79a407c434c4dee94221703fd3278471f57`, GitHub HEAD 2026-12-08, includes the v6 files and
   dictionary fixes) and `OCR_MODEL_MIRROR_COMMIT` (`b703cc4d45acb2fd6efa0f1de1abc2c6d2938730`, HF
   `main` snapshot 2026-12-08). Both GitHub base URLs interpolate `OCR_MODEL_COMMIT`; the mirror
   base interpolates `OCR_MODEL_MIRROR_COMMIT`. `getOcrMirrorUrl(url)` maps either pinned GitHub
   base to the pinned HF mirror path and returns `null` for anything else.
2. **Fallback-aware downloader** — `OnnxModelCache.downloadOnnxAsset(cacheName, url,
   progressCallback, fallbackUrls = [])` tries `[url, ...fallbackUrls]` in order. Each candidate
   keeps the existing 3-attempt / 4xx-non-retryable policy; the complete body is always committed
   under the primary `url` key, so cache lookups and deletions stay keyed by the registry URL. A
   `Math.max` progress wrapper keeps progress monotonic when a partial primary stream falls back to
   the mirror.
3. **OCR cache manager** — `OcrCacheManager` bumps `CACHE_NAME` to `kites-ocr-models-v2` (the URL
   keys changed from `main` to the pinned commit). `getModelBuffer` and
   `downloadUrlWithStreamProgress` pass `[getOcrMirrorUrl(url)]` when mapped; the no-cache
   `getModelBuffer` path tries the primary then the mirror. `isUrlCached`, `isModelCached`, and
   `deleteModel` remain keyed by the primary URL.
4. **Size estimates** — `ocrTiers.ts` now shows actual download sizes: v6-small `~31 MB`, v6-medium
   `~139 MB`, v6-tiny `~6.3 MB`, v5-mobile `~21 MB`, v5-server `~172 MB`, v5-en-mobile `~13 MB`,
   v4-mobile `~16 MB`, v4-server `~204 MB`, v3-mobile `~15 MB`, v3-japanese-mobile `~15 MB`.
5. **Docs** — `docs/architecture/models-and-runtimes.md` lists all 10 registry tiers in registry
   order with exact detection/recognition paths, a dictionary note, the pinned-URL/mirror paragraph,
   `kites-ocr-models-v2`, and the fallback in the download-integrity section. `docs/fullplan.md`
   updates the cache store name and adds Phase 148.
6. **URL validator** — `scripts/validate-model-urls.mjs` reads `OCR_MODEL_COMMIT` from the registry
   file to build the pinned GitHub bases and ignores template-placeholder URLs in the generic
   extraction. Mirror URLs are not added to the CI validator because HF rate-limits shared CI IPs
   with HTTP 429; the primary path is what CI must prove reachable.
7. **Tests** — `ocrRegistry.test.ts` pins all 30 URLs to the literal commit and mirror snapshot;
   `OnnxModelCache.test.ts` covers primary failure → mirror, retry-before-fallback, all-candidates
   failure, no fallback on success, and monotonic progress across a partial primary;
   `OcrCacheManager.test.ts` covers mirror fallback on `getModelBuffer`, no-cache fetch, and
   `downloadModelWithProgress` (cache stays keyed by primary URL). `StudioEngineSelector.test.tsx`
   updates its rendered size assertion to `~139 MB` after merging main's ordering test.

## Evidence

- URL verification (2026-12-29, HEAD requests): all 30 registry URLs (24 unique assets: 17 ONNX +
  7 dictionaries) return HTTP 200 on `gh-main`, `gh-pin` (`60c7c79a...`), `hf-main`, and `hf-pin`
  (`b703cc4d...`); ONNX sizes match across all four; all 17 ONNX SHA-256 etags match between pinned
  GitHub and pinned HF; all 7 dictionaries are byte-identical SHA-256 across all four (GitHub raw
  HEAD `content-length` is gzip-compressed; decoded sizes match). HF CORS echoes the extension
  `Origin` on 302/307 and CDN 200 (`access-control-allow-origin: *`).
- RED `12821dd7`: `npx vitest run src/offscreen/engines/ocr/ocrRegistry.test.ts
  src/offscreen/services/OnnxModelCache.test.ts src/offscreen/services/OcrCacheManager.test.ts` →
  3 files failed, 10 tests failed / 32 passed.
- GREEN targeted: same command → 3 files, 42 tests passed.
- `npm test` (Node v22.23.5): 186 files, 4363 tests passed.
- `npm run lint`: 0 errors, 93 warnings (baseline; 0 warnings in changed files).
- `npm run docs:check`: undocumented 794 (baseline 880, delta -86); shape violations 0; legacy
  param-tag-missing 118 on 117 symbols (new 0, removed 5).
- `npm run docs:api`: exit 0; HTML generated at `docs/api`.
- `npm run build`: exit 0.
- `npm run e2e` (core browser suite): 3/3 passed (smoke-load 3.0s, gg-translate 16.9s,
  settings-matrix 37.3s); the real browser OCR path initialized `v6-small`, extracted 30 text
  polygons and translated 16 text blocks with no download errors.
- `npm run docs:test`: 5 passed; `npm run release:test`: 14 passed.
- `node scripts/validate-model-urls.mjs`: 29 checked, 29 passed, 0 failed (24 unique OCR URLs).
- Translation gate: `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2` (11 combos, 2
  repeats, 376.6s) then `node scripts/translation-gate.mjs --record --from
  /tmp/kites-matrix-gate.json --repeats 2 --label gate` recorded
  `docs/dev-history/receipts/translation-gate/latest.json` (fingerprint `ae1f08e4eda1` over 36
  pipeline files, `dirty: false`); `npm run gate:translation` passed: auto-en-zh 1/36 vs 0-0 band
  (delta +1, 2.8%, equal), every other compared combo equal or improved, short-en-zh (0/16) and
  short-vi-zh (6/16) skipped below 36 slots.

## Decision

Both the primary GitHub URLs and the Hugging Face mirror are pinned to immutable commits so the
fallback serves the same bytes as the primary. The mirror fallback is an optional URL list on
`OnnxModelCache.downloadOnnxAsset`; the cache entry is always keyed by the primary registry URL, so
other model families are unaffected and OCR cache lookups/deletions need no mirror awareness. The
OCR cache name is bumped to `kites-ocr-models-v2` because the URL keys changed; legacy v1 entries
are abandoned rather than swept.

## Roadblocks

- The brief named the mirror as `resolve/main`; the mirror base is pinned to the HF snapshot commit
  `b703cc4d45acb2fd6efa0f1de1abc2c6d2938730` instead, because `main` is also a moving ref and the
  snapshot was verified byte-identical to the pinned GitHub commit for all 30 assets.
- The mirror URLs are not added to `scripts/validate-model-urls.mjs`: HF rate-limits shared CI IPs
  with HTTP 429, and the primary pinned URL is the required download path.
- `origin/main` advanced during the lane (PRs #151, #160, #161, #162) with pipeline-file changes;
  the branch merged `origin/main` and re-recorded the translation-gate receipt on the merged tree.
