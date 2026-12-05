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
