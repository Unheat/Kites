# Devlog 137: Studio layers Phase 1 — persisted per-page layer tree, Layers panel, shared renderer

- **Date:** 2026-12-27
- **Feature/Task:** KITE-77 Phase 1 (Studio PSD-like layering foundation).
- **Status:** Completed on `workflow/20261228-studio-layers-phase1/studio-layers-phase1`.

## Objective

Give every Studio page a persisted layer tree (original scan → clean plate → stickers → text), a minimal Layers panel, and one shared renderer so canvas, composite export, thumbnails and PSD export agree — fixing stickers lost on reload, stickers shared across pages, and hidden/locked/opacity/blend fields missing from PSD export.

## Root causes

1. **Stickers were ephemeral and global.** `imageLayers` lived only in `studioStore`; `App.handleSaveToDb` (`src/App.tsx`) wrote only `translatedImageBlob` + `textBlocks`, and `Studio` reset only `textObjects` on page change. Stickers vanished on reload and leaked across pages.
2. **No layer model.** `isVisible`/`isLocked` existed on `TextObject`/`ImageLayer` with no UI; z-order was hardcoded (`StudioCanvas.redrawOverlay`, `compositeExport.renderFullCompositeCanvas`); `psdExport.buildPsdDocument` skipped hidden layers and wrote no lock/blend fields.
3. **Three render paths drifted.** `StudioCanvas`, `compositeExport`, `thumbnailRenderer` (text only, no stickers) and `psdExport` each re-implemented layer iteration and visibility rules.

## Implementation

1. **Layer model and catalogs** — `src/studio/layers/types.ts` (`LayerNode`, `PageLayerTree`, `PersistedImageLayer`, `LayerSceneRefs`), `catalog.ts` (`LAYER_KINDS`: background/raster/image/text; `LAYER_BLEND_MODES`: Canvas 2D composite + ag-psd blend mapping; types derived from the catalogs), `tree.ts` (pure create/normalize/add/remove/move/reorder/visibility/lock/opacity/blend/rename helpers, topmost-first list), `scene.ts` (`reconcileLayerTree`, `applyLayerTreeToScene`, `resolveSelectedLayerId`). The tree is authoritative for order, visibility, lock, opacity, blend and name; `TextObject`/`ImageLayer` stay authoritative for content/geometry; `textBlocks` remains the canonical text record and text layers reference text objects by id.
2. **Migration** — `src/studio/layers/migrate.ts` turns an existing page into `background` (Original Scan, locked) → `raster` (Cleaned Background) → image layers (stickers) → text layers from `TextBlock`s, using the same text-object id derivation as `restoreTextObject`.
3. **Dexie persistence** — `src/db.ts` adds schema v7 `pageLayers` (`imageId` key, `{ tree, updatedAt }`) and cascades deletes in `deleteJobRows`/`deleteJobs`/`cleanupOldJobs`. `src/studio/layers/persistence.ts` owns load/migrate/save, `imageLayersFromTree` (builds runtime stickers synchronously from persisted nodes), `decodeImageLayerBitmaps` (decodes bitmaps asynchronously), `hydrateImageLayersFromTree`, `textObjectToTextBlock`, and `savePageRecords` (clean plate + text blocks + tree in one transaction). `App.loadJobDetails` loads/migrates the tree per page; `handleSaveToDb` delegates to `savePageRecords`; `Studio` resets the tree and builds runtime stickers synchronously on page switch, then patches decoded bitmaps into the live layers so persisted stickers survive reload and edits made during decoding are not overwritten.
4. **Shared renderer** — `src/studio/layers/renderLayers.ts` exports `resolveLayerRenderPlan` (reconciles the tree with the live scene; resolves `original`/`inpainted`/`translated` view modes and `overlayOnly` for StudioCanvas) and `renderLayers` (paints visible layers in tree order with per-layer opacity/blend). `StudioCanvas` overlay, `compositeExport`, `thumbnailRenderer` (now includes stickers; the base-blob fast path requires a single visible raster at opacity 1 with normal blending, no visible overlays and no visible background above it) and `psdExport` (same plan; hidden layers preserved with `hidden: true`, locked layers `protected.all`, opacity/blend written) all consume it.
5. **Layers panel** — `src/studio/layers/LayersPanel.tsx` renders the topmost-first list with select, show/hide, lock, opacity, drag reorder, rename and delete; `Studio` syncs `selectedTextId`/`selectedImageLayerId` with `selectedLayerId`. `ImageLayerSettings` stores sticker `blob`/`name`, updates the tree on opacity/flip/delete, and disables sticker edits while the layer is locked.
6. **Tests** — `src/studio/layers/tree.test.ts` (ops, normalize, reconcile, apply, selection), `migrate.test.ts`, `persistence.test.ts` (Dexie round-trip, page-switch isolation, cascade delete, decode failure, sync/async hydration split), `renderLayers.test.ts` (canvas/composite/PSD order parity, view modes, overlay plan), `LayersPanel.test.tsx`, `Studio.layers.test.tsx` (selection sync, persisted sticker hydration on load, page reset, save tree), plus extended `psdExport.test.ts` (hidden/locked/opacity/blend fields), `compositeExport.test.ts` (tree visibility/order), `thumbnailRenderer.test.ts` (persisted sticker + text compositing; fast-path fallback for raster opacity/blend/background order) and `ImageLayerSettings.test.tsx` (locked sticker controls).
7. **Docs** — `docs/architecture/frontend.md` (Studio layers), `docs/development/known-limitations.md` (Phase 1 limits), this devlog.

