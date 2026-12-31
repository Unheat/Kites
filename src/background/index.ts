import { db, cleanupOldJobs, type TranslationJob } from '../db';
import { respectsFinishedJob } from './finishedJobRecovery';
import { buildJobWaitBudget } from './jobWaitBudget';
import type { ProcessJobMessage, PopupState, PreloadActiveEngineMessage, BubbleDetectionMode, HistoryRetentionPeriod } from '../shared/types';
import { DEFAULT_POPUP_STATE } from '../shared/types';
import { BUBBLE_MODE_IDS, DEFAULT_BUBBLE_MODE } from '../shared/bubbleTiers';
import { CLOUDFLARE_QUOTA_DEFAULT_ENDPOINT, STORAGE_KEYS } from '../shared/constants';
import modelsRegistryData from '../shared/models-registry.json';
import { normalizeCustomApiConfig } from '../shared/customApi';
import { blobToDataUrl } from '../shared/utils/blobDataUrl';
import { SUPPORTED_INPAINT_IDS } from '../shared/inpaintTiers';
import { SUPPORTED_COLOR_IDS } from '../shared/colorTiers';
import { resolveOcrTier } from '../offscreen/engines/ocr/ocrRegistry';
import { normalizeRenderFontPresetId } from '../shared/renderFontPresets';
import { normalizeGlossaryEntries } from '../shared/glossary';
import { DEFAULT_SFX_POLICY, isSfxPolicyId, type SfxPolicyId } from '../shared/sfx/sfxPolicy';
import { normalizeDisabledDomains, normalizeSiteRules, isDomainDisabled } from '../shared/siteRules';
import { clampOnPageOpacity } from '../shared/onPageVisibility';
import { DEFAULT_UI_LANGUAGE_SETTING, isUiLanguageSetting, type UiLanguageSetting } from '../shared/i18n/uiLanguages';
import { oAuthManager } from './auth/OAuthManager';
import { registerReadingCommands, TOP_FRAME_ID } from './readingCommands';
import { notifyTranslationStarted } from './translationEvents';
import {
  classifyQueueAdmission,
  resolveQueueCapacity,
  runBatchQueue,
  toTranslationAck,
  type QueueAdmission,
} from './queueAdmission';
import { buildRefererRule } from './dnrRefererRule';
import { resolveStoryContextForJob, resolveStoryContextForStudioOcr } from './storyContextResolver';
import { isStoryContextFeatureEnabled, type StoryContextPayload } from '../shared/storyContext';
import { resolveTranslationEngineKind } from '../shared/translationEngines';
import { handleAddSelectionToStoryContext, handleStoryContextMessage } from './storyContextHandlers';
import { buildBatchPageIndexMap, normalizeChapterPageIndex, registerChapterLikeTabCleanup, resolveChapterScopeKey } from './storyContextScope';

registerReadingCommands();
registerChapterLikeTabCleanup();

// Magic Number: Limit concurrency to avoid network/CPU throttling
// We now dynamically load this from user's PopupState (fallback to 3)
// const MAX_CONCURRENT_TRANSLATIONS = 3; //pass the param from UI here

/**
 * How long a job may stay in an in-flight status ('processing'/'downloading') before the
 * queue assumes its owning offscreen document died and reclaims the concurrency slot.
 *
 * Sized at 2 minutes (twice JOB_STALL_TIMEOUT_MS of 60s) to guard against dead slots
 * when an offscreen task is terminated or crashes.
 */
const STALE_JOB_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * Interval in milliseconds between retries when waiting for the offscreen document
 * to finish booting its bundle and registering message listeners.
 */
const OFFSCREEN_RETRY_INTERVAL_MS = 150;

/**
 * Probe window used to decide whether an offscreen document that just timed out is
 * still alive. A live document answers a lightweight ping immediately; a hung or
 * crashed one does not, which is the signal to tear it down and recreate it.
 */
const OFFSCREEN_HEALTH_CHECK_TIMEOUT_MS = 3 * 1000;

/**
 * Pause between closing an unresponsive offscreen document and recreating it, so
 * Chrome has settled the teardown before the replacement document is created.
 */
const OFFSCREEN_RECREATE_DELAY_MS = 500;

/**
 * Silence tolerated while waiting for a job before the wait is abandoned.
 *
 * A first-run job spends minutes fetching model weights, so "the job is taking a while" and
 * "the job is dead" cannot be told apart by elapsed time alone. The offscreen document already
 * broadcasts download and initialization progress; as long as those keep arriving, the job is
 * alive and its wait is extended. This window bounds how long the extension will believe that.
 */
export const JOB_STALL_TIMEOUT_MS = 60 * 1000;

/**
 * Absolute ceiling for a single job wait, no matter how much progress it reports.
 *
 * Bounded on purpose: a wedged download that keeps emitting progress events still cannot hold a
 * queue slot forever.
 */
export const MAX_JOB_WAIT_MS = 15 * 60 * 1000;

/**
 * Length of one progress check while waiting on a job.
 */
const JOB_PROGRESS_SLICE_MS = 5000;

/**
 * Per-job progress timestamps, so one job's chatter cannot keep another job's wait alive.
 *
 * The global stamp still exists for messages that carry no job id (model downloads, popup state),
 * but a job wait must be governed by evidence about that job.
 */
const jobActivityAt = new Map<number, number>();

/**
 * Records that one job reported progress.
 *
 * @param jobId - Job the progress belongs to.
 * @param at - Timestamp of the report; defaults to now.
 */
export function noteJobActivity(jobId: number, at: number = Date.now()): void {
  jobActivityAt.set(jobId, at);
}

/**
 * Reads when one job last reported progress.
 *
 * Jobs that have not reported yet return 0, which the wait treats as "no signal since the job
 * started". Deliberately not the global stamp: falling back to it lets another job's chatter keep
 * this one alive, which is the mirror of the false stall this whole path exists to prevent.
 *
 * @param jobId - Job being waited on.
 * @returns Timestamp of that job's last progress, or 0 when it has never reported.
 */
export function jobActivityAtFor(jobId: number): number {
  return jobActivityAt.get(jobId) ?? 0;
}

/**
 * Drops a finished job's progress timestamp so the map does not grow with the session.
 *
 * @param jobId - Job that is no longer being waited on.
 */
export function forgetJobActivity(jobId: number): void {
  jobActivityAt.delete(jobId);
}

/**
 * Describes how long a job wait may be extended by reported progress.
 *
 * @property stallTimeoutMs - Silence tolerated before the wait is abandoned.
 * @property maxTotalMs - Absolute ceiling for the whole wait.
 * @property readActivityAt - Returns the timestamp of the last observed progress.
 */
export interface JobProgressBudget {
  stallTimeoutMs: number;
  maxTotalMs: number;
  readActivityAt: () => number;
}

/**
 * Removes translation engines that are no longer supported from stored popup settings
 * and normalizes render font presets and history retention to allowlisted values.
 *
 * @param popupState - The persisted popup state to validate.
 * @returns The normalized popup state and whether it needs to be saved.
 */
