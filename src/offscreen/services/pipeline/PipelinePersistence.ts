import { db, type ImageRecord } from '../../../db';
import type { TextBlock } from '../../../db';
import type { TypesetMode } from '../../../shared/constants';
import type { Point2D } from '../../../shared/utils/geometry';
import type { PositionedLine } from '../../utils/contourTypeset';
import { getRenderedBlockGeometry, type RenderedBlockInfo } from '../../utils/canvasTypesetting';
import type { BubbleGeometry } from '../../engines/bubble/BaseBubbleEngine';
import { isUsableContourBox } from '../BubbleLayoutService';
import type { OcrResult } from '../../engines/ocr/BaseOcrEngine';
import type { PipelineConfig } from './PipelineContext';
import { sendRuntimeMessageSafely } from './PipelinePage';

/** Minimum fallback font size for a persisted block without measured size. */
const FALLBACK_PERSISTED_FONT_SIZE = 9;
/** Default text fill color when the renderer did not report one. */
const DEFAULT_TEXT_COLOR = '#000000';
/** Default text outline color when the renderer did not report one. */
const DEFAULT_STROKE_COLOR = '#FFFFFF';
/** Stroke value persisted when stroke output is disabled. */
const DISABLED_STROKE_COLOR = 'transparent';
/** Default persisted alignment when no non-auto override exists. */
const DEFAULT_ALIGNMENT = 'center';
/** Text stored when translation output is empty at persistence time. */
const MISSING_TRANSLATION_TEXT = 'Error';
/** Default reading direction when OCR did not provide one. */
const DEFAULT_DIRECTION = 'h';
/** Minimum points for a stored contour polygon. */
const MIN_CONTOUR_POINT_COUNT = 3;
/** Divisor that turns the shorter box side into a half-size border radius. */
const BORDER_RADIUS_DIVISOR = 2;

/**
 * Inputs for mapping OCR and render output into persisted text block rows.
 */
export interface BuildTextBlocksInput {
  /** Database id of the owning image row. */
  imageId: number;
  /** OCR regions and geometry. */
  ocrResult: OcrResult;
  /** Translated text aligned to OCR indices. */
  translatedTexts: string[];
  /** OCR indices preserved as artwork. */
  preservedArtwork: ReadonlySet<number>;
  /** Region-aligned bubble geometry, when a bubble tier ran. */
  bubbleGeometry?: BubbleGeometry;
  /** Per-OCR-index skip flags from the layout noise guard. */
  bubbleSkipped?: boolean[];
  /** Final render metadata keyed by original OCR index. */
  renderInfoByOcrIndex: ReadonlyMap<number, RenderedBlockInfo>;
  /** Parsed run configuration. */
  config: PipelineConfig;
  /** Page width used to reject leaked raw chamber contours. */
  pageWidth: number;
  /** Page height used to reject leaked raw chamber contours. */
  pageHeight: number;
}

/**
 * Completed page outputs needed to persist rows and close the job.
 *
 * @internal
 */
export interface PersistCompletedPageInput {
  /** Job whose completion is recorded. */
  jobId: number;
  /** Image row owning the clean plate and text blocks. */
  imageRecord: ImageRecord;
  /** OCR regions and geometry. */
  ocrResult: OcrResult;
  /** Translated text aligned to OCR indices. */
  translatedTexts: string[];
  /** OCR indices preserved as artwork. */
  preservedArtwork: ReadonlySet<number>;
  /** Region-aligned bubble geometry, when a bubble tier ran. */
  bubbleGeometry?: BubbleGeometry;
  /** Noise-guard skip flags per OCR index. */
  bubbleSkipped?: boolean[];
  /** Final render metadata keyed by OCR index. */
  renderInfoByOcrIndex: ReadonlyMap<number, RenderedBlockInfo>;
  /** Clean plate blob for the dashboard. */
  cleanedBlob: Blob;
  /** Baked page blob kept for lost-response recovery. */
  bakedBlob: Blob;
  /** Parsed run configuration. */
  config: PipelineConfig;
  /** Start timestamp used for duration logging and job metadata. */
  totalPipelineStart: number;
  /** Page width used to reject leaked raw chamber contours. */
  pageWidth: number;
  /** Page height used to reject leaked raw chamber contours. */
  pageHeight: number;
}

