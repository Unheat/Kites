/**
 * Shared message types between Content, Background, and Offscreen contexts.
 */
import { DEFAULT_OCR_TIER_ID } from './ocrTiers';
import { DEFAULT_BUBBLE_MODE } from './bubbleTiers';
import { DEFAULT_SFX_POLICY, type SfxPolicyId } from './sfx/sfxPolicy';
import { DEFAULT_ON_PAGE_OPACITY, DEFAULT_READER_PILL_OPACITY } from './onPageVisibility';
import { DEFAULT_UI_LANGUAGE_SETTING, type UiLanguageSetting } from './i18n/uiLanguages';

/** Background -> Content notice that a non-batch translation job was admitted to the queue. */
export interface TranslationStartedMessage {
  /** Message discriminator. */
  type: 'TRANSLATION_STARTED';
  /** Queued image identity. */
  payload: {
    /** Original image URL that entered the queue. */
    originalUrl: string;
  };
}

export interface ProcessJobMessage {
  type: 'PROCESS_JOB';
  payload: {
    jobId: number;
    /** Set when the pipeline stage audit is enabled; the offscreen document cannot read storage. */
    debugPipelineAudit?: boolean;
    /** Story context resolved by the background for this job; absent when no engine supports it. */
    storyContext?: StoryContextPayload;
  };
}

export type ModelInitializationPhase = 'started' | 'finished';
export type ModelInitializationStage = 'ocr' | 'inpaint' | 'translation' | 'bubble' | 'color';

export interface ModelInitializationMessage {
  type: 'MODEL_INITIALIZATION';
  target: 'background' | 'content';
  source: 'offscreen' | 'background';
  event: true;
  payload: {
    jobId?: number;
    requestId?: string;
    originalUrl?: string;
    phase: ModelInitializationPhase;
    stage?: ModelInitializationStage;
    modelName?: string;
  };
}

export type RuntimeMessageTarget = 'background' | 'offscreen';
export type RuntimeMessageSource = 'popup' | 'background' | 'offscreen' | 'dashboard' | 'content' | 'studio';

export interface StudioInpaintPayload {
  imagePatchBase64: string;
  maskPatchBase64: string;
  width: number;
  height: number;
  engineId?: string;
}

export interface StudioOcrPayload {
  /** Pristine original-art crop used only for recognition. */
  imagePatchBase64: string;
  /** Current edited raster crop used for cleaning; defaults to the recognition crop. */
  backgroundPatchBase64?: string;
  /** Translate recognized text unless explicitly false. */
  translate?: boolean;
  /** Clean detected regions unless explicitly false. */
  inpaint?: boolean;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  ocrEngineId?: string;
  inpaintEngineId?: string;
  translationEngineId?: string;
  /** Studio project that owns the page being re-OCR'd or retranslated. */
  projectId?: number;
  /** Studio page job being re-OCR'd or retranslated; excluded from its own previous-pages window. */
  jobId?: number;
  /** Story context resolved by the background for this Studio request. */
  storyContext?: StoryContextPayload;
}
export type ModelCategory = 'translation' | 'inpaint' | 'ocr' | 'bubble' | 'color';

export interface StudioColorizePayload {
  imageBase64: string;
  colorTier?: string;
}

