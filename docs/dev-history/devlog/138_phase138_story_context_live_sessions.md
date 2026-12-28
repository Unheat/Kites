# Devlog 138: Story context v1 PR 2 — live chapter sessions, reader editor, select-to-add, promote-to-project

- **Date:** 2026-12-28
- **Feature/Task:** KITE-52 PR 2 — live chapter sessions in `chrome.storage.session`, background handlers, queue-time chapter key capture, chapter previous-pages window, reader Context editor, popup `StoryContextPanel`, context-menu select-to-add, promote-to-project, linked project merge, tests and docs.
- **Status:** Completed on `workflow/20261228-share-context-v1-pr2/share-context-v1-pr2` (rebased onto `f58b590f`; draft PR against `main`).

## Objective

Make story context usable while reading a live chapter: a chapter note and previous translated pages resolve for live jobs, the reader and popup can edit/link/promote the session, selected text can be appended from the context menu, and a live chapter can become a Studio project without losing its note or jobs. No LLM calls; v2 auto-summary and term suggestions stay out of scope.

## Root causes

1. **PR 1 stopped at Studio projects.** `TranslationJob.chapterScopeKey`/`chapterPageIndex` existed but `queueTranslation` never wrote them, `resolveStoryContextForJob` returned `undefined` for jobs without `folderId`, and the seven declared story-context message types had no background handler.
2. **No live session store.** `SESSION_STORAGE_KEYS.STORY_CONTEXT_SESSION` was declared but no module owned the `chrome.storage.session` map, its normalization/caps, or serialized mutations.
3. **No live UI.** `ChapterReaderModal` had no Context editor, the popup Home tab had no story-context panel, and there was no context-menu item or promote flow.
4. **Popup tab resolution assumed a popup window.** `resolveTabForMessage` preferred `sender.tab`; when the popup page is hosted in a tab (side panel or popup opened as a tab), `sender.tab` is the extension page, so `GET_STORY_CONTEXT` resolved a `chrome-extension://` URL and returned no scope. Found during the manual browser check; fixed by preferring an explicit `payload.tabId` for popup requests.
5. **Chapter-like detection was missing.** Nothing reported whether the top frame looked like a chapter reader, so the popup could not distinguish a chapter page from a single-image page.

## Implementation

