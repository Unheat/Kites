import type { ColorEngineOptions } from '../../engines/color/BaseColorEngine';
import type { Point2D } from '../../engines/inpaint/BaseInpaintEngine';
import type { OcrResult } from '../../engines/ocr/BaseOcrEngine';
import type { ModelInitializationStage } from '../../../shared/types';
import modelsRegistryData from '../../../shared/models-registry.json';
import { resolveTranslationEngineKind } from '../../../shared/translationEngines';
import { isColorGpuAvailable } from '../../../shared/utils/hardwareUtils';
import { isPreservedArtwork, resolveSfxPolicyStrategy } from '../../../shared/sfx/sfxPolicy';
import { isPipelineAuditEnabled, logPipelineAudit } from '../pipelineAudit';
import type { InitializationLifecycleCallback } from '../OcrManager';
import type { ColorManager } from '../ColorManager';
import type { InpaintManager } from '../InpaintManager';
import type { TranslationManager } from '../TranslationManager';
import type { PipelineConfig } from './PipelineContext';

/**
 * Managers used by the local vision and translation stages.
 */
export interface PipelineStageManagers {
  /** Translation waterfall manager. */
  translationManager: TranslationManager;
  /** Colorization lifecycle manager. */
  colorManager: ColorManager;
  /** Inpainting lifecycle manager. */
  inpaintManager: InpaintManager;
}

/**
 * Inputs for running translation, colorization, and inpainting for one page.
 */
export interface PipelineStageInput {
  /** Job id used for audit output. */
  jobId: number;
  /** OCR regions and artwork classifications. */
  ocrResult: OcrResult;
  /** Raw source image bytes. */
  imageBuffer: ArrayBuffer;
  /** Parsed run configuration. */
  config: PipelineConfig;
  /** Services that execute the stages. */
  managers: PipelineStageManagers;
  /** Lifecycle factory for stage initialization events. */
  makeLifecycle: (
    defaultStage: ModelInitializationStage,
    defaultModel?: string,
  ) => InitializationLifecycleCallback;
}

/**
 * Outputs of the translation, colorization, and inpainting stage group.
 */
export interface PipelineStageResult {
  /** Translated text aligned to OCR indices, with blanks restored to source text. */
  translatedTexts: string[];
  /** Page bytes after colorization and inpainting. */
  cleanedImageBuffer: ArrayBuffer;
  /** OCR indices of preserved artwork that must never be translated or drawn. */
  preservedArtwork: Set<number>;
}

/**
 * Resolves sound-effect and fragment indices that keep their original ink.
 *
 * @param ocrResult - OCR result with artwork classifications.
 * @param config - Parsed run configuration carrying the SFX policy.
 * @returns Set of OCR indices that are preserved as artwork.
 */
function collectPreservedArtwork(ocrResult: OcrResult, config: PipelineConfig): Set<number> {
  const artworkStrategy = resolveSfxPolicyStrategy(config.sfxPolicy);
  return new Set(
    (ocrResult.artwork ?? [])
      .filter((item) => isPreservedArtwork(item.kind, artworkStrategy))
      .map((item) => item.index),
  );
}

/**
 * Runs translation, colorization, and inpainting in provider-dependent order.
 *
 * WebLLM runs sequentially because concurrent WebGPU passes cause contention. Network engines
 * overlap translation with local colorization and inpainting. Failures in any branch degrade to
 * the source text or source image instead of failing the whole page.
 *
 * @param input - OCR result, image bytes, configuration, managers, and lifecycle factory.
 * @returns Translated texts, cleaned image bytes, and the preserved-artwork set.
 */
