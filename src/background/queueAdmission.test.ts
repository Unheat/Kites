import { describe, expect, it, vi } from 'vitest';
import {
  MAX_BATCH_QUEUE_CAPACITY,
  MAX_INTERACTIVE_QUEUE_CAPACITY,
  QUEUE_FULL_REASON,
  classifyQueueAdmission,
  resolveQueueCapacity,
  runBatchQueue,
  toTranslationAck,
} from './queueAdmission';

describe('classifyQueueAdmission', () => {
  it('accepts a fresh request while capacity remains', () => {
    expect(
      classifyQueueAdmission({
        inFlight: false,
        inFlightIsStale: false,
        queuedCount: 2,
        capacity: 3,
      })
    ).toEqual({ status: 'queued' });
  });

  it('treats an active in-flight job as a duplicate instead of adding a second row', () => {
    expect(
      classifyQueueAdmission({
        inFlight: true,
        inFlightIsStale: false,
        queuedCount: 0,
        capacity: 3,
      })
    ).toEqual({ status: 'duplicate' });
  });

  it('allows an in-flight job the background declared stale to be queued again', () => {
    expect(
      classifyQueueAdmission({
        inFlight: true,
        inFlightIsStale: true,
        queuedCount: 0,
        capacity: 3,
      })
    ).toEqual({ status: 'queued' });
  });

  it('rejects with a user-facing reason once the queue is at capacity', () => {
    expect(
      classifyQueueAdmission({
        inFlight: false,
        inFlightIsStale: false,
        queuedCount: 3,
        capacity: 3,
      })
    ).toEqual({ status: 'rejected', reason: QUEUE_FULL_REASON });
  });

  it('rejects a stale in-flight job when the queue is already at capacity', () => {
    expect(
      classifyQueueAdmission({
        inFlight: true,
        inFlightIsStale: true,
        queuedCount: 3,
        capacity: 3,
      })
    ).toEqual({ status: 'rejected', reason: QUEUE_FULL_REASON });
  });

  it.each([
    [2, 3, { status: 'queued' }],
    [4, 3, { status: 'rejected', reason: QUEUE_FULL_REASON }],
  ])('classifies queuedCount %i against capacity %i as %j', (queuedCount, capacity, expected) => {
    expect(
      classifyQueueAdmission({
        inFlight: false,
        inFlightIsStale: false,
        queuedCount,
        capacity,
      })
    ).toEqual(expected);
  });
});

describe('resolveQueueCapacity', () => {
  it('uses the batch cap for batch requests', () => {
    expect(resolveQueueCapacity(undefined, true)).toBe(MAX_BATCH_QUEUE_CAPACITY);
  });

  it.each([
    [undefined, 3],
    [0, 3],
    [Number.NaN, 3],
    [-5, 1],
    [1, 1],
    [4, 4],
    [10, MAX_INTERACTIVE_QUEUE_CAPACITY],
    [99, MAX_INTERACTIVE_QUEUE_CAPACITY],
  ])('resolves interactive concurrency %s to %i', (concurrency, expected) => {
    expect(resolveQueueCapacity(concurrency, false)).toBe(expected);
  });
});

describe('runBatchQueue', () => {
  it('reports only accepted URLs and preserves each rejection reason', async () => {
    const queueOne = vi.fn(async (url: string) => {
      if (url.endsWith('full.png')) {
        return { status: 'rejected' as const, reason: QUEUE_FULL_REASON };
      }
      if (url.endsWith('duplicate.png')) {
        return { status: 'duplicate' as const };
      }
      return { status: 'queued' as const };
    });

    const outcome = await runBatchQueue(['first.png', 'full.png', 'duplicate.png'], queueOne);

    expect(outcome.queuedUrls).toEqual(['first.png', 'duplicate.png']);
    expect(outcome.rejected).toEqual([{ url: 'full.png', error: QUEUE_FULL_REASON }]);
  });

  it('records a thrown enqueue failure without aborting the remaining URLs', async () => {
    const queueOne = vi.fn(async (url: string) => {
      if (url.endsWith('broken.png')) throw new Error('database unavailable');
      return { status: 'queued' as const };
    });

    const outcome = await runBatchQueue(['broken.png', 'later.png'], queueOne);

    expect(outcome.queuedUrls).toEqual(['later.png']);
    expect(outcome.rejected).toEqual([{ url: 'broken.png', error: 'database unavailable' }]);
  });

  it('stringifies a non-Error thrown enqueue failure', async () => {
    const outcome = await runBatchQueue(['broken.png'], async () => {
      throw 'plain failure';
    });

    expect(outcome.rejected).toEqual([{ url: 'broken.png', error: 'plain failure' }]);
  });

  it('returns empty outcomes for an empty URL list', async () => {
    const queueOne = vi.fn(async () => ({ status: 'queued' as const }));

    await expect(runBatchQueue([], queueOne)).resolves.toEqual({ queuedUrls: [], rejected: [] });
    expect(queueOne).not.toHaveBeenCalled();
  });
});

describe('toTranslationAck', () => {
  it.each([
    [{ status: 'queued' as const }, { status: 'queued' as const }],
    [{ status: 'duplicate' as const }, { status: 'queued' as const }],
  ])('maps admission %j to ack %j', (admission, expected) => {
    expect(toTranslationAck(admission)).toEqual(expected);
  });

  it('turns a capacity rejection into an error ack carrying the background reason', () => {
    expect(toTranslationAck({ status: 'rejected', reason: QUEUE_FULL_REASON })).toEqual({
      status: 'error',
      error: QUEUE_FULL_REASON,
    });
  });
});
