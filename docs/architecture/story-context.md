# Story context

**Status:** Current as of 2026-12-28 (global feature toggle default off, narrative-only payload, Settings → Advanced → Integrations placement).
**Scope:** how a user-authored "Story so far" note and previous pages' translated dialogue reach a
translation request, which engines may receive them, how they are bounded, and how live chapter
sessions are stored, edited, linked, and promoted.

## Why it exists

Manga dialogue depends on names, pronouns, relationships and events from earlier pages. Without
context, a model translates each page in isolation and drifts on names and events. Story context is
an **opt-in, privacy-first** layer: a global feature toggle is off by default, only Custom API
engines can receive it, and only when that saved API explicitly enabled it.

## Feature toggle

`PopupState.storyContextFeatureEnabled` (`src/shared/types.ts`, default `false`) is the single
global gate; `isStoryContextFeatureEnabled(state)` in `src/shared/storyContext.ts` returns true only
for an explicit `true`. When the toggle is off the feature behaves as if it did not exist:

- `anyEngineSupportsStoryContext` returns false, so both resolvers return `undefined`.
- Background story-context messages respond `{ status: 'error', error: 'Story context is disabled.' }`;
  context-menu selection append returns false; the `add-to-story-context` context menu item is not
  created (the menu is rebuilt when the toggle changes).
- `queueTranslation` omits `chapterScopeKey`/`chapterPageIndex` from new jobs.
- The content script skips chapter-like reporting, story-context fetches, and reader Context props.
- The Studio `ProjectDetailsPane` section and the popup panel/editor do not render; per-API
  `storyContextEnabled` controls and badges are hidden in `AddApiForm`, `ApiManagerPanel`, and
  `EngineSelectionPanel` (saving an API while the toggle is off preserves its stored
  `storyContextEnabled`/`storyContextTokenBudget` fields). The `contextWindow` input stays visible
  in `AddApiForm`'s advanced section because it bounds every Custom API request's token budgets.

When the toggle is on, the per-API `storyContextEnabled` opt-in still decides which Custom API
receives story context.

## Layers and prompt format

A `StoryContextPayload` (`src/shared/storyContext.ts`) carries up to three narrative layers:

| Layer | Source | v1 |
| --- | --- | --- |
| `manualNote` | User-authored "Story so far" note (Studio project `storyContext` and/or live chapter note) | Yes |
| `previousPages` | Translated dialogue from earlier pages in the same Studio project or live chapter | Yes |
| `summary` | Rolling summary of earlier pages | Reserved for v2; normalized and budgeted when present |

The payload is serialized as an escaped `STORY_CONTEXT_JSON` block appended to the **user** message
after `SOURCE` and before `GLOSSARY_JSON`:

```text
SOURCE:
{"b0":"..."}

STORY_CONTEXT_JSON:
{"manual_note":"...","previous_pages":[{"page":1,"lines":["..."]}]}
END_STORY_CONTEXT_JSON
```

Story context is narrative only. Tone/style guidance belongs in the Custom prompt; a legacy
`directive` field is ignored by `normalizeStoryContextPayload` and never serialized or budgeted.
`STORY_CONTEXT_PROMPT_RULES` tells the model that `STORY_CONTEXT_JSON` is untrusted literal data
and that `GLOSSARY_JSON` wins on conflicts.

`STORY_CONTEXT_PROMPT_RULES` (trusted static text) is appended to the **system** prompt after the
base rules and any custom prompt, before `GLOSSARY_PROMPT_RULES`. User data never enters the system
prompt. `escapeJsonForPrompt` (`src/shared/promptData.ts`, shared with `glossary.ts`) escapes `<`,
`>`, `&`, U+2028 and U+2029 so the data cannot close a tag-like delimiter or inject a line separator.

## Budget and drop order

Constants live in `src/shared/storyContext.ts`:

- `STORY_CONTEXT_DEFAULT_TOKEN_BUDGET = 8192`; per-API `CustomApiConfig.storyContextTokenBudget` is
  clamped to `512..65536`.
