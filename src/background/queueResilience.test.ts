import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Controllable chrome stubs shared between the hoisted block and the tests. The
// background module is imported once, so per-test variation happens through this state.
const offscreenState = vi.hoisted(() => {
  const state = {
    // Behavior of the offscreen document for job messages.
    sendMessageBehavior: 'hang' as
      | 'hang'
      | 'pong'
      | 'no-receiver'
      | 'respond-after-first'
      | 'gpu-crash'
      | 'last-error'
      | 'undefined-response'
      | 'error-empty'
      | 'complete-then-stall-error'
      | 'manual',
    // Custom error response when simulating pipeline/GPU crash
    customError: '',
    // Whether the document answers the OFFSCREEN_PING health probe.
    pingBehavior: 'pong' as 'pong' | 'hang',
    // Number of job (non-ping) messages the stub has received.
    jobMessageCount: 0,
    // When > 0, a job message is answered after this many milliseconds instead of never.
    answerAfterMs: 0,
    // Responder captured in 'manual' mode so a test controls when the job answers.
    manualCallback: null as null | ((response: any) => void),
    // Mirrors chrome.offscreen's view of the document lifecycle.
    hasDocument: false,
    createdCount: 0,
    closedCount: 0,
    contextMenuClickHandler: null as null | ((info: any, tab?: any) => Promise<void> | void),
    reset(): void {
      state.sendMessageBehavior = 'hang';
      state.customError = '';
      state.pingBehavior = 'pong';
      state.jobMessageCount = 0;
      state.answerAfterMs = 0;
      state.manualCallback = null;
      state.hasDocument = false;
      state.createdCount = 0;
      state.closedCount = 0;
    },
  };
  const stubListener = { addListener: vi.fn() };
  const contextMenuClicked = {
    addListener: vi.fn((handler: (info: any, tab?: any) => Promise<void> | void) => {
      state.contextMenuClickHandler = handler;
    }),
  };

  (globalThis as any).chrome = {
    ...((globalThis as any).chrome || {}),
    contextMenus: {
      removeAll: vi.fn((cb?: () => void) => cb?.()),
      create: vi.fn(),
      onClicked: contextMenuClicked,
    },
    storage: {
      local: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => undefined),
      },
    },
    tabs: {
      sendMessage: vi.fn(() => Promise.resolve()),
    },
    offscreen: {
      Reason: { WORKERS: 'WORKERS' },
      hasDocument: vi.fn(async () => state.hasDocument),
      createDocument: vi.fn(async () => {
        state.createdCount += 1;
        state.hasDocument = true;
      }),
      closeDocument: vi.fn(async () => {
        state.closedCount += 1;
        state.hasDocument = false;
      }),
    },
    runtime: {
      ...((globalThis as any).chrome?.runtime ?? {}),
      onMessage: stubListener,
      onStartup: stubListener,
      onInstalled: stubListener,
      sendMessage: vi.fn((message: any, callback?: (response: any) => void) => {
        const isPing = message?.type === 'OFFSCREEN_PING';
        // JOB_STATUS_CHANGED is a runtime broadcast to extension pages, not a dispatch to the
        // offscreen pipeline; counting it would corrupt the crash-recovery retry bookkeeping.
        const isStatusBroadcast = message?.type === 'JOB_STATUS_CHANGED';
        if (!isPing && !isStatusBroadcast) state.jobMessageCount += 1;
        if (isStatusBroadcast) return;
        const behavior = isPing ? state.pingBehavior : state.sendMessageBehavior;
        const respond = (response: any): void => {
          if (!callback) return;
          callback(response);
          delete (globalThis as any).chrome.runtime.lastError;
        };
        if (behavior === 'hang' && state.answerAfterMs > 0) {
          setTimeout(() => respond({ status: 'success', bakedBase64: 'data:image/png;base64,slow' }), state.answerAfterMs);
          return;
        }
        if (behavior === 'pong') {
          respond({ status: 'success', bakedBase64: 'data:image/png;base64,mock' });
          return;
        }
        if (behavior === 'gpu-crash') {
          // If first job, trigger crash; on subsequent jobs after recovery, succeed
          if (state.jobMessageCount === 1) {
            respond({
              status: 'error',
              error: state.customError || 'Error: kernel "[Transpose] Transpose" is not allowed to be called recursively',
            });
            return;
          }
          respond({ status: 'success', bakedBase64: 'data:image/png;base64,mock' });
          return;
        }
        if (behavior === 'error-empty') {
          respond({ status: 'error', error: '' });
          return;
        }
        if (behavior === 'last-error') {
          if (callback) {
            (globalThis as any).chrome.runtime.lastError = { message: 'Extension context invalidated.' };
            callback(undefined);
            delete (globalThis as any).chrome.runtime.lastError;
          }
          return;
        }
        if (behavior === 'undefined-response') {
          if (callback) callback(undefined);
          return;
        }
        if (behavior === 'complete-then-stall-error') {
          const hook = (globalThis as any).__kitesOnStallError as (() => Promise<void>) | undefined;
          Promise.resolve(hook?.()).then(() => {
            if (callback) {
              (globalThis as any).chrome.runtime.lastError = {
                message: 'PROCESS_JOB made no progress for 60s (stall limit 60s)',
              };
              callback(undefined);
              delete (globalThis as any).chrome.runtime.lastError;
            }
          });
          return;
        }
        if (behavior === 'manual') {
          state.manualCallback = respond;
          return;
        }
        if (behavior === 'respond-after-first' && state.jobMessageCount > 1) {
          // Later attempts reach the fully booted document.
          respond({ status: 'success' });
          return;
        }
        if (behavior === 'no-receiver' || behavior === 'respond-after-first') {
          // First attempt: the document has not registered its listener yet.
          if (callback) {
            (globalThis as any).chrome.runtime.lastError = {
              message: 'Could not establish connection. Receiving end does not exist.',
            };
            callback(undefined);
            delete (globalThis as any).chrome.runtime.lastError;
          }
          return;
        }
        // 'hang' (and 'respond-after-first' on the first attempt): never answer.
      }),
    },
  };
  return state;
});

import {
  noteJobActivity,
  jobActivityAtFor,
  forgetJobActivity,
  reclaimStaleJobs,
  resetOrphanedInFlightJobs,
  sendMessageToOffscreen,
  JOB_STALL_TIMEOUT_MS,
  MAX_JOB_WAIT_MS,
  processQueue,
  queueTranslation,
  enqueueStudioJob,
} from './index';
import { db } from '../db';
import { STORAGE_KEYS } from '../shared/constants';
import { DEFAULT_POPUP_STATE } from '../shared/types';

const STALE_WINDOW_MS = 2 * 60 * 1000;

/**
 * Removes every Kites record so each test starts from an empty queue.
 *
 * @returns Resolves once all tables are cleared.
 */