1. **Session store** — `src/background/storyContextSession.ts`: `StoryContextSessionEntry`/`StoryContextSessionMap`, `normalizeStoryContextSessionEntry` (4000-char note/summary, positive integer `projectId`, finite `updatedAt`, manual/auto source, drops empty entries), `normalizeStoryContextSessionMap` (keeps newest `MAX_STORY_CONTEXT_SESSION_ENTRIES = 50`), `isStoryContextSessionAvailable` (one warning when `chrome.storage.session` is missing), `readStoryContextSessionMap`, `writeStoryContextSessionMap`, and serialized `mutateStoryContextSession`.
2. **Scope and page indexes** — `src/background/storyContextScope.ts`: `parseStoryContextKey`, `resolveChapterScopeKey` (top-level http(s) URL, `getChapterScopeId`, popup languages with `DEFAULT_POPUP_STATE` fallback, empty languages reject), `normalizeChapterPageIndex` (1-based), `buildBatchPageIndexMap` (explicit `pages` entries win, batch order fallback), and the in-memory per-tab `chapterLike` map.
3. **Dialogue and windows** — `src/background/storyContextDialogue.ts` extracts the shared Dexie `images`/`textBlocks` reader (translated, non-skipped, non-artwork lines in image then block order). `storyContextChapterWindow.ts` builds the live chapter window from completed jobs with the same `chapterScopeKey`, ordered by `chapterPageIndex` then completion time/id, excluding the current job and pages at/after it, capped at 30 pages. Project windows use `src/shared/projectStoryContext.ts` (PR #128).
4. **Live resolver and budget** — `storyContextLiveResolver.ts` merges the linked project note (first) with the chapter note, forwards the linked project directive and span, prefers the project previous-pages window and falls back to the chapter window, and fits with `fitProjectStoryContext` to `resolveStoryContextTokenBudget` (largest budget among supporting waterfall engines). After rebasing onto `f58b590f`, project window/budget/directive/span helpers come from `src/shared/projectStoryContext.ts` (PR #128); the duplicate background budget/project-window modules were removed. `storyContextResolver.ts` dispatches `folderId` first, then `chapterScopeKey`; `processImageTranslation` resolves when either is present.
5. **Background handlers** — `storyContextSessionHandlers.ts` implements `GET_STORY_CONTEXT`, `SET_STORY_CONTEXT`, `CLEAR_STORY_CONTEXT_SESSION`, `GET_STORY_CONTEXT_PROJECTS`, `SET_CHAPTER_PROJECT`, and `STORY_CONTEXT_CHAPTER_ACTIVE`; `storyContextHandlers.ts` routes addressed messages (popup/content, content frame 0 only), implements `CREATE_PROJECT_FROM_CHAPTER` and `handleAddSelectionToStoryContext`, and notifies tabs with `STORY_CONTEXT_UPDATED`. `storyContextResponse.ts` builds responses and resolves tabs (`payload.tabId` wins for popup; `sender.tab` for content).
6. **Queue-time capture** — `src/background/index.ts` captures `chapterScopeKey` on `TRANSLATE_IMAGE`, `BATCH_QUEUE_TRANSLATIONS`, and context-menu image translation; `chapterPageIndex` comes from `message.pageIndex` or `payload.pages` (batch order fallback). `queueTranslation` writes both fields onto the new `TranslationJob`. The `add-to-story-context` context-menu item is registered for `selection` contexts.
7. **Promote** — `storyContextPromote.ts` creates a Studio project (requested title or `hostname + path` fallback), adopts every job with the same `chapterScopeKey` in page order via `addJobsToProject`, moves the chapter note into `ProjectFolder.storyContext`, links the session with an empty note, and returns `{ projectId, title, adoptedJobCount, alreadyLinked }`; an already-linked session returns the existing project without duplicating it.
8. **Chapter detection and content wiring** — `src/content/chapterDetection.ts` (`SOCIAL_FEED_HOSTS`, `isSocialFeedHost`, `isChapterLikePage`: top frame + custom selector/reader container/2+ pages on a non-social host); `src/content/storyContextClient.ts` (addressed messages + `STORY_CONTEXT_UPDATED` subscription); `src/content/index.tsx` reports chapter-like changes, sends `pages`/`pageIndex`, refreshes reader state on open/pages/update, and wires Save/promote.
9. **Reader editor** — `ChapterReaderModal` adds a **Context** header button (with previous-pages count) and `ChapterReaderContextPanel` (`ChapterReaderContextPanel.tsx`, styles in `chapterReaderContextStyles.ts`): linked project title/note preview, note textarea with `userSelect: text` override, token/char counters, previous-pages/line counts, engine hint, Save, Save as Studio project, privacy note.
10. **Popup panel** — `StoryContextPanel.tsx` + `useStoryContextPanel.ts` + `StoryContextNoteEditor.tsx` + `StoryContextProjectSection.tsx` + `storyContextPanelHelpers.ts`: scope label, note editor, Save/Clear, previous-pages indicator, linked-project selector/Unlink/project-note preview, Create Studio project from this chapter, engine hint, privacy note; `src/popup/index.tsx` captures active tab id/title/url and renders the panel on Home.
11. **Docs** — updated `docs/architecture/story-context.md`, `content-script-and-media.md`, `frontend.md`, `docs/development/known-limitations.md`, `workarounds.md` §18, `docs/README.md`, `docs/fullplan.md` (Phase 138), and this devlog.

## Evidence

**RED checkpoint:** `8fc79bce` `test: add reproducer for story context live sessions` — 9 test files failed, 8 tests failed / 39 passed before implementation.

**Unit and build (2026-12-28, Node 22.23.5):**

- Targeted suites after rebase onto `f58b590f`: 10 files / 155 tests passed (`storyContextSession`, `storyContextHandlers`, `storyContextResolver`, `storyContextDispatch`, `projectStoryContext`, `storyContext`, `ProjectDetailsPane`, `ChapterReaderModal`, `StoryContextPanel`, `popup/index`), including a new live-resolution test that forwards the linked project directive and span.
- `npm test` — 173 files / 2189 tests passed (default workers; includes #128 tests and the new live directive/span test).
- `npm run lint` — exit 0, 0 errors, 87 warnings (no new errors; new `react(set-state-in-effect)` warnings are warnings only).
- `npm run build` — exit 0 (`tsc -b` + Vite build).
- `npm run docs:check` — exit 0: 852 undocumented symbols (baseline 880, delta −28), 0 docstring shape violations, legacy `param-tag-missing` 122 occurrences on 121 symbols (baseline 122, new 0, removed 1).
- `npm run docs:api` — exit 0, zero warnings.

**Browser e2e:** `npm run e2e` core suite after rebase — 3/3 passed (`smoke-load` 2.3s, `gg-translate` 14.3s, `settings-matrix` 43.2s) using the cached `test/model/.chrome-profile` clone.

**Translation gate:** `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2` produced `/tmp/kites-matrix-gate.json` (11 combos, 2 repeats; e.g. `auto-en-zh` 0/36, `auto-vi-zh` 7/36, `fr-en-fr` 7/36, `short-vi-zh` 6/16). A concurrent lane overwrote the shared `/tmp/kites-matrix-gate.json` path before recording, so the receipt was recorded from `/tmp/kites-matrix-gate-pr2.json`, an aggregate reconstructed from this run's per-repeat stdout (same per-combo totals). `node scripts/translation-gate.mjs --record --from /tmp/kites-matrix-gate-pr2.json --repeats 2 --label gate` wrote `docs/dev-history/receipts/translation-gate/latest.json` (fingerprint `2bf1e90e5b30` over 37 files); `node scripts/translation-gate.mjs --base origin/main` reports "no pipeline files changed, nothing to prove" because `PIPELINE_PATHS` omits the background resolver and shared story-context files. Story context is off for WebLLM, so the matrix is expected to match the baseline.

**Manual browser check (one-off script under `~/.capy/work`, not committed; local two-page fixture, built extension):**

- Reader pill visible; reader header showed `Page 1 / 2` and `Context (1)`; Context panel opened with `userSelect: text` / `webkitUserSelect: text`, "Previous pages: 1 pages / 1 lines will be included", engine hint, Save, Save as Studio project, privacy note.
- Save persisted `Reader note: Hero is a knight.` to `chrome.storage.session` under the chapter key.
- Save as Studio project created project id 1 (`Manual story context fixture`), moved the note into `ProjectFolder.storyContext`, adopted the seeded job (`folderId` 1), cleared the chapter note, linked the session, and the panel switched to "Linked Studio project" with the note preview and hid the create button.
- Popup Home panel resolved the fixture tab (`127.0.0.1/reader/chapter`), showed the linked project, project note preview, and previous-pages count; Save persisted `Popup chapter note: Villain is a duke.`; Clear deleted the session entry.
- `chrome.contextMenus.update('add-to-story-context', ...)` succeeded (item exists), no context-menu setup warnings, no console errors.
- Screenshots inspected: `/tmp/kites-manual-story-context/reader-context-panel.png` and `/tmp/kites-manual-story-context/popup-story-context.png`.

**Judge-pr review:** accepted all five rubric checks before the rebase; the rebase resolution (reusing `shared/projectStoryContext.ts` and forwarding the linked project directive/span) is covered by the new live-resolution test and the post-rebase verification above.

## Roadblocks

- **Rebase onto `f58b590f` (#128).** #128 moved project window/budget/directive/span helpers into `src/shared/projectStoryContext.ts` and added `ProjectFolder.storyContextDirective`/`storyContextMaxPages`/`storyContextLinesPerPage`. The duplicate background `storyContextBudget.ts` and `storyContextProjectWindow.ts` modules were removed; `storyContextLiveResolver.ts` now uses `fitProjectStoryContext` and forwards the linked project directive/span, and `storyContextResponse.ts` uses the project span for previous-pages counts. Docs were merged to keep both features and the devlog was renumbered 138 (137 belongs to #128).

## Decision

- The background service worker is the single owner of live chapter sessions in `chrome.storage.session`; content scripts, popup, and offscreen route through addressed messages and never read session storage directly.
- Live chapter identity is `buildStoryContextKey(getChapterScopeId(top-level tab URL), sourceLang, targetLang)`; `chapterScopeKey` and 1-based `chapterPageIndex` are captured at queue time so previous-pages windows work without backfill.
- A linked Studio project contributes its note first, then the chapter note; its previous-pages window is preferred and the chapter window is the fallback. Linking is explicit only; promote moves the chapter note into the project and links the session with an empty chapter note.
- Popup requests resolve the active tab from `payload.tabId` even when the popup page is hosted in a tab; content requests use `sender.tab`.
- No LLM calls, no auto-summary/term suggestions, no `translatedRegistry`/`chapterExporter` rewiring, and no changes to `manifest.json`, `package.json`, `scripts/`, `.github/`, `worker/`, `AGENTS.md`, or `.agents/`. `PRIVACY.md` is outside `owns` and already documents story-context privacy from #117.
