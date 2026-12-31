import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState, useCallback, useId, useMemo } from 'react';
import './content.css';
import { Languages, Eye, EyeOff, ExternalLink, X, Crop, RotateCcw, Download } from 'lucide-react';
import type { PopupState, CropOverlayItem, ViewportSelection, SiteSelectorRule, StoryContextResponse } from '../shared/types';
import { STORAGE_KEYS } from '../shared/constants';
import { isStoryContextFeatureEnabled } from '../shared/storyContext';
import { applyUiLanguageSetting, t, useI18n } from '../shared/i18n';
import { isDomainDisabled, findMatchingSiteRule, hasMangaReaderContainer } from '../shared/siteRules';
import { isChapterLikePage } from './chapterDetection';
import {
  createProjectFromChapter,
  fetchStoryContext,
  reportChapterLike,
  saveStoryContext,
  subscribeStoryContextUpdated,
} from './storyContextClient';
import type { ChapterReaderStoryContext } from './ChapterReaderContextPanel';
import {
  createChapterTranslationRegistry,
  createChapterExporter,
  type ChapterImageRecord,
} from './chapterZip';
import ChapterReaderModal, { type ChapterReaderPage } from './ChapterReaderModal';
import ChapterReaderFloatingPill from './ChapterReaderFloatingPill';
import {
  DEFAULT_ON_PAGE_VISIBILITY_SETTINGS,
  resolveOnPageVisibilitySettings,
  type OnPageVisibilitySettings,
} from './onPageVisibility';
import { isOnPageOpacityInteractive, onPageOpacityFraction } from '../shared/onPageVisibility';
import { handleTranslationStarted } from './translationEvents';
import { scanChapterPages, fastScrollPreload } from './scanner';
import { handleReadingKeydown, handleReadingKeyup, handleReadingCommand, type ReadingShortcutActions } from './readingShortcuts';
import {
  normalizeSelection,
  calculateCaptureSourceRect,
  computeCropBounds,
  cropCapturedDataUrl,
  waitForCleanFrames,
  saveLastCropSelection,
  loadLastCropSelection,
  type CropDragHandle,
} from './captureArea';
import { observeAnchorRect, placeControl } from './overlayPlacement';
import {
  collectQueryRoots,
  createStyleRevealedTarget,
  discoverAddedMediaTargets,
  discoverMediaTargets,
  normalizeMediaUrl,
  resolveHoverMediaTarget,
  resolveMediaTargetAtPoint,
  type MediaTarget,
} from './mediaTargets';
import {
  createAutoTranslateRetryScheduler,
  shouldQueueAutoTranslateTarget,
} from './autoTranslateState';
import { formatCropTranslationError, isQueueFullError } from '../shared/translationErrors';
import {
  activeObjectUrls,
  createSafeBlobUrlFromData,
  IMAGE_DISPLAY_CHANGED_EVENT,
  isSelfMutating,
  replaceImageWithTranslation,
  toggleImageDisplay,
} from './imageReplacer';

// Minimum rendered dimensions prevent controls and thumbnails from entering the pipeline.
const IMAGE_SCAN_DEBOUNCE_MS = 300;
/**
 * Cap on pending incremental scan roots per mutation flush. Bursts beyond this size are
 * streaming content that is still settling; excess entries are dropped and stable
 * content is picked up by the next flush instead of walking the whole document.
 */
const MAX_MUTATION_BATCH_ROOTS = 48;
const HOVER_LEAVE_DELAY_MS = 150;
const CHAPTER_SCAN_INTERVAL_MS = 6000;
const CHAPTER_SCROLL_SCAN_DEBOUNCE_MS = 1500;
const TRANSLATE_CONTROL_SELECTOR = '[data-kites-translate-control]';
// Snappy feedback: 150ms delay avoids flickering on sub-100ms no-ops while catching all genuine model inits
const MODEL_INITIALIZATION_LABEL_DELAY_MS = 150;

/**
 * Builds the localized model-initialization status label for a pipeline stage.
 *
 * @param stage - Pipeline stage reported by the background worker.
 * @param modelName - Optional model display name appended in parentheses.
 * @returns Localized status label.
 */
function formatModelInitializationLabel(stage?: string, modelName?: string): string {
  const model = modelName ? ` (${modelName})` : '';
  if (stage === 'ocr') return t('content.modelInit.ocr', { model });
  if (stage === 'inpaint') return t('content.modelInit.inpaint', { model });
  if (stage === 'translation') return t('content.modelInit.translation', { model });
  if (stage === 'bubble') return t('content.modelInit.bubble');
  return t('content.modelInit.default');
}
// How long the translate button keeps its visible failure state after a terminal error.
const TRANSLATION_FAILURE_VISIBLE_MS = 3000;

// In-memory registry mapping original/base image URLs to live DOM media targets
const mediaTargetRegistry = new Map<string, MediaTarget>();

/**
 * Registry size that triggers a detached-entry sweep on the next registration. Entries
 * whose source element left the DOM are dead weight (target resolution falls back to a
 * live document scan anyway), so dropping them keeps long feed sessions from pinning
 * recycled DOM subtrees in memory forever.
 */
const MAX_MEDIA_TARGET_REGISTRY_SIZE = 96;

/**
 * Removes registry entries whose source element is no longer attached to the document.
 *
 * @returns Nothing.
 */
function pruneDetachedMediaTargets(): void {
  for (const [key, target] of mediaTargetRegistry) {
    if (!target.sourceElement.isConnected) {
      mediaTargetRegistry.delete(key);
    }
  }
}

/**
 * Normalizes an image URL by stripping query parameters and hash fragments
 * to enable reliable matching when host CDNs dynamically change resolution flags.
 *
 * WORKAROUND: [Dynamic CDN Resolution Upgrades] -> Modern SPAs (Twitter, Reddit, etc.) dynamically
 * upgrade thumbnail URLs to high-res variants (e.g. ?name=medium -> ?name=large) while the background
 * translation pipeline is running. Exact string matching fails silently; stripping query parameters
 * allows matching the underlying image across quality upgrades.
 *
 * @param url - Raw image URL string.
 * @returns Cleaned URL without search query or hash parameters.
 */
function getNormalizedBaseUrl(url: string): string {
  return normalizeMediaUrl(url);
}

/**
 * Attaches a unique Kites tracking ID and registers a media target in the in-memory URL map.
 *
 * @param target - Media target and source URL to register.
 * @returns The assigned tracking ID.
 */
function registerMediaTarget(target: MediaTarget): string {
  const { sourceElement, srcUrl } = target;
  let kitesId = sourceElement.getAttribute('data-kites-id');
  if (!kitesId) {
    kitesId = `kites-${Math.random().toString(36).substring(2, 11)}`;
    sourceElement.setAttribute('data-kites-id', kitesId);
  }
  // Opportunistic sweep: prune detached entries once the registry grows past its cap so
  // scrolling long feeds cannot accumulate every scrolled-past media target forever.
  if (mediaTargetRegistry.size >= MAX_MEDIA_TARGET_REGISTRY_SIZE) {
    pruneDetachedMediaTargets();
  }
  mediaTargetRegistry.set(srcUrl, target);
  const normalized = getNormalizedBaseUrl(srcUrl);
  if (normalized) {
    mediaTargetRegistry.set(normalized, target);
  }
  return kitesId;
}

/**
 * Resolves a media target using a robust multi-tier fallback lookup:
 * 1. Direct in-memory registry reference when image and surface remain attached.
 * 2. Exact resolved-source match across native, responsive, and lazy attributes.
 * 3. Match on data-kites-orig-src attribute.
 * 4. Normalized base URL match (stripping CDN resolution parameters).
 *
 * @param originalUrl - The original image URL requested for translation.
 * @returns Resolved media target, or null if no matching image/surface pair exists in DOM.
 */
function resolveTargetMedia(originalUrl: string): MediaTarget | null {
  // Tier 1: Check in-memory registry
  const registered = mediaTargetRegistry.get(originalUrl);
  if (registered && registered.sourceElement.isConnected && registered.surfaceElement.isConnected) {
    if (registered.sourceElement instanceof HTMLImageElement) {
      const origSrc = registered.sourceElement.getAttribute('data-kites-orig-src');
      const appliedSrc = registered.sourceElement.getAttribute('data-kites-applied-src');
      const currentSrc = registered.sourceElement.currentSrc || registered.sourceElement.src || '';
      const matchesOrig = origSrc === originalUrl || (currentSrc && (currentSrc === originalUrl || currentSrc === appliedSrc));
      if (matchesOrig) {
        return registered;
      }
    } else {
      return registered;
    }
  }

  const normalized = getNormalizedBaseUrl(originalUrl);
  if (normalized) {
    const normRegistered = mediaTargetRegistry.get(normalized);
    if (normRegistered && normRegistered.sourceElement.isConnected && normRegistered.surfaceElement.isConnected) {
      if (normRegistered.sourceElement instanceof HTMLImageElement) {
        const origSrc = normRegistered.sourceElement.getAttribute('data-kites-orig-src');
        const appliedSrc = normRegistered.sourceElement.getAttribute('data-kites-applied-src');
        const currentSrc = normRegistered.sourceElement.currentSrc || normRegistered.sourceElement.src || '';
        const matchesOrig = origSrc === originalUrl || (currentSrc && (currentSrc === originalUrl || currentSrc === appliedSrc));
        if (matchesOrig) {
          return normRegistered;
        }
      } else {
        return normRegistered;
      }
    }
  }

  const targets = discoverMediaTargets();

  // Tier 2: Exact URL match across native, responsive, and lazy source attributes
  const exactMatch = targets.find((target) => target.srcUrl === originalUrl);
  if (exactMatch) return exactMatch;

  // Tier 3: Match on data-kites-orig-src attribute
  const origAttrMatch = targets.find((target) => target.sourceElement.getAttribute('data-kites-orig-src') === originalUrl);
  if (origAttrMatch) return origAttrMatch;

  // Tier 4: Match on normalized base URL
  return normalized
    ? targets.find((target) => getNormalizedBaseUrl(target.srcUrl) === normalized) || null
    : null;
}

/** In-memory registry keeping track of translated images and their finished state, including detached pages. */
export const translatedRegistry = createChapterTranslationRegistry({
  getSourcePage: () => window.location.href,
  createTranslatedUrl: createSafeBlobUrlFromData,
  revokeTranslatedUrl: (url) => {
    if (!url.startsWith('blob:')) return;
    URL.revokeObjectURL(url);
    activeObjectUrls.delete(url);
  },
});

/**
 * Resolves a stored history page into a content-script-owned Blob URL through the background.
 *
 * Popup-owned `blob:chrome-extension:` URLs cannot be read from the page context and are revoked
 * when the popup closes, so both the reader and ZIP export re-fetch the delivered page by job id.
 *
 * @param jobId - Translation job whose stored page should be resolved.
 * @returns Content-owned URL, or undefined when the background cannot provide the image.
 */
async function resolveHistoryPageUrl(jobId: number): Promise<string | undefined> {
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'GET_JOB_IMAGE',
      target: 'background',
      source: 'content',
      request: true,
      payload: { jobId },
    });
    if (res?.status === 'success' && res.dataUrl) {
      return createSafeBlobUrlFromData(res.dataUrl);
    }
  } catch {}
  return undefined;
}

const chapterExporter = createChapterExporter({
  getRecords: translatedRegistry.getRecords,
  getSourcePage: () => window.location.href,
  getTitle: () => document.title,
  resolveJobImage: resolveHistoryPageUrl,
});

/**
 * Stores queue-time document context before translation can finish after navigation or detachment.
 * @param originalUrl - Requested image URL.
 * @param target - Page surface available at queue time.
 * @returns Nothing.
 */
function rememberChapterRequest(originalUrl: string, target: MediaTarget | null): void {
  translatedRegistry.remember(originalUrl, target ?? undefined);
}

// Native context-menu requests are queued by background, so capture their target before it detaches.
// Keep one unconfirmed candidate separate from real overlay requests; unrelated menu choices
// must not lock stale context for a later translation of the same URL.
document.addEventListener('contextmenu', (event) => {
  const target = resolveHoverMediaTarget(event as MouseEvent);
  if (target) translatedRegistry.rememberContextMenu(target.srcUrl, target);
}, true);

