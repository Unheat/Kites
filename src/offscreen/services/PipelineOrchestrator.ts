import { db } from '../../db';
import type { ModelInitializationStage } from '../../shared/types';
import type { StoryContextPayload } from '../../shared/storyContext';
import { analyzePageText } from './PageTextAnalysis';
import { loadHyphenationLanguage } from '../utils/hyphenation';
import { OcrManager } from './OcrManager';
import { TranslationManager, translationManager as defaultTranslationManager } from './TranslationManager';
import { InpaintManager, type InpaintTier } from './InpaintManager';
import { inpaintRegistry } from '../engines/inpaint/inpaintRegistry';
import { InpaintCacheManager } from './InpaintCacheManager';
import { ColorManager } from './ColorManager';
import { ColorCacheManager } from './ColorCacheManager';
import { colorRegistry } from '../engines/color/colorRegistry';
import type { ColorTierId } from '../../shared/colorTiers';
import { BubbleManager, bubbleManager as defaultBubbleManager } from './BubbleManager';
import {
  createOriginalPixelRaster,
  createPageRenderCanvas,
  createPipelineBubbleOwnership,
  decodeSourceBitmap,
  ensureRenderFontsLoaded,
  loadImageRecord,
  sendRuntimeMessageSafely,
} from './pipeline/PipelinePage';
import {
  createPipelineLifecycle,
  requestPopupState,
  resolvePipelineConfig,
} from './pipeline/PipelineContext';
import { resolvePipelineStages } from './pipeline/PipelineStages';
import {
  applyBubbleLayouts,
  buildTextBlockItems,
  detectPageTextColors,
  renderPageBlocks,
} from './pipeline/PipelineLayout';
import {
  blobToBase64,
  finishNoTextJob,
  persistCompletedPage,
} from './pipeline/PipelinePersistence';

/**
 * Manager instances injected into the pipeline orchestrator.
 */
export interface PipelineServices {
  /** OCR lifecycle manager. */
  ocrManager: OcrManager;
  /** Inpainting lifecycle manager. */
  inpaintManager: InpaintManager;
  /** Translation waterfall manager. */
  translationManager: TranslationManager;
  /** Bubble detection lifecycle manager. */
  bubbleManager: BubbleManager;
  /** Colorization lifecycle manager. */
  colorManager: ColorManager;
}

/**
 * Coordinates one page translation job: settings parsing, OCR, local stages, typesetting,
 * persistence, and completion notifications.
 */
export class PipelineOrchestrator {
  private services: PipelineServices;

  /**
   * Creates an orchestrator with optional service overrides for tests or Studio routes.
   *
   * @param services - Partial manager collection; omitted entries use shared defaults.
   */
  constructor(services?: Partial<PipelineServices>) {
    this.services = {
      ocrManager: services?.ocrManager ?? new OcrManager(),
      inpaintManager: services?.inpaintManager ?? new InpaintManager(),
      translationManager: services?.translationManager ?? defaultTranslationManager,
      bubbleManager: services?.bubbleManager ?? defaultBubbleManager,
      colorManager: services?.colorManager ?? new ColorManager(),
    };
  }

  /** Returns the inpaint lifecycle manager used by the pipeline. */
  public get inpaintManager(): InpaintManager {
    return this.services.inpaintManager;
  }

  /** Returns the OCR lifecycle manager used by the pipeline. */
  public get ocrManager(): OcrManager {
    return this.services.ocrManager;
  }

  /** Returns the colorization lifecycle manager used by the pipeline. */
  public get colorManager(): ColorManager {
    return this.services.colorManager;
  }

  /** Returns the bubble detection lifecycle manager used by the pipeline. */
  public get bubbleManager(): BubbleManager {
    return this.services.bubbleManager;
  }

  /**
   * Returns the inpaint lifecycle manager used by the pipeline.
   *
   * @returns Inpaint manager instance.
   */
  public getInpaintManager(): InpaintManager {
    return this.services.inpaintManager;
  }

  /**
   * Returns the OCR lifecycle manager used by the pipeline.
   *
   * @returns OCR manager instance.
   */
  public getOcrManager(): OcrManager {
    return this.services.ocrManager;
  }

  /**
   * Returns the translation waterfall manager used by the pipeline.
   *
   * @returns Translation manager instance.
   */
  public getTranslationManager(): TranslationManager {
    return this.services.translationManager;
  }

  /**
   * Returns the bubble lifecycle manager used by the pipeline.
   *
   * @returns Bubble manager instance.
   */
  public getBubbleManager(): BubbleManager {
    return this.services.bubbleManager;
  }

  /**
   * Returns the color lifecycle manager used by the pipeline.
   *
   * @returns Color manager instance.
   */
  public getColorManager(): ColorManager {
    return this.services.colorManager;
  }

