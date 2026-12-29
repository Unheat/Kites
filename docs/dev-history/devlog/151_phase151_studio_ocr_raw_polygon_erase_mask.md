# Devlog 151: Studio OCR erase mask uses OcrManager raw polygons as-is

- **Date:** 2026-12-29
- **Feature/Task:** KITE-119 (KITE-116 audit finding 2) on base `a8cab618` (PR against `main`).
- **Status:** Completed on a PR against `main`.

## Objective

Keep dialogue in the Studio OCR erase mask when a preserved artwork region precedes it, so the
original text is erased under the translated text instead of surviving underneath it.

## Root causes

1. **Misaligned index spaces.** `OcrManager.mergeTextBlocks` (`src/offscreen/services/OcrManager.ts`)
   builds `rawPolygons` from raw line quads of non-preserved groups only: preserved artwork groups
   are skipped before the array is returned. `rawPolygons` therefore holds one polygon per surviving
   raw line, not one per merged region in `result.texts`.
2. **Wrong filter in Studio.** `runStudioOcr` (`src/offscreen/services/StudioOcr.ts`) filtered
   `rawPolygons` by `artworkIndices`, which are merged-region indices. With merged regions
   `[preserved SFX (index 0), dialogue (index 1)]`, `rawPolygons` contains only the dialogue line;
   `artworkIndices = {0}` dropped it, `maskPolygons` became `[]`, and `InpaintManager.eraseText`
   returned the image unchanged. With artwork at index 1, the filter dropped the wrong raw line.
3. **Test mock hid the bug.** `StudioOcr.test.ts` mocked `rawPolygons: [speechPolygon, sfxPolygon]`
   with `artwork: [{ index: 1, kind: 'sound-effect' }]`, including the preserved SFX polygon that
   real `OcrManager` excludes, and placed artwork last so the index collision never surfaced.

## Implementation

1. **Studio mask selection** — `StudioOcr.ts` now uses `result.rawPolygons` as-is when
   `useRawPolygons` is set (all regions retained and raw polygons present). The `artworkIndices`
   filter applies only to the merged-region polygon fallback, where indices align.
2. **Faithful mocks** — `StudioOcr.test.ts` popup-policy mock returns `[speechPolygon]` under
   `preserve` and `[speechPolygon, sfxPolygon]` under `translate-plainly`; the preserved-fragment
   mock returns `rawPolygons: []`; the translation-only mock excludes the artwork polygon.
3. **Regression test** — `keeps dialogue in the erase mask when preserved artwork precedes it`
   mocks `texts: ['ドン', 'こんにちは']`, `artwork: [{ index: 0, kind: 'sound-effect' }]`,
   `rawPolygons: [speechPolygon]` and asserts `eraseText` receives `[speechPolygon]`, the SFX stays
   untranslated artwork, and the dialogue is translated.
4. **Docs** — this devlog and a Phase 151 entry in `docs/fullplan.md`. No architecture doc change:
   `docs/architecture/page-text-pipeline.md` already states the preserved-artwork contract
   ("preserved ⇒ no mask, no draw"); the fix makes Studio match it.

## Evidence

- RED (test commit `110e261a`, untouched source): `npx vitest run src/offscreen/services/StudioOcr.test.ts`
  → exit 1, 1 failed / 54 passed; `eraseText` received `[]` instead of `[speechPolygon]`.
- GREEN (fix commit): same command → exit 0, 55 passed.
- P2P (Node 22.23.5): `npm test` → 186 files, 4364 tests passed; `npm run lint` → 0 errors
  (93 pre-existing warnings); `npx tsc -b` → exit 0; `npm run docs:check` → exit 0 (794
  undocumented symbols vs 880 baseline, 0 docstring shape violations); `npm run docs:api` → exit 0,
  zero warnings.
- Unit tests prove the mask contract; no browser/Studio visual run was performed for this
  offscreen-only change.

## Decision

`OcrManager.rawPolygons` is the erase-mask source of truth and is already artwork-filtered; callers
must not re-filter it with merged-region indices. Merged-region `artworkIndices` apply only when
falling back to region polygons.
