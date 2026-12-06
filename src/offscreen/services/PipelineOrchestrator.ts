import { db } from '../../db';
import type { TypesetMode } from '../../shared/constants';
import { DEFAULT_SFX_POLICY, isPreservedArtwork, resolveSfxPolicyStrategy } from '../../shared/sfx/sfxPolicy';
import { isPipelineAuditEnabled, logPipelineAudit } from './pipelineAudit';
import type { PopupState, ModelInitializationStage } from '../../shared/types';
import { OcrManager, type InitializationLifecycleCallback, type OcrTier } from './OcrManager';
import { TranslationManager, translationManager as defaultTranslationManager } from './TranslationManager';
import { InpaintManager } from './InpaintManager';
import type { InpaintTier } from './InpaintManager';
import type { Point2D } from '../engines/inpaint/BaseInpaintEngine';
import { inpaintRegistry } from '../engines/inpaint/inpaintRegistry';
import { InpaintCacheManager } from './InpaintCacheManager';
import { renderTextBlocksBatch, measureBubbleLayoutFontSize, getRenderedBlockGeometry, LANGUAGE_ORIENTATION_PRESETS, type TextBlockItem, type RenderedBlockInfo } from '../utils/canvasTypesetting';
import { detectBlockTextColorsFromContext, type DetectedTextColor } from '../utils/textColorDetection';
import { resolveRenderFontFamily } from '../../shared/renderFontPresets';
import { isBubbleGpuAvailable, isColorGpuAvailable } from '../../shared/utils/hardwareUtils';
import { BubbleManager, bubbleManager as defaultBubbleManager } from './BubbleManager';
import { createPageBubbleOwnership } from './PageBubbleOwnership';
import { DEFAULT_BUBBLE_MODE } from '../../shared/bubbleTiers';
import { analyzePageText } from './PageTextAnalysis';
import { resolveBubbleLayoutsDetailed, type BubbleGeometry } from './BubbleLayoutService';
import { loadHyphenationLanguage } from '../utils/hyphenation';
import type { ColorTierId } from '../../shared/colorTiers';
import { ColorManager } from './ColorManager';
import { ColorCacheManager } from './ColorCacheManager';
import { colorRegistry } from '../engines/color/colorRegistry';
import type { ColorEngineOptions } from '../engines/color/BaseColorEngine';

/**
 * Writes a completed status only if the background has not already failed the job.
 *
 * The pipeline keeps running after the background abandons a wait it heard nothing about for 60s,
 * and it used to finish by writing `completed` over the `error` the background had stored — which is
 * why a failed translation showed no error in the UI. The background owns the terminal error state.
 *
 * @param jobId - Job whose completion is being recorded.
 * @param changes - Completion fields to write when the job is not already failed.
 * @returns Nothing.
 */
async function completeJobUnlessFailed(
  jobId: number,
  changes: Record<string, unknown>
): Promise<void> {
  const job = await db.translationJobs.get(jobId);
  if (job?.status === 'error') {
    console.warn(`[PipelineOrchestrator] Job ${jobId} was failed by the background; not marking it complete.`);
    return;
  }
  await db.translationJobs.update(jobId, { status: 'completed', ...changes });
}


export interface PipelineServices {
  ocrManager: OcrManager;
  inpaintManager: InpaintManager;
  translationManager: TranslationManager;
  bubbleManager: BubbleManager;
  colorManager: ColorManager;
}

export class PipelineOrchestrator {
  private services: PipelineServices;

  constructor(services?: Partial<PipelineServices>) {
    this.services = {
      ocrManager: services?.ocrManager ?? new OcrManager(),
      inpaintManager: services?.inpaintManager ?? new InpaintManager(),
      translationManager: services?.translationManager ?? defaultTranslationManager,
      bubbleManager: services?.bubbleManager ?? defaultBubbleManager,
      colorManager: services?.colorManager ?? new ColorManager(),
    };
  }

  public get inpaintManager(): InpaintManager {
    return this.services.inpaintManager;
  }

  public get ocrManager(): OcrManager {
    return this.services.ocrManager;
  }

  public get colorManager(): ColorManager {
    return this.services.colorManager;
  }

  public get bubbleManager(): BubbleManager {
    return this.services.bubbleManager;
  }

  public getInpaintManager(): InpaintManager {
    return this.services.inpaintManager;
  }

  /** Returns the OCR lifecycle manager used by the pipeline. */
  public getOcrManager(): OcrManager {
    return this.services.ocrManager;
  }

  public getTranslationManager(): TranslationManager {
    return this.services.translationManager;
  }

  /** Returns the bubble lifecycle manager used by the pipeline. */
  public getBubbleManager(): BubbleManager {
    return this.services.bubbleManager;
  }