export function normalizePopupState(popupState: Partial<PopupState> | undefined): { state: PopupState; changed: boolean } {
  // WORKAROUND: Legacy popupState objects may omit later GPU fields. The popup starts
  // from defaults and can visually show GPU ON, while offscreen reads the sparse object
  // and treats `webgpuMaster === true` as false. Complete and deep-merge state here so
  // every extension context receives identical values. See devlog 015.
  const completedState: PopupState = {
    ...DEFAULT_POPUP_STATE,
    ...(popupState ?? {}),
    webgpuOverrides: {
      ...DEFAULT_POPUP_STATE.webgpuOverrides,
      ...(popupState?.webgpuOverrides ?? {}),
    },
  };
  const customApis = Array.isArray(completedState.customApis)
    ? completedState.customApis.map(normalizeCustomApiConfig).filter((api): api is NonNullable<typeof api> => Boolean(api))
    : [];
  const uniqueCustomApis = customApis.filter((api, index, apis) => apis.findIndex((candidate) => candidate.id === api.id) === index);
  const webLlmIds = new Set(modelsRegistryData
    .filter((model) => model.engine === 'webllm')
    .map((model) => model.id));
  const registryById = new Map(modelsRegistryData.map((model) => [model.id, model]));
  const isSupportedEngine = (engineId: string): boolean => {
    const kind = resolveTranslationEngineKind(engineId, uniqueCustomApis, registryById.get(engineId));
    if (!kind) return false;
    switch (kind) {
      case 'gg-translate':
        return true;
      case 'cloudflare-translate':
        return Boolean(completedState.userAccount?.signedIn);
      case 'webllm':
        return webLlmIds.has(engineId);
      case 'custom-api':
        return true;
      default: {
        const unreachable: never = kind;
        return unreachable;
      }
    }
  };

  const activeEngineId = isSupportedEngine(completedState.activeEngineId)
    ? completedState.activeEngineId
    : DEFAULT_POPUP_STATE.activeEngineId;
  const fallbackSource = Array.isArray(completedState.fallbackChain) ? completedState.fallbackChain : [];
  const fallbackChain = fallbackSource.filter((engineId, index, chain) =>
    engineId !== activeEngineId && isSupportedEngine(engineId) && chain.indexOf(engineId) === index
  );
  const rawInpaintId = (completedState.activeInpaintId === 'lama-base' || completedState.activeInpaintId === 'lama-manga-fast')
    ? 'lama-manga'
    : (completedState.activeInpaintId === 'aot' ? 'aotgan' : completedState.activeInpaintId);
  const activeInpaintId = SUPPORTED_INPAINT_IDS.has(rawInpaintId)
    ? rawInpaintId
    : DEFAULT_POPUP_STATE.activeInpaintId;
  const rawColorId = completedState.activeColorId;
  const activeColorId = rawColorId && SUPPORTED_COLOR_IDS.has(rawColorId)
    ? rawColorId
    : DEFAULT_POPUP_STATE.activeColorId;
  const activeOcrId = resolveOcrTier(completedState.activeOcrId);
  const renderFontPresetId = normalizeRenderFontPresetId(completedState.renderFontPresetId);
  const bubbleMode: BubbleDetectionMode =
    BUBBLE_MODE_IDS.has(completedState.bubbleMode)
      ? completedState.bubbleMode
      : (completedState.bubbleMode as string) === 'neural-mask'
        ? 'neural'
        : DEFAULT_BUBBLE_MODE;
  const sfxPolicy: SfxPolicyId = isSfxPolicyId(completedState.sfxPolicy)
    ? completedState.sfxPolicy
    : DEFAULT_SFX_POLICY;
  const historyRetention: HistoryRetentionPeriod =
    completedState.historyRetention === '1day' ||
    completedState.historyRetention === '1month' ||
    completedState.historyRetention === 'never'
      ? completedState.historyRetention
      : DEFAULT_POPUP_STATE.historyRetention;
  const translateButtonOpacity = clampOnPageOpacity(completedState.translateButtonOpacity);
  const readerPillOpacity = clampOnPageOpacity(completedState.readerPillOpacity);
  const showTranslateButton = completedState.showTranslateButton !== false && translateButtonOpacity > 0;
  const showReaderPill = completedState.showReaderPill !== false && readerPillOpacity > 0;
  const uiLanguage: UiLanguageSetting = isUiLanguageSetting(completedState.uiLanguage)
    ? completedState.uiLanguage
    : DEFAULT_UI_LANGUAGE_SETTING;
  const state: PopupState = {
    ...completedState,
    webgpuSupported: completedState.webgpuSupported === true ? true : null,
    customApis: uniqueCustomApis,
    activeEngineId,
    activeInpaintId,
    activeColorId,
    activeOcrId,
    renderFontPresetId,
    renderFontBold: completedState.renderFontBold === true,
    renderFontItalic: completedState.renderFontItalic === true,
    renderFontStrokeDisabled: completedState.renderFontStrokeDisabled === true,
    renderFontAlignment:
      completedState.renderFontAlignment === 'left' ||
      completedState.renderFontAlignment === 'center' ||
      completedState.renderFontAlignment === 'right'
        ? completedState.renderFontAlignment
        : 'auto',
    renderFontMinSize:
      typeof completedState.renderFontMinSize === 'number' && completedState.renderFontMinSize >= 4 && completedState.renderFontMinSize <= 24
        ? completedState.renderFontMinSize
        : 6,
    bubbleMode,
    sfxPolicy,
    historyRetention,
    showTranslateButton,
    translateButtonOpacity,
    showReaderPill,
    readerPillOpacity,
    uiLanguage,
    customPrompt: typeof completedState.customPrompt === 'string'
      ? completedState.customPrompt.slice(0, 250)
      : '',
    storyContextFeatureEnabled: completedState.storyContextFeatureEnabled === true,
    glossaryEnabled: completedState.glossaryEnabled === true,
    glossaryEntries: normalizeGlossaryEntries(completedState.glossaryEntries),
    disabledDomains: normalizeDisabledDomains(completedState.disabledDomains),
    siteRules: normalizeSiteRules(completedState.siteRules),
    fallbackChain,
  };
  const changed = JSON.stringify(state) !== JSON.stringify(popupState ?? {});

  return { state, changed };
}

/**
 * Safely creates context menu items, avoiding duplicate ID runtime errors.
 *
 * The story-context selection item exists only while the global Story context feature toggle is
 * enabled, so turning the feature off restores the pre-feature context menu.
 *
 * @returns Resolves after the menu rebuild is requested.
 */
async function setupContextMenu(): Promise<void> {
  let storyContextEnabled = false;
  try {
    const data = await chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE);
    storyContextEnabled = isStoryContextFeatureEnabled(
      data?.[STORAGE_KEYS.POPUP_STATE] as Partial<PopupState> | undefined,
    );
  } catch {
    storyContextEnabled = false;
  }
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create(
      {
        id: 'translate-image',
        title: 'Translate Image',
        contexts: ['image'],
      },
      () => {
        if (chrome.runtime.lastError) {
          console.warn('[Background] Context menu setup warning:', chrome.runtime.lastError.message);
        }
      }
    );
    chrome.contextMenus.create(
      {
        id: 'translate-area',
        title: 'Crop & Translate Area',
        contexts: ['page', 'frame', 'selection', 'image', 'video'],
      },
      () => {
        if (chrome.runtime.lastError) {
          console.warn('[Background] Context menu setup warning:', chrome.runtime.lastError.message);
        }
      }
    );
    if (storyContextEnabled) {
      chrome.contextMenus.create(
        {
          id: 'add-to-story-context',
          title: 'Add to Kites Story Context',
          contexts: ['selection'],
        },
        () => {
          if (chrome.runtime.lastError) {
            console.warn('[Background] Context menu setup warning:', chrome.runtime.lastError.message);
          }
        }
      );
    }
  });
}

// Keep the story-context selection menu item in sync with the global feature toggle.
chrome.storage?.onChanged?.addListener?.((changes, areaName) => {
  if (areaName !== 'local') return;
  const change = changes[STORAGE_KEYS.POPUP_STATE];
  if (!change) return;
  const before = isStoryContextFeatureEnabled(change.oldValue as Partial<PopupState> | undefined);
  const after = isStoryContextFeatureEnabled(change.newValue as Partial<PopupState> | undefined);
  if (before !== after) void setupContextMenu();
});

chrome.contextMenus.onClicked.addListener(async (info: chrome.contextMenus.OnClickData, _tab?: chrome.tabs.Tab) => {
  if (info.menuItemId === 'translate-image' && info.srcUrl) {
    const data = await chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE);
    const popupState = data[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
    if (popupState && (popupState.isExtensionEnabled === false || isDomainDisabled(_tab?.url || '', popupState.disabledDomains))) {
      console.log('[Background] Context menu ignored: Kites extension is disabled on this domain.');
      return;
    }
    console.log('[Background] Context menu clicked. Target URL:', info.srcUrl);
    try {
      const chapterScopeKey = resolveChapterScopeKey(_tab?.url, popupState);
      await queueTranslation(info.srcUrl, _tab?.id, false, { chapterScopeKey });
    } catch (error) {
      console.error('[Background] Context menu translation failed:', error);
    }
  } else if (info.menuItemId === 'add-to-story-context') {
    try {
      await handleAddSelectionToStoryContext(info, _tab);
    } catch (error) {
      console.error('[Background] Failed to add selection to story context:', error);
    }
  } else if (info.menuItemId === 'translate-area' && _tab?.id) {
    const data = await chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE);
    const popupState = data[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
    if (popupState && (popupState.isExtensionEnabled === false || isDomainDisabled(_tab?.url || '', popupState.disabledDomains))) {
      console.log('[Background] Context menu ignored: Kites extension is disabled on this domain.');
      return;
    }
    console.log('[Background] Context menu Crop & Translate Area clicked for tab:', _tab.id);
    // Route to the top frame: manifest injects into all frames, but crop UI must open once.
    chrome.tabs.sendMessage(_tab.id, { type: 'START_AREA_SELECTION' }, { frameId: TOP_FRAME_ID }).catch((err) => {
      console.warn('[Background] Failed to send START_AREA_SELECTION to tab:', err);
    });
  }
});

// Keyboard command shortcuts declared in manifest.json are routed exclusively by
// registerReadingCommands() (src/background/readingCommands.ts) so every command is
// delivered once, to the top frame. The legacy inline listener that also fired here
// duplicated delivery into every frame (manifest injects with all_frames: true).

