# Devlog 129: Settings audit follow-up

**Date:** 2026-12-06

## Objective

Close the gaps the first independent audit of the Plan B stack found in phases 2, 4 and 5. Every
item was a visible contradiction inside the Settings tab, not new scope.

## What changed

1. **Finished the Off sweep.** `GpuAccelerationPanel` still labeled the bubble and colorization
   rows "Disabled • 0 MB" and the inpaint tier "None • 0 MB"; `PageInfoSettings` returned
   "Disabled (Cotrans Box)". All now say **Off**, matching the selectors above them.
2. **Heading order.** The six selector headings in `EngineSelectionPanel` were `h2`, the same rank
   as the Settings page title and above their own section title. They are now `h3`; the popup has
   one `h2` ("Settings") and every section and selector is an `h3`.
3. **One menu at a time.** Opening a second selector now closes the first. Escape therefore has one
   open menu to close, and focus returns to that menu's trigger rather than a fixed priority.
4. **Control scale.** The five triggers were 44px while the rows and selects around them were
   32/34px. They are now 36px (`px-3 py-2`), so the pane reads as one family.
5. **No draft loss.** The three tabpanels stay mounted and use `hidden` instead of unmounting, and
   switching tabs no longer resets `openPanel`. Typing a Custom Prompt and visiting Reading before
   returning leaves the draft intact. This also makes each tab's `aria-controls` resolve.
6. **Announced delete.** The API confirmation has `role="alert"` and moves focus to Cancel, not to
   the destructive button; switching that row to Edit clears the pending confirmation.

## Tests and evidence

- New contracts: `aria-controls` must resolve while its menu is open; SFX and queue changes must
  reach `updateState`; an integration draft must survive a pane round-trip.
- Focused: 24/24 across the three Settings files. Full suite: 1,701 passed. `tsc -b` 0; lint 0
  errors (54 warnings); build 0; docs:check 880 / +0.
- Built `dist/` at 320px: trigger heights `[36,36,36,36,36]`; headings `h2 = ["Settings"]` and
  `h3` for every section; opening Translation then Image Cleaning leaves Translation collapsed and
  Image Cleaning expanded; a typed Custom Prompt survives Advanced → Reading → Advanced; zero page
  errors.
- Still not pixel-verified: `page.screenshot()` hangs in this session. `SettingsView.tsx` remains
  one 435-line file; splitting it into pane modules is left as a follow-up because it is a pure
  move with no behavior change.

## Audit pass 2

- **Text Rendering Options** is now part of the Escape contract: the disclosure has its own
  `aria-expanded`/`aria-controls`, and Escape closes it and returns focus to it instead of falling
  through to the bubble trigger.
- Selector headings moved from `h3` to `h4`, so Settings (`h2`) → section (`h3`) → selector (`h4`)
  is a real hierarchy.
- `aria-controls` is emitted only while the controlled menu exists, so a closed trigger no longer
  points at a missing id. The test now asserts both the absent and the resolvable state.
- The GPU "Off • 0 MB" rows and `resolveBubbleLabel` are pinned by assertions in their existing test
  files, so a revert can no longer pass.
- The 32/34/36 scale is described as such in the plan and PR body instead of claiming one 32px
  scale for every control.

## Audit pass 3

- The API delete toggle now emits `aria-controls` only while its confirmation exists, and the test
  covers collapsed, expanded and cancelled states.
- Text Rendering Options joined the exclusive-menu model: opening it closes any selector, opening a
  selector closes it, and Escape returns focus to it.
- Home/End now move to the first and last Settings tab alongside the arrow keys.
- Devlog 127's objective no longer claims a single 32px scale.