async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

beforeEach(async () => {
  offscreenState.reset();
  vi.clearAllMocks();
  await clearDatabase();
});

afterEach(async () => {
  vi.useRealTimers();
  delete (globalThis as any).__kitesOnStallError;
  await clearDatabase();
});

describe('Studio upload queue routing', () => {
  it.each([
    ['NaN', NaN],
    ['zero', 0],
    ['negative', -3],
    ['fractional', 1.5],
  ])('rejects an invalid %s job id', async (_label, jobId) => {
    await expect(enqueueStudioJob(jobId)).rejects.toThrow('Invalid Studio upload job ID');
    expect(offscreenState.jobMessageCount).toBe(0);
  });

  it('rejects a missing job record', async () => {
    await expect(enqueueStudioJob(99)).rejects.toThrow('Studio upload is not queued');
    expect(offscreenState.jobMessageCount).toBe(0);
  });

  it('rejects a job whose status is error', async () => {
    const jobId = await db.translationJobs.add({ timestamp: Date.now(), status: 'error', srcUrl: 'page.png' });
    await expect(enqueueStudioJob(jobId!)).rejects.toThrow('Studio upload is not queued');
    expect(offscreenState.jobMessageCount).toBe(0);
  });

  it('rejects a job without a status', async () => {
    const jobId = await db.translationJobs.add({ timestamp: Date.now(), srcUrl: 'page.png' } as any);
    await expect(enqueueStudioJob(jobId!)).rejects.toThrow('Studio upload is not queued');
    expect(offscreenState.jobMessageCount).toBe(0);
  });

  it('acknowledges a completed job without dispatching it again', async () => {
    const jobId = await db.translationJobs.add({ timestamp: Date.now(), status: 'completed', srcUrl: 'page.png' });
    await db.images.add({ jobId: jobId!, rawImageBlob: new NodeBlob(['image']) as unknown as Blob });
    await expect(enqueueStudioJob(jobId!)).resolves.toBeUndefined();
    expect(offscreenState.jobMessageCount).toBe(0);
  });

  it('rejects a queued job without image data', async () => {
    const jobId = await db.translationJobs.add({ timestamp: Date.now(), status: 'queued', srcUrl: 'page.png' });
    await expect(enqueueStudioJob(jobId!)).rejects.toThrow('Studio upload has no image data');
    expect(offscreenState.jobMessageCount).toBe(0);
  });

  it('rejects a queued job whose image blob is empty', async () => {
    const jobId = await db.translationJobs.add({ timestamp: Date.now(), status: 'queued', srcUrl: 'page.png' });
    await db.images.add({ jobId: jobId!, rawImageBlob: new NodeBlob([]) as unknown as Blob });
    await expect(enqueueStudioJob(jobId!)).rejects.toThrow('Studio upload has no image data');
    expect(offscreenState.jobMessageCount).toBe(0);
  });

  it('dispatches a persisted upload through the existing offscreen pipeline without fetching its filename', async () => {
    offscreenState.sendMessageBehavior = 'pong';
    const jobId = await db.translationJobs.add({ timestamp: Date.now(), status: 'queued', srcUrl: 'local-page.png' });
    await db.images.add({ jobId: jobId!, rawImageBlob: new NodeBlob(['image']) as unknown as Blob });
    await enqueueStudioJob(jobId!);
    expect(await waitForJobTerminalStatus(jobId!)).toBe('completed');
    // The editor listens for this event to drop its cached thumbnail; pin its payload.
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'JOB_STATUS_CHANGED',
      payload: { jobId, status: 'completed' },
    });
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'PROCESS_JOB', target: 'offscreen', source: 'background', request: true,
      payload: { jobId, debugPipelineAudit: false },
    }), expect.any(Function));
    expect(offscreenState.jobMessageCount).toBe(1);
  });

  it('acknowledges an upload already claimed by another queue wake-up without double dispatch', async () => {
    const jobId = await db.translationJobs.add({ timestamp: Date.now(), status: 'processing', srcUrl: 'page.png' });
    await db.images.add({ jobId: jobId!, rawImageBlob: new NodeBlob(['image']) as unknown as Blob });
    await enqueueStudioJob(jobId!);
    expect((await db.translationJobs.get(jobId))?.status).toBe('processing');
    expect(offscreenState.jobMessageCount).toBe(0);
  });

  it('leaves an uploaded page queued while a website translation owns the pipeline', async () => {
    await db.translationJobs.add({ timestamp: Date.now(), status: 'processing', srcUrl: 'https://example.com/page.png' });
    const jobId = await db.translationJobs.add({ timestamp: Date.now(), status: 'queued', srcUrl: 'page.png' });
    await db.images.add({ jobId: jobId!, rawImageBlob: new NodeBlob(['image'], { type: 'image/png' }) as unknown as Blob });
    await enqueueStudioJob(jobId!);
    expect((await db.translationJobs.get(jobId))?.status).toBe('queued');
    expect(offscreenState.jobMessageCount).toBe(0);
  });
});