/**
 * Writes a completed status only if the background has not already failed the job.
 *
 * The background owns the terminal error state; the pipeline can finish after the background
 * abandons a long wait, and must not overwrite that stored error.
 *
 * @param jobId - Job whose completion is being recorded.
 * @param changes - Completion fields to write when the job is not already failed.
 * @returns Nothing.
 */
async function completeJobUnlessFailed(
  jobId: number,
  changes: Record<string, unknown>,
): Promise<void> {
  const job = await db.translationJobs.get(jobId);
  if (job?.status === 'error') {
    console.warn(`[PipelineOrchestrator] Job ${jobId} was failed by the background; not marking it complete.`);
    return;
  }
  await db.translationJobs.update(jobId, { status: 'completed', ...changes });
}

/**
 * Builds the completion metadata written to a finished translation job.
 *
 * Shared by the normal and no-text completion paths so Studio Page Info shows the same
 * runtime, engine, typography, and language fields for every completed job.
 *
 * @param config - Parsed run configuration.
 * @param totalPipelineStart - `performance.now()` timestamp taken when the job started.
 * @returns Completion fields merged into the job row.
 */
function buildCompletionMetadata(
  config: PipelineConfig,
  totalPipelineStart: number,
): Record<string, unknown> {
  return {
    completedAt: Date.now(),
    durationMs: Math.round(performance.now() - totalPipelineStart),
    ocrEngineId: config.ocrTier,
    inpaintTier: config.inpaintTier,
    colorTier: config.colorTier,
    translationEngineId: config.translationEngineId,
    bubbleMode: config.bubbleMode,
    renderFontPresetId: config.renderFontPresetId,
    renderFontBold: config.renderFontBold,
    sourceLang: config.sourceLang,
    targetLang: config.targetLang,
  };
}

/**
 * Reads an image blob as a base64 data URL.
 *
 * @param blob - Blob to encode.
 * @returns Data URL string produced by `FileReader`.
 */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.readAsDataURL(blob);
  });
}

/**
 * Whether a contour has enough points to be stored as a polygon.
 *
 * @param contourPoints - Candidate contour points.
 * @returns True when at least three points exist.
 */
function hasDrawableContour(contourPoints?: Point2D[]): contourPoints is Point2D[] {
  return Boolean(contourPoints && contourPoints.length >= MIN_CONTOUR_POINT_COUNT);
}

/**
 * Resolves the stored contour for one OCR region.
 *
 * Prefers the layout solver's contour, then converts the raw chamber contour into box-local
 * coordinates when no detailed contour exists and the raw contour is not a page-background leak.
 *
 * @param ocrResult - OCR result carrying detailed contour points.
 * @param bubbleGeometry - Region geometry with page-space contours.
 * @param index - OCR index of the region.
 * @param activeBox - Final persisted box.
 * @param pageWidth - Page width used to reject leaked raw chamber contours.
 * @param pageHeight - Page height used to reject leaked raw chamber contours.
 * @returns Box-local contour points or undefined.
 */
function resolvePersistedContour(
  ocrResult: OcrResult,
  bubbleGeometry: BubbleGeometry | undefined,
  index: number,
  activeBox: { x: number; y: number },
  pageWidth: number,
  pageHeight: number,
): Point2D[] | undefined {
  const detailedContour = ocrResult.contourPoints?.[index];
  if (detailedContour) return detailedContour;
  const chamberContour = bubbleGeometry?.contours?.[index];
  if (!chamberContour || !isUsableContourBox(chamberContour, pageWidth, pageHeight)) return undefined;
  return chamberContour.map((point) => ({
    x: point.x - activeBox.x,
    y: point.y - activeBox.y,
  }));
}

/**
 * Maps one OCR region to the persisted `TextBlock` row.
 *
 * @param index - OCR index of the block.
 * @param input - OCR output, render metadata, geometry, and configuration.
 * @returns Persisted text block row.
 */