export interface ViewportSelection {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type CropStatus = 'draft' | 'capturing' | 'translating' | 'completed' | 'failed';

/**
 * A manual crop window rendered by the content overlay.
 *
 * `left`/`top` are viewport CSS pixels (screen-pinned, Xnip-style): the window
 * stays at the exact on-screen location when the page scrolls and only moves
 * when the user drags it. They are never derived from document scroll offsets.
 */
export interface CropOverlayItem {
  id: string;
  sourceKey: string;
  left: number;
  top: number;
  width: number;
  height: number;
  originalDataUrl: string;
  translatedDataUrl?: string;
  jobId?: number;
  status: CropStatus;
  showOriginal: boolean;
  error?: string;
}

export interface RuntimeMessageRoute {
  target?: RuntimeMessageTarget;
  source?: RuntimeMessageSource;
  request?: true;
}

export interface PreloadActiveEngineMessage {
  type: 'PRELOAD_ACTIVE_ENGINE';
}

export interface CustomApiConfig {
  id: string;
  provider: 'openai' | 'openai-compatible' | 'gemini' | 'claude';
  modelName: string;
  apiKey: string;
  baseUrl?: string; // Optional for openAI-compatible
  customPrompt?: string; // Optional per-API system prompt override (max 4,000 chars)
  /**
   * Requested structured-output tier. Absent means "detect from the provider host"
   * (`detectStructuredOutputMode`), so configurations saved before this field existed
   * keep working without a migration.
   */
  outputMode?: StructuredOutputModeId;
  /**
   * Whether this API may receive story context (the "Story so far" note and previous pages'
   * translated dialogue). Opt-in and off by default; only Custom APIs can enable it.
   */
  storyContextEnabled?: boolean;
  /**
   * Model context window in tokens. Absent keeps the default 8192-token window; explicit values
   * are clamped to 2048..131072 and derive the engine's input budget and completion floor.
   */
  contextWindow?: number;
  /**
   * Maximum input prompt tokens per request. Absent keeps the derived default (4000 for the
   * default window, or the window minus the output reserve and framing for an explicit window);
   * explicit values are clamped to 512..131072 and capped so input + output + framing fit the window.
   */
  maxInputTokens?: number;
  /**
   * Maximum output completion tokens per request. Absent keeps the derived completion floor
   * (4096 for the default window, or max(512, reserve) for an explicit window); explicit values
   * are clamped to 64..65536 and capped so input + output + framing fit the window.
   */
  maxOutputTokens?: number;
  /**
   * Story-context token budget for this API. Absent keeps the default 8192-token budget; explicit
   * values are clamped to 512..65536 and further bounded by the model's input headroom.
   */
  storyContextTokenBudget?: number;
}

/** Background response for live chapter story-context queries (PR 2). */
export interface StoryContextResponse {
  /** Whether the request succeeded. */
  status: 'success' | 'error';
  /** Canonical chapter scope key for the active tab, when known. */
  scopeKey?: string;
  /** Whether the page looks like a chapter reader. */
  chapterLike?: boolean;
  /** Effective chapter note text. */
  note?: string;
  /** Linked Studio project id, or null when unlinked. */
  projectId?: number | null;
  /** Linked Studio project title. */
  projectTitle?: string;
  /** Linked Studio project "Story so far" note. */
  projectNote?: string;
  /** Number of previous pages in the resolved window. */
  previousPagesCount?: number;
  /** Number of dialogue lines across the previous pages. */
  previousLinesCount?: number;
  /** Whether the active engine supports story context. */
  supported?: boolean;
  /** Whether the active engine opted into story context. */
  activeEngineSupportsStoryContext?: boolean;
  /** Epoch ms of the last note update. */
  updatedAt?: number;
  /** Failure detail when status is error. */
  error?: string;
}

/** Background response listing Studio projects available for chapter linking (PR 2). */
export interface StoryContextProjectsResponse {
  /** Whether the request succeeded. */
  status: 'success' | 'error';
  /** Projects that can be linked to the live chapter. */
  projects?: Array<{
    /** Project id. */
    id: number;
    /** Project title. */
    title: string;
    /** Whether the project already has a "Story so far" note. */
    hasStoryContext: boolean;
  }>;
  /** Failure detail when status is error. */
  error?: string;
}

/** Background response for promoting a live chapter session into a Studio project (PR 2). */
export interface CreateProjectFromChapterResponse {
  /** Whether the request succeeded. */
  status: 'success' | 'error';
  /** Created or linked project id. */
  projectId?: number;
  /** Project title. */
  title?: string;
  /** Number of chapter jobs adopted into the project. */
  adoptedJobCount?: number;
  /** True when the chapter was already linked to a project. */
  alreadyLinked?: boolean;
  /** Failure detail when status is error. */
  error?: string;
}

export interface UserAccountInfo {
  provider: 'google' | 'apple' | string;
  email: string;
  name?: string;
  picture?: string;
  sub: string;
  signedIn: boolean;
  quotaRemaining?: number;
  quotaResetsAt?: number;
}

import type { StructuredOutputModeId } from './customApi';
import type { RenderFontPresetId } from './renderFontPresets';
import type { GlossaryEntry } from './glossary';
import type { ColorTierId } from './colorTiers';
import type { StoryContextPayload } from './storyContext';

export type BubbleDetectionMode = 'off' | 'heuristic' | 'neural';
export type HistoryRetentionPeriod = '1day' | '1week' | '1month' | 'never';

/** Custom CSS image selector rule for tricky or non-standard manga reader sites. */
export interface SiteSelectorRule {
  domain: string;
  selector: string;
  enabled: boolean;
}

export interface PopupState {
  isExtensionEnabled: boolean;
  isAuto: boolean;
  manualMode: 'hover' | 'persistent';
  /** Whether the floating translate button renders on hovered or persistent images. */
  showTranslateButton: boolean;
  /** Opacity percentage (0–100) applied to the floating translate button; 0% behaves as off. */
  translateButtonOpacity: number;
  /** Whether the floating Open Reader pill renders when translated pages are available. */
  showReaderPill: boolean;
  /** Opacity percentage (0–100) applied to the floating Open Reader pill; 0% behaves as off. */
  readerPillOpacity: number;
  concurrency: number;
  isDark: boolean;
  /** Interface language preference; `auto` follows Chrome's UI language and stays stored as `auto`. */
  uiLanguage: UiLanguageSetting;
  sourceLang: string;
  targetLang: string;
  activeEngineId: string;
  activeInpaintId: string;
  activeColorId?: ColorTierId | string;
  activeOcrId: string;
  renderFontPresetId: RenderFontPresetId;
  renderFontBold: boolean;
  renderFontItalic?: boolean;
  renderFontStrokeDisabled?: boolean;
  renderFontAlignment?: 'auto' | 'left' | 'center' | 'right';
  renderFontMinSize?: number;
  bubbleMode: BubbleDetectionMode;
  /** How sound-effect lettering is handled; see `SFX_POLICIES`. */
  sfxPolicy: SfxPolicyId;
  historyRetention: HistoryRetentionPeriod;
  customPrompt?: string; // Optional global prompt for translation tone (max 250 chars)
  /** Whether the opt-in Story context feature is enabled globally; off by default. */
  storyContextFeatureEnabled: boolean;
  glossaryEnabled: boolean;
  glossaryEntries: GlossaryEntry[];
  disabledDomains: string[];
  siteRules: SiteSelectorRule[];
  fallbackChain: string[];
  customApis: CustomApiConfig[];
  webgpuSupported: boolean | null;
  webgpuMaster: boolean;
  webgpuOverrides: {
    llm: boolean;
    inpaint: boolean;
    ocr: boolean;
    bubble: boolean;
    color: boolean;
  };
  userAccount?: UserAccountInfo;
}

/**
 * Translation engine used when saved popup settings do not name one.
 *
 * Shared by `DEFAULT_POPUP_STATE` and the offscreen pipeline so the engine that actually runs
 * cannot diverge from the engine recorded on the completed job.
 */
export const DEFAULT_TRANSLATION_ENGINE_ID = 'gg-translate';

export const DEFAULT_POPUP_STATE: PopupState = {
  isExtensionEnabled: true,
  isAuto: false,
  manualMode: 'hover',
  showTranslateButton: true,
  translateButtonOpacity: DEFAULT_ON_PAGE_OPACITY,
  showReaderPill: true,
  readerPillOpacity: DEFAULT_READER_PILL_OPACITY,
  concurrency: 1,
  isDark: true,
  uiLanguage: DEFAULT_UI_LANGUAGE_SETTING,
  sourceLang: 'auto',
  targetLang: 'en',
  activeEngineId: DEFAULT_TRANSLATION_ENGINE_ID,
  activeInpaintId: 'telea',
  activeColorId: 'none',
  activeOcrId: DEFAULT_OCR_TIER_ID,
  renderFontPresetId: 'comic',
  renderFontBold: false,
  renderFontItalic: false,
  renderFontStrokeDisabled: false,
  renderFontAlignment: 'auto',
  renderFontMinSize: 6,
  bubbleMode: DEFAULT_BUBBLE_MODE,
  sfxPolicy: DEFAULT_SFX_POLICY,
  historyRetention: '1week',
  customPrompt: '',
  storyContextFeatureEnabled: false,
  glossaryEnabled: false,
  glossaryEntries: [],
  disabledDomains: [],
  siteRules: [],
  fallbackChain: [],
  customApis: [],
  webgpuSupported: null,
  webgpuMaster: true,
  webgpuOverrides: {
    llm: true,
    inpaint: true,
    ocr: true,
    bubble: true,
    color: true,
  }
};