// Forward messages from content script or offscreen to popup
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  // The offscreen pipeline announces its terminal state on the runtime channel. Relay it into
  // the one event the editor and dashboard listen to; announceJobStatus dedupes the duplicate
  // report the background makes when it also writes the terminal row.
  if (message?.type === 'JOB_COMPLETED' || message?.type === 'JOB_ERROR') {
    const finishedJobId = message.payload?.jobId;
    if (typeof finishedJobId === 'number') {
      announceJobStatus(finishedJobId, message.type === 'JOB_COMPLETED' ? 'completed' : 'error');
    }
    return false;
  }

  if (handleStoryContextMessage(message, _sender, sendResponse)) {
    return true;
  }

  // Model download and initialization events are the only liveness signal a first-run job has:
  // they keep its wait alive instead of failing it for taking longer than a normal page.
  if (message?.source === 'offscreen') {
    const reportedJobId = message.payload?.jobId;
    if (Number.isInteger(reportedJobId)) noteJobActivity(reportedJobId);
  }

  if (
    message.type === 'MODEL_INITIALIZATION' &&
    message.target === 'background' &&
    message.source === 'offscreen' &&
    message.event === true &&
    Number.isInteger(message.payload?.jobId) &&
    (message.payload?.phase === 'started' || message.payload?.phase === 'finished')
  ) {
    const jobId = message.payload.jobId as number;
    db.translationJobs.get(jobId).then((job) => {
      if (!job?.tabId || !job.srcUrl) return;

      // Heartbeat: a first-run job can spend minutes downloading model weights before its
      // pipeline finishes. Refresh the staleness timestamp so stale-job reclamation only
      // reclaims jobs that show no observable progress for the whole window.
      db.translationJobs.update(jobId, { timestamp: Date.now() }).catch(() => {});

      const isCapture = job.srcUrl.startsWith('kites-capture:');
      const identity = isCapture
        ? { requestId: job.srcUrl.replace('kites-capture:', '') }
        : { originalUrl: job.srcUrl };
      chrome.tabs.sendMessage(job.tabId, {
        type: 'MODEL_INITIALIZATION',
        target: 'content',
        source: 'background',
        event: true,
        payload: {
          jobId,
          phase: message.payload.phase,
          stage: message.payload.stage,
          modelName: message.payload.modelName,
          ...identity,
        },
      }).catch((error) => {
        console.error(`[Background] Failed to forward model initialization for job ${jobId}:`, error);
      });
    }).catch((error) => {
      console.error(`[Background] Failed to resolve model initialization job ${jobId}:`, error);
    });
    return false;
  }

  if (message.type === 'GET_POPUP_STATE') {
    chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE).then(async (data) => {
      const storedState = data[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
      const { state, changed } = normalizePopupState(storedState);
      if (changed) {
        console.log('[Background] Removed archived translation engines from popup settings.');
        await chrome.storage.local.set({ [STORAGE_KEYS.POPUP_STATE]: state });
      }
      sendResponse(state);
    }).catch((error) => {
      console.error('[Background] Failed to load popup state:', error);
      sendResponse(DEFAULT_POPUP_STATE);
    });
    return true; // Keep channel open
  }

  if (message.type === 'GET_JOB_IMAGE' && Number.isInteger(message.payload?.jobId)) {
    db.images.where('jobId').equals(message.payload.jobId).first().then(async (img) => {
      if (!img) {
        sendResponse({ status: 'error', error: 'Image not found' });
        return;
      }
      // Deliver the baked page the user saw on the site; `translatedImageBlob` is the clean
      // inpainted plate with the source text removed and must not stand in for a translation.
      // Fall back to the plate/raw only for rows that predate baking.
      const blob = img.bakedImageBlob || img.translatedImageBlob || img.rawImageBlob;
      if (!blob) {
        sendResponse({ status: 'error', error: 'No image data available' });
        return;
      }
      // Native FileReader encoding instead of a per-byte string loop: chapter reader
      // startup resolves every history page through this handler in parallel, and the
      // manual loop built megabyte-scale intermediate strings on the worker thread.
      const dataUrl = await blobToDataUrl(blob);
      sendResponse({ status: 'success', dataUrl });
    }).catch((err) => {
      sendResponse({ status: 'error', error: String(err) });
    });
    return true;
  }

  if (message.type === 'ENQUEUE_STUDIO_JOB' && message.target === 'background' && message.request === true) {
    enqueueStudioJob(message.payload?.jobId)
      .then(() => sendResponse({ status: 'queued' }))
      .catch((error) => sendResponse({ status: 'error', error: error instanceof Error ? error.message : String(error) }));
    return true;
  }

  if (message.type === 'TRANSLATE_IMAGE') {
    const srcUrl = message.payload?.srcUrl || message.url || message.srcUrl;
    if (srcUrl) {
      chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE).then((data) => {
        const popupState = data[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
        const tabUrl = _sender.tab?.url;
        if (popupState && (popupState.isExtensionEnabled === false || isDomainDisabled(tabUrl || '', popupState.disabledDomains))) {
          console.warn('[Background] Rejected TRANSLATE_IMAGE: Kites extension or domain is disabled.');
          sendResponse({ status: 'error', error: 'Extension is disabled on this domain' });
          return;
        }
        console.log('[Background] Received TRANSLATE_IMAGE from content script. URL:', srcUrl);
        const chapterScopeKey = resolveChapterScopeKey(tabUrl, popupState);
        const chapterPageIndex = normalizeChapterPageIndex(message.pageIndex ?? message.payload?.pageIndex);
        queueTranslation(srcUrl, _sender.tab?.id, false, { chapterScopeKey, chapterPageIndex })
          .then((admission) => sendResponse(toTranslationAck(admission)))
          .catch((err) => sendResponse({ status: 'error', error: err instanceof Error ? err.message : String(err) }));
      }).catch((err) => {
        sendResponse({ status: 'error', error: err instanceof Error ? err.message : String(err) });
      });
      return true; // Keep message channel open for async response
    }
  }

  if (message.type === 'BATCH_QUEUE_TRANSLATIONS') {
    const urls: string[] = message.payload?.urls || message.urls || [];
    const targetTabId: number | undefined = message.tabId || _sender.tab?.id;
    if (urls.length > 0) {
      chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE).then(async (data) => {
        const popupState = data[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
        let tabUrl = _sender.tab?.url;
        if (!tabUrl && targetTabId) {
          try {
            const tab = await chrome.tabs.get(targetTabId);
            tabUrl = tab?.url;
          } catch {}
        }
        if (popupState && (popupState.isExtensionEnabled === false || isDomainDisabled(tabUrl || '', popupState.disabledDomains))) {
          sendResponse({ status: 'error', error: 'Extension is disabled on this domain' });
          return;
        }

        console.log(`[Background] Received BATCH_QUEUE_TRANSLATIONS for ${urls.length} images.`);
        const chapterScopeKey = resolveChapterScopeKey(tabUrl, popupState);
        const pageIndexByUrl = buildBatchPageIndexMap(message.payload?.pages, urls);
        const outcome = await runBatchQueue(
          urls,
          (url) => queueTranslation(url, targetTabId, true, {
            chapterScopeKey,
            chapterPageIndex: pageIndexByUrl.get(url),
          })
        );
        sendResponse({
          status: 'success',
          queuedCount: outcome.queuedUrls.length,
          total: urls.length,
          queuedUrls: outcome.queuedUrls,
          rejected: outcome.rejected,
        });
      }).catch((err) => {
        sendResponse({ status: 'error', error: err instanceof Error ? err.message : String(err) });
      });
      return true; // Keep message channel open for async response
    } else {
      sendResponse({ status: 'error', error: 'No URLs provided' });
      return false;
    }
  }

  if (message.type === 'GET_QUEUE_STATUS') {
    (async () => {
      try {
        const jobs = await db.translationJobs.toArray();
        sendResponse({ status: 'success', jobs });
      } catch (err) {
        sendResponse({ status: 'error', error: String(err) });
      }
    })();
    return true;
  }

  if (message.type === 'CAPTURE_VISIBLE_TAB') {
    const windowId = _sender.tab?.windowId ?? chrome.windows.WINDOW_ID_CURRENT;
    chrome.tabs.captureVisibleTab(windowId, { format: 'png' }, (dataUrl) => {
      if (chrome.runtime.lastError || !dataUrl) {
        sendResponse({
          status: 'error',
          error: chrome.runtime.lastError?.message || 'Failed to capture visible tab'
        });
      } else {
        sendResponse({
          status: 'success',
          dataUrl
        });
      }
    });
    return true;
  }

  if (message.type === 'TRANSLATE_CAPTURED_IMAGE') {
    const { requestId, dataUrl } = message.payload || {};
    if (!requestId || !dataUrl) {
      sendResponse({ status: 'error', error: 'Missing requestId or dataUrl' });
      return false;
    }
    chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE).then(async (data) => {
      const popupState = data[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
      const tabUrl = _sender.tab?.url;
      if (popupState && (popupState.isExtensionEnabled === false || isDomainDisabled(tabUrl || '', popupState.disabledDomains))) {
        console.warn('[Background] Rejected TRANSLATE_CAPTURED_IMAGE: Kites extension or domain is disabled.');
        sendResponse({ status: 'error', error: 'Extension is disabled on this domain' });
        return;
      }
      console.log('[Background] Received TRANSLATE_CAPTURED_IMAGE from content script. Request ID:', requestId);
      queueCapturedTranslation(requestId, dataUrl, _sender.tab?.id)
        .then((admission) => sendResponse(toTranslationAck(admission)))
        .catch((err) => sendResponse({ status: 'error', error: err instanceof Error ? err.message : String(err) }));
    }).catch((err) => {
      sendResponse({ status: 'error', error: err instanceof Error ? err.message : String(err) });
    });
    return true;
  }

  if (message.type === 'OPEN_DASHBOARD') {
    const targetJobId = message.payload?.jobId;
    const url = targetJobId ? chrome.runtime.getURL(`index.html?jobId=${targetJobId}`) : chrome.runtime.getURL('index.html');
    chrome.tabs.create({ url });
    sendResponse({ status: 'success' });
    return true;
  }
  
  // Pluggable OAuth Dispatcher (Google, Apple, etc.)
  if (message.type === 'SIGN_IN_GOOGLE') {
    (async () => {
      try {
        const provider = message.provider || 'google';
        const strategy = oAuthManager.get(provider);
        const userAccount = await strategy.signIn();

        const currentData = await chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE);
        const updatedState = {
          ...(currentData[STORAGE_KEYS.POPUP_STATE] || DEFAULT_POPUP_STATE),
          userAccount,
        };
        await chrome.storage.local.set({ [STORAGE_KEYS.POPUP_STATE]: updatedState });

        sendResponse({ success: true, userAccount });
      } catch (err: any) {
        console.error(`[Background] OAuth sign-in failed:`, err);
        sendResponse({ success: false, error: err?.message || 'Sign in failed' });
      }
    })();
    return true;
  }

  if (message.type === 'SIGN_OUT_GOOGLE') {
    (async () => {
      try {
        const currentData = await chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE);
        const storedState = currentData[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
        const provider = message.provider || storedState?.userAccount?.provider || 'google';
        
        try {
          const strategy = oAuthManager.get(provider);
          await strategy.signOut();
        } catch {
          // Continue clearing state even if strategy fails
        }

        const activeEngineId = storedState?.activeEngineId === 'cloudflare-translate'
          ? DEFAULT_POPUP_STATE.activeEngineId
          : (storedState?.activeEngineId ?? DEFAULT_POPUP_STATE.activeEngineId);
        const fallbackChain = (storedState?.fallbackChain ?? []).filter(
          (engineId) => engineId !== 'cloudflare-translate'
        );

        const updatedState = {
          ...(currentData[STORAGE_KEYS.POPUP_STATE] || DEFAULT_POPUP_STATE),
          activeEngineId,
          fallbackChain,
          userAccount: undefined,
        };
        await chrome.storage.local.set({ [STORAGE_KEYS.POPUP_STATE]: updatedState });

        sendResponse({ success: true });
      } catch (err: any) {
        console.error('[Background] OAuth sign-out failed:', err);
        sendResponse({ success: false, error: err?.message || 'Sign out failed' });
      }
    })();
    return true;
  }

  if (message.type === 'GET_AUTH_TOKEN') {
    (async () => {
      try {
        const strategy = oAuthManager.get('google');
        const token = await strategy.getValidToken();
        let expiresAt: number | undefined;
        if (token) {
          const stored = await chrome.storage.local.get(STORAGE_KEYS.AUTH_EXPIRES_AT);
          const rawExpiresAt = stored?.[STORAGE_KEYS.AUTH_EXPIRES_AT];
          if (typeof rawExpiresAt === 'number' && Number.isFinite(rawExpiresAt)) {
            expiresAt = rawExpiresAt;
          }
        }
        sendResponse({
          success: Boolean(token),
          token: token || '',
          ...(expiresAt !== undefined ? { expiresAt } : {}),
        });
      } catch (err: any) {
        sendResponse({ success: false, token: '', error: err?.message });
      }
    })();
    return true;
  }

  if (message.type === 'SYNC_CLOUD_QUOTA') {
    (async () => {
      try {
        const remaining = typeof message.remaining === 'number' && Number.isFinite(message.remaining)
          ? message.remaining
          : NaN;
        const resetsAt = typeof message.resetsAt === 'number' && Number.isFinite(message.resetsAt)
          ? message.resetsAt
          : undefined;
        if (Number.isNaN(remaining)) {
          return sendResponse({ success: false, error: 'Invalid quota remaining' });
        }
        const currentData = await chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE);
        const current = currentData?.[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
        if (!current?.userAccount) {
          return sendResponse({ success: false });
        }
        const updatedAccount = {
          ...current.userAccount,
          quotaRemaining: remaining,
          quotaResetsAt: resetsAt,
        };
        await chrome.storage.local.set({
          [STORAGE_KEYS.POPUP_STATE]: { ...current, userAccount: updatedAccount },
        });
        return sendResponse({ success: true });
      } catch (err: any) {
        return sendResponse({ success: false, error: err?.message });
      }
    })();
    return true;
  }

  if (message.type === 'REFRESH_CLOUD_QUOTA') {
    (async () => {
      try {
        const strategy = oAuthManager.get('google');
        const token = await strategy.getValidToken();

        if (!token) {
          return sendResponse({ success: false, error: 'No auth token available' });
        }

        const res = await fetch(CLOUDFLARE_QUOTA_DEFAULT_ENDPOINT, {
          headers: { Authorization: `Bearer ${token}` }
        });

        if (res.ok) {
          const quota = await res.json() as any;
          const currentData = await chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE);
          const current = currentData?.[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
          if (current?.userAccount) {
            const updatedAccount = {
              ...current.userAccount,
              quotaRemaining: quota.remaining,
              quotaResetsAt: quota.resetsAt
            };
            await chrome.storage.local.set({
              [STORAGE_KEYS.POPUP_STATE]: { ...current, userAccount: updatedAccount }
            });
            sendResponse({ success: true, quota });
            return;
          }
        }
        sendResponse({ success: false });
      } catch (err: any) {
        sendResponse({ success: false, error: err?.message });
      }
    })();
    return true;
  }

  // WORKAROUND: runtime.sendMessage broadcasts to extension contexts. Without explicit
  // ownership, background and offscreen both handled the popup request and competed to
  // answer, producing closed message ports and silent model downloads. Do not remove
  // these route guards or forward the original unaddressed message. See devlog 015.
  if (message.target === 'background' && message.request === true && (message.type === 'PROCESS_JOB' || message.type === 'START_MODEL_DOWNLOAD' || message.type === 'DELETE_MODEL' || message.type === 'CHECK_MODEL_STATUS' || message.type === 'GET_MODEL_STATUSES' || message.type === 'CHECK_WEBGPU_SUPPORT' || message.type === 'PRELOAD_ACTIVE_ENGINE' || message.type === 'GET_ACTIVE_DOWNLOADS' || message.type === 'VALIDATE_CUSTOM_API' || message.type === 'STUDIO_INPAINT' || message.type === 'STUDIO_OCR' || message.type === 'STUDIO_COLORIZE')) {
    console.log(`[Background] Received ${message.type}. Forwarding to Offscreen...`);
    enrichStudioOcrMessage(message)
      .then((forwarded) => sendMessageToOffscreen(forwarded))
      .then((res) => sendResponse(res))
      .catch((err) => {
        console.error(`[Background] Failed to send ${message.type} to offscreen:`, err);
        sendResponse({ status: 'error', error: err instanceof Error ? err.message : String(err) });
      });
    return true; // Keep message channel open for async response
  }
});