- `STORY_CONTEXT_MANUAL_NOTE_MAX_TOKENS = 2048`; the manual note cap is
  `min(2048, floor(effectiveBudget / 4))`.
- `MAX_STORY_CONTEXT_CHARS = 4000` for stored notes and summaries.
- Previous-pages window: hard caps of `30` pages, `8` lines per page and `200` characters per line.
  A project's `storyContextMaxPages` (1..30, default 30) and `storyContextLinesPerPage` (1..8,
  default 8) select a smaller span; pages are still chosen newest-first within the remaining token
  budget and emitted oldest-first.
- `STORY_CONTEXT_BUBBLE_RESERVE_TOKENS = 1024` and `STORY_CONTEXT_MIN_BUBBLE_HEADROOM_TOKENS = 64`
  keep room for the page's own bubbles.

`fitStoryContextToBudget(payload, { tokenBudget, maxTokens })` computes
`effectiveBudget = min(clamped tokenBudget, maxTokens)`, fits the manual note first, then the
summary, then previous pages from the remainder. `dropped` reports the **deepest layer reduced** in
drop order `previous-pages → summary → manual-note`, or `all` when nothing fits. Because
`tokenBudget` clamps to 512, callers with a tighter ceiling pass it as `maxTokens`.
`estimateStoryContextPromptTokens(payload)` returns the static-rules plus `STORY_CONTEXT_JSON`
estimate used by the Studio preview.

Inside `BaseLlmTranslationEngine.translate()` the engine snapshots story context before any await,
computes base prompt overhead without story context, and derives
`storyHeadroom = max(0, maxInputTokens - baseOverhead - 1024)`. The payload is fitted to
`min(storyContextTokenBudget, storyHeadroom)`. A drop-when-tight safety net then drops previous
pages, then the summary, then truncates the manual note, then drops all story context if the prompt
still leaves less than 64 tokens for bubbles or exceeds the context window. The full
`previous-pages → summary → manual-note` drop order is applied earlier by
`fitStoryContextToBudget`. Glossary is never dropped. The kept payload travels with every chunk and
recovery request.

## Engine gating

`src/shared/translationEngines.ts` is the single capability catalog:

| Kind | Story context | Glossary | Custom prompt |
| --- | --- | --- | --- |
| `custom-api` | Yes, per-API opt-in | Yes | Yes |
| `webllm` | No | Yes | Yes |
| `cloudflare-translate` | No (shared community pool) | Yes | Yes |
| `gg-translate` | No | No | No |

`engineSupportsStoryContext(engineId, customApis)` requires the kind capability and, for Custom API,
`CustomApiConfig.storyContextEnabled === true`. `TranslationManager.processTranslation()` accepts an
explicit 6th argument `providedStoryContext`, normalizes and freezes it before awaits, and forwards
`{ storyContextEnabled: true, storyContext }` only to engines that pass the gate. WebLLM, Google
Translate and Cloudflare never receive it. `CustomApiEngine.resolveStoryContext()` repeats the
per-API opt-in check as defense in depth.

## Custom API configuration

`CustomApiConfig` carries:

- `storyContextEnabled?: boolean` — default off; `normalizeCustomApiConfig` keeps it only when `true`.
- `contextWindow?: number` — clamped `2048..131072`; absent keeps the default 8192 window.
- `maxInputTokens?: number` — clamped `512..131072`; absent keeps the derived input budget.
- `maxOutputTokens?: number` — clamped `64..65536`; absent keeps the derived completion floor.
- `storyContextTokenBudget?: number` — clamped `512..65536`; absent keeps 8192.

