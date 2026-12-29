# Devlog 150: Studio text layer refId survives save/reload

- **Date:** 2026-12-29
- **Feature/Task:** KITE-117 (KITE-114 audit finding 1); branched from `bbba17263`, rebased onto `a8cab618` after #164 merged; PR against `main`.
- **Status:** Completed on `fix/kite-117-studio-text-layer-refid`.

## Objective

Keep Studio text layer customizations — custom name, order, visibility, lock and opacity — across
save and reload, including pages retranslated in Studio, instead of dropping the persisted layer
nodes and appending fresh defaults at the top.

## Root causes

1. **Row ids replaced on save.** `savePageRecords` (`src/studio/layers/persistence.ts`) deleted every
   `textBlocks` row for the image and `bulkAdd`ed fresh rows without ids, so Dexie assigned new
   auto-increment ids on every save.
2. **Layer refs derived from row ids.** `restoreTextObject` (`src/studio/state/persistedTextObjects.ts`)
   and `textBlockObjectId` (`src/studio/layers/migrate.ts`) derived the text object id from
   `String(block.id)`. The persisted layer tree kept the old `refId`s, so after reload
   `reconcileLayerTree` (`src/studio/layers/scene.ts`) dropped the stale text nodes and appended
   fresh default nodes at the top — losing names, order, visibility, lock and opacity and moving
   text above stickers.
3. **Retranslate ids never matched.** The Studio retranslate path (`src/studio/Studio.tsx`) repeated
   the delete + `bulkAdd` with `ocr-${timestamp}-${index}` ids from `StudioOcr`, which could never
   equal the numeric row ids assigned on reload.

## Implementation

1. **Stable text object id** — `TextBlock` (`src/db.ts`) gains optional `textObjectId?: string`
   (additive, non-indexed field; no Dexie schema bump). `textObjectToTextBlock`
   (`src/studio/layers/persistence.ts`) writes `textObjectId: obj.id`; both `savePageRecords` and the
   retranslate path use this mapper, so both persist the stable id without remapping.
2. **Shared derivation** — `textBlockObjectId` (`src/studio/layers/migrate.ts`) prefers
   `block.textObjectId` and falls back to `String(block.id || tb-x-y)` for legacy/pipeline rows.
   `restoreTextObject` now calls `textBlockObjectId(block)` instead of duplicating the formula, so
   reload, migration and PSD export agree on the id.
3. **Tests** — `src/studio/layers/persistence.test.ts` adds save→reload (`restoreTextObject`)→
   `reconcileLayerTree` tests for numeric pipeline ids, non-numeric Studio ids (`bubble-...`,
   `ocr-...`) and the retranslate persistence path, asserting custom name, opacity, visibility, lock
   and order survive; the mapper test asserts `textObjectId`. `persistedTextObjects.test.ts` covers
   `textObjectId` preference and legacy fallback; `migrate.test.ts` covers `textBlockObjectId`
   preference.
4. **Docs** — `docs/architecture/frontend.md` documents `TextBlock.textObjectId` and the fallback;
   `docs/fullplan.md` adds Phase 150; this devlog.

## Evidence

- RED `1b61c5bf` (rebased from `a6315ffe`): `npx vitest run src/studio/layers/persistence.test.ts
  src/studio/state/persistedTextObjects.test.ts src/studio/layers/migrate.test.ts` → 3 files failed,
  6 tests failed / 34 passed (reloaded ids became `'4'`, `'5'`, `'6'`, `'7'`, `'9'` instead of the
  tree `refId`s; `textObjectId` missing from the mapper and ignored by restore/migrate).
- GREEN targeted: same command → 3 files, 40 tests passed.
- `npm test` (Node v22.23.5, merged/rebased tree with ai 7.1.22): 186 files, 4370 tests passed.
- `npm run lint`: 0 errors, 93 warnings (baseline; 0 warnings in changed files).
- `npx tsc -b`: exit 0.
- `npm run docs:check`: undocumented 794 (baseline 880, delta -86); shape violations 0; legacy
  param-tag-missing 118 on 117 symbols (baseline 122, new 0, removed 5).
- `npm run docs:api`: exit 0; HTML generated at `docs/api`.
- `npm run build`: exit 0.
- `npm run e2e` (core browser suite): 3/3 passed (smoke-load 1.8s, gg-translate 13.6s,
  settings-matrix 36.5s).
- CI on PR #167 at `093d4091`: all checks passed.

## Decision

The layer tree references text objects by a stable `TextObject.id` persisted in
`TextBlock.textObjectId`, not by the Dexie auto-increment row id. `textBlockObjectId` is the single
derivation used by `restoreTextObject`, migration and PSD export, with the legacy row-id fallback
kept for rows written before this change. Any future path that persists Studio text objects must go
through `textObjectToTextBlock` (or set `textObjectId`) so layer references stay valid.

## Roadblocks

- The audit's first option — preserving numeric row ids with `bulkPut` and remapping non-numeric ids
  in the layer tree — was rejected: it needs id-collision checks across images, remaps `ocr-...` /
  `bubble-...` ids in the tree (and in memory on the next save), and still leaves the retranslate
  path with a separate remap. The additive `textObjectId` field fixes both paths through the shared
  mapper with no tree rewriting.
