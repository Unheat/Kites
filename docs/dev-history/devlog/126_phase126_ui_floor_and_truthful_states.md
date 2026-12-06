# Phase 126 — UI floor and truthful states

**Date:** 2026-12-06
**Base:** `main` @ `7e7cf3f` (v1.5.5)

## Why

The UI audit's A-list was re-checked against the 1.5.5 tree. Only A1 (muted text)
and B3 (truthful font tokens) were already done; the settings stack from Plan B
covered S1–S10 but not the A-list. This phase takes the items that are either a
non-waivable floor failure or a trust bug, and records the rest in
[`ui-design-registry.md`](../../development/ui-design-registry.md).

## What changed

**Floor.** `src/index.css` now owns status ink (`danger`, `warn`, `success`), a
focus ring per surface, the studio ramp names, and a global reduced-motion
fallback. All 27 `focus:outline-*` suppressions are gone, all 27 Tailwind
`transition-all` uses became explicit transitions, the three CSS `transition: all`
declarations were narrowed, and the shells moved from `100vw`/`100vh` to
`w-full`/`dvh`. The popup's `.dark` class now drives the `dark:` variant, and the
three Studio shells carry `dark` because Studio is dark-only. `src/App.css` was
dead Vite scaffold and held the only non-live focus ring; it is deleted.

**Contrast.** Studio metadata moved to `--color-studio-muted` (slate-400, 7.3:1 on
the panel). The popup's failing status cluster moved to the new tokens; the dark
overlay badges keep emerald/amber because they sit on `bg-black/80` and already
pass. The muted placeholder lost its 70% opacity.

**Truthful states.** The dashboard, page rail and project card draw skeletons
until their reads answer; a failed library read shows the error and a retry.
Library selection resets when the filter changes and only visible rows are added.
The font manager reads `FONT_CATALOG`, separates bundled / session / on-demand
fonts, and renders upload failures as failures. The engine picker states its
100-row cap. Download and project progress expose `aria-valuenow`. Retranslate
confirms only when text blocks exist; reader and Studio errors persist; the reader
error toast is an `alert`.

**Reader and keyboard.** The reader traps Tab, focuses the first control, restores
focus on close, clears its toast timers, wraps its header under 720 px, and gives
its controls a visible ring. Project cards, rail rows and library tiles are
keyboard-operable; the Studio root no longer blocks text selection, while the
canvas and tool chrome keep `select-none`.

## Verification

- `npm test` — 153 files, 1,746 tests, exit 0
- `npm run build` — exit 0 (only the existing large-chunk advisory)
- `npm run lint` — 48 warnings, 0 errors
- `npm run docs:check` — 874 undocumented symbols (baseline 880, delta −6), 0 shape violations
- `npm run docs:api` — exit 0
- `npm run e2e` — 3/3 (smoke-load 2.2s, gg-translate 14.2s, settings-matrix 34.3s)

## Still open

A5's inline width bars, A11's range-input labels, A12's shared modal shell, A16's
unsaved-changes guard, B1's literal sweep, B2's overlay tokens and D1's uppercase
motif are recorded with their status in
[`ui-design-registry.md`](../../development/ui-design-registry.md) §3. They are
not claimed by this phase.
