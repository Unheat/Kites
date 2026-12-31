# Devlog 165: Balloon-owned blocks skip the lexicon's approximate sound-effect match

- **Date:** 2026-12-30
- **Feature/Task:** KITE-148 — stop a dialogue bubble merged with a stray fragment from being preserved as sound-effect artwork.
- **Status:** Completed on a PR against `main`.

## Objective

A speech bubble whose text is `んぐっ!!` (plus a stray `が` from the neighbouring narration bubble, merged into `がんぐっ`) must be translated, while genuine sound effects (`ドン`, `ゴゴゴ`, `ドドド`, `がん`, `んぐんぐ`, repeated `ゴゴゴゴ`) stay preserved as artwork under `preserve`.

## Root causes

1. **Merge assignment (left unchanged by owner decision)** — `OcrManager.applyComponentOwnership` lets a 2/3 majority of a proximity component reassign a line owned by another balloon. On the measured page the narration bucket holds the narration line and the stray `が`, reassigns `んぐっ`, and the donor column rule merges `が` + `んぐっ` into `がんぐっ` (`lines=2`, `inBubble=true`). The owner treats the merge heuristic as at its limit and asked to leave merge/ownership byte-for-byte as on `main`, so the page still produces `がんぐっ`.
2. **Classifier ignored balloon ownership** — `LexiconSoundEffectClassifier.classify` only looked at `block.text`. `normalize('がんぐっ')` → `がんぐ`; the ±1-glyph embedded rule (`key.includes(form) && key.length - form.length <= 1`) matched lexicon form `がん` (entry `gan`), marking the balloon-owned dialogue block `sound-effect`. `OcrManager` already computes and passes `inBubble` (and `lineCount`), but the lexicon rule did not read it. `んぐっ` alone normalizes to `んぐ`, which has no exact or ±1 lexicon match (`んぐんぐ` is two glyphs longer), so without the stray `が` the bubble translated.

## Implementation

1. `src/shared/sfx/SoundEffectClassifier.ts` — after the exact dictionary lookup, `LexiconSoundEffectClassifier.classify` returns no match when `block.inBubble === true`; the truncated/embedded ±1-glyph loop runs only outside balloons. Exact matches stay `sound-effect` everywhere (`ドン`, `ゴゴゴ`, `ドドド`, `がん`, `んぐんぐ`). `lineCount` is not a veto: vertical SFX read as two merged lines keep their lenient match outside balloons, and repeated-sound lettering inside a balloon (`ゴゴゴゴ`, `ドドドド`) is still caught by `CjkShoutSoundEffectClassifier` through `isOnomatopoeiaOrShout`.
2. `src/shared/sfx/SoundEffectClassifier.test.ts` — regression tests: balloon-owned `がんぐっ`/`がんば` return no match; outside-balloon and `lineCount: 2` without `inBubble` keep the old lenient result; exact in-bubble SFX stay `sound-effect`; `んぐっ!!` stays dialogue; repeated in-balloon lettering stays `sound-effect` in the default composition.
3. `src/offscreen/services/OcrManager.test.ts` — one test through `processImage`: both lines in one balloon (`partitionLines: [0, 0]`) still merge to `がんぐっ`, but classification returns `artwork: []` and keeps both polygons in `rawPolygons`. Merge code and existing ownership tests are untouched.
4. `docs/architecture/page-text-pipeline.md` — lexicon row and bug-class table record the balloon-context veto and exact-match rule.

## Evidence

