# UI Remediation Plan B

Date: 2026-12-06
Status: Proposed implementation plan; not a completion report.
Base: `main` @ `03d992e` (v1.5.4).

## 1. Outcome and scope

Close the UI defects that survived re-audit, make the popup Settings tab navigable and consistent,
and remove the decorative rules that fragment every settings panel — without repainting the product
or changing translation, OCR, inpainting or typesetting behaviour.

The work is delivered as five stacked pull requests. Each PR is one complete `swe-workflow` run
(discovery → fail-to-pass test → plan → implement → pass-to-pass → diff review → evidence), not a
slice of one run. Each branch is cut from the previous tip so a reviewer can read the stack in order.

Evidence for the settings findings is in
[`docs/dev-history/audits/settings-panel-audit-2026-12-06.md`](../audits/settings-panel-audit-2026-12-06.md).

## 2. Corrections to the earlier A-list

The first audit was written against an older tree. Re-checking every item against `03d992e` changes
five verdicts; the rest stand.

| # | Original claim | Verdict on `03d992e` | Evidence |
| --- | --- | --- | --- |
| A1 | Helper text at 2.01:1 (`dust` on paper) | **Fixed — strike.** `--color-muted` measures 4.51:1 light, 5.93:1 dark; no body text uses dust. | `src/index.css` tokens; audit recheck |
| A2 | Primary on accent 3.56:1; statuses 1.63–2.86:1 | **Rescope.** `--color-editorial` is 4.57:1 and `--color-accent-fill` with a white label is 6.02:1. Only status ink remains: `text-red-500` 2.86:1, `text-emerald-400` 1.46:1, `text-amber-500` 1.63:1 on paper. | token block; class census |
| A3 | Studio metadata 3.86–4.16:1 (`slate-500`) | Open: 55 source uses at 4.16:1. Token `--studio-muted` at slate-400. | `src/studio/**` |
| A4 | No focus ring: 1 rule vs 27 suppressions | Open, count corrected to 29 suppressions (22 `outline-none`, 6 `outline-hidden`, 1 CSS). | `src/**` |
| A5 | Motion: 1 reduced-motion block, 30 `transition: all` | Open; width-animated bars corrected to 8, not 3. | `src/**` |
| A6 | False empty states (projects, library, page rail) | Open: `ProjectsDashboard` paints zero state before IndexedDB answers; `PageRail:194` prints "No pages" meanwhile. | components |
| A7 | AddFromLibrary selection survives filtering | Open: `selectedIds` is not derived from the filtered rows. | `AddFromLibraryModal.tsx` |
| A8 | FontManager lists "Kalam/Figtree" as bundled; failed upload paints success | Open, minus "font delete" — that action does not exist. Fix the false success card and the bundled claim. | `FontManagerModal.tsx` |
| A9 | Engine picker silently shows 100 of N | Open: `slice(0, 100)` with no notice. | `EngineSelectionPanel.tsx` |
| A10 | Batch banner truncates errors; progress has no ARIA | Open: 7 `role=status/alert` exist, 0 `aria-valuenow`. | popup panels |
| A11 | Keyboard dead ends in cards/rail/library; 21 sliders unlabelled | Open: `ProjectCard` and `PageRail` rows are `div onClick`; 21 source range inputs lack labels; 1 source `aria-pressed`. | `src/studio`, `src/popup` |
| A12 | Studio modals have no dialog role/escape/trap/restore | Open: six Studio modals; the reader already has `role="dialog"` + `aria-modal`. | `src/studio/modals` |
| A13 | Reader header cannot wrap; no width media query | Open; the reader sizing block itself is owned by the token/unit PR. | `content.css` |
| A14 | Reader `outline: none !important`; toasts clear in 3.5s | Open: `content.css:443`; three toast timers at 3,500ms. | `content.css`, reader |
| A15 | Destructive actions: API-key delete, Retranslate | **Split.** API-key delete is a settings fix (this plan, PR 5). Retranslate confirmation is a product decision (D2). Project delete already confirms. | `ApiManagerPanel.tsx` |
| A16 | No unsaved-changes guard in Studio | Open. | `Studio.tsx` |
| A17 | `select-none` on the whole Studio blocks copying errors | **Scope.** Canvas and tool chrome keep `select-none`; only errors and toasts opt out. | `Studio.tsx`, `AddFromLibraryModal.tsx` |
| A18 | `100vw/100vh`, OS-driven `dark:`, no `100dvh` | Open: three `w-screen/h-screen` shells, 20 `dark:` utilities without a class variant, 0 `100dvh`. | `src/**` |

## 3. Settings-panel findings

S1–S10 are recorded with line evidence in the
[settings audit](../audits/settings-panel-audit-2026-12-06.md). Summary:

| # | Finding | Fix owner |
| --- | --- | --- |
| S1 | No "Settings" heading | PR 4 |
| S2 | AI Engines section unlabeled | PR 4 |
| S3 | One continuous scroll, no sub-navigation | PR 4 |
| S4 | Three control scales on one screen | PR 4 |
| S5 | Panels replace their trigger | PR 4 |
| S6 | One `aria-expanded`, zero `aria-controls` | PR 5 |
| S7 | Bubble trigger ignores its catalog | PR 2 |
| S8 | "(Default)" baked into three label mechanisms | PR 2 |
| S9 | `Disabled` / `None (Bypass)` / `(Off)` drift | PR 2 |
| S10 | Unguarded API-key delete; unlabeled slider | PR 5 |

