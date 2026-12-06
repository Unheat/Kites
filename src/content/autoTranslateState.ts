import type { MediaTarget } from './mediaTargets';

/** How many queue-capacity rejections one image may absorb before auto mode gives up. */
export const AUTO_TRANSLATE_MAX_RETRIES = 3;

/** First retry delay; each subsequent attempt doubles it (5s, 10s, 20s). */
export const AUTO_TRANSLATE_RETRY_BASE_DELAY_MS = 5_000;

/**
 * Tests whether a media target already carries a Kites translation.
 *
 * Auto mode only tracked translations it watched happen in its own DOM mutation stream.
 * Images translated by hover, the chapter reader, a previous auto pass, or restored markup
 * therefore looked untouched and were queued for a second OCR/inference run.
 *
 * @param target - Media target whose source and surface markers should be checked.
 * @returns Whether the DOM already shows a Kites translation for this target.
 */
export function isTargetAlreadyTranslated(
  target: Pick<MediaTarget, 'sourceElement' | 'surfaceElement' | 'imgElement'>
): boolean {
  const hasMarker = (element: Element | null | undefined): boolean =>
    element?.getAttribute('data-kites-translated') === 'true';
  return hasMarker(target.sourceElement) || hasMarker(target.surfaceElement) || hasMarker(target.imgElement);
}

/**
 * Computes the delay before the next auto-translate retry.
 *
 * @param completedRetries - Number of queue-capacity retries already scheduled for the URL.
 * @returns Delay in milliseconds, or null when the retry budget is exhausted.
 */
export function autoTranslateRetryDelay(completedRetries: number): number | null {
  if (completedRetries >= AUTO_TRANSLATE_MAX_RETRIES) return null;
  return AUTO_TRANSLATE_RETRY_BASE_DELAY_MS * 2 ** completedRetries;
}

/** Minimal auto-translate state needed to decide whether a target should be queued. */
export interface AutoTranslateQueueState {
  translatedElements: WeakSet<Element>;
  queuedUrls: ReadonlySet<string>;
  retryPending: boolean;
}

/**
 * Decides whether an observed media target still needs an auto-translate request.
 *
 * @param target - Candidate media target.
 * @param state - Session tracking for translated, in-flight, and retry-pending images.
 * @returns Whether the target should be queued now.
 */
export function shouldQueueAutoTranslateTarget(
  target: Pick<MediaTarget, 'sourceElement' | 'surfaceElement' | 'imgElement' | 'srcUrl'>,
  state: AutoTranslateQueueState
): boolean {
  if (isTargetAlreadyTranslated(target)) return false;
  if (state.translatedElements.has(target.sourceElement)) return false;
  if (state.queuedUrls.has(target.srcUrl)) return false;
  return !state.retryPending;
}

/** Per-URL bounded retry scheduler for queue-capacity rejections. */
export interface AutoTranslateRetryScheduler {
  hasPending(url: string): boolean;
  schedule(url: string, retry: () => void): boolean;
  settle(url: string): void;
  dispose(): void;
}

/**
 * Creates one retry scheduler per auto-translate effect run.
 *
 * The scheduler owns both the attempt budget and the timers, so disposing the effect
 * (auto mode off, extension disabled, page teardown) also cancels a retry that a late
 * messaging callback would otherwise schedule after cleanup.
 *
 * @returns Scheduler with pending-query, schedule, settle, and dispose operations.
 */
export function createAutoTranslateRetryScheduler(): AutoTranslateRetryScheduler {
  const attempts = new Map<string, number>();
  const timers = new Map<string, number>();
  let disposed = false;

  return {
    hasPending(url: string): boolean {
      return timers.has(url);
    },

    schedule(url: string, retry: () => void): boolean {
      if (disposed || timers.has(url)) return false;
      const completedRetries = attempts.get(url) ?? 0;
      const delay = autoTranslateRetryDelay(completedRetries);
      if (delay === null) return false;
      attempts.set(url, completedRetries + 1);
      const timer = window.setTimeout(() => {
        timers.delete(url);
        if (disposed) return;
        retry();
      }, delay);
      timers.set(url, timer);
      return true;
    },

    settle(url: string): void {
      attempts.delete(url);
    },

    dispose(): void {
      disposed = true;
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
      attempts.clear();
    },
  };
}
