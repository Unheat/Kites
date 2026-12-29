# Devlog 146: Custom API max input and max output tokens

- **Date:** 2026-12-28
- **Feature/Task:** KITE-104 on base `4773f5b1` (PR against `main`).
- **Status:** Completed on a PR against `main`.

## Objective

Let users set **Max input tokens** and **Max output tokens** in the Custom API form's Advanced
options, end-to-end from the form to the saved configuration and `CustomApiEngine`, while leaving
today's 8192 / 4000 / 4096 defaults unchanged whenever the fields are left empty.

## Root causes

1. **No per-field token controls.** `CustomApiConfig` only had `contextWindow` and
   `storyContextTokenBudget`; `CustomApiEngine` derived `maxInputTokens` and
   `completionTokenFloor` solely from an explicit window, so a provider with a known output cap or
   a model that rejects large `max_tokens` could only be configured by changing the whole window.
2. **Derivation lived only in the engine.** The default-window vs explicit-window formulas were
   inline in the `CustomApiEngine` constructor, so the popup could not show the effective default
   without duplicating the math.
3. **`maxOutputTokens` is a ceiling, not a floor.** `requestProvider` raises `max_tokens` to
   `completionTokenFloor`; simply replacing the floor would still let `maxTokensForBatch` (up to
   1024) exceed an explicit output cap below 1024.

## Implementation

1. **Shared constants and resolver** — `src/shared/translation/tokenEstimation.ts` now owns
   `CHATML_FRAMING_TOKENS` (16) and `DEFAULT_LLM_MAX_INPUT_TOKENS` (4000);
   `BaseLlmTranslationEngine.ts` imports and re-exports them. `src/shared/customApi.ts` adds
   `CUSTOM_API_MIN/MAX_INPUT_TOKENS` (512..131072), `CUSTOM_API_MIN/MAX_OUTPUT_TOKENS`
   (64..65536), `clampCustomApiMaxInputTokens`, `clampCustomApiMaxOutputTokens`, and
   `resolveCustomApiTokenBudgets`. The resolver keeps 8192 / 4000 / 4096 when all three fields are
   unset, derives `reserve = min(4096, floor(window / 2))` for an explicit window, applies explicit
   overrides, then clamps output to `max(64, window - 16 - 512)` and input to
   `max(512, window - output - 16)` so `input + output + 16 <= window`.
2. **Config type and normalization** — `CustomApiConfig` gains optional `maxInputTokens` and
   `maxOutputTokens` (`src/shared/types.ts`); `normalizeCustomApiConfig` clamps both and drops
   non-finite values so old snapshots keep their exact shape.
3. **Engine wiring** — `CustomApiEngine` constructor uses `resolveCustomApiTokenBudgets` for
   `maxContextWindow`, `maxInputTokens`, and `completionTokenFloor`. When `maxOutputTokens` is
   explicit, `requestProvider` caps `effectiveMaxTokens` at the resolved output budget (so a
   per-batch estimate cannot exceed it) while the existing `maxAvailableOutput` guard still caps
   the floor for oversized single segments. Unset keeps the exact historical numbers and behavior.
4. **Form and drafts** — `AddApiForm.tsx` Advanced options always render `#custom-api-max-input-tokens`
   and `#custom-api-max-output-tokens` (not gated on `storyContextFeatureEnabled`), with
   placeholders from `resolveCustomApiTokenBudgets` using the effective window and the other field's
   parsed value, range validation (`settings.api.form.maxInputTokensRange` /
   `maxOutputTokensRange`), numeric save, and omission when blank. `customApiDraft.ts` and
   `useCustomApiDraft.ts` persist both string fields, include them in blank detection and
   normalization, and restore them on remount. The existing `defaultsHint` stays; a new
   `tokenDefaultsHint` explains the derived defaults and window cap.
5. **i18n** — all eight shipped catalogs (`src/locales/{en,vi,zh-CN,ja,ko,es,pt-BR,id}.json`) add
   `maxInputTokens`, `maxOutputTokens`, `tokenDefaultsHint`, `maxInputTokensRange`, and
   `maxOutputTokensRange` (1328 leaf keys each).
6. **Tests and docs** — `customApi.test.ts` covers bounds, clamps, normalization, the default and
   explicit-window tables, overrides, and window invariants; `CustomApiEngine.test.ts` covers
   override vs default, the sub-1024 output cap, window clamping, and the `maxAvailableOutput`
   guard; `AddApiForm.test.tsx` covers always-visible inputs, dynamic placeholders, validation,
   save/omit, prefill/clear, and draft restore; `customApiDraft.test.ts` and
   `normalizePopupState.test.ts` cover draft round-trip and storage clamping. Updated
   `docs/architecture/{story-context,frontend,translation-waterfall,i18n}.md` and
   `docs/fullplan.md`.

## Evidence

- RED baseline `fd31c7bc` (rebased from `2d513a4b`): `npx vitest run` on the 5 changed test files →
  5 files failed, 35 tests failed / 249 passed (missing shared helpers, engine ignoring overrides,
  missing form inputs, draft dropping the fields, storage not clamping).
- GREEN targeted: same 5 files plus `src/locales/i18nCatalogs.test.ts` → 6 files, 306 tests passed.
- `npm test`: 182 files, 4341 tests passed (Node v22.23.5).
- `npm run lint`: 0 errors, 93 warnings (baseline; no new warnings in changed files).
- `npm run build`: exit 0.
- `npm run docs:check`: undocumented 794 (baseline 880, delta -86); shape violations 0; legacy
  param-tag-missing 118 on 117 symbols (new 0, removed 5).
- `npm run docs:api`: exit 0; HTML generated at `docs/api`.
- Translation gate: `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2` (11 combos, 2
  repeats, 431.5s) then `node scripts/translation-gate.mjs --record --from /tmp/kites-matrix-gate.json
  --repeats 2 --label gate` recorded `docs/dev-history/receipts/translation-gate/latest.json`
  (fingerprint `0fbbb3d9f491` over 36 pipeline files); `node scripts/translation-gate.mjs --base
  origin/main` passed with every compared combo equal or improved vs the baseline band.

## Decision

`resolveCustomApiTokenBudgets` in `src/shared/customApi.ts` is the single source of truth for the
effective context window and input/output budgets; the engine and the form placeholders both call
it so they cannot diverge. Unset fields preserve the historical 8192 / 4000 / 4096 numbers. When
explicit budgets exceed the window, output keeps its cap first and input shrinks to the remaining
space, and an explicit `maxOutputTokens` is a hard ceiling on `max_tokens` rather than a floor.
