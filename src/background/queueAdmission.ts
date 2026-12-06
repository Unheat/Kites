/**
 * Admission policy for translation queue requests.
 *
 * Extracted from the background entrypoint so the decision (duplicate / capacity / accept)
 * and the per-URL batch summary can be unit-tested without a live service worker. The policy
 * is unchanged: an in-flight job that is still making progress owns its URL, the batch panel
 * gets a larger cap than interactive requests, and a full queue rejects the request instead
 * of silently acknowledging it.
 */

/** Upper bound for interactive (hover/crop/context-menu) queue slots. */
export const MAX_INTERACTIVE_QUEUE_CAPACITY = 10;

/** Upper bound for the batch chapter scanner, which submits whole chapters at once. */
export const MAX_BATCH_QUEUE_CAPACITY = 100;

/** User-facing reason attached to a rejected request. */
export const QUEUE_FULL_REASON =
  'Translation queue is full. Please wait for current images to finish.';

/** Default interactive slots when popup state carries no concurrency value. */
const DEFAULT_INTERACTIVE_CAPACITY = 3;

/** Admission outcomes shared by the queue, the message handlers, and the batch panel. */
export type QueueAdmission =
  | { status: 'queued' }
  | { status: 'duplicate' }
  | { status: 'rejected'; reason: string };

/** Response body returned to `TRANSLATE_IMAGE` and `TRANSLATE_CAPTURED_IMAGE` senders. */
export type TranslationAck =
  | { status: 'queued' }
  | { status: 'error'; error: string };

/**
 * Converts an admission result into the ack both image message handlers return.
 *
 * The original bug was a blind `{status:'queued'}` for every request, including a rejected
 * one, which left the caller showing a spinner forever. Keep the mapping in one tested place.
 *
 * @param admission - Result returned by `queueTranslation` or `queueCapturedTranslation`.
 * @returns `queued` for an admitted or already-running URL, `error` for a capacity rejection.
 */
export function toTranslationAck(admission: QueueAdmission): TranslationAck {
  return admission.status === 'rejected'
    ? { status: 'error', error: admission.reason }
    : { status: 'queued' };
}

/** Inputs for one admission decision. */
export interface QueueAdmissionInput {
  /** Whether an in-flight job already owns this URL. */
  inFlight: boolean;
  /**
   * Whether that job may be treated as abandoned.
   *
   * The background owns the staleness rule (it depends on the job status and the no-progress
   * window), so this module never re-derives it from a fixed timeout.
   */
  inFlightIsStale: boolean;
  /** Rows currently waiting in the queue. */
  queuedCount: number;
  /** Resolved capacity for the requesting surface. */
  capacity: number;
}

/**
 * Decides whether a translation request may enter the queue.
 *
 * @param input - In-flight state, queued count, and resolved capacity.
 * @returns `duplicate` (an active job already owns the URL), `rejected` (queue full), or `queued`.
 */
export function classifyQueueAdmission({
  inFlight,
  inFlightIsStale,
  queuedCount,
  capacity,
}: QueueAdmissionInput): QueueAdmission {
  if (inFlight && !inFlightIsStale) {
    return { status: 'duplicate' };
  }
  if (queuedCount >= capacity) {
    return { status: 'rejected', reason: QUEUE_FULL_REASON };
  }
  return { status: 'queued' };
}

/**
 * Resolves the queue capacity for the requesting surface.
 *
 * @param concurrency - User-configured interactive concurrency, if any.
 * @param isBatch - Whether the request comes from the batch chapter scanner.
 * @returns Batch cap for batch requests, otherwise the clamped interactive cap.
 */
export function resolveQueueCapacity(concurrency: number | undefined, isBatch: boolean): number {
  if (isBatch) return MAX_BATCH_QUEUE_CAPACITY;
  return Math.min(
    MAX_INTERACTIVE_QUEUE_CAPACITY,
    Math.max(1, concurrency || DEFAULT_INTERACTIVE_CAPACITY)
  );
}

/** Per-URL outcome of a batch enqueue attempt. */
export interface BatchQueueOutcome {
  queuedUrls: string[];
  rejected: Array<{ url: string; error: string }>;
}

/**
 * Enqueues every URL, recording which requests were accepted and why others were not.
 *
 * A `duplicate` counts as accepted: an active job already owns that URL and will notify
 * the page when it finishes. A thrown enqueue failure becomes a rejection entry instead of
 * aborting the whole batch.
 *
 * @param urls - Image URLs submitted by the batch panel.
 * @param queueOne - Queue admission function for a single URL.
 * @returns Accepted URLs and per-URL rejection reasons.
 */
export async function runBatchQueue(
  urls: string[],
  queueOne: (url: string) => Promise<QueueAdmission>
): Promise<BatchQueueOutcome> {
  const queuedUrls: string[] = [];
  const rejected: Array<{ url: string; error: string }> = [];

  for (const url of urls) {
    try {
      const admission = await queueOne(url);
      if (admission.status === 'rejected') {
        rejected.push({ url, error: admission.reason });
      } else {
        queuedUrls.push(url);
      }
    } catch (error) {
      rejected.push({
        url,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { queuedUrls, rejected };
}