/**
 * Enriches a Studio OCR request with project story context before forwarding to offscreen.
 *
 * The offscreen document has no popup-state access for story context and must receive an explicit
 * payload; resolution failures degrade to forwarding the original message unchanged.
 *
 * @param message - Incoming Studio OCR message.
 * @returns The original message, or a copy whose payload carries resolved story context.
 */
async function enrichStudioOcrMessage<T extends { type?: string; payload?: any }>(message: T): Promise<T> {
  if (message.type !== 'STUDIO_OCR' || !message.payload) return message;
  try {
    const stateData = await chrome.storage.local
      .get(STORAGE_KEYS.POPUP_STATE)
      .catch(() => ({} as Record<string, unknown>));
    const popupState = stateData[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
    const storyContext = await resolveStoryContextForStudioOcr(message.payload, popupState);
    if (!storyContext) return message;
    return { ...message, payload: { ...message.payload, storyContext } };
  } catch (error) {
    console.warn('[Background] Failed to resolve Studio story context:', error);
    return message;
  }
}

/** Options for orphaned job recovery at startup. */
export interface OrphanedJobResetOptions {
  /**
   * Also fail `queued` rows. Only a genuine browser restart or extension reload/update orphans
   * queued work; a plain service-worker wake must keep them because the dashboard inserts a
   * queued Studio upload row before sending the message that wakes an idle worker.
   */
  includeQueued?: boolean;
}

/**
 * Fails any jobs left in-flight ('processing'/'downloading') from a previous
 * browser session, extension reload, or service worker restart.
 *
 * When the service worker boots fresh, no previous in-memory offscreen processing
 * promise exists, so any job marked in-flight is guaranteed orphaned. With
 * `includeQueued`, genuine restart/reload recovery also fails `queued` rows so
 * they cannot block capacity or make same-URL requests permanent duplicates.
 *
 * @param options - Recovery scope; `includeQueued` covers browser restart and extension reload.
 * @returns Resolves once orphaned rows are marked errored and their tabs announced.
 */
export async function resetOrphanedInFlightJobs(options: OrphanedJobResetOptions = {}): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const orphanedStatuses: Array<'queued' | 'processing' | 'downloading'> = options.includeQueued
    ? ['queued', 'processing', 'downloading']
    : ['processing', 'downloading'];
  try {
    const orphaned = await db.translationJobs
      .where('status')
      .anyOf(orphanedStatuses)
      .toArray();
    for (const job of orphaned) {
      console.warn(
        `[Background] Failing orphaned ${job.status} job ${job.id} from previous session.`
      );
      await db.translationJobs.update(job.id!, { status: 'error' });
      notifyTabJobFailed(job, 'Translation was interrupted because the extension restarted.');
      announceJobStatus(job.id!, 'error');
    }
  } catch (err) {
    console.error('[Background] Failed to reset orphaned jobs:', err);
  }
}

// Clean up orphaned in-flight jobs immediately when the service worker starts. Queued rows are
// only failed by the onStartup/onInstalled handlers below: a queued Studio upload row is created
// by the dashboard before the message that wakes an idle worker, so resetting queued rows on
// every worker wake would fail fresh uploads.
resetOrphanedInFlightJobs().catch(() => {});