  /**
   * Uses Simple Fill when a selected advanced inpaint model is not fully cached.
   *
   * @param requestedTier - The persisted inpaint tier requested by the user.
   * @returns A built-in or fully installed inpaint tier that will not trigger an implicit download.
   */
  private async resolveInstalledInpaintTier(requestedTier: string): Promise<InpaintTier> {
    const canonicalTier = requestedTier === 'aot' ? 'aotgan' : requestedTier;
    const registryEntry = inpaintRegistry[canonicalTier];
    if (!registryEntry) return canonicalTier as InpaintTier;

    const assets = [registryEntry.onnxUrl, registryEntry.dataUrl].filter((url): url is string => Boolean(url));
    const cached = await Promise.all(assets.map((url) => InpaintCacheManager.isModelCached(url)));
    if (cached.every(Boolean)) return canonicalTier as InpaintTier;

    console.warn(`[PipelineOrchestrator] Selected inpaint model ${canonicalTier} is not installed; using Simple Fill.`);
    return 'simple';
  }

  /**
   * Resolves color tier, falling back to 'none' if the model is not downloaded.
   *
   * @param requestedTier - Color tier ID requested in popup settings.
   * @returns Supported and cached color tier or 'none'.
   */
  private async resolveInstalledColorTier(requestedTier?: string): Promise<ColorTierId> {
    if (!requestedTier || requestedTier === 'none') return 'none';
    const entry = colorRegistry[requestedTier];
    if (!entry) return 'none';

    const isCached = await ColorCacheManager.isModelCached(entry.onnxUrl);
    if (isCached) return requestedTier as ColorTierId;

    console.warn(`[PipelineOrchestrator] Selected color model ${requestedTier} is not installed; disabling colorization.`);
    return 'none';
  }