- RED (`40238c8c`, untouched code): `npx vitest run src/shared/sfx/SoundEffectClassifier.test.ts src/offscreen/services/OcrManager.test.ts` → 2 failed | 132 passed; OcrManager artwork was `[{ index: 0, kind: 'sound-effect' }]`; `classify({ text: 'がんぐっ', lineCount: 2, inBubble: true })` returned true.
- GREEN targeted: `npx vitest run src/shared/sfx/SoundEffectClassifier.test.ts src/offscreen/services/OcrManager.test.ts src/offscreen/services/PageBubbleOwnership.test.ts` → 3 files / 149 tests passed.
- Full suite: `npm test` → 191 files / 4447 tests passed. A first run hit one timing-sensitive `Studio.persistence.test.tsx` failure; that file passed alone and the full rerun was clean.
- Flip-set measurement over `main` (full suite instrumented on a clean `a1d5d21db` worktree; 36 unique artwork classifications: 19 composite, 17 lexicon direct; 4 are custom-lexicon/mock harness cases): 32 production-classifier cases, **0 flipped**; the only existing `inBubble: true` artwork block was `A9V` (Latin fragment). Fixture OCR text (`image6_ocr_v6_small/medium`, `image6_koharu_exact_transcription`; 76 entries, 11 artwork) → **0 flipped**.
- New cases: `がんぐっ` and `がんば` with `inBubble: true` flip from `sound-effect` to dialogue (the measured class); `ゴゴゴゴ`/`ドドドド` with `inBubble: true, lineCount: 2` stay `sound-effect` via the repeated-sound rule; noisy in-balloon approximate SFX such as `おぽっフ`/`ぐちゃ` flip to dialogue — the accepted tradeoff (exact in-balloon SFX stay preserved).
- Gates: `npm run lint` 0 errors / 94 pre-existing warnings; `npm run docs:check` 0 shape violations (798 undocumented, baseline 880); `npm run docs:api` exit 0; `npm run build` exit 0.
- `npm run gate:translation`: exit 0 — `no pipeline files changed, nothing to prove` (`SoundEffectClassifier.ts` is outside `PIPELINE_PATHS`). A fresh WebLLM matrix receipt was recorded anyway as requested: `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2` → 0 truncations; all ≥36-slot combos within baseline bands (`auto-en-zh` 0/36, `auto-en-ja` 4/52, `auto-vi-zh` 8/36, `auto-vi-ja` 3/52, `zh-en-zh` 2/36, `ja-en-ja` 4/52, `zh-ru-zh` 0/36, `auto-en-zh-real` 2/40, `fr-en-fr` 4/36); `short-vi-zh` 5/16 is above its 1–3 band but below the 36-slot comparison floor. Two earlier matrix runs were above the `auto-en-zh` 0–0 band (2/36, 1/36) from model variance; the in-band run is recorded in `docs/dev-history/receipts/translation-gate/latest.json` (fingerprint `392c83ce7eb6`, 36 files).
- Core e2e: `npm run e2e` → 3/3 passed (`smoke-load` 2.4s, `gg-translate` 14.5s, `settings-matrix` 36.1s), exit 0.

## Decision

Balloon ownership is dialogue context for approximate lexicon matching. Exact dictionary matches stay sound effects in and out of balloons; the ±1-glyph truncated/embedded tolerance applies only to free-standing lettering (`inBubble` false or unknown). The merge heuristic stays untouched: when a stray fragment still merges into a dialogue bubble, the classifier now translates it instead of preserving it as artwork.

## Rejected

- **Merge/ownership fix** — making component ownership adopt only free-text lines and keeping distinct proposals separate fixed the reported weld in a reproducer, but the owner judged the merge heuristic at its limit and chose the classifier-side lever; those changes and reproducers were reverted.
- **`lineCount >= 2` veto** — would flip vertical SFX read as two merged lines (`ゴゴゴゴ`, `ドドド`) to dialogue; gating on `inBubble` alone fixes the measured block.
- **Narrowing `embedded` to noise-only glyphs** — would stop `がんぐ` matching `がん`, but changes free-standing OCR tolerance that existing tests pin (`あばき`, `ばきあ`, `おぽっフ`, `ぐちゃ`); the context veto keeps that behavior unchanged outside balloons.

## Limitation

- The text-only rules cannot separate the measured false positive from real SFX: a 3-glyph dialogue block containing a 2-glyph lexicon form (`がんぐ`, `がんば`) has the same shape as the measured real SFX `おぽふ` (from `おぽっフ`) and `ぐちゃ` — 2 of 3 glyphs matched, and `がんぐ` and `ぐちゃ` even share the same extra glyph `ぐ`. Raising the coverage bar or narrowing the ±1 tolerance only swaps false positives for false negatives (those real SFX would be translated).
- Residual after this PR: short free-text (non-balloon) dialogue containing a 2-glyph lexicon form can still be preserved as artwork, and on the measured page the merged text is still `がんぐっ` (the stray `が` stays in the source sent to translation) because merge/ownership is unchanged.
- Closing those needs either a merge/ownership fix or a trained classifier; deliberately out of scope here.
