# Devlog 128: Settings controls announce their state and confirm destructive actions

**Date:** 2026-12-06

## Objective

Close the accessibility and destructive-action gaps the Settings audit recorded: all five engine
selectors expose expanded state and a controlled region, Escape closes a menu and returns focus,
the Settings tabs respond to arrow keys, the queue slider has a name and a spoken value, and deleting
a custom API asks first.

## Root causes

- Four of the five selector triggers had no `aria-expanded`; only the bubble selector had one, and
  none had `aria-controls` (`settings-panel-audit-2026-12-06.md`, S6).
- Menus closed only by clicking the trigger or an option; Escape did nothing and focus stayed on the
  removed list, dropping keyboard users at the document root.
- The Settings tablist had roles but no arrow-key model, so it announced itself as tabs and then
  behaved like plain buttons.
- The queue slider was an unnamed `input[type=range]` next to a `<span>`; screen readers announced
  "slider, 1" with no unit or maximum context (S10).
- The API-key trash button called `handleDeleteApi` on click, with no confirmation or undo (S10).

## Implementation

1. `EngineSelectionPanel`: `aria-label`, `aria-expanded` and `aria-controls` on all five triggers;
   matching `id`s on the menus. One Escape listener closes whichever menu is open and focuses its
   trigger. Selecting an option also returns focus to the trigger.
2. `SettingsView`: ArrowLeft/ArrowRight on the tablist selects the neighbouring pane and moves focus
   to its tab. The queue range input gets `id`, a `<label>`, `aria-label` and
   `aria-valuetext="N of 5"`.
3. `ApiManagerPanel`: the trash button now opens an inline confirmation naming the provider and
   warning that the API leaves the active engine and fallback chain; Delete confirms, Cancel
   dismisses. Deleting still runs the same `handleDeleteApi` path.

## Evidence

- Five new tests were written first and failed (2 engine, 2 settings, 1 API manager), then passed:
  22/22 across the three files.
- Full suite 1,699 passed. `npx tsc -b` 0; `npm run lint` 0 errors (54 pre-existing warnings);
  `npm run build` 0; `npm run docs:check` 880 / +0.
- Built `dist/` in Puppeteer at 320px, zero page errors:
  - all five triggers report `expanded=false` and their `aria-controls` id;
  - ArrowRight on the focused Engines tab selects Reading (`aria-selected=true`) and moves focus to
    `settings-tab-reading`;
  - opening Layout and Bubble Fit reports `expanded=true`; Escape reports `expanded=false` and
    `document.activeElement` is the trigger again;
  - the Advanced slider reports `aria-label="Max queue capacity"` and `aria-valuetext="1 of 5"`.
- The API delete confirmation is covered by the jsdom test; the live popup had no saved API to
  exercise it against, so that path is unit-verified only.
- `page.screenshot()` still hangs in this headless session, so nothing here was checked by eye;
  contrast and focus-ring visibility remain a manual review item.
