# Devlog 137: Story context span control and per-project directive

- **Date:** 2026-12-27
- **Feature/Task:** KITE-67 audit items #4 (per-project directive) and #5 (context span control) on base `d5f1ba93`.
- **Status:** Completed on `workflow/20261228-story-context-span-directive/story-context-span-directive` (draft PR against `main`).

## Objective

Let a Studio project choose how many previous pages and dialogue lines per page feed story context, and give each project a dedicated tone/style directive, while keeping the 30/8/200 hard caps, newest-first-within-budget rule, untrusted `STORY_CONTEXT_JSON` block and existing budget behavior intact.

## Root causes

1. **Window bounds were hard-coded.** `PREVIOUS_PAGES_WINDOW_MAX = 30`, `PREVIOUS_PAGES_LINES_PER_PAGE = 8` and `PREVIOUS_PAGES_MAX_LINE_CHARS = 200` lived only as constants in `src/shared/storyContext.ts`. `buildPreviousPagesWindow` and `buildProjectPreviousPages` already accepted options, but `resolveStoryContextForJob` never passed a span and no project field or UI exposed one.
2. **No dedicated per-project directive.** `ProjectFolder` stored only `storyContext`; tone/style guidance had to be mixed into the story note, and the global 250-char / per-API 4000-char `customPrompt` channels are not per project.
3. **Studio could not preview the resolved payload.** `ProjectDetailsPane` estimated only the note draft (`estimateTokenCount(storyContextDraft)`), and `buildProjectPreviousPages` lived in `src/background/storyContextResolver.ts`, so the Studio UI could not reuse the resolver's previous-pages logic without importing background code.

## Implementation

1. **Shared model** — `src/shared/storyContext.ts` adds `StoryContextPayload.directive`, `MAX_STORY_CONTEXT_DIRECTIVE_CHARS = 1000`, `STORY_CONTEXT_DIRECTIVE_MAX_TOKENS = 512`, `normalizeStoryContextDirective`, `clampStoryContextMaxPages` (1..30), `clampStoryContextLinesPerPage` (1..8) and exported `estimateStoryContextPromptTokens`. `buildStoryContextPrompt` serializes `directive` inside `STORY_CONTEXT_JSON`; `STORY_CONTEXT_PROMPT_RULES` states the directive is tone/style only and never overrides the rules, JSON schema or glossary. `fitStoryContextToBudget` fits manual note → directive → summary → previous pages and reports the deepest reduced layer in drop order `previous-pages → summary → directive → manual-note → all`. The rules text was compacted (241 tokens vs 236 before) so the existing tight-window test at `maxContextWindow: 600` still keeps the manual note without changing its threshold.
2. **Shared project resolver** — new `src/shared/projectStoryContext.ts` holds `anyEngineSupportsStoryContext`, `resolveStoryContextTokenBudget`, `resolveProjectStoryContextSpan`, `buildProjectPreviousPages` (now slicing lines per page), `fitProjectStoryContext` and `resolveProjectStoryContextPreview`. `src/background/storyContextResolver.ts` re-exports the existing names and wraps `resolveStoryContextForJob` / `resolveStoryContextForStudioOcr`; `resolveStoryContextForJob` reads the project row's span and directive and fits with the waterfall budget.
3. **Storage** — `ProjectFolder` gains `storyContextDirective`, `storyContextMaxPages` and `storyContextLinesPerPage` (no Dexie version bump). `projectStore.updateProjectStoryContext(projectId, text, options?)` normalizes the directive, clamps the span and leaves omitted fields untouched.
4. **Studio UI** — `ProjectDetailsPane` adds a "Tone / style directive" textarea, "Context span" selects (Previous pages 1..30, Lines per page 1..8), and a resolved token estimate `~N tokens` for the fitted payload (note + directive + previous pages) with `N previous pages included · budget B tokens` and `trimmed to fit budget` when a layer was reduced. The preview calls `buildProjectPreviousPages` + `fitProjectStoryContext` with the budget from `resolveStoryContextTokenBudget(GET_POPUP_STATE)` and reloads when `libraryRevision` changes.
5. **Tests** — `src/shared/storyContext.test.ts` (directive normalization, clamps, prompt serialization/escaping/rules, directive budget and drop order, token estimate), new `src/shared/projectStoryContext.test.ts` (span, preview, previous-pages span options), `src/background/storyContextResolver.test.ts` (directive + span through job and Studio OCR, directive-only project, clamping), `src/studio/state/projectStore.test.ts` (directive/span save, caps, note-only preservation), `src/studio/projects/ProjectDetailsPane.test.tsx` (directive/span controls, resolved estimate updates, library-revision reload, trimmed hint).
6. **Docs** — `docs/architecture/story-context.md`, `docs/architecture/frontend.md`, `docs/architecture/translation-waterfall.md`, `docs/development/known-limitations.md`, `docs/fullplan.md` (Phase 137), `PRIVACY.md`, and this devlog.

## Evidence

**Before/after (2026-12-27, base `d5f1ba93`, lane branch `workflow/20261228-story-context-span-directive/story-context-span-directive`):**

| Check | Before | After |
| --- | --- | --- |
| `npx vitest run src/shared/storyContext.test.ts src/shared/projectStoryContext.test.ts src/background/storyContextResolver.test.ts src/studio/state/projectStore.test.ts src/studio/projects/ProjectDetailsPane.test.tsx` | RED at `92961693`: 5 files failed, 23 failed / 64 passed (missing `projectStoryContext` module and directive/span exports; resolver ignored directive/span; UI had no controls) | 5 files, 95 tests passed |
| `npx vitest run src/offscreen/engines/translation/BaseLlmTranslationEngine.test.ts` + targeted suites | — | 6 files, 138 tests passed |
| `npm test` | — | 168 files, 2123 tests passed |
| `npm run lint` | — | 0 errors, 82 warnings (no new warnings in touched files) |
| `npm run build` | — | exit 0 |
| `npm run e2e` | — | 3/3 passed (smoke-load 8.1s, gg-translate 22.3s, settings-matrix 57.0s) |
| `npm run docs:check` | — | exit 0; undocumented symbols 852 (baseline 880, delta -28); docstring shape violations 0; legacy `param-tag-missing` 122 on 121 symbols (baseline 122, new 0, removed 1) |
| `npm run docs:api` | — | exit 0; HTML generated at `./docs/api` |

## Decision

Store the context span per project (`storyContextMaxPages`, `storyContextLinesPerPage`) rather than per API: the control lives in the project Story context section, the resolver already reads the project row, and the 30/8/200 hard caps and newest-first rule stay unchanged. Keep the directive in the untrusted `STORY_CONTEXT_JSON` block (never the system prompt) with its own `min(512, floor(budget/8))` cap. `fitStoryContextToBudget` applies the full `previous-pages → summary → directive → manual-note` drop order; the engine's existing drop-when-tight safety net drops the directive with the manual-note truncation step, and no pipeline file changed, so no fresh WebLLM translation-gate receipt is required.

## Roadblocks

Judge-pr round 1 rejected on one concrete defect: the previous-pages effect in `ProjectDetailsPane` omitted `libraryRevision`, so adding or removing pages from the pane's own Add Pages flow left the preview stale. Fixed by adding `libraryRevision` to the effect dependencies, sorting previous pages by page before slicing in `fitProjectStoryContext`, and adding a regression test that bumps the library revision and asserts the page count and token estimate update. The prompt rules were compacted rather than raising the existing tight-window test threshold; the engine safety net was left untouched to avoid a pipeline fingerprint change and a new WebLLM matrix receipt.
