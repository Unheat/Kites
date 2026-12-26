# Devlog 133: Pipeline orchestrator phase extraction, default engine id fix, and docstring gate closure

- **Date:** 2026-12-26
- **Feature/Task:** Split `PipelineOrchestrator.runPipeline` into named phases, fix the divergent default translation engine id, and close the summary-only docstring hole in `docs:check` without breaking CI on the existing backlog.
- **Status:** Completed on `main`.

## Objective

`runPipeline` must keep its public signature and behavior while becoming readable, and the engine that runs must always match the `translationEngineId` recorded on the job. Documentation checks must reject new documented functions that omit `@param` tags, while the existing legacy comments stay visible as a shrinking baseline.

## Root causes

1. **Monolithic orchestrator** — `src/offscreen/services/PipelineOrchestrator.ts` was 874 lines and `runPipeline` was lines 172–871 (700 lines). It parsed popup state 20 times, had two inline `FileReader` base64 blocks, repeated contour/border-radius and font-fit logic, and hard-coded literals (`16px`, `Math.max(9, …)`, `#000000`, `#FFFFFF`). Per-candidate layout diagnostics logged in production.
2. **Default engine drift** — the pipeline defaulted an unset `activeEngineId` to `cloudflare-translate` while completion metadata defaulted it to `gg-translate` and `DEFAULT_POPUP_STATE.activeEngineId` in `src/shared/types.ts` was `gg-translate`.
3. **Docstring shape gap** — `scripts/check-docstrings.mjs` checked parameter completeness only when at least one `@param` tag existed. A documented function with a summary line and no `@param` tags passed. Main had 124 such legacy comments.
4. **Lint was intentionally partial** — `.oxlintrc.json` enforced `react/rules-of-hooks` as an error; 48 pre-existing warnings (unused vars, erasing-op, escape/control regex, loss-of-precision, fast-refresh, hook deps) exit 0 and are not mechanical enough to turn into errors without a baseline path.

## Implementation

1. **Shared default** — `src/shared/types.ts` exports `DEFAULT_TRANSLATION_ENGINE_ID = 'gg-translate'`; `DEFAULT_POPUP_STATE` and the pipeline config both use it.
2. **Phase modules under `src/offscreen/services/pipeline/`** — `PipelineContext.ts` parses popup state once, tracks lifecycle events, and resolves installed tiers; `PipelinePage.ts` loads the image, builds the original-pixel raster, creates bubble ownership, loads fonts, and creates the render canvas; `PipelineStages.ts` runs translation/colorization/inpainting in provider order (WebLLM serial, network parallel) and audit logging; `PipelineLayout.ts` builds text blocks, resolves bubble layouts with a named acceptor, and renders; `PipelinePersistence.ts` owns the base64 helper, database row mapping, clean-plate and text-row persistence, and job completion.
3. **Touched-path cleanups** — one `blobToBase64` helper, one `measureBubbleLayoutFontSize` call per candidate, shared contour/border-radius helpers (live layout keeps rounded radius; persistence keeps unrounded radius), named constants for all pipeline literals, DEV-gated accept logging, non-silent runtime/font failure warnings, and `@internal` boundary types that reuse the database `TextBlock` and `ImageRecord` shapes instead of duplicating schemas.
4. **Accessors kept** — property getters and `get*Manager()` methods both have callers (`src/offscreen/index.ts`, `scripts/*`, tests), so neither set was removed.
5. **Docstring gate** — `scripts/check-docstrings.mjs` now requires `@param` for every parameter of a documented function. `docs/docstring-shape-baseline.json` records 122 legacy symbol identities (123 comment occurrences; one legacy case, `runPipeline`, was fixed). The baseline is keyed by symbol identity, not a raw count, so fixing an old symbol never makes room for a new one. Other shape rules stay zero-tolerance. `scripts/check-docstrings.test.mjs` and `npm run docs:test` cover the gate, and CI runs the self-test after `docs:check`.
6. **Docs** — updated `docs/doc_guide.md`, `docs/architecture/overview.md`, `docs/architecture/translation-waterfall.md`, and `docs/development/ci-cd.md`. Fixed the baseline-update instructions: `npm run docs:check -- --update` forwards `--update` only to the last script, so the docs now name `node scripts/check-docs.mjs --update` and `node scripts/check-docstrings.mjs --update` directly.

## Evidence

**Before/after measurements (2026-12-26):**

| Measure | Before | After |
| --- | --- | --- |
| `PipelineOrchestrator.ts` lines | 874 | 394 |
| `runPipeline` lines | 700 | 184 |
| `runPipeline` `popupState?.` reads | 20 | 0 |
| `PipelineOrchestrator.test.ts` lines | 951 | 993 |
| New pipeline module lines | — | 181 + 337 + 267 + 355 + 248 = 1388 |
| Undocumented exported symbols | 874 (baseline 880) | 860 (baseline 880, delta −20) |
| Legacy summary-only docstrings | 124 (ungated) | 123 occurrences on 122 symbols (baseline 122 symbols) |
| Lint | 0 errors, 48 warnings | 0 errors, 48 warnings |

**Regression proof:** the test `defaults an unset translation engine to the shared default for lifecycle and job metadata` fails when the config default is temporarily set to `cloudflare-translate` (expected `gg-translate`, received `cloudflare-translate`) and passes with `DEFAULT_TRANSLATION_ENGINE_ID`.

**Gate proof:** `npm run docs:test` passes its 5 self-tests. They show that a new summary-only function exits 1 even when other legacy symbols are baselined, that replacing a removed legacy function with a new summary-only function exits 1 (`new 1, removed 1`), that baselined symbols pass, and that a summary with a partial `@param` set still fails. A separate manual fixture with baseline `{"rules":{"param-tag-missing":0}}` and one summary-only function exited 1 with `new 1`.

**Commands (2026-12-26):**

- `npm run lint` — exit 0, 0 errors, 48 warnings (same pre-existing set).
- `npm run test` — exit 0, 153 files passed, 1758 tests passed (up from 1757; one regression test added).
- `npm run docs:check` — exit 0: 860 undocumented symbols (baseline 880, delta −20), 0 shape violations, legacy `param-tag-missing` 123 occurrences on 122 symbols (baseline 122, new 0, removed 0).
- `npm run docs:test` — exit 0, 5 tests passed.
- `npm run docs:api` — exit 0, zero warnings.
- `npm run build` — exit 0 (`tsc -b` + Vite build).
- `npx vitest run src/offscreen/services/PipelineOrchestrator.test.ts` — 28/28 passed.

## Decision

- Hard gates stay limited to mechanical defect classes and written invariants: compile/typechecks, regression tests, docs coverage, docstring shape (with an explicit legacy baseline), e2e conventions, release notes, translation receipt, and URL/key health.
- Size limits, complexity, line depth, `console.log` bans, naming taste, hook-dependency warnings, and `react/only-export-components` remain soft guidance. They are not promoted to errors without a safe legacy path and evidence that false positives are rare.
- The pipeline default engine id has one shared constant; any new default used for both execution and job metadata belongs in `src/shared/`.
