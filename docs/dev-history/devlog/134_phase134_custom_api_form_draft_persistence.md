# Devlog 134: Custom API form draft persistence and Open in sidebar

- **Date:** 2026-12-27
- **Feature/Task:** KITE-58 — stop `AddApiForm` from losing every entered field when the extension popup closes on focus loss.
- **Status:** Completed on `workflow/20261227-customapi-form-draft/customapi-form-draft` (rebased onto `ac3b6cc9`; original base `bcc6750`; sidebar replacement in `77155b37`; Engines-pane save ordering fix in `1ef68d8e`).

## Objective

A user who clicks outside the popup to copy an API key, base URL, or model name must not have to
retype the Custom API form. Reopening the popup restores the in-progress draft, and the form can be
opened in the browser side panel where focus loss does not close it. Saving or cancelling in the
side panel clears the draft and closes the panel; validation failures keep the panel open with the
error and draft intact; a manual close leaves the autosaved draft for the next open.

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
   selection, the side panel deep-link build/parse helpers (`buildCustomApiSidePanelPath`,
   `parseCustomApiPanelLink`, `isSidePanelPath`), and the `OPEN_CUSTOM_API_SIDEPANEL_MESSAGE`
   runtime message constant. Writes are chained so two forms cannot drop each other's entries;
   malformed entries are dropped on read.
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
   The side panel deep link initializes `activeTab` to `settings` so
   `sidepanel.html?panel=custom-api&draft=<target>` lands on the form directly; an already-open side
   panel listens for `OPEN_CUSTOM_API_SIDEPANEL_MESSAGE` and remounts `SettingsView` with the new
   target. `SettingsView` and `ApiManagerPanel` accept optional initial pane/panel/draft-target
   props; `PopupApp` is exported for integration tests.
5. **Open in sidebar** — `manifest.json` adds the `sidePanel` permission and
   `side_panel.default_path: "sidepanel.html"` while keeping `action.default_popup: "popup.html"`.
   `sidepanel.html` loads the same popup app; `vite.config.ts` registers it as an entry. `AddApiForm`
   captures the browser window id on mount, preconfigures
   `chrome.sidePanel.setOptions({ path: 'sidepanel.html?panel=custom-api&draft=<target>', enabled: true })`,
   and calls `chrome.sidePanel.open({ windowId })` synchronously from the click handler before
   flushing the draft and messaging an already-open panel. The button is hidden inside the side
   panel; the side panel widens the 320px popup column to a centered 480px column. After a
   successful save or Cancel, the form clears its draft, waits for the popup-state write to finish,
   and closes the side panel with `chrome.sidePanel.close({ windowId })` (falling back to
   `window.close()`, then the API list). Both the Manage Custom APIs form and the Engines-pane form
   return the `updateState` write promise (`SettingsView` / `EngineSelectionPanel` type `updateState`
   as `void | Promise<void>`), so the panel never closes before `POPUP_STATE` is persisted.
   Validation failures keep the panel open with the error and draft intact; a manual close flushes
   the draft on `pagehide`/unmount so the next open restores it.
6. **Shared provider guard** — `isCustomApiProvider` exported from `src/shared/customApi.ts` with
   TSDoc and reused by `normalizeCustomApiConfig` and draft normalization.
7. **Docs** — `docs/architecture/frontend.md` Custom APIs section updated; this devlog.

## Evidence

**F2P reproduction (commit `c2212ce3`):** `npx vitest run src/popup/components/AddApiForm.test.tsx`
exited 1 on untouched code — after typing every field, unmounting, and remounting, the provider
select was `openai` instead of `openai-compatible`.

**Commands (2026-12-27, Node 22.23.5):**

