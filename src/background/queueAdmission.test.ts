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
});

describe('resolveQueueCapacity', () => {
  it('keeps the batch cap above the interactive cap', () => {
    expect(MAX_BATCH_QUEUE_CAPACITY).toBeGreaterThan(MAX_INTERACTIVE_QUEUE_CAPACITY);
    expect(resolveQueueCapacity(undefined, true)).toBe(MAX_BATCH_QUEUE_CAPACITY);
  });

  it('clamps interactive concurrency to the supported range and defaults to three', () => {
    expect(resolveQueueCapacity(undefined, false)).toBe(3);
    // Falsy concurrency keeps the historical default instead of collapsing to one slot.
    expect(resolveQueueCapacity(0, false)).toBe(3);
    expect(resolveQueueCapacity(99, false)).toBe(MAX_INTERACTIVE_QUEUE_CAPACITY);
    expect(resolveQueueCapacity(4, false)).toBe(4);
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
});

describe('toTranslationAck', () => {
  it('acks queued and duplicate admissions as queued', () => {
    expect(toTranslationAck({ status: 'queued' })).toEqual({ status: 'queued' });
    expect(toTranslationAck({ status: 'duplicate' })).toEqual({ status: 'queued' });
  });

  it('turns a capacity rejection into an error ack carrying the background reason', () => {
    expect(toTranslationAck({ status: 'rejected', reason: QUEUE_FULL_REASON })).toEqual({
      status: 'error',
      error: QUEUE_FULL_REASON,
    });
  });
});
