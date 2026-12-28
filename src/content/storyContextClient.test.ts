import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createProjectFromChapter,
  fetchStoryContext,
  reportChapterLike,
  saveStoryContext,
  subscribeStoryContextUpdated,
} from './storyContextClient';

const originalChrome = (globalThis as any).chrome;

let sendMessage: ReturnType<typeof vi.fn>;
let listeners: Set<(message: unknown) => void>;

beforeEach(() => {
  listeners = new Set();
  sendMessage = vi.fn((message: any, callback?: (response: any) => void) => {
    callback?.({ status: 'success', echo: message.type });
  });
  (globalThis as any).chrome = {
    runtime: {
      lastError: undefined,
      sendMessage,
      onMessage: {
        addListener: vi.fn((listener: (message: unknown) => void) => listeners.add(listener)),
        removeListener: vi.fn((listener: (message: unknown) => void) => listeners.delete(listener)),
      },
    },
  };
});

afterEach(() => {
  (globalThis as any).chrome = originalChrome;
});

describe('storyContextClient', () => {
  it('sends addressed story-context requests and returns the response', async () => {
    await expect(fetchStoryContext()).resolves.toEqual({ status: 'success', echo: 'GET_STORY_CONTEXT' });
    expect(sendMessage).toHaveBeenCalledWith(
      { type: 'GET_STORY_CONTEXT', target: 'background', source: 'content', request: true },
      expect.any(Function),
    );

    await expect(saveStoryContext('Hero is a knight.')).resolves.toEqual({ status: 'success', echo: 'SET_STORY_CONTEXT' });
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: 'SET_STORY_CONTEXT',
        target: 'background',
        source: 'content',
        request: true,
        payload: { note: 'Hero is a knight.' },
      },
      expect.any(Function),
    );

    await expect(createProjectFromChapter('Chapter 1')).resolves.toEqual({
      status: 'success',
      echo: 'CREATE_PROJECT_FROM_CHAPTER',
    });
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: 'CREATE_PROJECT_FROM_CHAPTER',
        target: 'background',
        source: 'content',
        request: true,
        payload: { title: 'Chapter 1' },
      },
      expect.any(Function),
    );
  });

  it('returns null when the runtime reports an error or throws', async () => {
    sendMessage.mockImplementationOnce((_message: any, callback?: (response: any) => void) => {
      (globalThis as any).chrome.runtime.lastError = { message: 'boom' };
      callback?.(undefined);
      delete (globalThis as any).chrome.runtime.lastError;
    });
    await expect(fetchStoryContext()).resolves.toBeNull();

    sendMessage.mockImplementationOnce(() => {
      throw new Error('context invalidated');
    });
    await expect(saveStoryContext('x')).resolves.toBeNull();
  });

  it('reports chapter-like status without throwing when messaging fails', () => {
    reportChapterLike(true);
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'STORY_CONTEXT_CHAPTER_ACTIVE',
      target: 'background',
      source: 'content',
      request: true,
      payload: { chapterLike: true },
    });
    sendMessage.mockImplementationOnce(() => {
      throw new Error('context invalidated');
    });
    expect(() => reportChapterLike(false)).not.toThrow();
  });

  it('subscribes to background STORY_CONTEXT_UPDATED messages and unsubscribes', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeStoryContextUpdated(listener);
    expect(listeners.size).toBe(1);

    for (const message of listeners) {
      message({ type: 'STORY_CONTEXT_UPDATED', target: 'content', source: 'background', request: true, payload: { scopeKey: 'k' } });
      message({ type: 'STORY_CONTEXT_UPDATED', target: 'content', source: 'popup', request: true });
      message({ type: 'OTHER', target: 'content', source: 'background', request: true });
    }
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith('k');

    unsubscribe();
    expect(listeners.size).toBe(0);
  });
});
