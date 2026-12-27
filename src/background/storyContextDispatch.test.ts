import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dispatchState = vi.hoisted(() => {
  const state = {
    popupState: undefined as any,
    offscreenMessages: [] as any[],
    onMessageHandler: null as null | ((message: any, sender: any, sendResponse: (response: any) => void) => any),
    reset(): void {
      state.popupState = undefined;
      state.offscreenMessages = [];
    },
  };
  const stubListener = { addListener: vi.fn() };
  (globalThis as any).chrome = {
    ...((globalThis as any).chrome || {}),
    contextMenus: {
      removeAll: vi.fn((cb?: () => void) => cb?.()),
      create: vi.fn(),
      onClicked: stubListener,
    },
    storage: {
      local: {
        get: vi.fn(async (keys?: any) => {
          if (keys === 'popupState') return { popupState: state.popupState };
          return {};
        }),
        set: vi.fn(async () => undefined),
      },
    },
    tabs: {
      sendMessage: vi.fn(() => Promise.resolve()),
      get: vi.fn(async () => ({ url: 'https://example.com' })),
    },
    offscreen: {
      Reason: { WORKERS: 'WORKERS' },
      hasDocument: vi.fn(async () => false),
      createDocument: vi.fn(async () => undefined),
      closeDocument: vi.fn(async () => undefined),
    },
    runtime: {
      ...((globalThis as any).chrome?.runtime ?? {}),
      onMessage: {
        addListener: vi.fn((handler: any) => {
          state.onMessageHandler = handler;
        }),
      },
      onStartup: stubListener,
      onInstalled: stubListener,
      sendMessage: vi.fn((message: any, callback?: (response: any) => void) => {
        if (message?.target === 'offscreen') {
          state.offscreenMessages.push(message);
          callback?.({ status: 'success', bakedBase64: 'data:image/png;base64,mock' });
          delete (globalThis as any).chrome.runtime.lastError;
          return;
        }
        callback?.({});
      }),
    },
  };
  return state;
});

import { enqueueStudioJob } from './index';
import { db } from '../db';
import { DEFAULT_POPUP_STATE, type PopupState } from '../shared/types';

const NOW = 1729800000000;

/**
 * Clears every Kites table so each test starts from an empty queue.
 *
 * @returns Resolves once all tables are cleared.
 */
async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

/**
 * Builds popup state with the supplied engine waterfall and custom APIs.
 *
 * @param activeEngineId - Primary engine id.
 * @param fallbackChain - Ordered fallback engine ids.
 * @param customApis - Saved custom API configurations.
 * @returns Popup state fixture.
 */
function popupState(
  activeEngineId: string,
  fallbackChain: string[] = [],
  customApis: PopupState['customApis'] = [],
): PopupState {
  return { ...DEFAULT_POPUP_STATE, activeEngineId, fallbackChain, customApis };
}

/**
 * Waits until a job reaches a terminal status.
 *
 * @param jobId - Job to poll.
 * @param timeoutMs - Maximum wait.
 * @returns Terminal status or the last observed status.
 */
async function waitForJobTerminalStatus(jobId: number, timeoutMs = 2000): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const job = await db.translationJobs.get(jobId);
    if (job?.status === 'completed' || job?.status === 'error') return job.status;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return (await db.translationJobs.get(jobId))?.status ?? 'unknown';
}

/**
 * Seeds a project with one completed page and one queued page carrying an uploaded image.
 *
 * @returns Project id and the queued job id.
 */
async function seedProjectWithQueuedPage(): Promise<{ folderId: number; jobId: number }> {
  const folderId = (await db.projectFolders.add({
    title: 'Chapter 1',
    timestamp: NOW,
    isFavorite: false,
    storyContext: 'Hero is a knight.',
  }))!;
  const completedJobId = (await db.translationJobs.add({
    timestamp: NOW,
    completedAt: NOW,
    status: 'completed',
    folderId,
    projectOrder: 0,
  }))!;
  const completedImageId = (await db.images.add({
    jobId: completedJobId,
    rawImageBlob: new NodeBlob(['raw']) as unknown as Blob,
  }))!;
  await db.textBlocks.add({
    imageId: completedImageId,
    originalText: 'source',
    translatedText: 'Earlier dialogue.',
    posX: 0,
    posY: 0,
    width: 10,
    height: 10,
    fontSize: 12,
    fontFamily: 'sans-serif',
    color: '#000000',
  });
  const jobId = (await db.translationJobs.add({
    timestamp: NOW + 1,
    status: 'queued',
    srcUrl: 'local-page.png',
    folderId,
    projectOrder: 1,
  }))!;
  await db.images.add({
    jobId,
    rawImageBlob: new NodeBlob(['image']) as unknown as Blob,
  });
  return { folderId, jobId };
}

