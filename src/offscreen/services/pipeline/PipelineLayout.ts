import type { OcrResult } from '../../engines/ocr/BaseOcrEngine';
import type { Point2D } from '../../../shared/utils/geometry';
import { detectBlockTextColorsFromContext, type DetectedTextColor } from '../../utils/textColorDetection';
import {
  measureBubbleLayoutFontSize,
  renderTextBlocksBatch,
  type RenderedBlockInfo,
  type TextBlockItem,
} from '../../utils/canvasTypesetting';
import { resolveBubbleLayoutsDetailed, type BubbleGeometry, type BubbleLayoutInput } from '../BubbleLayoutService';
import type { PipelineConfig } from './PipelineContext';

/** Minimum number of points a polygon needs to describe a drawable contour. */
const MIN_CONTOUR_POINT_COUNT = 3;
/** Fallback minimum font size used to clamp OCR block sizes before layout. */
const DEFAULT_RENDER_FONT_MIN_SIZE = 6;
/** Stroke value passed to the renderer when stroke output is disabled. */
const DISABLED_STROKE_COLOR = 'transparent';

/** Box dimensions used by contour styling helpers. */
type BoxSize = { w: number; h: number };

/** Curvature metadata produced by a bubble tier. */
type BubbleCurvature = { isRounded: boolean; borderRadius: number };

/**
 * Text blocks prepared for rendering plus their original OCR indices.
 */
export interface TextBlockBuildResult {
  /** Renderer inputs in OCR order, excluding preserved artwork and polygon-less blocks. */
  items: TextBlockItem[];
  /** Original OCR index for each renderer input. */
  itemOcrIndices: number[];
}

/**
 * Inputs for building renderer text blocks from OCR and translation output.
 */
export interface BuildTextBlockItemsInput {
  /** OCR result with geometry and source text. */
  ocrResult: OcrResult;
  /** Translated text aligned with OCR indices. */
  translatedTexts: string[];
  /** Original-ink colors detected per OCR block. */
  detectedTextColors: (DetectedTextColor | null)[];
  /** OCR indices preserved as artwork; these are never painted. */
  preservedArtwork: ReadonlySet<number>;
  /** Parsed run configuration. */
  config: PipelineConfig;
}

/**
 * Inputs for resolving fixed bubble layouts and applying their styles.
 */
export interface ApplyBubbleLayoutsInput {
  /** Canvas context used for font measurement. */
  ctx: OffscreenCanvasRenderingContext2D;
  /** OCR result whose `typesetBoxes` and `contourPoints` are filled from the result. */
  ocrResult: OcrResult;
  /** Region-aligned bubble geometry. */
  bubbleGeometry: BubbleGeometry;
  /** Renderer inputs aligned with `itemOcrIndices`. */
  items: TextBlockItem[];
  /** Original OCR index for each renderer input. */
  itemOcrIndices: number[];
  /** Page width in pixels used for layout validation. */
  pageWidth: number;
  /** Page height in pixels used for layout validation. */
  pageHeight: number;
  /** Parsed run configuration with font settings. */
  config: PipelineConfig;
}

/**
 * Inputs for rendering all text blocks onto the page canvas.
 */
export interface RenderPageBlocksInput {
  /** Canvas context to paint on. */
  ctx: OffscreenCanvasRenderingContext2D;
  /** Renderer inputs in draw order. */
  items: TextBlockItem[];
  /** Original OCR index for each renderer input. */
  itemOcrIndices: number[];
  /** Parsed run configuration. */
  config: PipelineConfig;
  /** Page width in pixels. */
  pageWidth: number;
  /** Page height in pixels. */
  pageHeight: number;
}

/**
 * Render outcomes keyed by original OCR index.
 */
export interface RenderedPageBlocks {
  /** Final rendered metadata per OCR index. */
  renderInfoByOcrIndex: Map<number, RenderedBlockInfo>;
}

/**
 * Whether a contour has enough points to be drawable.
 *
 * @param contourPoints - Candidate contour points.
 * @returns True when at least three points exist.
 */
function hasDrawableContour(contourPoints?: Point2D[]): contourPoints is Point2D[] {
  return Boolean(contourPoints && contourPoints.length >= MIN_CONTOUR_POINT_COUNT);
}

/**
 * Resolves live layout mode and border radius for a region.
 *
 * Live layout rounds a derived radius to whole pixels; persistence keeps the unrounded value.
 *
 * @param contourPoints - Box-local contour, when present.
 * @param curvature - Tier curvature metadata, when present.
 * @param box - Proposed region size.
 * @returns Rounded flag, border radius, and typeset mode for layout inputs.
 */
