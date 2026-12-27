# Devlog 134: Custom API form draft persistence and Open in tab

- **Date:** 2026-12-27
- **Feature/Task:** KITE-58 — stop `AddApiForm` from losing every entered field when the extension popup closes on focus loss.
- **Status:** Completed on `workflow/20261227-customapi-form-draft/customapi-form-draft` (rebased onto `38d7e434`; original base `bcc6750`).

## Objective

A user who clicks outside the popup to copy an API key, base URL, or model name must not have to
retype the Custom API form. Reopening the popup restores the in-progress draft, and the form can be
opened in a full browser tab where focus loss does not close it.

## Root causes

1. **React-only form state** — `AddApiForm` (`src/popup/components/AddApiForm.tsx`) held provider,
   model name, base URL, API key, custom prompt, advanced toggle, and output-mode override in
   `useState` only. Nothing was written to `chrome.storage.local` until `onSave` persisted
   `PopupState.customApis`, so Chrome destroying the popup on focus loss discarded all input.
2. **No navigation memory** — `src/popup/index.tsx` always opened on the Home tab, and
   `SettingsView` / `ApiManagerPanel` always started with no pane, panel, or form open, so even a
   persisted draft would have been hidden behind four clicks.
3. **No escape hatch** — the popup UI only existed as `default_popup`; there was no way to keep the
   form alive while copying values from another window.

## Implementation

1. **Storage key** — `STORAGE_KEYS.CUSTOM_API_DRAFT = 'customApiDraft'` in `src/shared/constants.ts`.
2. **Draft service** — `src/popup/services/customApiDraft.ts` owns the draft shape, boundary
   normalization (`normalizeCustomApiDraft`), serialized read/save/clear of a
   `Record<target, draft>` map (`target` is `new` or the edited API id), latest-valid-draft
   selection, and the tab deep-link build/parse helpers. Writes are chained so two forms cannot
   drop each other's entries; malformed entries are dropped on read.
3. **Draft hook and form** — `src/popup/services/useCustomApiDraft.ts` owns restore on mount,
   250 ms debounced writes (depending on field values, not the inline draft object), `pagehide`/
   unmount flush, and clear; a layout effect keeps the snapshot current before any `pagehide` that
   follows an input event. Restoring a draft does not mark the form dirty, so a restored-only form
   never writes. The hook subscribes to `chrome.storage.onChanged`: an external clear stops
   autosave (editing again resumes it), and an external save with a newer edit timestamp makes
   this instance yield instead of overwriting it. `saveCustomApiDraft` also rejects a write whose
   edit timestamp is older than the stored draft, so the later user edit wins regardless of
   mount/listener order. `AddApiForm` uses the hook, clears only its own target on successful save
   or Cancel, never writes the saved API key into a draft (only a typed replacement key, in the
   same `chrome.storage.local` area that already holds saved API keys), and clears a blank new-API
   draft instead of storing it.
4. **Reopen path** — `src/popup/index.tsx` reads drafts after `GET_POPUP_STATE` and, when a valid
   draft exists, opens Settings → Advanced → Manage Custom APIs → the form for the newest draft.
   The tab deep link initializes `activeTab` to `settings` so `?panel=custom-api&draft=<target>`
   lands on the form directly. `SettingsView` and `ApiManagerPanel` accept optional initial
   pane/panel/draft-target props; `PopupApp` is exported for integration tests.
5. **Open in tab** — `AddApiForm` shows an "Open in tab" button (hidden when already in a tab) that
   flushes the draft, then opens `popup.html?panel=custom-api&draft=<target>` via
   `chrome.tabs.create`. The tab view widens the 320px popup column to a centered 480px column.
6. **Shared provider guard** — `isCustomApiProvider` exported from `src/shared/customApi.ts` with
   TSDoc and reused by `normalizeCustomApiConfig` and draft normalization.
7. **Docs** — `docs/architecture/frontend.md` Custom APIs section updated; this devlog.

## Evidence

**F2P reproduction (commit `b8e4cab9`):** `npx vitest run src/popup/components/AddApiForm.test.tsx`
exited 1 on untouched code — after typing every field, unmounting, and remounting, the provider
select was `openai` instead of `openai-compatible`.

**Commands (2026-12-27, Node 22.23.5):**