- `npx vitest run src/popup/components/AddApiForm.test.tsx src/popup/services/customApiDraft.test.ts src/popup/components/ApiManagerPanel.test.tsx src/popup/components/SettingsView.test.tsx src/popup/components/EngineSelectionPanel.test.tsx src/shared/constants.test.ts src/shared/manifest.test.ts src/popup/index.test.tsx` — exit 0, 8 files / 74 tests passed.
- `npm test` — exit 0, 160 files / 1884 tests passed (24.23 s).
- `npm run build` — exit 0 (`tsc -b` + Vite build, built in 1.50 s); `dist/sidepanel.html` emitted and `dist/manifest.json` carries `side_panel.default_path: "sidepanel.html"`, the `sidePanel` permission, and `action.default_popup: "popup.html"`.
- `npm run lint` — exit 0, 0 errors, 80 warnings (pre-existing; touched files add none).
- `npm run docs:check` — exit 0: 860 undocumented symbols (baseline 880, delta −20), 0 shape violations, legacy `param-tag-missing` 123 occurrences on 122 symbols (baseline 122, new 0).
- `npm run docs:api` — exit 0, zero warnings.
- `npm run e2e` — exit 0, 3/3 passed (smoke-load 1.7 s, gg-translate 13.9 s, settings-matrix 32.6 s).
- Real Chrome 160 verification (`.workflow/verify-sidepanel.mjs`, 19/19 checks): popup shows "Open in sidebar" and no "Open in tab"; clicking it opens the real side panel at `sidepanel.html?panel=custom-api&draft=new` with the draft restored, widened layout, and button hidden; Save against a local mock OpenAI-compatible server persists the API, clears the draft, and closes the panel; popup reopens on Home; validation failure keeps the panel open with the error and draft intact; Cancel clears the draft and closes the panel; manual close leaves the draft autosaved and restores it on reopen; an already-open side panel switches to a new target from the popup.

**Engines-pane save ordering regression proof:** the new `PopupApp` test fails without the
`EngineSelectionPanel` return (`['close', 'set:start', 'set:done']`) and passes with it
(`['set:start', 'set:done', 'close']`).

**What the unit tests cover:** debounced write, `pagehide` flush, remount restore of all fields,
Cancel and successful-save clearing, per-target isolation, saved-key non-leakage, blank-draft
suppression, Open-in-sidebar path configuration/flush/open/message, side-panel button hiding,
side-panel save/cancel close + clear, Engines-pane save persisting `POPUP_STATE` before
`sidePanel.close`, validation failure keeping the panel open with the error and draft intact,
manual close keeping the draft autosaved, the `window.close()` fallback when
`chrome.sidePanel.close` is unavailable, malformed storage normalization, multi-form regression
tests (a second mounted form cannot resurrect a cleared draft, editing resumes autosave, clearing
another target keeps the new-API draft, a restored-only form cannot overwrite a newer edit, and the
later edit wins when both forms are edited), and `PopupApp` integration tests for popup-reopen
auto-open, the `sidepanel.html?panel=custom-api&draft=<target>` deep link, runtime-message
navigation of an already-open side panel, and staying on Home after save/cancel. They do not open a
real Chrome popup or side panel; the real-browser script above covers that path.

## Roadblocks

- **Side panel initially rejected** — `chrome.sidePanel` needs a `side_panel` manifest entry and the
  `sidePanel` permission; `manifest.json` was outside this lane's write scope and the extension had
  no side-panel UI. The user approved the manifest/build scope extension, so the escape hatch now
  opens the side panel instead of a full tab.
- **Side panel close API requires a window id** — `chrome.sidePanel.close({ windowId })` is Chrome
  141+ and needs a window id; `AddApiForm` captures it on mount via
  `chrome.tabs.query({ active: true, currentWindow: true })`, and falls back to `window.close()`
  (then the API list) when the API is unavailable or rejects.
- **Save could close the panel before the API persisted** — `PopupApp.updateState` now returns the
  queued storage-write promise; `ApiManagerPanel` returns it from `onSave`, and `AddApiForm` awaits
  it before closing the side panel.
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
- **Engines-pane form closed the side panel before persistence** — judge-pr round 5 found that
  `EngineSelectionPanel`'s `AddApiForm` `onSave` did not return `updateState`'s write promise, so
  the side panel could close before `POPUP_STATE` was written (after the draft was already
  cleared). `SettingsView` / `EngineSelectionPanel` now type `updateState` as
  `void | Promise<void>`, the Engines-pane `onSave` returns the write promise, and a `PopupApp`
  regression test asserts `chrome.storage.local.set` resolves before `chrome.sidePanel.close`.
- **Rebase onto `ac3b6cc9` (#119) conflicted in `docs/architecture/frontend.md`** — resolved by
  keeping both the Floating controls and Custom API drafts bullets; `SettingsView.tsx` and
  `SettingsView.test.tsx` auto-merged. Targeted tests, full suite, build, lint, docs gates, e2e,
  and the real Chrome sidebar verification were re-run clean after the rebase.

## Decision

Popup forms whose input cannot be recreated cheaply must persist an in-progress draft to
`chrome.storage.local` under a centralized `STORAGE_KEYS` entry, keyed per form target, cleared on
save/cancel, and flushed on unload; when a form is likely to need cross-window copying, offer an
"Open in sidebar" action that reuses the same draft and navigation props, keeps the popup as the
toolbar entry, and closes the side panel after save/cancel.