// Trigger preload and auto-download on extension boot
chrome.runtime.onStartup.addListener(async () => {
  console.log('[Background] Extension startup. Preloading active engine & default OCR...');
  await resetOrphanedInFlightJobs({ includeQueued: true });
  await cleanupOldJobs();
  try {
      await Promise.all([
        sendMessageToOffscreen({ type: 'START_MODEL_DOWNLOAD', payload: { modelId: 'v6-small', category: 'ocr' } }),
        sendMessageToOffscreen({ type: 'START_MODEL_DOWNLOAD', payload: { modelId: 'bubble-yolo', category: 'bubble' } }),
      ]);
      await sendMessageToOffscreen({ type: 'PRELOAD_ACTIVE_ENGINE' } as PreloadActiveEngineMessage);
  } catch (error) {
    console.warn('[Background] Startup preload/download warning:', error);
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  console.log('[Background] Extension installed/updated. Preloading active engine & default OCR...');
  void setupContextMenu();
  await resetOrphanedInFlightJobs({ includeQueued: true });
  await cleanupOldJobs();
  try {
      await Promise.all([
        sendMessageToOffscreen({ type: 'START_MODEL_DOWNLOAD', payload: { modelId: 'v6-small', category: 'ocr' } }),
        sendMessageToOffscreen({ type: 'START_MODEL_DOWNLOAD', payload: { modelId: 'bubble-yolo', category: 'bubble' } }),
      ]);
      await sendMessageToOffscreen({ type: 'PRELOAD_ACTIVE_ENGINE' } as PreloadActiveEngineMessage);
  } catch (error) {
    console.warn('[Background] Install preload/download warning:', error);
  }
});

// Atomic locks
let creatingOffscreenPromise: Promise<void> | null = null;
let isProcessingQueue = false;

/**
 * Ensures the offscreen document is booted up and ready to receive messages.
 * 
 * @param {string} path - The relative path to the offscreen HTML file (e.g., 'src/offscreen/offscreen.html').
 * @returns {Promise<void>} Resolves when the offscreen document is successfully created or if it already exists.
 */
async function setupOffscreenDocument(path: string) {
  if (await chrome.offscreen.hasDocument()) {
    return;
  }
  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }
  
  creatingOffscreenPromise = chrome.offscreen.createDocument({
    url: path,
    reasons: [chrome.offscreen.Reason.WORKERS],
    justification: 'Heavy ONNX image processing (OCR/Translation) and database writes'
  });

  try {
    await creatingOffscreenPromise;
    console.log('[Background] Offscreen document created successfully.');
  } finally {
    creatingOffscreenPromise = null;
  }
}

/**
 * Races a pending operation against a real timer that always settles.
 *
 * WORKAROUND: [chrome.runtime sendMessage await can hang forever] -> The sendResponse
 * callback of chrome.runtime.sendMessage only fires when the receiving context answers
 * (or when the receiving end is demonstrably gone). An offscreen document that wedged
 * mid-job never answers and never rejects, so an elapsed-time check *between* attempts
 * cannot fire either -- the await inside the attempt blocks indefinitely. Racing the
 * message against a setTimeout guarantees the timeout is honored.
 *
 * @param promise - Pending operation to bound.
 * @param timeoutMs - Maximum wait in milliseconds.
 * @param label - Label used in the timeout error message.
 * @returns The settled value of the wrapped promise.
 * @throws Error when the timer fires before the promise settles.
 */
function withHardTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    }),
  ]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

/**
 * Probes whether the offscreen document still responds to messages.
 *
 * @returns Whether a lightweight ping was answered within OFFSCREEN_HEALTH_CHECK_TIMEOUT_MS.
 */
async function isOffscreenResponsive(): Promise<boolean> {
  try {
    await withHardTimeout(
      new Promise<any>((resolve, reject) => {
        chrome.runtime.sendMessage(
          { type: 'OFFSCREEN_PING', target: 'offscreen', source: 'background', request: true },
          (res) => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
            } else {
              resolve(res);
            }
          }
        );
      }),
      OFFSCREEN_HEALTH_CHECK_TIMEOUT_MS,
      'Offscreen health check'
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Tears down and recreates the offscreen document after a detected hang.
 *
 * Chrome keeps reporting chrome.offscreen.hasDocument() === true for a renderer that
 * already died or wedged ("zombie offscreen", devlog 017), so a plain setup call would
 * never repair it. Closing the document first forces the next setup call to create a
 * fresh one.
 *
 * @returns A promise that resolves once a fresh offscreen document is ready.
 */
export async function recreateOffscreenDocument(): Promise<void> {
  try {
    if (await chrome.offscreen.hasDocument()) {
      console.warn('[Background] Offscreen document is unresponsive; closing it for a clean restart.');
      await chrome.offscreen.closeDocument();
    }
  } catch (err) {
    console.warn('[Background] Failed to close the unresponsive offscreen document:', err);
  }
  await new Promise((resolve) => setTimeout(resolve, OFFSCREEN_RECREATE_DELAY_MS));
  await setupOffscreenDocument('src/offscreen/offscreen.html');
  console.log('[Background] Offscreen document recreated after unresponsive state.');
}

/** Outcome of one `chrome.runtime.sendMessage` call, safe to await more than once. */
type SendOutcome = { status: 'ok'; value: any } | { status: 'error'; error: Error };

/**
 * Sends one message to the offscreen document, resolving to its outcome.
 *
 * Never rejects: the caller decides whether an error is retryable, and awaiting the same promise
 * from several wait slices must not produce unhandled rejections.
 *
 * @param message - The message object to send to the offscreen document.
 * @returns The response, or the error that prevented one.
 */
function sendOffscreenOnce(message: any): Promise<SendOutcome> {
  return new Promise<SendOutcome>((resolve) => {
    chrome.runtime.sendMessage({ ...message, target: 'offscreen', source: 'background', request: true }, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ status: 'error', error: new Error(chrome.runtime.lastError.message) });
      } else if (res === undefined) {
        resolve({ status: 'error', error: new Error(`Offscreen returned no response for ${message.type}`) });
      } else {
        resolve({ status: 'ok', value: res });
      }
    });
  });
}

/**
 * Waits for an offscreen job response for as long as the job keeps reporting progress.
 *
 * Elapsed time alone cannot separate "a first-run job is fetching model weights" from "the job is
 * dead", so the wait is extended while progress events keep arriving, abandoned after
 * `stallTimeoutMs` of silence, and capped at `maxTotalMs` regardless.
 *
 * @param message - The job message to send to the offscreen document.
 * @param budget - Progress and ceiling rules for this wait.
 * @returns The offscreen response.
 * @throws Error when the job stalls, exceeds the ceiling, or fails.
 */
async function awaitJobResponse(message: any, budget: JobProgressBudget): Promise<any> {
  const startedAt = Date.now();
  let pending = sendOffscreenOnce(message);

  for (;;) {
    const outcome = await Promise.race<SendOutcome | null>([
      pending,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), JOB_PROGRESS_SLICE_MS)),
    ]);

    if (outcome) {
      if (outcome.status === 'ok') return outcome.value;
      // The document may still be evaluating its bundle; give it the boot window like the
      // non-progress path does rather than failing the job on a cold start.
      if (outcome.error.message.includes('Receiving end does not exist')) {
        await new Promise((resolve) => setTimeout(resolve, OFFSCREEN_RETRY_INTERVAL_MS));
        pending = sendOffscreenOnce(message);
        continue;
      }
      throw outcome.error;
    }

    // A wait cannot be stalled by time that passed before it started. The activity stamp is shared,
    // so a job enqueued after a quiet period used to measure that silence as its own and abort on
    // the first slice: the browser log showed "no progress for 67s/231s" for jobs seconds old.
    const idleMs = Date.now() - Math.max(budget.readActivityAt(), startedAt);
    if (idleMs > budget.stallTimeoutMs) {
      throw new Error(
        `${message.type} made no progress for ${Math.round(idleMs / 1000)}s (stall limit ${Math.round(budget.stallTimeoutMs / 1000)}s)`
      );
    }
    if (Date.now() - startedAt > budget.maxTotalMs) {
      throw new Error(
        `${message.type} exceeded the ${Math.round(budget.maxTotalMs / 60000)} minute wait ceiling despite reporting progress`
      );
    }
  }
}

/**
 * Sends a message to the offscreen document, ensuring the document exists and retrying
 * if the offscreen document is still booting and evaluating its module bundle.
 *
 * Each attempt is bounded by a hard timer so a hung offscreen response cannot block
 * forever. When the overall budget expires, the document is probed: a genuinely dead
 * document is torn down and recreated so later jobs get a clean context instead of
 * failing against the same zombie forever.
 *
 * @param message - The message object to send to the offscreen document.
 * @param timeoutMs - Maximum milliseconds to wait for the message to be received. Not used when
 *   `progressBudget` is supplied: that wait is bounded by the budget instead.
 * @param progressBudget - When given, the wait follows reported job progress instead of elapsed
 *   time, so a first-run model download is not mistaken for a hung document.
 * @returns A promise resolving to the response from the offscreen document.
 */
export async function sendMessageToOffscreen(
  message: any,
  timeoutMs: number = 30000,
  progressBudget?: JobProgressBudget
): Promise<any> {
  await setupOffscreenDocument('src/offscreen/offscreen.html');

  if (progressBudget) {
    return awaitJobResponse(message, progressBudget);
  }

  const startTime = performance.now();

  while (performance.now() - startTime < timeoutMs) {
    const remainingMs = timeoutMs - (performance.now() - startTime);
    try {
      const response = await withHardTimeout(new Promise<any>((resolve, reject) => {
        chrome.runtime.sendMessage({ ...message, target: 'offscreen', source: 'background', request: true }, (res) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (res === undefined) {
            reject(new Error(`Offscreen returned no response for ${message.type}`));
          } else {
            resolve(res);
          }
        });
      }), remainingMs, `Message ${message.type} to offscreen`);
      return response;
    } catch (err: any) {
      // If the receiving end does not exist yet, the offscreen document is still evaluating scripts
      if (err?.message?.includes('Receiving end does not exist')) {
        await new Promise((resolve) => setTimeout(resolve, OFFSCREEN_RETRY_INTERVAL_MS));
        continue;
      }
      if (err?.message?.includes('timed out')) {
        // The document never answered within the budget: it either hung mid-job or died
        // while chrome.offscreen still reports it as alive. Probe it; only tear it down
        // when it is truly unresponsive, so a legitimately busy document is left alone
        // to finish its current work.
        if (!(await isOffscreenResponsive())) {
          await recreateOffscreenDocument();
        }
        throw err;
      }
      throw err;
    }
  }

  throw new Error(`Message ${message.type} to offscreen timed out after ${timeoutMs}ms`);
}

