import { db, type ImageRecord } from '../../../db';
import type { BubbleDetectionMode, ModelInitializationStage, PopupState } from '../../../shared/types';
import { isBubbleGpuAvailable } from '../../../shared/utils/hardwareUtils';
import { LANGUAGE_ORIENTATION_PRESETS } from '../../utils/canvasTypesetting';
import { createPageBubbleOwnership, type PageBubbleOwnership } from '../PageBubbleOwnership';
import type { BubbleManager } from '../BubbleManager';
import type { InitializationLifecycleCallback } from '../OcrManager';

/** CSS probe size used to trigger loading a specific font face before measurement. */
const FONT_LOAD_PROBE_SIZE_PX = 16;
/** CSS generic families that do not need an explicit font-face load. */
const GENERIC_FONT_FAMILIES = new Set(['sans-serif', 'serif', 'monospace', 'cursive', 'fantasy']);

/**
 * Shared original-pixel raster sampled by text color detection and balloon ownership.
 */
export interface OriginalPixelRaster {
  /** Full-page canvas holding the original, pre-inpaint pixels. */
  canvas: OffscreenCanvas;
  /** Read-friendly 2D context for the original page. */
  ctx: OffscreenCanvasRenderingContext2D;
  /** Raster width in pixels. */
  width: number;
  /** Raster height in pixels. */
  height: number;
}

/**
 * Render surface for the cleaned page plus the clean plate blob saved for the dashboard.
 */
export interface PageRenderCanvas {
  /** Clean plate blob stored as `translatedImageBlob`. */
  cleanedBlob: Blob;
  /** Canvas receiving the cleaned plate and translated text. */
  canvas: OffscreenCanvas;
  /** 2D context for the render canvas. */
  ctx: OffscreenCanvasRenderingContext2D;
  /** Canvas width in pixels. */
  width: number;
  /** Canvas height in pixels. */
  height: number;
}

/**
 * Inputs for creating the page's balloon ownership policy.
 */
export interface PipelineBubbleOwnershipParams {
  /** Bubble lifecycle manager owning tier engines. */
  bubbleManager: BubbleManager;
  /** Requested bubble detection tier. */
  bubbleMode: BubbleDetectionMode;
  /** Raw popup state forwarded to the bubble tier for GPU options. */
  popupState: PopupState | undefined;
  /** Original-pixel raster, or undefined when no raster could be built. */
  raster: OriginalPixelRaster | null;
  /** Target language used to decide whether fixed bubble rectangles are supported. */
  targetLang: string;
  /** Lifecycle factory for bubble engine initialization events. */
  makeLifecycle: (
    defaultStage: ModelInitializationStage,
    defaultModel?: string,
  ) => InitializationLifecycleCallback;
}

/**
 * Result of bubble ownership preparation for one page.
 */
export interface PipelineBubbleOwnershipResult {
  /** Ownership policy, present only when the bubble tier can run on this page. */
  ownership?: PageBubbleOwnership;
  /** Whether the target language honors fixed bubble rectangles. */
  supportsBubbleLayout: boolean;
}

/**
 * Loads the page image record for a job.
 *
 * @param jobId - Translation job identifier.
 * @returns The image row for the job.
 * @throws Error when the job has no image record.
 * @internal
 */
export async function loadImageRecord(jobId: number): Promise<ImageRecord> {
  const imageRecord = await db.images.where('jobId').equals(jobId).first();
  if (!imageRecord) {
    throw new Error(`Could not find image record for project ${jobId}`);
  }
  return imageRecord;
}

/**
 * Decodes the source image for page dimensions and raster preparation.
 *
 * @param blob - Raw source image blob.
 * @returns Decoded bitmap, or null when the environment cannot decode it.
 */
export async function decodeSourceBitmap(blob: Blob): Promise<ImageBitmap | null> {
  try {
    return await createImageBitmap(blob);
  } catch (error) {
    // Geometry rules stay inactive when dimensions are unavailable; the pipeline continues.
    if (import.meta.env.DEV) {
      console.warn('[PipelineOrchestrator] Source image dimensions unavailable; geometry battery inactive:', error);
    }
    return null;
  }
}

/**
 * Builds the shared original-pixel raster used before inpainting.
 *
 * @param sourceBitmap - Decoded source bitmap, if available.
 * @param rawImageBlob - Raw source image blob used when no decoded bitmap exists.
 * @param pageWidth - Known page width, if any.
 * @param pageHeight - Known page height, if any.
 * @returns Raster when a canvas context is available, otherwise null.
 */
export async function createOriginalPixelRaster(
  sourceBitmap: ImageBitmap | null,
  rawImageBlob: Blob,
  pageWidth?: number,
  pageHeight?: number,
): Promise<OriginalPixelRaster | null> {
  const width = sourceBitmap?.width ?? (pageWidth || 0);
  const height = sourceBitmap?.height ?? (pageHeight || 0);
  if (width <= 0 || height <= 0) return null;

  try {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    if (sourceBitmap) {
      ctx.drawImage(sourceBitmap, 0, 0);
    } else {
      const tempBitmap = await createImageBitmap(rawImageBlob);
      try {
        ctx.drawImage(tempBitmap, 0, 0);
      } finally {
        tempBitmap.close();
      }
    }
    return { canvas, ctx, width, height };
  } catch (error) {
    // Environments without OffscreenCanvas degrade to null-color and raw-box fallbacks.
    console.warn('[PipelineOrchestrator] Original-pixel raster unavailable; using fallback colors and boxes:', error);
    return null;
  }
}

