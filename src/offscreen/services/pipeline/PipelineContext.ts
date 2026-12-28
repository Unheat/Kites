import type {
  BubbleDetectionMode,
  ModelInitializationStage,
  PopupState,
} from '../../../shared/types';
import { DEFAULT_TRANSLATION_ENGINE_ID } from '../../../shared/types';
import { DEFAULT_BUBBLE_MODE } from '../../../shared/bubbleTiers';
import { DEFAULT_OCR_TIER_ID } from '../../../shared/ocrTiers';
import { DEFAULT_SFX_POLICY, type SfxPolicyId } from '../../../shared/sfx/sfxPolicy';
import { resolveRenderFontFamily } from '../../../shared/renderFontPresets';
import type { ColorTierId } from '../../../shared/colorTiers';
import type { InitializationLifecycleCallback, OcrTier } from '../OcrManager';
import type { InpaintTier } from '../InpaintManager';
import { normalizeStoryContextPayload, type StoryContextPayload } from '../../../shared/storyContext';

/** Fallback source language when popup state is absent or field is empty. */
const DEFAULT_SOURCE_LANG = 'auto';
/** Fallback target language when popup state is absent or field is empty. */
const DEFAULT_TARGET_LANG = 'en';
/** Fallback inpaint tier when popup state does not select one. */
const DEFAULT_INPAINT_TIER: InpaintTier = 'none';
/** Fallback color tier when popup state does not select one. */
const DEFAULT_COLOR_TIER: ColorTierId = 'none';
/** Job metadata fallback for the render font preset identifier. */
const DEFAULT_RENDER_FONT_PRESET_FOR_JOB = 'standard';

/**
 * Normalized, parsed popup settings consumed by one pipeline run.
 *
 * Values are parsed once at the start of the run so stages do not repeatedly read the raw
 * popup payload. `popupState` stays available only for engine APIs that explicitly require the
 * full state object (bubble engine options and translation waterfall).
 */
export interface PipelineConfig {
  /** Source language passed to OCR script rules and the translation waterfall. */
  readonly sourceLang: string;
  /** Target language for translation, hyphenation, layout, and orientation checks. */
  readonly targetLang: string;
  /** Resolved translation engine id used for ordering, lifecycle events, and job metadata. */
  readonly translationEngineId: string;
  /** Inpaint tier after cache verification (may fall back to Simple Fill). */
  readonly inpaintTier: InpaintTier;
  /** Color tier after cache verification (may fall back to `none`). */
  readonly colorTier: ColorTierId;
  /** OCR tier identifier. */
  readonly ocrTier: OcrTier;
  /** Bubble detection tier for this run. */
  readonly bubbleMode: BubbleDetectionMode;
  /** Sound-effect preservation policy. */
  readonly sfxPolicy: SfxPolicyId;
  /** Render font preset id recorded on the completed job. */
  readonly renderFontPresetId: string;
  /** Resolved CSS font-family stack used for measurement and rendering. */
  readonly resolvedFontFamily: string;
  /** Whether rendered lettering is bold. */
  readonly renderFontBold: boolean;
  /** Whether persisted lettering is italic. */
  readonly renderFontItalic: boolean;
  /** Whether the renderer must omit the text stroke. */
  readonly renderFontStrokeDisabled: boolean;
  /** Optional alignment override; `auto` and absence mean renderer default. */
  readonly renderFontAlignment?: 'auto' | 'left' | 'center' | 'right';
  /** Optional user minimum font size override. */
  readonly renderFontMinSize?: number;
  /** Story context resolved by the background for this job; absent when no engine supports it. */
  readonly storyContext?: StoryContextPayload;
  /** Raw popup state for APIs that need the complete settings object. */
  readonly popupState?: PopupState;
}

/**
 * Tracks started initialization stages and emits balanced finish events on cleanup.
 */
export interface PipelineLifecycle {
  /**
   * Builds a lifecycle callback with default stage and model identity.
   *
   * @param defaultStage - Stage reported when a callback omits the stage argument.
   * @param defaultModel - Model name reported when a callback omits the model argument.
   * @returns Callback that forwards start and finish events for one stage.
   */
  make: (
    defaultStage: ModelInitializationStage,
    defaultModel?: string,
  ) => InitializationLifecycleCallback;
  /**
   * Emits finish events for every stage that started but never reported completion.
   *
   * @returns Nothing.
   */
  finish: () => void;
}