/**
 * Inserts the image URL into the Dexie queue as "queued" and triggers the queue loop.
 * 
 * @param {string} srcUrl - The URL of the image to queue.
 * @param {number} [tabId] - The ID of the tab that requested the translation (for returning result).
 * @param {boolean} [isBatch=false] - Whether this is a batch queue from the chapter scanner.
 * @returns {Promise<QueueAdmission>} Whether the request was queued, already in flight, or rejected.
 */
export async function queueTranslation(
  srcUrl: string,
  tabId?: number,
  isBatch = false,
  chapterContext?: { chapterScopeKey?: string; chapterPageIndex?: number },
): Promise<QueueAdmission> {
  // Guard against duplicate queueing if a job for this URL is currently in flight.
  // Only actively-running jobs may be treated as stale, and only after the same
  // no-progress window reclaimStaleJobs uses: a 'queued' job can legitimately wait
  // minutes behind an active job (e.g. a first-run model download), so bypassing it
  // re-queued duplicates that each ran the full pipeline. Orphaned queued jobs from a
  // previous browser/extension session are failed by resetOrphanedInFlightJobs() at
  // startup; any queued row still left without an active owner is drained by the
  // processQueue() kicks on the duplicate and rejection paths below.
  const inFlightJob = srcUrl
    ? await db.translationJobs
        .where('srcUrl')
        .equals(srcUrl)
        .and((job) => ['queued', 'downloading', 'processing'].includes(job.status as string))
        .first()
    : null;
  // A dispatched job is only abandoned when both its row timestamp and its in-memory
  // progress heartbeat are past the no-progress window (same liveness rule as reclaimStaleJobs).
  const lastSeenAt = inFlightJob
    ? Math.max(inFlightJob.timestamp, jobActivityAtFor(inFlightJob.id!))
    : 0;
  const isStale = Boolean(inFlightJob)
    && inFlightJob!.status !== 'queued'
    && (Date.now() - lastSeenAt > STALE_JOB_TIMEOUT_MS);

  // Queue capacity guard: interactive requests use the configured concurrency, the batch
  // panel gets its own larger cap. Both rules live in queueAdmission so callers can be told
  // what actually happened instead of assuming every request joined the queue.
  const stateData = await chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE);
  const popupState = stateData[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
  const storyContextEnabled = isStoryContextFeatureEnabled(popupState);
  const maxQueueCapacity = resolveQueueCapacity(popupState?.concurrency, isBatch);
  const queuedCount = await db.translationJobs.where('status').equals('queued').count();
  const admission = classifyQueueAdmission({
    inFlight: Boolean(inFlightJob),
    inFlightIsStale: isStale,
    queuedCount,
    capacity: maxQueueCapacity,
  });

  if (admission.status === 'duplicate') {
    console.log('[Background] URL already in active processing. Skipping duplicate:', srcUrl);
    // A queued duplicate whose owner is gone (e.g. a wake raced startup recovery) must still get
    // a queue kick, or the request hangs forever with no job that can finish it.
    processQueue();
    return admission;
  }
  if (admission.status === 'rejected') {
    console.warn(`[Background] Translation queue is at maximum capacity (${queuedCount}/${maxQueueCapacity}). Rejecting request:`, srcUrl);
    if (tabId) {
      chrome.tabs.sendMessage(tabId, {
        type: 'TRANSLATION_ERROR',
        payload: { originalUrl: srcUrl, error: admission.reason }
      }).catch(() => {});
    }
    // Queued rows counted against capacity may belong to a dead owner; drain them instead of
    // letting them block every new request forever.
    processQueue();
    return admission;
  }

  console.log('[Background] Queuing image URL:', srcUrl);
  await db.translationJobs.add({
    timestamp: Date.now(),
    status: 'queued',
    srcUrl: srcUrl,
    tabId: tabId,
    ...(storyContextEnabled && chapterContext?.chapterScopeKey ? { chapterScopeKey: chapterContext.chapterScopeKey } : {}),
    ...(storyContextEnabled && chapterContext?.chapterPageIndex !== undefined ? { chapterPageIndex: chapterContext.chapterPageIndex } : {}),
  });
  if (typeof tabId === 'number' && !isBatch) {
    notifyTranslationStarted(tabId, srcUrl);
  }
  
  // Kick off the queue processor
  processQueue();
  return admission;
}

/**
 * Queues a captured image (crop or screenshot) by saving its Blob to IndexedDB
 * and scheduling it in the background queue.
 * 
 * @param {string} requestId - Unique identifier for the capture session.
 * @param {string} dataUrl - Base64 data URL of the cropped screen area.
 * @param {number} [tabId] - ID of the tab that requested translation.
 * @returns {Promise<QueueAdmission>} Whether the capture was queued or rejected for capacity.
 */
async function queueCapturedTranslation(requestId: string, dataUrl: string, tabId?: number): Promise<QueueAdmission> {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  const srcUrl = `kites-capture:${requestId}`;

  const stateData = await chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE);
  const popupState = stateData[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
  const maxQueueCapacity = resolveQueueCapacity(popupState?.concurrency, false);
  const queuedCount = await db.translationJobs.where('status').equals('queued').count();
  const admission = classifyQueueAdmission({
    inFlight: false,
    inFlightIsStale: false,
    queuedCount,
    capacity: maxQueueCapacity,
  });
  if (admission.status === 'rejected') {
    console.warn(`[Background] Translation queue is at maximum capacity (${queuedCount}/${maxQueueCapacity}). Rejecting capture request:`, srcUrl);
    if (tabId) {
      chrome.tabs.sendMessage(tabId, {
        type: 'CAPTURE_TRANSLATION_ERROR',
        payload: { requestId, error: admission.reason }
      }).catch(() => {});
    }
    return admission;
  }

  console.log('[Background] Queuing captured screen area:', srcUrl);
  const jobId = (await db.translationJobs.add({
    timestamp: Date.now(),
    status: 'queued',
    srcUrl,
    tabId,
  })) as number;

  await db.images.add({
    jobId,
    rawImageBlob: blob,
  });

  processQueue();
  return admission;
}

/**
 * Checks the queue in Dexie and pulls the next image if under the concurrency limit.
 * 
 * @returns {Promise<void>}
 */
/**
 * Reports an involuntary job failure to the tab that requested it so its content script
 * can reset any pending translation UI (spinner, pinned overlay). Used when a job is
 * failed without a pipeline response: stale-slot reclamation and orphaned in-flight
 * resets. Delivery failures are swallowed because the tab may be gone or navigated away
 * by the time the job is reclaimed.
 *
 * @param job - The failed job carrying the requesting tab and the original image URL.
 * @param error - Human-readable failure reason surfaced to the user.
 * @returns Nothing.
 */
function notifyTabJobFailed(job: TranslationJob, error: string): void {
  if (!job.tabId || !job.srcUrl) return;
  if (job.srcUrl.startsWith('kites-capture:')) {
    const requestId = job.srcUrl.replace('kites-capture:', '');
    chrome.tabs.sendMessage(job.tabId, {
      type: 'CAPTURE_TRANSLATION_ERROR',
      payload: { requestId, error },
    }).catch(() => {});
    return;
  }
  chrome.tabs.sendMessage(job.tabId, {
    type: 'TRANSLATION_ERROR',
    payload: { originalUrl: job.srcUrl, error },
  }).catch(() => {});
}

/**
 * Announces a job's terminal status to every extension page.
 *
 * `chrome.tabs.sendMessage` only reaches content scripts in one tab, so it cannot keep an open
 * Studio tab (an extension page) in sync with a job that finished elsewhere. Studio listens on
 * the runtime channel to drop the cached thumbnail and repaint the rail's status icon; the
 * offscreen pipeline announces its completions on the same channel as `JOB_COMPLETED`/
 * `JOB_ERROR`, while the background owns the writes it makes itself (restart reset, stale-slot
 * reclamation, and a failed pipeline response).
 *
 * @param jobId - Translation job whose status changed.
 * @param status - New terminal status.
 * @returns Nothing.
 */
/** Terminal statuses already announced, so one job transition emits one event. */
const announcedJobStatuses = new Map<number, 'completed' | 'error'>();

/** Upper bound for the dedupe map; terminal statuses are never revisited. */
const MAX_ANNOUNCED_JOB_STATUSES = 64;

/**
 * Liveness signal while a job is fetching its source image, before the offscreen heartbeat exists.
 *
 * Sized like the offscreen `JOB_PROGRESS` interval (20s): comfortably inside the 2-minute reclaim
 * window, and it stops as soon as the offscreen document takes ownership of the job.
 */
const JOB_FETCH_HEARTBEAT_MS = 20_000;

/**
 * Announces a job's terminal status once, on the runtime channel every extension page receives.
 *
 * The offscreen pipeline already emits `JOB_COMPLETED`/`JOB_ERROR`, and the background relays
 * those into this event; its own terminal writes call it directly. Offscreen and background can
 * report the same transition back-to-back, so the map keeps the editor's refresh to one per job.
 *
 * @param jobId - Translation job whose status changed.
 * @param status - New terminal status.
 * @returns Nothing.
 */
