# Devlog 169: Audit Medium fixes — pipeline, engines and typesetting

- **Date:** 2026-12-31
- **Feature/Task:** KITE-161 — fix the six Medium findings from the 2026-12-31 whole-codebase audit (KITE-150 #1–#4, KITE-151 #2, KITE-152 F1).
- **Status:** Completed on a PR against `main`.

## Objective

Fix the audit's pipeline, engines and typesetting Medium defects without widening into the Low-severity sweep or the other lanes' slices:

1. Orphan punctuation claimed into a dialogue line was excluded from `rawPolygons`, so its source ink was never inpainted.
2. A Hangul-dominant page with one stray kana or the middle dot `・` resolved `ja`, disabling Korean script/echo recovery.
3. Case-insensitive acronym protection uppercased ordinary words (`WHO`, `US`, `MR`) and `normalizeTargetCasing` left all-caps targets containing acronyms all-caps.
4. `renderFontItalic` never reached the page renderer or `fontSpec`, so the popup Italic toggle only affected Studio.
5. A contour rejected by `isUsableContourBox` (>80 % page leak) was still forwarded to acceptance/returned in `contourPoints`, and multi-region paths used shared contours unguarded.
6. Contour fit quoted bare generic families (`"sans-serif"` → serif fallback) and omitted paint's CJK fallback stack.

## Implementation

1. **OcrManager.ts** — `claimedPunctuation` is now a punctuation→owner raw-index map. The raw-line index is carried alongside each filtered/working quad (`rawIndices`/`workingRawIndices`) through duplicate removal and low-confidence suppression; `maskPolygons` appends claimed punctuation quads only when a surviving non-preserved group owns that line. Geometry, scores and merge membership are untouched. Preserved or dropped owners exclude both the owner and its punctuation.
2. **sourceLanguageHint.ts** — `kanaShare` divides by every Unicode letter on the page (`\p{L}`), not only `kana + han`; `KANA_PATTERN` excludes the punctuation `・` (U+30FB) and `゠` (U+30A0). `['あ', '안녕']` still resolves `ja` by rule precedence.
3. **casingNormalization.ts** — Protected acronyms and Roman numerals are preserved only for already-uppercase tokens; ordinary-word collisions `AM`, `ID`, `MR`, `PIN`, `US`, `WHO` were removed from `PROTECTED_ACRONYMS`. `normalizeTargetCasing` counts protected acronyms as uppercase words for the all-caps branch, so `THE FBI AND CIA ARE INVESTIGATING THE UFO.` reaches `toSentenceCase()` and becomes `The FBI and CIA are investigating the UFO.`
4. **Italic plumbing** — `TextBlockItem.isItalic` and `DefaultRenderRegion.isItalic` carry the policy; `fontSpec()` takes `isItalic` and prefixes `italic ` before `bold ` (matching Studio); `PipelineLayout` populates and forwards `config.renderFontItalic` through bubble acceptance, `renderTextBlocksBatch`/Default/Legacy, `measureBubbleLayoutFontSize`, `measureDefaultLayout`, `defaultLayoutFits` and `calculateOptimalFontSize`. Auto Balloon and contour strategies already accepted `isItalic`; both now receive it.
5. **BubbleLayoutService.ts / PipelineLayout.ts / PipelinePersistence.ts** — `usableContourAt()` gates same-chamber grouping, single-region contours and multi-region `sharedContour`. A rejected leak leaves `localContour` undefined (carrier fallback), is never passed to `accept` or returned, and a rejected shared contour falls back to the rectangular/sub-chamber partition. The noise guard passes the shifted shared contour to `accept`, matching the contour assigned to `resultContours`. `PipelineLayout` acceptance measures only the solver-supplied contour (no raw chamber-contour fallback), and `PipelinePersistence` gates its raw chamber-contour fallback with `isUsableContourBox(contour, pageWidth, pageHeight)` using the page dimensions forwarded by `PipelineOrchestrator`.
6. **typesetLayout.ts / contour/layout.ts** — `fontSpec()` owns `resolveFontFamilyStack()`: comma stacks and quoted names are preserved, CSS generic keywords are never quoted, only invalid unquoted names are quoted, and CJK ordering follows the actual sample text. `wrapTextContour()` calls `fontSpec()` directly, so contour fit and paint resolve the identical stack. `defaultLayoutFits()` also passes the fitted lines as the sample text, matching paint's CJK ordering.

Docs updated: `page-text-pipeline.md`, `pipeline.md`, `translation-waterfall.md`, `cotrans-default-renderer.md`, `font-library.md`, `typesetting-pipeline-contract.md`.

## Evidence

- **RED** (before fixes, targeted 8 files): `npx vitest run src/offscreen/services/OcrManager.test.ts src/shared/utils/sourceLanguageHint.test.ts src/shared/utils/casingNormalization.test.ts src/offscreen/services/pipeline/PipelineLayout.test.ts src/offscreen/services/BubbleLayoutService.test.ts src/offscreen/utils/typesetLayout.test.ts src/offscreen/utils/cotransDefaultRenderer.test.ts src/offscreen/utils/canvasTypesetting.test.ts` → **16 failed | 366 passed**. Failures matched each finding: punctuation missing from `rawPolygons`; `WHO are you?`; all-caps acronym target unchanged; Hangul pages + `ドン`/`の`/`・` resolved `ja`; italic ignored in `renderTextBlocksBatch`/`renderRegionDefault`; `buildTextBlockItems` had no `isItalic`; leaked contour returned/grouped and noise guard omitted proposed contour; contour `ctx.font` was `26.09px "sans-serif"` instead of `fontSpec`'s unquoted stack.
- **GREEN targeted** (same 8 files after fixes): **8 files / 382 tests passed**; after the judge-pr leak-persistence additions, the pipeline/contour/italic suites pass **4 files / 135 tests**.
- **Full unit suite** (rebased onto `main` `68c9e547`): `npm test` → **193 files / 4487 tests passed** (one existing `PipelineOrchestrator.test.ts` call-shape assertion was updated to include the new trailing `isItalic=false` argument).
- **Gates:** `npm run lint` → 0 errors (94 pre-existing warnings); `npm run docs:check` → 0 shape violations (798 undocumented, baseline 880); `npm run docs:api` exit 0; `npm run build` exit 0.
- **Translation gate** (WebGPU, device, rebased onto `68c9e547`): `npx tsx scripts/webllm-matrix.mjs --label gate --repeats 2` → 2 truncations in `auto-en-zh` run 1 (all other runs 0); `node scripts/translation-gate.mjs --record --from /tmp/kites-matrix-gate.json --repeats 2` wrote receipt fingerprint `d49fc497e0e3` over 36 pipeline files; `node scripts/translation-gate.mjs` → **passed**: `auto-en-ja` 4/52 (band 5–7), `auto-en-zh` 1/36 (0–0), `auto-en-zh-real` 2/40 (3–3), `auto-vi-ja` 3/52 (3–6), `auto-vi-zh` 5/36 (2–11), `fr-en-fr` 2/36 (7–8), `ja-en-ja` 4/52 (4–5), `zh-en-zh` 2/36 (0–6), `zh-ru-zh` 0/36 (0–0); 16-slot `short-en-zh`/`short-vi-zh` skipped for comparison.
- **Core e2e:** `npm run e2e` → **3/3 passed** (`smoke-load` 2.0s, `gg-translate` 14.0s, `settings-matrix` 33.4s), 0 skipped.
- **Italic visual check:** real node-canvas render of one page block upright vs italic (`renderTextBlocksBatch(..., isItalic)`), both fitted at 45px, italic probe/paint fonts all `italic 45px sans-serif, …`, **5,330 differing pixels**; PNGs saved at `/tmp/kite161-italic-upright.png` and `/tmp/kite161-italic-italic.png` (copied to `renders/KITE-161/`).

## Decision

Contour and paint share one font-stack resolver; generic CSS families are never quoted and CJK ordering is chosen from the actual text. Protected acronyms are preserved only for uppercase tokens, with ordinary-word collisions removed. Leaked contours are rejected uniformly across single- and multi-region layout, and the noise guard's acceptance sees the exact contour assignment stores.

## Rejected / deferred

- **Studio simple-mode stack copy (`src/studio/canvas/studioTypeset.ts:490-494`)** — the audit's F1 note applies the same shared stack there, but that file belongs to the Studio canvas lane; deferred and recorded in the PR. Studio contour fit already calls `wrapTextContour()` and gains the shared stack automatically.
- **Contextual acronym disambiguation (`US` as country vs pronoun, `WHO` as organization vs question)** — removing ambiguous entries from unconditional protection fixes the reported dialogue corruption without inventing a context classifier; future work can reintroduce them contextually.
- **Low-severity audit findings and test gaps** — deferred to the later sweep by owner decision.

## Limitation

- `src/studio/canvas/studioTypeset.ts` simple-mode wrapping still builds its own quoted family stack, so its fit/paint parity with `fontSpec()` remains a Studio-lane follow-up.
- The protected-acronym set now treats ambiguous all-caps words (`US`, `WHO`, `MR`, `ID`, `PIN`, `AM`) as ordinary words; genuine all-caps abbreviations for those words will be sentence-cased.
