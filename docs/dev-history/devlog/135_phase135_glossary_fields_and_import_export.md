# Devlog 135: Richer glossary fields and JSON/TSV/TXT import/export

- **Date:** 2026-12-27
- **Feature/Task:** KITE-67 #8 + #11 — extend `GlossaryEntry` with optional metadata and add glossary file import/export.
- **Status:** Draft PR on `workflow/20261228-glossary-fields-io/glossary-fields-io` (base `ac3b6cc9`).

## Objective

Let glossary entries carry optional category, gender, aliases, description, and origin metadata
without breaking saved `{source,target}` rows, keep the serialized prompt bounded for Cloudflare and
WebLLM, and let users import/export glossaries as JSON, TSV, or BallonsTranslator-style TXT.

## Root causes

- `GlossaryEntry` was `{source,target}` only and `normalizeGlossaryEntries` rebuilt every row from
  those two fields, so any richer data was dropped at the storage boundary (`src/shared/glossary.ts`).
- `buildGlossaryPrompt` serialized every entry with no size bound. Cloudflare caps cumulative prompt
  message characters at 2048 (`src/shared/translation/poolContract.ts:13`), and WebLLM reserves 550
  input tokens inside a 1024-token window (`src/offscreen/engines/translation/WebLLMEngine.ts:25,203-204`).
- `compileGlossaryMatchers`/`filterRelevantGlossary` matched `source` only, so alternate spellings
  could not activate an entry.
- `GlossaryPanel` only added, removed, and toggled rows; there was no file parser, serializer, or
  import/export control.

## Implementation

1. **Optional fields and caps (`src/shared/glossary.ts`).** Added `category`, `gender`, `aliases`,
   `description`, and `origin: 'user' | 'ai'` to `GlossaryEntry`. Caps: 100 entries, 200 chars for
   source/target/alias, 8 aliases, 40 chars for category/gender, 160 chars for description.
   `normalizeGlossaryEntries` trims/caps optional fields, drops empty/invalid values, dedupes aliases
   and aliases equal to the source, and omits optional keys entirely so legacy `{source,target}` rows
   keep their exact storage shape. `getEnabledGlossary` also freezes alias arrays.
2. **Bounded prompt serialization (`src/shared/glossary.ts`).** `buildGlossaryPrompt` emits only
   non-empty optional fields, escapes all values, and bounds the escaped `GLOSSARY_JSON` payload to
   `MAX_GLOSSARY_PROMPT_CHARS = 512`. It first tries full entries; if over budget it keeps every
   source/target and greedily upgrades entries with optional fields while they fit; if even base
   entries exceed the budget it keeps leading base entries that fit. `GLOSSARY_PROMPT_RULES` now
   names aliases and optional fields as untrusted literal data.
3. **Alias matching (`src/shared/glossary.ts`).** `compileGlossaryMatchers` compiles source and each
   alias with the existing per-term rules (unspaced-script substring, Unicode word boundaries for
   spaced scripts) and activates the entry when any term matches.
4. **Import/export (`src/shared/glossary.ts`).** Added `parseGlossaryFile`, `serializeGlossaryFile`,
   `mergeGlossaryEntries`, `detectGlossaryFormat`, `parseGlossaryAliases`, and `GlossaryFileError`.
   JSON accepts canonical `{source,target,...}` and BallonsTranslator `{src,dst,info}` rows; TSV
   accepts `source<TAB>target[<TAB>note]`; TXT accepts `source->target [# note]` or tab-separated
   lines. Import strips a UTF-8 BOM, skips `#`/`//`/`\\` comment lines unless they contain a tab or
   `->` (so exported comment-prefixed sources round-trip), rejects malformed rows with entry/line
   locations, keeps the first row per exact source, enforces the 100-entry and field caps, and
   reports duplicate, dropped, and truncated counts. Export writes lossless JSON,
   BallonsTranslator-compatible TSV/TXT (description as the optional note; tab fallback when `->` or
   `#` would be ambiguous), and sanitizes tabs/newlines in text cells.
