# UI Design Registry & By-Design Decisions

**Status:** Living document. Read this before filing a UI defect against the popup, Studio or reader,
and before changing one of the decisions below.

The UI audit in [`docs/dev-history/audits/ui-audit.md`](../dev-history/audits/ui-audit.md) and
[`ux-audit.md`](../dev-history/audits/ux-audit.md) records findings against the tree they were
written on. Several were re-checked and corrected in
[`ui-remediation-plan-b.md`](../dev-history/plans/ui-remediation-plan-b.md) §2. This page is the
durable home for what is deliberate, what shipped, and what is still open — a plan document is
history, not a contract.

## 1. By-design decisions

These look like defects and are not. Do not "fix" one as part of an unrelated change. If a change is
genuinely needed, get an explicit decision, update this table in the same PR, and add a test for the
behaviour the design protects.

| # | Decision | Why it is not a defect |
| --- | --- | --- |
| C1 | Three art directions: light popup, dark Studio, dark-glass reader overlay | A paper UI and a darkroom can coexist in one product; the surfaces do different jobs |
| C2 | Studio is dark-only; the `.dark` toggle is a popup control | The theme switch is a popup setting; Studio's Appearance modal owns canvas overlay colours, not a theme |
| C3 | 32–40 px controls and dense rows | Correct for an app surface; Hallmark's app-screen scope endorses density. Do not air it out |
| C5 | No shadow DOM for the reader overlay | Prefixed `!important` CSS is lower risk than moving the whole overlay; the transform/z-index caveat is documented in `workarounds.md` |
| C6 | The current scroll-lock approach | It already restores `body.overflow`; change only on a reproduced host conflict |
| C7 | The z-index ladder (up to 2,147,483,646) | Deliberate "above everything"; harden only on a reported collision |
| C8 | Canvas pan/zoom and keyboard navigation are a feature | Not a defect. The shortcuts modal is the honest discovery surface |
| C9 | Inline prose emoji in copy | Copy, not iconography. Replace only glyphs standing in an icon position |
| C10 | `App.css` was dead Vite scaffold | Deleted in the focus PR because it held the only non-live ring; do not re-add it |

**C4 is no longer by design.** The claim was "canvas and tool chrome keep `select-none`; only errors
and toasts opt out", but only one `select-text` existed. That is now implemented: the Studio root
allows selection, the canvas, tool rail and top bar keep `select-none`, and toasts and dialogs opt
out.

## 2. Product decisions

| # | Decision | Current state |
| --- | --- | --- |
| D1 | Uppercase micro-labels | **Open.** The motif is retained across the popup and Studio; no sentence-case sweep has been applied. A later pass either applies the audit's recommendation (sentence case, 11 px, caps only on the two Studio card headers with a recorded waiver) or records the waiver for the whole motif |
| D2 | Retranslate confirmation | **Decided and implemented.** Confirm only when text blocks exist; a page with no blocks keeps the fast path |
| D3 | Font bundling | **Decided.** Ship no display/body webfonts; `--font-display`/`--font-body` name the system stack. The font manager distinguishes bundled, session-uploaded and on-demand catalog fonts instead of claiming they are bundled |

## 3. Audit status at v1.5.6

| Item | Status | Evidence |
| --- | --- | --- |
| A1 muted text | Done | `--color-muted` 4.51:1 light / 5.93:1 dark; no body text uses `dust` |
| A2 status ink | Done | `--color-danger` / `--color-warn` / `--color-success` on the paper surface |
| A3 studio metadata | Done | `--color-studio-muted` (slate-400, 7.3:1 on the panel) |
| A4 focus rings | Done | one global `:focus-visible` ring; 27 outline suppressions removed; dead `App.css` deleted |
| A5 motion | Partial | global reduced-motion fallback; `transition-all` and CSS `transition: all` removed. The inline `style={{ width }}` progress bars still animate width rather than `scaleX` |
| A6 false empty states | Done | dashboard/rail/card skeletons; dashboard read failure has an error + retry |
| A7 library selection | Done | selection resets on filter change; only visible rows are added |
| A8 font manager | Done | catalog-backed; bundled/session/downloadable labels; failures render as failures |
| A9 engine cap | Done | "Showing 100 of N — refine your search" |
| A10 announced status | Done | `aria-valuenow` on download/project progress; reader and Studio errors persist; reader error toast is `alert` |
| A11 keyboard entry points | Partial | project cards, rail rows and library tiles are keyboard-operable; the 32 range inputs are not systematically labelled yet |
| A12 modal semantics | Open | six Studio modals still repeat the shell; only the reader has `role="dialog"`/`aria-modal` plus a focus trap |
| A13 reader header | Done | header wraps and drops the mode group to its own row under 720 px; `dvh` units |
| A14 reader focus | Done | focus trap + restore; `outline: none !important` removed; timers cleared; errors persist |
| A15 destructive actions | Done | API-key delete confirms; retranslate confirms only when blocks exist; project delete already confirmed |
| A16 unsaved-changes guard | Open | Studio still has no leave guard; the undo stack exists but no dirty flag is exposed |
| A17 `select-none` | Done | scoped to canvas/tool chrome; toasts and dialogs allow selection |
| A18 units and dark variant | Done | `w-full`/`dvh`; `overflow-x: clip`; class-driven `dark:` variant, Studio roots carry `dark` |
| B1 studio tokenisation | Partial | `--color-studio-*` tokens exist; the literal sweep of ~717 occurrences is not done |
| B2 overlay tokens | Open | reader overlay still uses literal values plus `!important` |
| B3 font truthfulness | Done | system stack; `--font-mono` still names an unloaded face (minor) |
| B4 explicit transitions | Done | same change as A5 |

## 4. Verification

`npm test`, `npm run lint`, `npm run build`, `npm run docs:check`, `npm run docs:api` and
`npm run e2e` are the gate. UI behaviour is proved by the browser suite and a keyboard walk of the
touched surface; a green unit run does not prove a focus trap or a contrast ratio.
