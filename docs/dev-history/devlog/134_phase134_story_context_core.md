# Devlog 134: Story context v1 core — shared model, pipeline integration, Studio project context, Custom API opt-in

- **Date:** 2026-12-27
- **Feature/Task:** KITE-52 PR 1 — shared story-context core, prompt/budget integration, Studio project "Story so far" note and previous-pages resolver, per-API Custom API opt-in and `contextWindow`, popup/Studio UI, tests and docs.
- **Status:** Completed on `workflow/20261227-share-context-v1-core/share-context-v1-core` (draft PR against `main`).

## Objective

Let a user give a Custom API translation request a bounded "Story so far" note and translated dialogue from earlier pages of the same Studio project, while keeping story context off by default, excluded from WebLLM/Google Translate/Cloudflare, and unable to overflow the model window. Live chapter sessions, reader-mode editing, select-to-add and promote-to-project stay in PR 2.

## Root causes

1. **No context channel in the engine.** `BaseLlmTranslationEngine.translate()` snapshotted only glossary and custom prompt; `buildJsonMessages` appended only `GLOSSARY_JSON`; `CustomApiEngine` hard-coded `maxContextWindow = 8192` with no per-API window or story budget.
2. **No Studio project context.** `ProjectFolder` had no note field, `StudioOcrPayload` carried no project/job identity, and `processImageTranslation` / `STUDIO_OCR` forwarding had no story-context resolution.
3. **No engine capability catalog.** Engine support was spread across `TranslationManager.initializeEngine`, `normalizePopupState.isSupportedEngine`, `ModelRegistry` and `EngineSelectionPanel`, so a new per-engine capability had no single source of truth.
4. **Stale docs.** `content-script-and-media.md` and `fullplan.md` claimed `getChapterScopeId` was the canonical chapter scope resolver wired across the Reader modal, ZIP exporter and Stack hub; it has zero production callers (only `siteRules.test.ts`).
5. **Independent plan review rejected the first plan.** The judge-plan subagent flagged five gaps: the initial RED test contradicted the binding clamp/drop rules; Studio OCR gating ignored `payload.translationEngineId`; explicit `contextWindow` budgets left no ChatML framing slack and could let the completion floor exceed remaining output space; missing dispatch/AddApiForm/measurement/e2e tests; and `MAX_STORY_CONTEXT_CHARS` 8000 vs spec 4000 plus catalog migration and `GET_POPUP_STATE` addressing.

## Implementation

1. **Shared core** — `src/shared/storyContext.ts`: constants (8192 default budget, 512..65536 clamp, 2048 manual cap, 4000 chars, 30/8/200 previous-pages window, 64 min bubble headroom, 1024 bubble reserve, 50 session entries), `normalizeStoryContextNote`, `normalizeStoryContextPayload` (validate/cap/deep-freeze), `getEnabledStoryContext`, `buildStoryContextPrompt` (escaped `STORY_CONTEXT_JSON`), `STORY_CONTEXT_PROMPT_RULES`, `truncateStoryContextToTokens`, `buildStoryContextKey`, `buildPreviousPagesWindow`, `appendStoryContextNote`, `fitStoryContextToBudget`. `src/shared/promptData.ts` exports `escapeJsonForPrompt`, reused by `glossary.ts`.
2. **Budget rule** — `fitStoryContextToBudget` uses `effectiveBudget = min(clamped tokenBudget, maxTokens)`, manual cap `min(2048, floor(budget/4))`, then summary and previous pages from the remainder. `dropped` reports the deepest layer reduced in drop order `previous-pages → summary → manual-note`, or `all` when nothing fits. `tokenBudget` clamps to 512, so tight-ceiling tests pass `maxTokens`.
3. **Engine catalog** — `src/shared/translationEngines.ts`: `TRANSLATION_ENGINE_CAPABILITIES` (custom-api supports story context; webllm/cloudflare/gg-translate do not), `resolveTranslationEngineKind`, `getTranslationEngineCapability`, `engineSupportsStoryContext` (custom-api requires `storyContextEnabled === true`). `normalizePopupState.isSupportedEngine`, `ModelRegistry.getAvailableEngines`, and `EngineSelectionPanel` now derive kinds/labels/hints from the catalog.
4. **Config and window** — `CustomApiConfig` gains `storyContextEnabled?`, `contextWindow?`, `storyContextTokenBudget?`; `normalizeCustomApiConfig` keeps `storyContextEnabled` only when true and clamps the two numbers. `CustomApiEngine` derives `maxContextWindow`, `maxInputTokens = max(512, window - reserve - CHATML_FRAMING_TOKENS)` and the completion floor from explicit `contextWindow`; `LlmRequestHints.maxAvailableOutput` caps the floor by the request's remaining output space. Unset keeps 8192/4000/4096.
5. **Prompt and drop-when-tight** — `BaseLlmTranslationEngine` snapshots story context before awaits, computes base overhead without story, fits to `min(storyContextTokenBudget, max(0, maxInputTokens - baseOverhead - 1024))`, adds `STORY_CONTEXT_PROMPT_RULES` to the system prompt and `STORY_CONTEXT_JSON` to the user message after `SOURCE` before `GLOSSARY_JSON`, reuses the kept payload for chunks and recovery, and drops previous pages → summary → truncates manual → drops all when the prompt leaves under 64 bubble tokens. Glossary is never dropped.
6. **Waterfall and pipeline** — `TranslationManager.processTranslation` takes an explicit 6th `providedStoryContext`, normalizes/freezes it before awaits, and forwards `{ storyContextEnabled: true, storyContext }` only to engines passing the catalog gate. `StudioOcr` forwards `payload.storyContext` explicitly; `PipelineOrchestrator` → `resolvePipelineConfig` → `PipelineConfig.storyContext` → `PipelineStages` → `processTranslation`; `src/offscreen/index.ts` parses `payload.storyContext` once at the boundary.
7. **Studio project context** — `ProjectFolder.storyContext/storyContextUpdatedAt`, `TranslationJob.chapterScopeKey/chapterPageIndex` (no Dexie version bump); `projectStore.updateProjectStoryContext` normalizes/caps, stamps timestamps and notifies. `src/background/storyContextResolver.ts` resolves the project note and previous-pages window from Dexie `textBlocks` (completed jobs ordered by `projectOrder`, fallback `completedAt ?? timestamp` then id; unknown current `projectOrder` falls back to the last N completed jobs; translated, non-skipped, non-artwork lines only), gated by the waterfall or, for Studio OCR, by `payload.translationEngineId || popupState.activeEngineId` plus fallback chain. `processImageTranslation` attaches the payload to `PROCESS_JOB`; the `STUDIO_OCR` forward enriches the payload; failures degrade to no context.
8. **UI** — `ProjectDetailsPane` "Story context" section ("Story so far" textarea, token estimate, char counter, Save, privacy note, engine hint via addressed `GET_POPUP_STATE`); `AddApiForm` advanced checkbox + context window + story budget; `ApiManagerPanel` "Story context" badge; `EngineSelectionPanel` `[Story context]` hint; `Studio.tsx`/`StudioCanvas.tsx` pass `projectId`/`jobId` through `requestStudioOcr`.
9. **Docs** — new `docs/architecture/story-context.md`; updated `docs/README.md`, `translation-waterfall.md`, `content-script-and-media.md` (fixed stale `getChapterScopeId` claim), `fullplan.md` (Phase 134 entry + Phase 14 correction), `known-limitations.md`, `workarounds.md` (§18 storage boundaries), `PRIVACY.md` (§2A/3/4).

