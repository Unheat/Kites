# Devlog 172: Hydrate local fallback engines and unnest OCR/color delete confirmation

- **Date:** 2026-12-30
- **Feature/Task:** KITE-156 #1 and #3 (whole-codebase audit, popup settings slice).
- **Status:** Completed on a PR against `main` (`915b9a98`).

## Objective

The waterfall fallback panel must offer downloaded local WebLLM models, keep a stored local fallback visible with its model name even when it is unavailable, and not silently ignore Add Fallback when no unused engine exists. OCR and color delete confirmations must cancel or delete without selecting the tier or closing the menu.

## Root causes

1. `FallbackConfigPanel` (`src/popup/components/FallbackConfigPanel.tsx`) called only `ModelRegistry.getAvailableEngines()`, whose WebLLM entries hardcode `isDownloaded: false` (`src/popup/services/ModelRegistry.ts`). The panel never queried `GET_MODEL_STATUSES` or `GET_ACTIVE_DOWNLOADS`, so its `engine.type !== 'local' || engine.isDownloaded` filter dropped every local model; `getRowEngines` sourced only from `availableEngines`, so a stored local fallback id rendered a zero-option `<select>` with empty value; `handleAddFallback` found no unused engine and returned without calling `updateState`.
2. `EngineSelectionPanel` rendered the color (`src/popup/components/EngineSelectionPanel.tsx`) and OCR delete confirmations inside each row's `div role="button"` with no `stopPropagation` on Cancel/Delete. Clicks bubbled to the row handler, which called `updateState({ activeColorId | activeOcrId: engine.id })`, closed the menu, and refocused the trigger. Translation rows already rendered their confirmation as a sibling below the row.

## Implementation

1. `src/popup/components/FallbackConfigPanel.tsx`: after loading the registry, send `GET_MODEL_STATUSES` with the WebGPU model ids and `GET_ACTIVE_DOWNLOADS`; mark an engine downloaded when the status is true or its active download entry has `status === 'ready'` or `progress >= 1`, guarded by a cancelled flag for unmount. `getRowEngines` prepends the stored engine from `allEngines` (or an id-labelled placeholder) when `availableEngines` no longer contains the current id. The Add Fallback button is disabled when every available engine is already the primary or a fallback stage.
2. `src/popup/components/EngineSelectionPanel.tsx`: wrapped each color and OCR option in a `flex flex-col` container, kept the row `div role="button"` as the first child, and moved the confirmation block below it as a sibling. No `stopPropagation` is needed because the confirmation is no longer a descendant of the row handler.
3. `src/popup/services/ModelRegistry.ts` was left unchanged; hydration stays in the panel and the registry remains the static catalog source.

## Evidence

- RED at `8c8665f2` on base `915b9a98`: `npx vitest run src/popup/components/FallbackConfigPanel.test.tsx src/popup/components/EngineSelectionPanel.test.tsx` -> 11 failed / 28 passed (39). Four fallback tests failed (0 status queries, empty select value, enabled Add button); four OCR/color tests failed (`updateState` called with the tier, menu closed, confirmation inside `[role="button"]`); three selector-depth tests failed until the wrapper landed.
- GREEN at `1efb2ed0`: the same command -> 39/39 passed. `SettingsView.test.tsx` also passed (27 tests; combined targeted run 66/66).
- Full suite under Node 22.23.5: `npm test` -> 193 files / 4466 tests (4464 passed, 2 load-related timing failures in `Studio.persistence.test.tsx` and `BatchScanPanel.test.tsx`; both passed 32/32 when rerun in isolation).
- `npm run lint` -> 0 errors (94 pre-existing warnings, none in touched files). `npm run docs:check` -> exit 0 (798 undocumented, 0 shape violations). `npm run docs:api` -> exit 0, no generated diff. `npm run build` -> exit 0.
- Pre-push checks: `npm run e2e:check` -> 10 registered tests follow the convention; `npm run e2e` -> 3/3 passed (`smoke-load`, `gg-translate`, `settings-matrix`).
- Unit tests prove the hydration, stored-row label, Add Fallback disabled state, and Cancel/Delete non-bubbling DOM structure; no browser screenshot of the settings panel was captured.

## Decision

Popup model lists that show local WebLLM engines must hydrate `isDownloaded` from background status routes before filtering, and must keep a stored selection visible even when unavailable so a row can never render blank. Inline destructive confirmations must be rendered as a sibling of the row's clickable element, not as a descendant, so confirmation buttons cannot trigger the row's select-and-close handler.
