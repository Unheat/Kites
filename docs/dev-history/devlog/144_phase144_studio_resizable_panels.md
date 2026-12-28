# Devlog 144: Studio resizable and collapsible side panels

- **Date:** 2026-12-28
- **Feature/Task:** KITE-99 on base `7bbdc326` (draft PR against `main`).
- **Status:** Completed on a draft PR against `main`.

## Objective

Make the Studio's left tools panel and right Layers panel resizable by dragging their
canvas-facing edge and collapsible (drag below the minimum, header close button, slim reopen
strip), persist widths and collapsed state across reloads, keep the canvas filling the remaining
space, and expose the separators to keyboard and screen-reader users.

## Root causes

1. **Fixed widths in the shell.** `src/studio/Studio.tsx` rendered the left panel as
   `<aside className="... w-88 ...">` (352px) and the right panel as `<aside className="... w-64 ...">`
   (256px). No handle, collapse control, or width state existed, so users on narrow screens or with
   long layer names had no way to trade canvas space for panel space.
2. **No layout persistence.** `studioStore.ts` persisted only engine selections through
   `chrome.storage.local` `POPUP_STATE`; there was no Studio layout state or localStorage key.
3. **Layers header had no collapse affordance.** `LayersPanel` rendered its title and count only,
   and `PageRail`'s collapse pattern was local to the rail.

## Implementation

1. **Bounds and persistence** — `src/studio/layout/panelLayout.ts` defines
   `STUDIO_PANEL_BOUNDS` (left 352 default / 240–560; right 256 default / 200–480),
   `STUDIO_PANEL_KEYBOARD_STEP` (16px), `clampPanelWidth`, and validated localStorage
   read/write under `STUDIO_PANEL_LAYOUT_STORAGE_KEY` (`src/shared/constants.ts`). Corrupt or
   missing entries return `null`; stored widths are clamped and booleans coerced strictly.
2. **Store** — `studioStore.ts` adds `panelLayout` to `StudioState` plus `setPanelWidth`,
   `setPanelCollapsed`, `resetPanelWidth` (all persist) and `hydratePanelLayout` (applies stored
   layout only when present). `Studio.tsx` hydrates in a layout effect before first paint.
3. **Separator** — `src/studio/layout/StudioPanelResizeHandle.tsx` renders a focusable
   `role="separator"` with `aria-orientation="vertical"`, `aria-valuenow/min/max`,
   `aria-label`, `aria-controls`, a visible focus ring and grip. Pointerdown captures the pointer
   and records the rendered width; window-level `pointermove/up/cancel` listeners keep dragging
   alive outside the handle; body `userSelect`/`cursor` are set synchronously and restored on
   end, collapse, or unmount. Left drag right grows; right drag left grows. Raw width below the
   minimum collapses and restores the pre-drag width; above the maximum clamps. ArrowLeft/Right
   step 16px, Home/End and double-click reset to default.
4. **Panel wrapper** — `src/studio/layout/StudioSidePanel.tsx` reads its side's width/collapsed
   state from `studioStore` (only the wrapper re-renders during a drag; children keep element
   identity). Expanded panels render `<aside data-studio-panel={side} style={{ width }}>` with the
   handle on the canvas-facing edge; collapsed panels render a 38px strip with a reopen button
   (`PanelLeftOpen`/`PanelRightOpen`) and vertical label.
5. **Shell wiring** — `Studio.tsx` wraps both panels, adds a `PanelLeftClose` button to the Tools
   header, and adds `min-w-0` to `<main>` so the `flex-1` canvas column shrinks reliably.
   `LayersPanel` gains an optional `onCollapse` prop that renders `PanelRightClose` in its header
   (standalone renders omit it). `PageRail` is untouched.
6. **i18n and docs** — nine `studio.layout.*` keys added to en/vi/zh-CN; `docs/architecture/frontend.md`
   Studio section documents the behavior and bounds.

## Evidence

- RED reproducer commit `007469d4`: `npx vitest run src/studio/Studio.layout.test.tsx` → 10 new
  tests failed ("Missing left resize handle" / "Missing left panel"), 5 pre-existing tests passed.
- GREEN: `npx vitest run src/studio/Studio.layout.test.tsx` → 15/15 passed; focused suite
  (`Studio.layout`, `panelLayout`, `LayersPanel`, `Studio.layers`, `i18nCatalogs`) → 56/56 passed.
- Full `npm test` (Node v22.23.5, macOS arm64): 181 files, 4212 tests passed.
- `npm run lint`: 0 errors, 94 warnings (no warnings in changed files).
- `npm run build`: exit 0. `npm run docs:check`: undocumented 784 (baseline 880, delta -96),
  shape violations 0. `npm run docs:api`: exit 0.
- `npm run e2e`: 3/3 passed (smoke-load 2.1s, gg-translate 14.3s, settings-matrix 39.0s).
- Browser capture (built extension, 1440×900, `~/.capy/work/kite99/capture.mjs`): expanded
  352/256 with main 784 / canvas 782; left drag +88 → 440/256, main 696; right drag −64 →
  440/320, main 632 / canvas 630; Fit Window after resize → 67%; ArrowRight → 456; Home → 352;
  drag below min → left collapsed strip 38px, main 1034, reopen → 440; right close → strip 38px,
  main 914; reload → left 440 + right collapsed persisted; both collapsed → main 1316; reopen
  both → 440/320; double-click → 352; `window.getSelection()` after drag empty.
- Renders inspected: `~/.capy/artifacts/captain-kites/renders/KITE-99/studio-{expanded,resized,collapsed-left,collapsed-right,collapsed-both,focus-handle}.png`.

## Decision

Side-panel layout is a synchronous, UI-only Studio preference stored in localStorage (not
`chrome.storage.local`), with widths clamped at the store boundary and the pre-drag width restored
when a drag collapses a panel. The canvas keeps its user-controlled zoom when panels resize; the
`flex-1 min-w-0` column and `getBoundingClientRect`-based pointer mapping already adapt, so no
auto-refit was added. `pointerdown` does not call `preventDefault`, preserving native double-click
reset while body `user-select: none` suppresses selection during the drag.