## Evidence

**Before/after (2026-12-27, base 994deeba, lane branch `workflow/20261228-studio-layers-phase1/studio-layers-phase1`):**

| Check | Before | After |
| --- | --- | --- |
| `npx vitest run src/studio/layers/ src/studio/Studio.layers.test.tsx src/studio/export/psdExport.test.ts src/studio/canvas/compositeExport.test.ts src/studio/canvas/thumbnailRenderer.test.ts src/studio/tools/ImageLayerSettings.test.tsx` | RED at 69e4d3b6: 9 files failed (missing `./tree`, `./migrate`, `./persistence`, `./renderLayers`, `./LayersPanel`; PSD wrote `Layer 1`; composite ignored the tree) | 10 files, 61 tests passed |
| `npm test` | — | 173 files, 2137 tests passed |
| `npm run lint` | — | 0 errors, 82 warnings (none in `src/studio/layers/`) |
| `npm run build` | — | exit 0 |
| `npm run docs:check` | — | exit 0; undocumented symbols 852 (baseline 880, delta -28); docstring shape violations 0; legacy param-tag-missing 122 occurrences on 121 symbols (baseline 122, new 0, removed 1) |
| `npm run e2e` | — | 3/3 core passed (smoke-load 4.0s, gg-translate 15.1s, settings-matrix 32.9s) |
| `npx tsc -b` | — | exit 0 |

**Decision:** the page layer tree is the single source of truth for layer order, visibility, lock, opacity, blend mode and name; `textBlocks` stays canonical for text content and the tree references text objects by id. One `resolveLayerRenderPlan` + `renderLayers` pair drives canvas, composite, thumbnail and PSD paths, and PSD export now preserves hidden layers with `hidden: true`, locked layers with `protected.all`, and layer opacity/blend modes. Sticker bytes live on image nodes in `pageLayers` (no content-hash dedup yet).

**Roadblocks:** none. Post-review fix: the first Studio load path reconciled the tree against an empty `imageLayers` before hydration, dropping persisted sticker nodes; Studio now builds runtime sticker layers synchronously from the tree and decodes bitmaps asynchronously, with a regression test that fails on the old path. One full-suite run hit a 20ms timing flake in `ProjectDetailsPane.test.tsx` (`Saved` text); the file passes alone and the full suite passed on rerun. Test-environment note: fake-indexeddb clones values with Node's `structuredClone`, which turns jsdom's `Blob` into `{}`; persistence tests use Node's `Blob` and `isBlobLike` accepts cross-realm Blobs (also valid for iframe/worker Blobs in browsers).