describe('sendMessageToOffscreen timeout', () => {
  it('rejects with a timeout error when the offscreen never responds, leaving a live document alone', async () => {
    vi.useFakeTimers();
    offscreenState.sendMessageBehavior = 'hang';
    offscreenState.pingBehavior = 'pong'; // Health probe answered: document is alive.

    const pending = sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 200);
    const expectation = expect(pending).rejects.toThrow('Message PROCESS_JOB to offscreen timed out after 200ms');
    await vi.advanceTimersByTimeAsync(500);
    await expectation;

    // A responsive document must not be torn down mid-work.
    expect(offscreenState.closedCount).toBe(0);
    expect(offscreenState.createdCount).toBe(1);
  });

  it('tears down and recreates a zombie offscreen that also fails its health probe', async () => {
    vi.useFakeTimers();
    offscreenState.sendMessageBehavior = 'hang';
    offscreenState.pingBehavior = 'hang'; // Zombie: never answers anything.

    const pending = sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 200);
    const expectation = expect(pending).rejects.toThrow('Message PROCESS_JOB to offscreen timed out after 200ms');
    // Covers the 200ms job race, the 3s health probe, and the 500ms recreate pause.
    await vi.advanceTimersByTimeAsync(5000);
    await expectation;

    expect(offscreenState.closedCount).toBe(1);
    expect(offscreenState.createdCount).toBe(2); // Initial boot + recreation.
    expect(offscreenState.hasDocument).toBe(true);
  });

  it('keeps a first-run job alive while its model download reports progress', async () => {
    vi.useFakeTimers();
    offscreenState.sendMessageBehavior = 'hang';
    offscreenState.answerAfterMs = 5 * 60 * 1000; // Far past the 60s job budget.

    const started = Date.now();
    const pending = sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 60 * 1000, {
      stallTimeoutMs: JOB_STALL_TIMEOUT_MS,
      maxTotalMs: MAX_JOB_WAIT_MS,
      // Weight downloads report progress continuously, so activity is always fresh.
      readActivityAt: () => Date.now(),
    });
    const expectation = expect(pending).resolves.toMatchObject({ status: 'success' });

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000);
    await expectation;
    expect(Date.now() - started).toBeGreaterThan(60 * 1000);
  });

  it('does not inherit the silence before it as its own stall', async () => {
    // The activity timestamp is global. A user who reads a page for a few minutes and then hits
    // translate started a job whose first wait slice already measured minutes of "no progress", so
    // it aborted in ~5s (the browser log showed 67s and 231s for jobs seconds old). Silence that
    // happened before the wait began cannot be evidence about this job.
    vi.useFakeTimers();
    offscreenState.sendMessageBehavior = 'hang';
    offscreenState.answerAfterMs = 6000;

    const pending = sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 60 * 1000, {
      stallTimeoutMs: JOB_STALL_TIMEOUT_MS,
      maxTotalMs: MAX_JOB_WAIT_MS,
      // Nothing has spoken to the background for five minutes.
      readActivityAt: () => Date.now() - 5 * 60 * 1000,
    });
    const expectation = expect(pending).resolves.toMatchObject({ status: 'success' });

    await vi.advanceTimersByTimeAsync(10_000);
    await expectation;
  });

  it('abandons a job that stops reporting progress', async () => {
    vi.useFakeTimers();
    offscreenState.sendMessageBehavior = 'hang';

    const pending = sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 60 * 1000, {
      stallTimeoutMs: 30_000,
      maxTotalMs: MAX_JOB_WAIT_MS,
      // Nothing has reported progress since the job started.
      readActivityAt: () => Date.now() - 60_000,
    });
    const expectation = expect(pending).rejects.toThrow(/made no progress/);
    await vi.advanceTimersByTimeAsync(60_000);
    await expectation;
  });

  it('caps the wait even while progress keeps arriving', async () => {
    vi.useFakeTimers();
    offscreenState.sendMessageBehavior = 'hang';

    const pending = sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 60 * 1000, {
      stallTimeoutMs: 30_000,
      maxTotalMs: 60_000,
      readActivityAt: () => Date.now(),
    });
    const expectation = expect(pending).rejects.toThrow(/wait ceiling/);
    await vi.advanceTimersByTimeAsync(120_000);
    await expectation;
  });

  it('retries while the offscreen is still booting, then succeeds', async () => {
    vi.useFakeTimers();
    offscreenState.sendMessageBehavior = 'respond-after-first';

    const pending = sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 1000);
    await vi.advanceTimersByTimeAsync(300);
    await expect(pending).resolves.toEqual({ status: 'success' });
  });

  it('retries a progress-budget wait while the offscreen is still booting, then succeeds', async () => {
    offscreenState.sendMessageBehavior = 'respond-after-first';

    const pending = sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 1000, {
      stallTimeoutMs: 30_000,
      maxTotalMs: 60_000,
      readActivityAt: () => Date.now(),
    });

    await expect(pending).resolves.toEqual({ status: 'success' });
    expect(offscreenState.jobMessageCount).toBe(2);
  });

  it('throws immediately on a non-retryable lastError during a progress-budget wait', async () => {
    offscreenState.sendMessageBehavior = 'last-error';

    await expect(
      sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 1000, {
        stallTimeoutMs: 30_000,
        maxTotalMs: 60_000,
        readActivityAt: () => Date.now(),
      })
    ).rejects.toThrow('Extension context invalidated.');
    expect(offscreenState.jobMessageCount).toBe(1);
  });

  it('throws when the offscreen returns no response during a progress-budget wait', async () => {
    offscreenState.sendMessageBehavior = 'undefined-response';

    await expect(
      sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 1000, {
        stallTimeoutMs: 30_000,
        maxTotalMs: 60_000,
        readActivityAt: () => Date.now(),
      })
    ).rejects.toThrow('Offscreen returned no response for PROCESS_JOB');
  });

  it('throws when the offscreen returns no response on the non-budget path', async () => {
    offscreenState.sendMessageBehavior = 'undefined-response';

    await expect(sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 1000))
      .rejects.toThrow('Offscreen returned no response for PROCESS_JOB');
    expect(offscreenState.jobMessageCount).toBe(1);
  });

  it('throws immediately on a non-retryable lastError on the non-budget path', async () => {
    offscreenState.sendMessageBehavior = 'last-error';

    await expect(sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 1000))
      .rejects.toThrow('Extension context invalidated.');
    expect(offscreenState.jobMessageCount).toBe(1);
  });
});