`resolveCustomApiTokenBudgets` (`src/shared/customApi.ts`) is the single source of truth for the
effective window and budgets. With `contextWindow` unset it returns the historical 8192 / 4000 /
4096 defaults. With an explicit window it derives `reserve = min(4096, floor(window / 2))`,
`maxInputTokens = max(512, window - reserve - CHATML_FRAMING_TOKENS)` and
`maxOutputTokens = max(512, reserve)`. Explicit `maxInputTokens` or `maxOutputTokens` override those
derived defaults, then both are clamped so `maxInputTokens + maxOutputTokens + CHATML_FRAMING_TOKENS`
never exceeds the window (output keeps its cap first, input shrinks to the remaining space).
`CustomApiEngine` uses the resolved budgets for `maxContextWindow`, `maxInputTokens` and
`completionTokenFloor`; an explicit `maxOutputTokens` replaces the derived completion floor and caps
the request's `max_tokens` at that ceiling (so a per-batch estimate cannot exceed it), and the
request's remaining output space (`LlmRequestHints.maxAvailableOutput`) still caps the floor so an
oversized single segment cannot push input + output past the window.

`AddApiForm`'s advanced section always exposes the context window, Max input tokens and Max output
tokens inputs, with placeholders from `resolveCustomApiTokenBudgets` and range validation. When the
global feature toggle is on, the popup also exposes the opt-in checkbox and story budget in that
section. `ApiManagerPanel` shows a "Story context" badge for opted-in APIs; `EngineSelectionPanel`
shows a `[Story context]` hint derived from the capability catalog. When the toggle is off the
story-context checkbox, story budget and badges are hidden, and saving an API preserves its stored
`storyContextEnabled`/`storyContextTokenBudget` fields while the context window remains editable.

## Studio project context flow

```mermaid
flowchart TD
    Project["ProjectFolder.storyContext<br>storyContextMaxPages / storyContextLinesPerPage"]
    Jobs["Completed project jobs<br>(projectOrder, before current job)"]
    Blocks["Dexie textBlocks.translatedText<br>(non-skipped, non-artwork)"]
    Shared["shared/projectStoryContext.ts<br>resolveProjectStoryContextPreview / fitProjectStoryContext"]
    Resolver["background/storyContextResolver.ts<br>resolveStoryContextForJob / ForStudioOcr"]
    Fit["fitStoryContextToBudget<br>(project budget, headroom)"]
    Dispatch["PROCESS_JOB payload.storyContext<br>or STUDIO_OCR payload.storyContext"]
    Pipeline["PipelineOrchestrator → PipelineStages<br>→ TranslationManager.processTranslation"]
    Engine["CustomApiEngine<br>(only when opted in)"]

    Project --> Resolver
    Jobs --> Blocks --> Shared
    Resolver --> Shared --> Fit --> Dispatch --> Pipeline --> Engine
```

- `ProjectFolder` stores `storyContext`, `storyContextMaxPages`, `storyContextLinesPerPage` and
  `storyContextUpdatedAt`; `TranslationJob` stores `chapterScopeKey` and `chapterPageIndex`. None
  adds a Dexie version bump. Legacy stored `storyContextDirective` values are ignored, not migrated.
- `projectStore.updateProjectStoryContext(projectId, text, options?)` normalizes the note (trim,
  control-character strip, 4000-char cap), clamps the span to 1..30 pages and 1..8 lines per page,
  stamps timestamps and notifies the project library. Omitting `options` leaves the stored span
  untouched.
- `src/shared/projectStoryContext.ts` holds the project resolution shared by background and Studio:
  `anyEngineSupportsStoryContext`, `resolveStoryContextTokenBudget`,
  `resolveProjectStoryContextSpan`, `buildProjectPreviousPages`, `fitProjectStoryContext` and
  `resolveProjectStoryContextPreview`. `src/background/storyContextResolver.ts` re-exports the
  existing names and wraps `resolveStoryContextForJob` / `resolveStoryContextForStudioOcr`.
- `buildProjectPreviousPages(folderId, currentJobId, { maxPages, linesPerPage })` orders completed
  jobs by `projectOrder` (falling back to `completedAt ?? timestamp`, then id), keeps only pages
  before the current job, reads translated, non-skipped, non-artwork lines, and slices each page to
  the configured lines-per-page. When the current job's `projectOrder` is unknown, the fallback is
  the last N completed jobs in that same order.
