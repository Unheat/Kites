import type { MediaTarget } from './mediaTargets';

/** Content-script callbacks and visibility state used by the TRANSLATION_STARTED handler. */
export interface TranslationStartedDeps {
  /** Whether the floating translate button is effectively visible (switch on and opacity > 0). */
  isTranslateButtonVisible: boolean;
  /** Resolves the DOM media target for an original image URL. */
  resolveTarget: (srcUrl: string) => MediaTarget | null;
  /** Pins a pending control to the target so its spinner stays on the image. */
  rememberPending: (srcUrl: string, target: MediaTarget) => void;
  /** Marks the URL as translating so the mounted button spins and commands stay busy. */
  markTranslating: (srcUrl: string) => void;
}

/**
 * Handles a background TRANSLATION_STARTED notification for one queued image.
 *
 * Menu-triggered jobs bypass the content script's request path, so this is what makes the
 * mounted button spin. The URL is always tracked for busy/duplicate semantics; when the
 * translate button is hidden the handler stays silent and pins no pending control.
 *
 * @param payload - Message payload carrying the queued image's original URL.
 * @param deps - Content-script callbacks and current visibility.
 * @returns True when the message carried a usable original URL.
 */
export function handleTranslationStarted(
  payload: { originalUrl?: unknown } | undefined,
  deps: TranslationStartedDeps
): boolean {
  const originalUrl = typeof payload?.originalUrl === 'string' ? payload.originalUrl : '';
  if (!originalUrl) return false;
  deps.markTranslating(originalUrl);
  if (!deps.isTranslateButtonVisible) return true;
  const target = deps.resolveTarget(originalUrl);
  if (target) deps.rememberPending(originalUrl, target);
  return true;
}
