# Story context

**Status:** Current as of 2026-12-27 (PR 1: shared core, pipeline integration, Studio project context; plus per-project directive and context span control).
**Scope:** how a user-authored "Story so far" note, per-project tone/style directive, and previous
pages' translated dialogue reach a translation request, which engines may receive them, and how
they are bounded. Live chapter sessions, reader-mode editing, select-to-add and promote-to-project
are PR 2 and are not implemented here.

## Why it exists

Manga dialogue depends on names, pronouns, relationships and events from earlier pages. Without
context, a model translates each page in isolation and drifts on names and tone. Story context is an
**opt-in, privacy-first** layer: it is off by default, only Custom API engines can receive it, and
only when that saved API explicitly enabled it.

## Layers and prompt format

A `StoryContextPayload` (`src/shared/storyContext.ts`) carries up to four layers:

| Layer | Source | v1 |
| --- | --- | --- |
| `manualNote` | User-authored "Story so far" note (Studio project `storyContext`) | Yes |
| `directive` | User-authored per-project tone/style directive (`storyContextDirective`) | Yes |
| `previousPages` | Translated dialogue from earlier pages in the same Studio project | Yes |
| `summary` | Rolling summary of earlier pages | Reserved for v2; normalized and budgeted when present |

The payload is serialized as an escaped `STORY_CONTEXT_JSON` block appended to the **user** message
after `SOURCE` and before `GLOSSARY_JSON`:

```text
SOURCE:
{"b0":"..."}

STORY_CONTEXT_JSON:
{"manual_note":"...","directive":"...","previous_pages":[{"page":1,"lines":["..."]}]}
END_STORY_CONTEXT_JSON
```

`directive` is user-authored tone/style guidance. It stays inside the untrusted
`STORY_CONTEXT_JSON` block (never the system prompt); `STORY_CONTEXT_PROMPT_RULES` tells the model
to apply it only to tone and style and that it never overrides the rules, the required JSON schema
or `GLOSSARY_JSON`.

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
- `STORY_CONTEXT_DIRECTIVE_MAX_TOKENS = 512`; the directive cap is
  `min(512, floor(effectiveBudget / 8))`.
- `MAX_STORY_CONTEXT_CHARS = 4000` for stored notes and summaries;
  `MAX_STORY_CONTEXT_DIRECTIVE_CHARS = 1000` for stored directives.
- Previous-pages window: hard caps of `30` pages, `8` lines per page and `200` characters per line.
  A project's `storyContextMaxPages` (1..30, default 30) and `storyContextLinesPerPage` (1..8,
  default 8) select a smaller span; pages are still chosen newest-first within the remaining token
  budget and emitted oldest-first.
- `STORY_CONTEXT_BUBBLE_RESERVE_TOKENS = 1024` and `STORY_CONTEXT_MIN_BUBBLE_HEADROOM_TOKENS = 64`
  keep room for the page's own bubbles.

`fitStoryContextToBudget(payload, { tokenBudget, maxTokens })` computes
`effectiveBudget = min(clamped tokenBudget, maxTokens)`, fits the manual note first, then the
directive, then the summary, then previous pages from the remainder. `dropped` reports the **deepest
layer reduced** in drop order `previous-pages → summary → directive → manual-note`, or `all` when
nothing fits. Because `tokenBudget` clamps to 512, callers with a tighter ceiling pass it as
`maxTokens`. `estimateStoryContextPromptTokens(payload)` returns the static-rules plus
`STORY_CONTEXT_JSON` estimate used by the Studio preview.

Inside `BaseLlmTranslationEngine.translate()` the engine snapshots story context before any await,
computes base prompt overhead without story context, and derives
`storyHeadroom = max(0, maxInputTokens - baseOverhead - 1024)`. The payload is fitted to
`min(storyContextTokenBudget, storyHeadroom)`. A drop-when-tight safety net then drops previous
pages, then the summary, then drops the directive while truncating the manual note, then drops all
story context if the prompt still leaves less than 64 tokens for bubbles or exceeds the context
window. The directive cap and the full `previous-pages → summary → directive → manual-note` drop
order are applied earlier by `fitStoryContextToBudget`. Glossary is never dropped. The kept payload
travels with every chunk and recovery request.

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

