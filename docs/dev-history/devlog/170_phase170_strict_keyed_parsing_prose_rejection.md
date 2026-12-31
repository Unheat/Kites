# Devlog 170: Reject marker-less prose under strict keyed parsing

- **Date:** 2026-12-30
- **Feature/Task:** KITE-151 #1 (whole-codebase audit 2026-12-31) — strict keyed parsing prose bypass.
- **Status:** Completed on a PR against `main` (`915b9a98`).

## Objective

Cloudflare and Custom API opted into `strictKeyedParsing` so model commentary, refusals and malformed
output are rejected instead of rendered as dialogue. A reply with no `{`, `bN:` or fence marker must
fail strict parsing and take the normal retry/fallback path, while valid keyed JSON and the legacy
WebLLM delimiter formats keep working.

## Root causes

1. `parseKeyedOutputWithMetadata` in `src/offscreen/engines/translation/BaseLlmTranslationEngine.ts`
   computed `looksLikeKeyedJson` from the model output (`startsWith('{')`, a remaining ```` ``` ````,
   or a `b<digit>:`/tab marker) and gated both strict guards on it. Plain prose
   (`I'm sorry, I cannot translate this content.`) or prose whose bare/`json` fence was stripped in
   step 1 made the predicate false, so the first guard was skipped; the legacy `bN:` regex is gated
   on `!strictKeyedParsing`, so it was skipped too; the second guard was also skipped and execution
   reached `parseDelimitedOutput(rawOutput, chunk, true)`.
2. `parseDelimitedOutput` accepts any non-empty text as a positional slot: a single-slot chunk
   returned the prose verbatim, and a multi-slot chunk accepted it for `b0`, then the recovery pass
   re-asked the remaining slot and accepted the same prose there. Custom API
   (`throwOnCountMismatch = true`) returned the prose instead of throwing; Cloudflare
   (`throwOnCountMismatch = false`) returned the prose in every slot.
3. This contradicted the `strictKeyedParsing` docstring, ADR-011 ("Strict parsing may reject
   previously tolerated prose... Callers retain normal fallback behavior rather than rendering those
   strings as dialogue") and devlog 091 §3. The existing strict test only sent malformed JSON
   starting with `{`, so it never exercised marker-less output.

## Implementation

1. `src/offscreen/engines/translation/BaseLlmTranslationEngine.ts`: the first strict guard is now
   `!parsedSuccessfully && this.strictKeyedParsing` (no `looksLikeKeyedJson` predicate). Any reply
   that did not parse as a keyed JSON object is rejected under strict policy: `throwOnCountMismatch`
   throws `buildStrictParseError('Keyed parsing failed for chunk...')` (Custom API lets the waterfall
   advance), otherwise the parser returns each slot's source text with empty `parsedKeys` so
   `requestChunk` marks every slot `omitted` and runs the bounded recovery pass (Cloudflare keeps
   source text, never prose). The second strict guard is now `this.strictKeyedParsing` for the
   parsed-but-empty case (`{}`, blank values); the unused `looksLikeKeyedJson` variable was removed.
2. Non-strict behavior is unchanged: WebLLM (`strictKeyedParsing = false`) keeps the `bN:` regex and
   `parseDelimitedOutput`; direct keyed JSON, `json`-fenced keyed JSON and prose-wrapped keyed JSON
   still parse through the JSON/brace-extraction path.
3. `docs/architecture/translation-waterfall.md` §4 item 7 documents the strict-parse policy and the
   two engine outcomes.
4. Tests: `BaseLlmTranslationEngine.test.ts` adds strict throw/fallback cases for plain and fenced
   prose, valid direct and `json`-fenced keyed JSON under strict policy, and non-strict delimited
   translation; `CloudflareTranslateEngine.test.ts` asserts marker-less prose is not copied into
   every slot (multi-slot) and fenced prose falls back to source; `CustomApiEngine.test.ts` asserts
   plain and fenced prose reject with `Keyed parsing failed`.

## Evidence

- RED on base `915b9a98` with test commit `e4a2866c`: `npx vitest run
  src/offscreen/engines/translation/BaseLlmTranslationEngine.test.ts
  src/offscreen/engines/translation/CloudflareTranslateEngine.test.ts
  src/offscreen/engines/translation/CustomApiEngine.test.ts` -> 3 files failed, 8 failed / 146 passed
  (exit 1). Failures were the new prose cases; the valid keyed and non-strict delimited guards passed
  before the fix.
- GREEN after fix `371c5c81`: same command -> 3 files passed, 154 passed (exit 0).
- Full suite: `npm test` -> 192 files / 4469 tests passed. `npm run lint` -> 0 errors, 94 pre-existing
  warnings (targeted oxlint on the four touched files: 0 warnings / 0 errors). `npm run docs:check`
  -> exit 0 (798 undocumented, baseline 880; 0 shape violations). `npm run docs:api` -> exit 0.
  `npm run build` -> exit 0.
- Translation gate (device WebGPU, built extension, Qwen3.5-0.8B-q4f16_1-MLC, 2 repeats, 11 combos):
  `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2` then
  `node scripts/translation-gate.mjs --record --label gate --from /tmp/kites-matrix-gate.json --repeats 2`
  recorded receipt fingerprint `73a753245404` over 36 pipeline files; `node scripts/translation-gate.mjs`
  passed with every compared combo equal or improved against the baseline band (auto-en-ja 4/52 vs
  5-7, auto-vi-zh 8/36 vs 2-11, fr-en-fr 4/36 vs 7-8, zh-en-zh 3/36 vs 0-6, ja-en-ja 4/52 vs 4-5,
  auto-vi-ja 3/52 vs 3-6, auto-en-zh 0/36, zh-ru-zh 0/36, auto-en-zh-real 3/40; short-en-zh 2/16 and
  short-vi-zh 6/16 below the 36-slot comparison floor). No baseline numbers were edited.
- Browser e2e: `npm run e2e:check` -> 10 registered tests follow the convention; `npm run e2e` ->
  3/3 passed (`smoke-load`, `gg-translate`, `settings-matrix`).

## Decision

Strict parsing must branch on whether the reply parsed as a keyed JSON object, never on a marker
predicate derived from the output itself. A reply without keyed markers is a parse failure: throw
under `throwOnCountMismatch`, otherwise fall back to the source text and let recovery try again.
Legacy delimiter parsing stays confined to `strictKeyedParsing = false` (WebLLM).
