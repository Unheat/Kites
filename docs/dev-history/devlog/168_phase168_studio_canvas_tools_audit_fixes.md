# Devlog 168: Studio canvas, brush and tools audit fixes

- **Date:** 2026-12-30
- **Feature/Task:** KITE-160 — whole-codebase audit 2026-12-31 findings KITE-153 #2 (High), #3–#6 (Medium).
- **Status:** Completed on a PR against `main` (`915b9a98`).

## Objective

A navigation gesture or cancelled pointer must not re-run AI or push stale undo; pattern paint must actually paint; finishing an inline text edit from any control must commit exactly one undo entry; sidebar Paste Style must mirror opacity to the authoritative layer tree; and locked text layers must resist canvas deletion and rasterization.

## Root causes

1. **Space-pan re-finalized the previous stroke.** `StudioCanvas.handlePointerDown` returned early while `isSpacePanning` before `beginStroke`, but `handlePointerUp` dispatched on `activeTool` unconditionally and called `BrushEngine.endStroke`. `endStroke` never reset `minX/minY/maxX/maxY`, so the previous stroke's bbox and dab mask were finalized again: inpaint/OCR re-ran on stale geometry, erase/paint pushed stale-snapshot undo entries. `handlePointerCancel` rolled back only transform gestures.
2. **Pattern paint was a no-op.** `BrushEngine.applyPaint` required `options.patternImage` and ignored `patternScale`; `StudioCanvas` never decoded `paintSettings.patternUrl` nor passed `patternImage`, and `PaintSettings.handlePatternUpload` replaced `patternUrl` without revoking the previous object URL.
3. **Inline edit undo depended on blur.** Only `handleFinishInlineEdit` (textarea blur/Escape/Ctrl+Enter) committed `inlineInitialTextRef`. Sidebar Deselect/Add, toolbar actions, pointer selection and delete cleared `editingTextId` directly, dropping the undo entry and leaving a stale baseline that corrupted the next edit's `before` snapshot.
4. **Sidebar Paste Style skipped the layer tree.** `TypographySettings.handlePasteStyle` wrote `TextObject.opacity` only; `renderLayers`, export and save read `LayerNode.opacity`, so pasted opacity was invisible and lost on reload.
5. **Canvas delete/rasterize ignored locks.** `handleDeleteSelectedText` and `handleRasterizeText` checked neither `TextObject.isLocked` nor the layer node's `locked`, unlike `LayersPanel.handleDelete` and `ImageLayerSettings`.

## Implementation

1. `src/studio/canvas/BrushEngine.ts`: `endStroke` resets stroke bounds after computing the bbox; new `cancelStroke()` clears drawing state, bounds and the dab mask; pattern mode reads `patternScale` and calls `CanvasPattern.setTransform(DOMMatrix)` to scale tiles around the image origin with the patch origin offset (`-x, -y`), keeping pattern phase anchored across drag frames.
2. `src/studio/canvas/StudioCanvas.tsx`: `strokeOwnerRef` records which brush tool began the pointerdown stroke; `handlePointerUp` and `handlePointerCancel` only finalize that owner. Pointer cancel restores the pre-stroke snapshot for erase/paint and clears the preview mask for inpaint/OCR. A `patternUrl` effect decodes the uploaded image into `patternImageRef`, and `buildPaintStrokeOptions` passes `patternImage` + `patternScale` from live settings to `beginStroke`/`extendStroke`/`applyPaint`.
3. `src/studio/canvas/StudioCanvas.tsx`: `commitInlineEdit` pushes one undo entry from the stored baseline; a `studioStore.subscribe` listener commits synchronously when `editingTextId` leaves the edited object, using the pre-transition text snapshot as `after` so sidebar/toolbar/layer-panel transitions that also mutate the scene keep undo ordering coherent. Toolbar Add/Delete/Duplicate/Rasterize and pointerdown call `handleFinishInlineEdit` first, and the deleted-object path clears `editingTextId`.
4. `src/studio/tools/TypographySettings.tsx`: `handlePasteStyle` reconciles the layer tree and calls `setLayerOpacity(textLayerId(id), opacity)` when the pasted style carries opacity, mirroring `StudioCanvas.handlePasteStyle`.
5. `src/studio/canvas/StudioCanvas.tsx`: `isTextObjectLocked` resolves lock from the runtime object or the layer node; delete and rasterize handlers return early for locked boxes, the floating toolbar disables delete/rasterize, and context-menu delete is disabled for locked targets (reusing the existing `studio.layers.unlockToDelete` / `unlockTitle` labels).
6. `src/studio/tools/PaintSettings.tsx`: `handlePatternUpload` revokes the previous `patternUrl` before replacing it.

## Evidence

- RED on base `915b9a98` (reproducer commits `445a5d4c`, `bae0042e`): targeted `npx vitest run src/studio/canvas/BrushEngine.test.ts src/studio/canvas/StudioCanvas.test.tsx src/studio/tools/TypographySettings.test.tsx src/studio/tools/PaintSettings.test.tsx` -> 21 new tests failed; pre-change Studio subset was 45 files / 814 tests passed.
- GREEN: targeted suite -> 4 files / 92 tests passed. Full suite `npm test` -> 193 files / 4480 tests passed (22 new tests).
- `npm run lint` -> 0 errors, 94 pre-existing warnings (3 pre-existing render-ref warnings in `StudioCanvas.tsx` pill placement, none on changed lines). `npm run docs:check` -> 798 undocumented (baseline 880, delta -82), 0 shape violations, legacy param-tag baseline unchanged. `npm run docs:api` -> exit 0. `npm run build` -> exit 0. Pre-push `npm run e2e` -> 3/3 passed.
- Unit tests cover the pixel output of scaled/anchored pattern painting, space-pan and pointercancel stroke ownership, inline-edit undo ordering across sidebar/toolbar/delete/selection paths, paste-style opacity mirroring, locked delete/rasterize controls, and pattern URL revocation. No browser screenshot was captured for these fixes; the manual Studio checklist is in the PR.

## Decision

Brush finalization is owned by the pointerdown gesture that started it, never inferred from the active tool at pointerup; cancelled strokes roll back instead of lingering. Inline edit undo is committed by a store transition on `editingTextId`, not by a single blur handler, so every control that ends editing produces one coherent undo entry. The layer tree stays authoritative for opacity and lock on every text-layer mutation path, including canvas shortcuts, context menus and the floating toolbar.