function announceJobStatus(jobId: number, status: 'completed' | 'error'): void {
  if (announcedJobStatuses.get(jobId) === status) return;
  announcedJobStatuses.set(jobId, status);
  if (announcedJobStatuses.size > MAX_ANNOUNCED_JOB_STATUSES) {
    const oldest = announcedJobStatuses.keys().next().value;
    if (oldest !== undefined) announcedJobStatuses.delete(oldest);
  }
  try {
    chrome.runtime.sendMessage({
      type: 'JOB_STATUS_CHANGED',
      payload: { jobId, status },
    }).catch(() => {});
  } catch {
    // Extension contexts may be gone during teardown; the database already has the status.
  }
}

/**
 * Fails any job that has been sitting in an in-flight status ('processing'/'downloading')
 * longer than STALE_JOB_TIMEOUT_MS, so its concurrency slot is released.
 *
 * Such a job cannot genuinely still be tracked: the offscreen document that owned it is
 * gone (crash, GPU process reset, extension reload), and nothing will ever report its
 * result. The timeout is deliberately generous so a legitimately slow job -- a first run
 * that has to download OCR/LLM weights over a slow connection -- is never killed while it
 * is still making progress; job timestamps are refreshed on every status transition and
 * model-initialization event, so "stale" means no observable progress for the full window.
 * Reclaimed jobs also notify their requesting tab so the pending UI does not spin forever.
 *
 * @returns A promise that resolves once any stale jobs have been marked as errored.
 */
export async function reclaimStaleJobs(): Promise<void> {
  try {
    const cutoff = Date.now() - STALE_JOB_TIMEOUT_MS;
    const inFlight = await db.translationJobs
      .where('status')
      .anyOf(['processing', 'downloading'])
      .toArray();

    const dead = inFlight.filter((job) => {
      // A JOB_PROGRESS heartbeat is liveness evidence the row does not carry: only the in-memory
      // activity map sees it, while `timestamp` moves on status transitions and model-init events.
      // Without this, a healthy pipeline past the 2-minute window was reclaimed by the next
      // enqueue, and processQueue then dispatched a second pipeline while the first still ran.
      const lastSeenAt = Math.max(job.timestamp, jobActivityAtFor(job.id!));
      return lastSeenAt < cutoff;
    });
    for (const job of dead) {
      console.warn(
        `[Background] Reclaiming stale job ${job.id} (status '${job.status}', last touched ` +
        `${Math.round((Date.now() - Math.max(job.timestamp, jobActivityAtFor(job.id!))) / 1000)}s ago). ` +
        `Its owner is gone; freeing the slot.`
      );
      await db.translationJobs.update(job.id!, { status: 'error' });
      notifyTabJobFailed(job, 'Translation was interrupted because the processing context was lost.');
      announceJobStatus(job.id!, 'error');
    }
  } catch (err) {
    // Never let queue maintenance block actual work.
    console.error('[Background] Failed to reclaim stale jobs:', err);
  }
}

/**
 * Schedules a Studio upload whose job and original image were atomically saved by the dashboard.
 * Uses the same serialized queue as website translations instead of dispatching a second pipeline.
 *
 * @param jobId - Existing queued job containing an uploaded image.
 * @returns Resolves when the job is validated and queue processing has been kicked off.
 * @throws If the job is invalid, failed, or has no uploaded image.
 */
export async function enqueueStudioJob(jobId: number): Promise<void> {
  if (!Number.isSafeInteger(jobId) || jobId <= 0) throw new Error('Invalid Studio upload job ID.');
  const job = await db.translationJobs.get(jobId);
  if (!job || job.status === 'error' || !job.status) throw new Error('Studio upload is not queued.');
  const image = await db.images.where('jobId').equals(jobId).first();
  if (!image?.rawImageBlob?.size) throw new Error('Studio upload has no image data.');
  // Another queue wake-up can claim this record between the dashboard transaction
  // and its message. Acknowledge it without dispatching the same job twice.
  if (job.status !== 'queued') return;
  console.log(`[Background] Scheduling Studio upload ${jobId} through the translation queue.`);
  await processQueue();
}

export async function processQueue() {
  if (isProcessingQueue) return;
  isProcessingQueue = true;
  
  try {
    // Reclaim slots held by dead jobs before counting capacity.
    await reclaimStaleJobs();

    // Check how many are currently active
    const downloadingCount = await db.translationJobs.where('status').equals('downloading').count();
    const processingCount = await db.translationJobs.where('status').equals('processing').count();
    const activeCount = downloadingCount + processingCount;
    
    // Sequential Execution Guard:
    // WebGPU and ONNX Runtime Web JSEP strictly require serialized execution on the Offscreen thread.
    // Dispatching multiple tasks in parallel causes recursive WebGPU kernel invocation errors
    // (e.g. kernel "[Transpose] Transpose" is not allowed to be called recursively).
    // Therefore, exactly ONE image pipeline runs in Offscreen at a time.
    if (activeCount >= 1) {
      console.log(`[Background] Offscreen pipeline is busy with active job (${activeCount} running). Waiting for completion...`);
      return;
    }
    
    // Pull exactly the single oldest queued job to process next
    const queuedJob = await db.translationJobs.where('status').equals('queued').first();
    if (!queuedJob || !queuedJob.id || !queuedJob.srcUrl) return;
    
    // Update status to prevent other queue loops from grabbing it. The timestamp is
    // refreshed here so stale-job reclamation measures "last touched", not enqueue time.
    await db.translationJobs.update(queuedJob.id, { status: 'downloading', timestamp: Date.now() });
    
    processImageTranslation(queuedJob.id, queuedJob.srcUrl, queuedJob.tabId).catch(e => {
      console.error(`[Background] Unhandled error processing job ${queuedJob.id}:`, e);
    });
    
  } catch (error) {
    console.error('[Background] Error inside processQueue loop:', error);
  } finally {
    isProcessingQueue = false;
  }
}

/**
 * Hands a recovered job's page to the tab that asked for it, in the same shape as a normal reply.
 *
 * The capture overlay listens for `CAPTURE_TRANSLATED` and the page listener for `IMAGE_TRANSLATED`,
 * so the message type has to match the request the job came from.
 *
 * @param tabId - Tab waiting for the result, if the job had one.
 * @param jobId - Job that finished.
 * @param srcUrl - Source URL the job was queued for.
 */
async function deliverRecoveredJob(
  tabId: number | undefined,
  jobId: number,
  srcUrl: string
): Promise<void> {
  // Nothing to deliver and nobody to deliver to: skip reading a multi-megabyte page for nothing.
  if (!tabId) return;
  const baked = await readBakedImageDataUrl(jobId);
  const isCapture = srcUrl.startsWith('kites-capture:');
  if (!baked) {
    // Without the delivered page there is nothing to hand over; say so instead of leaving the tab
    // spinning or showing a plate with the text erased.
    const message = {
      type: isCapture ? 'CAPTURE_TRANSLATION_ERROR' : 'TRANSLATION_ERROR',
      payload: isCapture
        ? { requestId: srcUrl.replace('kites-capture:', ''), error: MISSING_BAKED_PAGE_ERROR }
        : { originalUrl: srcUrl, error: MISSING_BAKED_PAGE_ERROR },
    };
    await chrome.tabs.sendMessage(tabId, message).catch(() => {});
    return;
  }
  const message = isCapture
    ? {
        type: 'CAPTURE_TRANSLATED',
        payload: { requestId: srcUrl.replace('kites-capture:', ''), jobId, bakedBase64: baked },
      }
    : {
        type: 'IMAGE_TRANSLATED',
        payload: { jobId, originalUrl: srcUrl, bakedBase64: baked },
      };
  await chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

/**
 * Reads a finished job's translated image out of the database as a data URL.
 *
 * The offscreen document normally returns this base64 in its response. When that response is lost,
 * the image is already stored, so re-reading it is what makes the recovery visible to the user rather
 * than merely stopping the failure. Service workers have no `FileReader`, hence the manual encoding.
 *
 * @param jobId - Job whose translated image should be read.
 * @returns Data URL, or null when the job has no stored image yet.
 */
async function readBakedImageDataUrl(jobId: number): Promise<string | null> {
  try {
    const image = await db.images.where({ jobId }).first();
    // `translatedImageBlob` is the inpainted plate with the text removed; handing that to the page
    // would clear its spinner and show erased bubbles. Only the baked page is a delivery.
    const blob = image?.bakedImageBlob;
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    // Chunked so the argument list cannot overflow the stack on a large scan.
    const CHUNK = 0x8000;
    for (let index = 0; index < bytes.length; index += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(index, index + CHUNK));
    }
    return `data:${blob.type || 'image/png'};base64,${btoa(binary)}`;
  } catch (error) {
    console.warn(`[Background] Could not read the translated page for job ${jobId}:`, error);
    return null;
  }
}

/** Reported when a job finished but the page it produced was not stored. */
const MISSING_BAKED_PAGE_ERROR = 'Translation finished but its page could not be recovered.';

let corsRuleCounter = 20000;

/**
 * Fetches a cross-origin image with dynamic Referer/Origin session rules
 * to bypass CDN anti-hotlinking protections (e.g. MangaDex, Kakao, Webtoon, Pixiv).
 */
