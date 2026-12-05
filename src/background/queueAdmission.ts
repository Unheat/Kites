/**
 * Queue admission policy for translation requests.
 *
 * Extracted from the background entrypoint so the decision (duplicate / capacity / accept)
 * and the batch acknowledgement summary can be unit-tested without a live service worker.
 * The policy itself is unchanged: a recently touched in-flight job blocks duplicates, the
 * batch panel gets a larger cap than interactive requests, and a full queue rejects the
 * request instead of silently acknowledging it.
 */

/** A request older than this is treated as abandoned and may be queued again. */
export const DUPLICATE_IN_FLIGHT_STALE_MS = 15_000;

/** Upper bound for interactive (hover/crop/context-menu) queue slots. */
export const MAX_INTERACTIVE_QUEUE_CAPACITY = 10;

/** Upper bound for the batch chapter scanner, which submits whole chapters at once. */
export const MAX_BATCH_QUEUE_CAPACITY = 100;

/** User-facing reason attached to a rejected request. */
export const QUEUE_FULL_REASON =
  'Translation queue is full. Please wait for current images to finish.';

/** Default number of interactive jobs when popup state has no concurrency value. */
const DEFAULT_INTERACTIVE_CAPACITY = 3;

/** Admission outcomes shared by the queue, message handlers, and the batch panel. */
export type QueueAdmission =
  | { status: 'queued' }
  | { status: 'duplicate' }
  | { status: 'rejected'; reason: string };

/** Minimal in-flight job shape needed for the duplicate decision. */
export interface InFlightJobSnapshot {
  status: string;
  timestamp: number;
}

/** Inputs for one admission decision. */
export interface QueueAdmissionInput {
  inFlight: InFlightJobSnapshot | null;
  queuedCount: number;
  capacity: number;
  now?: number;
}

/**
 * Decides whether a translation request may enter the queue.
 *
 * @param input - In-flight snapshot, queued count, resolved capacity, and clock.
 * @returns `duplicate` (an active job already owns the URL), `rejected` (queue full), or `queued`.
 */
export function classifyQueueAdmission({
  inFlight,
  queuedCount,
  capacity,
  now = Date.now(),
}: QueueAdmissionInput): QueueAdmission {
  if (inFlight && now - inFlight.timestamp <= DUPLICATE_IN_FLIGHT_STALE_MS) {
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