  /** Returns the color lifecycle manager used by the pipeline. */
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
   * Resolves color tier, falling back to 'none' if model is not downloaded.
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
   * Reads the project from IndexedDB, extracts text using OCR, runs the TranslationManager Waterfall, 
   * cleans the image using InpaintManager, and saves the output back to the database.
   * 
   * Returns a base64 DataURL of the "baked" image (with translated text burned in) 
   * for the Content Script to immediately display without layout breakage.
   */
  async runPipeline(
    jobId: number,
    onInitialization?: (
      jobId: number,
      phase: 'started' | 'finished',
      stage?: ModelInitializationStage,
      modelName?: string
    ) => void,
  ): Promise<string> {
    const activeInits = new Map<string, { stage?: ModelInitializationStage; modelName?: string }>();
    const makeLifecycle = (defaultStage: ModelInitializationStage, defaultModel?: string): InitializationLifecycleCallback => {
      return (phase, stage = defaultStage, modelName = defaultModel) => {
        const key = `${stage}:${modelName || 'default'}`;
        if (phase === 'started') {
          activeInits.set(key, { stage, modelName });
          onInitialization?.(jobId, 'started', stage, modelName);
        } else {
          activeInits.delete(key);
          onInitialization?.(jobId, 'finished', stage, modelName);
        }
      };
    };
    const finishInitializationLifecycle = (): void => {
      for (const [_, info] of activeInits) {
        onInitialization?.(jobId, 'finished', info.stage, info.modelName);
      }
      activeInits.clear();
    };

    let sourceBitmap: ImageBitmap | null = null;

    try {
      console.log(`[PipelineOrchestrator] Starting pipeline for Job ID: ${jobId}`);
      await db.translationJobs.update(jobId, { status: 'processing' });

      const totalPipelineStart = performance.now();

      // 1. Fetch user config
      const popupState = await new Promise<PopupState | undefined>((resolve) => {
        chrome.runtime.sendMessage({ type: 'GET_POPUP_STATE' }, (response) => {
          resolve(response as PopupState | undefined);
        });
      });
      const requestedInpaintTier = popupState?.activeInpaintId || 'none';
      const inpaintTier = await this.resolveInstalledInpaintTier(requestedInpaintTier);
      const requestedColorTier = (popupState?.activeColorId as ColorTierId) || 'none';
      const colorTier = await this.resolveInstalledColorTier(requestedColorTier);
      const sourceLang = popupState?.sourceLang || 'auto';
      const targetLang = popupState?.targetLang || 'en';
      const hyphenationPromise = loadHyphenationLanguage(targetLang);
      const ocrTier: OcrTier = popupState?.activeOcrId || 'v6-small';
      const resolvedFontFamily = resolveRenderFontFamily(popupState?.renderFontPresetId);
      const renderFontBold = popupState?.renderFontBold === true;

      // 2. Fetch image from DB
      const imageRecord = await db.images.where('jobId').equals(jobId).first();
      if (!imageRecord) {
        throw new Error(`Could not find image record for project ${jobId}`);
      }

      console.log(`[PipelineOrchestrator] Loaded image blob. Size: ${imageRecord.rawImageBlob.size} bytes`);
      const imageBuffer = await this.blobToArrayBuffer(imageRecord.rawImageBlob);

      // Decode page dimensions once for the OCR pre-filter battery (geometry rules)
      // and reuse the prepared decoded bitmap across pipeline stages (e.g. bubble carrier extraction).
      let pageWidth: number | undefined;
      let pageHeight: number | undefined;
      try {
        sourceBitmap = await createImageBitmap(imageRecord.rawImageBlob);
        pageWidth = sourceBitmap.width;
        pageHeight = sourceBitmap.height;
      } catch {
        // Geometry battery simply stays inactive when dimensions are unavailable.
      }

      // 2.5 Shared original-pixel raster. One full-page canvas feeds per-bubble text color
      // detection AND balloon ownership, which now resolves before merging (both must sample the
      // ORIGINAL pre-inpaint ink). It is built before OCR because ownership is decided inside the
      // OCR stage, on the prepared lines.
      let rawCanvas: OffscreenCanvas | null = null;
      let rawCtx: OffscreenCanvasRenderingContext2D | null = null;
      const rawWidth = sourceBitmap?.width ?? (pageWidth || 0);
      const rawHeight = sourceBitmap?.height ?? (pageHeight || 0);
      if (rawWidth > 0 && rawHeight > 0) {
        try {
          rawCanvas = new OffscreenCanvas(rawWidth, rawHeight);
          rawCtx = rawCanvas.getContext('2d', { willReadFrequently: true });
          if (rawCtx) {
            if (sourceBitmap) {
              rawCtx.drawImage(sourceBitmap, 0, 0);
            } else {
              const tempBitmap = await createImageBitmap(imageRecord.rawImageBlob);
              rawCtx.drawImage(tempBitmap, 0, 0);
              tempBitmap.close();
            }
          }
        } catch (err) {
          // Environments without OffscreenCanvas (or failed raster) degrade both
          // consumers to their null-color / raw-box fallbacks instead of failing the page.
          rawCanvas = null;
          rawCtx = null;
          console.warn('[PipelineOrchestrator] Original-pixel raster unavailable; using fallback colors and boxes:', err);
        }
      }

      // 2.6 Balloon ownership is resolved inside the OCR stage, per raw line, before any merging.
      // The disabled tier supplies no partitioner, so it keeps the legacy single-bucket merge.
      const bubbleMode = popupState?.bubbleMode ?? DEFAULT_BUBBLE_MODE;
      if (bubbleMode === 'off') {
        void this.services.bubbleManager.destroy();
      }
      // Legacy CJK/RTL rendering does not honor fixed bubble rectangles.
      const supportsBubbleLayout = (LANGUAGE_ORIENTATION_PRESETS[targetLang.toLowerCase().trim()] ?? 'h') === 'h';
      const ownership = bubbleMode !== 'off' && supportsBubbleLayout && rawCanvas && rawCtx
        ? createPageBubbleOwnership({
            acquireEngine: async () => {
              try {
                return await this.services.bubbleManager.acquireEngine(bubbleMode, popupState, makeLifecycle('bubble', bubbleMode));
              } catch (error) {
                if (bubbleMode !== 'neural') throw error;
                console.warn('[PipelineOrchestrator] YOLO unavailable; using off bubble mode for this run.', error);
                return { engine: null, release: () => {} };
              }
            },
            canvas: rawCanvas,
            // Supplied lazily: pages with at most one raw line never run the
            // bubble tier, and an eager copy retains a full-page ImageData for nothing.
            image: () => rawCtx.getImageData(0, 0, rawWidth, rawHeight),
            pageWidth: rawWidth,
            pageHeight: rawHeight,
            bubbleMode,
            popupState,
            resolveOptions: (state) => ({ preferGpu: state ? isBubbleGpuAvailable(state) : false }),
            onUnavailable: async () => {
              await this.services.bubbleManager.resetNeural();
              try {
                chrome.runtime.sendMessage({
                  type: 'MODEL_DOWNLOAD_ERROR',
                  payload: { modelId: 'bubble-yolo', error: 'YOLO initialization failed; bubble detection disabled for this session.' },
                }).catch(() => {});
              } catch (error) {
                console.warn('[PipelineOrchestrator] Could not notify UI about YOLO initialization failure:', error);
              }
            },
          })
        : undefined;
      console.log(`[PipelineOrchestrator] Bubble check: mode=${bubbleMode}, supports=${supportsBubbleLayout}, ownership=${Boolean(ownership)}`);

      // 3. OCR Detection. OcrManager owns lazy model initialization and cache lifecycle.
      const ocrStart = import.meta.env.DEV ? performance.now() : 0;
      console.log(`[PipelineOrchestrator] Running OCR with ${ocrTier}...`);
      // Shared prefix with Studio: OCR (ownership-gated) then region geometry projection.
      const analysis = await analyzePageText({
        ocrManager: this.services.ocrManager,
        imageBuffer,
        ocrTier,
        ocrContext: {
          sourceLang: sourceLang !== 'auto' ? sourceLang : undefined,
          pageWidth,
          pageHeight,
          sfxPolicy: popupState?.sfxPolicy,
        },
        ownership,
        onOcrLifecycle: makeLifecycle('ocr', ocrTier),
      });
      const ocrResult = analysis.ocrResult;
      if (import.meta.env.DEV) {
        const ocrDuration = (performance.now() - ocrStart).toFixed(2);
        console.log(`[PipelineOrchestrator] OCR stage complete in ${ocrDuration}ms.`);
      }
      
      if (!ocrResult.texts || ocrResult.texts.length === 0) {
        console.log(`[PipelineOrchestrator] No text detected in image.`);
        // If no text, we just save the image as is for translated
        await db.images.update(imageRecord.id!, {
          translatedImageBlob: imageRecord.rawImageBlob,
          // Nothing was erased, so the delivered page is the source page. Persisting it keeps the
          // recovery path in the background able to hand this job's output to its tab.
          bakedImageBlob: imageRecord.rawImageBlob
        });
        // Clear stale blocks from a prior run on this image (same dedup rule as the main path).
        await db.textBlocks.where({ imageId: imageRecord.id! }).delete();
        await completeJobUnlessFailed(jobId, {});

        // Convert to base64 to return
        return new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result as string);
          reader.readAsDataURL(imageRecord.rawImageBlob);
        });
      }

      // Per-bubble text color detection from the ORIGINAL image (before any
      // inpainting erases the glyphs). Best-effort: nulls and failures fall back
      // to the render-time background-adaptive black/white picker.
      let detectedTextColors: (DetectedTextColor | null)[] = [];
      if (rawCtx && ocrResult.boxes && ocrResult.boxes.length > 0) {
        try {
          detectedTextColors = detectBlockTextColorsFromContext(rawCtx, ocrResult.boxes, rawWidth, rawHeight);
        } catch (err) {
          console.warn('[PipelineOrchestrator] Text color detection failed; using background-adaptive colors:', err);
        }
      }

      // 3.1 Region geometry projected from the per-line ownership resolved during OCR.
      const bubbleGeometry: BubbleGeometry | undefined = analysis.bubbleGeometry;
      // OCR-index-aligned flags for fragments absorbed into a dominant chamber (noise guard).
      let bubbleSkipped: boolean[] | undefined;
      if (ownership) {
        console.log(`[PipelineOrchestrator] Balloon ownership: ${ownership.balloonCount} balloon(s), ` +
          `${bubbleGeometry?.proposals.filter(Boolean).length ?? 0}/${ocrResult.boxes.length} region(s) framed`);
      }

      // 4. Colorization & Inpainting & Translation Stage
      const inpaintPolygons = (ocrResult.rawPolygons || ocrResult.polygons || []) as Point2D[][];
      const shouldInpaint = inpaintTier !== 'none' && inpaintPolygons.length > 0;
      const activeTranslationEngineId = popupState?.activeEngineId || 'cloudflare-translate';
      const isLocalTranslation = activeTranslationEngineId === 'webllm';
      const stage2Start = import.meta.env.DEV ? performance.now() : 0;

      let translatedTexts: string[];
      let baseImageForInpaint: ArrayBuffer = imageBuffer;
      let cleanedImageBuffer: ArrayBuffer = imageBuffer;

      // 'preserve' keeps sound effects as artwork; 'translate-plainly' erases and renders them.
      // Fragments are never language, so they are always left alone; sound effects and display
      // lettering follow the user's policy. Resolved before translation because those blocks are
      // never painted, so translating them spends tokens on text the renderer discards.
      const artworkStrategy = resolveSfxPolicyStrategy(popupState?.sfxPolicy ?? DEFAULT_SFX_POLICY);
      const preservedArtwork = new Set(
        (ocrResult.artwork ?? [])
          .filter((item) => isPreservedArtwork(item.kind, artworkStrategy))
          .map((item) => item.index),
      );

      const executeTranslation = () => {
        // Translate only the blocks that will be painted, then put the result back in OCR order so
        // every downstream index (masks, colours, persistence) keeps its meaning.
        const translatableIndices = ocrResult.texts
          .map((_text, index) => index)
          .filter((index) => !preservedArtwork.has(index));
        const translatableTexts = translatableIndices.map((index) => ocrResult.texts[index]);

        if (translatableTexts.length === 0) {
          return Promise.resolve([...ocrResult.texts]);
        }

        return this.services.translationManager
          .processTranslation(translatableTexts, sourceLang, targetLang, makeLifecycle('translation', activeTranslationEngineId), popupState)
          .then((r) => {
            if (import.meta.env.DEV) {
              console.log(`[PipelineOrchestrator] Translation branch finished in ${(performance.now() - stage2Start).toFixed(2)}ms.`);
            }
            const merged = [...ocrResult.texts];
            translatableIndices.forEach((index, position) => {
              merged[index] = r?.[position] ?? ocrResult.texts[index];
            });
            return merged;
          })
          .catch((err) => {
            console.warn(`[PipelineOrchestrator] Translation branch failed; preserving original source texts so pipeline does not stop:`, err);
            return ocrResult.texts;
          });
      };

      const executeColorization = async (): Promise<ArrayBuffer> => {
        if (colorTier === 'none') {
          void this.services.colorManager.destroy();
          return imageBuffer;
        }

        const colorStart = import.meta.env.DEV ? performance.now() : 0;
        console.log(`[PipelineOrchestrator] Running manga colorization with ${colorTier} before inpainting...`);
        try {
          const colorOptions: ColorEngineOptions = {
            preferGpu: popupState ? isColorGpuAvailable(popupState) : false,
          };
          const colorized = await this.services.colorManager.colorize(
            imageBuffer,
            undefined,
            colorTier,
            makeLifecycle('color', colorTier),
            colorOptions
          );
          if (import.meta.env.DEV) {
            const colorDuration = (performance.now() - colorStart).toFixed(2);
            console.log(`[PipelineOrchestrator] Colorization complete in ${colorDuration}ms.`);
          }
          return colorized;
        } catch (err) {
          console.warn('[PipelineOrchestrator] Colorization failed; continuing with uncolored image:', err);
          return imageBuffer;
        }
      };

      const executeInpainting = (sourceImage: ArrayBuffer): Promise<ArrayBuffer> => {
        if (!shouldInpaint) {
          if (inpaintTier === 'none') {
            void this.services.inpaintManager.cleanup();
          }
          return Promise.resolve(sourceImage);
        }

        console.log(`[PipelineOrchestrator] Running inpainting on colorized/raw image (tier: ${inpaintTier})...`);
        return this.services.inpaintManager
          .eraseText(sourceImage, inpaintPolygons, inpaintTier as InpaintTier, ocrResult.maskRawCanvas, makeLifecycle('inpaint', inpaintTier))
          .then((r) => {
            if (import.meta.env.DEV) {
              console.log(`[PipelineOrchestrator] Inpaint branch (${inpaintTier}) finished in ${(performance.now() - stage2Start).toFixed(2)}ms.`);
            }
            return r;
          })
          .catch((err) => {
            console.warn(`[PipelineOrchestrator] Inpainting failed (likely WebGPU shape mismatch). Falling back to base image. Error:`, err);
            return sourceImage;
          });
      };

      if (isLocalTranslation) {
        // WebLLM runs heavy WebGPU inference on the offscreen thread. Running concurrent WebGPU
        // passes triggers device contention and VRAM spikes; serialize translation, colorization, and inpainting.
        console.log(`[PipelineOrchestrator] Running WebGPU stages sequentially to prevent device contention (translation: ${activeTranslationEngineId}, inpaint: ${inpaintTier}).`);
        translatedTexts = await executeTranslation();
        baseImageForInpaint = await executeColorization();
        cleanedImageBuffer = await executeInpainting(baseImageForInpaint);
      } else {
        // External translation APIs (Google, Cloudflare, Custom API) operate over network I/O;
        // run translation concurrently with local colorization and inpainting to maximize throughput.
        console.log(`[PipelineOrchestrator] Running network translation concurrently with local vision pipeline (tier: ${inpaintTier}).`);
        const translationPromise = executeTranslation();
        baseImageForInpaint = await executeColorization();
        cleanedImageBuffer = await executeInpainting(baseImageForInpaint);
        translatedTexts = await translationPromise;
      }

      if (await isPipelineAuditEnabled()) {
        // One line per block, so "which stage dropped this bubble?" is answerable from a log: a
        // preserved block never reaches a model, an empty answer means the engine dropped it, and a
        // translation the renderer refuses shows up in the layout logs that follow.
        const artworkKinds = new Map((ocrResult.artwork ?? []).map((entry) => [entry.index, entry.kind]));
        logPipelineAudit(
          jobId,
          ocrResult.texts.map((text, index) => ({
            index,
            text,
            kind: artworkKinds.get(index),
            preserved: preservedArtwork.has(index),
            score: ocrResult.scores?.[index],
            width: ocrResult.boxes?.[index]?.w,
            height: ocrResult.boxes?.[index]?.h,
            direction: ocrResult.directions?.[index],
            sentText: preservedArtwork.has(index) ? undefined : text,
            translatedText: translatedTexts[index],
          }))
        );
      }

      if (import.meta.env.DEV) {
        const stage2Duration = (performance.now() - stage2Start).toFixed(2);
        console.log(`[PipelineOrchestrator] Stage 2 Colorization, Inpainting & Translation complete in ${stage2Duration}ms.`);
        console.log(`[PipelineOrchestrator] Translation pairs (source -> translated):`);
        for (let i = 0; i < ocrResult.texts.length; i++) {
          console.log(`  [${i}] "${ocrResult.texts[i]}" -> "${translatedTexts[i] ?? ''}"`);
        }
      }

      // A missing or blank block from the translator must never erase its source pixels without a
      // replacement. Substitute the recognized text, exactly like the waterfall's engine failure path.
      translatedTexts = translatedTexts.map((text, index) =>
        text && text.trim() ? text : (ocrResult.texts[index] ?? ''),
      );

      // 7. Bake the translated text into the image for the Live Web return
      console.log(`[PipelineOrchestrator] Baking translated text into Canvas for Live Web...`);

      // Ensure all custom @font-face rules are loaded before canvas text measurements.
      // fonts.ready only waits for faces already triggered to load, so explicitly
      // resolve the preset family — otherwise measurement can silently run with a
      // fallback font and collapse the fit (font metrics drive every line break).
      if (typeof document !== 'undefined' && document.fonts) {
        const families = resolvedFontFamily.split(',').map((f) => f.trim().replace(/^["']|["']$/g, ''));
        for (const family of families) {
          if (family && !['sans-serif', 'serif', 'monospace', 'cursive', 'fantasy'].includes(family.toLowerCase())) {
            await document.fonts.load(`16px "${family}"`).catch(() => {});
          }
        }
        await document.fonts.ready;
      }
      await hyphenationPromise;
      
      const cleanedBlob = new Blob([cleanedImageBuffer], { type: 'image/png' });
      const bitmap = await createImageBitmap(cleanedBlob);
      pageWidth = bitmap.width;
      pageHeight = bitmap.height;
      let canvas: OffscreenCanvas;
      let ctx: OffscreenCanvasRenderingContext2D;
      try {
        canvas = new OffscreenCanvas(pageWidth, pageHeight);
        ctx = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
        // Draw the clean inpainted image
        ctx.drawImage(bitmap, 0, 0);
      } finally {
        // Explicitly release backing GPU texture / compositor buffer to prevent RAM spikes.
        if (typeof bitmap.close === 'function') {
          bitmap.close();
        }
      }
      
      // Draw all translated text blocks with the Cotrans default region renderer. Track the
      // original OCR index of every item so render results can be mapped back for DB persistence.
      const textBlockItems: TextBlockItem[] = [];
      const itemOcrIndices: number[] = [];
      for (let i = 0; i < translatedTexts.length; i++) {
        // Sound effects stay as drawn under the default 'preserve' policy: no inpaint (OcrManager
        // already dropped their masks) and no overlay, because erasing brush lettering is
        // irreversible and a plain-font translation of it is worse than the original art.
        if (preservedArtwork.has(i)) continue;
        const text = translatedTexts[i];
        const poly = ocrResult.polygons ? ocrResult.polygons[i] : null;
        const dir = (ocrResult.directions && ocrResult.directions[i]) ? ocrResult.directions[i] : 'h';
        const typesetBox = (ocrResult.typesetBoxes && ocrResult.typesetBoxes[i]) ? ocrResult.typesetBoxes[i] : undefined;
        if (text && poly) {
          const detectedColor = detectedTextColors[i] ?? undefined;
          textBlockItems.push({
            text,
            polygon: poly as any,
            direction: dir,
            typesetBox,
            // Per-bubble ink color detected on the ORIGINAL artwork (snap-to-pure-
            // black/white; colored text preserved). Blocks without a detection result
            // keep the render-time background-adaptive fallback (XianScan color.ts port).
            textColor: detectedColor?.textColor,
            strokeColor: popupState?.renderFontStrokeDisabled ? 'transparent' : detectedColor?.strokeColor,
            fontSize: ocrResult.fontSizes
              ? Math.max(popupState?.renderFontMinSize ?? 6, ocrResult.fontSizes[i])
              : undefined,
            angle: ocrResult.angles ? ocrResult.angles[i] : undefined,
            // Default renderer inputs: original source text (length-ratio expansion) and merged
            // source line count (Cotrans used_rows). ocrResult.texts holds the pre-translation text.
            originalText: ocrResult.texts[i],
            sourceLineCount: ocrResult.lineCounts ? ocrResult.lineCounts[i] : undefined,
            alignment:
              popupState?.renderFontAlignment && popupState.renderFontAlignment !== 'auto'
                ? popupState.renderFontAlignment
                : undefined,
          });
          itemOcrIndices.push(i);
        }
      }
      if (bubbleGeometry) {
        const blockByOcrIndex = new Map(itemOcrIndices.map((index, position) => [index, textBlockItems[position]]));
        const detailed = resolveBubbleLayoutsDetailed({
          ...bubbleGeometry,
          boxes: ocrResult.boxes,
          directions: ocrResult.directions,
          angles: ocrResult.angles,
          pageWidth,
          pageHeight,
          accept: (index, proposed, _minimumFontRatio, proposedContour) => {
            const block = blockByOcrIndex.get(index);
            if (!block) return false;
            // Measure with the exact polygon this region will keep: a partition cell or
            // sub-chamber contour, not the whole shared chamber, whose wide chords reject
            // valid partitioned layouts at the explicit frame.
            const contourPoints = proposedContour
              ?? bubbleGeometry?.contours?.[index]?.map((p) => ({ x: p.x - proposed.x, y: p.y - proposed.y }));
            const hasContour = Boolean(contourPoints && contourPoints.length >= 3);
            const curv = bubbleGeometry?.curvatures?.[index];
            const isContour = hasContour || Boolean(curv?.isRounded);
            const blockWithCurvature = isContour
              ? {
                  ...block,
                  isRounded: true,
                  borderRadius: curv?.borderRadius || Math.round(Math.min(proposed.w, proposed.h) / 2),
                  typesetMode: 'contour' as const,
                  contourPoints,
                }
              : { ...block, isRounded: false, borderRadius: 0, typesetMode: 'simple' as const };
            const fitted = popupState?.renderFontMinSize !== undefined
              ? measureBubbleLayoutFontSize(
                  ctx,
                  blockWithCurvature,
                  proposed,
                  resolvedFontFamily,
                  renderFontBold,
                  targetLang,
                  popupState.renderFontMinSize,
                  { width: proposed.w, height: proposed.h }
                )
              : measureBubbleLayoutFontSize(
                  ctx,
                  blockWithCurvature,
                  proposed,
                  resolvedFontFamily,
                  renderFontBold,
                  targetLang,
                  undefined,
                  { width: proposed.w, height: proposed.h }
                );
            const ok = fitted > 0;
            console.log(`[PipelineOrchestrator accept #${index}] ok=${ok} fitted=${fitted} text="${block.text}" proposed=${JSON.stringify(proposed)}`);
            return ok;
          },
          onDiagnostics: (counts) => console.log('[PipelineOrchestrator] Bubble layouts:', counts)
        });
        ocrResult.typesetBoxes = detailed.typesetBoxes;
        ocrResult.contourPoints = detailed.contourPoints;
        bubbleSkipped = detailed.skipped;
        itemOcrIndices.forEach((index, position) => {
          const typesetBox = ocrResult.typesetBoxes?.[index];
          const contour = detailed.contourPoints?.[index];
          const hasContour = Boolean(contour && contour.length >= 3);
          textBlockItems[position].typesetBox = typesetBox;
          textBlockItems[position].contourPoints = contour;
          // Fragments absorbed into a dominant chamber by the noise guard must not
          // render standalone (they would double-paint over the expanded dominant).
          // Only flagged when true so ordinary blocks keep their exact object shape.
          if (detailed.skipped?.[index]) textBlockItems[position].isSkipped = true;
          // All active bubble tiers (heuristic, neural): if a bubble contour exists or curvature is rounded,
          // route through Koharu contour typesetting. Only true rectangular boxes without contours use simple wrap.
          if (typesetBox) {
            const curv = bubbleGeometry?.curvatures?.[index];
            const isContour = hasContour || Boolean(curv?.isRounded);
            textBlockItems[position].isRounded = isContour;
            textBlockItems[position].borderRadius = isContour ? (curv?.borderRadius || Math.round(Math.min(typesetBox.w, typesetBox.h) / 2)) : 0;
            textBlockItems[position].typesetMode = isContour ? 'contour' : 'simple';
          }
        });
      }
      const renderInfos = renderTextBlocksBatch(
        ctx,
        textBlockItems,
        targetLang,
        {
          width: pageWidth,
          height: pageHeight
        },
        resolvedFontFamily,
        renderFontBold
      );

      // Map render results (final font size actually drawn) back to OCR indices
      const renderInfoByOcrIndex = new Map<number, RenderedBlockInfo>();
      for (let k = 0; k < renderInfos.length; k++) {
        const info = renderInfos[k];
        if (info) renderInfoByOcrIndex.set(itemOcrIndices[k], info);
      }
      
      const bakedBlob = await canvas.convertToBlob({ type: 'image/png' });
      
      // Convert baked image to Data URL (base64) to return to Content Script
      const bakedBase64 = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.readAsDataURL(bakedBlob);
      });

      // 7. Save back to DB (Dashboard gets the RAW clean image, NOT the baked one!)
      console.log(`[PipelineOrchestrator] Saving raw clean results to database...`);
      await db.images.update(imageRecord.id!, {
        translatedImageBlob: cleanedBlob,
        // What the content script receives, kept so a job whose response is lost can still be
        // delivered. The dashboard keeps showing the clean plate, so this is stored separately.
        bakedImageBlob: bakedBlob
      });

      // Map OCR results back to DB text blocks
      const textBlocksToSave = ocrResult.texts.map((text, i) => {
        const box = ocrResult.boxes[i];
        const renderInfo = renderInfoByOcrIndex.get(i);
        // Renderer owns expansion, collision resolution and fitting. Persist its final
        // layout, not the earlier OCR/typeset proposal; skipped blocks retain that fallback.
        const activeBox = (renderInfo && getRenderedBlockGeometry(renderInfo.dstPoints))
          || ocrResult.typesetBoxes?.[i]
          || box;
        const translatedText = translatedTexts[i] || 'Error';
        const dir = (ocrResult.directions && ocrResult.directions[i]) ? ocrResult.directions[i] : 'h';

        // Persist the font size the renderer actually used (Cotrans block font size after
        // downscaling); fall back to the OCR-detected block font size if the block was skipped.
        const fontSize = renderInfo?.fontSize
          ?? (ocrResult.fontSizes ? ocrResult.fontSizes[i] : undefined)
          ?? Math.max(9, Math.floor(Math.min(activeBox.w, activeBox.h)));
        // Persist the render-time colors (background-sampled) so the Studio overlay
        // matches the baked image instead of assuming black-on-white.
        const renderColors = renderInfo;
        const curvature = bubbleGeometry?.curvatures?.[i];
        const contour = ocrResult.contourPoints?.[i]
          ?? (bubbleGeometry?.contours?.[i]
            ? bubbleGeometry.contours[i].map((p) => ({ x: p.x - activeBox.x, y: p.y - activeBox.y }))
            : undefined);
        const hasContour = Boolean(contour && contour.length >= 3);
        const hasBubble = Boolean(bubbleGeometry && (ocrResult.typesetBoxes?.[i] || bubbleGeometry.proposals?.[i] || bubbleGeometry.carriers?.[i]));
        const isContour = hasContour || Boolean(curvature?.isRounded);
        // Active bubble tiers (heuristic, neural): text inside a bubble is 'contour',
        // captions/narration panels outside bubbles are 'simple'.
        // Disabled tier ('off') uses 'balloon' (Auto Balloon) on OCR bounds.
        const typesetMode: TypesetMode = hasBubble
          ? (isContour ? 'contour' : 'simple')
          : 'balloon';
        const borderRadius = hasBubble ? (curvature?.borderRadius ?? (isContour ? Math.min(activeBox.w, activeBox.h) / 2 : 0)) : 0;
        const isRounded = hasBubble && isContour;

        return {
          imageId: imageRecord.id!,
          originalText: text,
          translatedText,
          posX: activeBox.x,
          posY: activeBox.y,
          width: activeBox.w,
          height: activeBox.h,
          fontSize,
          fontFamily: resolvedFontFamily,
          bold: renderFontBold,
          italic: popupState?.renderFontItalic ?? false,
          align:
            popupState?.renderFontAlignment && popupState.renderFontAlignment !== 'auto'
              ? popupState.renderFontAlignment
              : 'center',
          color: renderColors?.textColor ?? '#000000',
          strokeColor: popupState?.renderFontStrokeDisabled ? 'transparent' : (renderColors?.strokeColor ?? '#FFFFFF'),
          direction: renderInfo?.direction ?? dir,
          lines: renderInfo?.lines,
          lineSpacing: renderInfo?.lineSpacing,
          positionedLines: renderInfo?.positionedLines,
          typesetMode,
          borderRadius,
          isRounded,
          // Box-relative organic contour for the typeset box, so Studio contour mode
          // restores the real bubble shape instead of a synthetic oval fallback.
          contourPoints: contour,
          // Noise-guard absorbed fragments stay in the DB (editable) but flag the
          // suppressed standalone render.
          isSkipped: Boolean(bubbleSkipped?.[i]),
          // Preserved artwork is never erased and never drawn. Persist that so Studio keeps the
          // same pair instead of painting a translation over untouched ink.
          isArtwork: preservedArtwork.has(i),
          angle: renderInfo?.angle ?? ((ocrResult.angles && ocrResult.angles[i] !== undefined)
            ? Math.round(ocrResult.angles[i])
            : undefined),
        };
      });

      // Clear stale text blocks from any prior run on this image to prevent duplicate rows.
      await db.textBlocks.where({ imageId: imageRecord.id! }).delete();
      if (textBlocksToSave.length > 0) {
        await db.textBlocks.bulkAdd(textBlocksToSave);
      }

      const durationMs = Math.round(performance.now() - totalPipelineStart);
      await completeJobUnlessFailed(jobId, {
        completedAt: Date.now(),
        durationMs,
        ocrEngineId: ocrTier,
        inpaintTier,
        colorTier,
        translationEngineId: popupState?.activeEngineId || 'gg-translate',
        bubbleMode,
        renderFontPresetId: popupState?.renderFontPresetId || 'standard',
        renderFontBold,
        sourceLang,
        targetLang,
      });
      
      // Notify active Studio or other dashboard tabs that this job is complete
      try {
        chrome.runtime.sendMessage({
          type: 'JOB_COMPLETED',
          payload: { jobId }
        }).catch(() => {});
      } catch {
        // Ignored if runtime is unavailable
      }
      
      const totalDuration = (performance.now() - totalPipelineStart).toFixed(2);
      console.log(`[PipelineOrchestrator] Full Pipeline finished in ${totalDuration}ms.`);

      console.log(`[PipelineOrchestrator] Pipeline complete for job ${jobId}`);

      return bakedBase64;

    } catch (error) {
      console.error(`[PipelineOrchestrator] Pipeline failed for job ${jobId}:`, error);
      await db.translationJobs.update(jobId, { status: 'error' });
      try {
        chrome.runtime.sendMessage({
          type: 'JOB_ERROR',
          payload: { jobId, error: error instanceof Error ? error.message : String(error) }
        }).catch(() => {});
      } catch {
        // Ignored if runtime is unavailable
      }
      throw error; // Rethrow to let the caller know
    } finally {
      if (sourceBitmap && typeof sourceBitmap.close === 'function') {
        sourceBitmap.close();
      }
      finishInitializationLifecycle();
    }
  }
}

export const pipelineOrchestrator = new PipelineOrchestrator();