/**
 * Dispatches a background-addressed message through the captured listener.
 *
 * @param message - Message to send.
 * @returns The response sent by the background.
 */
function dispatchMessage(message: any): Promise<any> {
  return new Promise((resolve) => {
    const handler = dispatchState.onMessageHandler;
    if (!handler) throw new Error('Background message listener was not registered.');
    handler(message, {}, resolve);
  });
}

beforeEach(async () => {
  dispatchState.reset();
  vi.clearAllMocks();
  await clearDatabase();
});

afterEach(async () => {
  await clearDatabase();
});

describe('background story-context dispatch', () => {
  it('includes resolved project story context in PROCESS_JOB for an opted-in Custom API', async () => {
    dispatchState.popupState = popupState('api-1', [], [
      { id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: true },
    ]);
    const { jobId } = await seedProjectWithQueuedPage();

    await enqueueStudioJob(jobId);
    expect(await waitForJobTerminalStatus(jobId)).toBe('completed');

    const processJob = dispatchState.offscreenMessages.find((message) => message.type === 'PROCESS_JOB');
    expect(processJob).toBeDefined();
    expect(processJob.payload.storyContext).toEqual({
      manualNote: 'Hero is a knight.',
      previousPages: [{ page: 1, lines: ['Earlier dialogue.'] }],
    });
  });

  it('skips story-context resolution when no engine in the waterfall supports it', async () => {
    dispatchState.popupState = popupState('gg-translate', [], [
      { id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: true },
    ]);
    const { jobId } = await seedProjectWithQueuedPage();

    await enqueueStudioJob(jobId);
    expect(await waitForJobTerminalStatus(jobId)).toBe('completed');

    const processJob = dispatchState.offscreenMessages.find((message) => message.type === 'PROCESS_JOB');
    expect(processJob).toBeDefined();
    expect(processJob.payload).not.toHaveProperty('storyContext');
  });

  it('enriches a forwarded STUDIO_OCR payload with project story context', async () => {
    dispatchState.popupState = popupState('gg-translate', [], [
      { id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: true },
    ]);
    const { folderId, jobId } = await seedProjectWithQueuedPage();
    await db.translationJobs.update(jobId, { status: 'completed' });

    const response = await dispatchMessage({
      type: 'STUDIO_OCR',
      target: 'background',
      source: 'studio',
      request: true,
      payload: {
        projectId: folderId,
        jobId,
        translationEngineId: 'api-1',
        imagePatchBase64: 'data:image/png;base64,source',
      },
    });

    expect(response).toEqual({ status: 'success', bakedBase64: 'data:image/png;base64,mock' });
    const forwarded = dispatchState.offscreenMessages.find((message) => message.type === 'STUDIO_OCR');
    expect(forwarded).toBeDefined();
    expect(forwarded.payload.storyContext).toEqual({
      manualNote: 'Hero is a knight.',
      previousPages: [{ page: 1, lines: ['Earlier dialogue.'] }],
    });
  });

  it('forwards STUDIO_OCR unchanged when the effective Studio engine does not support story context', async () => {
    dispatchState.popupState = popupState('gg-translate', [], [
      { id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: true },
    ]);
    const { folderId, jobId } = await seedProjectWithQueuedPage();
    await db.translationJobs.update(jobId, { status: 'completed' });

    await dispatchMessage({
      type: 'STUDIO_OCR',
      target: 'background',
      source: 'studio',
      request: true,
      payload: {
        projectId: folderId,
        jobId,
        translationEngineId: 'gg-translate',
        imagePatchBase64: 'data:image/png;base64,source',
      },
    });

    const forwarded = dispatchState.offscreenMessages.find((message) => message.type === 'STUDIO_OCR');
    expect(forwarded).toBeDefined();
    expect(forwarded.payload).not.toHaveProperty('storyContext');
  });
});