describe('stale job reclamation', () => {
  it('fails only stale in-flight jobs, notifies their tabs, and leaves live jobs untouched', async () => {
    const now = Date.now();
    const staleProcessingId = await db.translationJobs.add({
      timestamp: now - STALE_WINDOW_MS - 1000,
      status: 'processing',
      srcUrl: 'https://cdn.example.com/page_001.webp',
      tabId: 1,
    });
    const freshDownloadingId = await db.translationJobs.add({
      timestamp: now - 10_000,
      status: 'downloading',
      srcUrl: 'https://cdn.example.com/page_002.webp',
      tabId: 1,
    });
    const staleCompletedId = await db.translationJobs.add({
      timestamp: now - STALE_WINDOW_MS - 1000,
      status: 'completed',
      srcUrl: 'https://cdn.example.com/page_003.webp',
      tabId: 1,
    });
    const staleCaptureId = await db.translationJobs.add({
      timestamp: now - STALE_WINDOW_MS - 1000,
      status: 'processing',
      srcUrl: 'kites-capture:abc123',
      tabId: 2,
    });

    await reclaimStaleJobs();

    expect((await db.translationJobs.get(staleProcessingId))?.status).toBe('error');
    expect((await db.translationJobs.get(staleCaptureId))?.status).toBe('error');
    expect((await db.translationJobs.get(freshDownloadingId))?.status).toBe('downloading');
    expect((await db.translationJobs.get(staleCompletedId))?.status).toBe('completed');

    const sendMessage = vi.mocked((globalThis as any).chrome.tabs.sendMessage);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage).toHaveBeenCalledWith(1, {
      type: 'TRANSLATION_ERROR',
      payload: { originalUrl: 'https://cdn.example.com/page_001.webp', error: expect.any(String) },
    });
    expect(sendMessage).toHaveBeenCalledWith(2, {
      type: 'CAPTURE_TRANSLATION_ERROR',
      payload: { requestId: 'abc123', error: expect.any(String) },
    });
  });

  it('keeps a job whose heartbeat is current even when its row timestamp is stale', async () => {
    const now = Date.now();
    const processingId = await db.translationJobs.add({
      timestamp: now - STALE_WINDOW_MS - 1000,
      status: 'processing',
      srcUrl: 'https://cdn.example.com/page_long.webp',
      tabId: 1,
    });
    const downloadingId = await db.translationJobs.add({
      timestamp: now - STALE_WINDOW_MS - 1000,
      status: 'downloading',
      srcUrl: 'https://cdn.example.com/page_slow_fetch.webp',
      tabId: 1,
    });
    // The offscreen JOB_PROGRESS heartbeat and the pre-fetch heartbeat only reach the
    // in-memory activity map, not the row.
    noteJobActivity(processingId!, now);
    noteJobActivity(downloadingId!, now);

    await reclaimStaleJobs();

    expect((await db.translationJobs.get(processingId))?.status).toBe('processing');
    expect((await db.translationJobs.get(downloadingId))?.status).toBe('downloading');
    expect(vi.mocked((globalThis as any).chrome.tabs.sendMessage)).not.toHaveBeenCalled();
  });

  it('keeps a job whose last activity is exactly at the stale cutoff and reclaims one millisecond older', async () => {
    const fixedNow = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      await db.translationJobs.add({
        id: 8001,
        timestamp: fixedNow - STALE_WINDOW_MS,
        status: 'processing',
        srcUrl: 'https://cdn.example.com/exact-cutoff.webp',
        tabId: 1,
      });
      await db.translationJobs.add({
        id: 8002,
        timestamp: fixedNow - STALE_WINDOW_MS - 1,
        status: 'processing',
        srcUrl: 'https://cdn.example.com/past-cutoff.webp',
        tabId: 1,
      });

      await reclaimStaleJobs();

      expect((await db.translationJobs.get(8001))?.status).toBe('processing');
      expect((await db.translationJobs.get(8002))?.status).toBe('error');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('reclaims a stale job without a tab or source URL without notifying any tab', async () => {
    await db.translationJobs.add({
      id: 8003,
      timestamp: Date.now() - STALE_WINDOW_MS - 1000,
      status: 'processing',
    });

    await reclaimStaleJobs();

    expect((await db.translationJobs.get(8003))?.status).toBe('error');
    expect(vi.mocked((globalThis as any).chrome.tabs.sendMessage)).not.toHaveBeenCalled();
  });

  it('logs a database failure without throwing', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const whereSpy = vi.spyOn(db.translationJobs, 'where').mockImplementation(() => {
      throw new Error('database unavailable');
    });
    try {
      await expect(reclaimStaleJobs()).resolves.toBeUndefined();
      expect(errorSpy).toHaveBeenCalledWith('[Background] Failed to reclaim stale jobs:', expect.any(Error));
    } finally {
      whereSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('announces a reclaimed job error only once even when it is reclaimed again', async () => {
    await db.translationJobs.add({
      id: 8004,
      timestamp: Date.now() - STALE_WINDOW_MS - 1000,
      status: 'processing',
      srcUrl: 'https://cdn.example.com/announce-once.webp',
      tabId: 1,
    });

    await reclaimStaleJobs();
    await db.translationJobs.update(8004, {
      status: 'processing',
      timestamp: Date.now() - STALE_WINDOW_MS - 1000,
    });
    await reclaimStaleJobs();

    const announcements = vi
      .mocked((globalThis as any).chrome.runtime.sendMessage)
      .mock.calls.filter(([message]: [any]) => message?.type === 'JOB_STATUS_CHANGED' && message?.payload?.jobId === 8004);
    expect(announcements).toHaveLength(1);
    expect(announcements[0][0]).toEqual({
      type: 'JOB_STATUS_CHANGED',
      payload: { jobId: 8004, status: 'error' },
    });
  });
});

describe('orphaned in-flight job reset', () => {
  it('fails every in-flight job from a previous session and notifies its tab', async () => {
    const downloadingId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'downloading',
      srcUrl: 'https://cdn.example.com/page_004.webp',
      tabId: 3,
    });
    const processingId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'processing',
      srcUrl: 'https://cdn.example.com/page_005.webp',
      tabId: 4,
    });
    const queuedId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/page_006.webp',
      tabId: 4,
    });

    await resetOrphanedInFlightJobs();

    expect((await db.translationJobs.get(downloadingId))?.status).toBe('error');
    expect((await db.translationJobs.get(processingId))?.status).toBe('error');
    expect((await db.translationJobs.get(queuedId))?.status).toBe('queued');

    const sendMessage = vi.mocked((globalThis as any).chrome.tabs.sendMessage);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage).toHaveBeenCalledWith(3, {
      type: 'TRANSLATION_ERROR',
      payload: { originalUrl: 'https://cdn.example.com/page_004.webp', error: expect.any(String) },
    });
    expect(sendMessage).toHaveBeenCalledWith(4, {
      type: 'TRANSLATION_ERROR',
      payload: { originalUrl: 'https://cdn.example.com/page_005.webp', error: expect.any(String) },
    });
  });

  it('fails queued jobs too when startup recovery runs for a browser restart or extension reload', async () => {
    await db.translationJobs.add({
      id: 8110,
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/page_007.webp',
      tabId: 5,
    });
    await db.translationJobs.add({
      id: 8111,
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'local-page.png',
    });

    await resetOrphanedInFlightJobs({ includeQueued: true });

    expect((await db.translationJobs.get(8110))?.status).toBe('error');
    expect((await db.translationJobs.get(8111))?.status).toBe('error');
    const sendMessage = vi.mocked((globalThis as any).chrome.tabs.sendMessage);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(5, {
      type: 'TRANSLATION_ERROR',
      payload: {
        originalUrl: 'https://cdn.example.com/page_007.webp',
        error: 'Translation was interrupted because the extension restarted.',
      },
    });
    expect(vi.mocked((globalThis as any).chrome.runtime.sendMessage)).toHaveBeenCalledWith({
      type: 'JOB_STATUS_CHANGED',
      payload: { jobId: 8110, status: 'error' },
    });
    expect(vi.mocked((globalThis as any).chrome.runtime.sendMessage)).toHaveBeenCalledWith({
      type: 'JOB_STATUS_CHANGED',
      payload: { jobId: 8111, status: 'error' },
    });
  });

  it('frees capacity and clears the duplicate guard for queued jobs orphaned by a restart', async () => {
    for (const n of [1, 2, 3]) {
      await db.translationJobs.add({
        timestamp: Date.now(),
        status: 'queued',
        srcUrl: `https://cdn.example.com/orphan-${n}.webp`,
        tabId: 1,
      });
    }

    await resetOrphanedInFlightJobs({ includeQueued: true });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      blob: async () => new Blob(['image'], { type: 'image/png' }),
    } as Response);
    try {
      offscreenState.sendMessageBehavior = 'pong';
      expect(await queueTranslation('https://cdn.example.com/fresh.webp', 1)).toEqual({ status: 'queued' });
      expect(await queueTranslation('https://cdn.example.com/orphan-1.webp', 1)).toEqual({ status: 'queued' });
      for (const url of ['https://cdn.example.com/fresh.webp', 'https://cdn.example.com/orphan-1.webp']) {
        const row = await db.translationJobs.where('srcUrl').equals(url).first();
        expect(row?.id).toBeDefined();
        await waitForJobTerminalStatus(row!.id!);
      }
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('notifies a capture job with CAPTURE_TRANSLATION_ERROR', async () => {
    await db.translationJobs.add({
      id: 8101,
      timestamp: Date.now(),
      status: 'processing',
      srcUrl: 'kites-capture:req9',
      tabId: 7,
    });

    await resetOrphanedInFlightJobs();

    expect((await db.translationJobs.get(8101))?.status).toBe('error');
    expect(vi.mocked((globalThis as any).chrome.tabs.sendMessage)).toHaveBeenCalledWith(7, {
      type: 'CAPTURE_TRANSLATION_ERROR',
      payload: { requestId: 'req9', error: expect.any(String) },
    });
  });

  it('resets an orphaned job without a tab without notifying any tab', async () => {
    await db.translationJobs.add({
      id: 8102,
      timestamp: Date.now(),
      status: 'processing',
      srcUrl: 'https://cdn.example.com/no-tab.webp',
    });

    await resetOrphanedInFlightJobs();

    expect((await db.translationJobs.get(8102))?.status).toBe('error');
    expect(vi.mocked((globalThis as any).chrome.tabs.sendMessage)).not.toHaveBeenCalled();
  });
});

