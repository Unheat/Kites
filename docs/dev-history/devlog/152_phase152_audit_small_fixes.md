# Devlog 152: Audit small fixes — batch scan failure, context window visibility, font face removal, tab cleanup

- **Date:** 2026-12-29
- **Feature/Task:** KITE-120 on base `a8cab618` (rebased from `bbba17263`; PR against `main`).
- **Status:** Completed on a PR against `main`.

## Objective

Close four small findings from the KITE-114 and KITE-115 pre-release audits without widening scope:
surface a failed Batch-panel scan, keep the Custom API context window editable regardless of the
Story context feature toggle, unregister deleted library fonts from `document.fonts`, and clear the
background per-tab chapter-like flag when a tab closes.

## Root causes

1. **Silent batch scan failure.** `BatchScanPanel.scanPages()` caught a rejected
   `SCAN_CHAPTER_PAGES` sendMessage (stale tab, restricted page, missing content script) with only
   `console.warn`; `pageItems` stayed empty and the panel rendered the misleading "No Comic Panels
   Detected" empty state. `popup.batch.status` had no scan-failed key.
2. **Context window gated by an unrelated feature.** `AddApiForm` nested the context-window input,
   its validation, and `effectiveContextWindow` inside `storyContextFeatureEnabled`, while
   `resolveCustomApiTokenBudgets` uses `contextWindow` to bound `maxInputTokens`/`maxOutputTokens`
   for every Custom API request. With the toggle off, a typed max input/output could be silently
   clamped by a window the user could not edit.
3. **Deleted font face stayed registered.** `registerFontFace()` added a `FontFace` to
   `document.fonts` and recorded only the family in `registeredFamilies`; `deleteFont()` removed the
   DB row and family but never called `document.fonts.delete(face)`, so the deleted font kept
   rendering until reload and re-importing the same family added a duplicate face.
4. **Per-tab chapter-like map never cleared.** `clearChapterLikeForTab()` existed but only tests
   called it; the background entry point registered no `chrome.tabs.onRemoved` listener, so
   `chapterLikeByTab` accumulated entries for the service worker's lifetime.

## Implementation

1. **Batch panel** — `scanPages` catch now calls `setStatusMessage(t('popup.batch.status.scanFailed'))`
   and includes `t` in the callback dependencies. Added `popup.batch.status.scanFailed`
   ("Could not scan this page. Reload the tab and try again.") to all eight catalogs
   (`en`, `vi`, `zh-CN`, `ja`, `ko`, `es`, `pt-BR`, `id`), bringing each catalog to 1325 leaf keys.
2. **Custom API form** — `effectiveContextWindow` and `parsedContextWindow` always derive from the
   form's `contextWindow` state; the `#custom-api-context-window` input moved out of the
   `storyContextFeatureEnabled` block into the always-visible advanced token section; saving always
   includes `contextWindow` when present while `storyContextEnabled` and `storyContextTokenBudget`
   remain gated and preserved when the toggle is off. The input also clears a stale validation error
   on edit, matching the token-limit inputs.
3. **Font library** — added `registeredFaces = new Map<string, FontFace>()`; `registerFontFace()`
   stores the face, and `deleteFont()` calls `document.fonts.delete(face)` and removes the map entry
   before clearing the family so the family can register again.
4. **Background tab cleanup** — added `registerChapterLikeTabCleanup(api = globalThis.chrome ?? {})`
   in `storyContextScope.ts` (mirroring the `registerReadingCommands` pattern), which registers
   `chrome.tabs.onRemoved` to call `clearChapterLikeForTab(tabId)` and returns whether registration
   succeeded. `src/background/index.ts` calls it next to `registerReadingCommands()`.
5. **Docs** — updated `docs/architecture/story-context.md` (context window always visible; only
   checkbox/story budget gated), `docs/architecture/font-library.md` (`deleteFont` unregisters the
   face), `docs/architecture/frontend.md` (Custom APIs, Batch panel, background tab cleanup),
   `docs/architecture/i18n.md` (1325 leaf keys), and `docs/fullplan.md` (Phase 152). Devlog 143 is
   append-only per `docs/doc_guide.md`, so its superseded "hides context window" rationale is
   replaced by this entry and the updated architecture doc rather than edited in place.

## Evidence

- RED baseline `602bb9d8`: targeted run on untouched code
  `npx vitest run src/popup/components/BatchScanPanel.test.tsx src/popup/components/AddApiForm.test.tsx src/shared/fontLibrary.test.ts src/background/storyContextSession.test.ts`
  → 4 files failed, 7 tests failed / 100 passed (scan-failed message absent; context window null with
  toggle off in 3 tests; `document.fonts.delete` not called; `registerChapterLikeTabCleanup` missing
  in 2 tests).
- GREEN targeted: the 4 files plus `src/locales/i18nCatalogs.test.ts` and `src/offscreen/engines/translation/CustomApiEngine.test.ts` → 6 files, 179 tests passed.
- `npm test` (rebased onto `a8cab618` with AI SDK v7 deps): 186 files, 4371 tests passed.
- `npm run lint`: 0 errors, 93 warnings.
- `npm run docs:check`: exit 0 (undocumented symbols 794 vs baseline 880; docstring shape violations
  0; legacy param-tag-missing 118 occurrences on 117 symbols, new 0).
- `npm run build`: exit 0.
- `npm run docs:api`: exit 0, zero warnings.
- Manual browser/Studio click-through was not run in this lane; unit tests cover the changed UI and
  the PR checklist marks manual testing as not run.
- Rebased onto `a8cab618` after PR #164 merged devlog 149; renumbered from 149 to 152 (KITE-117 takes
  150, KITE-119 takes 151).
