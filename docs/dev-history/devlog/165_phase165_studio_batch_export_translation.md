# Devlog 165: Composite translated pages in Studio ZIP/CBZ batch export

- **Date:** 2026-12-30
- **Feature/Task:** KITE-149 / GitHub #195 — exported Studio projects had empty dialogue boxes.
- **Status:** Completed on a PR against `main` (`f59d22cc`).

## Objective

Project ZIP and CBZ exports from Studio must contain each page as Studio's translated view shows it, not the clean plate with the dialogue erased.

## Root causes

1. `exportProjectBundle` in `src/studio/export/batchExport.ts` handled `images` and `cbz` by writing `imageRecord.translatedImageBlob || imageRecord.rawImageBlob` directly into the archive. Per ADR-005 and `src/db.ts`, `translatedImageBlob` is the clean inpainted plate with the source text removed; Studio draws translated text live from `textBlocks` and the page layer tree, and only single-page export (`Studio.tsx:handleExportImage`) and thumbnails (`thumbnailRenderer.ts:getTranslatedPageThumbnailUrl`) ran the shared renderer.
2. `bakedImageBlob` is populated by the pipeline (`PipelinePersistence.ts`), which explains why the reporter's console workaround produced translated pages, but Studio's `savePageRecords` updates only `translatedImageBlob`, so a pipeline-time bake goes stale after any Studio edit. It is not a safe export source.
3. The PSD branch was already correct: it loads `textBlocks` and the layer tree and passes both to `exportPageToPsdBlob`, which writes editable text layers. It was left unchanged.

## Implementation

1. `src/studio/canvas/thumbnailRenderer.ts`: exported the existing `canUseBaseBlobFastPath` and `loadImageFromBlob` helpers (no logic change) so archive export and thumbnails share the same "base blob already matches the plan" predicate and blob decoder.
2. `src/studio/export/batchExport.ts`: for `images` and `cbz`, load `textBlocks` and `tree = loadOrMigratePageLayerTree(imageRecord, textBlocks)`. When `canUseBaseBlobFastPath(tree, textBlocks.length > 0)` is true, write the base blob directly; otherwise hydrate sticker layers with `withHydratedImageLayers`, restore text objects with `restoreTextObject(block, job.targetLang)`, decode raw and clean rasters, stage the clean plate on a full-resolution canvas, and call `renderFullCompositeCanvas(..., 'translated', imageLayers, textObjects, tree)` before encoding with `canvas.toBlob`.
3. Extension rule kept: `.jpg` only when the base blob MIME includes `jpeg`, encoded as `image/jpeg` at quality 0.95; otherwise `.png` encoded as `image/png`. Pages are processed sequentially and released each iteration; object URLs are revoked by the existing decode helpers.
4. Per-page compositing or encoding failures log `console.warn` with the page number and fall back to `translatedImageBlob || rawImageBlob`; one bad page does not abort the archive. Progress callbacks, `ComicInfo.xml`, archive ordering and the PSD branch are unchanged.
5. Note: `batchExport.ts` has no 256 MiB limit to preserve; the 256 MiB `CHAPTER_ZIP_BYTE_LIMIT` belongs to the content-script reader ZIP (`src/content/chapterZip.ts`) and was not touched.

## Evidence

- RED on base `f59d22cc` with reproducer commit `1eda9288`: `npx vitest run src/studio/export/batchExport.test.ts` -> 11 tests, 8 failed / 3 passed. The failures were the composite, layer-tree, sticker, fallback and PNG/JPEG extension cases (`toBlobCalls=[]`, zero `console.warn`); the PNG/JPEG fast-path guards and the PSD-unchanged guard passed.
- GREEN after the fix: `npx vitest run src/studio/export/batchExport.test.ts` -> 11/11 passed.
- Full suite: `npm test` -> 192 files / 4454 tests passed. `npm run lint` -> 0 errors (94 pre-existing warnings, none in the touched files; targeted `oxlint` on the three touched files -> 0 warnings / 0 errors). `npm run docs:check` -> exit 0 (798 undocumented, 0 shape violations); `npm run docs:api` -> exit 0; `npm run build` -> exit 0. Pre-push browser checks: `npm run e2e:check` -> 10 registered tests follow the convention; `npm run e2e` -> 3/3 passed (`smoke-load`, `gg-translate`, `settings-matrix`).
- Unit tests prove the archive entry receives the composited canvas blob, the shared renderer draws the clean plate, raw background, hydrated sticker and translated text through the persisted tree, and fallback/extension/PSD behavior; no pixel-level browser screenshot was captured for this fix.

## Decision

Batch archive export must render from the current persisted layer tree and text blocks through the shared Studio renderer, never from the clean plate or the pipeline-time baked blob. Reuse the thumbnail fast-path predicate so pages whose plan reduces to the base blob stay cheap, and treat per-page render failure as a warned fallback rather than an archive-wide abort.