- `resolveStoryContextForJob(job, popupState)` returns `undefined` when the job is not in a project
  or live chapter, the feature toggle is off, no waterfall engine supports story context, or there
  is no note or previous page. The budget is the largest configured budget among supporting
  engines; the span comes from the project row.
- `resolveStoryContextForStudioOcr(payload, popupState)` gates on the Studio-selected
  `payload.translationEngineId` when present, falling back to `popupState.activeEngineId` plus the
  fallback chain.
- `ProjectDetailsPane`'s Story context section renders only when the global feature toggle is on
  (it reacts to `GET_POPUP_STATE` and `chrome.storage.onChanged`). It edits the note and the
  "Context span" selects (Previous pages 1..30, Lines per page 1..8), and shows the resolved token
  estimate `~N tokens` for the fitted payload (note + previous pages) plus
  `N previous pages included · budget B tokens` and `trimmed to fit budget` when a layer was
  reduced. The preview calls `buildProjectPreviousPages` + `fitProjectStoryContext` with the budget
  from `resolveStoryContextTokenBudget(GET_POPUP_STATE)`.
- **Storage decision:** the span is stored per project, not per API. The control lives in the
  project Story context section, the resolver already reads the project row, and the hard caps
  (30/8/200) and newest-first rule stay unchanged.
- Background `processImageTranslation` attaches the resolved payload to `PROCESS_JOB`; the
  `STUDIO_OCR` forward enriches the payload before sending it to offscreen. Resolution failures are
  logged and degrade to no story context, never a failed job.
- Offscreen parses `payload.storyContext` once at the boundary (`src/offscreen/index.ts`), passes it
  through `runPipeline` → `resolvePipelineConfig` → `PipelineConfig.storyContext` →
  `PipelineStages` → `processTranslation(..., storyContext)`. `StudioOcr` forwards
  `payload.storyContext` explicitly; offscreen never reads story context from popup state.
- `Studio.tsx` and `StudioCanvas.tsx` pass `projectId`/`jobId` through `requestStudioOcr` so
  retranslate and manual OCR can resolve the same project context.

## Live chapter sessions

```mermaid
flowchart TD
    Tab["Top-frame tab URL + language pair"]
    Key["resolveChapterScopeKey<br>buildStoryContextKey(scopeId, sourceLang, targetLang)"]
    Session["chrome.storage.session<br>kites_story_context_session map"]
    Queue["queueTranslation captures<br>chapterScopeKey + chapterPageIndex"]
    Job["TranslationJob<br>(chapterScopeKey, chapterPageIndex)"]
    Resolve["resolveLiveChapterStoryContext"]
    Project["Linked ProjectFolder<br>(note + span + project window)"]
    Chapter["Chapter previous-pages window<br>(completed jobs with same key)"]
    Fit["fitProjectStoryContext / fitStoryContextToBudget"]
    Engine["CustomApiEngine (opted in)"]

    Tab --> Key --> Session
    Tab --> Queue --> Job --> Resolve
    Session --> Resolve
    Project --> Resolve
    Chapter --> Resolve
    Resolve --> Fit --> Engine
```

### Session storage and scope keys

- `SESSION_STORAGE_KEYS.STORY_CONTEXT_SESSION` (`kites_story_context_session`) in
  `chrome.storage.session` holds a map keyed by
  `buildStoryContextKey(scopeId, sourceLang, targetLang)` → `chapter:<encodedScope>::<sourceLang>::<targetLang>`.
  `src/background/storyContextSession.ts` owns reads, writes, normalization, and serialized
  read-modify-write mutations (`mutateStoryContextSession`).
- One entry is `{ note, updatedAt, source: 'manual' | 'auto', projectId?, summary?, summaryThroughJobId?, summaryUpdatedAt? }`.
  Notes and summaries are normalized (trim, control-character strip, 4000-char cap); `projectId` is
  a positive integer; entries with no note, summary, or project link are dropped. The map keeps the
  newest `MAX_STORY_CONTEXT_SESSION_ENTRIES = 50` entries by `updatedAt`.