async function fetchImageWithReferer(url: string, pageUrl?: string): Promise<Response> {
  if (!url || url.startsWith('data:') || url.startsWith('blob:')) {
    return fetch(url);
  }

  if (!chrome.declarativeNetRequest?.updateSessionRules || !pageUrl) {
    return fetch(url);
  }

  const ruleId = ++corsRuleCounter;
  const rule = buildRefererRule({ ruleId, requestUrl: url, pageUrl });
  if (!rule) {
    // Without a parseable host there is no safe domain scope; fetch normally instead of
    // installing a catch-all rule that would rewrite unrelated requests.
    return fetch(url);
  }

  try {
    // Clear any stale session rule left under this ID by an earlier service-worker
    // lifetime before registering: the module-level counter restarts at 20000 on every
    // SW respawn, and a rule whose cleanup missed (SW died between add and remove)
    // survives the restart, making addRules fail with a duplicate-ID error that would
    // break every subsequent CDN fetch until browser restart.
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: [rule],
    });
    return await fetch(url);
  } catch (error) {
    // A rejected rule must not take the image down with it: the fetch proceeds without
    // the Referer override and the failure stays in the log.
    console.warn('[Background] Failed to register the Referer rule; fetching without it:', error);
    return fetch(url);
  } finally {
    chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
    }).catch(() => {});
  }
}

/**
 * Handles fetching, storing, and triggering processing for an image translation job.
 * 
 * @param {number} jobId - The ID of the queued translation job.
 * @param {string} srcUrl - The URL of the image to fetch and process.
 * @param {number} tabId - The ID of the tab that requested the translation.
 * @returns {Promise<void>} Resolves when the image is successfully saved to the database and the processing task is queued.
 * @throws {Error} Throws an error if the image fetch fails or database write fails.
 */
async function processImageTranslation(jobId: number, srcUrl: string, tabId?: number) {
  let fetchHeartbeat: ReturnType<typeof setInterval> | undefined;
  try {
    // The offscreen JOB_PROGRESS heartbeat only starts when PROCESS_JOB arrives. Until then a
    // slow CDN fetch is invisible to reclaim, which would mark a healthy `downloading` job error
    // and let processQueue dispatch a second pipeline. Keep this job's activity current here.
    noteJobActivity(jobId);
    fetchHeartbeat = setInterval(() => noteJobActivity(jobId), JOB_FETCH_HEARTBEAT_MS);
    const existingImage = await db.images.where('jobId').equals(jobId).first();
    if (!existingImage) {
      console.log(`[Background] Fetching image for job ${jobId} from URL: ${srcUrl}`);
      let pageUrl: string | undefined;
      if (tabId) {
        try {
          const tab = await chrome.tabs.get(tabId);
          pageUrl = tab.url;
        } catch {
          pageUrl = undefined;
        }
      }
      const response = await fetchImageWithReferer(srcUrl, pageUrl);
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      const blob = await response.blob();
      
      console.log(`[Background] Saving blob for job ${jobId} to IndexedDB...`);
      await db.images.add({
        jobId: jobId,
        rawImageBlob: blob
      });
    }
    
    // Mark 'processing' and refresh the staleness heartbeat before handing the job to the
    // offscreen document, so reclamation measures from the moment work actually starts.
    await db.translationJobs.update(jobId, { status: 'processing', timestamp: Date.now() });
    
    // Route the Job ID to the Offscreen Document to begin processing with a timeout guard
    // The offscreen document has no `chrome.storage` (measured: undefined there), so a debug flag
    // has to travel with the job instead of being read on the other side.
    const auditSetting = await chrome.storage.local
      .get(STORAGE_KEYS.DEBUG_PIPELINE_AUDIT)
      .catch(() => ({}) as Record<string, unknown>);
    // Studio project jobs carry the project's story context; live chapter jobs carry their
    // chapter session (and linked project) context. Resolution is best-effort: a Dexie failure
    // must never fail the job itself.
    let storyContext: StoryContextPayload | undefined;
    try {
      const jobRow = await db.translationJobs.get(jobId);
      if (jobRow && (jobRow.folderId !== undefined || jobRow.chapterScopeKey)) {
        const stateData = await chrome.storage.local
          .get(STORAGE_KEYS.POPUP_STATE)
          .catch(() => ({} as Record<string, unknown>));
        const popupState = stateData[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
        storyContext = await resolveStoryContextForJob(jobRow, popupState);
      }
    } catch (error) {
      console.warn('[Background] Failed to resolve story context for job:', error);
    }
    const message: ProcessJobMessage = {
      type: 'PROCESS_JOB',
      payload: {
        jobId: jobId,
        debugPipelineAudit: auditSetting[STORAGE_KEYS.DEBUG_PIPELINE_AUDIT] === true,
        ...(storyContext ? { storyContext } : {}),
      }
    };
    
    // The offscreen document's own heartbeat owns liveness from here.
    if (fetchHeartbeat) {
      clearInterval(fetchHeartbeat);
      fetchHeartbeat = undefined;
    }

    console.log(`[Background] Routing task ${jobId} to Offscreen Document...`);
    const offscreenResponse = await sendMessageToOffscreen(
      message,
      JOB_STALL_TIMEOUT_MS,
      buildJobWaitBudget(jobId, JOB_STALL_TIMEOUT_MS, MAX_JOB_WAIT_MS, jobActivityAtFor)
    ).finally(() => forgetJobActivity(jobId));
    
    console.log(`[Background] Offscreen completed job ${jobId} with status:`, offscreenResponse?.status);
    
    if (offscreenResponse?.status === 'success' && offscreenResponse?.bakedBase64) {
      await db.translationJobs.update(jobId, { status: 'completed' });
      announceJobStatus(jobId, 'completed');
      if (tabId) {
        if (srcUrl.startsWith('kites-capture:')) {
          const requestId = srcUrl.replace('kites-capture:', '');
          console.log(`[Background] Sending CAPTURE_TRANSLATED to tab ${tabId} for request ${requestId}...`);
          chrome.tabs.sendMessage(tabId, {
            type: 'CAPTURE_TRANSLATED',
            payload: {
              requestId,
              jobId,
              bakedBase64: offscreenResponse.bakedBase64
            }
          }).catch(() => {});
        } else {
          console.log(`[Background] Sending IMAGE_TRANSLATED back to tab ${tabId}...`);
          chrome.tabs.sendMessage(tabId, {
            type: 'IMAGE_TRANSLATED',
            payload: {
              jobId,
              originalUrl: srcUrl,
              bakedBase64: offscreenResponse.bakedBase64
            }
          }).catch(() => {});
        }
      }
    } else if (offscreenResponse?.status === 'error') {
      throw new Error(offscreenResponse.error || 'Offscreen translation pipeline failed');
    }
    
    // Trigger the queue to pull the next available image!
    processQueue();
    
  } catch (error) {
    const errorStr = error instanceof Error ? error.message : String(error);

    // A wait that ended in "no progress" is not proof the job failed: the offscreen pipeline can
    // finish after the response channel is gone, and it writes its own terminal status. Asking the
    // database before overwriting turns a lost response into "already done" instead of an error the
    // UI then has to show and the user has to redo.
    if (/made no progress/i.test(errorStr)) {
      const finished = await db.translationJobs.get(jobId).catch(() => undefined);
      if (respectsFinishedJob(errorStr, finished?.status)) {
        console.warn(`[Background] Job ${jobId} finished in the offscreen document after its response was lost; delivering its page.`);
        await deliverRecoveredJob(tabId, jobId, srcUrl);
        processQueue();
        return;
      }
    }

    console.error(`[Background] Failed to process image for job ${jobId}:`, error);
    await db.translationJobs.update(jobId, { status: 'error' });
    announceJobStatus(jobId, 'error');

    // Notify tab immediately so the user interface spinner unfreezes without delay
    if (tabId) {
      if (srcUrl.startsWith('kites-capture:')) {
        const requestId = srcUrl.replace('kites-capture:', '');
        chrome.tabs.sendMessage(tabId, {
          type: 'CAPTURE_TRANSLATION_ERROR',
          payload: {
            requestId,
            error: errorStr
          }
        }).catch(() => {});
      } else {
        chrome.tabs.sendMessage(tabId, {
          type: 'TRANSLATION_ERROR',
          payload: { originalUrl: srcUrl, error: errorStr }
        }).catch(() => {});
      }
    }

    // Defensive Recovery: Detect if failure was a WebGPU / GPU device or critical pipeline corruption.
    // When WebGPU crashes or gets wedged mid-kernel, the Offscreen Document's WebGPU device state is
    // permanently corrupted. Automatically recreate the Offscreen Document so subsequent queued jobs
    // run against a clean, fresh GPU context rather than freezing or wedging the entire extension!
    const isGpuOrPipelineCorruption = /recursively|MaxPool|ceil|device lost|Context Lost|OperationError|destroyed|pipeline failed/i.test(errorStr);
    // A timeout is not corruption: a first-run weight download legitimately outlives the job
    // budget, and recreating the document there would discard the partially loaded model and
    // restart the download from zero. Rebuild only when the document is also unresponsive.
    const isTimeout = /timed out|made no progress/i.test(errorStr);
    const isUnresponsive = isTimeout ? !(await isOffscreenResponsive()) : false;
    if (isGpuOrPipelineCorruption || isUnresponsive) {
      console.warn(`[Background] Detected critical WebGPU/Offscreen corruption ("${errorStr}"). Recreating Offscreen document for clean recovery...`);
      try {
        await recreateOffscreenDocument();
      } catch (recErr) {
        console.error('[Background] Failed to recreate Offscreen document during crash recovery:', recErr);
      }
    }

    // Trigger queue again so the next queued image can be processed immediately
    processQueue();
    throw error;
  } finally {
    if (fetchHeartbeat) clearInterval(fetchHeartbeat);
    // Covers a failure before the offscreen wait (its own finally normally clears this).
    forgetJobActivity(jobId);
  }
}
