# Devlog 144: Story context responsive engine status

- **Date:** 2026-12-28
- **Feature/Task:** KITE-98 on base `7bbdc326` (PR against `main`).
- **Status:** Completed on a PR against `main`.

## Objective

Make the Story context UI state explicitly which engine receives the context, why it is not sent
when the active engine cannot receive it, and offer a direct action to fix it — without changing the
payload, resolvers, per-API storage, or the global feature-toggle default.

## Root causes

1. **No positive target.** `StoryContextPanel` rendered `popup.storyContext.engineHint` only when
   `!engineSupported`; an opted-in Custom API got no confirmation naming the API that receives the
   context.
2. **Passive, path-only hint.** The warning copy named a settings path the user was already inside
   ("Settings → Advanced → Integrations → Manage Custom APIs") and never named the active engine or
   the API whose toggle was off. It had no action.
3. **Stale snapshot preference.** `engineSupported` preferred
   `response.activeEngineSupportsStoryContext` from `GET_STORY_CONTEXT` over live popup state, so a
   status derived from it could lag an engine switch or API edit.
4. **No navigation path from the panel.** `StoryContextSection` only received `onClose`; it could
   not open `ApiManagerPanel` or a specific API's edit form.

## Implementation

1. **Status resolver** — `resolveStoryContextEngineStatus(activeEngineId, customApis, t)` in
   `src/popup/components/storyContextPanelHelpers.ts` returns `sent` (opted-in Custom API),
   `api-off` (saved Custom API with the toggle off/unset), or `unsupported` (non-Custom-API engine,
   with translated `catalog.engines.*` labels for Google Translate and Cloud Shared Pool, the model
   id for WebLLM, and the id or "Unknown engine" fallback). `unsupported` carries the first opted-in
   Custom API as a one-click switch target. API labels use `provider/modelName`, matching the engine
   picker.
2. **Always-visible status block** — `StoryContextPanel.tsx` renders the block after the scope label
   (also when session storage is unavailable), with `data-story-context-engine-status` set to the
   state. `sent` is a neutral card with a success check; `api-off` and `unsupported` use the warning
   palette. Actions: `api-off` → **Edit API** (`onManageApis(apiId)`); `unsupported` with an
   opted-in API → **Switch to `<api>`** (`updateState({ activeEngineId })`); otherwise **Manage
   Custom APIs** (`onManageApis()`). The old bottom `engineHint` warning is removed.
3. **Navigation wiring** — `StoryContextSection.tsx` accepts `onManageApis` and forwards
   `updateState` + `onManageApis` to the panel. `SettingsView.tsx` wires `onManageApis` to
   `setPendingDraftTarget(apiId ?? null); setOpenPanel('api')`, so Edit API opens that API's
   `AddApiForm` and Manage Custom APIs opens the API list.
4. **i18n** — `src/locales/{en,vi,zh-CN}.json` update `popup.storyContext.engineHint` to interpolate
   `{{engine}}`, add `engineStatusSent`, `engineStatusApiOff`, `actionEditApi`,
   `actionManageApis`, `actionSwitchApi`, and `unknownEngine`, and fix "Cloud Share Pool" to
   "Cloud Shared Pool" in both privacy notes (1314 leaf keys per catalog). The content reader
   `content.contextPanel.engineHint` already stated the Custom-API-only rule and is unchanged.
5. **Tests** — `storyContextPanelHelpers.test.ts` covers labels, unset flags, WebLLM ids, unknown
   and empty engines, and first opted-in API selection. `StoryContextPanel.test.tsx` covers the
   three states, action callbacks, immediate status update after switching, and the unavailable
   branch; `SettingsView.test.tsx` covers Manage Custom APIs, Edit API, and Switch to API wiring.
   `ChapterReaderModal.test.tsx` updates the pool-name expectation.
6. **Docs** — `docs/architecture/story-context.md` and `docs/architecture/frontend.md` describe the
   status states and actions; `docs/architecture/i18n.md` records 1314 leaf keys; `docs/fullplan.md`
   adds Phase 144.

## Evidence

- RED baseline `b287db95`: `npx vitest run src/popup/components/StoryContextPanel.test.tsx
  src/popup/components/SettingsView.test.tsx` → 15 failed / 28 passed.
- GREEN targeted: same command plus `storyContextPanelHelpers.test.ts`,
  `ChapterReaderModal.test.tsx`, and `i18nCatalogs.test.ts` → 5 files, 94 tests passed.
- `npm test`: 181 files, 4205 tests passed.
- `npm run lint`: 0 errors, 93 warnings.
- `npm run build`: exit 0.
- `npm run docs:check`: undocumented 784 (baseline 880, delta -96); shape violations 0; legacy
  param-tag-missing 118 on 117 symbols (new 0, removed 5).
- `npm run docs:api`: exit 0; HTML generated.
- `npm run e2e`: 3/3 passed (smoke-load 1.9s, gg-translate 14.0s, settings-matrix 32.5s).
- Renders: 8 PNGs at 320px (sent, api-off, unsupported, switch × light/dark) in
  `~/.capy/artifacts/captain-kites/renders/KITE-98/`; all inspected. The status block fits at 320px
  in both themes and the action buttons remain readable.

## Decision

The popup Story context status is derived from live popup state, not from the `GET_STORY_CONTEXT`
response snapshot, so switching the active engine updates the status immediately. Custom-API-only
delivery is communicated with a named target and a direct action in every state: Edit API for an
API with the toggle off, Switch to `<api>` when an opted-in API exists, and Manage Custom APIs
otherwise. The content reader keeps the same Custom-API-only rule in its hint.