`CustomApiConfig` gains:

- `storyContextEnabled?: boolean` — default off; `normalizeCustomApiConfig` keeps it only when `true`.
- `contextWindow?: number` — clamped `2048..131072`; absent keeps the default 8192 window.
- `storyContextTokenBudget?: number` — clamped `512..65536`; absent keeps 8192.

`CustomApiEngine` derives `maxContextWindow`, `maxInputTokens` and the completion floor from an
explicit `contextWindow`: `reserve = min(4096, floor(window / 2))`,
`maxInputTokens = max(512, window - reserve - CHATML_FRAMING_TOKENS)`, floor `max(512, reserve)`.
The floor is capped by the request's remaining output space (`LlmRequestHints.maxAvailableOutput`)
so an oversized single segment cannot push input + output past the window. When `contextWindow` is
unset the historical 8192 / 4000 / 4096 defaults are preserved.

The popup exposes the opt-in checkbox, context window and story budget in `AddApiForm`'s advanced
section; `ApiManagerPanel` shows a "Story context" badge for opted-in APIs; `EngineSelectionPanel`
shows a `[Story context]` hint derived from the capability catalog.

## Studio project context flow

```mermaid
flowchart TD
    Project["ProjectFolder.storyContext / storyContextDirective<br>storyContextMaxPages / storyContextLinesPerPage"]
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

- `ProjectFolder` stores `storyContext`, `storyContextDirective`, `storyContextMaxPages`,
  `storyContextLinesPerPage` and `storyContextUpdatedAt`; `TranslationJob` stores
  `chapterScopeKey` and `chapterPageIndex` for PR 2. None adds a Dexie version bump.
- `projectStore.updateProjectStoryContext(projectId, text, options?)` normalizes the note (trim,
  control-character strip, 4000-char cap) and directive (1000-char cap), clamps the span to 1..30
  pages and 1..8 lines per page, stamps timestamps and notifies the project library. Omitting
  `options` leaves the stored directive and span untouched.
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
- `resolveStoryContextForJob(job, popupState)` returns `undefined` when the job is not in a project,
  no waterfall engine supports story context, or the project has no note, directive or previous
  pages. The budget is the largest configured budget among supporting engines; the span comes from
  the project row.
- `resolveStoryContextForStudioOcr(payload, popupState)` gates on the Studio-selected
  `payload.translationEngineId` when present, falling back to `popupState.activeEngineId` plus the
  fallback chain.
- `ProjectDetailsPane`'s Story context section edits the note, the "Tone / style directive", and the
  "Context span" selects (Previous pages 1..30, Lines per page 1..8). It shows the resolved token
  estimate `~N tokens` for the fitted payload (note + directive + previous pages) plus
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

## Privacy boundary

- Story context is sent only to Custom APIs whose saved config has `storyContextEnabled: true`.
- The payload contains the user's note, per-project directive, and already-translated previous
  dialogue; source text is never included.
- Studio notes, directives and span settings live in local IndexedDB
  (`projectFolders.storyContext*`); previous pages are derived from local `textBlocks`. No server
  stores them.
- Screen crops and pre-existing translations are excluded in v1; there is no backfill.

## Deferred to PR 2

Live chapter sessions (`chrome.storage.session` map keyed by `buildStoryContextKey`), chapter
detection, reader-mode context editor, popup `StoryContextPanel`, context-menu select-to-add,
promote-to-project, auto-summary, term suggestions and the `GET_STORY_CONTEXT` /
`SET_STORY_CONTEXT` / `GET_STORY_CONTEXT_PROJECTS` / `SET_CHAPTER_PROJECT` /
`CREATE_PROJECT_FROM_CHAPTER` / `CLEAR_STORY_CONTEXT_SESSION` handlers. The message types, session
storage key and shared helpers exist so PR 2 does not change the shared contract.