function buildTextBlockRow(index: number, input: BuildTextBlocksInput): TextBlock {
  const {
    imageId,
    ocrResult,
    translatedTexts,
    preservedArtwork,
    bubbleGeometry,
    bubbleSkipped,
    renderInfoByOcrIndex,
    config,
  } = input;
  const text = ocrResult.texts[index];
  const box = ocrResult.boxes[index];
  const renderInfo = renderInfoByOcrIndex.get(index);
  // Renderer owns expansion, collision resolution, and fitting. Persist its final layout, not the
  // earlier OCR/typeset proposal; skipped blocks retain that fallback.
  const activeBox = (renderInfo && getRenderedBlockGeometry(renderInfo.dstPoints))
    || ocrResult.typesetBoxes?.[index]
    || box;
  const translatedText = translatedTexts[index] || MISSING_TRANSLATION_TEXT;
  const direction = ocrResult.directions && ocrResult.directions[index] ? ocrResult.directions[index] : DEFAULT_DIRECTION;

  // Persist the font size the renderer actually used; fall back to the OCR-detected block size if
  // the block was skipped.
  const fontSize = renderInfo?.fontSize
    ?? (ocrResult.fontSizes ? ocrResult.fontSizes[index] : undefined)
    ?? Math.max(FALLBACK_PERSISTED_FONT_SIZE, Math.floor(Math.min(activeBox.w, activeBox.h)));
  const contour = resolvePersistedContour(
    ocrResult,
    bubbleGeometry,
    index,
    activeBox,
    input.pageWidth,
    input.pageHeight,
  );
  const hasContour = hasDrawableContour(contour);
  const hasBubble = Boolean(
    bubbleGeometry
      && (ocrResult.typesetBoxes?.[index] || bubbleGeometry.proposals?.[index] || bubbleGeometry.carriers?.[index]),
  );
  const curvature = bubbleGeometry?.curvatures?.[index];
  const isContour = hasContour || Boolean(curvature?.isRounded);
  // Active bubble tiers contract: bubble text is 'contour', captions are 'simple'.
  // Disabled tier uses 'balloon' (Auto Balloon) on OCR bounds.
  const typesetMode: TypesetMode = hasBubble
    ? (isContour ? 'contour' : 'simple')
    : 'balloon';
  const borderRadius = hasBubble
    ? (curvature?.borderRadius ?? (isContour ? Math.min(activeBox.w, activeBox.h) / BORDER_RADIUS_DIVISOR : 0))
    : 0;
  const isRounded = hasBubble && isContour;
  const alignment = config.renderFontAlignment && config.renderFontAlignment !== 'auto'
    ? config.renderFontAlignment
    : DEFAULT_ALIGNMENT;
  const positionedLines: PositionedLine[] | undefined = renderInfo?.positionedLines;

  return {
    imageId,
    originalText: text,
    translatedText,
    posX: activeBox.x,
    posY: activeBox.y,
    width: activeBox.w,
    height: activeBox.h,
    fontSize,
    fontFamily: config.resolvedFontFamily,
    bold: config.renderFontBold,
    italic: config.renderFontItalic,
    align: alignment,
    color: renderInfo?.textColor ?? DEFAULT_TEXT_COLOR,
    strokeColor: config.renderFontStrokeDisabled
      ? DISABLED_STROKE_COLOR
      : (renderInfo?.strokeColor ?? DEFAULT_STROKE_COLOR),
    direction: renderInfo?.direction ?? direction,
    lines: renderInfo?.lines,
    lineSpacing: renderInfo?.lineSpacing,
    positionedLines,
    typesetMode,
    borderRadius,
    isRounded,
    // Box-relative organic contour so Studio contour mode restores the real bubble shape.
    contourPoints: contour,
    // Noise-guard absorbed fragments stay in the DB but flag the suppressed standalone render.
    isSkipped: Boolean(bubbleSkipped?.[index]),
    // Preserved artwork is never erased and never drawn.
    isArtwork: preservedArtwork.has(index),
    angle: renderInfo?.angle ?? ((ocrResult.angles && ocrResult.angles[index] !== undefined)
      ? Math.round(ocrResult.angles[index])
      : undefined),
  };
}