/**
 * Builds the lifecycle tracker for one job.
 *
 * @param jobId - Job identifier forwarded with every initialization event.
 * @param onInitialization - Optional listener supplied by the caller.
 * @returns Tracker whose `make` callbacks share the active-stage map.
 */
export function createPipelineLifecycle(
  jobId: number,
  onInitialization?: (
    jobId: number,
    phase: 'started' | 'finished',
    stage?: ModelInitializationStage,
    modelName?: string,
  ) => void,
): PipelineLifecycle {
  const activeInits = new Map<string, { stage?: ModelInitializationStage; modelName?: string }>();

  const make: PipelineLifecycle['make'] = (defaultStage, defaultModel) => {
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

  const finish = (): void => {
    for (const info of activeInits.values()) {
      onInitialization?.(jobId, 'finished', info.stage, info.modelName);
    }
    activeInits.clear();
  };

  return { make, finish };
}

/**
 * Requests the current popup settings from the background service worker.
 *
 * @returns Popup state when the background answers, otherwise undefined.
 */
export function requestPopupState(): Promise<PopupState | undefined> {
  return new Promise<PopupState | undefined>((resolve) => {
    chrome.runtime.sendMessage({ type: 'GET_POPUP_STATE' }, (response) => {
      resolve(response as PopupState | undefined);
    });
  });
}

/**
 * Parses popup settings once and resolves the installed inpaint and color tiers.
 *
 * @param popupState - Raw popup state, or undefined when unavailable.
 * @param resolveInpaintTier - Resolver that verifies the requested inpaint model is cached.
 * @param resolveColorTier - Resolver that verifies the requested color model is cached.
 * @param storyContext - Optional story context resolved by the background for this job.
 * @returns Normalized configuration for the run.
 */
export async function resolvePipelineConfig(
  popupState: PopupState | undefined,
  resolveInpaintTier: (requestedTier: string) => Promise<InpaintTier>,
  resolveColorTier: (requestedTier: string) => Promise<ColorTierId>,
  storyContext?: StoryContextPayload,
): Promise<PipelineConfig> {
  const requestedInpaintTier = popupState?.activeInpaintId || DEFAULT_INPAINT_TIER;
  const requestedColorTier = popupState?.activeColorId || DEFAULT_COLOR_TIER;
  const normalizedStoryContext = normalizeStoryContextPayload(storyContext);
  const inpaintTier = await resolveInpaintTier(requestedInpaintTier);
  const colorTier = await resolveColorTier(requestedColorTier);

  return {
    sourceLang: popupState?.sourceLang || DEFAULT_SOURCE_LANG,
    targetLang: popupState?.targetLang || DEFAULT_TARGET_LANG,
    translationEngineId: popupState?.activeEngineId || DEFAULT_TRANSLATION_ENGINE_ID,
    inpaintTier,
    colorTier,
    ocrTier: popupState?.activeOcrId || DEFAULT_OCR_TIER_ID,
    bubbleMode: popupState?.bubbleMode ?? DEFAULT_BUBBLE_MODE,
    sfxPolicy: popupState?.sfxPolicy ?? DEFAULT_SFX_POLICY,
    renderFontPresetId: popupState?.renderFontPresetId || DEFAULT_RENDER_FONT_PRESET_FOR_JOB,
    resolvedFontFamily: resolveRenderFontFamily(popupState?.renderFontPresetId),
    renderFontBold: popupState?.renderFontBold === true,
    renderFontItalic: popupState?.renderFontItalic ?? false,
    renderFontStrokeDisabled: popupState?.renderFontStrokeDisabled === true,
    renderFontAlignment: popupState?.renderFontAlignment,
    renderFontMinSize: popupState?.renderFontMinSize,
    ...(normalizedStoryContext ? { storyContext: normalizedStoryContext } : {}),
    popupState,
  };
}
