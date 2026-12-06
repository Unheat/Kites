# Devlog 125: "Off" for a disabled tier, and catalog-driven bubble labels

**Date:** 2026-12-06

## Objective

One word for "this feature is not applied": the popup and Studio now say **Off** for the disabled
colorization, bubble-detection and inpainting tiers, and no catalog name carries a "(Default)"
marker. Persisted ids (`none`, `off`, `v6-small`) are unchanged, so no storage migration is needed.

## Root causes

- Three catalogs named the same state three ways: `Disabled` (color), `Disabled` (bubble) and
  `None (Bypass)` (inpaint). `PageInfoSettings` added two more copies as hardcoded strings.
- The bubble trigger in `EngineSelectionPanel` did not read `BUBBLE_MODE_OPTIONS`; it rendered a
  hardcoded ternary (`'Disabled'`, `'Heuristic'`, `'YOLO (AI)'`). Renaming the catalog changed the
  list but left the closed trigger stale.
- Defaults were prose: the OCR catalog name, the retention `<option>`, and an inpaint tooltip each
  spelled "(Default)" independently of their `DEFAULT_*` constants, so moving a default would make
  the copy lie.

## Implementation

1. `COLOR_TIER_CATALOG.none.name`, `INPAINT_TIER_CATALOG.none.name` and
   `BUBBLE_MODE_OPTIONS.off.name` are `Off`; the last hardcoded color fallback in the popup is `Off`.
2. The bubble trigger calls `bubbleModeLabel(activeBubbleMode)`, which resolves the label from
   `BUBBLE_MODE_OPTIONS`; an unavailable neural tier still falls back to the Off label.
3. `PaddleOCR v6 Small` drops `(Default)` in both `ocrTiers.ts` and `ocrRegistry.ts`; the catalog
   already carries the `Recommended` tag. `1 week (Default)` becomes `1 week`; the inpaint tooltip
   drops its marker.
4. `PageInfoSettings` resolves the same wording for its color and inpaint rows
   (`Off (Original B&W)`, `Off (No Inpaint)`).

## Evidence

- New `src/shared/displayTerminology.test.ts` fails before the change (7 failures across four
  files, including the bubble trigger and the retention label) and passes after.
- Focused run: 4 files / 20 tests pass. Full suite: 147 files pass, exit 0.
- `npx tsc -b` exit 0; `npm run lint` 0 errors (54 pre-existing warnings); `npm run build` exit 0;
  `npm run docs:check` 880 / delta +0.
