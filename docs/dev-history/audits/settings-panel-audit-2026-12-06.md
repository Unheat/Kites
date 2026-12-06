# Kites — Settings Panel Audit (2026-12-06)

Scope: the Chrome extension popup Settings tab — `src/popup/components/SettingsView.tsx`,
`EngineSelectionPanel.tsx`, `AccountCard.tsx`, `EngineDropdown.tsx`, and the surrounding shell in
`src/popup/index.tsx`. Studio tool panels are sampled for comparison, not audited in full. The
reader, projects dashboard and Studio modals are out of scope here and covered by the existing
[UI audit](ui-audit.md) and [UX audit](ux-audit.md).

Base: `main` @ `03d992e` (v1.5.4). Method: source census (`rg` counts, direct line reads). Numbers
and line references are reproducible at that commit. No built artifact was rendered for this pass;
the visual confirmation belongs to the PRs that change the surfaces.

Severity: **S1** obscures or blocks a task · **S2** causes hesitation or a wrong assumption ·
**S3** friction/polish.

---

## 1. Layout and hierarchy

### S1 — The Settings tab has no identity

`src/popup/index.tsx:193-215` renders the same `Kites` header on every tab. When `activeTab` is
`settings` (`:299-301`), the first thing rendered is the account card, then the engine panel. There
is no "Settings" heading and no description of what the screen controls, so the largest surface in
the extension opens without an orientation cue.

**Fix shape:** one `h2` "Settings" plus a one-line subtitle at the top of `SettingsView`.

### S2 — Three sections, two headings, and the largest one is unlabeled

`SettingsView.tsx` is a single column of three groups:

- line 61: `{/* Section 1: AI Engines */}` — a wrapper only, no heading;
- line 66: Section 2, headed `Reading & Interaction`;
- line 154: Section 3, headed `Advanced & Integrations`.

The engine group is the tallest (six selectors inside `EngineSelectionPanel`, 1,293 lines) and it is
the only group without a heading. The visual hierarchy therefore inverts the information hierarchy.

### S3 — One continuous scroll with no sub-navigation

The tab is one `flex flex-col gap-3.5` column (`SettingsView.tsx:46`). It contains: the account card,
six engine selectors (translation, inpainting, colorization, OCR, bubble fit, render font), five
integration entry points, the GPU panel, reading controls and the queue slider. There is no tab bar,
anchor or collapsed group inside Settings; the only navigation is scrolling. In a 320px-wide popup
this is several viewports before the user reaches Site Rules.

---

## 2. Controls

### S4 — Three form-control scales on one screen

| Control | Classes | Approx height |
| --- | --- | --- |
| History/SFX selects | `px-2.5 py-1 text-xs` (`SettingsView.tsx:127`, `:143`) | 26px |
| Integration rows | `p-2.5` + `text-sm` (`SettingsView.tsx:165`, `:180`, `:196`, `:212`, `:228`) | 38px |
| Engine triggers | `p-3` + `text-sm` (`EngineSelectionPanel.tsx:723`, `:920`) | 40px |

The same column also mixes `rounded`, `rounded-md`, `rounded-lg` and `rounded-xl`. The eye reads
three unrelated control families where one would do.

### S5 — A panel replaces its own trigger

Each integration is a labeled button that renders its panel *instead of itself*
(`SettingsView.tsx:162-246`): clicking `Manage Custom APIs` unmounts the row and the panel appears in
its place. While editing, the section label, icon and position are gone; closing re-renders the row
and the scroll position shifts. Five panels behave this way (`ApiManagerPanel`,
`FallbackConfigPanel`, `GlossaryPanel`, `CustomPromptPanel`, `SiteRulesPanel`).

---

## 3. Semantics and labels

### S6 — Dropdown state is not exposed

Five selectors are hand-rolled in `EngineSelectionPanel.tsx` (translation, inpaint, color, OCR,
bubble). Across the file there is exactly **one** `aria-expanded` (the bubble trigger, `:1040`) and
**zero** `aria-controls`. The other four triggers are plain buttons with a chevron, so their open
state is invisible to assistive tech. The option rows themselves are native `<button>`s at
`03d992e` (`git grep 'role="button"'` finds none); the defect is on the triggers and the missing
menu ids.

### S7 — The bubble trigger ignores its own catalog

`BUBBLE_MODE_OPTIONS` is defined in the same file (`:30-45`) with `name: 'Disabled'`, `'Heuristic'`,
`'YOLO (AI)'`, but the trigger renders a hardcoded ternary (`:1051-1056`). The list below it renders
`opt.name`. Renaming an option therefore changes the list and leaves the trigger stale — the exact
drift this audit is fixing.

### S8 — Defaults encoded as prose

- `PaddleOCR v6 Small (Default)` in both `src/shared/ocrTiers.ts:33` and
  `src/offscreen/engines/ocr/ocrRegistry.ts:15`; the catalog already carries the tag `Recommended`.
- `1 week (Default)` as an `<option>` label, `SettingsView.tsx:123`.
- Inpaint tooltip `… (Default)`, `src/studio/tools/InpaintSettings.tsx:42`.

Three different mechanisms claim "default" in three places that do not read
`DEFAULT_OCR_TIER_ID`, `DEFAULT_POPUP_STATE.historyRetention` or the inpaint default. Moving a
default silently makes the copy wrong.

### S9 — Terminology drift for "no tier"

| Surface | String | File |
| --- | --- | --- |
| Colorization tier | `Disabled` | `src/shared/colorTiers.ts:21` |
| Bubble detection | `Disabled` | `EngineSelectionPanel.tsx:33` and the trigger at `:1056` |
| Inpainting tier | `None (Bypass)` | `src/shared/inpaintTiers.ts:20` |
| Studio global edit | `(Off)` | `src/studio/Studio.tsx:826` |

The same concept — the feature is not applied — is written three ways. `None (Bypass)` also leaks an
implementation term ("bypass") into user-facing copy.

### S10 — Settings actions lack guardrails and labels

- `ApiManagerPanel.tsx:78-86` deletes a custom API immediately: no confirmation, no undo, and the
  deletion also rewrites `activeEngineId` and `fallbackChain`.
- The queue slider (`SettingsView.tsx:251-271`) is an unlabeled `<input type="range">` with no
  `aria-valuetext`; its only label is a `<span>` above it, not associated with the input.

---

## 4. Studio tool panels — comparison only, not fixed here

- **9 of 9** tool panels open with `border-b border-[#282d3f]` under the title (`EraseSettings`,
  `PaintSettings`, `InpaintSettings`, `OcrSettings`, `ColorSettings`, `TypographySettings`,
  `WarpSettings`, `ImageLayerSettings`, `PageInfoSettings`).
- **71** occurrences of `text-[10px]` or `text-[11px]` across the same nine files; Typography alone
  has 29.
- **3** permanent promotional/info callouts: `OcrSettings` (recognized text), `InpaintSettings`
  (privacy), `ColorSettings` (linework + history). They are always visible, not contextual.

These are recorded for the later density pass. This plan only removes the header underlines (they are
the same decorative role as the popup dividers) and leaves density and callout decisions alone.

---

## 5. What this audit deliberately does not change

- The three-surface art direction (light popup, dark Studio, dark-glass reader overlay).
- The popup's paper/ink palette and type stack.
- Studio density and 32–40px controls.
- The account card's place at the top of the Engines pane.
- Modal and dropdown separators that bound an action bar or a menu, rather than dividing content.