- `npx vitest run src/popup/components/AddApiForm.test.tsx src/popup/services/customApiDraft.test.ts src/popup/components/ApiManagerPanel.test.tsx src/popup/components/SettingsView.test.tsx src/shared/constants.test.ts src/popup/index.test.tsx` — exit 0, 6 files / 46 tests passed.
- `npm test` — exit 0, 160 files / 1845 tests passed (74.21 s, rebased onto `38d7e434`).
- `npm run build` — exit 0 (`tsc -b` + Vite build, built in 2.70 s).
- `npm run lint` — exit 0, 0 errors, 79 warnings (pre-existing; touched files add none).
- `npm run docs:check` — exit 0: 876 undocumented symbols (baseline 880, delta −4), 0 shape violations, legacy `param-tag-missing` 123 occurrences on 122 symbols (baseline 122, new 0).
- `npm run docs:api` — exit 0, zero warnings.
- `npm run e2e` — exit 0, 3/3 passed (smoke-load 2.6 s, gg-translate 16.0 s, settings-matrix 41.5 s) after #121 migrated `PaddleOcrEngine` to the `ppu-paddle-ocr` 6.12 API.

**What the unit tests cover:** debounced write, `pagehide` flush, remount restore of all fields,
Cancel and successful-save clearing, per-target isolation, saved-key non-leakage, blank-draft
suppression, Open-in-tab URL and flush, tab-view button hiding, malformed storage normalization,
multi-form regression tests (a second mounted form cannot resurrect a cleared draft, editing
resumes autosave, clearing another target keeps the new-API draft, a restored-only form cannot
overwrite a newer edit, and the later edit wins when both forms are edited), and `PopupApp`
integration tests for popup-reopen auto-open, the `?panel=custom-api&draft=<target>` deep link,
and staying on Home when no valid draft exists. They do not open a real Chrome popup or
tab; the focus-loss behaviour itself is Chrome's and is addressed by persistence plus the tab
escape hatch.

## Roadblocks

- **Side panel rejected** — `chrome.sidePanel` needs a `side_panel` manifest entry and the
  `sidePanel` permission; `manifest.json` is outside this lane's write scope and the extension has
  no side-panel UI. Opening `popup.html` in a full tab needs no manifest change.
- **Single draft slot rejected** — one shared draft key would let an edit draft overwrite a new-API
  draft (or vice versa). A map keyed by target keeps both and lets reopen pick the newest valid one.
- **Restored-only form overwrote a newer edit** — after the clear fix, a second mounted form that
  had only restored the draft still flushed its stale snapshot on pagehide/unmount and could win
  the serialized write queue. Restoring no longer marks the form dirty, external saves with a
  newer edit timestamp make the other instance yield, and `saveCustomApiDraft` skips writes older
  than the stored draft's `updatedAt`; `AddApiForm.test.tsx` covers both edit orders.
- **Two mounted forms resurrected a cleared draft** — `SettingsView` keeps the Engines and
  Advanced panes mounted, so the engine-dropdown add form and the Manage Custom APIs add form can
  both target `new`. Saving or cancelling one cleared storage, then the other re-saved its stale
  snapshot on re-render/pagehide/unmount. The hook now observes `chrome.storage.onChanged` and
  stops autosaving when its target disappears from the draft map; `AddApiForm.test.tsx` mounts two
  forms and asserts the cleared draft stays gone.
- **Deep link initially stayed on Home** — the first implementation set `initialNav` but left
  `activeTab` on `home`, so `?panel=custom-api&draft=<target>` rendered Home and the Settings tab
  click cleared the nav. `activeTab` now initializes to `settings` when the link is present, and
  `src/popup/index.test.tsx` covers both the deep link and popup-reopen paths.
- **Debounce without flush rejected** — a pending timer dies with the popup; `pagehide` and unmount
  flush the latest snapshot so the last keystrokes survive an immediate focus loss.

## Decision

Popup forms whose input cannot be recreated cheaply must persist an in-progress draft to
`chrome.storage.local` under a centralized `STORAGE_KEYS` entry, keyed per form target, cleared on
save/cancel, and flushed on unload; when a form is likely to need cross-window copying, also offer
an "Open in tab" deep link that reuses the same draft and navigation props.