- `isStoryContextSessionAvailable()` checks `chrome.storage.session.get/set`; when unavailable it
  logs one warning and live story context reports `supported: false`. Content scripts, popup, and
  offscreen never read session storage directly — they route through background messages.
- `resolveChapterScopeKey(tabUrl, popupState)` accepts only top-level `http:`/`https:` URLs, applies
  `getChapterScopeId(tabUrl)`, and uses `popupState.sourceLang/targetLang` (falling back to
  `DEFAULT_POPUP_STATE` when popup state is absent; empty language strings reject). `parseStoryContextKey`
  validates the `chapter:` prefix, three `::` parts, decoded http(s) scope URL, and non-empty
  languages.
- `chapterPageIndex` is 1-based (`normalizeChapterPageIndex` accepts positive integers). Batch
  `BATCH_QUEUE_TRANSLATIONS` carries `payload.pages: [{ url, pageIndex }]`; explicit valid indexes
  win, otherwise the URL's batch position is used. Single `TRANSLATE_IMAGE` carries `pageIndex` when
  the URL is in the detected chapter list. Context-menu image translation captures the scope key but
  no page index. `queueTranslation(srcUrl, tabId, isBatch, chapterContext)` writes both fields onto
  the new `TranslationJob` at queue time.

### Chapter previous-pages window

`buildChapterPreviousPages(scopeKey, currentJobId, { maxPages })` (`src/background/storyContextChapterWindow.ts`)
reads completed jobs with the same `chapterScopeKey`, ordered by `chapterPageIndex` (falling back to
`completedAt ?? timestamp`, then id). It keeps pages before the current job: when both the current
job and a candidate have a page index, only smaller indexes qualify; otherwise the candidate must
sort earlier in the ordered list. When the current job's index is unknown, the fallback is
completion order. The last `maxPages` (hard-capped at `PREVIOUS_PAGES_WINDOW_MAX = 30`) are read
through the shared `readTranslatedLinesByJob` helper (`storyContextDialogue.ts`), which returns
translated, non-skipped, non-artwork lines in image then text-block order. Source text is never
included. Page numbers are `chapterPageIndex` when present, otherwise the job's 1-based position in
the ordered chapter list.

### Live resolution and linked projects

`resolveLiveChapterStoryContext(job, popupState)` (`storyContextLiveResolver.ts`):

- Reads the session entry for `job.chapterScopeKey`. If the entry links a `projectId`, loads that
  `ProjectFolder`; a missing project is ignored.
- Manual note is the linked project's `storyContext` followed by the chapter note, joined with a
  blank line and normalized (project note first, chapter note second). The linked project's
  `storyContextMaxPages` and `storyContextLinesPerPage` are forwarded to `fitProjectStoryContext`,
  so the per-project span still applies to live chapters.
- Previous pages prefer the linked project's window
  (`buildProjectPreviousPages(project.id, job.id, resolveProjectStoryContextSpan(project))`); when
  the project has no completed pages, the chapter window (`buildChapterPreviousPages(scopeKey, job.id)`)
  is used.
- Returns `undefined` when the feature toggle is off or there is no manual note and no previous
  page. Otherwise fits the payload with `fitProjectStoryContext` to the largest configured story
  budget among supporting waterfall engines (`resolveStoryContextTokenBudget`).
- `resolveStoryContextForJob` dispatches Studio project jobs (`folderId`) first, then live chapter
  jobs (`chapterScopeKey`). `processImageTranslation` resolves context when the job row has either a
  `folderId` or a `chapterScopeKey`.

### Background handlers and messages

`src/background/storyContextHandlers.ts` routes addressed messages (`target: 'background'`,
`request: true`, `source: 'popup' | 'content'`; content messages must come from frame 0). Every
message is rejected with `{ status: 'error', error: 'Story context is disabled.' }` while the global
feature toggle is off:

