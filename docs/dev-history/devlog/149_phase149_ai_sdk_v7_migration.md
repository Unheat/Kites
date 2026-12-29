# Devlog 149: AI SDK family v7 migration (ai 7, @ai-sdk/google 4, @ai-sdk/anthropic 4)

- **Date:** 2026-12-29
- **Feature/Task:** TRN-1 / KITE-112 on base `bbba1726` (PR against `main`).
- **Status:** Completed on a PR against `main`.

## Objective

Move the Custom API SDK transport (Claude and Gemini) to the ai v7 family in one step —
`ai` 6 -> 7, `@ai-sdk/google` 3 -> 4, `@ai-sdk/anthropic` 3 -> 4 — while keeping the Claude and
Gemini request payloads, glossary forwarding, and translation behavior unchanged.

## Root causes

1. **The family is locked together.** `package.json` pinned `ai` ^6.0.280 with
   `@ai-sdk/google` ^3.0.156 and `@ai-sdk/anthropic` ^3.0.150 (provider spec v3). The 4.x
   providers target ai v7 (provider spec v4: `@ai-sdk/provider` 4.0.43,
   `@ai-sdk/provider-utils` 5.0.99); bumping a provider alone fails with
   `AI_UnsupportedModelVersionError` (Dependabot #115), which is why #107/#115 were closed and
   semver-major ignore rules were added for TRN-1.
2. **ai v7 renames the prompt option.** `system` is deprecated in favour of `instructions`, and
   `standardizePrompt` rejects system messages inside `messages` by default
   (`allowSystemInMessages: false`). `CustomApiEngine.requestViaAiSdk` already extracted the
   system turn out of `messages` before calling `generateText`, so only the option name needed
   to change.
3. **`@ai-sdk/google` v4 renames the factory.** `createGoogleGenerativeAI` is now a legacy alias
   of `createGoogle`.
4. **The TRN-1 "Gemini payload tests fail" note was a mixed-version symptom.** With the whole
   family at v7 the Gemini and Claude wire payloads for this usage are unchanged
   (`systemInstruction.parts` + `contents[].parts` + `generationConfig.maxOutputTokens`;
   `system[]` + `messages[].content[]` + `max_tokens`). The pre-cleanup test file at `38d7e434`
   passes 25/25 against the new family. Test cleanup #143 had merged the two Gemini tests into
   a URL/header-only check, so the migration restores payload-shape and glossary assertions.

## Implementation

1. **Dependencies** — `package.json` bumps `ai` to ^7.1.20 (lock resolves 7.1.22),
   `@ai-sdk/google` to ^4.0.149, and `@ai-sdk/anthropic` to ^4.0.129; `package-lock.json`
   regenerated (`@ai-sdk/provider` 4.0.43, `@ai-sdk/provider-utils` 5.0.99,
   `@ai-sdk/gateway` 4.0.182).
2. **Engine** — `src/offscreen/engines/translation/CustomApiEngine.ts` imports `createGoogle`
   and passes `instructions: systemMsg?.content` to `generateText`; system-message extraction
   and `ModelMessage` typing are unchanged.
3. **Tests** — `src/offscreen/engines/translation/CustomApiEngine.test.ts`: the Gemini/Claude
   endpoint test now asserts the v4 payload shape (Gemini `systemInstruction.parts[0].text`,
   `contents[0].role === 'user'`, `contents[0].parts[0].text`,
   `generationConfig.maxOutputTokens === 4096`; Claude `system[0].text`,
   `messages[0].role === 'user'`, `messages[0].content[0].text`, `max_tokens === 4096`,
   `anthropic-version` header; no `response_format`/`responseFormat`). A new glossary test
   asserts the glossary entry in the user turn and the untrusted-terminology rule in the system
   instruction for both providers. A contract test asserts `generateText` receives
   `instructions` and not `system`.
4. **Dependabot and docs** — removed the `@ai-sdk/google` and `@ai-sdk/anthropic` semver-major
   ignore blocks from `.github/dependabot.yml` and the `@ai-sdk/google` line from the Deferred
   majors list in `docs/development/dependency-updates.md`.
5. **Translation gate** — `CustomApiEngine.ts` is a fingerprinted pipeline file, so a fresh
   receipt was recorded from a real WebLLM matrix run on the built extension.

## Evidence

- RED (commit `59aca4d2`, tests only on base code):
  `npx vitest run src/offscreen/engines/translation/CustomApiEngine.test.ts` -> 1 failed
  (`passes the system prompt as ai v7 instructions instead of the deprecated system alias`),
  61 passed, exit 1.
- GREEN (same command after the engine change): 62 passed, exit 0.
- `npm test`: 186 files, 4366 tests passed (Node v22.23.5).
- `npm run lint`: 0 errors, 93 warnings (baseline; no new warnings in changed files).
- `npm run docs:check`: undocumented 794 (baseline 880, delta -86); shape violations 0; legacy
  param-tag-missing 118 on 117 symbols (new 0).
- `npm run docs:api`: exit 0.
- `npm run build`: exit 0.
- Translation gate (after rebasing onto `bbba1726`, OCR URL hardening #165): `npx tsx
  scripts/webllm-matrix.mjs --label gate --repeats 2 --out-dir /tmp/kite112-matrix2` (11 combos,
  2 repeats, 328.4s) then `node scripts/translation-gate.mjs --record --from
  /tmp/kite112-matrix2/kites-matrix-gate.json --repeats 2 --label gate` recorded
  `docs/dev-history/receipts/translation-gate/latest.json` (fingerprint `0dc71e6dc770` over 36
  pipeline files). Compared combos: auto-en-ja 4/52 (band 5-7, improved), auto-en-zh-real 2/40
  (band 3-3, improved), fr-en-fr 4/36 (band 7-8, improved), auto-en-zh 0/36 (band 0-0, equal),
  auto-vi-zh 8/36 (band 2-11, equal), auto-vi-ja 4/52 (band 3-6, equal), zh-en-zh 1/36 (band
  0-6, equal), ja-en-ja 5/52 (band 4-5, equal), zh-ru-zh 0/36 (band 0-0, equal); short-en-zh
  2/16 and short-vi-zh 6/16 skipped (16 slots < 36); `node scripts/translation-gate.mjs --base
  origin/main` passed.

## Decision

The AI SDK family moves in lockstep: `ai`, `@ai-sdk/google`, and `@ai-sdk/anthropic` share the
provider spec version, so a provider major is never bumped alone. `CustomApiEngine` passes the
system prompt through `instructions` (the ai v7 primary option) and keeps system turns out of
`messages`; the v4 Gemini and Claude payload shapes are pinned by tests against the real SDK
serialization rather than URL/header checks alone.