let cachedSiteRules: SiteSelectorRule[] = [];
export function getActiveCustomSelector(): string | undefined {
  return findMatchingSiteRule(window.location.hostname, cachedSiteRules)?.selector;
}

// Top-frame v1: popup explicitly targets frameId 0, so embedded readers cannot create multiple archives.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'content' || message?.source !== 'popup' || message?.request !== true) return;
  if (message.type === 'EXPORT_CHAPTER_ZIP') {
    void chapterExporter.exportChapter(message.payload?.records).then(sendResponse).catch((error) => {
      console.error('[Chapter ZIP] Message failed:', error);
      sendResponse({ ...chapterExporter.getStatus(), phase: 'error', busy: false, message: t('content.zip.exportFailed') });
    });
    return true;
  }
  if (message.type === 'OPEN_CHAPTER_READER') {
    document.dispatchEvent(
      new CustomEvent('kites-open-chapter-reader', {
        detail: message.payload,
      })
    );
    sendResponse({ status: 'success' });
    return;
  }
  if (message.type === 'SCAN_CHAPTER_PAGES') {
    const isTranslatedCheck = (url: string) => {
      const reg = translatedRegistry.get(url);
      return {
        isTranslated: Boolean(reg?.translatedUrl),
        translatedUrl: reg?.translatedUrl,
      };
    };
    const pages = scanChapterPages(document, getActiveCustomSelector(), isTranslatedCheck);
    sendResponse({ status: 'success', pages });
    return;
  }
  if (message.type === 'FAST_SCROLL_PRELOAD') {
    const isTranslatedCheck = (url: string) => {
      const reg = translatedRegistry.get(url);
      return {
        isTranslated: Boolean(reg?.translatedUrl),
        translatedUrl: reg?.translatedUrl,
      };
    };
    void fastScrollPreload(document, getActiveCustomSelector(), isTranslatedCheck)
      .then((pages) => {
        sendResponse({ status: 'success', pages });
      })
      .catch((err) => {
        console.warn('[Scanner] Fast scroll preload failed:', err);
        sendResponse({ status: 'error', error: String(err), pages: [] });
      });
    return true;
  }
});

type OverlayImage = MediaTarget & {
  overlayId: string;
};

// Stable identity per overlay surface: React keys in persistent mode and hover state comparisons
// must not churn when the same image is re-discovered. Kept in a WeakMap instead of an inline
// `anchor-name` style so Kites never mutates host CSS anchor bookkeeping (the control is placed
// from measured rects — see overlayPlacement.ts).
const overlayIds = new WeakMap<HTMLElement, string>();

/**
 * Gets the stable overlay identity for an image surface.
 *
 * @param element - Image element hosting the translate control.
 * @returns Stable per-element overlay id.
 */
function getOverlayId(element: HTMLElement): string {
  let overlayId = overlayIds.get(element);
  if (!overlayId) {
    overlayId = `kites-img-${Math.random().toString(36).substring(2, 11)}`;
    overlayIds.set(element, overlayId);
  }
  return overlayId;
}

/**
 * Renders a floating translation button anchored to an image.
 *
 * @param props - Button state and callbacks.
 * @param props.srcUrl - Image URL to translate.
 * @param props.anchorElement - The anchor element whose viewport rect drives the scroll clamp.
 * @param props.isTranslating - Whether this image has a pending translation job.
 * @param props.opacity - Opacity percentage (0–100) applied to the control.
 * @param props.onTranslate - Queues translation for this image.
 * @returns Floating translate button.
 */
