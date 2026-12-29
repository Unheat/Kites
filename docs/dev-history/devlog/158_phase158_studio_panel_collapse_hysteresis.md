# Devlog 158: Studio panel collapse hysteresis

- **Date:** 2026-12-29
- **Feature/Task:** KITE-130 on base `e6ae0768` (PR against `main`).
- **Status:** Completed on a PR against `main`.

## Objective

Dragging either Studio side panel to its minimum width must pin it there while the drag stays
live, and collapse it only after the pointer travels past the minimum by a relative commit
distance; releasing the pointer while pinned keeps the minimum width.

## Root causes

1. **Instant collapse at the minimum.** `StudioPanelResizeHandle.tsx` `handleMove` treated any
   `rawWidth < bounds.minWidth` as a collapse: it cleared `dragRef`, restored the pre-drag width,
   restored body styles and called `onCollapse()`. A pointer 1px below the minimum snapped the
   panel closed, so users could not hold it at its smallest size.
2. **No relative overshoot definition.** `panelLayout.ts` had bounds, keyboard step and clamping
   but no concept of how far past the minimum a collapse gesture should travel, so the only
   threshold was the minimum edge itself.

## Implementation

1. **Relative commit distance** — `src/studio/layout/panelLayout.ts` adds
   `STUDIO_PANEL_COLLAPSE_OVERSHOOT_RATIO = 0.35` and `collapseOvershootDistance(side)`, which
   rounds `minWidth * ratio` to whole CSS pixels: 84px for the left panel (240px minimum) and
   70px for the right panel (200px minimum). Deriving the distance from `minWidth` keeps the
   hysteresis proportional across screens and zoom levels instead of an absolute-pixel constant.
2. **Two-stage drag rule** — `src/studio/layout/StudioPanelResizeHandle.tsx` `handleMove` collapses
   only when `bounds.minWidth - rawWidth >= collapseOvershootDistance(side)`; otherwise it keeps
   the drag live and calls `onWidthChange(clampPanelWidth(side, rawWidth))`, which pins the panel
   at `minWidth` while `rawWidth < minWidth`. The collapse branch still restores the pre-drag width
   before `onCollapse()`, so reopening returns to the pre-drag width. The side-flipped `rawWidth`
   gives the same hysteresis for the right panel dragged toward the canvas. Pointer-up while
   pinned clears the drag without collapsing; keyboard ArrowLeft/ArrowRight still clamp at the
   bounds and never collapse. The stale "passes below the minimum width" docstrings were updated.
3. **Tests** — `panelLayout.test.ts` asserts the ratio, the 84px/70px distances and their
   proportionality to each panel's `minWidth`; `Studio.layout.test.tsx` adds both-side pin cases
   (drag continues and resumes growth, 1px short of the commit distance stays pinned, exact
   overshoot collapses), pinned pointer-release cases, and updates the existing collapse drags to
   overshoot by the commit distance.
4. **Docs** — `docs/architecture/frontend.md` side-panel bullet describes pin-at-minimum and the
   35% overshoot; `docs/fullplan.md` adds Phase 158.

## Evidence

- RED (tests at `760b57a6` + `4682ae0f`, source untouched): `npx vitest run
  src/studio/layout/panelLayout.test.ts src/studio/Studio.layout.test.tsx` → 2 files failed,
  4 failed | 33 passed (37): missing helper export (`expected undefined to be 0.35`) and the three
  pin/pointer-release tests collapsed under the old code (`expected '' to be '240px'` / `'200px'`).
- GREEN targeted: same command → 2 files passed, 37 tests passed.
- Full `npm test` (Node v22.23.5, macOS arm64, head `640227ab6` after merging `origin/main`
  `e0e7ca52`): 191 files, 4442 tests passed.
- `npm run lint`: 0 errors, 93 warnings (baseline).
- `npm run docs:check`: undocumented 798 (baseline 880, delta -82); shape violations 0; legacy
  param-tag-missing 118 on 117 symbols (baseline 117, new 0, removed 0).
- `npm run docs:api`: exit 0. `npm run build`: exit 0. `npm run e2e:check`: OK — 10 registered
  tests follow the e2e convention.
- `npm run e2e`: 3/3 passed (smoke-load 1.7s, gg-translate 13.9s, settings-matrix 32.5s).
- Judge gates (swe-workflow manual mode, Capy read-only subagents): judge-plan round 1 rejected
  on a right-side test coordinate (clientX 1040 gave rawWidth 216, above the 200px minimum);
  fixed to clientX 1100 (rawWidth 156, overshoot 44 < 70) and accepted in round 2 (4/4 checks).

## Decision

A panel drag has two stages at the minimum edge: below `minWidth` the panel pins at `minWidth`
and the drag stays live; a collapse commits only once the overshoot reaches
`collapseOvershootDistance(side)` (0.35 × `minWidth`, rounded to whole pixels), which keeps the
hysteresis proportional across screens and zoom levels instead of an absolute-pixel constant.
