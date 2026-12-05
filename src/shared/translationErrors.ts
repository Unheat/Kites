/**
 * Shared classifiers for translation failure messages.
 *
 * Both the auto-translate retry policy and the crop overlay's user-facing copy need to
 * recognize the same background rejection reason, so the pattern lives in one place
 * instead of being re-derived at each call site.
 */

/** Matches the background queue-capacity rejection reason. */
const QUEUE_FULL_PATTERN = /queue is full|maximum capacity/i;

/**
 * Tests whether a failure message represents a transient queue-capacity rejection.
 *
 * @param message - Error text returned by background or the runtime.
 * @returns Whether the failure is the queue-capacity rejection.
 */
export function isQueueFullError(message?: string | null): boolean {
  return Boolean(message && QUEUE_FULL_PATTERN.test(message));
}