async function waitForJobTerminalStatus(jobId: number, timeoutMs = 2000): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const job = await db.translationJobs.get(jobId);
    if (job?.status === 'completed' || job?.status === 'error') {
      return job.status;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  const job = await db.translationJobs.get(jobId);
  return job?.status || 'unknown';
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start >= timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('sequential queue processing', () => {
  it('processes jobs strictly sequentially, running at most one active job in offscreen', async () => {
    offscreenState.sendMessageBehavior = 'manual';

    // Pre-seed image blob so fetch is bypassed
    const mockBlob = new Blob(['mock'], { type: 'image/png' });

    const job1Id = (await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/page_010.webp',
      tabId: 1,
    })) as number;
    await db.images.add({ jobId: job1Id, rawImageBlob: mockBlob });

    const job2Id = (await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/page_011.webp',
      tabId: 1,
    })) as number;
    await db.images.add({ jobId: job2Id, rawImageBlob: mockBlob });

    await processQueue();
    await waitFor(() => offscreenState.manualCallback !== null);
    expect((await db.translationJobs.get(job1Id))?.status).toBe('processing');
    expect((await db.translationJobs.get(job2Id))?.status).toBe('queued');
    expect(offscreenState.jobMessageCount).toBe(1);

    const respondFirst = offscreenState.manualCallback!;
    offscreenState.manualCallback = null;
    respondFirst({ status: 'success', bakedBase64: 'data:image/png;base64,mock' });

    await waitFor(() => offscreenState.manualCallback !== null);
    expect((await db.translationJobs.get(job1Id))?.status).toBe('completed');
    expect((await db.translationJobs.get(job2Id))?.status).toBe('processing');
    expect(offscreenState.jobMessageCount).toBe(2);

    const respondSecond = offscreenState.manualCallback!;
    offscreenState.manualCallback = null;
    respondSecond({ status: 'success', bakedBase64: 'data:image/png;base64,mock' });

    expect(await waitForJobTerminalStatus(job1Id)).toBe('completed');
    expect(await waitForJobTerminalStatus(job2Id)).toBe('completed');
    const dispatchedJobIds = vi
      .mocked((globalThis as any).chrome.runtime.sendMessage)
      .mock.calls.filter(([message]: [any]) => message?.type === 'PROCESS_JOB')
      .map(([message]: [any]) => message.payload.jobId);
    expect(dispatchedJobIds).toEqual([job1Id, job2Id]);
  });
});

describe('WebGPU crash recovery', () => {
  it('recreates offscreen document on WebGPU kernel error, notifies tab, and processes next job cleanly', async () => {
    const mockBlob = new Blob(['mock'], { type: 'image/png' });

    // Job 1 will fail with WebGPU recursive kernel error
    const job1Id = (await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/page_fail.webp',
      tabId: 10,
    })) as number;
    await db.images.add({ jobId: job1Id, rawImageBlob: mockBlob });

    // Job 2 is queued waiting
    const job2Id = (await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/page_succeed.webp',
      tabId: 10,
    })) as number;
    await db.images.add({ jobId: job2Id, rawImageBlob: mockBlob });

    // Set offscreen to crash on job 1, but succeed on job 2
    offscreenState.sendMessageBehavior = 'gpu-crash';
    offscreenState.customError = 'Error: kernel "[Transpose] Transpose" is not allowed to be called recursively';

    // Start processing
    await processQueue();

    // Wait for job 1 to hit the error handler
    const status1 = await waitForJobTerminalStatus(job1Id);
    expect(status1).toBe('error');

    // Tab 10 must have received TRANSLATION_ERROR
    const sendMessage = vi.mocked((globalThis as any).chrome.tabs.sendMessage);
    expect(sendMessage).toHaveBeenCalledWith(10, {
      type: 'TRANSLATION_ERROR',
      payload: {
        originalUrl: 'https://cdn.example.com/page_fail.webp',
        error: expect.stringContaining('recursively'),
      },
    });

    // Wait for offscreen document to finish clean recreation (has 500ms delay)
    const startRecreate = Date.now();
    while (offscreenState.createdCount < 2 && Date.now() - startRecreate < 2000) {
      await new Promise((r) => setTimeout(r, 20));
    }

    // Offscreen document must have been closed and recreated
    expect(offscreenState.closedCount).toBeGreaterThanOrEqual(1);
    expect(offscreenState.createdCount).toBeGreaterThanOrEqual(2);

    // Switch offscreen back to healthy for job 2
    offscreenState.sendMessageBehavior = 'pong';
    // Trigger queue for job 2 (in case it was waiting during recreation)
    await processQueue();

    const status2 = await waitForJobTerminalStatus(job2Id);
    expect(status2).toBe('completed');
  });

  it('keeps a live offscreen document when a job merely ran out of budget', async () => {
    const mockBlob = new Blob(['mock'], { type: 'image/png' });
    const jobId = (await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/page_slow.webp',
      tabId: 11,
    })) as number;
    await db.images.add({ jobId, rawImageBlob: mockBlob });

    // The document answers its ping, so it is alive: only the wait budget was exceeded.
    offscreenState.sendMessageBehavior = 'gpu-crash';
    offscreenState.pingBehavior = 'pong';
    offscreenState.customError = 'Message PROCESS_JOB to offscreen timed out after 60000ms';

    await processQueue();
    expect(await waitForJobTerminalStatus(jobId)).toBe('error');

    // Tearing it down here would discard a partially downloaded model and restart the download.
    expect(offscreenState.closedCount).toBe(0);
  });
});