5. **Panel UI (`src/popup/components/GlossaryPanel.tsx`).** Entry rows show origin badges, category,
   gender, aliases, and description; Edit loads a row into the draft editor; an optional-fields
   toggle exposes Category, Gender, Origin, Aliases, and Description. Import validates extension and
   file size, supports merge (existing entries win) or replace, and reports status/errors in a
   `role="status"`/`role="alert"` line. Export selects JSON/TSV/TXT and downloads via
   `triggerBrowserDownload`. The panel is split into `GlossaryEntryList.tsx`,
   `GlossaryEntryEditor.tsx`, `GlossaryImportExport.tsx`, and `glossaryPanelHelpers.ts` so each
   module stays under 300 lines.
6. **Docs.** Updated `docs/architecture/frontend.md` (glossary and import/export bullets),
   `docs/architecture/translation-waterfall.md` (alias matching and prompt bound),
   `docs/development/testing.md`, and this devlog.

## Evidence

- RED on base `ac3b6cc9`: `npx vitest run src/shared/glossary.test.ts
  src/popup/components/GlossaryPanel.test.tsx src/background/normalizePopupState.test.ts` →
  3 files failed, 41 failed | 74 passed (115).
- GREEN targeted: same command → 3 files passed, 115 tests passed (`glossary.test.ts` 52,
  `GlossaryPanel.test.tsx` 14, `normalizePopupState.test.ts` 49).
- Full unit suite: `npm test` → 157 files passed, 1886 tests passed (2026-12-27).
- `npm run lint` → 0 errors (80 pre-existing repo warnings); touched files → 0 warnings.
- `npm run build` → exit 0.
- `npm run e2e` → 3/3 passed (`smoke-load`, `gg-translate`, `settings-matrix`).
- `npm run docs:check` → undocumented symbols 851 (baseline 880, delta -29), 0 docstring shape
  violations; `npm run docs:api` → exit 0.
- Translation gate: `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2` then
  `node scripts/translation-gate.mjs --record --from /tmp/kites-matrix-gate.json --repeats 2`;
  `node scripts/translation-gate.mjs` passed against fingerprint `c18a4addaf53` (37 pipeline files).
  All combos stayed within the baseline bands (`auto-vi-zh` 8/36 vs 2-11 band, `zh-en-zh` 8/36 vs
  0-6 band, `ja-en-ja` 7/52 vs 4-5 band, `auto-en-zh` 2/36 vs 0-0 band; rate deltas ≤ 5.6 %).
- Unit tests cover BOM, malformed JSON/TSV/TXT with locations, duplicates, 100-entry cap, field
  caps, prompt budget and escaping expansion, alias boundaries, merge/replace, export round-trips
  (including comment-prefixed sources), and storage normalization. Component tests cover edit,
  optional fields, duplicate add, import merge/replace/errors, unsupported extensions, and all three
  export formats. No browser UI screenshot was taken for the panel; visual layout is unverified
  beyond jsdom rendering.
- Measured with `estimateTokenCount`: a 509-char bounded glossary JSON is 278 tokens and the base
  system prompt plus `GLOSSARY_PROMPT_RULES` is 369 tokens, so a full block can exceed WebLLM's
  550-token soft input target while staying under its 1024-token window.

## Decision

Glossary entries stay backwards compatible by keeping optional fields optional and omitting empty
ones; JSON is the lossless interchange format, while TSV/TXT follow the BallonsTranslator
`source<TAB>target[<TAB>note]` / `source->target [# note]` shapes and carry only source, target, and
description. The serialized `GLOSSARY_JSON` block is hard-bounded to 512 escaped characters so rich
metadata cannot push Cloudflare or WebLLM prompts past their caps; a full block plus the system
prompt can still exceed WebLLM's 550-token soft input target and shrink bubble headroom.

## Roadblocks

- Extra TSV columns for category/gender/aliases/origin were rejected because BallonsTranslator's
  parser accepts only two or three tab-separated fields; those fields travel through JSON instead.
- Per-project/book glossary scope and automatic term extraction remain out of scope (KITE-67 #9/#10).
- No ADR was added: this extends the existing glossary contract without reversing a prior decision.