export async function resolvePipelineStages(input: PipelineStageInput): Promise<PipelineStageResult> {
  const { jobId, ocrResult, imageBuffer, config, managers, makeLifecycle } = input;
  const { translationManager, colorManager, inpaintManager } = managers;
  const inpaintPolygons = (ocrResult.rawPolygons || ocrResult.polygons || []) as Point2D[][];
  const shouldInpaint = config.inpaintTier !== 'none' && inpaintPolygons.length > 0;
  const translationEngineId = config.translationEngineId;
  const registryEntry = modelsRegistryData.find((model) => model.id === translationEngineId);
  const isLocalTranslation =
    resolveTranslationEngineKind(translationEngineId, config.popupState?.customApis, registryEntry) === 'webllm';
  const stage2Start = import.meta.env.DEV ? performance.now() : 0;
  const preservedArtwork = collectPreservedArtwork(ocrResult, config);

  const executeTranslation = (): Promise<string[]> => {
    // Translate only the blocks that will be painted, then put results back in OCR order so every
    // downstream index (masks, colors, persistence) keeps its meaning.
    const translatableIndices = ocrResult.texts
      .map((_text, index) => index)
      .filter((index) => !preservedArtwork.has(index));
    const translatableTexts = translatableIndices.map((index) => ocrResult.texts[index]);

    if (translatableTexts.length === 0) {
      return Promise.resolve([...ocrResult.texts]);
    }

    return translationManager
      .processTranslation(
        translatableTexts,
        config.sourceLang,
        config.targetLang,
        makeLifecycle('translation', translationEngineId),
        config.popupState,
        config.storyContext,
      )
      .then((results) => {
        if (import.meta.env.DEV) {
          console.log(`[PipelineOrchestrator] Translation branch finished in ${(performance.now() - stage2Start).toFixed(2)}ms.`);
        }
        const merged = [...ocrResult.texts];
        translatableIndices.forEach((index, position) => {
          merged[index] = results?.[position] ?? ocrResult.texts[index];
        });
        return merged;
      })
      .catch((error) => {
        console.warn('[PipelineOrchestrator] Translation branch failed; preserving original source texts so pipeline does not stop:', error);
        return ocrResult.texts;
      });
  };

  const executeColorization = async (): Promise<ArrayBuffer> => {
    if (config.colorTier === 'none') {
      void colorManager.destroy();
      return imageBuffer;
    }

    const colorStart = import.meta.env.DEV ? performance.now() : 0;
    console.log(`[PipelineOrchestrator] Running manga colorization with ${config.colorTier} before inpainting...`);
    try {
      const colorOptions: ColorEngineOptions = {
        preferGpu: config.popupState ? isColorGpuAvailable(config.popupState) : false,
      };
      const colorized = await colorManager.colorize(
        imageBuffer,
        undefined,
        config.colorTier,
        makeLifecycle('color', config.colorTier),
        colorOptions,
      );
      if (import.meta.env.DEV) {
        const colorDuration = (performance.now() - colorStart).toFixed(2);
        console.log(`[PipelineOrchestrator] Colorization complete in ${colorDuration}ms.`);
      }
      return colorized;
    } catch (error) {
      console.warn('[PipelineOrchestrator] Colorization failed; continuing with uncolored image:', error);
      return imageBuffer;
    }
  };

  const executeInpainting = (sourceImage: ArrayBuffer): Promise<ArrayBuffer> => {
    if (!shouldInpaint) {
      if (config.inpaintTier === 'none') {
        void inpaintManager.cleanup();
      }
      return Promise.resolve(sourceImage);
    }

    console.log(`[PipelineOrchestrator] Running inpainting on colorized/raw image (tier: ${config.inpaintTier})...`);
    return inpaintManager
      .eraseText(
        sourceImage,
        inpaintPolygons,
        config.inpaintTier,
        ocrResult.maskRawCanvas,
        makeLifecycle('inpaint', config.inpaintTier),
      )
      .then((result) => {
        if (import.meta.env.DEV) {
          console.log(`[PipelineOrchestrator] Inpaint branch (${config.inpaintTier}) finished in ${(performance.now() - stage2Start).toFixed(2)}ms.`);
        }
        return result;
      })
      .catch((error) => {
        console.warn('[PipelineOrchestrator] Inpainting failed (likely WebGPU shape mismatch). Falling back to base image. Error:', error);
        return sourceImage;
      });
  };

  let translatedTexts: string[];
  let cleanedImageBuffer: ArrayBuffer;

  if (isLocalTranslation) {
    // WebLLM runs heavy WebGPU inference on the offscreen thread. Serialize translation,
    // colorization, and inpainting to avoid device contention and VRAM spikes.
    console.log(`[PipelineOrchestrator] Running WebGPU stages sequentially to prevent device contention (translation: ${translationEngineId}, inpaint: ${config.inpaintTier}).`);
    translatedTexts = await executeTranslation();
    const colorizedImage = await executeColorization();
    cleanedImageBuffer = await executeInpainting(colorizedImage);
  } else {
    // External translation APIs run over network I/O; overlap translation with local vision work.
    console.log(`[PipelineOrchestrator] Running network translation concurrently with local vision pipeline (tier: ${config.inpaintTier}).`);
    const translationPromise = executeTranslation();
    const colorizedImage = await executeColorization();
    cleanedImageBuffer = await executeInpainting(colorizedImage);
    translatedTexts = await translationPromise;
  }

  if (await isPipelineAuditEnabled()) {
    // One line per block, so "which stage dropped this bubble?" is answerable from a log.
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
      })),
    );
  }

  if (import.meta.env.DEV) {
    const stage2Duration = (performance.now() - stage2Start).toFixed(2);
    console.log(`[PipelineOrchestrator] Stage 2 Colorization, Inpainting & Translation complete in ${stage2Duration}ms.`);
    console.log('[PipelineOrchestrator] Translation pairs (source -> translated):');
    for (let index = 0; index < ocrResult.texts.length; index++) {
      console.log(`  [${index}] "${ocrResult.texts[index]}" -> "${translatedTexts[index] ?? ''}"`);
    }
  }

  // A missing or blank block from the translator must never erase source pixels without a
  // replacement. Substitute the recognized text, like the waterfall's engine failure path.
  translatedTexts = translatedTexts.map((text, index) =>
    text && text.trim() ? text : (ocrResult.texts[index] ?? ''),
  );

  return { translatedTexts, cleanedImageBuffer, preservedArtwork };
}