describe('processImageTranslation delivery and recovery', () => {
  it('delivers a completed capture job with CAPTURE_TRANSLATED', async () => {
    offscreenState.sendMessageBehavior = 'pong';
    const jobId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'kites-capture:req1',
      tabId: 5,
    });
    await db.images.add({ jobId: jobId!, rawImageBlob: new NodeBlob(['image'], { type: 'image/png' }) as unknown as Blob });

    await processQueue();

    expect(await waitForJobTerminalStatus(jobId!)).toBe('completed');
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(5, {
      type: 'CAPTURE_TRANSLATED',
      payload: { requestId: 'req1', jobId, bakedBase64: 'data:image/png;base64,mock' },
    });
  });

  it('delivers a failed capture job with CAPTURE_TRANSLATION_ERROR', async () => {
    offscreenState.sendMessageBehavior = 'gpu-crash';
    offscreenState.customError = 'plain pipeline failure';
    const jobId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'kites-capture:req2',
      tabId: 6,
    });
    await db.images.add({ jobId: jobId!, rawImageBlob: new NodeBlob(['image'], { type: 'image/png' }) as unknown as Blob });

    await processQueue();

    expect(await waitForJobTerminalStatus(jobId!)).toBe('error');
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(6, {
      type: 'CAPTURE_TRANSLATION_ERROR',
      payload: { requestId: 'req2', error: 'plain pipeline failure' },
    });
  });

  it('does not recreate the offscreen document for a non-GPU error', async () => {
    offscreenState.sendMessageBehavior = 'gpu-crash';
    offscreenState.customError = 'plain failure';
    const jobId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/plain-error.webp',
      tabId: 14,
    });
    await db.images.add({ jobId: jobId!, rawImageBlob: new NodeBlob(['image'], { type: 'image/png' }) as unknown as Blob });

    await processQueue();

    expect(await waitForJobTerminalStatus(jobId!)).toBe('error');
    expect(offscreenState.closedCount).toBe(0);
    expect(offscreenState.createdCount).toBe(1);
  });

  it('marks a job error and notifies the tab when the image fetch returns a non-OK response', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 404 } as Response);
    try {
      const jobId = await db.translationJobs.add({
        timestamp: Date.now(),
        status: 'queued',
        srcUrl: 'https://cdn.example.com/missing.webp',
        tabId: 15,
      });

      await processQueue();

      expect(await waitForJobTerminalStatus(jobId!)).toBe('error');
      expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(15, {
        type: 'TRANSLATION_ERROR',
        payload: { originalUrl: 'https://cdn.example.com/missing.webp', error: 'HTTP error! status: 404' },
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('uses the default error message when the offscreen error response has no error text', async () => {
    offscreenState.sendMessageBehavior = 'error-empty';
    const jobId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/empty-error.webp',
      tabId: 16,
    });
    await db.images.add({ jobId: jobId!, rawImageBlob: new NodeBlob(['image'], { type: 'image/png' }) as unknown as Blob });

    await processQueue();

    expect(await waitForJobTerminalStatus(jobId!)).toBe('error');
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(16, {
      type: 'TRANSLATION_ERROR',
      payload: { originalUrl: 'https://cdn.example.com/empty-error.webp', error: 'Offscreen translation pipeline failed' },
    });
    await waitFor(() => offscreenState.createdCount >= 2);
  });

  it('delivers the stored page when a stalled wait finds the job already completed', async () => {
    offscreenState.sendMessageBehavior = 'complete-then-stall-error';
    const jobId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/recovered.webp',
      tabId: 17,
    });
    await db.images.add({
      jobId: jobId!,
      rawImageBlob: new NodeBlob(['image'], { type: 'image/png' }) as unknown as Blob,
      bakedImageBlob: new NodeBlob(['baked'], { type: 'image/png' }) as unknown as Blob,
    });
    (globalThis as any).__kitesOnStallError = async () => {
      await db.translationJobs.update(jobId!, { status: 'completed' });
    };

    await processQueue();

    await waitFor(() =>
      vi.mocked(chrome.tabs.sendMessage).mock.calls.some(
        ([tabId, message]: any[]) => tabId === 17 && message?.type === 'IMAGE_TRANSLATED'
      )
    );
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(17, {
      type: 'IMAGE_TRANSLATED',
      payload: {
        jobId,
        originalUrl: 'https://cdn.example.com/recovered.webp',
        bakedBase64: expect.stringMatching(/^data:image\/png;base64,/),
      },
    });
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalledWith(
      17,
      expect.objectContaining({ type: 'TRANSLATION_ERROR' })
    );
    expect((await db.translationJobs.get(jobId!))?.status).toBe('completed');
  });
});

describe('processQueue guards', () => {
  it('does nothing when the queue is empty', async () => {
    await expect(processQueue()).resolves.toBeUndefined();
    expect(offscreenState.jobMessageCount).toBe(0);
    expect(
      vi.mocked(chrome.runtime.sendMessage).mock.calls.some(([message]: any[]) => message?.type === 'PROCESS_JOB')
    ).toBe(false);
  });

  it('ignores a re-entrant call while the first call is still running', async () => {
    offscreenState.sendMessageBehavior = 'manual';
    const jobId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/reentrant.webp',
      tabId: 18,
    });
    await db.images.add({ jobId: jobId!, rawImageBlob: new NodeBlob(['image'], { type: 'image/png' }) as unknown as Blob });

    const first = processQueue();
    const second = processQueue();
    await Promise.all([first, second]);
    await waitFor(() => offscreenState.manualCallback !== null);

    expect((await db.translationJobs.get(jobId!))?.status).toBe('processing');
    expect(offscreenState.jobMessageCount).toBe(1);

    const respond = offscreenState.manualCallback!;
    offscreenState.manualCallback = null;
    respond({ status: 'success', bakedBase64: 'data:image/png;base64,mock' });
    expect(await waitForJobTerminalStatus(jobId!)).toBe('completed');
  });

  it('logs a database failure without throwing', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const whereSpy = vi.spyOn(db.translationJobs, 'where').mockImplementation(() => {
      throw new Error('db down');
    });
    try {
      await expect(processQueue()).resolves.toBeUndefined();
      expect(errorSpy).toHaveBeenCalledWith('[Background] Error inside processQueue loop:', expect.any(Error));
    } finally {
      whereSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});