/**
 * Builds all persisted text block rows for one page.
 *
 * @param input - OCR output, translations, geometry, render metadata, and configuration.
 * @returns Rows to store for the image.
 * @internal
 */
export function buildTextBlocksToSave(input: BuildTextBlocksInput): TextBlock[] {
  return input.ocrResult.texts.map((_text, index) => buildTextBlockRow(index, input));
}

/**
 * Saves the untouched source image and clears stale rows when OCR found no text.
 *
 * @param jobId - Translation job identifier.
 * @param imageRecord - Image row for the job.
 * @param config - Parsed run configuration recorded on the completed job.
 * @param totalPipelineStart - `performance.now()` timestamp taken when the job started.
 * @returns Base64 data URL of the unchanged source image.
 * @internal
 */
export async function finishNoTextJob(
  jobId: number,
  imageRecord: ImageRecord,
  config: PipelineConfig,
  totalPipelineStart: number,
): Promise<string> {
  console.log('[PipelineOrchestrator] No text detected in image.');
  // If no text is detected, save the image as-is for the translated view.
  await db.images.update(imageRecord.id!, {
    translatedImageBlob: imageRecord.rawImageBlob,
    // Nothing was erased, so the delivered page is the source page. Persisting it keeps the
    // recovery path in the background able to hand this job's output to its tab.
    bakedImageBlob: imageRecord.rawImageBlob,
  });
  // Clear stale blocks from a prior run on this image (same dedup rule as the main path).
  await db.textBlocks.where({ imageId: imageRecord.id! }).delete();
  await completeJobUnlessFailed(jobId, buildCompletionMetadata(config, totalPipelineStart));
  return blobToBase64(imageRecord.rawImageBlob);
}

/**
 * Persists the clean plate, text rows, completion metadata, and completion notification.
 *
 * @param params - Completed page outputs and timing data.
 * @returns Nothing.
 * @internal
 */
export async function persistCompletedPage(params: PersistCompletedPageInput): Promise<void> {
  const {
    jobId,
    imageRecord,
    ocrResult,
    translatedTexts,
    preservedArtwork,
    bubbleGeometry,
    bubbleSkipped,
    renderInfoByOcrIndex,
    cleanedBlob,
    bakedBlob,
    config,
    totalPipelineStart,
    pageWidth,
    pageHeight,
  } = params;

  // Save back to DB (Dashboard gets the clean image, not the baked one).
  console.log('[PipelineOrchestrator] Saving raw clean results to database...');
  await db.images.update(imageRecord.id!, {
    translatedImageBlob: cleanedBlob,
    // What the content script receives, kept so a lost response can still be delivered.
    bakedImageBlob: bakedBlob,
  });

  const textBlocksToSave = buildTextBlocksToSave({
    imageId: imageRecord.id!,
    ocrResult,
    translatedTexts,
    preservedArtwork,
    bubbleGeometry,
    bubbleSkipped,
    renderInfoByOcrIndex,
    config,
    pageWidth,
    pageHeight,
  });

  // Clear stale text blocks from any prior run on this image to prevent duplicate rows.
  await db.textBlocks.where({ imageId: imageRecord.id! }).delete();
  if (textBlocksToSave.length > 0) {
    await db.textBlocks.bulkAdd(textBlocksToSave);
  }

  await completeJobUnlessFailed(jobId, buildCompletionMetadata(config, totalPipelineStart));

  // Notify active Studio or other dashboard tabs that this job is complete.
  sendRuntimeMessageSafely({
    type: 'JOB_COMPLETED',
    payload: { jobId },
  });

  const totalDuration = (performance.now() - totalPipelineStart).toFixed(2);
  console.log(`[PipelineOrchestrator] Full Pipeline finished in ${totalDuration}ms.`);
  console.log(`[PipelineOrchestrator] Pipeline complete for job ${jobId}`);
}