  /**
   * Converts an image Blob into an ArrayBuffer for OCR and inpainting engines.
   *
   * @param blob - Source image data.
   * @returns The image bytes.
   */
  private async blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = reject;
      reader.readAsArrayBuffer(blob);
    });
  }

  /**
   * Runs one job end to end: loads settings and image, detects text and bubbles, runs translation,
   * colorization and inpainting, typesets the page, and persists the clean plate and text rows.
   *
   * Returns a base64 data URL of the baked image for the content script.
   *
   * @param jobId - Translation job identifier from the background queue.
   * @param onInitialization - Optional callback for model-initialization start and finish events.
   * @param storyContext - Optional story context resolved by the background for this job.
   * @returns Base64 data URL of the page with translated text burned in.
   */
  async runPipeline(
    jobId: number,
    onInitialization?: (
      jobId: number,
      phase: 'started' | 'finished',
      stage?: ModelInitializationStage,
      modelName?: string,
    ) => void,
    storyContext?: StoryContextPayload,
  ): Promise<string> {
    const lifecycle = createPipelineLifecycle(jobId, onInitialization);
    let sourceBitmap: ImageBitmap | null = null;

    try {
      console.log(`[PipelineOrchestrator] Starting pipeline for Job ID: ${jobId}`);
      await db.translationJobs.update(jobId, { status: 'processing' });

      const totalPipelineStart = performance.now();

      // 1. Parse settings once and resolve installed local-model tiers.
      const config = await resolvePipelineConfig(
        await requestPopupState(),
        (requestedTier) => this.resolveInstalledInpaintTier(requestedTier),
        (requestedTier) => this.resolveInstalledColorTier(requestedTier),
        storyContext,
      );
      const hyphenationPromise = loadHyphenationLanguage(config.targetLang);

      // 2. Load the image and prepare the shared pre-inpaint raster.
      const imageRecord = await loadImageRecord(jobId);
      console.log(`[PipelineOrchestrator] Loaded image blob. Size: ${imageRecord.rawImageBlob.size} bytes`);
      const imageBuffer = await this.blobToArrayBuffer(imageRecord.rawImageBlob);

      // Decode page dimensions once for the OCR geometry rules and reuse the bitmap for ownership.
      sourceBitmap = await decodeSourceBitmap(imageRecord.rawImageBlob);
      let pageWidth = sourceBitmap?.width;
      let pageHeight = sourceBitmap?.height;

      // One full-page original-pixel raster feeds per-bubble text color detection and balloon
      // ownership, which both sample the ORIGINAL pre-inpaint ink before OCR ownership gating.
      const raster = await createOriginalPixelRaster(
        sourceBitmap,
        imageRecord.rawImageBlob,
        pageWidth,
        pageHeight,
      );

      // 3. Prepare balloon ownership, then run OCR and region geometry projection.
      const { ownership, supportsBubbleLayout } = createPipelineBubbleOwnership({
        bubbleManager: this.services.bubbleManager,
        bubbleMode: config.bubbleMode,
        popupState: config.popupState,
        raster,
        targetLang: config.targetLang,
        makeLifecycle: lifecycle.make,
      });
      console.log(`[PipelineOrchestrator] Bubble check: mode=${config.bubbleMode}, supports=${supportsBubbleLayout}, ownership=${Boolean(ownership)}`);

      const ocrStart = import.meta.env.DEV ? performance.now() : 0;
      console.log(`[PipelineOrchestrator] Running OCR with ${config.ocrTier}...`);
      const analysis = await analyzePageText({
        ocrManager: this.services.ocrManager,
        imageBuffer,
        ocrTier: config.ocrTier,
        ocrContext: {
          sourceLang: config.sourceLang !== 'auto' ? config.sourceLang : undefined,
          pageWidth,
          pageHeight,
          sfxPolicy: config.sfxPolicy,
        },
        ownership,
        onOcrLifecycle: lifecycle.make('ocr', config.ocrTier),
      });
      const ocrResult = analysis.ocrResult;
      if (import.meta.env.DEV) {
        const ocrDuration = (performance.now() - ocrStart).toFixed(2);
        console.log(`[PipelineOrchestrator] OCR stage complete in ${ocrDuration}ms.`);
      }

      if (!ocrResult.texts || ocrResult.texts.length === 0) {
        return finishNoTextJob(jobId, imageRecord, config, totalPipelineStart);
      }

      // Per-bubble text color detection from the ORIGINAL image (before inpainting erases glyphs).
      const detectedTextColors = detectPageTextColors(
        raster?.ctx ?? null,
        ocrResult.boxes,
        raster?.width ?? 0,
        raster?.height ?? 0,
      );

      // 3.1 Region geometry projected from the per-line ownership resolved during OCR.
      const bubbleGeometry = analysis.bubbleGeometry;
      if (ownership) {
        console.log(`[PipelineOrchestrator] Balloon ownership: ${ownership.balloonCount} balloon(s), `
          + `${bubbleGeometry?.proposals.filter(Boolean).length ?? 0}/${ocrResult.boxes.length} region(s) framed`);
      }

      // 4. Translation, colorization, and inpainting in provider-dependent order.
      const { translatedTexts, cleanedImageBuffer, preservedArtwork } = await resolvePipelineStages({
        jobId,
        ocrResult,
        imageBuffer,
        config,
        managers: {
          translationManager: this.services.translationManager,
          colorManager: this.services.colorManager,
          inpaintManager: this.services.inpaintManager,
        },
        makeLifecycle: lifecycle.make,
      });

      // 5. Bake translated text into the page for the Live Web return.
      console.log('[PipelineOrchestrator] Baking translated text into Canvas for Live Web...');
      await ensureRenderFontsLoaded(config.resolvedFontFamily);
      await hyphenationPromise;

      const { cleanedBlob, canvas, ctx, width, height } = await createPageRenderCanvas(cleanedImageBuffer);
      pageWidth = width;
      pageHeight = height;

      const { items: textBlockItems, itemOcrIndices } = buildTextBlockItems({
        ocrResult,
        translatedTexts,
        detectedTextColors,
        preservedArtwork,
        config,
      });

      let bubbleSkipped: boolean[] | undefined;
      if (bubbleGeometry) {
        bubbleSkipped = applyBubbleLayouts({
          ctx,
          ocrResult,
          bubbleGeometry,
          items: textBlockItems,
          itemOcrIndices,
          pageWidth,
          pageHeight,
          config,
        });
      }

      const { renderInfoByOcrIndex } = renderPageBlocks({
        ctx,
        items: textBlockItems,
        itemOcrIndices,
        config,
        pageWidth,
        pageHeight,
      });

      const bakedBlob = await canvas.convertToBlob({ type: 'image/png' });
      const bakedBase64 = await blobToBase64(bakedBlob);

      // 6. Persist images, text rows, job completion, and dashboard notification.
      await persistCompletedPage({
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
      });
      return bakedBase64;
    } catch (error) {
      console.error(`[PipelineOrchestrator] Pipeline failed for job ${jobId}:`, error);
      await db.translationJobs.update(jobId, { status: 'error' });
      sendRuntimeMessageSafely({
        type: 'JOB_ERROR',
        payload: { jobId, error: error instanceof Error ? error.message : String(error) },
      });
      throw error; // Rethrow to let the caller know
    } finally {
      if (sourceBitmap && typeof sourceBitmap.close === 'function') {
        sourceBitmap.close();
      }
      lifecycle.finish();
    }
  }
}

/** Shared pipeline orchestrator instance used by the offscreen document and test harnesses. */
export const pipelineOrchestrator = new PipelineOrchestrator();