/**
 * Creates the cleaned-plate canvas that will receive translated text.
 *
 * @param cleanedImageBuffer - Page bytes after colorization and inpainting.
 * @returns Render canvas, its blob, its context, and page dimensions.
 */
export async function createPageRenderCanvas(cleanedImageBuffer: ArrayBuffer): Promise<PageRenderCanvas> {
  const cleanedBlob = new Blob([cleanedImageBuffer], { type: 'image/png' });
  const bitmap = await createImageBitmap(cleanedBlob);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
    // Draw the clean inpainted image.
    ctx.drawImage(bitmap, 0, 0);
    return { cleanedBlob, canvas, ctx, width: bitmap.width, height: bitmap.height };
  } finally {
    // Explicitly release backing GPU texture / compositor buffer to prevent RAM spikes.
    if (typeof bitmap.close === 'function') {
      bitmap.close();
    }
  }
}

/**
 * Sends a background notification without letting a closed runtime fail the job.
 *
 * @param message - Runtime message payload to send.
 * @returns Nothing; delivery errors are logged.
 */
export function sendRuntimeMessageSafely(message: unknown): void {
  try {
    // Use the callback form so a receiverless runtime reports through `lastError` instead of
    // rejecting an unhandled promise. Reading `lastError` marks it as handled.
    const result = chrome.runtime.sendMessage(message, () => {
      void chrome.runtime.lastError;
    }) as unknown;
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      (result as Promise<unknown>).catch((error: unknown) => {
        console.warn('[PipelineOrchestrator] Background notification failed:', error);
      });
    }
  } catch (error) {
    console.warn('[PipelineOrchestrator] Background notification failed:', error);
  }
}

/**
 * Creates balloon ownership for the page when the selected tier can run.
 *
 * @param params - Bubble manager, tier, page raster, and settings.
 * @returns Ownership policy when available and the target's layout support flag.
 */
export function createPipelineBubbleOwnership(
  params: PipelineBubbleOwnershipParams,
): PipelineBubbleOwnershipResult {
  const { bubbleManager, bubbleMode, popupState, raster, targetLang, makeLifecycle } = params;
  // Legacy CJK/RTL rendering does not honor fixed bubble rectangles.
  const supportsBubbleLayout = (LANGUAGE_ORIENTATION_PRESETS[targetLang.toLowerCase().trim()] ?? 'h') === 'h';
  if (bubbleMode === 'off') {
    void bubbleManager.destroy();
    return { supportsBubbleLayout };
  }
  if (!supportsBubbleLayout || !raster) return { supportsBubbleLayout };

  const ownership = createPageBubbleOwnership({
    acquireEngine: async () => {
      try {
        return await bubbleManager.acquireEngine(bubbleMode, popupState, makeLifecycle('bubble', bubbleMode));
      } catch (error) {
        if (bubbleMode !== 'neural') throw error;
        console.warn('[PipelineOrchestrator] YOLO unavailable; using off bubble mode for this run.', error);
        return { engine: null, release: () => {} };
      }
    },
    canvas: raster.canvas,
    // Supplied lazily: pages with at most one raw line never run the bubble tier, and an eager
    // copy retains a full-page ImageData for nothing.
    image: () => raster.ctx.getImageData(0, 0, raster.width, raster.height),
    pageWidth: raster.width,
    pageHeight: raster.height,
    bubbleMode,
    popupState,
    resolveOptions: (state) => ({ preferGpu: state ? isBubbleGpuAvailable(state) : false }),
    onUnavailable: async () => {
      await bubbleManager.resetNeural();
      sendRuntimeMessageSafely({
        type: 'MODEL_DOWNLOAD_ERROR',
        payload: {
          modelId: 'bubble-yolo',
          error: 'YOLO initialization failed; bubble detection disabled for this session.',
        },
      });
    },
  });

  return { ownership, supportsBubbleLayout };
}

/**
 * Loads the resolved font families before canvas measurement runs.
 *
 * `document.fonts.ready` waits only for faces already requested; explicitly loading each named
 * family makes sure measurement does not silently use a fallback face and collapse the layout.
 *
 * @param fontFamily - CSS font-family stack resolved from the render preset.
 * @returns Resolves after load requests settle and font readiness completes.
 */
export async function ensureRenderFontsLoaded(fontFamily: string): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  const families = fontFamily.split(',').map((family) => family.trim().replace(/^["']|["']$/g, ''));
  for (const family of families) {
    if (!family || GENERIC_FONT_FAMILIES.has(family.toLowerCase())) continue;
    await document.fonts.load(`${FONT_LOAD_PROBE_SIZE_PX}px "${family}"`).catch((error) => {
      console.warn(`[PipelineOrchestrator] Could not preload font family "${family}"; measurement can use a fallback.`, error);
    });
  }
  await document.fonts.ready;
}