describe('queue capacity limit', () => {
  it('rejects additional requests when the queue reaches configured maximum capacity', async () => {
    // Set popupState concurrency to 2
    (globalThis as any).chrome.storage.local.get.mockResolvedValueOnce({
      popupState: { concurrency: 2 },
    });

    // Seed 1 active job to keep the offscreen pipeline busy so queued jobs are not drained
    await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'processing',
      srcUrl: 'https://cdn.example.com/active.webp',
      tabId: 1,
    });

    // Seed 2 queued jobs
    await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/q1.webp',
      tabId: 1,
    });
    await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/q2.webp',
      tabId: 1,
    });

    // Try to queue a 3rd job
    await queueTranslation('https://cdn.example.com/q3.webp', 1);

    // 3rd job must not be added to the queue
    const count = await db.translationJobs.where('srcUrl').equals('https://cdn.example.com/q3.webp').count();
    expect(count).toBe(0);

    // Tab should receive TRANSLATION_ERROR explaining queue is full
    const sendMessage = vi.mocked((globalThis as any).chrome.tabs.sendMessage);
    expect(sendMessage).toHaveBeenCalledWith(1, {
      type: 'TRANSLATION_ERROR',
      payload: {
        originalUrl: 'https://cdn.example.com/q3.webp',
        error: expect.stringContaining('full'),
      },
    });
  });

  it('never re-queues a duplicate while the existing job is only queued, however long it has waited', async () => {
    // A queued job can legitimately wait minutes behind an active job (e.g. a
    // first-run model download); the duplicate guard must not treat its age as
    // staleness and insert a second pipeline run for the same URL.
    offscreenState.sendMessageBehavior = 'pong';
    const queuedId = (await db.translationJobs.add({
      timestamp: Date.now() - 10 * 60 * 1000,
      status: 'queued',
      srcUrl: 'https://cdn.example.com/waiting.webp',
      tabId: 1,
    }))!;
    await db.images.add({ jobId: queuedId, rawImageBlob: new Blob(['image'], { type: 'image/png' }) });

    const admission = await queueTranslation('https://cdn.example.com/waiting.webp', 1);

    expect(admission).toEqual({ status: 'duplicate' });
    const count = await db.translationJobs
      .where('srcUrl')
      .equals('https://cdn.example.com/waiting.webp')
      .count();
    expect(count).toBe(1);
    // The duplicate request kicks the queue, so a queued row without an active owner drains.
    expect(await waitForJobTerminalStatus(queuedId)).toBe('completed');
  });

  it('drains queued rows left without an active owner when a request is rejected at capacity', async () => {
    (chrome.storage.local.get as any).mockResolvedValueOnce({ popupState: { concurrency: 1 } });
    offscreenState.sendMessageBehavior = 'pong';
    const queuedId = (await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/orphaned-queued.webp',
      tabId: 1,
    }))!;
    await db.images.add({ jobId: queuedId, rawImageBlob: new Blob(['image'], { type: 'image/png' }) });

    const admission = await queueTranslation('https://cdn.example.com/rejected.webp', 1);

    expect(admission).toEqual({ status: 'rejected', reason: expect.stringContaining('full') });
    expect(await waitForJobTerminalStatus(queuedId)).toBe('completed');
  });
});

describe('queueTranslation admission', () => {
  it('re-queues a stale in-flight job for the same URL', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      blob: async () => new Blob(['image'], { type: 'image/png' }),
    } as Response);
    try {
      offscreenState.sendMessageBehavior = 'pong';
      const url = 'https://cdn.example.com/stale.webp';
      const staleId = await db.translationJobs.add({
        timestamp: Date.now() - 3 * 60 * 1000,
        status: 'processing',
        srcUrl: url,
        tabId: 1,
      });

      const admission = await queueTranslation(url, 1);

      expect(admission).toEqual({ status: 'queued' });
      const rows = await db.translationJobs.where('srcUrl').equals(url).toArray();
      expect(rows).toHaveLength(2);
      const newJob = rows.find((row) => row.id !== staleId)!;
      expect(await waitForJobTerminalStatus(newJob.id!)).toBe('completed');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns duplicate without adding a row while a fresh job is processing', async () => {
    const url = 'https://cdn.example.com/fresh.webp';
    await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'processing',
      srcUrl: url,
      tabId: 1,
    });

    const admission = await queueTranslation(url, 1);

    expect(admission).toEqual({ status: 'duplicate' });
    expect(await db.translationJobs.where('srcUrl').equals(url).count()).toBe(1);
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalledWith(
      1,
      expect.objectContaining({ type: 'TRANSLATION_STARTED' })
    );
  });

  it('treats a current activity heartbeat as liveness for a job whose row timestamp is stale', async () => {
    const url = 'https://cdn.example.com/heartbeat.webp';
    const processingId = (await db.translationJobs.add({
      timestamp: Date.now() - 3 * 60 * 1000,
      status: 'processing',
      srcUrl: url,
      tabId: 1,
    }))!;
    noteJobActivity(processingId, Date.now());
    try {
      const admission = await queueTranslation(url, 1);

      expect(admission).toEqual({ status: 'duplicate' });
      expect(await db.translationJobs.where('srcUrl').equals(url).count()).toBe(1);
    } finally {
      forgetJobActivity(processingId);
    }
  });

  it('re-queues a job when both its row timestamp and its heartbeat are past the stale window', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      blob: async () => new Blob(['image'], { type: 'image/png' }),
    } as Response);
    const url = 'https://cdn.example.com/expired-heartbeat.webp';
    const processingId = (await db.translationJobs.add({
      timestamp: Date.now() - 3 * 60 * 1000,
      status: 'processing',
      srcUrl: url,
      tabId: 1,
    }))!;
    noteJobActivity(processingId, Date.now() - 3 * 60 * 1000);
    try {
      offscreenState.sendMessageBehavior = 'pong';

      const admission = await queueTranslation(url, 1);

      expect(admission).toEqual({ status: 'queued' });
      const rows = await db.translationJobs.where('srcUrl').equals(url).toArray();
      expect(rows).toHaveLength(2);
      const newJob = rows.find((row) => row.id !== processingId)!;
      expect(await waitForJobTerminalStatus(newJob.id!)).toBe('completed');
    } finally {
      forgetJobActivity(processingId);
      fetchSpy.mockRestore();
    }
  });

  it('admits a batch request above the interactive capacity up to the batch cap', async () => {
    (chrome.storage.local.get as any).mockResolvedValueOnce({ popupState: { concurrency: 1 } });
    await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'processing',
      srcUrl: 'https://cdn.example.com/active.webp',
      tabId: 1,
    });
    await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/q1.webp',
      tabId: 1,
    });

    const admission = await queueTranslation('https://cdn.example.com/batch.webp', 1, true);

    expect(admission).toEqual({ status: 'queued' });
    expect(
      await db.translationJobs.where('srcUrl').equals('https://cdn.example.com/batch.webp').count()
    ).toBe(1);
  });

  it('rejects a request at capacity without notifying any tab when no tabId is given', async () => {
    (chrome.storage.local.get as any).mockResolvedValueOnce({ popupState: { concurrency: 1 } });
    await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'processing',
      srcUrl: 'https://cdn.example.com/active.webp',
      tabId: 1,
    });
    await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: 'https://cdn.example.com/q1.webp',
      tabId: 1,
    });

    const admission = await queueTranslation('https://cdn.example.com/rejected.webp');

    expect(admission).toEqual({ status: 'rejected', reason: expect.stringContaining('full') });
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  });

  it('stores an empty source URL as queued and never dispatches it to offscreen', async () => {
    const admission = await queueTranslation('', 1);

    expect(admission).toEqual({ status: 'queued' });
    const rows = await db.translationJobs.where('srcUrl').equals('').toArray();
    expect(rows).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 50));
    expect(offscreenState.jobMessageCount).toBe(0);
    expect((await db.translationJobs.get(rows[0].id!))?.status).toBe('queued');
  });
});