function resolveLiveBubbleStyle(
  contourPoints: Point2D[] | undefined,
  curvature: BubbleCurvature | undefined,
  box: BoxSize,
): { isRounded: boolean; borderRadius: number; typesetMode: 'contour' | 'simple' } {
  const isContour = hasDrawableContour(contourPoints) || Boolean(curvature?.isRounded);
  if (!isContour) return { isRounded: false, borderRadius: 0, typesetMode: 'simple' };
  return {
    isRounded: true,
    borderRadius: curvature?.borderRadius || Math.round(Math.min(box.w, box.h) / 2),
    typesetMode: 'contour',
  };
}

/**
 * Picks the contour that measures a proposed bubble region.
 *
 * @param bubbleGeometry - Region geometry carrying page-space contours.
 * @param index - OCR index of the region.
 * @param proposed - Proposed box in page coordinates.
 * @param proposedContour - Explicit candidate contour from the layout solver, if any.
 * @returns Box-local contour points or undefined.
 */
function resolveCandidateContour(
  bubbleGeometry: BubbleGeometry,
  index: number,
  proposed: { x: number; y: number },
  proposedContour?: Point2D[],
): Point2D[] | undefined {
  return proposedContour
    ?? bubbleGeometry.contours?.[index]?.map((point) => ({
      x: point.x - proposed.x,
      y: point.y - proposed.y,
    }));
}

/**
 * Creates the font-fit acceptance callback for bubble layout resolution.
 *
 * @param context - Measurement context, geometry, block lookup, and run configuration.
 * @returns Acceptance predicate used by `resolveBubbleLayoutsDetailed`.
 */
function createBubbleLayoutAcceptor(context: {
  ctx: OffscreenCanvasRenderingContext2D;
  bubbleGeometry: BubbleGeometry;
  blockByOcrIndex: Map<number, TextBlockItem>;
  config: PipelineConfig;
}): BubbleLayoutInput['accept'] {
  const { ctx, bubbleGeometry, blockByOcrIndex, config } = context;
  return (index, proposed, _minimumFontRatio, proposedContour) => {
    const block = blockByOcrIndex.get(index);
    if (!block) return false;
    // Measure with the exact polygon this region will keep: a partition cell or sub-chamber
    // contour, not the whole shared chamber whose wide chords reject valid layouts.
    const contourPoints = resolveCandidateContour(bubbleGeometry, index, proposed, proposedContour);
    const curvature = bubbleGeometry.curvatures?.[index];
    const blockWithCurvature: TextBlockItem = {
      ...block,
      ...resolveLiveBubbleStyle(contourPoints, curvature, proposed),
      contourPoints,
    };
    const fitted = measureBubbleLayoutFontSize(
      ctx,
      blockWithCurvature,
      proposed,
      config.resolvedFontFamily,
      config.renderFontBold,
      config.targetLang,
      config.renderFontMinSize,
      { width: proposed.w, height: proposed.h },
      config.renderFontItalic,
    );
    const ok = fitted > 0;
    if (import.meta.env.DEV) {
      console.log(`[PipelineOrchestrator accept #${index}] ok=${ok} fitted=${fitted} text="${block.text}" proposed=${JSON.stringify(proposed)}`);
    }
    return ok;
  };
}

/**
 * Detects per-block original-ink colors from the pre-inpaint raster.
 *
 * @param ctx - Original-pixel context, or null when unavailable.
 * @param boxes - OCR boxes to sample.
 * @param width - Raster width in pixels.
 * @param height - Raster height in pixels.
 * @returns One detection result per box, or an empty list on failure.
 */
export function detectPageTextColors(
  ctx: OffscreenCanvasRenderingContext2D | null,
  boxes: OcrResult['boxes'],
  width: number,
  height: number,
): (DetectedTextColor | null)[] {
  if (!ctx || !boxes || boxes.length === 0) return [];
  try {
    return detectBlockTextColorsFromContext(ctx, boxes, width, height);
  } catch (error) {
    console.warn('[PipelineOrchestrator] Text color detection failed; using background-adaptive colors:', error);
    return [];
  }
}

/**
 * Builds renderer inputs from translation output and OCR geometry.
 *
 * @param input - OCR result, translations, detected colors, preserved artwork, and config.
 * @returns Renderer inputs and their OCR indices.
 */
