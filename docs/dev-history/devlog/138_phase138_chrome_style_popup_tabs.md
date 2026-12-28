# Devlog 138: Chrome-style tab strips for the popup header, Settings panes and Manual Selection control

- **Date:** 2026-12-28
- **Feature/Task:** Popup tab restyle on base `f58b590f` (draft PR against `main`).
- **Status:** Completed on `feat/popup-chrome-tabs`.

## Objective

Make the popup's tab controls read as Chrome tabs — rounded top corners, an active tab that merges
into the paper content below, and concave bottom shoulders — instead of rounded segmented pills, in
the Settings sub-tabs, the header Home / Batch / Settings icons, and the Manual Selection Method
control.

## Root causes

1. **Pill idiom everywhere.** `SettingsView` rendered the Settings panes and the Hover / Persistent
   control as a `bg-vellum` bordered track with `bg-paper` rounded pills (`rounded-md` / `rounded-sm`
   plus `shadow-sm`). The active pill floated inside the track instead of joining the content below.
2. **Header icons were independent buttons.** `src/popup/index.tsx` gave the active Home / Batch /
   Settings icon a `bg-vellum` rounded square, so the header had no shared tab strip and no
   `tablist`/`tabpanel` semantics.
3. **No shared tab primitive.** The two controls duplicated the same conditional Tailwind class
   strings, so a shape change had to be repeated in each place.

## Implementation

1. **Shared tab CSS** — `src/index.css` adds `.kites-tab-strip` (vellum track, rounded top corners,
   a `::after` dust baseline behind the tabs) and `.kites-tab` (rounded-top tab, muted label, hover
   tint, active paper fill keyed off `aria-selected="true"` / `aria-pressed="true"`). The active tab
   sits above the baseline (`z-index: 1`) and paints two concave shoulders with `::before`/`::after`
   radial gradients, so its paper fill flows into the content below. `.kites-tab--icon` sizes the
   header icon tabs; `:focus-visible` raises the focused tab above the baseline.
2. **Settings panes** — `src/popup/components/SettingsView.tsx` replaces the pill track with
   `.kites-tab-strip` and the pane buttons with `.kites-tab flex-1`; roles, ids, `aria-selected`,
   `aria-controls`, `tabIndex` and the Arrow/Home/End handler are unchanged.
3. **Manual Selection Method** — the Hover / Persistent control uses the same strip and tab classes,
   gains `role="group"` with `aria-label="Manual Selection Method"`, and marks the active option
   with `aria-pressed`.
4. **Header tabs** — `src/popup/index.tsx` defines one `POPUP_TABS` catalog (Home, Batch, Settings)
   rendered as a `role="tablist"` `.kites-tab-strip` of `.kites-tab--icon` tabs with
   `popup-tab-*` ids, `aria-selected`, `aria-controls="popup-panel"` and Arrow/Home/End navigation;
   the content wrapper becomes `role="tabpanel"` labelled by the active tab. The header wraps
   (`flex-wrap` + `ml-auto`) so the wider `PAUSED` badge pushes the controls to a second row instead
   of overflowing the 320 px popup. Power, theme and the divider keep their existing styling.
5. **Tests** — `SettingsView.test.tsx` asserts the shared strip/tab classes and the `aria-pressed`
   state of Hover / Persistent; `src/popup/index.test.tsx` adds a header-tablist test covering ids,
   `aria-selected`, `aria-controls`, the tabpanel label and ArrowRight / End / Home navigation.
6. **Docs** — `docs/architecture/frontend.md` gains a Tabs bullet and this devlog records the change.

## Evidence

**Run 2026-12-28 on `feat/popup-chrome-tabs` (Node 22.23.5):**

| Check | Result |
| --- | --- |
| `npx vitest run src/popup/components/SettingsView.test.tsx src/popup/index.test.tsx` | 2 files, 20 tests passed |
| `npm test` | 168 files, 2124 tests passed |
| `npm run lint` | 0 errors, 82 warnings (no new warnings in touched files) |
| `npm run build` | exit 0 |
| `npm run e2e -- --only=settings-matrix` | PASS (38.9s) |
| `npm run docs:check` | exit 0; undocumented symbols 852 (baseline 880, delta -28); docstring shape violations 0; legacy `param-tag-missing` 122 on 121 symbols (baseline 122, new 0, removed 1) |
| `npm run docs:api` | exit 0; HTML generated at `./docs/api` |
| Built `dist/` in Puppeteer at 320 px / 2× DPR | 18 PNGs in `~/.capy/artifacts/captain-kites/renders/chrome-tabs/`: home light/dark, Settings Engines/Reading/Advanced light/dark, tab hover, keyboard focus ring, OFF badge light/dark, side panel 480 px, plus a simulated PAUSED header (wraps, no horizontal overflow) |

The screenshots were inspected: the active tab covers the baseline, the concave shoulders meet the
paper content below, the focus ring stays visible below the strip, and the OFF badge still fits on
one row at 320 px. The real action popup could not be opened headlessly in this session, so the
PAUSED wrap was verified by injecting the PAUSED badge into the live popup DOM and measuring the
header (82 px tall, right group at x=113..306, `scrollWidth` 320).

## Decision

One shared `.kites-tab-strip` / `.kites-tab` primitive owns the Chrome-tab shape; active state is
driven by ARIA (`aria-selected` for tabs, `aria-pressed` for the segmented toggle) rather than
per-component Tailwind conditionals. The active tab is always `--color-paper` so it merges into the
paper content below, and the strip is `--color-vellum` with a `--color-dust` baseline in both themes.
The Batch panel's Current Page / History switcher still uses the older pill idiom and was left out
of this lane's scope; it can adopt the same classes in a follow-up.