describe('context menu Translate Image', () => {
  it('queues right-click translations even when the floating button is hidden and notifies the tab', async () => {
    (chrome.storage.local.get as any).mockResolvedValueOnce({
      [STORAGE_KEYS.POPUP_STATE]: { ...DEFAULT_POPUP_STATE, showTranslateButton: false },
    });
    const handler = offscreenState.contextMenuClickHandler;
    expect(handler).toBeTypeOf('function');

    await handler!(
      { menuItemId: 'translate-image', srcUrl: 'https://cdn.example.com/context-menu.webp' },
      { id: 1 }
    );

    const job = await db.translationJobs
      .where('srcUrl')
      .equals('https://cdn.example.com/context-menu.webp')
      .first();
    expect(job?.status).toBe('queued');
    expect(job?.tabId).toBe(1);
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(1, {
      type: 'TRANSLATION_STARTED',
      payload: { originalUrl: 'https://cdn.example.com/context-menu.webp' },
    });
  });

  it.each([
    ['batch', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
      try {
        await queueTranslation('https://cdn.example.com/batch.webp', 1, true);
        const job = await db.translationJobs
          .where('srcUrl')
          .equals('https://cdn.example.com/batch.webp')
          .first();
        await waitForJobTerminalStatus(job!.id!);
      } finally {
        fetchSpy.mockRestore();
      }
    }],
    ['rejected', async () => {
      (chrome.storage.local.get as any).mockResolvedValueOnce({ popupState: { concurrency: 1 } });
      await db.translationJobs.add({
        timestamp: Date.now(),
        status: 'processing',
        srcUrl: 'https://cdn.example.com/active.webp',
        tabId: 1,
      });
      await db.translationJobs.add({
        timestamp: Date.now(),
        status: 'queued',
        srcUrl: 'https://cdn.example.com/q1.webp',
        tabId: 1,
      });
      await queueTranslation('https://cdn.example.com/rejected.webp', 1);
    }],
  ])('does not notify the tab for a %s queue admission', async (_label, admit) => {
    await admit();
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalledWith(
      1,
      expect.objectContaining({ type: 'TRANSLATION_STARTED' })
    );
  });

  it('ignores a translate-image click when the extension is disabled', async () => {
    (chrome.storage.local.get as any).mockResolvedValueOnce({
      [STORAGE_KEYS.POPUP_STATE]: { ...DEFAULT_POPUP_STATE, isExtensionEnabled: false },
    });

    await offscreenState.contextMenuClickHandler!(
      { menuItemId: 'translate-image', srcUrl: 'https://cdn.example.com/disabled.webp' },
      { id: 1, url: 'https://example.com/page' }
    );

    expect(await db.translationJobs.count()).toBe(0);
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  });

  it('ignores a translate-image click on a disabled domain', async () => {
    (chrome.storage.local.get as any).mockResolvedValueOnce({
      [STORAGE_KEYS.POPUP_STATE]: { ...DEFAULT_POPUP_STATE, disabledDomains: ['example.com'] },
    });

    await offscreenState.contextMenuClickHandler!(
      { menuItemId: 'translate-image', srcUrl: 'https://cdn.example.com/blocked.webp' },
      { id: 1, url: 'https://example.com/page' }
    );

    expect(await db.translationJobs.count()).toBe(0);
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  });

  it('sends START_AREA_SELECTION for the translate-area menu item', async () => {
    (chrome.storage.local.get as any).mockResolvedValueOnce({});

    await offscreenState.contextMenuClickHandler!(
      { menuItemId: 'translate-area' },
      { id: 9, url: 'https://example.com/page' }
    );

    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      9,
      { type: 'START_AREA_SELECTION' },
      { frameId: 0 }
    );
  });

  it('ignores a translate-image click without a source URL', async () => {
    await offscreenState.contextMenuClickHandler!(
      { menuItemId: 'translate-image' },
      { id: 1, url: 'https://example.com/page' }
    );

    expect(await db.translationJobs.count()).toBe(0);
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  });
});

describe('per-job progress budget', () => {
  it("keeps another job's progress out of this job's wait", async () => {
    // Progress is recorded per job. Without that, a busy job B kept a dead job A alive until the
    // overall ceiling, which is the mirror image of the false stall.
    vi.useFakeTimers();
    offscreenState.sendMessageBehavior = 'hang';
    noteJobActivity(1, Date.now() - 5 * 60 * 1000);

    const pending = sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 1 } }, 60 * 1000, {
      stallTimeoutMs: JOB_STALL_TIMEOUT_MS,
      maxTotalMs: MAX_JOB_WAIT_MS,
      readActivityAt: () => jobActivityAtFor(1),
    });

    // Job 2 chatters throughout through the per-job path.
    const churn = setInterval(() => {
      noteJobActivity(2);
    }, 5000);

    const expectation = expect(pending).rejects.toThrow(/made no progress/);
    await vi.advanceTimersByTimeAsync(90_000);
    clearInterval(churn);
    await expectation;
  });

  it('keeps a job alive for as long as it reports its own progress', async () => {
    vi.useFakeTimers();
    offscreenState.sendMessageBehavior = 'hang';
    noteJobActivity(7);

    const pending = sendMessageToOffscreen({ type: 'PROCESS_JOB', payload: { jobId: 7 } }, 60 * 1000, {
      stallTimeoutMs: JOB_STALL_TIMEOUT_MS,
      maxTotalMs: MAX_JOB_WAIT_MS,
      readActivityAt: () => jobActivityAtFor(7),
    });

    // What the offscreen heartbeat does every 20s while the pipeline works.
    const heartbeat = setInterval(() => noteJobActivity(7), 20_000);
    const expectation = expect(pending).rejects.toThrow(/wait ceiling/);
    await vi.advanceTimersByTimeAsync(MAX_JOB_WAIT_MS + 10_000);
    clearInterval(heartbeat);
    await expectation;
  });
});