export function buildTextBlockItems(input: BuildTextBlockItemsInput): TextBlockBuildResult {
  const { ocrResult, translatedTexts, detectedTextColors, preservedArtwork, config } = input;
  const items: TextBlockItem[] = [];
  const itemOcrIndices: number[] = [];

  for (let index = 0; index < translatedTexts.length; index++) {
    // Preserved artwork keeps its original ink: no inpaint and no overlay.
    if (preservedArtwork.has(index)) continue;
    const text = translatedTexts[index];
    const poly = ocrResult.polygons ? ocrResult.polygons[index] : null;
    const direction = ocrResult.directions && ocrResult.directions[index] ? ocrResult.directions[index] : 'h';
    const typesetBox = ocrResult.typesetBoxes && ocrResult.typesetBoxes[index] ? ocrResult.typesetBoxes[index] : undefined;
    if (text && poly) {
      const detectedColor = detectedTextColors[index] ?? undefined;
      items.push({
        text,
        polygon: poly,
        direction,
        typesetBox,
        // Per-bubble ink color detected on the original artwork; missing results keep the
        // renderer's background-adaptive fallback.
        textColor: detectedColor?.textColor,
        strokeColor: config.renderFontStrokeDisabled ? DISABLED_STROKE_COLOR : detectedColor?.strokeColor,
        fontSize: ocrResult.fontSizes
          ? Math.max(config.renderFontMinSize ?? DEFAULT_RENDER_FONT_MIN_SIZE, ocrResult.fontSizes[index])
          : undefined,
        angle: ocrResult.angles ? ocrResult.angles[index] : undefined,
        // Default renderer inputs: original source text and merged source line count.
        originalText: ocrResult.texts[index],
        sourceLineCount: ocrResult.lineCounts ? ocrResult.lineCounts[index] : undefined,
        alignment:
          config.renderFontAlignment && config.renderFontAlignment !== 'auto'
            ? config.renderFontAlignment
            : undefined,
        isItalic: config.renderFontItalic,
      });
      itemOcrIndices.push(index);
    }
  }

  return { items, itemOcrIndices };
}

/**
 * Resolves fixed bubble regions and updates renderer inputs with their layout metadata.
 *
 * @param input - Context, OCR result, geometry, renderer inputs, and configuration.
 * @returns Per-OCR-index skip flags from the noise guard.
 */
export function applyBubbleLayouts(input: ApplyBubbleLayoutsInput): boolean[] | undefined {
  const { ctx, ocrResult, bubbleGeometry, items, itemOcrIndices, pageWidth, pageHeight, config } = input;
  const blockByOcrIndex = new Map(itemOcrIndices.map((index, position) => [index, items[position]]));
  const detailed = resolveBubbleLayoutsDetailed({
    ...bubbleGeometry,
    boxes: ocrResult.boxes,
    directions: ocrResult.directions,
    angles: ocrResult.angles,
    pageWidth,
    pageHeight,
    accept: createBubbleLayoutAcceptor({ ctx, bubbleGeometry, blockByOcrIndex, config }),
    onDiagnostics: (counts) => console.log('[PipelineOrchestrator] Bubble layouts:', counts),
  });

  ocrResult.typesetBoxes = detailed.typesetBoxes;
  ocrResult.contourPoints = detailed.contourPoints;
  const skipped = detailed.skipped;

  itemOcrIndices.forEach((index, position) => {
    const typesetBox = ocrResult.typesetBoxes?.[index];
    const contour = detailed.contourPoints?.[index];
    items[position].typesetBox = typesetBox;
    items[position].contourPoints = contour;
    // Fragments absorbed into a dominant chamber must not render standalone. Only flag true so
    // ordinary blocks keep their exact object shape.
    if (skipped?.[index]) items[position].isSkipped = true;
    if (typesetBox) {
      const curvature = bubbleGeometry.curvatures?.[index];
      const style = resolveLiveBubbleStyle(contour, curvature, typesetBox);
      items[position].isRounded = style.isRounded;
      items[position].borderRadius = style.borderRadius;
      items[position].typesetMode = style.typesetMode;
    }
  });

  return skipped;
}

/**
 * Draws all text blocks and maps render metadata back to OCR indices.
 *
 * @param input - Canvas context, renderer inputs, page size, and configuration.
 * @returns Render metadata keyed by original OCR index.
 */
export function renderPageBlocks(input: RenderPageBlocksInput): RenderedPageBlocks {
  const { ctx, items, itemOcrIndices, config, pageWidth, pageHeight } = input;
  const renderInfos = renderTextBlocksBatch(
    ctx,
    items,
    config.targetLang,
    { width: pageWidth, height: pageHeight },
    config.resolvedFontFamily,
    config.renderFontBold,
    config.renderFontItalic,
  );
  const renderInfoByOcrIndex = new Map<number, RenderedBlockInfo>();
  for (let position = 0; position < renderInfos.length; position++) {
    const info = renderInfos[position];
    if (info) renderInfoByOcrIndex.set(itemOcrIndices[position], info);
  }
  return { renderInfoByOcrIndex };
}
