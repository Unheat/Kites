import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dispatchState = vi.hoisted(() => {
  const state = {
    popupState: undefined as any,
    offscreenMessages: [] as any[],
    sessionStore: new Map<string, unknown>(),
    tabUrl: 'https://example.com',
    contextMenuClickHandler: null as null | ((info: any, tab?: any) => Promise<void> | void),
    onMessageHandler: null as null | ((message: any, sender: any, sendResponse: (response: any) => void) => any),
    reset(): void {
      state.popupState = undefined;
      state.offscreenMessages = [];
      state.sessionStore.clear();
      state.tabUrl = 'https://example.com';
    },
  };
  const stubListener = { addListener: vi.fn() };
  (globalThis as any).chrome = {
    ...((globalThis as any).chrome || {}),
    contextMenus: {
      removeAll: vi.fn((cb?: () => void) => cb?.()),
      create: vi.fn(),
      onClicked: {
        addListener: vi.fn((handler: (info: any, tab?: any) => Promise<void> | void) => {
          state.contextMenuClickHandler = handler;
        }),
      },
    },
    storage: {
      local: {
        get: vi.fn(async (keys?: any) => {
          if (keys === 'popupState') return { popupState: state.popupState };
          return {};
        }),
        set: vi.fn(async () => undefined),
      },
      session: {
        get: vi.fn(async (key: string) => ({ [key]: state.sessionStore.get(key) })),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) state.sessionStore.set(key, value);
        }),
      },
    },
    tabs: {
      sendMessage: vi.fn(() => Promise.resolve()),
      get: vi.fn(async () => ({ url: state.tabUrl })),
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
import { buildStoryContextKey } from '../shared/storyContext';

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
  return { ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: true, activeEngineId, fallbackChain, customApis };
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
function dispatchMessage(message: any, sender: any = {}): Promise<any> {
  return new Promise((resolve) => {
    const handler = dispatchState.onMessageHandler;
    if (!handler) throw new Error('Background message listener was not registered.');
    handler(message, sender, resolve);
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

describe('background live chapter story-context wiring', () => {
  const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'auto', 'en')!;

  it('captures chapterScopeKey and chapterPageIndex on TRANSLATE_IMAGE and BATCH_QUEUE_TRANSLATIONS', async () => {
    dispatchState.popupState = popupState('api-1', [], [
      { id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: true },
    ]);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));

    await dispatchMessage({
      type: 'TRANSLATE_IMAGE',
      url: 'https://cdn.example.com/single.png',
      pageIndex: 2,
    }, { tab: { id: 3, url: 'https://example.com/chapter-1' } });
    const single = await db.translationJobs.where('srcUrl').equals('https://cdn.example.com/single.png').first();
    expect(single?.chapterScopeKey).toBe(scopeKey);
    expect(single?.chapterPageIndex).toBe(2);

    dispatchState.tabUrl = 'https://example.com/chapter-1';
    await dispatchMessage({
      type: 'BATCH_QUEUE_TRANSLATIONS',
      tabId: 3,
      payload: {
        urls: ['https://cdn.example.com/batch-1.png', 'https://cdn.example.com/batch-2.png'],
        pages: [
          { url: 'https://cdn.example.com/batch-1.png', pageIndex: 3 },
          { url: 'https://cdn.example.com/batch-2.png', pageIndex: 4 },
        ],
      },
    });
    const batchOne = await db.translationJobs.where('srcUrl').equals('https://cdn.example.com/batch-1.png').first();
    const batchTwo = await db.translationJobs.where('srcUrl').equals('https://cdn.example.com/batch-2.png').first();
    expect(batchOne?.chapterScopeKey).toBe(scopeKey);
    expect(batchOne?.chapterPageIndex).toBe(3);
    expect(batchTwo?.chapterScopeKey).toBe(scopeKey);
    expect(batchTwo?.chapterPageIndex).toBe(4);
    fetchSpy.mockRestore();
  });

  it('includes live chapter story context in PROCESS_JOB', async () => {
    dispatchState.popupState = popupState('api-1', [], [
      { id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: true },
    ]);
    dispatchState.sessionStore.set('kites_story_context_session', {
      [scopeKey]: { note: 'Hero is a knight.', updatedAt: NOW, source: 'manual' },
    });
    const completedJobId = (await db.translationJobs.add({
      timestamp: NOW,
      completedAt: NOW,
      status: 'completed',
      chapterScopeKey: scopeKey,
      chapterPageIndex: 1,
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
      srcUrl: 'live-page.png',
      chapterScopeKey: scopeKey,
      chapterPageIndex: 2,
    }))!;
    await db.images.add({
      jobId,
      rawImageBlob: new NodeBlob(['image']) as unknown as Blob,
    });

    await enqueueStudioJob(jobId);
    expect(await waitForJobTerminalStatus(jobId)).toBe('completed');

    const processJob = dispatchState.offscreenMessages.find((message) => message.type === 'PROCESS_JOB');
    expect(processJob).toBeDefined();
    expect(processJob.payload.storyContext).toEqual({
      manualNote: 'Hero is a knight.',
      previousPages: [{ page: 1, lines: ['Earlier dialogue.'] }],
    });
  });

  it('appends context-menu selections to the live chapter note', async () => {
    dispatchState.popupState = popupState('api-1', [], [
      { id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: true },
    ]);
    dispatchState.sessionStore.set('kites_story_context_session', {
      [scopeKey]: { note: 'Hero is a knight.', updatedAt: NOW, source: 'manual' },
    });

    await dispatchState.contextMenuClickHandler?.(
      { menuItemId: 'add-to-story-context', selectionText: 'Captain Aoi is her teacher.' },
      { id: 3, url: 'https://example.com/chapter-1' },
    );

    const stored = dispatchState.sessionStore.get('kites_story_context_session') as Record<string, any>;
    expect(stored[scopeKey].note).toBe('Hero is a knight.\nCaptain Aoi is her teacher.');
    expect((globalThis as any).chrome.tabs.sendMessage).toHaveBeenCalledWith(
      3,
      {
        type: 'STORY_CONTEXT_UPDATED',
        target: 'content',
        source: 'background',
        request: true,
        payload: { scopeKey },
      },
      { frameId: 0 },
    );
  });

  it('does not capture chapter scope or send story context when the feature toggle is off', async () => {
    dispatchState.popupState = {
      ...popupState('api-1', [], [
        { id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: true },
      ]),
      storyContextFeatureEnabled: false,
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));

    await dispatchMessage({
      type: 'TRANSLATE_IMAGE',
      url: 'https://cdn.example.com/off.png',
      pageIndex: 2,
    }, { tab: { id: 3, url: 'https://example.com/chapter-1' } });
    const captured = await db.translationJobs.where('srcUrl').equals('https://cdn.example.com/off.png').first();
    expect(captured?.chapterScopeKey).toBeUndefined();
    expect(captured?.chapterPageIndex).toBeUndefined();
    fetchSpy.mockRestore();

    dispatchState.sessionStore.set('kites_story_context_session', {
      [scopeKey]: { note: 'Hero is a knight.', updatedAt: NOW, source: 'manual' },
    });
    const completedJobId = (await db.translationJobs.add({
      timestamp: NOW,
      completedAt: NOW,
      status: 'completed',
      chapterScopeKey: scopeKey,
      chapterPageIndex: 1,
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
      srcUrl: 'live-off.png',
      chapterScopeKey: scopeKey,
      chapterPageIndex: 2,
    }))!;
    await db.images.add({
      jobId,
      rawImageBlob: new NodeBlob(['image']) as unknown as Blob,
    });

    await enqueueStudioJob(jobId);
    expect(await waitForJobTerminalStatus(jobId)).toBe('completed');

    const processJob = dispatchState.offscreenMessages.find((message) => message.type === 'PROCESS_JOB');
    expect(processJob).toBeDefined();
    expect(processJob.payload).not.toHaveProperty('storyContext');
  });
});