## Evidence

**Unit and build (2026-12-27):**

- `npm test` — exit 0, **161 files / 1920 tests passed** (up from 156/1838 before this PR).
- `npm run build` — exit 0 (`tsc -b` + Vite build).
- `npm run lint` — exit 0, 0 errors, 81 pre-existing warnings.
- `npm run docs:check` — exit 0: 877 undocumented symbols (baseline 880, delta −3), 0 docstring shape violations, legacy `param-tag-missing` 122 occurrences on 121 symbols (baseline 122, new 0, removed 1).
- `npm run docs:api` — exit 0, zero warnings.
- Targeted suites: `storyContext.test.ts` 36, `translationEngines.test.ts` 9, `CustomApiEngine.test.ts` 37, `storyContextResolver.test.ts` 12, `storyContextDispatch.test.ts` 4, `AddApiForm.test.tsx` 5, `ProjectDetailsPane.test.tsx` 2, plus extended engine/manager/Studio/popup/db/projectStore/bridge suites — 18 files / 391 tests passed.

**Custom API measurement (mock provider, short-line fixture `Hi`/`OK`/`No!`, `contextWindow: 4096`, story budget 512, manual note + 2 previous pages):**

| Measure | Without story | With story |
| --- | --- | --- |
| Prompt tokens (estimated) | 254 | 595 |
| Story overhead | — | 341 tokens (≤ 512 budget) |
| `max_tokens` | 2048 | 2048 |
| Prompt + output + 16 framing | 2318 | 2659 (≤ 4096) |

With `contextWindow: 2048`, `maxInputTokens` is 1008 and the 1024-token bubble reserve leaves zero story headroom: story context is dropped (no `STORY_CONTEXT_JSON`), prompt 254 + `max_tokens` 1024 + 16 = 1294 ≤ 2048.

**Browser e2e:** `npm run e2e` core suite — 3/3 passed (`smoke-load`, `gg-translate`, `settings-matrix`) when run with `ppu-paddle-ocr` 6.1.0 (the version installed in the main checkout). A fresh `npm ci` installs 6.12.0 from the lockfile, which removed `recognizeTextViaContext`; the base commit's `PaddleOcrEngine.ts` still calls it, so the core suite fails on OCR before any translation runs. That is a pre-existing lockfile/API mismatch outside PR 1's scope (package files are not touched here).

**Translation gate:** `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2` + `node scripts/translation-gate.mjs --record --from /tmp/kites-matrix-gate.json --repeats 2` + `node scripts/translation-gate.mjs --base origin/main` — receipt committed at `docs/dev-history/receipts/translation-gate/latest.json`; story context is off for WebLLM, so the matrix is expected to match baseline.

**Judge-plan review:** rejected the first plan with five findings (above); all five were addressed before final verification (test/plan correction, Studio effective engine, ChatML framing + floor cap, dispatch/AddApiForm/measurement/e2e/draft-PR deliverables, 4000-char cap + catalog migration + `GET_POPUP_STATE` addressing).

## Decision

- Story context is an **opt-in, Custom-API-only** layer: default off, per-API `storyContextEnabled`, stripped for WebLLM/Google Translate/Cloudflare by the waterfall, and never read from popup state by offscreen. The explicit payload argument is the single contract between background resolution and engine consumption.
- The capability catalog (`src/shared/translationEngines.ts`) is the single source of truth for engine kinds and feature support; new engine capabilities extend the catalog instead of adding per-call-site lists.
- Budgets are bounded twice: by the configured story budget and by the model's remaining input headroom after a 1024-token bubble reserve; the completion floor is capped by remaining output space so input + output + ChatML framing never exceeds the configured window.
- `MAX_STORY_CONTEXT_CHARS` is 4000 (spec value); the initial RED test's 8000 expectation and tight-ceiling `tokenBudget` cases were corrected to the binding rules rather than changing the rules.
