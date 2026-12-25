/**
 * Probe: artwork classification ratios on real pages.
 *
 * Runs real OCR and the full merge/filter path through OcrManager, then prints, for each merged
 * block: text, line count, box, font size, the legacy box-short-side ratio, the glyph-size ratio,
 * and the artwork verdict under both ratios. It also prints both baseline values per page.
 *
 * The two baselines are computed from the merged result here so the same OCR output can be
 * compared before and after the OcrManager baseline change.
 *
 * Usage: npx tsx src/test/scripts/probeArtworkClassification.ts [image paths...]
 * With no paths, runs the fixture pages image1.jpg through image8.png in src/test/test-img/.
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { loadImage } from 'canvas';
import { OcrManager } from '../../offscreen/services/OcrManager';
import type { OcrResult } from '../../offscreen/engines/ocr/BaseOcrEngine';
import { defaultArtworkClassifier } from '../../shared/sfx/SoundEffectClassifier';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_IMAGE_DIR = path.join(__dirname, '..', 'test-img');
const TEST_IMAGES = [
  'image1.jpg', 'image2.jpg', 'image3.jpg', 'image4.jpg',
  'image5.png', 'image6.jpg', 'image7.jpg', 'image8.png',
];

/** Minimum number of measurable blocks needed to form a body-text baseline. */
const MIN_BLOCKS_FOR_BASELINE = 3;

/**
 * Character-weighted median of the given block sizes.
 *
 * @param pairs - One size and glyph-count weight per measurable block.
 * @returns Median size, or undefined when no block is measurable.
 */
function weightedMedian(pairs: { size: number; weight: number }[]): number | undefined {
  const known = pairs.filter((pair) => pair.size > 0).sort((a, b) => a.size - b.size);
  if (known.length === 0) return undefined;
  const totalWeight = known.reduce((sum, pair) => sum + pair.weight, 0);
  let accumulated = 0;
  for (const pair of known) {
    accumulated += pair.weight;
    if (accumulated >= totalWeight / 2) return pair.size;
  }
  return known[known.length - 1].size;
}

/**
 * Formats a ratio for one log line.
 *
 * @param ratio - Ratio value, or undefined when the block has no measurable size.
 * @returns Two-decimal ratio text or `-`.
 */
function formatRatio(ratio: number | undefined): string {
  return ratio === undefined ? '-' : ratio.toFixed(2);
}

/**
 * Computes the legacy and glyph-size baselines for one merged OCR result.
 *
 * @param result - Merged OCR result with boxes, texts, font sizes and line counts.
 * @returns Both baselines and the per-block glyph sizes.
 */
function computeBaselines(result: OcrResult): {
  legacyBaseline: number | undefined;
  glyphBaseline: number | undefined;
  glyphSizes: number[];
} {
  const weights = result.texts.map((text) => Math.max(Array.from(text ?? '').length, 1));
  const shortSides = result.boxes.map((box) => Math.min(box.w, box.h));
  // Legacy baseline: weighted median of merged-box short sides, as the code did before this fix.
  const legacyBaseline = result.boxes.length >= MIN_BLOCKS_FOR_BASELINE
    ? weightedMedian(shortSides.map((size, index) => ({ size, weight: weights[index] })))
    : undefined;
  const glyphSizes = result.boxes.map((box, index) => {
    const fontSize = result.fontSizes?.[index];
    if (fontSize && fontSize > 0) return fontSize;
    return (result.lineCounts?.[index] ?? 1) <= 1 ? Math.min(box.w, box.h) : 0;
  });
  const measurable = glyphSizes
    .map((size, index) => ({ size, weight: weights[index] }))
    .filter((pair) => pair.size > 0);
  const glyphBaseline = measurable.length >= MIN_BLOCKS_FOR_BASELINE
    ? weightedMedian(measurable)
    : undefined;
  return { legacyBaseline, glyphBaseline, glyphSizes };
}

/**
 * Probes one image and prints per-block ratio lines.
 *
 * @param ocrManager - Shared OCR manager (reuses the loaded engine).
 * @param imagePath - Image file to process.
 * @returns Resolves when all lines are printed.
 */
async function probeImage(ocrManager: OcrManager, imagePath: string): Promise<void> {
  const image = await loadImage(imagePath);
  const buffer = fs.readFileSync(imagePath);
  const arrayBuffer = buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
  const result = await ocrManager.processImage(arrayBuffer, 'v6-small', {
    pageWidth: image.width,
    pageHeight: image.height,
    sfxPolicy: 'preserve',
  });
  const { legacyBaseline, glyphBaseline, glyphSizes } = computeBaselines(result);
  const marked = new Map((result.artwork ?? []).map((item) => [item.index, item.kind]));
  const name = path.basename(imagePath);
  console.log(
    `\n== ${name} ${image.width}x${image.height} blocks=${result.texts.length} ` +
    `legacyBaseline=${legacyBaseline === undefined ? '-' : legacyBaseline.toFixed(1)} ` +
    `glyphBaseline=${glyphBaseline === undefined ? '-' : glyphBaseline.toFixed(1)} ` +
    `marked=${result.artwork?.length ?? 0}`,
  );
  result.texts.forEach((text, index) => {
    const box = result.boxes[index];
    const glyphSize = glyphSizes[index] ?? 0;
    const legacyRatio = legacyBaseline && glyphSize > 0 ? glyphSize / legacyBaseline : undefined;
    const glyphRatio = glyphBaseline && glyphSize > 0 ? glyphSize / glyphBaseline : undefined;
    const lineCount = result.lineCounts?.[index];
    const score = result.scores?.[index];
    const oldVerdict = defaultArtworkClassifier.classify({
      text, glyphRatio: legacyRatio, lineCount, score, inBubble: false,
    });
    const newVerdict = defaultArtworkClassifier.classify({
      text, glyphRatio, lineCount, score, inBubble: false,
    });
    console.log(
      `#${String(index).padStart(2, '0')} lines=${lineCount ?? 1} ` +
      `box=${Math.round(box?.w ?? 0)}x${Math.round(box?.h ?? 0)} ` +
      `font=${result.fontSizes?.[index] ?? '-'} ` +
      `legacy=${formatRatio(legacyRatio)} new=${formatRatio(glyphRatio)} ` +
      `oldKind=${oldVerdict.kind ?? '-'} newKind=${newVerdict.kind ?? '-'} ` +
      `current=${marked.get(index) ?? '-'} "${text}"`,
    );
  });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const imagePaths = args.length > 0
    ? args
    : TEST_IMAGES.map((name) => path.join(TEST_IMAGE_DIR, name)).filter((file) => fs.existsSync(file));
  if (imagePaths.length === 0) {
    console.error('No probe images found.');
    process.exit(1);
  }
  const ocrManager = new OcrManager();
  try {
    for (const imagePath of imagePaths) {
      await probeImage(ocrManager, imagePath);
    }
  } finally {
    await ocrManager.cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