## 4. Terminology decisions

Display-only changes. Persisted ids (`none`, `off`) do not move, so no storage migration is needed.

| Before | After | Where |
| --- | --- | --- |
| `PaddleOCR v6 Small (Default)` | `PaddleOCR v6 Small` | `src/shared/ocrTiers.ts`, `src/offscreen/engines/ocr/ocrRegistry.ts` |
| `None (Bypass)` | `Off` | `src/shared/inpaintTiers.ts` |
| `Disabled` (color) | `Off` | `src/shared/colorTiers.ts` |
| `Disabled` (bubble) | `Off` | popup bubble options and trigger |
| `1 week (Default)` | `1 week` | `SettingsView.tsx` |
| `… (Default)` (inpaint tooltip) | removed | `InpaintSettings.tsx` |

The bubble trigger must derive its label from the option catalog. That is the root cause of S7; a
string-only rename would leave the trigger stale again.

## 5. Divider policy

A rule that divides two groups of controls inside one surface is decorative; a rule that bounds a
scroll container, an action bar or a menu is structural.

**Remove (21 rules, 15 files):**

- popup: `EngineDropdown.tsx` `<hr>`; `popup/index.tsx:276`; `AccountCard.tsx:104`;
  `CustomPromptPanel.tsx:131`.
- Studio tools: the `border-b` under the title in all nine tool panels; `ImageLayerSettings.tsx:143`
  and `:190`; `PageInfoSettings.tsx:225`; `TypographySettings.tsx:1089` and `:1145`.
- projects: `ProjectDetailsPane.tsx:188` and `:205`; `LibrarySidebar.tsx:154`.

**Keep:** outer card/panel borders, modal footer action bars, `ProjectsGrid`/`PageRail`/
`AddFromLibrary` footers, the Studio footer above Global Editing, dropdown menu separators, and the
`Add Custom API Key` separator inside the model menu.

Spacing replaces the removed rules: the existing `gap`/`pt` values absorb the separation, so no
layout maths are added.

## 6. By-design list (record, so later audits stop re-flagging)

| # | Decision | Why it is not a defect |
| --- | --- | --- |
| C1 | Three art directions: light popup, dark Studio, dark-glass reader | A paper UI and a darkroom can coexist in one product |
| C2 | Studio is dark-only; the `.dark` toggle is popup-only | The theme switch is a popup control; Studio's appearance modal owns density |
| C3 | 32–40px controls and dense rows | Correct for an app surface; do not "air it out" |
| C4 | `select-none` on canvas and tool chrome | Required for drag interactions; only errors/toasts opt out (A17) |
| C5 | No shadow DOM for the reader overlay | Prefixed `!important` CSS is lower risk; the transform/z-index caveat is documented |
| C6 | Current scroll-lock approach | It already restores `body.overflow`; change only on a reproduced host conflict |
| C7 | z-index ladder up to 2,147,483,646 | Deliberate "above everything"; harden only on a reported collision |
| C8 | Canvas keyboard navigation / pan-zoom discovery | A feature, not a defect; one line in the shortcuts modal is the honest minimum |
| C9 | Inline prose emoji in copy | Copy, not iconography; replace only icon-position glyphs |
| C10 | `App.css` dead Vite scaffold | No UX impact; delete in a cleanup commit, not a UI PR |

## 7. Product decisions still open

- **D1 Uppercase micro-labels.** 40 sites at 10–11px. Recommendation: sentence case and 11px for
  table/status/chip labels; keep caps on the two Studio card headers with a recorded waiver.
- **D2 Retranslate confirmation.** Recommendation: confirm only when text blocks exist, so the fast
  path stays fast.
- **D3 Font bundling.** Recommendation: keep the truthful system stack now; decide on shipping
  Cabinet Grotesk/Satoshi later.

## 8. Pull-request sequence

| PR | Branch | Scope | Gate |
| --- | --- | --- | --- |
| 1 | `ui-plan-b/01-audit` | This plan and the settings audit. Docs only. | `npm run docs:check` |
| 2 | `ui-plan-b/02-terminology` | Section 4 terms; bubble trigger reads its catalog; tests. | F2P + full suite + build |
| 3 | `ui-plan-b/03-dividers` | Section 5 removals; spacing only. | build + 320px screenshots |
| 4 | `ui-plan-b/04-settings-structure` | Settings title, Engines/Reading/Advanced sub-nav, shared section/row shell, 32px rows/selects with 36px engine triggers, titled panes with a back row. | F2P navigation + full suite |
| 5 | `ui-plan-b/05-settings-a11y` | `aria-expanded`/`aria-controls`, native option buttons, Escape + focus return, slider label, API-key delete confirm. | F2P tests + full suite |

Verification for every PR: focused Vitest, full `npm test`, `npx tsc -b`, `npm run lint`,
`npm run build`, `npm run docs:check`; `npm run docs:api` when `src/shared/**` changes. Popup changes
are also loaded from `dist/` in Puppeteer at 320px for a before/after capture.

Pure-visual PRs have no unit-test F2P: `AGENTS.md` §6 says UI components get visual checks, not unit
tests. That deviation is recorded in each PR's evidence file rather than hidden.

## 9. Out of scope

No palette, font or density restyle. No Studio redesign. No reader, project-dashboard or translation
pipeline changes. No new dependency. No removal of menu or modal action bars. No change to persisted
tier ids. The remaining A-items land in their own PRs, not here.
