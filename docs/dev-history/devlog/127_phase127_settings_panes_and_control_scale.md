# Devlog 127: Settings gets a title, three panes and one control scale

**Date:** 2026-12-06

## Objective

Make the popup Settings tab navigable and consistent without changing the product's palette or
type: a visible "Settings" title, three panes (Engines, Reading, Advanced), one control scale
(32px rows and selects, 36px engine triggers), and integration panels that open in a titled pane
with a back row instead of replacing their own trigger in place.

## Root causes

- The tab had no heading; the popup header always says "Kites" and the first rendered block was the
  account card (`settings-panel-audit-2026-12-06.md`, S1).
- Three groups, only two headings, and "AI Engines" — the tallest group — was the unlabeled one
  (S2).
- One continuous scroll over six engine selectors, five integration rows, GPU, reading controls and
  the queue slider; no sub-navigation (S3).
- Three control heights (26 / 38 / 40px) and four radii in one column (S4).
- Each integration swapped its own labeled row for its panel, losing the section label while
  editing (S5).

## Implementation

1. `SettingsView` renders a page title and a three-way tablist using the existing Hover/Persistent
   pill idiom (`bg-vellum` track, `bg-paper` active pill). Each pane is a labelled `tabpanel`.
2. Engines keeps the account card and the unchanged `EngineSelectionPanel`, now under an explicit
   **AI Engines** section title.
3. Reading groups Selection, History, Sound and Shortcuts. Advanced groups Performance,
   Integrations and Queue.
4. New `SettingsSection` / `SettingsRow` shell; selects and integration rows share one 32px scale
   (`h-8`), with `SETTINGS_SELECT_CLASS` and `SETTINGS_ROW_BUTTON_CLASS` exported from the shell.
   The engine triggers keep their full-width block treatment and were tightened from 44px to 36px
   in phase 5, so the pane now reads as 32 / 34 / 36 rather than three unrelated scales.
5. The five integration panels now render inside the Advanced pane under a `← Advanced` back row;
   five booleans became one `openPanel` union.

## Evidence

- New navigation test failed first (no `role="tab"` existed), then passed; the existing Reading and
  Advanced tests now open the matching pane before asserting.
- Focused: 5/5 `SettingsView` tests pass. Full suite: 147 files, exit 0.
- `npx tsc -b` 0; `npm run lint` 0 errors (54 pre-existing warnings); `npm run build` 0;
  `npm run docs:check` 880 / +0.
- Built `dist/` loaded in Puppeteer at 320px: title present; tabs `["Engines","Reading","Advanced"]`;
  Engines shows OCR and hides Manual Selection; Reading shows Manual Selection and hides OCR;
  Advanced shows the integrations; opening `Manage Custom APIs` renders its panel; the back row
  returns to the list; `hr` count 0.
- `page.screenshot()` still hangs in this headless session, so spacing and the 32px alignment are
  DOM-verified, not pixel-verified. The reviewer should check the three panes in Chrome.
