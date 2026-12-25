# Devlog 132: Scoped single-line artwork classification and glyph-size baseline

- **Date:** 2026-12-15
- **Feature/Task:** Stop one-line OCR results from skipping artwork protection, and measure the display-lettering ratio against a baseline in the same unit as the block glyph size.
- **Status:** Completed on `main`.

## Objective

A one-line Studio crop or one-line page must keep its sound-effect lettering and fragments. On multi-line pages, the display-lettering rule must compare a block's glyph size with a body baseline measured from glyph sizes, not from merged box sides.

## Root causes

1. **Single-line early return** — `OcrManager.mergeTextBlocks` returned as soon as `rawTexts.length <= 1`, before cleaning, classification, and mask selection. The guard is intentional legacy: removing it wholesale was tried and rolled back (devlog 102). So every one-line Studio crop skipped the artwork classifier and its polygon stayed in the erase mask.
2. **Mixed size units** — `computeGlyphRatios` divided the block font size (glyph height) by a baseline built from merged box short sides. Multi-line and multi-column boxes inflated the baseline, so genuine large lettering scored below its true glyph-to-body ratio.
3. **Some classifier tests carried old-unit numbers** — the 2.0 cut had been measured with the box-short-side baseline (devlog 095). In glyph-size units the same page reads differently, so the cut had to be re-measured.

## Implementation

1. **Probe** — recreated `src/test/scripts/probeArtworkClassification.ts`. It runs real OCR + merge on `src/test/test-img/image1.jpg` … `image8.png` (or paths passed on the command line) and prints per block: text, lines, box, font size, legacy box-side ratio, glyph-size ratio, verdicts, and both baselines.
2. **Logs** — `OcrManager` now prints the glyph baseline once and adds `ratio`, `lines`, `inBubble`, and `score` to the `Marked … artwork block(s)` line. The single-line path logs `ratio=n/a`.
3. **Single-line path** — `OcrManager.classifySingleLine` runs only on the `rawTexts.length <= 1` branch; it keeps the guard and does not run merge, geometry filters, or bubble detection. It classifies the text with `glyphRatio: undefined`, `lineCount: 1`, `inBubble: false`, builds the same `artwork` list as the merged path, and applies `resolveSfxPolicyStrategy` + `isPreservedArtwork`: preserved artwork (fragments always; sound effects under `preserve`) is removed from `rawPolygons`; a `translate-plainly` sound effect keeps its mask.
4. **Baseline unit** — `computeGlyphRatios` computes every block's glyph size first (font size when positive; box short side for a single line without one; multi-line without font size stays unknown), then takes the character-weighted median of those same sizes. Fewer than 3 measurable blocks leaves every ratio `undefined`. The unused `boxShortSideRatio` field and output were removed from `OcrManager` and `ArtworkClassifier`.
5. **Threshold** — `DISPLAY_LETTERING_RATIO` changed from 2.0 to **2.5** from the measured fixture gap below. The architecture table in `docs/architecture/page-text-pipeline.md` was updated.
6. **Guard kept** — one-line results still skip the merge graph and the geometry battery; only classification and preserve-mask exclusion run (devlog 102 decision).

## Evidence

**Probe, real OCR v6-small, before the fix (baselines in source pixels):**

| Page | Blocks | Legacy baseline (box sides) | Glyph baseline | Highest non-fragment text ratio (new units) | Note |
|---|---|---|---|---|---|
| image1 (textbook) | 15 | 102.0 | 25.0 | 1.52 (`はあ…`); 2.64 `きゅう休けい。` vetoed by `。` | marked 7 |
| image2 (font sample) | 5 | 199.0 | 178.0 | 1.77 (`Messy`) | — |
| image3 (UI) | 18 | 51.0 | 42.0 | 1.76 | — |
| image4 (manga) | 4 | 123.0 | 49.0 | 1.24 | — |
| image5 (one merged block) | 1 | — | — | — | no baseline, unchanged |
| image6 (manga) | 18 | 48.0 | 29.0 | **2.45** (`老信我！`, 71 px vs 29 px) | hand lettering `ボ口` 2.72 (`79 px`) |
| image7 (phone UI) | 23 | 138.0 | 45.0 | `CÃ HOI` 2.22, `ÃOI` 2.91 (thumbnail lettering) | no dialogue on page |
| image8 (English comic) | 14 | 55.0 | 16.0 | 1.25 | — |

- Under the new baseline with the old **2.0** cut, image6 dialogue `老信我！` (2.45×) became `display-lettering` — a false positive on a real line.
- Measured gap in glyph-size units: real dialogue max **2.45×** (`老信我！`, image6) versus smallest hand-lettered block above it **2.72×** (`ボ口`, image6). Threshold set to **2.5** inside that gap.
- **Known limit:** the original reported page from devlogs 095/100 (old baseline 72 px, 25 blocks) is not in this workspace, so its 5.63× brush block and 2.23× glyph could not be re-measured in the new units. On every fixture with a baseline the glyph baseline is 1.12×–4.08× smaller than the old box-side baseline, so old ratios rise; the 2.23× block would need a baseline shrink above 1.12× to stay over 2.5. This was accepted from the fixture gap, not proven on that page.
- **Probe diff after the change** (same OCR output): `老信我！` stays text; image7 `ÃOI` changes from `fragment` to `display-lettering` (both preserved under `preserve`; only `translate-plainly` differs); `CÃ HOI` stays text. No other fixture verdict changes.

**Tests added:**

- `OcrManager.test.ts` — 4 single-line cases through `processImage`: `ピクン` under `preserve` (artwork, empty mask), `茶` under `translate-plainly` (fragment, empty mask), `ピクン` under `translate-plainly` (artwork, mask kept), real dialogue (no artwork, mask kept).
- `OcrManager.test.ts` — 3 baseline cases: merged 2-line blocks inflate box sides to 90 px against 40 px glyphs, so a 120 px single line is display-lettering only with the glyph baseline (3.0× vs old 1.33×); the measured 2.45× `老信我！` stays dialogue; two measurable blocks disable size rules.
- `SoundEffectClassifier.test.ts` — measured cut tests updated to 2.72× (`ボ口`, flagged) and 2.45× (`老信我！`, not flagged).

**Commands (2026-12-15):**

- `npx vitest run src/shared/sfx/SoundEffectClassifier.test.ts src/offscreen/services/OcrManager.test.ts src/offscreen/services/StudioOcr.test.ts src/offscreen/services/PipelineOrchestrator.test.ts` — passed.
- `npm test` — 153 files passed, 1757 tests passed.
- `npx tsc -b` — exit 0.
- `npm run lint` — 0 errors, 48 pre-existing warnings.
- `npx tsx src/test/scripts/probeArtworkClassification.ts` — before and after runs compared.

## Decision

- The single-line guard stays, but a single line is now classified with text-only evidence and follows the same preserve rule and mask exclusion as the merged path. There is no baseline on a one-line page, so the size rule never fires there; `inBubble` is `false` because no ownership pass runs. A one-line short Latin block such as `OK` can be kept by the same text-only rules as a multi-line page without ownership — the safe direction (keeping ink is recoverable; erasing it is not).
- Both sides of the display-lettering ratio use glyph sizes. The measured cut is **2.5×** (gap 2.45× dialogue to 2.72× hand lettering on fixtures); any future change to the baseline unit requires re-measuring the cut, not reusing the old number.