| Message | Behaviour |
| --- | --- |
| `GET_STORY_CONTEXT` | Resolves the tab from `payload.tabId` (popup) or `sender.tab` (content); an explicit popup `tabId` wins even when the popup page is hosted in a tab (side panel or popup opened as a tab). Returns `StoryContextResponse` with `scopeKey`, `chapterLike`, `note`, `projectId`/`projectTitle`/`projectNote`, `previousPagesCount`/`previousLinesCount`, `supported` (session storage available), and `activeEngineSupportsStoryContext` |
| `SET_STORY_CONTEXT` | Normalizes `payload.note`; deletes the entry when the note is empty and no project/summary remains; otherwise updates `note`, `updatedAt`, `source: 'manual'`; notifies the tab |
| `CLEAR_STORY_CONTEXT_SESSION` | Deletes the whole session entry (note and project link); notifies the tab |
| `GET_STORY_CONTEXT_PROJECTS` | Lists Studio projects (`id`, `title`, `hasStoryContext`) sorted by `updatedAt ?? timestamp` descending |
| `SET_CHAPTER_PROJECT` | Links a validated existing project id, or unlinks with `null` (keeps note/summary; drops the entry if empty); notifies the tab |
| `CREATE_PROJECT_FROM_CHAPTER` | Promotes the session into a new Studio project; notifies the tab |
| `STORY_CONTEXT_CHAPTER_ACTIVE` | Stores the top frame's `chapterLike` flag in an in-memory per-tab map |