function TranslateButton({
  target: image,
  srcUrl,
  anchorElement,
  isTranslating,
  opacity,
  onTranslate,
}: {
  target: OverlayImage;
  srcUrl: string;
  anchorElement: HTMLElement;
  isTranslating: boolean;
  opacity: number;
  onTranslate: (srcUrl: string) => void;
}) {
  const { t } = useI18n();
  const buttonRef = useRef<HTMLDivElement>(null);
  const initializationDelayRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeInitializationJobIdRef = useRef<number | null>(null);
  const failureResetTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initializationLabelId = useId();
  const [localTranslating, setLocalTranslating] = useState(false);
  const [showInitializationLabel, setShowInitializationLabel] = useState(false);
  const [initializationText, setInitializationText] = useState<string>(() => t('content.modelInit.default'));
  // Visible failure feedback: terminal errors used to reset silently, so a dead queue
  // looked like nothing happened. The button shows the failure briefly, then returns to
  // its idle look so the next click reads as a retry.
  const [hasFailed, setHasFailed] = useState(false);
  // The translated <img> carries a blob src; the backup attr is the durable registry key.
  // Using the live src here lost the record after hover re-resolution and made the eye button
  // toggle its local state while the image stayed translated.
  const registryUrl = image.sourceElement.getAttribute('data-kites-orig-src') || srcUrl;
  const activeTranslating = isTranslating || localTranslating;
  const buttonOpacity = onPageOpacityFraction(opacity);
  const buttonInteractive = isOnPageOpacityInteractive(opacity);

  const isElementTranslated = useCallback(() => {
    // 1. Direct registry check (primary ground truth for current session)
    const reg = translatedRegistry.get(registryUrl);
    if (reg?.translatedUrl) {
      return true;
    }

    // 2. DOM attribute check on anchorElement or inner img
    if (anchorElement.getAttribute('data-kites-translated') === 'true') {
      return true;
    }

    const img = anchorElement instanceof HTMLImageElement ? anchorElement : anchorElement.querySelector('img');
    if (img && img.getAttribute('data-kites-translated') === 'true') {
      return true;
    }

    // 3. MediaTarget resolution fallback
    const target = resolveTargetMedia(registryUrl);
    if (
      target?.sourceElement?.getAttribute('data-kites-translated') === 'true' ||
      target?.surfaceElement?.getAttribute('data-kites-translated') === 'true'
    ) {
      return true;
    }

    return false;
  }, [anchorElement, srcUrl, registryUrl]);

  const [isTranslated, setIsTranslated] = useState(isElementTranslated);
  const [showOriginal, setShowOriginal] = useState(() => {
    return Boolean(
      translatedRegistry.get(registryUrl)?.showOriginal ||
      anchorElement.getAttribute('data-kites-show-original') === 'true'
    );
  });
  const [jobId, setJobId] = useState<number | null>(() => {
    const reg = translatedRegistry.get(registryUrl)?.jobId;
    if (reg) return reg;
    const attr = anchorElement.getAttribute('data-kites-job-id');
    return attr ? Number(attr) : null;
  });

  const [isTooltipVisible, setIsTooltipVisible] = useState(false);
  const tooltipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleMouseEnter = () => {
    if (tooltipTimerRef.current) clearTimeout(tooltipTimerRef.current);
    tooltipTimerRef.current = setTimeout(() => {
      setIsTooltipVisible(true);
    }, 180);
  };

  const handleMouseLeave = () => {
    if (tooltipTimerRef.current) clearTimeout(tooltipTimerRef.current);
    tooltipTimerRef.current = null;
    setIsTooltipVisible(false);
  };

  useEffect(() => {
    return () => {
      if (tooltipTimerRef.current) clearTimeout(tooltipTimerRef.current);
    };
  }, []);

  /**
   * Resolves the target captured when this control was mounted. Re-resolving by URL after
   * translation can return a different/recycled element whose original backup is missing;
   * the mounted target is the one whose hover state and eye toggle the user is looking at.
   *
   * @returns Live target for this control, or a URL fallback when it detached.
   */
  const resolveLiveTarget = useCallback((): OverlayImage | null => {
    if (image.sourceElement?.isConnected && image.surfaceElement?.isConnected) return image;
    const fallback = resolveTargetMedia(srcUrl);
    return fallback ? { ...fallback, overlayId: getOverlayId(fallback.surfaceElement) } : null;
  }, [image, srcUrl]);

  useEffect(() => {
    const update = () => {
      const reg = translatedRegistry.get(registryUrl);
      if (reg?.translatedUrl && !reg.showOriginal && anchorElement.getAttribute('data-kites-show-original') !== 'true') {
        const isDomApplied = anchorElement.getAttribute('data-kites-translated') === 'true' ||
          (anchorElement instanceof HTMLImageElement ? anchorElement.getAttribute('data-kites-translated') === 'true' : anchorElement.querySelector('img')?.getAttribute('data-kites-translated') === 'true');
        if (!isDomApplied) {
          const target = resolveLiveTarget();
          if (target) {
            replaceImageWithTranslation(target, reg);
          }
        }
      }

      setIsTranslated(isElementTranslated());
      const domShowOriginal = anchorElement.getAttribute('data-kites-show-original') === 'true' ||
        (anchorElement instanceof HTMLImageElement ? false : anchorElement.querySelector('img')?.getAttribute('data-kites-show-original') === 'true');
      setShowOriginal(reg ? Boolean(reg.showOriginal) : domShowOriginal);
      const regJobId = reg?.jobId;
      const attr = anchorElement.getAttribute('data-kites-job-id');
      setJobId(regJobId ?? (attr ? Number(attr) : null));
    };

    update();

    const observer = new MutationObserver(update);
    observer.observe(anchorElement, {
      attributes: true,
      attributeFilter: ['src', 'data-kites-translated', 'data-kites-applied-src', 'data-kites-show-original'],
    });

    const img = anchorElement instanceof HTMLImageElement ? null : anchorElement.querySelector('img');
    if (img) {
      observer.observe(img, {
        attributes: true,
        attributeFilter: ['src', 'data-kites-translated', 'data-kites-applied-src', 'data-kites-show-original'],
      });
    }

    return () => observer.disconnect();
  }, [srcUrl, registryUrl, anchorElement, isElementTranslated, resolveLiveTarget]);

  useEffect(() => {
    /**
     * Keeps finished controls aligned with keyboard-driven display changes.
     * @param event - Image display event containing the changed original URL.
     * @returns Nothing.
     */
    const handleDisplayChange = (event: Event): void => {
      const detail = (event as CustomEvent<{ srcUrl: string; showOriginal: boolean }>).detail;
      if (
        detail?.srcUrl === srcUrl ||
        detail?.srcUrl === registryUrl ||
        (detail?.srcUrl && normalizeMediaUrl(detail.srcUrl) === normalizeMediaUrl(registryUrl))
      ) {
        setShowOriginal(detail.showOriginal);
      }
    };
    document.addEventListener(IMAGE_DISPLAY_CHANGED_EVENT, handleDisplayChange);
    return () => document.removeEventListener(IMAGE_DISPLAY_CHANGED_EVENT, handleDisplayChange);
  }, [srcUrl, registryUrl]);

  const handleToggleOriginal = useCallback((e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    const nextShowOriginal = !showOriginal;
    const target = resolveLiveTarget();
    // Never flip the icon when the DOM target is gone: that was the visible half of the
    // freeze bug (button state changed, image did not). The control will remount when the
    // image comes back.
    if (!target) return;
    const record = translatedRegistry.get(registryUrl) || translatedRegistry.get(target.srcUrl);
    if (record) {
      record.showOriginal = nextShowOriginal;
    }
    setShowOriginal(nextShowOriginal);
    toggleImageDisplay(target, nextShowOriginal, record);
  }, [showOriginal, registryUrl, resolveLiveTarget]);

  const handleDownload = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const target = resolveLiveTarget();
    const downloadUrl =
      target?.sourceElement.getAttribute('data-kites-applied-src') ||
      translatedRegistry.get(registryUrl)?.translatedUrl;
    if (!downloadUrl) return;

    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = `kites-translated-${Date.now()}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, [registryUrl, resolveLiveTarget]);

  const handleEditInStudio = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const target = resolveLiveTarget();
    const targetJobId =
      jobId ||
      translatedRegistry.get(registryUrl)?.jobId ||
      (target ? Number(target.sourceElement.getAttribute('data-kites-job-id')) : null);

    try {
      chrome.runtime.sendMessage({
        target: 'background',
        source: 'content',
        request: true,
        type: 'OPEN_DASHBOARD',
        payload: targetJobId ? { jobId: targetJobId } : undefined,
      });
    } catch {
      const studioUrl = targetJobId
        ? chrome.runtime.getURL(`index.html?jobId=${targetJobId}`)
        : chrome.runtime.getURL('index.html');
      window.open(studioUrl, '_blank');
    }
  }, [jobId, registryUrl, resolveLiveTarget]);

  // WORKAROUND: [Overlay shells beat CSS anchor positioning] -> anchor() offsets go stale inside
  // an intermediate scroll container and can resolve against the wrong coordinate space when the
  // anchor sits in a fixed viewer overlay, which put the button at the viewport origin on layered
  // manga readers. The control is placed from measured rects instead, through one shared animation
  // frame tracker, so it follows nested scrollers, host layout shifts, and viewer transitions.
  // Tall-strip clamping (the image's top edge scrolled above the viewport) lives in
  // computeControlPosition so both modes share the same placement math.
  useEffect(() => {
    const button = buttonRef.current;
    if (!button || !anchorElement) return;

    const updatePosition = (): void => placeControl(button, anchorElement.getBoundingClientRect());
    updatePosition();
    return observeAnchorRect(anchorElement, updatePosition);
  }, [anchorElement]);

  useEffect(() => {
    /**
     * Clears pending and visible model-initialization feedback for this image.
     *
     * @returns Nothing.
     */
    const clearInitializationFeedback = (): void => {
      if (initializationDelayRef.current !== null) {
        clearTimeout(initializationDelayRef.current);
        initializationDelayRef.current = null;
      }
      setShowInitializationLabel(false);
    };

    /**
     * Handles addressed lifecycle and terminal events for this image translation.
     *
     * @param message - Runtime event forwarded by background.
     * @returns Nothing.
     */
    const handleMessage = (message: any): void => {
      if (
        message.type === 'MODEL_INITIALIZATION' &&
        message.target === 'content' &&
        message.source === 'background' &&
        message.event === true &&
        message.payload?.originalUrl === srcUrl
      ) {
        const eventJobId = message.payload.jobId;
        if (!Number.isInteger(eventJobId)) return;
        if (message.payload.phase === 'started') {
          clearInitializationFeedback();
          activeInitializationJobIdRef.current = eventJobId;
          const label = formatModelInitializationLabel(message.payload.stage, message.payload.modelName);
          setInitializationText(label);
          initializationDelayRef.current = setTimeout(() => {
            initializationDelayRef.current = null;
            if (activeInitializationJobIdRef.current === eventJobId) setShowInitializationLabel(true);
          }, MODEL_INITIALIZATION_LABEL_DELAY_MS);
        } else if (
          message.payload.phase === 'finished' &&
          activeInitializationJobIdRef.current === eventJobId
        ) {
          activeInitializationJobIdRef.current = null;
          clearInitializationFeedback();
        }
        return;
      }

      if ((message.type === 'IMAGE_TRANSLATED' || message.type === 'TRANSLATION_ERROR') && message.payload) {
        if (message.payload.originalUrl === srcUrl) {
          setLocalTranslating(false);
          clearInitializationFeedback();
          if (failureResetTimeoutRef.current !== null) {
            clearTimeout(failureResetTimeoutRef.current);
            failureResetTimeoutRef.current = null;
          }
          if (message.type === 'TRANSLATION_ERROR') {
            setHasFailed(true);
            failureResetTimeoutRef.current = setTimeout(() => {
              failureResetTimeoutRef.current = null;
              setHasFailed(false);
            }, TRANSLATION_FAILURE_VISIBLE_MS);
          } else {
            setHasFailed(false);
            setIsTranslated(true);
            setShowOriginal(false);
            if (message.payload.jobId) {
              setJobId(message.payload.jobId);
            }
          }
        }
      }
    };

    try {
      if (chrome.runtime?.id) {
        chrome.runtime.onMessage.addListener(handleMessage);
        return () => {
          clearInitializationFeedback();
          if (failureResetTimeoutRef.current !== null) {
            clearTimeout(failureResetTimeoutRef.current);
            failureResetTimeoutRef.current = null;
          }
          try {
            if (chrome.runtime?.id) {
              chrome.runtime.onMessage.removeListener(handleMessage);
            }
          } catch (e) {}
        };
      }
    } catch (e) {}
  }, [srcUrl]);

  return (
    <div
      ref={buttonRef}
      className="kites-translate-control"
      data-kites-translate-control="true"
      data-kites-src-url={registryUrl}
      aria-hidden={buttonInteractive ? undefined : true}
      style={{
        position: 'fixed',
        zIndex: 999999,
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        left: 0,
        top: 0,
        opacity: buttonOpacity,
        pointerEvents: buttonInteractive ? 'auto' : 'none',
        transition: 'opacity 0.15s ease',
      }}
    >
      <button
        id="kites-translate-btn"
        data-kites-translate-button="true"
        data-kites-translate-failed={hasFailed ? 'true' : 'false'}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (hasFailed) {
            if (failureResetTimeoutRef.current !== null) {
              clearTimeout(failureResetTimeoutRef.current);
              failureResetTimeoutRef.current = null;
            }
            setHasFailed(false);
          }
          setLocalTranslating(true);
          onTranslate(registryUrl);
        }}
        disabled={activeTranslating || !buttonInteractive}
        tabIndex={buttonInteractive ? undefined : -1}
        className={`kites-translate-btn ${activeTranslating ? 'kites-anim-spin' : ''}`}
        style={{
          width: '32px',
          height: '32px',
          minWidth: '32px',
          minHeight: '32px',
          borderRadius: '50%',
          backgroundColor: hasFailed ? '#dc2626' : '#f4446d',
          border: 'none',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: activeTranslating ? 'wait' : 'pointer',
          color: '#ffffff',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.3)',
          flexShrink: 0,
          pointerEvents: buttonInteractive ? 'auto' : 'none',
          transition: 'all 0.15s ease',
        }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        aria-label={
          hasFailed
            ? t('content.translateButton.failed')
            : showInitializationLabel
            ? initializationText
            : isTranslated && !activeTranslating
            ? t('content.translateButton.reTranslate')
            : t('content.translateButton.translate')
        }
        aria-describedby={showInitializationLabel && !hasFailed ? initializationLabelId : undefined}
      >
        {hasFailed ? (
          <X size={18} aria-hidden="true" />
        ) : (
          <Languages
            size={18}
            aria-hidden="true"
            className={activeTranslating ? 'kites-anim-spin' : ''}
            style={activeTranslating ? { animation: 'kites-spin 1s linear infinite' } : undefined}
          />
        )}
      </button>

      {/* Snappy 180ms Custom Tooltip */}
      {isTooltipVisible && !activeTranslating && (
        <div
          className="kites-custom-tooltip"
          role="tooltip"
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left: '16px',
            transform: 'translateX(-50%)',
            backgroundColor: '#181a20',
            color: '#f1f5f9',
            border: '1px solid #33384c',
            borderRadius: '6px',
            padding: '3px 8px',
            fontSize: '11px',
            fontWeight: 500,
            whiteSpace: 'nowrap',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.45)',
            pointerEvents: 'none',
            zIndex: 1000000,
            animation: 'kites-fade-in 0.15s ease-out',
          }}
        >
          {hasFailed
            ? t('content.translateButton.failed')
            : isTranslated && !activeTranslating
            ? t('content.translateButton.reTranslate')
            : t('content.translateButton.translate')}
        </div>
      )}

      {isTranslated && !activeTranslating && (
        <div
          className="kites-finished-actions"
          data-kites-finished-actions="true"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            pointerEvents: buttonInteractive ? 'auto' : 'none',
          }}
        >
          <button
            type="button"
            data-kites-toggle-btn="true"
            onClick={handleToggleOriginal}
            disabled={!buttonInteractive}
            tabIndex={buttonInteractive ? undefined : -1}
            className="kites-action-btn"
            style={{
              width: '28px',
              height: '28px',
              minWidth: '28px',
              minHeight: '28px',
              borderRadius: '50%',
              backgroundColor: showOriginal ? '#f4446d' : '#12141c',
              border: showOriginal ? '1px solid #f4446d' : '1px solid #262a3b',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              boxShadow: '0 2px 6px rgba(0, 0, 0, 0.35)',
              transition: 'all 0.15s ease',
            }}
            title={t(showOriginal ? 'content.translateButton.showTranslated' : 'content.translateButton.showOriginal')}
            aria-label={t(showOriginal ? 'content.translateButton.showTranslated' : 'content.translateButton.showOriginal')}
          >
            {showOriginal ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>

          <button
            type="button"
            data-kites-download-btn="true"
            onClick={handleDownload}
            disabled={!buttonInteractive}
            tabIndex={buttonInteractive ? undefined : -1}
            className="kites-action-btn"
            style={{
              width: '28px',
              height: '28px',
              minWidth: '28px',
              minHeight: '28px',
              borderRadius: '50%',
              backgroundColor: '#12141c',
              border: '1px solid #262a3b',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              boxShadow: '0 2px 6px rgba(0, 0, 0, 0.35)',
              transition: 'all 0.15s ease',
            }}
            title={t('content.translateButton.download')}
            aria-label={t('content.translateButton.download')}
          >
            <Download size={14} />
          </button>

          <button
            type="button"
            data-kites-edit-btn="true"
            onClick={handleEditInStudio}
            disabled={!buttonInteractive}
            tabIndex={buttonInteractive ? undefined : -1}
            className="kites-action-btn"
            style={{
              width: '28px',
              height: '28px',
              minWidth: '28px',
              minHeight: '28px',
              borderRadius: '50%',
              backgroundColor: '#12141c',
              border: '1px solid #262a3b',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              boxShadow: '0 2px 6px rgba(0, 0, 0, 0.35)',
              transition: 'all 0.15s ease',
            }}
            title={t('content.translateButton.editInStudioTitle')}
            aria-label={t('content.translateButton.editInStudioAria')}
          >
            <ExternalLink size={14} />
          </button>
        </div>
      )}
      {showInitializationLabel && (
        <span
          id={initializationLabelId}
          role="status"
          aria-live="polite"
          className="whitespace-nowrap rounded-full bg-[#171717]/90 px-3 py-1.5 text-xs font-medium text-white shadow-lg"
          style={{
            whiteSpace: 'nowrap',
            borderRadius: '9999px',
            backgroundColor: 'rgba(23, 23, 23, 0.9)',
            padding: '6px 12px',
            fontSize: '12px',
            fontWeight: 500,
            color: '#ffffff',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.35)',
            pointerEvents: 'none',
            fontFamily: 'system-ui, -apple-system, sans-serif',
          }}
        >
          {initializationText}
        </span>
      )}
    </div>
  );
}

interface ScreenSnipperProps {
  onComplete: (selection: ViewportSelection) => void;
  onCancel: () => void;
}

function ScreenSnipper({ onComplete, onCancel }: ScreenSnipperProps) {
  const { t } = useI18n();
  const [startPos, setStartPos] = useState<{ x: number; y: number } | null>(null);
  const [currentPos, setCurrentPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onCancel]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const pos = { x: e.clientX, y: e.clientY };
    setStartPos(pos);
    setCurrentPos(pos);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!startPos) return;
    e.preventDefault();
    e.stopPropagation();
    setCurrentPos({ x: e.clientX, y: e.clientY });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!startPos || !currentPos) {
      onCancel();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}

    const selection = normalizeSelection(
      startPos,
      currentPos,
      { width: window.innerWidth, height: window.innerHeight }
    );

    if (selection) {
      onComplete(selection);
    } else {
      onCancel();
    }
  };

  const activeSelection = startPos && currentPos
    ? normalizeSelection(startPos, currentPos, { width: window.innerWidth, height: window.innerHeight })
    : null;

  return (
    <div
      className="kites-snipper-backdrop"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      <div className="kites-snipper-hint">
        <Crop size={15} />
        {t('content.snipper.hint')}
      </div>
      {activeSelection && (
        <div
          className="kites-snipper-selection"
          style={{
            left: `${activeSelection.left}px`,
            top: `${activeSelection.top}px`,
            width: `${activeSelection.width}px`,
            height: `${activeSelection.height}px`,
          }}
        >
          <div className="kites-snipper-badge">
            {t('content.snipper.size', { width: activeSelection.width, height: activeSelection.height })}
          </div>
        </div>
      )}
    </div>
  );
}

interface CropOverlayBoxProps {
  crop: CropOverlayItem;
  onTranslate: (id: string) => void;
  onReset: (id: string) => void;
  onGeometryChange: (id: string, bounds: { left: number; top: number; width: number; height: number }) => void;
  onToggleOriginal: (id: string) => void;
  onRemove: (id: string) => void;
}

const CROP_RESIZE_HANDLES: Array<{ handle: CropDragHandle; className: string }> = [
  { handle: 'n', className: 'kites-resize-n' },
  { handle: 'e', className: 'kites-resize-e' },
  { handle: 's', className: 'kites-resize-s' },
  { handle: 'w', className: 'kites-resize-w' },
  { handle: 'nw', className: 'kites-resize-nw' },
  { handle: 'ne', className: 'kites-resize-ne' },
  { handle: 'se', className: 'kites-resize-se' },
  { handle: 'sw', className: 'kites-resize-sw' },
];

function CropOverlayBox({ crop, onTranslate, onReset, onGeometryChange, onToggleOriginal, onRemove }: CropOverlayBoxProps) {
  const { t } = useI18n();
  const isEditable = crop.status === 'draft' || crop.status === 'failed';
  const isTranslating = crop.status === 'capturing' || crop.status === 'translating';
  const displayUrl = crop.showOriginal ? crop.originalDataUrl : (crop.translatedDataUrl || crop.originalDataUrl);
  const [initFeedback, setInitFeedback] = useState<string | null>(null);
  const dragRef = useRef<{
    handle: CropDragHandle;
    startClientX: number;
    startClientY: number;
    initial: { left: number; top: number; width: number; height: number };
  } | null>(null);

  useEffect(() => {
    const handleMessage = (message: any) => {
      if (
        message.type === 'MODEL_INITIALIZATION' &&
        message.target === 'content' &&
        message.source === 'background' &&
        message.event === true &&
        message.payload?.requestId === crop.id
      ) {
        if (message.payload.phase === 'started') {
          setInitFeedback(formatModelInitializationLabel(message.payload.stage, message.payload.modelName));
        } else if (message.payload.phase === 'finished') {
          setInitFeedback(null);
        }
      }
    };
    chrome.runtime.onMessage.addListener(handleMessage);
    return () => chrome.runtime.onMessage.removeListener(handleMessage);
  }, [crop.id]);

  const openInStudio = () => {
    try {
      chrome.runtime.sendMessage({
        target: 'background',
        source: 'content',
        request: true,
        type: 'OPEN_DASHBOARD'
      });
    } catch {
      window.open(chrome.runtime.getURL('index.html'), '_blank');
    }
  };

  const beginInteraction = (event: React.PointerEvent<HTMLDivElement>, handle: CropDragHandle) => {
    if (event.button !== 0 || (handle !== 'move' && !isEditable)) return;
    event.preventDefault();
    event.stopPropagation();
    // Crop windows are screen-pinned (viewport coordinates): pointer deltas use
    // raw client coordinates so scrolling during or between drags never shifts
    // the window's on-screen anchor.
    dragRef.current = {
      handle,
      startClientX: event.clientX,
      startClientY: event.clientY,
      initial: { left: crop.left, top: crop.top, width: crop.width, height: crop.height },
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const updateInteraction = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    event.preventDefault();
    event.stopPropagation();
    // Clamp to the viewport: a pinned window must stay reachable on screen,
    // even when the document is far taller than the viewport.
    onGeometryChange(crop.id, computeCropBounds(
      drag.initial,
      drag.handle,
      event.clientX - drag.startClientX,
      event.clientY - drag.startClientY,
      { width: window.innerWidth, height: window.innerHeight }
    ));
  };

  const endInteraction = (event: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {}
  };

  return (
    <div
      className={`kites-crop-overlay ${isEditable ? 'kites-crop-editable' : 'kites-crop-frozen'}`}
      style={{
        left: `${crop.left}px`,
        top: `${crop.top}px`,
        width: `${crop.width}px`,
        height: `${crop.height}px`,
      }}
      onPointerDown={(event) => beginInteraction(event, 'move')}
      onPointerMove={updateInteraction}
      onPointerUp={endInteraction}
      onPointerCancel={endInteraction}
    >
      <div
        className={`kites-crop-toolbar ${crop.top < 44 ? 'kites-crop-toolbar-inside' : ''}`}
        onPointerDown={(event) => event.stopPropagation()}
      >
        {isEditable && (
          <button type="button" className="kites-crop-toolbar-btn" onClick={() => onTranslate(crop.id)} title={t('content.crop.translateArea')}>
            <Languages size={18} />
          </button>
        )}
        {crop.status === 'completed' && crop.originalDataUrl && (
          <button
            type="button"
            className={`kites-crop-toolbar-btn ${crop.showOriginal ? 'kites-crop-btn-active' : ''}`}
            onClick={() => onToggleOriginal(crop.id)}
            title={t(crop.showOriginal ? 'content.crop.viewTranslated' : 'content.crop.viewOriginal')}
          >
            {crop.showOriginal ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        )}
        {crop.status === 'completed' && (
          <button type="button" className="kites-crop-toolbar-btn" onClick={() => onReset(crop.id)} title={t('content.crop.resetCrop')}>
            <RotateCcw size={18} />
          </button>
        )}
        {crop.jobId && (
          <button type="button" className="kites-crop-toolbar-btn" onClick={openInStudio} title={t('content.crop.openInStudio')}>
            <ExternalLink size={18} />
          </button>
        )}
        <button type="button" className="kites-crop-toolbar-btn" onClick={() => onRemove(crop.id)} title={t('content.crop.close')}>
          <X size={18} />
        </button>
      </div>

      {displayUrl && (
        <img src={displayUrl} alt={t('content.crop.croppedAlt')} className="kites-crop-overlay-img" draggable={false} />
      )}

      {isTranslating && crop.originalDataUrl && (
        <div className="kites-crop-loading-badge">
          <Languages size={16} className="kites-anim-spin" />
          <span>{initFeedback || t(crop.status === 'capturing' ? 'content.crop.capturing' : 'content.crop.translating')}</span>
        </div>
      )}

      {crop.status === 'failed' && crop.error && <div className="kites-crop-error-pill">{crop.error}</div>}

      {isEditable && CROP_RESIZE_HANDLES.map(({ handle, className }) => (
        <div
          key={handle}
          className={`kites-crop-resize-handle ${className}`}
          onPointerDown={(event) => beginInteraction(event, handle)}
          aria-hidden="true"
        />
      ))}
    </div>
  );
}

/**
 * Manages automatic image detection plus hover/persistent manual translation overlays.
 *
 * @returns Collection of active translation buttons or null in idle Hover mode.
 */
function GlobalOverlay() {
  const { t } = useI18n();
  const [isEnabled, setIsEnabled] = useState<boolean>(true);
  const [activeImg, setActiveImg] = useState<OverlayImage | null>(null);
  const [consistentImages, setConsistentImages] = useState<OverlayImage[]>([]);
  const [mode, setMode] = useState<'hover' | 'persistent'>('hover');
  const [onPageVisibility, setOnPageVisibility] = useState<OnPageVisibilitySettings>(
    DEFAULT_ON_PAGE_VISIBILITY_SETTINGS
  );
  const [autoTranslate, setAutoTranslate] = useState(false);
  // Tracks every URL with a pending translation job. A Set (not a single slot) keeps
  // concurrent jobs from clobbering each other's UI state: with a single value, finishing
  // job B cleared the spinner that a still-queued job A was showing.
  const [translatingUrls, setTranslatingUrls] = useState<Set<string>>(new Set());
  // One mounted control per queued image. Hover mode used to expose only the currently
  // hovered image, so moving the pointer off a job removed its spinner while the job kept
  // running. The map keeps each pending control pinned to its own target until completion.
  const [pendingImages, setPendingImages] = useState<Map<string, OverlayImage>>(() => new Map());
  const [isSnipping, setIsSnipping] = useState<boolean>(false);
  const [crops, setCrops] = useState<CropOverlayItem[]>([]);
  const cropsRef = useRef<CropOverlayItem[]>([]);
  cropsRef.current = crops;
  const [isReaderOpen, setIsReaderOpen] = useState<boolean>(false);
  const [isPillDismissed, setIsPillDismissed] = useState<boolean>(false);
  const [chapterPages, setChapterPages] = useState<ChapterReaderPage[]>([]);
  const [isTranslatingChapter, setIsTranslatingChapter] = useState<boolean>(false);
  const [storyContext, setStoryContext] = useState<ChapterReaderStoryContext | null>(null);
  const [storyContextFeatureEnabled, setStoryContextFeatureEnabled] = useState(false);
  const storyContextFeatureEnabledRef = useRef(false);
  storyContextFeatureEnabledRef.current = storyContextFeatureEnabled;
  const isCustomReaderRef = useRef<boolean>(false);
  // Latest chapter page count for interval callbacks, so the recurring chapter scan does
  // not need chapterPages.length in its dependency array (which would recreate the
  // interval and scroll listener every time a new page is detected).
  const chapterPagesCountRef = useRef(chapterPages.length);
  chapterPagesCountRef.current = chapterPages.length;
  const chapterPagesRef = useRef<ChapterReaderPage[]>([]);
  chapterPagesRef.current = chapterPages;
  const chapterLikeRef = useRef<boolean | null>(null);

  const activeImgRef = useRef(activeImg);
  const translatingUrlsRef = useRef(translatingUrls);
  const onPageVisibilityRef = useRef(onPageVisibility);
  const siteRulesRef = useRef<SiteSelectorRule[]>([]);
  // Last known pointer position for scroll-driven hover re-resolution (scroll fires no
  // mouse events, so the hover target must be re-derived from the last cursor position).
  const lastCursorPositionRef = useRef<{ x: number; y: number } | null>(null);
  activeImgRef.current = activeImg;
  translatingUrlsRef.current = translatingUrls;
  onPageVisibilityRef.current = onPageVisibility;

  /** Resolves the custom image selector for this domain if configured in site rules. */
  const getActiveCustomSelector = (): string | undefined => {
    return findMatchingSiteRule(window.location.hostname, siteRulesRef.current)?.selector;
  };

  /** Resolves the 1-based chapter page index for an image URL when it is in the chapter list. */
  const chapterPageIndexForUrl = (url: string): number | undefined => {
    const index = chapterPagesRef.current.findIndex((page) => page.url === url);
    return index >= 0 ? index + 1 : undefined;
  };

  /** Reports chapter-like status to background only when the top-frame value changes. */
  const reportChapterLikeIfChanged = useCallback((pageCount: number) => {
    if (window.top !== window) return;
    if (!storyContextFeatureEnabledRef.current) return;
    const chapterLike = isChapterLikePage({
      isTopFrame: true,
      customSelector: getActiveCustomSelector(),
      hasReaderContainer: hasMangaReaderContainer(document),
      chapterPageCount: pageCount,
      hostname: window.location.hostname,
    });
    if (chapterLikeRef.current === chapterLike) return;
    const previous = chapterLikeRef.current;
    chapterLikeRef.current = chapterLike;
    if (previous === null && !chapterLike) return;
    reportChapterLike(chapterLike);
  }, []);

  /** Scans the document for all comic chapter pages and keeps translation states updated. */
  const refreshChapterPages = useCallback(() => {
    const isTranslatedCheck = (url: string) => {
      const reg = translatedRegistry.get(url);
      return {
        isTranslated: Boolean(reg?.translatedUrl),
        translatedUrl: reg?.translatedUrl,
      };
    };
    const scanned = scanChapterPages(document, getActiveCustomSelector(), isTranslatedCheck);
    setChapterPages(scanned);
    return scanned;
  }, []);

  useEffect(() => {
    if (!isEnabled) return;
    if (!isReaderOpen && !isCustomReaderRef.current) {
      const scanned = refreshChapterPages();
      reportChapterLikeIfChanged(scanned.length);
    } else {
      reportChapterLikeIfChanged(chapterPagesCountRef.current);
    }

    let scrollTimeoutId: number | null = null;
    const handleScroll = () => {
      if (isReaderOpen || isCustomReaderRef.current) return;
      if (scrollTimeoutId !== null) window.clearTimeout(scrollTimeoutId);
      scrollTimeoutId = window.setTimeout(() => {
        scrollTimeoutId = null;
        if (!isReaderOpen && !isCustomReaderRef.current) refreshChapterPages();
      }, CHAPTER_SCROLL_SCAN_DEBOUNCE_MS);
    };

    window.addEventListener('scroll', handleScroll, { passive: true });

    // Only run recurring scans on recognized manga reader pages (custom rule, reader container,
    // or already detected >= 2 chapter pages). Non-reader sites like X.com/Twitter are skipped to prevent idle lag.
    // The page count is read through a ref so a growing chapter does not tear down and
    // recreate the interval and scroll listener on every detected page.
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (isReaderOpen || isCustomReaderRef.current) return;
      const isReaderSite = Boolean(getActiveCustomSelector())
        || hasMangaReaderContainer(document)
        || chapterPagesCountRef.current >= 2;
      if (isReaderSite) {
        const scanned = refreshChapterPages();
        reportChapterLikeIfChanged(scanned.length);
      }
    }, CHAPTER_SCAN_INTERVAL_MS);

    return () => {
      clearInterval(interval);
      window.removeEventListener('scroll', handleScroll);
      if (scrollTimeoutId !== null) window.clearTimeout(scrollTimeoutId);
    };
  }, [isEnabled, isReaderOpen, storyContextFeatureEnabled, refreshChapterPages, reportChapterLikeIfChanged]);

  const handleTranslateChapter = useCallback(async (urls: string[]) => {
    if (urls.length === 0) return;
    setIsTranslatingChapter(true);

    for (const url of urls) {
      rememberChapterRequest(url, resolveTargetMedia(url));
    }

    setChapterPages((prev) =>
      prev.map((page) =>
        urls.includes(page.url) && !page.isTranslated
          ? { ...page, status: 'queued' as const }
          : page
      )
    );

    try {
      const pageIndexByUrl = new Map(chapterPagesRef.current.map((page, index) => [page.url, index + 1]));
      const pages = urls.map((url, index) => ({ url, pageIndex: pageIndexByUrl.get(url) ?? index + 1 }));
      const response = await chrome.runtime.sendMessage({
        type: 'BATCH_QUEUE_TRANSLATIONS',
        payload: { urls, pages },
      });
      // The background resolves (does not reject) with { status: 'error' } when the
      // extension or domain is disabled; no jobs exist then, so no TRANSLATION_RESULT
      // events would ever clear the spinner and queued page states below.
      if (response?.status === 'error') {
        console.warn('[Content Script] Batch chapter translation rejected:', response.error);
        setIsTranslatingChapter(false);
        setChapterPages((prev) =>
          prev.map((page) =>
            urls.includes(page.url) && page.status === 'queued' && !page.isTranslated
              ? { ...page, status: 'error' as const }
              : page
          )
        );
      }
      // Per-URL rejections (e.g. queue full) are not an all-or-nothing error response; mark those
      // pages failed so the batch can finish and the spinner clears once every page is terminal.
      const rejectedUrls = new Set<string>(
        (Array.isArray(response?.rejected) ? response.rejected : [])
          .map((entry: { url?: unknown }) => entry?.url)
          .filter((url: unknown): url is string => typeof url === 'string')
      );
      if (rejectedUrls.size > 0) {
        setChapterPages((prev) => {
          const next = prev.map((page) =>
            rejectedUrls.has(page.url) && !page.isTranslated
              ? { ...page, status: 'error' as const }
              : page
          );
          if (next.every((p) => p.isTranslated || p.status === 'error')) {
            setIsTranslatingChapter(false);
          }
          return next;
        });
      }
    } catch (err) {
      console.warn('[Content Script] Failed to dispatch batch chapter translation:', err);
      setIsTranslatingChapter(false);
    }
  }, []);

  const applyStoryContextResponse = useCallback((response: StoryContextResponse | null) => {
    if (!storyContextFeatureEnabledRef.current) return;
    if (!response || response.status !== 'success') return;
    setStoryContext({
      note: response.note ?? '',
      projectTitle: response.projectTitle,
      projectNote: response.projectNote,
      previousPagesCount: response.previousPagesCount ?? 0,
      previousLinesCount: response.previousLinesCount ?? 0,
      supported: response.supported !== false,
      activeEngineSupportsStoryContext: response.activeEngineSupportsStoryContext !== false,
    });
  }, []);

  const refreshStoryContext = useCallback(async () => {
    applyStoryContextResponse(await fetchStoryContext());
  }, [applyStoryContextResponse]);

  useEffect(() => {
    if (storyContextFeatureEnabled) return;
    chapterLikeRef.current = null;
    setStoryContext(null);
  }, [storyContextFeatureEnabled]);

  useEffect(() => {
    if (!isReaderOpen || !storyContextFeatureEnabled) return;
    void refreshStoryContext();
  }, [isReaderOpen, storyContextFeatureEnabled, chapterPages.length, refreshStoryContext]);

  useEffect(() => {
    if (!isReaderOpen || !storyContextFeatureEnabled) return;
    return subscribeStoryContextUpdated(() => {
      void refreshStoryContext();
    });
  }, [isReaderOpen, storyContextFeatureEnabled, refreshStoryContext]);

  const handleSaveStoryContext = useCallback(async (note: string) => {
    const response = await saveStoryContext(note);
    if (!response || response.status !== 'success') {
      throw new Error(response?.error || t('content.contextPanel.saveFailed'));
    }
    applyStoryContextResponse(response);
  }, [applyStoryContextResponse, t]);

  const handleCreateProjectFromChapter = useCallback(async () => {
    const response = await createProjectFromChapter(document.title);
    if (!response || response.status !== 'success') {
      throw new Error(response?.error || t('content.contextPanel.createProjectFailed'));
    }
    await refreshStoryContext();
  }, [refreshStoryContext, t]);

  useEffect(() => {
    const handleOpenReader = async (event: Event) => {
      const customEvent = event as CustomEvent<{ pages?: ChapterReaderPage[] } | undefined>;
      if (customEvent.detail?.pages && Array.isArray(customEvent.detail.pages) && customEvent.detail.pages.length > 0) {
        isCustomReaderRef.current = true;
        const initialPages = customEvent.detail.pages;
        setChapterPages(initialPages);
        setIsReaderOpen(true);

        // Resolve any history pages requiring durable, content-script-owned Blob URLs
        const historyPages = initialPages.filter((p) => p.jobId && (!p.translatedUrl || p.translatedUrl.startsWith('blob:chrome-extension:')));
        if (historyPages.length > 0) {
          try {
            const resolved = await Promise.all(
              historyPages.map(async (page) => {
                const translatedUrl = await resolveHistoryPageUrl(page.jobId!);
                return translatedUrl ? { id: page.id, translatedUrl } : null;
              })
            );
            setChapterPages((current) =>
              current.map((page) => {
                const match = resolved.find((r) => r && r.id === page.id);
                return match ? { ...page, translatedUrl: match.translatedUrl } : page;
              })
            );
          } catch (err) {
            console.warn('[Content Script] Failed resolving history images:', err);
          }
        }
      } else {
        isCustomReaderRef.current = false;
        refreshChapterPages();
        setIsReaderOpen(true);
      }
    };
    document.addEventListener('kites-open-chapter-reader', handleOpenReader);
    return () => document.removeEventListener('kites-open-chapter-reader', handleOpenReader);
  }, [refreshChapterPages]);

  /**
   * Marks an image URL as no longer translating so its button leaves the spinner state.
   *
   * @param srcUrl - Original image URL whose pending job ended.
   * @returns Nothing.
   */
  const forgetPendingImage = useCallback((srcUrl: string): void => {
    setPendingImages((current) => {
      if (!current.has(srcUrl)) return current;
      const next = new Map(current);
      next.delete(srcUrl);
      return next;
    });
  }, []);

  const rememberPendingImage = useCallback((srcUrl: string, target: MediaTarget): void => {
    setPendingImages((current) => {
      const existing = current.get(srcUrl);
      const overlayId = getOverlayId(target.surfaceElement);
      if (existing?.overlayId === overlayId && existing.sourceElement === target.sourceElement) return current;
      const next = new Map(current);
      next.set(srcUrl, { ...target, overlayId });
      return next;
    });
  }, []);

  const clearTranslatingUrl = useCallback((srcUrl: string): void => {
    setTranslatingUrls((current) => {
      if (!current.has(srcUrl)) return current;
      const next = new Set(current);
      next.delete(srcUrl);
      return next;
    });
    forgetPendingImage(srcUrl);
  }, [forgetPendingImage]);

  /**
   * Sends an image to the background queue and keeps its overlay visible until completion.
   *
   * @param srcUrl - Original image URL to queue.
   * @param image - Optional DOM image for pinning Hover mode.
   * @returns Nothing.
   */
  const requestTranslation = (srcUrl: string, image?: OverlayImage): void => {
    if (!srcUrl || translatingUrlsRef.current.has(srcUrl)) return;

    const target = image ?? resolveTargetMedia(srcUrl);
    const overlayImage = image ?? (target ? { ...target, overlayId: getOverlayId(target.surfaceElement) } : undefined);
    const cachedRecord = translatedRegistry.get(srcUrl);
    // If translation was already completed in this session and cached in registry, but the host site
    // just loaded or refreshed the raw image (e.g. single-page reader navigated back), re-apply instantly!
    const targetEl = target?.sourceElement || target?.imgElement;
    if (
      cachedRecord &&
      cachedRecord.translatedUrl &&
      target &&
      targetEl &&
      targetEl.getAttribute('data-kites-translated') !== 'true'
    ) {
      console.log('[Content Script] Re-applying existing translation from memory for:', srcUrl);
      if (overlayImage) {
        setActiveImg(overlayImage);
        registerMediaTarget(overlayImage);
      }
      replaceImageWithTranslation(target, cachedRecord);
      return;
    }

    if (overlayImage) {
      setActiveImg(overlayImage);
      registerMediaTarget(overlayImage);
      if (onPageVisibilityRef.current.showTranslateButton) {
        rememberPendingImage(srcUrl, overlayImage);
      }
    }
    // Lock queue-time document context: after SPA navigation the target may detach before completion.
    rememberChapterRequest(srcUrl, target);
    setTranslatingUrls((current) => new Set(current).add(srcUrl));
    console.log('[Content Script] Sending TRANSLATE_IMAGE to background:', srcUrl);

    try {
      if (!chrome.runtime?.id) {
        translatedRegistry.forget(srcUrl);
        clearTranslatingUrl(srcUrl);
        console.warn('[Content Script] Extension context invalidated. Please refresh the page.');
        return;
      }
      const pageIndex = chapterPageIndexForUrl(srcUrl);
      chrome.runtime.sendMessage(
        { type: 'TRANSLATE_IMAGE', url: srcUrl, ...(pageIndex !== undefined ? { pageIndex } : {}) },
        (response) => {
          if (chrome.runtime.lastError || response?.status === 'error') {
            translatedRegistry.forget(srcUrl);
            clearTranslatingUrl(srcUrl);
            console.error('[Content Script] Message failed:', chrome.runtime.lastError?.message || response?.error);
          }
        }
      );
    } catch (error) {
      translatedRegistry.forget(srcUrl);
      clearTranslatingUrl(srcUrl);
      console.warn('[Content Script] Chrome runtime call failed (extension reloaded/invalidated):', error);
    }
  };

  const captureQueueRef = useRef<Promise<void>>(Promise.resolve());

  const handleCropComplete = (selection: ViewportSelection) => {
    setIsSnipping(false);
    const requestId = Math.random().toString(36).substring(2, 11);
    // Screen-pinned window: keep the exact viewport location the user drew at.
    // Page scrolling must never move it (issue #1).
    setCrops((prev) => [...prev, {
      id: requestId,
      sourceKey: `kites-capture:${requestId}`,
      left: selection.left,
      top: selection.top,
      width: selection.width,
      height: selection.height,
      originalDataUrl: '',
      status: 'draft',
      showOriginal: false,
    }]);
  };

  const requestVisibleTabCapture = async (): Promise<string> => {
    const overlayRoot = document.getElementById('kites-global-overlay');
    overlayRoot?.classList.add('kites-capture-hidden');
    try {
      await waitForCleanFrames();
      return await new Promise<string>((resolve, reject) => {
        chrome.runtime.sendMessage(
          { target: 'background', source: 'content', request: true, type: 'CAPTURE_VISIBLE_TAB' },
          (response) => {
            if (chrome.runtime.lastError || response?.status !== 'success' || !response?.dataUrl) {
              reject(new Error(chrome.runtime.lastError?.message || response?.error || t('content.crop.captureFailed')));
              return;
            }
            resolve(response.dataUrl);
          }
        );
      });
    } finally {
      overlayRoot?.classList.remove('kites-capture-hidden');
    }
  };

  // Latest handleTranslateCrop, readable from stale closures: repeatLastScreenCrop
  // queues a translation for a crop added in the same tick, before a re-render
  // replaces the per-render handler whose `crops` snapshot lacks the new crop.
  const handleTranslateCropRef = useRef<(id: string) => void>(() => {});
  const handleTranslateCrop = (id: string) => {
    captureQueueRef.current = captureQueueRef.current.catch(() => undefined).then(async () => {
      const crop = crops.find((candidate) => candidate.id === id);
      if (!crop || (crop.status !== 'draft' && crop.status !== 'failed')) return;

      // The window is screen-pinned, so its stored viewport rectangle is
      // already the capture region; the crop must simply sit fully on screen.
      const selection: ViewportSelection = {
        left: crop.left,
        top: crop.top,
        width: crop.width,
        height: crop.height,
      };
      if (
        selection.left < 0 || selection.top < 0 ||
        selection.left + selection.width > window.innerWidth ||
        selection.top + selection.height > window.innerHeight
      ) {
        setCrops((prev) => prev.map((candidate) => candidate.id === id
          ? { ...candidate, status: 'failed', error: t('content.crop.moveIntoView') }
          : candidate));
        return;
      }
      saveLastCropSelection(selection);

      setCrops((prev) => prev.map((candidate) => candidate.id === id
        ? { ...candidate, status: 'capturing', originalDataUrl: '', translatedDataUrl: undefined, jobId: undefined, error: undefined, showOriginal: false }
        : candidate));

      try {
        const fullDataUrl = await requestVisibleTabCapture();
        const img = new Image();
        img.src = fullDataUrl;
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error(t('content.crop.decodeFailed')));
        });

        const sourceRect = calculateCaptureSourceRect(
          selection,
          { width: window.innerWidth, height: window.innerHeight },
          img.naturalWidth,
          img.naturalHeight
        );
        const croppedDataUrl = await cropCapturedDataUrl(fullDataUrl, sourceRect);
        const safeOriginalBlob = createSafeBlobUrlFromData(croppedDataUrl);
        setCrops((prev) => prev.map((candidate) => candidate.id === id
          ? { ...candidate, originalDataUrl: safeOriginalBlob, status: 'translating' }
          : candidate));

        await new Promise<void>((resolve, reject) => {
          chrome.runtime.sendMessage(
            {
              target: 'background', source: 'content', request: true,
              type: 'TRANSLATE_CAPTURED_IMAGE',
              payload: { requestId: id, dataUrl: croppedDataUrl },
            },
            (response) => {
              if (chrome.runtime.lastError || response?.status === 'error') {
                reject(new Error(chrome.runtime.lastError?.message || response?.error || t('content.crop.queueFailed')));
              } else {
                resolve();
              }
            }
          );
        });
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error);
        console.error('[Content Script] Crop translation failed:', raw);
        setCrops((prev) => prev.map((candidate) => candidate.id === id
          ? { ...candidate, status: 'failed', error: formatCropTranslationError(raw) }
          : candidate));
      }
    });
  };
  handleTranslateCropRef.current = handleTranslateCrop;

  const handleGeometryChange = useCallback((id: string, bounds: { left: number; top: number; width: number; height: number }) => {
    setCrops((prev) => prev.map((candidate) => candidate.id === id
      ? { ...candidate, left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height }
      : candidate));
  }, []);

  const handleResetCrop = useCallback((id: string) => {
    setCrops((prev) => prev.map((candidate) => candidate.id === id
      ? { ...candidate, status: 'draft', originalDataUrl: '', translatedDataUrl: undefined, jobId: undefined, error: undefined, showOriginal: false }
      : candidate));
  }, []);

  const handleToggleOriginal = useCallback((id: string) => {
    setCrops((prev) =>
      prev.map((c) => (c.id === id ? { ...c, showOriginal: !c.showOriginal } : c))
    );
  }, []);

  const handleRemoveCrop = useCallback((id: string) => {
    setCrops((prev) => prev.filter((c) => c.id !== id));
  }, []);

  useEffect(() => {
    if (!isEnabled) return;

    const repeatLastScreenCrop = () => {
      // Screen crop is anchored to the top-level viewport; an iframe repeat would capture the wrong area.
      if (window.top !== window) return;
      const last = loadLastCropSelection();
      if (!last) return;
      const newId = `crop_${Date.now()}`;
      const newCrop: CropOverlayItem = {
        id: newId,
        sourceKey: `kites-capture:${newId}`,
        left: Math.max(0, Math.min(window.innerWidth - last.width, last.left)),
        top: Math.max(0, Math.min(window.innerHeight - last.height, last.top)),
        width: last.width,
        height: last.height,
        status: 'draft',
        originalDataUrl: '',
        showOriginal: false,
      };
      setCrops((prev) => [...prev, newCrop]);
      setTimeout(() => {
        // Read through the ref: the handler captured in this effect's closure
        // sees the pre-add `crops` snapshot and would miss the new crop.
        handleTranslateCropRef.current(newId);
      }, 50);
    };

    const actions: ReadingShortcutActions<MediaTarget> = {
      getContext: () => {
        const cursor = lastCursorPositionRef.current;
        const target = cursor ? resolveMediaTargetAtPoint(cursor.x, cursor.y, getActiveCustomSelector()) : null;
        return {
          enabled: isEnabled,
          busy: isSnipping || translatingUrlsRef.current.size > 0 ||
            cropsRef.current.some((crop) => crop.status === 'capturing' || crop.status === 'translating'),
          target,
        };
      },
      hasTranslation: (target) => Boolean(translatedRegistry.get(target.srcUrl)),
      toggleOriginal: (target) => {
        const record = translatedRegistry.get(target.srcUrl);
        if (record) {
          const nextShowOriginal = !record.showOriginal;
          record.showOriginal = nextShowOriginal;
          toggleImageDisplay(target, nextShowOriginal, record);
        } else {
          toggleImageDisplay(target, true);
        }
      },
      translate: (target) => requestTranslation(target.srcUrl, {
        ...target,
        overlayId: getOverlayId(target.surfaceElement),
      }),
      startAreaSelection: () => {
        // Screen crop uses top-level viewport coordinates; an iframe snipper would capture the wrong area.
        if (window.top === window) setIsSnipping(true);
      },
      repeatLastScreenCrop,
      openChapterReader: () => {
        refreshChapterPages();
        setIsReaderOpen(true);
      },
    };
    /**
     * Saves live pointer coordinates for shortcut targeting in both manual modes.
     * @param event - Pointer movement over the current document.
     * @returns Nothing.
     */
    const trackPointer = (event: MouseEvent): void => {
      lastCursorPositionRef.current = { x: event.clientX, y: event.clientY };
    };
    /**
     * Clears stale hover context when the pointer leaves the document.
     * @param event - Boundary event whose related target may be outside the document.
     * @returns Nothing.
     */
    const clearPointer = (event: MouseEvent): void => {
      if (!event.relatedTarget) lastCursorPositionRef.current = null;
    };
    /**
     * Dispatches a guarded original-image toggle from the page keyboard.
     * @param event - Keyboard event outside editable page controls.
     * @returns Nothing.
     */
    const onKeydown = (event: KeyboardEvent): void => {
      handleReadingKeydown(event, actions);
    };
    const onKeyup = (event: KeyboardEvent): void => {
      handleReadingKeyup(event, actions);
    };
    /**
     * Routes browser commands without retaining an asynchronous response channel.
     * @param message - Runtime command forwarded by background.
     * @returns Nothing.
     */
    const onCommand = (message: unknown): void => {
      handleReadingCommand(message, actions);
    };
    document.addEventListener('mousemove', trackPointer, { passive: true });
    document.addEventListener('mouseover', trackPointer, { passive: true });
    document.addEventListener('mouseout', clearPointer, { passive: true });
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('keyup', onKeyup);
    chrome.runtime.onMessage.addListener(onCommand);
    return () => {
      document.removeEventListener('mousemove', trackPointer);
      document.removeEventListener('mouseover', trackPointer);
      document.removeEventListener('mouseout', clearPointer);
      document.removeEventListener('keydown', onKeydown);
      document.removeEventListener('keyup', onKeyup);
      chrome.runtime.onMessage.removeListener(onCommand);
    };
  }, [isEnabled, isSnipping, refreshChapterPages]);

  // Load user settings and react to popup updates.
  useEffect(() => {
    const applyState = (state: PopupState) => {
      applyUiLanguageSetting(state.uiLanguage);
      cachedSiteRules = state.siteRules || [];
      siteRulesRef.current = state.siteRules || [];
      const currentHost = window.location.hostname;
      const disabled = isDomainDisabled(currentHost, state.disabledDomains);
      setIsEnabled((state.isExtensionEnabled ?? true) && !disabled);
      setMode(state.manualMode || 'hover');
      setOnPageVisibility(resolveOnPageVisibilitySettings(state));
      setAutoTranslate(state.isAuto || false);
      setStoryContextFeatureEnabled(isStoryContextFeatureEnabled(state));
    };

    const loadSettings = () => {
      chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE, (data) => {
        const state = data[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
        if (state) applyState(state);
      });
    };
    loadSettings();
    const handleStorageChange = (changes: { [key: string]: chrome.storage.StorageChange }, area: string) => {
      if (area !== 'local' || !changes[STORAGE_KEYS.POPUP_STATE]?.newValue) return;
      const state = changes[STORAGE_KEYS.POPUP_STATE].newValue as PopupState;
      applyState(state);
    };
    chrome.storage.onChanged.addListener(handleStorageChange);
    return () => chrome.storage.onChanged.removeListener(handleStorageChange);
  }, []);

  // Remove every manual control immediately when the extension is disabled.
  useEffect(() => {
    if (isEnabled) return;
    setActiveImg(null);
    setConsistentImages([]);
    setTranslatingUrls(new Set());
    setPendingImages(new Map());
  }, [isEnabled]);

  // Receive terminal job events, restore the image, and allow Hover mode to disappear again.
  useEffect(() => {
    const handleMessage = (message: any) => {
      if (message.type === 'START_AREA_SELECTION') return;

      if (message.type === 'CAPTURE_TRANSLATED' && message.payload) {
        const { requestId, bakedBase64, jobId } = message.payload;
        setCrops((prev) =>
          prev.map((c) =>
            c.id === requestId
              ? {
                  ...c,
                  status: 'completed',
                  translatedDataUrl: createSafeBlobUrlFromData(bakedBase64),
                  jobId,
                }
              : c
          )
        );
        return;
      }

      if (message.type === 'CAPTURE_TRANSLATION_ERROR' && message.payload) {
        const { requestId, error } = message.payload;
        if (error) console.error('[Content Script] Crop translation failed:', error);
        setCrops((prev) =>
          prev.map((c) =>
            c.id === requestId
              ? { ...c, status: 'failed', error: formatCropTranslationError(error) }
              : c
          )
        );
        return;
      }

      if (message.type === 'TRANSLATION_STARTED') {
        handleTranslationStarted(message.payload, {
          isTranslateButtonVisible: onPageVisibilityRef.current.showTranslateButton,
          resolveTarget: resolveTargetMedia,
          rememberPending: rememberPendingImage,
          markTranslating: (srcUrl) => {
            setTranslatingUrls((current) => (current.has(srcUrl) ? current : new Set(current).add(srcUrl)));
          },
        });
        return;
      }

      if (!message.payload || (message.type !== 'IMAGE_TRANSLATED' && message.type !== 'TRANSLATION_ERROR')) return;

      const { originalUrl, bakedBase64, jobId } = message.payload;
      clearTranslatingUrl(originalUrl);

      if (message.type !== 'IMAGE_TRANSLATED' || !bakedBase64) {
        translatedRegistry.forget(originalUrl);
        setChapterPages((prev) => {
          const next = prev.map((page) =>
            page.url === originalUrl ? { ...page, status: 'error' as const } : page
          );
          if (next.every((p) => p.isTranslated || p.status === 'error')) {
            setIsTranslatingChapter(false);
          }
          return next;
        });
        return;
      }
      console.log(`[Content Script] Received translated image for: ${originalUrl}`);
      const target = resolveTargetMedia(originalUrl);
      // Archive completed translation before requiring a DOM target; detached pages still enter the registry.
      const completion = translatedRegistry.completeWithOutcome(originalUrl, bakedBase64, jobId, target ?? undefined);
      const record = completion.record;

      if (!record) {
        if (completion.rejection === 'limit') {
          console.warn(`[Content Script] Result not retained: session image limit reached for: ${originalUrl}`);
          setChapterPages((prev) => {
            const next = prev.map((page) =>
              page.url === originalUrl
                ? {
                    ...page,
                    status: 'error' as const,
                  }
                : page
            );
            if (next.every((p) => p.isTranslated || p.status === 'error')) {
              setIsTranslatingChapter(false);
            }
            return next;
          });
        }
        return;
      }

      // Reactively update chapter reader modal pages with the new translated image!
      setChapterPages((prev) => {
        const next = prev.map((page) =>
          page.url === originalUrl
            ? {
                ...page,
                isTranslated: true,
                translatedUrl: record.translatedUrl,
                status: 'completed' as const,
              }
            : page
        );
        if (next.every((p) => p.isTranslated || p.status === 'error')) {
          setIsTranslatingChapter(false);
        }
        return next;
      });

      // Late results belong to the queued chapter, never a same-URL image in the new SPA chapter.
      if (record.sourcePage !== window.location.href || !target) {
        console.warn(`[Content Script] Target media element detached or chapter changed; translation archived when context is known: ${originalUrl}`);
        return;
      }

      replaceImageWithTranslation(target, record);
    };

    chrome.runtime.onMessage.addListener(handleMessage);
    return () => chrome.runtime.onMessage.removeListener(handleMessage);
  }, []);

  // Automatic mode observes only images entering the viewport. Queue capacity remains owned by background.
  useEffect(() => {
    if (!isEnabled || !autoTranslate) return;

    const queuedUrls = new Set<string>();
    const translatedSources = new WeakSet<Element>();
    const retryScheduler = createAutoTranslateRetryScheduler();
    const observedSurfaces = new WeakSet<HTMLElement>();
    const targetsBySurface = new WeakMap<HTMLElement, MediaTarget>();
    const observedMutationRoots = new WeakSet<Node>();
    let rescanTimeoutId: number | null = null;
    let flushTimeoutId: number | null = null;
    // Pending incremental scan work gathered from MutationObserver batches. Unlike a full
    // document rescan, each flush only touches the subtrees that actually changed.
    const pendingAddedRoots = new Set<Element>();
    const pendingStyleTargets = new Set<Element>();

    /**
     * Sends one auto-translate request and owns its retry policy.
     *
     * Queue-capacity rejections are retried on a bounded backoff while the URL stays locked,
     * so a full queue cannot turn into a scroll-driven retry storm. Every other failure
     * releases the URL and stops: the hover control already shows a retry affordance, and
     * auto mode must not launch a second paid inference on its own.
     *
     * @param target - Media target being translated.
     * @param srcUrl - Image URL, already locked in `queuedUrls`.
     * @returns Nothing.
     */
    const dispatchAutoTranslate = (target: MediaTarget, srcUrl: string): void => {
      // Auto-translate uses the same per-image pending controls as a manual click when the
      // floating button is visible; with the button off it runs silently.
      if (onPageVisibilityRef.current.showTranslateButton) {
        rememberPendingImage(srcUrl, target);
      }
      setTranslatingUrls((current) => new Set(current).add(srcUrl));
      const pageIndex = chapterPageIndexForUrl(srcUrl);
      chrome.runtime.sendMessage(
        { type: 'TRANSLATE_IMAGE', url: srcUrl, ...(pageIndex !== undefined ? { pageIndex } : {}) },
        (response) => {
          const failure = chrome.runtime.lastError?.message
            || (response?.status === 'error' ? response.error : undefined);
          if (!failure) {
            retryScheduler.settle(srcUrl);
            return;
          }

          translatedRegistry.forget(srcUrl);
          setTranslatingUrls((current) => {
            if (!current.has(srcUrl)) return current;
            const next = new Set(current);
            next.delete(srcUrl);
            return next;
          });

          if (isQueueFullError(failure)
            && retryScheduler.schedule(srcUrl, () => dispatchAutoTranslate(target, srcUrl))) {
            // Keep the URL locked through the backoff: another observer event must not start
            // a second request while one retry is already pending.
            console.log('[Content Script] Auto-Translate retry scheduled after queue rejection:', srcUrl);
            return;
          }

          queuedUrls.delete(srcUrl);
          forgetPendingImage(srcUrl);
          console.error('[Content Script] Auto-Translate message failed:', failure);
        }
      );
    };

    const queueVisibleImage = (target: MediaTarget) => {
      const { srcUrl } = target;
      if (!shouldQueueAutoTranslateTarget(target, {
        translatedElements: translatedSources,
        queuedUrls,
        retryPending: retryScheduler.hasPending(srcUrl),
      })) return;
      registerMediaTarget(target);
      // Lock queue-time position before auto-translate fires; the reader may navigate before completion.
      rememberChapterRequest(srcUrl, target);
      queuedUrls.add(srcUrl);
      console.log('[Content Script] Auto-Translating visible image:', srcUrl);
      dispatchAutoTranslate(target, srcUrl);
    };

    const intersectionObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const target = targetsBySurface.get(entry.target as HTMLElement);
        if (entry.isIntersecting && target) queueVisibleImage(target);
      }
    });

    const observeTarget = (target: MediaTarget): void => {
      if (observedSurfaces.has(target.surfaceElement)) return;
      observedSurfaces.add(target.surfaceElement);
      targetsBySurface.set(target.surfaceElement, target);
      intersectionObserver.observe(target.surfaceElement);
    };

    /**
     * Registers shadow roots nested inside an inserted subtree for mutation observation.
     * Light-DOM nodes are already covered by the body observer's `subtree: true`; only
     * shadow roots fall outside it and need explicit attachment.
     *
     * @param root - Inserted subtree whose nested shadow roots should be observed.
     * @returns Nothing.
     */
    const observeShadowRootsWithin = (root: Element): void => {
      for (const subRoot of collectQueryRoots(root)) {
        if (subRoot === root || subRoot === document || observedMutationRoots.has(subRoot)) continue;
        observedMutationRoots.add(subRoot);
        mutationObserver.observe(subRoot, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset', 'style', 'href'] });
      }
    };

    /**
     * Processes one incremental scan batch. Added subtrees are scanned locally (node
     * itself plus descendants) and style mutations are checked against the mutated
     * element only, so flush cost stays proportional to changed content rather than
     * document size.
     *
     * @returns Nothing.
     */
    const flushPendingMutations = (): void => {
      flushTimeoutId = null;
      // Excess entries beyond the cap are dropped: bursts larger than this arrive with
      // the elements still streaming in, and the next flush picks up stable content.
      const addedRoots = Array.from(pendingAddedRoots).slice(0, MAX_MUTATION_BATCH_ROOTS);
      pendingAddedRoots.clear();
      const styleTargets = Array.from(pendingStyleTargets).slice(0, MAX_MUTATION_BATCH_ROOTS);
      pendingStyleTargets.clear();

      for (const element of addedRoots) {
        if (isSelfMutating) return;
        for (const target of discoverAddedMediaTargets(element, getActiveCustomSelector())) {
          observeTarget(target);
        }
        observeShadowRootsWithin(element);
      }
      for (const element of styleTargets) {
        if (isSelfMutating) return;
        const target = createStyleRevealedTarget(element);
        if (target) observeTarget(target);
      }
    };

    /**
     * Schedules a flush without resetting a pending deadline, so continuous mutation
     * storms (animations, virtualized feeds) cannot postpone incremental scans forever.
     *
     * @returns Nothing.
     */
    const scheduleFlush = (): void => {
      if (flushTimeoutId !== null) return;
      flushTimeoutId = window.setTimeout(flushPendingMutations, IMAGE_SCAN_DEBOUNCE_MS);
    };

    const observeImages = () => {
      for (const target of discoverMediaTargets(document, getActiveCustomSelector())) {
        observeTarget(target);
      }
      for (const root of collectQueryRoots(document)) {
        if (root === document || observedMutationRoots.has(root)) continue;
        observedMutationRoots.add(root);
        mutationObserver.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset', 'style', 'href'] });
      }
    };

    const scheduleObserve = () => {
      // Non-resetting: a pending full rescan keeps its deadline even while mutations keep
      // arriving, bounding worst-case rescan latency to one debounce interval.
      if (rescanTimeoutId !== null) return;
      rescanTimeoutId = window.setTimeout(() => {
        rescanTimeoutId = null;
        observeImages();
      }, IMAGE_SCAN_DEBOUNCE_MS);
    };

    const mutationObserver = new MutationObserver((mutations) => {
      if (isSelfMutating) return;
      for (const mutation of mutations) {
        if (mutation.type === 'attributes') {
          const target = mutation.target;
          if (target instanceof HTMLImageElement && mutation.attributeName === 'src') {
            if (target.getAttribute('data-kites-translated') === 'true' || target.src.startsWith('blob:') || target.src.startsWith('data:')) {
              translatedSources.add(target);
            }
          }
          if (target instanceof Element) {
            if (mutation.attributeName === 'style') pendingStyleTargets.add(target);
            else pendingAddedRoots.add(target);
          }
        } else {
          for (const node of mutation.addedNodes) {
            if (node instanceof Element) pendingAddedRoots.add(node);
          }
        }
      }
      scheduleFlush();
    });

    observeImages();
    mutationObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset', 'style', 'href'] });
    window.addEventListener('resize', scheduleObserve, { passive: true });

    return () => {
      mutationObserver.disconnect();
      intersectionObserver.disconnect();
      retryScheduler.dispose();
      window.removeEventListener('resize', scheduleObserve);
      if (rescanTimeoutId !== null) window.clearTimeout(rescanTimeoutId);
      if (flushTimeoutId !== null) window.clearTimeout(flushTimeoutId);
    };
  }, [isEnabled, autoTranslate, rememberPendingImage, forgetPendingImage]);

  // Persistent mode creates a manual button for every valid image.
  useEffect(() => {
    if (!isEnabled || mode !== 'persistent' || !onPageVisibility.showTranslateButton) {
      setConsistentImages([]);
      return;
    }

    const observedMutationRoots = new WeakSet<Node>();
    let timeoutId: number | null = null;
    const updateImages = () => {
      setConsistentImages(discoverMediaTargets(document, getActiveCustomSelector())
        .map((target) => ({ ...target, overlayId: getOverlayId(target.surfaceElement) })));
      for (const root of collectQueryRoots(document)) {
        if (root === document || observedMutationRoots.has(root)) continue;
        observedMutationRoots.add(root);
        observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset', 'style', 'href'] });
      }
    };
    const scheduleUpdate = () => {
      // Non-resetting: a pending refresh keeps its deadline so streaming feeds cannot
      // postpone persistent-mode button creation indefinitely.
      if (timeoutId !== null) return;
      timeoutId = window.setTimeout(() => {
        timeoutId = null;
        updateImages();
      }, IMAGE_SCAN_DEBOUNCE_MS);
    };
    const observer = new MutationObserver(scheduleUpdate);

    updateImages();
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', scheduleUpdate);
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    };
  }, [isEnabled, mode, onPageVisibility.showTranslateButton]);

  // Hover mode retains its normal fade behavior, except a queued translation remains pinned.
  useEffect(() => {
    if (!isEnabled || mode !== 'hover' || !onPageVisibility.showTranslateButton) {
      setActiveImg(null);
      return;
    }

    let hideTimeoutId: number | null = null;
    const cancelHide = () => {
      if (hideTimeoutId !== null) {
        window.clearTimeout(hideTimeoutId);
        hideTimeoutId = null;
      }
    };
    const scheduleHide = () => {
      // Pending jobs keep their own pinned control in `overlayImages`, so a hovered control
      // with no local job may hide even while another image is translating.
      if (hideTimeoutId === null) {
        hideTimeoutId = window.setTimeout(() => {
          hideTimeoutId = null;
          // WORKAROUND: [Event-ordering lottery on fast cursor exits] -> whether the button
          // hides depends on which coalesced mouseover/mouseout/mousemove events Chrome
          // delivers, not on where the cursor actually is (fast exits can skip the re-show,
          // edge-crossing oscillations can cancel the hide, and rapid moves coalesce so the
          // last delivered mousemove position is stale at the surface edge). Decide from the
          // UA's own :hover chain instead — Chromium recomputes it after every move and
          // scroll regardless of event delivery. Its recomputation can also LAG a burst of
          // coalesced moves (stale true at fire time), so a "still hovered" verdict
          // re-schedules the check instead of keeping the button indefinitely: the state
          // settles within a frame or two and the next poll hides.
          const surface = activeImgRef.current?.surfaceElement;
          let surfaceHovered = false;
          try {
            surfaceHovered = surface ? (surface.matches(':hover') || surface.querySelector(':hover') !== null) : false;
          } catch {
            // :hover unsupported in this environment — fall back to the last cursor
            // position against the surface rect (strict bounds, no tolerance).
            const cursor = lastCursorPositionRef.current;
            if (cursor && surface) {
              const rect = surface.getBoundingClientRect();
              surfaceHovered = cursor.x >= rect.left && cursor.x <= rect.right && cursor.y >= rect.top && cursor.y <= rect.bottom;
            }
          }
          if (surfaceHovered) {
            scheduleHide();
            return;
          }
          setActiveImg(null);
        }, HOVER_LEAVE_DELAY_MS);
      }
    };
    let hoverRafId: number | null = null;
    let pendingHoverEvent: MouseEvent | null = null;

    const cancelHoverRaf = () => {
      if (hoverRafId !== null) {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(hoverRafId);
        } else {
          window.clearTimeout(hoverRafId);
        }
        hoverRafId = null;
      }
      pendingHoverEvent = null;
    };

    const handleMouseOver = (event: MouseEvent) => {
      lastCursorPositionRef.current = { x: event.clientX, y: event.clientY };
      const target = event.target as HTMLElement;
      if (activeImgRef.current && (target === activeImgRef.current.surfaceElement || activeImgRef.current.surfaceElement.contains(target) || target.closest(TRANSLATE_CONTROL_SELECTOR))) {
        cancelHide();
        cancelHoverRaf();
        return;
      }
      pendingHoverEvent = event;
      if (hoverRafId !== null) return;

      const schedule = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (cb: FrameRequestCallback) => window.setTimeout(cb, 16);

      hoverRafId = schedule(() => {
        hoverRafId = null;
        const currentEvent = pendingHoverEvent;
        pendingHoverEvent = null;
        if (!currentEvent) return;

        const mediaTarget = resolveHoverMediaTarget(currentEvent, getActiveCustomSelector());
        if (!mediaTarget) return;
        // WORKAROUND: [Tolerance halo cancels hide on exit] -> surfaceContainsPoint forgives
        // up to POINTER_TOLERANCE_PX (3px), so a cursor that just LEFT the image can still
        // resolve to it via a container's img descendant. Slow exits emit a mouseover inside
        // that halo which cancels the pending hide (button never hides); fast exits skip past
        // the halo between coalesced events (button hides) — the reported speed-dependence.
        // When the resolver returns the SAME surface but the cursor is strictly outside its
        // rect, treat it as a genuine leave and let the pending hide run.
        if (activeImgRef.current && mediaTarget.surfaceElement === activeImgRef.current.surfaceElement) {
          const rect = mediaTarget.surfaceElement.getBoundingClientRect();
          const strictlyOutside = currentEvent.clientX < rect.left || currentEvent.clientX > rect.right || currentEvent.clientY < rect.top || currentEvent.clientY > rect.bottom;
          if (strictlyOutside) return;
        }
        cancelHide();
        registerMediaTarget(mediaTarget);
        setActiveImg({ ...mediaTarget, overlayId: getOverlayId(mediaTarget.surfaceElement) });
      });
    };
    const handleMouseOut = (event: MouseEvent) => {
      cancelHoverRaf();
      // WORKAROUND: [Document-exit coordinates resurrect cleared pointer] -> a mouseout with
      // no relatedTarget means the pointer left the window entirely. Reading shortcuts rely
      // on lastCursorPositionRef being null at that moment to reject Alt+Shift+Z/F with no
      // live target; writing the stale exit coordinates back (this listener registers after
      // the shortcut listener) would let a command translate the last-hovered image after
      // the user already left the page. Hide scheduling below still runs as usual.
      if (event.relatedTarget) {
        lastCursorPositionRef.current = { x: event.clientX, y: event.clientY };
      }
      const current = activeImgRef.current;
      if (!current) return;
      const target = event.target as HTMLElement;
      const relatedTarget = event.relatedTarget as HTMLElement | null;
      if (relatedTarget && (relatedTarget === current.surfaceElement || current.surfaceElement.contains(relatedTarget) || relatedTarget.closest(TRANSLATE_CONTROL_SELECTOR))) {
        cancelHide();
        return;
      }
      if (target === current.surfaceElement || current.surfaceElement.contains(target) || target.closest(TRANSLATE_CONTROL_SELECTOR)) scheduleHide();
    };

    // WORKAROUND: [Scrolling fires no boundary events] -> mouseover/mouseout only fire when
    // the pointer crosses element edges, so scrolling a tall page under a stationary cursor
    // went unnoticed: the pending hover-hide killed the button mid-scroll and nothing
    // re-showed it until the cursor physically re-entered the image. While scrolling,
    // cancel the pending hide; once scrolling settles, re-resolve the media target at the
    // last cursor position — the button follows the image actually under the cursor, and
    // hides only when that point genuinely has no media (a gap or outside the reader).
    const SCROLL_RESOLVE_DEBOUNCE_MS = 120;
    let scrollResolveTimeoutId: number | null = null;

    const resolveHoverAtCursor = (): void => {
      const cursor = lastCursorPositionRef.current;
      if (!cursor) return;
      const mediaTarget = resolveMediaTargetAtPoint(cursor.x, cursor.y, getActiveCustomSelector());
      if (mediaTarget) {
        cancelHide();
        if (!activeImgRef.current || activeImgRef.current.surfaceElement !== mediaTarget.surfaceElement) {
          registerMediaTarget(mediaTarget);
          setActiveImg({ ...mediaTarget, overlayId: getOverlayId(mediaTarget.surfaceElement) });
        }
      } else if (activeImgRef.current) {
        scheduleHide();
      }
    };

    const handleScroll = (): void => {
      cancelHide();
      if (scrollResolveTimeoutId !== null) window.clearTimeout(scrollResolveTimeoutId);
      scrollResolveTimeoutId = window.setTimeout(() => {
        scrollResolveTimeoutId = null;
        resolveHoverAtCursor();
      }, SCROLL_RESOLVE_DEBOUNCE_MS);
    };

    document.addEventListener('mouseover', handleMouseOver, { passive: true });
    document.addEventListener('mouseout', handleMouseOut, { passive: true });
    // Keep the cursor position continuously fresh — the hide-time position check and the
    // scroll re-resolve both rely on it, and boundary events alone leave it stale while
    // the pointer glides within one element.
    const handleMouseMove = (event: MouseEvent): void => {
      lastCursorPositionRef.current = { x: event.clientX, y: event.clientY };
    };
    document.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('scroll', handleScroll, { passive: true, capture: true });
    // Re-enabling the switch while the pointer already rests over an image must restore the
    // button immediately; no new mouse event fires until the cursor moves.
    resolveHoverAtCursor();
    return () => {
      cancelHide();
      cancelHoverRaf();
      if (scrollResolveTimeoutId !== null) window.clearTimeout(scrollResolveTimeoutId);
      document.removeEventListener('mouseover', handleMouseOver);
      document.removeEventListener('mouseout', handleMouseOut);
      document.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('scroll', handleScroll, { capture: true } as any);
    };
  }, [isEnabled, mode, onPageVisibility.showTranslateButton]);

  /**
   * One control per surface: all images in Persistent mode, the hovered image in Hover mode,
   * plus every pending job so a spinner stays pinned to the image it belongs to while the
   * pointer moves elsewhere. Active wins over a duplicate pending entry because it carries
   * the freshest target.
   */
  const overlayImages = useMemo(() => {
    const byId = new Map<string, OverlayImage>();
    if (mode === 'persistent') {
      for (const image of consistentImages) byId.set(image.overlayId, image);
    }
    for (const image of pendingImages.values()) byId.set(image.overlayId, image);
    if (activeImg) byId.set(activeImg.overlayId, activeImg);
    return [...byId.values()];
  }, [mode, consistentImages, pendingImages, activeImg]);

  if (!isEnabled) return null;

  return (
    <>
      {isSnipping && (
        <ScreenSnipper
          onComplete={handleCropComplete}
          onCancel={() => setIsSnipping(false)}
        />
      )}

      {crops.map((crop) => (
        <CropOverlayBox
          key={crop.id}
          crop={crop}
          onTranslate={handleTranslateCrop}
          onReset={handleResetCrop}
          onGeometryChange={handleGeometryChange}
          onToggleOriginal={handleToggleOriginal}
          onRemove={handleRemoveCrop}
        />
      ))}

      {onPageVisibility.showTranslateButton && overlayImages.map((image) => (
        <TranslateButton
          key={image.overlayId}
          target={image}
          srcUrl={image.srcUrl}
          anchorElement={image.surfaceElement}
          isTranslating={translatingUrls.has(image.srcUrl)}
          opacity={onPageVisibility.translateButtonOpacity}
          onTranslate={(srcUrl) => requestTranslation(srcUrl, image)}
        />
      ))}

      {/* Full-Screen Distraction-Free Chapter Reader Modal */}
      <ChapterReaderModal
        isOpen={isReaderOpen}
        onClose={() => {
          setIsReaderOpen(false);
          isCustomReaderRef.current = false;
          refreshChapterPages();
        }}
        pages={chapterPages}
        title={document.title}
        onExportZip={async () => {
          const translatedPages = chapterPages.filter((p) => p.isTranslated && p.translatedUrl);
          if (translatedPages.length === 0) return;
          const recordsToExport: ChapterImageRecord[] = translatedPages.map((page, idx) => ({
            originalUrl: page.url,
            translatedUrl: page.translatedUrl!,
            ...(page.jobId !== undefined ? { jobId: page.jobId } : {}),
            sourcePage: window.location.href,
            documentPath: null,
            documentY: page.top,
            sequence: idx + 1,
          }));
          return chapterExporter.exportChapter(recordsToExport);
        }}
        onTranslateAll={handleTranslateChapter}
        isTranslatingChapter={isTranslatingChapter}
        storyContext={storyContextFeatureEnabled ? storyContext ?? undefined : undefined}
        onSaveStoryContext={storyContextFeatureEnabled ? handleSaveStoryContext : undefined}
        onCreateProjectFromChapter={storyContextFeatureEnabled ? handleCreateProjectFromChapter : undefined}
      />

      {/* Floating Reader Launch Pill */}
      {onPageVisibility.showReaderPill && !isReaderOpen && !isPillDismissed && (
        <ChapterReaderFloatingPill
          pageCount={chapterPages.length}
          opacity={onPageVisibility.readerPillOpacity}
          onOpen={() => {
            isCustomReaderRef.current = false;
            refreshChapterPages();
            setIsReaderOpen(true);
          }}
          onDismiss={() => setIsPillDismissed(true)}
        />
      )}
    </>
  );
}

try {
  let overlayRoot = document.getElementById('kites-global-overlay');
  if (!overlayRoot) {
    overlayRoot = document.createElement('div');
    overlayRoot.id = 'kites-global-overlay';
    overlayRoot.style.display = 'contents';
    document.body.appendChild(overlayRoot);
  }

  let root = (overlayRoot as any)._reactRoot;
  if (!root) {
    root = createRoot(overlayRoot);
    (overlayRoot as any)._reactRoot = root;
  }
  root.render(<GlobalOverlay />);
  console.log('[Content Script] Initialized Kites image translation overlay.');
} catch (error) {
  console.error('[Content Script] Failed to initialize overlay:', error);
}

// Revoke any created same-origin Blob URLs when the tab/window is unloaded
window.addEventListener('beforeunload', () => {
  for (const objUrl of activeObjectUrls) {
    try {
      URL.revokeObjectURL(objUrl);
    } catch {}
  }
  activeObjectUrls.clear();
});
