# Devlog 139: Chrome-style tab strips for the popup header and Settings panes

- **Date:** 2026-12-28
- **Feature/Task:** Popup tab restyle on base `e831c1fe` (draft PR against `main`).
- **Status:** Completed on `feat/popup-chrome-tabs`.

## Objective

Make the popup's tab controls read as Chrome tabs — rounded top corners, an active tab that merges
into the paper content below, and concave bottom shoulders — instead of rounded segmented pills, in
the Settings sub-tabs (Engines / Reading / Advanced) and the header Home / Batch / Settings icons.
The Manual Selection Method Hover / Persistent control is a segmented toggle, not a tab, and keeps
its pill styling.

## Root causes

1. **Pill idiom on the Settings panes.** `SettingsView` rendered the Settings panes as a
   `bg-vellum` bordered track with `bg-paper` rounded pills (`rounded-md` / `rounded-sm` plus
   `shadow-sm`). The active pill floated inside the track instead of joining the content below.
2. **Header icons were independent buttons.** `src/popup/index.tsx` gave the active Home / Batch /
   Settings icon a `bg-vellum` rounded square, so the header had no shared tab strip and no
   `tablist`/`tabpanel` semantics.
3. **No shared tab primitive.** The two tab surfaces duplicated the same conditional Tailwind class
   strings, so a shape change had to be repeated in each place.

## Implementation

1. **Shared tab CSS** — `src/index.css` adds `.kites-tab-strip` (vellum track, rounded top corners,
   a `::after` dust baseline behind the tabs) and `.kites-tab` (rounded-top tab, muted label, hover
   tint, active paper fill keyed off `aria-selected="true"`). The active tab sits above the baseline
   (`z-index: 1`) and paints two concave shoulders with `::before`/`::after` radial gradients, so its
   paper fill flows into the content below. `.kites-tab--icon` sizes the header icon tabs;
   `:focus-visible` raises the focused tab above the baseline.
2. **Settings panes** — `src/popup/components/SettingsView.tsx` replaces the pill track with
   `.kites-tab-strip` and the pane buttons with `.kites-tab flex-1`; roles, ids, `aria-selected`,
   `aria-controls`, `tabIndex` and the Arrow/Home/End handler are unchanged.
3. **Manual Selection Method** — the Hover / Persistent control stays the segmented toggle it was
   (rounded `bg-vellum` track, active `bg-paper` `rounded-sm` + `shadow-sm` pill). A first pass
   restyled it with the tab primitive; user feedback on draft PR #131 said it is not a tab, so it
   was reverted.
4. **Header tabs** — `src/popup/index.tsx` defines one `POPUP_TABS` catalog (Home, Batch, Settings)
   rendered as a `role="tablist"` `.kites-tab-strip` of `.kites-tab--icon` tabs with
   `popup-tab-*` ids, `aria-selected`, `aria-controls="popup-panel"` and Arrow/Home/End navigation;
   the content wrapper becomes `role="tabpanel"` labelled by the active tab. The header wraps
   (`flex-wrap` + `ml-auto`) so the wider `PAUSED` badge pushes the controls to a second row instead
   of overflowing the 320 px popup. Power, theme and the divider keep their existing styling.
5. **Tests** — `SettingsView.test.tsx` asserts the shared strip/tab classes on the Settings tablist
   and keeps the Hover / Persistent active-style assertion; `src/popup/index.test.tsx` adds a
   header-tablist test covering ids, `aria-selected`, `aria-controls`, the tabpanel label and
   ArrowRight / End / Home navigation.
6. **Docs** — `docs/architecture/frontend.md` gains a Tabs bullet and this devlog records the change.

## Evidence

**Run 2026-12-28 on `feat/popup-chrome-tabs` (Node 22.23.5, rebased onto `e831c1fe`):**

| Check | Result |
| --- | --- |
| `npx vitest run src/popup/components/SettingsView.test.tsx src/popup/index.test.tsx` | 2 files, 23 tests passed |
| `npm test` | 174 files, 2200 tests passed |
| `npm run lint` | 0 errors, 87 warnings (no new warnings in touched files) |
| `npm run build` | exit 0 |
| `npm run e2e` | 3/3 passed (smoke-load 1.4s, gg-translate 13.7s, settings-matrix 34.3s) |
| `npm run docs:check` | exit 0; undocumented symbols 852 (baseline 880, delta -28); docstring shape violations 0; legacy `param-tag-missing` 122 on 121 symbols (baseline 122, new 0, removed 1) |
| Built `dist/` in Puppeteer at 320 px / 2× DPR | 18 PNGs captured and inspected: home light/dark, Settings Engines/Reading/Advanced light/dark, tab hover, keyboard focus ring, OFF badge light/dark, side panel 480 px, plus a simulated PAUSED header (wraps, no horizontal overflow) |

The screenshots were inspected: the active tab covers the baseline, the concave shoulders meet the
paper content below, the focus ring stays visible below the strip, the Manual Selection Method
control reads as a segmented toggle, and the OFF badge still fits on one row at 320 px. The real
action popup could not be opened headlessly in this session, so the PAUSED wrap was verified by
injecting the PAUSED badge into the live popup DOM and measuring the header (82 px tall, right group
at x=113..306, `scrollWidth` 320).

## Decision

One shared `.kites-tab-strip` / `.kites-tab` primitive owns the Chrome-tab shape for actual tabs
(Settings panes and header views); active state is driven by `aria-selected` rather than
per-component Tailwind conditionals. The active tab is always `--color-paper` so it merges into the
paper content below, and the strip is `--color-vellum` with a `--color-dust` baseline in both themes.
Segmented toggles are not tabs: the Manual Selection Method control and the Batch panel's Current
Page / History switcher keep the rounded pill idiom.

## Roadblocks

- **Rebase conflict with #130.** `src/popup/index.tsx` and `src/popup/index.test.tsx` both changed
  on `main` (`e831c1fe`, popup state write tracker / storage echo fix). Resolved by keeping both:
  `useCallback` + `applyState`/`selfWrites`/`StoryContextPanel` from #130 and the `POPUP_TABS`
  tablist/tabpanel from this lane; the two test suites live side by side.
- **Devlog number.** `main` added `138_phase138_story_context_live_sessions.md`; this entry was
  renumbered from 138 to 139.
- **User feedback on draft PR #131.** The first pass restyled the Hover / Persistent control as a
  tab strip; the user said "this is not tab bro". Reverted to the segmented pill and updated the
  tests, `frontend.md` and this devlog.