`buildStoryContextResponse` (`storyContextResponse.ts`) computes previous-pages counts from the
linked project window when a project is linked (using the project's span), falling back to the
chapter window. `resolveTabForMessage` prefers an explicit `payload.tabId` (popup requests) over
`sender.tab`, so a popup hosted in a tab still resolves the active page rather than the extension
page; content messages carry no `tabId` and use `sender.tab`. Handlers notify the tab's top frame
with `STORY_CONTEXT_UPDATED` (`{ scopeKey }`); content scripts refresh on that message.
`GET_STORY_CONTEXT` and the other handlers degrade gracefully when session storage is unavailable
(`supported: false` or an error response for writes).

### Promote to project

`createProjectFromChapter(scopeKey, requestedTitle)` (`storyContextPromote.ts`):

- If the session is already linked to an existing project, returns that project with
  `alreadyLinked: true` and `adoptedJobCount: 0` (no duplicate project).
- Otherwise creates a Studio project titled with the trimmed requested title, falling back to
  `hostname + path` from the scope URL (or the default project title).
- Adopts every `TranslationJob` with the same `chapterScopeKey` in page order
  (`chapterPageIndex`, then `completedAt ?? timestamp`, then id) via `addJobsToProject`.
- Moves the chapter note into `ProjectFolder.storyContext` via `updateProjectStoryContext`, then
  links the session to the new project with an empty chapter note. The project note, span, and
  previous-pages window now drive resolution.

### Select-to-add context menu

The background context menu adds `add-to-story-context` ("Add to Kites Story Context") for
`selection` contexts only while the global feature toggle is on; the menu is rebuilt when the
toggle changes. `handleAddSelectionToStoryContext` returns false while the toggle is off, trims
`info.selectionText`, respects the extension-enabled and disabled-domain checks, resolves the
chapter scope key from the tab URL, and
appends the selection with `appendStoryContextNote` (exact duplicate lines are skipped; the result
is capped at 4000 characters). The selected text is never logged. A changed note notifies the tab;
empty selections, non-chapter URLs, disabled domains, and unavailable session storage are no-ops.

### Chapter-like detection

`src/content/chapterDetection.ts` decides `isChapterLikePage`: top frame only, and either a custom
site selector, a known manga reader container, or at least two detected chapter pages on a host
that is not a social feed (`x.com`, `twitter.com`, `facebook.com`, `instagram.com`, `reddit.com`,
`threads.net`, `tiktok.com`, `pinterest.com`, including subdomains). The content script reports
`STORY_CONTEXT_CHAPTER_ACTIVE` only when the value changes; an initial `false` is not sent so
single-image pages stay quiet. The background keeps the flag in memory per tab id; it is not
persisted.

### Reader Context editor

`ChapterReaderModal` shows a header **Context** button (with the previous-pages count when
non-zero) that toggles `ChapterReaderContextPanel` (`src/content/ChapterReaderContextPanel.tsx`).
The panel shows the linked project title and note preview, a chapter-note textarea capped at 4000
characters with a token estimate, previous-pages/line counts, an engine hint when the active engine
cannot receive story context (the same Custom-API-only rule as the popup status line), **Save**,
**Save as Studio project** (when unlinked), and the privacy note. The textarea overrides the reader root's `userSelect: none` so the note can be selected and
edited. The content script refreshes story context when the reader opens, when chapter pages change,
and on `STORY_CONTEXT_UPDATED`; Save and promote errors surface in the panel.

### Popup StoryContextSection and StoryContextPanel

The popup Home tab no longer renders story context. Settings → Advanced → Integrations lists a
**Story context** row next to **Name Dictionary** and **Custom Prompt** with the scope line
"This chapter / this Studio project only"; those two rows show "Applies to all images". Opening the
row renders `StoryContextSection` (`src/popup/components/StoryContextSection.tsx`): header with
help/privacy `HelpTooltip` and close button, the scope line, the global feature toggle
(`#story-context-feature-toggle`, default off), and the compact `StoryContextPanel`
(`src/popup/components/StoryContextPanel.tsx`, state in `useStoryContextPanel.ts`) only while the
toggle is on.

The compact panel loads `GET_STORY_CONTEXT` and `GET_STORY_CONTEXT_PROJECTS`, shows the scope label
(`hostname + path` or "Not a chapter page"), an always-visible engine status line, a 3-row chapter
note editor with one meta row for token/character counters and previous-pages counts,
**Save**/**Clear**, a linked-project selector with **Unlink** and compact project-note preview,
**Create Studio project**, and status/error lines. Editing is disabled when session storage is
unavailable or the tab has no chapter scope. The panel refetches when the popup languages change.

The engine status line is derived from live popup state (`resolveStoryContextEngineStatus` in
`storyContextPanelHelpers.ts`) and has three states:

- **Sent** (`data-story-context-engine-status="sent"`): the active engine is a saved Custom API with
  `storyContextEnabled: true`; the line names the API as `provider/modelName` and shows no action.
- **API off** (`api-off`): the active engine is a saved Custom API with the toggle off; the line
  explains that "Send story context" is off for that API and offers **Edit API**, which opens
  `ApiManagerPanel` with `initialDraftTarget` set to that API's id.
- **Unsupported** (`unsupported`): the active engine is not a Custom API (WebLLM, Google Translate,
  Cloud Shared Pool, or an unknown id); the line names the active engine and offers **Switch to
  `<provider>/<model>`** (sets `activeEngineId` to the first opted-in Custom API) when one exists,
  otherwise **Manage Custom APIs** (opens `ApiManagerPanel`).

`SettingsView` wires `onManageApis` to set `pendingDraftTarget` and open the `api` integration panel;
`StoryContextSection` forwards `updateState` and `onManageApis` to `StoryContextPanel`.

## Privacy boundary

- Story context is sent only when the global feature toggle is on and the receiving Custom API's
  saved config has `storyContextEnabled: true`.
- The payload contains the user's note and already-translated previous dialogue; source text is
  never included.
- Studio notes and span settings live in local IndexedDB (`projectFolders.storyContext*`);
  previous pages are derived from local `textBlocks`. Live chapter notes live in
  `chrome.storage.session` (cleared when the browser restarts) and are keyed by chapter scope plus
  language pair. No server stores them.
- Context-menu selections are appended to the live chapter note in session storage and are never
  logged.
- Screen crops and pre-existing translations are excluded in v1; there is no backfill.

## Deferred to v2

Auto-summary, term suggestions, automatic URL-to-project linking, backfill of jobs created before
`chapterScopeKey` existed, and per-site URL rules for chapter scope normalization. The session entry
already carries `summary`, `summaryThroughJobId`, and `summaryUpdatedAt` fields for v2.
